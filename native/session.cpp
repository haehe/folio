#include "session.h"
#include "core/ai_store.h"
#include "core/cache_index.h"
#include "core/drafts.h"
#include "core/crop.h"
#include <QBuffer>
#include <QSaveFile>
#include <QScopedValueRollback>
#include <QLockFile>
#include <QImageReader>
#include <QTimer>
#include <QCoreApplication>
#include <QCryptographicHash>
#include <QRegularExpression>
#include <QClipboard>
#include <QGuiApplication>
#include <QSettings>
#include <QStandardPaths>
#include <QSet>
#include <QQueue>
#include <QJsonDocument>
#include <QMetaObject>
#include <algorithm>

using namespace folio;

static bool isInteractiveApp() {
    return QCoreApplication::applicationName() == "FolioNative" &&
           !qEnvironmentVariableIsSet("FOLIO_TEST_LIFECYCLE");
}

bool Session::ocrAvailable() const {
    QDir base(QCoreApplication::applicationDirPath());
    QDir m(modelFolder);
    return base.exists("FolioOCR.exe") && m.exists("encoder_model.onnx") &&
           m.exists("decoder_model.onnx") && m.exists("tokenizer.json");
}

bool Session::chooseModel(QUrl dir) {
    auto path = dir.isEmpty() ? QCoreApplication::applicationDirPath() + "/ocr" : dir.toLocalFile();
    QDir m(path);
    if (queued() || path.isEmpty() || !m.exists("encoder_model.onnx") ||
        !m.exists("decoder_model.onnx") || !m.exists("tokenizer.json")) {
        emit failed("模型目录需包含编码器、解码器和 tokenizer.json，且当前无识别任务");
        return false;
    }
    modelFolder = m.absolutePath();
    QTimer::singleShot(0, this, [this, generation = libraryEpoch] { if (generation == libraryEpoch) resumeOcr(); });
    QSettings().setValue("ocr/models", modelFolder);
    emit modelChanged();
    return true;
}

void Session::copyText(QString value) {
    clipboard = value;
    if (isInteractiveApp())
        QGuiApplication::clipboard()->setText(value);
    emit notice("已复制到剪贴板，拖到画布可直接摘录");
}

void Session::copyCrop(const QString &asset, Json source) {
    const bool formula = !source.isEmpty();
    if (formula) {
        clips[asset] = std::move(source);
        const auto ready = clipResults.value(asset);
        if (autoPromote && ready["ocrStatus"] == "ready") {
            copyText("$" + ready["candidateLatex"].toString().trimmed() + "$");
            return;
        }
    }
    copyText("![](" + asset + ")");
    if (formula && ocrAvailable() && clipResults.value(asset)["ocrStatus"] != "ready") {
        clipResults.remove(asset);
        recognize("clip:" + asset);
    }
}

QString Session::addImage(const QImage &image) {
    QByteArray bytes;
    QBuffer buffer(&bytes);
    buffer.open(QIODevice::WriteOnly);
    require(image.save(&buffer, "PNG"), "图片保存失败");
    return vault.putPng(bytes);
}

bool Session::flushSync() {
    QString err;
    const bool ok = vault.flushSync(&err);
    if (ok && cacheIndex && cacheIndex->isOpen()) {
        try { cacheIndex->updateFileStamps(vault.knownStamps()); }
        catch (const std::exception &e) { qWarning() << "cache stamp sync warning:" << e.what(); }
    }
    if (!ok && !err.isEmpty()) emit failed(err);
    return ok;
}

bool Session::rebuildIndex() {
    if (!cacheIndex) return false;
    try {
        vault.flushSync();
        cacheIndex->rebuild(lib, vault.knownStamps());
        cachedFragments.clear();
        emit changed();
        emit notice("已重建本地搜索索引");
        return true;
    } catch (const std::exception &e) {
        emit failed(QString::fromUtf8(e.what()));
        return false;
    }
}

QVariantMap Session::indexStats() const {
    return cacheIndex ? cacheIndex->stats() : QVariantMap{};
}

QVariantMap Session::aiStats() const {
    return aiStore ? aiStore->stats() : QVariantMap{{"open", false}};
}

static QString liveSegmentContentHash(const Library &lib, const QString &segmentId) {
    const QString ownerPid = lib.owners.value(segmentId);
    if (ownerPid.isEmpty() || !lib.hasPart(ownerPid)) return {};
    const auto part = lib.part(ownerPid);
    return CacheIndex::fragmentContentHash(part.title, part.body, part.tags());
}

QVariantMap Session::aiGetArtifact(QString segmentId, QString taskType, QString modelId, QString promptVersion) const {
    const QString hash = liveSegmentContentHash(lib, segmentId);
    if (!aiStore || !aiStore->isOpen() || hash.isEmpty()) {
        return {{"hit", false}, {"contentHash", hash}};
    }
    auto hit = aiStore->findArtifact(segmentId, taskType, hash, modelId, promptVersion);
    if (!hit.has_value()) {
        return {{"hit", false}, {"contentHash", hash}};
    }
    QVariantMap out = hit->toVariantMap();
    out["hit"] = true;
    return out;
}

QString Session::aiSaveArtifact(QString segmentId, QString taskType, QString resultJson,
                                QString modelId, QString promptVersion, QString tokenUsageJson) {
    if (!aiStore || !aiStore->isOpen()) return {};
    const QString hash = liveSegmentContentHash(lib, segmentId);
    if (hash.isEmpty()) return {};
    try {
        AiArtifact a;
        a.segmentId = segmentId;
        a.taskType = taskType;
        a.contentHash = hash;
        a.modelId = modelId;
        a.promptVersion = promptVersion.isEmpty() ? QStringLiteral("v1") : promptVersion;
        a.resultJson = resultJson;
        a.tokenUsageJson = tokenUsageJson.isEmpty() ? QStringLiteral("{}") : tokenUsageJson;
        return aiStore->putArtifact(a);
    } catch (const std::exception &e) {
        emit failed(QString::fromUtf8(e.what()));
        return {};
    }
}

QVariantMap Session::aiEnqueueJob(QString targetId, QString jobType, QString payloadJson,
                                  int priority, bool skipIfCached, QString modelId, QString promptVersion) {
    if (!aiStore || !aiStore->isOpen()) return {{"ok", false}, {"reason", "ai.db 未打开"}};
    const QString hash = liveSegmentContentHash(lib, targetId);
    try {
        const auto res = aiStore->enqueueJob(targetId, jobType, hash, payloadJson, priority, 3,
                                             skipIfCached, modelId, promptVersion);
        return {
            {"ok", true},
            {"jobId", res.jobId},
            {"skippedCached", res.skippedCached},
            {"deduplicated", res.deduplicated},
            {"contentHash", hash}
        };
    } catch (const std::exception &e) {
        return {{"ok", false}, {"reason", QString::fromUtf8(e.what())}};
    }
}

QVariantList Session::aiListJobs(QString statusFilter) const {
    return (aiStore && aiStore->isOpen()) ? aiStore->listJobs(statusFilter) : QVariantList{};
}

QString Session::aiCreateProposal(QVariantMap data) {
    if (!aiStore || !aiStore->isOpen()) return {};
    try {
        AiProposal p;
        p.segmentId = data.value("segmentId").toString();
        const QString ownerPid = lib.owners.value(p.segmentId);
        p.docId = data.value("docId", ownerPid.isEmpty() ? QString() : lib.documentOf(ownerPid)).toString();
        p.jobId = data.value("jobId").toString();
        p.proposalType = data.value("proposalType", "edit_body").toString();
        p.baseContentHash = data.value("baseContentHash").toString();
        if (p.baseContentHash.isEmpty()) p.baseContentHash = liveSegmentContentHash(lib, p.segmentId);
        if (p.baseContentHash.isEmpty() &&
            (p.proposalType == QLatin1String("create_fragment") || p.proposalType == QLatin1String("add_flashcards"))) {
            p.baseContentHash = QStringLiteral("new");
        }
        if (data.contains("proposedTitle")) p.proposedTitle = data.value("proposedTitle").toString();
        if (data.contains("proposedPatch")) p.proposedPatch = data.value("proposedPatch").toString();
        if (data.contains("proposedBody")) p.proposedBody = data.value("proposedBody").toString();
        p.rationale = data.value("rationale").toString();
        const QString id = aiStore->createProposal(p);
        emit proposalsChanged();
        return id;
    } catch (const std::exception &e) {
        emit failed(QString::fromUtf8(e.what()));
        return {};
    }
}

QVariantList Session::aiListProposals(QString segmentId, QString statusFilter) const {
    return (aiStore && aiStore->isOpen()) ? aiStore->listProposals(segmentId, statusFilter) : QVariantList{};
}

static bool prepareFlashcardProposalStudy(const AiProposal &prop,
                                          Author *rules,
                                          QVariantMap &curStudy,
                                          QJsonObject &srcMap,
                                          int &addedCount) {
    if (!rules || !prop.proposedPatch.has_value()) return false;
    const auto pdoc = QJsonDocument::fromJson(prop.proposedPatch->toUtf8());
    if (!pdoc.isObject()) return false;
    const QJsonObject meta = pdoc.object();
    const QJsonArray cards = meta.value("cards").toArray();
    if (cards.isEmpty()) return false;

    QString deckId = meta.value("deckId").toString().trimmed();
    QString deckTitle = meta.value("deckTitle").toString().trimmed();
    if (deckTitle.isEmpty()) deckTitle = QStringLiteral("AI 复习卡组");

    const QVariantMap decksMap = curStudy.value("flashcardDecks").toMap();
    if (deckId.isEmpty() || !decksMap.contains(deckId)) {
        QString matchedId;
        for (auto it = decksMap.cbegin(); it != decksMap.cend(); ++it) {
            if (it.value().toMap().value("title").toString().trimmed().compare(deckTitle, Qt::CaseInsensitive) == 0) {
                matchedId = it.key();
                break;
            }
        }
        if (matchedId.isEmpty()) {
            const QVariantMap beforeDecks = decksMap;
            const auto res = rules->run("studyChange", {curStudy, QStringLiteral("addDeck"), QVariantList{deckTitle}});
            if (!res.isValid()) return false;
            curStudy = res.toMap();
            const QVariantMap afterDecks = curStudy.value("flashcardDecks").toMap();
            for (auto it = afterDecks.cbegin(); it != afterDecks.cend(); ++it) {
                if (!beforeDecks.contains(it.key())) { matchedId = it.key(); break; }
            }
        }
        deckId = matchedId;
    }
    if (deckId.isEmpty()) return false;

    for (const auto &cv : cards) {
        if (!cv.isObject()) continue;
        const QJsonObject c = cv.toObject();
        const QString front = c.value("front").toString().trimmed();
        const QString back = c.value("back").toString().trimmed();
        if (front.isEmpty() || back.isEmpty()) continue;
        const QVariantMap beforeCards = curStudy.value("flashcards").toMap();
        const QVariantMap arg{
            {"deckId", deckId},
            {"front", front},
            {"hint", c.value("hint").toString().trimmed()},
            {"back", back}
        };
        const auto res = rules->run("studyChange", {curStudy, QStringLiteral("addFlashcard"), QVariantList{arg}});
        if (!res.isValid()) continue;
        curStudy = res.toMap();
        ++addedCount;
        const QVariantMap afterCards = curStudy.value("flashcards").toMap();
        for (auto it = afterCards.cbegin(); it != afterCards.cend(); ++it) {
            if (beforeCards.contains(it.key())) continue;
            const QString spid = c.value("sourcePartId").toString().trimmed();
            if (!spid.isEmpty()) {
                srcMap[it.key()] = QJsonObject{
                    {"partId", spid},
                    {"docId", c.value("sourceDocId").toString().trimmed()},
                    {"title", c.value("sourceTitle").toString().trimmed()},
                    {"sheet", c.value("sourceSheet").toString().trimmed()}
                };
            }
        }
    }
    return addedCount > 0;
}

QVariantMap Session::aiAcceptProposal(QString proposalId) {
    if (!aiStore || !aiStore->isOpen()) return {{"ok", false}, {"status", "error"}, {"reason", "ai.db 未打开"}};
    AiProposal prop;
    QString status, reason;
    if (!aiStore->checkProposalFreshness(proposalId, lib, prop, status, reason)) {
        if (status == QLatin1String("stale")) {
            emit proposalsChanged();
            emit notice(reason);
        }
        return {{"ok", false}, {"status", status}, {"reason", reason}};
    }

    QString createdPid;
    int addedCards = 0;
    QVariantMap nextStudy;
    QJsonObject nextCardSources;
    const bool isFlashcards = (prop.proposalType == QLatin1String("add_flashcards"));
    if (isFlashcards) {
        nextStudy = {
            {"schedules", lib.study->schedules.toVariantMap()},
            {"flashcardDecks", lib.study->flashcardDecks.toVariantMap()},
            {"flashcards", lib.study->flashcards.toVariantMap()}
        };
        const QString rawSrc = lib.manifest->vaultState.value("flashcardSources").toString();
        const auto sdoc = QJsonDocument::fromJson(rawSrc.toUtf8());
        if (sdoc.isObject()) nextCardSources = sdoc.object();
        if (!prepareFlashcardProposalStudy(prop, rules, nextStudy, nextCardSources, addedCards)) {
            return {{"ok", false}, {"status", "error"}, {"reason", "闪卡提案内容无效或学习服务未就绪"}};
        }
    }

    const bool ok = commit([&](Library &w) {
        if (isFlashcards) {
            auto out = Json::fromVariantMap(nextStudy);
            auto &st = w.mutateStudy();
            st.schedules = out["schedules"].toObject();
            st.flashcardDecks = out["flashcardDecks"].toObject();
            st.flashcards = out["flashcards"].toObject();
            w.mutateManifest().vaultState["flashcardSources"] =
                QString::fromUtf8(QJsonDocument(nextCardSources).toJson(QJsonDocument::Compact));
        } else {
            AiStore::applyProposalToLibrary(prop, w, &createdPid);
        }
    });
    if (!ok) {
        return {{"ok", false}, {"status", "error"}, {"reason", "写入文档失败"}};
    }
    const QString newHash = (prop.proposalType == QLatin1String("create_fragment") || isFlashcards)
        ? QStringLiteral("accepted")
        : liveSegmentContentHash(lib, prop.segmentId);
    aiStore->finalizeAcceptedProposal(proposalId, prop.segmentId, newHash);
    emit proposalsChanged();
    if (prop.proposalType == QLatin1String("create_fragment")) {
        emit notice("已采纳并新建碎片（Ctrl+Z 可撤回）");
    } else if (isFlashcards) {
        emit notice(QStringLiteral("已采纳并加入 %1 张闪卡（Ctrl+Z 可撤回）").arg(addedCards));
    } else {
        emit notice("已安全采纳 AI 提案（Ctrl+Z 可撤回）");
    }
    return {
        {"ok", true},
        {"status", "accepted"},
        {"proposalType", prop.proposalType},
        {"createdPartId", createdPid},
        {"docId", prop.docId},
        {"segmentId", prop.segmentId},
        {"addedCards", addedCards},
        {"contentHash", newHash}
    };
}

