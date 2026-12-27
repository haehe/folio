#pragma once
#include <QDir>
#include <QJsonArray>
#include <QJsonObject>
#include <QList>
#include <QMap>
#include <QSet>
#include <QStringList>
#include <functional>
#include <memory>

namespace folio {
using Json = QJsonObject;
using Files = QMap<QString, QByteArray>;

struct Part {
    QString id, segment, raw, title, body, tail;
    bool reference = false;
    void edit(QString newTitle, QString newBody);
    QStringList tags() const;
    QStringList names() const;
    void setTags(const QStringList &values);
    QString context() const;
    void setContext(QString text);
};

struct Document {
    QString key, title, header;
    QStringList order;
    bool conceptPage() const { return key.startsWith("concepts/"); }
};

struct DocSlice {
    Document doc;
    Json docMeta;                      // createdAt, updatedAt, workspaceId, inbox, migratedConcepts, pdfSource, pdfStreamSession, frames
    QMap<QString, Part> parts;         // placed parts in this doc (keyed by pid)
    QMap<QString, Json> segments;      // segment meta owned by this doc (keyed by sid; may hold imagePins)
    QMap<QString, Json> placements;    // placement meta in this doc (keyed by pid)
    QJsonArray links;                  // links scoped to this doc
    QMap<QString, Json> formulas;      // formulaAttachments owned by this doc (keyed by faId)
    Json ui;                           // doc/part-bound UI state: strip, sheets, folds, tables, rowFavs, dismissedAutoLinks
    quint64 originId = 0;                // unique per load/create; distinguishes unrelated Library snapshots
    quint64 contentRev = 1;            // bumped when .md bytes change
    quint64 metaRev = 1;               // bumped when docs/<docId>.json bytes change
};

struct ManifestSlice {
    QStringList order;
    QJsonArray workspaces;
    QJsonArray globalLinks;            // legacy cross-doc / docless links only
    Json orphanFormulas;               // legacy formulaAttachments whose cardId has no owner
    Json vaultState;                   // dailyFavorites, favoriteDocs, imageExpand, sheetTemplates, derivationConfig, iniMigrated
    Json extra;                        // forward-compat unknown top-level keys (e.g. preserveUnknown)
    quint64 originId = 0;
    quint64 rev = 1;
};

struct StudySlice {
    Json schedules;
    Json flashcardDecks;
    Json flashcards;
    QString uiSaved;
    quint64 originId = 0;
    quint64 rev = 1;
};

struct FileStamp {
    qint64 mtimeMs = 0;
    qint64 size = -1;
    QByteArray sha256;
};

struct SaveBatch {
    QMap<QString, QByteArray> writes;
    QSet<QString> removals;
    QMap<QString, QList<QByteArray>> historyAppends;
    quint64 seq = 0;
};

struct Library {
    QMap<QString, std::shared_ptr<const DocSlice>> docSlices;
    std::shared_ptr<const ManifestSlice> manifest = std::make_shared<ManifestSlice>();
    std::shared_ptr<const StudySlice> study = std::make_shared<StudySlice>();

    // Lightweight ID lookup maps (copied cheaply; no full doc/body cloning).
    QMap<QString, QString> partDoc;    // pid -> docId
    QMap<QString, QString> owners;     // sid -> ownerPid
    QMap<QString, QString> ownerDoc;   // sid -> ownerDocId

    // Pending compact delta history events (flushed to .chenxi/history/<docId>.jsonl).
    QMap<QString, QList<Json>> pendingHistory;
    QMap<QString, int> historyCount;
    QMap<QString, QStringList> lastHistoryOrder;

    // CoW mutators — clone ONLY the touched slice if shared across undo snapshots.
    DocSlice &mutateDoc(const QString &docId, bool contentChanged = false);
    ManifestSlice &mutateManifest();
    StudySlice &mutateStudy();

    // Fast read accessors.
    QStringList order() const { return manifest->order; }
    bool hasDoc(const QString &docId) const { return docSlices.contains(docId); }
    const DocSlice *docSlice(const QString &docId) const {
        auto it = docSlices.constFind(docId);
        return it == docSlices.cend() ? nullptr : it->get();
    }
    Document doc(const QString &docId) const {
        auto *s = docSlice(docId);
        return s ? s->doc : Document{};
    }
    bool hasPart(const QString &pid) const { return partDoc.contains(pid); }
    Part part(const QString &pid) const;
    QString documentOf(const QString &pid) const { return partDoc.value(pid); }
    QString ownerDocumentOf(const QString &sid) const { return ownerDoc.value(sid); }
    QStringList allPartIds() const { return partDoc.keys(); }

    // Mutate a single part's raw/title/body/tail cleanly inside its owning DocSlice.
    Part &mutatePart(const QString &pid, bool contentChanged = true);

    // Unified metadata helpers routing transparently to DocSlice / ManifestSlice / StudySlice.
    Json meta(QString category, QString id) const;
    void setMeta(QString category, QString id, Json value);
    void removeMeta(QString category, QString id);

    // Link / Formula / History helpers.
    QJsonArray docLinks(const QString &docId) const;
    QJsonArray allLinks() const;
    QMap<QString, Json> docFormulas(const QString &docId) const;
    Json allFormulas() const;
    QJsonArray historyFor(const QString &docId, const QDir &vaultRoot) const;
    void clearPendingHistory();

