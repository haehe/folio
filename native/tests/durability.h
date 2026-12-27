#include <QCryptographicHash>
#include <QJsonDocument>
#include <QTemporaryDir>
#include <QFile>
#include <QFileInfo>
#include <QDir>
#include <QDebug>

static void durability() {
    QTemporaryDir area;
    require(area.isValid(), "测试目录创建失败");
    auto read = [](QString file) { QFile f(file); require(f.open(QIODevice::ReadOnly), "无法读取 " + file); return f.readAll(); };
    auto put = [](QString file, QByteArray bytes) {
        QFileInfo(file).dir().mkpath(".");
        QFile f(file);
        require(f.open(QIODevice::WriteOnly) && f.write(bytes) == bytes.size(), "无法写入 " + file);
    };
    auto hash = [](QByteArray data) { return QString::fromLatin1(QCryptographicHash::hash(data, QCryptographicHash::Sha256).toHex()); };
    auto path = Vault::create(area.path(), "工作");
    Vault v(path);
    auto base = v.load(), w = base;
    {
        auto sample = base;
        auto doc = sample.createDocument("连线审查", false);
        auto a = sample.create(doc, "前提", "行一\n行二", "text"), b = sample.create(doc, "结论", "第一行\n第二行", "text");
        auto sa = sample.part(a).segment, sb = sample.part(b).segment;
        sample.connectCards(doc, a, b, "derive", 0, 1);
        sample.connectCards(doc, a, b, "derive", 1);
        auto other = sample.createDocument("引用审查", false);
        auto ra = sample.reference(other, sa), rb = sample.reference(other, sb);
        sample.connectCards(other, ra, rb, "hierarchy", 1);
        auto edges = [&]() { return sample.allLinks(); };
        auto refs = [&]() { return sample.docLinks(doc).at(0).toObject()["rowRefs"].toArray(); };
        auto original = sample.docLinks(other).first();
        auto rowId = refs().first().toObject()["id"].toString();
        sample.reviseLink(doc, sa, sb, "hierarchy", "注释");
        require(sample.docLinks(other).first() == original && refs().size() == 2, "修改关联影响另一篇文档");
        sample.reviseLink(doc, sa, sb, {}, {}, rowId);
        require(refs().size() == 1 && sample.docLinks(other).first() == original, "删除单个行锚");
        auto before = sample.encode();
        int refused = 0;
        try { sample.reviseLink(doc, sa, sb, {}, {}, rowId); } catch (...) { ++refused; }
        try { sample.reviseLink(doc, sa, sb, "unknown", {}); } catch (...) { ++refused; }
        try { sample.setFrame(doc, {}, "无效区", {a}, "create", 0, 0, "gray"); } catch (...) { ++refused; }
        try { sample.setFrame(doc, {}, "无效区", {rb}, "create"); } catch (...) { ++refused; }
        try { v.exportNote(sample, doc, area.path(), QJsonArray{Json{{"id", a}}, Json{{"id", a}}}); } catch (...) { ++refused; }
        require(refused == 5 && sample.encode() == before, "错误的文档、锚点、颜色或导出校验");
        auto exported = v.exportNote(sample, doc, area.path(), QJsonArray{Json{{"id", b}}, Json{{"id", a}, {"extra", true}}});
        auto md = QString::fromUtf8(read(exported));
        require(md.indexOf("## 结论") >= 0 && md.indexOf("## 结论") < md.indexOf("## 前提") && !md.contains("# 补充碎片")
                && md.contains("  - ← 前提\n    前提\n  \n  行一"), "成文导出顺序与行级预览");
        sample.disconnectCards(doc, sa, sb);
        require(edges().size() == 1 && edges().first() == original, "断开关联污染其他文档");
        qInfo() << "PASS R5 isolated edges, stale row rejection, color, membership, export completeness and order";
    }
    {
        auto sample = base;
        auto doc = sample.ensureSheet("Tensor");
        auto primary = sample.doc(doc).order.first();
        require(sample.ensureSheet("tensor", "TENSOR") == doc && sample.doc(doc).order.size() == 1, "主定义重复");
        sample.ensureSheet("Tensor", "力学");
        auto second = sample.doc(doc).order.last();
        auto link = sample.create(base.order().first(), "术语", "[[Tensor#Tensor]] [[tensor#力学|应力]] \x60[[Tensor#力学]]\x60", "text");
        sample.update(doc, second, "应力", "压强");
        require(sample.part(link).body == "[[Tensor#Tensor]] [[Tensor#应力|应力]] \x60[[Tensor#力学]]\x60", "义项别名或代码被改坏");
        sample.update(doc, second, "力学", "压强");
        sample.update(doc, primary, "张量", "$$x+x$$\n  - $$=2x$$");
        require(sample.part(link).body == "[[张量#张量]] [[张量#力学|应力]] \x60[[Tensor#力学]]\x60", "显式主定义链接丢失");
        require(sample.doc(doc).title == "张量" && sample.part(primary).title == "张量", "重命名主定义");
        auto placement = [&] { return sample.meta("placements", primary); };
        sample.setDerivations(primary, {Json{{"line", 0}, {"mode", "one-sided"}}});
        sample.update(doc, primary, "张量", "另起一段\n$$x+x$$\n  - $$=2x$$");
        require(placement()["derivationBlocks"].toArray()[0].toObject()["anchor"].toObject()["line"] == 1, "公式上方插行");
        auto before = sample.encode();
        auto reject = [&](auto op) {
            bool failed = false;
            try { op(); } catch (std::exception &) { failed = true; }
            require(failed && sample.encode() == before, "推导或义项的失败写入改变数据");
        };
        reject([&] { sample.rename(doc, "力学"); });
        reject([&] { sample.update(doc, primary, "力学", ""); });
        reject([&] { sample.setDerivations(primary, {Json{{"line", 0}, {"mode", "bad"}}}); });
        reject([&] { sample.setDerivations(primary, {Json{{"line", 4}, {"mode", "two-sided"}}}); });
        reject([&] { auto e = Json{{"line", 1}, {"mode", "one-sided"}}; sample.setDerivations(primary, {e, e}); });
        sample.setDerivations(primary, {});
        require(!placement().contains("derivationBlocks"), "关闭推导残留元数据");
        qInfo() << "PASS sheet identity, main rename, conflicts, relocation, invalid/duplicate marks and removal";
    }
    auto doc = w.importText("测试", "# 导入笔记\r\n\r\n引言\r\n\r\n## 输入\r\n\r\n原始\r\n目标行\r\n结尾\r\n\r\n## 输出\r\n\r\n~~~\r\n## 围栏标题\r\n~~~\r\n结果");
    auto ids = w.doc(doc).order;
    require(ids.size() == 2 && w.part(ids[1]).body.contains("## 围栏标题"), "导入围栏");
    auto a = ids[0], b = ids[1], ref = w.reference(doc, w.part(a).segment);
    w.setSlice(doc, ref, 1);
    w.connectCards(doc, a, b, "derive", 3, 1);
    w.update(doc, a, "输入", "前面增加\n原始\n目标行\n结尾");
    require(w.meta("placements", ref)["sliceAnchor"].toObject()["line"] == 2, "行级引用未跟随");
    w.setFrame(doc, {}, "推导", {a, b}, "create", 22, 13);
    auto frame = w.meta("documents", doc)["frames"].toArray().first().toObject()["id"].toString();
    w.setFrame(doc, frame, {}, {}, "move", 100, 89);
    w.setFrame(doc, frame, {}, {}, "collapse");
    auto x = w.meta("placements", a)["scatterPos"].toObject()["x"].toDouble();
    w.layout(doc, false, 880, {});
    require(w.meta("placements", a)["scatterPos"].toObject()["x"] == x && x >= 100, "散点位置改变");
    require(w.readingOrder(doc) == QStringList{a, b, ref}, "成文顺序");
    auto name = w.createDocument("概念甲", true);
    auto first = w.create(name, "定义", "定义", "text");
    auto test = w.create(base.order().first(), "词条", "[[概念甲#定义|例]] \x60[[概念甲]]\x60", "text");
    w.mutatePart(test, true).setTags({"概念甲"});
    w.rename(name, "概念乙");
    require(w.part(test).body == "[[概念乙#定义|例]] \x60[[概念甲]]\x60" && w.part(test).tags().contains("概念乙") &&
            w.part(first).title == "定义", "重命名");
    QByteArray big = read("out/seed/assets/position-guide.pdf");
    big.append(QByteArray(26 * 1024 * 1024 - big.size(), '\n'));
    put(path + "/assets/big.pdf", big);
    w.setMeta("documents", base.order().first(), {{"pdfSource", Json{{"type", "pdf"}, {"path", "assets/big.pdf"}, {"page", 1}}}});
    v.save(base, w);
    auto after = v.load();
    require(after.meta("documents", doc)["frames"].toArray().first().toObject()["collapsed"].toBool(), "分组重开");
    auto exportPath = QDir("out/r3-backend").absolutePath();
    require(QDir().mkpath(exportPath), "导出目录");
    auto file = v.exportBundle(exportPath);
    put(exportPath + "/latest.txt", QFileInfo(file).fileName().toUtf8());
    auto second = Vault::create(area.path(), "工作", file);
    require(second != path && hash(read(second + "/assets/big.pdf")) == hash(big) &&
            Vault(second).load().encode() == after.encode(), "大附件或数据包往返错误");
    qInfo() << "PASS bundle 26 MiB SHA-256, plain Markdown, reference line, graph, frames, rename";

    QString log = path + "/.chenxi/.pending.json", key = w.doc(doc).key, fn = path + "/" + key;
    auto old = read(fn), next = old;
    next.replace("输入", "新输入");
    Json step{{"key", key}, {"before", hash(old)}, {"previous", QString::fromUtf8(old)}, {"after", QString::fromUtf8(next)}};
    auto journal = [&](QJsonArray steps) { put(log, QJsonDocument(steps).toJson()); };
    journal({step});
    require(v.load().part(a).title == "新输入" && !QFileInfo::exists(log), "未恢复");
    auto key2 = w.doc(name).key, fn2 = path + "/" + key2;
    auto old2 = read(fn2), outside = old2 + "\n外部编辑\n";
    Json step2{{"key", key2}, {"before", hash(old2)}, {"previous", QString::fromUtf8(old2)}, {"after", QString::fromUtf8(old2) + "\n其他版本\n"}};
    put(fn2, outside);
    journal({step, step2});
    v.load();
    require(read(fn) == old && read(fn2) == outside &&
            QDir(path + "/.chenxi").entryList({".conflict-*"}, QDir::Files | QDir::Hidden).size() == 1, "冲突版本丢失");
    step2["key"] = "documents/../../outside.md";
    journal({step, step2});
    bool stopped = false;
    try { v.load(); } catch (...) { stopped = true; }
    require(stopped && read(fn) == old && QFileInfo::exists(log) && !QFileInfo::exists(area.filePath("outside.md")), "非法日志未拦截");
    auto folder = Vault::create(area.path(), "未标记");
    put(folder + "/documents/plain.md", "没有标题的笔记\r\n\r\n正文");
    Vault plainVault(folder);
    auto original = plainVault.load(), modified = original;
    auto entry = original.doc("plain").order.first();
    modified.rename("plain", "普通笔记");
    plainVault.save(original, modified);
    auto check = plainVault.load();
    require(check.doc("plain").order == QStringList{entry} && check.part(entry).body.contains("正文"), "无标记正文重开丢失");
    qInfo() << "PASS recovery, conflict rollback, retained third version and rejected unsafe journal";
}
