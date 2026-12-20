#pragma once
#include <QTest>
#include <QJSValue>
#include "ui-fault.h"
#include <QPdfWriter>
#include <QPainter>
#include <qpa/qwindowsysteminterface.h>
#include "api.h"
#include <QQuickItem>
#include <QInputMethodEvent>
#include <QJsonDocument>
#include <QDebug>
#include <QFile>
#include <QBuffer>
#include <QDir>
#include <QTemporaryDir>

#ifdef Q_OS_WIN
#include <QAbstractNativeEventFilter>
#include <QDateTime>
// Scope this to the smoke process. Observe only lifecycle messages, never
// suppress a real close request and never examine user input payloads.
class TestCloseLog final : public QObject, public QAbstractNativeEventFilter {
public:
    TestCloseLog(){
        qApp->installEventFilter(this);
        qApp->installNativeEventFilter(this);
    }
    ~TestCloseLog(){
        qApp->removeNativeEventFilter(this);
        qApp->removeEventFilter(this);
    }
    bool nativeEventFilter(const QByteArray &,void *message,qintptr *) override {
        auto m=static_cast<MSG*>(message);
        if(m&&(m->message==WM_CLOSE||m->message==WM_QUIT||m->message==WM_QUERYENDSESSION||m->message==WM_ENDSESSION||
               (m->message==WM_SYSCOMMAND&&(m->wParam&0xfff0)==SC_CLOSE))){
            qInfo()<<"native close message"<<m->message<<"at"<<QDateTime::currentMSecsSinceEpoch()<<"dispatch"<<InSendMessageEx(nullptr);
        }
        return false;
    }
    bool eventFilter(QObject *obj,QEvent *evt) override {
        if(evt->type()==QEvent::Close&&qobject_cast<QWindow*>(obj))
            qInfo()<<"close event spontaneous"<<evt->spontaneous()<<"at"<<QDateTime::currentMSecsSinceEpoch();
        return false;
    }
};
#endif
inline QQuickItem *lookup(QQuickItem *root, const QString &id){
    if(root->objectName()==id)return root;
    QQuickItem *hidden=nullptr;
    for(auto child:root->childItems())if(auto found=lookup(child,id)){
        if(found->isVisible())return found;
        if(!hidden)hidden=found;
    }
    return hidden;
}
inline void runChecks(QQuickWindow *w,Session &s){
    using folio::require;
    ui_diagnostics::watch();
#ifdef Q_OS_WIN
    TestCloseLog lifecycle;
#endif
    try {
        QString expectedFailure;
        QObject failureListener;
        QObject::connect(&s,&Session::failed,&failureListener,[&](QString message){
            if(!expectedFailure.isEmpty()&&message.contains(expectedFailure)){
                qInfo()<<"PASS rejected"<<message;expectedFailure.clear();return;
            }
            qWarning()<<"Session error"<<message;
        });
        auto get=[&](QString id){
            auto node=lookup(w->contentItem(),id);
            require(node!=nullptr,"未找到 "+id);
            return node;
        };
        auto capture=[&]{
            auto img=w->grabWindow();
            // On an unexposed window Qt 6.8's temporary D3D11 render target
            // has native size but its viewport is in logical pixels.
            if(!w->isExposed()&&w->rendererInterface()->graphicsApi()==QSGRendererInterface::Direct3D11
               &&w->devicePixelRatio()>1&&img.size()!=w->size()){
                img=img.copy(0,0,w->width(),w->height());img.setDevicePixelRatio(1);
            }
            return img;
        };
        auto shot=[&](QString name){
            w->grabWindow();QTest::qWait(310);
            auto image=capture();
            require(!image.isNull(),"窗口截图失败");
            require(image.scaled(w->size(),Qt::IgnoreAspectRatio,Qt::SmoothTransformation).save("out/"+name+".png"),"无法写入截图");
        };
        auto point=[&](QString id,double fx=.5,double fy=.5){
            // An occluded Windows window can skip a render cycle. Flush queued
            // positioners and layouts before selecting a point in scene coordinates.
            w->grabWindow();
            auto item=get(id);
            auto result=item->mapToScene({fx*item->width(),fy*item->height()}).toPoint();
            require(item->isVisible()&&QRect(QPoint(),w->size()).contains(result),"控件被隐藏或位置超出窗口 "+id);
            return result;
        };
        auto tap=[&](QString id){
            auto where=point(id);
            QTest::mouseClick(w,Qt::LeftButton,{},where);QTest::qWait(150);
        };
        auto click=[&](QString id){
            // Exercise the same source switch and popovers as the shipping UI.
            auto page=lookup(w->contentItem(),"writerMore");
            if(page&&page->isVisible()&&!qEnvironmentVariableIsSet("FOLIO_UI_ONLY")){
                if(id=="bodyField"&&!get(id)->isVisible()){tap("writerMore");tap("outline");}
                if(id=="save"||id=="outline"||id=="cancelEdit"||id=="removeCard")tap("writerMore");
                if(id=="tagField")id="addTag";
                if(id.startsWith("swatch-"))tap("writerColor");
                if(id=="derive")tap("writerMath");
            }
            auto where=point(id);
            QTest::mouseClick(w,Qt::LeftButton,{},where);QTest::qWait(150);
            if(qEnvironmentVariableIsSet("FOLIO_R5_ONLY")||qEnvironmentVariableIsSet("FOLIO_WRITING_ONLY")||qEnvironmentVariableIsSet("FOLIO_R4_ONLY"))qInfo()<<"click"<<id<<where<<"focus"<<(w->activeFocusItem()?w->activeFocusItem()->objectName():"none");
        };
        auto press=[&](QPoint a,QPoint b){
            QTest::mousePress(w,Qt::LeftButton,{},a);
            for(int i=1;i<=6;i++)QTest::mouseMove(w,a+(b-a)*i/6,8);
            QTest::qWait(160);
        };
        auto release=[&](QPoint b){QTest::mouseRelease(w,Qt::LeftButton,{},b);QTest::qWait(310);};
        auto acceptTestInput=[&]{
            // A hidden test window may lose system activation when other apps are in use.
            // Route focus within this Qt test process only. Never touch the desktop foreground.
            for(int i=0;!w->isActive()&&i<8;++i){
                QWindowSystemInterface::handleFocusWindowChanged<QWindowSystemInterface::SynchronousDelivery>(w);
                if(!w->isActive())QTest::qWait(50);
            }
            if(!w->isActive())qWarning()<<"test input activation failed"<<QGuiApplication::applicationState()
              <<"test focus window"<<(QGuiApplication::focusWindow()==w)<<"visible"<<w->isVisible()<<"exposed"<<w->isExposed();
            require(w->isActive(),"test window did not accept keyboard focus");
        };
        auto key=[&](Qt::Key k,Qt::KeyboardModifiers mods=Qt::NoModifier){
            acceptTestInput();
            QTest::keyClick(w,k,mods);QTest::qWait(160);
        };
        auto type=[&](QString value){
            key(Qt::Key_A,Qt::ControlModifier);
            acceptTestInput();
            require(w->activeFocusItem()!=nullptr,"no text focus for input method");
            QInputMethodEvent event;event.setCommitString(value);
            QCoreApplication::sendEvent(w->activeFocusItem(),&event);
            QTest::qWait(100);
        };
        auto parts=[&]{return s.view()["items"].toList();};
        auto group=[&](int row){return parts().at(row).toMap()["groupId"].toString();};
        auto displayed=[&]{return get("snapGuide")->opacity()>.9;};
        const QString pic="p-position-rotation", vec="p-position-vector", question="p-position-question";
        QDir().mkpath("out");
        if(qEnvironmentVariableIsSet("FOLIO_LICENSE_ONLY")){
            auto graphics=static_cast<Graphics*>(qmlEngine(w)->imageProvider("graphic"));
            QImage panel(480,800,QImage::Format_RGB32);panel.fill(Qt::white);
            QPainter paint(&panel);
            int y=8;
            for(QString f:{R"(\frac{x^2+1}{y})",R"(\sqrt{x^2+y^2})",R"(\sum_{n=1}^{\infty} n^{-2}=\frac{\pi^2}{6})",
                    R"(\begin{pmatrix}a&b\\c&d\end{pmatrix})",R"(\alpha + \beta = \gamma)",R"(\text{Привет κόσμος 中文})",R"(\int_0^1\hat{x}\,dx)",R"(\underbrace{a+b}_{x})"}){
                QSize extent;
                auto image=graphics->requestImage("math/222222/"+QUrl::toPercentEncoding(f),&extent,{});
                require(!image.isNull()&&extent!=QSize(420,54),"formula fallback "+f);
                int ink=0;
                for(int j=0;j<image.height();j++)for(int i=0;i<image.width();i++)ink+=qAlpha(image.pixel(i,j))>30;
                require(ink>90,"blank formula "+f);
                if(f.contains("pmatrix")){
                    for(int r=0;r<2;r++)for(int c=0;c<2;c++){
                        int pixels=0;
                        for(int j=r*image.height()/2;j<(r+1)*image.height()/2;++j)
                            for(int i=c*image.width()/2+23;i<(c+1)*image.width()/2-12;++i)
                                pixels+=qAlpha(image.pixel(i,j))>30;
                        require(pixels>40,"empty matrix cell");
                    }
                }
                paint.drawImage(15,y,image);y+=image.height()+10;
                qInfo()<<"PASS formula"<<f<<extent<<ink;
            }
            paint.end();panel.save("out/formulas.png");
            QSize size;graphics->requestImage("math/222222/%5CunknownCommand%7B",&size,{});
            require(size==QSize(420,54),"invalid expression");
            key(Qt::Key_Comma,Qt::ControlModifier);QTest::qWait(350);click("settingTab10");
            require(get("noticeHeading")->isVisible(),"notice page");
            for(int n=0;n<4;n++)require(get("noticeFile"+QString::number(n))->isEnabled(),"missing notice target");
            shot("licences");click("closePreferences");
            qInfo()<<"PASS notices and invalid input";
            QCoreApplication::exit(0);return;
        }
        if(qEnvironmentVariableIsSet("FOLIO_SWITCH_ONLY")){
            for(int iteration=0;iteration<10;++iteration){
                require(s.manage("copy",QUrl::fromLocalFile(QDir("out/seed").absolutePath()),QUrl::fromLocalFile(QDir("out").absolutePath()),{}),"switch sample");
                s.select("position-reading");QTest::qWait(210);
                qInfo()<<"switch test"<<iteration;
                apiTest(s);
            }
            QCoreApplication::exit(0);return;
        }
        if(qEnvironmentVariableIsSet("FOLIO_MOTION_ONLY")){
            #include "ui-motion.h"
            QCoreApplication::exit(0);return;
        }
        if(qEnvironmentVariableIsSet("FOLIO_NAV_ONLY")){
            #include "ui-navigation.h"
            QCoreApplication::exit(0);return;
        }
        if(qEnvironmentVariableIsSet("FOLIO_TOUR_ONLY")){
            #include "ui-tour.h"
            QCoreApplication::exit(0);return;
        }
        if(qEnvironmentVariableIsSet("FOLIO_MENUS_ONLY")){
            #include "ui-menus.h"
            QCoreApplication::exit(0);return;
        }
        if(qEnvironmentVariableIsSet("FOLIO_RACE_ONLY")){
            #include "ui-race.h"
            QCoreApplication::exit(0);return;
        }
        if(qEnvironmentVariableIsSet("FOLIO_LATE_ONLY")){
            #include "r11.h"
            QCoreApplication::exit(0);return;
        }
        if(qEnvironmentVariableIsSet("FOLIO_UI_ONLY")){
            #include "ui-pages.h"
            QCoreApplication::exit(0);return;
        }
        if(qEnvironmentVariableIsSet("FOLIO_V070_ONLY")){
            #include "v070.h"
            QCoreApplication::exit(0);return;
        }
        if(!qEnvironmentVariableIsSet("FOLIO_STAGE")){
        if(!qEnvironmentVariableIsSet("FOLIO_R52_ONLY")){
        if(!qEnvironmentVariableIsSet("FOLIO_R51_ONLY")){
        if(!qEnvironmentVariableIsSet("FOLIO_R5_ONLY")){
        if(!qEnvironmentVariableIsSet("FOLIO_R4_ONLY")){
        if(!qEnvironmentVariableIsSet("FOLIO_R3_ONLY")){
        if(!qEnvironmentVariableIsSet("FOLIO_WRITING_ONLY")){
        require(s.reader()["page"]==6 && s.reader()["count"]==6,"PDF 页码");
        const auto sentence=QStringLiteral("For any fixed offset k, a single linear transformation maps PE(p) to PE(p + k) for every position p.");
        require(s.extract(.085,.357,.83,.049).simplified().contains(sentence),"PDF 行内公式顺序");
        require(get("pdfImage")->property("status").toInt()==1,"PDF 画面");
        if(qEnvironmentVariableIsSet("FOLIO_NARROW_ONLY")){
            w->resize(390,844);w->setProperty("dark",true);QTest::qWait(450);
            shot("clean-small-reader");w->setProperty("dark",false);
            click("stackToggle");QTest::qWait(320);
            require(point("stackToggle").y()<60,"narrow board failed to expand");
            require(!get("boardTools")->isVisible()&&!get("zoomTools")->isVisible(),"narrow image occlusion");
            shot("clean-small-board");click("toggleTools");
            require(get("boardTools")->isVisible()&&get("zoomTools")->isVisible(),"narrow floating tools");
            shot("clean-small-tools");click("toggleTools");
            for(int size:{360,390,445,465}){
                w->resize(size,844);QTest::qWait(200);
                auto tab=get("stackToggle"),tool=get("toggleTools");
                require(tab->mapToScene({tab->width(),0}).x()<=tool->mapToScene({0,0}).x(),"overlapping stacked tool");
            }
            w->resize(390,844);click("stackToggle");QTest::qWait(320);
            require(point("stackToggle").y()>570,"narrow reader failed to return");
            qInfo()<<"PASS fresh seed narrow reader and canvas";
            QCoreApplication::exit(0);return;
        }
        shot("native-light");w->setProperty("dark",true);shot("native-dark");w->setProperty("dark",false);
        auto hoverTest=[&](bool dark){
            w->setProperty("dark",dark);
            QTest::qWait(180);
            auto first=point("tag-0",.91),second=point("tag-1",.91);
            QTest::mouseMove(w,first);QTest::qWait(145);
            const auto grab=capture();
            const double scale=double(grab.width())/w->width();
            qInfo()<<"hover metrics"<<w->size()<<w->devicePixelRatio()<<grab.size()<<grab.devicePixelRatio()<<w->isExposed();
            auto fg=[&](QPoint p){auto shot=capture();return shot.pixelColor(p*scale);};
            auto peak=fg(first),rest=fg(second);
            qInfo()<<"hover baseline"<<dark<<first<<second<<peak<<rest;
            require(peak==w->property("hover").value<QColor>()&&rest==w->property("sidebar").value<QColor>(),"sidebar palette");
            QTest::mouseMove(w,second);
            bool clean=true;
            for(int i=0;i<6;i++){
                QTest::qWait(12);
                auto shot=capture();
                auto color=[&](QPoint p){return shot.pixelColor(p*scale);};
                qInfo()<<"hover frame"<<i<<color(first)<<color(second);
                if(color(first)!=rest || color(second)!=peak)clean=false;
                if(i==1)shot.copy(QRect(QPoint(0,first.y()-30)*scale,QSize(236,104)*scale)).save(QString("out/hover-%1.png").arg(dark?"dark":"light"));
            }
            QTest::mouseMove(w,{430,150});QTest::qWait(150);
            return clean&&peak!=rest;
        };
        const bool lightHover=hoverTest(false),darkHover=hoverTest(true);
        w->setProperty("dark",false);
        if(qEnvironmentVariableIsSet("FOLIO_HOVER_ONLY")){QCoreApplication::exit(lightHover&&darkHover?0:1);return;}
        require(lightHover&&darkHover,"overlapping sidebar hover");
        qInfo()<<"PASS exclusive sidebar hover";
        auto drag=[&]{
            auto start=point(pic,.36,.25);
            auto dest=point(vec,.5,1)+QPoint(0,12+int(get(pic)->height()*.25));
            press(start,dest);
            require(displayed() && group(4).isEmpty(),"磁吸预告或提前提交");
            return dest;
        };
        auto end=drag();
        shot("native-preview");
        w->setProperty("dark",true);shot("native-preview-dark");w->setProperty("dark",false);
        key(Qt::Key_Escape);release(end);
        require(group(4).isEmpty()&&!displayed(),"取消拖动");
        end=drag();release(end);
        require(!group(4).isEmpty()&&group(4)==group(2),"拼接未提交");
        shot("native-joined");click("seam-"+pic);
        require(group(4).isEmpty(),"split not committed");
        key(Qt::Key_Z,Qt::ControlModifier);
        require(!group(4).isEmpty(),w->isActive()?"undo split active":"undo split inactive");
        key(Qt::Key_Y,Qt::ControlModifier);
        require(group(4).isEmpty(),"redo split");
        QTest::qWait(140);
        auto start=point(question),dest=start+QPoint(-8,-18);
        auto old=parts()[1].toMap()["x"].toDouble();
        press(start,dest);release(dest);
        require(group(1).isEmpty() && parts()[1].toMap()["x"].toDouble()!=old,"independent drag");
        qInfo()<<"PASS preview, Escape, drop, seam, undo/redo, move";
        QTest::mouseDClick(w,Qt::LeftButton,{},point(question));QTest::qWait(230);
        require(get("blockView0")->isVisible(),"双击编辑");click("bodyField");
        type("重开测试\n$$\\frac{x}{2}$$");
        shot("native-editor");key(Qt::Key_S,Qt::ControlModifier);
        require(parts()[1].toMap()["body"].toString().startsWith("重开测试"),"编辑保存");
        click("newFormula");
        type("$$\\sqrt{x^2+1}$$");
        key(Qt::Key_S,Qt::ControlModifier);
        require(parts().last().toMap()["body"]=="$$\\sqrt{x^2+1}$$","公式保存");
        qInfo()<<"PASS edit, keyboard save, new LaTeX";
        auto a=point("pdfPage",.084,.356),b=point("pdfPage",.915,.407);
        press(a,b);release(b);
        key(Qt::Key_Return,Qt::ControlModifier);
        require(get("blockView0")->isVisible() && get("bodyField")->property("text").toString().simplified().contains(sentence),"PDF 框选");
        click("save");
        require(parts().last().toMap()["source"].toMap()["page"]==6,"摘录定位");
        s.go(1);require(s.reader()["page"]==1,"翻页");
        click("searchPDF");type("Positional Encoding");key(Qt::Key_Return);
        QTest::qWait(260);
        require(get("pdfHit")->width()>0 && s.reader()["page"].toInt()==6,"跨页搜索");
        key(Qt::Key_Escape);
        s.go(6);
        QTest::qWait(250);
        auto x1=point("pdfPage",.103,.485),x2=point("pdfPage",.91,.77);
        press(x1,x2);release(x2);
        click("cropImage");QTest::qWait(260);
        auto image=parts().last().toMap();
        require(image["kind"]=="image"&&image["body"].toString().contains("assets/")&&!image.contains("formula"),"PDF diagram");
        shot("r2-image");
        key(Qt::Key_PageUp);require(s.reader()["page"]==5,"PgUp");
        key(Qt::Key_PageDown);require(s.reader()["page"]==6,"PgDown");
        qInfo()<<"PASS PDF page render, text, crop, source, navigation and search";
        auto board=get("board");
        w->setProperty("advanced",true);w->setProperty("scatter",true);QTest::qWait(260);
        start=point(question);dest=start+QPoint(185,25);
        old=parts()[1].toMap()["x"].toDouble();
        press(start,dest);release(dest);
        require(parts()[1].toMap().contains("scatterPos")&&parts()[1].toMap()["x"]==old,"散点位置");
        w->setProperty("scatter",false);QTest::qWait(150);
        s.apply("stage",{{"value",true}});
        QTest::qWait(120);
        require(board->property("staged").toList().size()==parts().size() || lookup(board,question)==nullptr,"待选框");
        s.apply("stage",{{"value",false}});
        w->setProperty("advanced",false);
        QTest::qWait(220);
        auto zoomTo=[&](double n){
            require(QMetaObject::invokeMethod(board,"resizeZoom",Q_ARG(QVariant,n),Q_ARG(QVariant,120),Q_ARG(QVariant,150)),"zoom");
            return board->property("zoom").toDouble();
        };
        require(zoomTo(5)==2&&zoomTo(.1)==.5&&zoomTo(1)==1,"reader zoom");
        w->setProperty("advanced",true);
        QTest::qWait(180);
        require(zoomTo(5)==2.4&&zoomTo(.1)==.25&&zoomTo(1)==1,"advanced zoom");
        w->setProperty("advanced",false);
        qInfo()<<"PASS independent scatter, knowledge shelf, zoom limits";
        s.select("transformer");w->resize(1512,862);w->setProperty("mode",1);w->setProperty("manuscript",true);
        shot("native-manuscript");w->setProperty("dark",true);shot("native-manuscript-dark");
        w->resize(390,844);w->setProperty("dark",true);shot("native-small-manuscript");
        w->setProperty("mode",0);w->setProperty("manuscript",false);s.select("position-reading");
        shot("native-small");w->setProperty("dark",false);click("stackToggle");QTest::qWait(230);
        require(point("stackToggle").y()<60,"narrow board failed to expand");
        shot("native-small-board");click("stackToggle");QTest::qWait(230);
        require(point("stackToggle").y()>570,"narrow reader failed to return");
        w->setProperty("dark",true);
        w->resize(1024,768);shot("native-tablet");
        key(Qt::Key_K,Qt::ControlModifier);
        require(w->property("drawer").toBool() && get("librarySearch")->hasActiveFocus(),"drawer search focus");
        key(Qt::Key_Escape);require(!w->property("drawer").toBool(),"drawer escape");
        get("splitter")->forceActiveFocus();key(Qt::Key_End);
        require(qAbs(w->property("ratio").toDouble()-.60)<.001,"splitter end");
        key(Qt::Key_Left,Qt::ShiftModifier);
        require(qAbs(w->property("ratio").toDouble()-.55)<.001,"splitter shift");
        w->setProperty("ratio",.491);
        qInfo()<<"PASS drawer search, Escape and keyboard divider";
        w->resize(1512,862);shot("native-laptop");
        qInfo()<<"PASS screenshots";
        apiTest(s);
        if(QFileInfo::exists(QCoreApplication::applicationDirPath()+"/FolioOCR.exe")){
            w->resize(1600,1000);w->setProperty("dark",false);
            QTest::qWait(300);w->grabWindow();QTest::qWait(350);
            auto from=point("pdfPage",.31,.257),to=point("pdfPage",.70,.332);
            press(from,to);release(to);
            click("cropFormula");
            auto latest=[&]{return parts().last().toMap();};
            auto formula=[&]{return latest()["formula"].toMap();};
            for(int i=0;i<200&&formula()["ocrStatus"]=="pending";++i)QTest::qWait(100);
            require(formula()["ocrStatus"]=="ready"&&formula()["candidateLatex"].toString().contains("omega"),"OCR inference");
            auto id=latest()["id"].toString(),attachment=formula()["id"].toString();
            w->grabWindow();QTest::qWait(400);w->grabWindow();
            click("review-"+id);
            require(get("candidate")->isVisible(),"OCR dialog");
            shot("native-ocr");
            click("confirmFormula");
            require(formula()["displayMode"]=="latex" && latest()["body"].toString().startsWith("$$") && latest()["body"].toString().endsWith("$$"),"OCR confirm");
            require(s.apply("formula",{{"id",id},{"attachment",attachment},{"latex",""}})
                &&latest()["body"].toString().contains("assets/"),"OCR revert");
            qInfo()<<"PASS PDF crop, local ONNX, review, confirm and revert";
        }
        }
        w->resize(1600,1000);w->setProperty("dark",false);
        QTest::qWait(300);
        click("tag-0");
        require(get("librarySearch")->property("text").toString().startsWith("#[["),"tag filter");
        shot("r2-tags");
        click("allDocs");
        require(get("librarySearch")->property("text").toString().isEmpty(),"clear search via allDocs");
        shot("r2-all");
        click("folder-notes");
        require(!lookup(w->contentItem(),"doc-inbox"),"folder collapse");
        click("folder-notes");
        require(get("doc-inbox")->isVisible(),"folder expand");
        click("newDocument");type("日常写作");click("save");QTest::qWait(200);
        require(s.view()["title"]=="日常写作"&&parts().isEmpty()&&w->property("solo").toBool(),"create empty document");
        click("boardTab");QTest::qWait(210);
        auto where=point("board",.38,.24);
        QTest::mouseDClick(w,Qt::LeftButton,{},where);QTest::qWait(220);
        require(get("titleField")->isVisible(),"double click blank canvas");
        type("独立样本");click("tagField");type("实际标签，另一类");shot("r2-focus");click("bodyField");type("写作正文 [[自注意力]]");
        shot("r2-create");
        click("save");QTest::qWait(320);
        require(parts().size()==1 && parts().first().toMap()["title"]=="独立样本","create at cursor");
        auto originalId=parts().first().toMap()["id"].toString();
        require((point(originalId,0,0)-where).manhattanLength()<4,"wrong click position");
        require(s.search("#实际标签").size()==1&&s.search("[[自注意力]]").size()>0,"tag and concept query");
        click("librarySearch");type("只留");
        shot("r2-results");
        click("cite-position-question");QTest::qWait(320);
        require(parts().size()==2&&parts().last().toMap()["reference"].toBool(),"reference from search");
        auto refId=parts().last().toMap()["id"].toString();
        QTest::mouseDClick(w,Qt::LeftButton,{},point(refId));QTest::qWait(240);
        require(get("contextField")->isVisible()&&get("bodyField")->property("readOnly").toBool(),"reference context");
        type("当前推导的说明");shot("r2-reference");click("writeSource");type("重开测试\n$$\\frac{x}{2}$$\n通过引用更新");click("save");QTest::qWait(300);
        require(parts().last().toMap()["context"]=="当前推导的说明"&&parts().last().toMap()["body"].toString().contains("通过引用更新"),"reference writeback");
        shot("r2-note");
        click("readingTab");QTest::qWait(240);
        require(w->property("mode").toInt()==1,"manuscript tab");
        shot("r2-manuscript");click("historyTab");
        auto event=s.view()["history"].toList().first().toMap()["id"].toString();
        click("history-"+event);shot("r2-history");
        click("boardTab");QTest::qWait(260);
        QTest::mouseClick(w,Qt::LeftButton,{},point(refId));QTest::qWait(140);
        key(Qt::Key_Delete);click("confirmRemoval");QTest::qWait(200);
        require(parts().size()==1,"remove reference");
        key(Qt::Key_Z,Qt::ControlModifier);
        require(parts().size()==2,"undo removal");
        click("newCard");type("未保存标题");click("cancelEdit");
        require(get("titleField")->isVisible(),"protect unsaved changes");click("discardWriter");
        auto closedTitle=lookup(w->contentItem(),"titleField");
        require((!closedTitle||!closedTitle->isVisible()) && parts().size()==2,"cancel changes");
        click("conceptDocs");click("newDocument");type("手动概念");click("save");
        click("newCard");type("义项甲");click("bodyField");type("普通定义");click("save");
        require(s.view()["concept"].toBool() && parts().size()==1,"create definition");
        w->setProperty("reduced",true);w->resize(390,844);QTest::qWait(230);
        click("newCard");type("小窗预览");click("bodyField");type("$$frac");key(Qt::Key_Tab);
        require(get("bodyField")->property("text").toString()=="$$\\frac{}{}","fraction template");
        shot("r2-small-editor");
        key(Qt::Key_Escape);key(Qt::Key_Escape);
        require(parts().size()==1,"narrow cancel");
        qInfo()<<"PASS narrow editing, fraction template and reduced motion";
        qInfo()<<"PASS folders, tags, empty document, exact click, search, reference edit, remove, undo, discard, concept sheet";
        }
        #include "interaction.h"
        if(qEnvironmentVariableIsSet("FOLIO_R3_ONLY")){QCoreApplication::exit(0);return;}
        }
        #include "r4.h"
        }
        #include "r5.h"
        }
        #include "r51.h"
        }
        #include "r52.h"
        }
        if(!qEnvironmentVariableIsSet("FOLIO_EXTRAS")) {
        #include "stages.h"
        }
        #include "r11.h"
        QCoreApplication::exit(0);
    }catch(std::exception &e){fprintf(stderr,"FAILED %s\n",e.what());QCoreApplication::exit(1);}
}
