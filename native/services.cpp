#include "services.h"
#include <QCoreApplication>
#include <QCryptographicHash>
#include <QJsonDocument>
#include <QDateTime>
#include <QFile>

Services::~Services(){
    if(transfer){
        auto reply=transfer.data();reply->disconnect(this);reply->abort();reply->deleteLater();
    }
}

bool Services::worker()const{return QFileInfo::exists(QCoreApplication::applicationDirPath()+"/FolioOCR.exe");}
QUrl Services::noticeFile(QString name)const{
    static const QStringList files={"","README.txt","components.json","Qt/SOURCE.txt"};
    if(!files.contains(name))return {};
    const QString path=QCoreApplication::applicationDirPath()+"/licenses/"+name;
    return QFileInfo::exists(path)?QUrl::fromLocalFile(path):QUrl();
}
QString Services::changelog()const{
    QFile f(":/history.md");if(!f.open(QIODevice::ReadOnly))return {};
    return QString::fromUtf8(f.readAll());
}
bool Services::evaluate(QVariantList list,bool preview){
    info=rules.run("releaseInfo",{list,preview}).toMap();
    release=info.isEmpty()?"未发现可用的版本信息":(info["newer"].toBool()?"上游有新版本  v":"已检查上游版本  v")+info["version"].toString();
    emit changed();return !info.isEmpty();
}
// Informational comparison against the last feed. This does not authenticate
// a publisher, grant permission to install, extract files, or execute anything.
QVariantMap Services::inspectUpdate(QUrl url) const{
    auto reject=[](QString code){return QVariantMap{{"ok",false},{"reason",code}};};
    if(busy()||!info.value("newer").toBool())return reject("NO_UPDATE");
    if(!url.isLocalFile()||!url.host().isEmpty()||url.hasQuery()||url.hasFragment())return reject("LOCAL_ONLY");
    const auto path=QDir::fromNativeSeparators(url.toLocalFile());
    if(!QDir::isAbsolutePath(path)||path.startsWith("//"))return reject("LOCAL_ONLY");
    QFileInfo fi(path);
    if(!fi.isFile()||fi.isSymLink()||fi.isJunction())return reject("INVALID_FILE");
    QVariantMap asset;
    for(const auto &entry:info.value("assets").toList()){
        const auto a=entry.toMap();
        if(a.value("name").toString()!=fi.fileName())continue;
        if(!asset.isEmpty())return reject("AMBIGUOUS");
        asset=a;
    }
    if(asset.isEmpty())return reject("NO_DIGEST");
    const auto length=asset.value("size").toLongLong();
    if(length<=0||fi.size()!=length)return reject("SIZE");
    QFile f(path);
    if(!f.open(QIODevice::ReadOnly))return reject("READ");
    QCryptographicHash h(QCryptographicHash::Sha256);
    if(!h.addData(&f)||f.error()!=QFile::NoError||f.pos()!=length||f.size()!=length)return reject("READ");
    if(h.result().toHex()!=asset.value("sha256").toByteArray())return reject("DIGEST");
    asset["version"]=info.value("version");asset["ok"]=true;
    return asset;
}
void Services::check(bool preview,QString proxy){
    if(busy())return;
    checkedAt=QDateTime::currentDateTime().toString("yyyy-MM-dd HH:mm");info.clear();
    proxy=proxy.trimmed();
    QString endpoint="https://api.github.com/repos/haehe/folio/releases?per_page=10";
    if(!proxy.isEmpty()){
        QUrl prefix(proxy);
        if(!prefix.isValid()||prefix.host().isEmpty()||prefix.scheme()!="https"||!prefix.userInfo().isEmpty()||prefix.hasQuery()||prefix.hasFragment()){
            release="请输入 HTTPS 镜像前缀或留空";emit changed();return;
        }
        endpoint=proxy+(proxy.endsWith('/')?"":"/")+endpoint;
    }
    QNetworkRequest request{QUrl(endpoint)};
    request.setRawHeader("User-Agent","FolioNative/0.7.0");request.setTransferTimeout(15000);
    auto reply=net.get(request);transfer=reply;release="正在检查更新…";
    connect(reply,&QNetworkReply::readyRead,this,[reply]{
        if(reply->bytesAvailable()>4194304)reply->abort();
    });
    connect(reply,&QNetworkReply::finished,this,[this,reply,preview]{
        reply->deleteLater();
        if(transfer!=reply)return;
        transfer.clear();
        if(!reply->isOpen()||reply->error()||reply->bytesAvailable()>4194304){
            release=reply->error()==QNetworkReply::OperationCanceledError?"检查已取消或响应过大":"检查未完成  "+reply->errorString();
            emit changed();return;
        }
        const auto list=QJsonDocument::fromJson(reply->readAll());
        if(!list.isArray()){release="版本响应格式无效，请检查镜像设置";emit changed();return;}
        if(evaluate(list.array().toVariantList(),preview)&&info["newer"].toBool())
            emit session.notice(release+"，请在版本页查看详情");
    });
    emit changed();
}
void Services::fetch(bool useMirror){
    if(!worker()||busy())return;
    mirror=useMirror;
    if(outputDir.isEmpty())outputDir=QCoreApplication::applicationDirPath()+"/profile/models/1cef9f0";
    const auto parent=QFileInfo(outputDir).absolutePath();
    if(!QDir().mkpath(parent)||QFileInfo(parent).isSymLink()||QFileInfo(parent).isJunction()){
        progress="模型保存目录不可用";emit changed();return;
    }
    staging=std::make_unique<QTemporaryDir>(parent+"/.folio-model-XXXXXX");
    if(!staging->isValid()){progress="无法暂存模型文件";emit changed();return;}
    chosenAtStart=session.property("modelFolder").toString();
    download(0);
}
void Services::download(int i){
    const QStringList files{"encoder_model.onnx","decoder_model.onnx","tokenizer.json"};
    const QStringList hashes{"080a3f660f08bc9ebcacdd96e34be6b6400f8c7e62d7cd0dd8251badc37f610b",
        "917deb98e91a0453c5f234f58a0f32f9fb037de8527c7eb4ed394daf9e692f2a",
        "4ffbeb2143e6a38324bb6111b7a8109530d38a076a8439aa5777535f0a32758a"};
    if(i>=files.size()){
        // Expose the three verified files together. A retry may not replace
        // a previously working model or change a newer manual selection.
        auto dir=outputDir;
        if(QFileInfo::exists(dir))dir+="-"+folio::uid("").left(10);
        if(!QDir().rename(staging->path(),dir)){
            staging.reset();progress="模型校验通过，但无法完成目录写入";emit changed();return;
        }
        staging->setAutoRemove(false);staging.reset();
        const bool activate=session.property("modelFolder").toString()==chosenAtStart&&!session.queued();
        progress=activate&&session.chooseModel(QUrl::fromLocalFile(dir))?"校验通过，已启用":"下载完成，可手动选择 "+dir;
        emit changed();return;
    }
    const QString host=mirror?"https://hf-mirror.com":"https://huggingface.co";
    QNetworkRequest request{QUrl(host+"/breezedeus/pix2text-mfr-1.5/resolve/1cef9f0bdcd6a4c63df7de1311fb0894593340cc/"+files[i])};
    request.setTransferTimeout(60000);
    auto file=std::make_shared<QFile>(staging->filePath(files[i]));
    if(!file->open(QIODevice::WriteOnly|QIODevice::NewOnly)){
        staging.reset();progress="无法写入模型文件";emit changed();return;
    }
    auto reply=net.get(request);transfer=reply;progress="正在下载 "+files[i];
    auto hash=std::make_shared<QCryptographicHash>(QCryptographicHash::Sha256);
    auto drain=[reply,file,hash]{
        while(reply->bytesAvailable()>0){
            const auto bytes=reply->read(1024*1024);
            if(bytes.isEmpty()||file->pos()+bytes.size()>400*1024*1024||file->write(bytes)!=bytes.size())return false;
            hash->addData(bytes);
        }
        return true;
    };
    connect(reply,&QNetworkReply::readyRead,this,[drain,reply]{if(!drain())reply->abort();});
    connect(reply,&QNetworkReply::downloadProgress,this,[this,reply,files,i](qint64 n,qint64){
        if(transfer!=reply)return;
        progress=QString("%1 / 3   %2   %3 MB").arg(i+1).arg(files[i]).arg(n/1048576);emit changed();
    });
    connect(reply,&QNetworkReply::finished,this,[this,reply,drain,file,hash,hashes,i]{
        reply->deleteLater();
        if(transfer!=reply)return;
        transfer.clear();
        const auto ok=!reply->error()&&drain()&&file->flush();
        file->close();
        if(!ok||hash->result().toHex()!=hashes[i].toLatin1()){
            staging.reset();
            progress=ok?"模型校验失败，保留原配置":"下载未完成，保留原配置  "+reply->errorString();
            emit changed();return;
        }
        download(i+1);
    });
    emit changed();
}
