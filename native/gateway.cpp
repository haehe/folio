#include "gateway.h"
#include "core/crop.h"
#include "core/drafts.h"
#include <QSettings>
#include <QUrlQuery>
#include <QClipboard>
#include <QGuiApplication>
#include <QImage>
#include <QImageReader>
#include <QBuffer>
#include <QJsonDocument>
#include <QRandomGenerator>
#include <QRegularExpression>
#include <cmath>

using namespace folio;
using Response=LocalResponse;
using Method=LocalRequest::Method;
using Code=int;
static Response error(int code,QString message){
    return Response(Json{{"ok",false},{"error",message}},Code(code));
}
QUrl Gateway::extension() const {
    return QUrl::fromLocalFile(QCoreApplication::applicationDirPath()+"/folio-chrome-companion");
}
void Gateway::rotate(){
    quint32 key[8];QRandomGenerator::system()->fillRange(key);
    asks.clear();
    secret="folio_ext_"+QByteArray(reinterpret_cast<char*>(key),sizeof key).toHex();
    if(!session.profile().isEmpty())QSettings().setValue(session.profile()+"/bridgeToken",secret);
    emit stateChanged();
}
bool Gateway::start(){
    if(http)return true;
    auto server=std::make_unique<LocalHttp>([this](const LocalRequest &req){return handle(req);});
    const int port=server->listen();
    if(!port)return false;
    if(!session.profile().isEmpty())secret=QSettings().value(session.profile()+"/bridgeToken").toByteArray();
    if(!secret.startsWith("folio_ext_")||secret.size()!=74){auto queue=std::move(asks);rotate();asks=std::move(queue);}
    bound=port;
    http=std::move(server);
    emit stateChanged();
    return true;
}
void Gateway::stop(){
    http.reset();bound=0;secret.clear();asks.clear();emit stateChanged();
}

static QString cleanText(QString text){
    return text.remove(QChar::Null).replace("\r\n","\n").trimmed();
}
QVariantMap Gateway::enqueueAsk(QVariantMap payload){
    auto data=Json::fromVariantMap(payload);
    auto prompt=cleanText(data.value("prompt").toString()),text=cleanText(data.value("text").toString());
    static const QRegularExpression image(R"(^data:(image/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$)",QRegularExpression::CaseInsensitiveOption);
    auto match=image.match(data.value("imageDataUrl").toString().trimmed());
    auto bytes=QByteArray::fromBase64(match.captured(2).toLatin1());
    QString mime=match.captured(1).toLower();
    if(bytes.isEmpty()){
        mime="image/png";
        auto input=payload.value("imageBytes");
        if(input.typeId()==QMetaType::QByteArray)bytes=input.toByteArray();
        else for(auto value:input.toList()){
            bool ok=false;auto n=value.toDouble(&ok);
            if(!ok||!(n>=0&&n<=255)){bytes.clear();break;}
            bytes.append(char(int(n)));
        }
    }
    if(bytes.isEmpty()&&prompt.isEmpty()&&text.isEmpty())return {};
    double page=payload.value("page").toDouble();
    Json item{{"id",uid("ask_")},{"createdAt",now()},{"kind",bytes.isEmpty()?"text":"image"},
        {"page",qIsFinite(page)&&page>0?QJsonValue(std::round(page)):QJsonValue(QJsonValue::Null)},
        {"prompt",prompt},{"text",text},{"docTitle",cleanText(data.value("docTitle").toString())},
        {"imageDataUrl",bytes.isEmpty()?QString(""):"data:"+mime+";base64,"+QString::fromLatin1(bytes.toBase64())}};
    asks.append(item);
    if(asks.size()>10)asks.removeFirst();
    return item.toVariantMap();
}

static QString norm(QString s){return s.trimmed().normalized(QString::NormalizationForm_C).toCaseFolded();}
static QString findConcept(const Library &lib,QString name){
    if(lib.doc(name).conceptPage())return name;
    for(const auto &id:lib.order()){
        const auto d=lib.doc(id);
        if(d.conceptPage()&&norm(d.title)==norm(name))return id;
    }
    return {};
}

