#pragma once
#include "sqlite_db.h"
#include "vault.h"
#include <QSet>
#include <QVariantList>
#include <QVariantMap>

namespace folio {

// Layer 2 disposable derived index (.chenxi/local/cache.db).
// Fully reconstructible from Layer 1 (.md + .chenxi/manifest.json + .chenxi/docs/*.json).
class CacheIndex {
    SqliteDb db;
    QString vaultRoot;
    QString dbFile;
    bool needsFullRebuild = false;
    int lastSyncDocs = 0;

    void ensureSchema();
    void removeDbFiles() const;
    void indexDocLocked(const Library &lib, const QString &docId, int sortOrder,
                        const QMap<QString, FileStamp> &diskStamps, qint64 nowMs,
                        QSet<QString> &touchedTerms);
    void resolveWikilinksAndUsage(const QSet<QString> &touchedTerms, bool fullScan, const QSet<QString> &affectedSids = {});
    void recomputeUsageForSegments(const QSet<QString> &affectedSids);
    void upsertFileStamp(const QString &relPath, const QString &fileKind, const QString &docId,
                         const FileStamp &stamp, qint64 nowMs);

public:
    CacheIndex() = default;
    ~CacheIndex() noexcept { close(); }

    void open(const QString &vaultRootPath);
    void close() noexcept;
    bool isOpen() const { return db.isOpen(); }
    QString dbPath() const { return dbFile; }
    int lastSyncDocCount() const { return lastSyncDocs; }

    // Startup incremental sync against disk file stamps. Rebuilds automatically if DB missing/corrupt.
    void syncWithVault(const Library &lib, const QMap<QString, FileStamp> &diskStamps);
    // Incremental single-/multi-doc update called on edit/undo/commit.
    void syncDocs(const Library &lib, const QSet<QString> &dirtyDocIds,
                  const QSet<QString> &removedDocIds, const QMap<QString, FileStamp> &diskStamps);
    // Updates file_sync_state mtime/size/hash after PersistWorker flushes to disk.
    void updateFileStamps(const QMap<QString, FileStamp> &stamps);
    // Deletes cache.db (+ -wal/-shm) and rebuilds from Layer 1 Library in memory.
    void rebuild(const Library &lib, const QMap<QString, FileStamp> &diskStamps);

    // Queries matching Session's QML contract.
    QVariantList search(const QString &query, int maxResults = 200) const;
    QVariantList allFragments() const;
    QVariantList allFragmentLightTerms() const;
    QVariantList fragmentsByDateRange(const QString &fromDate, const QString &toDate) const;
    QVariantList backlinks(const QString &pid) const;
    QString contentHashOf(const QString &segmentId) const;
    QVariantMap stats() const;

    // Pure helper shared with Layer 3 (ai.db): strictly invariant to placement coordinates/UI state.
    static QString fragmentContentHash(const QString &title, const QString &body, const QStringList &tags);
};

}
