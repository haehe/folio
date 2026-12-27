#include "vault.h"
#include "cache_index.h"
#include "ai_store.h"
#include "ai_helpers.h"
#include "onnx_embedder.h"
#include "graph_engine.h"
#include <QDate>
#include <QCoreApplication>
#include <QElapsedTimer>
#include <QJsonDocument>
#include <QTemporaryDir>
#include <QCryptographicHash>
#include <QThread>
#include <QDebug>
#include <cmath>
#include <cstring>
using namespace folio;
#include "durability.h"
#include "damage.h"

static qint64 dirSizeBytes(const QString &dirPath) {
    qint64 total = 0;
    QDir d(dirPath);
    for (const auto &fi : d.entryInfoList(QDir::Files | QDir::Hidden | QDir::System)) total += fi.size();
    for (const auto &sub : d.entryInfoList(QDir::Dirs | QDir::NoDotAndDotDot | QDir::Hidden))
        total += dirSizeBytes(sub.absoluteFilePath());
    return total;
}

static void stage1Tests() {
    QTemporaryDir dir;
    require(dir.isValid(), "stage1 temp dir");

    // 1. Dirty-file incremental write + CoW undo pointer sharing
    auto vp = Vault::create(dir.path(), "增量测试");
    Vault v(vp);
    auto base = v.load();
    auto w1 = base;
    auto docA = w1.order().first();
    auto docB = w1.createDocument("文档B", false);
    auto cardA = w1.create(docA, "卡A", "内容A", "text");
    auto cardB = w1.create(docB, "卡B", "内容B", "text");
    v.saveSync(base, w1);
    w1 = v.load();

    const QString pathBmd = vp + "/" + w1.doc(docB).key;
    const QString pathBjson = vp + "/.chenxi/docs/" + docB + ".json";
    const auto mtimeBmd = QFileInfo(pathBmd).lastModified().toMSecsSinceEpoch();
    const auto mtimeBjson = QFileInfo(pathBjson).lastModified().toMSecsSinceEpoch();
    QThread::msleep(60);

    auto w2 = w1;
    w2.clearPendingHistory();
    w2.update(docA, cardA, "卡A改", "内容A改");
    // CoW assertion: docB slice pointer MUST be identical (zero clone!).
    require(w2.docSlice(docB) == w1.docSlice(docB), "CoW violated: untouched docB was cloned");
    v.saveSync(w1, w2);

    require(QFileInfo(pathBmd).lastModified().toMSecsSinceEpoch() == mtimeBmd, "Untouched docB.md was rewritten!");
    require(QFileInfo(pathBjson).lastModified().toMSecsSinceEpoch() == mtimeBjson, "Untouched docB.json was rewritten!");
    require(!QFileInfo::exists(vp + "/.chenxi/.pending.json"), "Single-doc fast path left .pending.json");
    qInfo() << "PASS Stage1: CoW pointer sharing + dirty-file incremental write (docB untouched)";

    // 2. History delta + checkpoint reconstruction across 120 ops
    auto cur = w2;
    cur.clearPendingHistory();
    QStringList createdIds;
    QVector<QStringList> expectedOrders;
    for (int i = 0; i < 120; ++i) {
        auto next = cur;
        next.clearPendingHistory();
        if (i % 4 == 3 && createdIds.size() >= 2) {
            next.join(docA, createdIds.last(), createdIds.first(), 1);
        } else {
            auto pid = next.create(docA, "H" + QString::number(i), "body " + QString::number(i), "text");
            createdIds << pid;
        }
        expectedOrders.append(next.doc(docA).order);
        v.saveSync(cur, next);
        next.clearPendingHistory();
        cur = next;
    }
    const auto rawLines = Vault::readHistoryJsonl(QDir(vp), docA);
    require(rawLines.size() >= 120, "history jsonl count mismatch");
    int fullOrderCount = 0;
    for (const auto &line : rawLines) {
        require(!line.contains("order"), "compact history line must NOT store legacy 'order' field");
        if (line.contains("checkpoint")) ++fullOrderCount;
    }
    require(fullOrderCount >= 2 && fullOrderCount <= 6, "unexpected checkpoint frequency");
    const auto rebuilt = cur.historyFor(docA, QDir(vp));
    require(rebuilt.size() == rawLines.size(), "reconstructed history size mismatch");
    // Check most recent reconstructed order matches current doc order.
    QStringList latestRebuilt;
    for (const auto &val : rebuilt.first().toObject().value("order").toArray()) latestRebuilt << val.toString();
    require(latestRebuilt == cur.doc(docA).order, "reconstructed latest history order mismatch");
    qInfo() << "PASS Stage1: 120-op history delta jsonl (checkpoints=" << fullOrderCount << ", zero 'order' bloat)";

    // 3. Async background save coalescing + flushSync()
    auto aState = cur;
    for (int i = 0; i < 10; ++i) {
        auto nState = aState;
        nState.clearPendingHistory();
        nState.update(docA, cardA, "异步" + QString::number(i), "第" + QString::number(i) + "版");
        v.saveAsync(aState, nState);
        nState.clearPendingHistory();
        aState = nState;
    }
    QString flushErr;
    require(v.flushSync(&flushErr), "async flush failed: " + flushErr);
    auto afterAsync = Vault(vp).load();
    require(afterAsync.part(cardA).title == "异步9" && afterAsync.part(cardA).body == "第9版",
            "async coalesced writes did not persist final state");
    qInfo() << "PASS Stage1: async PersistWorker coalescing + flushSync()";

    // 4. Per-file external conflict rejection
    auto stale = afterAsync;
    auto modified = afterAsync;
    modified.update(docB, cardB, "内部改B", "内部内容");
    QFile extF(pathBmd);
    require(extF.open(QIODevice::Append), "ext modify");
    extF.write("\n<!-- ext -->\n");
    extF.close();
    bool rejected = false;
    try { v.saveSync(stale, modified); } catch (...) { rejected = true; }
    require(rejected, "external modification to dirty docB was NOT rejected!");
    qInfo() << "PASS Stage1: per-file external conflict rejected without overwriting";
    Q_UNUSED(mtimeBmd);
}

static void stage2Tests() {
    QTemporaryDir dir;
    require(dir.isValid(), "stage2 temp dir");
    auto vp = Vault::create(dir.path(), "索引测试");
    Vault v(vp);
    auto base = v.load();
    auto w = base;
    auto docA = w.order().first();
    auto docB = w.createDocument("微控制器笔记", false);
    auto regId = w.create(docA, "Control Registers", "控制寄存器用于配置 IO 与外设时钟。[[Status Registers]] [[GPIOx_OSPEEDR|速度]]", "text");
    w.mutatePart(regId, true).setTags({"STM32", "嵌入式"});
    auto segSeg = w.part(regId).segment;
    auto segMeta = w.meta("segments", segSeg);
    segMeta["aliases"] = QJsonArray{"CTRL_REG"};
    w.setMeta("segments", segSeg, segMeta);

    auto statusId = w.create(docB, "Status Registers", "状态寄存器反映当前中断标志位。参考 [[CTRL_REG]] 与 [[Control Registers]]。", "text");
    auto cmpId = w.create(docB, "对比", "寄存器对比总结", "compare");
    auto cmpSid = w.part(cmpId).segment;
    auto cmpMeta = w.meta("segments", cmpSid);
    cmpMeta["compareTargets"] = QJsonArray{segSeg};
    w.setMeta("segments", cmpSid, cmpMeta);
    auto refId = w.reference(docB, segSeg);
    v.saveSync(base, w);
    auto loaded = v.load();

    // 1. Cold build + search coverage (English, 3+ char CJK, 2-char CJK, 2-char ASCII, #tag, [[wikilink]], punctuation).
    CacheIndex idx;
    idx.open(vp);
    idx.syncWithVault(loaded, v.knownStamps());
    require(idx.lastSyncDocCount() == loaded.docSlices.size(), "cold build should index all docs");
    require(!idx.search("Register").isEmpty(), "English FTS5 search failed");
    require(!idx.search("寄存器").isEmpty(), "3-char CJK FTS5 trigram search failed");
    require(!idx.search("时钟").isEmpty(), "2-char CJK short search failed");
    require(!idx.search("IO").isEmpty(), "2-char ASCII short search failed");
    require(!idx.search("#STM32").isEmpty(), "#tag search failed");
    require(!idx.search("[[CTRL_REG]]").isEmpty(), "[[alias]] search failed");
    require(!idx.search("控制寄存器").isEmpty(), "5-char CJK FTS5 search failed");
    require(idx.search("控制寄存器 不存在词").isEmpty(), "multi-token intersection failed");
    // Punctuation must never trigger FTS5 syntax error.
    (void)idx.search("foo-bar (test) \"quote\" * : $");
    qInfo() << "PASS Stage2: FTS5 trigram + CJK + short-query + tag + alias + punctuation safety";

    // 2. Backlinks & allFragments parity (wikilinks, aliases, reference, compareTargets).
    const auto bl = idx.backlinks(regId);
    require(bl.size() >= 3, QString("expected >=3 backlinks (status, compare, ref), got %1").arg(bl.size()));
    bool hasRef = false, hasCompare = false, hasWiki = false;
    for (const auto &bv : bl) {
        const auto m = bv.toMap();
        if (m["kind"] == "reference") hasRef = true;
        if (m["compare"].toBool()) hasCompare = true;
        if (m["id"] == statusId) hasWiki = true;
    }
    require(hasRef && hasCompare && hasWiki, "backlinks missing reference/compare/wikilink entry");
    const auto allF = idx.allFragments();
    require(allF.size() == loaded.owners.size(), "allFragments count mismatch");
    qInfo() << "PASS Stage2: backlinks & allFragments parity (backlinks=" << bl.size() << ", frags=" << allF.size() << ")";

    // Duplicate-title backlinks regression: both duplicate fragments must see referencing cards.
    {
        QTemporaryDir dupDir;
        require(dupDir.isValid(), "dup backlink temp dir");
        auto dupVp = Vault::create(dupDir.path(), "重名反链测试");
        Vault dupV(dupVp);
        auto dupLib = dupV.load();
        const QString dupDocId = dupLib.order().first();
        const auto d1 = dupLib.create(dupDocId, "DupConcept", "first body", "concept");
        const auto d2 = dupLib.create(dupDocId, "DupConcept", "second body", "concept");
        const auto refCard = dupLib.create(dupDocId, "DupRef", "links [[DupConcept]] here", "text");
        CacheIndex dupIdx;
        dupIdx.open(dupVp);
        dupIdx.rebuild(dupLib, dupV.knownStamps());
        const auto bl1 = dupIdx.backlinks(d1);
        const auto bl2 = dupIdx.backlinks(d2);
        auto hasRefFn = [&](const QVariantList &list) {
            for (const auto &it : list) {
                if (it.toMap()["id"].toString() == refCard) return true;
            }
            return false;
        };
        require(hasRefFn(bl1) && hasRefFn(bl2), "duplicate-title backlinks missing on one or both fragments");
        qInfo() << "PASS Stage2: duplicate-title backlinks visible on all matching fragments";
    }

    // 3. content_hash stability: moving (x,y) keeps hash; editing body changes hash.
    const auto hash0 = idx.contentHashOf(segSeg);
    require(!hash0.isEmpty(), "missing content_hash");
    auto moved = loaded;
    moved.clearPendingHistory();
    moved.move(docA, regId, 321, 654, false);
    v.saveSync(loaded, moved);
    moved.clearPendingHistory();
    idx.syncDocs(moved, {docA}, {}, v.knownStamps());
    require(idx.contentHashOf(segSeg) == hash0, "content_hash changed on mere coordinate move!");
    auto edited = moved;
    edited.clearPendingHistory();
    edited.update(docA, regId, "Control Registers", "控制寄存器内容已修改，增加了新的位域说明。");
    v.saveSync(moved, edited);
    edited.clearPendingHistory();
    idx.syncDocs(edited, {docA}, {}, v.knownStamps());
    require(idx.contentHashOf(segSeg) != hash0, "content_hash did not change after body edit!");
    qInfo() << "PASS Stage2: content_hash invariant to move & sensitive to body edit";

    // 4. Warm reopen incremental sync == 0 docs; external 1-file edit == 1 doc.
    idx.close();
    CacheIndex warm;
    warm.open(vp);
    warm.syncWithVault(edited, v.knownStamps());
    require(warm.lastSyncDocCount() == 0, "warm reopen with unchanged stamps re-indexed docs!");
    // Modify docB on disk and reload.
    QFile fB(vp + "/" + edited.doc(docB).key);
    require(fB.open(QIODevice::Append), "append docB");
    fB.write("\n<!-- ext change -->\n");
    fB.close();
    Vault rv(vp);
    auto reloaded = rv.load();
    warm.syncWithVault(reloaded, rv.knownStamps());
    require(warm.lastSyncDocCount() == 1, QString("expected 1 dirty doc on external edit, got %1").arg(warm.lastSyncDocCount()));
    qInfo() << "PASS Stage2: warm reopen (0 docs) & 1-file external edit incremental sync (1 doc)";

    // 5. Delete cache.db (+ -wal/-shm) and rebuild from Layer 1 with 100% parity.
    const auto statsBefore = warm.stats();
    const auto hashBefore = warm.contentHashOf(segSeg);
    const auto blBefore = warm.backlinks(regId);
    const auto srchBefore = warm.search("寄存器");
    warm.close();
    QFile::remove(vp + "/.chenxi/local/cache.db");
    QFile::remove(vp + "/.chenxi/local/cache.db-wal");
    QFile::remove(vp + "/.chenxi/local/cache.db-shm");
    require(!QFileInfo::exists(vp + "/.chenxi/local/cache.db"), "cache.db not deleted");
    CacheIndex rebuilt;
    rebuilt.open(vp);
    rebuilt.syncWithVault(reloaded, rv.knownStamps());
    const auto statsAfter = rebuilt.stats();
    require(statsAfter["fragmentCount"] == statsBefore["fragmentCount"] &&
            statsAfter["linkCount"] == statsBefore["linkCount"] &&
            rebuilt.contentHashOf(segSeg) == hashBefore &&
            rebuilt.backlinks(regId).size() == blBefore.size() &&
            rebuilt.search("寄存器").size() == srchBefore.size(),
            "delete-and-rebuild parity mismatch!");
    qInfo() << "PASS Stage2: delete cache.db & full rebuild parity 100%";

    // 6. High-load benchmark: 2,000 fragments across 20 documents.
    QTemporaryDir benchDir;
    require(benchDir.isValid(), "bench dir");
    auto bp = Vault::create(benchDir.path(), "压测库");
    Vault bv(bp);
    auto bLib = bv.load();
    QStringList benchDocs;
    QString targetPid;
    for (int d = 0; d < 20; ++d) {
        auto did = (d == 0) ? bLib.order().first() : bLib.createDocument("课程笔记_" + QString::number(d), false);
        benchDocs << did;
        for (int i = 0; i < 100; ++i) {
            const auto title = QString("Concept_%1_%2").arg(d).arg(i);
            const auto body = QString("第 %1 章关于信号处理与傅里叶变换的推导节点 %2，引用 [[Concept_0_0]] 与 [[Concept_1_5]]。").arg(d).arg(i);
            auto pid = bLib.create(did, title, body, "text");
            if (d == 0 && i == 0) targetPid = pid;
        }
    }
    bLib.clearPendingHistory();
    bv.saveSync(bv.load(), bLib);
    Vault bvLoaded(bp);
    bLib = bvLoaded.load();

    QElapsedTimer timer;
    timer.start();
    CacheIndex benchIdx;
    benchIdx.open(bp);
    benchIdx.syncWithVault(bLib, bvLoaded.knownStamps());
    const qint64 buildMs = timer.elapsed();

    timer.restart();
    const auto bHits = benchIdx.search("傅里叶变换", 0);
    const qint64 searchMs = timer.elapsed();

    const auto bCapped = benchIdx.search("傅里叶变换");
    require(bCapped.size() == 200, QString("default search cap should be 200, got %1").arg(bCapped.size()));

    timer.restart();
    const auto bShort = benchIdx.search("信号", 0);
    const qint64 shortMs = timer.elapsed();

    timer.restart();
    const auto bBack = benchIdx.backlinks(targetPid);
    const qint64 blMs = timer.elapsed();

    timer.restart();
    auto bEdited = bLib;
    bEdited.clearPendingHistory();
    bEdited.update(benchDocs[0], targetPid, "Concept_0_0", "更新后的傅里叶变换根节点正文。");
    benchIdx.syncDocs(bEdited, {benchDocs[0]}, {}, bvLoaded.knownStamps());
    const qint64 incMs = timer.elapsed();

    qInfo() << "BENCH 2000 fragments:"
            << "coldBuildMs=" << buildMs
            << "ftsSearchMs=" << searchMs << "(hits=" << bHits.size() << ")"
            << "shortSearchMs=" << shortMs << "(hits=" << bShort.size() << ")"
            << "backlinksMs=" << blMs << "(rows=" << bBack.size() << ")"
            << "incUpdate1DocMs=" << incMs
            << "dbBytes=" << benchIdx.stats()["dbBytes"].toLongLong();
    require(bHits.size() == 2000 && bBack.size() >= 1990, "benchmark query count mismatch");
    require(searchMs < 500 && blMs < 500, "benchmark query exceeded budget");
    Q_UNUSED(refId);
}

