import QtQuick
import QtQuick.Controls
import QtQuick.Layouts

Item {
    id:pageRoot
    objectName:"writingPage"
    property alias titleInput:title
    property alias bodySlot:slot
    readonly property bool tagComposing:addTag.inputMethodComposing
    readonly property bool aliasComposing:false
    readonly property bool compareMode:editPopup.compareMode
    readonly property bool tagActive:addTag.activeFocus
    readonly property bool popupOpen:colors.visible||types.visible||extras.visible||snippets.visible||renameSheetPopup.visible
    property bool fillingSheet:false
    property int proposalRev:0
    readonly property var inlineProposals:{
        const r=proposalRev
        const sid=String(editPopup.sourcePart?.sid||"")
        if(testing||!editPopup.pageOpen||!sid)return []
        const list=store.aiListProposals(sid,"pending")||[]
        const st=store.aiListProposals(sid,"stale")||[]
        return list.concat(st).filter(p=>p&&p.proposalType!=="create_fragment"&&p.proposalType!=="add_flashcards")
    }
    Connections{
        target:store
        function onProposalsChanged(){pageRoot.proposalRev++}
    }
    Connections{
        target:ai
        function onSheetFillProposalReady(partId,sheetTitle,propId,prop){
            pageRoot.fillingSheet=false
            if(partId===editPopup.pid){
                pageRoot.proposalRev++
                editorAiSweep.pulse()
                win.notify("已生成「"+sheetTitle+"」槽位提案，请在上方核对采纳")
            }
        }
        function onAiFailed(msg){
            if(pageRoot.fillingSheet)pageRoot.fillingSheet=false
        }
    }
    readonly property var hostWindow: editPopup.hostWindow
    readonly property var templates: (editPopup.pageOpen && !testing) ? (prefs.sheetTemplates, win.readSheetTemplates()) : []
    // 碎片下方「被引用的位置」；compare（对比总结）单独分一栏。
    readonly property var backlinks:{
        const rev=win.dataSet
        if(!editPopup.pid||!editPopup.pageOpen)return []
        return store.backlinks(editPopup.pid)||[]
    }
    readonly property var plainRefs:backlinks.filter(b=>!b.compare)
    readonly property var compareRefs:backlinks.filter(b=>b.compare)
    readonly property var sheetTabs:{
        const list=writing.sheetList||[],out=[]
        if(writing.sheetOverview)out.push({key:"__overview__",title:"概览"})
        for(const u of list)out.push({key:u.title,title:u.title})
        return out
    }
    function toggleSheets(){
        const r=writing.toggleSheets()
        if(r==="none")win.notify("当前碎片没有可转为 Sheet 的分级条目（需要带子项的顶层行）")
    }
    function beginRenameSheet(key){
        if(!key||key==="__overview__")return
        renameSheetPopup.begin(key)
    }
    readonly property var tones:[["mint","竹青","#c7d3b8"],["sand","古宣","#e5d9b8"],["lavender","烟紫","#d3c9dd"],["blue","花青","#bfd3dc"],["rose","淡朱磦","#e3c4b8"],["peach","淡赭","#e0cab0"]]
    readonly property var kinds:testing?
        [["text","思考笔记","align"],["formula","公式推导","sigma"],["excerpt","阅读摘录","quote"],["image","图像资料","addImage"]]
        :[["text","思考笔记","align","阅读中的草稿"],["concept","概念学习","concept","特定概念"],["compare","对比总结","t-cluster","多个概念对比"]]
    readonly property var allKinds:[["text","思考笔记","align","阅读中的草稿"],["concept","概念学习","concept","特定概念"],["compare","对比总结","t-cluster","多个概念对比"],["formula","公式推导","sigma"],["excerpt","阅读摘录","quote"],["image","图像资料","addImage"]]
    readonly property var kindInfo:allKinds.find(k=>k[0]===editPopup.kind)||allKinds[0]
    readonly property bool titleLinked:!!title.text&&title.text.includes("[[")
    readonly property var compareConcepts:{
        const frags=store.allFragments()||[]
        return (editPopup.compareTargets||[]).map(sid=>{
            const f=frags.find(x=>x.sid===sid)
            return {sid:sid,title:f?.title||sid,docTitle:f?.docTitle||"",found:!!f}
        })
    }
    function plainName(value){
        return String(value||"").replace(/\[\[([^\]|#\n]+)(?:[|#]([^\]\n]*))?\]\]/g,(m,a,b)=>(b||a).trim()).trim()
    }
    readonly property var compareNames:compareConcepts.filter(c=>c.found).map(c=>plainName(c.title)).filter(Boolean)
    readonly property bool compareReady:compareConcepts.filter(c=>c.found).length>=2
    // 对比总结不填标题：自动取所选概念名「概念A vs 概念B」。
    readonly property string compareTitle:compareReady?compareNames.join(" vs "):""
    readonly property var tags:tagField.text.split(/[,，、]/).map(t=>t.trim()).filter(Boolean)
    function commitAlias(){}
    function reset(){addTag.clear();resetScroll()}
    function openComparePicker(){comparePicker.query="";comparePicker.open()}
    function insertTable(rows,cols){tablePicker.close();writing.insertTable(rows,cols)}
    function resetScroll(){scroll.contentY=0}
    function rest(){restFocus.forceActiveFocus()}
    function reveal(item,y,h){
        if(!visible)return
        let at=item.mapToItem(scroll.contentItem,0,y).y
        const top=scroll.contentY
        if(at<top)scroll.contentY=Math.max(0,at-12)
        else if(at+h>top+scroll.height)scroll.contentY=Math.min(Math.max(0,scroll.contentHeight-scroll.height),at+h-scroll.height+18)
    }
    function commitTag(){
        if(addTag.inputMethodComposing){addTag.commitWhenComposed=true;return}
        addTag.commitWhenComposed=false
        if(!addTag.text)return
        let values=tags.slice()
        for(let v of addTag.text.split(/[,，、]/)){
            let name=v.trim().replace(/^#/,"")
            if(name&&!values.includes(name))values.push(name)
        }
        addTag.clear()
        tagField.text=values.join("，")
    }
    function animateIn(){if(!win.reduced)slide.restart()}
    transform:Translate{id:offset}
    NumberAnimation{id:slide;target:offset;property:"x";from:28;to:0;duration:200;easing.type:Easing.BezierSpline;easing.bezierCurve:[.22,1,.36,1,1,1]}
    Item{id:restFocus}
    AiSweepEffect{
        id:editorAiSweep
        anchors.fill:parent
        z:60
        orientation:"vertical"
        active:pageRoot.fillingSheet||writing.aiLinkPending
        badgeText:pageRoot.fillingSheet?"✦ AI 正在补全当前槽位…":(writing.aiLinkPending?"✦ AI 正在降噪筛选双链…":"")
    }
    component Action:Tool{
        width:30;height:30;inset:4;tint:win.writerMuted
    }
    readonly property int tabBarH: (!editPopup.external && !testing && win.openFragmentTabs.length > 1) ? 30 : 0
    Rectangle {
        id: fragTabStrip
        objectName: "fragTabStrip"
        visible: pageRoot.tabBarH > 0
        width: parent.width; height: 30; y: 0
        color: win.dark ? "#1b1c20" : "#f2f3f5"
        z: 10
        Flickable {
            anchors.fill: parent; anchors.leftMargin: 8; anchors.rightMargin: 8
            clip: true; boundsBehavior: Flickable.StopAtBounds
            contentWidth: fragTabRow.implicitWidth; contentHeight: height
            Row {
                id: fragTabRow; spacing: 4; anchors.verticalCenter: parent.verticalCenter
                Repeater {
                    model: win.openFragmentTabs
                    Rectangle {
                        readonly property bool isCur: editPopup.pid === modelData.id
                        height: 24; width: Math.min(180, Math.max(70, tabTitleTxt.implicitWidth + 32))
                        radius: 6
                        color: isCur ? win.surface : "transparent"
                        border.width: isCur ? 1 : 0; border.color: win.writerLine
                        Rectangle {
                            visible: isCur; anchors.bottom: parent.bottom; anchors.left: parent.left; anchors.right: parent.right
                            anchors.leftMargin: 6; anchors.rightMargin: 6; height: 2; radius: 1; color: win.accent
                        }
                        Text {
                            id: tabTitleTxt
                            anchors.left: parent.left; anchors.leftMargin: 8; anchors.right: tabCloseBtn.left; anchors.rightMargin: 2
                            anchors.verticalCenter: parent.verticalCenter
                            text: String(modelData.title || "无标题")
                            font.pixelSize: 11; font.bold: isCur
                            color: isCur ? win.ink : win.muted
                            elide: Text.ElideRight; textFormat: Text.PlainText
                        }
                        MouseArea {
                            anchors.left: parent.left; anchors.top: parent.top; anchors.bottom: parent.bottom; anchors.right: tabCloseBtn.left
                            cursorShape: Qt.PointingHandCursor
                            onClicked: win.activateFragmentTab(modelData.id)
                        }
                        Rectangle {
                            id: tabCloseBtn
                            anchors.right: parent.right; anchors.rightMargin: 4; anchors.verticalCenter: parent.verticalCenter
                            width: 16; height: 16; radius: 4
                            color: tabCloseArea.containsMouse ? win.soft : "transparent"
                            Text { anchors.centerIn: parent; text: "×"; font.pixelSize: 12; color: win.muted }
                            MouseArea {
                                id: tabCloseArea; anchors.fill: parent; hoverEnabled: true; cursorShape: Qt.PointingHandCursor
                                onClicked: win.closeFragmentTab(modelData.id)
                            }
                        }
                    }
                }
            }
        }
        Rectangle { anchors.bottom: parent.bottom; width: parent.width; height: 1; color: win.writerLine }
    }
    Row{
        id:meta;x:pageRoot.width<440?9:18;y:9+pageRoot.tabBarH;spacing:4
        Action{
            objectName:"stripDrawerToggle"
            visible:!testing&&!editPopup.external&&win.pdfSideBySide&&!win.dataSet.concept
            symbol:"segment";width:26
            tint:win.stripDrawerVisible?win.accent:win.writerMuted
            fill:win.stripDrawerVisible?Qt.alpha(win.accent,0.14):"transparent"
            hint:"滑出/收起长条重排抽屉（或鼠标贴左缘自动滑出）"
            onClicked:{
                if(win.stripDrawerPinned){win.stripDrawerPinned=false;win.stripDrawerOpen=false}
                else win.stripDrawerOpen=!win.stripDrawerOpen
            }
        }
        Tool{
            visible:!testing&&!editPopup.external&&!!editPopup.pid
            width:20;height:24;y:3;inset:2;steady:true
            text:"↑";size:11;tint:win.writerMuted
            hint:"上一张碎片（按长条顺序 · Alt+↑）"
            onClicked:win.stepStripFragment(-1)
        }
        Tool{
            visible:!testing&&!editPopup.external&&!!editPopup.pid
            width:20;height:24;y:3;inset:2;steady:true
            text:"↓";size:11;tint:win.writerMuted
            hint:"下一张碎片（按长条顺序 · Alt+↓）"
            onClicked:win.stepStripFragment(1)
        }
        Action{
            id:colorButton;objectName:"writerColor";hint:"碎片颜色";width:26
            Rectangle{anchors.centerIn:parent;width:14;height:14;radius:7;border.color:"#29000000";color:(pageRoot.tones.find(t=>t[0]===editPopup.swatch)||pageRoot.tones[0])[2]}
            onClicked:colors.open()
            Popup{
                id:colors;y:33;padding:9;focus:true;width:179;height:39
                background:Paper{lift:true}
                contentItem:Row{spacing:7
                    Repeater{model:pageRoot.tones
                        Tool{objectName:"swatch-"+index;hint:modelData[1];width:21;height:21
                            Rectangle{anchors.fill:parent;radius:11;border.color:"#25000000";color:modelData[2]
                                Text{anchors.centerIn:parent;text:editPopup.swatch===modelData[0]?"✓":"";color:"#333333"}}
                            onClicked:{colors.close();editPopup.swatch=modelData[0];editPopup.changed()}}
                    }
                }
            }
        }
        Tool{
            objectName:"writerKind";symbol:pageRoot.kindInfo[2];text:pageRoot.kindInfo[1];hint:"碎片类型"
            tint:win.accent;size:11;height:23;y:3;width:94;aligned:true;fill:win.soft
            enabled:!editPopup.pid||!!store.canEditKind;opacity:1
            Glyph{symbol:"down";width:12;x:parent.width-17;y:6;visible:parent.enabled;tint:win.accent}
            onClicked:types.open()
            FolioMenu{
                id:types;objectName:"typeOptions";y:29;width:158
                Repeater{model:pageRoot.kinds
                    FolioOption{objectName:"kind-"+modelData[0];symbol:modelData[2];text:modelData[1];shortcutLabel:modelData[3]||""
                        checkable:true;checked:editPopup.kind===modelData[0]
                        onTriggered:{
                            if(!testing&&modelData[0]==="text"&&editPopup.kind==="concept"&&!!editPopup.pid){
                                confirmDemotePopup.open()
                                return
                            }
                            editPopup.kind=modelData[0]
                            editPopup.changed()
                        }}
                }
            }
        }
        Row{
            width:Math.max(0,actions.x-meta.x-154);visible:width>=66;spacing:5;y:7
            Glyph{symbol:"leaf";width:13;tint:win.writerMuted;y:2}
            Text{width:parent.width-18;text:editPopup.sourcePart?.originTitle||win.dataSet.title;textFormat:Text.PlainText;elide:Text.ElideRight;color:win.writerMuted;font.pixelSize:11}
        }
    }
    Row{
        id:actions;anchors.right:parent.right;anchors.rightMargin:pageRoot.width<440?7:14;y:9+pageRoot.tabBarH;spacing:pageRoot.width<440?1:5
        Action{objectName:"writerSettings";symbol:"settings";hint:"公式推导键位与扩展设置";onClicked:writing.configure()}
        Action{objectName:"writerMath";symbol:"sigma";hint:"公式快捷片段";onClicked:snippets.open()
            FolioMenu{
                id:snippets;objectName:"snippetOptions";y:34;x:Math.min(0,actions.width-parent.x-width);width:188
                Repeater{model:[["frac","分式"],["sqrt","根号"],["matrix","矩阵"],["[[","概念双链"]]
                    FolioOption{text:modelData[1];onTriggered:writing.insertSnippet(modelData[0])}}
                MenuRule{}
                FolioOption{objectName:"insertCodeBlock";text:"插入代码块 (\"\"\")";symbol:"align";onTriggered:writing.insertCodeBlock()}
                FolioOption{objectName:"insertDerivationBlock";text:"插入推导块 (:::)";symbol:"sigma";onTriggered:writing.insertDerivationBlock()}
                FolioOption{objectName:"insertTable";text:"插入表格…";symbol:"table";onTriggered:tablePicker.open()}
                FolioOption{objectName:"derive";text:"开启公式推导";symbol:"sigma";onTriggered:writing.openDerivation()}
                FolioOption{visible:writing.marked;height:visible?implicitHeight:0;text:"转普通块";symbol:"align";onTriggered:writing.unmark()}
            }
        }
        Action{objectName:"selectImage";symbol:"addImage";hint:"插入图片（Ctrl+V 粘贴）";onClicked:imagePicker.open()}
        Action{
            objectName:"writerPdfToggle"
            visible:!testing&&editPopup.pageOpen&&!editPopup.external
            symbol:"pdf"
            tint:(reader.visible&&!win.detached)?"#d35442":win.writerMuted
            fill:(reader.visible&&!win.detached)?Qt.alpha("#d35442",0.14):"transparent"
            hint:win.dataSet.pdf?.path?((reader.visible&&!win.detached)?"收起左侧 PDF 原文":"左侧同步阅读 PDF 原文"):"打开并关联 PDF 原文"
            onClicked:win.goToPaper()
        }
        Action{objectName:"wideWriter";symbol:prefs.writerWide?"collapse":"expand";visible:editPopup.docked;hint:prefs.writerWide?"恢复分屏宽度":"展开宽屏书写";tint:prefs.writerWide?win.accent:win.writerMuted;onClicked:prefs.writerWide=!prefs.writerWide}
        Action{objectName:"writerMore";symbol:"dots";hint:"碎片操作";onClicked:extras.open()
            FolioMenu{
                id:extras;objectName:"writerOptions";width:205;x:parent.width-width;y:34
                FolioOption{objectName:"outline";symbol:"align";text:writing.outline?"编辑 Markdown 源码":"返回大纲";onTriggered:writing.switchView()}
                FolioOption{objectName:"toggleSheets";symbol:"sheets";text:writing.sheets?"转为平铺（取消 Sheet）":"转换为 Sheet 制度"
                    enabled:writing.outline&&(writing.sheets||(writing.sheetList&&writing.sheetList.length>0));onTriggered:pageRoot.toggleSheets()}
                FolioOption{objectName:"save";symbol:"check";enabled:!editPopup.saving&&!editPopup.leaving&&!editPopup.composing&&!editPopup.deriving&&(editPopup.compareMode?pageRoot.compareReady:!!title.text.trim())
                    text:"保存";shortcutLabel:"Ctrl+S";onTriggered:editPopup.saveInPlace()}
                MenuRule{}
                FolioOption{objectName:"cancelEdit";symbol:"undo";text:editPopup.liveSaved?"撤销本轮编辑…":"放弃未保存修改";onTriggered:{editPopup.confirmDelete=false;editPopup.cancel()}}
                FolioOption{visible:!!editPopup.pid;height:visible?implicitHeight:0;objectName:"removeCard";symbol:"trash";text:"删除碎片…";destructive:true;onTriggered:editPopup.removeCurrent()}
            }
        }
        Action{
            objectName:"togglePickLines"
            symbol:"t-pick-lines"
            microMotion:true
            hint:editPopup.pickingLines?"完成勾选展示行":"勾选「仅勾选」模式下展示的行"
            tint:editPopup.pickingLines?win.accent:win.writerMuted
            fill:editPopup.pickingLines?Qt.alpha(win.accent,0.14):"transparent"
            onClicked:editPopup.pickingLines=!editPopup.pickingLines
        }
        Action{
            objectName:"favFragmentBtn"
            visible:editPopup.pageOpen&&!testing&&!!editPopup.pid
            symbol:win.isFavorited("fragment",editPopup.pid,"",-1)?"filledStar":"star"
            hint:win.isFavorited("fragment",editPopup.pid,"",-1)?"取消收藏此碎片":"收藏此碎片"
            tint:win.isFavorited("fragment",editPopup.pid,"",-1)?"#eab308":win.writerMuted
            onClicked:win.toggleFavorite({
                kind:"fragment",
                docId:win.dataSet.id,
                docTitle:win.dataSet.title,
                partId:editPopup.pid,
                title:editPopup.sourcePart?.title||title.text||"未命名碎片",
                snippet:String(editPopup.bodyText()||"").replace(/\s+/g," ").slice(0,140)
            })
        }
        Action{
            objectName:"pinWindow"
            visible:editPopup.pageOpen&&!testing
            symbol:"pin"
            hint:editPopup.pinned?"已钉住：之后打开的碎片会在本窗口左侧打开（点击取消）":"钉住：之后打开的碎片会在本窗口左侧打开"
            tint:editPopup.pinned?win.accent:win.writerMuted
            fill:editPopup.pinned?Qt.alpha(win.accent,.14):"transparent"
            onClicked:win.togglePinned(editPopup)
        }
        Action{
            objectName:"popoutFragmentBtn"
            visible:editPopup.pageOpen&&!testing&&!editPopup.external&&!!editPopup.pid
            symbol:"open"
            hint:"弹出为独立窗口（便于双屏阅读）"
            tint:win.writerMuted
            onClicked:win.popoutFragment(editPopup.sourcePart)
        }
        Action{objectName:"closeWriter";hint:"关闭书写页";symbol:"close";onClicked:editPopup.finish()}
    }
    Rectangle{y:47+pageRoot.tabBarH;width:parent.width;height:1;color:win.writerLine}
    Flickable{
        id:scroll;objectName:"writerScroll";y:48+pageRoot.tabBarH;clip:true;height:parent.height-y;width:parent.width
        contentWidth:width;contentHeight:paper.height+92;boundsBehavior:Flickable.StopAtBounds
        ScrollBar.vertical:ScrollBar{}
        TapHandler{gesturePolicy:TapHandler.ReleaseWithinBounds;onTapped:eventPoint=>{
            const p=eventPoint.position
            if(p.y+scroll.contentY>paper.y+paper.height||Math.abs(p.x-scroll.width/2)>paper.width/2){pageRoot.rest();editPopup.flushPage()}
        }}
        Column{
            id:paper;width:Math.min(720,parent.width-2*Math.min(48,Math.max(20,scroll.width*.07)))
            x:Math.round((parent.width-width)/2);y:28
            Row{
                visible:editPopup.confirmDelete;spacing:8
                Tool{text:"保留碎片";onClicked:editPopup.confirmDelete=false}
                Tool{text:"保存并移至删除确认…";tint:"#cc6556";onClicked:editPopup.removeCurrent()}
            }
            Row{
                visible:editPopup.discard;spacing:8
                Tool{text:"继续编辑";onClicked:editPopup.discard=false}
                Tool{objectName:"discardWriter";text:"确认放弃修改";tint:"#cc6556";onClicked:editPopup.cancel()}
            }
            Row{
                visible:editPopup.pickingLines;spacing:8;width:parent.width;bottomPadding:8
                Rectangle{width:16;height:16;radius:4;color:Qt.alpha(win.accent,.16);border.width:1.5;border.color:win.accent;anchors.verticalCenter:parent.verticalCenter}
                Text{text:"勾选模式：点击每行左侧方框，选择在「仅勾选」画布模式下展示的内容";color:win.writerMuted;font.pixelSize:12;width:parent.width-72;wrapMode:Text.Wrap;anchors.verticalCenter:parent.verticalCenter}
                Tool{text:"完成";tint:win.accent;onClicked:editPopup.pickingLines=false}
            }
            Text{
                visible:editPopup.recovered||!!editPopup.sourcePart?.usage
                text:editPopup.recovered?"已找回草稿，请核对后保存":"此碎片的变化会同步到 "+editPopup.sourcePart?.usage+" 处引用"
                width:parent.width;wrapMode:Text.Wrap;font.pixelSize:12;color:win.accent;bottomPadding:12
            }
            TextField{
                id:title;height:(opacity===0||pageRoot.compareMode)?0:implicitHeight;objectName:"titleField";Accessible.name:"碎片标题"
                visible:!pageRoot.compareMode
                width:parent.width;padding:0;topPadding:2;bottomPadding:8
                font.family:"Cambria";font.weight:Font.Bold;font.pixelSize:Math.max(22,Math.min(31,width*.056));font.letterSpacing:-.45
                placeholderText:editPopup.pid?"无标题碎片":"输入标题即自动创建，回车开始书写…"
                placeholderTextColor:Qt.alpha(win.writerMuted,.6);color:win.writerInk;selectByMouse:true
                background:null
                autoScroll:activeFocus
                opacity:!activeFocus&&text&&(contentWidth>width||pageRoot.titleLinked)?0:1
                onTextChanged:{if(!editPopup.restoring&&!pageRoot.compareMode)editPopup.syncAliasesFromTitle();editPopup.changed()}
                Keys.onPressed:e=>{if(writing.suggesting&&writing.keys(e))e.accepted=true}
                onAccepted:if(!inputMethodComposing&&!writing.suggesting){editPopup.syncAliasesFromTitle();editPopup.flushPage();writing.focusBody()}
                onActiveFocusChanged:if(!activeFocus&&editPopup.pageOpen&&!editPopup.restoring){cursorPosition=0;editPopup.syncAliasesFromTitle();editPopup.flushPage()}
            }
            Text{
                visible:title.opacity===0&&!pageRoot.titleLinked&&!pageRoot.compareMode;text:title.text;textFormat:Text.PlainText;color:win.writerInk
                width:title.width;font:title.font;elide:Text.ElideRight;topPadding:2;bottomPadding:8
                TapHandler{onTapped:ev=>{title.forceActiveFocus();title.cursorPosition=title.positionAt(ev.position.x)}}
            }
            Item{
                id:titlePreviewWrap
                visible:pageRoot.titleLinked&&!title.activeFocus&&!pageRoot.compareMode
                width:title.width;height:titlePreviewContent.height
                MouseArea{anchors.fill:parent;onClicked:title.forceActiveFocus()}
                Content{
                    id:titlePreviewContent
                    width:parent.width
                    body:title.text
                    strong:true
                    plain:true
                    px:Math.max(22,Math.min(31,title.width*.056))/Math.max(1,win.fontScale)
                    allowPeek:true
                }
            }
            // 对比总结不需要手动填写标题：标题随所选概念自动生成「概念A vs 概念B」。
            Text{
                visible:pageRoot.compareMode;objectName:"compareTitle"
                width:parent.width;topPadding:2;bottomPadding:8;wrapMode:Text.Wrap;textFormat:Text.PlainText
                font:title.font;color:pageRoot.compareTitle?win.writerInk:win.writerMuted
                text:pageRoot.compareTitle||"选择至少 2 个概念，自动生成「概念A vs 概念B」标题"
            }
            // 新建碎片初始化：可选择是否套用偏好设置里的 Sheet 模板。
            Flow{
                visible: editPopup.pageOpen && !testing && !pageRoot.compareMode && !writing.sheets && (!editPopup.pid || !writing.field.text.trim())
                width:parent.width;spacing:6;topPadding:4;bottomPadding:4
                Text{text:pageRoot.templates.length?"Sheet 模板":"提示";font.pixelSize:11;color:win.writerMuted;height:23;verticalAlignment:Text.AlignVCenter}
                Repeater{model:pageRoot.templates
                    Tool{objectName:"sheetTemplate"+index;size:11;height:23;text:modelData.name;tint:win.accent;fill:Qt.alpha(win.accent,.1)
                        hint:(modelData.sheets||[]).join(" · ")
                        onClicked:writing.applyTemplate(modelData.sheets)}
                }
                Text{visible:!pageRoot.templates.length;text:"可在 偏好设置 → Sheet 模板 建立模板，新建碎片时套用";font.pixelSize:11;color:win.writerMuted;height:23;verticalAlignment:Text.AlignVCenter}
            }
            Column{
                visible:!testing&&editPopup.kind==="compare"
                width:parent.width;spacing:6;bottomPadding:12
                Text{
                    width:parent.width;wrapMode:Text.Wrap;font.pixelSize:12
                    color:editPopup.compareTargets.length<2?"#cc6556":win.writerMuted
                    textFormat:Text.PlainText
                    text:"对比总结需至少选择 2 个「概念学习」碎片（已选 "+editPopup.compareTargets.length+" 个）"
                }
                Flow{
                    width:parent.width;spacing:6
                    Repeater{model:pageRoot.compareConcepts
                        Rectangle{height:23;width:Math.min(paper.width,compareTagMeasure.implicitWidth+38);radius:6;color:Qt.alpha(win.accent,.12);border.width:1;border.color:Qt.alpha(win.accent,.5)
                            Text{id:compareTagMeasure;text:modelData.title;font.pixelSize:11;visible:false;textFormat:Text.PlainText}
                            Tool{id:compareTagLabel;size:11;height:23;width:parent.width-22;text:modelData.title;tint:win.accent;aligned:true
                                onClicked:win.openLink("folio:"+encodeURIComponent(modelData.title))}
                            Tool{objectName:"removeCompare"+index;hint:"移除对比对象 "+modelData.title;x:compareTagLabel.width;width:22;height:23;text:"×";tint:win.writerMuted
                                onClicked:{editPopup.compareTargets=editPopup.compareTargets.filter(s=>s!==modelData.sid);editPopup.changed()}}
                        }
                    }
                    Tool{
                        objectName:"addCompare";size:11;height:23;text:"+ 添加概念";tint:win.accent
                        fill:Qt.alpha(win.accent,.1)
                        onClicked:pageRoot.openComparePicker()
                    }
                }
            }
            Flow{
                width:parent.width;spacing:6;topPadding:4;bottomPadding:18
                Tool{visible:editPopup.sourcePart?.source?.type==="pdf";objectName:"writerPdf";size:11;height:23
                    text:"PDF · 第 "+(editPopup.sourcePart?.source?.page||1)+" 页 ↗";fill:win.soft;tint:win.accent
                    onClicked:editPopup.followSource(editPopup.sourcePart)}
                Repeater{model:pageRoot.tags
                    Rectangle{height:23;width:Math.min(paper.width,tagMeasure.implicitWidth+38);radius:6;color:win.soft
                        Text{id:tagMeasure;text:modelData;font.pixelSize:11;visible:false;textFormat:Text.PlainText}
                        Tool{id:label;size:11;height:23;width:parent.width-22;text:modelData;tint:win.writerMuted;aligned:true
                            onClicked:win.openLink("folio:"+encodeURIComponent(modelData))}
                        Tool{objectName:"deleteTag"+index;hint:"移除标签 "+modelData;x:label.width;width:22;height:23;text:"×";tint:win.writerMuted
                            onClicked:tagField.text=pageRoot.tags.filter((_,i)=>i!==index).join("，")}
                    }
                }
                Repeater{model:editPopup.aliases||[]
                    Rectangle{height:23;width:Math.min(paper.width,aliasMeasure.implicitWidth+18);radius:6;color:"transparent";border.width:1;border.color:Qt.alpha(win.accent,.6)
                        Text{id:aliasMeasure;text:"缩略 · "+modelData;font.pixelSize:11;visible:false;textFormat:Text.PlainText}
                        Tool{id:aliasLabel;size:11;height:23;width:parent.width;text:"缩略 · "+modelData;tint:win.accent;aligned:true
                            hint:"缩略由标题括号 () 自动同步（仅展示）"
                            onClicked:win.openLink("folio:"+encodeURIComponent(modelData))}
                    }
                }
                TextField{
                    id:addTag;objectName:"addTag";height:23;width:Math.min(paper.width,Math.max(86,implicitWidth,contentWidth+20))
                    property bool commitWhenComposed:false
                    placeholderText:"+ 添加标签";color:win.writerInk;placeholderTextColor:win.writerMuted;padding:4;font.pixelSize:11
                    background:Rectangle{radius:6;color:addTag.activeFocus?win.soft:"transparent"}
                    onAccepted:pageRoot.commitTag()
                    onInputMethodComposingChanged:if(!inputMethodComposing&&commitWhenComposed)pageRoot.commitTag()
                    onTextEdited:if(!inputMethodComposing&&/[,，、]$/.test(text))pageRoot.commitTag()
                    onActiveFocusChanged:if(!activeFocus)pageRoot.commitTag()
                    Keys.onPressed:e=>{if(!inputMethodComposing&&e.key===Qt.Key_Backspace&&!text&&pageRoot.tags.length){tagField.text=pageRoot.tags.slice(0,-1).join("，");e.accepted=true}}
                }
            }
            // Sheet 制度：在碎片上方切换不同的 sheet（顶层带子项的行变成标签，左右拖动可交换位置）。
            Flow{
                id:sheetTabFlow
                property string dragKey:""
                property string dropKey:""
                visible:editPopup.pageOpen&&writing.outline&&writing.sheets&&!pageRoot.compareMode
                width:parent.width;spacing:6;topPadding:4;bottomPadding:10
                Repeater{id:sheetTabRep;model:pageRoot.sheetTabs
                    Rectangle{
                        id:sheetTab;objectName:"sheetTab"+index
                        readonly property bool current:writing.activeSheet.toLowerCase()===String(modelData.key).toLowerCase()
                        readonly property bool isDragSource:sheetTabFlow.dragKey===modelData.key
                        readonly property bool isDropTarget:!!sheetTabFlow.dragKey&&sheetTabFlow.dropKey===modelData.key&&sheetTabFlow.dragKey!==modelData.key
                        width:Math.min(200,Math.max(56,sheetTabLabel.implicitWidth+24));height:28;radius:7
                        opacity:isDragSource?0.55:1
                        color:current?(win.dark?"#2c4a78":"#e4eeea"):win.soft
                        border.width:isDropTarget?2:1
                        border.color:(current||isDropTarget)?win.accent:win.line
                        Accessible.role:Accessible.PageTab;Accessible.name:modelData.title;Accessible.checked:current
                        Text{id:sheetTabLabel;anchors.centerIn:parent;width:Math.min(180,implicitWidth);elide:Text.ElideRight;textFormat:Text.PlainText
                            text:(win.isFavorited("sheet",editPopup.pid,modelData.key,-1)?"★ ":"")+modelData.title;font.pixelSize:12;font.bold:sheetTab.current
                            color:sheetTab.current?win.accent:win.ink}
                        FolioMenu{
                            id:sheetTabMenu;width:168
                            FolioOption{
                                symbol:win.isFavorited("sheet",editPopup.pid,modelData.key,-1)?"filledStar":"star"
                                text:win.isFavorited("sheet",editPopup.pid,modelData.key,-1)?"取消收藏此 Sheet":"收藏此 Sheet"
                                onTriggered:win.toggleFavorite({
                                    kind:"sheet",
                                    docId:win.dataSet.id,
                                    docTitle:win.dataSet.title,
                                    partId:editPopup.pid,
                                    title:editPopup.sourcePart?.title||title.text||"未命名碎片",
                                    sheetKey:modelData.key,
                                    sheetTitle:modelData.title,
                                    snippet:""
                                })
                            }
                            FolioOption{symbol:"pencil";text:"重命名 Sheet";onTriggered:pageRoot.beginRenameSheet(modelData.key)}
                        }
                        TapHandler{
                            acceptedButtons:Qt.RightButton
                            enabled:!testing&&!!editPopup.pid
                            onTapped:sheetTabMenu.popup()
                        }
                        MouseArea{
                            id:tabDragArea
                            anchors.fill:parent;preventStealing:true
                            cursorShape:moved?Qt.ClosedHandCursor:Qt.PointingHandCursor
                            property real pressX:0
                            property bool moved:false
                            onPressed:m=>{pressX=m.x;moved=false}
                            onPositionChanged:m=>{
                                if(!pressed||modelData.key==="__overview__")return
                                if(!moved){
                                    if(Math.abs(m.x-pressX)<6)return
                                    moved=true
                                    sheetTabFlow.dragKey=modelData.key
                                }
                                const pt=mapToItem(sheetTabFlow,m.x,m.y)
                                let best="",bestDist=1e9
                                for(let i=0;i<sheetTabRep.count;i++){
                                    const item=sheetTabRep.itemAt(i)
                                    const meta=pageRoot.sheetTabs[i]
                                    if(!item||!meta||meta.key==="__overview__")continue
                                    if(pt.x>=item.x&&pt.x<=item.x+item.width&&pt.y>=item.y-4&&pt.y<=item.y+item.height+4){
                                        best=meta.key;break
                                    }
                                    if(pt.y>=item.y-10&&pt.y<=item.y+item.height+10){
                                        const cx=item.x+item.width/2
                                        const d=Math.abs(pt.x-cx)
                                        if(d<bestDist){bestDist=d;best=meta.key}
                                    }
                                }
                                sheetTabFlow.dropKey=best
                            }
                            onReleased:m=>{
                                if(moved){
                                    const fk=sheetTabFlow.dragKey,tk=sheetTabFlow.dropKey
                                    moved=false;sheetTabFlow.dragKey="";sheetTabFlow.dropKey=""
                                    if(fk&&tk&&fk!==tk)writing.reorderSheet(fk,tk)
                                }
                            }
                            onCanceled:{moved=false;sheetTabFlow.dragKey="";sheetTabFlow.dropKey=""}
                            onClicked:if(!moved)writing.setSheet(modelData.key)
                            onDoubleClicked:if(!moved)pageRoot.beginRenameSheet(modelData.key)
                        }
                    }
                }
                Tool{objectName:"addSheet";symbol:"plus";text:"Sheet";size:11;height:28;inset:8;tint:win.accent;hint:"新建一个 Sheet";onClicked:writing.addSheet()}
                Tool{
                    objectName:"favActiveSheetBtn"
                    visible:!testing&&!!editPopup.pid&&!!writing.sheetKey
                    symbol:win.isFavorited("sheet",editPopup.pid,writing.sheetKey,-1)?"filledStar":"star"
                    text:"收藏";size:11;height:28;inset:8
                    tint:win.isFavorited("sheet",editPopup.pid,writing.sheetKey,-1)?"#eab308":win.writerMuted
                    hint:win.isFavorited("sheet",editPopup.pid,writing.sheetKey,-1)?"取消收藏当前 Sheet":"收藏当前 Sheet"
                    onClicked:win.toggleFavorite({
                        kind:"sheet",
                        docId:win.dataSet.id,
                        docTitle:win.dataSet.title,
                        partId:editPopup.pid,
                        title:editPopup.sourcePart?.title||title.text||"未命名碎片",
                        sheetKey:writing.sheetKey,
                        sheetTitle:writing.activeSheet||writing.sheetKey,
                        snippet:""
                    })
                }
                Tool{
                    objectName:"toggleAutoLinkBtn"
                    visible:!testing
                    symbol:"t-link"
                    text:writing.aiLinkPending?"扫描中…":(writing.aiSuggestions.length>0?("疑似双链 · "+writing.aiSuggestions.length):"疑似双链")
                    size:11;height:28;inset:8
                    tint:prefs.autoLinkSuggest?(writing.aiSuggestions.length>0?(win.dark?"#c7d2fe":"#3730a3"):(win.dark?"#fed7aa":"#9a3412")):win.writerMuted
                    fill:prefs.autoLinkSuggest?(writing.aiSuggestions.length>0?Qt.alpha("#6366f1",win.dark?0.24:0.12):(win.dark?"#6b3e16":"#ffedd5")):"transparent"
                    hint:prefs.autoLinkSuggest?"疑似双链已开启（后台扫描 + AI 滤除无关撞词，点击关闭并清除全部高亮）":"开启疑似双链并后台扫描（AI 仅滤除无关撞词）"
                    onClicked:{
                        if(!prefs.autoLinkSuggest){
                            prefs.autoLinkSuggest=true
                            writing.triggerUnifiedAutoLinks(true)
                            win.notify(ai.configured?"已开启疑似双链（后台扫描 + AI 滤除误匹配）":"已开启并后台扫描疑似双链")
                        }else{
                            prefs.autoLinkSuggest=false
                            writing.clearAutoLinks()
                            win.notify("已关闭并清除疑似双链")
                        }
                    }
                }
                Tool{
                    objectName:"rescanAutoLinkBtn"
                    visible:!testing&&prefs.autoLinkSuggest
                    width:26;height:28;inset:5;symbol:"redo"
                    tint:writing.aiLinkPending?win.accent:win.writerMuted
                    hint:ai.configured?"重新后台扫描（AI 滤除无关撞词）":"重新后台扫描疑似双链"
                    onClicked:{
                        if(writing.aiSuggestions.length>0&&!writing.aiBarOpen){writing.aiBarOpen=true;return}
                        writing.triggerUnifiedAutoLinks(true)
                        win.notify(ai.configured?"正在后台重新扫描（AI 滤除无关撞词）…":"正在后台重新扫描疑似双链…")
                    }
                }
                Tool{objectName:"flattenSheets";symbol:"align";text:"转为平铺";size:11;height:28;inset:8;tint:win.writerMuted;hint:"一键取消 Sheet 制度：父级行与子项恢复平铺";onClicked:pageRoot.toggleSheets()}
                Tool{
                    objectName:"aiFillSheetBtn"
                    visible:!testing&&((ai.featureCatalog||[]).length>=0&&ai.isFeatureEnabled("sheet_fill"))&&!!editPopup.pid&&writing.sheets&&!!writing.activeSheet
                    text:pageRoot.fillingSheet?"生成中…":"◇ 补全此槽位"
                    size:11;height:28;inset:8
                    enabled:!pageRoot.fillingSheet&&!ai.busy
                    tint:win.dark?"#2dd4bf":"#0f766e"
                    fill:Qt.alpha(win.dark?"#2dd4bf":"#0f766e",win.dark?0.16:0.10)
                    hint:"由 Metis+ 结合模板协议、历史范例与双链邻居生成当前 Sheet 槽位提案（待核对）"
                    onClicked:{
                        if(!ai.configured){win.openAiSettings();return}
                        pageRoot.fillingSheet=true
                        editorAiSweep.pulse()
                        ai.proposeSheetFill(editPopup.pid,writing.activeSheet,"",true)
                    }
                }
                Tool{
                    objectName:"aiExtractCardsBtn"
                    visible:!testing&&((ai.featureCatalog||[]).length>=0&&ai.isFeatureEnabled("flashcards"))&&!!editPopup.pid
                    text:"提炼闪卡"
                    size:11;height:28;inset:8
                    enabled:!ai.busy
                    tint:win.dark?"#818cf8":"#4f46e5"
                    fill:Qt.alpha(win.dark?"#818cf8":"#4f46e5",win.dark?0.15:0.09)
                    hint:"由 Hebe+ 从当前碎片提炼 2–5 张原子闪卡提案（待核对）"
                    onClicked:{
                        if(!ai.configured){win.openAiSettings();return}
                        ai.proposeFlashcards(editPopup.pid,"","","")
                        aiSidebar.openTab(2)
                        win.notify("正在提炼原子闪卡提案…")
                    }
                }
            }
            Row{
                visible:!testing&&editPopup.pageOpen&&writing.outline&&!writing.sheets&&!pageRoot.compareMode
                width:parent.width;spacing:6;bottomPadding:6
                Tool{
                    objectName:"toggleAutoLinkBtnFlat"
                    symbol:"t-link"
                    text:writing.aiLinkPending?"扫描中…":(writing.aiSuggestions.length>0?("疑似双链 · "+writing.aiSuggestions.length):"疑似双链")
                    size:11;height:26;inset:8
                    tint:prefs.autoLinkSuggest?(writing.aiSuggestions.length>0?(win.dark?"#c7d2fe":"#3730a3"):(win.dark?"#fed7aa":"#9a3412")):win.writerMuted
                    fill:prefs.autoLinkSuggest?(writing.aiSuggestions.length>0?Qt.alpha("#6366f1",win.dark?0.24:0.12):(win.dark?"#6b3e16":"#ffedd5")):"transparent"
                    hint:prefs.autoLinkSuggest?"疑似双链已开启（后台扫描 + AI 滤除无关撞词，点击关闭并清除全部高亮）":"开启疑似双链并后台扫描（AI 仅滤除无关撞词）"
                    onClicked:{
                        if(!prefs.autoLinkSuggest){
                            prefs.autoLinkSuggest=true
                            writing.triggerUnifiedAutoLinks(true)
                            win.notify(ai.configured?"已开启疑似双链（后台扫描 + AI 滤除误匹配）":"已开启并后台扫描疑似双链")
                        }else{
                            prefs.autoLinkSuggest=false
                            writing.clearAutoLinks()
                            win.notify("已关闭并清除疑似双链")
                        }
                    }
                }
                Tool{
                    objectName:"rescanAutoLinkBtnFlat"
                    visible:prefs.autoLinkSuggest
                    width:26;height:26;inset:5;symbol:"redo"
                    tint:writing.aiLinkPending?win.accent:win.writerMuted
                    hint:ai.configured?"重新后台扫描（AI 滤除无关撞词）":"重新后台扫描疑似双链"
                    onClicked:{
                        if(writing.aiSuggestions.length>0&&!writing.aiBarOpen){writing.aiBarOpen=true;return}
                        writing.triggerUnifiedAutoLinks(true)
                        win.notify(ai.configured?"正在后台重新扫描（AI 滤除无关撞词）…":"正在后台重新扫描疑似双链…")
                    }
                }
                Tool{
                    visible:!testing&&((ai.featureCatalog||[]).length>=0&&ai.isFeatureEnabled("flashcards"))&&!!editPopup.pid
                    text:"提炼闪卡";size:11;height:26;inset:8
                    enabled:!ai.busy
                    tint:win.dark?"#818cf8":"#4f46e5"
                    fill:Qt.alpha(win.dark?"#818cf8":"#4f46e5",win.dark?0.15:0.09)
                    onClicked:{
                        if(!ai.configured){win.openAiSettings();return}
                        ai.proposeFlashcards(editPopup.pid,"","","")
                        aiSidebar.openTab(2)
                        win.notify("正在提炼原子闪卡提案…")
                    }
                }
            }
            Rectangle{height:1;width:parent.width;color:win.writerLine}
            // 当前碎片的内嵌 AI 提案审阅区（须人工确认采纳，支持 Ctrl+Z 撤回）
            Column{
                id:inlineProposalsCol
                visible:!testing&&editPopup.pageOpen&&pageRoot.inlineProposals.length>0
                width:parent.width;spacing:6;topPadding:8;bottomPadding:4
                Repeater{
                    model:pageRoot.inlineProposals
                    ProposalCard{
                        width:inlineProposalsCol.width
                        proposal:modelData
                        onAccepted:res=>{
                            if(res&&res.proposalType!=="create_fragment"&&res.proposalType!=="add_flashcards"){
                                editPopup.reloadPart()
                            }
                            pageRoot.proposalRev++
                        }
                        onRejected:pageRoot.proposalRev++
                        onRetryRequested:prop=>{
                            try{
                                const po=JSON.parse(prop.proposedPatch||"{}")
                                if(po.sheetTitle&&editPopup.pid){
                                    pageRoot.fillingSheet=true
                                    ai.proposeSheetFill(editPopup.pid,po.sheetTitle,"",true)
                                }
                            }catch(e){}
                        }
                    }
                }
            }
            // 可折叠 AI 语义双链建议栏（同时支持跨 Sheet 定位与一键全部建立）
            Rectangle{
                id:aiSuggestBar
                visible:!testing&&editPopup.pageOpen&&writing.outline&&writing.aiSuggestions.length>0&&writing.aiBarOpen
                width:parent.width
                height:visible?(aiSuggestBarCol.implicitHeight+16):0
                radius:8
                color:win.dark?"#1e1b4b":"#eef2ff"
                border.width:1;border.color:win.dark?"#4338ca":"#c7d2fe"
                Column{
                    id:aiSuggestBarCol
                    x:10;y:8;width:Math.max(40,parent.width-20);spacing:6
                    RowLayout{
                        width:parent.width;spacing:6
                        Rectangle{width:7;height:7;radius:4;color:"#6366f1"}
                        Text{
                            Layout.fillWidth:true
                            text:"疑似双链 · "+writing.aiSuggestions.length+" 处"
                            font.pixelSize:12;font.bold:true
                            color:win.dark?"#c7d2fe":"#3730a3";textFormat:Text.PlainText
                        }
                        Tool{
                            Layout.preferredHeight:22;size:11;inset:8;text:"全部建立"
                            fill:"#4f46e5";tint:"#ffffff"
                            onClicked:writing.applyAllAiSuggestions()
                        }
                        Tool{
                            Layout.preferredHeight:22;size:11;inset:6;text:"收起"
                            tint:win.muted
                            onClicked:writing.aiBarOpen=false
                        }
                    }
                    Flickable{
                        width:parent.width
                        height:Math.min(148,aiSugListCol.implicitHeight)
                        contentHeight:aiSugListCol.implicitHeight
                        clip:true;boundsBehavior:Flickable.StopAtBounds
                        ScrollBar.vertical:ScrollBar{width:4}
                        Column{
                            id:aiSugListCol
                            width:Math.max(40,parent.width-6);spacing:4
                            Repeater{
                                model:writing.aiSuggestions
                                Rectangle{
                                    width:aiSugListCol.width
                                    height:30;radius:6
                                    color:win.surface
                                    border.width:1;border.color:win.dark?"#312e81":"#e0e7ff"
                                    RowLayout{
                                        anchors.fill:parent;anchors.leftMargin:8;anchors.rightMargin:5;spacing:5
                                        Text{
                                            Layout.fillWidth:true
                                            elide:Text.ElideRight;textFormat:Text.PlainText
                                            font.pixelSize:12
                                            color:win.ink
                                            text:modelData.phrase+"  →  「"+modelData.targetTitle+"」"+(modelData.reason?("  · "+modelData.reason):"")
                                            MouseArea{anchors.fill:parent;cursorShape:Qt.PointingHandCursor;onClicked:writing.jumpToAiSuggestion(modelData)}
                                        }
                                        Rectangle{
                                            visible:!!modelData.sheetTitle&&!modelData.inCurrentSheet
                                            Layout.preferredHeight:18;Layout.preferredWidth:sheetBadgeTxt.implicitWidth+8
                                            radius:4;color:win.soft
                                            Text{id:sheetBadgeTxt;anchors.centerIn:parent;text:modelData.sheetTitle;font.pixelSize:10;color:win.muted;textFormat:Text.PlainText}
                                        }
                                        Tool{
                                            Layout.preferredHeight:22;size:11;inset:7;text:"建立"
                                            fill:win.dark?"#312e81":"#e0e7ff"
                                            tint:win.dark?"#c7d2fe":"#3730a3"
                                            onClicked:writing.applyAiSuggestion(modelData)
                                        }
                                        Tool{
                                            Layout.preferredWidth:22;Layout.preferredHeight:22;size:11;inset:2;text:"×"
                                            tint:win.muted
                                            onClicked:writing.dismissAiSuggestion(modelData)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            Item{height:18;width:1}
            ColumnLayout{id:slot;width:parent.width;spacing:0}
            Item{height:36;width:1}
            Rectangle{height:1;width:parent.width;color:win.writerLine}
            Text{width:parent.width;topPadding:12;font.pixelSize:11;color:win.writerMuted;wrapMode:Text.Wrap;lineHeight:1.6
                text:writing.outline?"Enter 新块     Shift+Enter 块内换行     Tab / Shift+Tab 层级     $ 公式 + Tab 补全     [[ 双链":"Markdown 源码     Ctrl+S 保存"}
            // 被引用的位置：列出全库指向本碎片的位置；对比总结（compare）单独分一栏。
            Rectangle{visible:!!editPopup.pid&&!pageRoot.compareMode&&editPopup.pageOpen;height:1;width:parent.width;color:win.writerLine}
            Column{
                visible:!!editPopup.pid&&!pageRoot.compareMode&&editPopup.pageOpen
                width:parent.width;spacing:8;topPadding:14;bottomPadding:40
                Row{
                    width:parent.width;spacing:8
                    Text{text:"被引用的位置";font.pixelSize:13;font.bold:true;color:win.writerInk;textFormat:Text.PlainText;anchors.verticalCenter:parent.verticalCenter}
                    Text{text:String(pageRoot.plainRefs.length);font.pixelSize:12;color:win.writerMuted;anchors.verticalCenter:parent.verticalCenter}
                    Text{visible:!pageRoot.backlinks.length;text:"暂无引用";font.pixelSize:12;color:win.writerMuted;anchors.verticalCenter:parent.verticalCenter}
                }
                Row{
                    width:parent.width;spacing:20
                    Column{
                        width:pageRoot.compareRefs.length?Math.min(330,parent.width*.44):parent.width
                        spacing:5
                        Repeater{model:pageRoot.plainRefs
                            Column{width:parent.width;spacing:1
                                Tool{objectName:"backlink"+index;width:parent.width;aligned:true;size:12;height:28;inset:9
                                    text:(modelData.docTitle?modelData.docTitle+" · ":"")+modelData.title+(modelData.line>=0?"   L"+(modelData.line+1):(modelData.where==="标题"?"   标题":(modelData.where==="引用"?"   引用":"")))
                                    hint:(modelData.snippet||modelData.title)+"\n点击打开"
                                    onClicked:win.openBacklink(modelData)}
                                Text{visible:!!modelData.snippet;width:parent.width-24;x:12;text:modelData.snippet||"";font.pixelSize:11;color:win.writerMuted;elide:Text.ElideRight;textFormat:Text.PlainText}
                            }
                        }
                    }
                    Column{
                        visible:pageRoot.compareRefs.length>0
                        width:pageRoot.plainRefs.length?Math.min(280,parent.width*.4):parent.width
                        spacing:5
                        Text{text:"对比总结   "+pageRoot.compareRefs.length;font.pixelSize:12;font.bold:true;color:win.accent;textFormat:Text.PlainText}
                        Repeater{model:pageRoot.compareRefs
                            Column{width:parent.width;spacing:1
                                Tool{objectName:"compareBacklink"+index;width:parent.width;aligned:true;size:12;height:28;inset:9;tint:win.accent
                                    text:(modelData.docTitle?modelData.docTitle+" · ":"")+modelData.title
                                    hint:(modelData.snippet||modelData.title)+"\n点击打开对比总结"
                                    onClicked:win.openBacklink(modelData)}
                                Text{visible:!!modelData.snippet;width:parent.width-24;x:12;text:modelData.snippet||"";font.pixelSize:11;color:win.writerMuted;elide:Text.ElideRight;textFormat:Text.PlainText}
                            }
                        }
                    }
                }
            }
        }
    }
    MouseArea{
        visible:editPopup.docked;x:-3;width:8;height:parent.height;hoverEnabled:true;cursorShape:Qt.SizeHorCursor;preventStealing:true
        objectName:"writerResize"
        property int previous
        property bool wide
        property real start
        onPressed:m=>{previous=prefs.writerWidth;wide=prefs.writerWide;start=mapToItem(win.contentItem,m.x,m.y).x}
        onPositionChanged:m=>{if(pressed){let pos=mapToItem(win.contentItem,m.x,m.y).x
            if(Math.abs(pos-start)<2)return
            prefs.writerWide=false;prefs.writerWidth=Math.round(Math.max(testing?360:280,Math.min(960,editPopup.hostSpan-(testing?170:180),win.width-win.dockWidth-win.assistantRightInset-pos)))
        }}
        onCanceled:{prefs.writerWidth=previous;prefs.writerWide=wide}
        Rectangle{width:3;height:parent.height;x:2;color:win.accent;opacity:parent.containsMouse||parent.pressed?.45:0}
    }
    Popup{
        id:renameSheetPopup
        objectName:"renameSheetPopup"
        parent:pageRoot.hostWindow.contentItem
        x:Math.round((pageRoot.hostWindow.width-width)/2);y:Math.round((pageRoot.hostWindow.height-height)/2)
        width:Math.min(360,pageRoot.hostWindow.width-24)
        padding:18;focus:true;modal:true;closePolicy:Popup.CloseOnEscape|Popup.CloseOnPressOutside
        background:Paper{lift:true}
        property string original:""
        onClosed:if(writing.outline)writing.treeFocus()
        function begin(key){
            original=key;renameSheetField.text=key;open()
            Qt.callLater(()=>{renameSheetField.forceActiveFocus();renameSheetField.selectAll()})
        }
        function commit(){
            if(!renameSheetField.text.trim())return
            if(writing.renameSheet(original,renameSheetField.text))close()
        }
        contentItem:Column{spacing:10
            Text{color:win.ink;font.bold:true;font.pixelSize:15;text:"重命名 Sheet";textFormat:Text.PlainText}
            InkField{id:renameSheetField;objectName:"renameSheetField";width:parent.width;placeholderText:"Sheet 名称";onAccepted:renameSheetPopup.commit()}
            Row{spacing:8
                Item{Layout.fillWidth:true;width:1}
                Tool{text:"取消";onClicked:renameSheetPopup.close()}
                Tool{objectName:"saveSheetName";text:"确定";fill:win.hover;tint:win.accent;onClicked:renameSheetPopup.commit()}
            }
        }
    }
    Popup{
        id:comparePicker
        objectName:"comparePicker"
        parent:pageRoot.hostWindow.contentItem
        x:Math.round((pageRoot.hostWindow.width-width)/2);y:Math.round((pageRoot.hostWindow.height-height)/2)
        width:Math.min(430,pageRoot.hostWindow.width-24);height:Math.min(420,pageRoot.hostWindow.height-24)
        padding:14;focus:true;modal:true
        background:Paper{lift:true}
        property string query:""
        onOpened:{query="";compareSearch.forceActiveFocus()}
        contentItem:Column{spacing:10
            Text{color:win.ink;font.bold:true;font.pixelSize:16;text:"添加对比概念";textFormat:Text.PlainText}
            InkField{id:compareSearch;width:parent.width;placeholderText:"搜索概念学习碎片…";onTextChanged:comparePicker.query=text}
            ScrollView{
                width:parent.width
                height:Math.max(60,Math.min(300,comparePicker.height-160))
                clip:true
                Column{
                    id:compareList
                    width:parent.width
                    spacing:2
                    readonly property var list:{
                        // 读取 store.view 让列表随库变化刷新；按 sid 去重（引用放置与本体是同一概念）。
                        const revision=store.view
                        const q=comparePicker.query.trim().toLowerCase()
                        const seen={}
                        const frags=(store.allFragments()||[]).filter(f=>f.kind==="concept"&&!seen[f.sid]&&(seen[f.sid]=true))
                        if(!q)return frags
                        return frags.filter(f=>(f.title||"").toLowerCase().includes(q)||(f.docTitle||"").toLowerCase().includes(q)||editPopup.toList(f.aliases).some(a=>String(a).toLowerCase().includes(q)))
                    }
                    Repeater{
                        model:compareList.list
                        Tool{
                            objectName:"compareOption-"+index
                            readonly property bool chosen:(editPopup.compareTargets||[]).includes(modelData.sid)
                            width:compareList.width;height:32;aligned:true;symbol:chosen?"check":"concept";text:modelData.title
                            tint:chosen?win.accent:win.ink
                            fill:chosen?Qt.alpha(win.accent,.12):"transparent"
                            Accessible.checked:chosen
                            hint:(modelData.docTitle||"")
                            onClicked:{
                                const cur=(editPopup.compareTargets||[]).slice()
                                const idx=cur.indexOf(modelData.sid)
                                if(idx>=0)cur.splice(idx,1)
                                else cur.push(modelData.sid)
                                editPopup.compareTargets=cur
                                editPopup.changed()
                            }
                        }
                    }
                    Text{visible:compareList.list.length===0;width:compareList.width;color:win.writerMuted;font.pixelSize:12;text:"没有匹配的「概念学习」碎片";textFormat:Text.PlainText}
                }
            }
            Row{spacing:8
                Tool{text:"完成（已选 "+editPopup.compareTargets.length+"）";fill:win.hover;tint:editPopup.compareTargets.length>=2?win.accent:win.ink;onClicked:comparePicker.close()}
            }
        }
    }
    Popup{
        id:tablePicker
        objectName:"tablePicker"
        parent:pageRoot.hostWindow.contentItem
        x:Math.round((pageRoot.hostWindow.width-width)/2);y:Math.round((pageRoot.hostWindow.height-height)/2)
        width:Math.min(300,pageRoot.hostWindow.width-24)
        padding:16;focus:true;modal:true;closePolicy:Popup.CloseOnEscape|Popup.CloseOnPressOutside
        background:Paper{lift:true}
        property int rows:2
        property int cols:3
        readonly property int limit:8
        onOpened:{rows=2;cols=3}
        contentItem:Column{spacing:10
            Text{color:win.ink;font.bold:true;font.pixelSize:15;text:"插入表格";textFormat:Text.PlainText}
            Text{objectName:"tablePickerSize";color:win.writerMuted;font.pixelSize:12;textFormat:Text.PlainText
                text:tablePicker.rows+" 行 × "+tablePicker.cols+" 列（首行为表头）"}
            Grid{
                columns:tablePicker.limit;spacing:4
                Repeater{model:tablePicker.limit*tablePicker.limit
                    Rectangle{
                        width:26;height:26;radius:4
                        readonly property int row:Math.floor(index/tablePicker.limit)+1
                        readonly property int col:index%tablePicker.limit+1
                        readonly property bool hot:row<=tablePicker.rows&&col<=tablePicker.cols
                        objectName:"tableCell-"+row+"-"+col
                        color:hot?Qt.alpha(win.accent,row===1?.5:.26):"transparent"
                        border.width:1;border.color:hot?win.accent:win.line
                        MouseArea{anchors.fill:parent;hoverEnabled:true
                            onEntered:{tablePicker.rows=row;tablePicker.cols=col}
                            onClicked:pageRoot.insertTable(row,col)}
                    }
                }
            }
            Tool{objectName:"tablePickerCancel";text:"取消";fill:win.hover;tint:win.ink;onClicked:tablePicker.close()}
        }
    }
    Popup{
        id:confirmDemotePopup
        objectName:"confirmDemotePopup"
        parent:pageRoot.hostWindow.contentItem
        x:Math.round((pageRoot.hostWindow.width-width)/2);y:Math.round((pageRoot.hostWindow.height-height)/2)
        width:Math.min(430,pageRoot.hostWindow.width-24)
        padding:18;modal:true;focus:true;closePolicy:Popup.CloseOnEscape
        background:Paper{lift:true}
        contentItem:Column{spacing:12
            readonly property int refCount:{
                if(!confirmDemotePopup.visible||!editPopup.pid)return 0
                const hit=(store.allFragments()||[]).find(f=>f.id===editPopup.pid||f.sid===editPopup.sourcePart?.sid)
                return hit?(hit.usage||0):(editPopup.sourcePart?.usage||0)
            }
            Text{color:win.ink;font.bold:true;font.pixelSize:16;text:"转为思考笔记";textFormat:Text.PlainText}
            Text{width:parent.width;color:win.muted;font.pixelSize:13;wrapMode:Text.Wrap;lineHeight:1.6;textFormat:Text.PlainText
                text:"当前有 "+parent.refCount+" 处引用。思考笔记不参与双链关联。确认将此「概念学习」碎片转为「思考笔记」吗？\n\n所有指向它的 [[双链]] 引用位置会变为单纯文字（去掉 [[]]），不会删除原有文字。可用 Ctrl+Z 撤销。"}
            Row{spacing:10;anchors.right:parent.right
                Tool{text:"取消";onClicked:confirmDemotePopup.close()}
                Tool{objectName:"confirmDemote";text:"确认转换";fill:win.accent;tint:"white";onClicked:confirmDemotePopup.confirm()}
            }
        }
        function confirm(){
            if(editPopup.snapshot()!==editPopup.initial&&!editPopup.flushPage())return
            if(store.apply("demoteConceptToText",{id:editPopup.pid})){
                editPopup.kind="text"
                editPopup.sourcePart=win.dataSet.items.find(p=>p.id===editPopup.pid)||editPopup.sourcePart
                editPopup.baseStamp=editPopup.stampFor(editPopup.pid)
                editPopup.initial=editPopup.snapshot()
                confirmDemotePopup.close()
            }
        }
    }
}