Response Gateway::handle(const LocalRequest &req){
    auto path=req.url.path();
    const bool post=req.method==Method::Post;
    if(!req.loopback)return error(403,"Local only");
    if(req.method==Method::Options)return Response(Code(204));
    if(!post && req.method!=Method::Get)return error(405,"Method not allowed");
    if(!post && path=="/v1/health")return Json{{"ok",true},{"app","shixu-folio"},{"version","0.7.0-native"},
        {"channel","local-test"},{"port",bound},{"pendingCount",asks.size()},{"ocrAvailable",session.ocrAvailable()}};
    if(secret.isEmpty()||(req.token!=secret && req.authorization!="Bearer "+secret))
        return error(401,"Unauthorized");
    if(!post&&path=="/v1/queue/next"){
        auto after=cleanText(QUrlQuery(req.url).queryItemValue("after",QUrl::FullyDecoded));
        if(asks.isEmpty()||asks.constLast()["id"]==after)return Json{{"item",QJsonValue::Null}};
        return Json{{"item",asks.constLast()}};
    }
    if(post&&path=="/v1/queue/ack"){
        if(req.body.size()>256*1024)return error(413,"Too large");
        QJsonParseError failure;
        auto input=QJsonDocument::fromJson(req.body,&failure);
        if(!req.body.trimmed().isEmpty()&&failure.error!=QJsonParseError::NoError)return error(400,"Invalid JSON");
        const auto id=cleanText(input.object().value("id").toString());
        asks.removeIf([&](const Json &a){return a["id"]==id;});
        return Json{{"ok",true}};
    }
    // Independent study, document and derivation editors may hold a draft
    // even when the main window no longer reports an open text editor.
    // Clips gracefully fall back to clipboard when the user is actively editing.
    const bool busyEditing=editing||session.committing||session.book->editing();
    if(post && path!="/v1/clips" && busyEditing)return error(409,"Finish editing first");
    if(req.body.size()>(path=="/v1/clips"?16*1024*1024:512*1024))return error(413,"Too large");
    auto input=QJsonDocument::fromJson(req.body);
    if(post&&!input.isObject())return error(400,"Expected JSON object");
    auto body=input.object();
    auto &lib=session.lib;
    auto &doc=session.current;
    if(post&&body.contains("expectedDocumentId")&&body["expectedDocumentId"]!=doc)
        return error(409,"Active document changed");
    auto state=[&]{
        QJsonArray docs;
        for(const auto &id:lib.order())if(!lib.doc(id).conceptPage())docs.append(Json{{"id",id},{"title",lib.doc(id).title}});
        return Json{{"documents",docs},{"activeDocumentId",lib.doc(doc).conceptPage()?QString():doc},
            {"streamEnabled",lib.meta("documents",doc)["pdfStreamSession"].toObject()["enabled"].toBool()}};
    };
    if(path=="/v1/context"&&!post)return Json{{"docTitle",lib.doc(doc).title},{"page",session.pdf->number},
        {"hasActivePdf",session.pdf->count>0},{"pdfPath",session.readerSource()["path"]}};
    if(path=="/v1/state"){
        if(!post)return state();
        if((body.contains("activeDocumentId")&&!body["activeDocumentId"].isString())||
           (body.contains("streamEnabled")&&!body["streamEnabled"].isBool()))return error(400,"Invalid state");
        auto to=body["activeDocumentId"].toString(doc);
        if(!lib.hasDoc(to)||lib.doc(to).conceptPage()||(!body["activeDocumentId"].isString()&&!body["streamEnabled"].isBool()))
            return error(400,"Invalid state");
        if(body["streamEnabled"].isBool()&&!session.commit([&](Library &w){
            w.stream(to,body["streamEnabled"].toBool());
        }))return error(409,"Save conflict");
        if(to!=doc)session.select(to);
        return Json{{"ok",true},{"state",state()}};
    }
    if(post && path=="/v1/clips"){
        QString text=cleanText(body["markdown"].toString());
        if(text.isEmpty())text=cleanText(body["text"].toString());
        auto provider=cleanText(body["provider"].toString()),origin=cleanText(body["sourceUrl"].toString());
        const int page=qMax(0,qRound(qBound(0.,body["page"].toVariant().toDouble(),1000000.)));
        auto detail=cleanText(body["title"].toString()).simplified().left(220);
        Json source{{"pdfHash",""},{"pdfPath",""},{"page",qMax(1,page)},{"rect",QJsonArray{0,0,1,1}}};
        bool image=body["kind"]=="image";
        QImage bitmap;
        if(image){
            auto url=body["imageDataUrl"].toString();
            auto type=url.section(',',0,0);
            if(type!="data:image/png;base64"&&type!="data:image/jpeg;base64")return error(400,"Expected PNG or JPEG");
            auto raw=QByteArray::fromBase64Encoding(url.section(',',1).toLatin1(),QByteArray::AbortOnBase64DecodingErrors);
            if(!raw||raw.decoded.size()<8)return error(400,"Invalid image");
            QBuffer buffer(&raw.decoded);buffer.open(QIODevice::ReadOnly);
            QImageReader reader(&buffer,type.contains("png")?"PNG":"JPEG");
            auto size=reader.size();
            if(!size.isValid())return error(400,"Invalid clip");
            if(qint64(size.width())*size.height()>48000000)return error(413,"Image too large");
            bitmap=reader.read();
            if(bitmap.isNull())return error(400,"Invalid clip");
            auto box=bitmap.rect();
            if(body.contains("roughBox")&&!body["roughBox"].isNull()){
                auto r=body["roughBox"].toArray();
                if(r.size()!=4)return error(400,"Invalid roughBox");
                for(auto v:r)if(!v.isDouble()||v.toDouble()<0||v.toDouble()>50000)return error(400,"Invalid roughBox");
                box=QRect(qRound(r[0].toDouble()),qRound(r[1].toDouble()),qRound(r[2].toDouble()),qRound(r[3].toDouble()));
                if(!box.isValid()||!bitmap.rect().contains(box))return error(400,"Outside image");
            }
            if(qint64(bitmap.width())*bitmap.height()>48000000)return error(413,"Image too large");
            bitmap=body["cropMode"]=="chart"?bitmap.copy(box):screenFormula(bitmap,box,session.avoidEdges);
            if(bitmap.isNull())return error(400,"Invalid selection");
        }else if(text.isEmpty())return error(400,"Empty clip");
        else if(!provider.isEmpty()||!origin.isEmpty()){
            auto meta=QStringList{provider,origin};meta.removeAll("");
            text="> "+meta.join(" · ")+"\n\n"+text;
        }
        if(lib.doc(doc).conceptPage())return error(409,"Select a notebook first");
        bool stream=state()["streamEnabled"].toBool()&&!busyEditing;
        if(stream){
            QString focus,ocr;
            bool ok=session.commit([&](Library &w){
                QString title=detail;
                if(image){
                    if(title.isEmpty())title=page?QString("第 %1 页").arg(page):provider.isEmpty()?"Chrome 伴读":provider;
                    title=(body["cropMode"]=="chart"?"图表 · ":"公式 · ")+title;
                }else if(title.isEmpty()){
                    for(QString line:text.split('\n')){
                        title=line.remove(QRegularExpression("^#+\\s*")).trimmed().left(24);
                        if(!title.isEmpty())break;
                    }
                }
                Json src;
                QUrl url(origin);
                if(url.isValid()&&(url.scheme()=="https"||url.scheme()=="http")){
                    src={{"type","web"},{"label",detail.isEmpty()?(image?"Chrome 伴读":provider.isEmpty()?"网页来源":provider):detail},{"path",url.toString()}};
                    if(page)src["page"]=page;
                }else if(!image){
                    src=session.readerSource();
                    if(!src.isEmpty()){src.remove("rect");src["page"]=session.reader()["page"].toInt();}
                }
                QString asset;
                if(image){
                    asset=session.addImage(bitmap);text="![]("+asset+")";
                    if(src.isEmpty())src={{"type","image"},{"label","Chrome 伴读截图"},{"path",asset}};
                }
                focus=w.create(doc,title,text,image?"image":"text",src);
                if(image&&body["cropMode"]!="chart"){
                    w.formula(focus,asset,source);
                    const auto focusSid=w.part(focus).segment;
                    for(const auto &v:w.docFormulas(doc))if(v["cardId"]==focusSid)
                        ocr=v["id"].toString();
                    if(!session.ocrAvailable()&&!ocr.isEmpty()){
                        auto info=w.meta("formulaAttachments",ocr);info["ocrStatus"]="failed";
                        w.setMeta("formulaAttachments",ocr,info);ocr.clear();
                    }
                }
                w.appendClip(doc,focus);
            });
            if(!ok)return error(409,"Save conflict");
            emit session.reveal(focus);
            if(!ocr.isEmpty())session.recognize(ocr);
        }else if(image){
            try {session.copyCrop(session.addImage(bitmap),body["cropMode"]=="chart"?Json{}:source);}
            catch(const std::exception &){return error(409,"Cannot store clip");}
        }else session.copyText(text);
        return Json{{"ok",true},{"id",uid("clip_")},{"delivery",stream?"stream":"clipboard"},{"ocrAvailable",session.ocrAvailable()}};
    }
    auto q=QUrlQuery(req.url).queryItemValue("q",QUrl::FullyDecoded);
    QString title=body["title"].toString().trimmed(),text=body["body"].toString();
    auto query=[&](QVariantMap request)->Response{
        const auto result=session.queryConcept(request);
        if(result.isEmpty())return error(503,"Concept service unavailable");
        return Response(Json::fromVariantMap(result.value("body").toMap()),Code(result.value("statusCode").toInt()));
    };
    if(!post&&path=="/v1/search"){
        bool valid=false;
        const double n=QUrlQuery(req.url).queryItemValue("limit").toDouble(&valid);
        return query({{"action","search"},{"query",q},{"limit",valid?qBound(1.,n,100.):20.}});
    }
    if(!post&&path=="/v1/concepts")return query({{"action","list"},{"query",q}});
    if(post && path=="/v1/concepts"){
        if(title.isEmpty())return error(400,"Missing concept title");
        auto id=findConcept(lib,title);
        bool created=id.isEmpty();
        if(created&&!session.commit([&](Library &w){
            id=w.createDocument(title,true);
            auto description=body["description"].toString().trimmed();
            require(!description.contains("<!-- chenxi:")&&!description.contains("\n## ")&&!description.startsWith("## "),"Invalid description");
            if(!description.isEmpty())w.mutateDoc(id,true).doc.header+="\n\n"+description;
            auto sheet=body["initialSheetTitle"].toString().trimmed();
            if(!text.isEmpty()||!sheet.isEmpty())w.create(id,sheet.isEmpty()?title:sheet,text,"text");
        }))return error(409,"Unable to save");
        auto detail=session.queryConcept({{"action","get"},{"id",id}}).value("body").toMap();
        // A committed creation must never be reported as an unsuccessful write.
        if(detail.isEmpty())detail={{"ok",true},{"concept",QVariantMap{{"id",id},{"title",lib.doc(id).title}}}};
        detail["created"]=created;
        return Response(Json::fromVariantMap(detail),Code(created?201:200));
    }
    auto match=QRegularExpression("^/v1/concepts/([^/]+)(/sheets)?$").match(path);
    if(match.hasMatch()){
        auto id=findConcept(lib,match.captured(1));
        if(id.isEmpty())return error(404,"Concept not found");
        if(!post && match.captured(2).isEmpty())return query({{"action","get"},{"id",id}});
        if(post && !match.captured(2).isEmpty()){
            if(title.isEmpty()||!body["body"].isString())return error(400,"Missing sheet data");
            QString pid;
            for(const auto &p:lib.doc(id).order)if(norm(lib.part(p).title)==norm(title))pid=p;
            bool created=pid.isEmpty();
            if(!session.commit([&](Library &w){
                if(created)pid=w.create(id,title,text,"text");
                else {
                    auto prev=w.part(pid).body;
                    title=w.part(pid).title;
                    if(body["mode"]=="append"){
                        while(!prev.isEmpty()&&prev.back().isSpace())prev.chop(1);
                        if(!prev.isEmpty())text=prev+(text.isEmpty()?"":"\n\n"+text);
                    }
                    w.update(id,pid,title,text);
                }
            }))return error(409,"Unable to save");
            Json sheet{{"id",lib.part(pid).segment},{"title",title},{"body",text}};
            return Response(Json{{"ok",true},{"created",created},{"conceptId",id},{"sheet",sheet}},Code(created?201:200));
        }
    }
    return error(404,"Unknown route");
}