static int verifyCache(const QString &vaultPath) {
    Vault v(vaultPath);
    auto lib = v.load();
    const auto stamps = v.knownStamps();
    QElapsedTimer timer;

    CacheIndex idx;
    timer.start();
    idx.open(vaultPath);
    idx.syncWithVault(lib, stamps);
    const qint64 buildMs = timer.elapsed();
    const auto st1 = idx.stats();
    qInfo() << "CACHE READY:" << st1 << "syncMs=" << buildMs;

    for (const QString &q : {"Clock", "寄存器", "GPIO", "ADC"}) {
        timer.restart();
        const auto hits = idx.search(q);
        qInfo() << "  SEARCH" << q << "-> hits=" << hits.size() << "ms=" << timer.elapsed();
    }

    // Delete and rebuild parity test.
    idx.close();
    QFile::remove(vaultPath + "/.chenxi/local/cache.db");
    QFile::remove(vaultPath + "/.chenxi/local/cache.db-wal");
    QFile::remove(vaultPath + "/.chenxi/local/cache.db-shm");

    CacheIndex rebuilt;
    timer.restart();
    rebuilt.open(vaultPath);
    rebuilt.syncWithVault(lib, stamps);
    const qint64 rebuildMs = timer.elapsed();
    const auto st2 = rebuilt.stats();
    require(st1["fragmentCount"] == st2["fragmentCount"] && st1["linkCount"] == st2["linkCount"],
            "real vault delete-rebuild count mismatch");
    qInfo() << "PASS real vault delete-rebuild parity: frags=" << st2["fragmentCount"]
            << "links=" << st2["linkCount"] << "rebuildMs=" << rebuildMs;

    // Warm reopen must do zero doc re-indexing.
    rebuilt.close();
    CacheIndex warm;
    timer.restart();
    warm.open(vaultPath);
    warm.syncWithVault(lib, stamps);
    const qint64 warmMs = timer.elapsed();
    require(warm.lastSyncDocCount() == 0, "warm reopen unexpectedly re-indexed docs");
    qInfo() << "PASS real vault warm reopen: lastSyncDocCount=0 warmMs=" << warmMs;
    return 0;
}

static int verifyMigrate(const QString &vaultPath, const QString &iniPath, const QString &profileKey) {
    QDir root(vaultPath);
    const QString idxPath = root.filePath(".chenxi/index.json");
    const bool hadV1 = QFileInfo::exists(idxPath) && !QFileInfo::exists(root.filePath(".chenxi/manifest.json"));
    const qint64 beforeChenxiBytes = dirSizeBytes(root.filePath(".chenxi"));

    int oldDocs = 0, oldSegs = 0, oldParts = 0, oldLinks = 0, oldFas = 0, oldHist = 0;
    QByteArray oldIndexHash;
    QJsonArray oldHistory;
    if (hadV1) {
        QFile f(idxPath);
        require(f.open(QIODevice::ReadOnly), "read v1 index.json");
        const auto bytes = f.readAll();
        oldIndexHash = QCryptographicHash::hash(bytes, QCryptographicHash::Sha256);
        const auto obj = QJsonDocument::fromJson(bytes).object();
        oldDocs = obj.value("documents").toObject().size();
        oldSegs = obj.value("segments").toObject().size();
        oldParts = obj.value("placements").toObject().size();
        oldLinks = obj.value("links").toArray().size();
        oldFas = obj.value("formulaAttachments").toObject().size();
        oldHistory = obj.value("history").toArray();
        oldHist = oldHistory.size();
        qInfo() << "BEFORE v1: chenxi_bytes=" << beforeChenxiBytes
                << "docs=" << oldDocs << "segs=" << oldSegs << "placements=" << oldParts
                << "links=" << oldLinks << "formulas=" << oldFas << "history=" << oldHist;
    }

    Vault v(vaultPath);
    auto lib = v.load();
    require(v.isV2(), "vault did not migrate to v2");
    require(QFileInfo::exists(root.filePath(".chenxi/.gitignore")), "missing .chenxi/.gitignore");
    require(QFileInfo::exists(root.filePath(".chenxi/manifest.json")), "missing manifest.json");

    if (hadV1) {
        require(!QFileInfo::exists(idxPath), "old index.json still exists after migration");
        const auto backups = QDir(root.filePath(".chenxi")).entryList({"index.json.bak.*"}, QDir::Files | QDir::Hidden);
        require(!backups.isEmpty(), "missing index.json backup");
        QFile bf(root.filePath(".chenxi/" + backups.first()));
        require(bf.open(QIODevice::ReadOnly), "open backup");
        require(QCryptographicHash::hash(bf.readAll(), QCryptographicHash::Sha256) == oldIndexHash, "backup SHA-256 mismatch");
        require(lib.docSlices.size() == oldDocs, "doc count parity failed");
        require(lib.owners.size() <= oldSegs && lib.owners.size() > 0, "owner count invalid");
        require(lib.partDoc.size() == oldParts || lib.partDoc.size() == oldSegs, "part count parity check");
        require(lib.allLinks().size() == oldLinks, "links count parity failed");
        require(lib.allFormulas().size() == oldFas, "formulas count parity failed");

        // Verify reconstructed history orders match v1 exactly!
        int matchedHist = 0;
        for (const auto &docId : lib.order()) {
            const auto rebuilt = lib.historyFor(docId, root); // newest first
            QJsonArray expectedDoc;
            for (int i = oldHistory.size() - 1; i >= 0; --i) {
                auto e = oldHistory[i].toObject();
                if (e["documentId"].toString() == docId) expectedDoc.append(e);
            }
            const int lim = qMin(rebuilt.size(), expectedDoc.size());
            require(rebuilt.size() == expectedDoc.size(), "history count mismatch for " + docId);
            for (int i = 0; i < lim; ++i) {
                const auto gotOrd = rebuilt[i].toObject().value("order").toArray();
                const auto expOrd = expectedDoc[i].toObject().value("order").toArray();
                require(gotOrd == expOrd, "history order mismatch for " + docId + " idx " + QString::number(i));
                ++matchedHist;
            }
        }
        qInfo() << "PASS history order parity:" << matchedHist << "/" << oldHist << "matched 100%!";
    }

    int iniImported = 0;
    if (!iniPath.isEmpty() && !profileKey.isEmpty()) {
        auto before = lib;
        auto next = lib;
        next.clearPendingHistory();
        Vault::importIniState(next, iniPath, profileKey, &iniImported);
        v.saveSync(before, next);
        lib = Vault(vaultPath).load();
        qInfo() << "PASS INI vault-state import: imported_keys=" << iniImported;
    }

    const qint64 afterChenxiBytes = dirSizeBytes(root.filePath(".chenxi"));
    qint64 liveMetaBytes = 0;
    for (const auto &fi : QDir(root.filePath(".chenxi")).entryInfoList({"manifest.json", "study.json"}, QDir::Files | QDir::Hidden))
        liveMetaBytes += fi.size();
    liveMetaBytes += dirSizeBytes(root.filePath(".chenxi/docs"));
    const qint64 histBytes = dirSizeBytes(root.filePath(".chenxi/history"));
    qInfo() << "AFTER v2: live_meta_bytes=" << liveMetaBytes
            << "history_jsonl_bytes=" << histBytes
            << "total_chenxi_with_backup=" << afterChenxiBytes
            << "docs=" << lib.docSlices.size()
            << "parts=" << lib.partDoc.size()
            << "owners=" << lib.owners.size()
            << "links=" << lib.allLinks().size()
            << "formulas=" << lib.allFormulas().size()
            << "recoveryInfo=" << v.recoveryInfo;
    return 0;
}

static QByteArray floatsToBlob(std::initializer_list<float> vals) {
    QByteArray out(static_cast<int>(vals.size() * sizeof(float)), 0);
    float *dst = reinterpret_cast<float *>(out.data());
    for (float v : vals) *dst++ = v;
    return out;
}

