{
    const int step=qEnvironmentVariableIntValue("FOLIO_DRAFT_STEP");
    qInfo()<<"v0.7.0 isolated restart phase"<<step;
    auto val=[&](QString field){return get(field)->property("text").toString();};
    auto first=[&]{return parts().value(0).toMap();};
    auto doc=[&](QString title){
        for(const auto &v:s.view()["docs"].toList())if(v.toMap()["title"]==title)return v.toMap()["id"].toString();
        return QString{};
    };
    auto interrupted=[&](QString mode){
        require(s.recoverDraft()["mode"]==mode,"durable checkpoint "+mode);
        qInfo()<<"PASS pending draft on disk, leaving without closing editor"<<mode;
    };
    QTest::qWait(350);
    if(step==1){
        require(s.apply("document",{{"title","离散卷积"},{"concept",true},{"body","第一行\n\n第二行\n第三行\n第四行"}}),"make concept");
        require(s.apply("create",{{"title","数值分析"},{"body","取样与平移"}}),"make sheet");
        require(s.apply("document",{{"title","验收笔记"}}),"make article");
        w->setProperty("mode",0);QTest::qWait(360);
        click("newCard");type("双链");click("bodyField");type("[[离散卷积");
        auto assist=get("mathCompletion");
        require(assist->property("linking").toBool()&&assist->isVisible(),"global lookup");
        key(Qt::Key_Down);require(assist->property("pick").toInt()==1,"down");
        key(Qt::Key_Up);require(assist->property("pick").toInt()==0,"up");
        type("[[数值分");shot("search");key(Qt::Key_Return);
        require(val("bodyField")=="[[离散卷积#数值分析]]","sense insert");
        type("[[离散卷积]] 后文\n[[离散卷积#多维");key(Qt::Key_Return);
        require(val("bodyField").endsWith("[[离散卷积#多维]]"),"create sense");
        click("save");w->setProperty("advanced",true);w->setProperty("scatter",true);QTest::qWait(550);
        auto id=first()["id"].toString(),line="line-"+id+"-0";
        auto token=point(line,.045,.5);
        QTest::mouseMove(w,token);QTest::qWait(100);
        auto tip=get("conceptPreview");
        if(!tip->isVisible()){qInfo()<<"hover at"<<token<<get(line)->size();shot("hover-miss");}
        require(tip->isVisible()&&!tip->isEnabled(),"pointer preview");
        require(val("conceptPreviewBody")=="第一行\n第二行\n第三行","three nonempty preview lines");
        shot("hover");QTest::mouseMove(w,point(line,.8,.5));
        require(!tip->isVisible()&&val("conceptPreviewBody").isEmpty(),"preview lingered");
        QTest::mouseMove(w,token);QTest::mouseClick(w,Qt::LeftButton,{},token);QTest::qWait(400);
        qInfo()<<"after click"<<s.view()["title"]<<parts().size();
        require(s.view()["title"]=="离散卷积"&&parts().size()==3&&!tip->isVisible(),"link activation, stale popup or sheet creation");
        qInfo()<<"PASS [[ search, arrow selection, Enter sense creation, pointer hover and immediate leave, portal and navigation";
        click("editSheet");type("中断前的义项正文");
        require(s.recoverDraft()["body"].toString().contains("中断前的义项正文")&&first()["body"].toString().startsWith("第一行"),"sheet marked without write");
        interrupted("sheet");
    }else if(step==2){
        require(val("bodyField").contains("中断前的义项正文")&&first()["body"].toString().startsWith("第一行"),"sheet resume");
        shot("recover-sheet");click("save");QTest::qWait(300);
        require(s.recoverDraft().isEmpty()&&parts().size()==3&&first()["body"].toString().contains("中断前的义项正文"),"save sheet created duplicate");
        s.select(doc("验收笔记"));auto sid=first()["sid"];
        require(s.apply("document",{{"title","出处"}})&&s.apply("reference",{{"sid",sid}}),"reference");
        w->setProperty("mode",0);QTest::qWait(330);
        auto id=first()["id"].toString();
        click("readingTab");QTest::qWait(300);click("readDetails-"+id);
        get("detailSlice")->forceActiveFocus();key(Qt::Key_Down);
        click("detailMemo");type("只在这里保留");
        require(s.recoverDraft()["line"].toInt()==0&&s.recoverDraft()["context"]=="只在这里保留","memo and selected row");
        interrupted("reference");
    }else if(step==3){
        require(val("contextField")=="只在这里保留"&&get("bodyField")->property("readOnly").toBool(),"reference resume");
        click("save");require(s.recoverDraft().isEmpty()&&first()["context"]=="只在这里保留"&&first()["sliceLine"]==0,"reference save");
        s.select("position-reading");s.go(6);w->setProperty("mode",0);
        require(s.apply("crop",{{"rect",QVariantList{.31,.257,.39,.075}}}),"crop");
        for(int i=0;s.queued()&&i<500;i++)QTest::qWait(100);
        require(!s.queued(),"OCR wait");QTest::qWait(600);
        click("review-"+parts().last().toMap()["id"].toString());click("candidate");type("x=373");
        require(s.recoverDraft()["latex"]=="x=373","formula checkpoint");interrupted("review");
    }else if(step==4){
        require(val("candidate")=="x=373","review resume");click("confirmFormula");
        require(s.recoverDraft().isEmpty()&&parts().last().toMap()["body"]=="$$x=373$$","confirm after resume");
        s.select(doc("验收笔记"));w->setProperty("mode",0);w->setProperty("advanced",true);w->setProperty("scatter",false);QTest::qWait(460);
        click("toggleShelf");click("stageAll");require(first()["knowledgeStaged"].toBool(),"stage all");
        shot("staging");click("releaseAll");require(!first()["knowledgeStaged"].toBool(),"release all");
        click("toggleShelf");s.select(doc("离散卷积"));w->setProperty("mode",1);QTest::qWait(350);
        click("sheetTab0");click("editSheet");type("草稿与来源冲突");
        interrupted("sheet");
        require(s.apply("edit",{{"id",first()["id"]},{"title","离散卷积"},{"body","另一个编辑者已保存"}}),"simulate edit after checkpoint");
    }else if(step==5){
        require(val("bodyField").contains("草稿与来源冲突")&&first()["body"]=="另一个编辑者已保存","source drift");
        require(!lookup(w->contentItem(),"removeCard")||!get("removeCard")->isVisible(),"stale draft overwrites owner");
        click("titleField");type("恢复副本");click("save");
        require(s.recoverDraft().isEmpty()&&first()["body"]=="另一个编辑者已保存"&&parts().size()==4,"restore isolated copy");
        qInfo()<<"PASS four process restarts, sheet, read-only reference and slice, manual formula, stage all, release all and stale edit recovery";
    }else require(false,"unexpected restart phase");
}
