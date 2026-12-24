#include "session.h"
#include "core/drafts.h"
#include "core/crop.h"
#include <QBuffer>
#include <QSaveFile>
#include <QScopedValueRollback>
#include <QLockFile>
#include <QImageReader>
#include <QTimer>
#include <QCoreApplication>
#include <QCryptographicHash>
#include <QRegularExpression>
#include <QClipboard>
#include <QGuiApplication>
#include <QSettings>
#include <QJsonDocument>
#include <algorithm>

using namespace folio;
bool Session::ocrAvailable() const {
    QDir base(QCoreApplication::applicationDirPath());
    QDir m(modelFolder);
    return base.exists("FolioOCR.exe")&&m.exists("encoder_model.onnx")&&m.exists("decoder_model.onnx")&&m.exists("tokenizer.json");
}
bool Session::chooseModel(QUrl dir){
    auto path=dir.isEmpty()?QCoreApplication::applicationDirPath()+"/ocr":dir.toLocalFile();
    QDir m(path);
    if(queued()||path.isEmpty()||!m.exists("encoder_model.onnx")||!m.exists("decoder_model.onnx")||!m.exists("tokenizer.json")){
        emit failed("模型目录需包含编码器、解码器和 tokenizer.json，且当前无识别任务");return false;
    }
    modelFolder=m.absolutePath();
    QTimer::singleShot(0,this,[this,generation=libraryEpoch]{if(generation==libraryEpoch)resumeOcr();});
    QSettings().setValue("ocr/models",modelFolder);emit modelChanged();return true;
}
void Session::copyText(QString value){
    clipboard=value;
    if(QCoreApplication::applicationName()=="FolioNative"&&!qEnvironmentVariableIsSet("FOLIO_TEST_LIFECYCLE"))
        QGuiApplication::clipboard()->setText(value);
    emit notice("已复制到剪贴板，拖到画布可直接摘录");
}
void Session::copyCrop(const QString &asset,Json source){
    const bool formula=!source.isEmpty();
    if(formula){
        clips[asset]=std::move(source);
        const auto ready=clipResults.value(asset);
        if(autoPromote&&ready["ocrStatus"]=="ready"){
            copyText("$"+ready["candidateLatex"].toString().trimmed()+"$");
            return;
        }
    }
    copyText("![]("+asset+")");
    if(formula&&ocrAvailable()&&clipResults.value(asset)["ocrStatus"]!="ready"){
        clipResults.remove(asset);recognize("clip:"+asset);
    }
}
QString Session::addImage(const QImage &image){
    QByteArray bytes;
    QBuffer buffer(&bytes);
    buffer.open(QIODevice::WriteOnly);
    require(image.save(&buffer,"PNG"),"图片保存失败");
    return vault.putPng(bytes);
}
void Session::setup(){
    debounce.stop();
    cachedView.clear();
    cachedFragments.clear();
    const auto generation=++libraryEpoch;
    book=std::make_unique<DraftBook>(folder());
    QTimer::singleShot(0,this,[this,generation]{if(generation==libraryEpoch)resumeOcr();});
    if(QCoreApplication::applicationName()=="FolioNative"){
        settingsKey="vaults/"+QString::fromLatin1(QCryptographicHash::hash(QFileInfo(folder()).canonicalFilePath().toUtf8(),QCryptographicHash::Sha256).toHex());
        auto chosen=QSettings().value(settingsKey+"/last").toString();
        if(lib.docs.contains(chosen))current=chosen;
    }
    if(external){external=false;emit diskChanged();}
    watch();
    if(!vault.recoveryInfo.isEmpty())QTimer::singleShot(350,this,[this,generation]{if(generation==libraryEpoch)emit notice(vault.recoveryInfo);});
}
void Session::watch(){
    // A deleted watched file is removed from QFileSystemWatcher. Until it
    // comes back observe its directory, otherwise a restore has no event.
    auto index=folder()+"/.chenxi/index.json";
    QStringList paths{folder()+"/documents",folder()+"/concepts"};
    if(QFileInfo::exists(index))paths<<index;
    else paths<<folder()+"/.chenxi";
    for(const auto &dir:{"documents","concepts",".chenxi"})
        if(!QFileInfo(folder()+"/"+dir).isDir()){paths<<folder();break;}
    for(const auto &d:std::as_const(lib.docs))paths<<folder()+"/"+d.key;
    auto old=watcher.files()+watcher.directories();
    QStringList add,remove;
    QSet<QString> wanted(paths.begin(),paths.end()),observed(old.begin(),old.end());
    for(auto &p:paths)if(!observed.contains(p))add<<p;
    for(auto &p:old)if(!wanted.contains(p))remove<<p;
    if(!remove.isEmpty())watcher.removePaths(remove);
    if(!add.isEmpty())watcher.addPaths(add);
}
void Session::checkDisk(){
    // A crashed writer may leave a lock. Re-check the snapshot even then.
    bool changed=true;
    try{changed=vault.external();}catch(...){}
    if(changed!=external){external=changed;emit diskChanged();}
    watch();
}
bool Session::manage(QString action,QUrl source,QUrl destination,QString name,QString expected){
    if(committing)return false;
    try{
        const auto from=source.toLocalFile(),parent=destination.toLocalFile();
        if(action=="text"){
            QFile file(from);
            require(source.isLocalFile()&&file.size()<32000000&&file.open(QIODevice::ReadOnly),"无法打开文件，请选择小于 32 MB 的 Markdown 或文本");
            auto bytes=file.readAll();
            require(file.error()==QFile::NoError&&bytes.isValidUtf8()&&!bytes.contains('\0'),"请选择 UTF-8 文本");
            QString doc;
            if(!commit([&](Library &w){doc=w.importText(QFileInfo(from).completeBaseName(),QString::fromUtf8(bytes));}))return false;
            select(doc);emit notice("已导入正文，外部附件仍保留在原位置");return true;
        }
        if(action=="export"){
            require(destination.isLocalFile(),"请选择本地目录");
            emit notice("已导出 "+QDir::toNativeSeparators(vault.exportBundle(parent)));return true;
        }
        require(!queued(),"请等公式识别完成再切换笔记库");
        QString path;
        if(action=="reload")path=folder();
        else if(action=="open"){require(source.isLocalFile(),"请选择本地笔记库");path=from;}
        else{
            require(destination.isLocalFile()&&QDir(parent).exists()
                &&!(QDir(parent).canonicalPath()+"/").startsWith(QDir(folder()).canonicalPath()+"/",Qt::CaseInsensitive),"请选择当前库之外的目录");
            if(action=="copy"){
                require(source.isLocalFile()&&QDir(from).exists(),"请选择来源库");
                path=QDir(parent).absoluteFilePath(QDir(from).dirName()+"-Folio-"+uid("").left(8));
                Vault::copy(from,path);
            }else{
                require(action=="new"||(action=="import"&&source.isLocalFile()),"缺少来源文件");
                if(action=="import"){
                    // Use the incoming inventory, never a similarly named asset in the open vault.
                    const auto report=previewBundle(source,true);
                    if(report.isEmpty())return false;
                    const auto hash=report.value("fileFingerprint").toString();
                    require(!hash.isEmpty()&&(expected.isEmpty()||expected==report["fingerprint"]||expected==report["mergeFingerprint"]),"数据包已变或目标库有变化，请重新预览");
                    require(report.value("missing").toStringList().isEmpty(),"附件缺失，请从原库复制完整笔记库");
                    path=Vault::create(parent,name,from,hash);
                }else path=Vault::create(parent,name);
            }
        }
        Vault next(path);
        auto loaded=next.load();
        auto previous=current;
        if(path!=folder()){clips.clear();clipResults.clear();}
        vault=std::move(next);lib=std::move(loaded);
        past.clear();future.clear();lastWrite.clear();current=lib.order.first();
        setup();
        if(action=="reload"&&lib.docs.contains(previous))current=previous;
        emit libraryChanged();emit draftsChanged();refresh();
        if(action=="import")emit notice("已校验引用的附件并导入新库，请保留原库");
        else emit notice("已载入 "+QDir(path).dirName());
        return true;
    }catch(std::exception &e){emit failed(QString::fromUtf8(e.what()));return false;}
}
Session::Session(QString folder,Pdf *renderer):vault(folder),lib(vault.load()),current(lib.order.first()),pdf(renderer){
    modelFolder=QSettings().value("ocr/models",QCoreApplication::applicationDirPath()+"/ocr").toString();
    debounce.setSingleShot(true);debounce.setInterval(380);
    connect(&watcher,&QFileSystemWatcher::directoryChanged,this,[this]{debounce.start();});
    connect(&watcher,&QFileSystemWatcher::fileChanged,this,[this]{debounce.start();});
    connect(&debounce,&QTimer::timeout,this,&Session::checkDisk);
    setup();
    timeout.setSingleShot(true);
    connect(&timeout,&QTimer::timeout,&worker,&QProcess::kill);
    connect(&worker,&QProcess::finished,this,[this](int code,QProcess::ExitStatus status){
        timeout.stop();
        const auto latex=QString::fromUtf8(worker.readAllStandardOutput()).trimmed();
        if(worker.readAllStandardError().contains("DML unavailable"))emit notice("DirectML 不可用，已回退 CPU");
        if((status!=QProcess::NormalExit||code!=0)&&retryOnCpu){
            emit notice("加速进程未完成，改用独立 CPU 进程重试");
            QTimer::singleShot(0,this,[this]{startWorker("cpu");});
            return;
        }
        finishOcr(code==0&&status==QProcess::NormalExit?latex:QString{});
    });
    connect(&worker,&QProcess::errorOccurred,this,[this](QProcess::ProcessError e){
        if(e==QProcess::FailedToStart){timeout.stop();finishOcr({});}
    });
    refresh();
}
Session::~Session(){
    if(worker.state()!=QProcess::NotRunning){
        worker.disconnect(this);worker.kill();worker.waitForFinished(3000);
    }
}
static QByteArray assetHash(QString path){
    QFile file(path);
    QCryptographicHash hash(QCryptographicHash::Sha256);
    if(path.isEmpty()||!file.open(QIODevice::ReadOnly)||!hash.addData(&file)||file.error()!=QFile::NoError||file.pos()!=file.size())return {};
    return hash.result().toHex();
}
static bool matchesAsset(QString key,const QByteArray &digest){
    const auto base=QFileInfo(key).completeBaseName();
    static const QRegularExpression named("^(?:import-)?[0-9a-fA-F]{64}$");
    return !digest.isEmpty()&&(!base.contains(named)||!base.right(64).compare(QString::fromLatin1(digest),Qt::CaseInsensitive));
}
void Session::resumeOcr(){
    if(!ocrAvailable())return;
    const auto attachments=lib.index.value("formulaAttachments").toObject();
    for(auto it=attachments.begin();it!=attachments.end();++it){
        auto a=it.value().toObject();
        if(a["ocrStatus"]!="pending"||a["displayMode"]!="image"||a["id"]!=it.key())continue;
        // Older attachments can be manually reviewable images with a placeholder
        // "pending" status. Only an actual capture has a source page and box.
        auto source=a["source"].toObject();
        if(source["page"].toInt()<1||source["rect"].toArray().size()!=4)continue;
        auto pid=lib.owners.value(a["cardId"].toString());
        if(pid.isEmpty()||formulaLine(lib.parts.value(pid).body,a)<0)continue;
        recognize(it.key());
    }
}
void Session::finishOcr(QString result){
    // Replacing QML delegates mid-gesture would steal the mouse grab.
    if(interacting||committing){QTimer::singleShot(60,this,[this,result]{finishOcr(result);});return;}
    const auto id=std::exchange(workerId,{});
    const auto source=std::exchange(workerSource,{});
    const auto stamp=now();
    auto clean=rules?rules->run("cleanAndValidateLatex",{result}).toMap():QVariantMap{};
    if(rules)result=clean["ok"].toBool()?clean["latex"].toString():QString{};
    bool success=!result.isEmpty()&&result.size()<=4096&&!result.contains('\n')&&!result.contains('\r')&&!result.contains('$');
    const bool copied=id.startsWith("clip:");
    const auto asset=source["cropAsset"].toString();
    auto expected=std::exchange(workerImageHash,{});
    if(success&&(expected.isEmpty()||expected!=assetHash(vault.asset(asset)))){
        success=false;emit notice("原图已改变，未采用识别结果");
    }
    const bool promote=autoPromote&&!book->editing();
    if(copied){
        Json cache{{"ocrStatus",success?"ready":"failed"}};
        if(success)cache["candidateLatex"]=result;
        if(clean.contains("equationTag"))cache["equationTag"]=clean["equationTag"].toString();
        clipResults[asset]=cache;
    }
    auto amend=[&](Library &w,const QString &id,const Json &source){
        auto a=w.meta("formulaAttachments",id);
        if(a.isEmpty()||a["ocrStatus"]=="confirmed"||a["cardId"]!=source["cardId"]||
           a["cropAsset"]!=source["cropAsset"]||a["source"]!=source["source"]||
           a["displayMode"]!="image"||a.value("candidateLatex")!=source.value("candidateLatex"))return false;
        auto p=w.parts.value(w.owners.value(a["cardId"].toString()));
        if(p.id.isEmpty()||formulaLine(p.body,a)<0)return false;
        a["ocrStatus"]=success?"ready":"failed";a["updatedAt"]=stamp;
        if(success)a["candidateLatex"]=result;
        if(clean.contains("equationTag"))a["equationTag"]=clean["equationTag"].toString();
        w.setMeta("formulaAttachments",id,a);
        if(success&&promote&&a["ocrStatus"]=="ready"){
            auto doc=w.documentOf(p.id);
            w.changeFormula(doc,p.id,id,result);
        }
        return true;
    };
    auto update=[&](Library &w){
        if(!copied)return amend(w,id,source);
        bool any=false;
        for(auto v:w.index.value("formulaAttachments").toObject()){
            auto a=v.toObject();
            if(a["cropAsset"]==asset&&a["ocrStatus"]=="pending"&&a["source"]==source["source"])
                any|=amend(w,a.value("id").toString(),a);
        }
        return any;
    };
    try{
        // Candidate metadata is not a user command. Preserve redo, including
        // an undone crop which may only exist in a future state.
        auto next=lib;
        bool changedHere=update(next);
        if(changedHere){vault.save(lib,next);lib=next;cachedView.clear();cachedFragments.clear();}
        for(auto &state:past)update(state.lib);
        for(auto &state:future)update(state.lib);
        if(copied&&success&&promote&&!changedHere){
            const auto previous="![]("+asset+")";
            const bool isolated=QCoreApplication::applicationName()!="FolioNative"||qEnvironmentVariableIsSet("FOLIO_TEST_LIFECYCLE");
            if(clipboard==previous&&(isolated||QGuiApplication::clipboard()->text()==previous)){
                copyText("$$ "+result+" $$");emit notice("剪贴板中的公式已转为 LaTeX");
            }
        }
        if(changedHere){emit changed();emit notice(success?(promote?"校验通过，已转为 LaTeX":"公式已识别，点卡片上的 Σ 校对"):"未能识别，已保留原图");}
    }catch(const std::exception &e){checkDisk();emit failed(QString::fromUtf8(e.what()));}
    emit queueChanged();
    QTimer::singleShot(0,this,&Session::nextOcr);
}
void Session::recognize(QString id){
    if(id.isEmpty()||workerId==id||pending.contains(id))return;
    if(id.startsWith("clip:")){
        if(!clips.contains(id.mid(5)))return;
    }else if(lib.meta("formulaAttachments",id).isEmpty())return;
    pending<<id;emit queueChanged();nextOcr();
}
void Session::nextOcr(){
    if(!workerId.isEmpty()||pending.isEmpty())return;
    auto id=pending.takeFirst();
    auto a=lib.meta("formulaAttachments",id);
    if(id.startsWith("clip:")){
        auto asset=id.mid(5);
        a=Json{{"source",clips.value(asset)},{"cropAsset",asset}};
    }
    if(a.isEmpty()){
        for(auto it=future.crbegin();it!=future.crend()&&a.isEmpty();++it)a=it->lib.meta("formulaAttachments",id);
    }
    workerId=id;workerSource=a;
    startWorker(backend);
}
void Session::startWorker(QString provider){
    retryOnCpu=provider!="cpu";
    QFile input(vault.asset(workerSource["cropAsset"].toString()));
    auto exe=QCoreApplication::applicationDirPath()+"/FolioOCR.exe";
    if(!QFileInfo::exists(exe)||input.fileName().isEmpty()||!input.open(QIODevice::ReadOnly)||input.size()>128*1024*1024){
        finishOcr({});return;
    }
    auto bytes=input.readAll();
    auto digest=QCryptographicHash::hash(bytes,QCryptographicHash::Sha256).toHex();
    if(input.error()!=QFile::NoError||bytes.isEmpty()||!matchesAsset(input.fileName(),digest)||
       (!workerImageHash.isEmpty()&&workerImageHash!=digest)){
        finishOcr({});return;
    }
    workerImageHash=digest;
    timeout.start(45000);
    worker.start(exe,{modelFolder,provider});
    if(workerId.isEmpty())return;
    worker.write(bytes);
    worker.closeWriteChannel();
    emit notice("正在本地识别公式…");
}
Json Session::readerSource()const{
    return transientPdf.isEmpty()?lib.meta("documents",current)["pdfSource"].toObject():transientPdf;
}
QVariantMap Session::formulaSource(QString attachmentId){
    try{
        const auto a=lib.meta("formulaAttachments",attachmentId);
        const auto sid=a["cardId"].toString();
        require(lib.owners.contains(sid),"公式来源已删除");
        auto src=a["source"].toObject();
        auto key=src["pdfPath"].toString();
        if(key.startsWith("../assets/"))key.remove(0,3);
        require(!key.isEmpty(),"该截图没有 PDF 来源");
        auto full=vault.asset(key);
        require(!full.isEmpty()&&key.endsWith(".pdf",Qt::CaseInsensitive),"来源 PDF 缺失");
        auto recorded=src["pdfHash"].toString();
        // 0.7.0 also uses the base name for non-content-addressed PDFs.
        const bool verified=recorded.contains(QRegularExpression("^[0-9a-fA-F]{64}$"));
        const auto actual=assetHash(full);
        require(matchesAsset(key,actual)&&(!verified||!recorded.compare(QString::fromLatin1(actual),Qt::CaseInsensitive)),"来源 PDF 已变化，请核对原文件");
        auto rect=src["rect"].toArray();
        require(src["page"].toInt()>0&&rect.size()==4,"公式页码或框选位置无效");
        for(auto v:rect)require(v.isDouble()&&v.toDouble()>=0&&v.toDouble()<=1,"公式框选位置无效");
        require(rect[2].toDouble()>0&&rect[3].toDouble()>0&&rect[0].toDouble()+rect[2].toDouble()<=1.000001&&
                rect[1].toDouble()+rect[3].toDouble()<=1.000001,"公式框选位置越界");
        QString doc;
        for(auto id:lib.order)if(lib.meta("documents",id)["pdfSource"].toObject()["path"]==key){
            doc=id;if(id==current)break;
        }
        return Json{{"doc",doc},{"path",key},{"type","pdf"},{"label",QFileInfo(key).fileName()},
                    {"page",src["page"]},{"rect",rect},{"verified",verified}}.toVariantMap();
    }catch(const std::exception &e){emit failed(QString::fromUtf8(e.what()));return {};}
}
bool Session::openFormulaSource(QString attachmentId){
    auto data=formulaSource(attachmentId);
    if(data.isEmpty())return false;
    const auto page=data["page"].toInt();
    auto target=vault.asset(data["path"].toString());
    if(target.isEmpty()||!pdf->open(target,page)||pdf->number!=page){
        refresh();emit failed("无法打开公式来源页");return false;
    }
    data.remove("doc");data.remove("verified");
    cachedView.clear();
    cachedFragments.clear();
    transientPdf=Json::fromVariantMap(data);path=target;
    ++revision;emit pageChanged();emit changed();return true;
}
void Session::closeFormulaSource(){if(!transientPdf.isEmpty())refresh();}
void Session::refresh(){
    cachedView.clear();
    cachedFragments.clear();
    transientPdf={};
    const auto src=lib.meta("documents",current)["pdfSource"].toObject();
    path=vault.asset(src["path"].toString());
    int n=src["page"].toInt(1);
    if(!settingsKey.isEmpty()){
        QSettings prefs;
        prefs.setValue(settingsKey+"/last",current);
        if(!path.isEmpty())n=prefs.value(settingsKey+"/pages/"+current+"/"+QFileInfo(path).fileName(),n).toInt();
    }
    go(n);
    emit changed();
}
void Session::select(QString doc){
    if(committing)return;
    if(!lib.docs.contains(doc))return;
    current=doc;
    refresh();
}
QUrl Session::asset(QString name) const {
    auto file=vault.asset(name);
    return file.isEmpty()?QUrl():QUrl::fromLocalFile(file);
}
void Session::go(int page) {
    if(!pdf->open(path,page) && !path.isEmpty())emit failed("PDF 无法加载，请检查文件或 PDFium 组件");
    if(transientPdf.isEmpty()&&!settingsKey.isEmpty()&&!path.isEmpty()&&pdf->number)
        QSettings().setValue(settingsKey+"/pages/"+current+"/"+QFileInfo(path).fileName(),pdf->number);
    ++revision;
    emit pageChanged();
}
QVariantMap Session::reader() const {
    return {{"count",pdf->count},{"page",pdf->number},{"ratio",pdf->ratio},{"revision",revision},{"tracing",!transientPdf.isEmpty()}};
}
QString Session::extract(double x,double y,double w,double h){return pdf->selected({x,y,w,h});}
QVariantMap Session::inspect(QString pid) const {
    if(!lib.docs.value(current).order.contains(pid))return {};
    const auto part=lib.parts.value(pid);
    QJsonArray refs,edges;
    for(auto doc=lib.docs.cbegin();doc!=lib.docs.cend();++doc){
        for(auto id:doc->order){
            auto p=lib.parts.value(id);
            if(p.segment==part.segment&&p.reference&&id!=pid)
                refs<<Json{{"doc",doc.key()},{"id",id},{"title",doc->title},{"context",p.context()}};
        }
    }
    for(auto val:lib.index.value("links").toArray()){
        auto e=val.toObject();
        if(e["a"]!=part.segment&&e["b"]!=part.segment)continue;
        QString peer=e[e["a"]==part.segment?"b":"a"].toString();
        auto owner=lib.owners.value(peer);
        if(owner.isEmpty())continue;
        auto local=lib.docs.value(e["documentId"].toString(current));
        auto target=owner;
        for(auto id:local.order)if(lib.parts.value(id).segment==peer){target=id;break;}
        e["peerId"]=target;e["peerDoc"]=lib.documentOf(target);e["peerTitle"]=lib.parts.value(owner).title;
        edges<<e;
    }
    return Json{{"refs",refs},{"links",edges}}.toVariantMap();
}
// 被引用的位置：返回全库中引用指定碎片的其他碎片（[[双链]]、对比对象 compareTargets）
// 以及指向它的引用放置；compare=true 的条目在书写页下方单独分栏显示。
QVariantList Session::backlinks(QString pid) const {
    QVariantList out;
    if(pid.isEmpty()||!lib.parts.contains(pid))return out;
    const auto part=lib.parts.value(pid);
    const auto sid=part.segment;
    if(sid.isEmpty())return out;
    const auto owner=lib.parts.value(lib.owners.value(sid));
    QStringList names;
    names<<owner.title.trimmed().toLower();
    for(const auto &v:lib.meta("segments",sid).value("aliases").toArray())names<<v.toString().trimmed().toLower();
    names.removeAll("");
    if(names.isEmpty())return out;
    static const QRegularExpression linkRe(R"(\[\[([^|#\]\n]+)(?:[|#][^\]\n]*)?\]\])");
    auto mentions=[&](const QString &text){
        auto it=linkRe.globalMatch(text);
        while(it.hasNext())if(names.contains(it.next().captured(1).trimmed().toLower()))return true;
        return false;
    };
    QSet<QString> seen;
    for(const auto &docId:lib.order){
        const auto &doc=lib.docs.value(docId);
        for(const auto &id:doc.order){
            if(id==pid||!lib.parts.contains(id))continue;
            const auto &p=lib.parts.value(id);
            if(p.reference){
                if(p.segment!=sid)continue;
                const QString key=docId+"/"+id;
                if(seen.contains(key))continue;
                seen.insert(key);
                out.append(QVariantMap{{"docId",docId},{"docTitle",doc.title},{"id",id},{"title",owner.title},
                    {"kind","reference"},{"line",-1},{"where","引用"},{"snippet",p.context().simplified().left(120)},{"compare",false}});
                continue;
            }
            if(p.segment==sid)continue;
            const auto meta=lib.meta("segments",p.segment);
            const QString kind=meta["kind"].toString();
            bool targetHit=false;
            for(const auto &tv:meta.value("compareTargets").toArray())if(tv.toString()==sid)targetHit=true;
            const bool compare=(kind=="compare")||targetHit;
            const bool titleHit=mentions(p.title);
            int line=-1;
            QString snippet=titleHit?p.title.trimmed().left(120):QString();
            const auto rows=p.body.split('\n');
            for(int n=0;n<rows.size();++n)
                if(mentions(rows[n])){line=n;snippet=rows[n].trimmed().left(120);break;}
            if(line<0&&!titleHit&&!targetHit)continue;
            if(line<0&&!titleHit){
                for(const auto &ln:rows){const auto t=ln.trimmed();if(!t.isEmpty()){snippet=t.left(120);break;}}
            }
            const QString key=docId+"/"+id;
            if(seen.contains(key))continue;
            seen.insert(key);
            out.append(QVariantMap{{"docId",docId},{"docTitle",doc.title},{"id",id},{"title",p.title},
                {"kind",kind.isEmpty()?QString("text"):kind},{"line",line},{"where",titleHit?QString("标题"):QString("行")},
                {"snippet",snippet},{"compare",compare}});
        }
    }
    return out;
}
QString Session::exportNote(QUrl parent,QVariantList chapters){
    try{
        require(parent.isLocalFile(),"请选取本地目录");
        auto file=vault.exportNote(lib,current,parent.toLocalFile(),QJsonArray::fromVariantList(chapters));
        emit notice("已导出到 "+QDir::toNativeSeparators(file));
        return file;
    }catch(std::exception &e){emit failed(QString::fromUtf8(e.what()));return {};}
}
QString Session::importImage(QUrl file){
    QImageReader input(file.toLocalFile());
    input.setAutoTransform(true);
    const QSize size=input.size();
    if(file.isLocalFile()&&size.isValid()&&qint64(size.width())*size.height()<=48000000){
        auto img=input.read();
        try{if(!img.isNull())return "![]("+addImage(img)+")";}
        catch(const std::exception &e){emit failed(QString::fromUtf8(e.what()));return {};}
    }
    emit failed("无法读取图片或像素数超过 4800 万");return {};
}
QVariantMap Session::recoverDraft(){
    try{return book->legacyRead();}
    catch(const std::exception &e){emit failed(QString::fromUtf8(e.what()));return {};}
}
bool Session::draft(QVariantMap data){
    try{book->legacySave(data);}
    catch(const std::exception &e){emit failed(QString::fromUtf8(e.what()));return false;}
    emit draftsChanged();return true;
}
QVariantList Session::drafts(){
    try{
        QString warning;
        auto list=book->all(warning);
        if(!warning.isEmpty())emit failed(warning);
        return list;
    }catch(const std::exception &e){emit failed(QString::fromUtf8(e.what()));return {};}
}
QString Session::beginDraft(QString key){
    try{
        auto token=book->begin(key,current);
        if(!key.isEmpty())emit draftsChanged();
        return token;
    }catch(const std::exception &e){emit failed(QString::fromUtf8(e.what()));return {};}
}
bool Session::saveDraft(QString token,QVariantMap data){
    try{book->save(token,data);}
    catch(const std::exception &e){emit failed(QString::fromUtf8(e.what()));emit draftsChanged();return false;}
    emit draftsChanged();return true;
}
bool Session::endDraft(QString token,bool discard){
    try{book->end(token,discard);}
    catch(const std::exception &e){emit failed(QString::fromUtf8(e.what()));return false;}
    emit draftsChanged();return true;
}
static QString stamp(const QJsonObject &object){
    return QString::fromLatin1(QCryptographicHash::hash(QJsonDocument(object).toJson(QJsonDocument::Compact),QCryptographicHash::Sha256).toHex());
}
QString Session::editStamp(QString pid) const{
    const auto doc=lib.docs.value(current);
    Json data{{"folder",folder()},{"doc",current},{"header",doc.header}};
    if(!pid.isEmpty()){
        if(!doc.order.contains(pid))return {};
        const auto p=lib.parts.value(pid);
        const auto owner=lib.owners.value(p.segment);
        data["placement"]=p.raw;
        data["owner"]=lib.parts.value(owner).raw;
        data["meta"]=lib.meta("segments",p.segment);
        data["slice"]=lib.meta("placements",pid)["sliceAnchor"];
        data["marks"]=lib.meta("placements",owner)["derivationBlocks"];
        Json formulas;
        for(auto entry:lib.index.value("formulaAttachments").toObject()){
            const auto a=entry.toObject();
            if(a["cardId"]==p.segment)formulas[a["id"].toString()]=a;
        }
        data["formulas"]=formulas;
    }
    return stamp(data);
}
bool Session::guard(const Json &a){
    if((a.contains("expectedFolder")&&a["expectedFolder"]!=folder())||
       (a.contains("expectedDoc")&&a["expectedDoc"]!=current)||
       (a.contains("draftToken")&&!book->valid(a["draftToken"].toString(),current))){
        emit failed("编辑已结束或来源已切换，未写入当前文档");return false;
    }
    return true;
}
void Session::preserveConflict(QString action,QVariantMap args){
    if(!QStringList{"edit","create","document","rename","formula"}.contains(action))return;
    const auto part=lib.parts.value(args.value("id").toString());
    auto mode=action=="edit"||action=="create"?QString("card"):action;
    if(part.reference)mode="reference";
    if(action=="formula")mode="review";
    if(action=="document"&&args.value("concept").toBool())mode="concept";
    if(mode=="card"&&lib.docs.value(current).conceptPage())mode="sheet";
    // A saved editor already has a recoverable checkpoint. Keep its extra
    // fields (e.g. a pending derivation), never overwrite it with apply args.
    const auto token=args.value("draftToken").toString();
    if(book->checkpointed(token,part.id,current,args))return;
    const auto owner=lib.parts.value(lib.owners.value(part.segment));
    args.remove("draftToken");
    args["mode"]=mode;args["doc"]=current;args["conflict"]=true;
    // A fork is always reviewed as a separate copy. A stale base or a
    // grouping ID cannot authorize a write after a reload.
    for(QString key:{"expectedBase","expectedFolder","expectedDoc","writeGroup","live","base"})args.remove(key);
    if(!args.contains("title"))args["title"]=owner.title;
    if(!args.contains("body"))args["body"]=owner.body;
    args["marks"]=args.value("derivations").toList();
    args["tags"]=args.value("tags").toStringList().join("，");
    try{
        auto copy=book->begin({},current);
        try{book->save(copy,args);}catch(...){book->end(copy,false);throw;}
        book->end(copy,false);
        emit draftsChanged();emit notice("未覆盖外部版本，已保留冲突副本");
    }catch(const std::exception &e){emit failed(QString::fromUtf8(e.what()));}
}
QString Session::pasteImage(){
    const auto image=QGuiApplication::clipboard()->image();
    if(image.isNull())return {};
    try{return "![]("+addImage(image)+")";}
    catch(std::exception &e){emit failed(QString::fromUtf8(e.what()));return {};}
}
QVariantList Session::search(QString query) const {
    QVariantList results;
    QStringList tokens;
    static const QRegularExpression pattern(R"(#?\[\[[^\]]+\]\]|\S+)");
    auto m=pattern.globalMatch(query.toLower());
    while(m.hasNext())tokens<<m.next().captured();
    if(tokens.isEmpty())return {};
    for(auto docId:lib.order){
        const auto &doc=lib.docs[docId];
        for(auto id:doc.order){
            auto p=lib.parts.value(id);
            if(p.reference)continue;
            auto names=p.names();
            if(doc.conceptPage())names<<doc.title;
            QStringList aliases;
            for(const auto &av:lib.meta("segments",p.segment).value("aliases").toArray()){
                const auto a=av.toString().trimmed();
                if(!a.isEmpty())aliases<<a;
            }
            auto label=lib.meta("segments",p.segment)["source"].toObject()["label"].toString();
            auto haystack=(p.title+"\n"+p.body+"\n"+doc.title+"\n"+label+"\n"+names.join("\n")+"\n"+aliases.join("\n")).toLower();
            bool ok=true;
            for(auto token:tokens){
                if(!token.startsWith('#')&&!token.startsWith("[[")){ok=haystack.contains(token);}
                else {
                    if(token.startsWith('#'))token.remove(0,1);
                    if(token.startsWith("[[")&&token.endsWith("]]"))token=token.mid(2,token.size()-4);
                    ok=p.title.toLower()==token;
                    for(auto name:names)if(name.toLower()==token||name.toLower().startsWith(token+"/"))ok=true;
                    for(const auto &a:aliases)if(a.toLower()==token)ok=true;
                }
                if(!ok)break;
            }
            if(ok)results<<QVariantMap{{"doc",docId},{"owner",doc.title},{"id",id},{"sid",p.segment},{"title",p.title},{"body",p.body.left(120)}};
        }
    }
    return results;
}
QVariantList Session::sources() const{
    QVariantList list;
    for(const auto &doc:lib.order)if(doc!=current){
        for(const auto &pid:lib.docs.value(doc).order){
            auto p=lib.parts.value(pid);
            if(!p.reference)list.append(QVariantMap{{"id",pid},{"documentId",doc},{"origin",lib.docs.value(doc).title},
                {"title",p.title},{"body",p.body},{"tags",p.tags()}});
        }
    }
    return list;
}
QVariantList Session::allFragments() const{
    if(!cachedFragments.isEmpty())return cachedFragments;
    QVariantList list;
    // 入向引用计数（usage）：① 指向该 segment 的 reference 放置；② 其他非自身碎片
    // title/body 中的 [[title]] / [[alias]] / [[title#L...]] 精确匹配；③ 其他碎片 compareTargets 包含该 sid。
    QMap<QString,int> usage;
    for(const auto &docId:lib.order)
        for(const auto &pid:lib.docs[docId].order){
            const auto &p=lib.parts.value(pid);
            if(p.reference)usage[p.segment]++;
        }
    QMap<QString,QString> nameToSeg;
    for(const auto &docId:lib.order)
        for(const auto &pid:lib.docs[docId].order){
            const auto &p=lib.parts.value(pid);
            if(p.reference)continue;
            const auto seg=p.segment;
            nameToSeg[p.title.trimmed().toLower()]=seg;
            const auto aliases=lib.meta("segments",seg).value("aliases").toArray();
            for(const auto &av:aliases)nameToSeg[av.toString().trimmed().toLower()]=seg;
        }
    static const QRegularExpression linkRe(R"(\[\[([^|#\]\n]+)(?:[|#][^\]\n]*)?\]\])");
    for(const auto &docId:lib.order)
        for(const auto &pid:lib.docs[docId].order){
            const auto &p=lib.parts.value(pid);
            if(p.reference)continue;
            const auto text=p.title+"\n"+p.body;
            auto it=linkRe.globalMatch(text);
            while(it.hasNext()){
                const auto name=it.next().captured(1).trimmed().toLower();
                const auto seg=nameToSeg.value(name);
                if(!seg.isEmpty()&&seg!=p.segment)usage[seg]++;
            }
        }
    for(const auto &docId:lib.order)
        for(const auto &pid:lib.docs[docId].order){
            const auto &p=lib.parts.value(pid);
            if(p.reference)continue;
            const auto targets=lib.meta("segments",p.segment).value("compareTargets").toArray();
            for(const auto &tv:targets)if(!tv.toString().isEmpty())usage[tv.toString()]++;
        }
    for(const auto &docId:lib.order){
        const auto &doc=lib.docs[docId];
        for(const auto &pid:doc.order){
            const auto &p=lib.parts.value(pid);
            if(p.reference)continue;
            const auto segMeta=lib.meta("segments",p.segment);
            const auto fragKind=segMeta["kind"].toString();
            QStringList preview;
            for(const auto &line:p.body.split('\n')){
                auto t=line.trimmed();
                if(!t.isEmpty()){preview<<t;if(preview.size()>=4)break;}
            }
            // 引用缩略别名（Title Alias）。
            const auto aliases=segMeta.value("aliases").toArray().toVariantList();
            // 最多 40 条非空逻辑行：多行 $$...$$ 归并为同一逻辑行，n 为起始 0-based 行号。
            QVariantList lines;
            {
                const auto raw=p.body.split('\n');
                bool math=false;
                for(int i=0;i<raw.size();++i){
                    const auto line=raw[i];
                    if(!math){
                        QVariantMap row;
                        row["n"]=i;
                        row["text"]=line;
                        lines.append(row);
                    }else if(!lines.isEmpty()){
                        auto m=lines.last().toMap();
                        m["text"]=m["text"].toString()+"\n"+line;
                        lines.last()=m;
                    }
                    if((line.count("$$")%2)!=0)math=!math;
                }
                QVariantList out;
                for(const auto &v:lines){
                    auto m=v.toMap();
                    if(m["text"].toString().trimmed().isEmpty())continue;
                    out.append(m);
                    if(out.size()>=40)break;
                }
                lines=out;
            }
            list.append(QVariantMap{{"id",pid},{"sid",p.segment},{"docId",docId},{"docTitle",doc.title},
                {"title",p.title},{"body",p.body.left(400)},{"previewLines",preview},
                {"aliases",aliases},{"lines",lines},
                {"kind",fragKind.isEmpty()?QString("text"):fragKind},
                {"usage",usage.value(p.segment)},
                {"workspaceId",lib.meta("documents",docId)["workspaceId"].toString()},
                {"tags",QJsonArray::fromStringList(p.tags()).toVariantList()},
                {"emptyBody",p.body.trimmed().isEmpty()},
                {"compareTargets",segMeta.value("compareTargets").toArray().toVariantList()}});
        }
    }
    cachedFragments=list;
    return list;
}
QVariantMap Session::view() const {
    if(!cachedView.isEmpty()&&cachedView.value("id")==current)return cachedView;
    if(!lib.docs.contains(current))return {};
    const auto &doc=lib.docs[current];
    QJsonArray docs,items,links,history;
    QSet<QString> extra;
    const auto plan=lib.readingOrder(current,&extra);
    const auto frames=lib.meta("documents",current)["frames"].toArray();
    QStringList tags;
    QMap<QString,QString> ownerIds;
    QMap<QString,int> uses;
    int affected=0;
    for(auto id:lib.order){
        const auto &d=lib.docs[id];
        QJsonArray sheets;
        QString text;
        int itemCount=0;
        bool paper=!lib.meta("documents",id)["pdfSource"].toObject().isEmpty();
        for(auto pid:d.order){
            const auto &p=lib.parts[lib.owners[lib.parts[pid].segment]];
            if(lib.parts[pid].reference)uses[p.segment]++;
            else {ownerIds[p.segment]=id;tags<<p.tags();itemCount++;}
            paper|=lib.meta("segments",p.segment)["source"].toObject()["type"]=="pdf";
            if(QCoreApplication::applicationName()!="FolioNative")text+=p.title+"\n"+p.body+"\n";
            if(d.conceptPage()&&!lib.parts[pid].reference)sheets.append(Json{{"id",pid},{"title",p.title},{"body",p.body.left(1024)}});
        }
        docs.append(Json{{"id",id},{"title",d.title},{"concept",d.conceptPage()},{"sheets",sheets},{"text",text},
            {"paper",paper},{"description",d.header.section('\n',1).trimmed()},{"label",lib.meta("documents",id)["pdfSource"].toObject()["label"]},
            {"workspaceId",lib.meta("documents",id)["workspaceId"].toString()},{"inbox",lib.meta("documents",id)["inbox"].toBool()},
            {"itemCount",itemCount}});
    }
    QSet<QString> here;
    QMap<QString,QList<Json>> attachments;
    for(auto val:lib.index.value("formulaAttachments").toObject()){
        auto a=val.toObject();
        const auto sid=a["cardId"].toString();
        int row=formulaLine(lib.parts.value(lib.owners.value(sid)).body,a);
        if(row<0)continue;
        a["row"]=row;
        attachments[sid].append(a);
    }
    for(auto id:doc.order){
        auto part=lib.parts[id], owner=lib.parts[lib.owners[part.segment]];
        Json v=lib.meta("placements",id);
        Json s=lib.meta("segments",part.segment);
        v["id"]=id; v["sid"]=part.segment; v["title"]=owner.title; v["body"]=owner.body;
        v["reference"]=part.reference;
        QJsonArray derivations;
        for(const auto b:v.value("derivationBlocks").toArray()){
            const auto block=b.toObject();
            auto n=resolveLine(owner.body,block["anchor"].toObject());
            if(n>=0)derivations.append(Json{{"line",n},{"mode",block["mode"]}});
        }
        v["derivations"]=derivations;
        v["tags"]=QJsonArray::fromStringList(owner.tags());
        v["owner"]=ownerIds.value(part.segment);v["ownerId"]=owner.id;
        v["originTitle"]=lib.docs.value(ownerIds.value(part.segment)).title;
        auto names=owner.names();
        if(lib.docs.value(ownerIds.value(part.segment)).conceptPage())names<<v["originTitle"].toString();
        names.removeDuplicates();v["concepts"]=QJsonArray::fromStringList(names);
        v["color"]=s["color"];
        v["usage"]=uses.value(part.segment);
        v["checkedLines"]=v.value("checkedLines").toArray();
        v["aliases"]=s.value("aliases").toArray();
        if(!part.reference)affected+=uses.value(part.segment);
        if(attachments.contains(part.segment)){
            auto &list=attachments[part.segment];
            std::sort(list.begin(),list.end(),[](const Json &l,const Json &r){return l["row"].toInt()<r["row"].toInt();});
            QJsonArray all;
            for(const auto &a:std::as_const(list))all.append(a);
            v["formula"]=all.first();v["formulas"]=all;
        }
        const auto kind=s["kind"].toString();
        v["kind"]=kind.isEmpty()?QString("text"):kind;
        v["compareTargets"]=s.value("compareTargets").toArray();
        const auto createdAt=s["createdAt"].toString();
        v["createdAt"]=createdAt;
        v["updatedAt"]=s["updatedAt"].toString(createdAt);
        v["source"]=s["source"];
        v["context"]=part.context();
        v["extra"]=extra.contains(id);
        for(auto frame:frames)if(frame.toObject()["memberIds"].toArray().contains(id))
            v["frameTitle"]=frame.toObject()["title"];
        auto anchor=v.value("sliceAnchor").toObject();
        int line=resolveLine(owner.body,anchor);
        v["sliceLine"]=line;
        const auto label=line>=0?lineLabel(owner.body,line):QString{};
        v["placementTitle"]=label.isEmpty()?owner.title:label;
        v["lost"]=!anchor.isEmpty()&&line<0;
        QJsonArray rows;
        for(auto entry:lib.index.value("links").toArray()){
            auto e=entry.toObject();
            if(e["b"]!=part.segment||e["documentId"].toString(current)!=current)continue;
            auto original=lib.parts.value(lib.owners.value(e["a"].toString()));
            if(original.id.isEmpty())continue;
            for(auto row:e["rowRefs"].toArray()){
                auto r=row.toObject();
                int from=resolveLine(original.body,r["sourceAnchor"].toObject());
                int dest=resolveLine(owner.body,r["targetAnchor"].toObject());
                rows<<Json{{"source",original.id},{"sid",original.segment},{"doc",ownerIds.value(original.segment)},{"title",original.title},
                    {"sourceLine",from},{"whole",r["sourceWholeCard"].toBool()},{"sourceBody",original.body},
                    {"sourceDoc",lib.docs.value(ownerIds.value(original.segment)).title},
                    {"body",from>=0?lineLabel(original.body,from):original.body},{"line",dest},{"target",lineLabel(owner.body,dest)}};
            }
        }
        v["rows"]=rows;
        here.insert(part.segment);
        items.append(v);
    }
    for(auto link:lib.index.value("links").toArray()){
        auto edge=link.toObject();
        if(here.contains(edge["a"].toString()) && here.contains(edge["b"].toString()) &&
                edge["documentId"].toString(current)==current)links.append(edge);
    }
    for(auto h:lib.index.value("history").toArray()){
        auto e=h.toObject();
        if(e["documentId"]!=current)continue;
        e["title"]=lib.parts[lib.owners[e["segmentId"].toString()]].title;
        if(e.contains("targetId"))e["targetTitle"]=lib.parts[lib.owners[e["targetId"].toString()]].title;
        history.prepend(e);
    }
    tags.removeDuplicates();
    cachedView=Json{{"docs",docs},{"id",current},{"title",doc.title},{"concept",doc.conceptPage()},
                {"tags",QJsonArray::fromStringList(tags)},{"affected",affected},{"canUndo",!past.isEmpty()},{"canRedo",!future.isEmpty()},
                {"description",doc.header.section('\n',1).trimmed()},{"items",items},{"links",links},{"frames",frames},{"plan",QJsonArray::fromStringList(plan)},
                {"pdf",transientPdf.isEmpty()?lib.meta("documents",current)["pdfSource"]:QJsonValue(transientPdf)},{"history",history},{"stream",lib.meta("documents",current)["pdfStreamSession"].toObject()["enabled"].toBool()},
                {"workspaces",lib.index.value("workspaces").toArray()}}.toVariantMap();
    return cachedView;
}
static QVariantMap studyData(const Library &lib){
    QVariantMap data;
    for(QString key:{"schedules","flashcardDecks","flashcards"})
        data[key]=lib.index[key].toObject().toVariantMap();
    return data;
}
QVariantMap Session::study(QString vaultId) const {
    return rules?rules->run("studyView",{studyData(lib),vaultId}).toMap():QVariantMap{};
}
QString Session::studyStamp()const{
    return stamp(Json::fromVariantMap(studyData(lib)));
}
bool Session::learnChecked(QString name,QVariantList args,QVariantMap expected){
    if(!guard(Json::fromVariantMap(expected)))return false;
    if(expected.contains("expectedStudy")&&expected.value("expectedStudy")!=studyStamp()){
        emit failed("学习记录已改变，请核对后再保存");return false;
    }
    return learn(name,args);
}
bool Session::learn(QString name,QVariantList args){
    if(committing)return false;
    if(!rules){emit failed("学习服务未就绪");return false;}
    auto result=rules->run("studyChange",{studyData(lib),name,args});
    if(!result.isValid())return false;
    if(result.toMap()==studyData(lib))return true;
    return commit([&](Library &w){
        auto out=Json::fromVariantMap(result.toMap());
        for(QString key:{"schedules","flashcardDecks","flashcards"}){
            if(out[key].toObject().isEmpty())w.index.remove(key);
            else w.index[key]=out[key];
        }
    });
}
bool Session::commit(std::function<void(Library&)> work,QString group,bool copyOnly){
    // Direct Qt signals can re-enter the session before apply has preserved
    // the rejected input. Do not let a handler replace its vault or owner.
    if(committing)return false;
    QScopedValueRollback<bool> guardCommit(committing,true);
    auto next=lib;
    try {
        work(next);
        if(copyOnly)return true;
        vault.save(lib,next);
    } catch(std::exception &e){checkDisk();emit failed(QString::fromUtf8(e.what()));return false;}
    if(group.isEmpty()||lastWrite!=group)past.append({lib,current});
    lastWrite=group;
    if(past.size()>60)past.removeFirst();
    future.clear();
    lib=next;
    cachedView.clear();
    cachedFragments.clear();
    watch();
    if(!lib.docs.contains(current))current=lib.order.first();
    emit changed();
    return true;
}
void Session::undo(bool redo){
    if(committing)return;
    QScopedValueRollback<bool> guardCommit(committing,true);
    lastWrite.clear();
    auto &src=redo?future:past, &dst=redo?past:future;
    if(src.isEmpty())return;
    auto state=src.last();
    try{vault.save(lib,state.lib);}catch(std::exception &e){checkDisk();emit failed(QString::fromUtf8(e.what()));return;}
    src.removeLast();dst.append({lib,current});
    lib=state.lib;
    cachedView.clear();
    cachedFragments.clear();
    watch();
    current=state.current;
    auto source=lib.meta("documents",current)["pdfSource"].toObject();
    if(vault.asset(source["path"].toString())!=path||dst.last().current!=current)refresh();
    else emit changed();
}
void Session::attach(QUrl file){
    if(!file.isLocalFile())return;
    bool ok=commit([&](Library &w){
        require(pdf->readable(file.toLocalFile()),"PDF 损坏或需要密码，已保留原文档");
        const auto key=vault.importPdf(file.toLocalFile());
        auto d=w.meta("documents",current);
        d["pdfSource"]=Json{{"path",key},{"type","pdf"},{"label",file.fileName()},{"page",1}};
        w.setMeta("documents",current,d);
    });
    if(ok)refresh();
}
// 对比总结不保留手写标题：标题由所选概念碎片自动拼为「概念A vs 概念B」。
// 概念标题中的 [[双链]] 标记会降级为纯文字，避免对比标题再次计入引用。
static QString compareAutoTitle(const Library &lib,const QJsonArray &targets){
    QStringList names;
    static const QRegularExpression link(R"(\[\[([^\]|#\n]+)(?:[|#]([^\]\n]*))?\]\])");
    for(const auto &value:targets){
        const auto owner=lib.owners.value(value.toString().trimmed());
        if(owner.isEmpty())continue;
        QString name=lib.parts.value(owner).title.trimmed();
        for(auto m=link.match(name);m.hasMatch();m=link.match(name))
            name.replace(m.capturedStart(),m.capturedLength(),(m.captured(2).isEmpty()?m.captured(1):m.captured(2)).trimmed());
        name=name.trimmed();
        if(!name.isEmpty()&&!names.contains(name))names<<name;
    }
    return names.size()>=2?names.join(" vs "):QString();
}
bool Session::apply(QString action,QVariantMap args){
    if(committing)return false;
    auto a=Json::fromVariantMap(args);
    if(!guard(a))return false;
    auto id=a["id"].toString(), title=a["title"].toString(), body=a["body"].toString();
    if(a.contains("expectedBase")&&(a["expectedBase"].toString().isEmpty()||a["expectedBase"]!=editStamp(id))){
        preserveConflict(action,args);
        emit failed("来源已发生变化，请先核对原文，未覆盖现有内容");return false;
    }
    QString nextDoc, focus, recognizeId;
    int removedCount=0;
    int downgradedCount=0;
    const auto previousSid=lib.parts.value(id).segment;
    const auto targetSid=lib.parts.value(a["target"].toString()).segment;
    const auto originalDoc=current;
    const bool copyOnly=a["copyOnly"].toBool()&&(action=="crop"||action=="image");
    bool ok=commit([&](Library &w){
        if(action=="stream")w.stream(current,a["value"].toBool());
        else if(action=="document"){
            nextDoc=w.createDocument(title,a["concept"].toBool());
            if(!a["workspaceId"].toString().isEmpty()){
                auto dm=w.meta("documents",nextDoc);
                dm["workspaceId"]=a["workspaceId"].toString();
                w.setMeta("documents",nextDoc,dm);
            }
            if(a["concept"].toBool()&&(!body.trimmed().isEmpty()||!a["sheet"].toString().trimmed().isEmpty())){
                focus=w.create(nextDoc,a["sheet"].toString(title),body,"text");
                w.touchConcepts(focus);
            }
        }
        else if(action=="openSheet")nextDoc=w.ensureSheet(title,a["sheet"].toString());
        else if(action=="rename"){
            w.rename(current,title);
            if(a.contains("description")){
                auto text=a["description"].toString().trimmed();
                require(!text.contains("<!-- chenxi:",Qt::CaseInsensitive),"说明不能包含内部块标记");
                auto &header=w.docs[current].header;
                auto heading=QRegularExpression("(?m)^#[ \t]+[^\n]+").match(header);
                require(heading.hasMatch(),"找不到标题");
                header.truncate(heading.capturedEnd());
                if(!text.isEmpty())header+="\n\n"+text;
            }
        }
        else if(action=="removeDocument"){
            require(id==current,"文档已改变");
            w.removeDocument(current);
            nextDoc=w.order.first();
        }else if(action=="remove"){
            if(w.docs[current].conceptPage()&&!w.parts.value(id).reference){
                int n=0;
                for(const auto &pid:w.docs.value(current).order)if(!w.parts.value(pid).reference)++n;
                require(n>1,"至少保留一个义项");
            }
            w.remove(current,id);
        }
        else if(action=="reference")focus=w.reference(current,a["sid"].toString());
        else if(action=="referenceConcept")focus=w.referenceConcept(current,a["conceptId"].toString());
        else if(action=="edit"){
            require(w.docs[current].order.contains(id),"碎片已切换，请重新打开");
            auto owner=w.owners.value(w.parts.value(id).segment);
            auto doc=w.documentOf(owner);
            require(!doc.isEmpty(),"来源不存在");
            if(id!=owner){
                if(a.contains("context"))w.parts[id].setContext(a["context"].toString());
                if(a.contains("line"))w.setSlice(current,id,a["line"].toInt(-1));
                if(!a["writeSource"].toBool())return;
            }
            if(id==owner&&a.contains("kind")){
                auto kind=a["kind"].toString();
                require(QStringList{"text","concept","compare","formula","image","excerpt"}.contains(kind),"无效的碎片类型");
                auto sid=w.parts.value(owner).segment;
                auto meta=w.meta("segments",sid);meta["kind"]=kind;
                w.setMeta("segments",sid,meta);
            }
            if(id==owner&&w.meta("segments",w.parts.value(owner).segment)["kind"].toString()=="compare"){
                const auto sid=w.parts.value(owner).segment;
                const auto targets=a.contains("compareTargets")?a["compareTargets"].toArray():w.meta("segments",sid)["compareTargets"].toArray();
                const auto autoTitle=compareAutoTitle(w,targets);
                if(!autoTitle.isEmpty())title=autoTitle;
            }
            const QString oldTitle=w.parts.value(owner).title.trimmed();
            const QString ownerSid=w.parts.value(owner).segment;
            w.update(doc,owner,title,body);
            const QString newTitle=w.parts.value(owner).title.trimmed();
            if(id==owner&&!oldTitle.isEmpty()&&!newTitle.isEmpty()&&oldTitle!=newTitle){
                const QRegularExpression wikiRe(R"(\[\[([^|#\]\n]+)((?:#[^|\]\n]*)?(?:\|[^\]\n]*)?)\]\])");
                auto rewriteLinks=[&](const QString &src){
                    if(!src.contains("[["))return src;
                    QString out;
                    int last=0;
                    auto it=wikiRe.globalMatch(src);
                    while(it.hasNext()){
                        auto m=it.next();
                        out+=src.mid(last,m.capturedStart()-last);
                        if(m.captured(1).trimmed().compare(oldTitle,Qt::CaseInsensitive)==0)
                            out+="[["+newTitle+m.captured(2)+"]]";
                        else
                            out+=m.captured(0);
                        last=m.capturedEnd();
                    }
                    out+=src.mid(last);
                    return out;
                };
                for(const auto &dId:w.order){
                    if(!w.docs.contains(dId))continue;
                    const auto docOrder=w.docs.value(dId).order;
                    for(const auto &pId:docOrder){
                        if(pId==owner)continue;
                        const auto part=w.parts.value(pId);
                        if(part.id.isEmpty()||w.owners.value(part.segment)!=pId)continue;
                        QString nextTitle=rewriteLinks(part.title);
                        const QString nextBody=rewriteLinks(part.body);
                        const auto segMeta=w.meta("segments",part.segment);
                        if(segMeta["kind"].toString()=="compare"){
                            const auto ct=segMeta["compareTargets"].toArray();
                            if(ct.contains(ownerSid)){
                                const auto autoTitle=compareAutoTitle(w,ct);
                                if(!autoTitle.isEmpty())nextTitle=autoTitle;
                            }
                        }
                        if(nextTitle!=part.title||nextBody!=part.body)
                            w.update(dId,pId,nextTitle,nextBody);
                    }
                }
            }
            if(a.contains("derivations"))w.setDerivations(id,a["derivations"].toArray());
            if(a.contains("tags"))w.parts[owner].setTags(args["tags"].toStringList());
            if(QCoreApplication::applicationName()!="FolioNative")w.touchConcepts(owner);
        }
        else if(action=="formula"){
            auto attachment=w.meta("formulaAttachments",a["attachment"].toString());
            auto key=attachment["cropAsset"].toString();
            require(matchesAsset(key,assetHash(vault.asset(key))),"公式原图丢失或已变化，未改动正文");
            w.changeFormula(current,id,a["attachment"].toString(),a["latex"].toString().trimmed());
            focus=id;
        }else if(action=="crop"||action=="image"){
            auto rect=a["rect"].toArray();
            require(rect.size()==4&&pdf->number>0,"请先框选公式");
            for(const auto value:rect)require(value.isDouble()&&value.toDouble()>=0&&value.toDouble()<=1,"框选范围超出页面");
            require(rect[0].toDouble()+rect[2].toDouble()<=1.000001&&rect[1].toDouble()+rect[3].toDouble()<=1.000001,"框选范围超出页面");
            QSize extent;
            auto image=pdf->requestImage("",&extent,QSize(2400,0));
            QRect area(qRound(rect[0].toDouble()*extent.width()),qRound(rect[1].toDouble()*extent.height()),
                       qRound(rect[2].toDouble()*extent.width()),qRound(rect[3].toDouble()*extent.height()));
            require(!image.isNull()&&area.width()>=8&&area.height()>=8,"请扩大框选范围");
            if(action=="crop"&&a["fit"].toBool()){
                area=fitInk(image,area,avoidEdges);
                rect=QJsonArray{double(area.x())/extent.width(),double(area.y())/extent.height(),
                                double(area.width())/extent.width(),double(area.height())/extent.height()};
            }
            auto asset=addImage(image.copy(area.intersected(image.rect())));
            auto src=readerSource();
            src["page"]=pdf->number;src["rect"]=rect;src["locator"]=Json{{"folioCrop",action=="crop"?"formula":"chart"}};
            if(copyOnly){
                if(action=="crop"){
                    QFile file(path);QCryptographicHash hash(QCryptographicHash::Sha256);
                    require(file.open(QIODevice::ReadOnly)&&hash.addData(&file),"原文读取失败");
                    copyCrop(asset,{{"pdfHash",QString::fromLatin1(hash.result().toHex())},{"pdfPath",src["path"]},{"page",pdf->number},{"rect",rect}});
                }else copyCrop(asset);
                return;
            }
            focus=w.create(current,(action=="image"?"图表 · P":"公式 · P")+QString::number(pdf->number),"![]("+asset+")","image",src);
            if(action=="image"){w.appendClip(current,focus);return;}
            QFile file(path);
            QCryptographicHash hash(QCryptographicHash::Sha256);
            require(file.open(QIODevice::ReadOnly)&&hash.addData(&file),"原文读取失败");
            w.formula(focus,asset,{{"pdfHash",QString::fromLatin1(hash.result().toHex())},
                      {"pdfPath",src["path"]},{"page",pdf->number},{"rect",rect}});
            for(auto v:w.index.value("formulaAttachments").toObject())if(v.toObject()["cardId"]==w.parts[focus].segment)
                recognizeId=v.toObject()["id"].toString();
            if(!ocrAvailable()){
                auto info=w.meta("formulaAttachments",recognizeId);info["ocrStatus"]="failed";
                w.setMeta("formulaAttachments",recognizeId,info);recognizeId.clear();
            }
            w.appendClip(current,focus);
        }else if(action=="create"){
            Json src;
            if(a.contains("rect")){
                src=readerSource();
                require(pdf->number>0 && !src.isEmpty(),"请先打开 PDF");
                src["page"]=pdf->number;src["rect"]=a["rect"];
                src.remove("locator");
                if(!a["lines"].toArray().isEmpty())src["locator"]=Json{{"folioLines",QString::fromUtf8(QJsonDocument(a["lines"].toArray()).toJson(QJsonDocument::Compact))}};
            }
            if(a["kind"].toString()=="compare"){
                const auto autoTitle=compareAutoTitle(w,a["compareTargets"].toArray());
                if(!autoTitle.isEmpty())title=autoTitle;
            }
            focus=w.create(current,title,body,a["kind"].toString("text"),src);
            if(a.contains("tags"))w.parts[focus].setTags(args["tags"].toStringList());
            if(QCoreApplication::applicationName()!="FolioNative")w.touchConcepts(focus);
            if(!src.isEmpty())w.appendClip(current,focus);
        } else if(action=="join")w.join(current,id,a["target"].toString(),a["slot"].toInt());
        else if(action=="link"){
            auto other=a["target"].toString();
            require(id!=other&&w.docs[current].order.contains(id)&&w.docs[current].order.contains(other),"请选择另一张卡片");
            w.link(id,other);
        }
        else if(action=="frameWire"){
            auto target=a["target"].toString();
            bool added=false;
            for(auto frame:w.meta("documents",current)["frames"].toArray()){
                auto f=frame.toObject();if(f["id"]!=id)continue;
                for(auto pid:f["memberIds"].toArray()){
                    if(w.parts.value(pid.toString()).segment==w.parts.value(target).segment)continue;
                    w.connectCards(current,pid.toString(),target,"derive");added=true;
                }
            }
            require(added,"未找到可关联的成员");
        }
        else if(action=="connect"){
            auto target=a["target"].toString(),kind=a["kind"].toString();
            w.connectCards(current,id,target,kind,a["line"].toInt(-1),a["from"].toInt(-1));
            if(a.contains("label"))w.reviseLink(current,w.parts[id].segment,w.parts[target].segment,kind,a["label"].toString());
        }
        else if(action=="revise")w.reviseLink(current,a["a"].toString(),a["b"].toString(),a["kind"].toString(),a["label"].toString(),a["rowId"].toString());
        else if(action=="collapse"){
            require(w.docs.value(current).order.contains(id),"碎片不在当前文档");
            auto pos=w.meta("placements",id);pos["collapsed"]=a["value"].toBool();
            w.setMeta("placements",id,pos);
        }
        else if(action=="unlink")w.disconnectCards(current,a["a"].toString(),a["b"].toString());
        else if(action=="layout")w.layout(current,a["scatter"].toBool(),a["width"].toDouble(),a["heights"].toObject());
        else if(action=="frame")w.setFrame(current,id,title,args["members"].toStringList(),a["command"].toString(),a["x"].toDouble(),a["y"].toDouble(),a["color"].toString());
        else if(action=="batch"){
            for(auto val:a["list"].toArray()){
                auto p=val.toObject();w.move(current,p["id"].toString(),p["x"].toDouble(),p["y"].toDouble(),a["scatter"].toBool());
            }
            if(!id.isEmpty())w.setFrame(current,id,{},args["members"].toStringList(),"assign");
            else if(a["release"].toBool())w.setFrame(current,{},{},args["members"].toStringList(),"release");
        }
        else if(action=="split")w.split(current,id);
        else if(action=="move")w.move(current,id,a["x"].toDouble(),a["y"].toDouble(),a["scatter"].toBool());
        else if(action=="stage"){
            for(auto pid:w.docs[current].order){
                if(!id.isEmpty()&&!w.stack(current,id).contains(pid)) continue;
                auto p=w.meta("placements",pid);
                p["knowledgeStaged"]=a["value"];
                w.setMeta("placements",pid,p);
            }
            if(!id.isEmpty()&&a.contains("x"))w.move(current,id,a["x"].toDouble(),a["y"].toDouble(),false);
        }else if(action=="toggleCheckedLine"){
            require(w.docs[current].order.contains(id),"碎片不在当前文档");
            auto pos=w.meta("placements",id);
            const int line=a["line"].toInt(-1);
            require(line>=0,"行号无效");
            QList<int> kept;
            bool removed=false;
            for(auto v:pos.value("checkedLines").toArray()){
                const int n=v.toInt();
                if(n==line){removed=true;continue;}
                kept<<n;
            }
            if(!removed)kept<<line;
            std::sort(kept.begin(),kept.end());
            QJsonArray next;
            for(int n:kept)next.append(n);
            pos["checkedLines"]=next;
            w.setMeta("placements",id,pos);
        }else if(action=="createWorkspace"){
            const auto name=a["name"].toString().trimmed();
            require(!name.isEmpty(),"工作区名称不能为空");
            auto ws=w.index.value("workspaces").toArray();
            ws.append(Json{{"id",uid("ws-")},{"name",name}});
            w.index["workspaces"]=ws;
        }else if(action=="renameWorkspace"){
            const auto name=a["name"].toString().trimmed();
            require(!name.isEmpty(),"工作区名称不能为空");
            auto ws=w.index.value("workspaces").toArray();
            bool found=false;
            for(int i=0;i<ws.size();++i){
                auto o=ws[i].toObject();
                if(o["id"].toString()==id){o["name"]=name;ws[i]=o;found=true;break;}
            }
            require(found,"工作区不存在");
            w.index["workspaces"]=ws;
        }else if(action=="removeWorkspace"){
            auto ws=w.index.value("workspaces").toArray();
            QJsonArray kept;
            for(auto v:ws)if(v.toObject()["id"].toString()!=id)kept.append(v);
            w.index["workspaces"]=kept;
            auto docs=w.index.value("documents").toObject();
            for(auto it=docs.begin();it!=docs.end();++it){
                auto d=it.value().toObject();
                if(d["workspaceId"].toString()==id){d.remove("workspaceId");it.value()=d;}
            }
            w.index["documents"]=docs;
        }else if(action=="moveDocumentWorkspace"){
            require(w.docs.contains(id),"文档不存在");
            auto d=w.meta("documents",id);
            if(a["workspaceId"].toString().isEmpty())d.remove("workspaceId");
            else d["workspaceId"]=a["workspaceId"].toString();
            w.setMeta("documents",id,d);
        }else if(action=="openInbox"){
            QString inbox;
            for(const auto &did:w.order)if(w.meta("documents",did).value("inbox").toBool()){inbox=did;break;}
            if(inbox.isEmpty()){
                inbox=w.createDocument("待整理",false);
                auto dm=w.meta("documents",inbox);
                dm["inbox"]=true;
                w.setMeta("documents",inbox,dm);
            }
            nextDoc=inbox;
        }else if(action=="createInInbox"){
            QString inbox;
            for(const auto &did:w.order)if(w.meta("documents",did).value("inbox").toBool()){inbox=did;break;}
            if(inbox.isEmpty()){
                inbox=w.createDocument("待整理",false);
                auto dm=w.meta("documents",inbox);
                dm["inbox"]=true;
                w.setMeta("documents",inbox,dm);
            }
            focus=w.create(inbox,title,body,a["kind"].toString("text"));
            nextDoc=inbox;
        }else if(action=="moveFragmentToDoc"){
            const auto target=a["targetDoc"].toString();
            require(w.docs[current].order.contains(id),"碎片不在当前文档");
            require(w.docs.contains(target)&&target!=current,"目标文档无效");
            if(w.stack(current,id).size()>1)w.split(current,id);
            w.setFrame(current,{},{},{id},"release");
            w.docs[current].order.removeOne(id);
            w.docs[target].order.append(id);
            const int idx=w.docs[target].order.indexOf(id);
            auto pos=w.meta("placements",id);
            const double x=40.0+(idx%3)*328.0,y=55.0+(idx/3)*288.0;
            pos["x"]=x;pos["y"]=y;
            Json cap{{"x",x},{"y",y}};
            pos["capture"]=cap;
            pos["scatterPos"]=cap;
            w.setMeta("placements",id,pos);
        }else if(action=="migrateConcepts"){
            QStringList conceptIds;
            for(const auto &did:w.order)if(w.docs.value(did).conceptPage())conceptIds<<did;
            if(conceptIds.isEmpty())return;
            QString targetDoc;
            for(const auto &did:w.order){
                if(w.docs.value(did).conceptPage())continue;
                if(w.meta("documents",did).value("migratedConcepts").toBool()){targetDoc=did;break;}
            }
            if(targetDoc.isEmpty()){
                targetDoc=w.createDocument("原核心碎片汇集",false);
                auto dm=w.meta("documents",targetDoc);
                dm["migratedConcepts"]=true;
                w.setMeta("documents",targetDoc,dm);
            }
            for(const auto &cid:conceptIds){
                const auto cdoc=w.docs.value(cid);
                int nonRef=0;
                for(const auto &pid:cdoc.order)if(!w.parts.value(pid).reference)++nonRef;
                if(nonRef==0)
                    w.create(targetDoc,cdoc.title,cdoc.header.section('\n',1).trimmed(),"text");
                const auto order=cdoc.order;
                for(const auto &pid:order){
                    if(w.parts.value(pid).reference){
                        w.docs[cid].order.removeOne(pid);
                        auto pm=w.index.value("placements").toObject();pm.remove(pid);
                        w.index["placements"]=pm;
                        w.parts.remove(pid);
                    }else{
                        auto p=w.parts.value(pid);
                        w.docs[cid].order.removeOne(pid);
                        if(nonRef>1&&QString::compare(p.title,cdoc.title,Qt::CaseInsensitive)!=0)
                            w.parts[pid].edit(cdoc.title+" · "+p.title,p.body);
                        w.docs[targetDoc].order.append(pid);
                        const int idx=w.docs[targetDoc].order.indexOf(pid);
                        auto pos=w.meta("placements",pid);
                        const double x=40.0+(idx%3)*328.0,y=55.0+(idx/3)*288.0;
                        pos["x"]=x;pos["y"]=y;
                        Json cap{{"x",x},{"y",y}};
                        pos["capture"]=cap;
                        pos["scatterPos"]=cap;
                        w.setMeta("placements",pid,pos);
                    }
                }
                QJsonArray links;
                for(auto val:w.index.value("links").toArray()){
                    auto e=val.toObject();
                    if(e["documentId"].toString()==cid)e["documentId"]=targetDoc;
                    links.append(e);
                }
                w.index["links"]=links;
                w.docs.remove(cid);
                w.order.removeOne(cid);
                auto dm=w.index.value("documents").toObject();dm.remove(cid);
                w.index["documents"]=dm;
                w.index["order"]=QJsonArray::fromStringList(w.order);
            }
            if(conceptIds.contains(current))nextDoc=targetDoc;
        }else if(action=="batchRemoveFragments"){
            QStringList ids;
            for(auto val:a["ids"].toArray()){
                auto s=val.toString().trimmed();
                if(!s.isEmpty()&&!ids.contains(s))ids<<s;
            }
            for(const auto &pid:ids){
                QString ownerDoc;
                for(const auto &did:w.order){
                    if(w.docs.value(did).order.contains(pid)){ownerDoc=did;break;}
                }
                if(ownerDoc.isEmpty())continue;
                const auto part=w.parts.value(pid);
                if(!part.reference){
                    bool referenced=false;
                    for(const auto &other:std::as_const(w.parts))
                        if(other.id!=pid&&other.segment==part.segment){referenced=true;break;}
                    if(referenced)continue;
                    if(w.docs.value(ownerDoc).conceptPage()){
                        int nonRef=0;
                        for(const auto &dpid:w.docs.value(ownerDoc).order)
                            if(!w.parts.value(dpid).reference)++nonRef;
                        if(nonRef<=1)continue;
                    }
                }
                w.remove(ownerDoc,pid);
                ++removedCount;
            }
        }else if(action=="demoteConceptToText"){
            auto ownerId=w.owners.value(w.parts.value(id).segment);
            require(!ownerId.isEmpty(),"碎片不存在");
            const auto owner=w.parts.value(ownerId);
            const auto sid=owner.segment;
            QStringList matchNames;
            matchNames<<owner.title.trimmed().toLower();
            for(auto val:w.meta("segments",sid).value("aliases").toArray())
                matchNames<<val.toString().trimmed().toLower();
            auto seg=w.meta("segments",sid);
            seg["kind"]="text";
            w.setMeta("segments",sid,seg);
            static const QRegularExpression demoteLink(R"(\[\[([^|#\]\n]+)(?:#[^|\]]*)?(?:\|([^\]\n]*))?\]\])");
            auto demote=[&](const QString &s)->QString{
                QString out;int last=0;bool hit=false;
                auto it=demoteLink.globalMatch(s);
                while(it.hasNext()){
                    auto m=it.next();
                    if(matchNames.contains(m.captured(1).trimmed().toLower())){
                        out+=s.mid(last,m.capturedStart()-last);
                        out+=m.captured(2).isEmpty()?m.captured(1):m.captured(2);
                        last=m.capturedEnd();hit=true;++downgradedCount;
                    }
                }
                if(!hit)return s;
                out+=s.mid(last);
                return out;
            };
            const auto docIds=w.order;
            for(const auto &docId:docIds){
                const auto pids=w.docs.value(docId).order;
                for(const auto &pid:pids){
                    const auto p=w.parts.value(pid);
                    if(p.reference)continue;
                    const auto newTitle=demote(p.title);
                    const auto newBody=demote(p.body);
                    if(newTitle!=p.title||newBody!=p.body)w.update(docId,pid,newTitle,newBody);
                }
            }
            const auto segKeys=w.index.value("segments").toObject().keys();
            for(const auto &segKey:segKeys){
                auto s=w.meta("segments",segKey);
                auto targets=s.value("compareTargets").toArray();
                QJsonArray kept;
                for(auto tv:targets)if(tv.toString()!=sid)kept.append(tv);
                if(kept.size()!=targets.size()){
                    if(kept.isEmpty())s.remove("compareTargets");
                    else s["compareTargets"]=kept;
                    w.setMeta("segments",segKey,s);
                }
            }
        } else require(false,"操作不可用");
        if(action=="create"||action=="edit")bindClips(w,action=="edit"?id:focus);
        if((action=="create"||action=="edit")&&a.contains("color")){
            auto sid=w.parts.value(action=="edit"?id:focus).segment;
            auto seg=w.meta("segments",sid);
            const QStringList colors{"mint","sand","lavender","blue","rose","peach"};
            if(colors.contains(a["color"].toString()))seg["color"]=a["color"];
            w.setMeta("segments",sid,seg);
        }
        if((action=="create"||action=="edit")&&a.contains("aliases")){
            auto sid=w.parts.value(action=="edit"?id:focus).segment;
            auto seg=w.meta("segments",sid);
            QStringList aliases;
            const QRegularExpression bad(R"([\[\]#|\r\n])");
            for(auto val:a["aliases"].toArray()){
                auto name=val.toString().trimmed();
                if(name.isEmpty()||name.contains(bad))continue;
                if(!aliases.contains(name))aliases<<name;
            }
            if(aliases.isEmpty())seg.remove("aliases");
            else {
                QJsonArray arr;
                for(const auto &n:aliases)arr.append(n);
                seg["aliases"]=arr;
            }
            w.setMeta("segments",sid,seg);
        }
        if((action=="create"||action=="edit")&&a.contains("compareTargets")){
            auto sid=w.parts.value(action=="edit"?id:focus).segment;
            auto seg=w.meta("segments",sid);
            QJsonArray arr;
            for(auto val:a["compareTargets"].toArray()){
                auto s=val.toString().trimmed();
                if(s.isEmpty()||arr.contains(s))continue;
                arr.append(s);
            }
            if(arr.isEmpty())seg.remove("compareTargets");
            else seg["compareTargets"]=arr;
            w.setMeta("segments",sid,seg);
        }
        if(!focus.isEmpty()&&a.contains("derivations"))w.setDerivations(focus,a["derivations"].toArray());
        if(action=="create"&&!focus.isEmpty()&&a["scatter"].toBool()){
            auto pos=w.meta("placements",focus);
            pos["knowledgeStaged"]=true;
            w.setMeta("placements",focus,pos);
        }
        if(!focus.isEmpty()&&a.contains("position")){
            const auto pt=a["position"].toObject();
            auto pos=w.meta("placements",focus);
            pos["x"]=qBound(-100000.,pt["x"].toDouble(),100000.);
            pos["y"]=qBound(-100000.,pt["y"].toDouble(),100000.);
            pos["capture"]=Json{{"x",pos["x"]},{"y",pos["y"]}};
            if(a["scatter"].toBool())pos["scatterPos"]=pos["capture"].toObject();
            w.setMeta("placements",focus,pos);
        }
    },a["writeGroup"].toString(),copyOnly);
    if(!ok&&(external||QFileInfo::exists(folder()+"/.chenxi/.write-lock")))preserveConflict(action,args);
    if(ok){
        created=focus;
        if(rules&&!copyOnly){
            auto sid=lib.parts.value(focus.isEmpty()?id:focus).segment;
            if(sid.isEmpty())sid=previousSid;
            QVariantMap context{{"documentId",nextDoc.isEmpty()?originalDoc:nextDoc},{"segmentId",sid}};
            if(!targetSid.isEmpty())context["targetId"]=targetSid;
            static const QMap<QString,QString> names{{"create","created"},{"edit","edited"},{"join","magnetized"},{"split","detached"},{"reference","referenced"},{"remove","removed"}};
            if(names.contains(action))rules->run("emitPlugin",{"bubble:"+names[action],context});
            if(names.contains(action)||action=="rename"||action=="document"||action=="removeDocument"||action=="formula")
                rules->run("emitPlugin",{"markdown:changed",context});
            rules->run("emitPlugin",{"document:saved",context});
        }
    }
    if(ok&&action=="batchRemoveFragments")emit notice(QString("已清理 %1 条碎片").arg(removedCount));
    if(ok&&action=="demoteConceptToText")emit notice(downgradedCount>0?QString("已转为思考笔记，%1 处引用已降级为纯文本").arg(downgradedCount):QString("已转为思考笔记"));
    if(ok&&!copyOnly&&action=="create")emit createdCard();
    if(ok && !nextDoc.isEmpty())select(nextDoc);
    if(ok && !focus.isEmpty()&&!a["live"].toBool())emit reveal(focus);
    if(ok&&!recognizeId.isEmpty())recognize(recognizeId);
    return ok;
}

