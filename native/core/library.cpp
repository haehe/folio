#include "vault.h"
#include <QJsonDocument>
#include <QRegularExpression>

namespace folio {
using Rx = QRegularExpression;
static const QString idx=".chenxi/index.json";
static const Rx anchor(R"((?m)^<!-- chenxi:(block|reference) ([\w.-]+) ([\w.-]+) -->[ \t]*$)");
// Shared immutable matchers for parsing and validating every block.
static const Rx documentHeading("(?m)^#\\s+(.+)$");
static const Rx referenceTarget(R"(^\(\(([\w.-]+)\)\)(?:\n|$))");
static const Rx blockHeading("^##[ \t]");
static const Rx metadataStart("\n\n<!-- chenxi:(tags|source|context) -->\n");
static const Rx headingPrefix("^##[ \t]+");
static const Rx pageAnchor("#page=(\\d+)$");
static const Rx assetPrefix(R"(^(?:\.\./|\./)assets/)");
static const Rx escapedMarker(R"((?m)^\\(?=\\*<!-- chenxi:))");
static const Rx assetLink(R"((\]\(<?)(?:\.\./|\./)assets/)");
static const Rx inlineCode(R"(\x60\x60\x60[\s\S]*?\x60\x60\x60|\x60[^\x60\n]*\x60)");
static QString stableId(const QString &s){
    quint32 h=2166136261;
    for(auto c:s)h=(h^c.unicode())*16777619u;
    return QString::number(h,36);
}
// Keep original files untouched until an imported note is actually edited.
// Stable identifiers agree with v0.7.0 for unmarked headings.
static QString normalizeNote(QString input,const QString &doc,bool managed,bool importing=false){
    auto rows=input.split('\n');
    // Match sectionsOf in 0.7.0. Only a real first marker turns off
    // fence scanning. A literal marker in a code example is just text.
    static const Rx fence(R"(^ {0,3}(\x60{3,}|~{3,}))");
    static const Rx damaged(R"(^<!-- chenxi:(block|reference)\b)");
    QString marker;
    QSet<int> fenced;
    bool managedBlocks=false;
    for(int i=0;i<rows.size();++i){
        auto &line=rows[i];
        if(marker.isEmpty()){
            if(line.contains(anchor)){managedBlocks=true;break;}
            require(!line.contains(damaged),"存在损坏的块标记 "+doc);
        }else{
            fenced.insert(i);
            if(line.startsWith("<!-- chenxi:"))line.prepend('\\');
        }
        auto delim=fence.match(line).captured(1);
        if(delim.isEmpty())continue;
        if(marker.isEmpty())marker=delim;
        else if(delim.startsWith(marker)&&line.trimmed()==delim)marker.clear();
    }
    require(!importing||!managedBlocks,"这是带标记的库文件，请从完整库创建副本以保留引用");
    if(managedBlocks)return rows.join("\n");
    const Rx h2("^##[ \t]+(.*)$"),h1("^#[ \t]+(.+)$");
    QString title=doc;
    bool found=false;
    QStringList intro,content;
    int index=0;
    for(int i=0;i<rows.size();++i){
        const auto &row=rows[i];
        if(!fenced.contains(i)&&row.contains(h2)){
            auto id=stableId(doc+"\n"+QString::number(index++)+"\n"+row);
            content<<"<!-- chenxi:block s-"+id+" p-"+id+" -->"<<"## "+h2.match(row).captured(1);
        }else if(!index&&!found&&!fenced.contains(i)&&row.contains(h1)){
            title=h1.match(row).captured(1).trimmed();found=true;
        }else (index?content:intro)<<row;
    }
    if(!index&&found&&managed)return rows.join('\n');
    auto body=intro.join("\n");
    if(body.startsWith('\n'))body.remove(0,1);
    if(body.endsWith('\n'))body.chop(1);
    if(!index&&!body.trimmed().isEmpty()){
        const auto id=stableId(doc);
        content<<"<!-- chenxi:block s-"+id+" p-"+id+" -->"<<"## "+title<<""<<body;
        body.clear();
    }
    return "# "+title+(body.isEmpty()?"":"\n\n"+body)+(content.isEmpty()?"":"\n\n"+content.join("\n"));
}
static QStringList allIds(const QString &input) {
    QStringList ids;
    auto matches=anchor.globalMatch(input);
    while(matches.hasNext()) ids<<matches.next().captured(3);
    return ids;
}
Library Library::decode(const Files &files) {
    Library lib;
    lib.index=QJsonDocument::fromJson(files.value(idx)).object();
    require(lib.index["version"].toInt()==1,"不支持的索引版本");
    for(QString key:{"placements","segments","documents"}) require(lib.index[key].isObject(),"无效索引 "+key);
    for(QString key:{"history","links","order"}) require(lib.index[key].isArray(),"无效索引 "+key);
    for(QString key:{"schedules","flashcards","flashcardDecks","formulaAttachments"})
        require(!lib.index.contains(key)||lib.index.value(key).isNull()||lib.index.value(key).isObject(),"无效索引 "+key);
    for(auto it=files.begin();it!=files.end();++it){
        if(it.key()==idx) continue;
        require(it.value().isValidUtf8()&&!it.value().contains('\0'),"无效的正文编码 "+it.key());
        const auto docId=QFileInfo(it.key()).completeBaseName();
        require(docId!="__proto__"&&docId!="constructor"&&docId!="prototype","文档 ID 不可用");
        require(!lib.docs.contains(docId),"文档 ID 重复");
        auto input=QString::fromUtf8(it.value()).replace("\r\n","\n").replace('\r','\n');
        if(input.endsWith('\n'))input.chop(1);
        input=normalizeNote(input,docId,lib.index.value("documents").toObject().contains(docId));
        auto &doc=lib.docs[docId];
        doc.key=it.key();
        auto matches=anchor.globalMatch(input);
        qsizetype start=0;
        QString last;
        auto consume=[&](qsizetype stop) {
            auto chunk=input.mid(start,stop-start);
            if(last.isEmpty()){
                doc.header=chunk;
                doc.title=documentHeading.match(chunk).captured(1).trimmed();
                require(!doc.title.isEmpty(),"文档缺少标题 "+it.key());
                return;
            }
            auto &p=lib.parts[last];
            p.raw=chunk;
            auto content=chunk.mid(chunk.indexOf('\n')+1);
            if(p.reference){
                auto target=referenceTarget.match(content).captured(1);
                require(!target.isEmpty()&&p.segment==target,"引用标记与引用目标不一致 "+last);
                return;
            }
            require(!lib.owners.contains(p.segment) && content.contains(blockHeading),"原始块重复或缺少标题 "+p.segment);
            lib.owners[p.segment]=last;
            auto cut=content.indexOf(metadataStart);
            if(cut>=0){ p.tail=content.mid(cut); content.truncate(cut); }
            p.title=content.section('\n',0,0).remove(headingPrefix);
            auto source=p.tail.section("\n\n<!-- chenxi:source -->\n",1,1).section("\n\n<!-- chenxi:context -->\n",0,0);
            static const Rx link(R"(\]\(<([^>]+)>\))");
            auto path=link.match(source).captured(1);
            if(!path.isEmpty()){
                auto page=pageAnchor.match(path);
                if(page.hasMatch())path.truncate(page.capturedStart());
                path.replace(assetPrefix,"assets/");
                auto meta=lib.meta("segments",p.segment);
                auto src=meta["source"].toObject();
                const auto type=src["type"].toString(path.endsWith(".pdf",Qt::CaseInsensitive)?"pdf":"text");
                if(src["path"]!=path)src={};
                src["path"]=path;src["type"]=type;
                if(page.hasMatch())src["page"]=page.captured(1).toInt();
                meta["source"]=src;lib.setMeta("segments",p.segment,meta);
            }
            p.body=content.section('\n',1);
            if(p.body.startsWith('\n'))p.body.remove(0,1);
            p.body.replace(escapedMarker,"");
            p.body.replace(assetLink,"\\1assets/");
        };
        while(matches.hasNext()){
            const auto m=matches.next();
            auto end=m.capturedStart();
            if(end>=2 && input.mid(end-2,2)=="\n\n") end-=2;
            else if(end>0) --end;
            consume(end);
            static const QStringList reserved{"__proto__","constructor","prototype"};
            require(!reserved.contains(m.captured(2))&&!reserved.contains(m.captured(3)),"Markdown 块标识不可用");
            last=m.captured(3);
            require(!lib.parts.contains(last),"位置 ID 重复 "+last);
            auto &p=lib.parts[last];
            p.id=last; p.segment=m.captured(2); p.reference=m.captured(1)=="reference";
            if(!lib.index.value("placements").toObject().contains(last)){
                int n=doc.order.size();
                lib.setMeta("placements",last,{{"x",35+n%3*328},{"y",55+n/3*288}});
            }
            start=m.capturedStart();
            doc.order<<last;
        }
        consume(input.size());
    }
    for(const auto &p:lib.parts){
        require(lib.owners.contains(p.segment),"原始块缺失 "+p.segment);
        auto pos=lib.meta("placements",p.id);
        if(!pos.contains("sliceAnchor")&&!pos["slice"].toString().trimmed().isEmpty()){
            const auto body=lib.parts.value(lib.owners.value(p.segment)).body;
            const auto lines=body.split('\n');
            for(int i=0;i<lines.size();++i){
                auto label=pos["slice"].toString().trimmed();
                if(label!=lines[i].trimmed()&&label!=lineLabel(body,i)&&
                    label!=QString(lines[i]).remove(Rx(R"(^\s*[-#>]+\s*)")).trimmed())continue;
                pos["sliceAnchor"]=lineAnchor(body,i);
                pos.remove("slice");
                lib.setMeta("placements",p.id,pos);break;
            }
        }
    }
    for(auto v:lib.index.value("order").toArray())
        if(lib.docs.contains(v.toString())&&!lib.order.contains(v.toString()))lib.order<<v.toString();
    for(auto id:lib.docs.keys())if(!lib.order.contains(id))lib.order<<id;
    require(!lib.order.isEmpty(),"库中没有文档");
    return lib;
}
QString Library::importText(QString title,QString markdown){
    require(!markdown.trimmed().isEmpty(),"空文件无法导入");
    markdown.replace("\r\n","\n");markdown.replace('\r','\n');
    normalizeNote(markdown,"import",false,true);
    auto id=uid("doc-");
    QString key="documents/"+id+".md";
    Library base;
    base.index={{"version",1},{"documents",Json{}},{"placements",Json{}},{"segments",Json{}},{"links",QJsonArray{}},{"history",QJsonArray{}},{"order",QJsonArray{}}};
    auto files=base.encode();
    if(!markdown.contains(Rx("(?m)^#[ \t]+")))markdown.prepend("# "+title+"\n\n");
    files[key]=markdown.toUtf8();
    const auto note=Library::decode(files);
    docs[id]=note.docs.value(id);
    order<<id;index["order"]=QJsonArray::fromStringList(order);
    setMeta("documents",id,{{"createdAt",now()},{"updatedAt",now()}});
    const auto ids=docs[id].order;
    for(auto pid:ids){
        auto p=note.parts.value(pid);
        require(!parts.contains(pid)&&!owners.contains(p.segment),"导入块 ID 已存在");
        parts[pid]=p;owners[p.segment]=pid;
        setMeta("placements",pid,note.meta("placements",pid));
        setMeta("segments",p.segment,{{"kind","text"},{"color","mint"},{"createdAt",now()},{"updatedAt",now()}});
        record(id,pid,"create");touchConcepts(pid);
    }
    return id;
}
Files Library::encode() const {
    Files files{{idx,QJsonDocument(index).toJson()}};
    for(const auto &d:docs){
        QStringList chunks{d.header};
        for(const auto &id:d.order)chunks<<parts[id].raw;
        auto text=chunks.join("\n\n")+"\n";
        require(allIds(text)==d.order,"块标记校验失败");
        files[d.key]=text.toUtf8();
    }
    return files;
}
Json Library::meta(QString category,QString id) const { return index[category].toObject()[id].toObject(); }
void Library::setMeta(QString category,QString id,Json value){
    auto obj=index[category].toObject();
    obj[id]=value;
    index[category]=obj;
}
void Part::edit(QString name,QString text){
    require(!reference && !name.trimmed().isEmpty()&&!name.contains(Rx("[\r\n]")),"请填写单行标题");
    require(!text.contains(QChar::Null)&&text.isValidUtf16()&&name.isValidUtf16(),"正文或标题含无效字符");
    text.replace("\r\n","\n");text.replace('\r','\n');
    title=name.trimmed(); body=text;
    text.replace(Rx(R"((?m)^(?=\\*<!-- chenxi:))"),"\\");
    text.replace(Rx(R"((\]\(<?)(?:\./)?assets/)"),"\\1../assets/");
    raw="<!-- chenxi:block "+segment+" "+id+" -->\n## "+title+(text.isEmpty()?"":"\n\n"+text)+tail;
}
QStringList Part::tags() const {
    QStringList result;
    auto section=tail.section("<!-- chenxi:tags -->\n",1,1).section("\n\n<!-- chenxi:",0,0);
    static const Rx pattern(R"(#\[\[([^\]]+)\]\]|#([^\s#]+))");
    auto it=pattern.globalMatch(section);
    while(it.hasNext()){
        auto match=it.next();
        result<<match.captured(1)+match.captured(2);
    }
    return result;
}
QStringList Part::names() const {
    QStringList result=tags();
    auto text=title+"\n"+body;
    text.remove(inlineCode);
    static const Rx pattern(R"(\[\[([^\[\]\n|#]+)(?:[#|][^\]\n]*)?\]\]|(?:^|[\s（(，,])#([\p{L}\p{N}_/-]+))");
    auto it=pattern.globalMatch(text);
    while(it.hasNext()){
        auto m=it.next();auto name=(m.captured(1)+m.captured(2)).trimmed();
        if(!name.isEmpty())result<<name;
    }
    result.removeDuplicates();
    return result;
}
QString Library::ensureSheet(QString name,QString sheet){
    name=name.trimmed();sheet=sheet.trimmed();
    QString doc;
    for(auto it=docs.cbegin();it!=docs.cend();++it)
        if(it->conceptPage()&&!it->title.compare(name,Qt::CaseInsensitive)){doc=it.key();break;}
    if(doc.isEmpty())doc=createDocument(name,true);
    if(sheet.isEmpty())sheet=docs[doc].title;
    for(const auto &pid:docs.value(doc).order){
        auto p=parts.value(pid);
        if(!p.reference&&!p.title.compare(sheet,Qt::CaseInsensitive))return doc;
    }
    create(doc,sheet,{},"text");
    return doc;
}
void Library::touchConcepts(QString pid){
    for(const auto &name:parts.value(pid).names()){
        bool found=false;
        for(const auto &d:std::as_const(docs))
            if(d.conceptPage() && !d.title.compare(name,Qt::CaseInsensitive)){found=true;break;}
        if(!found){
            for(const auto &p:std::as_const(parts))
                if(!p.reference && !p.title.compare(name,Qt::CaseInsensitive)){found=true;break;}
            if(!found)createDocument(name,true);
        }
    }
    QString text=parts.value(pid).title+"\n"+parts.value(pid).body;
    text.remove(inlineCode);
    static const Rx link(R"(\[\[([^\[\]\n|#]+)#([^\[\]\n|#]+)(?:\|[^\[\]\n]+)?\]\])");
    auto it=link.globalMatch(text);
    while(it.hasNext()){
        auto m=it.next();
        if(!m.captured(1).trimmed().isEmpty()&&!m.captured(2).trimmed().isEmpty())
            ensureSheet(m.captured(1),m.captured(2));
    }
}
void Part::setTags(const QStringList &values){
    require(!reference,"请编辑来源的标签");
    if(tags()==values)return;
    QStringList formatted;
    for(auto name:values){
        name=name.trimmed();
        if(name.isEmpty())continue;
        require(!name.contains(Rx(R"([#\[\]\r\n])")),"标签不能含 # 或方括号");
        formatted<< (name.contains(Rx("\\s"))?"#[["+name+"]]":"#"+name);
    }
    formatted.removeDuplicates();
    if(tail.startsWith("\n\n<!-- chenxi:tags -->\n")){
        auto next=tail.indexOf("\n\n<!-- chenxi:",3);
        tail=next<0?QString():tail.mid(next);
    }
    if(!formatted.isEmpty())tail.prepend("\n\n<!-- chenxi:tags -->\n"+formatted.join(" "));
    edit(title,body);
}
QString Part::context() const {
    auto note=raw.section("\n\n<!-- chenxi:context -->\n",1);
    if(reference){
        auto inlineNote=raw.section("\n\n<!-- chenxi:context -->\n",0,0).section('\n',2).trimmed();
        if(!inlineNote.isEmpty())note=note.isEmpty()?inlineNote:inlineNote+"\n\n"+note;
    }
    note.replace(escapedMarker,"");
    return note.replace(assetLink,"\\1assets/");
}
void Part::setContext(QString text){
    require(reference,"请在引用上添加说明");
    require(!text.contains(QChar::Null)&&text.isValidUtf16(),"引用说明含无效字符");
    text.replace("\r\n","\n");text.replace('\r','\n');
    text.replace(Rx(R"((?m)^(?=\\*<!-- chenxi:))"),"\\");
    text.replace(Rx(R"((\]\(<?)(?:\./)?assets/)"),"\\1../assets/");
    raw=raw.section('\n',0,1);
    if(!text.isEmpty())raw+="\n\n<!-- chenxi:context -->\n"+text;
}
QString Library::documentOf(QString pid) const {
    for(auto it=docs.cbegin();it!=docs.cend();++it)if(it->order.contains(pid))return it.key();
    return {};
}
void Library::link(QString from, QString to){
    const auto a=parts.value(from).segment,b=parts.value(to).segment;
    if(a==b || a.isEmpty() || b.isEmpty())return;
    auto links=index.value("links").toArray();
    for(auto value:links){
        const auto edge=value.toObject();
        if((edge["a"]==a&&edge["b"]==b)||(edge["a"]==b&&edge["b"]==a))return;
    }
    links.append(Json{{"a",a},{"b",b}});
    index["links"]=links;
}
QStringList Library::stack(QString doc,QString id) const {
    require(docs[doc].order.contains(id),"位置不存在");
    auto group=meta("placements",id)["groupId"].toString();
    if(group.isEmpty())return {id};
    QStringList list;
    for(const auto &key:docs[doc].order) if(meta("placements",key)["groupId"]==group)list<<key;
    return list;
}
void Library::record(QString doc,QString id,QString action,QString target) {
    auto docMeta=meta("documents",doc);
    docMeta["updatedAt"]=now();
    setMeta("documents",doc,docMeta);
    Json event{{"id",uid("h-")},{"at",now()},{"documentId",doc},{"action",action},
               {"segmentId",parts[id].segment},{"order",QJsonArray::fromStringList(docs[doc].order)}};
    if(!target.isEmpty()) event["targetId"]=parts[target].segment;
    auto history=index.value("history").toArray();
    history.append(event); index["history"]=history;
}
void Library::join(QString doc,QString moving,QString target,int slot){
    auto src=stack(doc,moving), dst=stack(doc,target);
    require(!src.contains(target)&&slot>=0&&slot<=dst.size(),"无效拼接");
    auto &ids=docs[doc].order;
    auto group=meta("placements",target)["groupId"].toString(uid("g-"));
    auto base=meta("placements",dst.first());
    if(slot>0)link(dst[slot-1],src.first());
    if(slot<dst.size())link(src.last(),dst[slot]);
    for(const auto &id:src)ids.removeOne(id);
    auto offset=ids.indexOf(dst.first());
    for(const auto &id:dst)ids.removeOne(id);
    for(const auto &id:src)dst.insert(slot++,id);
    for(const auto &id:dst){
        ids.insert(offset++,id);
        auto p=meta("placements",id);
        if(!p.contains("origin")) p["origin"]=Json{{"x",p["x"]},{"y",p["y"]}};
        p["groupId"]=group;
        p["x"]=base["x"]; p["y"]=base["y"];
        setMeta("placements",id,p);
    }
    record(doc,moving,"magnetize",target);
}
void Library::split(QString doc,QString id){
    auto members=stack(doc,id);
    require(members.size()>1,"没有接缝");
    for(const auto &key:members){
        if(key!=id && members.size()>2)continue;
        auto p=meta("placements",key);
        auto origin=p.take("origin").toObject();
        p.remove("groupId");
        if(origin.contains("x")){ p["x"]=origin["x"]; p["y"]=origin["y"]; }
        setMeta("placements",key,p);
    }
    if(meta("documents",doc)["pdfStreamSession"].toObject()["lastSnappedPlacementId"]==id){
        auto d=meta("documents",doc),s=d["pdfStreamSession"].toObject();
        s["lastSnappedPlacementId"]=QJsonValue::Null;d["pdfStreamSession"]=s;setMeta("documents",doc,d);
    }
    record(doc,id,"detach");
}
void Library::move(QString doc,QString id,double x,double y,bool scatter){
    require(qIsFinite(x)&&qIsFinite(y),"无效位置");
    for(const auto &key:stack(doc,id)){
        auto p=meta("placements",key);
        if(scatter)p["scatterPos"]=Json{{"x",x},{"y",y}};
        else {p["x"]=x;p["y"]=y;}
        setMeta("placements",key,p);
    }
}

void Library::formula(QString pid,QString asset,Json source){
    auto id=uid("fa-");
    auto p=parts.value(pid);
    int row=formulaLine(p.body,{{"cropAsset",asset}});
    require(!p.reference&&row>=0,"无法定位唯一的公式原图");
    auto line=lineAnchor(p.body,row);
    setMeta("formulaAttachments",id,{{"id",id},{"cardId",p.segment},{"anchor",line},{"lineHash",line["hash"]},
        {"cropAsset",asset},{"source",source},{"ocrStatus","pending"},{"displayMode","image"},{"updatedAt",now()}});
}
void Library::changeFormula(QString doc,QString pid,QString attachment,QString latex){
    auto a=meta("formulaAttachments",attachment);
    const auto p=parts.value(pid);
    int row=formulaLine(p.body,a);
    require(!p.reference&&a["cardId"]==p.segment&&row>=0,"公式原行已变化，已保留原文");
    require(!latex.contains('\r')&&!latex.contains('\n')&&!latex.contains("$"),"请填写单行公式，无需 $$");
    QString body;
    if(latex.isEmpty()){
        body="![]("+a["cropAsset"].toString()+")";
        a["displayMode"]="image";
    }else{
        body="$$"+latex+"$$";
        a["candidateLatex"]=latex;
        a["ocrStatus"]="confirmed";
        a["displayMode"]="latex";
    }
    auto lines=p.body.split('\n');
    auto prefix=Rx(R"(^\s*(?:[-*+]\s+|\d+[.)]\s+)?)").match(lines[row]).captured();
    lines[row]=prefix+body;body=lines.join("\n");
    update(doc,pid,p.title,body);
    auto line=lineAnchor(body,row);
    a["anchor"]=line;a["lineHash"]=line["hash"];a["updatedAt"]=now();
    setMeta("formulaAttachments",attachment,a);
}
void Library::stream(QString doc,bool enabled){
    auto d=meta("documents",doc);
    auto session=d["pdfStreamSession"].toObject();
    if(!enabled||!session.contains("lastSnappedPlacementId"))session["lastSnappedPlacementId"]=QJsonValue::Null;
    session["enabled"]=enabled;
    d["pdfStreamSession"]=session;
    setMeta("documents",doc,d);
}
void Library::appendClip(QString doc,QString pid){
    auto session=meta("documents",doc)["pdfStreamSession"].toObject();
    if(!session["enabled"].toBool())return;
    auto last=session["lastSnappedPlacementId"].toString();
    if(last!=pid && docs[doc].order.contains(last))
        join(doc,pid,last,stack(doc,last).indexOf(last)+1);
    auto d=meta("documents",doc);
    session["lastSnappedPlacementId"]=pid;
    d["pdfStreamSession"]=session;
    setMeta("documents",doc,d);
}
QString Library::createDocument(QString title,bool isConcept){
    title=title.trimmed();
    require(!title.isEmpty()&&!title.contains(Rx("[\r\n]")),"请输入名称");
    if(isConcept)require(!title.contains(Rx(R"([\[\]#|])")),"概念名称不能包含方括号、# 或 |");
    if(isConcept)for(const auto &d:docs) require(!d.conceptPage()||d.title.compare(title,Qt::CaseInsensitive)!=0,"概念已存在");
    auto id=uid(isConcept?"concept-":"doc-");
    docs[id]={(isConcept?"concepts/":"documents/")+id+".md",title,"# "+title,{}};
    order<<id;
    index["order"]=QJsonArray::fromStringList(order);
    setMeta("documents",id,{{"createdAt",now()},{"updatedAt",now()}});
    return id;
}
// Rewrite only link targets. An alias, a prose mention or a code example
// must not become a different piece of source text after a rename.
static void retarget(Library &lib,const Document &doc,QString old,QString title,bool whole){
    const auto root=Rx::escape(doc.title);
    const auto prefix="[["+ (whole?title:doc.title);
    const Rx wiki("\\[\\["+root+"(?=\\]\\]|[#|])",Rx::CaseInsensitiveOption);
    const Rx exact("\\[\\["+root+"#"+Rx::escape(old)+"(?=\\]\\]|\\|)",Rx::CaseInsensitiveOption);
    auto renameLinks=[&](QString s){
        auto rows=s.split('\n');bool fenced=false;
        for(auto &row:rows){
            if(row.trimmed().startsWith("\x60\x60\x60")||row.trimmed().startsWith("~~~")){fenced=!fenced;continue;}
            if(fenced)continue;
            auto spans=row.split(QChar(96));
            for(int i=0;i<spans.size();i+=2){
                spans[i].replace(exact,prefix+"#"+title);
                if(whole)spans[i].replace(wiki,prefix);
            }
            row=spans.join(QChar(96));
        }
        return rows.join("\n");
    };
    for(auto id:lib.parts.keys()){
        auto &p=lib.parts[id];
        if(p.reference){
            auto next=renameLinks(p.context());
            if(p.context()!=next)p.setContext(next);
            continue;
        }
        auto tags=p.tags();
        if(whole)for(auto &t:tags)if(!t.compare(old,Qt::CaseInsensitive))t=title;
        auto name=renameLinks(p.title),body=renameLinks(p.body);
        if(doc.order.contains(id)&&!name.compare(old,Qt::CaseInsensitive))name=title;
        if(name!=p.title||body!=p.body||tags!=p.tags()){
            const auto previous=p.body;
            p.edit(name,body);p.setTags(tags);lib.reanchor(p.segment,previous);
            auto s=lib.meta("segments",p.segment);s["updatedAt"]=now();lib.setMeta("segments",p.segment,s);
        }
    }
}
void Library::update(QString doc,QString id,QString title,QString body) {
    require(docs[doc].order.contains(id) && !parts[id].reference,"请在来源文档编辑引用");
    const auto previous=parts.value(id).body;
    if(docs[doc].conceptPage()){
        title=title.trimmed();
        require(!title.isEmpty()&&!title.contains(Rx(R"([#|\[\]\r\n])")),"请填写不含 #、| 或方括号的义项名称");
        for(const auto &other:docs[doc].order)
            require(id==other||parts[other].reference||parts[other].title.compare(title,Qt::CaseInsensitive)!=0,"已存在同名义项");
        const auto old=parts[id].title;
        if(!old.isEmpty()&&old!=title){
            parts[id].edit(old,body);
            if(!old.compare(docs[doc].title,Qt::CaseInsensitive))rename(doc,title);
            else retarget(*this,docs[doc],old,title,false);
            body=parts[id].body;
        }
    }
    auto &p=parts[id];
    p.edit(title,body);
    reanchor(p.segment,previous);
    auto s=meta("segments",p.segment);
    s["updatedAt"]=now();setMeta("segments",p.segment,s);
    auto d=meta("documents",doc);
    d["updatedAt"]=now();setMeta("documents",doc,d);
}
void Library::rename(QString doc,QString title){
    title=title.trimmed();
    require(docs.contains(doc)&&!title.isEmpty()&&!title.contains(Rx("[\r\n]")),"请输入文档名称");
    auto &d=docs[doc];
    if(d.conceptPage()&&title!=d.title){
        require(!title.contains(Rx(R"([\[\]#|])")),"概念名称不能包含方括号、# 或 |");
        for(auto it=docs.cbegin();it!=docs.cend();++it)if(it.key()!=doc)
            require(!it->conceptPage()||title.compare(it->title,Qt::CaseInsensitive)!=0,"概念已存在");
        auto old=d.title;
        bool main=false,clash=false;
        for(const auto &pid:d.order)if(!parts.value(pid).reference){
            QString t=parts.value(pid).title;
            if(!t.compare(old,Qt::CaseInsensitive))main=true;
            else if(!t.compare(title,Qt::CaseInsensitive))clash=true;
        }
        require(!main||!clash,"概念主定义与现有义项重名");
        retarget(*this,d,old,title,true);
    }
    auto heading=Rx("(?m)^#[ \t]+[^\n]+").match(d.header);
    require(heading.hasMatch(),"找不到文档标题");
    d.header.replace(heading.capturedStart(),heading.capturedLength(),"# "+title);
    d.title=title;
    auto metaDoc=meta("documents",doc);metaDoc["updatedAt"]=now();setMeta("documents",doc,metaDoc);
}
QString Library::referenceConcept(QString doc,QString conceptId){
    require(docs.contains(doc)&&docs.contains(conceptId)&&docs.value(conceptId).conceptPage(),"请选择独立概念页");
    const auto d=docs.value(conceptId);
    QString sid;
    for(const auto &pid:d.order){
        auto p=parts.value(pid);
        if(p.reference||owners.value(p.segment)!=pid)continue;
        if(sid.isEmpty())sid=p.segment;
        if(!d.title.trimmed().compare(p.title.trimmed(),Qt::CaseInsensitive)){sid=p.segment;break;}
    }
    if(sid.isEmpty()){
        auto pid=create(conceptId,d.title,d.header.section('\n',1).trimmed(),"text");
        sid=parts.value(pid).segment;
    }
    return reference(doc,sid);
}
QString Library::reference(QString doc,QString sid){
    require(docs.contains(doc)&&owners.contains(sid),"引用来源不存在");
    auto id=uid("p-");
    Part p;
    p.reference=true;p.id=id;p.segment=sid;
    p.raw="<!-- chenxi:reference "+sid+" "+id+" -->\n(("+sid+"))";
    parts[id]=p;
    int y=40;
    for(auto &key:docs[doc].order)y=qMax(y,meta("placements",key)["y"].toInt()+175);
    Json pos{{"x",40},{"y",y}};
    setMeta("placements",id,{{"x",40},{"y",y},{"capture",pos}});
    docs[doc].order<<id;
    record(doc,id,"reference");
    return id;
}
void Library::removeDocument(QString doc){
    require(docs.contains(doc)&&docs.size()>1,"至少需要保留一篇文档");
    QSet<QString> owned;
    const auto initial=docs.value(doc).order;
    for(auto id:initial)if(!parts[id].reference)owned.insert(parts[id].segment);
    for(auto other:order){
        const auto original=docs.value(other).order;
        for(auto id:original)if(parts[id].reference && (other==doc||owned.contains(parts[id].segment)))remove(other,id);
    }
    const auto remaining=docs.value(doc).order;
    for(auto id:remaining)remove(doc,id);
    docs.remove(doc);order.removeOne(doc);
    auto map=index.value("documents").toObject();map.remove(doc);
    index["documents"]=map;index["order"]=QJsonArray::fromStringList(order);
    QJsonArray history;
    for(auto entry:index.value("history").toArray()){
        auto e=entry.toObject();
        if(e["documentId"]!=doc&&!owned.contains(e["segmentId"].toString())&&!owned.contains(e["targetId"].toString()))history.append(e);
    }
    index["history"]=history;
}
void Library::remove(QString doc,QString pid){
    auto members=stack(doc,pid);
    const auto part=parts.value(pid);
    if(!part.reference)for(const auto &other:std::as_const(parts))
        require(other.id==pid || other.segment!=part.segment,"此碎片仍有引用，请先移除引用");
    if(members.size()>1)split(doc,pid);
    docs[doc].order.removeOne(pid);
    record(doc,pid,"remove");
    auto d=meta("documents",doc),stream=d["pdfStreamSession"].toObject();
    if(stream["lastSnappedPlacementId"]==pid){
        stream["lastSnappedPlacementId"]=QJsonValue::Null;d["pdfStreamSession"]=stream;
    }
    if(d.contains("frames")){
        QJsonArray frames;
        for(auto entry:d["frames"].toArray()){
            auto f=entry.toObject();auto ids=f["memberIds"].toArray().toVariantList();
            ids.removeAll(pid);f["memberIds"]=QJsonArray::fromVariantList(ids);frames.append(f);
        }
        d["frames"]=frames;
    }
    setMeta("documents",doc,d);
    auto drop=[&](QString category,QString id){
        auto map=index[category].toObject();map.remove(id);index[category]=map;
    };
    drop("placements",pid);
    parts.remove(pid);
    if(part.reference){
        for(auto id:docs.value(doc).order)if(parts.value(id).segment==part.segment)return;
        QJsonArray kept;
        for(auto value:index.value("links").toArray()){
            const auto e=value.toObject();
            if(e["documentId"]==doc&&(e["a"]==part.segment||e["b"]==part.segment))continue;
            kept.append(e);
        }
        index["links"]=kept;
        return;
    }
    owners.remove(part.segment);drop("segments",part.segment);
    QJsonArray links;
    for(auto v:index.value("links").toArray()){
        auto e=v.toObject();
        if(e["a"]!=part.segment&&e["b"]!=part.segment)links.append(e);
    }
    index["links"]=links;
    auto attachments=index.value("formulaAttachments").toObject();
    for(auto id:attachments.keys())if(attachments[id].toObject()["cardId"]==part.segment)
        drop("formulaAttachments",id);
}
QString Library::create(QString doc,QString title,QString body,QString kind,Json source){
    require(docs.contains(doc),"没有选中文档");
    require(QStringList{"text","concept","compare","formula","image","excerpt"}.contains(kind),"无效的碎片类型");
    QString id=uid("p-"),sid=uid("s-");
    auto &p=parts[id];
    owners[sid]=id;
    p.id=id; p.segment=sid;
    Json seg{{"kind",kind},{"color","mint"},{"createdAt",now()}};
    if(!source.isEmpty()){
        seg["source"]=source;
        if(source["type"]=="pdf"){
            auto page=QString::number(source["page"].toInt());
            p.tail="\n\n<!-- chenxi:source -->\n[出处 · 第 "+page+" 页](<../"+source["path"].toString()+"#page="+page+">)";
        }
    }
    setMeta("segments",sid,seg);
    auto &items=docs[doc].order;
    int y=40;
    for(auto &key:items)y=qMax(y,meta("placements",key)["y"].toInt()+175);
    Json pos{{"x",40},{"y",y}};
    setMeta("placements",id,{{"x",40},{"y",y},{"capture",pos}});
    items<<id;
    update(doc,id,title,body);
    record(doc,id,"create");
    return id;
}
}