static void stage3Tests() {
    QTemporaryDir dir;
    require(dir.isValid(), "stage3 temp dir");

    auto vp = Vault::create(dir.path(), "AI基础设施测试");
    Vault v(vp);
    auto lib = v.load();
    auto docId = lib.order().first();
    auto pidA = lib.create(docId, "碎片A", "原始正文A", "text");
    auto pidB = lib.create(docId, "碎片B", "原始正文B", "text");
    auto segA = lib.part(pidA).segment;
    auto segB = lib.part(pidB).segment;
    v.saveSync(v.load(), lib);
    lib = v.load();

    CacheIndex cache;
    cache.open(vp);
    cache.syncWithVault(lib, v.knownStamps());

    AiStore ai;
    ai.open(vp);
    require(QFileInfo::exists(vp + "/.chenxi/local/ai.db"), "ai.db missing");

    const QString hA = CacheIndex::fragmentContentHash(lib.part(pidA).title, lib.part(pidA).body, lib.part(pidA).tags());
    const QString hB1 = CacheIndex::fragmentContentHash(lib.part(pidB).title, lib.part(pidB).body, lib.part(pidB).tags());

    // 1. Artifact content_hash cache hit/miss
    require(!ai.hasFreshArtifact(segA, "summary", hA), "unexpected artifact cache hit");
    AiArtifact art;
    art.segmentId = segA;
    art.taskType = "summary";
    art.contentHash = hA;
    art.modelId = "gpt-test";
    art.promptVersion = "v1";
    art.resultJson = R"({"summary":"碎片A摘要"})";
    const QString artId = ai.putArtifact(art);
    require(!artId.isEmpty(), "putArtifact returned empty id");
    require(ai.hasFreshArtifact(segA, "summary", hA), "artifact cache should hit");
    require(ai.hasFreshArtifact(segA, "summary", hA, "gpt-test", "v1"), "exact model artifact should hit");
    require(!ai.hasFreshArtifact(segA, "summary", hA + "changed"), "changed hash must miss");
    auto foundArt = ai.findArtifact(segA, "summary", hA, "gpt-test", "v1");
    require(foundArt.has_value() && foundArt->resultJson.contains("碎片A摘要"), "artifact payload mismatch");
    qInfo() << "PASS Stage 3 artifact content_hash cache hit/miss";

    // 2. Embeddings float32 BLOB roundtrip, stale detection, and cosine search
    const QByteArray vecA = floatsToBlob({1.0f, 0.0f, 0.0f, 0.0f});
    const QByteArray vecB = floatsToBlob({0.0f, 1.0f, 0.0f, 0.0f});
    ai.putEmbedding(segA, "embed-v1", 4, hA, vecA);
    ai.putEmbedding(segB, "embed-v1", 4, hB1, vecB);
    auto gotEmb = ai.getEmbedding(segA, "embed-v1");
    require(gotEmb.has_value() && gotEmb->dims == 4 && gotEmb->vectorBlob == vecA && std::abs(gotEmb->l2Norm - 1.0) < 1e-6,
            "embedding roundtrip failed");
    const auto staleSegs = ai.staleEmbeddingSegments("embed-v1", {{segA, hA}, {segB, "modified-hash"}});
    require(staleSegs.size() == 1 && staleSegs.first() == segB, "stale embedding detection failed");
    const auto cosHits = ai.searchCosine("embed-v1", floatsToBlob({0.9f, 0.1f, 0.0f, 0.0f}), 2);
    require(cosHits.size() == 2 && cosHits.first().toMap()["segmentId"].toString() == segA, "cosine search top1 mismatch");
    qInfo() << "PASS Stage 3 embedding BLOB roundtrip & cosine search";

    // 3. Persistent job queue state machine + crash recovery + retry backoff
    const auto skipped = ai.enqueueJob(segA, "summary", hA, "{}", 100, 3, true, "gpt-test", "v1", 1000);
    require(skipped.skippedCached && skipped.jobId.isEmpty(), "enqueueJob should skip cached artifact");

    const auto enq1 = ai.enqueueJob(segB, "summary", hB1, R"({"k":1})", 50, 2, true, {}, "v1", 1000);
    require(!enq1.skippedCached && !enq1.deduplicated && !enq1.jobId.isEmpty(), "first enqueue failed");
    const auto dup = ai.enqueueJob(segB, "summary", hB1, R"({"k":2})", 50, 2, true, {}, "v1", 1001);
    require(dup.deduplicated && dup.jobId == enq1.jobId, "job deduplication failed");

    auto claimed1 = ai.claimNextJob(1002);
    require(claimed1.has_value() && claimed1->jobId == enq1.jobId && claimed1->status == "running", "claim job failed");

    // Simulate process crash while job is running -> reopen must reset to pending
    ai.close();
    ai.open(vp);
    auto recovered = ai.getJob(enq1.jobId);
    require(recovered.has_value() && recovered->status == "pending", "restart recovery failed to requeue running job");

    // Fail once with backoff (retry_count=1 < max_retries=2 -> pending with nextRetryAt=7000)
    auto claimed2 = ai.claimNextJob(2000);
    require(claimed2.has_value(), "reclaim after restart failed");
    require(ai.failJob(enq1.jobId, "rate limit", 5000, 2000), "failJob 1 failed");
    require(!ai.claimNextJob(3000).has_value(), "backoff must prevent early reclaim");
    auto claimed3 = ai.claimNextJob(8000);
    require(claimed3.has_value() && claimed3->retryCount == 1, "reclaim after backoff failed");
    require(ai.completeJob(enq1.jobId, 8100), "completeJob failed");
    require(ai.getJob(enq1.jobId)->status == "done", "job should be done");

    // Exhaust retries -> failed, plus cancel path
    const auto enqFail = ai.enqueueJob(segB, "tags", "h-fail", "{}", 100, 2, false, {}, "v1", 9000);
    ai.claimNextJob(9001);
    ai.failJob(enqFail.jobId, "err1", 100, 9002);
    ai.claimNextJob(9500);
    ai.failJob(enqFail.jobId, "err2", 100, 9501);
    require(ai.getJob(enqFail.jobId)->status == "failed", "exhausted retries should mark failed");
    const auto enqCancel = ai.enqueueJob(segB, "ocr_ext", "h-cancel", "{}", 100, 2, false, {}, "v1", 9600);
    require(ai.cancelJob(enqCancel.jobId, 9601) && ai.getJob(enqCancel.jobId)->status == "cancelled", "cancelJob failed");
    qInfo() << "PASS Stage 3 job queue state machine, retry backoff & restart recovery";

    // 4. Proposal safe merge, reject, and CONCURRENT HUMAN-EDIT conflict test
    // Case A: Happy path
    AiProposal pOk;
    pOk.segmentId = segA;
    pOk.docId = docId;
    pOk.proposalType = "edit_body";
    pOk.baseContentHash = hA;
    pOk.proposedBody = QStringLiteral("AI 润色后的正文A");
    pOk.rationale = "表达更清晰";
    const QString propOkId = ai.createProposal(pOk);
    QString st, reason;
    auto beforeA = lib;
    require(ai.acceptProposalInto(propOkId, lib, &st, &reason), "happy-path proposal accept failed");
    require(st == "accepted" && lib.part(pidA).body == "AI 润色后的正文A", "accepted body mismatch");
    v.saveSync(beforeA, lib);
    require(v.load().part(pidA).body == "AI 润色后的正文A", "accepted proposal did not persist to Layer 1");
    require(ai.getProposal(propOkId)->status == "accepted", "proposal status should be accepted");

    // Case B: Reject path
    const QString hA2 = CacheIndex::fragmentContentHash(lib.part(pidA).title, lib.part(pidA).body, lib.part(pidA).tags());
    AiProposal pRej;
    pRej.segmentId = segA;
    pRej.docId = docId;
    pRej.baseContentHash = hA2;
    pRej.proposedBody = QStringLiteral("不应写入的内容");
    const QString propRejId = ai.createProposal(pRej);
    require(ai.rejectProposal(propRejId), "rejectProposal failed");
    require(ai.getProposal(propRejId)->status == "rejected", "proposal status should be rejected");
    require(lib.part(pidA).body == "AI 润色后的正文A", "rejected proposal mutated body");

    // Case C: Concurrent human edit while AI runs -> MUST NOT overwrite human text, MUST mark stale!
    AiProposal pRace;
    pRace.segmentId = segB;
    pRace.docId = docId;
    pRace.baseContentHash = hB1;
    pRace.proposedBody = QStringLiteral("AI 改写内容");
    pRace.rationale = "并发冲突模拟";
    const QString propRaceId = ai.createProposal(pRace);
    // Human edits fragment B before accepting AI proposal!
    auto beforeHuman = lib;
    lib.update(docId, pidB, lib.part(pidB).title, QStringLiteral("人类最新手写正文"));
    v.saveSync(beforeHuman, lib);
    const bool raceAccepted = ai.acceptProposalInto(propRaceId, lib, &st, &reason);
    require(!raceAccepted && st == "stale", "concurrent human edit MUST fail with stale");
    require(ai.getProposal(propRaceId)->status == "stale", "proposal in ai.db MUST be marked stale");
    require(lib.part(pidB).body == "人类最新手写正文", "human text was overwritten!");
    qInfo() << "PASS Stage 3 concurrent human-edit protection (marked stale, human text untouched)";

    // 5. Strict isolation: deleting & rebuilding cache.db must NEVER touch ai.db!
    cache.close();
    QFile::remove(vp + "/.chenxi/local/cache.db");
    QFile::remove(vp + "/.chenxi/local/cache.db-wal");
    QFile::remove(vp + "/.chenxi/local/cache.db-shm");
    CacheIndex rebuiltCache;
    rebuiltCache.open(vp);
    rebuiltCache.rebuild(lib, v.knownStamps());

    const auto aiSt = ai.stats();
    require(aiSt["artifactCount"].toInt() == 1, "ai_artifacts lost after cache.db rebuild");
    require(aiSt["embeddingCount"].toInt() == 2, "ai_embeddings lost after cache.db rebuild");
    require(aiSt["jobCount"].toInt() == 3, "ai_jobs lost after cache.db rebuild");
    require(aiSt["proposalCount"].toInt() == 3, "ai_proposals lost after cache.db rebuild");
    require(aiSt["staleProposalCount"].toInt() == 1, "stale proposal count mismatch after rebuild");
    qInfo() << "PASS Stage 3 strict ai.db isolation across cache.db delete-and-rebuild";

    // 6. Local date-range fragment query for Daily Summary + AI Orb
    const QString todayStr = QDate::currentDate().toString(QStringLiteral("yyyy-MM-dd"));
    const auto todayList = rebuiltCache.fragmentsByDateRange(todayStr, todayStr);
    require(todayList.size() >= 2, "fragmentsByDateRange(today) missing created fragments");
    bool foundB = false;
    for (const auto &item : todayList) {
        if (item.toMap()["sid"].toString() == segB) foundB = true;
    }
    require(foundB, "fragmentsByDateRange(today) missing segB");
    require(rebuiltCache.fragmentsByDateRange("2020-01-01", "2020-01-01").isEmpty(),
            "fragmentsByDateRange(2020-01-01) should be empty");
    qInfo() << "PASS Stage 3 fragmentsByDateRange local date filtering: todayCount=" << todayList.size();

    // 7. AI JSON response validators (stripJsonFences, validateAutoLinks, validateSmartSort)
    const QString fencedAuto = QStringLiteral("```json\n{\"suggestions\":["
        "{\"phrase\":\"时钟分频\",\"targetTitle\":\"PLL Clock\",\"reason\":\"同义概念\"},"
        "{\"phrase\":\"幻觉词组\",\"targetTitle\":\"PLL Clock\",\"reason\":\"不在正文\"},"
        "{\"phrase\":\"时钟分频\",\"targetTitle\":\"不存在的标题\",\"reason\":\"幻觉目标\"},"
        "{\"phrase\":\"代码块内词\",\"targetTitle\":\"ADC\",\"reason\":\"在代码块里\"}"
        "]}\n```");
    const QString sampleBody = QStringLiteral("这里讨论时钟分频的实现。\n[[已有链接]]\n```\n代码块内词\n```");
    const QVariantList cands{
        QVariantMap{{"title", "PLL Clock"}},
        QVariantMap{{"title", "ADC"}}
    };
    const auto validLinks = folio::ai::validateAutoLinks(fencedAuto, sampleBody, cands);
    require(validLinks.size() == 1 &&
            validLinks.first().toMap()["phrase"].toString() == "时钟分频" &&
            validLinks.first().toMap()["targetTitle"].toString() == "PLL Clock",
            "validateAutoLinks failed to filter hallucinated/protected spans");

    // Upgraded semantic validator: stripped-parentheses title, alias resolution, and **bold** prose/phrases.
    const QString upgradedAuto = QStringLiteral("{\"suggestions\":["
        "{\"phrase\":\"**逐次逼近算法**\",\"targetTitle\":\"Successive Approximation Algorithm\",\"reason\":\"中文同义\"},"
        "{\"phrase\":\"SAA\",\"targetTitle\":\"saa\",\"reason\":\"缩写映射\"},"
        "{\"phrase\":\"ADC\",\"targetTitle\":\"不存在的模块\",\"reason\":\"幻觉\"},"
        "{\"phrase\":\"公式内\",\"targetTitle\":\"PLL Clock\",\"reason\":\"受保护\"}"
        "]}");
    const QString upgradedBody = QStringLiteral("- 这里介绍了 **逐次逼近算法** 与 SAA 的工作流程。\n$公式内$\n[[已有]]\n```\nSAA\n```");
    const QVariantList upgradedCands{
        QVariantMap{{"title", "Successive Approximation Algorithm (SAA)"}, {"aliases", QVariantList{"SAA"}}},
        QVariantMap{{"title", "PLL Clock"}}
    };
    const auto upgradedLinks = folio::ai::validateAutoLinks(upgradedAuto, upgradedBody, upgradedCands);
    require(upgradedLinks.size() == 2 &&
            upgradedLinks[0].toMap()["phrase"].toString() == "逐次逼近算法" &&
            upgradedLinks[0].toMap()["targetTitle"].toString() == "Successive Approximation Algorithm (SAA)" &&
            upgradedLinks[1].toMap()["phrase"].toString() == "SAA" &&
            upgradedLinks[1].toMap()["targetTitle"].toString() == "Successive Approximation Algorithm (SAA)",
            "validateAutoLinks upgraded alias/paren/bold resolution failed");

    QString sortRationale;
    const QString fencedSort = QStringLiteral("```json\n{\"order\":[\"c\",\"unknown\",\"a\",\"a\"],\"rationale\":\"由浅入深\"}\n```");
    const auto validOrder = folio::ai::validateSmartSort(fencedSort, {"a", "b", "c"}, &sortRationale);
    require(validOrder == QStringList({"c", "a", "b"}) && sortRationale == "由浅入深",
            "validateSmartSort failed to preserve exact ID set");
    qInfo() << "PASS Stage 3 AI response validators (auto-link & smart-sort)";
}