QVariantMap Session::aiAcceptProposalsBatch(QStringList proposalIds) {
    if (!aiStore || !aiStore->isOpen()) return {{"ok", false}, {"acceptedCount", 0}, {"reason", "ai.db 未打开"}};
    if (proposalIds.isEmpty()) return {{"ok", false}, {"acceptedCount", 0}, {"reason", "未选择提案"}};

    QList<AiProposal> freshProps;
    int staleCount = 0;
    QSet<QString> seen;
    for (const QString &pid : proposalIds) {
        if (pid.isEmpty() || seen.contains(pid)) continue;
        seen.insert(pid);
        AiProposal prop;
        QString status, reason;
        if (aiStore->checkProposalFreshness(pid, lib, prop, status, reason)) {
            freshProps.append(prop);
        } else if (status == QLatin1String("stale")) {
            ++staleCount;
        }
    }
    if (freshProps.isEmpty()) {
        if (staleCount > 0) emit proposalsChanged();
        return {{"ok", false}, {"acceptedCount", 0}, {"staleCount", staleCount}, {"reason", "所选提案均已过期或已处理"}};
    }

    QVariantMap nextStudy{
        {"schedules", lib.study->schedules.toVariantMap()},
        {"flashcardDecks", lib.study->flashcardDecks.toVariantMap()},
        {"flashcards", lib.study->flashcards.toVariantMap()}
    };
    QJsonObject nextCardSources;
    {
        const auto sdoc = QJsonDocument::fromJson(lib.manifest->vaultState.value("flashcardSources").toString().toUtf8());
        if (sdoc.isObject()) nextCardSources = sdoc.object();
    }
    bool hasFlashcardUpdates = false;
    int totalAddedCards = 0;
    for (const auto &prop : std::as_const(freshProps)) {
        if (prop.proposalType == QLatin1String("add_flashcards")) {
            int added = 0;
            if (prepareFlashcardProposalStudy(prop, rules, nextStudy, nextCardSources, added)) {
                hasFlashcardUpdates = true;
                totalAddedCards += added;
            }
        }
    }

    QStringList createdPids;
    const bool ok = commit([&](Library &w) {
        for (const auto &prop : std::as_const(freshProps)) {
            if (prop.proposalType == QLatin1String("add_flashcards")) continue;
            QString cpid;
            AiStore::applyProposalToLibrary(prop, w, &cpid);
            if (!cpid.isEmpty()) createdPids.append(cpid);
        }
        if (hasFlashcardUpdates) {
            auto out = Json::fromVariantMap(nextStudy);
            auto &st = w.mutateStudy();
            st.schedules = out["schedules"].toObject();
            st.flashcardDecks = out["flashcardDecks"].toObject();
            st.flashcards = out["flashcards"].toObject();
            w.mutateManifest().vaultState["flashcardSources"] =
                QString::fromUtf8(QJsonDocument(nextCardSources).toJson(QJsonDocument::Compact));
        }
    });
    if (!ok) return {{"ok", false}, {"acceptedCount", 0}, {"reason", "批量写入失败"}};

    for (const auto &prop : std::as_const(freshProps)) {
        const QString newHash = (prop.proposalType == QLatin1String("create_fragment") || prop.proposalType == QLatin1String("add_flashcards"))
            ? QStringLiteral("accepted")
            : liveSegmentContentHash(lib, prop.segmentId);
        aiStore->finalizeAcceptedProposal(prop.proposalId, prop.segmentId, newHash);
    }
    emit proposalsChanged();
    emit notice(QStringLiteral("已批量采纳 %1 条 AI 提案（Ctrl+Z 可整批撤回）").arg(freshProps.size()));
    return {
        {"ok", true},
        {"acceptedCount", freshProps.size()},
        {"staleCount", staleCount},
        {"createdPartIds", createdPids},
        {"addedCards", totalAddedCards}
    };
}

bool Session::aiRejectProposal(QString proposalId) {
    if (!aiStore || !aiStore->isOpen()) return false;
    const bool ok = aiStore->rejectProposal(proposalId);
    if (ok) emit proposalsChanged();
    return ok;
}

void Session::syncAiProposalsStale(const Library &before, const Library &after) {
    if (!aiStore || !aiStore->isOpen()) return;
    int markedTotal = 0;
    for (auto it = after.docSlices.cbegin(); it != after.docSlices.cend(); ++it) {
        auto bit = before.docSlices.constFind(it.key());
        if (bit != before.docSlices.cend() && bit.value().get() == it.value().get()) continue;
        const auto &slice = *it.value();
        for (const auto &pid : std::as_const(slice.doc.order)) {
            const auto &p = slice.parts.value(pid);
            if (p.reference || p.segment.isEmpty()) continue;
            const QString newHash = CacheIndex::fragmentContentHash(p.title, p.body, p.tags());
            if (bit != before.docSlices.cend()) {
                auto oldIt = bit.value()->parts.constFind(pid);
                if (oldIt != bit.value()->parts.constEnd() &&
                    oldIt.value().title == p.title &&
                    oldIt.value().body == p.body &&
                    oldIt.value().tags() == p.tags()) {
                    continue;
                }
            }
            try { markedTotal += aiStore->markStaleForSegment(p.segment, newHash); }
            catch (const std::exception &e) { qWarning() << "ai stale mark warning:" << e.what(); }
        }
    }
    if (markedTotal > 0) emit proposalsChanged();
}

void Session::syncCacheIndex(const Library &before, const Library &after) {
    if (!cacheIndex || !cacheIndex->isOpen()) return;
    QSet<QString> dirty, removed;
    for (auto it = after.docSlices.cbegin(); it != after.docSlices.cend(); ++it) {
        auto bit = before.docSlices.constFind(it.key());
        if (bit == before.docSlices.cend() || bit.value().get() != it.value().get()) {
            dirty.insert(it.key());
        }
    }
    for (auto it = before.docSlices.cbegin(); it != before.docSlices.cend(); ++it) {
        if (!after.docSlices.contains(it.key())) removed.insert(it.key());
    }
    if (dirty.isEmpty() && removed.isEmpty()) return;
    try {
        cacheIndex->syncDocs(after, dirty, removed, vault.knownStamps());
    } catch (const std::exception &e) {
        qWarning() << "cache incremental sync warning:" << e.what();
    }
}

void Session::importLegacyIniState() {
    if (QCoreApplication::applicationName() != "FolioNative") return;
    if (settingsKey.isEmpty()) return;
    if (lib.manifest->vaultState.value("iniMigrated").toBool()) return;
    const QString iniPath = QSettings().fileName();
    if (iniPath.isEmpty() || !QFileInfo::exists(iniPath)) return;
    auto before = lib;
    auto next = lib;
    next.clearPendingHistory();
    int imported = 0;
    if (!Vault::importIniState(next, iniPath, settingsKey, &imported)) return;
    try {
        vault.saveSync(before, next);
        lib = next;
        if (imported > 0) {
            qInfo() << "Migrated" << imported << "vault-bound INI settings into Layer 1 shards";
        }
    } catch (const std::exception &e) {
        qWarning() << "INI vault state import skipped:" << e.what();
    }
}

void Session::setup() {
    debounce.stop();
    cachedView.clear();
    cachedFragments.clear();
    cachedHistory.clear();
    cachedHistoryCount.clear();
    if (pendingSaveCount != 0) { pendingSaveCount = 0; emit savingChanged(); }
    const auto generation = ++libraryEpoch;
    book = std::make_unique<DraftBook>(folder());
    cacheIndex = std::make_unique<CacheIndex>();
    try {
        cacheIndex->open(folder());
        cacheIndex->syncWithVault(lib, vault.knownStamps());
    } catch (const std::exception &e) {
        qWarning() << "cache.db init failed, continuing without index:" << e.what();
        cacheIndex.reset();
    }
    aiStore = std::make_unique<AiStore>();
    try {
        aiStore->open(folder());
    } catch (const std::exception &e) {
        qWarning() << "ai.db init failed, continuing without AI store:" << e.what();
        aiStore.reset();
    }
    QTimer::singleShot(0, this, [this, generation] { if (generation == libraryEpoch) resumeOcr(); });
    if (QCoreApplication::applicationName() == "FolioNative") {
        settingsKey = "vaults/" + QString::fromLatin1(QCryptographicHash::hash(
            QFileInfo(folder()).canonicalFilePath().toUtf8(), QCryptographicHash::Sha256).toHex());
        auto chosen = QSettings().value(settingsKey + "/last").toString();
        if (lib.hasDoc(chosen)) current = chosen;
        importLegacyIniState();
    }
    if (external) { external = false; emit diskChanged(); }
    watch();
    if (!vault.recoveryInfo.isEmpty()) {
        QTimer::singleShot(350, this, [this, generation] {
            if (generation == libraryEpoch) emit notice(vault.recoveryInfo);
        });
    }
}

void Session::watch() {
    // Watch ONLY Layer 1 human-truth files. NEVER watch .chenxi/local/ or .chenxi/history/.
    QStringList paths{folder() + "/documents", folder() + "/concepts"};
    const auto manifestPath = folder() + "/.chenxi/manifest.json";
    const auto docsMetaDir = folder() + "/.chenxi/docs";
    if (QFileInfo::exists(manifestPath)) paths << manifestPath;
    else paths << folder() + "/.chenxi";
    if (QFileInfo::exists(docsMetaDir)) paths << docsMetaDir;
    for (const auto &dir : {"documents", "concepts", ".chenxi"}) {
        if (!QFileInfo(folder() + "/" + dir).isDir()) { paths << folder(); break; }
    }
    for (auto it = lib.docSlices.cbegin(); it != lib.docSlices.cend(); ++it) {
        paths << folder() + "/" + it.value()->doc.key;
        const auto metaFile = docsMetaDir + "/" + it.key() + ".json";
        if (QFileInfo::exists(metaFile)) paths << metaFile;
    }
    auto old = watcher.files() + watcher.directories();
    QStringList add, remove;
    QSet<QString> wanted(paths.begin(), paths.end()), observed(old.begin(), old.end());
    for (const auto &p : wanted) if (!observed.contains(p)) add << p;
    for (const auto &p : observed) if (!wanted.contains(p)) remove << p;
    if (!remove.isEmpty()) watcher.removePaths(remove);
    if (!add.isEmpty()) watcher.addPaths(add);
}

void Session::checkDisk() {
    bool diskChangedNow = true;
    try { diskChangedNow = vault.external(); } catch (...) {}
    if (diskChangedNow != external) { external = diskChangedNow; emit diskChanged(); }
    watch();
}

void Session::appendSessionHistory(const Library &next) {
    if (next.pendingHistory.isEmpty()) return;
    for (auto hi = next.pendingHistory.cbegin(); hi != next.pendingHistory.cend(); ++hi) {
        const auto &docId = hi.key();
        if (!cachedHistory.contains(docId)) continue;
        // Reconstruct only the new lines on top of the latest cached order.
        auto existing = cachedHistory.value(docId);
        QStringList curOrder;
        if (!existing.isEmpty()) {
            for (const auto &v : existing.first().toObject().value("order").toArray())
                curOrder << v.toString();
        }
        for (const auto &raw : hi.value()) {
            Json e = raw;
            if (raw.contains("checkpoint") && raw["checkpoint"].isArray()) {
                curOrder.clear();
                for (const auto &v : raw["checkpoint"].toArray()) curOrder << v.toString();
                e.remove("checkpoint");
            } else if (raw.contains("delta") && raw["delta"].isObject()) {
                QStringList nxt;
                if (Library::applyOrderDelta(curOrder, raw["delta"].toObject(), nxt))
                    curOrder = nxt;
            }
            e.remove("delta");
            e.remove("v");
            QJsonArray ord;
            for (const auto &id : std::as_const(curOrder)) ord.append(id);
            e["order"] = ord;
            existing.prepend(e);
        }
        cachedHistory[docId] = existing;
        cachedHistoryCount[docId] = next.historyCount.value(docId, existing.size());
    }
}

// --- Vault-bound state bridge (routes to Layer 1 slices instead of FolioNative.ini) ---
static bool parseImagePinKey(const QString &key, const Library &lib, QString &pidOut, QString &assetOut) {
    if (!key.startsWith("img-pins-")) return false;
    const auto rest = key.mid(9).replace('\\', '/');
    const int idx = rest.indexOf("-assets/");
    if (idx <= 0) return false;
    const auto pid = rest.left(idx);
    const auto asset = rest.mid(idx + 1);
    if (!lib.hasPart(pid)) return false;
    pidOut = pid;
    assetOut = asset;
    return true;
}

QString Session::vaultState(QString key, QString fallback) const {
    if (key == "daily-favorites-v1") return lib.manifest->vaultState.value("dailyFavorites").toString(fallback);
    if (key == "img-expand-v1") return lib.manifest->vaultState.value("imageExpand").toString(fallback);
    if (key == "library-favorites") return lib.manifest->vaultState.value("favoriteDocs").toString(fallback);
    if (key == "derivation-json") return lib.manifest->vaultState.value("derivationConfig").toString(fallback);
    if (key == "sheet-templates") {
        const auto v = lib.manifest->vaultState.value("sheetTemplates").toString();
        if (!v.isEmpty()) return v;
        if (QCoreApplication::applicationName() == "FolioNative") {
            const auto g = QSettings().value("reading/sheetTemplates").toString();
            if (!g.isEmpty()) return g;
        }
        return fallback;
    }
    if (key == "ai-vault-persona") return lib.manifest->vaultState.value("aiVaultPersona").toString(fallback);
    if (key == "flashcard-sources-v1") return lib.manifest->vaultState.value("flashcardSources").toString(fallback);
    if (key == "study-saved") return lib.study->uiSaved.isEmpty() ? fallback : lib.study->uiSaved;
    if (key.startsWith("strip-")) {
        const auto docId = key.mid(6);
        auto *ds = lib.docSlice(docId);
        if (!ds) return fallback;
        const auto val = ds->ui.value("strip").toString();
        return val.isEmpty() ? fallback : val;
    }
    QString pinPid, pinAsset;
    if (parseImagePinKey(key, lib, pinPid, pinAsset)) {
        const auto sid = lib.part(pinPid).segment;
        const auto oDoc = lib.ownerDocumentOf(sid);
        auto *ds = lib.docSlice(oDoc);
        if (!ds) return fallback;
        const auto pins = ds->segments.value(sid).value("imagePins").toObject();
        if (!pins.contains(pinAsset)) return fallback;
        return QString::fromUtf8(QJsonDocument(pins.value(pinAsset).toArray()).toJson(QJsonDocument::Compact));
    }
    static const QList<QPair<QString, QString>> buckets{
        {"sheets-", "sheets"},
        {"folds-", "folds"},
        {"tables-", "tables"},
        {"row-favs-", "rowFavs"},
        {"dismissed-autolinks-", "dismissedAutoLinks"}
    };
    for (const auto &pair : buckets) {
        if (!key.startsWith(pair.first)) continue;
        const auto pid = key.mid(pair.first.size());
        const auto docId = lib.documentOf(pid);
        auto *ds = lib.docSlice(docId);
        if (!ds) return fallback;
        const auto obj = ds->ui.value(pair.second).toObject();
        if (!obj.contains(pid)) return fallback;
        return obj.value(pid).toString(fallback);
    }
    return fallback;
}

