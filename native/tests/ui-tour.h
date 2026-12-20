{
    w->resize(1600,1000);
    s.select("position-reading");
    w->setProperty("advanced",false);w->setProperty("mode",1);w->setProperty("manuscript",true);
    auto see=[&](QString label){
        shot("tour-"+label);
        qInfo()<<"visit"<<label<<w->size()<<w->property("dockWidth");
        // Check for unwrapped text crossing a visible panel or button boundary.
        std::function<void(QQuickItem*,QRectF,QString)> scan=[&](QQuickItem* item,QRectF clip,QString parent){
            if(!item->isVisible()||item->opacity()<.85)return;
            auto box=item->mapRectToScene(item->boundingRect());
            auto name=item->objectName().isEmpty()?parent:item->objectName();
            if(item->clip())clip=clip.intersected(box);
            if(clip.isEmpty())return;
            if(item->property("truncated").isValid()&&clip.contains(box.center())&&!item->property("truncated").toBool()
               &&item->property("text").toString().size()>1&&item->height()<=46
               &&(box.left()<clip.left()-4||box.right()>clip.right()+4||item->property("contentWidth").toReal()>item->width()+4)){
                qInfo()<<"layout check"<<name<<item->property("text").toString().left(26)<<box<<clip;
            }
            for(auto child:item->childItems())scan(child,clip,name);
        };
        scan(w->contentItem(),QRectF(QPointF(),w->size()),{});
    };
    for(bool dark:{false,true}){
        QString t=dark?"dark-":"";
        w->setProperty("dark",dark);QTest::qWait(400);
        see(t+"article");
        click("starDocs");see(t+"stars");click("allDocs");
        click("conceptDocs");see(t+"concepts");
        require(get("catalogGrid")->property("count").toInt()>=5&&get("catalog")->isVisible(),"concept catalog");
        click("catalogQuery");type("旋转矩阵");require(get("catalogGrid")->property("count").toInt()==1,"concept filter");type("不存在的概念");see(t+"empty");key(Qt::Key_Escape);
        require(!get("catalog")->isVisible(),"catalog Escape");
        key(Qt::Key_K,Qt::ControlModifier);see(t+"search");
        require(get("globalQuery")->hasActiveFocus()&&get("queryIcon")->width()<=18,"search focus and glyph size");
        type("位置");click("scope1");key(Qt::Key_Down);see(t+"results");require(get("searchResults")->property("count").toInt()>0,"nonempty search");key(Qt::Key_Escape);
        require(w->property("dockWidth").toInt()==0,"search released");
        click("showStudy");see(t+"study");
        for(int i:{1,2,3}){
            click("studyTab"+QString::number(i));see(t+"study-"+QString::number(i));
        }
        click("closeStudy");click("librarySettings");
        for(int i:{0,1,2,7,8,5,9,3,4,6,10}){
            click("settingTab"+QString::number(i));see(t+"pref-"+QString::number(i));
            if(!i){click("font3");require(w->property("fontScale").toReal()>1.2,"font size preset");click("fontReset");}
            if(i==1){click("row3");require(w->property("rowRadius").toInt()==4,"row references");click("rowReset");}
        }
        click("closePreferences");click("vaultInfo");see(t+"vault");key(Qt::Key_Escape);
        click("newCard");see(t+"writer");key(Qt::Key_Escape);
        click("historyTab");see(t+"events");
        click("boardTab");see(t+"canvas");
        click("switchCanvas");see(t+"alternate");click("switchCanvas");
        click("readingTab");click("readPaper");see(t+"pdf");
        require(w->property("mode").toInt()==1&&get("pdfOptions")->isVisible(),"PDF retained reading");
        click("readPaper");require(!get("pdfOptions")->isVisible(),"PDF dismissed");
        click("readingTab");w->setProperty("manuscript",true);w->setProperty("advanced",false);
    }
    w->setProperty("dark",false);
    for(QSize size:{QSize(1280,800),QSize(1024,768),QSize(390,844)}){
        w->resize(size);QTest::qWait(430);QString n=QString::number(size.width());
        see(n+"-article");
        key(Qt::Key_Comma,Qt::ControlModifier);see(n+"-preferences");
        click("closePreferences");
        click("more");click("studyMenu");see(n+"-study");click("closeStudy");
        click("more");click("menuSearch");see(n+"-search");click("closeSearch");
    }
    qInfo()<<"PASS dark/light sidebar, catalog, search navigation, study tabs, preference pages, history and reader plus three sizes";
}
