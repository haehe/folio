// QtTest sends events only to this process. All changes use --copy from the synthetic seed.
{
    for(auto work:{QRect(-2560,-200,1707,920),QRect(0,-1440,1536,816),QRect(1920,48,1920,1032),QRect(40,0,960,720)}){
        for(auto offset:{QPoint(-100,100),QPoint(1400,970),QPoint(25,30)}){
            for(auto size:{QSize(1480,950),QSize(760,940),QSize(390,600)}){
                QMargins frame(8,32,8,8);
                auto client=Placement::fit(work,frame,size,offset,false);
                require(work.contains(client.marginsAdded(frame)),"work area escaped");
                require(Placement::fit(work,frame,client.size(),client.marginsAdded(frame).topLeft()-work.topLeft(),false)==client,"frame drift");
            }
        }
    }
    qInfo()<<"PASS 36 work area and frame roundtrips, including negative origins and scaled extents";
    auto dbl=[&](QString id){QTest::mouseDClick(w,Qt::LeftButton,{},point(id));QTest::qWait(400);};
    auto focus=[&](QString id){get(id)->forceActiveFocus();QTest::qWait(100);};
    auto move=[&](QString id){QTest::mouseMove(w,QPoint(120,120));QTest::qWait(120);QTest::mouseMove(w,point(id,.04,.5));QTest::qWait(300);};
    auto latest=[&]{return parts().last().toMap();};
    w->setProperty("dark",true);
    dbl(vec);
    shot("writer-real");require(get("blockView0")->isVisible(),"missing rendered block");
    if(point("writerColor").x()>940)click("wideWriter");shot("writer-wide");
    click("writerColor");shot("writer-color");click("swatch-3");
    click("addTag");type("信号处理");key(Qt::Key_Return);
    click("blockView0");require(get("block0")->hasActiveFocus(),"block click");
    type("系统响应 $x_1$");key(Qt::Key_Return);type("第二块");
    key(Qt::Key_Tab);key(Qt::Key_Return,Qt::ShiftModifier);type("块内编辑");
    shot("writer-editing");key(Qt::Key_Escape);QTest::qWait(350);
    require(get("blockView0")->isVisible(),"Escape should leave source mode");
    require(parts()[3].toMap()["tags"].toStringList().contains("信号处理")&&parts()[3].toMap()["color"]=="blue","metadata save");
    click("closeWriter");QTest::qWait(320);
    require(parts()[3].toMap()["body"].toString().contains("块内编辑"),"lost changed block");
    qInfo()<<"PASS default block preview, edit, indent, tags, color, Esc and flush";
    click("newCard");type("试写");key(Qt::Key_Return);type("测试 [[");
    shot("writer-completion");key(Qt::Key_Escape);key(Qt::Key_S,Qt::ControlModifier);
    require(latest()["title"]=="试写"&&latest()["body"].toString().contains("测试"),"new card save");
    QString math=R"(y[n]-0.9y[n-1]+0.81y[n-2]=0.1x[n-1].)";
    const auto path=QDir("out").absoluteFilePath("transfer.pdf");
    {
        QPdfWriter pdf(path);pdf.setResolution(144);pdf.setPageMargins(QMarginsF(0,0,0,0));
        QPainter paint(&pdf);
        auto graphics=static_cast<Graphics*>(qmlEngine(w)->imageProvider("graphic"));
        QSize extent;
        for(auto formula:{math,QString(R"(\boxed{H(z)=\frac{0.1z^{-1}}{1-0.9z^{-1}+0.81z^{-2}}})"),QString(R"(\sin(x)+y_n^2)")}){
            require(graphics->originalMath(formula),"KaTeX shape unavailable");
        }
        qInfo()<<"PASS KaTeX font paths, script layout, fractions, box";
        auto image=graphics->requestImage("math/333333/"+QUrl::toPercentEncoding(math),&extent,{});
        paint.drawImage(QRectF(.10*pdf.width(),.20*pdf.height(),.80*pdf.width(),.80*pdf.width()*image.height()/image.width()),image);
        pdf.newPage();paint.drawText(90,90,"Synthetic sample");paint.end();
    }
    require(s.apply("document",{{"title","Z-transform"}}),"sample document");
    s.attach(QUrl::fromLocalFile(path));s.go(1);w->setProperty("mode",0);
    require(s.apply("crop",{{"rect",QVariantList{.075,.184,.85,.075}}}),"sample crop");
    auto id=latest()["id"].toString(),aid=latest()["formula"].toMap()["id"].toString();
    QString body=latest()["body"].toString()+"\n"+R"($$(1-0.9z^{-1}+0.81z^{-2})Y(z)=0.1z^{-1}X(z).$$)"+"\n"+R"($$\boxed{H(z)=\frac{0.1z^{-1}}{1-0.9z^{-1}+0.81z^{-2}}=\frac{0.1z}{z^2-0.9z+0.81}}$$)";
    require(s.apply("edit",{{"id",id},{"body",body},{"title","From a difference equation to a transfer function"}}),"sample insert");
    require(s.apply("formula",{{"id",id},{"attachment",aid},{"latex",math}}),"sample promote");
    for(int i=0;i<120&&s.property("queued").toInt()>0;++i)QTest::qWait(100);
    QTest::qWait(400);
    require(QMetaObject::invokeMethod(w,"edit",Q_ARG(QVariant,latest()),Q_ARG(QVariant,QVariant()),Q_ARG(QVariant,QVariant()),Q_ARG(QVariant,QVariant()),Q_ARG(QVariant,QVariant())),"open sample");
    QTest::qWait(450);
    if(s.property("canEditKind").toBool()){
        click("writerKind");click("kind-text");QTest::qWait(860);
        require(latest()["kind"]=="text","write kind");
    }
    shot("writer-equations");
    auto edge=point("writerResize"),wider=QPoint(708,edge.y());
    press(edge,wider);release(wider);
    require(qAbs(point("writerResize").x()-wider.x())<5,"custom writer width");
    move("equation-0");shot("writer-compare");
    click("editHere");type("x_1+y_2");click("confirmFormula");QTest::qWait(320);
    require(latest()["body"].toString().startsWith("$$x_1+y_2$$"),"latex writeback");
    move("equation-0");click("revertHere");QTest::qWait(330);shot("writer-original");
    require(latest()["body"].toString().startsWith("!["),"image restoration");
    move("illustration-0");click("editHere");type(math);click("confirmFormula");QTest::qWait(300);
    w->setProperty("dark",false);shot("writer-paper");w->resize(390,844);shot("writer-small");
    require(get("equation-2")->property("contentWidth").toDouble()>get("equation-2")->width(),"no horizontal scrolling");
    const auto start=point("mathScroll-2",.075,.5);
    QTest::mousePress(w,Qt::LeftButton,{},start);
    for(int dx=10;dx<=90;dx+=10)QTest::mouseMove(w,start+QPoint(dx,0),10);
    QTest::mouseRelease(w,Qt::LeftButton,{},start+QPoint(90,0));
    require(get("equation-2")->property("contentX").toReal()>20,"horizontal scrollbar drag");
    shot("writer-scrolled");
    w->resize(1600,1000);QTest::qWait(350);s.go(2);move("equation-0");click("sourceHere");QTest::qWait(350);
    require(s.reader()["page"]==1&&get("pdfPane")->isVisible(),"return to source");
    if(s.reader()["tracing"].toBool()){
        click("traceReturn");require(s.reader()["page"]==2,"return from source");
    }
    qInfo()<<"PASS formula hover, LaTeX, image, horizontal overflow, PDF source";
    click("pdfOptions");click("popout");QTest::qWait(200);
    bool checked=false;
    for(auto other:QGuiApplication::topLevelWindows())if(other->objectName()=="independentPdf"&&other->isVisible()){
        require(!other->transientParent(),"PDF still owned");
        other->resize(640,720);QTest::qWait(140);
        auto frame=other->geometry();w->resize(1100,740);QTest::qWait(210);
        require(other->geometry()==frame,"detached PDF followed main");
        checked=true;other->close();break;
    }
    QTest::qWait(250);require(checked&&get("pdfPane")->isVisible(),"failed to redock");
    qInfo()<<"PASS PDF independent resize and redock";
    w->resize(1600,1000);QTest::qWait(200);key(Qt::Key_Comma,Qt::ControlModifier);
    shot("prefs-light");w->setProperty("dark",true);shot("prefs-dark");w->resize(390,844);shot("prefs-small");
    click("closePreferences");
    w->resize(1600,1000);QTest::qWait(300);
    if(s.property("canEditKind").toBool()){
        key(Qt::Key_L,Qt::ControlModifier|Qt::ShiftModifier);
        click("studyTab1");click("scheduleTitle");type("草稿回读");
        click("studyTab2");click("cardFront");type("独立闪卡");
        click("closeStudy");QTest::qWait(200);
        click("more");click("open-editOptions");click("draftMenu");shot("draft-shelf");
        require(get("resumeDraft1")->isVisible(),"two drafts not shown");
        click("resumeDraft0");QTest::qWait(230);
        auto first=get("cardFront")->isVisible()?get("cardFront"):get("scheduleTitle");
        require(first->property("text")=="独立闪卡"||first->property("text")=="草稿回读","draft restore");
        click("closeStudy");
        qInfo()<<"PASS two concurrent draft forms and manual restore";
    }
}