void Session::setVaultState(QString key, QString value) {
    if (committing) return;
    if (vaultState(key, "\x01") == value) return;
    auto before = lib;
    auto next = lib;
    next.clearPendingHistory();
    bool mutated = false;

    if (key == "daily-favorites-v1") {
        next.mutateManifest().vaultState["dailyFavorites"] = value;
        mutated = true;
    } else if (key == "img-expand-v1") {
        next.mutateManifest().vaultState["imageExpand"] = value;
        mutated = true;
    } else if (key == "library-favorites") {
        next.mutateManifest().vaultState["favoriteDocs"] = value;
        mutated = true;
    } else if (key == "derivation-json") {
        next.mutateManifest().vaultState["derivationConfig"] = value;
        mutated = true;
    } else if (key == "sheet-templates") {
        next.mutateManifest().vaultState["sheetTemplates"] = value;
        mutated = true;
    } else if (key == "ai-vault-persona") {
        next.mutateManifest().vaultState["aiVaultPersona"] = value;
        mutated = true;
    } else if (key == "flashcard-sources-v1") {
        next.mutateManifest().vaultState["flashcardSources"] = value;
        mutated = true;
    } else if (key == "study-saved") {
        next.mutateStudy().uiSaved = value;
        mutated = true;
    } else if (key.startsWith("strip-")) {
        const auto docId = key.mid(6);
        if (next.hasDoc(docId)) {
            next.mutateDoc(docId, false).ui["strip"] = value;
            mutated = true;
        }
    } else {
        QString pinPid, pinAsset;
        if (parseImagePinKey(key, next, pinPid, pinAsset)) {
            const auto sid = next.part(pinPid).segment;
            const auto oDoc = next.ownerDocumentOf(sid);
            if (!oDoc.isEmpty() && next.hasDoc(oDoc)) {
                const auto parsed = QJsonDocument::fromJson(value.toUtf8());
                auto &ds = next.mutateDoc(oDoc, false);
                auto seg = ds.segments.value(sid);
                auto pins = seg.value("imagePins").toObject();
                if (parsed.isArray() && !parsed.array().isEmpty()) pins[pinAsset] = parsed.array();
                else pins.remove(pinAsset);
                if (pins.isEmpty()) seg.remove("imagePins");
                else seg["imagePins"] = pins;
                ds.segments[sid] = seg;
                mutated = true;
            }
        } else {
            static const QList<QPair<QString, QString>> buckets{
                {"sheets-", "sheets"},
                {"folds-", "folds"},
                {"tables-", "tables"},
                {"row-favs-", "rowFavs"},
                {"dismissed-autolinks-", "dismissedAutoLinks"}
            };
            for (const auto &pair : buckets) {
                if (!key.startsWith(pair.first)) continue;
                const auto pid = key.mid(pair.first.size());
                const auto docId = next.documentOf(pid);
                if (!docId.isEmpty() && next.hasDoc(docId)) {
                    auto &ds = next.mutateDoc(docId, false);
                    auto obj = ds.ui.value(pair.second).toObject();
                    if (value.isEmpty()) obj.remove(pid);
                    else obj[pid] = value;
                    if (obj.isEmpty()) ds.ui.remove(pair.second);
                    else ds.ui[pair.second] = obj;
                    mutated = true;
                }
                break;
            }
        }
    }

    if (!mutated) return;
    lib = next;
    ++pendingSaveCount;
    emit savingChanged();
    vault.saveAsync(before, lib, [this, epoch = libraryEpoch](quint64, QString err) {
        QMetaObject::invokeMethod(this, [this, epoch, err] {
            if (epoch != libraryEpoch) return;
            pendingSaveCount = std::max(0, pendingSaveCount - 1);
            emit savingChanged();
            if (!err.isEmpty()) {
                checkDisk();
                emit failed(err);
            }
        }, Qt::QueuedConnection);
    });
}

bool Session::manage(QString action, QUrl source, QUrl destination, QString name, QString expected) {
    if (committing) return false;
    try {
        vault.flushSync();
        const auto from = source.toLocalFile(), parent = destination.toLocalFile();
        if (action == "text") {
            QFile file(from);
            require(source.isLocalFile() && file.size() < 32000000 && file.open(QIODevice::ReadOnly),
                    "无法打开文件，请选择小于 32 MB 的 Markdown 或文本");
            auto bytes = file.readAll();
            require(file.error() == QFile::NoError && bytes.isValidUtf8() && !bytes.contains('\0'),
                    "请选择 UTF-8 文本");
            QString doc;
            if (!commit([&](Library &w) { doc = w.importText(QFileInfo(from).completeBaseName(), QString::fromUtf8(bytes)); },
                        {}, false, true))
                return false;
            select(doc);
            emit notice("已导入正文，外部附件仍保留在原位置");
            return true;
        }
        if (action == "export") {
            require(destination.isLocalFile(), "请选择本地目录");
            emit notice("已导出 " + QDir::toNativeSeparators(vault.exportBundle(parent)));
            return true;
        }
        require(!queued(), "请等公式识别完成再切换笔记库");
        QString nextPath;
        if (action == "reload") nextPath = folder();
        else if (action == "open") { require(source.isLocalFile(), "请选择本地笔记库"); nextPath = from; }
        else {
            require(destination.isLocalFile() && QDir(parent).exists() &&
                    !(QDir(parent).canonicalPath() + "/").startsWith(QDir(folder()).canonicalPath() + "/", Qt::CaseInsensitive),
                    "请选择当前库之外的目录");
            if (action == "copy") {
                require(source.isLocalFile() && QDir(from).exists(), "请选择来源库");
                nextPath = QDir(parent).absoluteFilePath(QDir(from).dirName() + "-Folio-" + uid("").left(8));
                Vault::copy(from, nextPath);
            } else {
                require(action == "new" || (action == "import" && source.isLocalFile()), "缺少来源文件");
                if (action == "import") {
                    const auto report = previewBundle(source, true);
                    if (report.isEmpty()) return false;
                    const auto hash = report.value("fileFingerprint").toString();
                    require(!hash.isEmpty() && (expected.isEmpty() || expected == report["fingerprint"] ||
                            expected == report["mergeFingerprint"]), "数据包已变或目标库有变化，请重新预览");
                    require(report.value("missing").toStringList().isEmpty(), "附件缺失，请从原库复制完整笔记库");
                    nextPath = Vault::create(parent, name, from, hash);
                } else nextPath = Vault::create(parent, name);
            }
        }
        Vault next(nextPath);
        auto loaded = next.load();
        auto previous = current;
        if (nextPath != folder()) { clips.clear(); clipResults.clear(); }
        if (cacheIndex) cacheIndex->close();
        if (aiStore) aiStore->close();
        vault = std::move(next);
        lib = std::move(loaded);
        past.clear();
        future.clear();
        lastWrite.clear();
        current = lib.order().first();
        setup();
        if (action == "reload" && lib.hasDoc(previous)) current = previous;
        emit libraryChanged();
        emit draftsChanged();
        refresh();
        if (action == "import") emit notice("已校验引用的附件并导入新库，请保留原库");
        else emit notice("已载入 " + QDir(nextPath).dirName());
        return true;
    } catch (std::exception &e) { emit failed(QString::fromUtf8(e.what())); return false; }
}

bool Session::isTutorial() const {
    return QFileInfo::exists(folder() + "/.chenxi/tessera-tutorial");
}

bool Session::hasPreviousVault() const {
    const QString prev = QSettings().value("tutorial/previousVault").toString();
    return !prev.isEmpty() && QFileInfo::exists(prev + "/.chenxi/native-sample")
        && !QFileInfo::exists(prev + "/.chenxi/tessera-tutorial");
}

bool Session::openTutorial(bool resetFresh) {
    if (committing) return false;
    try {
        vault.flushSync();
        const QString appDir = QCoreApplication::applicationDirPath();
        const QString src = QFileInfo::exists(appDir + "/tutorial/.chenxi/native-sample")
            ? (appDir + "/tutorial")
            : (appDir + "/seed");
        require(QFileInfo::exists(src + "/.chenxi/native-sample"), "未找到内置使用教程目录");

        if (!isTutorial() && !folder().isEmpty()) {
            QSettings().setValue("tutorial/previousVault", folder());
        }

        const bool installedMode = QFileInfo::exists(appDir + "/installed.marker");
        const QString targetDir = installedMode
            ? (QStandardPaths::writableLocation(QStandardPaths::AppDataLocation) + "/Tutorial")
            : (appDir + "/Tutorial");
        const bool sameDir = QDir::cleanPath(QDir(targetDir).absolutePath()).compare(
            QDir::cleanPath(QDir(folder()).absolutePath()), Qt::CaseInsensitive) == 0;

        if (resetFresh || !QFileInfo::exists(targetDir + "/.chenxi/native-sample")) {
            if (sameDir) {
                if (cacheIndex) cacheIndex->close();
                if (aiStore) aiStore->close();
                watcher.removePaths(watcher.files());
                watcher.removePaths(watcher.directories());
            }
            if (QDir(targetDir).exists() && resetFresh) {
                // Only remove the app-managed tutorial copy; guard on folder name + marker.
                require(QFileInfo(targetDir).fileName().compare("Tutorial", Qt::CaseInsensitive) == 0, "教程目录异常");
                QDir(targetDir).removeRecursively();
            }
            if (!QFileInfo::exists(targetDir + "/.chenxi/native-sample")) {
                QDir().mkpath(QFileInfo(targetDir).absolutePath());
                Vault::copy(src, targetDir);
            }
        }

        Vault next(targetDir);
        auto loaded = next.load();
        if (!sameDir) { clips.clear(); clipResults.clear(); }
        if (cacheIndex) cacheIndex->close();
        if (aiStore) aiStore->close();
        vault = std::move(next);
        lib = std::move(loaded);
        past.clear();
        future.clear();
        lastWrite.clear();
        current = lib.order().first();
        setup();
        emit libraryChanged();
        emit draftsChanged();
        refresh();
        emit notice(resetFresh ? "已重置并打开交互式使用教程" : "已打开交互式使用教程");
        return true;
    } catch (std::exception &e) {
        emit failed(QString::fromUtf8(e.what()));
        return false;
    }
}

bool Session::exitTutorialToPrevious() {
    const QString prev = QSettings().value("tutorial/previousVault").toString();
    if (prev.isEmpty() || !QFileInfo::exists(prev + "/.chenxi/native-sample")
        || QFileInfo::exists(prev + "/.chenxi/tessera-tutorial")) {
        return false;
    }
    return manage("open", QUrl::fromLocalFile(prev), {}, {}, {});
}

Session::Session(QString folder, Pdf *renderer)
    : vault(folder), lib(vault.load()), current(lib.order().first()), pdf(renderer) {
    modelFolder = QSettings().value("ocr/models", QCoreApplication::applicationDirPath() + "/ocr").toString();
    debounce.setSingleShot(true);
    debounce.setInterval(380);
    connect(&watcher, &QFileSystemWatcher::directoryChanged, this, [this] { debounce.start(); });
    connect(&watcher, &QFileSystemWatcher::fileChanged, this, [this] { debounce.start(); });
    connect(&debounce, &QTimer::timeout, this, &Session::checkDisk);
    setup();
    timeout.setSingleShot(true);
    connect(&timeout, &QTimer::timeout, &worker, &QProcess::kill);
    connect(&worker, &QProcess::finished, this, [this](int code, QProcess::ExitStatus status) {
        timeout.stop();
        const auto latex = QString::fromUtf8(worker.readAllStandardOutput()).trimmed();
        if (worker.readAllStandardError().contains("DML unavailable")) emit notice("DirectML 不可用，已回退 CPU");
        if ((status != QProcess::NormalExit || code != 0) && retryOnCpu) {
            emit notice("加速进程未完成，改用独立 CPU 进程重试");
            QTimer::singleShot(0, this, [this] { startWorker("cpu"); });
            return;
        }
        finishOcr(code == 0 && status == QProcess::NormalExit ? latex : QString{});
    });
    connect(&worker, &QProcess::errorOccurred, this, [this](QProcess::ProcessError e) {
        if (e == QProcess::FailedToStart) { timeout.stop(); finishOcr({}); }
    });
    refresh();
}

Session::~Session() {
    vault.flushSync();
    if (cacheIndex) {
        try { cacheIndex->updateFileStamps(vault.knownStamps()); } catch (...) {}
        cacheIndex->close();
    }
    if (aiStore) aiStore->close();
    if (worker.state() != QProcess::NotRunning) {
        worker.disconnect(this);
        worker.kill();
        worker.waitForFinished(3000);
    }
}

static QByteArray assetHash(QString path) {
    QFile file(path);
    QCryptographicHash hash(QCryptographicHash::Sha256);
    if (path.isEmpty() || !file.open(QIODevice::ReadOnly) || !hash.addData(&file) ||
        file.error() != QFile::NoError || file.pos() != file.size())
        return {};
    return hash.result().toHex();
}

static bool matchesAsset(QString key, const QByteArray &digest) {
    const auto base = QFileInfo(key).completeBaseName();
    static const QRegularExpression named("^(?:import-)?[0-9a-fA-F]{64}$");
    return !digest.isEmpty() && (!base.contains(named) || !base.right(64).compare(QString::fromLatin1(digest), Qt::CaseInsensitive));
}

void Session::resumeOcr() {
    if (!ocrAvailable()) return;
    const auto attachments = lib.allFormulas();
    for (auto it = attachments.begin(); it != attachments.end(); ++it) {
        auto a = it.value().toObject();
        if (a["ocrStatus"] != "pending" || a["displayMode"] != "image" || a["id"] != it.key()) continue;
        auto source = a["source"].toObject();
        if (source["page"].toInt() < 1 || source["rect"].toArray().size() != 4) continue;
        auto pid = lib.owners.value(a["cardId"].toString());
        if (pid.isEmpty() || formulaLine(lib.part(pid).body, a) < 0) continue;
        recognize(it.key());
    }
}

