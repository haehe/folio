import QtQuick
import QtQuick.Controls
Rectangle{
    id:view;objectName:"replayTimeline";readonly property int linkCount:joins.length
    color:win.dark?"#101010":"white";clip:true
    property string chosen:""
    property string doc:win.dataSet.id
    property var step:win.dataSet.history.find(h=>h.id===chosen)
    property bool aside:false
    property bool expanded:false
    Rectangle{width:1;height:parent.height;visible:view.aside;color:win.line}
    property bool wide:width>=710
    property var entries:{
        if(!visible)return []
        const live=new Map(win.filtered.map(p=>[p.id,p])),exists=new Set(win.dataSet.items.map(p=>p.id))
        const order=step?.order||win.dataSet.items.map(p=>p.id)
        return order.map((id,i)=>({id:id,no:i+1,p:live.get(id)})).filter(v=>v.p||!exists.has(v.id))
    }
    property var joins:{
        if(!visible)return []
        const kept=new Set(entries.filter(v=>v.p).map(v=>v.p.sid))
        const links=win.dataSet.links.filter(e=>kept.has(e.a)&&kept.has(e.b))
        if(!step)return links
        const events=win.dataSet.history.filter(e=>e.at<=step.at&&e.action==="magnetize")
        return links.filter(l=>events.some(e=>e.segmentId===l.a&&e.targetId===l.b||e.segmentId===l.b&&e.targetId===l.a))
    }
    function date(h){return h?.at?Qt.formatDateTime(new Date(h.at),"yyyy-MM-dd"):""}
    function describe(h){
        return (({create:"新建",detach:"拆开",magnetize:"拼接",reference:"引用",remove:"移除"})[h.action]||h.action)+"   "+(h.title||"已移除的碎片")+(h.targetId?"  →  "+(h.targetTitle||"已移除的碎片"):"")
    }
    onDocChanged:chosen=""
    onJoinsChanged:if(replay)replay.schedule()
    onEntriesChanged:if(replay)replay.schedule()
    onVisibleChanged:if(visible){expanded=false;chosen="";eventsList.positionViewAtBeginning()}
    Text{ x:18;y:22;font.pixelSize:view.aside?15:23;font.bold:true;color:win.ink;text:view.aside?"思维轨迹":"思维回溯"}
    Row{anchors.right:parent.right;anchors.rightMargin:12;y:view.aside?14:22
        Tool{objectName:"fullReplay";visible:win.advanced&&parent.parent.width>=810||view.aside
            symbol:view.aside?"expand":"back";size:12;hint:view.aside?"完整回放":"回到画布";tint:win.link
            onClicked:{view.expanded=view.aside;view.chosen="";Qt.callLater(replay.reset)}}
        Tool{text:"清除筛选";visible:filters.active&&view.width>400;tint:win.link;onClicked:filters.clear()}
        Tool{objectName:"resetStep";size:view.aside?12:14;text:view.step?"返回完整轨迹":"查看最近一次记录";visible:eventsList.count>0
            tint:win.link;onClicked:{view.expanded=true;view.chosen=view.step?"":win.dataSet.history[0].id;replay.reset()}}
    }
    Text{anchors.centerIn:parent;visible:!win.dataSet.history.length;text:"暂无回溯记录";color:win.muted}
    ListView{
        id:eventsList;x:15;y:68;width:view.wide?Math.min(view.width*.37,335):parent.width-30
        height:view.wide||view.aside?parent.height-y-16:Math.max(100,parent.height*.28)
        clip:true;spacing:4;model:view.visible?win.dataSet.history:[]
        ScrollBar.vertical:ScrollBar{}
        delegate:Column{
            width:eventsList.width-7
            Text{
                visible:index===0||view.date(modelData)!==view.date(win.dataSet.history[index-1])
                text:"  "+view.date(modelData);color:win.muted;height:30;font.pixelSize:13;verticalAlignment:Text.AlignVCenter
            }
            Tool{
                width:parent.width;aligned:true;size:view.aside?12:14;height:view.aside?54:42;objectName:"history-"+modelData.id
                inset:view.aside?17:8
                Rectangle{visible:view.aside;x:4;width:1;y:-2;height:parent.height+4;color:win.line}
                Rectangle{visible:view.aside;y:19;x:1;width:7;height:7;radius:4;color:win.surface;border.color:win.link}
                fill:view.chosen===modelData.id?win.hover:"transparent";Accessible.checked:view.chosen===modelData.id
                text:view.aside?view.describe(modelData):Qt.formatDateTime(new Date(modelData.at),"hh:mm")+"    "+view.describe(modelData);hint:view.describe(modelData)+"   "+modelData.order.length+" 个碎片"
                bottomPadding:view.aside?14:0
                Text{visible:view.aside;x:17;y:31;color:win.muted;font.pixelSize:11;text:Qt.formatDateTime(new Date(modelData.at),"hh:mm")+"    "+modelData.order.length+" 个碎片"}
                onClicked:{view.expanded=true;view.chosen=modelData.id;replay.reset()}
            }
        }
    }
    Item{
        id:replay;x:view.wide?eventsList.width+30:12;y:view.wide?68:eventsList.y+eventsList.height+10
        width:parent.width-x-12;height:Math.max(0,parent.height-y-12);visible:!view.aside&&eventsList.count>0
        property var paths:[]
        property real zoom:1
        property real spanX:1
        property real spanY:1
        property bool spread:false
        property bool autoFit:true
        property bool pending:false
        readonly property real low:Math.max(.04,Math.min(.25,fitted))
        readonly property real fitted:Math.max(.04,Math.min(1,viewport.width/spanX,viewport.height/spanY))
        function fit(){
            autoFit=true;zoom=fitted;viewport.contentX=0;viewport.contentY=0
        }
        function scaleAt(k,x,y){
            let z=Math.max(low,Math.min(2,k))
            let cx=(viewport.contentX+x)/zoom,cy=(viewport.contentY+y)/zoom
            autoFit=false;zoom=z
            viewport.contentX=Math.max(0,Math.min(viewport.contentWidth-viewport.width,cx*z-x))
            viewport.contentY=Math.max(0,Math.min(viewport.contentHeight-viewport.height,cy*z-y))
        }
        function reset(){autoFit=true;spread=false;schedule()}
        function schedule(){if(!pending){pending=true;Qt.callLater(reflow)}}
        function reflow(){
            pending=false
            if(!visible)return
            let blocks=[],minX=Infinity,minY=Infinity
            for(let i=0;i<cards.count;i++){
                const t=cards.itemAt(i),p=t?.entry?.p
                if(!p)continue
                let pt=p.capture??p.origin??p
                const x=Number(pt.x)||0,y=Number(pt.y)||0
                minX=Math.min(minX,x);minY=Math.min(minY,y)
                blocks.push({id:p.id,sid:p.sid,x:x,y:y,h:t.height,members:[{id:p.id,sid:p.sid}]})
            }
            for(let r of blocks){r.x+=26-minX;r.y+=26-minY}
            const resolved=spread?author.run("arrange",[blocks,view.joins,[],"avoid",1]):null
            let right=1,bottom=1,j=0
            for(let i=0;i<cards.count;i++){
                const t=cards.itemAt(i)
                if(!t?.entry?.p)continue
                const r=blocks[j++],pt=resolved?.[r.id]??r
                t.x=r.x=pt.x;t.y=r.y=pt.y
                right=Math.max(right,t.x+t.width+26);bottom=Math.max(bottom,t.y+t.height+26)
            }
            paths=author.run("routes",[blocks,view.joins])||[]
            spanX=right;spanY=bottom
            if(autoFit)fit()
            wires.requestPaint()
        }
        onSpreadChanged:schedule()
        onVisibleChanged:if(visible)reset()
        onFittedChanged:if(autoFit)fit()
        onZoomChanged:wires.requestPaint()
        Row{
            width:parent.width
            Text{width:parent.width-controls.width;anchors.verticalCenter:parent.verticalCenter;elide:Text.ElideRight
                text:view.step?view.describe(view.step):"完整轨迹   "+view.entries.length+" 个碎片";textFormat:Text.PlainText;color:win.ink;font.pixelSize:replay.width<500?14:17;font.bold:true}
            Row{
                id:controls
                Tool{objectName:"separateHistory";text:replay.spread?"采集位置":"错开重叠";tint:win.link;size:13;onClicked:{replay.autoFit=true;replay.spread=!replay.spread}}
                Tool{objectName:"replaySmaller";text:"−";hint:"缩小回溯画布";onClicked:replay.scaleAt(replay.zoom/1.2,viewport.width/2,viewport.height/2)}
                Tool{objectName:"replayFit";text:Math.round(replay.zoom*100)+"%";hint:"适应回溯画布";onClicked:replay.fit()}
                Tool{objectName:"replayLarger";text:"+";hint:"放大回溯画布";onClicked:replay.scaleAt(replay.zoom*1.2,viewport.width/2,viewport.height/2)}
            }
        }
        Text{y:37;width:parent.width;elide:Text.ElideRight;text:view.step?"按当时顺序编号，正文为当前版本。":"按采集位置展开，点击碎片可回到画布。";color:win.muted;font.pixelSize:13}
        Rectangle{
            y:65;width:parent.width;height:Math.max(0,parent.height-y-deleted.height);clip:true;color:win.canvas;radius:10
            Flickable{
                id:viewport;objectName:"historyViewport";anchors.fill:parent;clip:true
                contentWidth:Math.max(width,replay.spanX*replay.zoom);contentHeight:Math.max(height,replay.spanY*replay.zoom)
                boundsBehavior:Flickable.StopAtBounds
                onContentXChanged:wires.requestPaint()
                onContentYChanged:wires.requestPaint()
                ScrollBar.vertical:ScrollBar{}
                ScrollBar.horizontal:ScrollBar{}
                WheelHandler{
                    target:null;acceptedModifiers:Qt.ControlModifier
                    onWheel:e=>{replay.scaleAt(replay.zoom*Math.pow(1.1,e.angleDelta.y/120),e.x,e.y);e.accepted=true}
                }
                Item{
                    id:stage;scale:replay.zoom;transformOrigin:Item.TopLeft
                    width:replay.spanX;height:replay.spanY
                    x:Math.max(0,(viewport.width-width*scale)/2)
                    y:Math.max(0,(viewport.height-height*scale)/2)
                    Canvas{
                        id:wires;x:(viewport.contentX-stage.x)/stage.scale;y:(viewport.contentY-stage.y)/stage.scale
                        width:viewport.width;height:viewport.height;scale:1/stage.scale;transformOrigin:Item.TopLeft
                        onXChanged:requestPaint()
                        onYChanged:requestPaint()
                        onPaint:{
                            let c=getContext("2d");c.reset();c.strokeStyle=win.link;c.lineWidth=1.6
                            c.scale(replay.zoom,replay.zoom);c.translate(-x,-y)
                            for(let r of replay.paths){
                                let path=r.commands;c.beginPath()
                                for(let i=0;i<path.length;){
                                    let cmd=path[i++]
                                    if(cmd==="M")c.moveTo(+path[i++],+path[i++])
                                    else if(cmd==="L")c.lineTo(+path[i++],+path[i++])
                                    else if(cmd==="Q")c.quadraticCurveTo(+path[i++],+path[i++],+path[i++],+path[i++])
                                }
                                c.stroke()
                            }
                        }
                    }
                    Repeater{
                        id:cards;model:view.entries.filter(e=>e.p)
                        onCountChanged:replay.schedule()
                        Paper{
                            id:tile;property var entry:modelData
                            objectName:"capture-"+entry.id
                            width:272;height:inside.height+25;lift:hovered.hovered
                            onHeightChanged:replay.schedule()
                            onEntryChanged:replay.schedule()
                            border.color:entry.p.sid===view.step?.segmentId?win.link:win.line
                            HoverHandler{id:hovered;cursorShape:Qt.PointingHandCursor}
                            Column{
                                id:inside;x:15;y:11;width:parent.width-30;spacing:7
                                Tool{objectName:"replay-"+tile.entry.id;width:parent.width;aligned:true;inset:0
                                    text:tile.entry.no+"    "+tile.entry.p.placementTitle;font.bold:true;tint:win.link
                                    onClicked:win.focusCard(tile.entry.id)}
                                Content{visible:!!body;width:parent.width;body:win.titlesOnly?"":tile.entry.p.body;px:14}
                                Content{visible:!!body;width:parent.width;body:win.titlesOnly?"":tile.entry.p.context||"";px:13;ink:win.muted}
                            }
                            MouseArea{anchors.fill:parent;anchors.topMargin:43;cursorShape:Qt.PointingHandCursor;onClicked:win.focusCard(tile.entry.id)}
                        }
                    }
                }
            }
        }
        ListView{
            id:deleted;y:parent.height-height;width:parent.width;height:count?40:0;clip:true;orientation:ListView.Horizontal
            model:view.entries.filter(e=>!e.p)
            delegate:Tool{objectName:"replay-"+modelData.id;enabled:false;text:modelData.no+"    已移除的碎片"}
            ScrollBar.horizontal:ScrollBar{}
        }
    }
}
