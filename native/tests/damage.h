#ifdef Q_OS_WIN
#include <windows.h>
#include <thread>
namespace folio::detail { void finishCreate(const QString &, const QString &); }
#endif

static void damage() {
    QTemporaryDir dir;
    require(dir.isValid(), "test directory");
    auto path = Vault::create(dir.path(), "破坏测试");
    Vault vault(path);
    auto base = vault.load(), w = base;
    auto doc = w.order().first();
    auto put = [](QString file, const QByteArray &data) {
        QFileInfo(file).dir().mkpath(".");
        QFile out(file);
        require(out.open(QFile::WriteOnly) && out.write(data) == data.size(), "test write");
    };
    auto rejects = [](auto fn) { try { fn(); return false; } catch (const std::exception &) { return true; } };
    auto asset = vault.putPng("png-a");
    put(path + "/" + asset, "wrong");
    bool collision = rejects([&] { vault.putPng("png-a"); });
    put(path + "/" + asset, "png-a");
    auto id = w.create(doc, "第一张", "![](" + asset + ")", "image");
    w.formula(id, asset, {});
    auto a = w.allFormulas().keys().first();
    auto other = vault.putPng("png-b");
    auto content = "上文\n  2) ![图](<../" + asset + ">)\n下文\n  - ![](" + other + ")";
    w.update(doc, id, "第一张", content);
    w.formula(id, other, {});
    bool multi = !rejects([&] { w.changeFormula(doc, id, a, "x=1"); });
    qInfo() << "R5.2 probes: corrupted PNG rejected" << collision << "relocated formula converts" << multi;
    require(collision && multi, "asset reuse or relocated formula unsafe");
    require(w.part(id).body == "上文\n  2) $$x=1$$\n下文\n  - ![](" + other + ")", "formula changed list prefix");
    auto keys = w.allFormulas().keys();
    keys.removeAll(a);
    w.changeFormula(doc, id, keys.first(), "b");
    w.update(doc, id, "第一张", "开头\n" + QString(w.part(id).body).replace("x=1", "x=2"));
    require(w.meta("formulaAttachments", a)["candidateLatex"] == "x=2", "lost source edit");
    w.changeFormula(doc, id, a, "");
    require(w.part(id).body == "开头\n上文\n  2) ![](" + asset + ")\n下文\n  - $$b$$", "bad restore");
    vault.save(base, w);
    w = vault.load();
    auto removed = w;
    removed.update(doc, id, "第一张", "普通行\n普通行\n不要改\n下文\n  - $$b$$");
    require(rejects([&] { removed.changeFormula(doc, id, a, "overwrite"); }), "deleted formula resurrected");
    qInfo() << "PASS R5.2 two formulas, list prefixes, edit, reverse, reopen and stale target rejection";

    base = w;
    auto conceptId = w.ensureSheet("光学", "折射");
    const auto sheet = w.doc(conceptId).order.last();
    const auto sid = w.part(sheet).segment;
    auto ref = w.reference(doc, sid);
    w.mutatePart(ref, true).setContext("仅本篇使用\r\n不改定义");
    auto memo = w.part(ref).context();
    auto note = w.create(doc, "分析", "[[光学#折射|别名]]", "text");
    w.update(conceptId, sheet, "介质折射", "第一行\r\n下一行");
    require(w.part(note).body.contains("介质折射|别名") && w.part(sheet).body == "第一行\n下一行", "alias or CRLF lost");
    require(rejects([&] { w.remove(conceptId, sheet); }), "deleted referenced source");
    auto cascade = w;
    cascade.removeDocument(conceptId);
    require(!cascade.hasPart(ref) && !cascade.owners.contains(sid) && cascade.hasPart(note), "v0.7.0 document cascade failed");
    vault.save(base, w);
    w = vault.load();
    for (int n = 0; n < 48; ++n) {
        auto next = w;
        if (n % 2 == 0) next.join(doc, ref, note, (n / 2) % 2);
        else next.split(doc, ref);
        next.move(doc, note, 40 + n * 3, 80 + n * 4, n % 3 == 0);
        next.update(conceptId, sheet, "介质折射", "正文 " + QString::number(n) + "\n下一行");
        next.setSlice(doc, ref, 1);
        vault.save(w, next);
        w = vault.load();
        require(w.encode() == next.encode() && w.owners.value(sid) == sheet && w.part(ref).context() == memo &&
                w.stack(doc, note).size() == (n % 2 ? 1 : 2) && w.part(ref).segment == sid,
                "cross-document stress divergence");
    }
    qInfo() << "PASS R5.2 48 join/split, scatter/move, concept edit, alias, reference, memo, slice, save and reload cycles";

    auto raw = w.encode();
    const auto key = w.doc(doc).key;
    auto wrong = raw[key];
    wrong.replace("((" + sid.toUtf8() + "))", "((" + w.part(note).segment.toUtf8() + "))");
    require(wrong != raw[key], "missing reference marker");
    auto fault = [&](QString name, QByteArray bytes) {
        put(path + "/" + name, bytes);
        require(rejects([&] { vault.load(); }), "bad input opened " + name);
        require(rejects([&] { vault.save(w, base); }), "stale save accepted " + name);
        QFile data(path + "/" + name);
        require(data.open(QIODevice::ReadOnly) && data.readAll() == bytes, "overwrote bad input");
        data.close();
        put(path + "/" + name, raw[name]);
        require(vault.load().encode() == raw, "failed restoration");
    };
    fault(key, wrong);
    fault(key, raw[key] + '\0');
    fault(key, raw[key] + char(0xff));
    fault(key, raw[key] + "\n" + w.part(ref).raw.toUtf8());
    fault(".chenxi/manifest.json", "{\"schemaVersion\":2,");
    auto bad = w;
    bad.mutatePart(note, true).raw += "\n\nsilently lost content";
    require(rejects([&] { vault.save(w, bad); }) && vault.load().encode() == raw, "accepted inconsistent serialization");
    auto next = w;
    next.remove(doc, ref);
    next.remove(conceptId, sheet);
    require(!next.owners.contains(sid) && !next.hasPart(sheet) && !next.hasPart(ref), "ghost after delete");
    vault.save(w, next);
    vault.save(next, w);
    require(vault.load().encode() == raw, "undo delete did not restore original bytes");
    qInfo() << "PASS R5.2 mismatched source, NUL, invalid UTF-8, duplicate ID, truncated manifest, serialization loss, delete and restore";

#ifdef Q_OS_WIN
    // Multi-file transaction (>2 dirty files): deny replacement of the doc file
    // after .pending.json has been written, then recover via a fresh Vault instance.
    auto transaction = w;
    transaction.update(doc, note, "写入中断", "正文暂时被占用");
    transaction.update(conceptId, sheet, "介质折射", "另一份文件已更新");
    auto target = (path + "/" + key).toStdWString();
    auto handle = CreateFileW(target.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, 0, nullptr);
    require(handle != INVALID_HANDLE_VALUE, "test handle");
    bool refused = rejects([&] { vault.save(w, transaction); });
    CloseHandle(handle);
    auto journal = path + "/.chenxi/.pending.json";
    require(refused && QFileInfo::exists(journal), "real multi-file transaction was not interrupted");
    Vault fresh(path);
    const auto recovered = fresh.load();
    require(!QFileInfo::exists(journal), "incomplete transaction not recovered");
    // Recovery rolls forward or back consistently so second reload is identical.
    require(Vault(path).load().encode() == recovered.encode(), "recovery not stable");
    qInfo() << "PASS R5.2 denied Windows replacement during multi-file txn, recovered journal, second reopen identical";

    {
        const auto stage = dir.filePath("stage"), dest = dir.filePath("committed");
        require(QDir().mkdir(stage), "make stage");
        auto lock = CreateFileW(stage.toStdWString().c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE,
            nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, nullptr);
        require(lock != INVALID_HANDLE_VALUE, "open temporary directory");
        const bool oneShot = QDir().rename(stage, dest);
        std::jthread release([lock] { Sleep(160); CloseHandle(lock); });
        require(!oneShot, "one-shot rename did not fail");
        folio::detail::finishCreate(stage, dest);
        require(QFileInfo(dest).isDir() && !QFileInfo::exists(stage), "temporary contention not handled");
        require(QDir().mkdir(stage) && rejects([&] { folio::detail::finishCreate(stage, dest); }), "replaced competing directory");
        qInfo() << "PASS R5.2 one-shot rename failed under 160ms contention, retry worked, existing destination protected";
    }
    for (int i = 0; i < 24; ++i) {
        auto freshPath = Vault::create(dir.path(), "同名库");
        require(!Vault(freshPath).load().docSlices.isEmpty(), "blank vault on rapid create");
    }
    require(QDir(dir.path()).entryList({"同名库*"}, QDir::Dirs).size() == 24, "concurrent destination overwritten");
    qInfo() << "PASS R5.2 24 fast same-name vault creations, separate targets and reopen";
#endif
}
