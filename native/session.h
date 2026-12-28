#pragma once
#include "vault.h"
#include "author.h"
#include "render.h"
#include <QObject>
#include <QProcess>
#include <QUrl>
#include <QFileSystemWatcher>
#include <QTimer>
#include <memory>
namespace folio {class DraftBook; class CacheIndex; class AiStore;}

class Session : public QObject {
    Q_OBJECT
    QProcess worker;
    QString workerId;
    bool retryOnCpu=false;
    void startWorker(QString provider);
    folio::Json workerSource;
    bool interacting=false;
    Q_PROPERTY(bool interacting MEMBER interacting)
    QStringList pending;
    QTimer timeout, debounce;
    QFileSystemWatcher watcher;
    bool external=false;
    bool committing=false;
    quint64 libraryEpoch=0;
    void watch();
    void checkDisk();
    void nextOcr();
    void finishOcr(QString result);
    void setup();
    friend class Gateway;
    QString addImage(const QImage &image);
    void copyCrop(const QString &asset,folio::Json source={});
    Q_PROPERTY(bool canEditKind READ canEditKind CONSTANT)
    Q_PROPERTY(bool ocrAvailable READ ocrAvailable NOTIFY modelChanged)
    Q_PROPERTY(QVariantMap view READ view NOTIFY changed)
    Q_PROPERTY(QVariantMap reader READ reader NOTIFY pageChanged)
    Q_PROPERTY(QString folder READ folder NOTIFY libraryChanged)
    Q_PROPERTY(QString profile READ profile NOTIFY libraryChanged)
    Q_PROPERTY(bool isTutorial READ isTutorial NOTIFY libraryChanged)
    Q_PROPERTY(bool hasPreviousVault READ hasPreviousVault NOTIFY libraryChanged)
    Q_PROPERTY(bool stale MEMBER external NOTIFY diskChanged)
    Q_PROPERTY(int queued READ queued NOTIFY queueChanged)
    Q_PROPERTY(int pendingSaves READ pendingSaves NOTIFY savingChanged)
    int pendingSaveCount = 0;
    folio::Vault vault;
    folio::Library lib;
    QString current;
    struct State { folio::Library lib; QString current; };
    QList<State> past, future;
    Pdf *pdf;
    QString path;
    folio::Json transientPdf;
    mutable QVariantMap cachedView;
    mutable QVariantList cachedFragments;
    mutable QMap<QString, QJsonArray> cachedHistory;
    mutable QMap<QString, int> cachedHistoryCount;
    void appendSessionHistory(const folio::Library &next);
    void importLegacyIniState();
    folio::Json readerSource() const;
    QByteArray workerImageHash;
    QString settingsKey;
    int revision=0;
    Author *rules=nullptr;
    QMap<QString,folio::Json> clips,clipResults;
    void bindClips(folio::Library &,const QString &);
    QString clipboard;
    bool autoPromote=false,avoidEdges=true;
    QString backend="auto",modelFolder;
    Q_PROPERTY(QString clipboard MEMBER clipboard)
    Q_PROPERTY(bool autoPromote MEMBER autoPromote NOTIFY optionsChanged)
    Q_PROPERTY(bool avoidEdges MEMBER avoidEdges NOTIFY optionsChanged)
    Q_PROPERTY(QString backend MEMBER backend NOTIFY optionsChanged)
    Q_PROPERTY(QString modelFolder MEMBER modelFolder NOTIFY modelChanged)
    QString lastWrite,created;
    std::unique_ptr<folio::DraftBook> book;
    std::unique_ptr<folio::CacheIndex> cacheIndex;
    std::unique_ptr<folio::AiStore> aiStore;
    void syncCacheIndex(const folio::Library &before, const folio::Library &after);
    void syncAiProposalsStale(const folio::Library &before, const folio::Library &after);
    bool guard(const folio::Json &args);
    void preserveConflict(QString action, QVariantMap args);
    void resumeOcr();
    Q_PROPERTY(QString created MEMBER created)
public:
    void setRules(Author *a){rules=a;}
    Q_INVOKABLE void copyText(QString value);
    Q_INVOKABLE bool chooseModel(QUrl dir);
    Q_INVOKABLE QString importImage(QUrl file);
    Q_INVOKABLE QVariantMap recoverDraft();
    Q_INVOKABLE QVariantList drafts();
    Q_INVOKABLE QString beginDraft(QString key={});
    Q_INVOKABLE bool saveDraft(QString token,QVariantMap data);
    Q_INVOKABLE bool endDraft(QString token,bool discard);
    Q_INVOKABLE QString editStamp(QString pid) const;
    Q_INVOKABLE bool learnChecked(QString name,QVariantList args,QVariantMap expected);
    Q_INVOKABLE QString studyStamp() const;
    Q_INVOKABLE bool draft(QVariantMap data);
    Q_INVOKABLE bool discardWrite(QString group){
        if(group.isEmpty()||lastWrite!=group||external)return false;
        auto n=past.size();undo(false);return past.size()<n;
    }
    Q_INVOKABLE QString beginWrite(){return folio::uid("write");}
private:
    bool commit(std::function<void(folio::Library&)> work,QString group={},bool copyOnly=false,bool forceSync=false);
    void refresh();
public:
    explicit Session(QString folder, Pdf *renderer);
    ~Session() override;
    Q_INVOKABLE bool flushSync();
    Q_INVOKABLE bool rebuildIndex();
    Q_INVOKABLE QVariantMap indexStats() const;
    Q_INVOKABLE QVariantMap aiStats() const;
    Q_INVOKABLE QVariantMap aiGetArtifact(QString segmentId, QString taskType, QString modelId = {}, QString promptVersion = "v1") const;
    Q_INVOKABLE QString aiSaveArtifact(QString segmentId, QString taskType, QString resultJson, QString modelId = {}, QString promptVersion = "v1", QString tokenUsageJson = "{}");
    Q_INVOKABLE QVariantMap aiEnqueueJob(QString targetId, QString jobType, QString payloadJson = "{}", int priority = 100, bool skipIfCached = true, QString modelId = {}, QString promptVersion = "v1");
    Q_INVOKABLE QVariantList aiListJobs(QString statusFilter = {}) const;
    Q_INVOKABLE QString aiCreateProposal(QVariantMap data);
    Q_INVOKABLE QVariantList aiListProposals(QString segmentId = {}, QString statusFilter = "pending") const;
    Q_INVOKABLE QVariantMap aiAcceptProposal(QString proposalId);
    Q_INVOKABLE QVariantMap aiAcceptProposalsBatch(QStringList proposalIds);
    Q_INVOKABLE bool aiRejectProposal(QString proposalId);
    Q_INVOKABLE QVariantList graphNeighbors(QString partId, int depth = 1, int maxNodes = 16) const;
    Q_INVOKABLE QVariantList allImagePinEntries(QString docIdFilter = {}) const;
    Q_INVOKABLE QString vaultState(QString key, QString fallback = {}) const;
    Q_INVOKABLE void setVaultState(QString key, QString value);
    QVariantMap view() const;
    bool canEditKind() const{return true;}
    bool ocrAvailable() const;
    QString folder() const { return vault.folder(); }
    QString profile() const { return settingsKey; }
    int queued() const {return int(pending.size())+int(!workerId.isEmpty());}
    int pendingSaves() const { return pendingSaveCount; }
    Q_INVOKABLE QVariantMap study(QString vaultId={}) const;
    Q_INVOKABLE bool learn(QString name,QVariantList args);
    Q_INVOKABLE QVariantMap queryConcept(QVariantMap request);
    Q_INVOKABLE QVariant plugin(QString slot,QString id,QString sid);
    Q_INVOKABLE QVariantMap previewBundle(QUrl file,bool replace=false);
    Q_INVOKABLE bool useBundle(QUrl file,bool replace,QString expected);
    Q_INVOKABLE bool manage(QString action,QUrl source,QUrl destination,QString name,QString expected={});
    bool isTutorial() const;
    bool hasPreviousVault() const;
    Q_INVOKABLE bool openTutorial(bool resetFresh = false);
    Q_INVOKABLE bool exitTutorialToPrevious();
    Q_INVOKABLE QString exportNote(QUrl parent,QVariantList chapters={});
    Q_INVOKABLE QVariantMap inspect(QString pid) const;
    Q_INVOKABLE QVariantList backlinks(QString pid) const;
    Q_INVOKABLE QString pasteImage();
    Q_INVOKABLE QVariantList search(QString query, int limit = 200) const;
    Q_INVOKABLE QVariantList sources() const;
    Q_INVOKABLE QVariantList allFragments() const;
    Q_INVOKABLE QVariantList allFragmentLightTerms() const;
    Q_INVOKABLE QVariantList fragmentsByDateRange(QString fromDate = {}, QString toDate = {}) const;
    const folio::Library &library() const { return lib; }
    folio::AiStore *aiStorePtr() const { return aiStore.get(); }
    QVariantMap reader() const;
    Q_INVOKABLE void select(QString doc);
    Q_INVOKABLE bool apply(QString action, QVariantMap args);
    Q_INVOKABLE QVariantMap batchUpdateBodies(QVariantList updates);
    Q_INVOKABLE void undo(bool redo);
    Q_INVOKABLE void go(int page);
    Q_INVOKABLE double ratioFor(int n){return pdf->pageRatio(n);}
    Q_INVOKABLE QVariantList matches(int n,QString query){return pdf->matches(n,query);}
    Q_INVOKABLE QVariantMap locatePdfQuote(int pageNumber, QString quote){return pdf->locateQuote(pageNumber, quote);}
    Q_INVOKABLE QUrl asset(QString name) const;
    Q_INVOKABLE QString extract(double x,double y,double w,double h);
    Q_INVOKABLE QString pdfPageText(int pageNumber = 0) const;
    Q_INVOKABLE QVariantList pdfOutline(int maxItems = 80) const;
    Q_INVOKABLE QVariantMap pdfLiveContext(int radiusPages = 1, QString selectedText = {}) const;
    Q_INVOKABLE QVariantMap range(double x1,double y1,double x2,double y2){return pdf->selectRange(x1,y1,x2,y2);}
    Q_INVOKABLE void recognize(QString id);
    Q_INVOKABLE QVariantMap formulaSource(QString attachmentId);
    Q_INVOKABLE bool openFormulaSource(QString attachmentId);
    Q_INVOKABLE void closeFormulaSource();
    Q_INVOKABLE void attach(QUrl file);
signals:
    void draftsChanged();
    void modelChanged();
    void optionsChanged();
    void libraryChanged();
    void diskChanged();
    void queueChanged();
    void savingChanged();
    void proposalsChanged();
    void createdCard();
    void changed();
    void pageChanged();
    void notice(QString message);
    void failed(QString message);
    void reveal(QString placement);
};
