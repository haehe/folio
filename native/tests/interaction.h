// A separate copy keeps the older readback case unchanged.
w->resize(1600,1000);w->setProperty("dark",false);w->setProperty("advanced",false);
w->setProperty("mode",0);w->setProperty("reduced",false);
s.select("position-reading");QTest::qWait(300);
s.go(6);w->grabWindow();QTest::qWait(370);w->grabWindow();
{
    const auto hits=s.matches(6,"Positional Encoding");
    require(!hits.isEmpty(),"无选字样本");
    auto coords=hits.first().toList().first().toList();
    auto last=hits.first().toList().last().toList();
    auto left=point("pdfPage",coords[0].toDouble()+.004,coords[1].toDouble()+coords[3].toDouble()/2);
    auto right=point("pdfPage",last[0].toDouble()+last[2].toDouble()-.004,last[1].toDouble()+last[3].toDouble()/2);
    QTest::mousePress(w,Qt::LeftButton,Qt::ShiftModifier,right);
    QTest::mouseMove(w,left,40);
    QTest::mouseRelease(w,Qt::LeftButton,Qt::ShiftModifier,left);QTest::qWait(250);
    auto text=get("pdfPane")->property("rangeData").toMap()["text"].toString();
    shot("r3-exact");
    if(text!="Positional Encoding")qWarning()<<"selection positions"<<left<<right<<point("pdfPage",0,0)<<get("pdfPane")->property("selection");
    require(text=="Positional Encoding","反向选字 "+text);
    key(Qt::Key_Return,Qt::ControlModifier);
    require(get("bodyField")->property("text").toString()==text,"精确摘录");
    click("cancelEdit");QTest::qWait(200);
    qInfo()<<"PASS Shift drag reverse PDF selection, exact text and editor";
}
click("pdfOptions");click("continuousMode");QTest::qWait(320);
require(get("continuousPages")->isVisible(),"连续阅读未打开");
shot("r3-continuous");
require(get("flowPage-6")->property("status").toInt()==1,"未加载对应页");
key(Qt::Key_PageUp);
QTest::qWait(350);
require(s.reader()["page"]==5,"连续翻页错误");
auto flow=point("flowPage-5",.5,.25);
QTest::mouseDClick(w,Qt::LeftButton,{},flow);QTest::qWait(340);
require(!get("continuousPages")->isVisible()&&s.reader()["page"]==5,"连续阅读定位");
click("pdfOptions");click("popout");QTest::qWait(300);
require(w->property("detached").toBool()&&!lookup(w->contentItem(),"pdfPane"),"独立原文窗口");
bool visible=false;
for(auto other:QGuiApplication::topLevelWindows())if(other!=w&&other->isVisible()&&other->title().startsWith("原文")){
    visible=true;auto window=qobject_cast<QQuickWindow*>(other);
    require(window&&lookup(window->contentItem(),"pdfPage")&&window->grabWindow().save("out/r3-popout.png"),"独立窗口未渲染");
    other->close();break;
}
QTest::qWait(280);require(visible&&!w->property("detached").toBool()&&get("pdfPage")->isVisible(),"独立窗口回收");
qInfo()<<"PASS continuous PDF, page keys, double-click, pop-out and return";
QTemporaryDir dir(QDir("out").absoluteFilePath("interaction-XXXXXX"));
dir.setAutoRemove(false); // Keep the first failing synthetic library for diagnosis.
const auto originalVault=QUrl::fromLocalFile(s.folder());
require(dir.isValid(),"无临时目录");
click("vaultInfo");shot("r3-library");key(Qt::Key_Escape);
auto base=QUrl::fromLocalFile(dir.path());
if(s.ocrAvailable()){
    require(s.manage("copy",QUrl::fromLocalFile(QDir("out/seed").absolutePath()),base,{}),"复制样本");
    s.select("position-reading");s.go(6);
    for(int i=0;i<2;i++)require(s.apply("crop",{{"rect",QVariantList{.31,.257,.39,.075}}}),"两次框选");
    require(s.queued()==2,"队列状态");
    for(int i=0;i<520&&s.queued();i++)QTest::qWait(100);
    auto list=parts();
    for(int i=0;i<2;++i){
        auto item=list[list.size()-1-i].toMap(),meta=item["formula"].toMap();
        require(meta["ocrStatus"]=="ready"&&meta["candidateLatex"].toString().contains("omega"),"队列候选错误");
    }
    auto item=list.last().toMap(),meta=item["formula"].toMap();
    auto pid=item["id"].toString();
    require(s.apply("edit",{{"id",pid},{"title","公式对照"},{"body","上文\n"+item["body"].toString()+"\n下文"}}),"原文补充");
    require(s.apply("formula",{{"id",pid},{"attachment",meta["id"]},{"latex","x+y"}})
            &&parts().last().toMap()["body"]=="上文\n$$x+y$$\n下文","多行公式确认破坏上下文");
    qInfo()<<"PASS two queued OCR crops, ordered completion and exact multiline replacement";
}
require(s.manage("new",{},base,"新库"),"新建库");
w->setProperty("mode",0);QTest::qWait(260);
require(s.view()["title"]=="第一篇笔记"&&!s.view()["canUndo"].toBool(),"跨库残留");
// Check the actual recipient, before and after sending the input method event.
// Finding titleField in the tree is insufficient: Cmd/Ctrl+A on a body field
// would otherwise overwrite the title text on the next action.
auto diagnoseWrite=[&](QString stage){
    dir.setAutoRemove(false);
    auto focus=w->activeFocusItem();
    auto title=lookup(w->contentItem(),"titleField");
    qWarning()<<"writer input failure"<<stage<<"window"<<(QGuiApplication::focusWindow()==w)
              <<"active"<<w->isActive()<<"focus"<<(focus?focus->objectName():"none")
              <<"matches title"<<(focus&&focus==title)<<"title length"<<(title?title->property("text").toString().size():-1)
              <<"count"<<parts().size()<<"draft"<<!s.recoverDraft().isEmpty()<<"stale"<<s.property("stale").toBool();
    shot("write-"+stage);
};
auto writeTitle=[&](QString text,QString label){
    click("newCard");
    QPointer<QQuickItem> field=lookup(w->contentItem(),"titleField");
    auto ready=[&]{return field&&field->isVisible()&&field->hasActiveFocus()&&w->activeFocusItem()==field&&
                       QGuiApplication::focusWindow()==w&&w->isActive();};
    if(!ready()){diagnoseWrite(label+"-before");require(false,"unexpected focus before "+label);}
    QTest::keyClick(w,Qt::Key_A,Qt::ControlModifier);
    if(!ready()){diagnoseWrite(label+"-select");require(false,"lost title focus "+label);}
    QInputMethodEvent event;event.setCommitString(text);
    QCoreApplication::sendEvent(field,&event);QTest::qWait(100);
    if(!ready()||field->property("text").toString()!=text){
        diagnoseWrite(label+"-after");require(false,"incorrect IME recipient "+label);
    }
    qInfo()<<"PASS active window, title focus and IME readback"<<label;
};
writeTitle("起点","first");click("bodyField");type("第一行\n第二行");click("outline");key(Qt::Key_Return);key(Qt::Key_Tab);
require(get("bodyField")->property("text").toString().endsWith("\n  - "),"大纲缩进");
click("outline");type("第一行\n第二行");key(Qt::Key_S,Qt::ControlModifier);
auto editorOpen=[&](){
    auto item=lookup(w->contentItem(),"bodyField");
    return item&&item->isVisible();
};
qInfo()<<"first persisted"<<parts().size()<<editorOpen()<<s.property("stale")<<s.folder();
auto written=[&](int count,QString title,QString text,QString label){
    auto list=parts();auto item=list.value(count-1).toMap();
    auto popup=w->findChild<QObject*>("editor");
    bool valid=list.size()==count&&item["title"]==title&&item["body"]==text&&popup&&!popup->property("visible").toBool();
    bool onDisk=false;
    QDir docs(s.folder()+"/documents");
    for(const auto &name:docs.entryList({"*.md"},QDir::Files)){
        QFile f(docs.filePath(name));
        if(f.open(QIODevice::ReadOnly)){
            auto raw=f.readAll();
            if(raw.contains(title.toUtf8())&&raw.contains(text.toUtf8()))onDisk=true;
        }
    }
    if(!valid||!onDisk){diagnoseWrite(label+"-commit");require(false,"model, editor or disk "+label);}
};
written(1,"起点","第一行\n第二行","first");
writeTitle("终点","second");click("bodyField");type("$$\\alp");QTest::qWait(260);
if(!get("mathCompletion")->isVisible()){
    qWarning()<<"completion hidden, body"<<get("bodyField")->property("text")<<"focus"<<(w->activeFocusItem()?w->activeFocusItem()->objectName():"none")
              <<"active"<<w->isActive()<<"prefix"<<get("mathCompletion")->property("prefix");
    shot("r5-completion-check");
}
require(get("mathCompletion")->isVisible(),"公式补全");
shot("r3-math");key(Qt::Key_Tab);
require(get("bodyField")->property("text").toString()=="$$\\alpha","公式补全结果");
type("$$\\alpha$$\n结论");click("save");QTest::qWait(280);
qInfo()<<"second persisted"<<parts().size()<<editorOpen()<<s.property("stale");
written(2,"终点","$$\\alpha$$\n结论","second");
const auto a=parts()[0].toMap()["id"].toString(),b=parts()[1].toMap()["id"].toString(),sid=parts()[0].toMap()["sid"].toString();
w->setProperty("advanced",true);w->setProperty("scatter",true);QTest::qWait(320);
click("autoLayout");QTest::qWait(300);
click(a);QTest::mouseClick(w,Qt::LeftButton,Qt::ControlModifier,point(b));QTest::qWait(190);
auto inspectSelection=[&](const char *phase){
    const auto board=get("board");
    auto name=lookup(w->contentItem(),"frameName");
    auto ids=board->property("chosenIds").value<QJSValue>();
    qInfo()<<phase<<"chosen"<<ids.toVariant()<<"frame name"<<(name?name->property("text"):QVariant())
           <<"active"<<w->isActive()<<"focus"<<(w->activeFocusItem()?w->activeFocusItem()->objectName():"none")
           <<"frames and members"<<s.view()["frames"];
};
inspectSelection("selected");click("makeFrame");type("课堂笔记");inspectSelection("named");
click("frameSave");QTest::qWait(270);inspectSelection("saved");
auto frames=s.view()["frames"].toList();
if(frames.size()!=1||frames[0].toMap()["memberIds"].toList().size()!=2||frames[0].toMap()["title"]!="课堂笔记"){
    shot("frame-failure");require(false,"多选建区");
}
auto fid=frames[0].toMap()["id"].toString();
auto head=point("frameHeader-"+fid),start=point(a);
press(head,head+QPoint(72,80));release(head+QPoint(72,80));
require((point(a)-start-QPoint(72,80)).manhattanLength()<4,"分类区拖动");
shot("r3-frame");
click("collapse-"+fid);require(!lookup(w->contentItem(),a),"折叠失败");
click("collapse-"+fid);require(get(a)->isVisible(),"展开失败");
w->setProperty("scatter",false);QTest::qWait(270);click("autoLayout");QTest::qWait(280);
click(a);auto src=point("port-2-"+a),dst=point(b);
press(src,dst);release(dst);
auto links=s.view()["links"].toList();
require(links.size()==1&&links.front().toMap()["kind"]=="derive","拖动端口");
click(a);click("relationEdit");get("fromRow")->forceActiveFocus();key(Qt::Key_Down);key(Qt::Key_Down);
get("toRow")->forceActiveFocus();key(Qt::Key_Down);key(Qt::Key_Down);
shot("r3-rows");click("saveRelation");QTest::qWait(220);
require(parts()[1].toMap()["rows"].toList().size()==1,"行关系");
shot("r3-links");
click(b);click("collect-"+b);click("toggleShelf");
auto back=point("stage-"+b),backTo=point("board",.34,.38);
press(back,backTo);release(backTo);
require(!parts()[1].toMap()["knowledgeStaged"].toBool()&&(point(b,0,0)-backTo).manhattanLength()<6,"从待选框拖出未落在鼠标处");
qInfo()<<"PASS shelf drag at pointer";
click("librarySearch");type("起点");QTest::qWait(250);
auto result=point("result-"+sid),target=point("board",.7,.53);
press(result,target);release(target);
require(parts().size()==3&&parts()[2].toMap()["reference"].toBool(),"拖动引用");
auto ref=parts().last().toMap()["id"].toString();
QTest::mouseDClick(w,Qt::LeftButton,{},point(ref));QTest::qWait(260);
get("referenceLine")->forceActiveFocus();key(Qt::Key_Down);key(Qt::Key_Down);click("save");QTest::qWait(250);
require(parts().last().toMap()["placementTitle"]=="第二行","行引用");
click("readingTab");shot("r3-article");
qInfo()<<"PASS outline, math completion, multi-select, frame drag, collapse, ports, rows, citation drag and slice";
const auto path=s.folder();
QFile f(path+"/documents/"+s.view()["id"].toString()+".md");
require(f.open(QIODevice::Append)&&f.write("\n外部记录\n")>0,"外部修改模拟");f.close();QTest::qWait(950);
require(!s.property("stale").toBool()&&!s.view()["canUndo"].toBool(),"空闲时未自动载入外部修改");
click("newCard");type("编辑中的修改");
require(f.open(QIODevice::Append)&&f.write("\n第二次记录\n")>0,"第二次外部修改");f.close();QTest::qWait(950);
require(s.property("stale").toBool()&&get("titleField")->property("text")=="编辑中的修改","编辑时刷新或丢失草稿");
click("cancelEdit");click("discardWriter");
click("vaultInfo");click("reloadLibrary");QTest::qWait(310);
require(!s.property("stale").toBool()&&parts().size()==3&&parts().last().toMap()["placementTitle"]=="第二行","重新载入失败");
require(s.manage("export",{},base,{}),"管理器导出");
require(s.manage("import",QUrl::fromLocalFile(dir.filePath("新库.folio.json")),base,"新库"),"管理器导入");
require(path!=s.folder()&&parts().size()==3&&!s.view()["canUndo"].toBool(),"跨库导入覆盖了原库");
qInfo()<<"PASS external edit notification, reload and separate bundle import";
require(s.manage("open",originalVault,{},{}),"返回测试副本");
dir.setAutoRemove(true);