void Session::finishOcr(QString result) {
    if (interacting || committing) {
        QTimer::singleShot(60, this, [this, result] { finishOcr(result); });
        return;
    }
    const auto id = std::exchange(workerId, {});
    const auto source = std::exchange(workerSource, {});
    const auto stamp = now();
    auto clean = rules ? rules->run("cleanAndValidateLatex", {result}).toMap() : QVariantMap{};
    if (rules) result = clean["ok"].toBool() ? clean["latex"].toString() : QString{};
    bool success = !result.isEmpty() && result.size() <= 4096 && !result.contains('\n') &&
                   !result.contains('\r') && !result.contains('$');
    const bool copied = id.startsWith("clip:");
    const auto asset = source["cropAsset"].toString();
    auto expected = std::exchange(workerImageHash, {});
    if (success && (expected.isEmpty() || expected != assetHash(vault.asset(asset)))) {
        success = false;
        emit notice("原图已改变，未采用识别结果");
    }
    const bool promote = autoPromote && !book->editing();
    if (copied) {
        Json cache{{"ocrStatus", success ? "ready" : "failed"}};
        if (success) cache["candidateLatex"] = result;
        if (clean.contains("equationTag")) cache["equationTag"] = clean["equationTag"].toString();
        clipResults[asset] = cache;
    }
    auto amend = [&](Library &w, const QString &faId, const Json &src) {
        auto a = w.meta("formulaAttachments", faId);
        if (a.isEmpty() || a["ocrStatus"] == "confirmed" || a["cardId"] != src["cardId"] ||
            a["cropAsset"] != src["cropAsset"] || a["source"] != src["source"] ||
            a["displayMode"] != "image" || a.value("candidateLatex") != src.value("candidateLatex"))
            return false;
        auto p = w.part(w.owners.value(a["cardId"].toString()));
        if (p.id.isEmpty() || formulaLine(p.body, a) < 0) return false;
        a["ocrStatus"] = success ? "ready" : "failed";
        a["updatedAt"] = stamp;
        if (success) a["candidateLatex"] = result;
        if (clean.contains("equationTag")) a["equationTag"] = clean["equationTag"].toString();
        w.setMeta("formulaAttachments", faId, a);
        if (success && promote && a["ocrStatus"] == "ready") {
            auto doc = w.documentOf(p.id);
            w.changeFormula(doc, p.id, faId, result);
        }
        return true;
    };
    auto update = [&](Library &w) {
        if (!copied) return amend(w, id, source);
        bool any = false;
        const auto all = w.allFormulas();
        for (const auto &v : all) {
            auto a = v.toObject();
            if (a["cropAsset"] == asset && a["ocrStatus"] == "pending" && a["source"] == source["source"])
                any |= amend(w, a.value("id").toString(), a);
        }
        return any;
    };
    try {
        auto next = lib;
        next.clearPendingHistory();
        bool changedHere = update(next);
        if (changedHere) {
            vault.saveSync(lib, next);
            next.clearPendingHistory();
            lib = next;
            cachedView.clear();
            cachedFragments.clear();
        }
        for (auto &state : past) update(state.lib);
        for (auto &state : future) update(state.lib);
        if (copied && success && promote && !changedHere) {
            const auto previous = "![](" + asset + ")";
            const bool isolated = !isInteractiveApp();
            if (clipboard == previous && (isolated || QGuiApplication::clipboard()->text() == previous)) {
                copyText("$$ " + result + " $$");
                emit notice("剪贴板中的公式已转为 LaTeX");
            }
        }
        if (changedHere) {
            emit changed();
            emit notice(success ? (promote ? "校验通过，已转为 LaTeX" : "公式已识别，点卡片上的 Σ 校对") : "未能识别，已保留原图");
        }
    } catch (const std::exception &e) { checkDisk(); emit failed(QString::fromUtf8(e.what())); }
    emit queueChanged();
    QTimer::singleShot(0, this, &Session::nextOcr);
}

void Session::recognize(QString id) {
    if (id.isEmpty() || workerId == id || pending.contains(id)) return;
    if (id.startsWith("clip:")) {
        if (!clips.contains(id.mid(5))) return;
    } else if (lib.meta("formulaAttachments", id).isEmpty()) return;
    pending << id;
    emit queueChanged();
    nextOcr();
}

void Session::nextOcr() {
    if (!workerId.isEmpty() || pending.isEmpty()) return;
    auto id = pending.takeFirst();
    auto a = lib.meta("formulaAttachments", id);
    if (id.startsWith("clip:")) {
        auto asset = id.mid(5);
        a = Json{{"source", clips.value(asset)}, {"cropAsset", asset}};
    }
    if (a.isEmpty()) {
        for (auto it = future.crbegin(); it != future.crend() && a.isEmpty(); ++it)
            a = it->lib.meta("formulaAttachments", id);
    }
    workerId = id;
    workerSource = a;
    startWorker(backend);
}

void Session::startWorker(QString provider) {
    retryOnCpu = provider != "cpu";
    QFile input(vault.asset(workerSource["cropAsset"].toString()));
    auto exe = QCoreApplication::applicationDirPath() + "/FolioOCR.exe";
    if (!QFileInfo::exists(exe) || input.fileName().isEmpty() || !input.open(QIODevice::ReadOnly) ||
        input.size() > 128 * 1024 * 1024) {
        finishOcr({});
        return;
    }
    auto bytes = input.readAll();
    auto digest = QCryptographicHash::hash(bytes, QCryptographicHash::Sha256).toHex();
    if (input.error() != QFile::NoError || bytes.isEmpty() || !matchesAsset(input.fileName(), digest) ||
        (!workerImageHash.isEmpty() && workerImageHash != digest)) {
        finishOcr({});
        return;
    }
    workerImageHash = digest;
    timeout.start(45000);
    worker.start(exe, {modelFolder, provider});
    if (workerId.isEmpty()) return;
    worker.write(bytes);
    worker.closeWriteChannel();
    emit notice("正在本地识别公式…");
}

Json Session::readerSource() const {
    return transientPdf.isEmpty() ? lib.meta("documents", current)["pdfSource"].toObject() : transientPdf;
}

QVariantMap Session::formulaSource(QString attachmentId) {
    try {
        const auto a = lib.meta("formulaAttachments", attachmentId);
        const auto sid = a["cardId"].toString();
        require(lib.owners.contains(sid), "公式来源已删除");
        auto src = a["source"].toObject();
        auto key = src["pdfPath"].toString();
        if (key.startsWith("../assets/")) key.remove(0, 3);
        require(!key.isEmpty(), "该截图没有 PDF 来源");
        auto full = vault.asset(key);
        require(!full.isEmpty() && key.endsWith(".pdf", Qt::CaseInsensitive), "来源 PDF 缺失");
        auto recorded = src["pdfHash"].toString();
        const bool verified = recorded.contains(QRegularExpression("^[0-9a-fA-F]{64}$"));
        const auto actual = assetHash(full);
        require(matchesAsset(key, actual) && (!verified || !recorded.compare(QString::fromLatin1(actual), Qt::CaseInsensitive)),
                "来源 PDF 已变化，请核对原文件");
        auto rect = src["rect"].toArray();
        require(src["page"].toInt() > 0 && rect.size() == 4, "公式页码或框选位置无效");
        for (const auto &v : rect) require(v.isDouble() && v.toDouble() >= 0 && v.toDouble() <= 1, "公式框选位置无效");
        require(rect[2].toDouble() > 0 && rect[3].toDouble() > 0 &&
                rect[0].toDouble() + rect[2].toDouble() <= 1.000001 &&
                rect[1].toDouble() + rect[3].toDouble() <= 1.000001, "公式框选位置越界");
        QString doc;
        for (const auto &id : lib.order()) {
            if (lib.meta("documents", id)["pdfSource"].toObject()["path"] == key) {
                doc = id;
                if (id == current) break;
            }
        }
        return Json{{"doc", doc}, {"path", key}, {"type", "pdf"}, {"label", QFileInfo(key).fileName()},
                    {"page", src["page"]}, {"rect", rect}, {"verified", verified}}.toVariantMap();
    } catch (const std::exception &e) { emit failed(QString::fromUtf8(e.what())); return {}; }
}

bool Session::openFormulaSource(QString attachmentId) {
    auto data = formulaSource(attachmentId);
    if (data.isEmpty()) return false;
    const auto page = data["page"].toInt();
    auto target = vault.asset(data["path"].toString());
    if (target.isEmpty() || !pdf->open(target, page) || pdf->number != page) {
        refresh();
        emit failed("无法打开公式来源页");
        return false;
    }
    data.remove("doc");
    data.remove("verified");
    cachedView.clear();
    cachedFragments.clear();
    transientPdf = Json::fromVariantMap(data);
    path = target;
    ++revision;
    emit pageChanged();
    emit changed();
    return true;
}

void Session::closeFormulaSource() { if (!transientPdf.isEmpty()) refresh(); }

void Session::refresh() {
    cachedView.clear();
    cachedFragments.clear();
    transientPdf = {};
    const auto src = lib.meta("documents", current)["pdfSource"].toObject();
    path = vault.asset(src["path"].toString());
    int n = src["page"].toInt(1);
    if (!settingsKey.isEmpty()) {
        QSettings prefs;
        prefs.setValue(settingsKey + "/last", current);
        if (!path.isEmpty()) n = prefs.value(settingsKey + "/pages/" + current + "/" + QFileInfo(path).fileName(), n).toInt();
    }
    go(n);
    emit changed();
}

void Session::select(QString doc) {
    if (committing) return;
    if (!lib.hasDoc(doc)) return;
    current = doc;
    refresh();
}

QUrl Session::asset(QString name) const {
    auto file = vault.asset(name);
    return file.isEmpty() ? QUrl() : QUrl::fromLocalFile(file);
}

void Session::go(int page) {
    if (!pdf->open(path, page) && !path.isEmpty()) emit failed("PDF 无法加载，请检查文件或 PDFium 组件");
    if (transientPdf.isEmpty() && !settingsKey.isEmpty() && !path.isEmpty() && pdf->number)
        QSettings().setValue(settingsKey + "/pages/" + current + "/" + QFileInfo(path).fileName(), pdf->number);
    ++revision;
    emit pageChanged();
}

QVariantMap Session::reader() const {
    return {{"count", pdf->count}, {"page", pdf->number}, {"ratio", pdf->ratio}, {"revision", revision}, {"tracing", !transientPdf.isEmpty()}};
}

QString Session::extract(double x, double y, double w, double h) { return pdf->selected({x, y, w, h}); }

QString Session::pdfPageText(int pageNumber) const {
    return pdf ? pdf->extractPageText(pageNumber) : QString{};
}

QVariantList Session::pdfOutline(int maxItems) const {
    return pdf ? pdf->extractOutline(maxItems) : QVariantList{};
}

QVariantMap Session::pdfLiveContext(int radiusPages, QString selectedText) const {
    if (!pdf || pdf->count <= 0 || pdf->number <= 0) {
        return {{"available", false}, {"page", 0}, {"count", 0}, {"charCount", 0}};
    }
    const auto src = readerSource();
    QString label = src["label"].toString().trimmed();
    if (label.isEmpty()) label = QFileInfo(path).fileName();
    const int cur = pdf->number;
    const QString curText = pdf->extractPageText(cur).left(6000);
    QString prevText, nextText;
    if (radiusPages >= 1 && cur > 1) {
        prevText = pdf->extractPageText(cur - 1);
        if (prevText.size() > 1200) prevText = prevText.right(1200);
    }
    if (radiusPages >= 1 && cur < pdf->count) {
        nextText = pdf->extractPageText(cur + 1).left(1200);
    }
    const QString sel = selectedText.trimmed().left(2400);
    return {
        {"available", true},
        {"label", label},
        {"page", cur},
        {"count", pdf->count},
        {"selectedText", sel},
        {"currentPageText", curText},
        {"prevPageText", prevText},
        {"nextPageText", nextText},
        {"charCount", curText.size()}
    };
}

QVariantMap Session::inspect(QString pid) const {
    auto *ds = lib.docSlice(current);
    if (!ds || !ds->doc.order.contains(pid)) return {};
    const auto part = ds->parts.value(pid);
    QJsonArray refs, edges;
    for (auto it = lib.docSlices.cbegin(); it != lib.docSlices.cend(); ++it) {
        for (const auto &id : std::as_const(it.value()->doc.order)) {
            const auto p = it.value()->parts.value(id);
            if (p.segment == part.segment && p.reference && id != pid)
                refs << Json{{"doc", it.key()}, {"id", id}, {"title", it.value()->doc.title}, {"context", p.context()}};
        }
    }
    for (const auto &val : lib.allLinks()) {
        auto e = val.toObject();
        if (e["a"] != part.segment && e["b"] != part.segment) continue;
        QString peer = e[e["a"] == part.segment ? "b" : "a"].toString();
        auto owner = lib.owners.value(peer);
        if (owner.isEmpty()) continue;
        auto local = lib.docSlice(e["documentId"].toString(current));
        auto target = owner;
        if (local) {
            for (const auto &id : std::as_const(local->doc.order))
                if (local->parts.value(id).segment == peer) { target = id; break; }
        }
        e["peerId"] = target;
        e["peerDoc"] = lib.documentOf(target);
        e["peerTitle"] = lib.part(owner).title;
        edges << e;
    }
    return Json{{"refs", refs}, {"links", edges}}.toVariantMap();
}

QVariantList Session::backlinks(QString pid) const {
    if (cacheIndex && cacheIndex->isOpen()) {
        return cacheIndex->backlinks(pid);
    }
    return {};
}