static void autoLinkFilterTests() {
    const QVariantList frags{
        QVariantMap{
            {"id", "p-car"},
            {"sid", "s-car"},
            {"title", "Control Action Register (CAR)"},
            {"body", "CPU control register storing bus action flags"},
            {"aliases", QVariantList{"CAR"}}
        },
        QVariantMap{
            {"id", "p-vm"},
            {"sid", "s-vm"},
            {"title", "Virtual Memory"},
            {"body", "Maps program addresses onto physical RAM and swap space"},
            {"aliases", QVariantList{"VM"}}
        },
        QVariantMap{
            {"id", "p-cpu"},
            {"sid", "s-cpu"},
            {"title", "Central Processing Unit (CPU)"},
            {"body", "Executes instructions and coordinates registers"},
            {"aliases", QVariantList{"CPU"}}
        },
        QVariantMap{
            {"id", "p-zh"},
            {"sid", "s-zh"},
            {"title", "中断控制器"},
            {"body", "管理外设中断优先级与响应"},
            {"aliases", QVariantList{}}
        }
    };

    const auto idx = folio::ai::buildAutoLinkTermIndex(frags);
    const QString body =
        "My uncle bought a red car yesterday.\n"
        "The OS uses virtual memory and CPUs alongside 中断控制器.\n"
        "Already linked [[CPU]] and math $car + 1$ and `virtual memory`.\n"
        "```\n"
        "car = virtual memory\n"
        "```\n"
        "Also skip ignored term VM.";
    const QSet<QString> dismissed{QStringLiteral("vm")};
    const auto hits = folio::ai::scanDirectAutoLinks(
        "p-self", "s-self", "Self Note", {}, body, idx, dismissed);

    auto findHit = [&](const QString &phraseLower) -> int {
        for (int i = 0; i < hits.size(); ++i) {
            if (hits[i].toMap().value("phrase").toString().toLower() == phraseLower) return i;
        }
        return -1;
    };
    const int carIdx = findHit("car");
    const int vmIdx = findHit("virtual memory");
    const int zhIdx = findHit("中断控制器");
    require(carIdx >= 0, "expected literal match for car");
    require(vmIdx >= 0, "expected literal match for virtual memory");
    require(zhIdx >= 0, "expected literal match for 中断控制器");
    require(findHit("cpu") < 0 && findHit("cpus") < 0, "already-linked [[CPU]] should skip target");
    require(findHit("vm") < 0, "dismissed term should be skipped");

    // Simulate AI rejecting car (unrelated everyday prose) while keeping virtual memory and 中断控制器,
    // plus attempting to hallucinate a fake id and an unrequested new word.
    const QString llmJson = QStringLiteral(
        "```json\n"
        "{\"decisions\":["
        "{\"id\":%1,\"keep\":false,\"reason\":\"日常汽车与寄存器无关\"},"
        "{\"id\":%2,\"keep\":true,\"reason\":\"OS核心概念\"},"
        "{\"id\":999,\"keep\":true,\"reason\":\"hallucinated\"}"
        "],\"suggestions\":[{\"phrase\":\"uncle\",\"targetTitle\":\"Fake\"}]}\n"
        "```"
    ).arg(carIdx).arg(vmIdx);

    int rejected = 0;
    const auto filtered = folio::ai::validateAutoLinkFilter(llmJson, hits, &rejected);
    require(rejected == 1, QString("expected exactly 1 rejected hit, got %1").arg(rejected));
    bool hasCar = false, hasVm = false, hasZh = false, hasFake = false;
    for (const auto &v : filtered) {
        const auto m = v.toMap();
        const QString p = m.value("phrase").toString().toLower();
        if (p == "car") hasCar = true;
        if (p == "virtual memory") hasVm = true;
        if (p == "中断控制器") hasZh = true;
        if (p == "uncle" || m.value("targetTitle").toString() == "Fake") hasFake = true;
    }
    require(!hasCar && hasVm && hasZh && !hasFake,
            "validateAutoLinkFilter failed to filter car, default-keep missing id, or block hallucinations");

    // Malformed JSON safely preserves all local matches.
    int badRej = 9;
    const auto safeKeep = folio::ai::validateAutoLinkFilter("not-json", hits, &badRej);
    require(safeKeep.size() == hits.size() && badRej == 0, "malformed JSON must keep all local matches");
    qInfo() << "PASS AutoLink background term index + strict AI false-positive filter tests";
}

static void graphEngineTests() {
    GraphEngine g;
    QVariantList items;
    QVariantList links;
    for (int i = 0; i < 500; ++i) {
        const QString id = QString("n%1").arg(i);
        const QString sid = QString("s%1").arg(i);
        QString body;
        if (i < 420 && i > 0) {
            body = QString("关联到 [[Node %1]]").arg(i - 1);
            if (i % 5 == 0 && i >= 5) body += QString(" 和 [[Alias%1]]").arg(i - 5);
        }
        items.append(QVariantMap{
            {"id", id},
            {"sid", sid},
            {"title", QString("Node %1").arg(i)},
            {"placementTitle", QString("Node %1").arg(i)},
            {"body", body},
            {"color", "blue"},
            {"aliases", QVariantList{QString("Alias%1").arg(i)}}
        });
        if (i < 420 && i % 3 == 0 && i > 2) {
            links.append(QVariantMap{{"a", QString("s%1").arg(i - 2)}, {"b", sid}, {"kind", "hierarchy"}});
        }
    }
    QElapsedTimer t;
    t.start();
    g.setData(items, links);
    g.reheat(1.0f);
    g.warmUp(80);
    const qint64 elapsed = t.elapsed();
    require(g.nodes().size() == 500 && g.edges().size() >= 400, "graph construction mismatch");
    for (const auto &nd : g.nodes()) {
        require(std::isfinite(nd.x) && std::isfinite(nd.y), "NaN/Inf in graph coordinates");
    }
    qInfo() << "PASS GraphEngine 500-node Barnes-Hut layout: edges=" << g.edges().size() << "ms=" << elapsed;

    // BFS depth culling verification (chain 0-1-2-3-4-...)
    g.setFocus("n10", 1);
    int maxD1 = 0;
    const size_t d1Count = g.activeIndices().size();
    for (int idx : g.activeIndices()) maxD1 = std::max(maxD1, g.nodes()[static_cast<size_t>(idx)].focusDist);
    require(maxD1 == 1 && d1Count > 1 && d1Count < 20, "depth-1 culling failed");
    for (const auto &nd : g.nodes()) {
        const bool inActive = std::find(g.activeIndices().begin(), g.activeIndices().end(), g.indexOf(nd.id)) != g.activeIndices().end();
        require((nd.focusDist >= 0) == inActive, "activeIndices mismatch with focusDist");
    }
    g.setFocus("n10", 2);
    int maxD2 = 0;
    const size_t d2Count = g.activeIndices().size();
    for (int idx : g.activeIndices()) maxD2 = std::max(maxD2, g.nodes()[static_cast<size_t>(idx)].focusDist);
    require(maxD2 == 2 && d2Count > d1Count && d2Count < 40, "depth-2 culling failed");
    qInfo() << "PASS GraphEngine BFS depth 1-2 culling: d1_nodes=" << d1Count << "d2_nodes=" << d2Count;

    // Fisheye roundtrip inverse accuracy
    for (const QPointF &pt : {QPointF(0, 0), QPointF(45, -30), QPointF(160, 120), QPointF(-420, 310)}) {
        const auto sp = GraphEngine::worldToScreen(pt.x(), pt.y(), 20.0f, -15.0f, 0.85f, 1280.0f, 720.0f, 640.0f, 360.0f, 300.0f, 0.28f);
        const auto wp = GraphEngine::screenToWorld(sp.x(), sp.y(), 20.0f, -15.0f, 0.85f, 1280.0f, 720.0f, 640.0f, 360.0f, 300.0f, 0.28f);
        const double err = std::hypot(wp.x() - pt.x(), wp.y() - pt.y());
        require(err < 1e-2, QString("fisheye inverse err too large: %1").arg(err));
    }
    qInfo() << "PASS GraphEngine Sarkar-Brown fisheye inverse accuracy";
}

static int verifyAi(const QString &vaultPath) {
    QDir root(vaultPath);
    Vault v(vaultPath);
    auto lib = v.load();
    CacheIndex cache;
    cache.open(vaultPath);
    cache.syncWithVault(lib, v.knownStamps());
    const auto cacheBefore = cache.stats();

    AiStore ai;
    ai.open(vaultPath);
    const auto aiBefore = ai.stats();
    require(QFileInfo::exists(root.filePath(".chenxi/local/ai.db")), "real vault ai.db missing");
    const auto giPath = root.filePath(".chenxi/.gitignore");
    QFile gi(giPath);
    require(gi.open(QIODevice::ReadOnly) && gi.readAll().contains("local/"), ".chenxi/.gitignore does not ignore local/");

    // Verify rebuilding cache.db does not touch ai.db
    cache.rebuild(lib, v.knownStamps());
    const auto aiAfter = ai.stats();
    require(aiBefore["artifactCount"] == aiAfter["artifactCount"] &&
            aiBefore["proposalCount"] == aiAfter["proposalCount"] &&
            aiBefore["jobCount"] == aiAfter["jobCount"], "cache rebuild disturbed ai.db");
    qInfo() << "PASS real vault --verify-ai:" << aiAfter << "cacheFrags=" << cacheBefore["fragmentCount"];
    return 0;
}

static double elapsedMs(const QElapsedTimer &t) {
    return double(t.nsecsElapsed()) / 1e6;
}

static double percentile(std::vector<double> vals, double p) {
    if (vals.empty()) return 0.0;
    std::sort(vals.begin(), vals.end());
    const size_t idx = std::min(vals.size() - 1, static_cast<size_t>(std::floor(p * double(vals.size() - 1))));
    return vals[idx];
}

