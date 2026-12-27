#pragma once
#include "sqlite_db.h"
#include "vault.h"
#include <QByteArray>
#include <QMap>
#include <QString>
#include <QStringList>
#include <QVariantList>
#include <QVariantMap>
#include <optional>

namespace folio {

struct AiArtifact {
    QString artifactId;
    QString segmentId;
    QString taskType;
    QString contentHash;
    QString modelId;
    QString promptVersion = "v1";
    QString resultJson;
    QString tokenUsageJson = "{}";
    qint64 createdAt = 0;
    qint64 updatedAt = 0;

    QVariantMap toVariantMap() const;
};

struct AiEmbedding {
    QString segmentId;
    QString modelId;
    int dims = 0;
    QString contentHash;
    QByteArray vectorBlob; // IEEE-754 little-endian float32[dims]
    double l2Norm = 0.0;
    qint64 updatedAt = 0;
};

struct AiJob {
    QString jobId;
    QString targetId;
    QString jobType;
    QString contentHash;
    int priority = 100;
    QString payloadJson = "{}";
    QString status; // pending|running|done|failed|cancelled
    int retryCount = 0;
    int maxRetries = 3;
    qint64 nextRetryAt = 0;
    QString errorMsg;
    qint64 createdAt = 0;
    qint64 updatedAt = 0;

    QVariantMap toVariantMap() const;
};

struct AiProposal {
    QString proposalId;
    QString segmentId;
    QString docId;
    QString jobId; // empty -> SQL NULL
    QString proposalType;
    QString baseContentHash;
    std::optional<QString> proposedTitle;
    std::optional<QString> proposedPatch;
    std::optional<QString> proposedBody;
    QString rationale;
    QString status; // pending|accepted|rejected|stale
    std::optional<qint64> reviewedAt;
    qint64 createdAt = 0;
    qint64 updatedAt = 0;

    QVariantMap toVariantMap() const;
};

struct AiEnqueueResult {
    QString jobId;
    bool skippedCached = false;
    bool deduplicated = false;
};

// Layer 3 independent AI asset & proposal store (.chenxi/local/ai.db).
// Strictly isolated from cache.db: rebuilding cache.db must NEVER touch ai.db.
// Iron rule: AI never overwrites Layer 1 .md directly; proposals require content_hash verification.
class AiStore {
    SqliteDb db;
    QString vaultRoot;
    QString dbFile;

    void ensureSchema();
    static qint64 nowEpochMs();
    static AiJob readJobRow(SqliteStmt &st);
    static AiProposal readProposalRow(SqliteStmt &st);
    static AiArtifact readArtifactRow(SqliteStmt &st);

public:
    AiStore() = default;
    ~AiStore() noexcept { close(); }

    void open(const QString &vaultRootPath);
    void close() noexcept;
    bool isOpen() const { return db.isOpen(); }
    QString dbPath() const { return dbFile; }
    QVariantMap stats() const;

    // --- Artifacts (content_hash cache interception) ---
    std::optional<AiArtifact> findArtifact(const QString &segmentId,
                                           const QString &taskType,
                                           const QString &contentHash,
                                           const QString &modelId = {},
                                           const QString &promptVersion = "v1") const;
    bool hasFreshArtifact(const QString &segmentId,
                          const QString &taskType,
                          const QString &contentHash,
                          const QString &modelId = {},
                          const QString &promptVersion = "v1") const;
    QString putArtifact(const AiArtifact &artifact);
    QVariantList listArtifacts(const QString &segmentId = {}, const QString &taskType = {}) const;

    // --- Embeddings (sqlite-vec-ready float32 little-endian BLOBs) ---
    void putEmbedding(const QString &segmentId,
                      const QString &modelId,
                      int dims,
                      const QString &contentHash,
                      const QByteArray &vectorBlob);
    std::optional<AiEmbedding> getEmbedding(const QString &segmentId, const QString &modelId) const;
    QVector<AiEmbedding> allEmbeddings(const QString &modelId) const;
    QStringList staleEmbeddingSegments(const QString &modelId,
                                       const QMap<QString, QString> &currentSegmentHashes) const;
    QVariantList searchCosine(const QString &modelId,
                              const QByteArray &queryVectorBlob,
                              int topK = 10) const;

    // --- Persistent Async Job Queue ---
    AiEnqueueResult enqueueJob(const QString &targetId,
                               const QString &jobType,
                               const QString &contentHash,
                               const QString &payloadJson = "{}",
                               int priority = 100,
                               int maxRetries = 3,
                               bool skipIfFreshArtifact = true,
                               const QString &modelId = {},
                               const QString &promptVersion = "v1",
                               qint64 nowMs = 0);
    std::optional<AiJob> claimNextJob(qint64 nowMs = 0);
    bool completeJob(const QString &jobId, qint64 nowMs = 0);
    bool failJob(const QString &jobId, const QString &errorMsg, qint64 baseRetryDelayMs = 5000, qint64 nowMs = 0);
    bool cancelJob(const QString &jobId, qint64 nowMs = 0);
    int recoverInterruptedJobs(qint64 nowMs = 0);
    std::optional<AiJob> getJob(const QString &jobId) const;
    QVariantList listJobs(const QString &statusFilter = {}) const;

    // --- Proposals (Human-in-the-loop safe staging) ---
    QString createProposal(const AiProposal &proposal);
    std::optional<AiProposal> getProposal(const QString &proposalId) const;
    QVariantList listProposals(const QString &segmentId = {}, const QString &statusFilter = {}) const;
    int markStaleForSegment(const QString &segmentId, const QString &currentContentHash, qint64 nowMs = 0);
    bool rejectProposal(const QString &proposalId, qint64 nowMs = 0);
    bool reopenProposal(const QString &proposalId, qint64 nowMs = 0);
    bool checkProposalFreshness(const QString &proposalId,
                                const Library &lib,
                                AiProposal &outProp,
                                QString &outStatus,
                                QString *outReason = nullptr,
                                qint64 nowMs = 0);
    bool checkProposalFreshness(const QString &proposalId,
                                const Library &lib,
                                AiProposal &outProp,
                                QString &outStatus,
                                QString &outReason,
                                qint64 nowMs = 0);
    static void applyProposalToLibrary(const AiProposal &prop, Library &lib, QString *outCreatedPid = nullptr);
    bool finalizeAcceptedProposal(const QString &proposalId,
                                  const QString &segmentId,
                                  const QString &newContentHash,
                                  qint64 nowMs = 0);
    bool acceptProposalInto(const QString &proposalId,
                            Library &lib,
                            QString *outStatus = nullptr,
                            QString *outReason = nullptr,
                            qint64 nowMs = 0);
};

} // namespace folio
