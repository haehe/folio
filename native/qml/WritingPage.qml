import QtQuick
import QtQuick.Controls
import QtQuick.Layouts

Item {
    id:pageRoot
    property alias titleInput:title
    property alias bodySlot:slot
    readonly property bool tagComposing:addTag.inputMethodComposing
    readonly property bool tagActive:addTag.activeFocus
    readonly property bool popupOpen:colors.visible||types.visible||extras.visible||snippets.visible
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
            return {sid:sid,title:f?.title||sid,docTitle:f?.docTitle||""}
        })
    }
    readonly property var tags:tagField.text.split(/[,，、]/).map(t=>t.trim()).filter(Boolean)
    readonly property var pendingAlias:{
        const m=title.text.match(/\*\*([^\s*\[\]#|]+)(?:\*\*)?\s*$/)
        return m?(m[1]||"").trim():null
    }
    function commitAlias(){
        if(!addAlias.text||addAlias.inputMethodComposing)return
        let next=editPopup.aliases.slice()
        for(let v of addAlias.text.split(/[,，、]/)){
            let name=v.trim().replace(/^#/,"")
            if(name&&!next.includes(name)&&!/[\[\]#|\r\n]/.test(name))next.push(name)
        }
        editPopup.aliases=next
        addAlias.clear()
        editPopup.changed()
    }
    function reset(){addTag.clear();resetScroll()}
    function openComparePicker(){comparePicker.query="";comparePicker.open()}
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
        if(tagComposing||!addTag.text)return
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
    component Action:Tool{
        width:30;height:30;inset:4;tint:win.writerMuted
    }
    Row{
        id:meta;x:pageRoot.width<440?9:18;y:9;spacing:6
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
        id:actions;anchors.right:parent.right;anchors.rightMargin:pageRoot.width<440?7:14;y:9;spacing:pageRoot.width<440?1:5
        Action{objectName:"writerSettings";symbol:"settings";hint:"公式推导键位与扩展设置";onClicked:writing.configure()}
        Action{objectName:"writerMath";symbol:"sigma";hint:"公式快捷片段";onClicked:snippets.open()
            FolioMenu{
                id:snippets;objectName:"snippetOptions";y:34;x:Math.min(0,actions.width-parent.x-width);width:188
                Repeater{model:[["frac","分式"],["sqrt","根号"],["matrix","矩阵"],["[[","概念双链"]]
                    FolioOption{text:modelData[1];onTriggered:writing.insertSnippet(modelData[0])}}
                MenuRule{}
                FolioOption{objectName:"insertCodeBlock";text:"插入代码块 (\"\"\")";symbol:"align";onTriggered:writing.insertCodeBlock()}
                FolioOption{objectName:"insertDerivationBlock";text:"插入推导块 (:::)";symbol:"sigma";onTriggered:writing.insertDerivationBlock()}
                FolioOption{objectName:"derive";text:"开启公式推导";symbol:"sigma";onTriggered:writing.openDerivation()}
                FolioOption{visible:writing.marked;height:visible?implicitHeight:0;text:"转普通块";symbol:"align";onTriggered:writing.unmark()}
            }
        }
        Action{objectName:"selectImage";symbol:"addImage";hint:"插入图片（Ctrl+V 粘贴）";onClicked:imagePicker.open()}
        Action{objectName:"wideWriter";symbol:prefs.writerWide?"collapse":"expand";visible:editPopup.docked;hint:prefs.writerWide?"恢复分屏宽度":"展开宽屏书写";tint:prefs.writerWide?win.accent:win.writerMuted;onClicked:prefs.writerWide=!prefs.writerWide}
        Action{objectName:"writerMore";symbol:"dots";hint:"碎片操作";onClicked:extras.open()
            FolioMenu{
                id:extras;objectName:"writerOptions";width:205;x:parent.width-width;y:34
                FolioOption{objectName:"outline";symbol:"align";text:writing.outline?"编辑 Markdown 源码":"返回大纲";onTriggered:writing.switchView()}
                FolioOption{objectName:"save";symbol:"check";enabled:!editPopup.saving&&!editPopup.leaving&&!editPopup.composing&&!editPopup.deriving&&!!title.text.trim()
                    text:"保存并关闭";shortcutLabel:"Ctrl+S";onTriggered:editPopup.save()}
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
        Action{objectName:"closeWriter";hint:"关闭书写页";symbol:"close";onClicked:editPopup.finish()}
    }
    Rectangle{y:47;width:parent.width;height:1;color:win.writerLine}
    Flickable{
        id:scroll;objectName:"writerScroll";y:48;clip:true;height:parent.height-y;width:parent.width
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
                id:title;height:opacity===0?0:implicitHeight;objectName:"titleField";Accessible.name:"碎片标题"
                width:parent.width;padding:0;topPadding:2;bottomPadding:8
                font.family:"Cambria";font.weight:Font.Bold;font.pixelSize:Math.max(22,Math.min(31,width*.056));font.letterSpacing:-.45
                placeholderText:editPopup.pid?"无标题碎片":"输入标题即自动创建，回车开始书写…"
                placeholderTextColor:Qt.alpha(win.writerMuted,.6);color:win.writerInk;selectByMouse:true
                background:null
                autoScroll:activeFocus
                opacity:!activeFocus&&text&&(contentWidth>width||pageRoot.titleLinked)?0:1
                onTextChanged:editPopup.changed()
                Keys.onPressed:e=>{if(writing.suggesting&&writing.keys(e))e.accepted=true}
                onAccepted:if(!inputMethodComposing&&!writing.suggesting){editPopup.extractTitleAliases();editPopup.flushPage();writing.focusBody()}
                onActiveFocusChanged:if(!activeFocus&&editPopup.pageOpen&&!editPopup.restoring){cursorPosition=0;editPopup.extractTitleAliases();editPopup.flushPage()}
            }
            Text{
                visible:title.opacity===0&&!pageRoot.titleLinked;text:title.text;textFormat:Text.PlainText;color:win.writerInk
                width:title.width;font:title.font;elide:Text.ElideRight;topPadding:2;bottomPadding:8
                TapHandler{onTapped:ev=>{title.forceActiveFocus();title.cursorPosition=title.positionAt(ev.position.x)}}
            }
            Item{
                id:titlePreviewWrap
                visible:pageRoot.titleLinked&&!title.activeFocus
                width:title.width;height:titlePreviewContent.height
                MouseArea{anchors.fill:parent;onClicked:title.forceActiveFocus()}
                Content{
                    id:titlePreviewContent
                    width:parent.width
                    body:title.text
                    strong:true
                    px:Math.max(22,Math.min(31,title.width*.056))/Math.max(1,win.fontScale)
                    allowPeek:true
                }
            }
            Tool{
                visible:!!pageRoot.pendingAlias&&!editPopup.pickingLines
                objectName:"pendingAlias"
                size:11;height:22;aligned:true;inset:8;width:parent.width
                text:"按 Enter 确认引用缩略："+pageRoot.pendingAlias+"（其他碎片可用 [["+pageRoot.pendingAlias+"]] 关联）"
                tint:win.accent;fill:Qt.alpha(win.accent,.12)
                onClicked:editPopup.extractTitleAliases()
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
                                onClicked:editPopup.compareTargets=editPopup.compareTargets.filter(s=>s!==modelData.sid)}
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
                    Rectangle{height:23;width:Math.min(paper.width,aliasMeasure.implicitWidth+38);radius:6;color:"transparent";border.width:1;border.color:Qt.alpha(win.accent,.6)
                        Text{id:aliasMeasure;text:"缩略 · "+modelData;font.pixelSize:11;visible:false;textFormat:Text.PlainText}
                        Tool{id:aliasLabel;size:11;height:23;width:parent.width-22;text:"缩略 · "+modelData;tint:win.accent;aligned:true
                            onClicked:win.openLink("folio:"+encodeURIComponent(modelData))}
                        Tool{objectName:"deleteAlias"+index;hint:"移除缩略 "+modelData;x:aliasLabel.width;width:22;height:23;text:"×";tint:win.writerMuted
                            onClicked:{editPopup.aliases=editPopup.aliases.filter((_,i)=>i!==index);editPopup.changed()}}
                    }
                }
                TextField{
                    id:addAlias;objectName:"addAlias";height:23;width:Math.min(paper.width,Math.max(96,implicitWidth,contentWidth+20))
                    placeholderText:"+ 添加缩略";color:win.writerInk;placeholderTextColor:win.writerMuted;padding:4;font.pixelSize:11
                    background:Rectangle{radius:6;color:addAlias.activeFocus?win.soft:"transparent";border.width:1;border.color:addAlias.activeFocus?Qt.alpha(win.accent,.5):"transparent"}
                    onAccepted:pageRoot.commitAlias()
                    onActiveFocusChanged:if(!activeFocus)pageRoot.commitAlias()
                }
                TextField{
                    id:addTag;objectName:"addTag";height:23;width:Math.min(paper.width,Math.max(86,implicitWidth,contentWidth+20))
                    placeholderText:"+ 添加标签";color:win.writerInk;placeholderTextColor:win.writerMuted;padding:4;font.pixelSize:11
                    background:Rectangle{radius:6;color:addTag.activeFocus?win.soft:"transparent"}
                    onAccepted:pageRoot.commitTag()
                    onTextEdited:if(!inputMethodComposing&&/[,，、]$/.test(text))pageRoot.commitTag()
                    onActiveFocusChanged:if(!activeFocus)pageRoot.commitTag()
                    Keys.onPressed:e=>{if(!inputMethodComposing&&e.key===Qt.Key_Backspace&&!text&&pageRoot.tags.length){tagField.text=pageRoot.tags.slice(0,-1).join("，");e.accepted=true}}
                }
            }
            Rectangle{height:1;width:parent.width;color:win.writerLine}
            Item{height:18;width:1}
            ColumnLayout{id:slot;width:parent.width;spacing:0}
            Item{height:36;width:1}
            Rectangle{height:1;width:parent.width;color:win.writerLine}
            Text{width:parent.width;topPadding:12;font.pixelSize:11;color:win.writerMuted;wrapMode:Text.Wrap;lineHeight:1.6
                text:writing.outline?"Enter 新块     Shift+Enter 块内换行     Tab / Shift+Tab 层级     $ 公式 + Tab 补全     [[ 双链":"Markdown 源码     Ctrl+S 保存并关闭"}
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
            prefs.writerWide=false;prefs.writerWidth=Math.round(Math.max(360,Math.min(960,win.width-win.rail-170,win.width-pos)))
        }}
        onCanceled:{prefs.writerWidth=previous;prefs.writerWide=wide}
        Rectangle{width:3;height:parent.height;x:2;color:win.accent;opacity:parent.containsMouse||parent.pressed?.45:0}
    }
    Popup{
        id:comparePicker
        objectName:"comparePicker"
        parent:win.contentItem
        x:Math.round((win.width-width)/2);y:Math.round((win.height-height)/2)
        width:Math.min(430,win.width-24);height:Math.min(420,win.height-24)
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
                        const q=comparePicker.query.trim().toLowerCase()
                        const frags=(store.allFragments()||[]).filter(f=>f.kind==="concept")
                        if(!q)return frags
                        return frags.filter(f=>(f.title||"").toLowerCase().includes(q)||(f.docTitle||"").toLowerCase().includes(q)||(f.aliases||[]).some(a=>a.toLowerCase().includes(q)))
                    }
                    Repeater{
                        model:compareList.list
                        Tool{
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
        id:confirmDemotePopup
        objectName:"confirmDemotePopup"
        parent:win.contentItem
        x:Math.round((win.width-width)/2);y:Math.round((win.height-height)/2)
        width:Math.min(430,win.width-24)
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