static void benchmarkDataset(const QString &label, const QString &vaultCopyPath, int graphMaxNodes) {
    qInfo().noquote() << QStringLiteral("\n=== BENCHMARK: %1 ===").arg(label);
    QElapsedTimer t;

    // 1. Layer 1 cold load
    t.start();
    Vault v(vaultCopyPath);
    auto lib = v.load();
    const double loadMs = elapsedMs(t);
    const int docCount = lib.order().size();
    const int fragCount = lib.partDoc.size();
    qInfo().noquote() << QStringLiteral("  1. Vault::load() cold:        %1 ms (docs=%2, frags=%3)")
                             .arg(loadMs, 0, 'f', 2).arg(docCount).arg(fragCount);

    // 2. Layer 2 cold rebuild
    CacheIndex cache;
    cache.open(vaultCopyPath);
    t.restart();
    cache.rebuild(lib, v.knownStamps());
    const double rebuildMs = elapsedMs(t);
    const auto cStats = cache.stats();
    const qint64 dbSize = QFileInfo(cache.dbPath()).size();
    qInfo().noquote() << QStringLiteral("  2. CacheIndex::rebuild():     %1 ms (db=%2 KB, links=%3, terms=%4)")
                             .arg(rebuildMs, 0, 'f', 2)
                             .arg(double(dbSize) / 1024.0, 0, 'f', 1)
                             .arg(cStats["linkCount"].toInt())
                             .arg(cStats["termCount"].toInt());

    // 3. Layer 2 warm reopen + incremental sync (0 dirty docs)
    cache.close();
    t.restart();
    cache.open(vaultCopyPath);
    cache.syncWithVault(lib, v.knownStamps());
    const double warmMs = elapsedMs(t);
    qInfo().noquote() << QStringLiteral("  3. Warm reopen + sync(0):     %1 ms (dirtyDocs=%2)")
                             .arg(warmMs, 0, 'f', 2).arg(cache.lastSyncDocCount());

    // 4. FTS5 + ranking search across 10 real queries
    const QStringList queries{"CPU", "TCP", "virtual memory", "algorithm", "protocol",
                              QStringLiteral("加密"), "RAM", "router", "tree", "stack"};
    std::vector<double> searchTimes;
    int totalHits = 0;
    for (const auto &q : queries) {
        t.restart();
        const auto res = cache.search(q);
        searchTimes.push_back(elapsedMs(t));
        totalHits += res.size();
    }
    double searchSum = 0;
    for (double x : searchTimes) searchSum += x;
    qInfo().noquote() << QStringLiteral("  4. search() x10 queries:      avg=%1 ms, p95=%2 ms, max=%3 ms (totalHits=%4)")
                             .arg(searchSum / searchTimes.size(), 0, 'f', 2)
                             .arg(percentile(searchTimes, 0.95), 0, 'f', 2)
                             .arg(percentile(searchTimes, 1.0), 0, 'f', 2)
                             .arg(totalHits);

    // 5. allFragments() vs allFragmentLightTerms()
    t.restart();
    const auto allFrags = cache.allFragments();
    const double allFragsMs = elapsedMs(t);
    t.restart();
    const auto lightFrags = cache.allFragmentLightTerms();
    const double lightFragsMs = elapsedMs(t);
    qInfo().noquote() << QStringLiteral("  5. allFragments():            %1 ms | lightTerms(): %2 ms (rows=%3)")
                             .arg(allFragsMs, 0, 'f', 2).arg(lightFragsMs, 0, 'f', 2).arg(allFrags.size());

    // 6. backlinks() on top 10 highest-usage fragments
    QVariantList sortedByUsage = allFrags;
    std::sort(sortedByUsage.begin(), sortedByUsage.end(), [](const QVariant &a, const QVariant &b) {
        return a.toMap().value("usage").toInt() > b.toMap().value("usage").toInt();
    });
    std::vector<double> blTimes;
    int blTotal = 0;
    const int blSample = std::min<int>(10, sortedByUsage.size());
    for (int i = 0; i < blSample; ++i) {
        const QString pid = sortedByUsage[i].toMap().value("id").toString();
        t.restart();
        const auto bl = cache.backlinks(pid);
        blTimes.push_back(elapsedMs(t));
        blTotal += bl.size();
    }
    double blSum = 0;
    for (double x : blTimes) blSum += x;
    qInfo().noquote() << QStringLiteral("  6. backlinks() top-10 hubs:   avg=%1 ms, max=%2 ms (totalBacklinks=%3)")
                             .arg(blTimes.empty() ? 0.0 : blSum / blTimes.size(), 0, 'f', 2)
                             .arg(percentile(blTimes, 1.0), 0, 'f', 2)
                             .arg(blTotal);

    // 7-9. Single-fragment edit: CoW Undo snapshot, CacheIndex::syncDocs, Vault::saveSync
    const QString targetDoc = lib.order().first();
    const auto *ds = lib.docSlice(targetDoc);
    if (ds && !ds->doc.order.isEmpty()) {
        const QString editPid = ds->doc.order.first();
        const auto origPart = lib.part(editPid);

        t.restart();
        auto undoSnap = lib;
        const double cowUs = double(t.nsecsElapsed()) / 1e3;

        auto next = lib;
        next.update(targetDoc, editPid, origPart.title,
                    origPart.body + QStringLiteral("\n- benchmark probe [[CPU]]"));
        const QSet<QString> dirty{targetDoc};

        t.restart();
        cache.syncDocs(next, dirty, {}, v.knownStamps());
        const double syncDocMs = elapsedMs(t);

        t.restart();
        v.saveSync(lib, next);
        const double saveMs = elapsedMs(t);

        qInfo().noquote() << QStringLiteral("  7. CoW Undo clone:            %1 us")
                                 .arg(cowUs, 0, 'f', 1);
        qInfo().noquote() << QStringLiteral("  8. CacheIndex::syncDocs(1):   %1 ms")
                                 .arg(syncDocMs, 0, 'f', 2);
        qInfo().noquote() << QStringLiteral("  9. Vault::saveSync(1 doc):    %1 ms")
                                 .arg(saveMs, 0, 'f', 2);
        Q_UNUSED(undoSnap);
    }

    // 10. C++ background AutoLink term index (from lightweight projection) + 50-fragment direct scan
    t.restart();
    const auto alIdx = folio::ai::buildAutoLinkTermIndex(lightFrags);
    const double idxBuildMs = elapsedMs(t);
    const int scanSample = std::min<int>(50, allFrags.size());
    std::vector<double> scanTimes;
    int totalAutoHits = 0;
    for (int i = 0; i < scanSample; ++i) {
        const auto m = allFrags[i].toMap();
        QStringList aliases;
        for (const auto &av : m.value("aliases").toList()) aliases << av.toString();
        t.restart();
        const auto ah = folio::ai::scanDirectAutoLinks(
            m.value("id").toString(), m.value("sid").toString(), m.value("title").toString(),
            aliases, m.value("body").toString(), alIdx, {});
        scanTimes.push_back(elapsedMs(t));
        totalAutoHits += ah.size();
    }
    double scanSum = 0;
    for (double x : scanTimes) scanSum += x;
    qInfo().noquote() << QStringLiteral(" 10. AutoLink buildIndex:       %1 ms (terms=%2, asciiBuckets=%3, cjkBuckets=%4)")
                             .arg(idxBuildMs, 0, 'f', 2)
                             .arg(alIdx.entries.size())
                             .arg(alIdx.asciiFirstWord.size())
                             .arg(alIdx.cjkPrefix2.size());
    qInfo().noquote() << QStringLiteral("     AutoLink scan x%1 frags:  avg=%2 ms, p95=%3 ms, max=%4 ms (hits=%5)")
                             .arg(scanSample)
                             .arg(scanTimes.empty() ? 0.0 : scanSum / scanTimes.size(), 0, 'f', 3)
                             .arg(percentile(scanTimes, 0.95), 0, 'f', 3)
                             .arg(percentile(scanTimes, 1.0), 0, 'f', 3)
                             .arg(totalAutoHits);

    // 11. GraphEngine layout + 60 simulation frames
    QVariantList gItems;
    const int gLimit = std::min<int>(graphMaxNodes, allFrags.size());
    gItems.reserve(gLimit);
    for (int i = 0; i < gLimit; ++i) {
        const auto m = allFrags[i].toMap();
        gItems.append(QVariantMap{
            {"id", m.value("id")},
            {"sid", m.value("sid")},
            {"title", m.value("title")},
            {"placementTitle", m.value("title")},
            {"body", m.value("body")},
            {"color", m.value("color")},
            {"aliases", m.value("aliases")}
        });
    }
    GraphEngine ge;
    t.restart();
    ge.setData(gItems, lib.allLinks().toVariantList());
    ge.reheat(1.0f);
    const double gBuildMs = elapsedMs(t);
    std::vector<double> frameTimes;
    frameTimes.reserve(60);
    for (int f = 0; f < 60; ++f) {
        t.restart();
        ge.step();
        frameTimes.push_back(elapsedMs(t));
    }
    double frameSum = 0;
    for (double x : frameTimes) frameSum += x;
    qInfo().noquote() << QStringLiteral(" 11. GraphEngine (%1 nodes):  setData=%2 ms (edges=%3), frame avg=%4 ms, max=%5 ms")
                             .arg(ge.nodes().size())
                             .arg(gBuildMs, 0, 'f', 2)
                             .arg(ge.edges().size())
                             .arg(frameSum / frameTimes.size(), 0, 'f', 3)
                             .arg(percentile(frameTimes, 1.0), 0, 'f', 3);
}

static int benchmarkVault(const QString &vaultPath) {
    QTemporaryDir realCopyDir;
    require(realCopyDir.isValid(), "benchmark temp dir");
    const QString realCopy = realCopyDir.path() + "/real-copy";
    Vault::copy(vaultPath, realCopy);
    benchmarkDataset("Real Converted Vault (Computer Science)", realCopy, 1000);

    // Build 10,000-fragment synthetic stress vault cloned from real vault
    QTemporaryDir stressDir;
    require(stressDir.isValid(), "stress temp dir");
    const QString stressPath = stressDir.path() + "/stress-10k";
    Vault::copy(vaultPath, stressPath);
    {
        Vault sv(stressPath);
        auto base = sv.load();
        auto expanded = base;
        const int targetTotal = 10000;
        const int existing = expanded.partDoc.size();
        const int toAdd = std::max(0, targetTotal - existing);
        const int docsToCreate = 40;
        const int perDoc = (toAdd + docsToCreate - 1) / docsToCreate;
        int created = 0;
        QStringList seedTitles;
        for (const auto &pid : expanded.allPartIds()) {
            const QString t = expanded.part(pid).title;
            if (!t.isEmpty()) seedTitles << t;
            if (seedTitles.size() >= 60) break;
        }
        if (seedTitles.isEmpty()) seedTitles << "CPU" << "RAM" << "TCP";

        for (int d = 0; d < docsToCreate && created < toAdd; ++d) {
            const QString docId = expanded.createDocument(QStringLiteral("Stress Doc %1").arg(d + 1), false);
            for (int k = 0; k < perDoc && created < toAdd; ++k) {
                const QString refA = seedTitles[created % seedTitles.size()];
                const QString refB = seedTitles[(created + 7) % seedTitles.size()];
                const QString body = QStringLiteral(
                    "- Synthetic stress note %1 explaining [[%2]] and [[%3]].\n"
                    "  - Mentions virtual memory, protocol stack, CPU registers, and 中断控制器.\n"
                    "  - Formula check: $E = mc^2$ and throughput ratio.").arg(created).arg(refA, refB);
                expanded.create(docId, QStringLiteral("Concept Node %1").arg(created), body, "text");
                ++created;
            }
        }
        QElapsedTimer st;
        st.start();
        sv.saveSync(base, expanded);
        qInfo().noquote() << QStringLiteral("\n[Setup] Generated 10k stress vault (%1 frags, %2 docs) saved in %3 ms")
                                 .arg(expanded.partDoc.size())
                                 .arg(expanded.order().size())
                                 .arg(elapsedMs(st), 0, 'f', 1);
    }
    benchmarkDataset("Synthetic 10,000-Fragment Stress Vault", stressPath, 1000);
    return 0;
}

static void sheetMergeAndProposalTests() {
    using folio::ai::mergeSheetContent;
    using folio::ai::parseSheetSections;

    // 1. Replace empty placeholder bullet inside target slot without disturbing siblings.
    const QString tplBody = "- define\n  - \n- describe\n  - Existing detail\n- use\n  - ";
    const QString filledDef = mergeSheetContent(tplBody, "define", "- Concise definition\n- Formula: $y=kx$");
    require(filledDef.contains("- define\n  - Concise definition\n  - Formula: $y=kx$\n- describe\n  - Existing detail"),
            "mergeSheetContent empty slot replacement");
    require(filledDef.contains("- use\n  - "), "mergeSheetContent preserved untouched sibling");

    // 2. Append to non-empty slot.
    const QString appendedDesc = mergeSheetContent(filledDef, "describe", "- Added note");
    require(appendedDesc.contains("- Existing detail\n  - Added note"), "mergeSheetContent append to non-empty slot");

    // 3. Create missing slot at the end.
    const QString addedSlot = mergeSheetContent(appendedDesc, "pro&con", "- Fast\n- Needs calibration");
    require(addedSlot.contains("- pro&con\n  - Fast\n  - Needs calibration"), "mergeSheetContent create missing slot");

    // 4. Parse sections accurately.
    const auto secs = parseSheetSections(addedSlot);
    require(secs.size() == 4, "parseSheetSections count");
    require(!secs[2].toMap().value("hasContent").toBool(), "parseSheetSections detects blank 'use'");
    require(secs[3].toMap().value("hasContent").toBool(), "parseSheetSections detects filled 'pro&con'");

    // 5. AiStore create_fragment + fill_sheet staleness + add_flashcards listing.
    QTemporaryDir dir;
    require(dir.isValid(), "temp dir for proposal tests");
    const auto vp = Vault::create(dir.path(), "提案测试");
    Vault v(vp);
    auto lib = v.load();
    const QString docId = lib.createDocument("TestDoc", false);
    const QString pid = lib.create(docId, "ADC", "- define\n  - \n- use\n  - sensor", "concept");
    const QString sid = lib.part(pid).segment;
    v.saveSync(v.load(), lib);
    lib = v.load();

    AiStore store;
    store.open(vp);
    AiProposal createProp;
    createProp.segmentId = "new:pdf:1:DAC";
    createProp.docId = docId;
    createProp.proposalType = "create_fragment";
    createProp.baseContentHash = "new";
    createProp.proposedTitle = "DAC";
    createProp.proposedBody = "- define\n  - Digital to Analog Converter";
    createProp.proposedPatch = QStringLiteral("{\"kind\":\"concept\",\"tags\":[\"analog\"],\"enableSheets\":true,\"initialSheet\":\"define\"}");
    createProp.rationale = "PDF breakdown";
    const QString cpId = store.createProposal(createProp);
    QString status, reason;
    require(store.acceptProposalInto(cpId, lib, &status, &reason) && status == "accepted",
            "create_fragment proposal accept: " + reason);
    bool foundDac = false;
    for (const auto &pId : lib.doc(docId).order) {
        if (lib.part(pId).title == "DAC") {
            foundDac = true;
            require(lib.part(pId).tags().contains("analog"), "create_fragment tags applied");
            require(lib.docSlice(docId)->ui.value("sheets").toObject().contains(pId), "create_fragment enableSheets applied");
        }
    }
    require(foundDac, "create_fragment created DAC");

    // fill_sheet staleness guard when human edits concurrently.
    const auto pNow = lib.part(pid);
    const QString oldHash = CacheIndex::fragmentContentHash(pNow.title, pNow.body, pNow.tags());
    AiProposal fillProp;
    fillProp.segmentId = sid;
    fillProp.docId = docId;
    fillProp.proposalType = "fill_sheet";
    fillProp.baseContentHash = oldHash;
    fillProp.proposedTitle = pNow.title;
    fillProp.proposedBody = mergeSheetContent(pNow.body, "define", "- Analog to Digital");
    const QString fpId = store.createProposal(fillProp);
    lib.update(docId, pid, pNow.title, "- define\n  - Human edited first\n- use\n  - sensor");
    const bool acceptedStale = store.acceptProposalInto(fpId, lib, &status, &reason);
    require(!acceptedStale && status == "stale", "fill_sheet staleness guard blocked overwrite");
    require(lib.part(pid).body.contains("Human edited first"), "human content untouched");

    // add_flashcards proposal creation & freshness check.
    AiProposal cardProp;
    cardProp.segmentId = sid;
    cardProp.docId = docId;
    cardProp.proposalType = "add_flashcards";
    cardProp.baseContentHash = "new";
    cardProp.proposedTitle = "ADC Cards";
    cardProp.proposedPatch = QStringLiteral("{\"deckTitle\":\"EEE\",\"cards\":[{\"front\":\"Q\",\"back\":\"A\"}]}");
    const QString fcId = store.createProposal(cardProp);
    AiProposal outP;
    require(store.checkProposalFreshness(fcId, lib, outP, status, &reason) && status == "fresh",
            "add_flashcards proposal fresh");

    qInfo() << "PASS sheetMergeAndProposalTests";
}

