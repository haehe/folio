#include <QGuiApplication>
#include <QQmlApplicationEngine>
#include <QQmlContext>
#include <QQuickStyle>
#include <QQuickWindow>
#include <QIcon>
#include <QFontDatabase>
#include <QTimer>
#include <QSettings>
#include <QStandardPaths>
#include <QCryptographicHash>
#include "session.h"
#include "windowplacement.h"
#include "author.h"
#include "gateway.h"
#include "companion.h"
#include "services.h"
#include "ai_service.h"
#include "capabilities_host.h"
#include "graph_view.h"
#include <QElapsedTimer>
#include <QEvent>
#ifdef FOLIO_CHECK
#include "tests/smoke.h"
#endif
#ifdef Q_OS_WIN
#include <windows.h>
#endif

// Opt-in diagnostics only. Do not log paths, titles, field values or keys.
class WindowEvents final : public QObject {
    QElapsedTimer elapsed;
public:
    explicit WindowEvents(QGuiApplication *app):QObject(app){
        elapsed.start();
        app->installEventFilter(this);
        connect(app,&QGuiApplication::lastWindowClosed,this,[this]{
            for(auto w:QGuiApplication::topLevelWindows())
                qInfo()<<"last-window state"<<elapsed.elapsed()<<w->objectName()<<w->visibility()<<w->isVisible();
        });
    }
    bool eventFilter(QObject *receiver,QEvent *event) override {
        if(event->type()==QEvent::Quit)qInfo()<<"Quit delivered"<<elapsed.elapsed();
        if(event->type()==QEvent::Close||event->type()==QEvent::Show||event->type()==QEvent::Hide){
            if(auto window=qobject_cast<QWindow*>(receiver))
                qInfo()<<"window"<<elapsed.elapsed()<<window->objectName()<<event->type()<<window->isVisible();
        }
        return false;
    }
};

