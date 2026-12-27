#include "vault.h"
#include <QFile>
#include <QFileInfo>
#include <QJsonDocument>
#include <QRegularExpression>
#include <algorithm>
#include <atomic>

namespace folio {
static quint64 nextOrigin() {
    static std::atomic<quint64> counter{1};
    return counter.fetch_add(1, std::memory_order_relaxed);
}
using Rx = QRegularExpression;
static const QString v1Idx = ".chenxi/index.json";
static const QString v2Manifest = ".chenxi/manifest.json";
static const QString v2Study = ".chenxi/study.json";
static const Rx anchor(R"((?m)^<!-- chenxi:(block|reference) ([\w.-]+) ([\w.-]+) -->[ \t]*$)");
static const Rx documentHeading("(?m)^#\\s+(.+)$");
static const Rx referenceTarget(R"(^\(\(([\w.-]+)\)\)(?:\n|$))");
static const Rx blockHeading("^##[ \t]");
static const Rx metadataStart("\n\n<!-- chenxi:(tags|source|context) -->\n");
static const Rx headingPrefix("^##[ \t]+");
static const Rx pageAnchor("#page=(\\d+)$");
static const Rx assetPrefix(R"(^(?:\.\./|\./)assets/)");
static const Rx escapedMarker(R"((?m)^\\(?=\\*<!-- chenxi:))");
static const Rx assetLink(R"((\]\(<?)(?:\.\./|\./)assets/)");
static const Rx inlineCode(R"(\x60\x60\x60[\s\S]*?\x60\x60\x60|\x60[^\x60\n]*\x60)");
static constexpr int kHistoryCheckpointInterval = 50;

static QString stableId(const QString &s) {
    quint32 h = 2166136261u;
    for (auto c : s) h = (h ^ c.unicode()) * 16777619u;
    return QString::number(h, 36);
}

static QString normalizeNote(QString input, const QString &doc, bool managed, bool importing = false) {
    auto rows = input.split('\n');
    static const Rx fence(R"(^ {0,3}(\x60{3,}|~{3,}))");
    static const Rx damaged(R"(^<!-- chenxi:(block|reference)\b)");
    QString marker;
    QSet<int> fenced;
    bool managedBlocks = false;
    for (int i = 0; i < rows.size(); ++i) {
        auto &line = rows[i];
        if (marker.isEmpty()) {
            if (line.contains(anchor)) { managedBlocks = true; break; }
            require(!line.contains(damaged), "存在损坏的块标记 " + doc);
        } else {
            fenced.insert(i);
            if (line.startsWith("<!-- chenxi:")) line.prepend('\\');
        }
        auto delim = fence.match(line).captured(1);
        if (delim.isEmpty()) continue;
        if (marker.isEmpty()) marker = delim;
        else if (delim.startsWith(marker) && line.trimmed() == delim) marker.clear();
    }
    require(!importing || !managedBlocks, "这是带标记的库文件，请从完整库创建副本以保留引用");
    if (managedBlocks) return rows.join("\n");
    const Rx h2("^##[ \t]+(.*)$"), h1("^#[ \t]+(.+)$");
    QString title = doc;
    bool found = false;
    QStringList intro, content;
    int index = 0;
    for (int i = 0; i < rows.size(); ++i) {
        const auto &row = rows[i];
        if (!fenced.contains(i) && row.contains(h2)) {
            auto id = stableId(doc + "\n" + QString::number(index++) + "\n" + row);
            content << "<!-- chenxi:block s-" + id + " p-" + id + " -->" << "## " + h2.match(row).captured(1);
        } else if (!index && !found && !fenced.contains(i) && row.contains(h1)) {
            title = h1.match(row).captured(1).trimmed();
            found = true;
        } else {
            (index ? content : intro) << row;
        }
    }
    if (!index && found && managed) return rows.join('\n');
    auto body = intro.join("\n");
    if (body.startsWith('\n')) body.remove(0, 1);
    if (body.endsWith('\n')) body.chop(1);
    if (!index && !body.trimmed().isEmpty()) {
        const auto id = stableId(doc);
        content << "<!-- chenxi:block s-" + id + " p-" + id + " -->" << "## " + title << "" << body;
        body.clear();
    }
    return "# " + title + (body.isEmpty() ? "" : "\n\n" + body) + (content.isEmpty() ? "" : "\n\n" + content.join("\n"));
}

static QStringList allIds(const QString &input) {
    QStringList ids;
    auto matches = anchor.globalMatch(input);
    while (matches.hasNext()) ids << matches.next().captured(3);
    return ids;
}

static void parseMarkdownIntoSlice(DocSlice &slice, const QString &docId, const QString &relKey,
                                   const QByteArray &rawBytes, bool managedDoc,
                                   QMap<QString, QString> &partDoc, QMap<QString, QString> &owners,
                                   QMap<QString, QString> &ownerDoc, QSet<QString> &seenParts) {
    require(rawBytes.isValidUtf8() && !rawBytes.contains('\0'), "无效的正文编码 " + relKey);
    auto input = QString::fromUtf8(rawBytes).replace("\r\n", "\n").replace('\r', '\n');
    if (input.endsWith('\n')) input.chop(1);
    input = normalizeNote(input, docId, managedDoc);
    slice.doc.key = relKey;
    slice.doc.order.clear();
    slice.parts.clear();
    auto matches = anchor.globalMatch(input);
    qsizetype start = 0;
    QString last;
    auto consume = [&](qsizetype stop) {
        auto chunk = input.mid(start, stop - start);
        if (last.isEmpty()) {
            slice.doc.header = chunk;
            slice.doc.title = documentHeading.match(chunk).captured(1).trimmed();
            require(!slice.doc.title.isEmpty(), "文档缺少标题 " + relKey);
            return;
        }
        auto &p = slice.parts[last];
        p.raw = chunk;
        auto content = chunk.mid(chunk.indexOf('\n') + 1);
        if (p.reference) {
            auto target = referenceTarget.match(content).captured(1);
            require(!target.isEmpty() && p.segment == target, "引用标记与引用目标不一致 " + last);
            return;
        }
        require(!owners.contains(p.segment) && content.contains(blockHeading), "原始块重复或缺少标题 " + p.segment);
        owners[p.segment] = last;
        ownerDoc[p.segment] = docId;
        auto cut = content.indexOf(metadataStart);
        if (cut >= 0) { p.tail = content.mid(cut); content.truncate(cut); }
        p.title = content.section('\n', 0, 0).remove(headingPrefix);
        auto source = p.tail.section("\n\n<!-- chenxi:source -->\n", 1, 1).section("\n\n<!-- chenxi:context -->\n", 0, 0);
        static const Rx link(R"(\]\(<([^>]+)>\))");
        auto path = link.match(source).captured(1);
        if (!path.isEmpty()) {
            auto page = pageAnchor.match(path);
            if (page.hasMatch()) path.truncate(page.capturedStart());
            path.replace(assetPrefix, "assets/");
            auto meta = slice.segments.value(p.segment);
            auto src = meta["source"].toObject();
            const auto type = src["type"].toString(path.endsWith(".pdf", Qt::CaseInsensitive) ? "pdf" : "text");
            if (src["path"] != path) src = {};
            src["path"] = path;
            src["type"] = type;
            if (page.hasMatch()) src["page"] = page.captured(1).toInt();
            meta["source"] = src;
            slice.segments[p.segment] = meta;
        }
        p.body = content.section('\n', 1);
        if (p.body.startsWith('\n')) p.body.remove(0, 1);
        p.body.replace(escapedMarker, "");
        p.body.replace(assetLink, "\\1assets/");
    };
    while (matches.hasNext()) {
        const auto m = matches.next();
        auto end = m.capturedStart();
        if (end >= 2 && input.mid(end - 2, 2) == "\n\n") end -= 2;
        else if (end > 0) --end;
        consume(end);
        static const QStringList reserved{"__proto__", "constructor", "prototype"};
        require(!reserved.contains(m.captured(2)) && !reserved.contains(m.captured(3)), "Markdown 块标识不可用");
        last = m.captured(3);
        require(!seenParts.contains(last), "位置 ID 重复 " + last);
        seenParts.insert(last);
        auto &p = slice.parts[last];
        p.id = last;
        p.segment = m.captured(2);
        p.reference = (m.captured(1) == "reference");
        partDoc[last] = docId;
        if (!slice.placements.contains(last)) {
            int n = slice.doc.order.size();
            slice.placements[last] = Json{{"x", 35 + n % 3 * 328}, {"y", 55 + n / 3 * 288}};
        }
        start = m.capturedStart();
        slice.doc.order << last;
    }
    consume(input.size());
}

static void migrateLegacySlices(Library &lib) {
    for (const auto &pid : lib.partDoc.keys()) {
        const auto docId = lib.partDoc.value(pid);
        auto *slice = lib.docSlice(docId);
        if (!slice) continue;
        const auto &p = slice->parts.value(pid);
        require(lib.owners.contains(p.segment), "原始块缺失 " + p.segment);
        auto pos = slice->placements.value(pid);
        if (!pos.contains("sliceAnchor") && !pos["slice"].toString().trimmed().isEmpty()) {
            const auto ownerPid = lib.owners.value(p.segment);
            const auto body = lib.part(ownerPid).body;
            const auto lines = body.split('\n');
            for (int i = 0; i < lines.size(); ++i) {
                auto label = pos["slice"].toString().trimmed();
                if (label != lines[i].trimmed() && label != lineLabel(body, i) &&
                    label != QString(lines[i]).remove(Rx(R"(^\s*[-#>]+\s*)")).trimmed())
                    continue;
                pos["sliceAnchor"] = lineAnchor(body, i);
                pos.remove("slice");
                lib.mutateDoc(docId, false).placements[pid] = pos;
                break;
            }
        }
    }
}

static QJsonArray toJsonArray(const QStringList &list) {
    QJsonArray arr;
    for (const auto &s : list) arr.append(s);
    return arr;
}

static QStringList fromJsonStringList(const QJsonArray &arr) {
    QStringList list;
    list.reserve(arr.size());
    for (const auto &v : arr) list.append(v.toString());
    return list;
}

// --- History delta compression ---
Json Library::computeOrderDelta(const QStringList &prevOrder, const QStringList &nextOrder) {
    if (prevOrder == nextOrder) return Json{{"op", "noop"}};
    if (nextOrder.size() == prevOrder.size() + 1) {
        int i = 0;
        while (i < prevOrder.size() && prevOrder[i] == nextOrder[i]) ++i;
        bool match = true;
        for (int j = i; j < prevOrder.size(); ++j) {
            if (prevOrder[j] != nextOrder[j + 1]) { match = false; break; }
        }
        if (match) return Json{{"op", "ins"}, {"i", i}, {"id", nextOrder[i]}};
    }
    if (prevOrder.size() == nextOrder.size() + 1) {
        int i = 0;
        while (i < nextOrder.size() && prevOrder[i] == nextOrder[i]) ++i;
        bool match = true;
        for (int j = i; j < nextOrder.size(); ++j) {
            if (prevOrder[j + 1] != nextOrder[j]) { match = false; break; }
        }
        if (match) return Json{{"op", "del"}, {"i", i}, {"id", prevOrder[i]}};
    }
    int prefix = 0;
    const int minLen = qMin(prevOrder.size(), nextOrder.size());
    while (prefix < minLen && prevOrder[prefix] == nextOrder[prefix]) ++prefix;
    int suffix = 0;
    while (suffix < (minLen - prefix) &&
           prevOrder[prevOrder.size() - 1 - suffix] == nextOrder[nextOrder.size() - 1 - suffix]) {
        ++suffix;
    }
    const int delCount = prevOrder.size() - prefix - suffix;
    const int insCount = nextOrder.size() - prefix - suffix;
    QJsonArray insArr;
    for (int k = 0; k < insCount; ++k) insArr.append(nextOrder[prefix + k]);
    Json splice{{"op", "splice"}, {"i", prefix}, {"del", delCount}, {"ins", insArr}};
    QStringList check;
    if (applyOrderDelta(prevOrder, splice, check) && check == nextOrder) {
        return splice;
    }
    return Json{{"op", "set"}, {"order", toJsonArray(nextOrder)}};
}

bool Library::applyOrderDelta(const QStringList &prevOrder, const Json &delta, QStringList &out) {
    const auto op = delta.value("op").toString();
    out = prevOrder;
    if (op == "noop") return true;
    if (op == "ins") {
        const int i = delta.value("i").toInt(-1);
        const auto id = delta.value("id").toString();
        if (i < 0 || i > out.size() || id.isEmpty()) return false;
        out.insert(i, id);
        return true;
    }
    if (op == "del") {
        const int i = delta.value("i").toInt(-1);
        if (i < 0 || i >= out.size()) return false;
        const auto expected = delta.value("id").toString();
        if (!expected.isEmpty() && out[i] != expected) return false;
        out.removeAt(i);
        return true;
    }
    if (op == "splice") {
        const int i = delta.value("i").toInt(-1);
        const int del = delta.value("del").toInt(-1);
        if (i < 0 || del < 0 || i + del > out.size()) return false;
        out.erase(out.begin() + i, out.begin() + i + del);
        const auto ins = delta.value("ins").toArray();
        for (int k = 0; k < ins.size(); ++k) out.insert(i + k, ins[k].toString());
        return true;
    }
    if (op == "set") {
        out = fromJsonStringList(delta.value("order").toArray());
        return true;
    }
    return false;
}

QJsonArray Library::reconstructHistory(const QList<Json> &entries, const QStringList &fallbackOrder) {
    QJsonArray out;
    QStringList cur = fallbackOrder;
    bool haveCur = false;
    for (const auto &raw : entries) {
        Json e = raw;
        if (raw.contains("checkpoint") && raw["checkpoint"].isArray()) {
            cur = fromJsonStringList(raw["checkpoint"].toArray());
            haveCur = true;
            e.remove("checkpoint");
        } else if (raw.contains("order") && raw["order"].isArray()) {
            cur = fromJsonStringList(raw["order"].toArray());
            haveCur = true;
        } else if (raw.contains("delta") && raw["delta"].isObject()) {
            QStringList next;
            if (haveCur && applyOrderDelta(cur, raw["delta"].toObject(), next)) {
                cur = next;
            } else if (raw["delta"].toObject().value("op") == "set") {
                cur = fromJsonStringList(raw["delta"].toObject().value("order").toArray());
                haveCur = true;
            }
        }
        e.remove("delta");
        e.remove("v");
        e["order"] = toJsonArray(cur);
        out.prepend(e);
    }
    return out;
}

QList<Json> Library::buildDeltaHistory(const QJsonArray &v1Entries, const QString &docId, int maxEntries) {
    QList<Json> filtered;
    for (const auto &val : v1Entries) {
        auto e = val.toObject();
        if (!docId.isEmpty() && e["documentId"].toString() != docId) continue;
        filtered.append(e);
    }
    if (maxEntries > 0 && filtered.size() > maxEntries) {
        filtered = filtered.mid(filtered.size() - maxEntries);
    }
    QList<Json> out;
    out.reserve(filtered.size());
    QStringList prevOrder;
    for (int i = 0; i < filtered.size(); ++i) {
        const auto &src = filtered[i];
        const auto nextOrder = fromJsonStringList(src.value("order").toArray());
        Json item{
            {"v", 2},
            {"id", src["id"]},
            {"at", src["at"]},
            {"documentId", src["documentId"]},
            {"action", src["action"]},
            {"segmentId", src["segmentId"]}
        };
        if (src.contains("targetId")) item["targetId"] = src["targetId"];
        if (src.contains("pid")) item["pid"] = src["pid"];
        if (i == 0 || (i % kHistoryCheckpointInterval) == 0) {
            item["checkpoint"] = toJsonArray(nextOrder);
        } else {
            const auto d = computeOrderDelta(prevOrder, nextOrder);
            if (d["op"] == "set") item["checkpoint"] = toJsonArray(nextOrder);
            else item["delta"] = d;
        }
        prevOrder = nextOrder;
        out.append(item);
    }
    return out;
}

// --- CoW mutators ---
DocSlice &Library::mutateDoc(const QString &docId, bool contentChanged) {
    auto it = docSlices.find(docId);
    require(it != docSlices.end() && *it != nullptr, "文档不存在 " + docId);
    if (it->use_count() > 1) {
        *it = std::make_shared<DocSlice>(**it);
    }
    auto *raw = const_cast<DocSlice *>(it->get());
    raw->metaRev++;
    if (contentChanged) raw->contentRev++;
    return *raw;
}

ManifestSlice &Library::mutateManifest() {
    if (manifest.use_count() > 1) {
        manifest = std::make_shared<ManifestSlice>(*manifest);
    }
    auto *raw = const_cast<ManifestSlice *>(manifest.get());
    raw->rev++;
    return *raw;
}

StudySlice &Library::mutateStudy() {
    if (study.use_count() > 1) {
        study = std::make_shared<StudySlice>(*study);
    }
    auto *raw = const_cast<StudySlice *>(study.get());
    raw->rev++;
    return *raw;
}

Part Library::part(const QString &pid) const {
    const auto docId = partDoc.value(pid);
    auto *s = docSlice(docId);
    return s ? s->parts.value(pid) : Part{};
}

Part &Library::mutatePart(const QString &pid, bool contentChanged) {
    const auto docId = partDoc.value(pid);
    require(!docId.isEmpty() && docSlices.contains(docId), "碎片不存在 " + pid);
    auto &slice = mutateDoc(docId, contentChanged);
    auto it = slice.parts.find(pid);
    require(it != slice.parts.end(), "碎片不存在 " + pid);
    return *it;
}

Json Library::meta(QString category, QString id) const {
    if (category == "documents") {
        auto *s = docSlice(id);
        return s ? s->docMeta : Json{};
    }
    if (category == "placements") {
        auto *s = docSlice(partDoc.value(id));
        return s ? s->placements.value(id) : Json{};
    }
    if (category == "segments") {
        auto *s = docSlice(ownerDoc.value(id));
        return s ? s->segments.value(id) : Json{};
    }
    if (category == "formulaAttachments") {
        for (const auto &sp : std::as_const(docSlices)) {
            auto it = sp->formulas.constFind(id);
            if (it != sp->formulas.cend()) return *it;
        }
        return manifest->orphanFormulas.value(id).toObject();
    }
    if (category == "schedules") return study->schedules.value(id).toObject();
    if (category == "flashcardDecks") return study->flashcardDecks.value(id).toObject();
    if (category == "flashcards") return study->flashcards.value(id).toObject();
    return {};
}

void Library::setMeta(QString category, QString id, Json value) {
    if (category == "documents") {
        if (!docSlices.contains(id)) return;
        mutateDoc(id, false).docMeta = value;
        return;
    }
    if (category == "placements") {
        const auto docId = partDoc.value(id);
        if (docId.isEmpty()) return;
        mutateDoc(docId, false).placements[id] = value;
        return;
    }
    if (category == "segments") {
        const auto docId = ownerDoc.value(id);
        if (docId.isEmpty()) return;
        mutateDoc(docId, false).segments[id] = value;
        return;
    }
    if (category == "formulaAttachments") {
        const auto cardSid = value.value("cardId").toString();
        const auto targetDoc = ownerDoc.value(cardSid);
        for (const auto &docId : docSlices.keys()) {
            if (docId == targetDoc) continue;
            auto *s = docSlice(docId);
            if (s && s->formulas.contains(id)) {
                mutateDoc(docId, false).formulas.remove(id);
            }
        }
        if (!targetDoc.isEmpty() && docSlices.contains(targetDoc)) {
            if (manifest->orphanFormulas.contains(id)) {
                mutateManifest().orphanFormulas.remove(id);
            }
            mutateDoc(targetDoc, false).formulas[id] = value;
        } else {
            mutateManifest().orphanFormulas[id] = value;
        }
        return;
    }
    if (category == "schedules") { mutateStudy().schedules[id] = value; return; }
    if (category == "flashcardDecks") { mutateStudy().flashcardDecks[id] = value; return; }
    if (category == "flashcards") { mutateStudy().flashcards[id] = value; return; }
}

void Library::removeMeta(QString category, QString id) {
    if (category == "placements") {
        const auto docId = partDoc.value(id);
        if (!docId.isEmpty() && docSlices.contains(docId))
            mutateDoc(docId, false).placements.remove(id);
        return;
    }
    if (category == "segments") {
        const auto docId = ownerDoc.value(id);
        if (!docId.isEmpty() && docSlices.contains(docId))
            mutateDoc(docId, false).segments.remove(id);
        return;
    }
    if (category == "formulaAttachments") {
        for (const auto &docId : docSlices.keys()) {
            auto *s = docSlice(docId);
            if (s && s->formulas.contains(id))
                mutateDoc(docId, false).formulas.remove(id);
        }
        if (manifest->orphanFormulas.contains(id))
            mutateManifest().orphanFormulas.remove(id);
        return;
    }
}

QJsonArray Library::docLinks(const QString &docId) const {
    auto *s = docSlice(docId);
    if (!s) return {};
    if (manifest->globalLinks.isEmpty()) return s->links;
    QJsonArray out = s->links;
    QSet<QString> here;
    for (const auto &p : std::as_const(s->parts)) here.insert(p.segment);
    for (const auto &val : std::as_const(manifest->globalLinks)) {
        auto e = val.toObject();
        if (here.contains(e["a"].toString()) && here.contains(e["b"].toString())) out.append(e);
    }
    return out;
}

QJsonArray Library::allLinks() const {
    QJsonArray out;
    for (const auto &val : std::as_const(manifest->globalLinks)) out.append(val);
    for (const auto &docId : std::as_const(manifest->order)) {
        auto *s = docSlice(docId);
        if (!s) continue;
        for (const auto &val : std::as_const(s->links)) out.append(val);
    }
    return out;
}

QMap<QString, Json> Library::docFormulas(const QString &docId) const {
    auto *s = docSlice(docId);
    return s ? s->formulas : QMap<QString, Json>{};
}

Json Library::allFormulas() const {
    Json out = manifest->orphanFormulas;
    for (const auto &sp : std::as_const(docSlices)) {
        for (auto it = sp->formulas.cbegin(); it != sp->formulas.cend(); ++it) {
            out[it.key()] = it.value();
        }
    }
    return out;
}

QJsonArray Library::historyFor(const QString &docId, const QDir &vaultRoot) const {
    auto entries = Vault::readHistoryJsonl(vaultRoot, docId);
    const auto pend = pendingHistory.value(docId);
    for (const auto &p : pend) entries.append(p);
    auto *s = docSlice(docId);
    return reconstructHistory(entries, s ? s->doc.order : QStringList{});
}

void Library::clearPendingHistory() {
    pendingHistory.clear();
}

void Library::movePartToDoc(const QString &srcDoc, const QString &dstDoc, const QString &pid) {
    require(docSlices.contains(srcDoc) && docSlices.contains(dstDoc) && srcDoc != dstDoc, "目标文档无效");
    require(docSlice(srcDoc)->doc.order.contains(pid), "碎片不在当前文档");
    auto &src = mutateDoc(srcDoc, true);
    auto &dst = mutateDoc(dstDoc, true);
    const auto p = src.parts.take(pid);
    const auto pos = src.placements.take(pid);
    src.doc.order.removeOne(pid);
    dst.parts[pid] = p;
    dst.placements[pid] = pos;
    dst.doc.order.append(pid);
    partDoc[pid] = dstDoc;
    if (!p.reference && owners.value(p.segment) == pid) {
        if (src.segments.contains(p.segment)) {
            dst.segments[p.segment] = src.segments.take(p.segment);
        }
        ownerDoc[p.segment] = dstDoc;
        QStringList moveFa;
        for (auto it = src.formulas.cbegin(); it != src.formulas.cend(); ++it) {
            if (it.value().value("cardId").toString() == p.segment) moveFa << it.key();
        }
        for (const auto &faId : std::as_const(moveFa)) {
            dst.formulas[faId] = src.formulas.take(faId);
        }
    }
    for (const auto &bucket : {QStringLiteral("sheets"), QStringLiteral("folds"),
                              QStringLiteral("tables"), QStringLiteral("rowFavs"),
                              QStringLiteral("dismissedAutoLinks")}) {
        auto sObj = src.ui.value(bucket).toObject();
        if (!sObj.contains(pid)) continue;
        auto val = sObj.take(pid);
        src.ui[bucket] = sObj;
        auto dObj = dst.ui.value(bucket).toObject();
        dObj[pid] = val;
        dst.ui[bucket] = dObj;
    }
}

// --- Decoders ---
Library Library::decodeV2(const Files &files) {
    require(files.contains(v2Manifest), "缺少 manifest.json");
    QJsonParseError err;
    const auto mDoc = QJsonDocument::fromJson(files.value(v2Manifest), &err);
    require(err.error == QJsonParseError::NoError && mDoc.isObject(), "manifest.json 格式损坏");
    const auto mObj = mDoc.object();
    require(mObj["schemaVersion"].toInt() == 2, "不支持的分片索引版本");

    Library lib;
    auto ms = std::make_shared<ManifestSlice>();
    ms->originId = nextOrigin();
    ms->order = fromJsonStringList(mObj.value("order").toArray());
    ms->workspaces = mObj.value("workspaces").toArray();
    ms->globalLinks = mObj.value("globalLinks").toArray();
    ms->orphanFormulas = mObj.value("orphanFormulas").toObject();
    ms->vaultState = mObj.value("vaultState").toObject();
    ms->extra = mObj.value("extra").toObject();
    lib.manifest = ms;

    if (files.contains(v2Study)) {
        const auto sDoc = QJsonDocument::fromJson(files.value(v2Study), &err);
        require(err.error == QJsonParseError::NoError && sDoc.isObject(), "study.json 格式损坏");
        const auto sObj = sDoc.object();
        auto ss = std::make_shared<StudySlice>();
        ss->originId = nextOrigin();
        ss->schedules = sObj.value("schedules").toObject();
        ss->flashcardDecks = sObj.value("flashcardDecks").toObject();
        ss->flashcards = sObj.value("flashcards").toObject();
        ss->uiSaved = sObj.value("uiSaved").toString();
        lib.study = ss;
    }

    QSet<QString> seenParts;
    QMap<QString, QByteArray> mdFiles;
    for (auto it = files.cbegin(); it != files.cend(); ++it) {
        const auto &key = it.key();
        if (key.startsWith("documents/") || key.startsWith("concepts/")) {
            if (key.endsWith(".md", Qt::CaseInsensitive)) mdFiles[key] = it.value();
        }
    }

    for (auto it = mdFiles.cbegin(); it != mdFiles.cend(); ++it) {
        const auto docId = QFileInfo(it.key()).completeBaseName();
        require(docId != "__proto__" && docId != "constructor" && docId != "prototype", "文档 ID 不可用");
        require(!lib.docSlices.contains(docId), "文档 ID 重复");
        auto ds = std::make_shared<DocSlice>();
        ds->originId = nextOrigin();
        const auto metaKey = ".chenxi/docs/" + docId + ".json";
        const bool hasMeta = files.contains(metaKey);
        if (hasMeta) {
            const auto dDoc = QJsonDocument::fromJson(files.value(metaKey), &err);
            require(err.error == QJsonParseError::NoError && dDoc.isObject(), "文档元数据损坏 " + metaKey);
            const auto dObj = dDoc.object();
            ds->docMeta = dObj.value("document").toObject();
            const auto segObj = dObj.value("segments").toObject();
            for (auto si = segObj.constBegin(); si != segObj.constEnd(); ++si) ds->segments[si.key()] = si.value().toObject();
            const auto posObj = dObj.value("placements").toObject();
            for (auto pi = posObj.constBegin(); pi != posObj.constEnd(); ++pi) ds->placements[pi.key()] = pi.value().toObject();
            ds->links = dObj.value("links").toArray();
            const auto faObj = dObj.value("formulaAttachments").toObject();
            for (auto fi = faObj.constBegin(); fi != faObj.constEnd(); ++fi) ds->formulas[fi.key()] = fi.value().toObject();
            ds->ui = dObj.value("ui").toObject();
        }
        parseMarkdownIntoSlice(*ds, docId, it.key(), it.value(), hasMeta,
                               lib.partDoc, lib.owners, lib.ownerDoc, seenParts);
        lib.docSlices[docId] = ds;
    }

    migrateLegacySlices(lib);
    QStringList finalOrder;
    for (const auto &id : std::as_const(ms->order)) {
        if (lib.docSlices.contains(id) && !finalOrder.contains(id)) finalOrder << id;
    }
    for (const auto &id : lib.docSlices.keys()) {
        if (!finalOrder.contains(id)) finalOrder << id;
    }
    ms->order = finalOrder;
    require(!ms->order.isEmpty(), "库中没有文档");
    return lib;
}

Library Library::decodeV1(const Files &files) {
    QJsonParseError err;
    const auto parsed = QJsonDocument::fromJson(files.value(v1Idx), &err);
    require(err.error == QJsonParseError::NoError && parsed.isObject(), "无效索引 JSON");
    const auto idxObj = parsed.object();
    require(idxObj["version"].toInt() == 1, "不支持的索引版本");
    for (QString key : {"placements", "segments", "documents"})
        require(idxObj[key].isObject(), "无效索引 " + key);
    for (QString key : {"history", "links", "order"})
        require(idxObj[key].isArray(), "无效索引 " + key);
    for (QString key : {"schedules", "flashcardDecks", "flashcards", "formulaAttachments"})
        require(!idxObj.contains(key) || idxObj.value(key).isNull() || idxObj.value(key).isObject(), "无效索引 " + key);

    Library lib;
    auto ms = std::make_shared<ManifestSlice>();
    ms->originId = nextOrigin();
    ms->workspaces = idxObj.value("workspaces").toArray();
    static const QSet<QString> knownTop{
        "version", "order", "documents", "placements", "segments", "links", "history",
        "workspaces", "schedules", "flashcardDecks", "flashcards", "formulaAttachments"
    };
    for (auto it = idxObj.constBegin(); it != idxObj.constEnd(); ++it) {
        if (!knownTop.contains(it.key())) ms->extra[it.key()] = it.value();
    }
    lib.manifest = ms;

    auto ss = std::make_shared<StudySlice>();
    ss->originId = nextOrigin();
    ss->schedules = idxObj.value("schedules").toObject();
    ss->flashcardDecks = idxObj.value("flashcardDecks").toObject();
    ss->flashcards = idxObj.value("flashcards").toObject();
    lib.study = ss;

    const auto docsMeta = idxObj.value("documents").toObject();
    const auto allPlacements = idxObj.value("placements").toObject();
    const auto allSegments = idxObj.value("segments").toObject();

    QSet<QString> seenParts;
    for (auto it = files.cbegin(); it != files.cend(); ++it) {
        if (it.key() == v1Idx || !it.key().endsWith(".md", Qt::CaseInsensitive)) continue;
        const auto docId = QFileInfo(it.key()).completeBaseName();
        require(docId != "__proto__" && docId != "constructor" && docId != "prototype", "文档 ID 不可用");
        require(!lib.docSlices.contains(docId), "文档 ID 重复");
        auto ds = std::make_shared<DocSlice>();
        ds->originId = nextOrigin();
        ds->docMeta = docsMeta.value(docId).toObject();
        parseMarkdownIntoSlice(*ds, docId, it.key(), it.value(), docsMeta.contains(docId),
                               lib.partDoc, lib.owners, lib.ownerDoc, seenParts);
        for (const auto &pid : std::as_const(ds->doc.order)) {
            if (allPlacements.contains(pid)) ds->placements[pid] = allPlacements.value(pid).toObject();
        }
        lib.docSlices[docId] = ds;
    }

    for (auto it = lib.ownerDoc.cbegin(); it != lib.ownerDoc.cend(); ++it) {
        const auto &sid = it.key();
        const auto &docId = it.value();
        if (allSegments.contains(sid)) {
            auto &ds = const_cast<DocSlice &>(*lib.docSlices[docId]);
            Json seg = allSegments.value(sid).toObject();
            if (!seg.contains("source") && ds.segments.value(sid).contains("source")) {
                seg["source"] = ds.segments.value(sid)["source"];
            }
            ds.segments[sid] = seg;
        }
    }

    const auto allFa = idxObj.value("formulaAttachments").toObject();
    for (auto it = allFa.constBegin(); it != allFa.constEnd(); ++it) {
        const auto fa = it.value().toObject();
        const auto cardSid = fa.value("cardId").toString();
        const auto docId = lib.ownerDoc.value(cardSid);
        if (!docId.isEmpty() && lib.docSlices.contains(docId)) {
            const_cast<DocSlice &>(*lib.docSlices[docId]).formulas[it.key()] = fa;
        } else {
            ms->orphanFormulas[it.key()] = fa;
        }
    }

    const auto rawLinks = idxObj.value("links").toArray();
    for (const auto &val : rawLinks) {
        auto e = val.toObject();
        auto docId = e.value("documentId").toString();
        if (!docId.isEmpty() && lib.docSlices.contains(docId)) {
            const_cast<DocSlice &>(*lib.docSlices[docId]).links.append(e);
            continue;
        }
        const auto a = e.value("a").toString();
        const auto b = e.value("b").toString();
        QStringList matches;
        for (auto di = lib.docSlices.cbegin(); di != lib.docSlices.cend(); ++di) {
            bool hasA = false, hasB = false;
            for (const auto &p : std::as_const(di.value()->parts)) {
                if (p.segment == a) hasA = true;
                if (p.segment == b) hasB = true;
                if (hasA && hasB) break;
            }
            if (hasA && hasB) matches << di.key();
        }
        if (matches.size() == 1) {
            e["documentId"] = matches.first();
            const_cast<DocSlice &>(*lib.docSlices[matches.first()]).links.append(e);
        } else {
            ms->globalLinks.append(e);
        }
    }

    migrateLegacySlices(lib);

    QStringList finalOrder;
    for (const auto &v : idxObj.value("order").toArray()) {
        const auto id = v.toString();
        if (lib.docSlices.contains(id) && !finalOrder.contains(id)) finalOrder << id;
    }
    for (const auto &id : lib.docSlices.keys()) {
        if (!finalOrder.contains(id)) finalOrder << id;
    }
    ms->order = finalOrder;
    require(!ms->order.isEmpty(), "库中没有文档");

    const auto rawHistory = idxObj.value("history").toArray();
    if (!rawHistory.isEmpty()) {
        QSet<QString> docIds;
        for (const auto &val : rawHistory) {
            const auto d = val.toObject().value("documentId").toString();
            if (!d.isEmpty()) docIds.insert(d);
        }
        for (const auto &docId : std::as_const(docIds)) {
            const auto deltas = buildDeltaHistory(rawHistory, docId, 1000);
            if (!deltas.isEmpty()) {
                lib.pendingHistory[docId] = deltas;
                lib.historyCount[docId] = deltas.size();
                QStringList lastOrder;
                const auto rebuilt = reconstructHistory(deltas);
                if (!rebuilt.isEmpty()) {
                    lastOrder = fromJsonStringList(rebuilt.first().toObject().value("order").toArray());
                }
                lib.lastHistoryOrder[docId] = lastOrder;
            }
        }
    }
    return lib;
}

Library Library::decode(const Files &files) {
    if (files.contains(v2Manifest)) return decodeV2(files);
    return decodeV1(files);
}

// --- Encoders ---
QByteArray Library::encodeMarkdown(const QString &docId) const {
    auto *s = docSlice(docId);
    require(s != nullptr, "文档不存在 " + docId);
    QStringList chunks{s->doc.header};
    for (const auto &id : std::as_const(s->doc.order)) chunks << s->parts.value(id).raw;
    auto text = chunks.join("\n\n") + "\n";
    require(allIds(text) == s->doc.order, "块标记校验失败 " + docId);
    const QByteArray bytes = text.toUtf8();
    // Fast single-doc round-trip sanity check (sub-millisecond, catches corrupted Part::raw before disk write).
    DocSlice decoded;
    QMap<QString, QString> lpDoc, lOwners, lOwnerDoc;
    QSet<QString> lSeen;
    parseMarkdownIntoSlice(decoded, docId, s->doc.key, bytes, true, lpDoc, lOwners, lOwnerDoc, lSeen);
    require(decoded.doc.order == s->doc.order, "保存后文档碎片次序不一致，已中止 " + docId);
    auto normalized = [](QString t) {
        static const QRegularExpression assetRe(R"((\]\(<?)(?:\.\./|\./)assets/)");
        return t.replace(assetRe, "\\1assets/");
    };
    for (const auto &pid : std::as_const(s->doc.order)) {
        const auto &orig = s->parts.value(pid);
        const auto &chk = decoded.parts.value(pid);
        require(chk.id == orig.id && chk.segment == orig.segment && chk.reference == orig.reference,
                "保存后块标识不一致，已中止 " + orig.title);
        if (orig.reference) {
            require(chk.context() == orig.context(), "保存后引用备注不一致，已中止 " + orig.id);
        } else {
            require(chk.title == orig.title && chk.body == normalized(orig.body) &&
                    chk.tags() == orig.tags() && chk.context() == orig.context(),
                    "保存后正文不一致，已停止写入 " + orig.title);
        }
    }
    return bytes;
}

QByteArray Library::encodeDocMeta(const QString &docId) const {
    auto *s = docSlice(docId);
    require(s != nullptr, "文档不存在 " + docId);
    Json segs, pos, fas;
    for (auto it = s->segments.cbegin(); it != s->segments.cend(); ++it) segs[it.key()] = it.value();
    for (auto it = s->placements.cbegin(); it != s->placements.cend(); ++it) pos[it.key()] = it.value();
    for (auto it = s->formulas.cbegin(); it != s->formulas.cend(); ++it) fas[it.key()] = it.value();
    Json obj{
        {"schemaVersion", 2},
        {"docId", docId},
        {"document", s->docMeta},
        {"segments", segs},
        {"placements", pos},
        {"links", s->links},
        {"formulaAttachments", fas}
    };
    if (!s->ui.isEmpty()) obj["ui"] = s->ui;
    return QJsonDocument(obj).toJson(QJsonDocument::Compact);
}

QByteArray Library::encodeManifest() const {
    Json obj{
        {"schemaVersion", 2},
        {"order", toJsonArray(manifest->order)},
        {"workspaces", manifest->workspaces}
    };
    if (!manifest->globalLinks.isEmpty()) obj["globalLinks"] = manifest->globalLinks;
    if (!manifest->orphanFormulas.isEmpty()) obj["orphanFormulas"] = manifest->orphanFormulas;
    if (!manifest->vaultState.isEmpty()) obj["vaultState"] = manifest->vaultState;
    if (!manifest->extra.isEmpty()) obj["extra"] = manifest->extra;
    return QJsonDocument(obj).toJson(QJsonDocument::Compact);
}

QByteArray Library::encodeStudy() const {
    Json obj{
        {"schemaVersion", 2},
        {"schedules", study->schedules},
        {"flashcardDecks", study->flashcardDecks},
        {"flashcards", study->flashcards}
    };
    if (!study->uiSaved.isEmpty()) obj["uiSaved"] = study->uiSaved;
    return QJsonDocument(obj).toJson(QJsonDocument::Compact);
}

Files Library::encode() const {
    Files files;
    files[v2Manifest] = encodeManifest();
    if (!study->schedules.isEmpty() || !study->flashcardDecks.isEmpty() ||
        !study->flashcards.isEmpty() || !study->uiSaved.isEmpty()) {
        files[v2Study] = encodeStudy();
    }
    for (auto it = docSlices.cbegin(); it != docSlices.cend(); ++it) {
        files[it.value()->doc.key] = encodeMarkdown(it.key());
        files[".chenxi/docs/" + it.key() + ".json"] = encodeDocMeta(it.key());
    }
    return files;
}

Files Library::encodeBundleV1(const QDir *vaultRoot) const {
    Files files;
    Json docsObj, segsObj, posObj;
    Json faObj = manifest->orphanFormulas;
    QJsonArray linksArr = manifest->globalLinks;
    QJsonArray histArr;

    for (const auto &docId : std::as_const(manifest->order)) {
        auto *s = docSlice(docId);
        if (!s) continue;
        docsObj[docId] = s->docMeta;
        for (auto si = s->segments.cbegin(); si != s->segments.cend(); ++si) segsObj[si.key()] = si.value();
        for (auto pi = s->placements.cbegin(); pi != s->placements.cend(); ++pi) posObj[pi.key()] = pi.value();
        for (auto fi = s->formulas.cbegin(); fi != s->formulas.cend(); ++fi) faObj[fi.key()] = fi.value();
        for (const auto &lv : std::as_const(s->links)) linksArr.append(lv);
        files[s->doc.key] = encodeMarkdown(docId);
        if (vaultRoot) {
            const auto h = historyFor(docId, *vaultRoot);
            for (int i = h.size() - 1; i >= 0; --i) histArr.append(h[i]);
        }
    }

    Json index{
        {"version", 1},
        {"order", toJsonArray(manifest->order)},
        {"documents", docsObj},
        {"placements", posObj},
        {"segments", segsObj},
        {"links", linksArr},
        {"history", histArr}
    };
    if (!manifest->workspaces.isEmpty()) index["workspaces"] = manifest->workspaces;
    if (!faObj.isEmpty()) index["formulaAttachments"] = faObj;
    if (!study->schedules.isEmpty()) index["schedules"] = study->schedules;
    if (!study->flashcardDecks.isEmpty()) index["flashcardDecks"] = study->flashcardDecks;
    if (!study->flashcards.isEmpty()) index["flashcards"] = study->flashcards;
    for (auto it = manifest->extra.constBegin(); it != manifest->extra.constEnd(); ++it) {
        if (!index.contains(it.key())) index[it.key()] = it.value();
    }
    files[v1Idx] = QJsonDocument(index).toJson(QJsonDocument::Compact);
    return files;
}

// --- Part methods ---
void Part::edit(QString name, QString text) {
    require(!reference && !name.trimmed().isEmpty() && !name.contains(Rx("[\r\n]")), "请填写单行标题");
    require(!text.contains(QChar::Null) && text.isValidUtf16() && name.isValidUtf16(), "正文或标题含无效字符");
    text.replace("\r\n", "\n");
    text.replace('\r', '\n');
    title = name.trimmed();
    body = text;
    text.replace(Rx(R"((?m)^(?=\\*<!-- chenxi:))"), "\\");
    text.replace(Rx(R"((\]\(<?)(?:\./)?assets/)"), "\\1../assets/");
    raw = "<!-- chenxi:block " + segment + " " + id + " -->\n## " + title + (text.isEmpty() ? "" : "\n\n" + text) + tail;
}

QStringList Part::tags() const {
    QStringList result;
    auto section = tail.section("<!-- chenxi:tags -->\n", 1, 1).section("\n\n<!-- chenxi:", 0, 0);
    static const Rx pattern(R"(#\[\[([^\]]+)\]\]|#([^\s#]+))");
    auto it = pattern.globalMatch(section);
    while (it.hasNext()) {
        auto match = it.next();
        result << match.captured(1) + match.captured(2);
    }
    return result;
}

QStringList Part::names() const {
    QStringList result = tags();
    auto text = title + "\n" + body;
    text.remove(inlineCode);
    static const Rx pattern(R"(\[\[([^\[\]\n|#]+)(?:[#|][^\]\n]*)?\]\]|(?:^|[\s（(，,])#([\p{L}\p{N}_/-]+))");
    auto it = pattern.globalMatch(text);
    while (it.hasNext()) {
        auto m = it.next();
        auto name = (m.captured(1) + m.captured(2)).trimmed();
        if (!name.isEmpty()) result << name;
    }
    result.removeDuplicates();
    return result;
}

void Part::setTags(const QStringList &values) {
    require(!reference, "请编辑来源的标签");
    if (tags() == values) return;
    QStringList formatted;
    for (auto name : values) {
        name = name.trimmed();
        if (name.isEmpty()) continue;
        require(!name.contains(Rx(R"([#\[\]\r\n])")), "标签不能含 # 或方括号");
        formatted << (name.contains(Rx("\\s")) ? "#[[" + name + "]]" : "#" + name);
    }
    formatted.removeDuplicates();
    if (tail.startsWith("\n\n<!-- chenxi:tags -->\n")) {
        auto next = tail.indexOf("\n\n<!-- chenxi:", 3);
        tail = next < 0 ? QString() : tail.mid(next);
    }
    if (!formatted.isEmpty()) tail.prepend("\n\n<!-- chenxi:tags -->\n" + formatted.join(" "));
    edit(title, body);
}

QString Part::context() const {
    auto note = raw.section("\n\n<!-- chenxi:context -->\n", 1);
    if (reference) {
        auto inlineNote = raw.section("\n\n<!-- chenxi:context -->\n", 0, 0).section('\n', 2).trimmed();
        if (!inlineNote.isEmpty()) note = note.isEmpty() ? inlineNote : inlineNote + "\n\n" + note;
    }
    note.replace(escapedMarker, "");
    return note.replace(assetLink, "\\1assets/");
}

void Part::setContext(QString text) {
    require(reference, "请在引用上添加说明");
    require(!text.contains(QChar::Null) && text.isValidUtf16(), "引用说明含无效字符");
    text.replace("\r\n", "\n");
    text.replace('\r', '\n');
    text.replace(Rx(R"((?m)^(?=\\*<!-- chenxi:))"), "\\");
    text.replace(Rx(R"((\]\(<?)(?:\./)?assets/)"), "\\1../assets/");
    raw = raw.section('\n', 0, 1);
    if (!text.isEmpty()) raw += "\n\n<!-- chenxi:context -->\n" + text;
}

// --- Domain methods ---
QString Library::ensureSheet(QString name, QString sheet) {
    name = name.trimmed();
    sheet = sheet.trimmed();
    QString docId;
    for (auto it = docSlices.cbegin(); it != docSlices.cend(); ++it) {
        if (it.value()->doc.conceptPage() && !it.value()->doc.title.compare(name, Qt::CaseInsensitive)) {
            docId = it.key();
            break;
        }
    }
    if (docId.isEmpty()) docId = createDocument(name, true);
    auto *s = docSlice(docId);
    if (sheet.isEmpty()) sheet = s->doc.title;
    for (const auto &pid : std::as_const(s->doc.order)) {
        const auto p = s->parts.value(pid);
        if (!p.reference && !p.title.compare(sheet, Qt::CaseInsensitive)) return docId;
    }
    create(docId, sheet, {}, "text");
    return docId;
}

void Library::touchConcepts(QString pid) {
    const auto p = part(pid);
    for (const auto &name : p.names()) {
        bool found = false;
        for (const auto &sp : std::as_const(docSlices)) {
            if (sp->doc.conceptPage() && !sp->doc.title.compare(name, Qt::CaseInsensitive)) { found = true; break; }
        }
        if (!found) {
            for (const auto &sp : std::as_const(docSlices)) {
                for (const auto &op : std::as_const(sp->parts)) {
                    if (!op.reference && !op.title.compare(name, Qt::CaseInsensitive)) { found = true; break; }
                }
                if (found) break;
            }
            if (!found) createDocument(name, true);
        }
    }
    QString text = p.title + "\n" + p.body;
    text.remove(inlineCode);
    static const Rx linkRx(R"(\[\[([^\[\]\n|#]+)#([^\[\]\n|#]+)(?:\|[^\[\]\n]+)?\]\])");
    auto it = linkRx.globalMatch(text);
    while (it.hasNext()) {
        auto m = it.next();
        if (!m.captured(1).trimmed().isEmpty() && !m.captured(2).trimmed().isEmpty())
            ensureSheet(m.captured(1), m.captured(2));
    }
}

QString Library::importText(QString title, QString markdown) {
    require(!markdown.trimmed().isEmpty(), "空文件无法导入");
    markdown.replace("\r\n", "\n");
    markdown.replace('\r', '\n');
    normalizeNote(markdown, "import", false, true);
    auto id = uid("doc-");
    QString key = "documents/" + id + ".md";
    Library base;
    auto files = base.encodeBundleV1();
    if (!markdown.contains(Rx("(?m)^#[ \t]+"))) markdown.prepend("# " + title + "\n\n");
    files[key] = markdown.toUtf8();
    const auto note = Library::decodeV1(files);
    auto *ns = note.docSlice(id);
    require(ns != nullptr, "导入文档失败");
    auto ds = std::make_shared<DocSlice>(*ns);
    ds->originId = nextOrigin();
    ds->docMeta = Json{{"createdAt", now()}, {"updatedAt", now()}};
    ds->contentRev = 1;
    ds->metaRev = 1;
    docSlices[id] = ds;
    mutateManifest().order << id;
    const auto ids = ds->doc.order;
    for (const auto &pid : ids) {
        const auto p = ds->parts.value(pid);
        require(!partDoc.contains(pid) && !owners.contains(p.segment), "导入块 ID 已存在");
        partDoc[pid] = id;
        owners[p.segment] = pid;
        ownerDoc[p.segment] = id;
        ds->segments[p.segment] = Json{{"kind", "text"}, {"color", "mint"}, {"createdAt", now()}, {"updatedAt", now()}};
        record(id, pid, "create", {}, ids);
        touchConcepts(pid);
    }
    return id;
}

void Library::link(QString from, QString to, QString doc) {
    const auto pf = part(from), pt = part(to);
    const auto a = pf.segment, b = pt.segment;
    if (a == b || a.isEmpty() || b.isEmpty()) return;
    if (doc.isEmpty()) {
        const auto df = documentOf(from), dt = documentOf(to);
        if (!df.isEmpty() && df == dt) doc = df;
    }
    if (!doc.isEmpty() && docSlices.contains(doc)) {
        auto *s = docSlice(doc);
        for (const auto &value : std::as_const(s->links)) {
            const auto edge = value.toObject();
            if ((edge["a"] == a && edge["b"] == b) || (edge["a"] == b && edge["b"] == a)) return;
        }
        mutateDoc(doc, false).links.append(Json{{"documentId", doc}, {"a", a}, {"b", b}});
    } else {
        for (const auto &value : std::as_const(manifest->globalLinks)) {
            const auto edge = value.toObject();
            if ((edge["a"] == a && edge["b"] == b) || (edge["a"] == b && edge["b"] == a)) return;
        }
        mutateManifest().globalLinks.append(Json{{"a", a}, {"b", b}});
    }
}

QStringList Library::stack(QString docId, QString id) const {
    auto *s = docSlice(docId);
    require(s && s->doc.order.contains(id), "位置不存在");
    auto group = s->placements.value(id)["groupId"].toString();
    if (group.isEmpty()) return {id};
    QStringList list;
    for (const auto &key : std::as_const(s->doc.order)) {
        if (s->placements.value(key)["groupId"] == group) list << key;
    }
    return list;
}

void Library::record(QString docId, QString id, QString action, QString target, const QStringList &prevOrder) {
    auto &slice = mutateDoc(docId, false);
    slice.docMeta["updatedAt"] = now();
    const auto &curOrder = slice.doc.order;
    const auto &p = slice.parts.value(id);
    Json event{
        {"v", 2},
        {"id", uid("h-")},
        {"at", now()},
        {"documentId", docId},
        {"action", action},
        {"segmentId", p.segment}
    };
    if (!target.isEmpty()) event["targetId"] = slice.parts.value(target).segment;

    const QStringList baseOrder = !prevOrder.isEmpty()
        ? prevOrder
        : lastHistoryOrder.value(docId);
    const int idx = historyCount.value(docId, 0);
    const bool needCheckpoint = (idx == 0) || ((idx % kHistoryCheckpointInterval) == 0) ||
                                (baseOrder.isEmpty() && !lastHistoryOrder.contains(docId));
    if (needCheckpoint) {
        event["checkpoint"] = toJsonArray(curOrder);
    } else {
        const auto delta = computeOrderDelta(baseOrder, curOrder);
        if (delta["op"] == "set") event["checkpoint"] = toJsonArray(curOrder);
        else event["delta"] = delta;
    }
    historyCount[docId] = idx + 1;
    lastHistoryOrder[docId] = curOrder;
    pendingHistory[docId].append(event);
}

void Library::join(QString docId, QString moving, QString target, int slot) {
    auto *ro = docSlice(docId);
    require(ro != nullptr, "文档不存在");
    const auto prevOrder = ro->doc.order;
    auto src = stack(docId, moving), dst = stack(docId, target);
    require(!src.contains(target) && slot >= 0 && slot <= dst.size(), "无效拼接");
    auto &slice = mutateDoc(docId, true);
    auto &ids = slice.doc.order;
    auto group = slice.placements.value(target)["groupId"].toString(uid("g-"));
    auto base = slice.placements.value(dst.first());
    if (slot > 0) link(dst[slot - 1], src.first(), docId);
    if (slot < dst.size()) link(src.last(), dst[slot], docId);
    for (const auto &id : std::as_const(src)) ids.removeOne(id);
    auto offset = ids.indexOf(dst.first());
    for (const auto &id : std::as_const(dst)) ids.removeOne(id);
    for (const auto &id : std::as_const(src)) dst.insert(slot++, id);
    for (const auto &id : std::as_const(dst)) {
        ids.insert(offset++, id);
        auto p = slice.placements.value(id);
        if (!p.contains("origin")) p["origin"] = Json{{"x", p["x"]}, {"y", p["y"]}};
        p["groupId"] = group;
        p["x"] = base["x"];
        p["y"] = base["y"];
        slice.placements[id] = p;
    }
    record(docId, moving, "magnetize", target, prevOrder);
}

void Library::split(QString docId, QString id) {
    auto *ro = docSlice(docId);
    require(ro != nullptr, "文档不存在");
    const auto prevOrder = ro->doc.order;
    auto members = stack(docId, id);
    require(members.size() > 1, "没有接缝");
    auto &slice = mutateDoc(docId, false);
    for (const auto &key : std::as_const(members)) {
        if (key != id && members.size() > 2) continue;
        auto p = slice.placements.value(key);
        auto origin = p.take("origin").toObject();
        p.remove("groupId");
        if (origin.contains("x")) { p["x"] = origin["x"]; p["y"] = origin["y"]; }
        slice.placements[key] = p;
    }
    if (slice.docMeta["pdfStreamSession"].toObject()["lastSnappedPlacementId"] == id) {
        auto s = slice.docMeta["pdfStreamSession"].toObject();
        s["lastSnappedPlacementId"] = QJsonValue::Null;
        slice.docMeta["pdfStreamSession"] = s;
    }
    record(docId, id, "detach", {}, prevOrder);
}

void Library::move(QString docId, QString id, double x, double y, bool scatter) {
    require(qIsFinite(x) && qIsFinite(y), "无效位置");
    const auto members = stack(docId, id);
    auto &slice = mutateDoc(docId, false);
    for (const auto &key : members) {
        auto p = slice.placements.value(key);
        if (scatter) p["scatterPos"] = Json{{"x", x}, {"y", y}};
        else { p["x"] = x; p["y"] = y; }
        slice.placements[key] = p;
    }
}

void Library::formula(QString pid, QString asset, Json source) {
    auto id = uid("fa-");
    const auto p = part(pid);
    int row = formulaLine(p.body, {{"cropAsset", asset}});
    require(!p.reference && row >= 0, "无法定位唯一的公式原图");
    auto line = lineAnchor(p.body, row);
    setMeta("formulaAttachments", id, {
        {"id", id}, {"cardId", p.segment}, {"anchor", line}, {"lineHash", line["hash"]},
        {"cropAsset", asset}, {"source", source}, {"ocrStatus", "pending"},
        {"displayMode", "image"}, {"updatedAt", now()}
    });
}

void Library::changeFormula(QString docId, QString pid, QString attachment, QString latex) {
    auto a = meta("formulaAttachments", attachment);
    const auto p = part(pid);
    int row = formulaLine(p.body, a);
    require(!p.reference && a["cardId"] == p.segment && row >= 0, "公式原行已变化，已保留原文");
    require(!latex.contains('\r') && !latex.contains('\n') && !latex.contains("$"), "请填写单行公式，无需 $$");
    QString body;
    if (latex.isEmpty()) {
        body = "![](" + a["cropAsset"].toString() + ")";
        a["displayMode"] = "image";
    } else {
        body = "$$" + latex + "$$";
        a["candidateLatex"] = latex;
        a["ocrStatus"] = "confirmed";
        a["displayMode"] = "latex";
    }
    auto lines = p.body.split('\n');
    auto prefix = Rx(R"(^\s*(?:[-*+]\s+|\d+[.)]\s+)?)").match(lines[row]).captured();
    lines[row] = prefix + body;
    body = lines.join("\n");
    update(docId, pid, p.title, body);
    auto line = lineAnchor(body, row);
    a["anchor"] = line;
    a["lineHash"] = line["hash"];
    a["updatedAt"] = now();
    setMeta("formulaAttachments", attachment, a);
}

void Library::stream(QString docId, bool enabled) {
    auto &slice = mutateDoc(docId, false);
    auto session = slice.docMeta["pdfStreamSession"].toObject();
    if (!enabled || !session.contains("lastSnappedPlacementId"))
        session["lastSnappedPlacementId"] = QJsonValue::Null;
    session["enabled"] = enabled;
    slice.docMeta["pdfStreamSession"] = session;
}

void Library::appendClip(QString docId, QString pid) {
    auto *ro = docSlice(docId);
    if (!ro) return;
    auto session = ro->docMeta["pdfStreamSession"].toObject();
    if (!session["enabled"].toBool()) return;
    auto last = session["lastSnappedPlacementId"].toString();
    if (last != pid && ro->doc.order.contains(last))
        join(docId, pid, last, stack(docId, last).indexOf(last) + 1);
    auto &slice = mutateDoc(docId, false);
    session = slice.docMeta["pdfStreamSession"].toObject();
    session["lastSnappedPlacementId"] = pid;
    slice.docMeta["pdfStreamSession"] = session;
}

QString Library::createDocument(QString title, bool isConcept) {
    title = title.trimmed();
    require(!title.isEmpty() && !title.contains(Rx("[\r\n]")), "请输入名称");
    if (isConcept) require(!title.contains(Rx(R"([\[\]#|])")), "概念名称不能包含方括号、# 或 |");
    if (isConcept) {
        for (const auto &sp : std::as_const(docSlices)) {
            require(!sp->doc.conceptPage() || sp->doc.title.compare(title, Qt::CaseInsensitive) != 0, "概念已存在");
        }
    }
    auto id = uid(isConcept ? "concept-" : "doc-");
    auto ds = std::make_shared<DocSlice>();
    ds->originId = nextOrigin();
    ds->doc = {(isConcept ? "concepts/" : "documents/") + id + ".md", title, "# " + title, {}};
    ds->docMeta = Json{{"createdAt", now()}, {"updatedAt", now()}};
    ds->contentRev = 1;
    ds->metaRev = 1;
    docSlices[id] = ds;
    mutateManifest().order << id;
    return id;
}

static void retarget(Library &lib, const QString &targetDocId, const Document &doc,
                     QString old, QString title, bool whole) {
    const auto root = Rx::escape(doc.title);
    const auto prefix = "[[" + (whole ? title : doc.title);
    const Rx wiki("\\[\\[" + root + "(?=\\]\\]|[#|])", Rx::CaseInsensitiveOption);
    const Rx exact("\\[\\[" + root + "#" + Rx::escape(old) + "(?=\\]\\]|\\|)", Rx::CaseInsensitiveOption);
    auto renameLinks = [&](QString s) {
        auto rows = s.split('\n');
        bool fenced = false;
        for (auto &row : rows) {
            if (row.trimmed().startsWith("\x60\x60\x60") || row.trimmed().startsWith("~~~")) { fenced = !fenced; continue; }
            if (fenced) continue;
            auto spans = row.split(QChar(96));
            for (int i = 0; i < spans.size(); i += 2) {
                spans[i].replace(exact, prefix + "#" + title);
                if (whole) spans[i].replace(wiki, prefix);
            }
            row = spans.join(QChar(96));
        }
        return rows.join("\n");
    };
    const auto ids = lib.allPartIds();
    for (const auto &id : ids) {
        auto p = lib.part(id);
        if (p.reference) {
            auto next = renameLinks(p.context());
            if (p.context() != next) {
                auto &mp = lib.mutatePart(id, true);
                mp.setContext(next);
            }
            continue;
        }
        auto tags = p.tags();
        if (whole) for (auto &t : tags) if (!t.compare(old, Qt::CaseInsensitive)) t = title;
        auto name = renameLinks(p.title), body = renameLinks(p.body);
        if (doc.order.contains(id) && !name.compare(old, Qt::CaseInsensitive)) name = title;
        if (name != p.title || body != p.body || tags != p.tags()) {
            const auto previous = p.body;
            auto &mp = lib.mutatePart(id, true);
            mp.edit(name, body);
            mp.setTags(tags);
            lib.reanchor(p.segment, previous);
            auto s = lib.meta("segments", p.segment);
            s["updatedAt"] = now();
            lib.setMeta("segments", p.segment, s);
        }
    }
    Q_UNUSED(targetDocId);
}

void Library::update(QString docId, QString id, QString title, QString body) {
    auto *ro = docSlice(docId);
    require(ro && ro->doc.order.contains(id) && !ro->parts.value(id).reference, "请在来源文档编辑引用");
    const auto previous = ro->parts.value(id).body;
    if (ro->doc.conceptPage()) {
        title = title.trimmed();
        require(!title.isEmpty() && !title.contains(Rx(R"([#|\[\]\r\n])")), "请填写不含 #、| 或方括号的义项名称");
        for (const auto &other : std::as_const(ro->doc.order)) {
            require(id == other || ro->parts.value(other).reference ||
                    ro->parts.value(other).title.compare(title, Qt::CaseInsensitive) != 0,
                    "已存在同名义项");
        }
        const auto old = ro->parts.value(id).title;
        if (!old.isEmpty() && old != title) {
            mutatePart(id, true).edit(old, body);
            if (!old.compare(docSlice(docId)->doc.title, Qt::CaseInsensitive)) {
                rename(docId, title);
            } else {
                const auto dCopy = docSlice(docId)->doc;
                retarget(*this, docId, dCopy, old, title, false);
            }
            body = part(id).body;
        }
    }
    auto &p = mutatePart(id, true);
    p.edit(title, body);
    const auto sid = p.segment;
    reanchor(sid, previous);
    auto s = meta("segments", sid);
    s["updatedAt"] = now();
    setMeta("segments", sid, s);
    mutateDoc(docId, false).docMeta["updatedAt"] = now();
}

void Library::rename(QString docId, QString title) {
    title = title.trimmed();
    auto *ro = docSlice(docId);
    require(ro && !title.isEmpty() && !title.contains(Rx("[\r\n]")), "请输入文档名称");
    if (ro->doc.conceptPage() && title != ro->doc.title) {
        require(!title.contains(Rx(R"([\[\]#|])")), "概念名称不能包含方括号、# 或 |");
        for (auto it = docSlices.cbegin(); it != docSlices.cend(); ++it) {
            if (it.key() != docId) {
                require(!it.value()->doc.conceptPage() ||
                        title.compare(it.value()->doc.title, Qt::CaseInsensitive) != 0,
                        "概念已存在");
            }
        }
        auto old = ro->doc.title;
        bool main = false, clash = false;
        for (const auto &pid : std::as_const(ro->doc.order)) {
            if (!ro->parts.value(pid).reference) {
                QString t = ro->parts.value(pid).title;
                if (!t.compare(old, Qt::CaseInsensitive)) main = true;
                else if (!t.compare(title, Qt::CaseInsensitive)) clash = true;
            }
        }
        require(!main || !clash, "概念主定义与现有义项重名");
        const auto dCopy = ro->doc;
        retarget(*this, docId, dCopy, old, title, true);
    }
    auto &slice = mutateDoc(docId, true);
    auto heading = Rx("(?m)^#[ \t]+[^\n]+").match(slice.doc.header);
    require(heading.hasMatch(), "找不到文档标题");
    slice.doc.header.replace(heading.capturedStart(), heading.capturedLength(), "# " + title);
    slice.doc.title = title;
    slice.docMeta["updatedAt"] = now();
}

QString Library::referenceConcept(QString docId, QString conceptId) {
    auto *cd = docSlice(conceptId);
    require(docSlices.contains(docId) && cd && cd->doc.conceptPage(), "请选择独立概念页");
    QString sid;
    for (const auto &pid : std::as_const(cd->doc.order)) {
        const auto p = cd->parts.value(pid);
        if (p.reference || owners.value(p.segment) != pid) continue;
        if (sid.isEmpty()) sid = p.segment;
        if (!cd->doc.title.trimmed().compare(p.title.trimmed(), Qt::CaseInsensitive)) { sid = p.segment; break; }
    }
    if (sid.isEmpty()) {
        auto pid = create(conceptId, cd->doc.title, cd->doc.header.section('\n', 1).trimmed(), "text");
        sid = part(pid).segment;
    }
    return reference(docId, sid);
}

QString Library::reference(QString docId, QString sid) {
    require(docSlices.contains(docId) && owners.contains(sid), "引用来源不存在");
    const auto prevOrder = docSlice(docId)->doc.order;
    auto id = uid("p-");
    Part p;
    p.reference = true;
    p.id = id;
    p.segment = sid;
    p.raw = "<!-- chenxi:reference " + sid + " " + id + " -->\n((" + sid + "))";
    auto &slice = mutateDoc(docId, true);
    int y = 40;
    for (const auto &key : std::as_const(slice.doc.order)) {
        y = qMax(y, slice.placements.value(key)["y"].toInt() + 175);
    }
    Json pos{{"x", 40}, {"y", y}};
    slice.parts[id] = p;
    slice.placements[id] = Json{{"x", 40}, {"y", y}, {"capture", pos}};
    slice.doc.order << id;
    partDoc[id] = docId;
    record(docId, id, "reference", {}, prevOrder);
    return id;
}

void Library::removeDocument(QString docId) {
    require(docSlices.contains(docId) && docSlices.size() > 1, "至少需要保留一篇文档");
    QSet<QString> owned;
    const auto initial = docSlice(docId)->doc.order;
    for (const auto &id : initial) {
        const auto p = docSlice(docId)->parts.value(id);
        if (!p.reference) owned.insert(p.segment);
    }
    const auto docIds = order();
    for (const auto &other : docIds) {
        auto *os = docSlice(other);
        if (!os) continue;
        const auto original = os->doc.order;
        for (const auto &id : original) {
            const auto p = part(id);
            if (p.reference && (other == docId || owned.contains(p.segment))) {
                remove(other, id);
            }
        }
    }
    const auto remaining = docSlice(docId)->doc.order;
    for (const auto &id : remaining) remove(docId, id);
    docSlices.remove(docId);
    pendingHistory.remove(docId);
    historyCount.remove(docId);
    lastHistoryOrder.remove(docId);
    auto &ms = mutateManifest();
    ms.order.removeOne(docId);
    if (!ms.globalLinks.isEmpty()) {
        QJsonArray keep;
        for (const auto &v : std::as_const(ms.globalLinks)) {
            auto e = v.toObject();
            if (e["documentId"] != docId && !owned.contains(e["a"].toString()) && !owned.contains(e["b"].toString()))
                keep.append(e);
        }
        ms.globalLinks = keep;
    }
}

void Library::remove(QString docId, QString pid) {
    auto *ro = docSlice(docId);
    require(ro != nullptr, "文档不存在");
    const auto prevOrder = ro->doc.order;
    auto members = stack(docId, pid);
    const auto p = ro->parts.value(pid);
    if (!p.reference) {
        for (const auto &sp : std::as_const(docSlices)) {
            for (const auto &other : std::as_const(sp->parts)) {
                require(other.id == pid || other.segment != p.segment, "此碎片仍有引用，请先移除引用");
            }
        }
    }
    if (members.size() > 1) split(docId, pid);
    auto &slice = mutateDoc(docId, true);
    slice.doc.order.removeOne(pid);
    record(docId, pid, "remove", {}, prevOrder);
    auto st = slice.docMeta["pdfStreamSession"].toObject();
    if (st["lastSnappedPlacementId"] == pid) {
        st["lastSnappedPlacementId"] = QJsonValue::Null;
        slice.docMeta["pdfStreamSession"] = st;
    }
    if (slice.docMeta.contains("frames")) {
        QJsonArray frames;
        for (const auto &entry : slice.docMeta["frames"].toArray()) {
            auto f = entry.toObject();
            auto ids = f["memberIds"].toArray().toVariantList();
            ids.removeAll(pid);
            f["memberIds"] = QJsonArray::fromVariantList(ids);
            frames.append(f);
        }
        slice.docMeta["frames"] = frames;
    }
    slice.placements.remove(pid);
    slice.parts.remove(pid);
    partDoc.remove(pid);

    for (const auto &bucket : {QStringLiteral("sheets"), QStringLiteral("folds"),
                              QStringLiteral("tables"), QStringLiteral("rowFavs"),
                              QStringLiteral("dismissedAutoLinks")}) {
        auto obj = slice.ui.value(bucket).toObject();
        if (obj.contains(pid)) {
            obj.remove(pid);
            slice.ui[bucket] = obj;
        }
    }

    if (p.reference) {
        bool stillHere = false;
        for (const auto &id : std::as_const(slice.doc.order)) {
            if (slice.parts.value(id).segment == p.segment) { stillHere = true; break; }
        }
        if (stillHere) return;
        QJsonArray kept;
        for (const auto &val : std::as_const(slice.links)) {
            const auto e = val.toObject();
            if (e["documentId"].toString(docId) == docId && (e["a"] == p.segment || e["b"] == p.segment)) continue;
            kept.append(e);
        }
        slice.links = kept;
        return;
    }

    owners.remove(p.segment);
    ownerDoc.remove(p.segment);
    slice.segments.remove(p.segment);
    QJsonArray keptHere;
    for (const auto &v : std::as_const(slice.links)) {
        auto e = v.toObject();
        if (e["a"] != p.segment && e["b"] != p.segment) keptHere.append(e);
    }
    slice.links = keptHere;
    for (const auto &otherDoc : docSlices.keys()) {
        if (otherDoc == docId) continue;
        auto *os = docSlice(otherDoc);
        bool dirty = false;
        for (const auto &v : std::as_const(os->links)) {
            auto e = v.toObject();
            if (e["a"] == p.segment || e["b"] == p.segment) { dirty = true; break; }
        }
        if (dirty) {
            QJsonArray kept;
            for (const auto &v : std::as_const(os->links)) {
                auto e = v.toObject();
                if (e["a"] != p.segment && e["b"] != p.segment) kept.append(e);
            }
            mutateDoc(otherDoc, false).links = kept;
        }
    }
    if (!manifest->globalLinks.isEmpty()) {
        QJsonArray kept;
        bool dirty = false;
        for (const auto &v : std::as_const(manifest->globalLinks)) {
            auto e = v.toObject();
            if (e["a"] == p.segment || e["b"] == p.segment) dirty = true;
            else kept.append(e);
        }
        if (dirty) mutateManifest().globalLinks = kept;
    }
    QStringList dropFa;
    for (auto it = slice.formulas.cbegin(); it != slice.formulas.cend(); ++it) {
        if (it.value().value("cardId") == p.segment) dropFa << it.key();
    }
    for (const auto &faId : std::as_const(dropFa)) slice.formulas.remove(faId);
}

QString Library::create(QString docId, QString title, QString body, QString kind, Json source) {
    require(docSlices.contains(docId), "没有选中文档");
    require(QStringList{"text", "concept", "compare", "formula", "image", "excerpt"}.contains(kind), "无效的碎片类型");
    const auto prevOrder = docSlice(docId)->doc.order;
    QString id = uid("p-"), sid = uid("s-");
    Part p;
    p.id = id;
    p.segment = sid;
    Json seg{{"kind", kind}, {"color", "mint"}, {"createdAt", now()}};
    if (!source.isEmpty()) {
        seg["source"] = source;
        if (source["type"] == "pdf") {
            auto page = QString::number(source["page"].toInt());
            p.tail = "\n\n<!-- chenxi:source -->\n[出处 · 第 " + page + " 页](<../" + source["path"].toString() + "#page=" + page + ">)";
        }
    }
    auto &slice = mutateDoc(docId, true);
    int y = 40;
    for (const auto &key : std::as_const(slice.doc.order)) {
        y = qMax(y, slice.placements.value(key)["y"].toInt() + 175);
    }
    Json pos{{"x", 40}, {"y", y}};
    slice.parts[id] = p;
    slice.segments[sid] = seg;
    slice.placements[id] = Json{{"x", 40}, {"y", y}, {"capture", pos}};
    slice.doc.order << id;
    partDoc[id] = docId;
    owners[sid] = id;
    ownerDoc[sid] = docId;
    update(docId, id, title, body);
    record(docId, id, "create", {}, prevOrder);
    return id;
}
}