static void languageMirrorTests() {
    // Pure English note (even with LaTeX, comments, and asset URL) -> must detect "en"
    {
        const auto p = folio::ai::detectNoteLanguage(
            QStringLiteral("Successive Approximation Algorithm (SAA)"),
            QStringLiteral("<!-- chenxi:block id=x -->\n- define\n  - Converts $V_{in}$ in fixed $N$ steps ![fig](assets/abc.png)\n- explain\n  - Uses binary search over DAC levels."));
        require(p.code == QLatin1String("en"), "英文笔记应识别为 en");
        require(p.directive.contains(QLatin1String("English")), "英文语言指令应包含 English 强制约束");
    }
    // English title + sparse template shell + English PDF context -> "en"
    {
        const auto p = folio::ai::detectNoteLanguage(
            QStringLiteral("DMA Controller"),
            QStringLiteral("- define\n  - \n- use\n  - "),
            QStringLiteral("Direct memory access allows peripherals to transfer data directly to RAM without CPU intervention."));
        require(p.code == QLatin1String("en"), "英文标题+空模板+英文PDF应识别为 en");
    }
    // Pure Chinese note -> "zh"
    {
        const auto p = folio::ai::detectNoteLanguage(
            QStringLiteral("中断优先级分组"),
            QStringLiteral("- 定义\n  - 用于控制嵌套中断的抢占顺序与响应顺序。\n- 用法\n  - 配置寄存器实现快速响应。"));
        require(p.code == QLatin1String("zh"), "中文笔记应识别为 zh");
    }
    // Chinese note with technical acronyms (ADC/APB2/ADCCLK) -> still primarily "zh"
    {
        const auto p = folio::ai::detectNoteLanguage(
            QStringLiteral("ADC 时钟配置"),
            QStringLiteral("- define\n  - 通过预分频器将 APB2 时钟分频得到 ADCCLK，满足最大频率限制。"));
        require(p.code == QLatin1String("zh"), "含英文术语缩写的中文笔记应识别为 zh");
    }
    // Truly bilingual note (mixed English explanation + Chinese notes) -> "bilingual"
    {
        const auto p = folio::ai::detectNoteLanguage(
            QStringLiteral("ADC Clock Configuration"),
            QStringLiteral("- define\n  - Divides APB2 clock via prescaler.\n  - 通过预分频器分频得到采样时钟，注意不要超过最大频率限制。"));
        require(p.code == QLatin1String("bilingual"), "中英混排笔记应识别为 bilingual");
    }
    qInfo() << "PASS languageMirrorTests";
}

static void dsmlParserTests() {
    // Real DeepSeek full-width DSML tool invocation leaked in content (matches screenshot 4)
    const QString rawFull = QStringLiteral(
        "我先检索一下相关笔记：\n"
        "<｜DSML｜calls>\n"
        "<｜DSML｜invoke name=\"search_vault\">\n"
        "<｜DSML｜parameter name=\"limit\" string=\"false\">10</｜DSML｜parameter>\n"
        "<｜DSML｜parameter name=\"query\" string=\"true\">Interrupt</｜DSML｜parameter>\n"
        "</｜DSML｜invoke>\n"
        "<｜DSML｜invoke name=\"open_study_quiz\">\n"
        "<｜DSML｜parameter name=\"count\" string=\"false\">2</｜DSML｜parameter>\n"
        "<｜DSML｜parameter name=\"fullscreen\" string=\"false\">true</｜DSML｜parameter>\n"
        "<｜DSML｜parameter name=\"format_pref\" string=\"true\">mixed</｜DSML｜parameter>\n"
        "</｜DSML｜invoke>\n"
        "</｜DSML｜calls>");
    const auto calls = folio::ai::parseDsmlToolCalls(rawFull);
    require(calls.size() == 2, "DSML 应解析出 2 个工具调用");
    const auto c0 = calls[0].toObject().value("function").toObject();
    require(c0.value("name").toString() == QLatin1String("search_vault"), "DSML 第 1 个函数名正确");
    const auto a0 = QJsonDocument::fromJson(c0.value("arguments").toString().toUtf8()).object();
    require(a0.value("limit").isDouble() && a0.value("limit").toInt() == 10, "DSML string=false 数字参数应为整数");
    require(a0.value("query").toString() == QLatin1String("Interrupt"), "DSML string=true 字符串参数正确");

    const auto c1 = calls[1].toObject().value("function").toObject();
    require(c1.value("name").toString() == QLatin1String("open_study_quiz"), "DSML 第 2 个函数名正确");
    const auto a1 = QJsonDocument::fromJson(c1.value("arguments").toString().toUtf8()).object();
    require(a1.value("count").toInt() == 2 && a1.value("fullscreen").isBool() && a1.value("fullscreen").toBool(),
            "DSML boolean/int 参数解析正确");

    const QString cleaned = folio::ai::stripDsmlMarkup(rawFull);
    require(!cleaned.contains(QLatin1String("DSML")) && cleaned == QStringLiteral("我先检索一下相关笔记："),
            "DSML 清理后不应残留标记");

    // ASCII pipe variant + truncated tail
    const QString rawAscii = QStringLiteral("好的<|DSML|calls><|DSML|invoke name=\"get_fragment\"><|DSML|parameter name=\"id_or_title\" string=\"true\">DMA");
    const QString cleanedAscii = folio::ai::stripDsmlMarkup(rawAscii);
    require(!cleanedAscii.contains(QLatin1String("DSML")) && cleanedAscii == QStringLiteral("好的"),
            "截断的 ASCII DSML 标记也必须被彻底清除");
    qInfo() << "PASS dsmlParserTests";
}

static void quizNormalizationTests() {
    // 1. Standard array with redundant prefixes
    {
        const QJsonObject qo{
            {"options", QJsonArray{"A. Bit depth", "B) Sampling rate", "C、Nyquist frequency", "D: Quantization noise"}}
        };
        const auto res = folio::ai::normalizeQuizOptions(qo, QStringLiteral("Which parameter sets bits per sample?"));
        require(res.options.size() == 4 && res.options[0] == QLatin1String("Bit depth") &&
                res.options[3] == QLatin1String("Quantization noise"), "标准选项数组前缀清理");
    }
    // 2. Object-keyed choices {"A": ..., "B": ...}
    {
        const QJsonObject qo{
            {"choices", QJsonObject{{"B", "Interrupt"}, {"A", "Polling"}, {"C", "DMA"}, {"D", "ADC"}}}
        };
        const auto res = folio::ai::normalizeQuizOptions(qo, QStringLiteral("Pick the lowest CPU overhead transfer method:"));
        require(res.options.size() == 4 && res.options[0] == QLatin1String("Polling") &&
                res.options[2] == QLatin1String("DMA"), "对象型 choices 应按 A-D 排序提取");
    }
    // 3. Embedded options inside prompt text
    {
        const QJsonObject qo{};
        const QString prompt = QStringLiteral("Which determines how many bits represent a sample?\nA. Bit depth\nB. Bandwidth\nC. Slew rate\nD. Clock skew");
        const auto res = folio::ai::normalizeQuizOptions(qo, prompt);
        require(res.options.size() == 4 && res.options[0] == QLatin1String("Bit depth") &&
                !res.prompt.contains(QLatin1String("A. Bit depth")), "题干内嵌选项应自动剥离提取");
    }
    qInfo() << "PASS quizNormalizationTests";
}

static void knowledgeAndWizardTests() {
    // Top-2 rejects hallucinated IDs, deduplicates, caps at 2
    {
        const QString raw = QStringLiteral("{\"recommendations\":[{\"id\":\"c1\",\"reason\":\"从属细分\"},{\"id\":\"fake\",\"reason\":\"幻觉\"},{\"id\":\"c1\",\"reason\":\"重复\"},{\"id\":\"c2\",\"reason\":\"对比概念\"},{\"id\":\"c3\",\"reason\":\"多余\"}]}");
        const auto recs = folio::ai::validateKnowledgeTop2(raw, {"c1", "c2", "c3"});
        require(recs.size() == 2 && recs[0].toMap().value("id").toString() == QLatin1String("c1") &&
                recs[1].toMap().value("id").toString() == QLatin1String("c2"), "Top-2 推荐应过滤幻觉并上限 2 条");
    }
    // Placement validates real anchor ID & side fallback
    {
        const QString raw = QStringLiteral("{\"anchorId\":\"a1\",\"side\":\"diagonal\",\"reason\":\"属于该模块\"}");
        const auto pl = folio::ai::validateKnowledgePlacement(raw, {"a1", "a2"});
        require(pl.value("anchorId").toString() == QLatin1String("a1") &&
                pl.value("side").toString() == QLatin1String("right"), "落位建议应校验锚点并规整非法方位");
        require(folio::ai::validateKnowledgePlacement(raw, {"a2"}).isEmpty(), "不存在的锚点应被丢弃");
    }
    // Template grill both question & final draft
    {
        const QString qRaw = QStringLiteral("{\"done\":false,\"round\":1,\"totalHint\":4,\"question\":\"你主要记哪类资料？\",\"why\":\"决定核心槽位\",\"options\":[\"工科硬件（推荐）\",\"纯数学推导\",\"论文精读\"]}");
        const auto qr = folio::ai::validateTemplateGrill(qRaw);
        require(qr.value("ok").toBool() && !qr.value("done").toBool() && qr.value("options").toList().size() == 3, "Grill 问题解析");

        const QString dRaw = QStringLiteral("{\"done\":true,\"summary\":\"工科精炼模板\",\"template\":{\"name\":\"硬件协议\",\"sheets\":[\"定义\",\"寄存器\",\"时序\"],\"persona\":\"保留英文术语\",\"slotPrompts\":{\"寄存器\":\"列出关键位域\"}}}");
        const auto dr = folio::ai::validateTemplateGrill(dRaw);
        require(dr.value("ok").toBool() && dr.value("done").toBool() &&
                dr.value("template").toMap().value("sheets").toList().size() == 3, "Grill 模板草案解析");
    }
    qInfo() << "PASS knowledgeAndWizardTests";
}

