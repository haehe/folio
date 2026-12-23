#include "vault.h"
#include "bundle_reader.h"
#include "lease.h"
#include <QCryptographicHash>
#include <QDateTime>
#include <QJsonDocument>
#include "atomicfile.h"
#include <QSysInfo>
#include <QCoreApplication>
#include <QThread>
#include <QRegularExpression>
#include <QUuid>
#include <QTemporaryDir>
#ifdef Q_OS_WIN
#include <windows.h>
#endif

namespace folio {
static const QString indexKey = ".chenxi/index.json";
static const QString pending = ".chenxi/.pending.json";
QString now() { return QDateTime::currentDateTimeUtc().toString(Qt::ISODateWithMs); }
QString uid(QString prefix) { return prefix + QUuid::createUuid().toString(QUuid::WithoutBraces); }
void require(bool ok, const QString &message) {
    if (!ok) throw std::runtime_error(message.toStdString());
}
static bool plain(const QFileInfo &info) { return !info.isSymLink() && !info.isJunction(); }
static QByteArray read(const QString &file) {
    QFile f(file);
    require(plain(QFileInfo(f)) && f.open(QIODevice::ReadOnly), "无法读取 " + file);
    auto data = f.readAll();
    require(f.error()==QFile::NoError && data.isValidUtf8()&&!data.contains('\0'), "无效 UTF-8 " + file);
    return data;
}
static void replace(const QString &file, const QByteArray &bytes) {
    for(int attempt=0;attempt<5;attempt++){
        require(plain(QFileInfo(file)),"不能写入链接 "+file);
        detail::AtomicFile f(file);
        if(f.open(QIODevice::WriteOnly) && f.write(bytes)==bytes.size() && detail::publish(f))return;
        if(attempt==4)require(false,"无法写入 "+file+" "+f.errorString());
        QThread::msleep(30);
    }
}
static QString digest(const QByteArray &data) {
    return QString::fromLatin1(QCryptographicHash::hash(data,QCryptographicHash::Sha256).toHex());
}
static QByteArray fileHash(const QString &path){
    QFile f(path);
    QCryptographicHash hash(QCryptographicHash::Sha256);
    require(plain(QFileInfo(path))&&f.open(QIODevice::ReadOnly)&&hash.addData(&f)&&f.error()==QFileDevice::NoError&&f.pos()==f.size(),"无法校验文件 "+path);
    return hash.result();
}
static void checkDirs(const QDir &dir,bool recovering=false) {
    require(plain(QFileInfo(dir.absolutePath())), "请使用普通文件夹");
    for (QString key: {"documents","concepts","assets",".chenxi"}) {
        QFileInfo info(dir.filePath(key));
        require(plain(info) && info.isDir(), "缺少目录或目录为链接 " + key);
    }
    require(recovering||!dir.exists(pending), "存在未完成的事务，请重新载入副本。");
}
static void writable(const QDir &dir,bool recovering=false){
    checkDirs(dir,recovering);
    require(read(dir.filePath(".chenxi/native-sample"))=="FolioNative-1\n","只能在独立原生库或已校验副本中写入");
}
static bool validKey(QString key,bool asset=false){
    if(!asset&&key==indexKey)return true;
    auto pieces=key.split('/');
    if(pieces.size()!=2)return false;
    if(asset?(pieces.first()!="assets"):(pieces.first()!="documents"&&pieces.first()!="concepts"))return false;
    auto name=pieces.last();
    static const QRegularExpression bad(R"([<>:"/\\|?*\x00-\x1f]|[. ]$|^(?:CON|AUX|PRN|NUL|LPT[0-9]|COM[0-9])(?:\.|$))",QRegularExpression::CaseInsensitiveOption);
    static const QRegularExpression ext(R"(\.(?:pdf|png|jpe?g|webp|gif|avif|bmp|svg)$)",QRegularExpression::CaseInsensitiveOption);
    return name.size()>3 && name.size()<=220&&!name.startsWith('.')&&!name.contains(bad)
        &&(asset?name.contains(ext):name.endsWith(".md",Qt::CaseInsensitive));
}
// Only reclaim a lock owned by a provably dead local process. Never infer
// ownership from the timestamp, and remove exactly the observed token.
static void reclaim(const QDir &meta){
#ifdef Q_OS_WIN
    QDir lock(meta.filePath(".write-lock"));
    if(!lock.exists()||!plain(QFileInfo(lock.path())))return;
    auto files=lock.entryInfoList(QDir::AllEntries|QDir::NoDotAndDotDot|QDir::Hidden|QDir::System);
    if(files.isEmpty()){meta.rmdir(".write-lock");return;}
    if(files.size()!=1||!files.first().isFile()||!plain(files.first()))return;
    auto name=files.first().fileName();
    if(!name.contains(QRegularExpression("^[a-f0-9-]{36}\\.json$")))return;
    // An active owner may finish between enumeration and read. In that
    // case there is nothing to reclaim. Acquisition still requires rename.
    // Checking ownership must not deny the active process deletion of
    // its own marker. Restrict the read to a small local lease record.
    auto path=QDir::toNativeSeparators(files.first().absoluteFilePath());
    HANDLE marker=CreateFileW(reinterpret_cast<LPCWSTR>(path.utf16()),GENERIC_READ,
        FILE_SHARE_READ|FILE_SHARE_WRITE|FILE_SHARE_DELETE,nullptr,OPEN_EXISTING,
        FILE_ATTRIBUTE_NORMAL|FILE_FLAG_OPEN_REPARSE_POINT,nullptr);
    if(marker==INVALID_HANDLE_VALUE)return;
    char bytes[4096];DWORD count=0;
    const auto ok=ReadFile(marker,bytes,sizeof(bytes),&count,nullptr);
    CloseHandle(marker);
    if(!ok||count==0||count>=sizeof(bytes))return;
    const auto data=QJsonDocument::fromJson(QByteArray::fromRawData(bytes,count)).object();
    if(data["host"].toString().compare(QSysInfo::machineHostName(),Qt::CaseInsensitive)!=0)return;
    int id=data["pid"].toInt();
    if(id<=0)return;
    auto handle=OpenProcess(SYNCHRONIZE,FALSE,DWORD(id));
    bool gone=handle?WaitForSingleObject(handle,0)==WAIT_OBJECT_0:GetLastError()==ERROR_INVALID_PARAMETER;
    if(handle)CloseHandle(handle);
    if(gone&&lock.remove(name))meta.rmdir(".write-lock");
#else
    Q_UNUSED(meta);
#endif
}
// Compatible with electron/lock.cjs. The owner file makes the claimed directory nonempty.
using detail::Lease;
detail::Lease::Lease(QDir root):dir(root.filePath(".chenxi")),owner(uid("")+".json") {
    reclaim(dir);
    QString temp=".lease-"+owner;
    require(dir.mkdir(temp), "无法建立写锁");
    try {
        Json data{{"host",QSysInfo::machineHostName()},{"pid",QCoreApplication::applicationPid()}};
        replace(dir.filePath(temp+"/"+owner), QJsonDocument(data).toJson());
        // A fresh owner file can still be held by Windows indexing.
        for(int attempt=0;!dir.rename(temp,".write-lock");++attempt){
            require(attempt<8,"写锁忙，请稍后重试");
            QThread::msleep(30);
            if(attempt%3==2)reclaim(dir);
        }
    } catch (...) {
        dir.remove(temp+"/"+owner);
        dir.rmdir(temp);
        throw;
    }
}
detail::Lease::~Lease(){
    // Another reader (including older native builds) can briefly hold the
    // marker without FILE_SHARE_DELETE. Only ever remove our unique name.
    const QString marker=".write-lock/"+owner;
    for(int attempt=0;attempt<=8;++attempt){
        if(attempt)QThread::msleep(30);
        if(dir.remove(marker)||!dir.exists(marker)){
            dir.rmdir(".write-lock");
            return;
        }
    }
    qWarning("Folio writer marker still in use after release retries");
}

