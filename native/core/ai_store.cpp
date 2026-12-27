#include "ai_store.h"
#include "cache_index.h"
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QDateTime>
#include <QDir>
#include <QFileInfo>
#include <algorithm>
#include <cmath>
#include <cstring>
#include <vector>

namespace folio {

QVariantMap AiArtifact::toVariantMap() const {
    return {
        {"artifactId", artifactId},
        {"segmentId", segmentId},
        {"taskType", taskType},
        {"contentHash", contentHash},
        {"modelId", modelId},
        {"promptVersion", promptVersion},
        {"resultJson", resultJson},
        {"tokenUsageJson", tokenUsageJson},
        {"createdAt", createdAt},
        {"updatedAt", updatedAt}
    };
}

QVariantMap AiJob::toVariantMap() const {
    return {
        {"jobId", jobId},
        {"targetId", targetId},
        {"jobType", jobType},
        {"contentHash", contentHash},
        {"priority", priority},
        {"payloadJson", payloadJson},
        {"status", status},
        {"retryCount", retryCount},
        {"maxRetries", maxRetries},
        {"nextRetryAt", nextRetryAt},
        {"errorMsg", errorMsg},
        {"createdAt", createdAt},
        {"updatedAt", updatedAt}
    };
}

QVariantMap AiProposal::toVariantMap() const {
    QVariantMap m{
        {"proposalId", proposalId},
        {"segmentId", segmentId},
        {"docId", docId},
        {"jobId", jobId},
        {"proposalType", proposalType},
        {"baseContentHash", baseContentHash},
        {"rationale", rationale},
        {"status", status},
        {"createdAt", createdAt},
        {"updatedAt", updatedAt}
    };
    if (proposedTitle.has_value()) m["proposedTitle"] = *proposedTitle;
    if (proposedPatch.has_value()) m["proposedPatch"] = *proposedPatch;
    if (proposedBody.has_value()) m["proposedBody"] = *proposedBody;
    if (reviewedAt.has_value()) m["reviewedAt"] = *reviewedAt;
    return m;
}

qint64 AiStore::nowEpochMs() {
    return QDateTime::currentMSecsSinceEpoch();
}

static double computeL2Norm(const QByteArray &blob, int dims) {
    double sumSq = 0.0;
    const char *ptr = blob.constData();
    for (int i = 0; i < dims; ++i) {
        float v = 0.0f;
        std::memcpy(&v, ptr + static_cast<size_t>(i) * sizeof(float), sizeof(float));
        sumSq += static_cast<double>(v) * static_cast<double>(v);
    }
    return std::sqrt(sumSq);
}

void AiStore::open(const QString &vaultRootPath) {
    close();
    vaultRoot = vaultRootPath;
    const QString localDir = QDir(vaultRoot).filePath(".chenxi/local");
    require(QDir().mkpath(localDir), "无法创建本地 AI 存储目录");
    dbFile = QDir(localDir).filePath("ai.db");
    db.open(dbFile, true);
    db.exec("PRAGMA foreign_keys = ON;");
    ensureSchema();
    recoverInterruptedJobs();
}

void AiStore::close() noexcept {
    db.close();
}

void AiStore::ensureSchema() {
    SqliteTxn txn(db);
    db.exec(R"SQL(
        CREATE TABLE IF NOT EXISTS ai_schema_meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS ai_artifacts (
            artifact_id TEXT PRIMARY KEY,
            segment_id TEXT NOT NULL,
            task_type TEXT NOT NULL,
            content_hash TEXT NOT NULL,
            model_id TEXT NOT NULL DEFAULT '',
            prompt_version TEXT NOT NULL DEFAULT 'v1',
            result_json TEXT NOT NULL,
            token_usage_json TEXT NOT NULL DEFAULT '{}',
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            UNIQUE(segment_id, task_type, content_hash, model_id, prompt_version)
        );
        CREATE INDEX IF NOT EXISTS idx_ai_artifacts_lookup
            ON ai_artifacts(segment_id, task_type, content_hash);

        CREATE TABLE IF NOT EXISTS ai_embeddings (
            segment_id TEXT NOT NULL,
            model_id TEXT NOT NULL,
            dims INTEGER NOT NULL CHECK(dims > 0),
            content_hash TEXT NOT NULL,
            vector_blob BLOB NOT NULL,
            l2_norm REAL NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (segment_id, model_id)
        );
        CREATE INDEX IF NOT EXISTS idx_ai_embeddings_model_hash
            ON ai_embeddings(model_id, content_hash);

        CREATE TABLE IF NOT EXISTS ai_jobs (
            job_id TEXT PRIMARY KEY,
            target_id TEXT NOT NULL,
            job_type TEXT NOT NULL,
            content_hash TEXT NOT NULL DEFAULT '',
            priority INTEGER NOT NULL DEFAULT 100,
            payload_json TEXT NOT NULL DEFAULT '{}',
            status TEXT NOT NULL CHECK(status IN ('pending','running','done','failed','cancelled')),
            retry_count INTEGER NOT NULL DEFAULT 0,
            max_retries INTEGER NOT NULL DEFAULT 3,
            next_retry_at INTEGER NOT NULL DEFAULT 0,
            error_msg TEXT NOT NULL DEFAULT '',
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_ai_jobs_queue
            ON ai_jobs(status, priority, next_retry_at, created_at);
        CREATE INDEX IF NOT EXISTS idx_ai_jobs_target
            ON ai_jobs(target_id, job_type, status);

        CREATE TABLE IF NOT EXISTS ai_proposals (
            proposal_id TEXT PRIMARY KEY,
            segment_id TEXT NOT NULL,
            doc_id TEXT NOT NULL DEFAULT '',
            job_id TEXT REFERENCES ai_jobs(job_id) ON DELETE SET NULL,
            proposal_type TEXT NOT NULL,
            base_content_hash TEXT NOT NULL,
            proposed_title TEXT,
            proposed_patch TEXT,
            proposed_body TEXT,
            rationale TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL CHECK(status IN ('pending','accepted','rejected','stale')),
            reviewed_at INTEGER,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_ai_proposals_seg_status
            ON ai_proposals(segment_id, status);
        CREATE INDEX IF NOT EXISTS idx_ai_proposals_status
            ON ai_proposals(status, created_at DESC);
    )SQL");
    SqliteStmt meta(db, "INSERT OR IGNORE INTO ai_schema_meta(key, value) VALUES('schema_version', '1');");
    meta.stepDone();
    txn.commit();
}

QVariantMap AiStore::stats() const {
    if (!db.isOpen()) return {{"open", false}};
    auto countSql = [&](const char *sql) -> int {
        SqliteStmt st(const_cast<SqliteDb &>(db), sql);
        return st.step() ? st.i32(0) : 0;
    };
    const QFileInfo fi(dbFile);
    return {
        {"open", true},
        {"dbPath", dbFile},
        {"dbBytes", fi.exists() ? fi.size() : 0},
        {"artifactCount", countSql("SELECT COUNT(*) FROM ai_artifacts")},
        {"embeddingCount", countSql("SELECT COUNT(*) FROM ai_embeddings")},
        {"jobCount", countSql("SELECT COUNT(*) FROM ai_jobs")},
        {"pendingJobCount", countSql("SELECT COUNT(*) FROM ai_jobs WHERE status='pending'")},
        {"runningJobCount", countSql("SELECT COUNT(*) FROM ai_jobs WHERE status='running'")},
        {"proposalCount", countSql("SELECT COUNT(*) FROM ai_proposals")},
        {"pendingProposalCount", countSql("SELECT COUNT(*) FROM ai_proposals WHERE status='pending'")},
        {"staleProposalCount", countSql("SELECT COUNT(*) FROM ai_proposals WHERE status='stale'")}
    };
}

AiArtifact AiStore::readArtifactRow(SqliteStmt &st) {
    AiArtifact a;
    a.artifactId = st.text(0);
    a.segmentId = st.text(1);
    a.taskType = st.text(2);
    a.contentHash = st.text(3);
    a.modelId = st.text(4);
    a.promptVersion = st.text(5);
    a.resultJson = st.text(6);
    a.tokenUsageJson = st.text(7);
    a.createdAt = st.i64(8);
    a.updatedAt = st.i64(9);
    return a;
}

AiJob AiStore::readJobRow(SqliteStmt &st) {
    AiJob j;
    j.jobId = st.text(0);
    j.targetId = st.text(1);
    j.jobType = st.text(2);
    j.contentHash = st.text(3);
    j.priority = st.i32(4);
    j.payloadJson = st.text(5);
    j.status = st.text(6);
    j.retryCount = st.i32(7);
    j.maxRetries = st.i32(8);
    j.nextRetryAt = st.i64(9);
    j.errorMsg = st.text(10);
    j.createdAt = st.i64(11);
    j.updatedAt = st.i64(12);
    return j;
}

AiProposal AiStore::readProposalRow(SqliteStmt &st) {
    AiProposal p;
    p.proposalId = st.text(0);
    p.segmentId = st.text(1);
    p.docId = st.text(2);
    p.jobId = st.isNull(3) ? QString() : st.text(3);
    p.proposalType = st.text(4);
    p.baseContentHash = st.text(5);
    if (!st.isNull(6)) p.proposedTitle = st.text(6);
    if (!st.isNull(7)) p.proposedPatch = st.text(7);
    if (!st.isNull(8)) p.proposedBody = st.text(8);
    p.rationale = st.text(9);
    p.status = st.text(10);
    if (!st.isNull(11)) p.reviewedAt = st.i64(11);
    p.createdAt = st.i64(12);
    p.updatedAt = st.i64(13);
    return p;
}

// --- Artifacts ---
std::optional<AiArtifact> AiStore::findArtifact(const QString &segmentId,
                                                const QString &taskType,
                                                const QString &contentHash,
                                                const QString &modelId,
                                                const QString &promptVersion) const {
    if (!db.isOpen() || segmentId.isEmpty() || taskType.isEmpty() || contentHash.isEmpty())
        return std::nullopt;
    const QString pv = promptVersion.isEmpty() ? QStringLiteral("v1") : promptVersion;
    if (modelId.isEmpty()) {
        SqliteStmt st(const_cast<SqliteDb &>(db),
            "SELECT artifact_id, segment_id, task_type, content_hash, model_id, prompt_version,"
            " result_json, token_usage_json, created_at, updated_at"
            " FROM ai_artifacts"
            " WHERE segment_id=?1 AND task_type=?2 AND content_hash=?3 AND prompt_version=?4"
            " ORDER BY updated_at DESC LIMIT 1;");
        st.bind(1, segmentId);
        st.bind(2, taskType);
        st.bind(3, contentHash);
        st.bind(4, pv);
        if (!st.step()) return std::nullopt;
        return readArtifactRow(st);
    }
    SqliteStmt st(const_cast<SqliteDb &>(db),
        "SELECT artifact_id, segment_id, task_type, content_hash, model_id, prompt_version,"
        " result_json, token_usage_json, created_at, updated_at"
        " FROM ai_artifacts"
        " WHERE segment_id=?1 AND task_type=?2 AND content_hash=?3 AND model_id=?4 AND prompt_version=?5"
        " LIMIT 1;");
    st.bind(1, segmentId);
    st.bind(2, taskType);
    st.bind(3, contentHash);
    st.bind(4, modelId);
    st.bind(5, pv);
    if (!st.step()) return std::nullopt;
    return readArtifactRow(st);
}

bool AiStore::hasFreshArtifact(const QString &segmentId,
                               const QString &taskType,
                               const QString &contentHash,
                               const QString &modelId,
                               const QString &promptVersion) const {
    return findArtifact(segmentId, taskType, contentHash, modelId, promptVersion).has_value();
}

QString AiStore::putArtifact(const AiArtifact &artifact) {
    require(db.isOpen(), "ai.db 未打开");
    require(!artifact.segmentId.isEmpty() && !artifact.taskType.isEmpty() && !artifact.contentHash.isEmpty(),
            "AI 产物缺少 segmentId / taskType / contentHash");
    const qint64 ts = artifact.updatedAt > 0 ? artifact.updatedAt : nowEpochMs();
    const qint64 cTs = artifact.createdAt > 0 ? artifact.createdAt : ts;
    const QString id = artifact.artifactId.isEmpty() ? uid("art-") : artifact.artifactId;
    const QString pv = artifact.promptVersion.isEmpty() ? QStringLiteral("v1") : artifact.promptVersion;
    const QString usage = artifact.tokenUsageJson.isEmpty() ? QStringLiteral("{}") : artifact.tokenUsageJson;

    SqliteStmt st(db,
        "INSERT INTO ai_artifacts(artifact_id, segment_id, task_type, content_hash, model_id, prompt_version,"
        " result_json, token_usage_json, created_at, updated_at)"
        " VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)"
        " ON CONFLICT(segment_id, task_type, content_hash, model_id, prompt_version) DO UPDATE SET"
        " result_json=excluded.result_json, token_usage_json=excluded.token_usage_json, updated_at=excluded.updated_at;");
    st.bind(1, id);
    st.bind(2, artifact.segmentId);
    st.bind(3, artifact.taskType);
    st.bind(4, artifact.contentHash);
    st.bind(5, artifact.modelId);
    st.bind(6, pv);
    st.bind(7, artifact.resultJson);
    st.bind(8, usage);
    st.bind(9, cTs);
    st.bind(10, ts);
    st.stepDone();

    auto stored = findArtifact(artifact.segmentId, artifact.taskType, artifact.contentHash, artifact.modelId, pv);
    return stored.has_value() ? stored->artifactId : id;
}

QVariantList AiStore::listArtifacts(const QString &segmentId, const QString &taskType) const {
    QVariantList out;
    if (!db.isOpen()) return out;
    QString sql = "SELECT artifact_id, segment_id, task_type, content_hash, model_id, prompt_version,"
                  " result_json, token_usage_json, created_at, updated_at FROM ai_artifacts WHERE 1=1";
    if (!segmentId.isEmpty()) sql += " AND segment_id=?1";
    if (!taskType.isEmpty()) sql += segmentId.isEmpty() ? " AND task_type=?1" : " AND task_type=?2";
    sql += " ORDER BY updated_at DESC LIMIT 200;";
    SqliteStmt st(const_cast<SqliteDb &>(db), sql.toUtf8().constData());
    int b = 1;
    if (!segmentId.isEmpty()) st.bind(b++, segmentId);
    if (!taskType.isEmpty()) st.bind(b++, taskType);
    while (st.step()) out.append(readArtifactRow(st).toVariantMap());
    return out;
}

// --- Embeddings ---
void AiStore::putEmbedding(const QString &segmentId,
                           const QString &modelId,
                           int dims,
                           const QString &contentHash,
                           const QByteArray &vectorBlob) {
    require(db.isOpen(), "ai.db 未打开");
    require(!segmentId.isEmpty() && !modelId.isEmpty() && dims > 0, "向量参数无效");
    require(vectorBlob.size() == dims * static_cast<int>(sizeof(float)),
            "vector_blob 长度必须等于 dims * 4 (float32)");
    const double norm = computeL2Norm(vectorBlob, dims);
    const qint64 ts = nowEpochMs();
    SqliteStmt st(db,
        "INSERT INTO ai_embeddings(segment_id, model_id, dims, content_hash, vector_blob, l2_norm, updated_at)"
        " VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7)"
        " ON CONFLICT(segment_id, model_id) DO UPDATE SET"
        " dims=excluded.dims, content_hash=excluded.content_hash, vector_blob=excluded.vector_blob,"
        " l2_norm=excluded.l2_norm, updated_at=excluded.updated_at;");
    st.bind(1, segmentId);
    st.bind(2, modelId);
    st.bind(3, dims);
    st.bind(4, contentHash);
    st.bind(5, vectorBlob);
    st.bind(6, norm);
    st.bind(7, ts);
    st.stepDone();
}

std::optional<AiEmbedding> AiStore::getEmbedding(const QString &segmentId, const QString &modelId) const {
    if (!db.isOpen()) return std::nullopt;
    SqliteStmt st(const_cast<SqliteDb &>(db),
        "SELECT segment_id, model_id, dims, content_hash, vector_blob, l2_norm, updated_at"
        " FROM ai_embeddings WHERE segment_id=?1 AND model_id=?2 LIMIT 1;");
    st.bind(1, segmentId);
    st.bind(2, modelId);
    if (!st.step()) return std::nullopt;
    AiEmbedding e;
    e.segmentId = st.text(0);
    e.modelId = st.text(1);
    e.dims = st.i32(2);
    e.contentHash = st.text(3);
    e.vectorBlob = st.blob(4);
    e.l2Norm = st.f64(5);
    e.updatedAt = st.i64(6);
    return e;
}

QVector<AiEmbedding> AiStore::allEmbeddings(const QString &modelId) const {
    QVector<AiEmbedding> out;
    if (!db.isOpen() || modelId.isEmpty()) return out;
    SqliteStmt st(const_cast<SqliteDb &>(db),
        "SELECT segment_id, model_id, dims, content_hash, vector_blob, l2_norm, updated_at"
        " FROM ai_embeddings WHERE model_id=?1;");
    st.bind(1, modelId);
    while (st.step()) {
        AiEmbedding e;
        e.segmentId = st.text(0);
        e.modelId = st.text(1);
        e.dims = st.i32(2);
        e.contentHash = st.text(3);
        e.vectorBlob = st.blob(4);
        e.l2Norm = st.f64(5);
        e.updatedAt = st.i64(6);
        if (e.dims > 0 && e.vectorBlob.size() == e.dims * static_cast<int>(sizeof(float))) {
            out.append(std::move(e));
        }
    }
    return out;
}

QStringList AiStore::staleEmbeddingSegments(const QString &modelId,
                                            const QMap<QString, QString> &currentSegmentHashes) const {
    if (!db.isOpen()) return currentSegmentHashes.keys();
    QMap<QString, QString> stored;
    SqliteStmt st(const_cast<SqliteDb &>(db),
        "SELECT segment_id, content_hash FROM ai_embeddings WHERE model_id=?1;");
    st.bind(1, modelId);
    while (st.step()) stored[st.text(0)] = st.text(1);
    QStringList stale;
    for (auto it = currentSegmentHashes.cbegin(); it != currentSegmentHashes.cend(); ++it) {
        if (!stored.contains(it.key()) || stored.value(it.key()) != it.value()) {
            stale << it.key();
        }
    }
    return stale;
}

QVariantList AiStore::searchCosine(const QString &modelId,
                                   const QByteArray &queryVectorBlob,
                                   int topK) const {
    QVariantList out;
    if (!db.isOpen() || topK <= 0 || queryVectorBlob.isEmpty() || (queryVectorBlob.size() % 4) != 0)
        return out;
    const int qDims = queryVectorBlob.size() / 4;
    const double qNorm = computeL2Norm(queryVectorBlob, qDims);
    if (qNorm <= 1e-12) return out;

    std::vector<float> qVec(static_cast<size_t>(qDims));
    std::memcpy(qVec.data(), queryVectorBlob.constData(), static_cast<size_t>(queryVectorBlob.size()));

    struct Scored { QString segId; QString hash; double score; };
    std::vector<Scored> hits;

    SqliteStmt st(const_cast<SqliteDb &>(db),
        "SELECT segment_id, content_hash, dims, vector_blob, l2_norm FROM ai_embeddings WHERE model_id=?1;");
    st.bind(1, modelId);
    while (st.step()) {
        const int dims = st.i32(2);
        const QByteArray blob = st.blob(3);
        const double norm = st.f64(4);
        if (dims != qDims || blob.size() != dims * 4 || norm <= 1e-12) continue;
        double dot = 0.0;
        const char *ptr = blob.constData();
        for (int i = 0; i < dims; ++i) {
            float v = 0.0f;
            std::memcpy(&v, ptr + static_cast<size_t>(i) * sizeof(float), sizeof(float));
            dot += static_cast<double>(v) * static_cast<double>(qVec[static_cast<size_t>(i)]);
        }
        const double cos = dot / (norm * qNorm);
        hits.push_back({st.text(0), st.text(1), cos});
    }
    std::sort(hits.begin(), hits.end(), [](const Scored &a, const Scored &b) { return a.score > b.score; });
    const size_t limit = std::min(hits.size(), static_cast<size_t>(topK));
    for (size_t i = 0; i < limit; ++i) {
        out.append(QVariantMap{
            {"segmentId", hits[i].segId},
            {"contentHash", hits[i].hash},
            {"score", hits[i].score}
        });
    }
    return out;
}

// --- Persistent Async Job Queue ---
AiEnqueueResult AiStore::enqueueJob(const QString &targetId,
                                    const QString &jobType,
                                    const QString &contentHash,
                                    const QString &payloadJson,
                                    int priority,
                                    int maxRetries,
                                    bool skipIfFreshArtifact,
                                    const QString &modelId,
                                    const QString &promptVersion,
                                    qint64 nowMs) {
    require(db.isOpen(), "ai.db 未打开");
    require(!targetId.isEmpty() && !jobType.isEmpty(), "AI 任务缺少 targetId 或 jobType");

    if (skipIfFreshArtifact && !contentHash.isEmpty() &&
        hasFreshArtifact(targetId, jobType, contentHash, modelId, promptVersion)) {
        return {{}, true, false};
    }

    SqliteTxn txn(db);
    {
        SqliteStmt dup(db,
            "SELECT job_id FROM ai_jobs"
            " WHERE target_id=?1 AND job_type=?2 AND content_hash=?3 AND status IN ('pending','running')"
            " LIMIT 1;");
        dup.bind(1, targetId);
        dup.bind(2, jobType);
        dup.bind(3, contentHash);
        if (dup.step()) {
            const QString existingId = dup.text(0);
            txn.commit();
            return {existingId, false, true};
        }
    }
    const qint64 ts = nowMs > 0 ? nowMs : nowEpochMs();
    const QString id = uid("job-");
    SqliteStmt ins(db,
        "INSERT INTO ai_jobs(job_id, target_id, job_type, content_hash, priority, payload_json,"
        " status, retry_count, max_retries, next_retry_at, error_msg, created_at, updated_at)"
        " VALUES(?1, ?2, ?3, ?4, ?5, ?6, 'pending', 0, ?7, 0, '', ?8, ?8);");
    ins.bind(1, id);
    ins.bind(2, targetId);
    ins.bind(3, jobType);
    ins.bind(4, contentHash);
    ins.bind(5, priority);
    ins.bind(6, payloadJson.isEmpty() ? QStringLiteral("{}") : payloadJson);
    ins.bind(7, std::max(1, maxRetries));
    ins.bind(8, ts);
    ins.stepDone();
    txn.commit();
    return {id, false, false};
}

std::optional<AiJob> AiStore::claimNextJob(qint64 nowMs) {
    if (!db.isOpen()) return std::nullopt;
    const qint64 ts = nowMs > 0 ? nowMs : nowEpochMs();
    SqliteTxn txn(db);
    SqliteStmt sel(db,
        "SELECT job_id, target_id, job_type, content_hash, priority, payload_json,"
        " status, retry_count, max_retries, next_retry_at, error_msg, created_at, updated_at"
        " FROM ai_jobs"
        " WHERE status='pending' AND next_retry_at<=?1"
        " ORDER BY priority ASC, created_at ASC LIMIT 1;");
    sel.bind(1, ts);
    if (!sel.step()) return std::nullopt;
    AiJob job = readJobRow(sel);

    SqliteStmt upd(db, "UPDATE ai_jobs SET status='running', updated_at=?1 WHERE job_id=?2 AND status='pending';");
    upd.bind(1, ts);
    upd.bind(2, job.jobId);
    upd.stepDone();
    if (db.changes() == 0) return std::nullopt;
    txn.commit();
    job.status = QStringLiteral("running");
    job.updatedAt = ts;
    return job;
}

bool AiStore::completeJob(const QString &jobId, qint64 nowMs) {
    if (!db.isOpen() || jobId.isEmpty()) return false;
    const qint64 ts = nowMs > 0 ? nowMs : nowEpochMs();
    SqliteStmt upd(db, "UPDATE ai_jobs SET status='done', error_msg='', updated_at=?1 WHERE job_id=?2 AND status='running';");
    upd.bind(1, ts);
    upd.bind(2, jobId);
    upd.stepDone();
    return db.changes() > 0;
}

bool AiStore::failJob(const QString &jobId, const QString &errorMsg, qint64 baseRetryDelayMs, qint64 nowMs) {
    if (!db.isOpen() || jobId.isEmpty()) return false;
    const qint64 ts = nowMs > 0 ? nowMs : nowEpochMs();
    SqliteTxn txn(db);
    SqliteStmt sel(db, "SELECT retry_count, max_retries, status FROM ai_jobs WHERE job_id=?1 LIMIT 1;");
    sel.bind(1, jobId);
    if (!sel.step()) return false;
    const int retries = sel.i32(0) + 1;
    const int maxRetries = sel.i32(1);
    const QString status = sel.text(2);
    if (status != QLatin1String("running") && status != QLatin1String("pending")) return false;

    const bool retryable = retries < maxRetries;
    const QString nextStatus = retryable ? QStringLiteral("pending") : QStringLiteral("failed");
    const int shift = std::clamp(retries - 1, 0, 16);
    const qint64 nextRetryAt = retryable ? (ts + baseRetryDelayMs * (1LL << shift)) : 0;

    SqliteStmt upd(db,
        "UPDATE ai_jobs SET status=?1, retry_count=?2, next_retry_at=?3, error_msg=?4, updated_at=?5 WHERE job_id=?6;");
    upd.bind(1, nextStatus);
    upd.bind(2, retries);
    upd.bind(3, nextRetryAt);
    upd.bind(4, errorMsg);
    upd.bind(5, ts);
    upd.bind(6, jobId);
    upd.stepDone();
    txn.commit();
    return true;
}

bool AiStore::cancelJob(const QString &jobId, qint64 nowMs) {
    if (!db.isOpen() || jobId.isEmpty()) return false;
    const qint64 ts = nowMs > 0 ? nowMs : nowEpochMs();
    SqliteStmt upd(db,
        "UPDATE ai_jobs SET status='cancelled', updated_at=?1 WHERE job_id=?2 AND status IN ('pending','running');");
    upd.bind(1, ts);
    upd.bind(2, jobId);
    upd.stepDone();
    return db.changes() > 0;
}

int AiStore::recoverInterruptedJobs(qint64 nowMs) {
    if (!db.isOpen()) return 0;
    const qint64 ts = nowMs > 0 ? nowMs : nowEpochMs();
    SqliteStmt upd(db,
        "UPDATE ai_jobs SET status='pending', next_retry_at=0, updated_at=?1 WHERE status='running';");
    upd.bind(1, ts);
    upd.stepDone();
    return db.changes();
}

std::optional<AiJob> AiStore::getJob(const QString &jobId) const {
    if (!db.isOpen() || jobId.isEmpty()) return std::nullopt;
    SqliteStmt st(const_cast<SqliteDb &>(db),
        "SELECT job_id, target_id, job_type, content_hash, priority, payload_json,"
        " status, retry_count, max_retries, next_retry_at, error_msg, created_at, updated_at"
        " FROM ai_jobs WHERE job_id=?1 LIMIT 1;");
    st.bind(1, jobId);
    if (!st.step()) return std::nullopt;
    return readJobRow(st);
}

QVariantList AiStore::listJobs(const QString &statusFilter) const {
    QVariantList out;
    if (!db.isOpen()) return out;
    QString sql = "SELECT job_id, target_id, job_type, content_hash, priority, payload_json,"
                  " status, retry_count, max_retries, next_retry_at, error_msg, created_at, updated_at"
                  " FROM ai_jobs";
    if (!statusFilter.isEmpty()) sql += " WHERE status=?1";
    sql += " ORDER BY priority ASC, created_at DESC LIMIT 200;";
    SqliteStmt st(const_cast<SqliteDb &>(db), sql.toUtf8().constData());
    if (!statusFilter.isEmpty()) st.bind(1, statusFilter);
    while (st.step()) out.append(readJobRow(st).toVariantMap());
    return out;
}

// --- Proposals ---
QString AiStore::createProposal(const AiProposal &proposal) {
    require(db.isOpen(), "ai.db 未打开");
    require(!proposal.segmentId.isEmpty() && !proposal.baseContentHash.isEmpty(),
            "AI 提案缺少 segmentId 或 baseContentHash");
    const qint64 ts = proposal.createdAt > 0 ? proposal.createdAt : nowEpochMs();
    const QString id = proposal.proposalId.isEmpty() ? uid("prop-") : proposal.proposalId;
    const QString pType = proposal.proposalType.isEmpty() ? QStringLiteral("edit_body") : proposal.proposalType;

    SqliteStmt st(db,
        "INSERT INTO ai_proposals(proposal_id, segment_id, doc_id, job_id, proposal_type, base_content_hash,"
        " proposed_title, proposed_patch, proposed_body, rationale, status, reviewed_at, created_at, updated_at)"
        " VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'pending', NULL, ?11, ?11);");
    st.bind(1, id);
    st.bind(2, proposal.segmentId);
    st.bind(3, proposal.docId);
    if (proposal.jobId.isEmpty()) st.bindNull(4);
    else st.bind(4, proposal.jobId);
    st.bind(5, pType);
    st.bind(6, proposal.baseContentHash);
    if (proposal.proposedTitle.has_value()) st.bind(7, *proposal.proposedTitle);
    else st.bindNull(7);
    if (proposal.proposedPatch.has_value()) st.bind(8, *proposal.proposedPatch);
    else st.bindNull(8);
    if (proposal.proposedBody.has_value()) st.bind(9, *proposal.proposedBody);
    else st.bindNull(9);
    st.bind(10, proposal.rationale);
    st.bind(11, ts);
    st.stepDone();
    return id;
}

std::optional<AiProposal> AiStore::getProposal(const QString &proposalId) const {
    if (!db.isOpen() || proposalId.isEmpty()) return std::nullopt;
    SqliteStmt st(const_cast<SqliteDb &>(db),
        "SELECT proposal_id, segment_id, doc_id, job_id, proposal_type, base_content_hash,"
        " proposed_title, proposed_patch, proposed_body, rationale, status, reviewed_at, created_at, updated_at"
        " FROM ai_proposals WHERE proposal_id=?1 LIMIT 1;");
    st.bind(1, proposalId);
    if (!st.step()) return std::nullopt;
    return readProposalRow(st);
}

QVariantList AiStore::listProposals(const QString &segmentId, const QString &statusFilter) const {
    QVariantList out;
    if (!db.isOpen()) return out;
    QString sql = "SELECT proposal_id, segment_id, doc_id, job_id, proposal_type, base_content_hash,"
                  " proposed_title, proposed_patch, proposed_body, rationale, status, reviewed_at, created_at, updated_at"
                  " FROM ai_proposals WHERE 1=1";
    if (!segmentId.isEmpty()) sql += " AND segment_id=?1";
    if (!statusFilter.isEmpty()) sql += segmentId.isEmpty() ? " AND status=?1" : " AND status=?2";
    sql += " ORDER BY created_at DESC LIMIT 200;";
    SqliteStmt st(const_cast<SqliteDb &>(db), sql.toUtf8().constData());
    int b = 1;
    if (!segmentId.isEmpty()) st.bind(b++, segmentId);
    if (!statusFilter.isEmpty()) st.bind(b++, statusFilter);
    while (st.step()) out.append(readProposalRow(st).toVariantMap());
    return out;
}

int AiStore::markStaleForSegment(const QString &segmentId, const QString &currentContentHash, qint64 nowMs) {
    if (!db.isOpen() || segmentId.isEmpty()) return 0;
    const qint64 ts = nowMs > 0 ? nowMs : nowEpochMs();
    SqliteStmt upd(db,
        "UPDATE ai_proposals SET status='stale', updated_at=?1"
        " WHERE segment_id=?2 AND status='pending' AND base_content_hash!=?3;");
    upd.bind(1, ts);
    upd.bind(2, segmentId);
    upd.bind(3, currentContentHash);
    upd.stepDone();
    return db.changes();
}

bool AiStore::rejectProposal(const QString &proposalId, qint64 nowMs) {
    if (!db.isOpen() || proposalId.isEmpty()) return false;
    const qint64 ts = nowMs > 0 ? nowMs : nowEpochMs();
    SqliteStmt upd(db,
        "UPDATE ai_proposals SET status='rejected', reviewed_at=?1, updated_at=?1"
        " WHERE proposal_id=?2 AND status IN ('pending','stale');");
    upd.bind(1, ts);
    upd.bind(2, proposalId);
    upd.stepDone();
    return db.changes() > 0;
}

bool AiStore::reopenProposal(const QString &proposalId, qint64 nowMs) {
    if (!db.isOpen() || proposalId.isEmpty()) return false;
    const qint64 ts = nowMs > 0 ? nowMs : nowEpochMs();
    SqliteStmt upd(db,
        "UPDATE ai_proposals SET status='pending', reviewed_at=NULL, updated_at=?1"
        " WHERE proposal_id=?2 AND status='accepted';");
    upd.bind(1, ts);
    upd.bind(2, proposalId);
    upd.stepDone();
    return db.changes() > 0;
}

bool AiStore::checkProposalFreshness(const QString &proposalId,
                                     const Library &lib,
                                     AiProposal &outProp,
                                     QString &outStatus,
                                     QString *outReason,
                                     qint64 nowMs) {
    QString r;
    const bool ok = checkProposalFreshness(proposalId, lib, outProp, outStatus, r, nowMs);
    if (outReason) *outReason = r;
    return ok;
}

bool AiStore::checkProposalFreshness(const QString &proposalId,
                                     const Library &lib,
                                     AiProposal &outProp,
                                     QString &outStatus,
                                     QString &outReason,
                                     qint64 nowMs) {
    if (!db.isOpen()) {
        outStatus = QStringLiteral("error");
        outReason = QStringLiteral("ai.db 未打开");
        return false;
    }
    auto propOpt = getProposal(proposalId);
    if (!propOpt.has_value()) {
        outStatus = QStringLiteral("missing");
        outReason = QStringLiteral("提案不存在");
        return false;
    }
    outProp = *propOpt;
    if (outProp.status != QLatin1String("pending")) {
        outStatus = outProp.status;
        outReason = outProp.status == QLatin1String("stale")
            ? QStringLiteral("提案已过期，未覆盖原文")
            : QStringLiteral("提案已处理，无法重复采纳");
        return false;
    }

    // Creation proposals do not target an existing segment's content_hash.
    if (outProp.proposalType == QLatin1String("create_fragment")) {
        if (!outProp.docId.isEmpty() && !lib.hasDoc(outProp.docId)) {
            const qint64 ts = nowMs > 0 ? nowMs : nowEpochMs();
            SqliteStmt upd(db, "UPDATE ai_proposals SET status='stale', updated_at=?1 WHERE proposal_id=?2;");
            upd.bind(1, ts);
            upd.bind(2, proposalId);
            upd.stepDone();
            outStatus = QStringLiteral("stale");
            outReason = QStringLiteral("目标文档已不存在，无法创建碎片");
            return false;
        }
        outStatus = QStringLiteral("fresh");
        outReason.clear();
        return true;
    }
    if (outProp.proposalType == QLatin1String("add_flashcards")) {
        outStatus = QStringLiteral("fresh");
        outReason.clear();
        return true;
    }

    const qint64 ts = nowMs > 0 ? nowMs : nowEpochMs();
    const QString ownerPid = lib.owners.value(outProp.segmentId);
    const QString ownerDoc = ownerPid.isEmpty() ? QString() : lib.documentOf(ownerPid);
    if (ownerPid.isEmpty() || ownerDoc.isEmpty() || !lib.hasPart(ownerPid)) {
        SqliteStmt upd(db, "UPDATE ai_proposals SET status='stale', updated_at=?1 WHERE proposal_id=?2;");
        upd.bind(1, ts);
        upd.bind(2, proposalId);
        upd.stepDone();
        outStatus = QStringLiteral("stale");
        outReason = QStringLiteral("目标碎片已删除或移动，提案已标记为过期");
        return false;
    }

    const auto part = lib.part(ownerPid);
    const QString liveHash = CacheIndex::fragmentContentHash(part.title, part.body, part.tags());
    if (liveHash != outProp.baseContentHash) {
        SqliteStmt upd(db, "UPDATE ai_proposals SET status='stale', updated_at=?1 WHERE proposal_id=?2;");
        upd.bind(1, ts);
        upd.bind(2, proposalId);
        upd.stepDone();
        outStatus = QStringLiteral("stale");
        outReason = QStringLiteral("正文在提案生成后已被修改，提案已标记为过期，未覆盖原文");
        return false;
    }

    outStatus = QStringLiteral("fresh");
    outReason.clear();
    return true;
}

void AiStore::applyProposalToLibrary(const AiProposal &prop, Library &lib, QString *outCreatedPid) {
    if (outCreatedPid) outCreatedPid->clear();
    if (prop.proposalType == QLatin1String("add_flashcards")) {
        // Handled by Session via QuickJS studyChange inside a single undoable commit.
        return;
    }
    if (prop.proposalType == QLatin1String("create_fragment")) {
        QJsonObject meta;
        if (prop.proposedPatch.has_value() && !prop.proposedPatch->trimmed().isEmpty()) {
            const auto doc = QJsonDocument::fromJson(prop.proposedPatch->toUtf8());
            if (doc.isObject()) meta = doc.object();
        }
        const QString targetDoc = (!prop.docId.isEmpty() && lib.hasDoc(prop.docId))
            ? prop.docId
            : (lib.order().isEmpty() ? QString() : lib.order().first());
        require(!targetDoc.isEmpty(), "没有可用的目标文档");
        const QString title = prop.proposedTitle.has_value() && !prop.proposedTitle->trimmed().isEmpty()
            ? prop.proposedTitle->trimmed()
            : QStringLiteral("未命名碎片");
        const QString body = prop.proposedBody.value_or(QString());
        const QString kind = meta.value("kind").toString(QStringLiteral("concept"));
        const Json src = meta.value("source").toObject();
        const QString pid = lib.create(targetDoc, title, body, kind, src);
        QStringList tags;
        for (const auto &tv : meta.value("tags").toArray()) {
            const QString t = tv.toString().trimmed();
            if (!t.isEmpty() && !tags.contains(t)) tags.append(t);
        }
        if (!tags.isEmpty()) lib.mutatePart(pid, true).setTags(tags);
        if (meta.value("enableSheets").toBool()) {
            const QString initTab = meta.value("initialSheet").toString();
            const QString stateJson = QString::fromUtf8(QJsonDocument(Json{
                {"on", true},
                {"tab", initTab}
            }).toJson(QJsonDocument::Compact));
            auto &ds = lib.mutateDoc(targetDoc, false);
            auto sheetsUi = ds.ui.value("sheets").toObject();
            sheetsUi[pid] = stateJson;
            ds.ui["sheets"] = sheetsUi;
        }
        if (outCreatedPid) *outCreatedPid = pid;
        return;
    }

    const QString ownerPid = lib.owners.value(prop.segmentId);
    const QString ownerDoc = ownerPid.isEmpty() ? QString() : lib.documentOf(ownerPid);
    require(!ownerPid.isEmpty() && !ownerDoc.isEmpty(), "目标碎片不存在");
    const auto part = lib.part(ownerPid);
    const QString nextTitle = prop.proposedTitle.has_value() ? *prop.proposedTitle : part.title;
    const QString nextBody = prop.proposedBody.has_value() ? *prop.proposedBody : part.body;
    lib.update(ownerDoc, ownerPid, nextTitle, nextBody);
}

bool AiStore::finalizeAcceptedProposal(const QString &proposalId,
                                       const QString &segmentId,
                                       const QString &newContentHash,
                                       qint64 nowMs) {
    if (!db.isOpen() || proposalId.isEmpty()) return false;
    const qint64 ts = nowMs > 0 ? nowMs : nowEpochMs();
    SqliteTxn txn(db);
    SqliteStmt upd(db,
        "UPDATE ai_proposals SET status='accepted', reviewed_at=?1, updated_at=?1"
        " WHERE proposal_id=?2 AND status='pending';");
    upd.bind(1, ts);
    upd.bind(2, proposalId);
    upd.stepDone();
    const bool ok = db.changes() > 0;
    if (ok && !segmentId.isEmpty()) {
        SqliteStmt stale(db,
            "UPDATE ai_proposals SET status='stale', updated_at=?1"
            " WHERE segment_id=?2 AND proposal_id!=?3 AND status='pending' AND base_content_hash!=?4;");
        stale.bind(1, ts);
        stale.bind(2, segmentId);
        stale.bind(3, proposalId);
        stale.bind(4, newContentHash);
        stale.stepDone();
    }
    txn.commit();
    return ok;
}

bool AiStore::acceptProposalInto(const QString &proposalId,
                                 Library &lib,
                                 QString *outStatus,
                                 QString *outReason,
                                 qint64 nowMs) {
    AiProposal prop;
    QString status, reason;
    if (!checkProposalFreshness(proposalId, lib, prop, status, reason, nowMs)) {
        if (outStatus) *outStatus = status;
        if (outReason) *outReason = reason;
        return false;
    }
    applyProposalToLibrary(prop, lib);
    const QString ownerPid = lib.owners.value(prop.segmentId);
    const auto updated = lib.part(ownerPid);
    const QString newHash = CacheIndex::fragmentContentHash(updated.title, updated.body, updated.tags());
    finalizeAcceptedProposal(proposalId, prop.segmentId, newHash, nowMs);
    if (outStatus) *outStatus = QStringLiteral("accepted");
    if (outReason) outReason->clear();
    return true;
}

} // namespace folio