static void cardKeyLinesTests() {
    QHash<QString, QSet<int>> valid;
    valid.insert(QStringLiteral("p1"), {0, 2, 4, 6, 8});
    valid.insert(QStringLiteral("p2"), {1, 3});
    const QString raw = QStringLiteral(
        "{\"cards\":["
        "{\"id\":\"p1\",\"lines\":[8,2,99,2,4,0,6]},"
        "{\"id\":\"hallucinated\",\"lines\":[1,2]},"
        "{\"id\":\"p2\",\"lines\":[3]}"
        "]}");
    const auto res = folio::ai::validateCardKeyLines(raw, valid);
    require(res.size() == 2 && !res.contains(QStringLiteral("hallucinated")), "应过滤不存在的卡片 ID");
    const auto p1 = res.value(QStringLiteral("p1")).toList();
    require(p1.size() == 4 && p1[0].toInt() == 0 && p1[1].toInt() == 2 && p1[2].toInt() == 4 && p1[3].toInt() == 6,
            "应去重、剔除越界、升序排列并上限 4 行");
    const auto p2 = res.value(QStringLiteral("p2")).toList();
    require(p2.size() == 1 && p2[0].toInt() == 3, "p2 单行提取正确");
    qInfo() << "PASS cardKeyLinesTests";
}

static void hybridRrfTests() {
    const QStringList fts{"s1", "s2", "s3"};
    const QStringList vec{"s2", "s4", "s1"};
    const auto fused = folio::ai::fuseHybridRanks(fts, vec, 4);
    require(fused.size() == 4, "RRF 应返回 4 条合并结果");
    require(fused[0].id == QLatin1String("s2") && fused[0].source == QLatin1String("hybrid"), "双路命中 s2 应排第一");
    require(fused[1].id == QLatin1String("s1") && fused[1].source == QLatin1String("hybrid"), "双路命中 s1 应排第二");
    bool sawVec = false;
    for (const auto &h : fused) if (h.id == QLatin1String("s4") && h.source == QLatin1String("vector")) sawVec = true;
    require(sawVec, "仅向量命中的 s4 应保留 source=vector");
    qInfo() << "PASS hybridRrfTests";
}

static void graphSemanticTests() {
    auto normVec = [](std::initializer_list<float> raw) {
        std::vector<float> v(raw);
        double sq = 0.0;
        for (float x : v) sq += double(x) * double(x);
        const float n = float(std::sqrt(std::max(1e-12, sq)));
        for (float &x : v) x /= n;
        return v;
    };

    // Build 2 clear clusters (A: x~1, B: y~1) + 1 unlinked orphan near A + 1 shell + 1 doubt + 1 existing link
    QVariantList items{
        QVariantMap{{"id", "a1"}, {"sid", "sa1"}, {"docId", "d1"}, {"title", "A1"}, {"body", "substantive text for cluster alpha one"}},
        QVariantMap{{"id", "a2"}, {"sid", "sa2"}, {"docId", "d1"}, {"title", "A2"}, {"body", "substantive text for cluster alpha two"}},
        QVariantMap{{"id", "a3"}, {"sid", "sa3"}, {"docId", "d1"}, {"title", "A3"}, {"body", "substantive text for cluster alpha three ??why"}},
        QVariantMap{{"id", "a_iso"}, {"sid", "saiso"}, {"docId", "d1"}, {"title", "A_Orphan"}, {"body", "orphan belonging semantically to alpha cluster"}},
        QVariantMap{{"id", "b1"}, {"sid", "sb1"}, {"docId", "d1"}, {"title", "B1"}, {"body", "substantive text for cluster beta one"}},
        QVariantMap{{"id", "b2"}, {"sid", "sb2"}, {"docId", "d1"}, {"title", "B2"}, {"body", "substantive text for cluster beta two"}},
        QVariantMap{{"id", "b3"}, {"sid", "sb3"}, {"docId", "d1"}, {"title", "B3"}, {"body", "- define\n  - \n- describe\n  - \n- use\n  - "}}
    };
    QVariantList links{
        QVariantMap{{"a", "sa1"}, {"b", "sa2"}, {"kind", "wiki"}},
        QVariantMap{{"a", "sb1"}, {"b", "sb2"}, {"kind", "wiki"}}
    };

    std::vector<folio::GraphVectorEntry> vecs{
        {"sa1", "d1", "Doc1", "a1", "A1", normVec({0.98f, 0.05f, 0.10f, 0.0f})},
        {"sa2", "d1", "Doc1", "a2", "A2", normVec({0.96f, 0.08f, 0.12f, 0.0f})},
        {"sa3", "d1", "Doc1", "a3", "A3", normVec({0.97f, 0.04f, 0.14f, 0.0f})},
        {"saiso", "d1", "Doc1", "a_iso", "A_Orphan", normVec({0.95f, 0.06f, 0.11f, 0.0f})},
        {"sb1", "d1", "Doc1", "b1", "B1", normVec({0.05f, 0.98f, 0.08f, 0.0f})},
        {"sb2", "d1", "Doc1", "b2", "B2", normVec({0.08f, 0.96f, 0.10f, 0.0f})},
        {"sb3", "d1", "Doc1", "b3", "B3", normVec({0.06f, 0.97f, 0.09f, 0.0f})},
        // Cross-document bridge target in d2 strongly matching A1
        {"s_other", "d2", "Doc2", "x1", "CrossDocAlpha", normVec({0.98f, 0.04f, 0.11f, 0.0f})}
    };

    // 1. Check orphan distance WITHOUT soft clustering
    GraphEngine gOff;
    gOff.setSoftClusterEnabled(false);
    gOff.setData(items, links);
    gOff.setSemanticVectors(vecs, {}, {});
    gOff.reheat(1.0f);
    gOff.warmUp(140);
    const auto &noIso = gOff.nodes()[static_cast<size_t>(gOff.indexOf("a_iso"))];
    const auto &noA1 = gOff.nodes()[static_cast<size_t>(gOff.indexOf("a1"))];
    const float distOff = std::hypot(noIso.x - noA1.x, noIso.y - noA1.y);

    // 2. Check WITH soft clustering + dismissed pair
    GraphEngine gOn;
    gOn.setSoftClusterEnabled(true);
    gOn.setData(items, links);
    QSet<QString> dismissed{QStringLiteral("sa1|sa3")};
    QHash<QString, float> weak{{"b1", 0.7f}};
    gOn.setSemanticVectors(vecs, dismissed, weak);
    gOn.reheat(1.0f);
    gOn.warmUp(140);

    const int iA1 = gOn.indexOf("a1");
    const int iA3 = gOn.indexOf("a3");
    const int iIso = gOn.indexOf("a_iso");
    const int iB1 = gOn.indexOf("b1");
    const int iB3 = gOn.indexOf("b3");
    const auto &nIso = gOn.nodes()[static_cast<size_t>(iIso)];
    const auto &nA1 = gOn.nodes()[static_cast<size_t>(iA1)];
    const auto &nA3 = gOn.nodes()[static_cast<size_t>(iA3)];
    const auto &nB1 = gOn.nodes()[static_cast<size_t>(iB1)];
    const auto &nB3 = gOn.nodes()[static_cast<size_t>(iB3)];
    const float distOn = std::hypot(nIso.x - nA1.x, nIso.y - nA1.y);

    require(gOn.hasEmbeddings(), "semantic vectors should activate hasEmbeddings");
    require(nB3.isShell && !nA1.isShell, "shell detection should flag empty Sheet template B3");
    require(nA3.doubtCount == 1 && nA3.weakness > 0.2f, "doubtCount/weakness detection failed on A3");
    require(nB1.weakness >= 0.65f, "external weakness map not applied to B1");
    require(nIso.hasSoftAnchor && distOn < distOff,
            QString("orphan homing should pull A_Orphan closer (on=%1, off=%2)").arg(distOn).arg(distOff));

    // Missing links: A1 must NOT suggest already-linked A2 or dismissed A3, MUST suggest A_Orphan
    bool sawA2 = false, sawA3 = false, sawIso = false;
    for (const auto &ge : gOn.ghostEdgesFor(iA1)) {
        if (ge.b == gOn.indexOf("a2")) sawA2 = true;
        if (ge.b == iA3) sawA3 = true;
        if (ge.b == iIso) sawIso = true;
    }
    require(!sawA2 && !sawA3 && sawIso, "missing-link discovery violated linked/dismissed filtering");

    // Semantic clustering: A1 and A_Orphan share cluster, B1 in another cluster
    require(gOn.clusters().size() >= 2, "expected at least 2 semantic clusters");
    require(nA1.clusterId == nIso.clusterId && nA1.clusterId != nB1.clusterId,
            "label propagation clustering failed to separate alpha & beta clusters");

    // Cross-document bridge detection: A1 bridges to CrossDocAlpha in d2
    require(nA1.bridgeCount >= 1 && gOn.bridgesFor(iA1).front().partId == QLatin1String("x1"),
            "cross-document bridge detection failed");

    qInfo() << "PASS GraphEngine semantic CSLS/orphan/cluster/shell/bridge tests: clusters="
            << gOn.clusters().size() << "distOn=" << distOn << "distOff=" << distOff
            << "bridgesA1=" << nA1.bridgeCount;
}

static int verifyGraphSem(const QString &vaultPath) {
    auto outLine = [](const QString &s) {
        const QByteArray u8 = s.toUtf8();
        fwrite(u8.constData(), 1, size_t(u8.size()), stdout);
        fputc('\n', stdout);
        fflush(stdout);
    };
    Vault v(vaultPath);
    const auto lib = v.load();
    folio::AiStore aiStore;
    aiStore.open(vaultPath);
    const QString modelId = QStringLiteral("multilingual-e5-small-int8");
    const auto rawEmbs = aiStore.allEmbeddings(modelId);
    std::vector<folio::GraphVectorEntry> vecs;
    vecs.reserve(static_cast<size_t>(rawEmbs.size()));
    for (const auto &em : rawEmbs) {
        const QString ownerPid = lib.owners.value(em.segmentId);
        if (ownerPid.isEmpty() || !lib.hasPart(ownerPid)) continue;
        const QString dId = lib.documentOf(ownerPid);
        const auto p = lib.part(ownerPid);
        folio::GraphVectorEntry ve;
        ve.sid = em.segmentId;
        ve.docId = dId;
        ve.docTitle = lib.hasDoc(dId) ? lib.doc(dId).title : dId;
        ve.partId = ownerPid;
        ve.title = p.title;
        ve.vec.resize(static_cast<size_t>(em.dims));
        std::memcpy(ve.vec.data(), em.vectorBlob.constData(), static_cast<size_t>(em.vectorBlob.size()));
        vecs.push_back(std::move(ve));
    }

    // Pick largest document in vault (e.g. microcontroller)
    QString targetDoc;
    int maxFrags = 0;
    for (const auto &dId : lib.order()) {
        const int sz = lib.doc(dId).order.size();
        if (sz > maxFrags) { maxFrags = sz; targetDoc = dId; }
    }
    const auto *ds = lib.docSlice(targetDoc);
    QVariantList items;
    for (const auto &pid : ds->doc.order) {
        const auto p = lib.part(pid);
        items.append(QVariantMap{
            {"id", pid}, {"sid", p.segment}, {"docId", targetDoc},
            {"title", p.title}, {"body", p.body}
        });
    }
    GraphEngine ge;
    ge.setData(items, lib.allLinks().toVariantList());
    QElapsedTimer t;
    t.start();
    ge.setSemanticVectors(vecs, {}, {});
    const qint64 semMs = t.elapsed();

    int totalGhosts = 0;
    QStringList shellTitles;
    for (int i = 0; i < static_cast<int>(ge.nodes().size()); ++i) {
        totalGhosts += static_cast<int>(ge.ghostEdgesFor(i).size());
        if (ge.nodes()[static_cast<size_t>(i)].isShell && shellTitles.size() < 12) {
            shellTitles << ge.nodes()[static_cast<size_t>(i)].label;
        }
    }
    outLine(QStringLiteral("GRAPH SEM DOC=%1 (%2) nodes=%3 edges=%4 vecs=%5 computeMs=%6")
        .arg(ds->doc.title, targetDoc).arg(ge.nodes().size()).arg(ge.edges().size())
        .arg(vecs.size()).arg(semMs));
    outLine(QStringLiteral("CLUSTERS=%1 | SHELLS=%2 (sample: %3) | GHOST_LINKS=%4 | BRIDGE_NODES=%5")
        .arg(ge.clusters().size()).arg(ge.shellCount()).arg(shellTitles.join(QStringLiteral(", ")))
        .arg(totalGhosts).arg(ge.bridgeNodeCount()));
    for (const auto &c : ge.clusters()) {
        outLine(QStringLiteral("  Cluster #%1 [%2] count=%3 shells=%4")
            .arg(c.id).arg(c.label).arg(c.memberIndices.size()).arg(c.shellCount));
    }
    int shown = 0;
    for (int i = 0; i < static_cast<int>(ge.nodes().size()) && shown < 5; ++i) {
        const auto &nd = ge.nodes()[static_cast<size_t>(i)];
        if (nd.bridgeCount > 0) {
            const auto &b0 = ge.bridgesFor(i).front();
            outLine(QStringLiteral("  Bridge: %1 <-> [%2] %3 (cos=%4)")
                .arg(nd.label, b0.docTitle, b0.title).arg(b0.rawCos, 0, 'f', 4));
            ++shown;
        }
    }
    return 0;
}