    // Cross-document part migration (moves Part, placement, owned segment, owned formulas, UI entries).
    void movePartToDoc(const QString &srcDoc, const QString &dstDoc, const QString &pid);

    // Layer 1 codecs & v1 bundle compatibility.
    static Library decodeV2(const Files &files);
    static Library decodeV1(const Files &files);
    static Library decode(const Files &files);
    QByteArray encodeMarkdown(const QString &docId) const;
    QByteArray encodeDocMeta(const QString &docId) const;
    QByteArray encodeManifest() const;
    QByteArray encodeStudy() const;
    Files encode() const;
    Files encodeBundleV1(const QDir *vaultRoot = nullptr) const;

    // Domain operations.
    QStringList stack(QString doc, QString id) const;
    void join(QString doc, QString moving, QString target, int slot);
    void split(QString doc, QString id);
    void move(QString doc, QString id, double x, double y, bool scatter);
    QString createDocument(QString title, bool isConcept);
    void rename(QString doc, QString title);
    void removeDocument(QString doc);
    void touchConcepts(QString pid);
    QString ensureSheet(QString name, QString sheet = {});
    void setDerivations(QString pid, const QJsonArray &entries);
    void remove(QString doc, QString pid);
    QString reference(QString doc, QString sid);
    QString referenceConcept(QString doc, QString conceptId);
    void link(QString from, QString to, QString doc = {});
    void connectCards(QString doc, QString from, QString to, QString kind, int line = -1, int sourceLine = -1);
    void disconnectCards(QString doc, QString a, QString b);
    void reviseLink(QString doc, QString a, QString b, QString kind, QString label, QString rowId = {});
    void setFrame(QString doc, QString frame, QString title, QStringList members, QString command,
                  double x = 0, double y = 0, QString color = {});
    void layout(QString doc, bool scatter, double width, Json heights);
    QStringList readingOrder(QString doc, QSet<QString> *extras = nullptr) const;
    void setSlice(QString doc, QString pid, int line);
    void reanchor(QString segment, const QString &previous);
    QString importText(QString title, QString markdown);
    QString create(QString doc, QString title, QString body, QString kind, Json source = {});
    void update(QString doc, QString id, QString title, QString body);
    void formula(QString pid, QString asset, Json source);
    void changeFormula(QString doc, QString pid, QString attachment, QString latex);
    void stream(QString doc, bool enabled);
    void appendClip(QString doc, QString pid);
    void record(QString doc, QString id, QString action, QString target = {}, const QStringList &prevOrder = {});

    // History delta compression helpers.
    static Json computeOrderDelta(const QStringList &prevOrder, const QStringList &nextOrder);
    static bool applyOrderDelta(const QStringList &prevOrder, const Json &delta, QStringList &out);
    static QJsonArray reconstructHistory(const QList<Json> &entries, const QStringList &fallbackOrder = {});
    static QList<Json> buildDeltaHistory(const QJsonArray &v1Entries, const QString &docId, int maxEntries = 1000);
};

class PersistWorker;
struct PersistState;

class Vault {
    QDir root;
    std::shared_ptr<PersistState> state;
    std::unique_ptr<PersistWorker> worker;
    bool v2Format = true;
    Files readFilesV1(bool recovering = false) const;
    Files readFilesV2(bool recovering = false) const;
    void recover();
    bool migrateV1ToV2();
    void ensureGitIgnore() const;
    void recordStampsFromDisk(const QStringList &keys);
    SaveBatch prepareBatch(const Library &before, const Library &after, bool includeHistory = true) const;
    void executeBatch(const SaveBatch &batch);
    void ensureWorker();
public:
    QString recoveryInfo;
    explicit Vault(QString path);
    ~Vault();
    Vault(Vault &&other) noexcept;
    Vault &operator=(Vault &&other) noexcept;
    Vault(const Vault &) = delete;
    Vault &operator=(const Vault &) = delete;

    static void copy(const QString &from, const QString &to);
    static QString create(const QString &parent, QString name, QString bundle = {}, QString expected = {}, bool preview = false);
    QString exportBundle(QString parent) const;
    bool external() const;
    bool isV2() const { return v2Format; }
    Library load();
    void save(const Library &before, const Library &after);
    void saveSync(const Library &before, const Library &after);
    quint64 saveAsync(const Library &before, const Library &after,
                      std::function<void(quint64 seq, QString error)> onDone = {});
    bool flushSync(QString *errorOut = nullptr);
    QString asset(QString path) const;
    QString putPng(QByteArray data);
    QString importPdf(QString path);
    QString folder() const { return root.absolutePath(); }
    QString exportNote(const Library &lib, QString doc, const QString &parent, const QJsonArray &chapters = {}) const;

    // One-time import of vault-bound settings from a QSettings INI file into Layer 1 slices.
    static bool importIniState(Library &lib, const QString &iniPath, const QString &vaultProfileKey, int *importedCount = nullptr);
    // Test / diagnostics helper: read .chenxi/history/<docId>.jsonl lines.
    static QList<Json> readHistoryJsonl(const QDir &root, const QString &docId);
    // Test helper: current known file stamps.
    QMap<QString, FileStamp> knownStamps() const;
};

QString uid(QString prefix);
QString now();
Json lineAnchor(const QString &body, int line);
int formulaLine(const QString &body, const Json &attachment);
int resolveLine(const QString &body, const Json &anchor);
QString lineLabel(const QString &body, int line);
void require(bool condition, const QString &message);
}
