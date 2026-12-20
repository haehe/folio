#pragma once
#include "../gateway.h"
#include "../core/crop.h"
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QNetworkProxy>
#include <QJsonDocument>
#include <QEventLoop>
#include <QBuffer>
#include <QTimer>
#include <QTest>

inline void apiTest(Session &s) {
    using namespace folio;
    Gateway g(s);
    require(!g.port()&&g.start(),"API listen");
    QNetworkAccessManager net;
    net.setProxy(QNetworkProxy::NoProxy);
    Gateway second(s);
    require(second.start()&&second.port()!=g.port(),"exclusive loopback and port fallback");
    second.stop();
    require(second.start(),"rapid restart");second.stop();
    auto raw=[&](QByteArray method,QByteArray token,int expected){
        QNetworkRequest req(QUrl("http://127.0.0.1:"+QString::number(g.port())+"/v1/queue/next"));
        if(!token.isEmpty())req.setRawHeader("Authorization","Bearer "+token);
        auto reply=net.sendCustomRequest(req,method);
        for(int i=0;i<300&&!reply->isFinished();++i)QTest::qWait(10);
        require(reply->isFinished()&&reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt()==expected,"method or bearer token");
        require(reply->rawHeader("Access-Control-Allow-Origin")=="*"&&reply->rawHeader("Cache-Control")=="no-store","bridge headers");
        reply->deleteLater();
    };
    raw("OPTIONS",{},204);raw("PUT",{},405);raw("GET","wrong",401);raw("GET",g.token().toLatin1(),200);
    qInfo()<<"PASS exclusive port fallback, restart, preflight, bearer and headers";
    auto call=[&](QString route,int expected,Json data=Json(),bool auth=true){
        QNetworkRequest req(QUrl("http://127.0.0.1:"+QString::number(g.port())+"/v1/"+route));
        req.setHeader(QNetworkRequest::ContentTypeHeader,"application/json");
        if(auth)req.setRawHeader("X-Folio-Token",g.token().toLatin1());
        auto reply=data.isEmpty()?net.get(req):net.post(req,QJsonDocument(data).toJson());
        QEventLoop loop;
        QObject::connect(reply,&QNetworkReply::finished,&loop,&QEventLoop::quit);
        QTimer::singleShot(3000,&loop,&QEventLoop::quit);
        loop.exec();
        int status=reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
        require(status==expected,"HTTP "+route+" "+QString::number(status));
        return QJsonDocument::fromJson(reply->readAll()).object();
    };
    require(call("health",200,{},false)["app"]=="shixu-folio","health");
    call("state",401,{},false);
    call("queue/next",401,{},false);
    require(g.enqueueAsk({}).isEmpty()&&call("queue/next",200)["item"].isNull(),"empty queue");
    auto first=g.enqueueAsk({{"text","  one\r\ntwo "},{"page",7}});
    auto last=g.enqueueAsk({{"imageBytes",QByteArray::fromHex("89504e47")},{"page",8},{"docTitle","原文"}});
    auto key=last["id"].toString();
    require(call("health",200,{},false)["pendingCount"]==2&&call("queue/next",200)["item"].toObject()["imageDataUrl"]=="data:image/png;base64,iVBORw==","queue image");
    require(call("queue/next?after="+key,200)["item"].isNull(),"queue after");
    g.setProperty("editing",true);
    call("state",409,{{"activeDocumentId","inbox"}});
    call("queue/ack",401,{{"id",key}},false);
    call("queue/ack",200,{{"id",key}});
    auto current=call("queue/next",200)["item"].toObject();
    require(current["id"]==first["id"].toString()&&current["text"]=="one\ntwo","queue ack or text normalization");
    g.setProperty("editing",false);
    for(int i=0;i<12;++i)g.enqueueAsk({{"prompt",QString::number(i)}});
    require(call("health",200,{},false)["pendingCount"]==10,"queue overflow");
    for(int i=11;i>=2;--i){
        auto item=call("queue/next",200)["item"].toObject();
        require(item["prompt"]==QString::number(i),"queue order");
        call("queue/ack",200,{{"id",item["id"]}});
    }
    require(call("queue/next",200)["item"].isNull(),"queue drain");
    qInfo()<<"PASS R5.2 authenticated companion queue, image, text, after, ack, cap, drain, busy state";
    require(call("state",200)["documents"].toArray().size()==5,"documents");
    call("state",200,{{"activeDocumentId","inbox"},{"streamEnabled",true}});
    require(call("state",200)["streamEnabled"].toBool(),"stream");
    QProcess runner;
    runner.start("node",{QFileInfo(QString::fromUtf8(__FILE__)).absolutePath()+"/companion.mjs"});
    runner.write(QJsonDocument(Json{{"port",g.port()},{"token",g.token()}}).toJson());
    runner.closeWriteChannel();
    QEventLoop messages;
    QObject::connect(&runner,&QProcess::finished,&messages,&QEventLoop::quit);
    QTimer::singleShot(12500,&messages,&QEventLoop::quit);
    messages.exec();
    if(runner.exitCode())qWarning()<<runner.readAllStandardError();
    require(runner.state()==QProcess::NotRunning&&runner.exitCode()==0&&s.view()["items"].toList().last().toMap()["title"]=="图表 · 伴读截图","扩展消息");
    qInfo()<<"PASS unmodified Chrome background.js against native HTTP, config, chart, search, rejection";
    for(QString value:{"alpha","beta"}){
        auto response=call("clips",200,{{"text",value},{"title","chrome"},{"sourceUrl","https://example.org/notes"}});
        require(response["delivery"]=="stream","delivery");
    }
    auto rows=s.view()["items"].toList();
    auto group=rows.last().toMap()["groupId"].toString();
    require(!group.isEmpty() && group==rows[rows.size()-2].toMap()["groupId"].toString(),"stream join");
    auto c=call("concepts",201,{{"title","弧度"},{"body","主定义"}})["concept"].toObject()["id"].toString();
    call("concepts/"+c+"/sheets",201,{{"title","几何"},{"body","示例"}});
    call("concepts/"+c+"/sheets",200,{{"title","几何"},{"body","补充"},{"mode","append"}});
    require(call("concepts/"+c,200)["concept"].toObject()["sheets"].toArray().last().toObject()["body"]=="示例\n\n补充","sheet append");
    require(!call("search?q=alpha",200)["segments"].toArray().isEmpty(),"search");
    require(call("concepts?q=弧度",200)["count"]==1,"concept query");
    call("state",200,{{"streamEnabled",false}});
    call("clips",200,{{"text","内容"},{"provider","伴读"},{"sourceUrl","https://example.org/notes"}});
    require(s.property("clipboard")=="> 伴读 · https://example.org/notes\n\n内容","metadata");
    QImage input(36,20,QImage::Format_RGB32);input.fill(Qt::blue);
    QByteArray buffer;QBuffer png(&buffer);png.open(QIODevice::WriteOnly);input.save(&png,"PNG");png.close();
    QImage dark(120,60,QImage::Format_RGB32);dark.fill(QColor("#151620"));
    for(int x=0;x<120;x++)dark.setPixelColor(x,10,Qt::white);
    for(int x=33;x<77;x++)for(int y=23;y<32;y++)dark.setPixelColor(x,y,Qt::white);
    auto normalized=screenFormula(dark,QRect(5,7,105,49),true);
    require(normalized.size()==QSize(66,31)&&normalized.pixelColor(0,0)==Qt::white&&normalized.pixelColor(23,14)==Qt::black,"dark formula normalization");
    Json sample{{"kind","image"},{"cropMode","chart"},{"imageDataUrl","data:image/png;base64,"+QString::fromLatin1(buffer.toBase64())},{"roughBox",QJsonArray{2,2,20,13}}};
    require(call("clips",200,sample)["delivery"]=="clipboard","chart clipboard");
    auto md=s.property("clipboard").toString();
    require(md.startsWith("![](assets/")&&QImage(s.folder()+"/"+md.mid(4,md.size()-5)).size()==QSize(20,13),"roughBox");
    sample["roughBox"]=QJsonArray{35,15,20,13};call("clips",400,sample);
    auto old=g.token();g.rotate();require(!g.token().isEmpty()&&g.token()!=old,"rotate");
    qInfo()<<"PASS R8 provider metadata, raw roughBox pixels, image Markdown, out of range rejected and rotation";
    call("state",200,{{"activeDocumentId","position-reading"}});
    g.stop();
    require(g.token().isEmpty()&&!g.port(),"API stop");
    qInfo()<<"PASS HTTP health, auth, state, clips, stream join, concepts, sheets, search, stop";
}
