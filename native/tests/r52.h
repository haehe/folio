{
    auto original=QUrl::fromLocalFile(s.folder());
    require(s.manage("copy",QUrl::fromLocalFile(QDir("out/seed").absolutePath()),QUrl::fromLocalFile(QDir("out").absolutePath()),{}),"independent R5.2 vault");
    s.select("position-reading");s.go(6);
    w->resize(1600,1000);w->setProperty("mode",0);w->setProperty("folded",false);w->setProperty("reduced",false);
    w->setProperty("dark",false);w->setProperty("manuscript",false);w->setProperty("advanced",false);
    QTest::qWait(470);
    {
        QTemporaryDir bad;
        QFile file(bad.filePath("broken.pdf"));
        require(file.open(QIODevice::WriteOnly)&&file.write("%PDF-1.6\ntruncated")>0,"bad PDF fixture");
        file.close();
        auto initial=s.view();
        expectedFailure="PDF 损坏";s.attach(QUrl::fromLocalFile(file.fileName()));
        require(expectedFailure.isEmpty()&&s.view()==initial&&s.reader()["page"]==6&&s.reader()["count"]==6,"bad PDF detached active source");
        expectedFailure="框选范围超出页面";
        require(!s.apply("crop",{{"rect",QVariantList{.95,.5,.5,.2}}})&&expectedFailure.isEmpty()&&s.view()==initial,"overflowing crop accepted");
    }
    click("pdfOptions");click("continuousMode");QTest::qWait(330);
    auto width=get("flowPage-6")->width();
    for(int i=0;i<3;i++){click("pdfOptions");click("pdfZoomIn");}
    QTest::qWait(300);
    require(get("flowPage-6")->width()>width*1.28&&s.reader()["page"]==6,"continuous zoom capped or lost page");
    shot("r52-continuous");
    click("pdfOptions");click("continuousMode");get("pdfPane")->setProperty("zoom",1.);
    for(int i=0;i<4;i++){
        auto start=point(pic,.36,.25);
        auto end=point(vec,.5,1)+QPoint(0,12+int(get(pic)->height()*.25));
        press(start,end);
        require(displayed()&&group(4).isEmpty(),"repeat preview");
        if(i%2==0)key(Qt::Key_Escape);
        release(end);
        if(i%2){
            require(!group(4).isEmpty()&&group(4)==group(2),"repeat drop");
            click("seam-"+pic);QTest::qWait(280);
            key(Qt::Key_Z,Qt::ControlModifier);key(Qt::Key_Y,Qt::ControlModifier);
        }
        require(group(4).isEmpty()&&!displayed(),"repeat split/cancel");
        QTest::qWait(220);
    }
    qInfo()<<"PASS R5.2 malformed PDF, crop boundaries, continuous zoom, four drags with preview, cancel, join, seam, undo and redo";
    const QVariantMap crop{{"rect",QVariantList{.31,.257,.39,.075}}};
    require(s.apply("crop",crop),"crop during edit");
    auto latest=[&]{return parts().last().toMap();};
    auto formula=[&]{return latest()["formula"].toMap();};
    auto id=latest()["id"].toString(),aid=formula()["id"].toString();
    auto body="前言\n  - "+latest()["body"].toString()+"\n结尾";
    require(s.apply("edit",{{"id",id},{"title","校对"},{"body",body}}),"change OCR line");
    require(s.apply("create",{{"title","临时碎片"},{"body","不应丢失"}}),"create while queued");
    s.undo(false);
    auto waitWorker=[&]{for(int i=0;i<500&&s.queued();++i)QTest::qWait(100);require(!s.queued(),"OCR timeout");};
    waitWorker();
    qInfo()<<"R5.2 OCR status"<<formula()["ocrStatus"]<<"redo retained"<<s.view()["canRedo"];
    require(s.view()["canRedo"].toBool()&&latest()["body"]==body,"OCR broke redo or overwritten edit");
    s.undo(true);require(latest()["body"]=="不应丢失","redo after OCR");s.undo(false);
    if(s.ocrAvailable())require(formula()["ocrStatus"]=="ready","lost OCR after undo");
    QTest::qWait(420);w->grabWindow();QTest::qWait(310);
    qInfo()<<"review"<<point("review-"+id)<<"hover popup"<<w->findChild<QObject*>("formulaCompare")->property("visible");
    auto tools=get("boardTools");
    auto overlapped=[&]{return tools->isVisible()&&tools->contains(tools->mapFromScene(point("review-"+id)));};
    if(overlapped()){
        shot("r52-review-occluded");
        // The toolbar is fixed in the viewport. Scroll the partially visible
        // card before clicking its review control, as on a real canvas.
        auto pos=point("board",.68,.72);
        QTest::mouseMove(w,pos,20);
        for(int step=0;step<3;++step){
            QWheelEvent wheel(pos,w->mapToGlobal(pos),{},QPoint(0,-120),Qt::NoButton,Qt::NoModifier,Qt::NoScrollPhase,false);
            wheel.setTimestamp(20000+step*100);
            QCoreApplication::sendEvent(w,&wheel);QTest::qWait(100);
            qInfo()<<"wheel"<<pos<<step<<wheel.isAccepted()<<point("review-"+id)<<get("board")->property("maxY");
        }
        QTest::qWait(440);
        require(!overlapped(),"formula control still behind floating toolbar after scroll");
    }
    shot("r52-review-before");
    get("review-"+id)->forceActiveFocus(Qt::TabFocusReason);QTest::qWait(180);
    require(!overlapped(),"tab focus behind toolbar");click("review-"+id);
    if(!lookup(w->contentItem(),"candidate")){shot("r52-review-failure");require(false,"review did not open");}
    click("candidate");type("x=12");key(Qt::Key_Escape);
    require(get("candidate")->isVisible()&&get("candidate")->property("text")=="x=12","Escape erased edited candidate");
    require(!w->close()&&w->isVisible(),"Close erased edited candidate");
    shot("r52-draft");
    click("confirmFormula");
    require(latest()["body"]=="前言\n  - $$x=12$$\n结尾","formula review lost list structure");
    if(s.ocrAvailable()){
        s.recognize(aid);
        require(s.apply("formula",{{"id",id},{"attachment",aid},{"latex","y=42"}}),"manual edit in flight");
        waitWorker();
        require(formula()["candidateLatex"]=="y=42"&&latest()["body"]=="前言\n  - $$y=42$$\n结尾","late result displaced manual formula");
    }
    qInfo()<<"PASS R5.2 OCR vs source edits, undo, redo, dirty close and confirmation"<<s.ocrAvailable();
    require(s.apply("formula",{{"id",id},{"attachment",aid},{"latex",""}}),"image restore");
    w->setProperty("advanced",true);
    auto desk=get("board");QTest::qWait(270);
    for(bool scatter:{false,true}){
        w->setProperty("scatter",scatter);QTest::qWait(300);
        auto initial=s.view();
        for(int i=0;i<12;++i){
            for(double z:{.45,.50,.54,.55,.47}){
                desk->setProperty("zoom",z);
                require(desk->property("semantic").toBool()==(z==.45||z==.50||z==.54),"semantic threshold");
            }
        }
        desk->setProperty("zoom",.42);QTest::qWait(260);
        require(get("thumb-"+id)->isVisible()&&get("thumb-"+id)->height()==118&&get("thumb-"+id)->property("status")==1,"image hidden at semantic zoom");
        if(scatter)shot("r52-semantic");
        desk->setProperty("zoom",1.);QTest::qWait(210);
        require(initial==s.view(),"zoom modified library");
    }
    qInfo()<<"PASS R5.2 120 zoom transitions, hysteresis in both modes, thumbnails, unchanged state";
    w->setProperty("advanced",false);
    {
        QTemporaryDir folder;
        const auto path=folio::Vault::create(folder.path(),"多行校对");
        folio::Vault isolated(path);
        auto base=isolated.load(),lib=base;
        auto first=formula()["cropAsset"].toString();
        QFile file(s.asset(first).toLocalFile());
        require(file.open(QIODevice::ReadOnly),"open first formula");
        first=isolated.putPng(file.readAll());
        QImage capture(120,40,QImage::Format_RGB32);capture.fill(Qt::white);
        QByteArray bytes;QBuffer buf(&bytes);buf.open(QIODevice::WriteOnly);capture.save(&buf,"PNG");
        auto second=isolated.putPng(bytes);
        auto originalBody="![]("+first+")\n中间保留\n  1. ![]("+second+")";
        auto pid=lib.create(lib.order().first(),"两行公式",originalBody,"image");
        lib.formula(pid,second,{});lib.formula(pid,first,{});
        isolated.save(base,lib);
        auto url=QUrl::fromLocalFile(path);
        require(s.manage("open",url,{},{}),"open multiple");
        w->setProperty("mode",0);desk->setProperty("zoom",1.);QTest::qWait(450);
        click("review-"+pid);
        auto choice=get("formulaChoice");
        require(choice->isVisible()&&choice->property("count")==2,"multi formula choice");
        choice->forceActiveFocus();key(Qt::Key_Down);click("candidate");type("z=3");
        require(!choice->isEnabled()&&choice->property("currentIndex")==1,"disabled dirty switch");
        shot("r52-multiple");click("confirmFormula");
        require(s.manage("open",url,{},{}),"reopen multi");
        require(latest()["body"]=="![]("+first+")\n中间保留\n  1. $$z=3$$"&&latest()["formulas"].toList().size()==2,"wrong attachment edited");
        QTest::qWait(300);
        QTest::mouseDClick(w,Qt::LeftButton,{},point(pid,.33,.27));QTest::qWait(300);
        click("titleField");type("不能删除这份草稿");click("removeCard");
        require(get("titleField")->isVisible()&&get("titleField")->property("text")=="不能删除这份草稿","delete dropped edit");
        click("cancelEdit");click("discardWriter");
        qInfo()<<"PASS R5.2 switch second formula, dirty guard, save and reopen, delete while editing";
        require(s.manage("open",original,{},{}),"restore original test copy");
    }
}
