#include "vault.h"
#include <QRegularExpression>
#include <QSet>
#include <algorithm>
#include <cmath>

namespace folio {
namespace {
QString fingerprint(const QString &line){
    const auto s=line.trimmed();
    quint32 h=2166136261;
    for(auto c:s)h=(h^c.unicode())*16777619u;
    return QString::number(s.size(),36)+"."+QString::number(h,36);
}
QStringList hashes(const QString &body){
    auto lines=body.split('\n');
    for(auto &s:lines)s=fingerprint(s);
    return lines;
}
}
Json lineAnchor(const QString &body,int line){
    const auto list=hashes(body);
    if(line<0||line>=list.size())return {};
    QJsonArray before,after;
    for(int i=1;i<=3;i++){
        if(line>=i)before<<list[line-i];
        if(line+i<list.size())after<<list[line+i];
    }
    return {{"hash",list[line]},{"line",line},{"length",list.size()},{"before",before},{"after",after}};
}
int resolveLine(const QString &body,const Json &anchor){
    const auto key=anchor["hash"].toString();
    const int line=anchor["line"].toInt(-1),length=anchor["length"].toInt();
    if(key.isEmpty()||line<0||line>=length)return -1;
    const auto list=hashes(body);
    const auto before=anchor["before"].toArray(),after=anchor["after"].toArray();
    if(before.size()>3||after.size()>3)return -1;
    int best=-1,score=-1,context=-1,matches=0;
    for(int i=0;i<list.size();++i){
        int value=0,correct=0;
        for(int j=0;j<before.size();++j)if(list.value(i-j-1)==before[j].toString()){value+=3-j;++correct;}
        for(int j=0;j<after.size();++j)if(list.value(i+j+1)==after[j].toString()){value+=3-j;++correct;}
        if(correct==before.size()+after.size()){context=i;++matches;}
        if(list[i]==key&&(value>score||(score==value&&qAbs(i-line)<qAbs(best-line)))){best=i;score=value;}
    }
    if(best>=0)return best;
    auto boundary=[&](const QJsonArray &side,int dir)->QPair<int,int>{
        for(int i=0;i<side.size();++i){
            auto s=side[i].toString();int first=list.indexOf(s);
            if(first>=0&&first==list.lastIndexOf(s))return {line+dir*(i+1),first};
        }
        if(dir<0&&side.size()==line)return {-1,-1};
        if(dir>0&&side.size()==length-line-1)return {length,int(list.size())};
        return {-2,-2};
    };
    auto left=boundary(before,-1),right=boundary(after,1);
    if(left.first!=-2&&right.first!=-2){
        if(right.second-left.second!=right.first-left.first)return -1;
        int mapped=left.second+line-left.first;
        return mapped>=0&&mapped<list.size()?mapped:-1;
    }
    return matches==1?context:-1;
}
static QString expression(QString line){
    static const QRegularExpression math(R"(^\s*(?:[-*+]\s+|\d+[.)]\s+)?\$\$((?:(?!\$\$).)+)\$\$\s*$)");
    return math.match(line).captured(1).trimmed();
}
int formulaLine(const QString &body,const Json &a){
    static const QRegularExpression image(R"(^\s*(?:[-*+]\s+|\d+[.)]\s+)?!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^()]+))\s*\)\s*$)");
    auto local=[](QString path){return path.trimmed().remove(QRegularExpression(R"(^\.\.?/)"));};
    const auto lines=body.split('\n');
    const int row=resolveLine(body,a["anchor"].toObject());
    const bool math=a["displayMode"]=="latex";
    const auto asset=local(a["cropAsset"].toString());
    if(asset.isEmpty())return -1;
    auto valid=[&](int i){
        if(math){
            auto value=expression(lines[i]);
            return !value.isEmpty()&&(i==row||value==a["candidateLatex"].toString()||fingerprint(lines[i])==a["lineHash"]);
        }
        const auto match=image.match(lines[i]);
        return match.hasMatch()&&local(match.captured(1)+match.captured(2))==asset;
    };
    if(row>=0&&valid(row)&&fingerprint(lines[row])==a["lineHash"])return row;
    int found=-1;
    for(int i=0;i<lines.size();++i)if(valid(i)){
        if(found!=-1)return -1;
        found=i;
    }
    return found;
}
QString lineLabel(const QString &body,int line){
    return body.split('\n').value(line).trimmed().remove(QRegularExpression(R"(^(?:[-*+>]+\s*|#{1,6}\s+|\d+[.)]\s+))")).trimmed();
}
void Library::setSlice(QString doc,QString pid,int line){
    require(docs.value(doc).order.contains(pid)&&parts.value(pid).reference,"请选择一处引用");
    auto p=meta("placements",pid);
    p.remove("slice");p.remove("sliceAnchor");
    if(line>=0){
        auto anchor=lineAnchor(parts.value(owners.value(parts.value(pid).segment)).body,line);
        require(!anchor.isEmpty(),"引用行不存在");
        p["sliceAnchor"]=anchor;
    }
    setMeta("placements",pid,p);
}
void Library::setDerivations(QString pid,const QJsonArray &entries){
    require(parts.contains(pid),"推导所属碎片不存在");
    const auto body=parts.value(owners.value(parts.value(pid).segment)).body;
    QSet<int> seen;
    QJsonArray blocks;
    for(const auto e:entries){
        const auto item=e.toObject();
        auto mode=item["mode"].toString();
        int line=item["line"].toInt(-1);
        auto anchor=lineAnchor(body,line);
        require(!anchor.isEmpty()&&!seen.contains(line),"推导行已改变，请重新定位");
        require(mode=="one-sided"||mode=="two-sided","无效的推导模式");
        seen.insert(line);
        blocks.append(Json{{"anchor",anchor},{"mode",mode}});
    }
    auto p=meta("placements",pid);
    if(blocks.isEmpty())p.remove("derivationBlocks");
    else p["derivationBlocks"]=blocks;
    setMeta("placements",pid,p);
}
void Library::reanchor(QString segment,const QString &previous){
    auto body=parts.value(owners.value(segment)).body;
    for(const auto val:index.value("formulaAttachments").toObject()){
        auto a=val.toObject();
        if(a["cardId"]!=segment)continue;
        const auto row=formulaLine(body,a);
        if(row<0){a.remove("anchor");}
        else{
            const auto anchor=lineAnchor(body,row);
            a["anchor"]=anchor;a["lineHash"]=anchor["hash"];
            if(a["displayMode"]=="latex")a["candidateLatex"]=expression(body.split('\n')[row]);
        }
        setMeta("formulaAttachments",a["id"].toString(),a);
    }
    auto update=[&](Json &value,const QString &k){
        auto anchor=value[k].toObject();if(anchor.isEmpty())return false;
        int line=resolveLine(body,anchor);
        if(line<0&&k!="sliceAnchor"){
            auto old=resolveLine(previous,anchor);
            if(old>=0)line=resolveLine(body,lineAnchor(previous,old));
        }
        if(line<0)return false;
        value[k]=lineAnchor(body,line);return true;
    };
    for(auto it=parts.cbegin();it!=parts.cend();++it){
        if(it->segment!=segment)continue;
        auto p=meta("placements",it.key());
        bool changed=update(p,"sliceAnchor");
        // Once a slice disappears an unrelated insertion must not revive it.
        if(!changed&&p.contains("sliceAnchor")){p.remove("sliceAnchor");changed=true;}
        if(p.contains("slice")){p.remove("slice");changed=true;}
        if(p.contains("derivationBlocks")){
            QJsonArray blocks;
            for(auto v:p.value("derivationBlocks").toArray()){
                auto block=v.toObject();
                if(update(block,"anchor"))blocks.append(block);
            }
            if(blocks.isEmpty())p.remove("derivationBlocks");
            else p["derivationBlocks"]=blocks;
            changed=true;
        }
        if(changed)setMeta("placements",it.key(),p);
    }
    auto links=index.value("links").toArray();
    for(int i=0;i<links.size();i++){
        auto e=links[i].toObject();if(!e.contains("rowRefs"))continue;
        if(e["a"]!=segment&&e["b"]!=segment)continue;
        QJsonArray refs;
        for(auto v:e["rowRefs"].toArray()){
            auto r=v.toObject();
            if(e["b"]==segment&&!update(r,"targetAnchor"))continue;
            if(e["a"]==segment&&!r["sourceWholeCard"].toBool()&&!update(r,"sourceAnchor")){
                r.remove("sourceAnchor");r["sourceWholeCard"]=true;
            }
            refs.append(r);
        }
        if(refs.isEmpty())e.remove("rowRefs");else e["rowRefs"]=refs;
        links[i]=e;
    }
    index["links"]=links;
}
void Library::connectCards(QString doc,QString from,QString to,QString kind,int line,int sourceLine){
    const auto &ids=docs.value(doc).order;
    require(ids.contains(from)&&ids.contains(to),"请在当前文档选择两个碎片");
    auto a=parts.value(from).segment,b=parts.value(to).segment;
    require(a!=b,"同一碎片不能关联自己");
    require(kind=="hierarchy"||kind=="derive"||kind=="parallel","无效关系");
    auto edges=index.value("links").toArray();
    Json edge{{"id",uid("e-")},{"documentId",doc},{"a",a},{"b",b},{"kind",kind}};
    int replace=-1;
    for(int i=0;i<edges.size();i++){
        auto other=edges[i].toObject();
        if(other["documentId"]==doc&&other["a"]==a&&other["b"]==b){
            edge=other;edge["kind"]=kind;replace=i;break;
        }
    }
    if(line>=0){
        auto target=lineAnchor(parts.value(owners.value(b)).body,line);
        require(!target.isEmpty(),"目标行不存在");
        Json row{{"id",uid("row-")},{"targetAnchor",target}};
        if(sourceLine<0)row["sourceWholeCard"]=true;
        else{
            auto anchor=lineAnchor(parts.value(owners.value(a)).body,sourceLine);
            require(!anchor.isEmpty(),"来源行不存在");row["sourceAnchor"]=anchor;
        }
        auto rows=edge["rowRefs"].toArray();
        for(auto old:rows)require(old.toObject()["targetAnchor"]!=row["targetAnchor"]||old.toObject()["sourceAnchor"]!=row["sourceAnchor"],"此行已关联");
        rows<<row;edge["rowRefs"]=rows;
    }
    if(replace>=0)edges[replace]=edge;else edges<<edge;
    index["links"]=edges;
}
void Library::disconnectCards(QString doc,QString a,QString b){
    QJsonArray remain;bool removed=false;
    QSet<QString> here;
    const auto ids=docs.value(doc).order;
    for(auto id:ids)here.insert(parts.value(id).segment);
    require(here.contains(a)&&here.contains(b),"关联不在当前文档");
    const auto entries=index.value("links").toArray();
    bool specific=false;
    for(auto val:entries){
        auto e=val.toObject();
        if(e["a"]==a&&e["b"]==b&&e["documentId"]==doc)specific=true;
    }
    for(auto val:entries){
        auto e=val.toObject();
        if(e["a"]==a&&e["b"]==b&&(specific?e["documentId"]==doc:!e.contains("documentId")))removed=true;
        else remain<<val;
    }
    require(removed,"关联不存在");index["links"]=remain;
}
void Library::reviseLink(QString doc,QString a,QString b,QString kind,QString label,QString rowId){
    QSet<QString> here;
    for(const auto &id:docs.value(doc).order)here.insert(parts.value(id).segment);
    require(here.contains(a)&&here.contains(b),"关联不在当前文档");
    auto edges=index.value("links").toArray();
    int match=-1;
    for(int i=0;i<edges.size();i++){
        auto e=edges[i].toObject();
        if(e["a"]!=a||e["b"]!=b)continue;
        if(e["documentId"]==doc){match=i;break;}
        if(!e.contains("documentId"))match=i;
    }
    require(match>=0,"关联不存在");
    auto edge=edges[match].toObject();
    if(rowId.isEmpty()){
        require(kind=="derive"||kind=="hierarchy"||kind=="parallel","无效关系");
        edge["kind"]=kind;
        if(label.trimmed().isEmpty())edge.remove("label");else edge["label"]=label.trimmed();
    }else{
        auto refs=edge["rowRefs"].toArray();bool found=false;
        for(int i=0;i<refs.size();++i)if(refs[i].toObject()["id"]==rowId){refs.removeAt(i);found=true;break;}
        require(found,"行关联已变化，请重新打开");
        if(refs.isEmpty())edge.remove("rowRefs");else edge["rowRefs"]=refs;
    }
    edges[match]=edge;index["links"]=edges;
}
void Library::setFrame(QString doc,QString frame,QString title,QStringList members,QString command,double x,double y,QString color){
    auto d=meta("documents",doc);
    require(docs.contains(doc),"文档不存在");
    auto frames=d["frames"].toArray();
    if(command=="create"){
        require(!title.trimmed().isEmpty(),"请输入分类区名称");
        frame=uid("frame-");
        frames<<Json{{"id",frame},{"title",title.trimmed()},{"memberIds",QJsonArray{}},
            {"minSize",Json{{"width",400},{"height",260}}},{"anchor",Json{{"x",qMax(0.,x)},{"y",qMax(0.,y)}}}};
    }
    int current=-1;
    for(int i=0;i<frames.size();++i)if(frames[i].toObject()["id"]==frame)current=i;
    require(current>=0||command=="release","分类区不存在");
    if(!color.isEmpty()&&(command=="create"||command=="rename")){
        require(QStringList{"mint","sand","lavender","blue","rose","peach"}.contains(color),"分类区颜色无效");
        auto f=frames[current].toObject();f["color"]=color;frames[current]=f;
    }
    if(command=="create"||command=="assign"||command=="release"){
        QStringList whole;
        for(auto id:members)whole<<stack(doc,id);
        whole.removeDuplicates();
        for(int i=0;i<frames.size();i++){
            auto f=frames[i].toObject();
            QJsonArray keep;
            for(auto id:f["memberIds"].toArray())if(!whole.contains(id.toString()))keep<<id;
            if(i==current&&command!="release")for(auto id:whole)keep<<id;
            f["memberIds"]=keep;frames[i]=f;
        }
    }else if(command=="remove")frames.removeAt(current);
    else{
        auto f=frames[current].toObject();
        if(command=="collapse")f["collapsed"]=!f["collapsed"].toBool();
        else if(command=="rename"){require(!title.trimmed().isEmpty(),"名称不能为空");f["title"]=title.trimmed();}
        else if(command=="move"){
            require(qIsFinite(x)&&qIsFinite(y),"无效位移");
            auto anchor=f["anchor"].toObject();
            auto ids=f["memberIds"].toArray();
            double minX=ids.isEmpty()?anchor["x"].toDouble():1e9,minY=ids.isEmpty()?anchor["y"].toDouble():1e9;
            for(auto key:ids){
                require(docs.value(doc).order.contains(key.toString()),"分类区包含无效的位置");
                auto pos=meta("placements",key.toString());
                if(pos.contains("scatterPos"))pos=pos["scatterPos"].toObject();
                minX=qMin(minX,pos["x"].toDouble());minY=qMin(minY,pos["y"].toDouble());
            }
            x=qMax(0.-minX,x);y=qMax(0.-minY,y);
            f["anchor"]=Json{{"x",qMax(0.,anchor["x"].toDouble()+x)},{"y",qMax(0.,anchor["y"].toDouble()+y)}};
            for(auto key:ids){
                auto id=key.toString();
                auto p=meta("placements",id);
                auto pos=p.contains("scatterPos")?p["scatterPos"].toObject():p;
                p["scatterPos"]=Json{{"x",pos["x"].toDouble()+x},{"y",pos["y"].toDouble()+y}};
                setMeta("placements",id,p);
            }
        }else require(false,"未知分类区操作");
        frames[current]=f;
    }
    d["frames"]=frames;d["updatedAt"]=now();setMeta("documents",doc,d);
}
namespace {
// Collapse magnetic groups into a node. Keep each connected component together,
// place predecessors first and use the document order as a stable cycle break.
struct Graph {
    QMap<QString,QStringList> groups;
    QMap<QString,QSet<QString>> near,parents;
    QStringList heads,ordered;
    QSet<QString> supplemental;
    QMap<QString,int> layer;
    Graph(const Library &w,QString doc){
        QMap<QString,QString> bySegment,byGroup;
        const auto ids=w.docs.value(doc).order;
        for(const auto &id:ids){
            auto g=w.meta("placements",id)["groupId"].toString();
            if(g.isEmpty())g="single/"+id;
            if(!byGroup.contains(g)){byGroup[g]=id;heads<<id;}
            auto head=byGroup[g];groups[head]<<id;
            auto sid=w.parts.value(id).segment;
            if(!bySegment.contains(sid)||!w.parts.value(id).reference)bySegment[sid]=head;
        }
        for(auto v:w.index.value("links").toArray()){
            auto e=v.toObject();if(e["documentId"].toString(doc)!=doc)continue;
            auto a=bySegment.value(e["a"].toString()),b=bySegment.value(e["b"].toString());
            if(a.isEmpty()||b.isEmpty()||a==b)continue;
            near[a].insert(b);near[b].insert(a);
            if(e["kind"]=="derive"||e["kind"]=="hierarchy")parents[b].insert(a);
        }
        auto orderByPosition=[&w](const QString &a,const QString &b){
            auto p=w.meta("placements",a),q=w.meta("placements",b);
            auto py=p["y"].toDouble(),qy=q["y"].toDouble();
            return py==qy?p["x"].toDouble()<q["x"].toDouble():py<qy;
        };
        std::stable_sort(heads.begin(),heads.end(),orderByPosition);
        QSet<QString> used;
        QStringList singles;
        for(const auto &root:heads){
            if(used.contains(root))continue;
            if(near.value(root).isEmpty()&&groups[root].size()==1){singles<<root;continue;}
            QStringList queue{root};used.insert(root);
            for(int i=0;i<queue.size();++i)for(const auto &id:near.value(queue[i]))
                if(!used.contains(id)){queue<<id;used.insert(id);}
            std::stable_sort(queue.begin(),queue.end(),orderByPosition);
            QSet<QString> rest(queue.begin(),queue.end());
            while(!queue.isEmpty()){
                int k=0;
                for(int i=0;i<queue.size();i++)if(!parents.value(queue[i]).intersects(rest)){k=i;break;}
                auto id=queue.takeAt(k);rest.remove(id);
                for(auto parent:parents.value(id))if(layer.contains(parent))layer[id]=qMax(layer.value(id),layer.value(parent)+1);
                if(!layer.contains(id))layer[id]=0;
                ordered<<id;
            }
        }
        if(!ordered.isEmpty())for(auto id:singles)supplemental.insert(id);
        ordered<<singles;
    }
};
}
QStringList Library::readingOrder(QString doc,QSet<QString>* extras) const{
    Graph graph(*this,doc);
    QStringList list;
    if(extras)*extras=graph.supplemental;
    for(auto id:graph.ordered)list<<graph.groups.value(id);
    return list;
}
void Library::layout(QString doc,bool scatter,double width,Json heights){
    Graph g(*this,doc);
    QMap<int,QStringList> levels;
    int last=0;
    for(auto id:g.ordered){
        if(!scatter&&meta("placements",id)["knowledgeStaged"].toBool())continue;
        int row=scatter?0:g.layer.value(id);
        if(g.supplemental.contains(id)&&!scatter)row=last+1;
        else last=qMax(last,row);
        levels[row]<<id;
    }
    double y=72;
    for(auto ids:levels){
        double x=44,h=0;
        for(auto id:ids){
            if(x>44&&x+350>qMax(780.,width)){x=44;y+=h+68;h=0;}
            move(doc,id,x,y,scatter);
            x+=396;h=qMax(h,heights[id].toDouble(195));
        }
        y+=h+96;
    }
}
}
