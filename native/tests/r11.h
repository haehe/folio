{
    QTemporaryDir extra(QDir("out").absoluteFilePath("inspect-XXXXXX"));
    auto previous=QUrl::fromLocalFile(s.folder());
    auto base=QUrl::fromLocalFile(extra.path());
    require(s.manage("new",{},base,"画布组合"),"test vault");
    w->resize(1600,1000);w->setProperty("mode",0);w->setProperty("advanced",false);w->setProperty("dark",false);
    QTest::qWait(300);
    require(s.apply("create",{{"title","来源"},{"body","第一句\n第二句\n第三句\n第四句"},{"position",QVariantMap{{"x",118},{"y",154}}}}),"source");
    auto source=parts().first().toMap()["id"].toString();
    click("newCard");type("目标");click("bodyField");type("保留首行\n拖到第二行\n保留末行");QTest::qWait(820);
    auto target=parts().last().toMap()["id"].toString();
    auto drop=get("bodyField")->mapToScene(QPointF(32,39)).toPoint();
    press(point(source,.45,.35),drop);shot("r11-row-preview");release(drop);
    auto rows=parts().last().toMap()["rows"].toList();
    qInfo()<<"R11 drop row"<<rows.size()<<rows.value(0).toMap()["line"];
    require(rows.size()==1&&rows[0].toMap()["line"]==1,"writer row drop");
    click("outline");QTest::qWait(350);
    auto blockDrop=point("block2",.3,.5);
    press(point(source,.45,.35),blockDrop);shot("ui-row-block");release(blockDrop);
    auto blockRows=parts().last().toMap()["rows"].toList();
    require(blockRows.size()==2&&blockRows.last().toMap()["line"]==2,"block row drop");
    s.undo(false);QTest::qWait(280);
    click("save");
    require(s.apply("move",{{"id",target},{"x",680},{"y",220}}),"room for ports");
    w->setProperty("advanced",true);
    auto desk=get("board");
    for(bool scatter:{true,false}){
        w->setProperty("scatter",scatter);desk->setProperty("zoom",1.0);QTest::qWait(380);
        auto a=point(source),b=a+QPoint(50,42);
        press(a,b);release(b);
        require((point(source)-b).manhattanLength()<5,"canvas drop");
        for(auto key:{source,target}){
            auto at=point(key,.43,.53);auto local=desk->mapFromScene(at);
            for(double scale:{.44,.55,1.}){
                require(QMetaObject::invokeMethod(desk,"resizeZoom",Q_ARG(QVariant,scale),Q_ARG(QVariant,local.x()),Q_ARG(QVariant,local.y())),"zoom call");
                QTest::qWait(280);
                auto delta=point(key,.43,.53)-at;
                qInfo()<<"anchor"<<scatter<<scale<<delta;
                require(delta.manhattanLength()<=4,"semantic cursor drift");
            }
        }
        for(auto port:{0,1,2,3}){
            desk->setProperty("selected",source);QTest::qWait(80);
            auto name="port-"+QString::number(port)+"-"+source;
            if(scatter){require(!lookup(w->contentItem(),name),"scatter port");continue;}
            auto dst=point(target);
            press(point(name),dst);release(dst);
            if(!port)require(!group(0).isEmpty()&&group(0)==group(1),"top join");
            else require(s.view()["links"].toList().at(0).toMap()["kind"]==(port==2?"derive":"hierarchy"),"wrong port link");
            s.undo(false);QTest::qWait(300);
        }
    }
    qInfo()<<"PASS R11 drag into second writer line, scatter, knowledge drop, four ports and undo";
    w->setProperty("advanced",false);QTest::qWait(400);
    click("newCard");type("推导练习");click("bodyField");type("$$\\frac{a+b}{c}+d$$");click("derive");
    auto end=point("term0-0-num0",.9,.5);
    press(point("term0-2"),end);release(end);
    auto latex=[&](){return get("latexSource")->property("text").toString().remove(" ");};
    qInfo()<<"move in"<<latex();
    require(latex().contains("d")&&latex().indexOf("d")<latex().lastIndexOf("c"),"into numerator");
    click("undoStep");
    end=point("term0-2",.8,.5);press(point("term0-0-num2"),end);release(end);
    qInfo()<<"move out"<<latex();
    require(latex()=="\\frac{a}{c}+d+\\frac{b}{c}","out of numerator");
    shot("r11-nested");click("acceptProof");click("save");
    qInfo()<<"PASS R11 nested term in and out, equation source and write";
    require(s.manage("copy",QUrl::fromLocalFile(QDir("out/seed").absolutePath()),base,{}),"test PDF");
    s.select("position-reading");s.go(6);w->setProperty("mode",0);QTest::qWait(400);
    click("pdfOptions");click("cropMode");
    auto a=point("pdfPage",.31,.257),b=point("pdfPage",.70,.332);
    auto n=parts().size();
    QTest::mousePress(w,Qt::LeftButton,Qt::ShiftModifier,a);
    QTest::mouseMove(w,b,25);QTest::mouseRelease(w,Qt::LeftButton,Qt::ShiftModifier,b);QTest::qWait(240);
    auto chart=s.property("clipboard").toString();
    require(chart.startsWith("![](")&&parts().size()==n,"shift copy");
    click("pdfOptions");click("toggleStream");
    s.setProperty("autoPromote",true);s.setProperty("backend","directml");
    press(a,b);release(b);for(int k=0;k<500&&s.queued();++k)QTest::qWait(100);
    auto last=parts().last().toMap();auto attachment=last["formula"].toMap();
    qInfo()<<"stream result"<<n<<parts().size()<<attachment.keys()<<last["body"].toString().left(90);
    require(parts().size()==n+1&&!attachment.isEmpty()&&last["body"]!=chart,"stream crop");
    require(attachment["displayMode"]==(s.ocrAvailable()?"latex":"image"),"auto promote");
    if(s.ocrAvailable()){
        auto check=last["body"].toString();
        s.undo(false);s.undo(true);
        require(parts().last().toMap()["body"]==check,"promoted redo");
    }
    if(s.ocrAvailable()){
        require(s.apply("crop",{{"rect",QVariantList{.31,.257,.39,.075}},{"fit",true},{"copyOnly",true}}),"copy for pending");
        s.copyText("another selection");
        for(int k=0;k<500&&s.queued();++k)QTest::qWait(100);
        require(s.property("clipboard")=="another selection","late recognition clobbered clipboard");
        require(s.apply("crop",{{"rect",QVariantList{.31,.257,.39,.075}},{"copyOnly",true}}),"copy again");
        for(int k=0;k<500&&s.queued();++k)QTest::qWait(100);
        auto math=s.property("clipboard").toString();
        require(math.startsWith("$$ ")&&s.apply("create",{{"title","粘贴转正"},{"body",math}}),"clipboard promotion");
        require(parts().last().toMap()["formula"].toMap()["displayMode"]=="latex","LaTeX binding");
    }
    s.setProperty("autoPromote",false);s.setProperty("backend","auto");
    qInfo()<<"PASS R11 Shift chart, crop, auto promotion or image fallback, redo"<<attachment["displayMode"];
    require(s.manage("open",previous,{},{}),"test restore");
}
