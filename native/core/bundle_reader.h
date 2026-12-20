#pragma once
#include "vault.h"
#include <QFile>
#include <QCryptographicHash>
#include <QJsonDocument>
#include <QSet>
#include <QRegularExpression>
#include <functional>

namespace folio::detail {
// Keep the JSON envelope, including all Markdown and metadata, with Qt's
// parser. Consume the base64 strings directly into an unpublished directory.
// The fingerprint covers every original input byte, including whitespace.
class BundleReader {
    QFile input;
    QCryptographicHash hash{QCryptographicHash::Sha256};
    QByteArray buffer;
    qsizetype pos=0;
    const QDir stage;
    std::function<bool(QString)> valid;
    QSet<QString> assets;
    static constexpr qsizetype step=256*1024;
    bool more(){
        if(pos!=buffer.size())return true;
        buffer=input.read(step);pos=0;
        require(input.error()==QFile::NoError,"读取数据包失败");
        if(buffer.isEmpty())return false;
        hash.addData(buffer);return true;
    }
    char peek(){
        if(!more())require(false,"数据包被截断");
        return buffer.at(pos);
    }
    char take(){auto ch=peek();++pos;return ch;}
    void spaces(){
        while(more()){
            auto c=buffer.at(pos);
            if(c!=' '&&c!='\n'&&c!='\r'&&c!='\t')break;
            ++pos;
        }
    }
    QByteArray quoted(){
        require(take()=='"',"数据包键名无效");
        QByteArray s="\"";
        for(;;){
            auto c=take();s+=c;
            if(c=='"')return s;
            if(c=='\\')s+=take();
        }
    }
    static QString decodeKey(const QByteArray &token){
        require(token.size()<=4096&&token.isValidUtf8(),"数据包键名无效");
        auto list=QJsonDocument::fromJson("["+token+"]").array();
        require(list.size()==1&&list.at(0).isString(),"无法解析数据包键名");
        return list.first().toString();
    }
    void asset(QString key){
        auto folded=key.normalized(QString::NormalizationForm_C).toCaseFolded();
        require(valid(key)&&!assets.contains(folded),"无效或重复附件路径 "+key);
        assets.insert(folded);
        QFile file(stage.filePath(key));
        require(take()=='"'&&file.open(QIODevice::WriteOnly|QIODevice::NewOnly),"附件无效或不可写 "+key);
        QCryptographicHash content(QCryptographicHash::Sha256);
        QByteArray encoded;
        auto drain=[&](bool final){
            const auto count=final?encoded.size():encoded.size()/4*4;
            if(!count)return;
            auto chunk=encoded.left(count);
            require(final||!chunk.contains('='),"附件编码提前结束 "+key);
            auto output=QByteArray::fromBase64Encoding(chunk,QByteArray::AbortOnBase64DecodingErrors);
            require(bool(output)&&file.write(output.decoded)==output.decoded.size(),"附件编码损坏或写入失败 "+key);
            content.addData(output.decoded);
            encoded.remove(0,count);
        };
        for(;;){
            if(!more())require(false,"附件被截断 "+key);
            auto start=pos;
            const char *raw=buffer.constData();
            while(pos<buffer.size()&&raw[pos]!='"'&&raw[pos]!='\\')++pos;
            encoded.append(raw+start,pos-start);
            if(peek()=='"'){++pos;drain(true);break;}
            if(encoded.size()>=step)drain(false);
            if(peek()=='\\'){
                ++pos;
                auto ch=take();
                if(ch=='/')encoded+='/';
                else{
                    require(ch=='u',"无效附件转义 "+key);
                    QByteArray value="\"\\u";
                    for(int i=0;i<4;++i)value+=take();
                    encoded+=decodeKey(value+"\"").toLatin1();
                }
            }
        }
        require(file.pos()>0&&file.flush(),"空附件或写入失败 "+key);
        file.close();
        auto base=QFileInfo(key).completeBaseName();
        if(base.contains(QRegularExpression("^(?:import-)?[0-9a-fA-F]{64}$")))
            require(!base.right(64).compare(QString::fromLatin1(content.result().toHex()),Qt::CaseInsensitive),"附件内容与文件名哈希不符 "+key);
        QCryptographicHash reread(QCryptographicHash::Sha256);
        require(file.open(QIODevice::ReadOnly)&&reread.addData(&file)&&file.error()==QFile::NoError&&
                file.pos()==file.size()&&reread.result()==content.result(),"附件回读校验失败 "+key);
    }
    void object(){
        require(take()=='{',"附件表格式无效");
        spaces();if(peek()=='}'){++pos;return;}
        for(;;){
            auto key=decodeKey(quoted());
            spaces();require(take()==':',"附件表缺少分隔符");
            spaces();asset(key);spaces();
            auto c=take();
            if(c=='}')return;
            require(c==',',"附件表分隔符无效");spaces();
        }
    }
public:
    BundleReader(QString path,QDir dest,std::function<bool(QString)> check)
        :input(path),stage(dest),valid(std::move(check)){}
    Json read(const QString &expected){
        QFileInfo info(input);
        require(info.isFile()&&!info.isJunction()&&!info.isSymLink()&&input.open(QIODevice::ReadOnly),"无法读取数据包");
        QByteArray header;
        int depth=0;
        QSet<QString> keys,files;
        QString section;
        while(more()){
            char c=peek();
            if(c=='"'){
                auto token=quoted();header+=token;
                spaces();
                if(!more()||peek()!=':')continue;
                if(depth==1){
                    section=decodeKey(token);
                    require(!keys.contains(section),"数据包顶层字段重复");
                    keys.insert(section);
                    if(section=="assets"){
                        ++pos;spaces();object();header+=":{}";
                    }
                }else if(depth==2&&section=="files"){
                    auto key=decodeKey(token).normalized(QString::NormalizationForm_C).toCaseFolded();
                    require(!files.contains(key),"数据包文档路径重复");files.insert(key);
                }
            }else{
                header+=take();
                if(c=='{'||c=='[')++depth;
                if(c=='}'||c==']')--depth;
            }
        }
        require(input.pos()==info.size()&&input.size()==info.size()&&
                (expected.isEmpty()||expected==QString::fromLatin1(hash.result().toHex())),"数据包已变，请重新预览");
        require(header.isValidUtf8()&&!header.contains('\0'),"数据包编码损坏");
        return QJsonDocument::fromJson(header).object();
    }
};
}
