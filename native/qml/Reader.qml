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
    readonly property bool showToolStrip: false
    readonly property int headerHeight: win.bar
    // ——— 两层 AI 临时高亮 & 可选固化划词标注（类图注） ———
    property var aiTempHighlights: []
    property int activeSpotlightId: -1
    property var preSpotlightState: null
    property var pinDraft: null
    readonly property var pinColors: ({
        yellow: { fill: "#48facc15", border: "#eab308", badge: "#ca8a04", label: "黄" },
        blue:   { fill: "#3d60a5fa", border: "#3b82f6", badge: "#2563eb", label: "蓝" },
        green:  { fill: "#3d34d399", border: "#10b981", badge: "#059669", label: "绿" },
        pink:   { fill: "#3df472b6", border: "#ec4899", badge: "#db2777", label: "粉" }
    })
    function circledNum(n) {
        const map = ["①","②","③","④","⑤","⑥","⑦","⑧","⑨","⑩"]
        const i = Number(n) - 1
        return (i >= 0 && i < map.length) ? map[i] : String(n)
    }
    function setAiTempHighlights(list) {
        aiTempHighlights = Array.isArray(list) ? list : []
        activeSpotlightId = -1
    }
    function addAiTempHighlight(hl, autoSpotlight) {
        if (!hl || hl.id === undefined) return
        const next = aiTempHighlights.filter(h => Number(h.id) !== Number(hl.id))
        next.push(hl)
        aiTempHighlights = next
        if (autoSpotlight && hl.found) spotlightAiHighlight(hl.id, true)
    }
    function clearAiTempHighlights() {
        aiTempHighlights = []
        activeSpotlightId = -1
        preSpotlightState = null
    }
    function removeAiTempHighlight(hlId) {
        aiTempHighlights = aiTempHighlights.filter(h => Number(h.id) !== Number(hlId))
        if (Number(activeSpotlightId) === Number(hlId)) clearAiSpotlight()
    }
    function clearAiSpotlight() {
        activeSpotlightId = -1
        if (preSpotlightState) {
            const st = preSpotlightState
            preSpotlightState = null
            if (continuous) {
                if (info.page !== Number(st.page)) store.go(Number(st.page))
                const maxY = Math.max(0, pages.contentHeight - pages.height)
                pages.contentY = Math.max(0, Math.min(maxY, Number(st.contentY || 0)))
                win.afterPage(() => {
                    const maxY2 = Math.max(0, pages.contentHeight - pages.height)
                    pages.contentY = Math.max(0, Math.min(maxY2, Number(st.contentY || 0)))
                })
            } else {
                if (info.page !== Number(st.page)) {
                    jump(Number(st.page))
                    win.afterPage(() => {
                        const maxY = Math.max(0, scroll.contentHeight - scroll.height)
                        scroll.contentY = Math.max(0, Math.min(maxY, Number(st.contentY || 0)))
                    })
                } else {
                    const maxY = Math.max(0, scroll.contentHeight - scroll.height)
                    scroll.contentY = Math.max(0, Math.min(maxY, Number(st.contentY || 0)))
                }
            }
        }
    }
    function spotlightAiHighlight(hlId, scrollToIt, isPreviewHover) {
        const hl = aiTempHighlights.find(h => Number(h.id) === Number(hlId))
        if (!hl) return
        activeSpotlightId = Number(hlId)
        if (scrollToIt && hl.page) {
            if (isPreviewHover) {
                if (!preSpotlightState) {
                    preSpotlightState = {
                        page: Number(info.page || 1),
                        contentY: continuous ? pages.contentY : scroll.contentY,
                        continuous: !!continuous
                    }
                }
            } else {
                preSpotlightState = null
            }
            const targetRect = (hl.rect && hl.rect.length === 4) ? hl.rect : (hl.boxes && hl.boxes.length ? hl.boxes[0] : null)
            if (continuous) {
                const idx = Math.max(0, Number(hl.page) - 1)
                if (info.page !== Number(hl.page)) store.go(Number(hl.page))
                pages.positionViewAtIndex(idx, ListView.Beginning)
                if (targetRect) {
                    win.afterPage(() => {
                        const item = pages.itemAtIndex(idx)
                        if (item) {
                            const targetY = item.y + targetRect[1] * Math.max(1, item.height - 25) - pages.height * 0.28
                            pages.contentY = Math.max(0, Math.min(Math.max(0, pages.contentHeight - pages.height), targetY))
                        }
                    })
                }
            } else {
                if (info.page !== Number(hl.page)) jump(Number(hl.page), targetRect)
                else if (targetRect) {
                    scroll.contentY = Math.max(0, Math.min(Math.max(0, scroll.contentHeight - scroll.height), targetRect[1] * paper.height + paper.y - scroll.height * 0.28))
                }
            }
        }
    }
    function openPinEditor(entry, isExisting) {
        if (!entry) return
        const boxes = Array.isArray(entry.boxes) && entry.boxes.length ? entry.boxes : (entry.rect ? [entry.rect] : [])
        const rect = (entry.rect && entry.rect.length === 4) ? entry.rect : (boxes.length ? boxes[0] : [0, 0, 0, 0])
        pinDraft = {
            id: isExisting ? String(entry.id || "") : "",
            tempId: isExisting ? -1 : Number(entry.id !== undefined ? entry.id : -1),
            page: Number(entry.page || info.page || 1),
            boxes: boxes,
            rect: rect,
            quote: String(entry.quote || ""),
            note: String(entry.note || ""),
            color: String(entry.color || "yellow"),
            isExisting: !!isExisting
        }
        pinNoteInput.text = pinDraft.note
        pdfPinPopup.open()
        Qt.callLater(() => pinNoteInput.forceActiveFocus())
    }
    function clampHorizontalScroll() {
        if (zoom <= 1.02) {
            scroll.contentX = 0
            pages.contentX = 0
        } else {
            scroll.contentX = Math.max(0, Math.min(Math.max(0, scroll.contentWidth - scroll.width), scroll.contentX))
            pages.contentX = Math.max(0, Math.min(Math.max(0, pages.contentWidth - pages.width), pages.contentX))
        }
    }
    onWidthChanged: Qt.callLater(clampHorizontalScroll)
    onZoomChanged: Qt.callLater(clampHorizontalScroll)
    readonly property string selectedText: {
        if (rangeData && rangeData.text) return String(rangeData.text).trim()
        if (selection && markedPage === info.page && selection.length === 4) {
            return String(store.extract(selection[0], selection[1], selection[2], selection[3]) || "").trim()
        }
        return ""
    }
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
            if(centroid.position.y<panel.headerHeight)return
            panel.selection=null
            panel.resizeZoom(panel.zoom*delta,centroid.position.x,centroid.position.y-panel.headerHeight)
        }
    }
    onInfoChanged:{if(!info.tracing)beforeTrace=null;selection=null;scroll.contentY=0;matchBoxes=[];result=-1;if(scan)scan.stop()}
    Rectangle {
        width:parent.width;height:win.bar;color:win.tools
        Rectangle{height:1;width:parent.width;color:win.line;anchors.bottom:parent.bottom}
        RowLayout {
            anchors.fill:parent;anchors.leftMargin:panel.width>540?14:8;anchors.rightMargin:8;spacing:panel.width>540?6:3
            Tool {visible:!win.detached&&win.rail===0;symbol:"side";hint:"文库";onClicked:win.toggle()}
            Tool{visible:!!panel.info.tracing;objectName:"traceReturn";symbol:"back";hint:"返回原阅读位置";onClicked:panel.returnFromTrace()}
            Glyph {Layout.preferredWidth:16;Layout.preferredHeight:16;symbol:"pdf";tint:"#d35442"}
            Text {Layout.fillWidth:true;Layout.minimumWidth:24;text:win.dataSet.pdf?.label||"原文";elide:Text.ElideMiddle;color:win.ink;font.pixelSize:13;textFormat:Text.PlainText}
            // 内联精简模式图标（合一单栏，省去原第二行 34px 工具条）
            Row {
                visible: !testing && panel.info.page > 0 && panel.width >= 380
                spacing: 2
                Tool {
                    width: 24; height: 24; inset: 4; symbol: "select"; steady: true
                    hint: "选字模式（默认）"
                    fill: panel.cropMode === "" ? Qt.alpha(win.accent, 0.16) : "transparent"
                    tint: panel.cropMode === "" ? win.accent : win.graphite
                    onClicked: panel.cropMode = ""
                }
                Tool {
                    width: 24; height: 24; inset: 4; symbol: "sigma"; steady: true
                    hint: "框选公式（OCR）"
                    fill: panel.cropMode === "crop" ? Qt.alpha(win.accent, 0.16) : "transparent"
                    tint: panel.cropMode === "crop" ? win.accent : win.graphite
                    onClicked: { panel.selection = null; panel.cropMode = panel.cropMode === "crop" ? "" : "crop" }
                }
                Tool {
                    width: 24; height: 24; inset: 4; symbol: "addImage"; steady: true
                    hint: "框选图表"
                    fill: panel.cropMode === "image" ? Qt.alpha(win.accent, 0.16) : "transparent"
                    tint: panel.cropMode === "image" ? win.accent : win.graphite
                    onClicked: { panel.selection = null; panel.cropMode = panel.cropMode === "image" ? "" : "image" }
                }
                Tool {
                    visible: panel.width >= 470
                    width: 24; height: 24; inset: 4; symbol: "panels"; steady: true
                    hint: panel.continuous ? "切回单页阅读" : "开启连续阅读"
                    fill: panel.continuous ? Qt.alpha(win.accent, 0.16) : "transparent"
                    tint: panel.continuous ? win.accent : win.graphite
                    onClicked: panel.continuous = !panel.continuous
                }
            }
            TextField {
                id:pageInput;objectName:"pageInput";Layout.preferredWidth:Math.max(34,String(panel.info.count).length*9+10);Layout.preferredHeight:24
                text:String(panel.info.page);horizontalAlignment:Text.AlignHCenter;verticalAlignment:Text.AlignVCenter;padding:0
                color:win.ink;validator:IntValidator{bottom:1;top:Math.max(1,panel.info.count)}
                background:Rectangle{radius:5;color:win.card;border.color:win.line}
                onAccepted:{panel.jump(Number(text));focus=false}
                onActiveFocusChanged:if(activeFocus)selectAll();else text=Qt.binding(()=>String(panel.info.page))
                Keys.onEscapePressed:focus=false
            }
            Text {text:"/ "+panel.info.count;color:win.graphite;font.pixelSize:12}
            Tool {
                visible: false
                height: 24; size: 11; inset: 6; steady: true
                text: "清标注"
                tint: win.dark ? "#fbbf24" : "#b45309"
                fill: win.dark ? "#422c0c" : "#fef3c7"
                hint: "清除本次 AI 临时高亮（已固化保存的划词标注会保留）"
                onClicked: panel.clearAiTempHighlights()
            }
            Tool{visible:panel.width>410;width:24;height:24;inset:4;symbol:"fit";hint:"适合宽度";onClicked:panel.resizeZoom(1,panel.width/2,0)}
            Tool{width:24;height:24;inset:4;symbol:"search";objectName:"searchPDF";hint:"搜索原文";onClicked:finder.open()}
            Tool{visible:!testing&&panel.info.page>0&&panel.width>=440;width:24;height:24;inset:4;symbol:"open";hint:win.detached?"放回工作台 (Ctrl+Shift+P)":"独立窗口阅读 (Ctrl+Shift+P)";onClicked:win.detached=!win.detached}
            Tool {
                visible: !testing && win.detached
                objectName: "pdfAiToggle"
                width: 26; height: 24; inset: 4; steady: true
                symbol: "star"
                tint: (typeof aiSidebar !== "undefined" && aiSidebar && aiSidebar.expanded) ? win.accent : win.muted
                fill: (typeof aiSidebar !== "undefined" && aiSidebar && aiSidebar.expanded) ? (win.dark ? "#1e324d" : Qt.alpha(win.accent, 0.14)) : "transparent"
                hint: (typeof aiSidebar !== "undefined" && aiSidebar && aiSidebar.expanded) ? "收起 AI 助手 (Ctrl+Shift+A)" : "在 PDF 窗口展开 AI 助手 (Ctrl+Shift+A)"
                onClicked: if (typeof aiSidebar !== "undefined" && aiSidebar) aiSidebar.expanded = !aiSidebar.expanded
                Rectangle {
                    visible: typeof aiSidebar !== "undefined" && aiSidebar && aiSidebar.pendingProposalCount > 0 && !aiSidebar.expanded
                    width: 6; height: 6; radius: 3; color: "#f59e0b"
                    anchors.right: parent.right; anchors.top: parent.top
                    anchors.rightMargin: 2; anchors.topMargin: 2
                }
            }
            Tool {width:24;height:24;inset:4;symbol:"dots";objectName:"pdfOptions";hint:"阅读选项";onClicked:menu.open()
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
        Rectangle{height:1;width:parent.width;color:win.line;anchors.bottom:parent.bottom}
    }
    // 顶部快捷图标工具栏（默认选字模式，无需打开三点菜单即可切换公式/图表/阅读/缩放）
    Rectangle {
        id: toolStrip
        objectName: "pdfToolStrip"
        visible: panel.showToolStrip
        y: win.bar
        width: parent.width
        height: 34
        color: win.tools
        z: 5
        Flickable {
            anchors.fill: parent
            anchors.leftMargin: 6
            anchors.rightMargin: 6
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            flickableDirection: Flickable.HorizontalFlick
            contentWidth: stripRow.implicitWidth
            contentHeight: height
            Row {
                id: stripRow
                anchors.verticalCenter: parent.verticalCenter
                spacing: 3
                Tool {
                    width: 26; height: 26; inset: 4; symbol: "select"
                    hint: "选字模式（默认）"
                    fill: panel.cropMode === "" ? Qt.alpha(win.accent, 0.16) : "transparent"
                    tint: panel.cropMode === "" ? win.accent : win.graphite
                    onClicked: { panel.cropMode = "" }
                }
                Tool {
                    width: 26; height: 26; inset: 4; symbol: "sigma"
                    hint: "框选公式（自动适应 + OCR；再次点击恢复选字）"
                    fill: panel.cropMode === "crop" ? Qt.alpha(win.accent, 0.16) : "transparent"
                    tint: panel.cropMode === "crop" ? win.accent : win.graphite
                    onClicked: { panel.selection = null; panel.cropMode = panel.cropMode === "crop" ? "" : "crop" }
                }
                Tool {
                    width: 26; height: 26; inset: 4; symbol: "addImage"
                    hint: "框选图表（原彩截图；再次点击恢复选字）"
                    fill: panel.cropMode === "image" ? Qt.alpha(win.accent, 0.16) : "transparent"
                    tint: panel.cropMode === "image" ? win.accent : win.graphite
                    onClicked: { panel.selection = null; panel.cropMode = panel.cropMode === "image" ? "" : "image" }
                }
                Rectangle { width: 1; height: 16; anchors.verticalCenter: parent.verticalCenter; color: win.line }
                Tool {
                    width: 26; height: 26; inset: 4; symbol: "panels"
                    hint: panel.continuous ? "当前：连续阅读（点击切回单页）" : "当前：单页阅读（点击开启连续阅读）"
                    fill: panel.continuous ? Qt.alpha(win.accent, 0.16) : "transparent"
                    tint: panel.continuous ? win.accent : win.graphite
                    onClicked: panel.continuous = !panel.continuous
                }
                Tool {
                    width: 26; height: 26; inset: 4; symbol: "cite"
                    hint: win.dataSet.stream ? "连续摘录已开启（磁吸到草稿柱）" : "连续摘录已关闭（复制到剪贴板）"
                    fill: win.dataSet.stream ? Qt.alpha(win.accent, 0.16) : "transparent"
                    tint: win.dataSet.stream ? win.accent : win.graphite
                    onClicked: { panel.selection = null; store.apply("stream", { value: !win.dataSet.stream }) }
                }
                Rectangle { width: 1; height: 16; anchors.verticalCenter: parent.verticalCenter; color: win.line }
                Tool {
                    width: 24; height: 26; inset: 4; symbol: "minus"
                    hint: "缩小"
                    onClicked: panel.resizeZoom(panel.zoom - 0.15, panel.width / 2, panel.height * 0.4)
                }
                Tool {
                    height: 26; size: 11; inset: 5
                    text: Math.round(panel.zoom * 100) + "%"
                    hint: "重置为适合宽度"
                    tint: win.ink
                    onClicked: panel.resizeZoom(1, panel.width / 2, 0)
                }
                Tool {
                    width: 24; height: 26; inset: 4; symbol: "plus"
                    hint: "放大"
                    onClicked: panel.resizeZoom(panel.zoom + 0.15, panel.width / 2, panel.height * 0.4)
                }
                Tool {
                    width: 26; height: 26; inset: 4; symbol: "fit"
                    hint: "适合宽度"
                    onClicked: panel.resizeZoom(1, panel.width / 2, 0)
                }
                Rectangle { width: 1; height: 16; anchors.verticalCenter: parent.verticalCenter; color: win.line }
                Tool {
                    width: 26; height: 26; inset: 4; symbol: "open"
                    hint: win.detached ? "放回工作台 (Ctrl+Shift+P)" : "独立窗口阅读 (Ctrl+Shift+P)"
                    fill: win.detached ? Qt.alpha(win.accent, 0.16) : "transparent"
                    tint: win.detached ? win.accent : win.graphite
                    onClicked: win.detached = !win.detached
                }
                Tool {
                    visible: !win.detached
                    width: 26; height: 26; inset: 4; symbol: "close"
                    hint: "收起 PDF 原文"
                    tint: win.muted
                    onClicked: win.hidePaper()
                }
            }
        }
        Rectangle { anchors.bottom: parent.bottom; width: parent.width; height: 1; color: win.line }
    }
    Tool{visible:testing&&(!!panel.cropMode||win.dataSet.stream);z:4;x:10;y:panel.headerHeight+6;fill:win.card;tint:win.accent
        text:(win.dataSet.stream?"连续摘录 · ":"")+(panel.cropMode==="crop"?"公式  ⇧ 图表":panel.cropMode?"图表":"文字")+"  ×"
        onClicked:{panel.cropMode="";if(win.dataSet.stream)store.apply("stream",{value:false})}}
    Tool {anchors.centerIn:parent;visible:!panel.info.page;symbol:"pdf";text:"打开 PDF";onClicked:pdfDialog.open()}
    Shortcut{sequence:"Ctrl+F";enabled:panel.visible&&win.free;onActivated:finder.open()}
    Shortcut{sequence:"PgDown";enabled:panel.visible&&!win.typing&&!finder.visible&&panel.info.page<panel.info.count;onActivated:panel.jump(panel.info.page+1)}
    Shortcut{sequence:"PgUp";enabled:panel.visible&&!win.typing&&!finder.visible&&panel.info.page>1;onActivated:panel.jump(panel.info.page-1)}
    Shortcut{sequence:"Escape";enabled:panel.visible&&win.free&&!!panel.selection;onActivated:panel.selection=null}
    Popup {
        id:finder;y:panel.headerHeight+4;width:Math.min(355,panel.width-16);x:panel.width-width-8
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
        y:panel.headerHeight;width:parent.width;height:parent.height-y;clip:true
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
                // 持久划词标注（类图注，连续阅读模式）
                Repeater {
                    model: win.pdfAnnotations(win.dataSet.pdf?.path, spread.pageNumber)
                    Item {
                        id: flowAnnItem; anchors.fill: parent; z: 3
                        property var ann: modelData
                        readonly property var cSpec: panel.pinColors[ann.color] || panel.pinColors.yellow
                        readonly property var boxList: Array.isArray(ann.boxes) && ann.boxes.length ? ann.boxes : (ann.rect ? [ann.rect] : [])
                        Repeater {
                            model: flowAnnItem.boxList
                            Rectangle {
                                x: modelData[0]*leafPage.width; y: modelData[1]*leafPage.height
                                width: modelData[2]*leafPage.width; height: modelData[3]*leafPage.height
                                color: flowAnnItem.cSpec.fill
                            }
                        }
                        Rectangle {
                            visible: flowAnnItem.boxList.length > 0
                            readonly property var fb: flowAnnItem.boxList[0] || [0,0,0,0]
                            x: Math.max(0, Math.min(leafPage.width - 14, (fb[0]+fb[2])*leafPage.width - 6))
                            y: Math.max(0, fb[1]*leafPage.height - 6)
                            width: 14; height: 14; radius: 7; color: flowAnnItem.cSpec.badge
                            border.width: 1.5; border.color: "#ffffff"
                            HoverHandler { onHoveredChanged: if (hovered) win.showPinPreview(flowAnnItem.ann.note || flowAnnItem.ann.quote, parent, Qt.point(7, 14)); else win.hidePinPreview(parent) }
                            MouseArea {
                                anchors.fill: parent; acceptedButtons: Qt.LeftButton|Qt.RightButton; cursorShape: Qt.PointingHandCursor
                                onClicked: m => {
                                    if (m.button === Qt.RightButton) { win.deletePdfAnnotation(win.dataSet.pdf?.path, flowAnnItem.ann.id); win.notify("已删除 PDF 标注") }
                                    else panel.openPinEditor(flowAnnItem.ann, true)
                                }
                            }
                        }
                    }
                }
                // AI 引用悬停时的金色低透明度 marker（仅在悬停编号时出现，默认保持 PDF 画面纯净）
                Repeater {
                    model: panel.aiTempHighlights.filter(h => Number(h.id) === Number(panel.activeSpotlightId) && Number(h.page) === spread.pageNumber)
                    Item {
                        id: flowAiHl; anchors.fill: parent; z: 4
                        property var hl: modelData
                        readonly property var boxList: Array.isArray(hl.boxes) && hl.boxes.length ? hl.boxes : (hl.rect ? [hl.rect] : [])
                        Repeater {
                            model: flowAiHl.boxList
                            Rectangle {
                                x: modelData[0]*leafPage.width; y: modelData[1]*leafPage.height
                                width: modelData[2]*leafPage.width; height: modelData[3]*leafPage.height
                                radius: 3
                                color: "#45f59e0b"
                                border.width: 0
                            }
                        }
                    }
                }
                Repeater{
                    model:(panel.markedPage===spread.pageNumber&&panel.rangeData?.lines)?panel.rangeData.lines:[]
                    Rectangle{
                        z:2
                        x:modelData[0]*leafPage.width;y:modelData[1]*leafPage.height
                        width:modelData[2]*leafPage.width;height:modelData[3]*leafPage.height
                        color:"#603569bf"
                    }
                }
                MouseArea{
                    anchors.fill:parent;cursorShape:Qt.IBeamCursor;preventStealing:true
                    property point start
                    property var box:null
                    property bool selecting:false
                    onPressed:m=>{
                        panel.selection=null;panel.rangeData=null;box=null
                        start=Qt.point(m.x,m.y)
                        panel.chart=!!(m.modifiers&Qt.ShiftModifier)
                        selecting=!panel.cropMode&&(testing?(panel.exact||panel.chart):!panel.chart)
                        if(selecting&&index+1!==panel.info.page)store.go(index+1)
                    }
                    onPositionChanged:m=>{
                        if(!pressed)return
                        if(selecting&&!testing){
                            if(Math.hypot(m.x-start.x,m.y-start.y)<3)return
                            const res=store.range(start.x/width,start.y/height,m.x/width,m.y/height)
                            if(res&&res.text){
                                panel.rangeData=res
                                panel.selection=res.rect
                                panel.markedPage=index+1
                            }else{
                                panel.rangeData=null
                                panel.selection=null
                            }
                            return
                        }
                        box=panel.bounds(start,m,width,height)
                    }
                    onReleased:m=>{
                        if(selecting&&!testing){
                            if(Math.hypot(m.x-start.x,m.y-start.y)<=3)return
                            const result=store.range(start.x/width,start.y/height,m.x/width,m.y/height)
                            if(result&&result.text){
                                panel.rangeData=result
                                panel.releaseSelection(index+1,result.rect,false)
                            }else{
                                panel.rangeData=null
                                panel.selection=null
                            }
                            return
                        }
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
                        z:2;visible:!!panel.selection&&panel.markedPage===index+1&&!(!testing&&!panel.cropMode&&panel.rangeData)
                        property var r:panel.selection||[0,0,0,0]
                        x:r[0]*parent.width;y:r[1]*parent.height;width:r[2]*parent.width;height:r[3]*parent.height
                        Rectangle{anchors.fill:parent;color:"#333569bf";border.color:win.accent}
                    }
                    onDoubleClicked:m=>panel.jump(index+1,[m.x/width,m.y/height,0,0])
                    Rectangle{
                        property var r:parent.box||[0,0,0,0]
                        visible:parent.pressed&&!!parent.box&&!parent.selecting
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
        y:panel.headerHeight;height:parent.height-y;width:parent.width;clip:true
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
            // 持久划词标注（类图注，单页模式）
            Repeater {
                model: win.pdfAnnotations(win.dataSet.pdf?.path, panel.info.page)
                Item {
                    id: singleAnnItem; anchors.fill: parent; z: 3
                    property var ann: modelData
                    readonly property var cSpec: panel.pinColors[ann.color] || panel.pinColors.yellow
                    readonly property var boxList: Array.isArray(ann.boxes) && ann.boxes.length ? ann.boxes : (ann.rect ? [ann.rect] : [])
                    Repeater {
                        model: singleAnnItem.boxList
                        Rectangle {
                            x: modelData[0]*paper.width; y: modelData[1]*paper.height
                            width: modelData[2]*paper.width; height: modelData[3]*paper.height
                            color: singleAnnItem.cSpec.fill
                        }
                    }
                    Rectangle {
                        visible: singleAnnItem.boxList.length > 0
                        readonly property var fb: singleAnnItem.boxList[0] || [0,0,0,0]
                        x: Math.max(0, Math.min(paper.width - 14, (fb[0]+fb[2])*paper.width - 6))
                        y: Math.max(0, fb[1]*paper.height - 6)
                        width: 14; height: 14; radius: 7; color: singleAnnItem.cSpec.badge
                        border.width: 1.5; border.color: "#ffffff"
                        HoverHandler { onHoveredChanged: if (hovered) win.showPinPreview(singleAnnItem.ann.note || singleAnnItem.ann.quote, parent, Qt.point(7, 14)); else win.hidePinPreview(parent) }
                        MouseArea {
                            anchors.fill: parent; acceptedButtons: Qt.LeftButton|Qt.RightButton; cursorShape: Qt.PointingHandCursor
                            onClicked: m => {
                                if (m.button === Qt.RightButton) { win.deletePdfAnnotation(win.dataSet.pdf?.path, singleAnnItem.ann.id); win.notify("已删除 PDF 标注") }
                                else panel.openPinEditor(singleAnnItem.ann, true)
                            }
                        }
                    }
                }
            }
            // AI 引用悬停时的金色低透明度 marker（仅在悬停编号时出现，默认保持 PDF 画面纯净）
            Repeater {
                model: panel.aiTempHighlights.filter(h => Number(h.id) === Number(panel.activeSpotlightId) && Number(h.page) === panel.info.page)
                Item {
                    id: singleAiHl; anchors.fill: parent; z: 4
                    property var hl: modelData
                    readonly property var boxList: Array.isArray(hl.boxes) && hl.boxes.length ? hl.boxes : (hl.rect ? [hl.rect] : [])
                    Repeater {
                        model: singleAiHl.boxList
                        Rectangle {
                            x: modelData[0]*paper.width; y: modelData[1]*paper.height
                            width: modelData[2]*paper.width; height: modelData[3]*paper.height
                            radius: 3
                            color: "#45f59e0b"
                            border.width: 0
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
                onPressed:m=>{
                    panel.selection=null;panel.rangeData=null
                    panel.chart=!!(m.modifiers&Qt.ShiftModifier)
                    selecting=!panel.cropMode&&(testing?(panel.exact||panel.chart):!panel.chart)
                    start=Qt.point(m.x,m.y);offset=mapToItem(scroll,m.x,m.y)
                }
                onPositionChanged:m=>{
                    if(!pressed)return
                    if(m.buttons&Qt.MiddleButton){
                        let p=mapToItem(scroll,m.x,m.y)
                        scroll.contentX=Math.max(0,Math.min(scroll.contentWidth-scroll.width,scroll.contentX+offset.x-p.x))
                        scroll.contentY=Math.max(0,Math.min(scroll.contentHeight-scroll.height,scroll.contentY+offset.y-p.y))
                        offset=p;return
                    }
                    if(selecting&&!testing){
                        if(Math.hypot(m.x-start.x,m.y-start.y)<3)return
                        const res=store.range(start.x/width,start.y/height,m.x/width,m.y/height)
                        if(res&&res.text){
                            panel.rangeData=res
                            panel.selection=res.rect
                            panel.markedPage=panel.info.page
                        }else{
                            panel.rangeData=null
                            panel.selection=null
                        }
                        return
                    }
                    panel.selection=panel.bounds(start,m,width,height)
                }
                onReleased:m=>{
                    if(m.button===Qt.MiddleButton)return
                    if(selecting&&Math.hypot(m.x-start.x,m.y-start.y)>3){
                        let result=store.range(start.x/width,start.y/height,m.x/width,m.y/height)
                        if(result&&result.text){panel.rangeData=result;panel.releaseSelection(panel.info.page,result.rect,false)}
                        else{
                            if(testing)win.notify("端点未落在文字上，已保留矩形选区")
                            else{panel.selection=null;panel.rangeData=null}
                        }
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
        property real selectionTop:panel.headerHeight+paper.y+r[1]*paper.height-scroll.contentY
        property real selectionBottom:selectionTop+r[3]*paper.height
        x:Math.max(4,Math.min(panel.width-width-4,paper.x+r[0]*paper.width-scroll.contentX))
        y:Math.max(panel.headerHeight+3,Math.min(panel.height-height-4,selectionBottom+height+6>panel.height?selectionTop-height-6:selectionBottom+6))
        width:actions.width+10;height:42;radius:10
        visible:!panel.continuous&&!!panel.selection&&!area.pressed&&selectionBottom>panel.headerHeight&&selectionTop<panel.height
        onVisibleChanged:if(visible&&!win.reduced)appear.restart();else{appear.stop();opacity=1}
        NumberAnimation{id:appear;target:selectionMenu;property:"opacity";from:0;to:1;duration:120}
        Row {
            id:actions;anchors.centerIn:parent;spacing:3
            Tool {text:panel.width<365?"摘录":"摘录   Ctrl+Enter";hint:"摘录文字";onClicked:panel.capture()}
            Tool {visible:!testing&&editor.pageOpen;objectName:"insertPdfSelection";symbol:"align";text:"插入笔记";tint:win.link;hint:"插入到当前打开的笔记碎片";onClicked:{
                const t=panel.selectedText
                if(!t){win.notify("未选中文字");return}
                if(editor.insertMarkdownText(t)){win.notify("已插入当前笔记");panel.selection=null}
            }}
            Tool {visible:!testing;objectName:"pinPdfSelection";symbol:"pin";text:"标记";tint:win.dark?"#fbbf24":"#b45309";hint:"保存为持久划词标注并可写批注";onClicked:{
                const t=panel.selectedText
                if(!t){win.notify("未选中文字");return}
                panel.openPinEditor({page:panel.info.page,boxes:panel.rangeData?.lines||[panel.selection],rect:panel.selection,quote:t,note:"",color:"yellow"},false)
                panel.selection=null
            }}
            Tool {visible:!testing&&((ai.featureCatalog||[]).length>=0&&ai.isFeatureEnabled("daily_qa"));objectName:"askAiPdfSelection";symbol:"star";text:"问 AI";tint:"#2563eb";hint:"让 AI 结合 PDF 当前页与笔记库解释选区";onClicked:{
                const t=panel.selectedText
                if(!t){win.notify("未选中文字");return}
                aiSidebar.askAboutPdfSelection(t,panel.info.page)
                panel.selection=null
            }}
            Tool {visible:!testing&&((ai.featureCatalog||[]).length>=0&&ai.isFeatureEnabled("pdf_breakdown"));objectName:"pdfTemplateBreakdown";symbol:"sheets";text:"按模板拆卡";tint:win.dark?"#2dd4bf":"#0f766e";hint:"按 Sheet 模板将选区拆解成新碎片提案（待核对）";onClicked:{
                const t=panel.selectedText
                if(!t){win.notify("未选中文字");return}
                if(!ai.configured){win.openAiSettings();return}
                const tpls=win.readSheetTemplates()
                if(tpls.length<=1){
                    ai.proposeFragmentFromPdf(tpls.length?tpls[0].name:"",t,panel.info.page)
                    aiSidebar.openTab(2)
                    win.notify("正在按模板拆解 PDF 选区，生成后将出现在提案列表")
                    panel.selection=null
                }else{
                    pdfTplMenu.pendingText=t
                    pdfTplMenu.pendingPage=panel.info.page
                    pdfTplMenu.open()
                }
            }
                FolioMenu{
                    id:pdfTplMenu
                    property string pendingText:""
                    property int pendingPage:0
                    y:-height-6
                    Repeater{
                        model:win.readSheetTemplates()
                        FolioOption{
                            symbol:"sheets"
                            text:modelData.name
                            onTriggered:{
                                ai.proposeFragmentFromPdf(modelData.name,pdfTplMenu.pendingText,pdfTplMenu.pendingPage)
                                aiSidebar.openTab(2)
                                win.notify("正在按「"+modelData.name+"」拆解 PDF 选区…")
                                panel.selection=null
                            }
                        }
                    }
                }
            }
            Tool {objectName:"cropImage";symbol:"crop";text:"截图";onClicked:{
                if(store.apply("image",{rect:panel.selection}))panel.selection=null
            }}
            Tool {objectName:"cropFormula";symbol:"sigma";text:"公式";onClicked:{
                if(store.apply("crop",{rect:panel.selection})) panel.selection=null
            }}
        }
    }
    Popup {
        id: pdfPinPopup
        objectName: "pdfPinPopup"
        parent: panel
        anchors.centerIn: parent
        width: Math.min(340, panel.width - 24)
        padding: 14; modal: true; focus: true
        closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutside
        background: Rectangle {
            radius: 10; color: win.surface; border.width: 1; border.color: win.writerLine
            Shade { blur: 24; rise: 6; strength: win.dark ? 0.32 : 0.14 }
        }
        contentItem: Column {
            spacing: 10
            RowLayout {
                width: parent.width
                Text {
                    Layout.fillWidth: true
                    text: (panel.pinDraft && panel.pinDraft.isExisting) ? "编辑 PDF 划词标注" : "保存为持久 PDF 标注"
                    font.pixelSize: 13; font.bold: true; color: win.ink; textFormat: Text.PlainText
                }
                Text {
                    text: panel.pinDraft ? ("P." + panel.pinDraft.page) : ""
                    font.pixelSize: 11; color: win.muted
                }
            }
            Rectangle {
                width: parent.width; height: Math.min(54, quoteTxt.implicitHeight + 10); radius: 6; color: win.soft
                Text {
                    id: quoteTxt
                    anchors.fill: parent; anchors.margins: 5
                    font.pixelSize: 11; color: win.muted; wrapMode: Text.Wrap; maximumLineCount: 2; elide: Text.ElideRight
                    textFormat: Text.PlainText
                    text: panel.pinDraft ? String(panel.pinDraft.quote || "") : ""
                }
            }
            Row {
                spacing: 8
                Text { text: "颜色"; font.pixelSize: 11; color: win.muted; anchors.verticalCenter: parent.verticalCenter }
                Repeater {
                    model: ["yellow", "blue", "green", "pink"]
                    Rectangle {
                        readonly property var cSpec: panel.pinColors[modelData]
                        readonly property bool picked: panel.pinDraft && panel.pinDraft.color === modelData
                        width: 22; height: 22; radius: 11; color: cSpec.badge
                        border.width: picked ? 2 : 0; border.color: win.ink
                        Text { anchors.centerIn: parent; text: picked ? "✓" : ""; font.pixelSize: 11; font.bold: true; color: "#ffffff" }
                        MouseArea {
                            anchors.fill: parent; cursorShape: Qt.PointingHandCursor
                            onClicked: if (panel.pinDraft) panel.pinDraft = Object.assign({}, panel.pinDraft, { color: modelData })
                        }
                    }
                }
            }
            Rectangle {
                width: parent.width; height: 68; radius: 6; color: win.tools; border.width: 1; border.color: win.line
                ScrollView {
                    anchors.fill: parent; anchors.margins: 2; clip: true
                    TextArea {
                        id: pinNoteInput
                        font.pixelSize: 12; color: win.ink; wrapMode: TextEdit.Wrap; selectByMouse: true
                        textFormat: TextEdit.PlainText
                        placeholderText: "补充批注要点（悬停标注圆点即可查看）"
                        placeholderTextColor: win.muted; background: null
                    }
                }
            }
            RowLayout {
                width: parent.width; spacing: 6
                Tool {
                    visible: !!(panel.pinDraft && panel.pinDraft.isExisting)
                    height: 28; size: 11; inset: 8; steady: true
                    text: "删除"; tint: "#dc2626"; fill: "transparent"
                    onClicked: {
                        if (panel.pinDraft && panel.pinDraft.id) {
                            win.deletePdfAnnotation(win.dataSet.pdf?.path, panel.pinDraft.id)
                            win.notify("已删除 PDF 标注")
                        }
                        pdfPinPopup.close()
                    }
                }
                Item { Layout.fillWidth: true }
                Tool {
                    height: 28; size: 11; inset: 9; steady: true
                    text: "保存并写入笔记"; fill: win.soft; tint: win.ink
                    onClicked: {
                        const d = panel.pinDraft
                        if (!d) { pdfPinPopup.close(); return }
                        const savedNote = pinNoteInput.text.trim()
                        win.savePdfAnnotation(win.dataSet.pdf?.path, Object.assign({}, d, { note: savedNote }))
                        if (d.tempId >= 0) panel.removeAiTempHighlight(d.tempId)
                        const md = "- [P." + d.page + "] " + String(d.quote || "").replace(/\s+/g, " ").trim() + (savedNote ? (" — " + savedNote) : "")
                        if (editor.pageOpen && editor.insertMarkdownText(md)) win.notify("已保存标注并写入当前笔记")
                        else { store.copyText(md); win.notify("已保存标注并复制摘录") }
                        pdfPinPopup.close()
                    }
                }
                Tool {
                    height: 28; size: 11; inset: 10; steady: true
                    text: "保存标注"; fill: win.accent; tint: "#ffffff"
                    onClicked: {
                        const d = panel.pinDraft
                        if (!d) { pdfPinPopup.close(); return }
                        win.savePdfAnnotation(win.dataSet.pdf?.path, Object.assign({}, d, { note: pinNoteInput.text.trim() }))
                        if (d.tempId >= 0) panel.removeAiTempHighlight(d.tempId)
                        win.notify("已保存为持久 PDF 标注")
                        pdfPinPopup.close()
                    }
                }
            }
        }
    }
}