static QString folded(const QString &key){return key.normalized(QString::NormalizationForm_C).toCaseFolded();}
static QByteArray blankIndex(){
    return QJsonDocument(Json{{"version",1},{"order",QJsonArray{}},{"documents",Json{}},{"placements",Json{}},
        {"segments",Json{}},{"links",QJsonArray{}},{"history",QJsonArray{}}}).toJson();
}
namespace detail { void finishCreate(const QString &from,const QString &to); }
static bool transient(const QDir &root,const QFileInfo &info){
    const auto relative=root.relativeFilePath(info.absoluteFilePath());
    static const QRegularExpression lock(R"(^\.chenxi/native-draft(?:-[0-9a-f-]{36})?\.json\.(?:owner|lock)$)");
    return relative==".chenxi/native-sample"||relative.contains(lock);
}
void Vault::copy(const QString &from, const QString &to) {
    QDir src(from), dest(to);
    checkDirs(src);
    require(!src.exists(".chenxi/.write-lock") && !dest.exists(), "来源忙或目标已存在");
    require(!dest.dirName().isEmpty()&&QFileInfo(to).dir().exists(),"请选择已有父目录下的新目录");
    auto resolved=QFileInfo(to).dir().canonicalPath()+"/"+dest.dirName();
    auto prefix=src.canonicalPath()+"/";
    require(!resolved.startsWith(prefix,Qt::CaseInsensitive),"副本必须位于库外");
    require(!QDir::cleanPath(dest.absolutePath()).startsWith(prefix,Qt::CaseInsensitive), "副本必须位于库外");
    // Stream every regular file, including large PDFs. Never follow a link.
    QMap<QString,QByteArray> copied;
    QSet<QString> folders;
    auto clone = [&copied,&src,&folders](auto &&self, QDir in, QDir out)->void {
        require(plain(QFileInfo(in.path()))&&in.isReadable()&&out.mkpath(".")&&plain(QFileInfo(out.path())),"无法读取来源或创建副本");
        folders.insert(in.absolutePath());
        for(auto entry:in.entryInfoList(QDir::AllEntries|QDir::Hidden|QDir::System|QDir::NoDotAndDotDot)){
            if(transient(src,entry))continue;
            require(plain(entry), "库中存在链接，停止复制");
            auto path=out.filePath(entry.fileName());
            if(entry.isDir()) self(self,QDir(entry.absoluteFilePath()),QDir(path));
            else{
                require(entry.isFile()&&QFile::copy(entry.absoluteFilePath(),path)&&QFileInfo(path).size()==entry.size(),"附件复制失败 "+entry.fileName());
                copied[entry.absoluteFilePath()]=fileHash(path);
            }
        }
    };
    QTemporaryDir temp(QFileInfo(to).dir().filePath(".folio-copy-XXXXXX"));
    require(temp.isValid(),"无法创建临时副本");
    QDir stage(temp.path());
    clone(clone,src,stage);
    // Re-enumerate after the very last file. Catch simultaneous edits to
    // notes already copied, additions and removals during a large PDF copy.
    auto verify=[&](auto &&self,QDir in)->void{
        require(folders.remove(in.absolutePath())&&in.isReadable()&&plain(QFileInfo(in.path())),"复制期间来源目录改变");
        for(auto entry:in.entryInfoList(QDir::AllEntries|QDir::Hidden|QDir::System|QDir::NoDotAndDotDot)){
            if(transient(src,entry))continue;
            require(plain(entry),"来源出现链接，停止复制");
            if(entry.isDir())self(self,QDir(entry.absoluteFilePath()));
            else require(entry.isFile()&&copied.take(entry.absoluteFilePath())==fileHash(entry.absoluteFilePath()),"复制期间来源发生变化");
        }
    };
    verify(verify,src);
    require(folders.isEmpty()&&copied.isEmpty(),"复制期间来源文件被移除");
    checkDirs(src);
    require(!src.exists(".chenxi/.write-lock"),"来源正在修改");
    if(!stage.exists(indexKey)){
        require(!src.exists(".chenxi/native-sample"),"原生副本索引已丢失，未生成空白索引");
        replace(stage.filePath(indexKey),blankIndex());
    }
    replace(stage.filePath(".chenxi/native-sample"),"FolioNative-1\n");
    Vault(stage.path()).load();
    detail::finishCreate(stage.absolutePath(),dest.absolutePath());
    temp.setAutoRemove(false);
}
void Vault::recover(){
    writable(root,true);
    if(!root.exists(pending))return;
    auto path=root.filePath(pending);
    const auto rawJournal=read(path);
    const auto journal=QJsonDocument::fromJson(rawJournal).array();
    require(!journal.isEmpty(),"保存日志损坏，未改动副本");
    // The original Electron reader accepts extra fields on a change. Seal
    // every step with the digest of the complete ordered list so removing a
    // step (even the first one) cannot turn a partial journal into a valid one.
    const QString sealKey="nativeTransactionSha256";
    QJsonArray payload;
    bool sealed=false;
    for(const auto &value:journal){
        auto item=value.toObject();
        sealed|=item.contains(sealKey);
        item.remove(sealKey);payload.append(item);
    }
    if(sealed){
        const auto expected=digest(QJsonDocument(payload).toJson(QJsonDocument::Compact));
        for(const auto &value:journal)
            require(value.toObject().value(sealKey)==expected,"保存事务不完整或内容已损坏，已保留日志和原件");
    }
    struct Step{QString path;QByteArray before,after;bool existed,exists;};
    QList<Step> steps;
    QSet<QString> seen;
    bool conflict=false;
    for(auto value:journal){
        auto entry=value.toObject();
        auto key=entry["key"].toString();
        require(validKey(key)&&!seen.contains(folded(key)),"日志含非法或重复路径");
        seen.insert(folded(key));
        auto old=entry["previous"],hash=entry["before"],next=entry["after"];
        require((old.isNull()&&hash.isNull())||(old.isString()&&hash.isString()&&digest(old.toString().toUtf8())==hash.toString()),"日志原始版本校验失败");
        require((next.isNull()&&key!=indexKey)||next.isString(),"日志目标版本无效");
        Step s{root.filePath(key),old.toString().toUtf8(),next.toString().toUtf8(),!old.isNull(),!next.isNull()};
        require(plain(QFileInfo(s.path)),"日志路径包含链接");
        const bool present=QFileInfo::exists(s.path);
        const auto bytes=present?read(s.path):QByteArray();
        if(!(present==s.existed&&bytes==s.before)&&!(present==s.exists&&bytes==s.after))conflict=true;
        steps.append(s);
    }
    if(!conflict){
        // Even a well-formed transaction must leave a readable vault.
        Files proposed=readFiles(true);
        for(const auto &s:steps){
            auto key=root.relativeFilePath(s.path);
            if(s.exists)proposed[key]=s.after;else proposed.remove(key);
        }
        Library::decode(proposed);
    }
    // Validate the whole journal before any mutation. A third version is an
    // external edit. Preserve it, undo applied steps, retain the full journal.
    for(const auto &s:steps){
        const bool exists=QFileInfo::exists(s.path);
        auto current=exists?read(s.path):QByteArray();
        if(exists!=(conflict?s.exists:s.existed)||current!=(conflict?s.after:s.before)) {
            if(!conflict)require(exists==s.exists&&current==s.after,"恢复期间文件再次改变");
            continue;
        }
        if(conflict?s.existed:s.exists)replace(s.path,conflict?s.before:s.after);
        else if(exists)require(QFile::remove(s.path),"恢复时无法移除未完成的文档");
    }
    require(read(path)==rawJournal,"恢复期间事务日志已变化");
    if(conflict){
        const auto key=".chenxi/.conflict-"+uid("")+".json";
        require(QFile::rename(path,root.filePath(key)),"保存冲突日志失败");
        recoveryInfo="已保留外部编辑，未完成的改动可在 "+key+" 中查看";
    }else{
        require(root.remove(pending),"无法结束恢复事务");
        recoveryInfo="已从保存日志恢复未完成的写入";
    }
}
Files Vault::readFiles(bool recovering) const {
    writable(root,recovering);
    Files files;
    QSet<QString> used;
    for(QString folder: {"documents","concepts"}) {
        QDir dir(root.filePath(folder));
        for(auto entry:dir.entryInfoList({"*.md"}, QDir::Files|QDir::Hidden|QDir::System)){
            const auto key=folder+"/"+entry.fileName();
            require(validKey(key)&&entry.isFile()&&!used.contains(folded(key)),"非法文档名或重复路径 "+key);
            used.insert(folded(key));
            files[folder+"/"+entry.fileName()]=read(entry.absoluteFilePath());
        }
    }
    files[indexKey]=read(root.filePath(indexKey));
    return files;
}
Library Vault::load() {
    writable(root,true);
    Lease lock(root);
    recover();
    const auto files=readFiles();
    auto result=Library::decode(files);
    revision=files;
    return result;
}
bool Vault::external() const {return root.exists(pending)||readFiles()!=revision;}
void Vault::save(const Library &before, const Library &after) {
    writable(root);
    Lease lock(root);
    require(readFiles()==revision,"副本已被外部修改，已停止写入。请重开核对。");
    auto old=before.encode(), next=after.encode();
    Files updated=revision;
    QJsonArray journal;
    QStringList keys=next.keys();
    for(const auto &k:old.keys()) if(!next.contains(k)) keys.append(k);
    for(const auto &key:keys) {
        require(validKey(key),"非法文档路径");
        if(old.contains(key)==next.contains(key) && old.value(key)==next.value(key)){
            // A plain single-body note loses its generated block in the old
            // codec once its document metadata is created. Persist IDs with it.
            if(key==indexKey||revision.value(key).contains("<!-- chenxi:")||!next.value(key).contains("<!-- chenxi:block "))continue;
            auto id=QFileInfo(key).completeBaseName();
            if(after.meta("documents",id).isEmpty()||!before.meta("documents",id).isEmpty())continue;
        }
        const auto prev=revision.value(key);
        Json item{{"key",key},{"before",QJsonValue::Null},{"previous",QJsonValue::Null},{"after",QJsonValue::Null}};
        if(revision.contains(key)){
            item["before"]=digest(prev);
            // Keep the BOM as part of the journal payload.
            item["previous"]=QString::fromUtf8("x"+prev).mid(1);
        }
        if(next.contains(key)){
            item["after"]=QString::fromUtf8(next[key]);
            updated[key]=next[key];
        } else updated.remove(key);
        journal.append(item);
    }
    if(journal.isEmpty()) return;
    auto roundtrip=Library::decode(updated);
    require(roundtrip.parts.keys()==after.parts.keys()&&roundtrip.docs.keys()==after.docs.keys(),"保存后块或文档标识不一致，已中止");
    for(const auto &d:after.docs){
        auto id=QFileInfo(d.key).completeBaseName();
        const auto decoded=roundtrip.docs.value(id);
        require(decoded.title==d.title&&decoded.order==d.order,"保存后文档名称或碎片次序不一致，已中止");
    }
    for(const auto &p:after.parts){
        const auto check=roundtrip.parts.value(p.id);
        require(check.reference==p.reference&&check.segment==p.segment,"保存后来源不一致，已中止");
        auto normalized=[](QString text){
            static const QRegularExpression assetLink(R"((\]\(<?)(?:\.\./|\./)assets/)");
            return text.replace(assetLink,"\\1assets/");
        };
        require(p.reference?check.context()==p.context():(check.title==p.title&&check.body==normalized(p.body)&&check.tags()==p.tags()&&check.context()==p.context()),
            "保存后正文不一致，已停止写入 "+p.title);
    }
    const auto checksum=digest(QJsonDocument(journal).toJson(QJsonDocument::Compact));
    for(int i=0;i<journal.size();++i){
        auto item=journal.at(i).toObject();
        item["nativeTransactionSha256"]=checksum;
        journal.replace(i,item);
    }
    const auto record=QJsonDocument(journal).toJson(QJsonDocument::Compact);
    require(!root.exists(pending),"有未完成事务，请重新载入");
    replace(root.filePath(pending),record);
    require(read(root.filePath(pending))==record,"事务日志回读失败，已停止写入");
    for(const auto &value:journal) {
        auto key=value.toObject()["key"].toString();
        auto dest=root.filePath(key);
        require(revision.contains(key)?QFileInfo::exists(dest)&&read(dest)==revision.value(key):!QFileInfo::exists(dest),"保存期间发生外部编辑，已保留日志，请重新载入");
        if(updated.contains(key)) replace(dest,updated[key]);
        else require(QFile::remove(dest),"无法撤销新文档");
    }
    require(read(root.filePath(pending))==record&&readFiles(true)==updated,"写入期间外部文件改变，已保留事务，请重新载入");
    require(root.remove(pending),"保存事务未结束");
    revision=updated;
}
QString Vault::asset(QString path) const {
    path=path.trimmed();
    if(path.startsWith('<')&&path.endsWith('>')) path=path.mid(1,path.size()-2).trimmed();
    if(path.startsWith("../assets/")) path.remove(0,3);
    else if(path.startsWith("./assets/")) path.remove(0,2);
    if(!QRegularExpression(R"(^assets/[^/\\:]+$)").match(path).hasMatch()) return {};
    QFileInfo info(root.filePath(path));
    if(!info.isFile() || !plain(info) || !plain(QFileInfo(root.filePath("assets")))) return {};
    return info.absoluteFilePath();
}
// A hard stop can strand QSaveFile's random suffix. Keep it away from
// assets, where every file has to be a valid, exportable attachment.
static void installAsset(const QDir &root,const QString &staged,const QString &key,const QByteArray &expected){
    const auto dest=root.filePath(key);
    require(fileHash(staged)==expected,"临时附件回读失败");
    writable(root);
    require(plain(QFileInfo(dest)),"附件目标为链接");
    try{detail::finishCreate(staged,dest);}
    catch(...){
        // Another writer may have imported the same bytes first. The
        // caller verifies the winner. Never overwrite a different file.
        if(!QFileInfo::exists(dest))throw;
    }
#ifdef FOLIO_MEDIA_TEST
    media_test::intercept(dest,"published");
#endif
}
QString Vault::putPng(QByteArray data) {
    writable(root);
    QString key="assets/"+digest(data)+".png";
    if(asset(key).isEmpty()){
        QTemporaryDir stage(root.filePath(".chenxi/.ingest-XXXXXX"));
        require(stage.isValid(),"无法暂存图片，请检查可用空间");
        const auto staged=stage.filePath("image.png");
        replace(staged,data);
        installAsset(root,staged,key,QCryptographicHash::hash(data,QCryptographicHash::Sha256));
    }
    require(fileHash(root.filePath(key))==QCryptographicHash::hash(data,QCryptographicHash::Sha256),"同名图片内容已改变，请检查附件");
    return key;
}
QString Vault::importPdf(QString path) {
    writable(root);
    QFile f(path);
    require(f.open(QIODevice::ReadOnly) && f.peek(1024).contains("%PDF-"),"无法打开 PDF");
    QCryptographicHash hash(QCryptographicHash::Sha256);
    const auto size=f.size();
    require(hash.addData(&f)&&f.error()==QFile::NoError&&f.pos()==size,"PDF 读取失败");
    QString key="assets/"+QString::fromLatin1(hash.result().toHex())+".pdf";
    if(asset(key).isEmpty()){
        QTemporaryDir stage(root.filePath(".chenxi/.ingest-XXXXXX"));
        require(stage.isValid(),"无法暂存 PDF，请检查可用空间");
        const auto staged=stage.filePath("source.pdf");
        detail::AtomicFile output(staged);
        require(f.seek(0)&&output.open(QIODevice::WriteOnly),"无法暂存 PDF");
        QCryptographicHash copied(QCryptographicHash::Sha256);
        while(!f.atEnd()){
            const auto bytes=f.read(1024*1024);
            require(!bytes.isEmpty()&&output.write(bytes)==bytes.size(),"PDF 写入失败，请检查可用空间");
            copied.addData(bytes);
        }
        require(f.error()==QFile::NoError&&output.pos()==size&&copied.result()==hash.result(),"复制期间 PDF 已改变");
        require(detail::publish(output),"PDF 未能完整写入，已停止导入");
        installAsset(root,staged,key,hash.result());
    }
    require(fileHash(root.filePath(key))==hash.result(),"PDF 校验失败");
    return key;
}
static QString uniqueName(const QDir &dir,QString base,QString suffix={}){
    auto name=base+suffix;
    for(int n=2;dir.exists(name);++n)name=base+" ("+QString::number(n)+")"+suffix;
    return name;
}
// A reader holding a file in the staging directory can temporarily prevent
// the final directory rename on Windows. Never replace a competing target.
namespace detail {
void finishCreate(const QString &from,const QString &to){
#ifdef Q_OS_WIN
    const auto src=QDir::toNativeSeparators(from).toStdWString();
    const auto dst=QDir::toNativeSeparators(to).toStdWString();
    for(int i=0;;++i){
        if(MoveFileExW(src.c_str(),dst.c_str(),0))return;
        const auto code=GetLastError();
        const bool busy=code==ERROR_SHARING_VIOLATION||code==ERROR_ACCESS_DENIED||code==ERROR_LOCK_VIOLATION;
        require(busy&&i<10&&!QFileInfo::exists(to),QString("无法完成文件或目录写入，请检查占用情况（Windows %1）").arg(code));
        QThread::msleep(qMin(120,20*(i+1)));
    }
#else
    require(QDir().rename(from,to),"无法完成建库");
#endif
}
}
// Direct C++ imports also have to reject missing files. The UI additionally
// uses collectWorkspaceAssetPaths from 0.7.0 to include plain-text mentions.
static QSet<QString> requiredAssets(const Library &lib){
    QSet<QString> paths;
    auto direct=[&](QString key){
        key=key.trimmed();
        if(key.startsWith("../assets/"))key.remove(0,3);
        if(key.startsWith("./assets/"))key.remove(0,2);
        if(key.startsWith("assets/"))paths.insert(key);
    };
    auto text=[&](const QString &content){
        static const QRegularExpression links(R"(\]\(\s*(?:<([^>\n]+)>|([^\s)\n]+)))");
        auto found=links.globalMatch(content);
        while(found.hasNext()){
            auto m=found.next();
            direct((m.captured(1)+m.captured(2)).section(QRegularExpression("[?#]"),0,0));
        }
    };
    for(const auto &p:lib.parts){
        text(p.body);text(p.context());
        direct(lib.meta("segments",p.segment)["source"].toObject()["path"].toString());
    }
    for(const auto &id:lib.order){
        text(lib.docs.value(id).header.section('\n',1));
        direct(lib.meta("documents",id)["pdfSource"].toObject()["path"].toString());
    }
    for(auto v:lib.index.value("formulaAttachments").toObject()){
        auto a=v.toObject();
        if(!lib.owners.contains(a["cardId"].toString()))continue;
        direct(a["cropAsset"].toString());direct(a["source"].toObject()["pdfPath"].toString());
    }
    for(auto v:lib.index.value("flashcards").toObject())
        for(QString k:{"front","hint","back"})text(v.toObject()[k].toString());
    return paths;
}
QString Vault::create(const QString &parent,QString name,QString bundle,QString expected,bool preview){
    QDir target(parent);
    require(target.exists()&&plain(QFileInfo(parent)),"请选择普通目录");
    name=name.trimmed();
    require(!name.isEmpty()&&validKey("documents/"+name+".md")&&!name.contains('/')&&!name.endsWith('.'),"库名无效");
    QTemporaryDir temp(target.filePath(".folio-stage-XXXXXX"));
    require(temp.isValid(),"无法建立临时库");
    QDir stage(temp.path());
    for(QString k:{"documents","concepts","assets",".chenxi"})require(stage.mkdir(k),"无法建立笔记库目录");
    Files files;
    if(bundle.isEmpty()){
        Library empty;
        empty.index={{"version",1},{"documents",Json{}},{"placements",Json{}},{"segments",Json{}},{"links",QJsonArray{}},{"history",QJsonArray{}}};
        empty.createDocument("第一篇笔记",false);files=empty.encode();
    }else{
        detail::BundleReader reader(bundle,stage,[](QString key){return !key.contains("..")&&validKey(key,true);});
        const auto data=reader.read(expected);
        require(data["format"]=="folio-workspace-bundle"&&data["version"].toInt()==1&&data["files"].isObject(),
                "数据包格式无效");
        const auto entries=data["files"].toObject();
        for(auto it=entries.begin();it!=entries.end();++it){
            auto key=it.key();
            require(!key.contains("..")&&validKey(key)&&it.value().isString(),"数据包包含非法路径 "+key);
            files[key]=it.value().toString().toUtf8();
        }
    }
    if(!files.contains(indexKey))files.insert(indexKey,blankIndex());
    const auto decoded=Library::decode(files);
    if(!preview)for(const auto &asset:requiredAssets(decoded))
        require(validKey(asset,true)&&QFileInfo(stage.filePath(asset)).isFile(),"数据包附件缺失 "+asset);
    for(auto it=files.begin();it!=files.end();++it)replace(stage.filePath(it.key()),it.value());
    replace(stage.filePath(".chenxi/native-sample"),"FolioNative-1\n");
    Vault check(stage.path());check.load();
    require(check.revision==files,"笔记库回读不一致，取消导入");
    const auto destination=target.absoluteFilePath(uniqueName(target,name));
    detail::finishCreate(stage.absolutePath(),destination);
    temp.setAutoRemove(false);
    return destination;
}
QString Vault::exportBundle(QString parent) const{
    writable(root);
    QDir dir(parent);
    require(dir.exists()&&plain(QFileInfo(parent))&&!(dir.canonicalPath()+"/").startsWith(root.canonicalPath()+"/",Qt::CaseInsensitive),"请选择库外的目录");
    Lease lock(root);
    require(!external(),"外部修改尚未载入，取消导出");
    for(const auto &key:requiredAssets(Library::decode(revision)))
        require(!asset(key).isEmpty(),"附件缺失，未导出不完整的数据包 "+key);
    Json files;
    for(auto i=revision.begin();i!=revision.end();++i)files[i.key()]=QString::fromUtf8("x"+i.value()).mid(1);
    auto output=dir.absoluteFilePath(uniqueName(dir,root.dirName(),".folio.json"));
    auto staging=dir.absoluteFilePath(".folio-export-"+uid("")+".tmp");
    detail::AtomicFile file(staging);
    require(file.open(QIODevice::WriteOnly),"无法创建数据包");
    auto write=[&](const QByteArray &v){require(file.write(v)==v.size(),"写入数据包失败");};
    auto header=QJsonDocument(Json{{"format","folio-workspace-bundle"},{"version",1},{"appVersion","0.7.0-native-r11.1"},
        {"exportedAt",now()},{"files",files}}).toJson(QJsonDocument::Compact);
    header.chop(1);write(header);write(",\"assets\":{");
    bool first=true;
    Files manifest;
    QDir assets(root.filePath("assets"));
    for(auto info:assets.entryInfoList(QDir::AllEntries|QDir::NoDotAndDotDot|QDir::Hidden|QDir::System)){
        auto key="assets/"+info.fileName();
        require(plain(info)&&info.isFile()&&!key.contains("..")&&validKey(key,true),"附件不在数据包支持范围，请用整库副本保留 "+key);
        QFile source(info.filePath());
        require(source.open(QIODevice::ReadOnly),"读取附件失败 "+key);
        if(!first)write(",");
        first=false;
        write("\""+key.toUtf8()+"\":\"");
        QCryptographicHash hash(QCryptographicHash::Sha256);
        QByteArray buffer(3*262144,Qt::Uninitialized);
        qint64 size=0;
        while(!source.atEnd()){
            auto length=source.read(buffer.data(),buffer.size());
            require(length>0&&(length==buffer.size()||source.atEnd()),"附件未读完 "+key);
            hash.addData(QByteArrayView(buffer.constData(),length));
            write(buffer.first(length).toBase64());size+=length;
        }
        require(size==info.size()&&size>0&&source.error()==QFileDevice::NoError,"附件已变化或为空 "+key);
        const auto base=info.completeBaseName();
        if(base.contains(QRegularExpression("^(?:import-)?[0-9a-fA-F]{64}$")))
            require(!base.right(64).compare(QString::fromLatin1(hash.result().toHex()),Qt::CaseInsensitive),"附件哈希不匹配 "+key);
        manifest[info.fileName()]=hash.result();
        write("\"");
    }
    write("}}");
    for(auto info:QDir(assets.path()).entryInfoList(QDir::AllEntries|QDir::NoDotAndDotDot|QDir::Hidden|QDir::System))
        require(info.isFile()&&manifest.take(info.fileName())==fileHash(info.filePath()),"导出时附件已变化 "+info.fileName());
    require(manifest.isEmpty()&&!external()&&detail::publish(file),"库发生变化或数据包写入失败");
    require(QFile::rename(staging,output),"导出目标已存在，未覆盖 "+output);
    return output;
}
QString Vault::exportNote(const Library &lib,QString doc,const QString &parent,const QJsonArray &chapters) const {
    const auto d=lib.docs.value(doc);
    QDir target(parent);
    require(!d.key.isEmpty()&&target.exists()&&plain(QFileInfo(parent)),"请选择可写的普通目录");
    const auto base=root.canonicalPath();
    require(!(target.canonicalPath()+"/").startsWith(base+"/",Qt::CaseInsensitive),"请选择测试库之外的导出目录");
    QString title=d.title.left(90).replace(QRegularExpression(R"([<>:"/\\|?*\x00-\x1f])"),"_");
    while(title.endsWith('.')||title.endsWith(' '))title.chop(1);
    if(title.isEmpty()||QRegularExpression("^(CON|AUX|PRN|NUL|LPT[0-9]|COM[0-9])(\\.|$)",QRegularExpression::CaseInsensitiveOption).match(title).hasMatch())title.prepend("Folio-");
    QStringList blocks{"# "+d.title};
    auto description=d.header.section('\n',1).trimmed();
    if(!description.isEmpty())blocks<<description.replace(QRegularExpression(R"((\]\(<?)(?:\.\./|\./)assets/)"),"\\1assets/");
    QSet<QString> assets;
    const auto paper=lib.meta("documents",doc)["pdfSource"].toObject()["path"].toString();
    if(paper.startsWith("assets/"))assets.insert(paper);
    auto source=[&](Json src){
        auto path=src["path"].toString();
        if(path.isEmpty())return;
        if(path.startsWith("../assets/"))path.remove(0,3);
        if(path.startsWith("assets/"))assets.insert(path);
        const int page=src["page"].toInt();
        if(page)path+="#page="+QString::number(page);
        blocks<<"["+(page?"出处 · 第 "+QString::number(page)+" 页":QString("出处"))+"](<"+path.replace(">","%3E")+">)";
    };
    QStringList order;
    if(chapters.isEmpty())order=lib.readingOrder(doc);
    else{
        QSet<QString> remaining(d.order.begin(),d.order.end());
        for(auto value:chapters){
            auto entry=value.toObject();auto pid=entry["id"].toString();
            require(remaining.remove(pid),"成文顺序已变化，请重新导出");
            order<<pid;
        }
        require(remaining.isEmpty(),"成文缺少碎片，已取消导出");
    }
    QString lastFrame;
    for(const auto &pid:order){
        QString frame;
        for(auto f:lib.meta("documents",doc)["frames"].toArray())
            if(f.toObject()["memberIds"].toArray().contains(pid))frame=f.toObject()["title"].toString();
        if(!frame.isEmpty()&&frame!=lastFrame)blocks<<"<!-- 组框："+QString(frame).replace(QRegularExpression("\\r?\\n+")," ").replace("-->"," - ").replace(QRegularExpression("--+")," - ").trimmed()+" -->";
        lastFrame=frame;
        auto ref=lib.parts.value(pid),p=lib.parts.value(lib.owners.value(ref.segment));
        require(!p.id.isEmpty()&&p.segment==ref.segment&&!p.reference,"引用的源碎片不存在，已停止导出");
        // A confirmed equation no longer contains the original image link.
        for(auto value:lib.index.value("formulaAttachments").toObject()){
            auto formula=value.toObject();
            if(formula["cardId"]!=p.segment)continue;
            auto original=formula["cropAsset"].toString();
            auto pdf=formula["source"].toObject()["pdfPath"].toString();
            for(auto key:{original,pdf}){
                if(key.startsWith("../assets/"))key.remove(0,3);
                if(key.startsWith("assets/"))assets.insert(key);
            }
        }
        blocks<<"## "+p.title;
        // Placement slices label a card only. Export always expands its owner.
        if(!p.body.isEmpty())blocks<<p.body;
        for(auto item:lib.index.value("links").toArray()){
            auto edge=item.toObject();
            if(edge["b"]!=p.segment||edge["documentId"]!=doc)continue;
            auto origin=lib.parts.value(lib.owners.value(edge["a"].toString()));
            for(auto value:edge["rowRefs"].toArray()){
                auto r=value.toObject();
                if(origin.id.isEmpty()||resolveLine(p.body,r["targetAnchor"].toObject())<0)continue;
                const bool whole=r["sourceWholeCard"].toBool();
                const int line=whole?0:resolveLine(origin.body,r["sourceAnchor"].toObject());
                if(line<0)continue;
                const auto preview=origin.body.section('\n',line,line);
                const auto suffix=whole?QString():" · L"+QString::number(line+1);
                blocks<<"  - ← "+origin.title+suffix+"\n    "+(whole?origin.title+(preview.isEmpty()?QString():"\n  \n  "+preview):preview);
            }
        }
        if(!ref.context().isEmpty())blocks<<ref.context();
        const auto src=lib.meta("segments",ref.segment)["source"].toObject();
        if(src["type"]=="web")blocks<<"";
        else source(src);
        if(ref.reference)blocks<<"> 引用自《"+lib.docs.value(lib.documentOf(p.id)).title+"》";
    }
    auto markdown=blocks.join("\n\n")+"\n";
    static const QRegularExpression links(R"(\]\(<?(?:\./)?(assets/[^<>\n)]+)>?\))");
    auto matches=links.globalMatch(markdown);
    while(matches.hasNext())assets.insert(matches.next().captured(1));
    for(auto key:assets)require(!asset(key).isEmpty(),"找不到附件 "+key);
    QString name=title;
    for(int i=2;target.exists(name);i++) name=title+" ("+QString::number(i)+")";
    const auto destination=target.absoluteFilePath(name);
    QTemporaryDir temp(target.filePath(".folio-note-XXXXXX"));
    require(temp.isValid(),"无法创建导出目录");
    target=QDir(temp.path());
    if(!assets.isEmpty())require(target.mkdir("assets"),"无法创建附件目录");
    for(auto key:assets){
        auto from=asset(key),to=target.filePath(key);
        require(QFile::copy(from,to)&&fileHash(from)==fileHash(to),"附件复制或校验失败 "+key);
    }
    const auto path=target.filePath(title+".md");
    replace(path,markdown.toUtf8());
    detail::finishCreate(temp.path(),destination);
    temp.setAutoRemove(false);
    return QDir(destination).filePath(title+".md");
}
}
