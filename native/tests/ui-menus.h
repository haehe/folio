{
    auto traceOptions=[&](QString name,QString label,bool sweep){
        // Flush the current window before mapping new delegates. On a hidden
        // Windows test desktop a queued ListView polish can outlive enter().
        w->grabWindow();
        auto menu=w->findChild<QObject*>(name);
        require(menu&&menu->property("visible").toBool(),"missing menu "+name);
        auto list=menu->property("contentItem").value<QQuickItem*>();
        require(list,"menu list");
        int visible=0,disabled=0,hot=0;
        auto light=[](QColor c){
            auto channel=[](double x){return x<=.04045?x/12.92:std::pow((x+.055)/1.055,2.4);};
            return .2126*channel(c.redF())+.7152*channel(c.greenF())+.0722*channel(c.blueF());
        };
        QList<QQuickItem*> options;
        std::function<void(QQuickItem*)> visit=[&](QQuickItem *item){
            if(item->isVisible()&&item->height()>0&&item->property("hot").isValid()&&item->property("heading").isValid()){
                options.append(item);return;
            }
            for(auto child:item->childItems())visit(child);
        };
        visit(list);
        for(auto option:options){
            auto p=option->mapToScene({option->width()*.68,option->height()*.5}).toPoint();
            if(!QRect(QPoint(),w->size()).contains(p)||!list->contains(list->mapFromScene(p)))continue;
            auto caption=lookup(option,"optionText");
            require(caption&&caption->isVisible()&&caption->width()>0,"blank caption");
            auto captionText=caption->property("text").toString();
            if(!option->property("heading").toBool()&&caption->property("truncated").toBool())
                require(false,"clipped menu "+name+" "+captionText);
            ++visible;
            bool nested=option->objectName().startsWith("open-");
            if(!option->isEnabled()){++disabled;continue;}
            if(sweep&&!nested){
                QTest::mouseMove(w,p);QTest::qWait(40);
                if(!option->property("hot").toBool()){
                    qWarning()<<"missed hover"<<captionText<<p<<"after move"<<option->mapToScene({option->width()*.68,option->height()*.5})<<"height"<<option->height();
                    shot(label+"-miss");
                }
                require(option->property("hot").toBool(),"hover "+captionText);
            }
            if(!option->property("hot").toBool())continue;
            ++hot;
            auto rect=lookup(option,"optionSurface");
            require(rect,"missing option surface");
            auto fg=caption->property("color").value<QColor>(),bg=rect->property("color").value<QColor>();
            auto a=light(fg),b=light(bg);
            const double ratio=(qMax(a,b)+.05)/(qMin(a,b)+.05);
            require(ratio>=4.5&&bg.alpha()==255,"low menu contrast "+captionText);
            require(w->property("dark").toBool()?b<.1:b>.7,"wrong menu palette");
        }
        qInfo()<<"menu"<<label<<"visible"<<visible<<"disabled"<<disabled<<"contrast checked"<<hot;
        require(visible>1&&hot>0,"missing highlighted menu "+name);
        shot(label);
    };
    auto hover=[&](QString item){
        QTest::mouseMove(w,point(item));QTest::qWait(110);
    };
    w->resize(1600,1000);
    for(bool dark:{true,false}){
        w->setProperty("dark",dark);w->setProperty("advanced",false);
        w->setProperty("mode",0);QTest::qWait(330);
        auto theme=QString(dark?"dark":"light");
        click("pdfOptions");traceOptions("pdfMenu","pdf-"+theme,true);key(Qt::Key_Escape);
        click("newCard");
        click("writerMore");traceOptions("writerOptions","writer-disabled-"+theme,true);
        require(!get("save")->isEnabled(),"empty title may not save");key(Qt::Key_Escape);
        click("writerKind");traceOptions("typeOptions","kind-"+theme,true);key(Qt::Key_Escape);
        click("writerMath");traceOptions("snippetOptions","snippet-"+theme,true);key(Qt::Key_Escape);
        click("titleField");type("人工样本");
        click("writerMore");hover("save");traceOptions("writerOptions","writer-"+theme,false);tap("save");
        require(parts().last().toMap()["title"]=="人工样本","writer menu save");
        auto q=point(vec,.65,.15);
        QTest::mouseClick(w,Qt::RightButton,{},q);QTest::qWait(250);
        traceOptions("cardOptions","context-"+theme,true);key(Qt::Key_Escape);
        w->setProperty("advanced",true);w->setProperty("scatter",true);QTest::qWait(400);
        click("more");hover("menuSearch");
        traceOptions("pageOptions","main-"+theme,false);
        traceOptions("pageOptions","delete-"+theme,true);
        key(Qt::Key_Escape);
        click("more");click("open-viewOptions");hover("scatterMode");
        traceOptions("viewOptions","view-"+theme,true);
        key(Qt::Key_Escape);key(Qt::Key_Escape);
        click("more");click("open-editOptions");hover("menuUndo");
        traceOptions("editOptions","edit-"+theme,true);
        key(Qt::Key_Escape);key(Qt::Key_Escape);
        click("more");key(Qt::Key_Down);key(Qt::Key_Down);
        traceOptions("pageOptions","key-"+theme,false);key(Qt::Key_Escape);
        click("filterButton");click("kindFilter");key(Qt::Key_Down);
        shot("picker-"+theme);key(Qt::Key_Return);
        require(get("kindFilter")->property("currentIndex").toInt()==1,"dropdown activation");
        key(Qt::Key_Escape);QTest::qWait(120);
        click("more");click("menuShortcuts");shot("shortcuts-"+theme);click("closePreferences");
        click("more");click("menuFavorite");click("more");
        require(get("menuFavorite")->property("text")=="取消星标","favorite unavailable");
        click("menuFavorite");
    }
    w->setProperty("dark",true);
    for(auto size:{QSize(390,844),QSize(360,440)}){
        w->resize(size);QTest::qWait(350);
        click("more");hover("menuFavorite");traceOptions("pageOptions",QString("compact-%1").arg(size.width()),false);
        for(int i=0;i<15;i++){QTest::keyClick(w,Qt::Key_Down);QTest::qWait(30);}
        shot(QString("compact-end-%1").arg(size.width()));
        key(Qt::Key_Escape);
    }
    qInfo()<<"PASS menu focus, hover contrast, nested actions, keyboard, dropdown and narrow screens";
}