int main(int argc,char **argv) {
    QGuiApplication app(argc,argv);
    if(qEnvironmentVariableIsSet("FOLIO_TEST_LIFECYCLE"))new WindowEvents(&app);
#ifdef Q_OS_WIN
    QFontDatabase::addApplicationFallbackFontFamily(QChar::Script_Han,QStringLiteral("Microsoft YaHei UI"));
#endif
    app.setOrganizationName("Shixu");
    app.setApplicationName("FolioNative");
#ifdef FOLIO_CHECK
    app.setApplicationName("FolioNativeCheck");
#endif
    // Installed builds store user profile/settings under %APPDATA% and default vault under Documents/Tessera/Sample.
    // Portable builds, local test copies, and isolated test processes keep everything self-contained beside the EXE.
    QSettings::setDefaultFormat(QSettings::IniFormat);
#ifdef FOLIO_CHECK
    const bool installedMode = false;
#else
    const bool installedMode = QFileInfo::exists(app.applicationDirPath() + "/installed.marker");
#endif
    QString profileDir = app.applicationDirPath() + "/profile";
    if (installedMode) {
        profileDir = QStandardPaths::writableLocation(QStandardPaths::AppDataLocation) + "/profile";
        QDir().mkpath(profileDir);
    }
    QSettings::setPath(QSettings::IniFormat, QSettings::UserScope, profileDir);
    app.setWindowIcon(QIcon(":/brand.svg"));
    QQuickStyle::setStyle("Basic");
    auto args=app.arguments();
    QString base=app.applicationDirPath();
    QString folder = installedMode
        ? (QStandardPaths::writableLocation(QStandardPaths::AppDataLocation) + "/Tutorial")
        : (QFileInfo::exists(base + "/Sample/.chenxi/native-sample") ? (base + "/Sample") : (base + "/Tutorial"));
    const QString builtInTemplate = QFileInfo::exists(base + "/tutorial/.chenxi/native-sample")
        ? (base + "/tutorial")
        : (base + "/seed");
    const auto lastKey="launch/"+QString::fromLatin1(QCryptographicHash::hash(base.toUtf8(),QCryptographicHash::Sha256).toHex());
    try {
        QVariantMap wakeup;
        if(args.filter("--companion-action=").size()){
            folder=Companion::wakeup(args,wakeup);
            if(folder.isEmpty())throw std::runtime_error("Unknown companion action or unregistered sample");
        }else if(args.size()==3 && args[1]=="--vault")folder=args[2];
        else if(args.size()==4 && args[1]=="--copy"){
            folder=args[3];folio::Vault::copy(args[2],folder);
        } else if(args.size()==1){
            auto last=QSettings().value(lastKey).toString();
            if(!last.isEmpty()&&QFileInfo::exists(last+"/.chenxi/native-sample"))folder=last;
            if(!QFileInfo::exists(folder)){
                if(installedMode)QDir().mkpath(QFileInfo(folder).absolutePath());
                folio::Vault::copy(builtInTemplate,folder);
            }
        } else throw std::runtime_error("Folio.exe [--vault copy | --copy source newFolder]");
        std::unique_ptr<Session> owner;
        std::unique_ptr<Gateway> bridge;
        Author author;
        std::unique_ptr<Services> services;
        std::unique_ptr<AiService> aiService;
        std::unique_ptr<CapabilitiesHost> capabilities;
        std::unique_ptr<Companion> companion;
        Desktop desktop;
        QQmlApplicationEngine engine;
        engine.rootContext()->setContextProperty("desktopWindows",&desktop);
        auto pdf=new Pdf;
        engine.addImageProvider("pdf",pdf);
        auto graphics=new Graphics;
        engine.addImageProvider("graphic",graphics);
        engine.rootContext()->setContextProperty("graphicMetrics",graphics);
        owner=std::make_unique<Session>(folder,pdf);
        auto &session=*owner;
        session.setRules(&author);
        services=std::make_unique<Services>(session,author);
        engine.rootContext()->setContextProperty("services",services.get());
        aiService=std::make_unique<AiService>(session);
        engine.rootContext()->setContextProperty("ai",aiService.get());
        capabilities=std::make_unique<CapabilitiesHost>(services->worker());
        engine.rootContext()->setContextProperty("capabilities",capabilities.get());
        companion=std::make_unique<Companion>(session);
        engine.rootContext()->setContextProperty("pet",companion.get());
        engine.rootContext()->setContextProperty("wakeRequest",wakeup);
        bridge=std::make_unique<Gateway>(session);
        QObject::connect(&session,&Session::libraryChanged,bridge.get(),&Gateway::stop);
        if(args.size()==1)QObject::connect(&session,&Session::libraryChanged,&session,[&]{QSettings().setValue(lastKey,session.folder());});
        engine.rootContext()->setContextProperty("gateway",bridge.get());
        engine.rootContext()->setContextProperty("store",&session);
        engine.rootContext()->setContextProperty("author",&author);
        QObject::connect(&author,&Author::rejected,&session,&Session::failed);
        bool reduced=false;
#ifdef Q_OS_WIN
        BOOL animate=TRUE;
        if(SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION,0,&animate,0))reduced=!animate;
#endif
        engine.rootContext()->setContextProperty("reduceMotion",reduced);
        #ifdef FOLIO_CHECK
        engine.rootContext()->setContextProperty("testing",true);
#else
        engine.rootContext()->setContextProperty("testing",false);
#endif
        qmlRegisterType<GraphCanvas>("Folio.Graph",1,0,"GraphCanvas");
        engine.load(QUrl("qrc:/qml/Main.qml"));
        if(engine.rootObjects().isEmpty())return 2;
        if(qEnvironmentVariableIsSet("FOLIO_TEST_LIFECYCLE")){
            // No paths, document titles or user content in the test trace.
            QObject::connect(&session,&Session::libraryChanged,[]{qInfo("Library changed");});
            QObject::connect(&app,&QGuiApplication::lastWindowClosed,[]{qInfo("Last window closed");});
            QObject::connect(&app,&QCoreApplication::aboutToQuit,[]{qInfo("Event loop stopping");});
            if(auto mainWindow=qobject_cast<QQuickWindow*>(engine.rootObjects().first())){
                QObject::connect(mainWindow,&QQuickWindow::closing,[]{qInfo("Close requested");});
                QObject::connect(mainWindow,&QQuickWindow::sceneGraphError,[]{qWarning("Scene graph failed");});
            }
        }
#ifdef FOLIO_CHECK
        auto window=qobject_cast<QQuickWindow*>(engine.rootObjects().first());
        QTimer::singleShot(250,[&]{runChecks(window,session);});
#endif
        return app.exec();
    }catch(const std::exception &e){
        qCritical("%s",e.what());
#if defined(Q_OS_WIN) && !defined(FOLIO_CHECK)
        MessageBoxW(nullptr,QString::fromUtf8(e.what()).toStdWString().c_str(),L"嵌念 · Tessera",MB_ICONERROR);
#endif
        return 1;
    }
}