void Session::bindClips(Library &w,const QString &pid){
    const auto part=w.parts.value(pid);
    if(part.reference||clips.isEmpty())return;
    for(auto it=clips.cbegin();it!=clips.cend();++it){
        bool known=false;
        for(auto v:w.index.value("formulaAttachments").toObject()){
            auto entry=v.toObject();
            if(entry["cardId"]==part.segment&&entry["cropAsset"]==it.key())known=true;
        }
        if(known)continue;
        Json entry=clipResults.value(it.key());
        entry["cropAsset"]=it.key();entry["source"]=it.value();entry["cardId"]=part.segment;
        int row=formulaLine(part.body,entry);
        if(row<0){
            if(entry["candidateLatex"].toString().isEmpty()||clipboard!="$$ "+entry["candidateLatex"].toString()+" $$")continue;
            entry["displayMode"]="latex";row=formulaLine(part.body,entry);
            if(row<0)continue;
            entry["ocrStatus"]="confirmed";
        }else{
            entry["displayMode"]="image";
            if(!entry.contains("ocrStatus"))entry["ocrStatus"]=ocrAvailable()?"pending":"failed";
        }
        auto aid=uid("fa-");
        const auto anchor=lineAnchor(part.body,row);
        entry["id"]=aid;entry["anchor"]=anchor;entry["lineHash"]=anchor["hash"];entry["updatedAt"]=now();
        w.setMeta("formulaAttachments",aid,entry);
        if(autoPromote&&entry["ocrStatus"]=="ready")
            w.changeFormula(w.documentOf(pid),pid,aid,entry["candidateLatex"].toString());
    }
}
