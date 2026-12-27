#pragma once
#include <QGuiApplication>
#include <QWindow>
#include <QScreen>
#include <QSettings>
#include <QTimer>
#include <QCryptographicHash>
#include <QCursor>
#include <QPointer>
#include <QVariantList>
#include <QVariantMap>
#include <QColor>
#ifdef Q_OS_WIN
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#endif

// All positions are relative to *one* screen's availableGeometry(). On Windows
// the screen origins are native desktop offsets, its extents are DIPs. Never
// multiply a virtual desktop position by the window's device pixel ratio.
namespace Placement {
inline QRect fit(QRect work, QMargins frame, QSize preferred, QPoint offset, bool center){
    auto space=work.marginsRemoved(frame);
    auto size=preferred.boundedTo(space.size()).expandedTo({1,1});
    auto room=space.size()-size;
    if(center)offset={room.width()/2,room.height()/2};
    return {space.topLeft()+QPoint(qBound(0,offset.x(),qMax(0,room.width())),
                                 qBound(0,offset.y(),qMax(0,room.height()))),size};
}
inline QString screenId(QScreen *s){
    // Equal monitor model names are common. Match serials when available and
    // disambiguate duplicate EDIDs with the virtual origin, never a list index.
    auto identity=[](QScreen *screen){
        return screen->manufacturer()+"|"+screen->name()+"|"+screen->serialNumber();
    };
    auto id=identity(s);
    for(auto other:QGuiApplication::screens())if(other!=s&&identity(other)==id){
        auto pos=s->geometry().topLeft();
        id+=QString("@%1,%2").arg(pos.x()).arg(pos.y());break;
    }
    return QString::fromLatin1(QCryptographicHash::hash(id.toUtf8(),QCryptographicHash::Sha256).toHex());
}
inline QScreen *findScreen(QString name,QScreen *fallback){
    for(auto s:QGuiApplication::screens())if(!name.isEmpty()&&screenId(s)==name)return s;
    return fallback?fallback:QGuiApplication::primaryScreen();
}
}