QVariantList Session::graphNeighbors(QString partId, int depth, int maxNodes) const {
    QVariantList out;
    if (partId.isEmpty() || !lib.hasPart(partId)) return out;
    const int maxDepth = std::clamp(depth, 1, 3);
    const int cap = std::clamp(maxNodes, 1, 60);
    const Part startPart = lib.part(partId);
    const QString startSid = startPart.segment;
    if (startSid.isEmpty()) return out;

    // Build lightweight undirected adjacency from canonical document links and [[wikilinks]].
    QHash<QString, QString> titleToSid;
    for (auto it = lib.owners.cbegin(); it != lib.owners.cend(); ++it) {
        const auto p = lib.part(it.value());
        const QString t = p.title.trimmed().toLower();
        if (!t.isEmpty() && !titleToSid.contains(t)) titleToSid.insert(t, it.key());
        for (const auto &av : lib.meta("segments", it.key()).value("aliases").toArray()) {
            const QString al = av.toString().trimmed().toLower();
            if (!al.isEmpty() && !titleToSid.contains(al)) titleToSid.insert(al, it.key());
        }
    }

    QHash<QString, QSet<QString>> adj;
    for (const auto &lv : lib.allLinks()) {
        const auto e = lv.toObject();
        const QString a = e.value("a").toString();
        const QString b = e.value("b").toString();
        if (!a.isEmpty() && !b.isEmpty() && a != b) {
            adj[a].insert(b);
            adj[b].insert(a);
        }
    }

    static const QRegularExpression wikiRe(R"(\[\[([^\]|#\r\n]+)(?:[#|][^\]\r\n]*)?\]\])");
    auto addWikiEdges = [&](const QString &sid) {
        const QString ownerPid = lib.owners.value(sid);
        if (ownerPid.isEmpty() || !lib.hasPart(ownerPid)) return;
        const auto p = lib.part(ownerPid);
        auto it = wikiRe.globalMatch(p.body);
        while (it.hasNext()) {
            const QString ref = it.next().captured(1).trimmed().toLower();
            const QString targetSid = titleToSid.value(ref);
            if (!targetSid.isEmpty() && targetSid != sid) {
                adj[sid].insert(targetSid);
                adj[targetSid].insert(sid);
            }
        }
    };

    QQueue<QPair<QString, int>> q;
    QSet<QString> visited{startSid};
    QSet<QString> scannedWiki;
    q.enqueue({startSid, 0});

    while (!q.isEmpty() && out.size() < cap) {
        const auto cur = q.dequeue();
        if (cur.second >= maxDepth) continue;
        if (!scannedWiki.contains(cur.first)) {
            scannedWiki.insert(cur.first);
            addWikiEdges(cur.first);
            // Also check cacheIndex backlinks for reverse wikilinks not materialized in docLinks
            const QString curPid = lib.owners.value(cur.first);
            if (!curPid.isEmpty() && cacheIndex && cacheIndex->isOpen()) {
                for (const auto &bv : cacheIndex->backlinks(curPid)) {
                    const QString bSid = bv.toMap().value("sourceSid").toString();
                    if (!bSid.isEmpty() && bSid != cur.first) adj[cur.first].insert(bSid);
                }
            }
        }
        const auto nbrs = adj.value(cur.first);
        for (const QString &nsid : nbrs) {
            if (visited.contains(nsid)) continue;
            visited.insert(nsid);
            const QString ownerPid = lib.owners.value(nsid);
            if (ownerPid.isEmpty() || !lib.hasPart(ownerPid)) continue;
            const auto np = lib.part(ownerPid);
            const QString ndoc = lib.ownerDocumentOf(nsid);
            const QString ndocTitle = ndoc.isEmpty() ? QString() : lib.doc(ndoc).title;
            out.append(QVariantMap{
                {"id", ownerPid},
                {"sid", nsid},
                {"docId", ndoc},
                {"docTitle", ndocTitle},
                {"title", np.title},
                {"hop", cur.second + 1},
                {"snippet", np.body.simplified().left(240)}
            });
            if (out.size() >= cap) break;
            if (cur.second + 1 < maxDepth) q.enqueue({nsid, cur.second + 1});
        }
    }
    return out;
}

QVariantList Session::allImagePinEntries(QString docIdFilter) const {
    QVariantList out;
    for (auto it = lib.docSlices.cbegin(); it != lib.docSlices.cend(); ++it) {
        const QString docId = it.key();
        if (!docIdFilter.isEmpty() && docId != docIdFilter) continue;
        const auto &slice = *it.value();
        const QString docTitle = slice.doc.title;
        for (auto sit = slice.segments.cbegin(); sit != slice.segments.cend(); ++sit) {
            const QJsonObject pinsObj = sit.value().value("imagePins").toObject();
            if (pinsObj.isEmpty()) continue;
            const QString ownerPid = lib.owners.value(sit.key());
            if (ownerPid.isEmpty() || !lib.hasPart(ownerPid)) continue;
            const QString title = lib.part(ownerPid).title;
            for (auto pit = pinsObj.constBegin(); pit != pinsObj.constEnd(); ++pit) {
                const QJsonArray arr = pit.value().toArray();
                QVariantList validPins;
                for (const auto &pv : arr) {
                    if (!pv.isObject()) continue;
                    const QJsonObject po = pv.toObject();
                    const QString txt = po.value("text").toString().trimmed();
                    if (txt.isEmpty()) continue;
                    validPins.append(QVariantMap{
                        {"x", po.value("x").toDouble(0.5)},
                        {"y", po.value("y").toDouble(0.5)},
                        {"text", txt}
                    });
                }
                if (validPins.isEmpty()) continue;
                out.append(QVariantMap{
                    {"partId", ownerPid},
                    {"sid", sit.key()},
                    {"docId", docId},
                    {"docTitle", docTitle},
                    {"title", title},
                    {"asset", pit.key()},
                    {"pins", validPins}
                });
            }
        }
    }
    return out;
}

QVariantList Session::fragmentsByDateRange(QString fromDate, QString toDate) const {
    if (cacheIndex && cacheIndex->isOpen()) {
        return cacheIndex->fragmentsByDateRange(fromDate, toDate);
    }
    return {};
}

QString Session::exportNote(QUrl parent, QVariantList chapters) {
    try {
        vault.flushSync();
        require(parent.isLocalFile(), "请选取本地目录");
        auto file = vault.exportNote(lib, current, parent.toLocalFile(), QJsonArray::fromVariantList(chapters));
        emit notice("已导出到 " + QDir::toNativeSeparators(file));
        return file;
    } catch (std::exception &e) { emit failed(QString::fromUtf8(e.what())); return {}; }
}

QString Session::importImage(QUrl file) {
    QImageReader input(file.toLocalFile());
    input.setAutoTransform(true);
    const QSize size = input.size();
    if (file.isLocalFile() && size.isValid() && qint64(size.width()) * size.height() <= 48000000) {
        auto img = input.read();
        try { if (!img.isNull()) return "![](" + addImage(img) + ")"; }
        catch (const std::exception &e) { emit failed(QString::fromUtf8(e.what())); return {}; }
    }
    emit failed("无法读取图片或像素数超过 4800 万");
    return {};
}

QVariantMap Session::recoverDraft() {
    try { return book->legacyRead(); }
    catch (const std::exception &e) { emit failed(QString::fromUtf8(e.what())); return {}; }
}

bool Session::draft(QVariantMap data) {
    try { book->legacySave(data); }
    catch (const std::exception &e) { emit failed(QString::fromUtf8(e.what())); return false; }
    emit draftsChanged();
    return true;
}

QVariantList Session::drafts() {
    try {
        QString warning;
        auto list = book->all(warning);
        if (!warning.isEmpty()) emit failed(warning);
        return list;
    } catch (const std::exception &e) { emit failed(QString::fromUtf8(e.what())); return {}; }
}

QString Session::beginDraft(QString key) {
    try {
        auto token = book->begin(key, current);
        if (!key.isEmpty()) emit draftsChanged();
        return token;
    } catch (const std::exception &e) { emit failed(QString::fromUtf8(e.what())); return {}; }
}

bool Session::saveDraft(QString token, QVariantMap data) {
    try { book->save(token, data); }
    catch (const std::exception &e) { emit failed(QString::fromUtf8(e.what())); emit draftsChanged(); return false; }
    emit draftsChanged();
    return true;
}

bool Session::endDraft(QString token, bool discard) {
    try { book->end(token, discard); }
    catch (const std::exception &e) { emit failed(QString::fromUtf8(e.what())); return false; }
    emit draftsChanged();
    return true;
}

static QString stamp(const QJsonObject &object) {
    return QString::fromLatin1(QCryptographicHash::hash(QJsonDocument(object).toJson(QJsonDocument::Compact),
                                                        QCryptographicHash::Sha256).toHex());
}

QString Session::editStamp(QString pid) const {
    auto *ds = lib.docSlice(current);
    if (!ds) return {};
    Json data{{"folder", folder()}, {"doc", current}, {"header", ds->doc.header}};
    if (!pid.isEmpty()) {
        if (!ds->doc.order.contains(pid)) return {};
        const auto p = ds->parts.value(pid);
        const auto ownerPid = lib.owners.value(p.segment);
        const auto ownerDoc = lib.ownerDocumentOf(p.segment);
        auto *os = lib.docSlice(ownerDoc);
        data["placement"] = p.raw;
        data["owner"] = lib.part(ownerPid).raw;
        auto segMeta = lib.meta("segments", p.segment);
        segMeta.remove("imagePins");
        segMeta.remove("checkedLines");
        data["meta"] = segMeta;
        data["slice"] = ds->placements.value(pid)["sliceAnchor"];
        data["marks"] = os ? os->placements.value(ownerPid)["derivationBlocks"] : QJsonValue();
        Json formulas;
        if (os) {
            for (auto it = os->formulas.cbegin(); it != os->formulas.cend(); ++it) {
                if (it.value()["cardId"] == p.segment) formulas[it.key()] = it.value();
            }
        }
        data["formulas"] = formulas;
    }
    return stamp(data);
}

bool Session::guard(const Json &a) {
    if ((a.contains("expectedFolder") && a["expectedFolder"] != folder()) ||
        (a.contains("expectedDoc") && a["expectedDoc"] != current) ||
        (a.contains("draftToken") && !book->valid(a["draftToken"].toString(), current))) {
        emit failed("编辑已结束或来源已切换，未写入当前文档");
        return false;
    }
    return true;
}

void Session::preserveConflict(QString action, QVariantMap args) {
    if (!QStringList{"edit", "create", "document", "rename", "formula"}.contains(action)) return;
    const auto part = lib.part(args.value("id").toString());
    auto mode = action == "edit" || action == "create" ? QString("card") : action;
    if (part.reference) mode = "reference";
    if (action == "formula") mode = "review";
    if (action == "document" && args.value("concept").toBool()) mode = "concept";
    if (mode == "card" && lib.doc(current).conceptPage()) mode = "sheet";
    const auto token = args.value("draftToken").toString();
    if (book->checkpointed(token, part.id, current, args)) return;
    const auto owner = lib.part(lib.owners.value(part.segment));
    args.remove("draftToken");
    args["mode"] = mode;
    args["doc"] = current;
    args["conflict"] = true;
    for (QString key : {"expectedBase", "expectedFolder", "expectedDoc", "writeGroup", "live", "base"}) args.remove(key);
    if (!args.contains("title")) args["title"] = owner.title;
    if (!args.contains("body")) args["body"] = owner.body;
    args["marks"] = args.value("derivations").toList();
    args["tags"] = args.value("tags").toStringList().join("，");
    try {
        auto copy = book->begin({}, current);
        try { book->save(copy, args); } catch (...) { book->end(copy, false); throw; }
        book->end(copy, false);
        emit draftsChanged();
        emit notice("未覆盖外部版本，已保留冲突副本");
    } catch (const std::exception &e) { emit failed(QString::fromUtf8(e.what())); }
}

QString Session::pasteImage() {
    const auto image = QGuiApplication::clipboard()->image();
    if (image.isNull()) return {};
    try { return "![](" + addImage(image) + ")"; }
    catch (std::exception &e) { emit failed(QString::fromUtf8(e.what())); return {}; }
}

QVariantList Session::search(QString query, int limit) const {
    if (cacheIndex && cacheIndex->isOpen()) {
        return cacheIndex->search(query, limit);
    }
    return {};
}

QVariantList Session::sources() const {
    QVariantList list;
    for (const auto &docId : lib.order()) {
        if (docId == current) continue;
        auto *ds = lib.docSlice(docId);
        if (!ds) continue;
        for (const auto &pid : std::as_const(ds->doc.order)) {
            const auto &p = ds->parts.value(pid);
            if (!p.reference)
                list.append(QVariantMap{{"id", pid}, {"documentId", docId}, {"origin", ds->doc.title},
                                        {"title", p.title}, {"body", p.body}, {"tags", p.tags()}});
        }
    }
    return list;
}

QVariantList Session::allFragments() const {
    if (!cachedFragments.isEmpty()) return cachedFragments;
    if (cacheIndex && cacheIndex->isOpen()) {
        cachedFragments = cacheIndex->allFragments();
        return cachedFragments;
    }
    return {};
}

QVariantList Session::allFragmentLightTerms() const {
    if (cacheIndex && cacheIndex->isOpen()) {
        return cacheIndex->allFragmentLightTerms();
    }
    return {};
}

