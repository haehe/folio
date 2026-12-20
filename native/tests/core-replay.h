#include <QTemporaryDir>
#include <QDirIterator>
#include <QInputMethodEvent>
#include <QJsonArray>
#include <QCryptographicHash>
// Use only Qt's public meta-object API so old EXEs do not need to be relinked.
struct StoreAdapter {
    QObject *p;
    QVariant property(const char *name){return p->property(name);}
    QVariantMap view(){return property("view").toMap();}
    QVariantMap reader(){return property("reader").toMap();}
    bool ocrAvailable(){return property("ocrAvailable").toBool();}
    int queued(){return property("queued").toInt();}
    QString folder(){return property("folder").toString();}
    void select(QString doc){require(QMetaObject::invokeMethod(p,"select",doc),"select invocation");}
    void go(int page){require(QMetaObject::invokeMethod(p,"go",page),"go invocation");}
    QVariantList matches(int page,QString text){
        QVariantList hits;
        require(QMetaObject::invokeMethod(p,"matches",qReturnArg(hits),page,text),"matches invocation");
        return hits;
    }
    bool manage(QString op,QUrl source,QUrl dest,QString name){
        bool ok=false;
        require(QMetaObject::invokeMethod(p,"manage",qReturnArg(ok),op,source,dest,name),"manage invocation");
        return ok;
    }
    bool apply(QString op,QVariantMap data){
        bool ok=false;
        require(QMetaObject::invokeMethod(p,"apply",qReturnArg(ok),op,data),"apply invocation");
        return ok;
    }
};
#include "core-soak.h"
static void replay(QQuickWindow *w,QObject *object){
    StoreAdapter s{object};
    auto scenario=qEnvironmentVariable("FOLIO_CASE");
    if(scenario=="soak"){exerciseLibrary(s,w);return;}
    auto parts=[&]{return s.view()["items"].toList();};
    auto get=[&](QString id){
        auto item=lookup(w->contentItem(),id);
        require(item,"missing "+id);return item;
    };
    auto state=[&](QString action){
        auto f=w->activeFocusItem();
        auto t=lookup(w->contentItem(),"titleField");
        auto b=lookup(w->contentItem(),"bodyField");
        auto folder=s.folder();
        int blocks=0;
        for(auto name:QDir(folder+"/documents").entryList({"*.md"},QDir::Files)){
            QFile file(folder+"/documents/"+name);
            if(file.open(QIODevice::ReadOnly))blocks+=file.readAll().count("<!-- chenxi:block ");
        }
        auto drafts=QDir(folder+"/.chenxi").entryList({"native-draft*.json"},QDir::Files);
        trace(QString("%1 focus=%2 mounted=%3 visible=%4 title=%5 length=%6 model=%7 diskBlocks=%8 drafts=%9 pending=%10")
              .arg(action,f?f->objectName():"-").arg(b!=nullptr).arg(b&&b->isVisible())
              .arg(t?t->property("text").toString():"-").arg(b?b->property("text").toString().size():-1)
              .arg(parts().size()).arg(blocks).arg(drafts.size()).arg(QFileInfo::exists(folder+"/.chenxi/.pending.json")));
    };
    auto shot=[&](QString name){
        w->grabWindow();QTest::qWait(310);require(w->grabWindow().scaledToWidth(640).save("out/"+name+".png"),"shot failed");
    };
    auto point=[&](QString id,double x=.5,double y=.5){
        w->grabWindow();auto node=get(id);
        auto pos=node->mapToScene({x*node->width(),y*node->height()}).toPoint();
        require(node->isVisible()&&QRect(QPoint{},w->size()).contains(pos),"not visible "+id);
        return pos;
    };
    auto tap=[&](QString id){
        if(QGuiApplication::focusWindow()!=w){
            trace("restore test window activation");
            QWindowSystemInterface::handleFocusWindowChanged<QWindowSystemInterface::SynchronousDelivery>(w);
            QTest::qWait(30);
        }
        auto pt=point(id);
        state("before mouse "+id+" "+QString::number(pt.x())+","+QString::number(pt.y()));
        QTest::mouseClick(w,Qt::LeftButton,{},pt);
        QTest::qWait(150);
        trace(QString("after click active=%1 window=%2 free=%3").arg(w->isActive()).arg(QGuiApplication::focusWindow()==w).arg(w->property("free").toBool()));
        state("after mouse "+id);
    };
    auto click=[&](QString id){
        auto page=lookup(w->contentItem(),"writerMore");
        if(page&&page->isVisible()){
            if(id=="bodyField"&&!get(id)->isVisible()){tap("writerMore");tap("outline");}
            if(id=="save"||id=="outline"||id=="cancelEdit")tap("writerMore");
        }
        tap(id);
    };
    auto activate=[&]{
        for(int i=0;(!w->isActive()||QGuiApplication::focusWindow()!=w)&&i<8;i++){
            QWindowSystemInterface::handleFocusWindowChanged<QWindowSystemInterface::SynchronousDelivery>(w);
            if(!w->isActive())QTest::qWait(50);
        }
        require(w->isActive(),"active window");
    };
    auto key=[&](Qt::Key k,Qt::KeyboardModifiers mods=Qt::NoModifier){
        activate();QTest::keyClick(w,k,mods);QTest::qWait(160);
        state("key "+QString::number(k));
    };
    struct TemporaryAbsence{
        QString path;
        bool removed=false;
        bool restore(){
            if(path.isEmpty())return true;
            auto ok=removed?QDir(path).mkdir("concepts"):QDir(path).rename("concepts-held","concepts");
            trace("restore empty concepts directory "+QString::number(ok));
            if(ok)path.clear();
            return ok;
        }
        ~TemporaryAbsence(){restore();}
    } absence;
    auto withhold=[&]{
            const auto path=QDir(s.folder()).canonicalPath();
            require(path.startsWith(QDir("out").canonicalPath()+"/interaction-")&&path.endsWith("/新库")
                &&QFileInfo::exists(path+"/.chenxi/native-sample")&&QDir(path+"/concepts").isEmpty()
                &&!QFileInfo(path+"/concepts").isSymLink()&&!QFileInfo(path+"/concepts").isJunction(),"unsafe trial directory");
            // Windows reports a different watcher result for a removed
            // directory than a rename. Only the just-created, empty fixture
            // directory can be withdrawn. Restore it before taking evidence.
            if(scenario=="unwind-absent"||scenario=="transient-retry"){
                require(path.contains("/native/out/pair-core/incident-")&&QDir(path+"/concepts").isEmpty(
                    QDir::AllEntries|QDir::Hidden|QDir::System|QDir::NoDotAndDotDot),"not empty");
                require(QDir(path).rmdir("concepts"),"withdrawal refused");
                absence.removed=true;
            }else require(QDir(path).rename("concepts","concepts-held"),"directory move refused");
            absence.path=path;trace("temporarily withhold empty concepts directory "+scenario);
    };
    auto type=[&](QString text){
        if(text=="终点"&&(scenario=="title-focus"||scenario=="title-guard"||scenario=="unwind-focus")){
            get("bodyField")->forceActiveFocus();trace("inject second focus drift");
        }
        if((text=="起点"||text=="终点")&&scenario=="title-guard"&&w->activeFocusItem()!=get("titleField")){
            trace("reject IME at wrong target, retry only after explicit focus");
            get("titleField")->forceActiveFocus();
            require(w->activeFocusItem()==get("titleField"),"wrong title focus");
        }
        key(Qt::Key_A,Qt::ControlModifier);activate();
        require(w->activeFocusItem(),"no input target");
        QInputMethodEvent ev;ev.setCommitString(text);state("before IME length="+QString::number(text.size()));
        QCoreApplication::sendEvent(w->activeFocusItem(),&ev);
        if(text=="$$\\alp"&&(scenario=="missing-late"||scenario=="unwind-absent"||scenario=="transient-retry")){QTest::qWait(490);withhold();}
        QTest::qWait(100);state("after IME");
    };
    auto inject=[&]{
        state("first assertion");
        if(scenario=="missing-concepts")withhold();
        if(scenario=="library-reload"){
            trace("inject reload before second input");
            require(s.manage("reload",{},{},{}),"reload");
        }
    };
    auto aroundSave=[&]{
        auto folder=s.folder();
        auto lock=folder+"/.chenxi/.write-lock";
        if(scenario=="writer-busy"){
            require(QDir().mkdir(lock),"create busy lease");
            QFile mark(lock+"/private.marker");require(mark.open(QIODevice::WriteOnly),"busy marker");mark.close();
            trace("inject competing writer");
        }else if(scenario=="outside"){
            QFile ext(folder+"/documents/other.md");
            require(ext.open(QIODevice::WriteOnly|QIODevice::NewOnly),"external file");
            ext.write("# Extra\n\nbody");ext.close();trace("inject external edit");
        }else if(scenario=="timer"){
            QTest::qWait(740);state("after autosave");
        }
        state("before final save");
        click("save");
        state("after final save");
        if(scenario=="transient-retry"){
            require(s.property("stale").toBool()&&get("titleField")->property("text")=="终点"
                &&get("bodyField")->property("text")=="$$\\alpha$$\n结论","lost active input");
            require(absence.restore(),"cannot restore empty fixture directory");
            QTest::qWait(620);
            state("retry without typing");
            key(Qt::Key_S,Qt::ControlModifier);
            state("retry result");
        }
        if(scenario=="writer-busy"){
            QFile::remove(lock+"/private.marker");QDir().rmdir(lock);
        }
    };
    // Model the original stack unwind only on this call's throwaway
    // QTemporaryDir. Preserve and byte-compare every generated artifact first.
    auto prepareUnwind=[&](QTemporaryDir &dir){
        const auto root=QDir(dir.path()).canonicalPath(),out=QDir("out").canonicalPath();
        require(out.contains("/out/pair-core/incident-")&&root.startsWith(out+"/interaction-")&&
                QFileInfo(root).absolutePath()==out&&QDir(s.folder()).canonicalPath()==root+"/新库","unsafe unwind target");
        if(scenario=="unwind-absent")require(absence.restore(),"could not restore synthetic directory");
        QDir src(root),dst(out+"/before-unwind");
        require(!dst.exists()&&dst.mkpath("."),"new witness required");
        QDirIterator it(root,QDir::Files|QDir::Dirs|QDir::NoDotAndDotDot|QDir::Hidden|QDir::System,QDirIterator::Subdirectories);
        int count=0;
        while(it.hasNext()){
            auto path=it.next();QFileInfo fi(path);
            require(!fi.isSymLink()&&!fi.isJunction()&&fi.canonicalFilePath().startsWith(root+"/"),"unexpected link");
            auto name=src.relativeFilePath(path);
            if(fi.isDir()){require(dst.mkpath(name),"cannot preserve folder");continue;}
            auto copy=dst.filePath(name);
            require(fi.isFile()&&QFile::copy(path,copy),"cannot preserve file");
            QFile a(path),b(copy);
            require(a.open(QIODevice::ReadOnly)&&b.open(QIODevice::ReadOnly)&&a.readAll()==b.readAll(),"unwind copy diverges");
            ++count;
        }
        state("before original destructor count="+QString::number(count));
        dir.setAutoRemove(true);
        if(scenario=="unwind-count")require(false,"保存笔记失败");
        if(scenario=="unwind-absent")return;
        require(scenario=="unwind-focus"&&parts().size()==1,"unexpected input control");
    };
    trace("replay scenario "+scenario);
    if(!w->isVisible()){w->setPosition(-8000,-7000);w->show();}
    activate();
#include "operations.h"
    state("second assertion");
    QFile f(s.folder()+"/.chenxi/index.json");require(f.open(QIODevice::ReadOnly),"index read");
    auto index=QJsonDocument::fromJson(f.readAll()).object();
    require(index["segments"].toObject().size()==2,"index count");
    require(parts()[0].toMap()["title"]=="起点"&&parts()[1].toMap()["title"]=="终点","wrong titles");
    trace("PASS model count and titles plus index count");
    const auto expected=QStringLiteral("$$\\alpha$$\n结论");
    auto current=parts()[1].toMap()["body"].toString();
    if(scenario=="writer-busy"||scenario=="outside"||scenario=="missing-late"||scenario=="unwind-absent"){
        require(current!=expected,"fault missed");
        trace("old count assertion false positive");
        auto drafts=QDir(s.folder()+"/.chenxi").entryList({"native-draft*.json"},QDir::Files);
        bool present=false;
        for(auto name:drafts){
            QFile f(s.folder()+"/.chenxi/"+name);
            if(f.open(QIODevice::ReadOnly)&&QJsonDocument::fromJson(f.readAll()).object()["body"]==expected)present=true;
        }
        require(present,"failed input missing");
        trace("PASS uncommitted final text recovered in draft");
        return;
    }
    require(current==expected,"second body differs");
    require(s.manage("reload",{},{},{})&&parts().size()==2&&parts()[1].toMap()["body"]==expected,"second body missing after restart");
    trace("PASS reopened final body");
}
