// Fresh synthetic libraries only. Exercises the event order, with no sleeps
// between committing an IME string, closing a popup and opening the next one.
{
    const QString folder=QDir("out").absoluteFilePath("lifecycle");
    require(QDir().mkpath(folder),"test root");
    const auto base=QUrl::fromLocalFile(folder);
    auto pop=w->findChild<QObject*>("editor");
    require(pop,"editor object");
    auto isOpen=[&]{return pop->property("visible").toBool();};
    int closes=0,reloads=0,changes=0;
    QObject events;
    QObject::connect(w,&QQuickWindow::closing,&events,[&]{closes++;});
    QObject::connect(&s,&Session::libraryChanged,&events,[&]{reloads++;});
    QObject::connect(&s,&Session::changed,&events,[&]{changes++;});
    const int rounds=qBound(1,qEnvironmentVariableIntValue("FOLIO_REPEAT_UI"),100);
    auto activate=[&](QString name){
        auto p=point(name);QTest::mouseClick(w,Qt::LeftButton,{},p);
    };
    auto directKey=[&](Qt::Key key,Qt::KeyboardModifiers mods=Qt::NoModifier){
        acceptTestInput();QTest::keyClick(w,key,mods);
    };
    auto enter=[&](const QString &text){
        acceptTestInput();
        auto field=w->activeFocusItem();
        require(field,"no focus");
        QInputMethodEvent ev;ev.setCommitString(text);QCoreApplication::sendEvent(field,&ev);
    };
    auto tick=[](int ms=1){QTest::qWait(ms);};
    auto trace=[&](QString phase){
        qInfo().noquote()<<phase<<"open"<<isOpen()<<"focus"<<(w->activeFocusItem()?w->activeFocusItem()->objectName():"none")
            <<"count"<<parts().size()<<"dirty"<<!s.recoverDraft().isEmpty()<<"stale"<<s.property("stale").toBool()
            <<"changes"<<changes<<"libraries"<<reloads;
    };
    auto reset=[&](int round){
        require(s.manage("new",{},base,QString("cycle%1").arg(round)),"create sample");
        w->setProperty("mode",0);
        tick(15);
    };
    auto saved=[&](int count,QString title,QString body){
        auto list=parts();
        auto last=list.value(count-1).toMap();
        bool ok=!isOpen()&&list.size()==count&&last["title"]==title&&last["body"]==body;
        if(!ok){trace("write error");shot("write-failure");}
        require(ok,"writer result");
        bool found=false;
        const QDir docs(s.folder()+"/documents");
        for(auto f:docs.entryList({"*.md"},QDir::Files)){
            QFile file(docs.filePath(f));if(file.open(QIODevice::ReadOnly)){
                const auto bytes=file.readAll();
                if(bytes.contains(title.toUtf8())&&bytes.contains(body.toUtf8()))found=true;
            }
        }
        require(found,"missing on disk");
    };
    reset(0);
    for(int turn=1;turn<=rounds;++turn){
        auto token=QString("外部观察%1").arg(turn);
        int prior=reloads;
        QFile observer(s.folder()+"/documents/observer.md");
        require(observer.open(QIODevice::WriteOnly|QIODevice::Truncate),"write observer");
        observer.write(("# "+token+"\n\nobserver").toUtf8());observer.close();
        for(int n=0;n<300&&reloads==prior;++n)tick(10);
        require(reloads==prior+1&&s.view()["docs"].toList().size()==2,"watcher reload");
        if(turn%2)activate("newCard");else directKey(Qt::Key_N,Qt::ControlModifier);
        require(isOpen()&&get("titleField")->hasActiveFocus(),"reload lost focus");
        directKey(Qt::Key_Escape);
        if(isOpen())directKey(Qt::Key_Escape);
        tick(10);
        require(!isOpen()&&w->isVisible()&&closes==0&&s.recoverDraft().isEmpty(),"reload exit or stale draft");
    }
    trace("PASS external reload then immediate create and cancel");
    for(int turn=1;turn<=rounds;++turn){
        reset(turn);
        activate("newCard");
        require(isOpen()&&get("titleField")->hasActiveFocus(),"new editor focus");
        enter("起点");directKey(Qt::Key_Return);
        enter("第一行");directKey(Qt::Key_Return);enter("第二行");
        trace("first before save");
        directKey(Qt::Key_S,Qt::ControlModifier);tick(5);
        saved(1,"起点","第一行\n- 第二行");
        activate("newCard");enter("终点");directKey(Qt::Key_Return);
        enter("$$\\alp");tick(25);
        require(get("mathCompletion")->isVisible(),"completion");
        directKey(Qt::Key_Tab);enter("$$");directKey(Qt::Key_Return);enter("结论");
        if(turn%3==0)tick(610);
        if(turn%3==1){
            QWindowSystemInterface::handleFocusWindowChanged<QWindowSystemInterface::SynchronousDelivery>(nullptr);
            tick(8);acceptTestInput();
        }
        trace("second before save");
        if(turn%2){activate("writerMore");tick(40);activate("save");}
        else directKey(Qt::Key_S,Qt::ControlModifier);
        tick(35);trace("second after save");
        saved(2,"终点","$$\\alpha$$\n- 结论");
        require(s.recoverDraft().isEmpty()&&!closes,"leftover draft or close");
        require(s.manage("reload",{},{},{}),"reload saved");tick(5);
        saved(2,"终点","$$\\alpha$$\n- 结论");
    }
    qInfo()<<"PASS two writes, click and Ctrl+S, IME, focus loss, timer and independent disk readback"<<rounds;
    reset(111);
    activate("newCard");
    enter("快速切换");
    activate("writerNew");
    require(s.manage("new",{},base,"next"),"switch at queued callback");
    tick(150);trace("deferred create after library change");
    require(!isOpen()&&parts().isEmpty(),"orphan new editor after switch");
    qInfo()<<"PASS stale new-editor callback ignored";
    activate("newCard");
    auto title=get("titleField");
    require(title->hasActiveFocus(),"focus before composing");
    QInputMethodEvent preedit("shu",{});
    QCoreApplication::sendEvent(title,&preedit);
    require(pop->property("composing").toBool(),"preedit not visible to page");
    directKey(Qt::Key_S,Qt::ControlModifier);
    tick(650);
    require(parts().isEmpty()&&isOpen()&&w->isVisible(),"preedit submitted");
    require(!w->close()&&isOpen()&&w->isVisible(),"close bypassed IME guard");
    enter("书写");directKey(Qt::Key_Return);enter("继续输入");
    directKey(Qt::Key_S,Qt::ControlModifier);tick(40);
    saved(1,"书写","继续输入");
    qInfo()<<"PASS close veto during IME preedit and commit after veto";
}