QVariantMap Session::view() const {
    if (!cachedView.isEmpty() && cachedView.value("id") == current) return cachedView;
    auto *curSlice = lib.docSlice(current);
    if (!curSlice) return {};
    const auto &doc = curSlice->doc;
    QJsonArray docs, items, links;
    QSet<QString> extra;
    const auto plan = lib.readingOrder(current, &extra);
    const auto frames = curSlice->docMeta["frames"].toArray();
    QStringList tags;
    QMap<QString, QString> ownerIds;
    QMap<QString, int> uses;
    int affected = 0;

    for (const auto &id : lib.order()) {
        auto *ds = lib.docSlice(id);
        if (!ds) continue;
        QJsonArray sheets;
        QString text;
        int itemCount = 0;
        bool paper = !ds->docMeta["pdfSource"].toObject().isEmpty();
        for (const auto &pid : std::as_const(ds->doc.order)) {
            const auto &placed = ds->parts.value(pid);
            const auto ownerPid = lib.owners.value(placed.segment);
            const auto owner = lib.part(ownerPid);
            if (placed.reference) uses[owner.segment]++;
            else { ownerIds[owner.segment] = id; tags << owner.tags(); itemCount++; }
            paper |= lib.meta("segments", owner.segment)["source"].toObject()["type"] == "pdf";
            if (QCoreApplication::applicationName() != "FolioNative") text += owner.title + "\n" + owner.body + "\n";
            if (ds->doc.conceptPage() && !placed.reference)
                sheets.append(Json{{"id", pid}, {"title", owner.title}, {"body", owner.body.left(1024)}});
        }
        docs.append(Json{
            {"id", id}, {"title", ds->doc.title}, {"concept", ds->doc.conceptPage()},
            {"sheets", sheets}, {"text", text}, {"paper", paper},
            {"description", ds->doc.header.section('\n', 1).trimmed()},
            {"label", ds->docMeta["pdfSource"].toObject()["label"]},
            {"workspaceId", ds->docMeta["workspaceId"].toString()},
            {"inbox", ds->docMeta["inbox"].toBool()},
            {"itemCount", itemCount}
        });
    }

    QSet<QString> here;
    QMap<QString, QList<Json>> attachments;
    // Collect formulas only for segments present in the current doc.
    QSet<QString> curOwnerDocs;
    for (const auto &id : std::as_const(doc.order)) {
        const auto sid = curSlice->parts.value(id).segment;
        const auto oDoc = lib.ownerDocumentOf(sid);
        if (!oDoc.isEmpty()) curOwnerDocs.insert(oDoc);
    }
    for (const auto &oDoc : std::as_const(curOwnerDocs)) {
        auto *os = lib.docSlice(oDoc);
        if (!os) continue;
        for (const auto &val : std::as_const(os->formulas)) {
            auto a = val;
            const auto sid = a["cardId"].toString();
            int row = formulaLine(lib.part(lib.owners.value(sid)).body, a);
            if (row < 0) continue;
            a["row"] = row;
            attachments[sid].append(a);
        }
    }

    const auto docLinksArr = lib.docLinks(current);
    for (const auto &id : std::as_const(doc.order)) {
        const auto &placed = curSlice->parts.value(id);
        const auto ownerPid = lib.owners.value(placed.segment);
        const auto owner = lib.part(ownerPid);
        Json v = curSlice->placements.value(id);
        Json s = lib.meta("segments", placed.segment);
        v["id"] = id;
        v["sid"] = placed.segment;
        v["title"] = owner.title;
        v["body"] = owner.body;
        v["reference"] = placed.reference;
        QJsonArray derivations;
        for (const auto &b : v.value("derivationBlocks").toArray()) {
            const auto block = b.toObject();
            auto n = resolveLine(owner.body, block["anchor"].toObject());
            if (n >= 0) derivations.append(Json{{"line", n}, {"mode", block["mode"]}});
        }
        v["derivations"] = derivations;
        v["tags"] = QJsonArray::fromStringList(owner.tags());
        v["owner"] = ownerIds.value(placed.segment);
        v["ownerId"] = owner.id;
        v["originTitle"] = lib.doc(ownerIds.value(placed.segment)).title;
        auto names = owner.names();
        if (lib.doc(ownerIds.value(placed.segment)).conceptPage()) names << v["originTitle"].toString();
        names.removeDuplicates();
        v["concepts"] = QJsonArray::fromStringList(names);
        v["color"] = s["color"];
        v["usage"] = uses.value(placed.segment);
        v["checkedLines"] = v.value("checkedLines").toArray();
        v["aliases"] = s.value("aliases").toArray();
        if (!placed.reference) affected += uses.value(placed.segment);
        if (attachments.contains(placed.segment)) {
            auto &list = attachments[placed.segment];
            std::sort(list.begin(), list.end(), [](const Json &l, const Json &r) { return l["row"].toInt() < r["row"].toInt(); });
            QJsonArray all;
            for (const auto &a : std::as_const(list)) all.append(a);
            v["formula"] = all.first();
            v["formulas"] = all;
        }
        const auto kind = s["kind"].toString();
        v["kind"] = kind.isEmpty() ? QString("text") : kind;
        v["compareTargets"] = s.value("compareTargets").toArray();
        const auto createdAt = s["createdAt"].toString();
        v["createdAt"] = createdAt;
        v["updatedAt"] = s["updatedAt"].toString(createdAt);
        v["source"] = s["source"];
        v["context"] = placed.context();
        v["extra"] = extra.contains(id);
        for (const auto &frame : frames)
            if (frame.toObject()["memberIds"].toArray().contains(id))
                v["frameTitle"] = frame.toObject()["title"];
        auto anchor = v.value("sliceAnchor").toObject();
        int line = resolveLine(owner.body, anchor);
        v["sliceLine"] = line;
        const auto label = line >= 0 ? lineLabel(owner.body, line) : QString{};
        v["placementTitle"] = label.isEmpty() ? owner.title : label;
        v["lost"] = !anchor.isEmpty() && line < 0;
        QJsonArray rows;
        for (const auto &entry : docLinksArr) {
            auto e = entry.toObject();
            if (e["b"] != placed.segment || e["documentId"].toString(current) != current) continue;
            auto original = lib.part(lib.owners.value(e["a"].toString()));
            if (original.id.isEmpty()) continue;
            for (const auto &row : e["rowRefs"].toArray()) {
                auto r = row.toObject();
                int from = resolveLine(original.body, r["sourceAnchor"].toObject());
                int dest = resolveLine(owner.body, r["targetAnchor"].toObject());
                rows << Json{
                    {"source", original.id}, {"sid", original.segment}, {"doc", ownerIds.value(original.segment)},
                    {"title", original.title}, {"sourceLine", from}, {"whole", r["sourceWholeCard"].toBool()},
                    {"sourceBody", original.body}, {"sourceDoc", lib.doc(ownerIds.value(original.segment)).title},
                    {"body", from >= 0 ? lineLabel(original.body, from) : original.body},
                    {"line", dest}, {"target", lineLabel(owner.body, dest)}
                };
            }
        }
        v["rows"] = rows;
        here.insert(placed.segment);
        items.append(v);
    }

    for (const auto &link : docLinksArr) {
        auto edge = link.toObject();
        if (here.contains(edge["a"].toString()) && here.contains(edge["b"].toString()) &&
            edge["documentId"].toString(current) == current) {
            links.append(edge);
        }
    }

    // Reconstruct compact delta history for current doc once and cache in memory.
    if (!cachedHistory.contains(current)) {
        cachedHistory[current] = lib.historyFor(current, QDir(folder()));
        cachedHistoryCount[current] = lib.historyCount.value(current, cachedHistory[current].size());
    }
    QJsonArray history;
    for (const auto &h : std::as_const(cachedHistory[current])) {
        auto e = h.toObject();
        const auto segOwner = lib.owners.value(e["segmentId"].toString());
        e["title"] = segOwner.isEmpty() ? QString() : lib.part(segOwner).title;
        if (e.contains("targetId")) {
            const auto tOwner = lib.owners.value(e["targetId"].toString());
            e["targetTitle"] = tOwner.isEmpty() ? QString() : lib.part(tOwner).title;
        }
        history.append(e);
    }

    tags.removeDuplicates();
    cachedView = Json{
        {"docs", docs}, {"id", current}, {"title", doc.title}, {"concept", doc.conceptPage()},
        {"tags", QJsonArray::fromStringList(tags)}, {"affected", affected},
        {"canUndo", !past.isEmpty()}, {"canRedo", !future.isEmpty()},
        {"description", doc.header.section('\n', 1).trimmed()},
        {"items", items}, {"links", links}, {"frames", frames},
        {"plan", QJsonArray::fromStringList(plan)},
        {"pdf", transientPdf.isEmpty() ? curSlice->docMeta["pdfSource"] : QJsonValue(transientPdf)},
        {"history", history},
        {"stream", curSlice->docMeta["pdfStreamSession"].toObject()["enabled"].toBool()},
        {"workspaces", lib.manifest->workspaces}
    }.toVariantMap();
    return cachedView;
}

static QVariantMap studyData(const Library &lib) {
    return {
        {"schedules", lib.study->schedules.toVariantMap()},
        {"flashcardDecks", lib.study->flashcardDecks.toVariantMap()},
        {"flashcards", lib.study->flashcards.toVariantMap()}
    };
}

QVariantMap Session::study(QString vaultId) const {
    return rules ? rules->run("studyView", {studyData(lib), vaultId}).toMap() : QVariantMap{};
}

QString Session::studyStamp() const {
    return stamp(Json::fromVariantMap(studyData(lib)));
}

bool Session::learnChecked(QString name, QVariantList args, QVariantMap expected) {
    if (!guard(Json::fromVariantMap(expected))) return false;
    if (expected.contains("expectedStudy") && expected.value("expectedStudy") != studyStamp()) {
        emit failed("学习记录已改变，请核对后再保存");
        return false;
    }
    return learn(name, args);
}

bool Session::learn(QString name, QVariantList args) {
    if (committing) return false;
    if (!rules) { emit failed("学习服务未就绪"); return false; }
    auto result = rules->run("studyChange", {studyData(lib), name, args});
    if (!result.isValid()) return false;
    if (result.toMap() == studyData(lib)) return true;
    return commit([&](Library &w) {
        auto out = Json::fromVariantMap(result.toMap());
        auto &st = w.mutateStudy();
        st.schedules = out["schedules"].toObject();
        st.flashcardDecks = out["flashcardDecks"].toObject();
        st.flashcards = out["flashcards"].toObject();
    });
}

bool Session::commit(std::function<void(Library &)> work, QString group, bool copyOnly, bool forceSync) {
    if (committing) return false;
    QScopedValueRollback<bool> guardCommit(committing, true);
    auto next = lib;
    next.clearPendingHistory();
    try {
        work(next);
        if (copyOnly) return true;
        const bool syncNow = forceSync || !isInteractiveApp();
        if (syncNow) {
            vault.saveSync(lib, next);
        } else {
            ++pendingSaveCount;
            emit savingChanged();
            vault.saveAsync(lib, next, [this, epoch = libraryEpoch](quint64, QString err) {
                QMetaObject::invokeMethod(this, [this, epoch, err] {
                    if (epoch != libraryEpoch) return;
                    pendingSaveCount = std::max(0, pendingSaveCount - 1);
                    emit savingChanged();
                    if (!err.isEmpty()) {
                        checkDisk();
                        emit failed(err);
                    } else if (cacheIndex && cacheIndex->isOpen()) {
                        try { cacheIndex->updateFileStamps(vault.knownStamps()); } catch (...) {}
                    }
                }, Qt::QueuedConnection);
            });
        }
    } catch (std::exception &e) {
        checkDisk();
        emit failed(QString::fromUtf8(e.what()));
        return false;
    }
    appendSessionHistory(next);
    next.clearPendingHistory();
    if (group.isEmpty() || lastWrite != group) past.append({lib, current});
    lastWrite = group;
    if (past.size() > 60) past.removeFirst();
    future.clear();
    const auto beforeLib = lib;
    lib = next;
    syncCacheIndex(beforeLib, lib);
    syncAiProposalsStale(beforeLib, lib);
    cachedView.clear();
    cachedFragments.clear();
    watch();
    if (!lib.hasDoc(current)) current = lib.order().first();
    emit changed();
    return true;
}

void Session::undo(bool redo) {
    if (committing) return;
    QScopedValueRollback<bool> guardCommit(committing, true);
    lastWrite.clear();
    auto &src = redo ? future : past, &dst = redo ? past : future;
    if (src.isEmpty()) return;
    auto target = src.last();
    try {
        if (!isInteractiveApp()) vault.saveSync(lib, target.lib);
        else {
            ++pendingSaveCount;
            emit savingChanged();
            vault.saveAsync(lib, target.lib, [this, epoch = libraryEpoch](quint64, QString err) {
                QMetaObject::invokeMethod(this, [this, epoch, err] {
                    if (epoch != libraryEpoch) return;
                    pendingSaveCount = std::max(0, pendingSaveCount - 1);
                    emit savingChanged();
                    if (!err.isEmpty()) {
                        checkDisk();
                        emit failed(err);
                    } else if (cacheIndex && cacheIndex->isOpen()) {
                        try { cacheIndex->updateFileStamps(vault.knownStamps()); } catch (...) {}
                    }
                }, Qt::QueuedConnection);
            });
        }
    } catch (std::exception &e) {
        checkDisk();
        emit failed(QString::fromUtf8(e.what()));
        return;
    }
    src.removeLast();
    dst.append({lib, current});
    const auto beforeLib = lib;
    lib = target.lib;
    lib.clearPendingHistory();
    syncCacheIndex(beforeLib, lib);
    syncAiProposalsStale(beforeLib, lib);
    cachedView.clear();
    cachedFragments.clear();
    watch();
    current = target.current;
    auto source = lib.meta("documents", current)["pdfSource"].toObject();
    if (vault.asset(source["path"].toString()) != path || dst.last().current != current) refresh();
    else emit changed();
}

void Session::attach(QUrl file) {
    if (!file.isLocalFile()) return;
    bool ok = commit([&](Library &w) {
        require(pdf->readable(file.toLocalFile()), "PDF 损坏或需要密码，已保留原文档");
        const auto key = vault.importPdf(file.toLocalFile());
        auto d = w.meta("documents", current);
        d["pdfSource"] = Json{{"path", key}, {"type", "pdf"}, {"label", file.fileName()}, {"page", 1}};
        w.setMeta("documents", current, d);
    });
    if (ok) refresh();
}

static QString compareAutoTitle(const Library &lib, const QJsonArray &targets) {
    QStringList names;
    static const QRegularExpression link(R"(\[\[([^\]|#\n]+)(?:[|#]([^\]\n]*))?\]\])");
    for (const auto &value : targets) {
        const auto owner = lib.owners.value(value.toString().trimmed());
        if (owner.isEmpty()) continue;
        QString name = lib.part(owner).title.trimmed();
        for (auto m = link.match(name); m.hasMatch(); m = link.match(name))
            name.replace(m.capturedStart(), m.capturedLength(), (m.captured(2).isEmpty() ? m.captured(1) : m.captured(2)).trimmed());
        name = name.trimmed();
        if (!name.isEmpty() && !names.contains(name)) names << name;
    }
    return names.size() >= 2 ? names.join(" vs ") : QString();
}