class WindowPlacement : public QObject {
    Q_OBJECT
    struct State {
        QString screen;
        QPoint offset;
        QSize size;
        bool maximized=false;
    };
    QWindow *window;
    QString prefix;
    bool initialized=false, beforeMax=false, transitioning=false, lost=false;
    State normal;
    // Keep the previous screen until a pending layout transition settles.
    QPointer<QScreen> previousScreen;
    QTimer settle, refresh;
    void remember(){
        if(!initialized||transitioning||!window->isVisible()||window->windowState()!=Qt::WindowNoState)return;
        auto s=window->screen();
        if(!s||!QGuiApplication::screens().contains(s))return;
        previousScreen=s;
        normal={Placement::screenId(s),window->framePosition()-s->availableGeometry().topLeft(),window->size(),false};
    }
    void persist(){
        remember();
        if(!initialized)return;
        if(window->isVisible()&&window->screen()&&window->windowState()==Qt::WindowMaximized){
            previousScreen=window->screen();
            normal.screen=Placement::screenId(window->screen());
        }
        QSettings prefs;
        prefs.setValue(prefix+"screen",normal.screen);
        prefs.setValue(prefix+"offset",normal.offset);
        prefs.setValue(prefix+"size",normal.size);
        prefs.setValue(prefix+"max",normal.maximized);
    }
    void place(QScreen *s,bool center=false){
        if(!s)return;
        previousScreen=s;
        if(window->screen()!=s)window->setScreen(s);
        window->create();
        window->setGeometry(Placement::fit(s->availableGeometry(),window->frameMargins(),
                                           normal.size,normal.offset,center));
    }
    void repair(){
        if(!initialized||!window->isVisible()||window->windowState()==Qt::WindowMinimized)return;
        auto s=window->screen();
        if(!s||!QGuiApplication::screens().contains(s))s=QGuiApplication::primaryScreen();
        if(!s)return;
        const auto state=window->windowState();
        const bool full=state==Qt::WindowFullScreen;
        const bool maximized=state==Qt::WindowMaximized;
        const auto bounds=full?s->geometry():s->availableGeometry();
        if(!lost){
            if(full&&window->geometry()==bounds)return;
            // Windows owns the nonclient margins and taskbar exclusion for a
            // maximized window. Its client area excludes the native caption.
            if(maximized&&bounds.contains(window->geometry().center()))return;
            if(!full&&!maximized&&bounds.contains(window->frameGeometry()))return;
        }
        transitioning=true;
        if(full||maximized)window->showNormal();
        place(s,lost);
        lost=false;
        if(full)window->showFullScreen();
        else if(maximized)window->showMaximized();
        transitioning=false;
        remember();
    }
    void watch(QScreen *s){
        auto schedule=[this,s]{if(window->screen()==s)refresh.start();};
        connect(s,&QScreen::geometryChanged,this,schedule);
        connect(s,&QScreen::availableGeometryChanged,this,schedule);
        connect(s,&QScreen::logicalDotsPerInchChanged,this,schedule);
    }
public:
    WindowPlacement(QWindow *w,QString key,QSize initial):QObject(w),window(w),prefix("window/"+key+"/"){
        QSettings prefs;
        normal={prefs.value(prefix+"screen").toString(),prefs.value(prefix+"offset").toPoint(),
                prefs.value(prefix+"size",initial).toSize().expandedTo(w->minimumSize()),prefs.value(prefix+"max",false).toBool()};
        settle.setSingleShot(true);settle.setInterval(220);
        refresh.setSingleShot(true);refresh.setInterval(140);
        connect(&settle,&QTimer::timeout,this,&WindowPlacement::persist);
        connect(&refresh,&QTimer::timeout,this,&WindowPlacement::repair);
        for(auto s:QGuiApplication::screens())watch(s);
        connect(qGuiApp,&QGuiApplication::screenAdded,this,&WindowPlacement::watch);
        connect(qGuiApp,&QGuiApplication::screenRemoved,this,[this](QScreen *s){
            if(s==window->screen()||previousScreen==s||Placement::screenId(s)==normal.screen){lost=true;refresh.start();}
        });
        connect(w,&QWindow::screenChanged,this,[this]{
            if(!initialized||transitioning)return;
            if(window->windowState()!=Qt::WindowNoState)refresh.start();
            settle.start();
        });
        auto moved=[this]{if(!transitioning)settle.start();};
        connect(w,&QWindow::xChanged,this,moved);connect(w,&QWindow::yChanged,this,moved);
        connect(w,&QWindow::widthChanged,this,moved);connect(w,&QWindow::heightChanged,this,moved);
        connect(w,&QWindow::windowStateChanged,this,[this](Qt::WindowState state){
            if(!initialized||transitioning||state==Qt::WindowMinimized)return;
            if(state!=Qt::WindowFullScreen)normal.maximized=state==Qt::WindowMaximized;
            if(lost||state==Qt::WindowNoState)refresh.start();
            settle.start();
        });
        connect(w,&QWindow::visibleChanged,this,[this](bool v){if(!v)persist();});
    }
    Q_INVOKABLE void showOn(QWindow *origin){
        // The QML Window.screen object is a QQuickScreenInfo wrapper, not a
        // QScreen pointer. Resolve the actual screen on this side of the API.
        auto fallback=origin?origin->screen():QGuiApplication::screenAt(QCursor::pos());
        auto s=Placement::findScreen(normal.screen,fallback);
        transitioning=true;
        place(s,!s||normal.screen!=Placement::screenId(s));
        initialized=true;lost=false;
        if(normal.maximized)window->showMaximized();else window->showNormal();
        transitioning=false;
        refresh.start();
    }
    Q_INVOKABLE void toggle(){
        if(!initialized)return;
        if(window->windowState()!=Qt::WindowFullScreen){
            remember();
            beforeMax=window->windowState()==Qt::WindowMaximized;
            window->showFullScreen();
        }else{
            auto s=window->screen();
            transitioning=true;
            if(beforeMax)window->showMaximized();
            else{
                window->showNormal();
                place(s,!s||Placement::screenId(s)!=normal.screen);
            }
            normal.maximized=beforeMax;
            transitioning=false;
        }
        refresh.start();
    }
};

