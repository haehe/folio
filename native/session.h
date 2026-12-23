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
namespace folio {class DraftBook;}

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
    Q_PROPERTY(bool stale MEMBER external NOTIFY diskChanged)
    Q_PROPERTY(int queued READ queued NOTIFY queueChanged)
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
    bool commit(std::function<void(folio::Library&)> work,QString group={},bool copyOnly=false);
    void refresh();
public:
    explicit Session(QString folder, Pdf *renderer);
    ~Session() override;
    QVariantMap view() const;
    bool canEditKind() const{return true;}
    bool ocrAvailable() const;
    QString folder() const { return vault.folder(); }
    QString profile() const { return settingsKey; }
    int queued() const {return int(pending.size())+int(!workerId.isEmpty());}
    Q_INVOKABLE QVariantMap study(QString vaultId={}) const;
    Q_INVOKABLE bool learn(QString name,QVariantList args);
    Q_INVOKABLE QVariantMap queryConcept(QVariantMap request);
    Q_INVOKABLE QVariant plugin(QString slot,QString id,QString sid);
    Q_INVOKABLE QVariantMap previewBundle(QUrl file,bool replace=false);
    Q_INVOKABLE bool useBundle(QUrl file,bool replace,QString expected);
    Q_INVOKABLE bool manage(QString action,QUrl source,QUrl destination,QString name,QString expected={});
    Q_INVOKABLE QString exportNote(QUrl parent,QVariantList chapters={});
    Q_INVOKABLE QVariantMap inspect(QString pid) const;
    Q_INVOKABLE QVariantList backlinks(QString pid) const;
    Q_INVOKABLE QString pasteImage();
    Q_INVOKABLE QVariantList search(QString query) const;
    Q_INVOKABLE QVariantList sources() const;
    Q_INVOKABLE QVariantList allFragments() const;
    QVariantMap reader() const;
    Q_INVOKABLE void select(QString doc);
    Q_INVOKABLE bool apply(QString action, QVariantMap args);
    Q_INVOKABLE void undo(bool redo);
    Q_INVOKABLE void go(int page);
    Q_INVOKABLE double ratioFor(int n){return pdf->pageRatio(n);}
    Q_INVOKABLE QVariantList matches(int n,QString query){return pdf->matches(n,query);}
    Q_INVOKABLE QUrl asset(QString name) const;
    Q_INVOKABLE QString extract(double x,double y,double w,double h);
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
    void createdCard();
    void changed();
    void pageChanged();
    void notice(QString message);
    void failed(QString message);
    void reveal(QString placement);
};