bool Session::apply(QString action, QVariantMap args) {
    if (committing) return false;
    auto a = Json::fromVariantMap(args);
    if (!guard(a)) return false;
    auto id = a["id"].toString(), title = a["title"].toString(), body = a["body"].toString();
    if (a.contains("expectedBase") && (a["expectedBase"].toString().isEmpty() || a["expectedBase"] != editStamp(id))) {
        preserveConflict(action, args);
        emit failed("来源已发生变化，请先核对原文，未覆盖现有内容");
        return false;
    }
    QString nextDoc, focus, recognizeId;
    int removedCount = 0;
    int downgradedCount = 0;
    const auto previousSid = lib.part(id).segment;
    const auto targetSid = lib.part(a["target"].toString()).segment;
    const auto originalDoc = current;
    const bool copyOnly = a["copyOnly"].toBool() && (action == "crop" || action == "image");
    bool ok = commit([&](Library &w) {
        if (action == "stream") w.stream(current, a["value"].toBool());
        else if (action == "document") {
            nextDoc = w.createDocument(title, a["concept"].toBool());
            if (!a["workspaceId"].toString().isEmpty()) {
                auto dm = w.meta("documents", nextDoc);
                dm["workspaceId"] = a["workspaceId"].toString();
                w.setMeta("documents", nextDoc, dm);
            }
            if (a["concept"].toBool() && (!body.trimmed().isEmpty() || !a["sheet"].toString().trimmed().isEmpty())) {
                focus = w.create(nextDoc, a["sheet"].toString(title), body, "text");
                w.touchConcepts(focus);
            }
        } else if (action == "openSheet") {
            nextDoc = w.ensureSheet(title, a["sheet"].toString());
        } else if (action == "rename") {
            w.rename(current, title);
            if (a.contains("description")) {
                auto text = a["description"].toString().trimmed();
                require(!text.contains("<!-- chenxi:", Qt::CaseInsensitive), "说明不能包含内部块标记");
                auto &slice = w.mutateDoc(current, true);
                auto &header = slice.doc.header;
                auto heading = QRegularExpression("(?m)^#[ \t]+[^\n]+").match(header);
                require(heading.hasMatch(), "找不到标题");
                header.truncate(heading.capturedEnd());
                if (!text.isEmpty()) header += "\n\n" + text;
            }
        } else if (action == "removeDocument") {
            require(id == current, "文档已改变");
            w.removeDocument(current);
            nextDoc = w.order().first();
        } else if (action == "remove") {
            if (w.doc(current).conceptPage() && !w.part(id).reference) {
                int n = 0;
                for (const auto &pid : w.doc(current).order) if (!w.part(pid).reference) ++n;
                require(n > 1, "至少保留一个义项");
            }
            w.remove(current, id);
        } else if (action == "reference") {
            focus = w.reference(current, a["sid"].toString());
        } else if (action == "referenceConcept") {
            focus = w.referenceConcept(current, a["conceptId"].toString());
        } else if (action == "edit") {
            require(w.doc(current).order.contains(id), "碎片已切换，请重新打开");
            auto owner = w.owners.value(w.part(id).segment);
            auto doc = w.documentOf(owner);
            require(!doc.isEmpty(), "来源不存在");
            if (id != owner) {
                if (a.contains("context")) w.mutatePart(id, true).setContext(a["context"].toString());
                if (a.contains("line")) w.setSlice(current, id, a["line"].toInt(-1));
                if (!a["writeSource"].toBool()) return;
            }
            if (id == owner && a.contains("kind")) {
                auto kind = a["kind"].toString();
                require(QStringList{"text", "concept", "compare", "formula", "image", "excerpt"}.contains(kind), "无效的碎片类型");
                auto sid = w.part(owner).segment;
                auto meta = w.meta("segments", sid);
                meta["kind"] = kind;
                w.setMeta("segments", sid, meta);
            }
            if (id == owner && w.meta("segments", w.part(owner).segment)["kind"].toString() == "compare") {
                const auto sid = w.part(owner).segment;
                const auto targets = a.contains("compareTargets") ? a["compareTargets"].toArray() : w.meta("segments", sid)["compareTargets"].toArray();
                const auto autoTitle = compareAutoTitle(w, targets);
                if (!autoTitle.isEmpty()) title = autoTitle;
            }
            const QString oldTitle = w.part(owner).title.trimmed();
            const QString ownerSid = w.part(owner).segment;
            w.update(doc, owner, title, body);
            const QString newTitle = w.part(owner).title.trimmed();
            if (id == owner && !oldTitle.isEmpty() && !newTitle.isEmpty() && oldTitle != newTitle) {
                const QRegularExpression wikiRe(R"(\[\[([^|#\]\n]+)((?:#[^|\]\n]*)?(?:\|[^\]\n]*)?)\]\])");
                auto rewriteLinks = [&](const QString &src) {
                    if (!src.contains("[[")) return src;
                    QString out;
                    int last = 0;
                    auto it = wikiRe.globalMatch(src);
                    while (it.hasNext()) {
                        auto m = it.next();
                        out += src.mid(last, m.capturedStart() - last);
                        if (m.captured(1).trimmed().compare(oldTitle, Qt::CaseInsensitive) == 0)
                            out += "[[" + newTitle + m.captured(2) + "]]";
                        else
                            out += m.captured(0);
                        last = m.capturedEnd();
                    }
                    out += src.mid(last);
                    return out;
                };
                for (const auto &dId : w.order()) {
                    if (!w.hasDoc(dId)) continue;
                    const auto docOrder = w.doc(dId).order;
                    for (const auto &pId : docOrder) {
                        if (pId == owner) continue;
                        const auto part = w.part(pId);
                        if (part.id.isEmpty() || w.owners.value(part.segment) != pId) continue;
                        QString nextTitle = rewriteLinks(part.title);
                        const QString nextBody = rewriteLinks(part.body);
                        const auto segMeta = w.meta("segments", part.segment);
                        if (segMeta["kind"].toString() == "compare") {
                            const auto ct = segMeta["compareTargets"].toArray();
                            if (ct.contains(ownerSid)) {
                                const auto autoTitle = compareAutoTitle(w, ct);
                                if (!autoTitle.isEmpty()) nextTitle = autoTitle;
                            }
                        }
                        if (nextTitle != part.title || nextBody != part.body)
                            w.update(dId, pId, nextTitle, nextBody);
                    }
                }
            }
            if (a.contains("derivations")) w.setDerivations(id, a["derivations"].toArray());
            if (a.contains("tags")) w.mutatePart(owner, true).setTags(args["tags"].toStringList());
            if (QCoreApplication::applicationName() != "FolioNative") w.touchConcepts(owner);
        } else if (action == "formula") {
            auto attachment = w.meta("formulaAttachments", a["attachment"].toString());
            auto key = attachment["cropAsset"].toString();
            require(matchesAsset(key, assetHash(vault.asset(key))), "公式原图丢失或已变化，未改动正文");
            w.changeFormula(current, id, a["attachment"].toString(), a["latex"].toString().trimmed());
            focus = id;
        } else if (action == "crop" || action == "image") {
            auto rect = a["rect"].toArray();
            require(rect.size() == 4 && pdf->number > 0, "请先框选公式");
            for (const auto &value : rect) require(value.isDouble() && value.toDouble() >= 0 && value.toDouble() <= 1, "框选范围超出页面");
            require(rect[0].toDouble() + rect[2].toDouble() <= 1.000001 && rect[1].toDouble() + rect[3].toDouble() <= 1.000001, "框选范围超出页面");
            QSize extent;
            auto image = pdf->requestImage("", &extent, QSize(2400, 0));
            QRect area(qRound(rect[0].toDouble() * extent.width()), qRound(rect[1].toDouble() * extent.height()),
                       qRound(rect[2].toDouble() * extent.width()), qRound(rect[3].toDouble() * extent.height()));
            require(!image.isNull() && area.width() >= 8 && area.height() >= 8, "请扩大框选范围");
            if (action == "crop" && a["fit"].toBool()) {
                area = fitInk(image, area, avoidEdges);
                rect = QJsonArray{double(area.x()) / extent.width(), double(area.y()) / extent.height(),
                                  double(area.width()) / extent.width(), double(area.height()) / extent.height()};
            }
            auto asset = addImage(image.copy(area.intersected(image.rect())));
            auto src = readerSource();
            src["page"] = pdf->number;
            src["rect"] = rect;
            src["locator"] = Json{{"folioCrop", action == "crop" ? "formula" : "chart"}};
            if (copyOnly) {
                if (action == "crop") {
                    QFile file(path);
                    QCryptographicHash hash(QCryptographicHash::Sha256);
                    require(file.open(QIODevice::ReadOnly) && hash.addData(&file), "原文读取失败");
                    copyCrop(asset, {{"pdfHash", QString::fromLatin1(hash.result().toHex())}, {"pdfPath", src["path"]}, {"page", pdf->number}, {"rect", rect}});
                } else copyCrop(asset);
                return;
            }
            focus = w.create(current, (action == "image" ? "图表 · P" : "公式 · P") + QString::number(pdf->number), "![](" + asset + ")", "image", src);
            if (action == "image") { w.appendClip(current, focus); return; }
            QFile file(path);
            QCryptographicHash hash(QCryptographicHash::Sha256);
            require(file.open(QIODevice::ReadOnly) && hash.addData(&file), "原文读取失败");
            w.formula(focus, asset, {{"pdfHash", QString::fromLatin1(hash.result().toHex())},
                                     {"pdfPath", src["path"]}, {"page", pdf->number}, {"rect", rect}});
            const auto focusSid = w.part(focus).segment;
            for (const auto &v : w.docFormulas(current)) {
                if (v["cardId"] == focusSid) recognizeId = v["id"].toString();
            }
            if (!ocrAvailable() && !recognizeId.isEmpty()) {
                auto info = w.meta("formulaAttachments", recognizeId);
                info["ocrStatus"] = "failed";
                w.setMeta("formulaAttachments", recognizeId, info);
                recognizeId.clear();
            }
            w.appendClip(current, focus);
        } else if (action == "create") {
            Json src;
            if (a.contains("rect")) {
                src = readerSource();
                require(pdf->number > 0 && !src.isEmpty(), "请先打开 PDF");
                src["page"] = pdf->number;
                src["rect"] = a["rect"];
                src.remove("locator");
                if (!a["lines"].toArray().isEmpty())
                    src["locator"] = Json{{"folioLines", QString::fromUtf8(QJsonDocument(a["lines"].toArray()).toJson(QJsonDocument::Compact))}};
            }
            if (a["kind"].toString() == "compare") {
                const auto autoTitle = compareAutoTitle(w, a["compareTargets"].toArray());
                if (!autoTitle.isEmpty()) title = autoTitle;
            }
            focus = w.create(current, title, body, a["kind"].toString("text"), src);
            if (a.contains("tags")) w.mutatePart(focus, true).setTags(args["tags"].toStringList());
            if (QCoreApplication::applicationName() != "FolioNative") w.touchConcepts(focus);
            if (!src.isEmpty()) w.appendClip(current, focus);
        } else if (action == "join") {
            w.join(current, id, a["target"].toString(), a["slot"].toInt());
        } else if (action == "link") {
            auto other = a["target"].toString();
            const auto curOrder = w.doc(current).order;
            require(id != other && curOrder.contains(id) && curOrder.contains(other), "请选择另一张卡片");
            w.link(id, other, current);
        } else if (action == "insertWikiLink") {
            require(w.hasPart(id), "找不到源碎片");
            const QString srcDoc = w.documentOf(id);
            QString targetTitle = a["targetTitle"].toString().trimmed();
            const QString other = a["target"].toString();
            if (targetTitle.isEmpty() && !other.isEmpty() && w.hasPart(other)) {
                targetTitle = w.part(other).title.trimmed();
            }
            require(!targetTitle.isEmpty(), "缺少双链目标标题");
            const auto srcPart = w.part(id);
            const QString wiki = QStringLiteral("[[%1]]").arg(targetTitle);
            if (!srcPart.body.contains(wiki, Qt::CaseInsensitive)) {
                const QString trimmedBody = srcPart.body.trimmed();
                const QString nextBody = trimmedBody.isEmpty()
                    ? QStringLiteral("- 关联 %1").arg(wiki)
                    : (srcPart.body + (srcPart.body.endsWith(QLatin1Char('\n')) ? QString() : QStringLiteral("\n"))
                       + QStringLiteral("- 关联 %1").arg(wiki));
                w.update(srcDoc, id, srcPart.title, nextBody);
            }
        } else if (action == "frameWire") {
            auto target = a["target"].toString();
            bool added = false;
            for (const auto &frame : w.meta("documents", current)["frames"].toArray()) {
                auto f = frame.toObject();
                if (f["id"] != id) continue;
                for (const auto &pid : f["memberIds"].toArray()) {
                    if (w.part(pid.toString()).segment == w.part(target).segment) continue;
                    w.connectCards(current, pid.toString(), target, "derive");
                    added = true;
                }
            }
            require(added, "未找到可关联的成员");
        } else if (action == "connect") {
            auto target = a["target"].toString(), kind = a["kind"].toString();
            w.connectCards(current, id, target, kind, a["line"].toInt(-1), a["from"].toInt(-1));
            if (a.contains("label")) w.reviseLink(current, w.part(id).segment, w.part(target).segment, kind, a["label"].toString());
        } else if (action == "revise") {
            w.reviseLink(current, a["a"].toString(), a["b"].toString(), a["kind"].toString(), a["label"].toString(), a["rowId"].toString());
        } else if (action == "collapse") {
            require(w.doc(current).order.contains(id), "碎片不在当前文档");
            auto pos = w.meta("placements", id);
            pos["collapsed"] = a["value"].toBool();
            w.setMeta("placements", id, pos);
        } else if (action == "unlink") {
            w.disconnectCards(current, a["a"].toString(), a["b"].toString());
        } else if (action == "layout") {
            w.layout(current, a["scatter"].toBool(), a["width"].toDouble(), a["heights"].toObject());
        } else if (action == "frame") {
            w.setFrame(current, id, title, args["members"].toStringList(), a["command"].toString(), a["x"].toDouble(), a["y"].toDouble(), a["color"].toString());
        } else if (action == "batch") {
            for (const auto &val : a["list"].toArray()) {
                auto p = val.toObject();
                w.move(current, p["id"].toString(), p["x"].toDouble(), p["y"].toDouble(), a["scatter"].toBool());
            }
            if (!id.isEmpty()) w.setFrame(current, id, {}, args["members"].toStringList(), "assign");
            else if (a["release"].toBool()) w.setFrame(current, {}, {}, args["members"].toStringList(), "release");
        } else if (action == "split") {
            w.split(current, id);
        } else if (action == "move") {
            w.move(current, id, a["x"].toDouble(), a["y"].toDouble(), a["scatter"].toBool());
        } else if (action == "stage") {
            for (const auto &pid : w.doc(current).order) {
                if (!id.isEmpty() && !w.stack(current, id).contains(pid)) continue;
                auto p = w.meta("placements", pid);
                p["knowledgeStaged"] = a["value"];
                w.setMeta("placements", pid, p);
            }
            if (!id.isEmpty() && a.contains("x")) w.move(current, id, a["x"].toDouble(), a["y"].toDouble(), false);
        } else if (action == "toggleCheckedLine") {
            require(w.doc(current).order.contains(id), "碎片不在当前文档");
            auto pos = w.meta("placements", id);
            const int line = a["line"].toInt(-1);
            require(line >= 0, "行号无效");
            QList<int> kept;
            bool removed = false;
            for (const auto &v : pos.value("checkedLines").toArray()) {
                const int n = v.toInt();
                if (n == line) { removed = true; continue; }
                kept << n;
            }
            if (!removed) kept << line;
            std::sort(kept.begin(), kept.end());
            QJsonArray next;
            for (int n : kept) next.append(n);
            pos["checkedLines"] = next;
            w.setMeta("placements", id, pos);
        } else if (action == "createWorkspace") {
            const auto name = a["name"].toString().trimmed();
            require(!name.isEmpty(), "工作区名称不能为空");
            w.mutateManifest().workspaces.append(Json{{"id", uid("ws-")}, {"name", name}});
        } else if (action == "renameWorkspace") {
            const auto name = a["name"].toString().trimmed();
            require(!name.isEmpty(), "工作区名称不能为空");
            auto &ws = w.mutateManifest().workspaces;
            bool found = false;
            for (int i = 0; i < ws.size(); ++i) {
                auto o = ws[i].toObject();
                if (o["id"].toString() == id) { o["name"] = name; ws[i] = o; found = true; break; }
            }
            require(found, "工作区不存在");
        } else if (action == "removeWorkspace") {
            auto &ws = w.mutateManifest().workspaces;
            QJsonArray kept;
            for (const auto &v : ws) if (v.toObject()["id"].toString() != id) kept.append(v);
            ws = kept;
            for (const auto &did : w.order()) {
                auto d = w.meta("documents", did);
                if (d["workspaceId"].toString() == id) {
                    d.remove("workspaceId");
                    w.setMeta("documents", did, d);
                }
            }
        } else if (action == "moveDocumentWorkspace") {
            require(w.hasDoc(id), "文档不存在");
            auto d = w.meta("documents", id);
            if (a["workspaceId"].toString().isEmpty()) d.remove("workspaceId");
            else d["workspaceId"] = a["workspaceId"].toString();
            w.setMeta("documents", id, d);
        } else if (action == "openInbox") {
            QString inbox;
            for (const auto &did : w.order()) if (w.meta("documents", did).value("inbox").toBool()) { inbox = did; break; }
            if (inbox.isEmpty()) {
                inbox = w.createDocument("待整理", false);
                auto dm = w.meta("documents", inbox);
                dm["inbox"] = true;
                w.setMeta("documents", inbox, dm);
            }
            nextDoc = inbox;
        } else if (action == "createInInbox") {
            QString inbox;
            for (const auto &did : w.order()) if (w.meta("documents", did).value("inbox").toBool()) { inbox = did; break; }
            if (inbox.isEmpty()) {
                inbox = w.createDocument("待整理", false);
                auto dm = w.meta("documents", inbox);
                dm["inbox"] = true;
                w.setMeta("documents", inbox, dm);
            }
            focus = w.create(inbox, title, body, a["kind"].toString("text"));
            nextDoc = inbox;
        } else if (action == "moveFragmentToDoc") {
            const auto target = a["targetDoc"].toString();
            require(w.doc(current).order.contains(id), "碎片不在当前文档");
            require(w.hasDoc(target) && target != current, "目标文档无效");
            if (w.stack(current, id).size() > 1) w.split(current, id);
            w.setFrame(current, {}, {}, {id}, "release");
            w.movePartToDoc(current, target, id);
            const int idx = w.doc(target).order.indexOf(id);
            auto pos = w.meta("placements", id);
            const double x = 40.0 + (idx % 3) * 328.0, y = 55.0 + (idx / 3) * 288.0;
            pos["x"] = x;
            pos["y"] = y;
            Json cap{{"x", x}, {"y", y}};
            pos["capture"] = cap;
            pos["scatterPos"] = cap;
            w.setMeta("placements", id, pos);
        } else if (action == "migrateConcepts") {
            QStringList conceptIds;
            for (const auto &did : w.order()) if (w.doc(did).conceptPage()) conceptIds << did;
            if (conceptIds.isEmpty()) return;
            QString targetDoc;
            for (const auto &did : w.order()) {
                if (w.doc(did).conceptPage()) continue;
                if (w.meta("documents", did).value("migratedConcepts").toBool()) { targetDoc = did; break; }
            }
            if (targetDoc.isEmpty()) {
                targetDoc = w.createDocument("原核心碎片汇集", false);
                auto dm = w.meta("documents", targetDoc);
                dm["migratedConcepts"] = true;
                w.setMeta("documents", targetDoc, dm);
            }
            for (const auto &cid : conceptIds) {
                const auto cdoc = w.doc(cid);
                int nonRef = 0;
                for (const auto &pid : cdoc.order) if (!w.part(pid).reference) ++nonRef;
                if (nonRef == 0)
                    w.create(targetDoc, cdoc.title, cdoc.header.section('\n', 1).trimmed(), "text");
                const auto cOrder = cdoc.order;
                for (const auto &pid : cOrder) {
                    if (w.part(pid).reference) {
                        w.remove(cid, pid);
                    } else {
                        auto p = w.part(pid);
                        if (nonRef > 1 && QString::compare(p.title, cdoc.title, Qt::CaseInsensitive) != 0)
                            w.mutatePart(pid, true).edit(cdoc.title + " · " + p.title, p.body);
                        w.movePartToDoc(cid, targetDoc, pid);
                        const int idx = w.doc(targetDoc).order.indexOf(pid);
                        auto pos = w.meta("placements", pid);
                        const double x = 40.0 + (idx % 3) * 328.0, y = 55.0 + (idx / 3) * 288.0;
                        pos["x"] = x;
                        pos["y"] = y;
                        Json cap{{"x", x}, {"y", y}};
                        pos["capture"] = cap;
                        pos["scatterPos"] = cap;
                        w.setMeta("placements", pid, pos);
                    }
                }
                // Move any links from concept doc into targetDoc.
                const auto cLinks = w.docSlice(cid)->links;
                if (!cLinks.isEmpty()) {
                    auto &tLinks = w.mutateDoc(targetDoc, false).links;
                    for (const auto &lv : cLinks) {
                        auto e = lv.toObject();
                        if (e["documentId"].toString() == cid) e["documentId"] = targetDoc;
                        tLinks.append(e);
                    }
                }
                w.docSlices.remove(cid);
                w.mutateManifest().order.removeOne(cid);
            }
            if (conceptIds.contains(current)) nextDoc = targetDoc;
        } else if (action == "batchRemoveFragments") {
            QStringList ids;
            for (const auto &val : a["ids"].toArray()) {
                auto s = val.toString().trimmed();
                if (!s.isEmpty() && !ids.contains(s)) ids << s;
            }
            for (const auto &pid : ids) {
                const QString ownerDoc = w.documentOf(pid);
                if (ownerDoc.isEmpty()) continue;
                const auto part = w.part(pid);
                if (!part.reference) {
                    bool referenced = false;
                    for (const auto &sp : std::as_const(w.docSlices)) {
                        for (const auto &other : std::as_const(sp->parts)) {
                            if (other.id != pid && other.segment == part.segment) { referenced = true; break; }
                        }
                        if (referenced) break;
                    }
                    if (referenced) continue;
                    if (w.doc(ownerDoc).conceptPage()) {
                        int nonRef = 0;
                        for (const auto &dpid : w.doc(ownerDoc).order)
                            if (!w.part(dpid).reference) ++nonRef;
                        if (nonRef <= 1) continue;
                    }
                }
                w.remove(ownerDoc, pid);
                ++removedCount;
            }
        } else if (action == "demoteConceptToText") {
            auto ownerId = w.owners.value(w.part(id).segment);
            require(!ownerId.isEmpty(), "碎片不存在");
            const auto owner = w.part(ownerId);
            const auto sid = owner.segment;
            QStringList matchNames;
            matchNames << owner.title.trimmed().toLower();
            for (const auto &val : w.meta("segments", sid).value("aliases").toArray())
                matchNames << val.toString().trimmed().toLower();
            auto seg = w.meta("segments", sid);
            seg["kind"] = "text";
            w.setMeta("segments", sid, seg);
            static const QRegularExpression demoteLink(R"(\[\[([^|#\]\n]+)(?:#[^|\]]*)?(?:\|([^\]\n]*))?\]\])");
            auto demote = [&](const QString &s) -> QString {
                QString out;
                int last = 0;
                bool hit = false;
                auto it = demoteLink.globalMatch(s);
                while (it.hasNext()) {
                    auto m = it.next();
                    if (matchNames.contains(m.captured(1).trimmed().toLower())) {
                        out += s.mid(last, m.capturedStart() - last);
                        out += m.captured(2).isEmpty() ? m.captured(1) : m.captured(2);
                        last = m.capturedEnd();
                        hit = true;
                        ++downgradedCount;
                    }
                }
                if (!hit) return s;
                out += s.mid(last);
                return out;
            };
            for (const auto &docId : w.order()) {
                for (const auto &pid : w.doc(docId).order) {
                    const auto p = w.part(pid);
                    if (p.reference) continue;
                    const auto newTitle = demote(p.title);
                    const auto newBody = demote(p.body);
                    if (newTitle != p.title || newBody != p.body) w.update(docId, pid, newTitle, newBody);
                }
            }
            for (const auto &segKey : w.owners.keys()) {
                auto s = w.meta("segments", segKey);
                auto targets = s.value("compareTargets").toArray();
                QJsonArray kept;
                for (const auto &tv : targets) if (tv.toString() != sid) kept.append(tv);
                if (kept.size() != targets.size()) {
                    if (kept.isEmpty()) s.remove("compareTargets");
                    else s["compareTargets"] = kept;
                    w.setMeta("segments", segKey, s);
                }
            }
        } else {
            require(false, "操作不可用");
        }
        if (action == "create" || action == "edit") bindClips(w, action == "edit" ? id : focus);
        if ((action == "create" || action == "edit") && a.contains("color")) {
            auto sid = w.part(action == "edit" ? id : focus).segment;
            auto seg = w.meta("segments", sid);
            const QStringList colors{"mint", "sand", "lavender", "blue", "rose", "peach"};
            if (colors.contains(a["color"].toString())) seg["color"] = a["color"];
            w.setMeta("segments", sid, seg);
        }
        if ((action == "create" || action == "edit") && a.contains("aliases")) {
            auto sid = w.part(action == "edit" ? id : focus).segment;
            auto seg = w.meta("segments", sid);
            QStringList aliases;
            const QRegularExpression bad(R"([\[\]#|\r\n])");
            for (const auto &val : a["aliases"].toArray()) {
                auto name = val.toString().trimmed();
                if (name.isEmpty() || name.contains(bad)) continue;
                if (!aliases.contains(name)) aliases << name;
            }
            if (aliases.isEmpty()) seg.remove("aliases");
            else {
                QJsonArray arr;
                for (const auto &n : aliases) arr.append(n);
                seg["aliases"] = arr;
            }
            w.setMeta("segments", sid, seg);
        }
        if ((action == "create" || action == "edit") && a.contains("compareTargets")) {
            auto sid = w.part(action == "edit" ? id : focus).segment;
            auto seg = w.meta("segments", sid);
            QJsonArray arr;
            for (const auto &val : a["compareTargets"].toArray()) {
                auto s = val.toString().trimmed();
                if (s.isEmpty() || arr.contains(s)) continue;
                arr.append(s);
            }
            if (arr.isEmpty()) seg.remove("compareTargets");
            else seg["compareTargets"] = arr;
            w.setMeta("segments", sid, seg);
        }
        if (!focus.isEmpty() && a.contains("derivations")) w.setDerivations(focus, a["derivations"].toArray());
        if (action == "create" && !focus.isEmpty() && a["scatter"].toBool()) {
            auto pos = w.meta("placements", focus);
            pos["knowledgeStaged"] = true;
            w.setMeta("placements", focus, pos);
        }
        if (!focus.isEmpty() && a.contains("position")) {
            const auto pt = a["position"].toObject();
            auto pos = w.meta("placements", focus);
            pos["x"] = qBound(-100000., pt["x"].toDouble(), 100000.);
            pos["y"] = qBound(-100000., pt["y"].toDouble(), 100000.);
            pos["capture"] = Json{{"x", pos["x"]}, {"y", pos["y"]}};
            if (a["scatter"].toBool()) pos["scatterPos"] = pos["capture"].toObject();
            w.setMeta("placements", focus, pos);
        }
    }, a["writeGroup"].toString(), copyOnly);
    if (!ok && (external || QFileInfo::exists(folder() + "/.chenxi/.write-lock"))) preserveConflict(action, args);
    if (ok) {
        created = focus;
        if (rules && !copyOnly) {
            auto sid = lib.part(focus.isEmpty() ? id : focus).segment;
            if (sid.isEmpty()) sid = previousSid;
            QVariantMap context{{"documentId", nextDoc.isEmpty() ? originalDoc : nextDoc}, {"segmentId", sid}};
            if (!targetSid.isEmpty()) context["targetId"] = targetSid;
            static const QMap<QString, QString> names{
                {"create", "created"}, {"edit", "edited"}, {"join", "magnetized"},
                {"split", "detached"}, {"reference", "referenced"}, {"remove", "removed"}
            };
            if (names.contains(action)) rules->run("emitPlugin", {"bubble:" + names[action], context});
            if (names.contains(action) || action == "rename" || action == "document" ||
                action == "removeDocument" || action == "formula")
                rules->run("emitPlugin", {"markdown:changed", context});
            rules->run("emitPlugin", {"document:saved", context});
        }
    }
    if (ok && action == "batchRemoveFragments") emit notice(QString("已清理 %1 条碎片").arg(removedCount));
    if (ok && action == "demoteConceptToText")
        emit notice(downgradedCount > 0 ? QString("已转为思考笔记，%1 处引用已降级为纯文本").arg(downgradedCount) : QString("已转为思考笔记"));
    if (ok && !copyOnly && action == "create") emit createdCard();
    if (ok && !nextDoc.isEmpty()) select(nextDoc);
    if (ok && !focus.isEmpty() && !a["live"].toBool()) emit reveal(focus);
    if (ok && !recognizeId.isEmpty()) recognize(recognizeId);
    return ok;
}

