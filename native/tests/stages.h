{
    const auto prior=QUrl::fromLocalFile(s.folder());
    QTemporaryDir independent(QDir("out").absoluteFilePath("QA-XXXXXX"));
    independent.setAutoRemove(false); // Preserve the active files if an assertion throws.
    require(s.manage("copy",QUrl::fromLocalFile(QDir("out/seed").absolutePath()),QUrl::fromLocalFile(independent.path()),{}),"stage sample");
    w->resize(1600,1000);s.select("position-reading");s.go(6);
    w->setProperty("mode",0);w->setProperty("advanced",false);w->setProperty("dark",false);
    QTest::qWait(500);
    const auto before=parts().size();
    click("newCard");type("自动写回");QTest::qWait(730);
    require(parts().size()==before+1,"valid title did not create");
    click("swatch-3");click("bodyField");type("保留首行\n指定行\n[[位置");shot("r6-writer");
    key(Qt::Key_Escape);QTest::qWait(760);
    require(parts().last().toMap()["color"]=="blue"&&parts().last().toMap()["body"].toString().contains("指定行"),"auto write");
    click("save");s.undo(false);require(parts().size()==before,"live updates not one undo");s.undo(true);
    require(s.manage("reload",{},{},{}),"reload R6");QTest::qWait(360);
    require(parts().size()==before+1&&s.recoverDraft().isEmpty(),"live reload");
    click("newCard");click("bodyField");type("尚未命名");require(s.recoverDraft()["body"]=="尚未命名","no draft");
    click("cancelEdit");click("discardWriter");require(s.recoverDraft().isEmpty(),"discard retained draft");
    {
        QFile other(s.folder()+"/.chenxi/native-draft.json");
        const auto externalDraft=QJsonDocument::fromVariant(QVariantMap{{"doc",s.view()["id"]},{"body","外部输入"}}).toJson();
        require(other.open(QIODevice::WriteOnly)&&other.write(externalDraft)==externalDraft.size(),"concurrent draft");other.close();
        for(auto action:{QVariantMap{{"doc",s.view()["id"]}},QVariantMap{}}){
            expectedFailure="另一窗口";
            require(!s.draft(action)&&expectedFailure.isEmpty(),"draft overwrite");
        }
        require(s.recoverDraft()["body"]=="外部输入"&&s.draft({}),"re-read pending copy");
        qInfo()<<"PASS changed draft protected against both overwrite and discard";
    }
    qInfo()<<"PASS R6 live title, coalesced undo redo, body, color, durable draft and reload";
    auto dragPdf=[&](QString page){
        auto a=point(page,.08,.052),b=point(page,.64,.098);press(a,b);release(b);
    };
    get("pdfPane")->setProperty("zoom",1.0);
    s.go(6);QTest::qWait(300);
    dragPdf("pdfPage");
    require(!s.property("clipboard").toString().isEmpty()&&parts().size()==before+1,"PDF auto copy");
    auto dst=point("board",.65,.53);
    auto traceDrop=[&](const QString &phase){
        auto source=lookup(w->contentItem(),"dragSelection");
        auto pdf=get("pdfPane");
        qInfo()<<"stage drop"<<phase<<"window"<<w->isActive()<<"source"<<(source&&source->isVisible())
               <<"pressed"<<(source&&source->property("pressed").toBool())
               <<"page"<<s.reader()["page"]<<"marked"<<pdf->property("markedPage")
               <<"type"<<pdf->property("clipType")<<"target"<<dst<<"count"<<parts().size();
    };
    acceptTestInput();
    traceDrop("selection");
    press(point("dragSelection"),dst);traceDrop("dragging");release(dst);
    traceDrop("release");
    if(parts().size()!=before+2)shot("failed-pdf-drop");
    require(parts().size()==before+2,"drop PDF");
    click("pdfOptions");click("toggleStream");click("pdfOptions");click("continuousMode");QTest::qWait(350);
    dragPdf("flowPage-6");dragPdf("flowPage-6");
    require(parts().size()==before+4&&!group(before+2).isEmpty()&&group(before+2)==group(before+3),"flow stream");
    shot("r7-stream");
    click("pdfOptions");click("toggleStream");click("pdfOptions");click("continuousMode");
    QVariantList rect{.31,.257,.39,.075};
    require(s.apply("crop",{{"rect",rect},{"fit",true},{"copyOnly",true}}),"fit copy");
    auto md=s.property("clipboard").toString();
    require(md.startsWith("![](")&&s.apply("create",{{"title","回绑"},{"body","  - "+md}}),"paste");
    for(int n=0;n<500&&s.queued();n++)QTest::qWait(100);
    const auto fa=parts().last().toMap()["formula"].toMap();
    require(!fa.isEmpty()&&fa["ocrStatus"]==(s.ocrAvailable()?"ready":"failed"),"clipboard attachment");
    qInfo()<<"PASS R7 PDF copy, canvas drop, continuous view, auto join, fit and paste binding"<<fa["ocrStatus"];
    auto incomingPath=folio::Vault::create(independent.path(),"incoming");
    folio::Vault incoming(incomingPath);
    auto blank=incoming.load(),notes=blank;
    auto id=notes.order().first();notes.create(id,"导入正文","![](assets/rotation-steps.svg)","image");
    incoming.save(blank,notes);
    QFile asset(incomingPath+"/assets/rotation-steps.svg");
    require(asset.open(QIODevice::WriteOnly)&&asset.write("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"20\" height=\"20\"><circle cx=\"10\" cy=\"10\" r=\"6\"/></svg>")>6,"collision asset");asset.close();
    auto bundle=QUrl::fromLocalFile(incoming.exportBundle(independent.path()));
    auto preview=s.previewBundle(bundle);qInfo()<<"plan"<<preview;
    const auto total=s.view()["docs"].toList().size();
    QFile changed(bundle.toLocalFile());require(changed.open(QIODevice::ReadOnly),"read preview");
    auto original=changed.readAll();changed.close();
    auto writePackage=[&](QByteArray bytes){
        require(changed.open(QIODevice::WriteOnly)&&changed.write(bytes)==bytes.size(),"rewrite test package");changed.close();
    };
    writePackage(original+" ");
    expectedFailure="数据包已变";
    require(!s.useBundle(bundle,false,preview["fingerprint"].toString())&&expectedFailure.isEmpty(),"preview drift ignored");
    const auto importBase=QUrl::fromLocalFile(independent.path());
    auto rejectImport=[&](QString reason,QString fingerprint){
        const auto old=s.folder();
        expectedFailure=reason;
        require(!s.manage("import",bundle,importBase,"应拒绝",fingerprint)&&expectedFailure.isEmpty()
            &&s.folder()==old&&!QFileInfo::exists(independent.path()+"/应拒绝"),"new library bypassed validation");
    };
    rejectImport("数据包已变",preview["fingerprint"].toString());
    auto missing=QJsonDocument::fromJson(original).object();missing.remove("assets");writePackage(QJsonDocument(missing).toJson());
    auto absent=s.previewBundle(bundle);
    require(absent["missing"].toStringList().contains("assets/rotation-steps.svg"),"missing asset not detected");
    expectedFailure="附件缺失";
    require(!s.useBundle(bundle,false,absent["fingerprint"].toString())&&expectedFailure.isEmpty(),"missing file accepted");
    rejectImport("附件缺失",absent["fingerprint"].toString());
    rejectImport("附件缺失",{});
    require(s.view()["docs"].toList().size()==total,"damaged bundle modified vault");writePackage(original);
    qInfo()<<"PASS R8 preview drift and missing asset rejected, including import as new with local filename collision";
    require(preview["conflicts"].toInt()==1&&s.useBundle(bundle,false,preview["fingerprint"].toString()),"merge");
    auto mergedCount=s.view()["docs"].toList().size();
    qInfo()<<"merge count"<<total<<mergedCount;
    require(mergedCount==total+1+preview["derivedConcepts"].toInt()&&preview["derivedConcepts"].toInt()==2,"merged doc count");
    auto repl=s.previewBundle(bundle,true);
    require(s.useBundle(bundle,true,repl["fingerprint"].toString())&&s.view()["docs"].toList().size()==1,"replace");
    require(parts().first().toMap()["body"].toString().contains("import-"),"asset rename");
    s.undo(false);require(s.view()["docs"].toList().size()==mergedCount,"undo replace");
    qInfo()<<"PASS R8 import preview, collision remap, merge, replace, backup and undo";
    key(Qt::Key_L,Qt::ControlModifier|Qt::ShiftModifier);QTest::qWait(200);
    click("studyGoal");type("推导公式");click("startFocus");click("pauseFocus");
    require(get("pauseFocus")->property("text")=="继续","pause");shot("r9-focus");click("endFocus");
    click("studyTab1");click("scheduleTitle");type("同步日程");click("addSchedule");
    require(s.study()["events"].toList().size()==1,"schedule UI");
    click("studyTab2");click("deckName");type("线代");click("addDeck");
    click("cardFront");type("正面");click("cardBack");type("答案");click("addFlash");click("revealQuiz");
    shot("r9-review");w->resize(390,844);w->setProperty("dark",true);shot("r11-small-review");
    w->resize(1600,1000);w->setProperty("dark",false);QTest::qWait(300);click("grade2");
    require(s.study()["due"].toList().isEmpty()&&s.study()["cards"].toList().first().toMap()["reps"]==1,"SRS");click("closeStudy");
    auto deck=s.study()["decks"].toList().first().toMap()["id"].toString();
    require(s.learn("addFlashcard",{QVariantMap{{"deckId",deck},{"front","待抽查"},{"back","测试答案"}}}),"quiz");
    auto sid=s.study()["events"].toList().first().toMap()["id"].toString();
    Companion local(s,independent.filePath("companion"));local.enable(true);
    {
        auto doc=s.view()["id"].toString();
        QVariantMap payload;
        QStringList args{"Folio.exe","--companion-action=document.open","--vault="+local.vaultId()};
        require(Companion::wakeup(args,payload).isEmpty(),"missing doc");
        args.append("--doc="+doc);
        require(Companion::wakeup(args,payload)==s.folder()&&payload["documentId"]==doc,"document wakeup");
        args.append("--doc="+doc);
        require(Companion::wakeup(args,payload).isEmpty(),"ambiguous doc");
        qInfo()<<"PASS registered vault document wakeup, missing and duplicate doc rejected";
    }
    QTcpSocket sock;sock.connectToHost(QHostAddress::LocalHost,local.port());QTest::qWait(120);
    auto request=[&](QString type,folio::Json payload={}){
        sock.write(QJsonDocument(folio::Json{{"type",type},{"kind","request"},{"id","test"},{"payload",payload}}).toJson(QJsonDocument::Compact)+"\n");
        QTest::qWait(200);
        while(sock.canReadLine()){
            auto msg=QJsonDocument::fromJson(sock.readLine()).object();if(msg["replyTo"]=="test")return msg["payload"].toObject();
        }
        return folio::Json{};
    };
    require(request("schedule.complete")["error"].toObject()["code"]=="UNAUTHORIZED","auth");
    request("auth.hello",{{"clientId","isolated"}});require(!local.request().isEmpty(),"pairing");local.pair(true);QTest::qWait(100);
    require(local.online()&&!request("flashcard.quiz.request")["ok"].toBool(),"snippet privacy");
    local.sharing(true);
    auto quiz=request("flashcard.quiz.request")["data"].toObject();

    require(quiz["front"]=="待抽查"&&request("flashcard.quiz.rate",{{"cardId",quiz["cardId"]},{"rating","easy"}})["ok"].toBool(),"quiz protocol");
    require(request("schedule.snooze",{{"scheduleId",sid},{"minutes",10}})["ok"].toBool()&&request("schedule.complete",{{"scheduleId",sid},{"completed",true}})["ok"].toBool(),"schedule protocol");
    local.sharing(false);local.push();local.revoke("isolated");local.enable(false);
    QFile snapshot(independent.filePath("companion/offline-snapshot.json"));
    require(snapshot.open(QIODevice::ReadOnly)&&!snapshot.readAll().contains("测试答案"),"offline privacy");snapshot.close();
    require(s.manage("reload",{},{},{})&&s.study()["events"].toList().first().toMap()["completed"].toBool()&&s.study()["due"].toList().isEmpty(),"study reload");
    qInfo()<<"PASS R9 focus pause, goal, schedule, deck, SRS, loopback auth, opt-in quiz, rate, snooze, completion and offline privacy";
    key(Qt::Key_Comma,Qt::ControlModifier);QTest::qWait(240);
    click("settingTab1");click("wideSpacing");shot("r10-settings");
    click("settingTab4");click("pluginEnabled");click("pluginStats");QTest::qWait(100);
    require(get("pluginOutput")->property("text").toString().contains("碎片"),"plugin action");
    click("pluginPanel");QTest::qWait(430);
    require(get("panelResult")->property("text").toString().contains("碎片"),"sidebar stats");
    shot("r10-panel");key(Qt::Key_Comma,Qt::ControlModifier);QTest::qWait(250);
    click("settingTab4");click("pluginEnabled");click("settingTab5");shot("r10-version");click("closePreferences");
    auto manager=qmlEngine(w); // location of the actual runtime services is the root context
    auto update=qobject_cast<Services*>(manager->rootContext()->contextProperty("services").value<QObject*>());
    QVariantList releases{QVariantMap{{"tag_name","v0.7.1-beta.2"}},QVariantMap{{"tag_name","v0.7.0"}},QVariantMap{{"tag_name","v5.0.0"},{"draft",true}}};
    require(update&&!update->changelog().isEmpty()&&update->evaluate(releases,false)&&!update->property("info").toMap()["newer"].toBool(),"stable selection");
    require(update->evaluate(releases,true)&&update->property("info").toMap()["newer"].toBool(),"preview selection");
    {
        // Deliver bytes only from the test folder, even on fallback. Exercise the production request slots.
        struct LocalNetwork final:QNetworkAccessManager{
            QString base;bool damaged=true;QStringList hosts;
            QNetworkReply *createRequest(Operation op,const QNetworkRequest &request,QIODevice *data)override{
                hosts<<request.url().host();
                auto name=request.url().fileName();
                auto f=name=="releases"?base+"/releases.json":damaged?base+"/damage.dat":QCoreApplication::applicationDirPath()+"/ocr/"+name;
                return QNetworkAccessManager::createRequest(op,QNetworkRequest(QUrl::fromLocalFile(f)),data);
            }
        } fake;
        fake.base=independent.path();
        QFile payload(fake.base+"/releases.json"),broken(fake.base+"/damage.dat");
        require(payload.open(QIODevice::WriteOnly)&&payload.write(QJsonDocument::fromVariant(releases).toJson())>0,"release fixture");payload.close();
        require(broken.open(QIODevice::WriteOnly)&&broken.write("bad")==3,"checksum fixture");broken.close();
        auto rules=manager->rootContext()->contextProperty("author").value<Author*>();
        require(rules,"rules");
        auto dest=fake.base+"/downloads";
        Services isolated(s,*rules,&fake,dest);
        auto settle=[&]{for(int i=0;isolated.busy()&&i<1200;i++)QTest::qWait(12);require(!isolated.busy(),"transfer timeout");};
        isolated.check(true,"http://invalid.invalid");require(fake.hosts.isEmpty(),"invalid mirror contacted");
        isolated.check(true,"https://mirror.invalid");settle();
        require(fake.hosts==QStringList{"mirror.invalid"}&&isolated.property("info").toMap()["version"]=="0.7.1-beta.2","release request");
        if(isolated.worker()){
            auto before=s.property("modelFolder").toString();
            isolated.fetch(true);settle();
            require(isolated.property("progress").toString().contains("校验失败")&&!QFileInfo::exists(dest)&&s.property("modelFolder")==before,"bad model accepted");
            fake.damaged=false;isolated.fetch(false);settle();
            require(QDir(s.property("modelFolder").toString())==QDir(dest)&&s.ocrAvailable()&&s.chooseModel({}),"verified model setup");
            qInfo()<<"PASS R7 models through local network fixture, reject checksum, verify three real files and restore";
        }
        qInfo()<<"PASS R10 offline replies through updater, rejected insecure mirror, prerelease version and no external connection";
    }
    qInfo()<<"PASS R10 settings, spacing, registry activation and disposal, command, changelog, mock update draft and prerelease";
    require(s.manage("open",prior,{},{}),"return to stage source");
    independent.setAutoRemove(true);
}