static int verifyEmbed(const QString &vaultPath, const QString &embedDir, bool forceAll = false) {
    auto outLine = [](const QString &s) {
        const QByteArray u8 = s.toUtf8();
        fwrite(u8.constData(), 1, size_t(u8.size()), stdout);
        fputc('\n', stdout);
        fflush(stdout);
    };
    folio::OnnxEmbedder embedder;
    QElapsedTimer initTimer;
    initTimer.start();
    if (!embedder.initialize(embedDir)) {
        outLine(QStringLiteral("EMBED INIT FAILED: %1").arg(embedder.statusMessage()));
        return 1;
    }
    outLine(QStringLiteral("EMBED READY: %1 | initMs=%2 | dims=%3")
        .arg(embedder.statusMessage()).arg(initTimer.elapsed()).arg(embedder.dims()));

    Vault v(vaultPath);
    const auto lib = v.load();
    folio::AiStore aiStore;
    aiStore.open(vaultPath);

    QMap<QString, QString> hashes;
    QHash<QString, QString> titleBySid;
    QHash<QString, QString> bodyBySid;
    for (auto it = lib.owners.cbegin(); it != lib.owners.cend(); ++it) {
        const auto p = lib.part(it.value());
        if (p.reference || (p.title.trimmed().isEmpty() && p.body.trimmed().isEmpty())) continue;
        const QString h = folio::CacheIndex::fragmentContentHash(p.title, p.body, p.tags());
        hashes.insert(p.segment, h);
        titleBySid.insert(p.segment, p.title);
        bodyBySid.insert(p.segment, p.body);
    }

    const QStringList targets = forceAll ? hashes.keys() : aiStore.staleEmbeddingSegments(embedder.modelId(), hashes);
    QElapsedTimer buildTimer;
    buildTimer.start();
    int embeddedNow = 0;
    for (const auto &sid : targets) {
        const QByteArray vec = embedder.embedPassage(titleBySid.value(sid), bodyBySid.value(sid), 256);
        if (vec.isEmpty()) continue;
        aiStore.putEmbedding(sid, embedder.modelId(), embedder.dims(), hashes.value(sid), vec);
        ++embeddedNow;
    }
    const qint64 buildMs = buildTimer.elapsed();
    outLine(QStringLiteral("EMBED INDEXED: total=%1 | computedNow=%2 | ms=%3 | avgMsPerFrag=%4")
        .arg(hashes.size()).arg(embeddedNow).arg(buildMs)
        .arg(embeddedNow ? (double(buildMs) / embeddedNow) : 0.0, 0, 'f', 2));

    const QStringList testQueries{
        QStringLiteral("如何防止信号混叠失真"),
        QStringLiteral("How to prevent signal aliasing?"),
        QStringLiteral("不用CPU直接把外设数据搬运到内存"),
        QStringLiteral("通过分频器控制ADC时钟"),
        QStringLiteral("How to divide APB2 clock with prescaler for ADC?")
    };
    const QStringList watchTitles{
        QStringLiteral("anti-aliasing filter"),
        QStringLiteral("aliasing"),
        QStringLiteral("ADC Clock Configuration"),
        QStringLiteral("DMA")
    };
    for (const auto &q : testQueries) {
        QElapsedTimer qt;
        qt.start();
        const QByteArray qv = embedder.embedQuery(q, 128);
        const auto allHits = aiStore.searchCosine(embedder.modelId(), qv, hashes.size());
        const qint64 qMs = qt.elapsed();
        outLine(QStringLiteral("QUERY: %1 (ms=%2)").arg(q).arg(qMs));
        for (int i = 0; i < std::min<int>(5, allHits.size()); ++i) {
            const auto hm = allHits[i].toMap();
            const QString sid = hm.value("segmentId").toString();
            outLine(QStringLiteral("  #%1 %2  %3")
                .arg(i + 1)
                .arg(hm.value("score").toDouble(), 0, 'f', 4)
                .arg(titleBySid.value(sid)));
        }
        for (int i = 0; i < allHits.size(); ++i) {
            const auto hm = allHits[i].toMap();
            const QString t = titleBySid.value(hm.value("segmentId").toString());
            for (const auto &w : watchTitles) {
                if (t.compare(w, Qt::CaseInsensitive) == 0) {
                    outLine(QStringLiteral("  [WATCH rank #%1/%2] %3  %4")
                        .arg(i + 1).arg(allHits.size())
                        .arg(hm.value("score").toDouble(), 0, 'f', 4)
                        .arg(t));
                }
            }
        }
    }
    return 0;
}

int main(int argc, char **argv) {
    QCoreApplication app(argc, argv);
    try {
        const auto args = app.arguments();
        if (args.size() >= 3 && args[1] == "--verify-cache") {
            return verifyCache(args[2]);
        }
        if (args.size() >= 3 && args[1] == "--verify-graph-sem") {
            return verifyGraphSem(args[2]);
        }
        if (args.size() >= 4 && args[1] == "--verify-embed") {
            const bool force = (args.size() >= 5 && args[4] == "--force");
            return verifyEmbed(args[2], args[3], force);
        }
        if (args.size() >= 3 && args[1] == "--verify-ai") {
            return verifyAi(args[2]);
        }
        if (args.size() >= 3 && args[1] == "--benchmark-vault") {
            return benchmarkVault(args[2]);
        }
        if (args.size() >= 3 && args[1] == "--verify-migrate") {
            const QString ini = args.size() >= 4 ? args[3] : QString();
            const QString prof = args.size() >= 5 ? args[4] : QString();
            return verifyMigrate(args[2], ini, prof);
        }
        const QString path = args.at(1);
        Vault v(path);
        auto original = v.load(), w = original;
        require(v.isV2(), "seed vault did not migrate to v2");
        {
            auto sample = original;
            auto src = sample.createDocument("切片原文", false), dest = sample.createDocument("切片导出", false);
            QString body = "首段必须保留。\n- 选中的一行\n$$x^2+y^2$$\n![图](assets/rotation-steps.svg)\n尾段必须保留。";
            auto card = sample.create(src, "原文标题", body, "text");
            auto ref = sample.reference(dest, sample.part(card).segment);
            sample.setSlice(dest, ref, 1);
            sample.mutatePart(ref, true).setContext("本篇场景备注");
            auto before = sample.encode();
            QTemporaryDir out;
            require(out.isValid(), "创建独立导出目录失败");
            auto md = v.exportNote(sample, dest, out.path(), QJsonArray{Json{{"id", ref}}});
            QFile input(md);
            require(input.open(QIODevice::ReadOnly), "读取导出结果");
            auto text = QString::fromUtf8(input.readAll());
            qInfo() << "slice regression: body chars" << body.size() << "export chars" << text.size()
                    << "attachment" << QFileInfo::exists(QFileInfo(md).path() + "/assets/rotation-steps.svg");
            require(text.contains("## 原文标题\n\n" + body) && text.contains("本篇场景备注") && text.contains("引用自《切片原文》")
                    && QFileInfo::exists(QFileInfo(md).path() + "/assets/rotation-steps.svg") && sample.encode() == before,
                    "sliced reference lost source content, asset, context or source attribution");
            qInfo() << "PASS R5.1 sliced reference keeps full Markdown, attachment, origin and context";
            auto pos = sample.meta("placements", ref);
            pos.remove("sliceAnchor");
            pos["slice"] = "选中的一行";
            sample.setMeta("placements", ref, pos);
            auto legacy = Library::decode(sample.encode());
            require(legacy.meta("placements", ref)["sliceAnchor"].toObject()["line"] == 1, "旧切片解析");
            legacy.update(src, card, "原文标题", "首段必须保留。\n$$x^2+y^2$$\n![图](assets/rotation-steps.svg)\n尾段必须保留。");
            require(!legacy.meta("placements", ref).contains("sliceAnchor") && !legacy.meta("placements", ref).contains("slice"), "删行后应退回整卡");
            const auto sheet = sample.createDocument("相位", true);
            sample.mutateDoc(sheet, true).doc.header += "\n\n来自描述";
            auto first = sample.referenceConcept(dest, sheet);
            auto def = sample.doc(sheet).order.first();
            require(sample.part(def).body == "来自描述" && sample.part(def).segment == sample.part(first).segment, "概念描述未建成主定义");
            const auto second = sample.createDocument("角度", true);
            const auto firstSense = sample.create(second, "第一义项", "首个", "text");
            const auto fallback = sample.referenceConcept(dest, second);
            require(sample.part(fallback).segment == sample.part(firstSense).segment, "缺主定义未选首义项");
            const auto mainId = sample.create(second, "角度", "主定义", "text");
            auto used = sample.referenceConcept(dest, second);
            require(sample.part(used).segment == sample.part(mainId).segment, "未优先主定义");
            auto saved = sample.encode();
            bool rejected = false;
            try { sample.referenceConcept(dest, src); } catch (...) { rejected = true; }
            require(rejected && saved == sample.encode(), "无效概念产生了写入");
            qInfo() << "PASS legacy slice cleanup, concept definition, fallback, empty concept and invalid selection";
        }
        const QString d = "position-reading", id = "p-position-question", pic = "p-position-rotation", vec = "p-position-vector";
        for (const auto &key : w.encode().keys()) {
            if (!key.endsWith(".md")) continue;
            QFile input(path + "/" + key);
            input.open(QIODevice::ReadOnly);
            require(input.readAll() == w.encode()[key], "Markdown 读写不一致 " + key);
        }
        require(w.part("p-cross").reference && w.stack(d, vec).size() == 2, "引用或堆栈");
        auto initial = w.meta("placements", id);
        w.move(d, id, 109, 206, true);
        require(w.meta("placements", id)["x"] == initial["x"], "散点位置泄漏");
        w.move(d, id, 132, 70, false);
        w.join(d, pic, vec, 1);
        require(w.stack(d, vec).at(1) == pic, "组内插入");
        v.save(original, w);
        auto reopened = v.load();
        require(reopened.stack(d, vec) == w.stack(d, vec), "拼接重开");
        w.split(d, pic);
        w.update(d, id, w.part(id).title, "$$\\frac{1}{2}$$\n<!-- chenxi:block literal example -->");
        auto c = w.createDocument("向量", true);
        w.create(c, "内积", "含有 [[自注意力]]", "text");
        w.mutateManifest().extra["preserveUnknown"] = Json{{"key", 42}};
        v.save(reopened, w);
        auto result = v.load();
        require(result.part(id).body == w.part(id).body && result.stack(d, pic).size() == 1
                && result.meta("placements", id)["scatterPos"].toObject()["y"] == 206
                && result.manifest->extra["preserveUnknown"].toObject()["key"] == 42, "编辑重开");
        require(v.asset("assets/../documents/inbox.md").isEmpty(), "越界路径");
        Vault stale(path);
        auto old = stale.load();
        w.create(d, "新卡", "草稿", "text");
        v.save(result, w);
        bool refused = false;
        try { stale.save(old, original); } catch (...) { refused = true; }
        require(refused, "未拒绝过期写入");
        v.save(w, result);
        require(v.load().partDoc.size() == result.partDoc.size(), "撤销失败");
        auto tmp = result;
        auto doc = tmp.createDocument("空白文档", false);
        tmp.rename(doc, "写作导出");
        auto r = tmp.reference(doc, tmp.part(id).segment);
        tmp.mutatePart(r, true).setContext("新场景\n<!-- chenxi:context -->");
        auto card = tmp.create(doc, "图片", "![步骤](assets/rotation-steps.svg) [[自注意力#概念]]", "image");
        tmp.mutatePart(card, true).setTags({"神经 网络", "测试"});
        tmp.touchConcepts(card);
        v.save(result, tmp);
        auto loaded = v.load();
        require(loaded.part(r).context() == tmp.part(r).context() &&
                loaded.part(card).tags() == QStringList{"神经 网络", "测试"}, "标签和说明重开");
        QTemporaryDir exported;
        auto md = v.exportNote(loaded, doc, exported.path());
        QFile file(md);
        require(file.open(QIODevice::ReadOnly) && file.readAll().contains("新场景") &&
                QFileInfo::exists(QFileInfo(md).path() + "/assets/rotation-steps.svg"), "导出附件");
        bool blocked = false;
        try { loaded.remove(d, id); } catch (...) { blocked = true; }
        require(blocked, "不可移除有引用的源块");
        loaded.removeDocument(doc);
        v.save(tmp, loaded);
        require(!v.load().hasDoc(doc) && v.load().hasPart(id), "文档移除");
        v.save(loaded, result);
        durability();
        damage();
        stage1Tests();
        stage2Tests();
        stage3Tests();
        autoLinkFilterTests();
        sheetMergeAndProposalTests();
        languageMirrorTests();
        dsmlParserTests();
        quizNormalizationTests();
        knowledgeAndWizardTests();
        cardKeyLinesTests();
        hybridRrfTests();
        graphEngineTests();
        graphSemanticTests();
        qInfo() << "PASS ALL Stage 1 + Stage 2 + Stage 3 + GraphEngine tests";
    } catch (std::exception &e) { qCritical() << e.what(); return 1; }
    return 0;
}
