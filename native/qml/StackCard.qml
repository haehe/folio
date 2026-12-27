import QtQuick
import QtQuick.Controls
import "Geometry.js" as G
Paper {
    id:tile
    property string groupKey: model ? model.groupKey : ""
    property var members: desk.groupMap[groupKey] || []
    property var part: members.length ? members[0] : ({ id:"", sid:"", title:"", body:"", tags:[], color:"mint", kind:"text", placementTitle:"", checkedLines:[], aliases:[] })
    property int rank:["position-quote","position-question","position-vector","position-rotation"].indexOf(part.sid)
    // 关系图节点模式：圆点 + 纯文本标题（可拖动、选中、聚光），不显示卡片内容与纸面。
    readonly property bool graphMode:!!win.graph
    readonly property bool graphCenter:tile.graphMode&&desk.graphSpotlightCenterId===tile.part.id
    readonly property int graphFocusDist:(tile.graphMode&&desk.graphFocusState.centerId&&desk.graphFocusState.distById[tile.part.id]!==undefined)?desk.graphFocusState.distById[tile.part.id]:-1
    readonly property bool graphOutOfDepth:tile.graphMode&&!!desk.graphFocusState.centerId&&tile.graphFocusDist<0
    readonly property real graphDot:4.5+Math.min(5.5,Math.sqrt(desk.graphDegrees[part.id]||0)*2.3)
    readonly property bool graphHot:chosen||hoveredAny||graphCenter
    // 聚焦时中心节点不放大（仅蓝色高亮），外围按深度轻收。
    scale:(tile.graphMode&&desk.graphFocusState.centerId)?(graphFocusDist<=0?1.0:graphFocusDist===1?0.96:graphFocusDist===2?0.92:0.88):1.0
    Behavior on scale{enabled:!win.reduced;NumberAnimation{duration:180;easing.type:Easing.OutCubic}}
    property real homeX:0
    property real homeY:0
    property bool chosen:members.some(p=>p.id===desk.selected||desk.multi.includes(p.id)||desk.wire?.hit===p.id)
    property bool held:desk.dragging===tile
    property bool gap:desk.candidate?.tile===tile && desk.candidate.mid
    readonly property bool isCoreNode: members.some(p => (p.usage||0) >= 2 || p.kind === "conclusion" || p.kind === "definition" || p.reference)
    flat:graphMode
    chamfer: !graphMode && isCoreNode
    chamferSize: isCoreNode ? 22 : 0
    objectName:part.id
    visible:!graphOutOfDepth
    property bool dimmed:(tile.graphMode&&!!desk.graphFocusState.centerId)?false:(desk.light.length>0&&!members.some(p=>desk.light.includes(p.sid)))
    opacity:dimmed&&!grab.containsMouse?.25:1
    Behavior on opacity{enabled:!win.reduced;NumberAnimation{duration:135}}
    width:graphMode?(nodeTitle.visible?(2+22+6+nodeTitle.width+8):26):(win.advanced?272:rank<0?Math.min(part.kind==="excerpt"?430:450,page.width*.85):page.width*(desk.small?[.75,.64,.9,.85]:[.524,.316,.722,.652])[rank])
    height:graphMode?26:stack.height+2
    readonly property color hue:(prefs.palette&&win.extensions.themes?.[0]?.colors[part.color])||({mint:"#e5ebdc",sand:"#f3ead3",lavender:"#ece6f2",blue:"#e0ecf1",rose:"#f2e0de",peach:"#f4e6da"})[part.color]||"#e5ebdc"
    color:graphMode?"transparent":(win.advanced&&!win.dark?tile.hue:win.card)
    border.color: accentBorder.a>0 ? accentBorder : (win.dark?"#373737":"#dedfd8")
    border.width: graphMode?0:(accentBorder.a>0 ? 1.6 : 1)
    accentBorder: (tile.chosen || tile.hot) && !tile.held ? win.accent : "transparent"
    property int hoveredPortCount: 0
    readonly property bool hoveredAny: grab.containsMouse || outerHover.hovered || toolsHover.hovered || hoveredPortCount>0
    lift:held
    hot:hoveredAny&&!held
    z:held?12:graphCenter?8:chosen?3:1
    activeFocusOnTab:true
    clip:false
    onHeightChanged: if(!tile.graphMode&&!desk.dragging&&!desk.frameDrag)Qt.callLater(desk.layout)
    onActiveFocusChanged:if(activeFocus&&!grab.pressed){
        if(!chosen)desk.selected=part.id
        if(!desk.dragging&&visible)desk.showCardControl(tile,tile)
    }
    function edges(){
        let result=[y]
        for(let i=1;i<sections.count;i++)result.push(y+sections.itemAt(i).y)
        return [...result,y+height]
    }
    function savePoints(result){
        for(let i=0;i<sections.count;i++){
            let node=sections.itemAt(i)
            result[members[i].id]={x:x+node.dx,y:y+node.y+node.dy,w:node.width*node.sx}
        }
    }
    function animateFrom(snapshot){
        if(win.reduced)return
        for(let i=0;i<sections.count;i++){
            let node=sections.itemAt(i),old=snapshot[members[i].id]
            if(old){
                const dx=old.x-x,dy=old.y-y-node.y,ratio=node.width>0&&old.w>0?old.w/node.width:1
                if(Math.hypot(dx,dy)<1&&Math.abs(ratio-1)<0.005)continue
                node.settle(dx,dy,false,ratio)
            }
            else if(Object.keys(snapshot).length)node.settle(0,10,true)
        }
    }
    function stop(){
        for(let i=0;i<sections.count;i++)sections.itemAt(i).stopMotion()
    }
    function flushLayout(){
        for(let i=0;i<sections.count;i++)sections.itemAt(i).flushLayout()
        stack.forceLayout()
    }
    function offsetAt(localX,localY){
        for(let i=0;i<sections.count;i++){
            let node=sections.itemAt(i)
            if(localY>=node.y+node.dy&&localY<node.y+node.dy+node.height)
                return Qt.point(localX-(localX-node.dx)/node.sx,node.dy)
        }
        return Qt.point(0,0)
    }
    function targetAt(localY){
        let index=tile.edges().filter(edge=>edge<=tile.y+localY).length-1
        return tile.members[Math.max(0,Math.min(index,tile.members.length-1))]
    }
    function rowAt(localY){
        for(let i=0;i<sections.count;i++){
            const node=sections.itemAt(i),hit=node.locateLine(localY-node.y)
            if(hit)return hit
        }
        return null
    }
    function jumpTo(row){
        if(row.reference){side.go(row.owner,row.ownerId);return}
        if(!row.source?.path)return
        if(row.source.path===win.dataSet.pdf?.path){
            win.advanced=false;reader.jump(row.source.page||1,row.source.rect)
        }else win.notify("来源 "+row.source.path)
    }
    TapHandler {
        acceptedButtons:Qt.RightButton
        onTapped:event=>{
            const row=tile.targetAt(event.position.y)
            desk.selected=row.id;tile.forceActiveFocus()
            desk.openActions(row,event.position,tile)
        }
    }
    function moveTo(px,py){
        if(win.advanced)desk.commit("move",{id:part.id,x:px,y:py,scatter:win.scatter||win.graph})
        else desk.commit("move",{id:part.id,x:Math.max(4,Math.min(px,page.width-width-4)),y:Math.max(4,py),scatter:false})
    }
    function attach(){
        if(members.length>1)desk.commit("split",{id:members[members.length-1].id})
        else {
            let options=desk.tiles().filter(t=>t!==tile).sort((a,b)=>Math.abs(y-a.y-a.height)-Math.abs(y-b.y-b.height))
            if(options.length)desk.commit("join",{id:part.id,target:options[0].part.id,slot:options[0].members.length})
            else win.edit(part)
        }
    }
    Keys.onPressed:e=>{
        let delta=e.modifiers&Qt.ShiftModifier?28:6
        if(e.key===Qt.Key_Left)moveTo(x-delta,y)
        else if(e.key===Qt.Key_Right)moveTo(x+delta,y)
        else if(e.key===Qt.Key_Up)moveTo(x,y-delta)
        else if(e.key===Qt.Key_Down)moveTo(x,y+delta)
        else if(e.key===Qt.Key_F2)win.edit(members.find(p=>p.id===desk.selected)||part)
        else if(e.key===Qt.Key_Return)attach()
        else {e.accepted=false;return}
        e.accepted=true
    }
    Item {
        id: outerHoverBox
        anchors.fill: parent
        anchors.margins: -16
        z: -1
        HoverHandler { id: outerHover }
    }
    MouseArea {
        id:grab;anchors.fill:parent;hoverEnabled:true;preventStealing:true
        enabled:!desk.pan&&!desk.space&&!desk.frameTool
        cursorShape:pressed?Qt.ClosedHandCursor:Qt.OpenHandCursor
        property point grip
        property point start
        property bool started:false
        property bool plain:false
        onPressed:m=>{
            plain=false
            if(desk.linking){
                let from=desk.linking
                desk.linking=""
                const target=tile.targetAt(m.y).id
                if(from!==target)desk.commit("link",{id:from,target:target})
                return
            }
            plain=win.advanced&&!(m.modifiers&(Qt.ShiftModifier|Qt.ControlModifier))
            if(win.advanced)desk.choose(tile.part.id,!!(m.modifiers&(Qt.ShiftModifier|Qt.ControlModifier)))
            // Rebase the grab on the painted position, even mid-settle.
            const visual=tile.offsetAt(m.x,m.y)
            const anchor=mapToItem(page,m.x,m.y)
            tile.stop()
            tile.x+=visual.x;tile.y+=visual.y
            tile.forceActiveFocus()
            grip=Qt.point(anchor.x-tile.x,anchor.y-tile.y);start=anchor;started=false
            if(!win.advanced)desk.selected=tile.members[Math.max(0,tile.edges().filter(y=>y<=start.y).length-1)]?.id||tile.part.id
        }
        onPositionChanged:m=>{
            if(!pressed)return
            let point=mapToItem(page,m.x,m.y),dy=point.y-start.y
            if(!started){
                if(Math.hypot(point.x-start.x,dy)*desk.zoom<4)return
                started=true;desk.dragging=tile;if(win.advanced)desk.startMove(tile)
            }
            if(!tile.held)return
            if(testing&&editor.docked){if(editor.dragLine(grab,m.x,m.y)<0)desk.ghostAt(grab,m,"拖到书写页的正文行");else desk.clearGhost();return}
            if(win.advanced){
                desk.shift(point.x-start.x,dy)
                desk.preview(point)
                if(desk.moving.length===1&&win.magnet&&!win.graph&&!desk.rowHit&&!desk.dropFrame){
                    desk.candidate=G.slot(tile,desk.tiles(),dy,grip.y,desk.candidate)
                    desk.updatePreMerge(tile,desk.candidate,dy,grip.y)
                }else{
                    desk.candidate=null
                    desk.updatePreMerge(tile,null,0,0)
                }
                return
            }
            tile.x=point.x-grip.x;tile.y=point.y-grip.y
            desk.candidate=win.magnet?G.slot(tile,desk.tiles(),dy,grip.y,desk.candidate):null
            desk.updatePreMerge(tile,desk.candidate,dy,grip.y)
            desk.requestLinesPaint()
        }
        onCanceled:if(tile.held){editor.hoverLine=-1;desk.cancel()}
        onReleased:m=>{
            if(!tile.held){
                if(!started&&(tile.x!==tile.homeX||tile.y!==tile.homeY)){desk.snapshot();desk.layout()}
                if(testing&&!editor.visible&&plain&&!started&&desk.multi.length<2)win.inspect(tile.targetAt(m.y))
                return
            }
            if(testing&&editor.docked){
                const linked=tile.targetAt(grip.y).id,line=editor.dragLine(grab,m.x,m.y)
                desk.cancel();editor.hoverLine=-1;editor.bindRow(linked,line);return
            }
            if(win.advanced){desk.finishMove(mapToItem(page,m.x,m.y));return}
            let hit=desk.candidate
            if(hit){desk.triggerMergeTrace(tile,hit);desk.commit("join",{id:tile.part.id,target:hit.tile.part.id,slot:hit.slot})}
            else tile.moveTo(tile.x,tile.y)
        }
        onDoubleClicked:m=>{plain=false;inspector.close();win.edit(tile.targetAt(m.y))}
    }
    // 关系图节点外观：中心选中节点蓝色高亮（不放大），其余按度数缩放。
    Row{
        id:graphRow
        visible:tile.graphMode
        x:2;y:Math.round((tile.height-height)/2)
        spacing:6
        Item{
            width:22;height:22
            Rectangle{
                visible:tile.graphHot
                anchors.centerIn:parent
                width:tile.graphDot+8;height:width;radius:width/2
                color:tile.graphCenter?Qt.alpha("#3b82f6",0.20):"transparent"
                border.width:tile.graphCenter?1.8:1.3
                border.color:tile.graphCenter?"#3b82f6":win.accent
            }
            Rectangle{
                anchors.centerIn:parent
                width:tile.graphDot;height:tile.graphDot;radius:width/2
                color:tile.graphCenter?"#3b82f6":(tile.graphHot?win.accent:(win.dark?"#e6e6e6":"#4c504a"))
                Behavior on width{enabled:!win.reduced;NumberAnimation{duration:130}}
            }
        }
        Text{
            id:nodeTitle
            objectName:"nodeTitle-"+tile.part.id
            visible:true
            anchors.verticalCenter:parent.verticalCenter
            width:Math.min(240,implicitWidth)
            text:tile.members.length>1?(win.displayTitle(tile.part.placementTitle,tile.part.aliases)+" +"+(tile.members.length-1)):win.displayTitle(tile.part.placementTitle,tile.part.aliases)
            font.pixelSize:Math.round(13*win.fontScale)
            font.weight:tile.graphCenter?Font.Bold:(tile.graphHot?Font.DemiBold:Font.Normal)
            color:tile.graphCenter?"#3b82f6":(tile.graphHot?win.accent:win.ink)
            textFormat:Text.PlainText
            elide:Text.ElideRight;maximumLineCount:1
        }
    }
    Column {
        id:stack;visible:!tile.graphMode;x:1;y:1;width:parent.width-2
        Repeater {
            id:sections;model:tile.members
            Item {
                id:section
                property var row:modelData
                readonly property bool compact:win.advanced&&desk.semantic
                readonly property bool hideBody:win.titlesOnly||win.cardDisplayMode==="titles"||section.compact
                readonly property bool onlyChecked:!section.hideBody&&win.cardDisplayMode==="checked"
                readonly property bool onlyAiKey:!section.hideBody&&win.cardDisplayMode==="ai"
                readonly property var aiPickedLines:{
                    const rev=desk.aiKeyLinesRev
                    return win.toArray((desk.aiKeyLinesMap||{})[section.row.id]).map(x=>Number(x))
                }
                readonly property string thumbnail:compact&&row.kind==="image"&&!win.titlesOnly?
                    (row.body.match(/!\[[^\]]*\]\(\s*<?((?:\.\.\/)?assets\/[^)>]+)>?\s*\)/)?.[1]||""):""
                property bool quote:row.kind==="excerpt"&&!!row.source
                property bool question:row.sid==="position-question"
                property bool attached:tile.gap && desk.candidate.slot===index
                property int pad:win.advanced||desk.small||question?16:quote?21:26
                property real dx:0
                property real dy:0
                property real sx:1
                property real space:attached?33:0
                Behavior on space {NumberAnimation{duration:win.reduced?0:140;easing.type:Easing.OutCubic}}
                width:stack.width;height:contents.height+2*vertical+space
                property int vertical:section.hideBody?11:(desk.small?13:question?17:row.kind==="image"?16:quote?22:18)
                transform:[Scale{xScale:section.sx},Translate{x:section.dx;y:section.dy}]
                function logicalLines(s){
                    // 将多行围栏块（$$…$$、"""…"""、:::…::: 与 ：：：…：：：）以及 GFM 表格作为单一逻辑块保持完整，
                    // 不拆散内部行；n 保留原始 0-based 起始行号。
                    let rows=[],mode=null
                    const codeOpen=l=>/^\s*"""\s*$/.test(l)
                    const derivOpen=l=>/^\s*(?::::|：：：)\s*$/.test(l)
                    const tableRow=l=>/^\s*\|.*\|\s*$/.test(l)
                    const tableDelim=l=>/^\s*\|\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|\s*$/.test(l)
                    const source=s.split("\n")
                    for(let i=0;i<source.length;++i){
                        const line=source[i]
                        if(mode){
                            rows[rows.length-1].text+="\n"+line
                            if(mode==="code"&&codeOpen(line))mode=null
                            else if(mode==="deriv"&&derivOpen(line))mode=null
                            else if(mode==="math"&&(line.match(/\$\$/g)||[]).length%2)mode=null
                            continue
                        }
                        if(tableRow(line)&&i+1<source.length&&tableDelim(source[i+1])){
                            const start=i
                            let text=line
                            while(i+1<source.length&&tableRow(source[i+1]))text+="\n"+source[++i]
                            rows.push({n:start,text:text})
                            continue
                        }
                        rows.push({n:i,text:line})
                        if(codeOpen(line))mode="code"
                        else if(derivOpen(line))mode="deriv"
                        else if((line.match(/\$\$/g)||[]).length%2)mode="math"
                    }
                    return rows.filter(r=>r.text.trim()&&!/^\s*[-*+]\s*$/.test(r.text))
                }
                function displayCardLine(text){
                    const line=String(text||"")
                    if(/^\s*"""[ \t]*(?:\n|$)/.test(line)||/^\s*(?::::|：：：)[ \t]*(?:\n|$)/.test(line)||line.trim().startsWith("$$"))return line
                    const m=line.match(/^(\s*)[-*+]\s+/)
                    return m?m[1]+line.slice(m[0].length):line
                }
                readonly property var compareNames:{
                    if(section.row.kind!=="compare"||!(section.row.compareTargets||[]).length)return []
                    const frags=store.allFragments()||[]
                    return section.row.compareTargets.map(sid=>{
                        const f=frags.find(x=>x.sid===sid)
                        return f?(f.title||""):(sid||"")
                    }).filter(Boolean)
                }
                function isLineChecked(lineObj){
                    return ((section.row.checkedLines||[]).includes(lineObj.n))||
                        /^\s*(?:[-*+]\s*)?\[[xX✓]\]|^\s*[✓★]/.test(lineObj.text)
                }
                readonly property var allLines:section.logicalLines(section.row.body||"")
                readonly property var visibleLines:{
                    if(section.onlyChecked)return section.allLines.filter(section.isLineChecked)
                    if(section.onlyAiKey){
                        if(section.aiPickedLines.length>0){
                            const picked=section.allLines.filter(r=>section.aiPickedLines.includes(r.n))
                            if(picked.length>0)return picked
                        }
                        // Local fallback while loading or offline: skip short empty-shell headers, show top 2 substantive lines.
                        const sub=section.allLines.filter((r,idx)=>{
                            const t=String(r.text||"").trim()
                            if(/^\s*[-*+]?\s*(?:define|describe|explain|component|pro&con|use|extral|extra|定义|特征|原理|应用)\s*$/i.test(t))return false
                            return t.length>0
                        })
                        return (sub.length?sub:section.allLines).slice(0,2)
                    }
                    return section.allLines
                }
                readonly property string checkedBodyText:section.visibleLines.map(r=>section.displayCardLine(r.text)).join("\n")
                readonly property bool linesShown:win.advanced&&!section.row.reference&&!section.hideBody&&section.visibleLines.length>0
                readonly property bool bodyShown:!!section.row.body&&!win.advanced&&!section.hideBody&&(!(section.onlyChecked||section.onlyAiKey)||section.checkedBodyText.trim().length>0)
                function locateLine(y){
                    if(!win.advanced||section.hideBody||!lineItems.count)return null
                    for(let j=0;j<lineItems.count;++j){
                        const item=lineItems.itemAt(j),pt=item.mapToItem(section,0,0)
                        if(y>=pt.y&&y<pt.y+item.height&&item.body.trim())
                            return {id:row.id,line:row.sliceLine>=0?row.sliceLine:item.lineNumber,x:tile.x+pt.x,y:tile.y+section.y+pt.y,w:item.width,h:item.height}
                    }
                    return null
                }
                function stopMotion(){motion.stop();dx=0;dy=0;sx=1;opacity=1}
                function flushLayout(){linesCol.forceLayout();metaRow.forceLayout();contents.forceLayout()}
                function settle(x,y,born,ratio=1){
                    stopMotion();dx=x;dy=y;sx=ratio;opacity=born?.05:1
                    motion.ms=born?205:G.duration(x,y)
                    if(Math.hypot(x,y)>.2||Math.abs(sx-1)>.001||born)motion.start()
                    else stopMotion()
                }
                ParallelAnimation {
                    id:motion;property int ms:185
                    NumberAnimation {target:section;properties:"dx,dy";to:0;duration:motion.ms;easing.type:Easing.BezierSpline;easing.bezierCurve:[.2,.76,.17,1,1,1]}
                    NumberAnimation {target:section;properties:"opacity,sx";to:1;duration:motion.ms;easing.type:Easing.BezierSpline;easing.bezierCurve:[.2,.76,.17,1,1,1]}
                }
                Rectangle {visible:win.advanced||section.row.color!=="mint";width:4;height:18;radius:2;x:6;y:section.space+14
                    color:(prefs.palette&&win.extensions.themes?.[0]?.colors[section.row.color])||({mint:"#9cb795",sand:"#cbb36e",lavender:"#b49ccc",blue:"#81b6ce",rose:"#d89082",peach:"#d9a971"})[section.row.color]||"transparent"}
                Rectangle {anchors.fill:parent;visible:motion.running;color:tile.color;radius:12}
                Rectangle {
                    visible:index>0;width:parent.width;y:section.space;height:1;color:win.line
                    Tool{objectName:"seam-"+section.row.id;x:20;y:-14;height:28;symbol:"join";hint:"拆开碎片";fill:win.card;tint:win.muted;onClicked:desk.commit("split",{id:section.row.id})}
                }
                Column {
                    id:contents;x:section.pad;y:section.vertical+section.space;width:section.width-2*x;spacing:desk.small?7:12
                    Row {
                        visible:section.quote&&!section.hideBody&&!win.advanced;spacing:8;height:18
                        Glyph {symbol:"quote";tint:win.muted}
                        Text {text:section.row.source?.page?"第 "+section.row.source.page+" 页   "+(section.row.source.locator?.section||""):"摘录";color:win.muted;font.pixelSize:12}
                        Glyph {symbol:"glass";width:14;tint:win.muted}
                        TapHandler{onTapped:tile.jumpTo(section.row)}
                    }
                    Text {
                        id:cardTitle
                        objectName:"cardTitle-"+section.row.id
                        width:Math.max(40,parent.width-(!index?Math.max(0,42+(desk.knowledge?32:0)+(section.row.formula?32:0)-section.pad):0))
                        text:(section.onlyAiKey&&section.aiPickedLines.length>0?"✦ ":"")+(section.row.reference?"引用 · ":"")+win.displayTitle(section.row.placementTitle,section.row.aliases)
                        visible:!section.thumbnail&&(win.advanced||win.titlesOnly||section.row.reference||!section.quote&&section.row.sid!=="position-matrix")
                        font.pixelSize:win.advanced?16:desk.fs+(section.question||section.row.kind==="image"?1:desk.small?2:4)
                        font.weight:Font.DemiBold
                        color:win.ink
                        textFormat:Text.PlainText
                        wrapMode:Text.Wrap
                    }
                    Text{
                        visible:!!section.thumbnail;text:win.displayTitle(section.row.placementTitle,section.row.aliases);elide:Text.ElideRight
                        font.pixelSize:12;font.bold:true;color:win.ink;width:parent.width-32;textFormat:Text.PlainText
                    }
                    Rectangle{
                        visible:!!section.thumbnail;width:parent.width;height:118;radius:6
                        color:win.dark?"#30353b":"#5cffffff";border.color:"#3099abb5"
                        Image{objectName:"thumb-"+section.row.id;anchors.fill:parent;fillMode:Image.PreserveAspectFit;source:section.thumbnail?store.asset(section.thumbnail):""}
                    }
                    Content {
                        width:parent.width;hostPart:section.row;body:(section.onlyChecked||section.onlyAiKey)?section.checkedBodyText:section.row.body;visible:section.bodyShown
                        excerpt:section.quote;px:desk.fs+(section.quote?2:0)
                        emphasis:section.row.source?.locator?.emphasis||""
                        ink:win.dark?"#dedede":"#303632"
                    }
                    Column {
                        id:linesCol;width:parent.width;spacing:3;visible:section.linesShown
                        height:section.linesShown?implicitHeight:0
                        Repeater {
                            id:lineItems;model:win.advanced&&!section.row.reference?section.visibleLines:[]
                            delegate:Item{
                                id:lineRow;width:parent.width;height:bodyText.implicitHeight
                                property int lineNumber:modelData.n
                                property string body:section.displayCardLine(modelData.text)
                                Content{
                                    id:bodyText;anchors.left:parent.left
                                    width:parent.width
                                    lineNumber:modelData.n;hostPart:section.row;objectName:"line-"+section.row.id+"-"+modelData.n
                                    body:lineRow.body;px:14;ink:win.dark?"#dedede":"#303632";allowPeek:!section.hideBody
                                }
                            }
                        }
                    }
                    Text{visible:!!section.row.lost&&!section.hideBody;text:"引用行有变动，已展开原文";color:win.muted;font.pixelSize:13}
                    Content{visible:!!section.row.context&&!section.hideBody;width:parent.width;body:section.row.context||"";ink:win.muted;px:13}
                    Row{
                        id:metaRow;visible:win.advanced&&!section.hideBody;width:parent.width;spacing:3
                        Tool{
                            visible:win.advanced&&!!desk.tree?.parents.includes(section.row.sid)
                            objectName:"branch-"+section.row.id;symbol:section.row.collapsed?"right":"down"
                            text:section.row.collapsed?String(desk.tree?.counts[section.row.sid]||0):""
                            hint:section.row.collapsed?"展开子树":"折叠子树";tint:win.link;size:12
                            onClicked:desk.commit("collapse",{id:section.row.id,value:!section.row.collapsed})
                        }
                        Text{
                            width:parent.width-105;anchors.verticalCenter:parent.verticalCenter;elide:Text.ElideRight;color:win.muted;font.pixelSize:12;textFormat:Text.PlainText
                            text:section.row.reference?section.row.originTitle:section.row.tags[0]?"# "+section.row.tags[0]:section.row.source?.page?"第 "+section.row.source.page+" 页":section.row.groupId?"已拼接":""
                        }
                    }
                    Row{
                        id:compareRow;visible:win.advanced&&!section.hideBody&&section.compareNames.length>0
                        width:parent.width;spacing:4
                        Repeater{
                            model:Math.min(3,section.compareNames.length)
                            Tool{objectName:"comparePill-"+section.row.id+"-"+index;text:section.compareNames[index];tint:win.accent;size:11;height:20;fill:Qt.alpha(win.accent,.12);inset:7}
                        }
                        Tool{visible:section.compareNames.length>3;text:"+"+(section.compareNames.length-3);tint:win.muted;size:11;height:20}
                    }
                }
            }
        }
    }
    Tool{
        objectName:"details-"+tile.part.id;visible:testing&&win.advanced&&!tile.held&&!tile.graphMode;symbol:"dots";hint:"碎片详情"
        x:tile.width-width-12;y:tile.height-height-14
        onClicked:win.inspect(tile.members.find(p=>p.id===desk.selected)||tile.part)
    }
    Repeater{
        model:desk.knowledge?4:0
        Rectangle{
            id:port;objectName:"port-"+index+"-"+tile.part.id
            visible:!tile.held&&(tile.chosen||tile.hoveredAny||portDrag.pressed)
            width:14;height:14;radius:7;z:5;border.color:win.accent;color:portDrag.containsMouse?win.accent:win.card
            x:[tile.width/2,tile.width,tile.width/2,0][index]-7;y:[0,tile.height/2,tile.height,tile.height/2][index]-7
            ToolTip.visible:portDrag.containsMouse&&!portDrag.pressed;ToolTip.delay:220
            ToolTip.text:["向前拼接","层级关联","推导关联","层级关联"][index]
            MouseArea{
                id:portDrag;anchors.fill:parent;anchors.margins:-4;hoverEnabled:true;preventStealing:true;cursorShape:Qt.CrossCursor
                onContainsMouseChanged:if(containsMouse)tile.hoveredPortCount++;else tile.hoveredPortCount=Math.max(0,tile.hoveredPortCount-1)
                onPressed:m=>desk.beginWire(tile.part.id,index,mapToItem(page,m.x,m.y))
                onPositionChanged:m=>{if(pressed)desk.updateWire(mapToItem(page,m.x,m.y))}
                onReleased:desk.endWire()
                onCanceled:desk.cancel()
            }
            Component.onDestruction:if(portDrag.containsMouse)tile.hoveredPortCount=Math.max(0,tile.hoveredPortCount-1)
        }
    }
    Row{
        id:actions
        visible:!(win.advanced&&(win.scatter||win.graph))&&!tile.held&&(tile.members.some(p=>!!p.formula)||tile.chosen||tile.hoveredAny)
        x:parent.width-width-8;y:11
        HoverHandler{id:toolsHover}
        Repeater {
            model:tile.members.filter(p=>p.formula&&!p.reference)
            Tool{objectName:"review-"+modelData.id;onVisualFocusChanged:if(visualFocus)desk.showCardControl(tile,this);symbol:"sigma";hint:"校对公式";fill:win.card;tint:win.accent;onClicked:formulaReview.review(modelData)}
        }
        Tool{objectName:"collect-"+tile.part.id;visible:desk.knowledge;symbol:"case";hint:"收回待选框";fill:win.card;onClicked:store.apply("stage",{id:tile.part.id,value:true})}
        Tool{symbol:"splice";hint:tile.members.length>1?"拆开末张":"拼接到邻近碎片";fill:win.card;tint:win.accent;onClicked:tile.attach()}
    }
}
