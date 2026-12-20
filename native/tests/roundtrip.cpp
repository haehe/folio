#include "vault.h"
#include <QCoreApplication>
#include <QJsonDocument>
#include <QTemporaryDir>
#include <QDebug>
using namespace folio;
#include "durability.h"
#include "damage.h"
int main(int argc,char **argv){
    QCoreApplication app(argc,argv);
    try {
        const QString path=app.arguments().at(1);
        Vault v(path);
        auto original=v.load(), w=original;
        {
            auto sample=original;
            auto src=sample.createDocument("切片原文",false),dest=sample.createDocument("切片导出",false);
            QString body="首段必须保留。\n- 选中的一行\n$$x^2+y^2$$\n![图](assets/rotation-steps.svg)\n尾段必须保留。";
            auto card=sample.create(src,"原文标题",body,"text");
            auto ref=sample.reference(dest,sample.parts[card].segment);
            sample.setSlice(dest,ref,1);
            sample.parts[ref].setContext("本篇场景备注");
            auto before=sample.encode();
            QTemporaryDir out;
            require(out.isValid(),"创建独立导出目录失败");
            auto md=v.exportNote(sample,dest,out.path(),QJsonArray{Json{{"id",ref}}});
            QFile input(md);require(input.open(QIODevice::ReadOnly),"读取导出结果");
            auto text=QString::fromUtf8(input.readAll());
            qInfo()<<"slice regression: body chars"<<body.size()<<"export chars"<<text.size()
                   <<"attachment"<<QFileInfo::exists(QFileInfo(md).path()+"/assets/rotation-steps.svg");
            require(text.contains("## 原文标题\n\n"+body)&&text.contains("本篇场景备注")&&text.contains("引用自《切片原文》")
                    &&QFileInfo::exists(QFileInfo(md).path()+"/assets/rotation-steps.svg")&&sample.encode()==before,
                    "sliced reference lost source content, asset, context or source attribution");
            qInfo()<<"PASS R5.1 sliced reference keeps full Markdown, attachment, origin and context";
            auto pos=sample.meta("placements",ref);
            pos.remove("sliceAnchor");pos["slice"]="选中的一行";sample.setMeta("placements",ref,pos);
            auto legacy=Library::decode(sample.encode());
            require(legacy.meta("placements",ref)["sliceAnchor"].toObject()["line"]==1,"旧切片解析");
            legacy.update(src,card,"原文标题","首段必须保留。\n$$x^2+y^2$$\n![图](assets/rotation-steps.svg)\n尾段必须保留。");
            require(!legacy.meta("placements",ref).contains("sliceAnchor")&&!legacy.meta("placements",ref).contains("slice"),"删行后应退回整卡");
            const auto sheet=sample.createDocument("相位",true);
            sample.docs[sheet].header+="\n\n来自描述";
            auto first=sample.referenceConcept(dest,sheet);
            auto def=sample.docs[sheet].order.first();
            require(sample.parts[def].body=="来自描述"&&sample.parts[def].segment==sample.parts[first].segment,"概念描述未建成主定义");
            const auto second=sample.createDocument("角度",true);
            const auto firstSense=sample.create(second,"第一义项","首个","text");
            const auto fallback=sample.referenceConcept(dest,second);
            require(sample.parts[fallback].segment==sample.parts[firstSense].segment,"缺主定义未选首义项");
            const auto mainId=sample.create(second,"角度","主定义","text");
            auto used=sample.referenceConcept(dest,second);
            require(sample.parts[used].segment==sample.parts[mainId].segment,"未优先主定义");
            auto saved=sample.encode();bool rejected=false;
            try{sample.referenceConcept(dest,src);}catch(...){rejected=true;}
            require(rejected&&saved==sample.encode(),"无效概念产生了写入");
            qInfo()<<"PASS legacy slice cleanup, concept definition, fallback, empty concept and invalid selection";
        }
        const QString d="position-reading", id="p-position-question",pic="p-position-rotation",vec="p-position-vector";
        for(auto key:w.encode().keys()){
            if(!key.endsWith(".md"))continue;
            QFile input(path+"/"+key); input.open(QIODevice::ReadOnly);
            require(input.readAll()==w.encode()[key],"Markdown 读写不一致 "+key);
        }
        require(w.parts["p-cross"].reference && w.stack(d,vec).size()==2,"引用或堆栈");
        auto initial=w.meta("placements",id);
        w.move(d,id,109,206,true);
        require(w.meta("placements",id)["x"]==initial["x"],"散点位置泄漏");
        w.move(d,id,132,70,false);
        w.join(d,pic,vec,1);
        require(w.stack(d,vec).at(1)==pic,"组内插入");
        v.save(original,w);
        auto reopened=v.load();
        require(reopened.stack(d,vec)==w.stack(d,vec),"拼接重开");
        w.split(d,pic);
        w.update(d,id,w.parts[id].title,"$$\\frac{1}{2}$$\n<!-- chenxi:block literal example -->");
        auto c=w.createDocument("向量",true);
        w.create(c,"内积","含有 [[自注意力]]","text");
        w.index["preserveUnknown"]=Json{{"key",42}};
        v.save(reopened,w);
        auto result=v.load();
        require(result.parts[id].body==w.parts[id].body && result.stack(d,pic).size()==1
            && result.meta("placements",id)["scatterPos"].toObject()["y"]==206
            && result.index["preserveUnknown"].toObject()["key"]==42,"编辑重开");
        require(v.asset("assets/../documents/inbox.md").isEmpty(),"越界路径");
        Vault stale(path); auto old=stale.load();
        w.create(d,"新卡","草稿","text");
        v.save(result,w);
        bool refused=false;
        try{stale.save(old,original);}catch(...){refused=true;}
        require(refused,"未拒绝过期写入");
        v.save(w,result);
        require(v.load().parts.size()==result.parts.size(),"撤销失败");
        auto tmp=result;
        auto doc=tmp.createDocument("空白文档",false);
        tmp.rename(doc,"写作导出");
        auto r=tmp.reference(doc,tmp.parts[id].segment);
        tmp.parts[r].setContext("新场景\n<!-- chenxi:context -->");
        auto card=tmp.create(doc,"图片","![步骤](assets/rotation-steps.svg) [[自注意力#概念]]","image");
        tmp.parts[card].setTags({"神经 网络","测试"});
        tmp.touchConcepts(card);
        v.save(result,tmp);
        auto loaded=v.load();
        require(loaded.parts[r].context()==tmp.parts[r].context() && loaded.parts[card].tags()==QStringList{"神经 网络","测试"},"标签和说明重开");
        QTemporaryDir exported;
        auto md=v.exportNote(loaded,doc,exported.path());
        QFile file(md);
        require(file.open(QIODevice::ReadOnly)&&file.readAll().contains("新场景")&&QFileInfo::exists(QFileInfo(md).path()+"/assets/rotation-steps.svg"),"导出附件");
        bool blocked=false;try{loaded.remove(d,id);}catch(...){blocked=true;}
        require(blocked,"不可移除有引用的源块");
        loaded.removeDocument(doc);
        v.save(tmp,loaded);
        require(!v.load().docs.contains(doc)&&v.load().parts.contains(id),"文档移除");
        v.save(loaded,result);
        durability();
        damage();
        qInfo()<<"PASS tags, reference context, rename, removal, undo, Markdown and asset export";
        qInfo()<<"PASS Markdown, placements, references, join/split, concept, formula, undo, stale save, assets";
    } catch(std::exception &e){ qCritical()<<e.what();return 1; }
}
