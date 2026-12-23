import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
Rectangle {
    id:panel;objectName:"pdfPane"
    property bool continuous:false
    property string fileKey:win.dataSet.pdf?.path||""
    onFileKeyChanged:continuous=!testing&&prefs.continuous
    onContinuousChanged:{
        selection=null
        if(continuous)win.afterPage(()=>{if(!continuous)return;pages.forceLayout();pages.positionViewAtIndex(Math.max(0,info.page-1),ListView.Beginning)})
    }
    color:win.bed;clip:true
    property var info: store.reader
    property real zoom:1
    property var selection:null
    property bool exact:false
    property string cropMode:""
    property bool chart:false
    property int markedPage:0
    property string clipType:""
    function releaseSelection(n,region,forceChart){
        if(!region||region[2]<.002||region[3]<.001)return
        if(n!==info.page)store.go(n)
        selection=region;markedPage=n
        clipType=cropMode?(forceChart?"image":cropMode):"create"
        deliver(null,!win.dataSet.stream)
    }
    function deliver(position,copyOnly){
        if(!selection||markedPage!==info.page)return
        let args={rect:selection,fit:true,copyOnly:copyOnly,scatter:win.advanced&&(win.scatter||win.graph)}
        if(position)args.position=position
        if(clipType==="create"){
            let text=rangeData?.text||store.extract(...selection)
            if(!text.trim()){win.notify("未选中文字，可切换到公式或图表框选");return}
            let source=Object.assign({},win.dataSet.pdf,{page:markedPage,rect:selection})
            let draft=author.run("clipSource",["pdf",source,{text:text}])
            if(!draft?.body)return
            if(copyOnly){store.copyText(draft.body);return}
            args.body=draft.body;args.title=text.trim().slice(0,16).replace(/\s+/g," ");args.kind=draft.kind;args.lines=rangeData?.lines||[]
        }
        if(store.apply(clipType,args)&&!copyOnly)selection=null
    }
    component ClipDrag: MouseArea {
        id:handle
        enabled:visible&&board.visible&&!win.detached
        preventStealing:true;cursorShape:Qt.OpenHandCursor
        onPositionChanged:m=>{if(pressed)board.ghostAt(handle,m,"松开摘录到画布")}
        onCanceled:board.clearGhost()
        onReleased:m=>{
            board.clearGhost()
            const p=board.paperPoint(handle,m.x,m.y)
            if(p)panel.deliver(p,false)
        }
    }
    property var rangeData:null
    onSelectionChanged:if(!selection)rangeData=null
    property var matchBoxes:[]
    property string query:""
    property int result:-1
    property int cursorPage:0
    property int checked:0
    property int direction:1
    readonly property bool searching:finder.visible
    function startSearch(step){
        if(!info.count||!term.text.trim())return
        continuous=false
        if(query!==term.text.trim()){query=term.text.trim();result=-1}
        direction=step;checked=0;cursorPage=info.page
        scan.restart()
    }
    Timer {
        id:scan;interval:1;repeat:true
        onTriggered:{
            let hits=store.matches(panel.cursorPage,panel.query)
            let i=!panel.checked&&panel.result>=0?panel.result+panel.direction:(panel.direction>0?0:hits.length-1)
            if(i>=0&&i<hits.length){
                stop()
                if(panel.info.page!==panel.cursorPage)store.go(panel.cursorPage)
                panel.result=i;panel.matchBoxes=hits[i]
                let box=hits[i][0]
                scroll.contentY=Math.max(0,Math.min(scroll.contentHeight-scroll.height,box[1]*paper.height-scroll.height*.34))
                scroll.contentX=Math.max(0,Math.min(scroll.contentWidth-scroll.width,box[0]*paper.width-scroll.width*.2))
            }else if(++panel.checked>panel.info.count){
                stop();panel.matchBoxes=[];panel.result=-1;win.notify("未找到匹配文字")
            }else panel.cursorPage=(panel.cursorPage-1+panel.direction+panel.info.count)%panel.info.count+1
        }
    }
    function capture(){
        let r=selection
        if(!r)return
        let text=rangeData?.text||store.extract(r[0],r[1],r[2],r[3])
        if(win.detached){win.raise();win.requestActivate()}
        win.edit(null,"excerpt",r,text)
        editor.sourceLines=rangeData?.lines||[]
        selection=null
    }
    property var beforeTrace:null
    function traceFormula(aid){
        let previous=beforeTrace||{doc:win.dataSet.id,page:info.page,scrollX:scroll.contentX,scrollY:scroll.contentY,
            flow:continuous,flowX:pages.contentX,flowY:pages.contentY,zoom:zoom}
        if(!store.openFormulaSource(aid))return false
        beforeTrace=previous
        return true
    }
    function returnFromTrace(){
        let previous=beforeTrace
        beforeTrace=null
        store.closeFormulaSource()
        if(!previous||previous.doc!==win.dataSet.id||!previous.page)return
        zoom=previous.zoom
        continuous=previous.flow
        jump(previous.page)
        const restoreId=jumpId
        win.afterPage(()=>{
            if(restoreId!==jumpId||previous.page!==info.page)return
            let view=continuous?pages:scroll
            view.contentX=continuous?previous.flowX:previous.scrollX
            view.contentY=continuous?previous.flowY:previous.scrollY
            view.returnToBounds()
        })
    }
    property int jumpId:0
    function jump(page,rect){
        const request=++jumpId
        if(rect)continuous=false
        store.go(page);scroll.contentY=0;selection=null
        if(continuous)pages.positionViewAtIndex(info.page-1,ListView.Beginning)
        if(rect)win.afterPage(()=>{
            if(request!==jumpId||page!==info.page||continuous)return
            scroll.contentY=Math.max(0,Math.min(scroll.contentHeight-scroll.height,rect[1]*paper.height+paper.y-scroll.height*.3))
            scroll.contentX=Math.max(0,Math.min(scroll.contentWidth-scroll.width,rect[0]*paper.width+paper.x-scroll.width*.15))
        })
    }
    function resizeZoom(z,x,y){
        if(continuous){
            let n=pages.indexAt(pages.contentX+x,pages.contentY+y)
            if(n<0)n=info.page-1
            const page=pages.itemAtIndex(n)
            const fx=(pages.contentX+x-pages.marginX)/pages.sheetWidth
            const fy=page?(pages.contentY+y-page.y)/Math.max(1,page.height-25):0
            pages.cancelFlick()
            zoom=Math.min(4,Math.max(.5,z))
            pages.forceLayout()
            pages.positionViewAtIndex(n,ListView.Beginning)
            const next=pages.itemAtIndex(n)
            if(next)pages.contentY=next.y+fy*(next.height-25)-y
            pages.contentX=pages.marginX+fx*pages.sheetWidth-x
            pages.returnToBounds()
            return
        }
        let old=zoom,px=(scroll.contentX+x-paper.x)/old,py=(scroll.contentY+y-paper.y)/old
        zoom=Math.min(4,Math.max(.5,z))
        scroll.contentX=px*zoom+paper.x-x;scroll.contentY=py*zoom+paper.y-y;scroll.returnToBounds()
    }
    PinchHandler{
        target:null
        onScaleChanged:delta=>{
            if(centroid.position.y<win.bar)return
            panel.selection=null
            panel.resizeZoom(panel.zoom*delta,centroid.position.x,centroid.position.y-win.bar)
        }
    }
    onInfoChanged:{if(!info.tracing)beforeTrace=null;selection=null;scroll.contentY=0;matchBoxes=[];result=-1;if(scan)scan.stop()}
    Rectangle {
        width:parent.width;height:win.bar;color:win.tools
        Rectangle{height:1;width:parent.width;color:win.line;anchors.bottom:parent.bottom}
        RowLayout {
            anchors.fill:parent;anchors.leftMargin:panel.width>540?18:8;anchors.rightMargin:10;spacing:panel.width>540?9:3
            Tool {visible:!win.detached&&win.rail===0;symbol:"side";hint:"文库";onClicked:win.toggle()}
            Tool{visible:!!panel.info.tracing;objectName:"traceReturn";symbol:"back";hint:"返回原阅读位置";onClicked:panel.returnFromTrace()}
            Glyph {Layout.preferredWidth:17;Layout.preferredHeight:17;symbol:"pdf";tint:"#d35442"}
            Text {Layout.fillWidth:true;Layout.minimumWidth:20;text:win.dataSet.pdf?.label||"原文";elide:Text.ElideMiddle;color:win.ink;font.pixelSize:14;textFormat:Text.PlainText}
            TextField {
                id:pageInput;objectName:"pageInput";Layout.preferredWidth:Math.max(34,String(panel.info.count).length*9+10);Layout.preferredHeight:24
                text:String(panel.info.page);horizontalAlignment:Text.AlignHCenter;verticalAlignment:Text.AlignVCenter;padding:0
                color:win.ink;validator:IntValidator{bottom:1;top:Math.max(1,panel.info.count)}
                background:Rectangle{radius:5;color:win.card;border.color:win.line}
                onAccepted:{panel.jump(Number(text));focus=false}
                onActiveFocusChanged:if(activeFocus)selectAll();else text=Qt.binding(()=>String(panel.info.page))
                Keys.onEscapePressed:focus=false
            }
            Text {text:"/  "+panel.info.count;color:win.graphite}
            Rectangle{visible:panel.width>410;Layout.leftMargin:10;Layout.rightMargin:5;width:1;height:21;color:win.line}
            Tool{visible:panel.width>410;symbol:"fit";hint:"适合宽度";onClicked:panel.resizeZoom(1,panel.width/2,0)}
            Tool{symbol:"search";objectName:"searchPDF";hint:"搜索原文";onClicked:finder.open()}
            Tool {symbol:"dots";objectName:"pdfOptions";hint:"阅读选项";onClicked:menu.open()
                FolioMenu {
                    id:menu;objectName:"pdfMenu";width:Math.min(258,panel.width-20);x:parent.width-width;y:34
                    FolioOption{symbol:"panels";objectName:"continuousMode";text:panel.continuous?"单页阅读":"连续阅读";onTriggered:panel.continuous=!panel.continuous}
                    FolioOption{symbol:"crop";objectName:"cropMode";text:(panel.cropMode==="crop"?"✓  ":"")+"框选公式    Shift 临时截图";onTriggered:{panel.selection=null;panel.cropMode=panel.cropMode==="crop"?"":"crop"}}
                    FolioOption{symbol:"addImage";objectName:"chartMode";text:(panel.cropMode==="image"?"✓  ":"")+"框选图表";onTriggered:{panel.selection=null;panel.cropMode=panel.cropMode==="image"?"":"image"}}
                    FolioOption{symbol:"case";checkable:true;checked:store.avoidEdges;text:"公式裁剪抗蹭字";onTriggered:store.avoidEdges=!store.avoidEdges}
                    FolioOption{symbol:"select";checkable:true;checked:panel.exact;text:"精确选字    Shift 拖动";onTriggered:{panel.cropMode="";panel.exact=!panel.exact}}
                    MenuRule{}
                    FolioOption{symbol:"expand";visible:win.detached;height:visible?implicitHeight:0;text:pdfWindow.visibility===Window.FullScreen?"退出全屏    F11":"全屏    F11";onTriggered:win.pdfPlacement.toggle()}
                    FolioOption{symbol:"open";objectName:"popout";text:(win.detached?"放回工作台":"独立窗口阅读")+"    Ctrl+Shift+P";onTriggered:win.detached=!win.detached}
                    FolioOption{symbol:"close";objectName:"hidePDF";visible:!win.detached;height:visible?implicitHeight:0;text:"收起原文";onTriggered:win.hidePaper()}
                    FolioOption{symbol:"pdf";text:"打开 PDF";onTriggered:pdfDialog.open()}
                    FolioOption{symbol:"cite";objectName:"toggleStream";checkable:true;checked:!!win.dataSet.stream;text:"连续摘录";onTriggered:{panel.selection=null;store.apply("stream",{value:!win.dataSet.stream})}}
                    MenuRule{}
                    FolioOption{symbol:"back";text:"上一页";enabled:panel.info.page>1;onTriggered:panel.jump(panel.info.page-1)}
                    FolioOption{symbol:"right";text:"下一页";enabled:panel.info.page<panel.info.count;onTriggered:panel.jump(panel.info.page+1)}
                    FolioOption{symbol:"fit";text:"适合宽度";onTriggered:panel.resizeZoom(1,panel.width/2,0)}
                    FolioOption{symbol:"plus";objectName:"pdfZoomIn";text:"放大";onTriggered:panel.resizeZoom(panel.zoom+.1,panel.width/2,panel.height*.4)}
                    FolioOption{symbol:"minus";text:"缩小";onTriggered:panel.resizeZoom(panel.zoom-.1,panel.width/2,panel.height*.4)}
                }
            }
        }
    }
    Tool{visible:!!panel.cropMode||win.dataSet.stream;z:4;x:10;y:win.bar+6;fill:win.card;tint:win.accent
        text:(win.dataSet.stream?"连续摘录 · ":"")+(panel.cropMode==="crop"?"公式  ⇧ 图表":panel.cropMode?"图表":"文字")+"  ×"
        onClicked:{panel.cropMode="";if(win.dataSet.stream)store.apply("stream",{value:false})}}
    Tool {anchors.centerIn:parent;visible:!panel.info.page;symbol:"pdf";text:"打开 PDF";onClicked:pdfDialog.open()}
    Shortcut{sequence:"Ctrl+F";enabled:panel.visible&&win.free;onActivated:finder.open()}
    Shortcut{sequence:"PgDown";enabled:panel.visible&&win.free&&!win.typing&&panel.info.page<panel.info.count;onActivated:panel.jump(panel.info.page+1)}
    Shortcut{sequence:"PgUp";enabled:panel.visible&&win.free&&!win.typing&&panel.info.page>1;onActivated:panel.jump(panel.info.page-1)}
    Shortcut{sequence:"Escape";enabled:panel.visible&&win.free&&!!panel.selection;onActivated:panel.selection=null}
    Popup {
        id:finder;y:win.bar+4;width:Math.min(355,panel.width-16);x:panel.width-width-8
        focus:true;padding:9;background:Paper{}
        onOpened:{term.forceActiveFocus();term.selectAll()}
        onClosed:{scan.stop();panel.matchBoxes=[];panel.result=-1}
        contentItem:RowLayout{
            TextField {
                id:term;objectName:"pdfQuery";Layout.fillWidth:true;maximumLength:300
                placeholderText:"搜索原文";onAccepted:panel.startSearch(1)
                onTextEdited:{scan.stop();panel.matchBoxes=[];panel.result=-1}
            }
            Tool{text:"上一处";onClicked:panel.startSearch(-1)}
            Tool{text:"下一处";onClicked:panel.startSearch(1)}
        }
    }
    ListView{
        id:pages;objectName:"continuousPages";visible:panel.continuous
        readonly property real sheetWidth:Math.max(1,width-30)*panel.zoom
        readonly property real marginX:(contentWidth-sheetWidth)/2
        contentWidth:Math.max(width,sheetWidth+30)
        flickableDirection:Flickable.HorizontalAndVerticalFlick
        ScrollBar.horizontal:ScrollBar{}
        WheelHandler{
            target:null;acceptedModifiers:Qt.ControlModifier
            onWheel:e=>{panel.resizeZoom(panel.zoom*Math.pow(1.1,e.angleDelta.y/120),e.x-pages.contentX,e.y-pages.contentY);e.accepted=true}
        }
        y:win.bar;width:parent.width;height:parent.height-y;clip:true
        spacing:14;cacheBuffer:320;model:visible?panel.info.count:0
        boundsBehavior:Flickable.StopAtBounds;ScrollBar.vertical:ScrollBar{}
        function updatePage(){
            let i=indexAt(width*.5,contentY+height*.4)
            if(i>=0&&!panel.selection&&panel.info.page!==i+1)store.go(i+1)
        }
        onMovementEnded:updatePage()
        onContentYChanged:if(visible)settle.restart()
        Timer{id:settle;interval:180;onTriggered:if(pages.visible&&!pages.moving)pages.updatePage()}
        delegate:Item{
            id:spread;property int pageNumber:index+1;width:pages.contentWidth
            property real ratio:store.ratioFor(index+1)
            height:leafPage.height+25
            Rectangle{
                id:leafPage;anchors.horizontalCenter:parent.horizontalCenter
                width:pages.sheetWidth;height:Math.round(width*spread.ratio)
                color:"white"
                Repeater{
                    model:win.dataSet.items.filter(p=>p.source?.rect&&p.source.page===spread.pageNumber&&p.source.path===win.dataSet.pdf?.path)
                    Rectangle{
                        z:1;property var r:modelData.source.rect
                        x:r[0]*leafPage.width;y:r[1]*leafPage.height;width:r[2]*leafPage.width;height:r[3]*leafPage.height;color:"#42f8cc36"
                    }
                }
                Image{objectName:"flowPage-"+(index+1);anchors.fill:parent;source:"image://pdf/view/"+(index+1);cache:false;sourceSize.width:Math.ceil(parent.width*1.4/160)*160}
                MouseArea{
                    anchors.fill:parent;cursorShape:Qt.IBeamCursor;preventStealing:true
                    property point start
                    property var box:null
                    onPressed:m=>{panel.selection=null;start=Qt.point(m.x,m.y);box=null;panel.chart=!!(m.modifiers&Qt.ShiftModifier)}
                    onPositionChanged:m=>{if(pressed)box=panel.bounds(start,m,width,height)}
                    onReleased:m=>{
                        if(!box||box[2]*width<5)return
                        let region=box
                        if(index+1!==panel.info.page)store.go(index+1)
                        if(!panel.cropMode&&(panel.exact||panel.chart)){
                            let result=store.range(start.x/width,start.y/height,m.x/width,m.y/height)
                            if(result.text){panel.rangeData=result;region=result.rect}
                        }
                        panel.releaseSelection(index+1,region,panel.chart)
                    }
                    ClipDrag{
                        z:2;visible:!!panel.selection&&panel.markedPage===index+1
                        property var r:panel.selection||[0,0,0,0]
                        x:r[0]*parent.width;y:r[1]*parent.height;width:r[2]*parent.width;height:r[3]*parent.height
                        Rectangle{anchors.fill:parent;color:"#333569bf";border.color:win.accent}
                    }
                    onDoubleClicked:m=>panel.jump(index+1,[m.x/width,m.y/height,0,0])
                    Rectangle{
                        property var r:parent.box||[0,0,0,0]
                        visible:parent.pressed&&!!parent.box
                        x:r[0]*parent.width;y:r[1]*parent.height;width:r[2]*parent.width;height:r[3]*parent.height;color:"#333569bf";border.color:win.accent
                    }
                }
            }
            Text{text:"第 "+(index+1)+" 页";anchors.horizontalCenter:parent.horizontalCenter;y:parent.height-21;color:win.muted;font.pixelSize:12}
        }
    }
    function bounds(start,m,w,h){
        let a=Math.max(0,Math.min(w,m.x)),b=Math.max(0,Math.min(h,m.y))
        let top=Math.min(b,start.y),bottom=Math.max(b,start.y)
        if(bottom-top<4){top=Math.max(0,top-6);bottom=Math.min(h,bottom+6)}
        return [Math.min(a,start.x)/w,top/h,Math.abs(a-start.x)/w,(bottom-top)/h]
    }
    Flickable {
        id:scroll;visible:!panel.continuous
        y:win.bar;height:parent.height-y;width:parent.width;clip:true
        contentWidth:Math.max(width,paper.width+2*marginSize)
        contentHeight:paper.height+2*marginSize
        property int marginSize: width>550?20:12
        boundsBehavior:Flickable.StopAtBounds
        ScrollBar.vertical:ScrollBar{}
        ScrollBar.horizontal:ScrollBar{}
        Rectangle {
            id:paper;objectName:"pdfPage";visible:panel.info.page>0;color:"white"
            x:(scroll.contentWidth-width)/2;y:scroll.marginSize
            width:(scroll.width-2*scroll.marginSize)*panel.zoom;height:width*panel.info.ratio
            Image {
                objectName:"pdfImage"
                anchors.fill:parent;cache:false
                source:panel.info.page?"image://pdf/"+panel.info.revision:""
                sourceSize.width:Math.ceil(parent.width*1.6/200)*200
                mipmap:true
            }
            Rectangle{
                readonly property var crop:win.dataSet.pdf?.rect||[0,0,0,0]
                visible:!!panel.info.tracing&&win.dataSet.pdf?.page===panel.info.page
                x:crop[0]*paper.width;y:crop[1]*paper.height;width:crop[2]*paper.width;height:crop[3]*paper.height
                color:Qt.alpha(win.accent,.1);border.color:win.accent;border.width:2
            }
            Repeater {
                model:panel.matchBoxes
                Rectangle {
                    objectName:"pdfHit"
                    x:modelData[0]*paper.width;y:modelData[1]*paper.height
                    width:modelData[2]*paper.width;height:modelData[3]*paper.height
                    color:"#66ff9830";border.color:"#c97217"
                }
            }
            Repeater {
                model:win.dataSet.items.filter(p=>p.source?.rect&&p.source.page===panel.info.page&&p.source.path===win.dataSet.pdf?.path)
                Item {
                    id:marker;anchors.fill:parent;property var part:modelData
                    function lines(){
                        try{return JSON.parse(part.source.locator.folioLines)}catch(e){return [part.source.rect]}
                    }
                    Repeater {
                        model:marker.lines()
                        Rectangle {
                            x:modelData[0]*paper.width;y:modelData[1]*paper.height
                            width:modelData[2]*paper.width;height:modelData[3]*paper.height
                            color:"#55f8cc36"
                            TapHandler {onTapped:win.focusCard(marker.part.id)}
                        }
                    }
                }
            }
            MouseArea {
                id:area;anchors.fill:parent;preventStealing:true;cursorShape:Qt.IBeamCursor
                acceptedButtons:Qt.LeftButton|Qt.MiddleButton
                property point start
                property point offset
                property bool selecting:false
                onPressed:m=>{panel.selection=null;panel.chart=!!(m.modifiers&Qt.ShiftModifier);selecting=!panel.cropMode&&(panel.exact||panel.chart);start=Qt.point(m.x,m.y);offset=mapToItem(scroll,m.x,m.y)}
                onPositionChanged:m=>{
                    if(!pressed)return
                    if(m.buttons&Qt.MiddleButton){
                        let p=mapToItem(scroll,m.x,m.y)
                        scroll.contentX=Math.max(0,Math.min(scroll.contentWidth-scroll.width,scroll.contentX+offset.x-p.x))
                        scroll.contentY=Math.max(0,Math.min(scroll.contentHeight-scroll.height,scroll.contentY+offset.y-p.y))
                        offset=p;return
                    }
                    panel.selection=panel.bounds(start,m,width,height)
                }
                onReleased:m=>{
                    if(m.button===Qt.MiddleButton)return
                    if(selecting&&Math.hypot(m.x-start.x,m.y-start.y)>3){
                        let result=store.range(start.x/width,start.y/height,m.x/width,m.y/height)
                        if(result.text){panel.rangeData=result;panel.releaseSelection(panel.info.page,result.rect,false)}
                        else win.notify("端点未落在文字上，已保留矩形选区")
                        return
                    }
                    let r=panel.selection
                    if(!r||r[2]*width<5||r[3]*height<4){
                        panel.selection=null
                        let p=win.dataSet.items.find(p=>{
                            let box=p.source?.rect
                            return box&&p.source.page===panel.info.page&&p.source.path===win.dataSet.pdf?.path&&m.x>=box[0]*width&&m.x<=(box[0]+box[2])*width&&m.y>=box[1]*height&&m.y<=(box[1]+box[3])*height
                        })
                        if(p)win.focusCard(p.id)
                    }else panel.releaseSelection(panel.info.page,r,panel.chart)
                }
                onWheel:e=>{
                    if(e.modifiers&Qt.ControlModifier) panel.resizeZoom(panel.zoom*Math.pow(1.1,e.angleDelta.y/120),e.x+paper.x-scroll.contentX,e.y+paper.y-scroll.contentY)
                    else e.accepted=false
                }
            }
            ClipDrag{
                objectName:"dragSelection";visible:!!panel.selection&&!area.pressed
                property var r:panel.selection||[0,0,0,0]
                x:r[0]*paper.width;y:r[1]*paper.height;width:r[2]*paper.width;height:r[3]*paper.height
            }
            Repeater{
                model:panel.rangeData?.lines||[]
                Rectangle{
                    x:modelData[0]*paper.width;y:modelData[1]*paper.height
                    width:modelData[2]*paper.width;height:modelData[3]*paper.height;color:"#603569bf"
                }
            }
            Rectangle {
                visible:!!panel.selection&&!panel.rangeData
                property var r:panel.selection||[0,0,0,0]
                x:r[0]*paper.width;y:r[1]*paper.height;width:r[2]*paper.width;height:r[3]*paper.height
                color:"#333569bf";border.color:win.accent
            }
        }
    }
    Paper {
        id:selectionMenu;objectName:"selectionMenu"
        property var r:panel.selection||[0,0,0,0]
        property real selectionTop:win.bar+paper.y+r[1]*paper.height-scroll.contentY
        property real selectionBottom:selectionTop+r[3]*paper.height
        x:Math.max(4,Math.min(panel.width-width-4,paper.x+r[0]*paper.width-scroll.contentX))
        y:Math.max(win.bar+3,Math.min(panel.height-height-4,selectionBottom+height+6>panel.height?selectionTop-height-6:selectionBottom+6))
        width:actions.width+10;height:42;radius:10
        visible:!panel.continuous&&!!panel.selection&&!area.pressed&&selectionBottom>win.bar&&selectionTop<panel.height
        onVisibleChanged:if(visible&&!win.reduced)appear.restart();else{appear.stop();opacity=1}
        NumberAnimation{id:appear;target:selectionMenu;property:"opacity";from:0;to:1;duration:120}
        Row {
            id:actions;anchors.centerIn:parent;spacing:3
            Tool {text:panel.width<365?"摘录":"摘录   Ctrl+Enter";hint:"摘录文字";onClicked:panel.capture()}
            Tool {objectName:"cropImage";symbol:"crop";text:"截图";onClicked:{
                if(store.apply("image",{rect:panel.selection}))panel.selection=null
            }}
            Tool {objectName:"cropFormula";symbol:"sigma";text:"公式";onClicked:{
                if(store.apply("crop",{rect:panel.selection})) panel.selection=null
            }}
        }
    }
}
