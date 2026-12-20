#include "companion.h"
#include <QSettings>
#include <QEvent>
#include <QDateTime>
#include <QSaveFile>
#include <QJsonDocument>
#include <QCoreApplication>
#include <QRandomGenerator>
#include <QCryptographicHash>
using namespace folio;

static QString digestKey(QString text){
    return QString::fromLatin1(QCryptographicHash::hash(text.toUtf8(),QCryptographicHash::Sha256).toHex());
}
static QString secretKey(){
    quint32 values[8];QRandomGenerator::system()->fillRange(values);
    return QString::fromLatin1(QByteArray(reinterpret_cast<const char*>(values),sizeof values).toHex());
}
static QString profileKey(const QString &dir){return "companion/"+digestKey(dir)+"/";}
Companion::Companion(Session &s,QString directory):session(s),dir(directory){
    if(dir.isEmpty())dir=QCoreApplication::applicationDirPath()+"/profile/companion";
    QSettings prefs;
    auto key=profileKey(dir);
    serverId=prefs.value(key+"id","folio-desktop-"+secretKey().left(8)).toString();
    sharingEnabled=prefs.value(key+"share",false).toBool();
    connect(&listener,&QTcpServer::newConnection,this,[this]{
        while(auto socket=listener.nextPendingConnection()){
            if(peers.size()>=10){socket->deleteLater();continue;}
            peers.insert(socket,{});
            socket->setReadBufferSize(262145);
            connect(socket,&QTcpSocket::disconnected,this,[this,socket]{
                pairing.removeAll(socket);peers.remove(socket);if(!online())quiet=false;socket->deleteLater();emit changed();
            });
            connect(socket,&QTcpSocket::readyRead,this,[this,socket]{
                while(socket->canReadLine()&&peers.contains(socket)){
                    const auto frame=socket->readLine();
                    const auto msg=QJsonDocument::fromJson(frame).object();
                    if(frame.size()>262144||msg.isEmpty()||msg["id"].toString().isEmpty()||
                       msg["id"].toString().size()>256){socket->abort();return;}
                    readFrame(socket,msg);
                }
                if(socket->bytesAvailable()>262144)socket->abort();
            });
        }
    });
    pulse.setInterval(5000);
    connect(&pulse,&QTimer::timeout,this,[this]{
        if(!online())return;
        qint64 time=QDateTime::currentMSecsSinceEpoch();
        bool away=time-touch>120000;
        if(away==idle&&time-sent<30000)return;
        idle=away;sent=time;
        event("context.activity",{{"state",away?"idle":"active"},{"continuousActiveSec",(time-started)/1000}});
    });
    debounce.setSingleShot(true);debounce.setInterval(500);
    connect(&debounce,&QTimer::timeout,this,&Companion::push);
    connect(&session,&Session::changed,this,[this]{if(port())debounce.start();});
    connect(&session,&Session::createdCard,this,[this]{
        if(online())event("context.activity",{{"state","active"},{"continuousActiveSec",0},{"milestone","bubble_created"},{"milestoneLabel","记录了一张新卡片"}});
    });
    connect(&session,&Session::libraryChanged,this,[this]{if(port())enable(false);});
}
Companion::~Companion(){if(port())enable(false);}
static QString libraryKey(const QString &folder){
    return "vlt_"+digestKey(QDir::fromNativeSeparators(QDir(folder).absolutePath()).toLower()).left(12);
}
QString Companion::vaultId()const{return libraryKey(session.folder());}
bool Companion::eventFilter(QObject *,QEvent *e){
    if(e->type()==QEvent::MouseButtonPress||e->type()==QEvent::KeyPress||e->type()==QEvent::TouchBegin)
        touch=QDateTime::currentMSecsSinceEpoch();
    return false;
}
QString Companion::wakeup(const QStringList &args,QVariantMap &request){
    QVariantMap data;
    for(const auto &arg:args.mid(1)){
        if(!arg.startsWith("--")||!arg.contains('='))return {};
        auto key=arg.section('=',0,0).mid(2);
        if(!QStringList{"companion-action","vault","id","deck","doc"}.contains(key)||data.contains(key))return {};
        data[key]=arg.section('=',1);
    }
    auto action=data.value("companion-action").toString(),id=data.value("vault").toString();
    if(action=="document.open"&&data.value("doc").toString().trimmed().isEmpty())return {};
    if(!QStringList{"schedule.open","flashcard.openReview","document.open"}.contains(action)||id.size()!=16||!id.startsWith("vlt_"))return {};
    auto path=QSettings().value("wakeup/"+id).toString();
    if(path.isEmpty()||libraryKey(path)!=id||!QFileInfo::exists(path+"/.chenxi/native-sample"))return {};
    request={{"action",action},{"scheduleId",data.value("id")},{"deckId",data.value("deck")},{"documentId",data.value("doc")}};
    return path;
}
bool Companion::online()const{for(auto p:peers)if(p.auth)return true;return false;}
QString Companion::request()const{
    if(pairing.isEmpty())return {};
    const auto &p=peers.value(pairing.first());
    return p.name+" · "+p.client;
}
QStringList Companion::clients()const{return QSettings().value(profileKey(dir)+"clients").toMap().keys();}
void Companion::save(QString name,Json data){
    if(!QDir().mkpath(dir)||QFileInfo(dir).isSymLink()||QFileInfo(dir).isJunction()||QFileInfo(dir+"/"+name).isSymLink()){
        emit session.notice("桌宠快照路径不可用");return;
    }
    QSaveFile f(dir+"/"+name);
    auto bytes=QJsonDocument(data).toJson(QJsonDocument::Compact);
    if(bytes.size()>4194304||!f.open(QIODevice::WriteOnly)||f.write(bytes)!=bytes.size()||!f.commit())
        emit session.notice("无法写入桌宠快照，请检查目录和大小");
}
void Companion::discover(){
    save("bridge.json",{{"schemaVersion",1},{"protocolVersion","1.0"},{"serverId",serverId},{"status",port()?"online":"offline"},
         {"host","127.0.0.1"},{"port",port()},{"pid",QCoreApplication::applicationPid()},{"appVersion","0.7.0-native-r11.1"},
         {"updatedAt",now()},{"executablePath",QCoreApplication::applicationFilePath()}});
}
void Companion::enable(bool on){
    if(on==bool(port()))return;
    if(on){
        if(!listener.listen(QHostAddress::LocalHost,0)){emit session.failed("桌宠端口不可用");return;}
        QSettings().setValue(profileKey(dir)+"id",serverId);
        QSettings().setValue("wakeup/"+vaultId(),session.folder());
        started=touch=QDateTime::currentMSecsSinceEpoch();sent=0;idle=false;
        QCoreApplication::instance()->installEventFilter(this);pulse.start();
        recent.clear();push();
    }else{
        QCoreApplication::instance()->removeEventFilter(this);pulse.stop();
        listener.close();debounce.stop();
        for(auto *s:peers.keys()){s->disconnect(this);s->abort();s->deleteLater();}
        peers.clear();pairing.clear();completed.clear();quiet=false;
    }
    discover();emit changed();
}
Json Companion::permissions()const{
    QJsonArray caps{"pomodoro.v1","schedule.v1","flashcard.v1","context.v1","kaguya.feed.v1","app.wakeup.v1"};
    if(share())caps.append("flashcard.quiz.v1");
    return {{"protocolVersion","1.0"},{"capabilities",caps},{"settings",Json{{"shareStudySnippets",share()}}}};
}
void Companion::sharing(bool value){
    sharingEnabled=value;QSettings().setValue(profileKey(dir)+"share",value);
    if(!value){
        // Revoke offline access even while the listener is stopped, or if the
        // new schedule snapshot would exceed the protocol's file limit.
        save("offline-snapshot.json",{{"schemaVersion",1},{"updatedAt",now()},{"shareStudySnippets",false},{"vaults",Json{}}});
    }
    send(nullptr,"session.capabilitiesChanged",permissions());push();emit changed();
}
void Companion::send(QTcpSocket *target,QString type,Json payload,QString kind,QString reply){
    Json message{{"id",uid("evt_")},{"ts",now()},{"kind",kind},{"type",type},{"source","folio"},{"vaultId",vaultId()},{"payload",payload}};
    if(!reply.isEmpty())message["replyTo"]=reply;
    auto bytes=QJsonDocument(message).toJson(QJsonDocument::Compact)+'\n';
    if(bytes.size()>262144)return;
    for(auto s:peers.keys())if(target?s==target:peers.value(s).auth){
        if(s->bytesToWrite()>4194304){s->abort();continue;}
        if(kind=="request"&&type.startsWith("pomodoro.")){
            peers[s].timerId=message["id"].toString();peers[s].timerType=type;
        }
        s->write(bytes);
    }
}
static QString clipText(QString value,int count){
    int i=0;
    for(;i<value.size()&&count>0;++i,--count)
        if(value[i].isHighSurrogate()&&i+1<value.size()&&value[i+1].isLowSurrogate())++i;
    return value.left(i);
}
void Companion::event(QString type,QVariantMap data){
    if(type=="context.snippet"){
        if(!share())return;
        data["excerpt"]=clipText(data.value("excerpt").toString(),500);
    }
    if(!port()||(type=="schedule.reminder"&&quiet))return;
    send(nullptr,type,Json::fromVariantMap(data),type.startsWith("pomodoro.")?"request":"event");
}
void Companion::pair(bool yes){
    while(!pairing.isEmpty()){
        auto s=pairing.takeFirst();
        if(!peers.contains(s))continue;
        auto &p=peers[s];
        if(p.auth||p.client.isEmpty())continue;
        if(!yes){send(s,"auth.rejected",{});s->disconnectFromHost();return;}
        auto token=secretKey(),key=profileKey(dir)+"clients";
        auto clients=QSettings().value(key).toMap();clients[p.client]=digestKey(token);
        QSettings().setValue(key,clients);
        const auto pairedId=p.client;
        completed.remove(pairedId);
        p.auth=true;
        for(auto other:peers.keys())if(other!=s&&peers.value(other).client==pairedId)other->abort();
        auto payload=permissions();payload["token"]=token;
        send(s,"auth.paired",payload);emit changed();push();return;
    }
}
void Companion::revoke(QString id){
    completed.remove(id);
    auto key=profileKey(dir)+"clients";
    auto entries=QSettings().value(key).toMap();entries.remove(id);QSettings().setValue(key,entries);
    for(auto s:peers.keys())if(peers.value(s).client==id)s->abort();
    emit changed();
}
void Companion::readFrame(QTcpSocket *s,Json m){
    auto &peer=peers[s];auto kind=m["kind"].toString(),type=m["type"].toString();
    auto d=m["payload"].toObject();
    auto respond=[&](Json result={},QString code={}){
        Json payload{{"ok",code.isEmpty()}};
        if(code.isEmpty())payload["data"]=result;
        else payload["error"]=Json{{"code",code},{"message",code},{"retryable",false}};
        send(s,type,payload,"response",m["id"].toString());
    };
    if(type=="sys.ping"){type="sys.pong";respond();return;}
    if(type=="auth.hello"&&kind=="request"&&!peer.auth){
        auto id=d["clientId"].toString(),token=d["token"].toString();
        if(id.trimmed().isEmpty()||id.size()>120){respond({},"INVALID_PAYLOAD");return;}
        if(pairing.contains(s)){respond({},"PAIRING_PENDING");return;}
        peer.client=id;peer.name=d["displayName"].toString(id).simplified().left(70);
        if(token.isEmpty()){pairing.append(s);respond({},"PAIRING_PENDING");emit changed();return;}
        if(QSettings().value(profileKey(dir)+"clients").toMap().value(id).toString()!=digestKey(token)){
            respond({},"UNAUTHORIZED");s->disconnectFromHost();return;
        }
        peer.auth=true;respond(permissions());emit changed();push();return;
    }
    if(!peer.auth||(!m["vaultId"].toString().isEmpty()&&m["vaultId"]!=vaultId())){respond({},"UNAUTHORIZED");return;}
    if(kind=="response"&&type.startsWith("pomodoro.")){
        if(peer.timerId.isEmpty()||m["replyTo"]!=peer.timerId||type!=peer.timerType)return;
        peer.timerId.clear();peer.timerType.clear();
        if(!d["ok"].toBool())emit incoming("pomodoro.unavailable",{});
        else if(auto v=d["data"].toObject();v.contains("phase"))emit incoming("pomodoro.state",v.toVariantMap());
        return;
    }
    if(kind=="event"){
        if(type=="pomodoro.state"){peer.timerId.clear();peer.timerType.clear();}
        if(type=="kaguya.state")quiet=d["effectiveMode"]=="quiet"||d["quietMode"].toBool();
        emit incoming(type,d.toVariantMap());return;
    }
    if(kind!="request")return;
    auto sid=d["scheduleId"].toString(),cid=d["cardId"].toString(),rating=d["rating"].toString();
    bool ok=false;
    // A lost acknowledgement must not cause another SM-2 rating or extend a snooze.
    const auto ticket=QCryptographicHash::hash(QJsonDocument(Json{{"request",m["id"]},{"type",type},{"data",d}}).toJson(QJsonDocument::Compact),QCryptographicHash::Sha256);
    const bool mutation=type=="flashcard.quiz.rate"||type=="schedule.snooze"||type=="schedule.complete";
    const auto client=peer.client;
    if(type=="flashcard.quiz.rate"&&!share()){respond({},"UNSUPPORTED_CAPABILITY");return;}
    if(mutation&&completed.value(client).contains(ticket)){respond(d);return;}
    if(type=="schedule.complete"){
        if(!d["completed"].isBool()){respond({},"INVALID_PAYLOAD");return;}
        ok=session.learn("completeSchedule",{sid,d["completed"].toBool()});
    }else if(type=="schedule.snooze"){
        int minutes=d.contains("minutes")?d["minutes"].toInt(-1):10;
        if(minutes<1||minutes>1440){respond({},"INVALID_PAYLOAD");return;}
        ok=session.learn("snoozeSchedule",{sid,minutes});
    }else if(type=="flashcard.quiz.rate"&&share()){
        if(!QStringList{"again","hard","good","easy"}.contains(rating)){respond({},"INVALID_PAYLOAD");return;}
        ok=session.learn("rateFlashcard",{cid,rating});
    }
    else if(type=="flashcard.quiz.request"&&share()){
        auto view=session.study();
        for(auto v:view["due"].toList()){
            auto card=Json::fromVariantMap(v.toMap());
            if(!d["deckId"].toString().isEmpty()&&card["deckId"]!=d["deckId"])continue;
            card=Json{{"cardId",card["id"]},{"deckId",card["deckId"]},{"dueAt",card["dueAt"]},{"format","markdown+latex"},
                {"front",clipText(card["front"].toString(),500)},{"hint",clipText(card["hint"].toString(),500)},{"back",clipText(card["back"].toString(),500)}};
            for(auto deck:view["decks"].toList())if(deck.toMap()["id"].toString()==card["deckId"].toString())card["deckTitle"]=deck.toMap()["title"].toString();
            respond(card);return;
        }
        respond({},"NOT_FOUND");return;
    }else if(type=="schedule.open"||type=="flashcard.openReview"){emit incoming(type,d.toVariantMap());ok=true;}
    else if(type=="kaguya.feed.refresh"){push();respond({{"refreshedAt",now()}});return;}
    else {respond({},"UNSUPPORTED_CAPABILITY");return;}
    if(ok&&mutation&&peers.contains(s)){
        auto &list=completed[client];
        list.append(ticket);if(list.size()>128)list.removeFirst();
    }
    respond(d,ok?"":"NOT_FOUND");
}
void Companion::push(){
    if(!port())return;
    auto id=vaultId();auto data=Json::fromVariantMap(session.study(id));
    auto items=data["items"].toArray();auto summary=data["summary"].toObject();
    send(nullptr,"schedule.snapshot",{{"items",items}});send(nullptr,"flashcard.summary",summary);
    QMap<QString,QString> updated;
    QJsonArray schedules,samples;
    for(auto v:items){
        auto entry=v.toObject();auto key=entry["id"].toString();
        updated[key]=QString::fromUtf8(QJsonDocument(entry).toJson(QJsonDocument::Compact));
        if(recent.value(key)!=updated[key])send(nullptr,"schedule.upsert",{{"item",entry}});
        entry["launchArgs"]=QJsonArray{"--companion-action=schedule.open","--vault="+id,"--id="+key};
        schedules.append(entry);
    }
    for(const auto &key:recent.keys())if(!updated.contains(key))send(nullptr,"schedule.remove",{{"scheduleId",key}});
    recent=updated;
    auto decks=data["decks"].toArray();
    QMap<QString,QString> titles;
    for(auto v:decks){auto d=v.toObject();titles[d["id"].toString()]=d["title"].toString();}
    if(share())for(auto value:data["cards"].toArray()){
        auto card=value.toObject();samples.append(Json{{"cardId",card["id"]},{"deckId",card["deckId"]},{"deckTitle",titles.value(card["deckId"].toString())},{"front",clipText(card["front"].toString(),300)},{"back",clipText(card["back"].toString(),300)}});
        if(samples.size()==5)break;
    }
    QJsonArray launch{"--companion-action=flashcard.openReview","--vault="+id};
    if(!decks.isEmpty())launch.append("--deck="+decks.first().toObject()["id"].toString());
    summary["sampleCards"]=samples;summary["launchArgs"]=launch;
    Json info{{"updatedAt",now()},{"vaultName",QDir(session.folder()).dirName()},{"schedules",schedules},{"flashcards",summary}};
    save("offline-snapshot.json",{{"schemaVersion",1},{"updatedAt",now()},{"activeVaultId",id},{"shareStudySnippets",share()},
        {"executablePath",QCoreApplication::applicationFilePath()},{"vaults",Json{{id,info}}}});
}
