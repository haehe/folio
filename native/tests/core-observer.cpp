// Test-only Qt plugin. Installed exclusively in a private copy of the program.
#include <QtGui/QGenericPlugin>
#include <QtCore/QAbstractNativeEventFilter>
#include <QCoreApplication>
#include <QQuickWindow>
#include <QSGRendererInterface>
#include <QQuickItem>
#include <QQmlContext>
#include <QQmlEngine>
#include <QJSValue>
#include <QSettings>
#include <QTimer>
#include <QFile>
#include <QDir>
#include <QJsonDocument>
#include <QPointer>
#include <QDateTime>
#include <QTest>
#include <qpa/qwindowsysteminterface.h>
#include <windows.h>
static QFile *events;
static void trace(QString text){
    if(!events)return;
    auto line=QByteArray::number(QDateTime::currentMSecsSinceEpoch())+" "+QByteArray::number(GetCurrentThreadId())+" "+text.toUtf8()+'\n';
    events->write(line);events->flush();
}
static HANDLE fault=INVALID_HANDLE_VALUE;
static void frame(DWORD64 addr){
    MEMORY_BASIC_INFORMATION m{};
    if(!VirtualQuery((void*)addr,&m,sizeof(m)))return;
    char name[1024]={},line[1250];
    GetModuleFileNameA((HMODULE)m.AllocationBase,name,sizeof(name));
    const char *base=strrchr(name,'\\');
    int n=snprintf(line,sizeof(line),"%s+0x%llx\n",base?base+1:name,(unsigned long long)(addr-(DWORD64)m.AllocationBase));
    DWORD written;WriteFile(fault,line,n,&written,nullptr);
}
static LONG WINAPI unhandled(EXCEPTION_POINTERS *p){
    CONTEXT c=*p->ContextRecord;
    char msg[128];
    auto n=snprintf(msg,sizeof(msg),"%s 0x%lx thread=%lu\n",p->ExceptionRecord->ExceptionCode==0xe0421011?"INJECTED":"UNHANDLED",
                    p->ExceptionRecord->ExceptionCode,GetCurrentThreadId());
    DWORD written;WriteFile(fault,msg,n,&written,nullptr);
    for(int i=0;c.Rip&&i<48;i++){
        frame(c.Rip);DWORD64 image=0;
        auto info=RtlLookupFunctionEntry(c.Rip,&image,nullptr);
        if(!info){if(!ReadProcessMemory(GetCurrentProcess(),(void*)c.Rsp,&c.Rip,sizeof(c.Rip),nullptr))break;c.Rsp+=8;continue;}
        PVOID data=nullptr;DWORD64 estab=0;
        RtlVirtualUnwind(UNW_FLAG_NHANDLER,image,c.Rip,info,&c,&data,&estab,nullptr);
    }
    FlushFileBuffers(fault);return EXCEPTION_CONTINUE_SEARCH;
}
static QQuickItem *lookup(QQuickItem *root,QString id){
    if(root->objectName()==id)return root;
    QQuickItem *hidden=nullptr;
    for(auto child:root->childItems())if(auto r=lookup(child,id)){
        if(r->isVisible())return r;
        if(!hidden)hidden=r;
    }
    return hidden;
}
static void require(bool ok,QString text){if(!ok)throw std::runtime_error(text.toStdString());}
static void replay(QQuickWindow*,QObject*);
class Observer:public QObject,public QAbstractNativeEventFilter{
    Q_OBJECT
    QPointer<QQuickWindow> main;
    QPointer<QObject> store;
    QPointer<QQuickItem> editor,title,body;
    QString previous,lastFrame;
    const bool frames=qEnvironmentVariableIsSet("FOLIO_FRAME_TRACE");
    void frameState(){
        if(!frames||!main||!store||!main->property("scatter").toBool())return;
        auto board=lookup(main->contentItem(),"board");
        auto field=lookup(main->contentItem(),"frameName");
        if(!board)return;
        auto chosen=board->property("chosenIds");
        if(chosen.metaType().id()==qMetaTypeId<QJSValue>())chosen=chosen.value<QJSValue>().toVariant();
        auto snapshot=QVariantMap{{"selected",board->property("selected")},{"chosen",chosen},
            {"name",field&&field->isVisible()?field->property("text"):QVariant{}}};
        auto label=QString::fromUtf8(QJsonDocument::fromVariant(snapshot).toJson(QJsonDocument::Compact));
        if(lastFrame!=label){trace("board "+label);lastFrame=label;}
    }
    int iteration=0;
    void dispatchDeletes(int ms,QString origin){
        QTimer::singleShot(ms,main,[this,origin,ms]{
            trace("drain deferred deletes "+origin+" delay="+QString::number(ms));
            QCoreApplication::sendPostedEvents(nullptr,QEvent::DeferredDelete);
            if(main)if(auto engine=QQmlEngine::contextForObject(main))engine->engine()->collectGarbage();
            inspect();
        });
    }
    void track(QPointer<QQuickItem> &old,const QString &name){
        auto current=lookup(main->contentItem(),name);
        if(!current||old==current)return;
        old=current;
        auto label=name+"@"+QString::number(quintptr(current),16);
        trace("mounted "+label);
        connect(current,&QObject::destroyed,this,[label]{trace("destroyed "+label);});
        connect(current,&QQuickItem::visibleChanged,this,[current,label]{trace("visibility "+label+" "+QString::number(current->isVisible()));});
    }
public slots:
    void inspect(){
        if(!main||!store)return;
        frameState();
        track(editor,"editor");track(title,"titleField");track(body,"bodyField");
        auto focus=main->activeFocusItem();
        auto folder=store->property("folder").toString();
        QString state=QString("focus=%1 editor=%2 title=%3 bodySize=%4 queued=%5 stale=%6 draft=%7")
          .arg(focus?focus->objectName():"-").arg(editor&&editor->isVisible())
          .arg(title?title->property("text").toString():"-").arg(body?body->property("text").toString().size():-1)
          .arg(store->property("queued").toInt()).arg(store->property("stale").toBool()).arg(QFileInfo::exists(folder+"/.chenxi/native-draft.json"));
        state+=" activeWindow="+QString::number(QGuiApplication::focusWindow()==main);
        if(state!=previous){trace(state);previous=state;}
    }
    void changed(){
        if(!store)return;
        auto view=store->property("view").toMap();
        auto folder=store->property("folder").toString();
        auto index=folder+"/.chenxi/index.json";
        if(frames&&main&&main->property("scatter").toBool()){
            trace("frames "+QString::fromUtf8(QJsonDocument::fromVariant(view["frames"]).toJson(QJsonDocument::Compact)));
            if(view["frames"].toList().size()&&!QFile::exists("first-frame.json"))QFile::copy(index,"first-frame.json");
        }
        QFile f(index);int disk=-1;
        if(f.open(QIODevice::ReadOnly))disk=QJsonDocument::fromJson(f.readAll()).object()["segments"].toObject().size();
        trace(QString("model folder=%1 doc=%2 count=%3 indexSegments=%4 pending=%5").arg(QFileInfo(folder).fileName(),view["id"].toString())
              .arg(view["items"].toList().size()).arg(disk).arg(QFileInfo::exists(folder+"/.chenxi/.pending.json")));
    }
    void error(QString message){
        trace("failed "+message+" unwinding="+QString::number(std::uncaught_exceptions()));
        if(qEnvironmentVariable("FOLIO_CASE").startsWith("unwind-"))qWarning()<<"Session error"<<message;
        if(!store)return;
        auto root=store->property("folder").toString();
        QStringList probes;
        for(const auto name:{"concepts","documents",".chenxi",".chenxi/index.json",".chenxi/.write-lock",".chenxi/.pending.json"}){
            auto path=QDir::toNativeSeparators(root+"/"+name);
            auto attributes=GetFileAttributesW(reinterpret_cast<LPCWSTR>(path.utf16()));
            auto err=attributes==INVALID_FILE_ATTRIBUTES?GetLastError():0;
            probes.append(QString("%1 attr=%2 err=%3").arg(name).arg(attributes).arg(err));
        }
        trace("at failure "+probes.join(" "));
    }
    void library(){
        trace("libraryChanged");changed();
        if(!main||!qEnvironmentVariable("FOLIO_INJECT").startsWith("reload-"))return;
        if(qEnvironmentVariable("FOLIO_INJECT")=="reload-collect"){
            const int sequence[]={0,2,7,12,17,25,32,50};
            dispatchDeletes(sequence[iteration++%8],"after reload");
            return;
        }
        connect(main,&QQuickWindow::activeFocusItemChanged,this,[this]{
            if(!main||!main->activeFocusItem()||main->activeFocusItem()->objectName()!="titleField")return;
            auto mode=qEnvironmentVariable("FOLIO_INJECT");
            if(mode=="reload-abrupt"){
                trace("inject abrupt stop inside activeFocusItemChanged");
                // Controlled failure in this process only. Record its own live
                // call stack and exit without entering Qt teardown.
                CONTEXT c{};RtlCaptureContext(&c);
                EXCEPTION_RECORD record{};record.ExceptionCode=0xe0421011;
                EXCEPTION_POINTERS test{&record,&c};
                unhandled(&test);
                TerminateProcess(GetCurrentProcess(),record.ExceptionCode);
            }
            if(mode=="reload-close"||mode=="reload-exit"){
                trace("inject pending "+mode);
                QTimer::singleShot(0,main,[this,mode]{
                    trace("inject now "+mode);
                    if(mode=="reload-close")main->close();else QCoreApplication::exit(37);
                });
            }
        });
    }
    void connectMain(){
        for(auto window:QGuiApplication::topLevelWindows()){
            auto w=qobject_cast<QQuickWindow *>(window);
            auto ctx=w?QQmlEngine::contextForObject(w):nullptr;
            if(!ctx)continue;
            store=ctx->contextProperty("store").value<QObject*>();
            if(!store)continue;
            main=w;break;
        }
        if(!main){QTimer::singleShot(30,this,&Observer::connectMain);return;}
        trace("main acquired");
        // The historical package may have different window and loader
        // lifetimes. Inspect the actual QML linked into the copied EXE.
        if(qEnvironmentVariable("FOLIO_INJECT")=="reload-inspect"){
            QDir resources(":/qml");
            QDir().mkdir("embedded");
            for(const auto &name:resources.entryList({"*.qml"},QDir::Files)){
                QFile f(resources.filePath(name));
                if(f.copy("embedded/"+name))trace("embedded "+name);
            }
        }
        trace("renderer api="+QString::number(main->rendererInterface()->graphicsApi()));
        connect(main,&QQuickWindow::sceneGraphError,this,[](auto error,const QString &msg){trace("renderer error="+QString::number(error)+" "+msg);});
        connect(main,&QQuickWindow::closing,[]{trace("window closing");});
        connect(main,&QObject::destroyed,this,[]{trace("main destroyed");});
        connect(store,&QObject::destroyed,this,[]{trace("session destroyed");});
        connect(store,SIGNAL(failed(QString)),this,SLOT(error(QString)));
        connect(store,SIGNAL(libraryChanged()),this,SLOT(library()));
        connect(store,SIGNAL(changed()),this,SLOT(changed()));
        connect(store,SIGNAL(diskChanged()),this,SLOT(inspect()));
        connect(main,&QWindow::visibleChanged,this,[](bool v){trace("window visible="+QString::number(v));});
        if(qEnvironmentVariable("FOLIO_INJECT")=="reload-collect"){
            connect(main,&QQuickWindow::activeFocusItemChanged,this,[this]{
                if(!main||!main->activeFocusItem())return;
                const auto name=main->activeFocusItem()->objectName();
                if(name!="titleField"&&name!="newCard")return;
                trace("focus during dispatch "+name);
                inspect();
                dispatchDeletes((iteration*7)%29,"after "+name);
            });
        }
        changed();
        auto timer=new QTimer(this);
        connect(timer,&QTimer::timeout,this,&Observer::inspect);
        timer->start(40);
        if(qEnvironmentVariableIsSet("FOLIO_CASE")){
            QTimer::singleShot(500,this,[this]{
                try{replay(main,store);trace("driver exit 0");QCoreApplication::exit(0);}
                catch(std::exception &e){trace("driver failed "+QString::fromUtf8(e.what()));changed();
                    if(main)main->grabWindow().save("failure.png");QCoreApplication::exit(1);}
            });
        }
    }
public:
    Observer(){
        QSettings::setDefaultFormat(QSettings::IniFormat);
        QSettings::setPath(QSettings::IniFormat,QSettings::UserScope,QDir::currentPath()+"/settings");
        events=new QFile("events.log");events->open(QIODevice::WriteOnly|QIODevice::NewOnly);
        fault=CreateFileW(L"fault.log",GENERIC_WRITE,FILE_SHARE_READ,nullptr,CREATE_NEW,0,nullptr);
        SetUnhandledExceptionFilter(unhandled);
        trace("start pid="+QString::number(GetCurrentProcessId()));
        qApp->installNativeEventFilter(this);
        qApp->installEventFilter(this);
        connect(qApp,&QCoreApplication::aboutToQuit,this,[]{
            trace("aboutToQuit");
            void *bt[30];auto n=CaptureStackBackTrace(0,30,bt,nullptr);
            for(int i=0;i<n;i++)frame((DWORD64)bt[i]);
        });
        connect(qGuiApp,&QGuiApplication::lastWindowClosed,this,[]{trace("lastWindowClosed");});
        QTimer::singleShot(10,this,&Observer::connectMain);
    }
    bool nativeEventFilter(const QByteArray &,void *message,qintptr *)override{
        auto msg=(MSG*)message;
        if(msg->message==WM_CLOSE||msg->message==WM_QUIT||msg->message==WM_DESTROY)trace("native "+QString::number(msg->message));
        return false;
    }
    bool eventFilter(QObject *o,QEvent *e)override{
        if(e->type()==QEvent::Close||e->type()==QEvent::Quit||((e->type()==QEvent::WindowDeactivate||e->type()==QEvent::WindowActivate)&&qobject_cast<QWindow*>(o)))
            trace("event "+QString::number(e->type())+" "+o->metaObject()->className());
        if(o==main&&(e->type()==QEvent::MouseButtonPress||e->type()==QEvent::MouseButtonRelease||e->type()==QEvent::KeyPress)){
            trace("input "+QString::number(e->type()));
            if(frames&&e->type()==QEvent::MouseButtonPress&&main&&main->property("scatter").toBool()){
                auto ev=static_cast<QMouseEvent*>(e);
                auto pt=ev->position();
                QStringList items;
                for(auto current=main->contentItem();current;){
                    auto hit=current->childAt(pt.x(),pt.y());
                    if(!hit)break;
                    pt=hit->mapFromItem(current,pt);
                    items.append(hit->objectName().isEmpty()?hit->metaObject()->className():hit->objectName());
                    current=hit;
                }
                trace(QString("press %1,%2 modifiers=%3 ").arg(ev->position().x()).arg(ev->position().y()).arg(int(ev->modifiers()))+items.join("/"));
                frameState();
            }
        }
        return false;
    }
};
class AuditPlugin:public QGenericPlugin{
    Q_OBJECT
    Q_PLUGIN_METADATA(IID QGenericPluginFactoryInterface_iid FILE "plugin.json")
public:
    QObject *create(const QString &name,const QString &)override{
        if(name!="folioaudit"||!qEnvironmentVariableIsSet("FOLIO_AUDIT")||
            (!QDir::currentPath().contains("/out/pair-core/incident-")&&!QDir::currentPath().contains("/out/pair-core/qa/interaction-")))return nullptr;
        return new Observer;
    }
};
#include "core-replay.h"
#include "core-observer.moc"