void Session::bindClips(Library &w, const QString &pid) {
    const auto p = w.part(pid);
    if (p.reference || clips.isEmpty()) return;
    const auto ownerDoc = w.ownerDocumentOf(p.segment);
    const auto existingFas = w.docFormulas(ownerDoc);
    for (auto it = clips.cbegin(); it != clips.cend(); ++it) {
        bool known = false;
        for (const auto &entry : existingFas) {
            if (entry["cardId"] == p.segment && entry["cropAsset"] == it.key()) { known = true; break; }
        }
        if (known) continue;
        Json entry = clipResults.value(it.key());
        entry["cropAsset"] = it.key();
        entry["source"] = it.value();
        entry["cardId"] = p.segment;
        int row = formulaLine(p.body, entry);
        if (row < 0) {
            if (entry["candidateLatex"].toString().isEmpty() || clipboard != "$$ " + entry["candidateLatex"].toString() + " $$") continue;
            entry["displayMode"] = "latex";
            row = formulaLine(p.body, entry);
            if (row < 0) continue;
            entry["ocrStatus"] = "confirmed";
        } else {
            entry["displayMode"] = "image";
            if (!entry.contains("ocrStatus")) entry["ocrStatus"] = ocrAvailable() ? "pending" : "failed";
        }
        auto aid = uid("fa-");
        const auto anchor = lineAnchor(p.body, row);
        entry["id"] = aid;
        entry["anchor"] = anchor;
        entry["lineHash"] = anchor["hash"];
        entry["updatedAt"] = now();
        w.setMeta("formulaAttachments", aid, entry);
        if (autoPromote && entry["ocrStatus"] == "ready")
            w.changeFormula(w.documentOf(pid), pid, aid, entry["candidateLatex"].toString());
    }
}

QVariantMap Session::batchUpdateBodies(QVariantList updates) {
    if (updates.isEmpty()) return {{"ok", false}, {"updatedCount", 0}, {"reason", "没有可执行的修改"}};
    int updatedCount = 0;
    const bool ok = commit([&](Library &w) {
        QSet<QString> seenOwners;
        for (const auto &uv : updates) {
            const auto m = uv.toMap();
            const QString reqPid = m.value("partId").toString().trimmed();
            const QString nextBody = m.value("body").toString();
            if (reqPid.isEmpty() || !w.hasPart(reqPid)) continue;
            const QString sid = w.part(reqPid).segment;
            const QString owner = w.owners.value(sid);
            if (owner.isEmpty() || seenOwners.contains(owner) || !w.hasPart(owner)) continue;
            const QString doc = w.documentOf(owner);
            if (doc.isEmpty()) continue;
            const auto part = w.part(owner);
            if (part.body == nextBody) continue;
            w.update(doc, owner, part.title, nextBody);
            seenOwners.insert(owner);
            ++updatedCount;
        }
    });
    if (!ok) return {{"ok", false}, {"updatedCount", 0}, {"reason", "批量写回失败"}};
    return {{"ok", true}, {"updatedCount", updatedCount}};
}