class Desktop : public QObject {
    Q_OBJECT
public:
    Q_INVOKABLE QObject *attach(QWindow *window,bool reader){
        return new WindowPlacement(window,reader?"pdf":"main",reader?QSize(760,940):QSize(1480,950));
    }
    // Sync native Windows 10/11 titlebar chrome with app dark/light mode via dynamic dwmapi.dll lookup.
    Q_INVOKABLE void syncTitleBar(QWindow *window,
                                  bool dark,
                                  const QColor &captionColor = QColor(),
                                  const QColor &textColor = QColor(),
                                  const QColor &borderColor = QColor()) const {
#ifdef Q_OS_WIN
        if(!window)return;
        HWND hwnd=reinterpret_cast<HWND>(window->winId());
        if(!hwnd)return;
        using DwmSetAttrFn=HRESULT (WINAPI *)(HWND,DWORD,LPCVOID,DWORD);
        static DwmSetAttrFn fn=[]() -> DwmSetAttrFn {
            HMODULE mod=LoadLibraryW(L"dwmapi.dll");
            if(!mod)return nullptr;
            return reinterpret_cast<DwmSetAttrFn>(GetProcAddress(mod,"DwmSetWindowAttribute"));
        }();
        if(!fn)return;
        const BOOL useDark=dark?TRUE:FALSE;
        constexpr DWORD kDarkMode=20;
        constexpr DWORD kDarkModeLegacy=19;
        if(FAILED(fn(hwnd,kDarkMode,&useDark,sizeof(useDark)))){
            fn(hwnd,kDarkModeLegacy,&useDark,sizeof(useDark));
        }
        auto applyColor=[&](DWORD attr,const QColor &c){
            if(!c.isValid())return;
            const COLORREF cr=RGB(c.red(),c.green(),c.blue());
            fn(hwnd,attr,&cr,sizeof(cr));
        };
        constexpr DWORD kBorderColor=34;
        constexpr DWORD kCaptionColor=35;
        constexpr DWORD kTextColor=36;
        applyColor(kCaptionColor,captionColor);
        applyColor(kTextColor,textColor);
        applyColor(kBorderColor,borderColor);
#else
        Q_UNUSED(window);Q_UNUSED(dark);Q_UNUSED(captionColor);Q_UNUSED(textColor);Q_UNUSED(borderColor);
#endif
    }
    // 多碎片窗口：把新窗口放到锚点窗口左侧（同一屏幕可用区域内），并在遇到已打开窗口时继续向左错开。
    Q_INVOKABLE QVariantMap fragmentLeft(QWindow *anchor,qreal width,qreal height,qreal gap,QVariantList taken){
        auto screen=anchor&&anchor->screen()?anchor->screen():QGuiApplication::primaryScreen();
        if(!screen)return {};
        const QRect avail=screen->availableGeometry();
        const QRect frame=anchor?anchor->frameGeometry():avail;
        const int w=qBound(360,int(width),avail.width());
        const int h=qBound(400,int(height),avail.height());
        const int step=w+int(gap);
        int x=frame.left()-step;
        int y=frame.top();
        auto hits=[&](int px){
            const QRect probe(px,y,w,h);
            for(const auto &v:taken){
                const auto r=v.toMap();
                const QRect other(r["x"].toInt(),r["y"].toInt(),r["width"].toInt(),r["height"].toInt());
                if(probe.intersects(other.adjusted(-2,-2,2,2)))return true;
            }
            return false;
        };
        for(int guard=0;guard<24&&x>avail.left()&&hits(x);++guard)x-=step;
        if(x<avail.left())x=avail.left();
        y=qBound(avail.top(),y,qMax(avail.top(),avail.bottom()-h+1));
        return QVariantMap{{"x",x},{"y",y},{"width",w},{"height",h}};
    }
};
