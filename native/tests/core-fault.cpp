#include "vault.h"
#include "drafts.h"
#include <QCoreApplication>
#include <QFile>
#include <QJsonDocument>
#include <cstdio>
using namespace folio;
namespace sim=folio::media_test;
int main(int argc,char **argv){
    QCoreApplication app(argc,argv);
    auto args=app.arguments();
    auto cwd=QDir::current().canonicalPath();
    const QString root=cwd+"/sample",op=args.value(1);
    if(!cwd.contains("/native/out/pair-core/qa/fault-")||!QFileInfo::exists(cwd+"/test-only"))return 3;
    try{
        if(op=="setup"){
            require(!QFileInfo::exists(root)&&Vault::create(cwd,"sample")==root,"sample");
            Vault v(root);auto w=v.load(),next=w;
            next.create(w.order.first(),"fault-test","before-write","text");
            v.save(w,next);return 0;
        }
        require(QDir(root).canonicalPath()==root&&!QFileInfo(root).isJunction(),"unsafe target");
        if(op=="export"){
            Vault v(root);v.load();
            require(QFileInfo::exists(v.exportBundle(cwd)),"bundle missing");return 0;
        }
        if(op=="verify"){
            Vault v(root);
            auto w=v.load();auto fresh=Vault(root).load();
            require(w.encode()==fresh.encode()&&w.parts.size()==1,"unstable reopen");
            require(w.parts.first().body==args.at(2),"unexpected body "+w.parts.first().body);
            require(!QFileInfo::exists(root+"/.chenxi/.pending.json"),"pending survived");
            if(!args.value(3).isEmpty()){
                DraftBook book(root);
                require(book.legacyRead()["body"]==args.value(3),"draft");
            }
            return 0;
        }
        require(args.size()==5,"test arguments");
        const auto arm=[&]{sim::mode=args[2];sim::selected=args[3];sim::phase=args[4];};
        Vault v(root);
        try{
            if(op=="recover"){arm();v.load();}
            else{
                auto w=v.load();const auto d=w.order.first();
                if(op=="draft"){
                    DraftBook book(root);
                    QVariantMap data{{"mode","card"},{"doc",d},{"body","before-draft"}};
                    book.legacySave(data);
                    data["body"]="after-draft";arm();book.legacySave(data);
                }else if(op=="bundle"){
                    arm();v.exportBundle(cwd);
                }else if(op=="image"){
                    arm();v.putPng(QByteArray(65536,'i'));
                }else if(op=="pdf"){
                    arm();v.importPdf(cwd+"/artificial.pdf");
                }else{
                    require(op=="write","op");auto next=w;
                    next.update(d,w.parts.first().id,"fault-test","after-write");
                    next.setMeta("documents",d,Json{{"title","第一篇笔记"},{"trialRevision",2}});
                    arm();v.save(w,next);
                }
            }
        }catch(const std::exception &e){
            if(sim::mode=="full"&&sim::hits>0){
                fprintf(stderr,"FULL hits=%d %s\n",sim::hits,e.what());
                return 87;
            }
            throw;
        }
        fprintf(stderr,"fault did not fire\n");
        return 5;
    }catch(const std::exception &e){fprintf(stderr,"REJECT %s\n",e.what());return 1;}
}
