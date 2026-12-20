import QtQuick
import QtQuick.Controls
import "Geometry.js" as G

Rectangle {
    id:desk
    color:win.canvas;clip:true
    property string selected: win.dataSet.items.length?win.dataSet.items[win.dataSet.items.length-1].id:""
    property string linking:""
    readonly property bool compact:win.narrow&&!win.solo&&width<500
    property bool showTools:false
    readonly property bool toolsVisible:(!compact||showTools)&&(!editor.docked||width>=326)
    onCompactChanged:showTools=false
    function openActions(row,point,tile){
        let click=tile.mapToItem(desk,point.x,point.y)
        contextMenu.part=row
        contextMenu.popup(desk,click.x,click.y)
    }
    FolioMenu {
        id:contextMenu;objectName:"cardOptions";property var part:null;width:210
        FolioOption{visible:testing;height:visible?implicitHeight:0;symbol:"leaf";text:"碎片详情    Alt+Enter";onTriggered:win.inspect(contextMenu.part)}
        Repeater{model:win.extensions.contextMenu||[]
            FolioOption{text:modelData.title;onTriggered:win.invoke("contextMenu",modelData.id,contextMenu.part.sid)}
        }
        FolioOption{symbol:"pencil";text:"编辑    F2";onTriggered:win.edit(contextMenu.part)}
        FolioOption{symbol:"link";text:"添加关联…";onTriggered:{desk.linking=contextMenu.part.id;desk.forceActiveFocus();win.notify("点击另一张碎片建立关联，Esc 取消")}}
        FolioOption{symbol:"concept";text:"行级关联与连线…";onTriggered:relations.begin(contextMenu.part)}
        FolioOption{visible:win.advanced&&win.scatter;height:visible?implicitHeight:0;text:"移出分类区";enabled:!!contextMenu.part?.frameTitle;onTriggered:desk.commit("frame",{command:"release",members:[contextMenu.part.id]})}
        FolioOption{symbol:"splice";text:"拆离组合";enabled:!!contextMenu.part?.groupId;onTriggered:desk.commit("split",{id:contextMenu.part.id})}
        FolioOption{text:contextMenu.part?.reference?"查看引用来源":"回到原文";enabled:!!contextMenu.part?.reference||!!contextMenu.part?.source?.page;onTriggered:{
            let p=contextMenu.part
            if(p.reference)side.go(p.owner,p.ownerId)
            else if(p.source.path===win.dataSet.pdf?.path){win.advanced=false;reader.jump(p.source.page,p.source.rect)}
            else win.notify("来源 "+p.source.path)
        }}
        FolioMenu{
            visible:!testing;objectName:"moveToNote";title:"移入笔记…";symbol:"folder"
            Repeater{model:(win.dataSet.docs||[]).filter(d=>!d.concept&&d.id!==win.dataSet.id)
                FolioOption{text:modelData.title;onTriggered:if(contextMenu.part)desk.commit("moveFragmentToDoc",{id:contextMenu.part.id,targetDoc:modelData.id})}
            }
        }
        MenuRule{}
        FolioOption{destructive:true;symbol:"trash";text:contextMenu.part?.reference?"移除引用":"删除碎片…";onTriggered:win.removeItem(contextMenu.part)}
    }
    property bool pan:false
    property bool space:false
    property bool knowledge: win.advanced&&!win.scatter
    property real zoom:1
    property bool semantic:false
    onZoomChanged:{
        if(!win.advanced||zoom>.54)semantic=false
        else if(zoom<.46)semantic=true
    }
    property var dragging:null
    property var candidate:null
    property var previous:({})
    property var groupMap:({})
    property bool skipNextSettle:false
    property int fs:Math.round(G.clamp(page.width*.0222,14,17))
    property bool small:page.width<545
    property var frames:win.advanced&&win.scatter?win.dataSet.frames:[]
    property var hidden:frames.filter(f=>f.collapsed).reduce((a,f)=>a.concat(f.memberIds),[])
    readonly property bool modalOpen:frameEdit.visible||relations.visible||contextMenu.visible
    property bool frameTool:false
    property var marquee:null
    property string dropFrame:""
    property var rowHit:null
    property bool spotlight:false
    property var routes:[]
    readonly property int routeCount:routes.length
    readonly property var colors:({blue:"#93aebd",mint:"#a9b89a",sand:"#c9bb92",lavender:"#b0a5bd",rose:"#c9a294",peach:"#c2a483"})
    readonly property var activePart:win.dataSet.items.find(p=>p.id===selected)
    readonly property var light:{
        if(!spotlight||!activePart)return []
        const sid=activePart.sid,chain=author.run("computeLineage",[sid,win.dataSet.links])
        return chain?[sid].concat(chain.upstream,chain.downstream,chain.parallel):[]
    }
    onLightChanged:lines.requestPaint()
    readonly property var tree:win.advanced?author.run("collapsed",[win.filtered.filter(p=>!knowledge||!p.knowledgeStaged).map(p=>({sid:p.sid,collapsed:p.collapsed})),win.dataSet.links]):null
    property var groups:G.group(win.filtered.filter(p=>!hidden.includes(p.id)&&!tree?.hidden.includes(p.sid)),knowledge)
    function rects(list){
        return list.map(t=>({id:t.part.id,sid:t.part.sid,x:t.homeX,y:t.homeY,h:t.height,members:t.members.map(p=>({id:p.id,sid:p.sid}))}))
    }
    function arrange(list,scope){
        return author.run("arrange",[rects(list),win.dataSet.links,win.dataSet.frames,scope,prefs.spacingScale])||{}
    }
    function routeEdge(route){
        let a=groups.find(g=>g[0].sid===route.a),b=groups.find(g=>g[0].sid===route.b)
        return win.dataSet.links.find(e=>a?.some(p=>p.sid===e.a)&&b?.some(p=>p.sid===e.b)&&(e.kind||"legacy")===route.kind)
    }
    function frameAt(tile){
        let boxes={},current=null
        for(let i=0;i<areas.count;i++){
            const f=areas.itemAt(i)
            if(!f||f.info.collapsed)continue
            if(f.info.memberIds.includes(tile.part.id))current=f.info.id
            boxes[f.info.id]={left:f.x,top:f.y,width:f.width,height:f.height,right:f.x+f.width,bottom:f.y+f.height}
        }
        return author.run("resolveDropFrameId",[frames,current,{x:tile.x,y:tile.y,width:tile.width,height:tile.height},boxes])||""
    }
    function preview(point){
        rowHit=null
        if(testing&&moving.length===1&&!win.titlesOnly){
            const target=tiles().find(t=>t!==dragging&&point.x>=t.x&&point.x<=t.x+t.width&&point.y>=t.y&&point.y<=t.y+t.height)
            if(target)rowHit=target.rowAt(point.y-target.y)
        }
        dropFrame=win.scatter&&dragging&&!rowHit&&frames.length?frameAt(dragging):""
    }
    function finishBox(){
        let rect=marquee;marquee=null;frameTool=false
        if(!rect)return
        let ids=tiles().filter(t=>t.x+t.width>=rect.x&&t.x<=rect.x+rect.w&&t.y+t.height>=rect.y&&t.y<=rect.y+rect.h).map(t=>t.part.id)
        if(ids.length<2){win.notify("请框选至少两张碎片");return}
        frameEdit.begin(null,ids,Qt.point(rect.x,rect.y-40))
    }
    property var multi:[]
    property var moving:[]
    property var wire:null
    property var frameDrag:null
    property color accentBorder: win.accent
    property var preMerge:null
    property var mergeTrace:null
    property int generation:0
    property var chosenIds:multi.length?multi:(selected?[selected]:[])
    onFrameToolChanged:if(frameTool)pan=false
    onPanChanged:if(pan)frameTool=false
    function choose(id,extend){
        if(extend){
            let ids=chosenIds
            multi=ids.includes(id)?ids.filter(k=>k!==id):ids.concat([id])
            selected=multi[multi.length-1]||""
        }else{
            if(!multi.includes(id))multi=[]
            selected=id
        }
    }
    function startMove(tile){
        if(!multi.includes(tile.part.id))multi=[]
        if(desk.frameTool)desk.frameTool=false
        moving=tiles().filter(t=>t===tile||multi.includes(t.part.id)).map(t=>({tile:t,x:t.x,y:t.y}))
    }
    function shift(dx,dy){
        if(!win.advanced){for(let item of moving){dx=Math.max(dx,4-item.x);dy=Math.max(dy,4-item.y)}}
        for(let item of moving){item.tile.x=item.x+dx;item.tile.y=item.y+dy}
        requestLinesPaint()
    }
    function finishMove(point){
        preview(point)
        if(rowHit){
            let h=rowHit,p=dragging.part
            cancel();relations.begin(p,h.id,h.line);return
        }
        if(candidate&&moving.length===1){
            const c=candidate
            triggerMergeTrace(dragging,c)
            commit("join",{id:dragging.part.id,target:c.tile.part.id,slot:c.slot})
            return
        }
        let target=dropFrame;dropFrame=""
        const list=moving.map(v=>({id:v.tile.part.id,x:v.tile.x,y:v.tile.y}))
        if(list.length)commit("batch",{list:list,scatter:win.scatter,id:target,release:win.scatter&&!target,members:list.map(v=>v.id)})
    }
    function beginWire(source,port,p){
        forceActiveFocus()
        wire={source:source,port:port,start:p,end:p,hit:null}
        lines.requestPaint()
    }
    function updateWire(p){
        if(!wire)return
        let t=tiles().find(t=>t.part.id!==wire.source&&p.x>=t.x&&p.x<=t.x+t.width&&p.y>=t.y&&p.y<=t.y+t.height)
        wire={source:wire.source,port:wire.port,start:wire.start,end:p,hit:t?t.targetAt(p.y-t.y).id:""}
        lines.requestPaint()
    }
    function endWire(){
        let w=wire;wire=null;lines.requestPaint()
        if(!w?.hit)return
        if(w.port===4)commit("frameWire",{id:w.source,target:w.hit})
        else if(w.port===0)commit("join",{id:w.source,target:w.hit,slot:0})
        else commit("connect",{id:w.source,target:w.hit,kind:w.port===2?"derive":"hierarchy"})
    }
    function autoPlace(local){
        if(knowledge){
            let t=tiles().find(t=>t.members.some(p=>p.id===selected))
            if(local&&!t){win.notify("请先选择一张碎片");return}
            const pos=arrange(tiles(),local?t.part.id:"global")
            const changes=tiles().filter(t=>pos[t.part.id]&&(!local||pos[t.part.id].x!==t.homeX||pos[t.part.id].y!==t.homeY)).map(t=>({id:t.part.id,x:pos[t.part.id].x,y:pos[t.part.id].y}))
            if(changes.length)commit("batch",{list:changes,scatter:false})
            if(!local)Qt.callLater(fit)
            return
        }
        let x=44,y=72,h=0,list=[]
        for(let t of tiles()){
            if(x>44&&x+t.width>Math.max(650,width/zoom)){x=44;y+=h+68;h=0}
            list.push({id:t.part.id,x:x,y:y});h=Math.max(h,t.height);x+=t.width+88
        }
        if(list.length)commit("batch",{list:list,scatter:true})
        Qt.callLater(fit)
    }
    function fit(){
        const spanX=Math.max(1,maxX-minX),spanY=Math.max(1,maxY-minY)
        zoom=G.clamp(Math.min((width-shelfWidth-42)/spanX,(height-108)/spanY),.25,1)
        scroll.contentX=G.clamp(minX*zoom-(width-shelfWidth-spanX*zoom)/2,-scroll.leftMargin,scroll.contentWidth-scroll.width+scroll.rightMargin)
        scroll.contentY=G.clamp(minY*zoom-(height-spanY*zoom)/2,-scroll.topMargin,scroll.contentHeight-scroll.height+scroll.bottomMargin)
    }
    function paperPoint(item,x,y){
        const d=item.mapToItem(desk,x,y)
        if(!visible||d.x<0||d.y<0||d.x>width||d.y>height)return null
        let p=item.mapToItem(page,x,y)
        return {x:p.x,y:p.y}
    }
    function dropAt(item,x,y,row,stage){
        const dst=item.mapToItem(desk,x,y)
        if(!visible||dst.x<0||dst.y<0||dst.x>width||dst.y>height)return
        let p=item.mapToItem(page,x,y)
        if(stage){commit("stage",{id:row.id,value:false,x:p.x,y:p.y})}
        else if(store.apply(row.sid?"reference":"referenceConcept",{sid:row.sid,conceptId:row.id,position:{x:p.x,y:p.y},scatter:win.advanced&&win.scatter})){
            side.show(win.dataSet.concept,false);win.drawer=false
        }
    }
    function ghostAt(item,p,label){
        let loc=item.mapToItem(win.contentItem,p.x,p.y)
        ghost.x=loc.x+12;ghost.y=loc.y+14;ghostText.text=label;ghost.visible=true
    }
    function clearGhost(){ghost.visible=false}
    function updatePreMerge(tile,hit,dy,gripY){
        if(!hit){if(preMerge){preMerge=null;requestFxPaint()}return}
        let dist
        if(hit.mid||hit.last)dist=Math.abs(tile.y-hit.edge)
        else dist=Math.abs(tile.y+tile.height-hit.edge)
        const strength=Math.max(0,Math.min(1,1-dist/30))
        preMerge={tile:tile,target:hit.tile,slot:hit.slot,edge:hit.edge,mid:hit.mid,last:hit.last,strength:strength,seamY:hit.edge,dy:dy,gripY:gripY}
        requestFxPaint()
    }
    function triggerMergeTrace(a,h){
        if(win.reduced)return
        const b=h.tile
        const x=Math.min(a.x,b.x),y=Math.min(a.y,b.y)
        const w=Math.max(a.x+a.width,b.x+b.width)-x,hgt=Math.max(a.y+a.height,b.y+b.height)-y
        const cs=(a.chamfer||b.chamfer)?Math.max(a.chamferSize,b.chamferSize):0
        mergeTrace={x:x,y:y,w:w,h:hgt,chamfer:cs,seam:h.edge,start:Date.now(),duration:720}
        mergeTimer.restart();mergeFxCanvas.requestPaint()
    }
    Paper{
        id:ghost;parent:win.contentItem;visible:false;z:99;width:210;height:42;lift:true
        Text{id:ghostText;x:12;width:186;anchors.verticalCenter:parent.verticalCenter;elide:Text.ElideRight;color:win.ink;textFormat:Text.PlainText}
    }
    function relate(p){relations.begin(p)}
    Relations{id:relations}
    Popup{
        id:frameEdit;parent:win.contentItem;anchors.centerIn:parent;modal:true;focus:true
        property string frame:""
        width:Math.min(350,win.width-28);padding:18;background:Paper{lift:true}
        property string tone:"blue"
        property var ids:[]
        property point location
        function begin(f,selection,anchor){
            ids=selection||desk.chosenIds
            location=anchor||Qt.point((scroll.contentX+desk.width/2)/desk.zoom-200,(scroll.contentY+desk.height/2)/desk.zoom-130)
            frame=f?.id||"";tone=f?.color||"blue";frameName.text=f?.title||(ids.length?"宣纸组框":"分类区")
            open();frameName.forceActiveFocus();frameName.selectAll()
        }
        function save(){
            if(!frameName.text.trim())return
            desk.commit("frame",{command:frame?"rename":"create",id:frame,title:frameName.text,members:ids,color:tone,x:location.x,y:location.y});close()
        }
        contentItem:Column{spacing:12
            Text{color:win.ink;text:frameEdit.frame?"重命名分类区":"新建分类区   "+frameEdit.ids.length+" 组碎片"}
            InkField{id:frameName;objectName:"frameName";width:parent.width;placeholderText:"分类区名称";onAccepted:frameEdit.save()}
            Row{spacing:10
                Repeater{model:Object.keys(desk.colors)
                    Tool{width:36;height:32;objectName:"tone-"+modelData;hint:["远山","青葱","秋沙","熏衣","胭脂","春桃"][index]
                        fill:desk.colors[modelData];text:frameEdit.tone===modelData?"✓":"";tint:"#172016"
                        onClicked:frameEdit.tone=modelData
                    }
                }
            }
            Row{spacing:10
                Tool{text:"取消";onClicked:frameEdit.close()}
                Tool{objectName:"frameSave";text:"保存";fill:win.hover;onClicked:frameEdit.save()}
            }
        }
    }
    property real maxY:0
    property real maxX:0
    property real minX:0
    property real minY:0
    readonly property real shelfWidth:knowledge&&shelf&&width>=860?252:0
    property bool shelf:!testing&&prefs.knowledgeTray
    function toggleShelf(){
        shelf=!shelf
        if(!testing)prefs.knowledgeTray=shelf
    }
    property var staged:win.filtered.filter(p=>p.knowledgeStaged)
    function tiles(){let items=[];for(let i=0;i<stacks.count;i++)if(stacks.itemAt(i))items.push(stacks.itemAt(i));return items}
    function syncStackModel(){
        const keys=groups.map(g=>g.map(p=>p.id).join(","))
        const nextMap={}
        for(let i=0;i<groups.length;i++)nextMap[keys[i]]=groups[i]
        groupMap=nextMap
        if(stackModel.count===keys.length){
            let same=true
            for(let i=0;i<keys.length;i++)if(stackModel.get(i).groupKey!==keys[i]){same=false;break}
            if(same)return false
        }
        stackModel.clear()
        for(let i=0;i<keys.length;i++)stackModel.append({groupKey:keys[i]})
        return true
    }
    function reset(){cancel();pan=false;spotlight=false;shelf=!testing&&prefs.knowledgeTray;multi=[];moving=[];wire=null;frameDrag=null;semanticAnchor=null;zoom=1;scroll.contentX=0;scroll.contentY=0;linking="";previous={};Qt.callLater(layout)}
    // Tabbing into an off-screen card must also clear the fixed lower toolbar.
    function showCardControl(tile,control){
        if(!visible||dragging||editor.visible||!tile||!control||!control.activeFocus)return
        const bounds=control.mapToItem(desk,0,0,control.width,control.height)
        const limit=height-(toolsVisible?78:10)
        const dy=bounds.y<8?bounds.y-8:Math.max(0,bounds.y+bounds.height-limit)
        const dx=bounds.x<8?bounds.x-8:Math.max(0,bounds.x+bounds.width-width+8)
        if(dx||dy){
            scroll.cancelFlick()
            scroll.contentY=G.clamp(scroll.contentY+dy,-scroll.topMargin,scroll.contentHeight-scroll.height+scroll.bottomMargin)
            scroll.contentX=G.clamp(scroll.contentX+dx,-scroll.leftMargin,scroll.contentWidth-scroll.width+scroll.rightMargin)
        }
    }
    function locate(id){
        let t=tiles().find(t=>t.members.some(m=>m.id===id))
        if(!t)return
        if(visible&&!editor.visible)t.forceActiveFocus()
        if(t.y*zoom<scroll.contentY || (t.y+t.height)*zoom>scroll.contentY+height-80)
            scroll.contentY=G.clamp(t.y*zoom-35,-scroll.topMargin,scroll.contentHeight-scroll.height+scroll.bottomMargin)
        if(t.x*zoom<scroll.contentX || (t.x+t.width)*zoom+page.x>scroll.contentX+width)scroll.contentX=G.clamp(t.x*zoom-30,-scroll.leftMargin,scroll.contentWidth-scroll.width+scroll.rightMargin)
        scroll.returnToBounds()
    }
    function layout(){
        if(dragging || frameDrag || page.width<100)return
        let list=tiles(),bounds=G.place(list,page.width,win.advanced,win.advanced&&win.scatter)
        if(skipNextSettle){
            if(win.advanced&&list.length>1){
                let overlapping=false
                for(let i=0;i<list.length&&!overlapping;i++){
                    for(let j=i+1;j<list.length;j++){
                        const a=list[i],b=list[j]
                        if(a.x<b.x+b.width&&a.x+a.width>b.x&&a.y<b.y+b.height&&a.y+a.height>b.y){overlapping=true;break}
                    }
                }
                if(overlapping&&knowledge){
                    const adjusted=arrange(list,"avoid")
                    for(let t of list){
                        const pt=adjusted[t.part.id]
                        if(!pt)continue
                        t.homeX=t.x=pt.x;t.homeY=t.y=pt.y
                        bounds.right=Math.max(bounds.right,t.x+t.width);bounds.bottom=Math.max(bounds.bottom,t.y+t.height)
                    }
                }
            }
        }else if(win.advanced&&list.length>1){
            const adjusted=arrange(list,"avoid")
            for(let t of list){
                const pt=adjusted[t.part.id]
                if(!pt)continue
                t.homeX=t.x=pt.x;t.homeY=t.y=pt.y
                bounds.right=Math.max(bounds.right,t.x+t.width);bounds.bottom=Math.max(bounds.bottom,t.y+t.height)
            }
        }
        routes=knowledge&&win.dataSet.links.length?(author.run("routes",[rects(list),win.dataSet.links])||[]):[]
        generation++
        for(let i=0;i<areas.count;i++){
            let f=areas.itemAt(i)
            if(f){bounds.bottom=Math.max(bounds.bottom,f.y+f.height);bounds.right=Math.max(bounds.right,f.x+f.width)}
        }
        let minX=Infinity,minY=Infinity
        for(let t of list){minX=Math.min(minX,t.x);minY=Math.min(minY,t.y)}
        for(let i=0;i<areas.count;i++){
            let f=areas.itemAt(i)
            if(f){minX=Math.min(minX,f.x);minY=Math.min(minY,f.y)}
        }
        if(minX===Infinity)minX=0
        if(minY===Infinity)minY=0
        desk.minX=minX;desk.minY=minY
        maxY=bounds.bottom;maxX=bounds.right
        if(skipNextSettle){
            previous={}
            skipNextSettle=false
        }else{
            if(Object.keys(previous).length>0)for(let t of list)t.animateFrom(previous)
            previous={}
        }
        lines.requestPaint()
    }
    function snapshot(){
        let result={}
        for(let t of tiles())t.savePoints(result)
        previous=result
    }
    function cancel(){
        editor.hoverLine=-1
        marquee=null;frameTool=false;dropFrame="";rowHit=null;linking="";multi=[];wire=null;moving=[];clearGhost();requestLinesPaint()
        if(frameDrag){frameDrag=null;layout()}
        candidate=null
        if(preMerge){preMerge=null;requestFxPaint()}
        if(dragging){
            let t=dragging
            snapshot();dragging=null
            layout()
        }
    }
    function commit(action,args){
        snapshot()
        if(action==="move"||action==="batch"){skipNextSettle=true;previous={}}
        candidate=null;rowHit=null;dropFrame="";dragging=null;moving=[];frameDrag=null
        if(preMerge){preMerge=null;requestFxPaint()}
        store.apply(action,args)
        Qt.callLater(layout)
    }
    property var semanticAnchor:null
    function resizeZoom(z,x,y){
        if(dragging||frameDrag||wire)cancel()
        scroll.cancelFlick()
        let old=zoom,px=(scroll.contentX+x-page.x)/old,py=(scroll.contentY+y)/old
        const anchor=win.advanced?tiles().find(t=>px>=t.x&&px<=t.x+t.width&&py>=t.y&&py<=t.y+t.height):null
        let vertical=anchor?(py-anchor.y)/anchor.height:0,dx=anchor?px-anchor.x:0,before=semantic
        if(anchor&&semantic&&semanticAnchor&&semanticAnchor.tile===anchor&&Math.hypot(x-semanticAnchor.sx,y-semanticAnchor.sy)<4){
            vertical=semanticAnchor.vertical;dx=semanticAnchor.dx
        }
        zoom=G.clamp(z,win.advanced?.25:.5,win.advanced?2.4:2)
        if(!before&&semantic&&anchor)semanticAnchor={tile:anchor,vertical:vertical,dx:dx,sx:x,sy:y}
        else if(before&&!semantic)semanticAnchor=null
        if(before!==semantic){
            for(let t of tiles())t.flushLayout()
        }
        if(anchor&&before!==semantic){
            layout()
            px=anchor.x+dx;py=anchor.y+anchor.height*vertical
        }
        scroll.contentX=px*zoom+page.x-x;scroll.contentY=py*zoom-y;scroll.returnToBounds()
    }
    Component.onCompleted:syncStackModel()
    onGroupsChanged: {if(!groups.some(g=>g.some(p=>p.id===selected)))selected="";rowHit=null;dropFrame="";candidate=null;dragging=null;wire=null;moving=[];frameDrag=null;multi=multi.filter(id=>groups.some(g=>g[0].id===id));const structural=syncStackModel();if(skipNextSettle)Qt.callLater(layout);else{Qt.callLater(layout);if(structural)polish.restart()}}
    Timer{id:polish;interval:40;onTriggered:desk.layout()}
    Timer{id:mergeTimer;interval:16;repeat:true;onTriggered:{
        if(desk.mergeTrace&&Date.now()-desk.mergeTrace.start>=(desk.mergeTrace.duration||720)){desk.mergeTrace=null;stop()}
        requestFxPaint()
    }}
    Timer{id:linesPaintTimer;interval:16;onTriggered:lines.requestPaint()}
    Timer{id:fxPaintTimer;interval:16;onTriggered:mergeFxCanvas.requestPaint()}
    function requestLinesPaint(){if(!linesPaintTimer.running)linesPaintTimer.start()}
    function requestFxPaint(){if(!fxPaintTimer.running)fxPaintTimer.start()}
    onWidthChanged:Qt.callLater(layout)
    onKnowledgeChanged:Qt.callLater(layout)
    onVisibleChanged:Qt.callLater(layout)
    Connections {
        target:win
        function onAdvancedChanged(){desk.reset()}
        function onScatterChanged(){desk.reset()}
        function onDarkChanged(){lines.requestPaint()}
        function onReducedChanged(){if(win.reduced)for(let t of desk.tiles())t.stop()}
        function onActiveChanged(){if(!win.active){desk.space=false;desk.cancel()}}
    }
    Keys.onPressed:event=>{
        if(event.key===Qt.Key_Escape){cancel();pan=false;spotlight=false;shelf=false;event.accepted=true}
        if(event.key===Qt.Key_Delete&&selected){win.removeItem(win.dataSet.items.find(p=>p.id===selected));event.accepted=true}
        if(event.key===Qt.Key_Space){space=true;event.accepted=true}
    }
    Keys.onReleased:event=>{if(event.key===Qt.Key_Space)space=false}
    Canvas {
        anchors.fill:parent
        property color dot:win.dark?"#303030":"#dfdfd9"
        onDotChanged:requestPaint()
        onPaint:{
            let c=getContext("2d");c.reset();c.fillStyle=dot
            for(let x=10;x<width;x+=20)for(let y=10;y<height;y+=20)c.fillRect(x,y,1.5,1.5)
        }
    }
    Flickable {
        id:scroll;anchors.fill:parent;clip:true;boundsBehavior:Flickable.StopAtBounds
        leftMargin:win.advanced?Math.max(width,Math.max(0,-desk.minX)*desk.zoom+width*.5):0
        topMargin:win.advanced?Math.max(height,Math.max(0,-desk.minY)*desk.zoom+height*.5):0
        rightMargin:win.advanced?width:0
        bottomMargin:win.advanced?height:0
        contentWidth:Math.max(width,(win.advanced?desk.maxX+350:page.width)*desk.zoom)
        contentHeight:Math.max(height,(desk.maxY+ (win.advanced?350:105))*desk.zoom)
        ScrollBar.vertical:ScrollBar{}
        ScrollBar.horizontal:ScrollBar{}
        // Handlers live inside the Flickable so Ctrl+wheel / pinch reach them before
        // the Flickable swallows the wheel. Qt 6 reparents Flickable child handlers into
        // contentItem, so subtract scroll.contentX / contentY to get viewport coords.
        PinchHandler{
            target:null
            onScaleChanged:delta=>desk.resizeZoom(desk.zoom*delta,centroid.position.x-scroll.contentX,centroid.position.y-scroll.contentY)
        }
        WheelHandler {
            target:null;acceptedModifiers:Qt.ControlModifier;grabPermissions:PointerHandler.CanTakeOverFromAnything
            onWheel:event=>{
                desk.resizeZoom(desk.zoom*Math.exp(G.clamp((event.pixelDelta.y||event.angleDelta.y)/100,-.1,.1)),event.x-scroll.contentX,event.y-scroll.contentY);event.accepted=true
            }
        }
        MouseArea {
            x:-scroll.leftMargin;y:-scroll.topMargin
            width:scroll.contentWidth+scroll.leftMargin+scroll.rightMargin
            height:scroll.contentHeight+scroll.topMargin+scroll.bottomMargin
            acceptedButtons:Qt.LeftButton|Qt.MiddleButton
            preventStealing:true
            property point origin
            property point sc
            property point boxStart
            onPressed:m=>{
                desk.forceActiveFocus();origin=mapToItem(scroll,m.x,m.y);sc=Qt.point(scroll.contentX,scroll.contentY);desk.selected="";desk.multi=[]
                if(win.advanced&&win.scatter&&(desk.frameTool||m.modifiers&Qt.ShiftModifier)&&m.button===Qt.LeftButton){
                    boxStart=mapToItem(page,m.x,m.y);desk.marquee={x:boxStart.x,y:boxStart.y,w:0,h:0}
                }
            }
            onReleased:if(desk.marquee)desk.finishBox()
            onCanceled:desk.marquee=null
            onPositionChanged:m=>{
                if(desk.marquee&&pressed){
                    let pos=mapToItem(page,m.x,m.y)
                    desk.marquee={x:Math.min(pos.x,boxStart.x),y:Math.min(pos.y,boxStart.y),w:Math.abs(pos.x-boxStart.x),h:Math.abs(pos.y-boxStart.y)}
                    return
                }
                if(!pressed||!(win.advanced||desk.pan||desk.space||m.buttons&Qt.MiddleButton))return
                let p=mapToItem(scroll,m.x,m.y)
                scroll.contentX=G.clamp(sc.x+origin.x-p.x,-scroll.leftMargin,scroll.contentWidth-scroll.width+scroll.rightMargin)
                scroll.contentY=G.clamp(sc.y+origin.y-p.y,-scroll.topMargin,scroll.contentHeight-scroll.height+scroll.bottomMargin)
            }
            onDoubleClicked:m=>{
                if(desk.frameTool||desk.space||desk.pan||m.button!==Qt.LeftButton)return
                let p=mapToItem(page,m.x,m.y)
                win.edit(null,"text",null,"",{x:p.x,y:p.y})
            }
        }
        Item {
            id:page
            width:win.advanced?Math.max(1000,scroll.width):Math.min(790,scroll.width)
            height:Math.max(scroll.height/desk.zoom,desk.maxY+100)
            x:win.advanced?desk.shelfWidth:Math.max(0,(scroll.width-width*desk.zoom)/2)
            scale:desk.zoom;transformOrigin:Item.TopLeft
            Repeater{
                id:areas;model:desk.frames
                Region{}
            }
            Canvas {
                id:lines
                x:(scroll.contentX-page.x)/desk.zoom;y:scroll.contentY/desk.zoom
                width:scroll.width;height:scroll.height;scale:1/desk.zoom;transformOrigin:Item.TopLeft
                onXChanged:requestPaint()
                onYChanged:requestPaint()
                onScaleChanged:requestPaint()
                onVisibleChanged:requestPaint()
                visible:!win.advanced||!win.scatter||!!desk.wire
                onPaint:{
                    let c=getContext("2d");c.reset();c.strokeStyle=win.dark?"#737373":"#92a69a";c.lineWidth=1.35
                    c.scale(desk.zoom,desk.zoom);c.translate(-lines.x,-lines.y)
                    let list=desk.tiles()
                    if(desk.knowledge&&!desk.dragging)for(let r of desk.routes){
                        let path=r.commands
                        let lit=desk.light.includes(r.a)||desk.light.includes(r.b)
                        c.globalAlpha=desk.light.length&&!lit?.18:1
                        c.strokeStyle=lit?win.accent:win.dark?"#8296aa":"#859b93"
                        c.lineWidth=lit?2:1.35;c.beginPath()
                        for(let i=0;i<path.length;){
                            let cmd=path[i++]
                            if(cmd==="M")c.moveTo(+path[i++],+path[i++])
                            else if(cmd==="L")c.lineTo(+path[i++],+path[i++])
                            else if(cmd==="Q")c.quadraticCurveTo(+path[i++],+path[i++],+path[i++],+path[i++])
                        }
                        c.stroke()
                        if(r.endX!==undefined){
                            c.beginPath();c.fillStyle=lit?win.accent:win.link;c.arc(r.endX,r.endY,3,0,Math.PI*2);c.fill()
                        }
                        c.globalAlpha=1
                    }
                    else if(!win.advanced||!win.scatter)for(let edge of win.dataSet.links){
                        let a=list.find(t=>t.members.some(p=>p.sid===edge.a)),b=list.find(t=>t.members.some(p=>p.sid===edge.b))
                        if(!a||!b||a===b)continue
                        let x=a.x+a.width*.22,y=a.y+a.height,u=b.x+b.width*.32,v=b.y
                        c.beginPath()
                        let beside=desk.knowledge&&(a.x+a.width<=b.x||b.x+b.width<=a.x)
                        if(beside){
                            let left=a.x<b.x
                            x=a.x+(left?a.width:0);y=a.y+a.height/2;u=b.x+(left?0:b.width);v=b.y+b.height/2
                            c.moveTo(x,y);c.bezierCurveTo((x+u)/2,y,(x+u)/2,v,u,v)
                        }else {
                            if(desk.knowledge){
                                x=a.x+a.width/2;u=b.x+b.width/2
                                if(a.y>b.y){y=a.y;v=b.y+b.height}
                            }
                            c.moveTo(x,y);c.bezierCurveTo(x,(y+v)/2+10,u,(y+v)/2-10,u,v)
                        }
                        c.stroke()
                        if(desk.knowledge){
                            let dx=beside?(u>x?1:-1):0,dy=beside?0:(v>y?1:-1)
                            c.fillStyle=win.link;c.beginPath()
                            if(edge.kind==="parallel")c.arc((x+u)/2,(y+v)/2,3.5,0,Math.PI*2)
                            else{
                                c.moveTo(u-dx*8,v-dy*8);c.lineTo(u-dx*17+dy*4,v-dy*17+dx*4);c.lineTo(u-dx*17-dy*4,v-dy*17-dx*4)
                            }
                            c.fill()
                        }
                    }
                    if(desk.wire){
                        let a=desk.wire.start,b=desk.wire.end
                        c.strokeStyle=win.accent;c.lineWidth=2;c.beginPath();c.moveTo(a.x,a.y);c.lineTo(b.x,b.y);c.stroke()
                    }
                }
            }
            Canvas {
                id: mergeFxCanvas
                x:(scroll.contentX-page.x)/desk.zoom;y:scroll.contentY/desk.zoom
                width:scroll.width;height:scroll.height;scale:1/desk.zoom;transformOrigin:Item.TopLeft
                z:97
                visible:true
                opacity:(desk.preMerge||desk.mergeTrace)?1:0
                onXChanged:requestPaint()
                onYChanged:requestPaint()
                onScaleChanged:requestPaint()
                onWidthChanged:requestPaint()
                onHeightChanged:requestPaint()
                onVisibleChanged:requestPaint()
                function pentagon(x,y,w,h,cs){
                    if(cs>0)return [[x,y],[x+w-cs,y],[x+w,y+cs],[x+w,y+h],[x,y+h]]
                    return [[x,y],[x+w,y],[x+w,y+h],[x,y+h]]
                }
                function strokePath(c,pts,color,width,alpha){
                    if(!pts||pts.length<2)return
                    c.save();c.globalAlpha=alpha;c.strokeStyle=color;c.lineWidth=width;c.lineJoin="round";c.lineCap="round"
                    c.beginPath()
                    pts.forEach((p,i)=>{ i?c.lineTo(p[0],p[1]):c.moveTo(p[0],p[1]) })
                    c.closePath();c.stroke();c.restore()
                }
                function perimeter(pts){
                    let s=0
                    for(let i=0;i<pts.length;i++){const a=pts[i],b=pts[(i+1)%pts.length];s+=Math.hypot(b[0]-a[0],b[1]-a[1])}
                    return s
                }
                function traceStream(c,pts,p,len){
                    const total=perimeter(pts)
                    if(total<=0)return
                    const start=(p*total)%total,end=start+len
                    c.beginPath()
                    let started=false,acc=0
                    const n=pts.length
                    for(let i=0;i<=n;i++){
                        const a=pts[i%n],b=pts[(i+1)%n]
                        const seg=Math.hypot(b[0]-a[0],b[1]-a[1])
                        const segStart=acc,segEnd=acc+seg
                        acc=segEnd
                        if(segEnd<=start||segStart>=end)continue
                        const t0=Math.max(0,(start-segStart)/seg),t1=Math.min(1,(end-segStart)/seg)
                        const x0=a[0]+(b[0]-a[0])*t0,y0=a[1]+(b[1]-a[1])*t0
                        const x1=a[0]+(b[0]-a[0])*t1,y1=a[1]+(b[1]-a[1])*t1
                        if(!started){c.moveTo(x0,y0);started=true}
                        c.lineTo(x1,y1)
                    }
                    c.stroke()
                }
                onPaint:{
                    let c=getContext("2d");c.reset()
                    if(!desk.preMerge&&!desk.mergeTrace)return
                    c.scale(desk.zoom,desk.zoom);c.translate(-mergeFxCanvas.x,-mergeFxCanvas.y)
                    const pm=desk.preMerge
                    if(pm){
                        const t=pm.tile,h=pm.target
                        if(t&&h){
                            const s=pm.strength
                            strokePath(c,pentagon(t.x,t.y,t.width,t.height,t.chamfer?t.chamferSize:0),desk.accentBorder,1.6,s*.9)
                            strokePath(c,pentagon(h.x,h.y,h.width,h.height,h.chamfer?h.chamferSize:0),desk.accentBorder,1.6,s*.9)
                            const left=Math.max(t.x,h.x),right=Math.min(t.x+t.width,h.x+h.width)
                            const cx=(left+right)/2,half=(Math.max(0,right-left)/2+30)*s
                            c.save();c.strokeStyle=desk.accentBorder;c.lineWidth=1.4;c.globalAlpha=s
                            c.beginPath();c.moveTo(cx-half,pm.seamY);c.lineTo(cx+half,pm.seamY);c.stroke();c.restore()
                            c.save();c.strokeStyle=desk.accentBorder;c.lineWidth=1;c.globalAlpha=s*.5
                            for(let i=1;i<=3;i++){
                                const fx=t.x+t.width*i/4
                                c.beginPath()
                                if(pm.mid)c.moveTo(fx,Math.min(t.y+pm.gripY,pm.seamY))
                                else if(pm.last)c.moveTo(fx,t.y)
                                else c.moveTo(fx,t.y+t.height)
                                c.lineTo(fx,pm.seamY)
                                c.stroke()
                            }
                            c.restore()
                        }
                    }
                    const mt=desk.mergeTrace
                    if(mt){
                        const p=Math.min(1,(Date.now()-mt.start)/(mt.duration||720))
                        const alpha=1-p
                        const pts=pentagon(mt.x,mt.y,mt.w,mt.h,mt.chamfer)
                        c.save();c.strokeStyle=win.accent;c.lineWidth=2.1;c.globalAlpha=Math.max(0,alpha)
                        c.lineJoin="round";c.lineCap="round"
                        traceStream(c,pts,p,perimeter(pts)*.42)
                        c.restore()
                        if(mt.seam!==undefined){
                            const flash=Math.max(0,1-Math.abs(p-.12)/.12)
                            strokePath(c,[[mt.x,mt.seam],[mt.x+mt.w,mt.seam]],win.accent,1.2,flash*.8)
                        }
                    }
                }
            }
            Repeater {
                model:desk.knowledge&&!desk.dragging?desk.routes:[]
                Tool{
                    property var edge:desk.routeEdge(modelData)
                    visible:!!edge
                    text:(edge?.label||"")+(modelData.rowCount?"  "+modelData.rowCount+" 行":"")
                    width:Math.min(150,implicitWidth);height:23;aligned:true
                    x:modelData.labelX-width/2;y:modelData.labelY-height/2
                    opacity:!desk.light.length||desk.light.includes(modelData.a)||desk.light.includes(modelData.b)?1:.18
                    fill:text?win.canvas:"transparent";tint:win.link;size:12
                    hint:"编辑关联"+(edge?.label?"  "+edge.label:"")
                    onClicked:relations.revise(edge)
                }
            }
            Rectangle{
                z:95;visible:!!desk.marquee;color:Qt.rgba(win.accent.r,win.accent.g,win.accent.b,.08);border.color:win.accent;radius:6
                x:desk.marquee?.x||0;y:desk.marquee?.y||0;width:desk.marquee?.w||0;height:desk.marquee?.h||0
            }
            Rectangle{
                visible:!!desk.rowHit;z:99;x:desk.rowHit?.x||0;y:desk.rowHit?.y||0
                width:desk.rowHit?.w||0;height:desk.rowHit?.h||0;border.color:win.accent;radius:5;color:Qt.rgba(win.accent.r,win.accent.g,win.accent.b,.12)
                Tool{text:"松开以关联这一行";fill:win.card;tint:win.accent;y:-32;anchors.horizontalCenter:parent.horizontalCenter}
            }
            ListModel { id: stackModel }
            Repeater {
                id:stacks;model:stackModel
                StackCard {}
            }
            Item {
                id:guide;z:100;visible:opacity>0;objectName:"snapGuide"
                property var hit:desk.candidate
                opacity:hit?1:0
                Behavior on opacity {NumberAnimation{duration:win.reduced?0:115}}
            }
        }
    }
    Text {
        visible:!win.dataSet.items.length&&!filters.active;anchors.centerIn:parent
        text:win.dataSet.concept?"双击空白处新增义项":"双击空白处或按 N 新建碎片"
        color:win.muted;font.pixelSize:14
    }
    Tool{
        anchors.centerIn:parent;visible:filters.active&&!win.filtered.length
        text:"没有匹配的碎片，清除筛选";fill:win.card;tint:win.link;onClicked:filters.clear()
    }
    Row {
        id:modeSwitch;visible:win.advanced&&!editor.docked;spacing:4;x:16;y:15
        Repeater{
            model:["知识梳理","散点整理"]
            Tool{
                objectName:current?"activeCanvas":"switchCanvas"
                readonly property bool current:win.scatter===(index===1)
                text:modelData;hint:"切换到"+text;size:12;height:28;inset:10
                tint:current?"white":win.graphite;Accessible.checked:current
                fill:current?(win.dark?"#335c94":"#355f56"):win.card
                onClicked:if(!current)win.switchCanvas(index?"scatter":"knowledge")
            }
        }
    }
    Column {
        visible:desk.knowledge&&!editor.docked;spacing:0;x:15;y:desk.width<590?102:desk.shelf?56:14;z:6
        Tool{objectName:"toggleShelf";text:"待选框  "+desk.staged.length;symbol:"case";fill:win.card;size:13
            x:!desk.shelf&&desk.width>=590?modeSwitch.width+10:0;width:desk.shelf?226:implicitWidth;aligned:desk.shelf;onClicked:desk.toggleShelf()
            Glyph{visible:desk.shelf;symbol:"close";tint:win.muted;width:14;x:parent.width-26;y:9}}
        Paper {
            visible:desk.shelf;width:226;radius:8;height:Math.max(90,desk.shelfWidth?desk.height-parent.y-134:Math.min(desk.height-parent.y-122,Math.max(120,shelfList.height+22)))
            Flickable {
                anchors.fill:parent;anchors.margins:10;clip:true;contentHeight:shelfList.height
                Column {
                    id:shelfList;width:parent.width;spacing:4
                    Row{spacing:4
                        Tool{objectName:"stageAll";size:12;width:98;text:"全部收回";fill:win.soft;onClicked:store.apply("stage",{value:true})}
                        Tool{objectName:"releaseAll";size:12;width:100;text:"全部放上画布";fill:Qt.alpha(win.link,.1);tint:win.link;onClicked:store.apply("stage",{value:false})}
                    }
                    Text{visible:!desk.staged.length;text:"暂无待选卡片";font.pixelSize:12;color:win.muted;anchors.horizontalCenter:parent.horizontalCenter;topPadding:12;bottomPadding:8}
                    Repeater {model:desk.staged
                        Tool{id:stagedCard;objectName:"stage-"+modelData.id;Accessible.name:text;text:modelData.placementTitle;aligned:true;width:180;implicitHeight:51;symbol:"plus"
                            property var area:win.dataSet.frames.find(f=>f.memberIds.includes(modelData.id))
                            readonly property color zoneColor:area?(desk.colors[area.color]||desk.colors.blue):"transparent"
                            fill:area?Qt.rgba(zoneColor.r,zoneColor.g,zoneColor.b,win.dark?.22:.25):"transparent"
                            hint:text+"  "+(area?.title||"")+"\n"+(modelData.body||"").slice(0,130)
                            topPadding:0;bottomPadding:17
                            Rectangle{visible:!!area;anchors.fill:parent;radius:7;color:"transparent";border.width:1.5;border.color:Qt.rgba(zoneColor.r,zoneColor.g,zoneColor.b,.72)}
                            Rectangle{visible:!!area;x:0;y:0;width:4;height:parent.height;color:zoneColor}
                            Row{
                                x:35;y:27;spacing:4;width:137
                                Rectangle{
                                    visible:!!stagedCard.area;height:16;radius:4
                                    color:Qt.rgba(stagedCard.zoneColor.r,stagedCard.zoneColor.g,stagedCard.zoneColor.b,win.dark?.3:.32)
                                    width:Math.min(64,areaPill.implicitWidth+12)
                                    Text{id:areaPill;anchors.centerIn:parent;text:stagedCard.area?.title||"";font.pixelSize:10;color:win.ink;textFormat:Text.PlainText}
                                }
                                Text{
                                    width:137-(stagedCard.area?Math.min(64,areaPill.implicitWidth+12)+4:0)
                                    font.pixelSize:12;color:win.muted;elide:Text.ElideRight;textFormat:Text.PlainText
                                    text:(modelData.body||"").replace(/\s+/g," ")
                                }
                            }
                            onClicked:store.apply("stage",{id:modelData.id,value:false})
                            DragHandler{target:null;onActiveChanged:{
                                if(!active){desk.clearGhost();desk.dropAt(stagedCard,centroid.position.x,centroid.position.y,modelData,true)}
                            }
                            onCentroidChanged:if(active)desk.ghostAt(stagedCard,centroid.position,modelData.title)}
                        }
                    }
                }
            }
        }
    }
    Paper {
        id:boardToolsBar
        objectName:"boardTools";visible:desk.toolsVisible
        color:win.advanced&&!win.dark?"#252b2f":win.card
        width:Math.min(toolsRow.implicitWidth+16,parent.width-24);height:44;y:parent.height-62;x:parent.width<600?8:(parent.width-width)/2
        Row {
            id:toolsRow;anchors.centerIn:parent;spacing:4
            Rectangle {
                width:68;height:32;color:"transparent"
                Rectangle {width:32;height:32;x:desk.pan?36:0;radius:7;color:win.advanced?"#455359":win.hover
                    Behavior on x { NumberAnimation{duration:win.reduced?0:132;easing.type:Easing.BezierSpline;easing.bezierCurve:win.ease} }
                }
                Tool{width:32;height:32;inset:6;text:"";microMotion:true;tint:win.advanced?"#e3eaeb":win.ink;symbol:"t-select";hint:"选择";Accessible.checked:!desk.pan;onClicked:desk.pan=false}
                Tool{width:32;height:32;inset:6;text:"";microMotion:true;tint:win.advanced?"#e3eaeb":win.ink;x:36;symbol:"t-hand";hint:"平移";Accessible.checked:desk.pan;onClicked:desk.pan=true}
            }
            Rectangle{width:1;height:18;y:7;color:win.advanced?"#485052":win.line}
            Tool{width:32;height:32;inset:6;text:"";microMotion:true;tint:win.advanced?"#e3eaeb":win.ink;objectName:"newFormula";visible:testing;symbol:"t-formula";hint:"新建公式";onClicked:win.edit(null,"formula")}
            Tool{width:32;height:32;inset:6;text:"";microMotion:true;symbol:"t-magnet";Accessible.checked:win.magnet;tint:win.advanced?(win.magnet?"#a4dcd0":"#ccc"):(win.magnet?win.accent:win.muted);hint:"磁吸拼接";onClicked:win.magnet=!win.magnet}
            Rectangle{visible:desk.width>=600;width:1;height:18;y:7;color:win.advanced?"#485052":win.line}
            Tool{
                id:cardModeMenu
                objectName:"cardModeMenu"
                visible:desk.width>=420
                width:44;height:32;inset:6;text:"";microMotion:true
                symbol:win.cardDisplayMode==="titles"?"t-titles":win.cardDisplayMode==="checked"?"t-checked":"t-full"
                hint:"显示模式："+(win.cardDisplayMode==="titles"?"仅显示标题":win.cardDisplayMode==="checked"?"仅显示勾选":"显示全文")+"（点击切换）"
                tint:win.advanced?"#e3eaeb":win.ink
                onClicked:cardModePopup.open()
            }
            Rectangle{visible:win.advanced&&desk.width>=600;width:1;height:18;y:7;color:"#485052"}
            Tool{width:32;height:32;inset:6;text:"";microMotion:true;objectName:"boxTool";visible:win.advanced&&win.scatter;symbol:"t-box";hint:"框选成组，或按住 Shift 拖动空白处";tint:desk.frameTool?"#84b7ff":"#e3eaeb";fill:hovered||desk.frameTool?"#455359":"transparent";onClicked:{desk.frameTool=!desk.frameTool;desk.pan=false;desk.forceActiveFocus()}}
            Tool{width:32;height:32;inset:6;text:"";microMotion:true;objectName:"makeFrame";visible:win.advanced&&win.scatter;symbol:"t-zone";hint:"按住 Ctrl 多选后创建分类区";tint:"#e3eaeb";fill:hovered?"#455359":"transparent";onClicked:frameEdit.begin(null)}
            Tool{width:32;height:32;inset:6;text:"";microMotion:true;objectName:"emptyFrame";visible:win.advanced&&win.scatter&&desk.width>540;symbol:"t-empty-zone";hint:"新建空分类区";tint:"#e3eaeb";fill:hovered?"#455359":"transparent";onClicked:frameEdit.begin(null,[])}
            Tool{width:32;height:32;inset:6;text:"";microMotion:true;objectName:"spotlight";visible:win.advanced;symbol:"t-spotlight";hint:"脉络聚光";Accessible.checked:desk.spotlight;tint:desk.spotlight?"#84b7ff":"#e3eaeb";fill:hovered||desk.spotlight?"#455359":"transparent";onClicked:desk.spotlight=!desk.spotlight}
            Tool{width:32;height:32;inset:6;text:"";microMotion:true;objectName:"relationEdit";visible:testing&&win.advanced&&!win.scatter&&desk.width>515;symbol:"t-link";hint:"编辑关联";tint:"#e3eaeb";fill:hovered?"#455359":"transparent";enabled:!!desk.selected;onClicked:relations.begin(win.dataSet.items.find(p=>p.id===desk.selected))}
            Tool{width:32;height:32;inset:6;text:"";microMotion:true;objectName:"cluster";visible:desk.knowledge;symbol:"t-cluster";hint:"理顺当前簇";tint:"#e3eaeb";fill:hovered?"#455359":"transparent";enabled:!!desk.activePart;onClicked:desk.autoPlace(true)}
            Tool{width:32;height:32;inset:6;text:"";microMotion:true;objectName:"autoLayout";visible:win.advanced;symbol:"t-layout";hint:win.scatter?"自动排列":"全局理序";tint:"#e3eaeb";fill:hovered?"#455359":"transparent";enabled:desk.groups.length>0;onClicked:desk.autoPlace()}
            Tool{width:32;height:32;inset:6;text:"";microMotion:true;visible:win.advanced;symbol:"t-fit";hint:"适合窗口";tint:"#e3eaeb";fill:hovered?"#455359":"transparent";onClicked:desk.fit()}
        }
    }
    Popup{
        id:cardModePopup
        parent:win.contentItem
        objectName:"cardModePopup"
        padding:6
        width:170
        closePolicy:Popup.CloseOnEscape|Popup.CloseOnPressOutside
        onAboutToShow:{
            const pt=cardModeMenu.mapToItem(win.contentItem,cardModeMenu.width/2-width/2,0)
            x=Math.max(8,Math.min(win.width-width-8,pt.x))
            y=Math.max(8,pt.y-height-8)
        }
        background:Rectangle{
            radius:12;color:win.surface;border.color:win.writerLine
            Shade{blur:26;rise:8;strength:win.dark?.28:.11}
            Shade{blur:3;rise:1;strength:.08}
        }
        contentItem:Column{spacing:2
            Tool{
                objectName:"cardMode-full";width:158;height:34;aligned:true;symbol:"t-full";text:"显示全文"
                Accessible.checked:win.cardDisplayMode==="full"
                tint:win.cardDisplayMode==="full"?win.accent:win.ink
                fill:win.cardDisplayMode==="full"?(win.dark?"#335c94":"#e4eeea"):"transparent"
                Glyph{anchors.right:parent.right;anchors.rightMargin:10;anchors.verticalCenter:parent.verticalCenter;width:14;symbol:"check";visible:win.cardDisplayMode==="full";tint:win.accent}
                onClicked:{win.cardDisplayMode="full";cardModePopup.close()}
            }
            Tool{
                objectName:"cardMode-titles";width:158;height:34;aligned:true;symbol:"t-titles";text:"仅显示标题"
                Accessible.checked:win.cardDisplayMode==="titles"
                tint:win.cardDisplayMode==="titles"?win.accent:win.ink
                fill:win.cardDisplayMode==="titles"?(win.dark?"#335c94":"#e4eeea"):"transparent"
                Glyph{anchors.right:parent.right;anchors.rightMargin:10;anchors.verticalCenter:parent.verticalCenter;width:14;symbol:"check";visible:win.cardDisplayMode==="titles";tint:win.accent}
                onClicked:{win.cardDisplayMode="titles";cardModePopup.close()}
            }
            Tool{
                objectName:"cardMode-checked";width:158;height:34;aligned:true;symbol:"t-checked";text:"仅显示勾选"
                Accessible.checked:win.cardDisplayMode==="checked"
                tint:win.cardDisplayMode==="checked"?win.accent:win.ink
                fill:win.cardDisplayMode==="checked"?(win.dark?"#335c94":"#e4eeea"):"transparent"
                Glyph{anchors.right:parent.right;anchors.rightMargin:10;anchors.verticalCenter:parent.verticalCenter;width:14;symbol:"check";visible:win.cardDisplayMode==="checked";tint:win.accent}
                onClicked:{win.cardDisplayMode="checked";cardModePopup.close()}
            }
        }
    }
    Paper {
        visible:win.advanced&&desk.groups.length&&desk.width>560;objectName:"map";width:110;height:69;radius:9;x:parent.width-width-20;y:parent.height-95
        Canvas{
            id:mini;anchors.fill:parent;anchors.margins:6
            property int revision:desk.generation
            onRevisionChanged:requestPaint()
            onVisibleChanged:requestPaint()
            onPaint:{
                let c=getContext("2d");c.reset()
                const spanX=Math.max(1,desk.maxX-desk.minX),spanY=Math.max(1,desk.maxY-desk.minY)
                let k=Math.min(width/spanX,height/spanY)
                c.translate((width-spanX*k)/2-desk.minX*k,(height-spanY*k)/2-desk.minY*k)
                for(let t of desk.tiles()){
                    c.fillStyle=desk.colors[t.part.color]||desk.colors.blue
                    c.fillRect(t.homeX*k,t.homeY*k,t.width*k,Math.max(2,t.height*k))
                }
            }
        }
        Tool{anchors.fill:parent;hint:"导航图，点击复位";onClicked:desk.fit()}
    }
    Paper {
        objectName:"zoomTools";visible:desk.toolsVisible;width:110;height:38;radius:11;x:win.advanced&&parent.width>=600?16:parent.width-width-(parent.width<600?8:20);y:parent.height-63
        Row {
            anchors.centerIn:parent
            Tool {symbol:"minus";hint:"缩小画布";onClicked:desk.resizeZoom(desk.zoom-.1,desk.width/2,desk.height/2)}
            Tool {width:43;size:12;text:Math.round(desk.zoom*100)+"%";hint:"重置缩放";onClicked:desk.resizeZoom(1,desk.width/2,desk.height/2)}
            Tool {symbol:"plus";hint:"放大画布";onClicked:desk.resizeZoom(desk.zoom+.1,desk.width/2,desk.height/2)}
        }
    }
}
