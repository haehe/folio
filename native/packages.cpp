#include "session.h"
#include <QCryptographicHash>
#include <QTemporaryDir>
#include <algorithm>
#include <QJsonDocument>

using namespace folio;
namespace {
QString checksum(const QString &file){
    QFile input(file);
    QFileInfo info(input);
    QCryptographicHash hash(QCryptographicHash::Sha256);
    require(info.isFile()&&!info.isSymLink()&&!info.isJunction()&&input.open(QIODevice::ReadOnly)&&hash.addData(&input)&&input.error()==QFile::NoError&&input.pos()==info.size(),"无法校验 "+info.fileName());
    return QString::fromLatin1(hash.result().toHex());
}
QVariantMap encoded(const Library &lib){
    QVariantMap out;
    const auto files=lib.encodeBundleV1();
    for(auto it=files.cbegin();it!=files.cend();++it)out[it.key()]=QString::fromUtf8(it.value());
    return out;
}
struct Import {
    QTemporaryDir stage;
    Library result;
    QVariantMap report;
    QMap<QString,QString> copies,hashes;
    Import(Author *rules,const Vault &vault,const Library &lib,QUrl url,bool replace)
        :stage(QFileInfo(vault.folder()).absolutePath()+"/.folio-preview-XXXXXX"){
        require(url.isLocalFile()&&stage.isValid()&&!vault.external(),"请先处理外部变化或检查数据包路径");
        auto from=url.toLocalFile(),fingerprint=checksum(from);
        Vault staged(Vault::create(stage.path(),"incoming",from,fingerprint,true));
        require(checksum(from)==fingerprint,"导入时数据包被修改");
        const auto incoming=staged.load();
        QDir assets(staged.folder()+"/assets");
        QVariantMap renamed;
        Json existing;
        require(rules,"缺少数据包解析器");
        QStringList inventory;
        qint64 size=0;
        for(const auto &info:assets.entryInfoList(QDir::Files|QDir::Hidden)){
            auto source=info.absoluteFilePath(),key="assets/"+info.fileName(),sum=checksum(source);
            auto output=vault.folder()+"/"+key;
            size+=info.size();
            inventory<<key;
            const auto old=QFileInfo::exists(output)?checksum(output):QString();
            existing[key]=old;
            if(!old.isEmpty()&&old!=sum){
                auto safe="assets/import-"+sum+"."+info.suffix();
                renamed[key]=safe;output=vault.folder()+"/"+safe;
            }
            require(!hashes.contains(output)||hashes.value(output)==sum,"包内附件改名后发生冲突");
            if(QFileInfo::exists(output))require(checksum(output)==sum,"目标附件冲突");
            else copies[output]=source;
            hashes[output]=sum;
        }
        auto plan=rules->run("planBundle",{encoded(lib),encoded(incoming),renamed,replace}).toMap();
        require(!plan.isEmpty(),"不能安全合并该数据包");
        QStringList missing;
        QVariantMap aliases;
        for(auto a:plan["assets"].toStringList()){
            auto i=std::find_if(inventory.cbegin(),inventory.cend(),[&](auto name){return !name.compare(a,Qt::CaseInsensitive);});
            if(i==inventory.cend())missing<<a;
            else if(*i!=a)aliases[a]=renamed.value(*i,*i);
        }
        if(!aliases.isEmpty()){
            renamed.insert(aliases);
            plan=rules->run("planBundle",{encoded(lib),encoded(incoming),renamed,replace}).toMap();
            require(!plan.isEmpty(),"附件路径大小写映射失败");
        }
        Files files;
        auto generated=plan.take("files").toMap();
        for(auto i=generated.cbegin();i!=generated.cend();++i)files[i.key()]=i.value().toString().toUtf8();
        result=replace&&renamed.isEmpty()?incoming:Library::decode(files);
        if(!replace){
            for(const auto &pid:lib.allPartIds()){
                const auto old=lib.part(pid);
                auto p=result.part(pid);
                require(p.id==old.id&&p.segment==old.segment&&p.reference==old.reference&&p.body==old.body&&p.title==old.title,"合并会改变已有碎片，已中止");
                result.mutatePart(pid,true)=old;
            }
            for(const auto &id:lib.order()){
                const auto d=lib.doc(id);
                if(result.hasDoc(id))result.mutateDoc(id,true).doc.header=d.header;
            }
            if(!lib.manifest->vaultState.isEmpty())
                result.mutateManifest().vaultState=lib.manifest->vaultState;
            for(auto it=lib.manifest->extra.constBegin();it!=lib.manifest->extra.constEnd();++it){
                if(!result.manifest->extra.contains(it.key()))
                    result.mutateManifest().extra[it.key()]=it.value();
            }
        }
        report=plan;
        report["derivedConcepts"]=replace?0:result.docSlices.size()-lib.docSlices.size()-plan["addedDocs"].toInt();
        QCryptographicHash signature(QCryptographicHash::Sha256);
        signature.addData(fingerprint.toLatin1());
        signature.addData(vault.folder().toUtf8());
        signature.addData(QJsonDocument(existing).toJson(QJsonDocument::Compact));
        const auto snapshot=lib.encodeBundleV1();
        for(auto it=snapshot.cbegin();it!=snapshot.cend();++it){
            signature.addData(it.key().toUtf8());
            signature.addData(QCryptographicHash::hash(it.value(),QCryptographicHash::Sha256));
        }
        const auto base=signature.result();
        auto token=[&](bool mode){return QString::fromLatin1(QCryptographicHash::hash(base+(mode?"replace":"merge"),QCryptographicHash::Sha256).toHex());};
        report["fileFingerprint"]=fingerprint;
        report["mergeFingerprint"]=token(false);
        report["fingerprint"]=token(replace);report["docs"]=incoming.docSlices.size();report["parts"]=incoming.partDoc.size();
        report["missing"]=missing;report["bytes"]=size;report["assets"]=inventory.size();report["conflicts"]=renamed.size();
    }
};
}
QVariantMap Session::queryConcept(QVariantMap request){
    if(!rules)return {};
    try{return rules->run("queryConcept",{encoded(lib),request}).toMap();}
    catch(const std::exception &e){emit failed(QString::fromUtf8(e.what()));return {};}
}
QVariant Session::plugin(QString slot,QString id,QString sid){
    if(!rules)return {};
    return rules->run("invokePlugin",{slot,id,encoded(lib),current,sid});
}
QVariantMap Session::previewBundle(QUrl file,bool replace){
    try{vault.flushSync();return Import(rules,vault,lib,file,replace).report;}
    catch(std::exception &e){emit failed(QString::fromUtf8(e.what()));return {};}
}
bool Session::useBundle(QUrl file,bool replace,QString expected){
    if(committing)return false;
    try{
        vault.flushSync();
        require(!queued()&&!external,"请先等待识别结束或重新载入外部修改");
        Import plan(rules,vault,lib,file,replace);
        require(plan.report["fingerprint"]==expected&&plan.report["missing"].toStringList().isEmpty(),"数据包已变或附件缺失，保留原库");
        auto backup=folder()+"-before-"+uid("").left(10);
        Vault::copy(folder(),backup);
        for(auto i=plan.copies.cbegin();i!=plan.copies.cend();++i)
            require(QFile::copy(i.value(),i.key()),"附件复制失败，原笔记未替换");
        for(auto i=plan.hashes.cbegin();i!=plan.hashes.cend();++i)require(checksum(i.key())==i.value(),"附件校验失败");
        if(!commit([&](Library &w){w=plan.result;},{},false,true))return false;
        clips.clear();clipResults.clear();setup();emit libraryChanged();emit draftsChanged();refresh();emit notice("导入完成，整库备份 "+backup);return true;
    }catch(std::exception &e){emit failed(QString::fromUtf8(e.what()));return false;}
}
