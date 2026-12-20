#pragma once
#include "vault.h"
#include <QCryptographicHash>
#include <QDateTime>
#include <QJsonDocument>
#include <QLockFile>
#include <QRegularExpression>
#include "atomicfile.h"
#include <memory>

namespace folio {
// A live editor owns a sidecar lease. Short .lock files additionally
// coordinate compare-and-replace with the single-slot R11.1 writer.
class DraftBook {
    struct Slot {
        QString path,doc;
        QByteArray version;
        bool conflict=false,unacknowledged=false;
        std::unique_ptr<QLockFile> lease;
    };
    using Handle=std::shared_ptr<Slot>;
    QMap<QString,Handle> handles;
    QString root,compat;
    static QString freshName(){return "native-draft-"+uid("")+".json";}
    static QString legacy(){return "native-draft.json";}
    static bool plain(QString path){
        QFileInfo info(path);
        return !info.isSymLink()&&!info.isJunction();
    }
    void validate()const{
        QFile file(root+"/native-sample");
        require(plain(root)&&plain(QFileInfo(root).absolutePath())&&plain(file.fileName())
            &&file.open(QIODevice::ReadOnly)&&file.read(32)=="FolioNative-1\n","草稿路径无效或缺少副本标记");
    }
    static QByteArray read(QString path){
        require(plain(path),"恢复稿不能指向链接");
        QFile file(path);
        if(!file.exists())return {};
        require(file.open(QIODevice::ReadOnly),"无法读取恢复稿，已保留原件");
        auto bytes=file.readAll();
        require(file.error()==QFile::NoError&&!bytes.isEmpty(),"无法核对恢复稿，已保留原件");
        return bytes;
    }
    static QByteArray hash(const QByteArray &bytes){
        return bytes.isEmpty()?QByteArray():QCryptographicHash::hash(bytes,QCryptographicHash::Sha256).toHex();
    }
    static QVariantMap parse(const QByteArray &bytes){
        auto data=QJsonDocument::fromJson(bytes).object().toVariantMap();
        require(bytes.isValidUtf8()&&!data.value("doc").toString().isEmpty(),"恢复文件损坏，已保留原件。请先备份并检查草稿");
        return data;
    }
    static Handle claim(QString path){
        require(plain(path)&&plain(path+".owner"),"草稿路径不能是链接");
        auto h=std::make_shared<Slot>();
        h->path=path;
        h->lease=std::make_unique<QLockFile>(path+".owner");
        h->lease->setStaleLockTime(0);
        return h->lease->tryLock()?h:nullptr;
    }
    static QString key(QString path,QByteArray version){
        return QString::fromLatin1(hash(path.toUtf8()+'\0'+version));
    }
    QStringList names()const{
        static const QRegularExpression pattern("^native-draft(?:-[0-9a-f-]{36})?\\.json$");
        return QDir(root).entryList({"native-draft*.json"},QDir::Files|QDir::Hidden|QDir::System,QDir::Time).filter(pattern);
    }
    static void write(Slot &slot,const QByteArray &bytes){
        detail::AtomicFile out(slot.path);
        require(out.open(QIODevice::WriteOnly)&&out.write(bytes)==bytes.size()&&detail::publish(out),"无法保存恢复稿，请复制内容后再退出");
        slot.version=hash(bytes);
    }
    QString track(Handle h){
        require(bool(h),"另一窗口正在编辑该恢复稿");
        auto token=uid("draft-");
        handles.insert(token,h);
        return token;
    }
public:
    explicit DraftBook(QString folder):root(folder+"/.chenxi"){}
    bool editing()const{return !handles.isEmpty();}
    bool checkpointed(QString token,QString pid,QString doc,const QVariantMap &submitted)const{
        auto h=handles.value(token.isEmpty()?compat:token);
        if(!h||h->version.isEmpty()||h->doc!=doc)return false;
        try{
            auto bytes=read(h->path);
            const auto saved=parse(bytes);
            if(hash(bytes)!=h->version||saved.value("id").toString()!=pid)return false;
            for(QString k:{"title","body","context","latex","attachment","sheet","description","line","writeSource",
                           "kind","color","rect","lines"})
                if(submitted.contains(k)&&submitted.value(k)!=saved.value(k))return false;
            if(submitted.contains("tags")){
                // The editor keeps its input string but submits an array of names.
                auto tags=saved.value("tags");
                QStringList names;
                if(tags.typeId()==QMetaType::QString){
                    for(auto label:tags.toString().split(QRegularExpression("[,，、]"))){
                        label=label.trimmed();
                        if(label.startsWith('#'))label.remove(0,1);
                        if(!label.isEmpty())names.append(label);
                    }
                }else names=tags.toStringList();
                if(submitted.value("tags").toStringList()!=names)return false;
            }
            if(submitted.contains("derivations")&&submitted.value("derivations").toList()!=saved.value("marks").toList())return false;
            return true;
        }catch(...){return false;}
    }
    bool valid(QString token,QString doc)const{
        const auto h=handles.value(token);
        return h&&(h->doc.isEmpty()||h->doc==doc);
    }
    QVariantList all(QString &warning)const{
        validate();
        QVariantList list;
        for(auto name:names()){
            try{
                auto path=root+"/"+name;
                auto bytes=read(path);
                auto data=parse(bytes);
                data["_key"]=key(path,hash(bytes));
                data["_updated"]=QFileInfo(path).lastModified().toUTC().toString(Qt::ISODateWithMs);
                data["_busy"]=!claim(path);
                list.append(data);
            }catch(const std::exception &e){warning=QString::fromUtf8(e.what());}
        }
        return list;
    }
    QString begin(QString wanted,QString doc={}){
        validate();
        if(wanted.isEmpty()){
            auto token=track(claim(root+"/"+freshName()));
            handles[token]->doc=doc;
            return token;
        }
        for(auto name:names()){
            auto path=root+"/"+name;
            if(!plain(path))continue;
            auto h=claim(path);
            if(!h)continue;
            QByteArray bytes;
            try{bytes=read(path);}catch(...){continue;}
            h->version=hash(bytes);
            if(key(path,h->version)!=wanted)continue;
            h->doc=parse(bytes).value("doc").toString();
            return track(h);
        }
        require(false,"另一窗口已使用或更改恢复稿，请刷新列表");
        return {};
    }
    void save(QString token,QVariantMap data,bool legacyMode=false){
        validate();
        auto h=handles.value(token);
        require(bool(h),"编辑已结束或已切库，未写入草稿");
        if(data.isEmpty())require(!h->unacknowledged,"冲突副本仍待核对，未删除");
        QByteArray bytes;
        if(!data.isEmpty()){
            if(h->conflict)data["conflict"]=true;
            const auto doc=data.value("doc").toString();
            require(!doc.isEmpty()&&(legacyMode||!data.value("mode").toString().isEmpty()),"草稿缺少文档或编辑类型");
            require(h->doc.isEmpty()||h->doc==doc,"草稿来源文档已改变，请另开编辑");
            for(auto name:{"_key","_updated","_busy"})data.remove(name);
            bytes=QJsonDocument::fromVariant(data).toJson(QJsonDocument::Compact);
            require(parse(bytes).value("doc")==doc,"无法序列化恢复稿");
            h->doc=doc;
        }
        QLockFile lock(h->path+".lock");
        lock.setStaleLockTime(0);
        require(plain(h->path+".lock")&&lock.tryLock(40),"草稿文件忙，请重试");
        if(hash(read(h->path))!=h->version){
            if(!bytes.isEmpty()){
                auto other=claim(root+"/"+freshName());
                require(bool(other),"无法另存冲突稿");
                data["conflict"]=true;
                write(*other,QJsonDocument::fromVariant(data).toJson(QJsonDocument::Compact));
                // Continue on the fork. Repeated textChanged callbacks must not
                // generate a new file per keystroke after one external edit.
                other->doc=h->doc;other->conflict=true;other->unacknowledged=true;
                handles[token]=other;
                require(false,"另一窗口已改变草稿，已另存冲突副本");
            }
            require(false,"另一窗口已改变草稿，未移除原件");
        }
        if(bytes.isEmpty()){
            require(h->version.isEmpty()||QFile::remove(h->path),"无法移除恢复稿，请检查权限");
            h->version.clear();
        }else if(hash(bytes)!=h->version)write(*h,bytes);
        h->unacknowledged=false;
    }
    void end(QString token,bool discard){
        require(handles.contains(token),"编辑已结束或已切库");
        if(discard)save(token,{});
        handles.remove(token);
        if(compat==token)compat.clear();
    }
    void legacySave(QVariantMap data){
        validate();
        if(compat.isEmpty()){
            auto first=claim(root+"/"+legacy());
            if(first){
                if(QFileInfo::exists(first->path)){
                    // A writer can die after we open the library but before
                    // our first edit. Store new input separately in that case.
                    require(!data.value("mode").toString().isEmpty(),"另一窗口已改变草稿，未覆盖。请先找回原件");
                    compat=begin({});
                }else{
                    if(data.isEmpty())return;
                    compat=track(first);
                }
            }else{
                if(data.isEmpty())return;
                compat=begin({});
            }
        }
        if(data.isEmpty())end(compat,true);
        else save(compat,data,true);
    }
    QVariantMap legacyRead(){
        validate();
        if(!compat.isEmpty()){
            auto h=handles.value(compat);
            auto bytes=read(h->path);
            if(hash(bytes)==h->version)return bytes.isEmpty()?QVariantMap{}:parse(bytes);
            end(compat,false);
        }
        QString problem;
        for(auto name:names()){
            Handle h;
            QByteArray bytes;
            QVariantMap data;
            try{
                h=claim(root+"/"+name);
                if(!h)continue;
                bytes=read(h->path);
                data=parse(bytes);
            }catch(const std::exception &e){problem=QString::fromUtf8(e.what());continue;}
            const auto mode=data.value("mode").toString();
            if(!QStringList{"","card","sheet","review","reference","concept"}.contains(mode))continue;
            h->version=hash(bytes);
            h->doc=data.value("doc").toString();
            compat=track(h);
            return data;
        }
        require(problem.isEmpty(),problem);
        return {};
    }
};
}
