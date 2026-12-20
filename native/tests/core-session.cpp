#include "../session.h"
#include "../core/lease.h"
#include <thread>
#ifdef Q_OS_WIN
#include <windows.h>
#endif
#include <QCoreApplication>
#include "api.h"
#include "../gateway.h"
#include "../services.h"
#include "../companion.h"
#include <QGuiApplication>
#include <QCryptographicHash>
#include <QSettings>
#include <QJSEngine>
#include <QJsonDocument>
#include <QTest>
#include <QFile>
#include <QDir>
#include <cstdio>
using namespace folio;
static void probe(){
    auto root=Vault::create(QDir::currentPath(),"two");
    Pdf one,two;
    Session a(root,&one),b(root,&two);
    auto doc=a.view()["id"];
    auto alpha=QVariantMap{{"doc",doc},{"mode","card"},{"body","first"}};
    auto beta=alpha;beta["body"]="second";
    require(a.draft(alpha),"first writer");
    auto second=b.draft(beta);
    QObject::connect(&a,&Session::failed,[](QString msg){qWarning()<<msg;});
    auto result=a.apply("create",{{"title","new"},{"writeGroup","clipboard"}});
    qInfo()<<"two simultaneous compatibility drafts"<<second<<"clipboard group returned"<<result<<"persisted"<<Vault(root).load().parts.size();
    if(a.property("canEditKind").toBool()){
        require(second&&result&&Vault(root).load().parts.size()==1,"compat or group");
        require(a.recoverDraft()==alpha&&b.recoverDraft()==beta,"overwrote other draft");
        require(a.draft({})&&b.recoverDraft()==beta&&b.draft({}),"other deleted");
    }
}
static void put(QString path,QByteArray bytes){
    QFile f(path);require(f.open(QIODevice::WriteOnly)&&f.write(bytes)==bytes.size(),"fixture write");
}
static QByteArray get(QString path){
    QFile f(path);require(f.open(QIODevice::ReadOnly),"fixture read");return f.readAll();
}
static void submit(QString root,QString writer){
    Pdf pdf;Session s(root,&pdf);
    auto doc=s.view()["id"].toString();
    auto id=s.view()["items"].toList().first().toMap()["id"].toString();
    QVariantMap args{{"id",id},{"title","race"},{"body",writer},{"expectedDoc",doc},{"expectedBase",s.editStamp(id)}};
    put(root+"/"+writer+".ready","1");
    for(int i=0;i<2000&&!QFileInfo::exists(root+"/go");i++)QThread::msleep(5);
    require(QFileInfo::exists(root+"/go"),"writer start timeout");
    auto ok=s.apply("edit",args);
    put(root+"/"+writer+".result",ok?"ok":"conflict");
}
static void releaseContention(){
#ifdef Q_OS_WIN
    const auto path=Vault::create(QDir::currentPath(),"lease");
    const QDir lock(path+"/.chenxi/.write-lock");
    auto lease=std::make_unique<folio::detail::Lease>(QDir(path));
    auto owners=lock.entryList({"*.json"},QDir::Files);
    require(owners.size()==1,"owner");
    auto marker=lock.filePath(owners.first());
    auto handle=CreateFileW((LPCWSTR)marker.utf16(),GENERIC_READ,FILE_SHARE_READ|FILE_SHARE_WRITE,
                            nullptr,OPEN_EXISTING,FILE_ATTRIBUTE_NORMAL,nullptr);
    require(handle!=INVALID_HANDLE_VALUE,"reader");
    std::thread other([handle]{Sleep(100);CloseHandle(handle);});
    lease.reset();
    other.join();
    qInfo()<<"lease still present after 100ms owner read"<<QFileInfo::exists(marker);
    require(!lock.exists(),"own live process left locked");
    Vault(path).load();
    qInfo()<<"PASS release while another reader holds marker and reopen";
#endif
}
static void race(){
    auto root=Vault::create(QDir::currentPath(),"race");
    Vault v(root);auto initial=v.load(),updated=initial;
    auto id=updated.create(initial.order.first(),"race","before","text");v.save(initial,updated);
    QProcess left,right;
    left.start(QCoreApplication::applicationFilePath(),{"submit",root,"left"});
    right.start(QCoreApplication::applicationFilePath(),{"submit",root,"right"});
    auto both=[&]{return QFileInfo::exists(root+"/left.ready")&&QFileInfo::exists(root+"/right.ready");};
    qInfo()<<"race pid"<<left.processId()<<right.processId();
    for(int i=0;i<800&&!both()&&left.state()!=QProcess::NotRunning&&right.state()!=QProcess::NotRunning;i++)QTest::qWait(10);
    if(!both())for(auto p:{&left,&right})qWarning()<<"writer setup diagnostic"<<p->state()<<p->exitCode()<<p->readAllStandardError();
    require(both(),"writer setup");
    put(root+"/go","1");
    for(auto p:{&left,&right})require(p->waitForFinished()&&p->exitCode()==0,"competing process failed");
    auto won=get(root+"/left.result")=="ok"?QString("left"):QString("right");
    auto lost=won=="left"?QString("right"):QString("left");
    require(get(root+"/"+won+".result")=="ok"&&get(root+"/"+lost+".result")=="conflict"&&v.load().parts.value(id).body==won,
        "race lost committed bytes");
    Pdf pdf;Session s(root,&pdf);
    auto list=s.drafts();
    require(list.size()==1&&list.first().toMap()["body"]==lost&&list.first().toMap()["conflict"].toBool(),"race lost uncommitted bytes");
    QJSEngine js;
    QJSEngine::setObjectOwnership(&s,QJSEngine::CppOwnership);
    js.globalObject().setProperty("store",js.newQObject(&s));
    auto result=js.evaluate(R"JS((function(){
        const old=store.drafts()[0], t=store.beginDraft(old._key)
        if(!t||!store.endDraft(t,false))return false
        const next=store.beginDraft()
        if(!next||!store.saveDraft(next,{mode:"schedule",doc:store.view.id,fields:{title:"未提交",minutes:[1,5]}}))return false
        const saved=store.drafts().find(x=>x.mode==="schedule")
        return !!saved&&saved.fields.minutes[1]===5&&saved._busy&&store.endDraft(next,true)&&store.drafts().length===1
    })())JS");
    require(!result.isError()&&result.toBool(),"Qt JS invocation "+result.toString());
    qInfo()<<"PASS simultaneous processes, one commit, one conflict, Qt JS default arguments, nested fields and exclusive claim";
}
static void crashWriter(QString root){
    Pdf pdf;Session s(root,&pdf);
    for(QString mode:{"derive","rename","document","schedule","flashcard","card"}){
        auto token=s.beginDraft();
        QVariantMap data{{"doc",s.view()["id"]},{"mode",mode},{"body","未确认 "+mode},
                         {"fields",QVariantMap{{"source","x + 1"},{"cursor",3}}}};
        require(!token.isEmpty()&&s.saveDraft(token,data),"child writer");
    }
    put(root+"/ready","1");
    QThread::sleep(25);
}
static void multi(){
    auto root=Vault::create(QDir::currentPath(),"multi");
    Pdf one,two;
    Session a(root,&one),b(root,&two);
    QString doc=a.view()["id"].toString();
    QProcess process;
    process.start(QCoreApplication::applicationFilePath(),{"child",root});
    require(process.waitForStarted(),"worker start");
    for(int i=0;i<500&&!QFileInfo::exists(root+"/ready");++i)QTest::qWait(10);
    auto list=a.drafts();
    require(list.size()==6,"missing checkpoints");
    for(auto v:list)require(v.toMap()["_busy"].toBool()&&b.beginDraft(v.toMap()["_key"].toString()).isEmpty(),"stole live slot");
    auto copy=QDir::currentPath()+"/draft-copy";Vault::copy(root,copy);
    require(QDir(copy+"/.chenxi").entryList({"*.owner"}).isEmpty(),"copied transient lease");
    process.kill();require(process.waitForFinished(),"forced stop");
    auto all=b.drafts();require(all.size()==6,"lost crash drafts");
    for(auto v:all){
        auto d=v.toMap();
        require(!d["_busy"].toBool()&&d["fields"].toMap()["cursor"].toInt()==3,"stale lock or nested map");
        auto key=d["_key"].toString(),token=a.beginDraft(key);
        require(!token.isEmpty()&&b.beginDraft(key).isEmpty(),"double claim");
        d["body"]="恢复后 "+d["mode"].toString();
        require(a.saveDraft(token,d)&&a.endDraft(token,false),"resave");
        require(!a.saveDraft(token,d)&&b.beginDraft(key).isEmpty(),"stale callback or version");
    }
    for(auto v:b.drafts())require(b.endDraft(b.beginDraft(v.toMap()["_key"].toString()),true),"cleanup slot");
    require(a.drafts().isEmpty(),"leftover");
    auto oldPath=root+"/.chenxi/native-draft.json";
    auto orphan=QVariantMap{{"doc",doc},{"mode","card"},{"body","orphan"}};
    put(oldPath,QJsonDocument::fromVariant(orphan).toJson());
    require(a.draft({{"doc",doc},{"mode","card"},{"body","new input"}})&&a.drafts().size()==2,"orphan collision");
    require(a.draft({})&&b.recoverDraft()==orphan&&b.draft({}),"orphan lost");
    auto slot=a.beginDraft();
    auto d=QVariantMap{{"doc",doc},{"mode","derive"},{"body","a"}};
    require(a.saveDraft(slot,d),"draft");
    QDir dir(root+"/.chenxi");
    auto file=dir.filePath(dir.entryList({"native-draft-*.json"}).first());
    d["body"]="external";put(file,QJsonDocument::fromVariant(d).toJson());
    d["body"]="inside";
    require(!a.saveDraft(slot,d)&&!a.endDraft(slot,true)&&get(file).contains("external")&&a.drafts().size()==2,"lost fork");
    require(a.saveDraft(slot,d)&&a.drafts().size()==2,"one fork per callback");
    auto next=Vault::create(QDir::currentPath(),"other");
    require(a.manage("open",QUrl::fromLocalFile(next),{},{}),"switch");
    require(!a.saveDraft(slot,d)&&!a.apply("create",{{"title","late"},{"draftToken",slot}})&&a.drafts().isEmpty()&&a.view()["items"].toList().isEmpty(),"cross vault write");
    auto drafts=b.drafts();require(drafts.size()==2,"fork lost after switch");
    bool found=false;
    for(auto v:drafts)found|=v.toMap()["conflict"].toBool()&&v.toMap()["body"]=="inside";
    require(found,"conflict copy missing");
    qInfo()<<"PASS 6 live leases, second process denied, forced termination, reclaim, nested fields, stale token, fork, switch, copy";
}
static void reentry(){
    auto a=Vault::create(QDir::currentPath(),"reentryA"),b=Vault::create(QDir::currentPath(),"reentryB");
    Pdf pdf;Session s(a,&pdf);
    require(s.apply("create",{{"title","original"}}),"reentry initial");
    auto id=s.property("created");
    bool entered=false,switched=false;
    QObject::connect(&s,&Session::failed,[&](QString){
        if(entered)return;
        entered=true;
        switched=s.manage("open",QUrl::fromLocalFile(b),{},{});
    });
    put(a+"/documents/other.md","# third version\n");
    require(!s.apply("edit",{{"id",id},{"title","original"},{"body","private-A-only"}}),"reentry stale write");
    auto count=[&](QString root){return QDir(root+"/.chenxi").entryList({"native-draft*.json"}).size();};
    qInfo()<<"failed signal reentry"<<entered<<"switched"<<switched<<"drafts A/B"<<count(a)<<count(b);
    require(entered&&!switched&&s.folder()==a&&count(a)==1&&count(b)==0&&
        s.drafts().first().toMap()["body"]=="private-A-only","cross-vault conflict during signal");
    require(s.manage("open",QUrl::fromLocalFile(b),{},{})&&s.drafts().isEmpty(),"switch after failure");
    qInfo()<<"PASS no cross-vault draft on reentrant error handler";
}
static void indexWatch(){
    auto path=Vault::create(QDir::currentPath(),"watch-restore");
    Pdf pdf;Session s(path,&pdf);
    QString file=path+"/.chenxi/index.json";
    QByteArray original=get(file);
    auto wait=[&](bool stale){
        for(int i=0;i<130&&s.property("stale").toBool()!=stale;++i)QTest::qWait(20);
        return s.property("stale").toBool()==stale;
    };
    require(QFile::remove(file)&&wait(true),"external deletion missed");
    put(file,original);
    require(wait(false),"restored index not observed");
    put(file,original+" ");
    require(wait(true),"second external index edit missed");
    require(s.manage("reload",{},{},{})&&wait(false),"reload");
    qInfo()<<"PASS watcher observes index deletion, restore and next change without touching Markdown";
}
static void concurrency(){
    auto root=Vault::create(QDir::currentPath(),"concurrent");
    Pdf one,two;
    Session a(root,&one);
    Author rules;a.setRules(&rules);
    const auto doc=a.view()["id"].toString();
    require(a.apply("create",{{"title","card-1"}}),"first card");
    require(a.apply("create",{{"title","card-2"}}),"second card");
    auto pid=a.property("created").toString();
    Session b(root,&two);b.setRules(&rules);
    QVariantMap edit{{"id",pid},{"title","card-2"},{"body","changed"},{"expectedBase",a.editStamp(pid)},{"expectedDoc",doc},{"expectedFolder",root},{"kind","formula"}};
    auto original=Vault(root).load();
    auto invalid=edit;invalid["kind"]="screenshot";
    require(a.property("canEditKind").toBool()&&!a.apply("edit",invalid)&&Vault(root).load().encode()==original.encode(),"invalid kind");
    require(a.apply("edit",edit),"same-window edit");
    auto stale=edit;stale["body"]="stale change";
    require(!a.apply("edit",stale)&&a.drafts().size()==1,"same-window stale write");
    auto copy=a.drafts().first().toMap();
    require(copy["body"]=="stale change"&&a.endDraft(a.beginDraft(copy["_key"].toString()),true),"stale change recovery");
    auto token=a.beginDraft();
    auto checkpoint=QVariantMap{{"mode","card"},{"doc",doc},{"id",pid},{"title","card-2"},{"body","stale change"},
        {"kind","formula"},{"color","blue"},{"tags","#甲， 乙"}};
    stale["draftToken"]=token;stale["tags"]=QStringList{"甲","乙"};stale["color"]="blue";
    require(a.saveDraft(token,checkpoint)&&!a.apply("edit",stale)&&a.drafts().size()==1,"duplicated matching checkpoint");
    for(QString key:{"tags","color","kind"}){
        auto delta=stale;
        if(key=="tags")delta[key]=QStringList{"丙"};
        else delta[key]=key=="color"?"rose":"excerpt";
        require(!a.apply("edit",delta)&&a.drafts().size()==2,"metadata-only conflict lost: "+key);
        for(auto item:a.drafts()){
            auto d=item.toMap();
            if(d["_busy"].toBool())continue;
            auto wanted=key=="tags"?QString("丙"):delta[key].toString();
            require(d["conflict"].toBool()&&d[key]==wanted&&a.endDraft(a.beginDraft(d["_key"].toString()),true),"incorrect metadata fork");
        }
    }
    require(a.endDraft(token,true)&&a.drafts().isEmpty(),"wrong checkpoint discarded");
    qInfo()<<"PASS no duplicate for matching checkpoint, retained tags, color and kind-only conflicts";
    auto saved=Vault(root).load();
    require(saved.meta("segments",saved.parts[pid].segment)["kind"]=="formula","kind");
    edit["body"]="conflicting";
    require(!b.apply("edit",edit)&&b.drafts().size()==1&&b.drafts().first().toMap()["body"]=="conflicting"
        &&Vault(root).load().parts[pid].body=="changed","external write");
    require(b.manage("reload",{},{},{})&&a.apply("remove",{{"id",pid}}),"delete");
    edit.remove("expectedBase");edit["body"]="deleted under me";
    require(!b.apply("edit",edit)&&b.drafts().size()==2&&!Vault(root).load().parts.contains(pid),"revived deleted");
    a.undo(false);require(Vault(root).load().parts.value(pid).body=="changed","restore deletion");
    auto expected=a.studyStamp();
    require(a.learnChecked("addDeck",{"词汇"},{{"expectedStudy",expected}})&&!a.learnChecked("addDeck",{"重复"},{{"expectedStudy",expected}}),"stale study");
    require(a.study()["decks"].toList().size()==1,"study count");
    for(int i=0;i<50;i++){
        edit["body"]="pass-"+QString::number(i);
        auto group=a.beginWrite();edit["writeGroup"]=group;
        require(a.apply("edit",edit),"second save");
        edit["body"]=edit["body"].toString()+"-end";
        require(a.apply("edit",edit)&&Vault(root).load().parts.value(pid).body==edit["body"].toString(),"second reopen");
    }
    qInfo()<<"PASS kind validation, same-session compare, external edit/delete, conflict drafts, stale study, 50 two-write cycles";
}
static void readback(){
    const auto base=Vault::create(QDir::currentPath(),"codec");
    auto raw=QStringLiteral("# Header\r\n\r\n## 第一节\r\n\r\n~~~~js\r\n~~~\r\n## 围栏内标题\r\n<!-- chenxi:block example sample -->\r\n~~~~\r\n\r\n## 第二节\r\n\r\n首行\r\n目标\r\n末行\r\n");
    put(base+"/documents/stable.md",raw.toUtf8());
    put(base+"/documents/legacy.md",QStringLiteral("# Legacy\n\n<!-- chenxi:block old first -->\n## 老正文\n\n正文\n\n<!-- chenxi:source -->\n[出处](<../assets/test.pdf#page=7>)\n\n<!-- chenxi:reference old second -->\n((old))\n旧版行内备注\n\n<!-- chenxi:context -->\n附注\n").toUtf8());
    put(base+"/assets/test.pdf",get("out/seed/assets/position-guide.pdf"));
    Vault v(base);auto initial=v.load(),w=initial;
    require(w.docs["stable"].order.size()==2&&w.parts["second"].context()=="旧版行内备注\n\n附注"&&
        w.meta("segments","old")["source"].toObject()["page"]==7,"legacy markdown");
    auto first=w.docs["stable"].order.first(),last=w.docs["stable"].order.last();
    auto ref=w.reference("legacy",w.parts[last].segment);
    w.setSlice("legacy",ref,1);
    w.connectCards("stable",last,first,"derive",0,1);
    w.setDerivations(last,{Json{{"line",1},{"mode","two-sided"}}});
    w.update("stable",last,"第二节","首行\n末行");
    auto link=[&]{return w.index.value("links").toArray().first().toObject();};
    require(link()["rowRefs"].toArray().first().toObject()["sourceWholeCard"].toBool()&&
        !w.meta("placements",last).contains("derivationBlocks")&&!w.meta("placements",ref).contains("sliceAnchor"),"anchor deletion");
    w.update("stable",first,"第一节",w.parts.value(first).body.section('\n',1));
    require(!link().contains("rowRefs"),"deleted target revived");
    w.update("stable",first,"第一节","~~~~js\n~~~\n## 围栏内标题\n<!-- chenxi:block example sample -->\n~~~~");
    w.update("stable",last,"第二节","首行\n插入\n末行");
    w.setSlice("legacy",ref,2);
    w.parts["second"].setContext("替换备注");
    w.index["unknownExtension"]=Json{{"version",98}};
    v.save(initial,w);
    auto reopened=v.load();
    require(reopened.docs["stable"].order==w.docs["stable"].order&&reopened.parts["second"].context()=="替换备注","legacy edit");
    auto data=w.encode();data["documents/legacy.md"].replace("old first","old __proto__");
    bool rejected=false;try{Library::decode(data);}catch(...){rejected=true;}
    require(rejected,"reserved marker accepted");
    put("expected.json",QJsonDocument(Json{{"first",first},{"last",last},{"ref",ref},{"body",w.parts[first].body}}).toJson());
    put("before.md",raw.toUtf8());
    qInfo()<<"PASS fenced examples, stable IDs, legacy inline memo, source metadata, deleted source/target, slice and derivation";
}
static void folderCopy(){
    auto dir=QDir::currentPath();
    auto old=dir+"/legacy-no-index";
    for(auto sub:{"documents","concepts","assets",".chenxi"})require(QDir().mkpath(old+"/"+sub),"old directories");
    put(old+"/documents/imported.md","# Text\n\n## Block\n\nBody");
    auto payload=get("out/seed/assets/position-guide.pdf");
    payload.append(QByteArray(32*1024*1024-payload.size(),'\n'));
    put(old+"/assets/large.pdf",payload);
    auto dest=dir+"/copy";
    Vault::copy(old,dest);
    require(!QFileInfo::exists(old+"/.chenxi/index.json")&&!QFileInfo::exists(old+"/.chenxi/native-sample")&&
        Vault(dest).load().parts.size()==1&&get(dest+"/assets/large.pdf")==payload,"old copy");
    auto rejects=[](auto op){try{op();return false;}catch(const std::exception &){return true;}};
    require(rejects([&]{Vault::copy(old,dest);})&&get(dest+"/assets/large.pdf")==payload,"overwritten destination");
    put(old+"/.chenxi/native-sample","FolioNative-1\n");
    require(rejects([&]{Vault::copy(old,dir+"/forbidden");})&&!QFileInfo::exists(dir+"/forbidden"),"missing managed index");
    put(old+"/.chenxi/index.json","{");
    require(rejects([&]{Vault::copy(old,dir+"/broken");})&&!QFileInfo::exists(dir+"/broken"),"partial target");
    put(old+"/.chenxi/.pending.json","[]");
    require(rejects([&]{Vault::copy(old,dir+"/pending");})&&!QFileInfo::exists(dir+"/pending"),"pending");
    const auto source=Vault::create(dir,"missing");
    Vault v(source);auto data=v.load(),next=data;
    next.create(next.order.first(),"lost","![](assets/lost.png)","image");
    v.save(data,next);
    require(rejects([&]{v.exportBundle(dir);}),"export silently lost referenced file");
    Json files;const auto encoded=next.encode();
    for(auto i=encoded.begin();i!=encoded.end();++i)files[i.key()]=QString::fromUtf8(i.value());
    Json invalid{{"version",1},{"format","folio-workspace-bundle"},{"files",files}};
    auto file=dir+"/missing.folio.json";put(file,QJsonDocument(invalid).toJson());
    require(rejects([&]{Vault::create(dir,"lost",file);})&&!QFileInfo::exists(dir+"/lost"),"direct create missing");
    qInfo()<<"PASS 32 MiB copy, legacy unindexed source untouched, missing native index, competing destination, corrupt, pending, missing asset export and direct create";
}
static void packages(){
    auto root=Vault::create(QDir::currentPath(),"packages");
    auto other=Vault::create(QDir::currentPath(),"incoming");
    Vault v(other);auto data=v.load(),w=data;
    w.create(w.order.first(),"外来文档","![](assets/note.png)","image");
    put(other+"/assets/note.png","png-source");
    v.save(data,w);
    auto file=QUrl::fromLocalFile(v.exportBundle(QDir::currentPath()));
    Author rules;Pdf reader;Session s(root,&reader);s.setRules(&rules);
    auto plan=[&]{auto p=s.previewBundle(file,false);require(!p.isEmpty(),"preview");return p["fingerprint"].toString();};
    auto p=plan();
    require(!s.useBundle(file,true,p),"mode changed");
    require(s.apply("create",{{"title","after preview"}})&&!s.useBundle(file,false,p),"target changed");
    auto p2=plan();put(root+"/assets/note.png","collision");
    require(!s.useBundle(file,false,p2),"changed asset accepted");
    require(s.useBundle(file,false,plan())&&get(root+"/assets/note.png")=="collision","merge");
    auto merged=Vault(root).load();require(merged.docs.size()==2,"lost merge");
    s.undo(false);require(Vault(root).load().docs.size()==1,"undo merge");
    s.undo(true);require(Vault(root).load().encode()==merged.encode(),"redo merge");
    auto original=get(file.toLocalFile());
    auto broken=QJsonDocument::fromJson(original).object();
    for(QString name:QStringList{"assets/../x.png","assets/a.png","assets/"+QString(64,'0')+".png"}){
        broken["assets"]=Json{{name,name=="assets/a.png"?"bad-input":"Zm9v"}};
        put(file.toLocalFile(),QJsonDocument(broken).toJson());
        require(s.previewBundle(file).isEmpty(),"invalid attachment accepted");
    }
    for(auto invalid:{QByteArray("{\"assets/note.png\":\"YQ==\",\"assets/note.png\":\"Yg==\"}"),
                      QByteArray("{\"assets/note.png\":\"YQ==AA==\"}"),QByteArray("{\"assets/note.png\":\"YQ==\",}")}){
        auto packet=original;
        int start=packet.indexOf('{',packet.indexOf("\"assets\"")),end=packet.indexOf('}',start);
        require(start>0&&end>start,"bad test packet");
        packet.replace(start,end-start+1,invalid);put(file.toLocalFile(),packet);
        require(s.previewBundle(file).isEmpty(),"duplicate or broken encoded bytes accepted");
    }
    auto large=QByteArray(1048601,char(0xff));
    auto packet=original;
    int start=packet.indexOf('{',packet.indexOf("\"assets\"")),end=packet.indexOf('}',start);
    auto content=large.toBase64();
    content.replace(0,1,"\\/");content.replace(800000,1,"\\u002f");
    packet.replace(start,end-start+1,"{\"assets/note.png\":\""+content+"\"}");
    put(file.toLocalFile(),packet);
    auto imported=Vault::create(QDir::currentPath(),"escaped",file.toLocalFile());
    require(get(imported+"/assets/note.png")==large,"stream boundary or escaped base64");
    packet.chop(4);put(file.toLocalFile(),packet);
    require(s.previewBundle(file).isEmpty(),"truncated package");
    qInfo()<<"PASS duplicate key, bad padding, escaped base64, multi-buffer import, truncation";
    put(file.toLocalFile(),original);
    require(s.manage("import",file,QUrl::fromLocalFile(QDir::currentPath()),"new-checked",plan()),"create from checked package");
    qInfo()<<"PASS preview bound to operation, vault, collision, invalid path/base64/hash, import new, merge undo/redo";
}
static void formulas(){
    const auto root=QDir::currentPath()+"/formula";
    Vault::copy(QDir("out/seed").absolutePath(),root);
    Author rules;QString pid,aid,key,pdf;
    {
        Pdf reader;Session s(root,&reader);s.setRules(&rules);
        s.select("position-reading");s.go(6);
        require(s.apply("crop",{{"rect",QVariantList{.31,.257,.39,.075}}}),"crop");
        auto card=s.view()["items"].toList().last().toMap();
        auto a=card["formula"].toMap();aid=a["id"].toString();key=a["cropAsset"].toString();pid=card["id"].toString();
        pdf=a["source"].toMap()["pdfPath"].toString();
        // Leave before the pending worker gets an event loop turn.
    }
    Pdf reader;Session s(root,&reader);s.setRules(&rules);s.select("inbox");
    auto before=Vault(root).load().encode();
    auto src=s.formulaSource(aid);
    require(src["verified"].toBool()&&src["page"]==6&&src["doc"]=="position-reading"&&s.openFormulaSource(aid)&&
            s.reader()["page"]==6&&s.reader()["tracing"].toBool(),"source");
    s.closeFormulaSource();
    require(!s.reader()["tracing"].toBool()&&Vault(root).load().encode()==before,"tracing rewrote documents");
    s.select("position-reading");
    QTest::qWait(5);
    for(int i=0;i<650&&s.queued();++i)QTest::qWait(100);
    auto reopened=Vault(root).load();
    auto status=reopened.meta("formulaAttachments",aid)["ocrStatus"].toString();
    require(!s.queued()&&status==(s.ocrAvailable()?"ready":"failed"),"pending OCR restart "+status);
    QVariantMap edit{{"id",pid},{"attachment",aid},{"latex","x=42"}};
    require(s.apply("formula",edit),"confirm");
    s.undo(false);require(Vault(root).load().parts.value(pid).body.contains(key),"undo formula");
    s.undo(true);require(Vault(root).load().parts.value(pid).body=="$$x=42$$","redo formula");
    auto saved=get(root+"/"+key);put(root+"/"+key,"changed");edit["latex"]="";
    require(!s.apply("formula",edit),"corrupt image restored");
    put(root+"/"+key,saved);require(s.apply("formula",edit),"original image");
    s.select("inbox");
    auto original=get(root+"/"+pdf);put(root+"/"+pdf,original+" ");
    require(s.formulaSource(aid).isEmpty(),"mismatched source accepted");
    put(root+"/"+pdf,original);
    auto old=Vault::create(QDir::currentPath(),"review");
    Vault legacy(old);auto start=legacy.load(),changed=start;
    auto img=legacy.putPng(saved);
    auto legacyCard=changed.create(changed.order.first(),"手动校对","![]("+img+")","image");
    changed.formula(legacyCard,img,{});legacy.save(start,changed);
    require(s.manage("open",QUrl::fromLocalFile(old),{},{}),"manual review vault");
    QTest::qWait(80);
    require(!s.queued()&&s.manage("reload",{},{},{}),"manual placeholder queued automatically");
    qInfo()<<"PASS source trace, switched doc, no PDF mutation, tamper rejection, image, confirm, undo redo, manual placeholder, OCR reopen"<<status;
}
static void bridge(){
    auto root=Vault::create(QDir::currentPath(),"study");
    Pdf reader;Author rules;Session s(root,&reader);s.setRules(&rules);
    require(s.learn("addDeck",{"数学"}),"deck");
    auto deck=s.study()["decks"].toList().first().toMap()["id"];
    require(s.learn("addFlashcard",{QVariantMap{{"deckId",deck},{"front","提问"},{"back","PRIVATE"}}}),"flashcard");
    require(s.learn("addSchedule",{QVariantMap{{"title","复习"},{"startAt","2026-12-19T12:00:00Z"}}}),"schedule");
    auto sid=s.study()["events"].toList().first().toMap()["id"];
    require(!s.learn("updateSchedule",{sid,QVariantMap{{"startAt","invalid"}}}),"invalid schedule");
    auto dir=QDir::currentPath()+"/mock-pet";
    Companion c(s,dir);c.enable(true);
    QTcpSocket sock;sock.connectToHost(QHostAddress::LocalHost,c.port());
    require(sock.waitForConnected(),"isolated loopback");
    QString pairedToken;
    auto request=[&](QString type,Json d=Json{},QString id=QString("local"),QString vaultId=QString()){
        sock.write(QJsonDocument(Json{{"id",id},{"kind","request"},{"type",type},{"payload",d},{"vaultId",vaultId}}).toJson(QJsonDocument::Compact)+'\n');
        for(int i=0;i<100;++i){
            QTest::qWait(10);
            while(sock.canReadLine()){
                auto frame=QJsonDocument::fromJson(sock.readLine()).object();
                if(frame["type"]=="auth.paired")pairedToken=frame["payload"].toObject()["token"].toString();
                if(frame["replyTo"]==id)return frame["payload"].toObject();
            }
        }
        throw std::runtime_error("mock timeout");
    };
    auto code=[](Json r){return r["error"].toObject()["code"].toString();};
    require(code(request("auth.hello",{{"clientId","one"}}))=="PAIRING_PENDING","pair");
    request("auth.hello",{{"clientId","two"}});
    require(c.request().contains("one"),"identity switched before approval");
    c.pair(true);
    require(c.clients().contains("one")&&!c.clients().contains("two")&&code(request("flashcard.quiz.request"))=="UNSUPPORTED_CAPABILITY","private");
    c.sharing(true);
    require(code(request("flashcard.quiz.request",{},"id","vlt_wrong"))=="UNAUTHORIZED","cross vault");
    auto quiz=request("flashcard.quiz.request")["data"].toObject();
    require(quiz["back"]=="PRIVATE"&&quiz["deckTitle"]=="数学"&&!quiz.contains("intervalDays")&&!quiz.contains("reps"),"quiz payload");
    Json rating{{"cardId",quiz["cardId"]},{"rating","good"}};
    for(int i=0;i<2;++i)require(request("flashcard.quiz.rate",rating)["ok"].toBool(),"review");
    require(s.study()["cards"].toList().first().toMap()["reps"].toInt()==1,"replay doubled rating");
    require(!pairedToken.isEmpty(),"pair credential absent");
    sock.abort();QTest::qWait(50);sock.connectToHost(QHostAddress::LocalHost,c.port());
    require(sock.waitForConnected()&&request("auth.hello",{{"clientId","one"},{"token",pairedToken}})["ok"].toBool(),"reconnect failed");
    require(request("flashcard.quiz.rate",rating)["ok"].toBool()&&s.study()["cards"].toList().first().toMap()["reps"].toInt()==1,
            "duplicate after reconnect");
    c.sharing(false);
    require(code(request("flashcard.quiz.rate",rating))=="UNSUPPORTED_CAPABILITY","replayed rating bypassed revocation");
    c.sharing(true);
    qInfo()<<"PASS rating redelivery after reconnect and revoked sharing";
    require(code(request("schedule.complete",{{"scheduleId",sid.toString()}}))=="INVALID_PAYLOAD","bad completion");
    require(request("schedule.complete",{{"scheduleId",sid.toString()},{"completed",true}})["ok"].toBool(),"complete");
    c.push();c.enable(false);
    require(get(dir+"/offline-snapshot.json").contains("PRIVATE"),"authorized snapshot");
    c.sharing(false);
    require(!get(dir+"/offline-snapshot.json").contains("PRIVATE"),"offline revocation");
    qInfo()<<"PASS private loopback, pairing identity, wrong vault, quiz privacy, duplicate rating, invalid schedule, offline revocation";
}
static void guardedGateway(Session &s){
    Gateway g(s);require(g.start(),"local bridge");
    QNetworkAccessManager net;net.setProxy(QNetworkProxy::NoProxy);
    auto request=[&](QString route,Json body){
        QNetworkRequest req(QUrl("http://127.0.0.1:"+QString::number(g.port())+"/v1/"+route));
        req.setRawHeader("X-Folio-Token",g.token().toLatin1());
        req.setHeader(QNetworkRequest::ContentTypeHeader,"application/json");
        auto r=net.post(req,QJsonDocument(body).toJson());
        for(int i=0;i<150&&!r->isFinished();i++)QTest::qWait(10);
        require(r->isFinished(),"bridge timeout");
        return r->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
    };
    s.select("position-reading");
    auto token=s.beginDraft();
    require(!token.isEmpty()&&s.saveDraft(token,{{"mode","study"},{"doc","position-reading"},{"body","work"}}),"bridge draft");
    auto write=request("state",{{"activeDocumentId","inbox"}});
    auto clip=request("clips",{{"text","external"}});
    qInfo()<<"active form, state/clip response"<<write<<clip<<"document"<<s.view()["id"];
    require(write==409&&clip==409&&s.view()["id"]=="position-reading","active form lost current document");
    require(s.endDraft(token,true),"end form");
    require(request("state",{{"activeDocumentId",123},{"streamEnabled",true}})==400,"malformed target");
    require(request("state",{{"activeDocumentId","inbox"},{"streamEnabled","true"}})==400,"partial command");
    require(request("clips",{{"text","stale"},{"expectedDocumentId","inbox"}})==409,"stale clip");
    require(request("state",{{"activeDocumentId","inbox"},{"expectedDocumentId","position-reading"}})==200,"valid state");
    require(request("clips",{{"text","current"},{"expectedDocumentId","inbox"}})==200,"current clip");
    s.select("position-reading");g.stop();
    qInfo()<<"PASS local bridge form, stale clip, malformed state and matching target";
}
static void updates(){
    struct Network final:QNetworkAccessManager{
        int calls=0;
        QNetworkReply *createRequest(Operation op,const QNetworkRequest &,QIODevice *data)override{
            ++calls;return QNetworkAccessManager::createRequest(op,QNetworkRequest(QUrl::fromLocalFile(QDir::currentPath()+"/local.json")),data);
        }
    } fixture;
    Pdf reader;Author rules;Session s(Vault::create(QDir::currentPath(),"versions"),&reader);s.setRules(&rules);
    auto registry=rules.run("install",{true}).toMap();
    require(registry["contextMenu"].toList().size()==1,"plugin registry");
    require(s.apply("create",{{"title","plugin test"},{"body","body"}}),"plugin card");
    const auto segment=s.view()["items"].toList().first().toMap()["sid"].toString();
    require(s.plugin("contextMenu","copy",segment).toMap()["copy"]=="[[plugin test]]","plugin command");
    int exceptions=0;QObject::connect(&rules,&Author::rejected,&s,[&]{++exceptions;});
    require(s.plugin("contextMenu","copy","gone").toMap().isEmpty(),"stale plugin action");
    require(s.plugin("unknown","copy",segment).toMap().isEmpty(),"invalid slot");
    require(!exceptions,"invalid plugin context escaped into JS exception");
    rules.run("install",{false});
    require(s.plugin("contextMenu","copy",segment).toMap().isEmpty(),"plugin disposer");
    require(rules.run("install",{true}).toMap()["command"].toList().size()==1,"plugin duplicated");
    qInfo()<<"PASS trusted bundled plugin, active and deleted segments, unknown slot, dispose and re-enable";
    Services sv(s,rules,&fixture);
    auto settle=[&]{for(int i=0;sv.busy()&&i<300;++i)QTest::qWait(10);require(!sv.busy(),"timeout");};
    sv.check(true,"https://account@mirror.invalid");require(!fixture.calls,"userinfo");
    put("local.json","{}");sv.check(false,{});settle();
    require(sv.property("info").toMap().isEmpty()&&sv.property("release").toString().contains("格式"),"bad feed");
    put("local.json",R"([{"tag_name":"v1.0.0-beta.9"},{"tag_name":"v1.0.0-beta.12"},{"tag_name":"v4.0.1","draft":true},{"tag_name":"v0.7.0","html_url":"file:///invalid"}])");
    sv.check(false,{});settle();
    require(sv.property("info").toMap()["releaseUrl"].toString().startsWith("https://github.com/haehe/folio/releases/"),"release url");
    sv.check(true,"https://mirror.invalid");settle();
    require(sv.property("info").toMap()["version"]=="1.0.0-beta.12","semver");
    const QByteArray payload(2*1024*1024+3,'@');
    auto file=QUrl::fromLocalFile(QDir::currentPath()+"/fake-update.bin");
    const auto sha=QCryptographicHash::hash(payload,QCryptographicHash::Sha256).toHex();
    Json asset{{"name","fake-update.bin"},{"size",payload.size()},{"digest",QString::fromLatin1("sha256:"+sha)}};
    auto release=[&](QString version,QJsonArray assets){
        return Json{{"tag_name",version},{"assets",assets}};
    };
    auto evaluate=[&](QJsonArray array){put("local.json",QJsonDocument(array).toJson());sv.check(false,{});settle();};
    const auto entry=release("v0.7.1",{asset});
    put(file.toLocalFile(),payload);
    evaluate({entry,release("v0.8.0-preview.1",{})});
    const auto verified=sv.inspectUpdate(file);
    require(verified["ok"].toBool()&&verified["version"]=="0.7.1","valid local package");
    require(sv.inspectUpdate(QUrl("https://example.invalid/fake-update.bin"))["reason"]=="LOCAL_ONLY","remote path");
    put(file.toLocalFile(),QByteArray(payload.size(),'!'));
    require(sv.inspectUpdate(file)["reason"]=="DIGEST","tamper");
    put(file.toLocalFile(),payload.left(20));
    require(sv.inspectUpdate(file)["reason"]=="SIZE","truncated");
    put(file.toLocalFile(),payload);
    evaluate({release("v0.7.1",{asset,asset})});
    require(sv.inspectUpdate(file)["reason"]=="AMBIGUOUS","duplicate package");
    evaluate({entry,entry});
    require(sv.inspectUpdate(file)["reason"]=="NO_DIGEST","duplicate version");
    evaluate({entry,release("v0.7.2",{})});
    require(sv.inspectUpdate(file)["reason"]=="NO_DIGEST","older digest used");
    evaluate({release("v0.7.0",{asset})});
    require(sv.inspectUpdate(file)["reason"]=="NO_UPDATE"&&get(file.toLocalFile())==payload,"downgrade");
    qInfo()<<"PASS local fake release, digest, truncated, tampered, ambiguous, mixed versions, downgrade and remote rejection";
    sv.check(true,{});sv.cancel();settle();
    require(sv.property("info").toMap().isEmpty(),"stale info");
    qInfo()<<"PASS offline feed format, proxy, cancellation, notes URL, stable and prerelease ordering";
}
// Only for preserved fault-injection trials. The driver has already copied
// each case to a new location. Never edit an original diagnostic directory.
static void recoverTrial(){
    const auto directory=QDir::current().canonicalPath();
    require(directory.contains("/native/out/pair-core/qa/recovery-"),"unsafe recovery directory");
    auto path=directory+"/sample";
    require(QDir(path).canonicalPath()==path&&!QFileInfo(path).isJunction()&&!QFileInfo(path).isSymLink(),"not a trial");
    Pdf reader;Session s(path,&reader);
    auto draft=s.recoverDraft();
    const auto id=draft.value("id").toString(),doc=draft.value("doc").toString();
    const auto final=QStringLiteral("$$\\alpha$$\n结论");
    require(!doc.isEmpty()&&draft.value("body")==final,"missing final draft");
    s.select(doc);
    auto items=s.view()["items"].toList();
    require(s.view()["id"]==doc&&items.size()==(id.isEmpty()?1:2)&&items[0].toMap()["title"]=="起点","unexpected state");
    if(draft.value("title").toString().isEmpty()){
        require(id.isEmpty()&&s.drafts().size()==1,"wrong empty title");
        qInfo()<<"PASS blank title retained for manual review, no inferred title or commit";
        return;
    }
    require(draft.value("title")=="终点","unexpected recovery title");
    QVariantMap args{{"title",draft["title"]},{"body",draft["body"]},{"expectedFolder",s.folder()},{"expectedDoc",doc}};
    if(!id.isEmpty()){
        auto existing=items[1].toMap();
        require(existing["id"]==id&&existing["title"]=="终点"&&
            (existing["body"]=="$$\\alp"||existing["body"].toString().isEmpty()),"not a partial trial");
        args["id"]=id;args["expectedBase"]=s.editStamp(id);
    }
    require(s.apply(id.isEmpty()?"create":"edit",args),"draft save");
    require(s.draft({})&&s.manage("reload",{},{},{})&&s.drafts().isEmpty(),"draft clear after commit");
    items=s.view()["items"].toList();
    require(items.size()==2&&items.at(1).toMap()["body"]==final,"draft body");
    qInfo()<<"PASS explicit recovery and reload, 2 cards, complete formula and no draft";
}
int main(int argc,char **argv){
    QGuiApplication app(argc,argv);
    app.setOrganizationName("qa");app.setApplicationName("core-check");
    QSettings::setDefaultFormat(QSettings::IniFormat);
    QSettings::setPath(QSettings::IniFormat,QSettings::UserScope,QDir::currentPath()+"/profile");
    try{
        if(argc==2&&app.arguments().at(1)=="recover"){recoverTrial();return 0;}
        if(argc==4&&app.arguments().at(1)=="submit"){submit(app.arguments().at(2),app.arguments().at(3));return 0;}
        if(argc==3&&app.arguments().at(1)=="child"){crashWriter(app.arguments().at(2));return 0;}
        releaseContention();reentry();indexWatch();race();
        probe();multi();concurrency();readback();folderCopy();packages();formulas();bridge();updates();
        auto path=QDir::currentPath()+"/api";Vault::copy(QDir("out/seed").absolutePath(),path);
        Pdf reader;Author rules;Session s(path,&reader);s.setRules(&rules);guardedGateway(s);apiTest(s);
        return 0;
    }catch(const std::exception &e){qCritical()<<e.what();return 1;}
}
