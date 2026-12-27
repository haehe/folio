#include "cache_index.h"
#include "ai_helpers.h"
#include <QCryptographicHash>
#include <QDate>
#include <QDateTime>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QRegularExpression>
#include <algorithm>

namespace folio {

static constexpr const char *kCacheSchemaVersion = "3";

QString CacheIndex::fragmentContentHash(const QString &title, const QString &body, const QStringList &tags) {
    QStringList sorted = tags;
    sorted.removeAll(QString());
    sorted.removeDuplicates();
    std::sort(sorted.begin(), sorted.end());
    QCryptographicHash hash(QCryptographicHash::Sha256);
    hash.addData(title.trimmed().toUtf8());
    hash.addData(QByteArrayView("\0", 1));
    hash.addData(body.toUtf8());
    hash.addData(QByteArrayView("\0", 1));
    hash.addData(sorted.join(QChar(0x1f)).toUtf8());
    return QString::fromLatin1(hash.result().toHex());
}

static QString escapeFtsPhrase(const QString &token) {
    QString escaped = token;
    escaped.replace('"', "\"\"");
    return "\"" + escaped + "\"";
}

static QString buildPreviewLinesJson(const QString &body) {
    QJsonArray preview;
    const auto rows = body.split('\n');
    for (const auto &line : rows) {
        const auto t = line.trimmed();
        if (!t.isEmpty()) {
            preview.append(t);
            if (preview.size() >= 4) break;
        }
    }
    return QString::fromUtf8(QJsonDocument(preview).toJson(QJsonDocument::Compact));
}

static QString buildLogicalLinesJson(const QString &body) {
    QJsonArray out;
    const auto raw = body.split('\n');
    bool math = false;
    QList<QPair<int, QString>> buf;
    for (int i = 0; i < raw.size(); ++i) {
        const auto &line = raw[i];
        if (!math) {
            buf.append({i, line});
        } else if (!buf.isEmpty()) {
            buf.last().second.append('\n');
            buf.last().second.append(line);
        }
        if ((line.count("$$") % 2) != 0) math = !math;
    }
    for (const auto &pair : std::as_const(buf)) {
        if (pair.second.trimmed().isEmpty()) continue;
        out.append(QJsonObject{{"n", pair.first}, {"text", pair.second}});
        if (out.size() >= 40) break;
    }
    return QString::fromUtf8(QJsonDocument(out).toJson(QJsonDocument::Compact));
}

static QString jsonArrayToText(const QJsonArray &arr) {
    QStringList out;
    for (const auto &v : arr) {
        const auto s = v.toString().trimmed();
        if (!s.isEmpty()) out << s;
    }
    return out.join(' ');
}

void CacheIndex::removeDbFiles() const {
    if (dbFile.isEmpty()) return;
    QFile::remove(dbFile);
    QFile::remove(dbFile + "-wal");
    QFile::remove(dbFile + "-shm");
}

void CacheIndex::close() noexcept {
    db.close();
}

void CacheIndex::ensureSchema() {
    db.exec(R"SQL(
        CREATE TABLE IF NOT EXISTS schema_meta (
            key   TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS file_sync_state (
            rel_path       TEXT PRIMARY KEY,
            file_kind      TEXT NOT NULL,
            doc_id         TEXT NOT NULL DEFAULT '',
            mtime_ms       INTEGER NOT NULL,
            size_bytes     INTEGER NOT NULL,
            content_sha256 TEXT NOT NULL,
            indexed_at     INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_file_sync_doc ON file_sync_state(doc_id);

        CREATE TABLE IF NOT EXISTS documents (
            doc_id       TEXT PRIMARY KEY,
            rel_path     TEXT NOT NULL UNIQUE,
            title        TEXT NOT NULL,
            is_concept   INTEGER NOT NULL DEFAULT 0,
            workspace_id TEXT NOT NULL DEFAULT '',
            is_inbox     INTEGER NOT NULL DEFAULT 0,
            sort_order   INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL DEFAULT '',
            updated_at   TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_documents_order ON documents(sort_order);

        CREATE TABLE IF NOT EXISTS fragments (
            segment_id           TEXT PRIMARY KEY,
            owner_pid            TEXT NOT NULL UNIQUE,
            doc_id               TEXT NOT NULL REFERENCES documents(doc_id) ON DELETE CASCADE,
            title                TEXT NOT NULL,
            title_lower          TEXT NOT NULL,
            body                 TEXT NOT NULL,
            body_preview         TEXT NOT NULL,
            preview_lines_json   TEXT NOT NULL,
            lines_json           TEXT NOT NULL,
            kind                 TEXT NOT NULL DEFAULT 'text',
            color                TEXT NOT NULL DEFAULT 'mint',
            tags_json            TEXT NOT NULL DEFAULT '[]',
            aliases_json         TEXT NOT NULL DEFAULT '[]',
            compare_targets_json TEXT NOT NULL DEFAULT '[]',
            source_label         TEXT NOT NULL DEFAULT '',
            empty_body           INTEGER NOT NULL DEFAULT 0,
            usage_count          INTEGER NOT NULL DEFAULT 0,
            content_hash         TEXT NOT NULL,
            created_at           TEXT NOT NULL DEFAULT '',
            updated_at           TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_fragments_doc       ON fragments(doc_id);
        CREATE INDEX IF NOT EXISTS idx_fragments_title_low ON fragments(title_lower);
        CREATE INDEX IF NOT EXISTS idx_fragments_kind      ON fragments(kind);
        CREATE INDEX IF NOT EXISTS idx_fragments_hash      ON fragments(content_hash);

        CREATE TABLE IF NOT EXISTS placements (
            pid          TEXT PRIMARY KEY,
            segment_id   TEXT NOT NULL,
            doc_id       TEXT NOT NULL REFERENCES documents(doc_id) ON DELETE CASCADE,
            is_reference INTEGER NOT NULL DEFAULT 0,
            ordinal      INTEGER NOT NULL DEFAULT 0,
            context_text TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_placements_doc ON placements(doc_id, ordinal);
        CREATE INDEX IF NOT EXISTS idx_placements_seg ON placements(segment_id, is_reference);

        CREATE TABLE IF NOT EXISTS fragment_terms (
            term_lower TEXT NOT NULL,
            term_raw   TEXT NOT NULL,
            segment_id TEXT NOT NULL REFERENCES fragments(segment_id) ON DELETE CASCADE,
            term_kind  TEXT NOT NULL,
            PRIMARY KEY (term_lower, segment_id, term_kind)
        );
        CREATE INDEX IF NOT EXISTS idx_terms_seg ON fragment_terms(segment_id);

        CREATE TABLE IF NOT EXISTS fragment_links (
            id             INTEGER PRIMARY KEY AUTOINCREMENT,
            src_segment_id TEXT NOT NULL,
            src_pid        TEXT NOT NULL DEFAULT '',
            src_doc_id     TEXT NOT NULL,
            dst_segment_id TEXT NOT NULL DEFAULT '',
            dst_term_lower TEXT NOT NULL DEFAULT '',
            link_type      TEXT NOT NULL,
            line_no        INTEGER NOT NULL DEFAULT -1,
            where_hit      TEXT NOT NULL DEFAULT '',
            snippet        TEXT NOT NULL DEFAULT '',
            match_count    INTEGER NOT NULL DEFAULT 1
        );
        CREATE INDEX IF NOT EXISTS idx_links_dst  ON fragment_links(dst_segment_id, link_type);
        CREATE INDEX IF NOT EXISTS idx_links_src  ON fragment_links(src_segment_id);
        CREATE INDEX IF NOT EXISTS idx_links_doc  ON fragment_links(src_doc_id);
        CREATE INDEX IF NOT EXISTS idx_links_term ON fragment_links(dst_term_lower);

        CREATE VIRTUAL TABLE IF NOT EXISTS fragments_fts USING fts5(
            segment_id UNINDEXED,
            doc_id     UNINDEXED,
            title,
            aliases,
            tags,
            body,
            doc_title,
            source_label,
            tokenize = 'trigram case_sensitive 0'
        );
    )SQL");
    SqliteStmt meta(db, "INSERT OR REPLACE INTO schema_meta(key, value) VALUES('schema_version', ?);");
    meta.bind(1, QString::fromLatin1(kCacheSchemaVersion));
    meta.stepDone();
}

void CacheIndex::open(const QString &vaultRootPath) {
    close();
    vaultRoot = vaultRootPath;
    dbFile = QDir(vaultRoot).filePath(".chenxi/local/cache.db");
    needsFullRebuild = false;
    lastSyncDocs = 0;

    auto initFresh = [&] {
        db.open(dbFile, true);
        ensureSchema();
        needsFullRebuild = true;
    };

    const bool existed = QFileInfo::exists(dbFile);
    if (!existed) {
        initFresh();
        return;
    }

    try {
        db.open(dbFile, true);
        // Verify quick integrity and schema version.
        bool ok = false;
        {
            SqliteStmt chk(db, "PRAGMA quick_check(1);");
            if (chk.step() && chk.text(0) == "ok") ok = true;
        }
        QString ver;
        if (ok) {
            SqliteStmt vStmt(db, "SELECT value FROM schema_meta WHERE key = 'schema_version';");
            if (vStmt.step()) ver = vStmt.text(0);
        }
        if (!ok || ver != QString::fromLatin1(kCacheSchemaVersion)) {
            close();
            removeDbFiles();
            initFresh();
            return;
        }
    } catch (...) {
        close();
        removeDbFiles();
        initFresh();
    }
}

void CacheIndex::upsertFileStamp(const QString &relPath, const QString &fileKind, const QString &docId,
                                 const FileStamp &stamp, qint64 nowMs) {
    SqliteStmt st(db, R"SQL(
        INSERT INTO file_sync_state(rel_path, file_kind, doc_id, mtime_ms, size_bytes, content_sha256, indexed_at)
        VALUES(?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(rel_path) DO UPDATE SET
            file_kind      = excluded.file_kind,
            doc_id         = excluded.doc_id,
            mtime_ms       = excluded.mtime_ms,
            size_bytes     = excluded.size_bytes,
            content_sha256 = excluded.content_sha256,
            indexed_at     = excluded.indexed_at;
    )SQL");
    st.bind(1, relPath);
    st.bind(2, fileKind);
    st.bind(3, docId);
    st.bind(4, stamp.mtimeMs);
    st.bind(5, stamp.size);
    st.bind(6, QString::fromLatin1(stamp.sha256.toHex()));
    st.bind(7, nowMs);
    st.stepDone();
}

void CacheIndex::indexDocLocked(const Library &lib, const QString &docId, int sortOrder,
                                const QMap<QString, FileStamp> &diskStamps, qint64 nowMs,
                                QSet<QString> &touchedTerms) {
    auto *ds = lib.docSlice(docId);
    if (!ds) return;

    // 1. Delete old indexed records for ONLY this doc.
    {
        SqliteStmt d1(db, "DELETE FROM fragments_fts WHERE doc_id = ?;");
        d1.bind(1, docId);
        d1.stepDone();

        SqliteStmt d2(db, "DELETE FROM fragment_links WHERE src_doc_id = ?;");
        d2.bind(1, docId);
        d2.stepDone();

        SqliteStmt d3(db, "DELETE FROM placements WHERE doc_id = ?;");
        d3.bind(1, docId);
        d3.stepDone();

        // Collect old terms so dangling links pointing at removed/renamed fragments get updated.
        SqliteStmt qt(db, R"SQL(
            SELECT t.term_lower FROM fragment_terms t
            JOIN fragments f ON f.segment_id = t.segment_id
            WHERE f.doc_id = ? AND t.term_kind IN ('title', 'alias');
        )SQL");
        qt.bind(1, docId);
        while (qt.step()) touchedTerms.insert(qt.text(0));

        SqliteStmt d4(db, "DELETE FROM fragments WHERE doc_id = ?;");
        d4.bind(1, docId);
        d4.stepDone();
    }

    // 2. Upsert document row.
    {
        SqliteStmt insDoc(db, R"SQL(
            INSERT INTO documents(doc_id, rel_path, title, is_concept, workspace_id, is_inbox, sort_order, created_at, updated_at)
            VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(doc_id) DO UPDATE SET
                rel_path     = excluded.rel_path,
                title        = excluded.title,
                is_concept   = excluded.is_concept,
                workspace_id = excluded.workspace_id,
                is_inbox     = excluded.is_inbox,
                sort_order   = excluded.sort_order,
                created_at   = excluded.created_at,
                updated_at   = excluded.updated_at;
        )SQL");
        insDoc.bind(1, docId);
        insDoc.bind(2, ds->doc.key);
        insDoc.bind(3, ds->doc.title);
        insDoc.bind(4, ds->doc.conceptPage() ? 1 : 0);
        insDoc.bind(5, ds->docMeta.value("workspaceId").toString());
        insDoc.bind(6, ds->docMeta.value("inbox").toBool() ? 1 : 0);
        insDoc.bind(7, sortOrder);
        insDoc.bind(8, ds->docMeta.value("createdAt").toString());
        insDoc.bind(9, ds->docMeta.value("updatedAt").toString());
        insDoc.stepDone();
    }

    // 3. Prepare reusable statements for this document.
    SqliteStmt insPos(db, "INSERT INTO placements(pid, segment_id, doc_id, is_reference, ordinal, context_text) VALUES(?, ?, ?, ?, ?, ?);");
    SqliteStmt insFrag(db, R"SQL(
        INSERT INTO fragments(
            segment_id, owner_pid, doc_id, title, title_lower, body, body_preview,
            preview_lines_json, lines_json, kind, color, tags_json, aliases_json,
            compare_targets_json, source_label, empty_body, usage_count, content_hash,
            created_at, updated_at
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?);
    )SQL");
    SqliteStmt insFts(db, R"SQL(
        INSERT INTO fragments_fts(segment_id, doc_id, title, aliases, tags, body, doc_title, source_label)
        VALUES(?, ?, ?, ?, ?, ?, ?, ?);
    )SQL");
    SqliteStmt insTerm(db, "INSERT OR IGNORE INTO fragment_terms(term_lower, term_raw, segment_id, term_kind) VALUES(?, ?, ?, ?);");
    SqliteStmt insLink(db, R"SQL(
        INSERT INTO fragment_links(src_segment_id, src_pid, src_doc_id, dst_segment_id, dst_term_lower, link_type, line_no, where_hit, snippet, match_count)
        VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
    )SQL");

    static const QRegularExpression wikiRe(R"(\[\[([^|#\]\n]+)(?:[|#][^\]\n]*)?\]\])");

    const auto &order = ds->doc.order;
    for (int ord = 0; ord < order.size(); ++ord) {
        const auto &pid = order[ord];
        const auto p = ds->parts.value(pid);
        const auto ctx = p.reference ? p.context() : QString();

        insPos.reset();
        insPos.clearBindings();
        insPos.bind(1, pid);
        insPos.bind(2, p.segment);
        insPos.bind(3, docId);
        insPos.bind(4, p.reference ? 1 : 0);
        insPos.bind(5, ord);
        insPos.bind(6, ctx);
        insPos.stepDone();

        if (p.reference) {
            insLink.reset();
            insLink.clearBindings();
            insLink.bind(1, p.segment);
            insLink.bind(2, pid);
            insLink.bind(3, docId);
            insLink.bind(4, p.segment);
            insLink.bind(5, QString());
            insLink.bind(6, QStringLiteral("reference"));
            insLink.bind(7, -1);
            insLink.bind(8, QStringLiteral("引用"));
            insLink.bind(9, ctx.simplified().left(120));
            insLink.bind(10, 1);
            insLink.stepDone();
            continue;
        }

        const auto segMeta = ds->segments.value(p.segment);
        const auto kindRaw = segMeta.value("kind").toString();
        const auto kind = kindRaw.isEmpty() ? QStringLiteral("text") : kindRaw;
        const auto colorRaw = segMeta.value("color").toString();
        const auto color = colorRaw.isEmpty() ? QStringLiteral("mint") : colorRaw;
        const auto tags = p.tags();
        const auto tagsArr = QJsonArray::fromStringList(tags);
        const auto aliasesArr = segMeta.value("aliases").toArray();
        const auto compareArr = segMeta.value("compareTargets").toArray();
        const auto srcLabel = segMeta.value("source").toObject().value("label").toString();
        const auto createdAt = segMeta.value("createdAt").toString();
        const auto updatedAt = segMeta.value("updatedAt").toString(createdAt);
        const auto contentHash = fragmentContentHash(p.title, p.body, tags);
        const auto titleLower = p.title.trimmed().toLower();
        const bool emptyBody = p.body.trimmed().isEmpty();

        insFrag.reset();
        insFrag.clearBindings();
        insFrag.bind(1, p.segment);
        insFrag.bind(2, pid);
        insFrag.bind(3, docId);
        insFrag.bind(4, p.title);
        insFrag.bind(5, titleLower);
        insFrag.bind(6, p.body);
        insFrag.bind(7, p.body.left(400));
        insFrag.bind(8, buildPreviewLinesJson(p.body));
        insFrag.bind(9, buildLogicalLinesJson(p.body));
        insFrag.bind(10, kind);
        insFrag.bind(11, color);
        insFrag.bind(12, QString::fromUtf8(QJsonDocument(tagsArr).toJson(QJsonDocument::Compact)));
        insFrag.bind(13, QString::fromUtf8(QJsonDocument(aliasesArr).toJson(QJsonDocument::Compact)));
        insFrag.bind(14, QString::fromUtf8(QJsonDocument(compareArr).toJson(QJsonDocument::Compact)));
        insFrag.bind(15, srcLabel);
        insFrag.bind(16, emptyBody ? 1 : 0);
        insFrag.bind(17, contentHash);
        insFrag.bind(18, createdAt);
        insFrag.bind(19, updatedAt);
        insFrag.stepDone();

        const auto aliasesText = jsonArrayToText(aliasesArr);
        const auto tagsText = tags.join(' ');

        insFts.reset();
        insFts.clearBindings();
        insFts.bind(1, p.segment);
        insFts.bind(2, docId);
        insFts.bind(3, p.title);
        insFts.bind(4, aliasesText);
        insFts.bind(5, tagsText);
        insFts.bind(6, p.body);
        insFts.bind(7, ds->doc.title);
        insFts.bind(8, srcLabel);
        insFts.stepDone();

        auto addTerm = [&](const QString &raw, const char *tKind) {
            const auto norm = raw.trimmed().toLower();
            if (norm.isEmpty()) return;
            insTerm.reset();
            insTerm.clearBindings();
            insTerm.bind(1, norm);
            insTerm.bind(2, raw.trimmed());
            insTerm.bind(3, p.segment);
            insTerm.bind(4, tKind);
            insTerm.stepDone();
            if (strcmp(tKind, "title") == 0 || strcmp(tKind, "alias") == 0) {
                touchedTerms.insert(norm);
            }
        };

        addTerm(p.title, "title");
        const QString strippedTitle = ai::stripParenthesesTitle(p.title);
        if (!strippedTitle.isEmpty() && strippedTitle.toLower() != titleLower) {
            addTerm(strippedTitle, "alias");
        }
        for (const auto &av : aliasesArr) addTerm(av.toString(), "alias");
        for (const auto &n : p.names()) addTerm(n, "tag");
        if (ds->doc.conceptPage()) addTerm(ds->doc.title, "concept_doc");

        // Compare target edges.
        QString firstNonEmpty;
        const auto bodyRows = p.body.split('\n');
        for (const auto &row : bodyRows) {
            const auto t = row.trimmed();
            if (!t.isEmpty()) { firstNonEmpty = t.left(120); break; }
        }
        for (const auto &tv : compareArr) {
            const auto targetSid = tv.toString().trimmed();
            if (targetSid.isEmpty()) continue;
            insLink.reset();
            insLink.clearBindings();
            insLink.bind(1, p.segment);
            insLink.bind(2, pid);
            insLink.bind(3, docId);
            insLink.bind(4, targetSid);
            insLink.bind(5, QString());
            insLink.bind(6, QStringLiteral("compare"));
            insLink.bind(7, -1);
            insLink.bind(8, QStringLiteral("行"));
            insLink.bind(9, firstNonEmpty);
            insLink.bind(10, 1);
            insLink.stepDone();
        }

        // Wikilink edges aggregated per dst_term_lower (preserves exact mention count for usage_count).
        struct Agg {
            int line = -1;
            QString where;
            QString snippet;
            int count = 0;
        };
        QMap<QString, Agg> agg;
        auto scanText = [&](const QString &text, int lineNo, bool isTitle) {
            auto it = wikiRe.globalMatch(text);
            while (it.hasNext()) {
                const auto term = it.next().captured(1).trimmed().toLower();
                if (term.isEmpty()) continue;
                auto &entry = agg[term];
                if (entry.count == 0) {
                    entry.line = isTitle ? -1 : lineNo;
                    entry.where = isTitle ? QStringLiteral("标题") : QStringLiteral("行");
                    entry.snippet = text.trimmed().left(120);
                }
                entry.count++;
            }
        };
        scanText(p.title, -1, true);
        for (int n = 0; n < bodyRows.size(); ++n) scanText(bodyRows[n], n, false);

        for (auto ai = agg.constBegin(); ai != agg.constEnd(); ++ai) {
            insLink.reset();
            insLink.clearBindings();
            insLink.bind(1, p.segment);
            insLink.bind(2, pid);
            insLink.bind(3, docId);
            insLink.bind(4, QString()); // resolved in resolveWikilinksAndUsage()
            insLink.bind(5, ai.key());
            insLink.bind(6, QStringLiteral("wikilink"));
            insLink.bind(7, ai.value().line);
            insLink.bind(8, ai.value().where);
            insLink.bind(9, ai.value().snippet);
            insLink.bind(10, ai.value().count);
            insLink.stepDone();
        }
    }

    // 4. Record file_sync_state for this doc's .md and docs/<docId>.json.
    if (diskStamps.contains(ds->doc.key)) {
        upsertFileStamp(ds->doc.key, QStringLiteral("md"), docId, diskStamps.value(ds->doc.key), nowMs);
    }
    const auto metaKey = ".chenxi/docs/" + docId + ".json";
    if (diskStamps.contains(metaKey)) {
        upsertFileStamp(metaKey, QStringLiteral("doc_meta"), docId, diskStamps.value(metaKey), nowMs);
    }
}

void CacheIndex::recomputeUsageForSegments(const QSet<QString> &affectedSids) {
    if (affectedSids.isEmpty()) return;
    SqliteStmt upd(db, R"SQL(
        UPDATE fragments
        SET usage_count = COALESCE((
            SELECT SUM(l.match_count) FROM fragment_links l
            WHERE l.dst_segment_id = fragments.segment_id
              AND l.src_segment_id != fragments.segment_id
              AND l.link_type IN ('reference', 'compare')
        ), 0) + COALESCE((
            SELECT SUM(l.match_count) FROM fragment_links l
            WHERE l.link_type = 'wikilink'
              AND l.src_segment_id != fragments.segment_id
              AND l.dst_term_lower IN (
                  SELECT t.term_lower FROM fragment_terms t
                  WHERE t.segment_id = fragments.segment_id AND t.term_kind IN ('title', 'alias')
              )
        ), 0)
        WHERE segment_id = ?;
    )SQL");
    for (const auto &sid : affectedSids) {
        if (sid.isEmpty()) continue;
        upd.reset();
        upd.clearBindings();
        upd.bind(1, sid);
        upd.stepDone();
    }
}

void CacheIndex::resolveWikilinksAndUsage(const QSet<QString> &touchedTerms, bool fullScan, const QSet<QString> &affectedSids) {
    if (fullScan) {
        db.exec(R"SQL(
            UPDATE fragment_links
            SET dst_segment_id = COALESCE(
                (SELECT t.segment_id FROM fragment_terms t
                 WHERE t.term_lower = fragment_links.dst_term_lower
                   AND t.term_kind IN ('title', 'alias')
                 ORDER BY CASE WHEN t.term_kind = 'title' THEN 0 ELSE 1 END
                 LIMIT 1),
                ''
            )
            WHERE link_type = 'wikilink';
        )SQL");
    } else if (!touchedTerms.isEmpty()) {
        SqliteStmt resolveTerm(db, R"SQL(
            UPDATE fragment_links
            SET dst_segment_id = COALESCE(
                (SELECT t.segment_id FROM fragment_terms t
                 WHERE t.term_lower = ?
                   AND t.term_kind IN ('title', 'alias')
                 ORDER BY CASE WHEN t.term_kind = 'title' THEN 0 ELSE 1 END
                 LIMIT 1),
                ''
            )
            WHERE link_type = 'wikilink' AND dst_term_lower = ?;
        )SQL");
        for (const auto &term : touchedTerms) {
            resolveTerm.reset();
            resolveTerm.clearBindings();
            resolveTerm.bind(1, term);
            resolveTerm.bind(2, term);
            resolveTerm.stepDone();
        }
        // Also resolve any links inside dirty docs that didn't match touchedTerms yet.
        db.exec(R"SQL(
            UPDATE fragment_links
            SET dst_segment_id = COALESCE(
                (SELECT t.segment_id FROM fragment_terms t
                 WHERE t.term_lower = fragment_links.dst_term_lower
                   AND t.term_kind IN ('title', 'alias')
                 ORDER BY CASE WHEN t.term_kind = 'title' THEN 0 ELSE 1 END
                 LIMIT 1),
                ''
            )
            WHERE link_type = 'wikilink' AND dst_segment_id = '';
        )SQL");
    }

    if (!fullScan && !affectedSids.isEmpty()) {
        QSet<QString> sidsToUpdate = affectedSids;
        if (!touchedTerms.isEmpty()) {
            SqliteStmt qTermSids(db, "SELECT segment_id FROM fragment_terms WHERE term_lower = ? AND term_kind IN ('title', 'alias');");
            for (const auto &term : touchedTerms) {
                qTermSids.reset();
                qTermSids.clearBindings();
                qTermSids.bind(1, term);
                while (qTermSids.step()) sidsToUpdate.insert(qTermSids.text(0));
            }
        }
        recomputeUsageForSegments(sidsToUpdate);
        return;
    }

    // Full scan recompute ensures 100% parity on full rebuild.
    db.exec(R"SQL(
        UPDATE fragments
        SET usage_count = COALESCE((
            SELECT SUM(l.match_count) FROM fragment_links l
            WHERE l.dst_segment_id = fragments.segment_id
              AND l.src_segment_id != fragments.segment_id
              AND l.link_type IN ('reference', 'compare')
        ), 0) + COALESCE((
            SELECT SUM(l.match_count) FROM fragment_links l
            WHERE l.link_type = 'wikilink'
              AND l.src_segment_id != fragments.segment_id
              AND l.dst_term_lower IN (
                  SELECT t.term_lower FROM fragment_terms t
                  WHERE t.segment_id = fragments.segment_id AND t.term_kind IN ('title', 'alias')
              )
        ), 0);
    )SQL");
}

void CacheIndex::syncWithVault(const Library &lib, const QMap<QString, FileStamp> &diskStamps) {
    if (!db.isOpen()) return;
    lastSyncDocs = 0;

    // Check if DB is empty or flagged for full rebuild.
    int dbDocCount = 0;
    {
        SqliteStmt c(db, "SELECT COUNT(*) FROM documents;");
        if (c.step()) dbDocCount = c.i32(0);
    }

    const auto orderList = lib.order();
    if (needsFullRebuild || dbDocCount == 0) {
        QSet<QString> allDocs(orderList.begin(), orderList.end());
        syncDocs(lib, allDocs, {}, diskStamps);
        if (diskStamps.contains(".chenxi/manifest.json")) {
            SqliteTxn txn(db);
            upsertFileStamp(".chenxi/manifest.json", QStringLiteral("manifest"), QString(),
                            diskStamps.value(".chenxi/manifest.json"), QDateTime::currentMSecsSinceEpoch());
            txn.commit();
        }
        needsFullRebuild = false;
        return;
    }

    // Load stored file_sync_state for incremental diff.
    QMap<QString, FileStamp> storedStamps;
    {
        SqliteStmt st(db, "SELECT rel_path, mtime_ms, size_bytes, content_sha256 FROM file_sync_state;");
        while (st.step()) {
            FileStamp fs;
            fs.mtimeMs = st.i64(1);
            fs.size = st.i64(2);
            fs.sha256 = QByteArray::fromHex(st.text(3).toLatin1());
            storedStamps[st.text(0)] = fs;
        }
    }

    QSet<QString> dbDocIds;
    {
        SqliteStmt st(db, "SELECT doc_id FROM documents;");
        while (st.step()) dbDocIds.insert(st.text(0));
    }

    QSet<QString> liveDocIds(orderList.begin(), orderList.end());
    QSet<QString> removedDocIds = dbDocIds;
    removedDocIds.subtract(liveDocIds);

    auto stampMatches = [&](const QString &relPath) {
        if (!diskStamps.contains(relPath) || !storedStamps.contains(relPath)) return false;
        const auto &disk = diskStamps.value(relPath);
        const auto &saved = storedStamps.value(relPath);
        if (disk.mtimeMs == saved.mtimeMs && disk.size == saved.size) return true;
        return !disk.sha256.isEmpty() && disk.sha256 == saved.sha256;
    };

    QSet<QString> dirtyDocIds;
    for (const auto &docId : orderList) {
        auto *ds = lib.docSlice(docId);
        if (!ds) continue;
        const auto metaKey = ".chenxi/docs/" + docId + ".json";
        if (!dbDocIds.contains(docId) || !stampMatches(ds->doc.key) || !stampMatches(metaKey)) {
            dirtyDocIds.insert(docId);
        }
    }

    const bool manifestChanged = !stampMatches(".chenxi/manifest.json");
    if (!dirtyDocIds.isEmpty() || !removedDocIds.isEmpty()) {
        syncDocs(lib, dirtyDocIds, removedDocIds, diskStamps);
    }
    if (manifestChanged) {
        const qint64 nowMs = QDateTime::currentMSecsSinceEpoch();
        SqliteTxn txn(db);
        SqliteStmt updOrd(db, "UPDATE documents SET sort_order = ? WHERE doc_id = ?;");
        for (int i = 0; i < orderList.size(); ++i) {
            updOrd.reset();
            updOrd.clearBindings();
            updOrd.bind(1, i);
            updOrd.bind(2, orderList[i]);
            updOrd.stepDone();
        }
        if (diskStamps.contains(".chenxi/manifest.json")) {
            upsertFileStamp(".chenxi/manifest.json", QStringLiteral("manifest"), QString(),
                            diskStamps.value(".chenxi/manifest.json"), nowMs);
        }
        txn.commit();
    }
}

void CacheIndex::syncDocs(const Library &lib, const QSet<QString> &dirtyDocIds,
                          const QSet<QString> &removedDocIds, const QMap<QString, FileStamp> &diskStamps) {
    if (!db.isOpen()) return;
    const qint64 nowMs = QDateTime::currentMSecsSinceEpoch();
    const auto orderList = lib.order();
    QMap<QString, int> orderMap;
    for (int i = 0; i < orderList.size(); ++i) orderMap[orderList[i]] = i;

    const bool fullScan = (dirtyDocIds.size() >= orderList.size() && !orderList.isEmpty());
    QSet<QString> touchedTerms;
    QSet<QString> affectedSids;
    QSet<QString> affectedLinkTerms;

    SqliteTxn txn(db);

    // For incremental updates, collect old outbound link targets and doc segment IDs BEFORE deletion.
    if (!fullScan) {
        auto collectDocTargets = [&](const QString &docId) {
            SqliteStmt qOut(db, "SELECT dst_segment_id, dst_term_lower FROM fragment_links WHERE src_doc_id = ?;");
            qOut.bind(1, docId);
            while (qOut.step()) {
                const QString dstSid = qOut.text(0);
                const QString dstTerm = qOut.text(1);
                if (!dstSid.isEmpty()) affectedSids.insert(dstSid);
                if (!dstTerm.isEmpty()) affectedLinkTerms.insert(dstTerm);
            }
            SqliteStmt qSegs(db, "SELECT segment_id FROM fragments WHERE doc_id = ?;");
            qSegs.bind(1, docId);
            while (qSegs.step()) affectedSids.insert(qSegs.text(0));
        };
        for (const auto &docId : removedDocIds) collectDocTargets(docId);
        for (const auto &docId : dirtyDocIds) collectDocTargets(docId);
    }

    for (const auto &docId : removedDocIds) {
        SqliteStmt qt(db, R"SQL(
            SELECT t.term_lower FROM fragment_terms t
            JOIN fragments f ON f.segment_id = t.segment_id
            WHERE f.doc_id = ? AND t.term_kind IN ('title', 'alias');
        )SQL");
        qt.bind(1, docId);
        while (qt.step()) touchedTerms.insert(qt.text(0));

        SqliteStmt d1(db, "DELETE FROM fragments_fts WHERE doc_id = ?;");
        d1.bind(1, docId);
        d1.stepDone();
        SqliteStmt d2(db, "DELETE FROM fragment_links WHERE src_doc_id = ?;");
        d2.bind(1, docId);
        d2.stepDone();
        SqliteStmt d3(db, "DELETE FROM file_sync_state WHERE doc_id = ?;");
        d3.bind(1, docId);
        d3.stepDone();
        SqliteStmt d4(db, "DELETE FROM documents WHERE doc_id = ?;");
        d4.bind(1, docId);
        d4.stepDone();
    }

    for (const auto &docId : dirtyDocIds) {
        if (!lib.hasDoc(docId)) continue;
        indexDocLocked(lib, docId, orderMap.value(docId, 0), diskStamps, nowMs, touchedTerms);
    }

    if (!fullScan) {
        for (const auto &docId : dirtyDocIds) {
            if (!lib.hasDoc(docId)) continue;
            SqliteStmt qOut(db, "SELECT dst_segment_id, dst_term_lower FROM fragment_links WHERE src_doc_id = ?;");
            qOut.bind(1, docId);
            while (qOut.step()) {
                const QString dstSid = qOut.text(0);
                const QString dstTerm = qOut.text(1);
                if (!dstSid.isEmpty()) affectedSids.insert(dstSid);
                if (!dstTerm.isEmpty()) affectedLinkTerms.insert(dstTerm);
            }
            SqliteStmt qSegs(db, "SELECT segment_id FROM fragments WHERE doc_id = ?;");
            qSegs.bind(1, docId);
            while (qSegs.step()) affectedSids.insert(qSegs.text(0));
        }
        if (!affectedLinkTerms.isEmpty()) {
            SqliteStmt qTermSids(db, "SELECT segment_id FROM fragment_terms WHERE term_lower = ? AND term_kind IN ('title', 'alias');");
            for (const auto &term : affectedLinkTerms) {
                qTermSids.reset();
                qTermSids.clearBindings();
                qTermSids.bind(1, term);
                while (qTermSids.step()) affectedSids.insert(qTermSids.text(0));
            }
        }
    }

    // Keep document sort_order aligned after doc creation/deletion.
    if (!removedDocIds.isEmpty() || !dirtyDocIds.isEmpty()) {
        SqliteStmt updOrd(db, "UPDATE documents SET sort_order = ? WHERE doc_id = ?;");
        for (int i = 0; i < orderList.size(); ++i) {
            updOrd.reset();
            updOrd.clearBindings();
            updOrd.bind(1, i);
            updOrd.bind(2, orderList[i]);
            updOrd.stepDone();
        }
    }

    resolveWikilinksAndUsage(touchedTerms, fullScan, affectedSids);
    if (fullScan) {
        SqliteStmt rm(db, "INSERT OR REPLACE INTO schema_meta(key, value) VALUES('last_full_rebuild_at', ?);");
        rm.bind(1, QString::number(nowMs));
        rm.stepDone();
    }
    txn.commit();
    lastSyncDocs = dirtyDocIds.size();
}

void CacheIndex::updateFileStamps(const QMap<QString, FileStamp> &stamps) {
    if (!db.isOpen() || stamps.isEmpty()) return;
    const qint64 nowMs = QDateTime::currentMSecsSinceEpoch();
    SqliteTxn txn(db);
    for (auto it = stamps.constBegin(); it != stamps.constEnd(); ++it) {
        const auto &key = it.key();
        QString kind, docId;
        if (key == ".chenxi/manifest.json") { kind = QStringLiteral("manifest"); }
        else if (key == ".chenxi/study.json") { kind = QStringLiteral("study"); }
        else if (key.startsWith(".chenxi/docs/") && key.endsWith(".json")) {
            kind = QStringLiteral("doc_meta");
            docId = QFileInfo(key).completeBaseName();
        } else if (key.endsWith(".md", Qt::CaseInsensitive)) {
            kind = QStringLiteral("md");
            docId = QFileInfo(key).completeBaseName();
        } else {
            continue;
        }
        upsertFileStamp(key, kind, docId, it.value(), nowMs);
    }
    txn.commit();
}

void CacheIndex::rebuild(const Library &lib, const QMap<QString, FileStamp> &diskStamps) {
    close();
    removeDbFiles();
    open(vaultRoot);
    QSet<QString> allDocs;
    for (const auto &id : lib.order()) allDocs.insert(id);
    syncDocs(lib, allDocs, {}, diskStamps);
    if (diskStamps.contains(".chenxi/manifest.json")) {
        SqliteTxn txn(db);
        upsertFileStamp(".chenxi/manifest.json", QStringLiteral("manifest"), QString(),
                        diskStamps.value(".chenxi/manifest.json"), QDateTime::currentMSecsSinceEpoch());
        txn.commit();
    }
    needsFullRebuild = false;
}

QVariantList CacheIndex::search(const QString &query, int maxResults) const {
    if (!db.isOpen()) return {};
    static const QRegularExpression pattern(R"(#?\[\[[^\]]+\]\]|\S+)");
    QStringList tokens;
    auto m = pattern.globalMatch(query.toLower());
    while (m.hasNext()) tokens << m.next().captured();
    if (tokens.isEmpty()) return {};

    bool first = true;
    QSet<QString> matchedSids;
    for (auto token : tokens) {
        QSet<QString> hits;
        if (token.startsWith('#') || token.startsWith("[[")) {
            if (token.startsWith('#')) token.remove(0, 1);
            if (token.startsWith("[[") && token.endsWith("]]")) token = token.mid(2, token.size() - 4);
            token = token.trimmed().toLower();
            SqliteStmt st(const_cast<SqliteDb &>(db), R"SQL(
                SELECT DISTINCT segment_id FROM fragment_terms
                WHERE term_lower = ?
                   OR (term_kind IN ('tag', 'concept_doc') AND term_lower LIKE ? || '/%');
            )SQL");
            st.bind(1, token);
            st.bind(2, token);
            while (st.step()) hits.insert(st.text(0));
        } else if (token.size() >= 3) {
            // Trigram FTS5 indexed match (fast for both English and 3+ char CJK substrings).
            SqliteStmt st(const_cast<SqliteDb &>(db),
                          "SELECT segment_id FROM fragments_fts WHERE fragments_fts MATCH ?;");
            st.bind(1, escapeFtsPhrase(token));
            while (st.step()) hits.insert(st.text(0));
        } else {
            // Short 1-2 char fallback (FTS5 trigram requires >=3 chars).
            SqliteStmt st(const_cast<SqliteDb &>(db), R"SQL(
                SELECT f.segment_id FROM fragments f
                JOIN documents d ON d.doc_id = f.doc_id
                WHERE INSTR(lower(f.title || char(10) || f.body || char(10) || d.title || char(10) ||
                                  f.source_label || char(10) || f.aliases_json || char(10) || f.tags_json), ?) > 0;
            )SQL");
            st.bind(1, token);
            while (st.step()) hits.insert(st.text(0));
        }

        if (first) { matchedSids = hits; first = false; }
        else matchedSids.intersect(hits);
        if (matchedSids.isEmpty()) return {};
    }

    QVariantList out;
    if (matchedSids.size() <= 400) {
        QStringList placeholders;
        placeholders.reserve(matchedSids.size());
        for (int i = 0; i < matchedSids.size(); ++i) placeholders << QStringLiteral("?");
        QString sql = QStringLiteral(R"SQL(
            SELECT f.doc_id, d.title, f.owner_pid, f.segment_id, f.title, substr(f.body, 1, 120)
            FROM fragments f
            JOIN documents d ON d.doc_id = f.doc_id
            WHERE f.segment_id IN (%1)
            ORDER BY d.sort_order, f.rowid
        )SQL").arg(placeholders.join(QLatin1Char(',')));
        if (maxResults > 0) sql += QStringLiteral(" LIMIT %1").arg(maxResults);
        sql += QLatin1Char(';');
        SqliteStmt fetch(const_cast<SqliteDb &>(db), sql.toUtf8().constData());
        int bi = 1;
        for (const auto &sid : matchedSids) fetch.bind(bi++, sid);
        while (fetch.step()) {
            out.append(QVariantMap{
                {"doc", fetch.text(0)},
                {"owner", fetch.text(1)},
                {"id", fetch.text(2)},
                {"sid", fetch.text(3)},
                {"title", fetch.text(4)},
                {"body", fetch.text(5)}
            });
        }
        return out;
    }

    SqliteStmt fetch(const_cast<SqliteDb &>(db), R"SQL(
        SELECT f.doc_id, d.title, f.owner_pid, f.segment_id, f.title, substr(f.body, 1, 120)
        FROM fragments f
        JOIN documents d ON d.doc_id = f.doc_id
        ORDER BY d.sort_order, f.rowid;
    )SQL");
    while (fetch.step()) {
        const auto sid = fetch.text(3);
        if (!matchedSids.contains(sid)) continue;
        out.append(QVariantMap{
            {"doc", fetch.text(0)},
            {"owner", fetch.text(1)},
            {"id", fetch.text(2)},
            {"sid", sid},
            {"title", fetch.text(4)},
            {"body", fetch.text(5)}
        });
        if (maxResults > 0 && out.size() >= maxResults) break;
    }
    return out;
}

QVariantList CacheIndex::allFragmentLightTerms() const {
    if (!db.isOpen()) return {};
    QVariantList list;
    SqliteStmt st(const_cast<SqliteDb &>(db), R"SQL(
        SELECT f.owner_pid, f.segment_id, f.title, f.aliases_json, substr(f.body, 1, 200)
        FROM fragments f;
    )SQL");
    while (st.step()) {
        const QString aliasesJson = st.text(3);
        QVariantList aliases;
        if (!aliasesJson.isEmpty() && aliasesJson != "[]") {
            aliases = QJsonDocument::fromJson(aliasesJson.toUtf8()).array().toVariantList();
        }
        list.append(QVariantMap{
            {"id", st.text(0)},
            {"sid", st.text(1)},
            {"title", st.text(2)},
            {"aliases", aliases},
            {"body", st.text(4)}
        });
    }
    return list;
}

QVariantList CacheIndex::allFragments() const {
    if (!db.isOpen()) return {};
    QVariantList list;
    SqliteStmt st(const_cast<SqliteDb &>(db), R"SQL(
        SELECT f.owner_pid, f.segment_id, f.doc_id, d.title, f.title, f.body_preview,
               f.preview_lines_json, f.aliases_json, f.lines_json, f.kind,
               f.usage_count, d.workspace_id, f.tags_json, f.empty_body, f.compare_targets_json
        FROM fragments f
        JOIN documents d ON d.doc_id = f.doc_id
        ORDER BY d.sort_order, f.rowid;
    )SQL");
    while (st.step()) {
        auto parseArr = [](const QString &json) {
            return QJsonDocument::fromJson(json.toUtf8()).array().toVariantList();
        };
        list.append(QVariantMap{
            {"id", st.text(0)},
            {"sid", st.text(1)},
            {"docId", st.text(2)},
            {"docTitle", st.text(3)},
            {"title", st.text(4)},
            {"body", st.text(5)},
            {"previewLines", parseArr(st.text(6))},
            {"aliases", parseArr(st.text(7))},
            {"lines", parseArr(st.text(8))},
            {"kind", st.text(9)},
            {"usage", st.i32(10)},
            {"workspaceId", st.text(11)},
            {"tags", parseArr(st.text(12))},
            {"emptyBody", st.i32(13) != 0},
            {"compareTargets", parseArr(st.text(14))}
        });
    }
    return list;
}

QVariantList CacheIndex::fragmentsByDateRange(const QString &fromDate, const QString &toDate) const {
    if (!db.isOpen()) return {};
    QDate start = QDate::fromString(fromDate.trimmed(), QStringLiteral("yyyy-MM-dd"));
    QDate end = QDate::fromString(toDate.trimmed(), QStringLiteral("yyyy-MM-dd"));
    const QDate today = QDate::currentDate();
    if (!start.isValid() && !end.isValid()) { start = today; end = today; }
    else if (!start.isValid()) start = end;
    else if (!end.isValid()) end = start;
    if (start > end) std::swap(start, end);

    const QString broadFrom = start.addDays(-1).toString(QStringLiteral("yyyy-MM-dd"));
    const QString broadTo = end.addDays(1).toString(QStringLiteral("yyyy-MM-dd"));

    auto parseArr = [](const QString &raw) -> QVariantList {
        if (raw.isEmpty() || raw == "[]") return {};
        return QJsonDocument::fromJson(raw.toUtf8()).array().toVariantList();
    };

    struct Entry {
        qint64 sortMs = 0;
        QVariantMap map;
    };
    std::vector<Entry> entries;

    SqliteStmt st(const_cast<SqliteDb &>(db), R"SQL(
        SELECT f.segment_id, f.owner_pid, f.doc_id, d.title,
               f.title, f.body, f.kind, f.tags_json, f.content_hash,
               f.created_at, f.updated_at
        FROM fragments f
        JOIN documents d ON d.doc_id = f.doc_id
        WHERE (substr(f.created_at, 1, 10) BETWEEN ? AND ?)
           OR (substr(f.updated_at, 1, 10) BETWEEN ? AND ?);
    )SQL");
    st.bind(1, broadFrom);
    st.bind(2, broadTo);
    st.bind(3, broadFrom);
    st.bind(4, broadTo);

    while (st.step()) {
        const QString createdRaw = st.text(9);
        const QString updatedRaw = st.text(10).isEmpty() ? createdRaw : st.text(10);
        const QDateTime createdLocal = QDateTime::fromString(createdRaw, Qt::ISODate).toLocalTime();
        const QDateTime updatedLocal = QDateTime::fromString(updatedRaw, Qt::ISODate).toLocalTime();

        const bool hasCreated = createdLocal.isValid();
        const bool hasUpdated = updatedLocal.isValid();
        const QDate cDate = hasCreated ? createdLocal.date() : QDate();
        const QDate uDate = hasUpdated ? updatedLocal.date() : cDate;

        const bool isCreated = hasCreated && cDate >= start && cDate <= end;
        const bool isUpdated = hasUpdated && uDate >= start && uDate <= end;
        if (!isCreated && !isUpdated) continue;

        const QDateTime latest = (hasUpdated && (!hasCreated || updatedLocal >= createdLocal)) ? updatedLocal : createdLocal;
        const QString body = st.text(5);
        entries.push_back({
            latest.isValid() ? latest.toMSecsSinceEpoch() : 0,
            QVariantMap{
                {"sid", st.text(0)},
                {"id", st.text(1)},
                {"partId", st.text(1)},
                {"docId", st.text(2)},
                {"docTitle", st.text(3)},
                {"title", st.text(4)},
                {"body", body},
                {"snippet", ai::cleanSnippet(body, 180)},
                {"kind", st.text(6)},
                {"tags", parseArr(st.text(7))},
                {"contentHash", st.text(8)},
                {"createdAt", createdRaw},
                {"updatedAt", updatedRaw},
                {"createdDate", hasCreated ? cDate.toString(QStringLiteral("yyyy-MM-dd")) : QString()},
                {"updatedDate", hasUpdated ? uDate.toString(QStringLiteral("yyyy-MM-dd")) : QString()},
                {"isCreatedInRange", isCreated},
                {"isUpdatedInRange", isUpdated},
                {"timeText", latest.isValid() ? latest.toString(QStringLiteral("HH:mm")) : QString()}
            }
        });
    }

    std::sort(entries.begin(), entries.end(), [](const Entry &a, const Entry &b) {
        return a.sortMs > b.sortMs;
    });
    QVariantList out;
    out.reserve(static_cast<int>(entries.size()));
    for (auto &e : entries) out.append(std::move(e.map));
    return out;
}

QVariantList CacheIndex::backlinks(const QString &pid) const {
    if (!db.isOpen() || pid.isEmpty()) return {};
    QString targetSid;
    QString targetTitle;
    {
        SqliteStmt find(const_cast<SqliteDb &>(db), R"SQL(
            SELECT p.segment_id, COALESCE(f.title, '')
            FROM placements p
            LEFT JOIN fragments f ON f.segment_id = p.segment_id
            WHERE p.pid = ?;
        )SQL");
        find.bind(1, pid);
        if (!find.step()) return {};
        targetSid = find.text(0);
        targetTitle = find.text(1);
    }
    if (targetSid.isEmpty()) return {};

    QVariantList out;
    QSet<QString> seen;
    SqliteStmt st(const_cast<SqliteDb &>(db), R"SQL(
        SELECT l.src_doc_id, d.title, l.src_pid,
               COALESCE(f.title, ?), COALESCE(f.kind, 'text'),
               l.link_type, l.line_no, l.where_hit, l.snippet
        FROM fragment_links l
        JOIN documents d ON d.doc_id = l.src_doc_id
        LEFT JOIN fragments f ON f.segment_id = l.src_segment_id
        WHERE (
            l.dst_segment_id = ?
            OR (
                l.link_type = 'wikilink'
                AND l.dst_term_lower IN (
                    SELECT t.term_lower FROM fragment_terms t
                    WHERE t.segment_id = ? AND t.term_kind IN ('title', 'alias')
                )
            )
        )
          AND l.src_pid != ?
          AND (l.link_type = 'reference' OR l.src_segment_id != ?)
        ORDER BY d.sort_order,
                 CASE l.link_type WHEN 'reference' THEN 0 WHEN 'wikilink' THEN 1 ELSE 2 END,
                 l.id;
    )SQL");
    st.bind(1, targetTitle);
    st.bind(2, targetSid);
    st.bind(3, targetSid);
    st.bind(4, pid);
    st.bind(5, targetSid);
    while (st.step()) {
        const auto docId = st.text(0);
        const auto srcPid = st.text(2);
        const auto key = docId + "/" + srcPid;
        if (seen.contains(key)) continue;
        seen.insert(key);
        const auto linkType = st.text(5);
        const auto kind = st.text(4);
        const bool isRef = (linkType == "reference");
        const bool isCompare = !isRef && (kind == "compare" || linkType == "compare");
        out.append(QVariantMap{
            {"docId", docId},
            {"docTitle", st.text(1)},
            {"id", srcPid},
            {"title", isRef ? targetTitle : st.text(3)},
            {"kind", isRef ? QStringLiteral("reference") : kind},
            {"line", st.i32(6)},
            {"where", st.text(7)},
            {"snippet", st.text(8)},
            {"compare", isCompare}
        });
    }
    return out;
}

QString CacheIndex::contentHashOf(const QString &segmentId) const {
    if (!db.isOpen() || segmentId.isEmpty()) return {};
    SqliteStmt st(const_cast<SqliteDb &>(db), "SELECT content_hash FROM fragments WHERE segment_id = ?;");
    st.bind(1, segmentId);
    return st.step() ? st.text(0) : QString{};
}

QVariantMap CacheIndex::stats() const {
    QVariantMap out;
    out["dbPath"] = dbFile;
    out["dbBytes"] = QFileInfo(dbFile).size();
    out["lastSyncDocCount"] = lastSyncDocs;
    if (!db.isOpen()) return out;
    auto countOf = [&](const char *sql) {
        SqliteStmt st(const_cast<SqliteDb &>(db), sql);
        return st.step() ? st.i32(0) : 0;
    };
    out["docCount"] = countOf("SELECT COUNT(*) FROM documents;");
    out["fragmentCount"] = countOf("SELECT COUNT(*) FROM fragments;");
    out["placementCount"] = countOf("SELECT COUNT(*) FROM placements;");
    out["linkCount"] = countOf("SELECT COUNT(*) FROM fragment_links;");
    out["termCount"] = countOf("SELECT COUNT(*) FROM fragment_terms;");
    SqliteStmt rm(const_cast<SqliteDb &>(db), "SELECT value FROM schema_meta WHERE key = 'last_full_rebuild_at';");
    out["lastRebuildAt"] = rm.step() ? rm.text(0) : QString{};
    return out;
}

}
