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
        FolioOption{visible:!testing;height:visible?implicitHeight:0;symbol:win.isFavorited("fragment",contextMenu.part?.id||"","",-1)?"filledStar":"star";text:win.isFavorited("fragment",contextMenu.part?.id||"","",-1)?"取消收藏碎片":"收藏碎片";onTriggered:{const p=contextMenu.part;if(p)win.toggleFavorite({kind:"fragment",docId:win.dataSet.id,docTitle:win.dataSet.title,partId:p.id,title:p.title||p.placementTitle||"",snippet:String(p.body||"").replace(/\s+/g," ").slice(0,140)})}}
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
    property bool knowledge: win.advanced&&!win.scatter&&!win.graph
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
    property int graphDepth:1
    property bool onlyLinkedStaged:false
    property var graphFocusState:({centerId:"",distById:{},angleById:{},sids:[]})
    readonly property string graphFocusId:(win.graph&&typeof editor!=="undefined"&&editor&&editor.pageOpen&&!!editor.pid&&win.fragmentWindows.length===0)?editor.pid:""
    readonly property string graphSpotlightCenterId:graphFocusId||(win.graph&&spotlight&&activePart?activePart.id:"")
    property var routes:[]
    readonly property int routeCount:routes.length
    readonly property var colors:({blue:"#93aebd",mint:"#a9b89a",sand:"#c9bb92",lavender:"#b0a5bd",rose:"#c9a294",peach:"#c2a483"})
    readonly property var activePart:win.dataSet.items.find(p=>p.id===selected)
    readonly property var light:{
        if(win.graph&&graphFocusState.centerId)return graphFocusState.sids
        if(!spotlight||!activePart)return []
        if(win.graph){const nb=graphNeighbors[activePart.id];return nb?nb.sids:[activePart.sid]}
        const sid=activePart.sid,chain=author.run("computeLineage",[sid,win.dataSet.links])
        return chain?[sid].concat(chain.upstream,chain.downstream,chain.parallel):[]
    }
    function graphDistancesFrom(centerId){
        if(!centerId)return {centerId:"",distById:{},angleById:{},sids:[]}
        const list=tiles()
        if(!list.length)return {centerId:"",distById:{},angleById:{},sids:[]}
        if(!graphCache.adj||graphCache.adj.length!==list.length)buildGraph(list)
        const adj=graphCache.adj||[]
        const idxById=Object.create(null)
        for(let i=0;i<list.length;i++)idxById[list[i].part.id]=i
        const start=idxById[centerId]
        if(start===undefined)return {centerId:"",distById:{},angleById:{},sids:[]}
        const maxD=Math.max(1,Math.min(5,graphDepth))
        const dist={},parent={},layers=[],sidSet=Object.create(null),q=[start]
        dist[start]=0
        for(const m of (list[start].members||[]))if(m.sid)sidSet[m.sid]=true
        let head=0
        while(head<q.length){
            const cur=q[head++],d=dist[cur]
            if(d>=maxD)continue
            const nbs=adj[cur]||[]
            for(const nb of nbs){
                if(nb<0||nb>=list.length||dist[nb]!==undefined)continue
                dist[nb]=d+1;parent[nb]=cur
                if(!layers[d+1])layers[d+1]=[]
                layers[d+1].push(nb)
                q.push(nb)
                for(const m of (list[nb].members||[]))if(m.sid)sidSet[m.sid]=true
            }
        }
        const angleByIdx={}
        angleByIdx[start]=0
        for(let d=1;d<=maxD;d++){
            const layer=layers[d]||[]
            if(!layer.length)continue
            if(d===1){
                for(let k=0;k<layer.length;k++)angleByIdx[layer[k]]=(Math.PI*2*k)/layer.length-Math.PI/2
            }else{
                // 按父节点扇区均匀展开，保持放射状层次清晰不打结。
                const byParent={}
                for(const idx of layer){
                    const pid=parent[idx]
                    if(!byParent[pid])byParent[pid]=[]
                    byParent[pid].push(idx)
                }
                for(const pk in byParent){
                    const group=byParent[pk]
                    const baseA=angleByIdx[pk]||0
                    const spread=Math.min(Math.PI*0.7,0.38*group.length)
                    for(let k=0;k<group.length;k++){
                        const off=group.length===1?0:(-spread/2+spread*(k/(group.length-1)))
                        angleByIdx[group[k]]=baseA+off
                    }
                }
            }
        }
        const distById={},angleById={}
        for(const k in dist){
            const id=list[Number(k)].part.id
            distById[id]=dist[k]
            angleById[id]=angleByIdx[k]||0
        }
        return {centerId:centerId,distById:distById,angleById:angleById,sids:Object.keys(sidSet)}
    }
    property bool graphFocusFitPending:false
    function fitGraphFocus(){
        if(!win.graph||!graphFocusState.centerId)return
        graphBounds()
        const list=tiles()
        let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity,cnt=0
        for(const t of list){
            if(graphFocusState.distById[t.part.id]===undefined)continue
            const tw=Math.max(t.width,110)
            minX=Math.min(minX,t.x);minY=Math.min(minY,t.y)
            maxX=Math.max(maxX,t.x+tw);maxY=Math.max(maxY,t.y+t.height)
            cnt++
        }
        if(!cnt)return
        const vw=Math.max(200,scroll.width),vh=Math.max(180,scroll.height)
        const padX=64,padY=128
        const spanX=Math.max(160,maxX-minX+40),spanY=Math.max(120,maxY-minY+40)
        const targetZoom=G.clamp(Math.min((vw-padX)/spanX,(vh-padY)/spanY),0.25,1.10)
        zoom=targetZoom
        const cx=(minX+maxX)/2,cy=(minY+maxY)/2
        scroll.contentX=G.clamp(cx*zoom+page.x-vw/2,-scroll.leftMargin,Math.max(0,scroll.contentWidth-scroll.width)+scroll.rightMargin)
        scroll.contentY=G.clamp(cy*zoom-vh/2,-scroll.topMargin,Math.max(0,scroll.contentHeight-scroll.height)+scroll.bottomMargin)
        scroll.returnToBounds()
        lines.requestPaint()
        mini.requestPaint()
    }
    Timer{id:focusFitTimer;interval:120;repeat:false;onTriggered:{if(desk.graphFocusFitPending)desk.fitGraphFocus()}}
    function updateGraphFocus(reheat){
        if(!win.graph){
            if(graphFocusState.centerId)graphFocusState={centerId:"",distById:{},angleById:{},sids:[]}
            graphFocusFitPending=false
            return
        }
        const cid=graphSpotlightCenterId
        graphFocusState=cid?graphDistancesFrom(cid):{centerId:"",distById:{},angleById:{},sids:[]}
        lines.requestPaint()
        if(reheat&&graphSim){
            if(cid){
                const focusDist=graphFocusState.distById
                const focusAng=graphFocusState.angleById
                const activeNodes=graphSim.nodes.filter(nd=>focusDist[nd.id]!==undefined)
                // 新增的深层节点若离中心过远，先落到对应放射圆环附近，避免飞越半个画布。
                for(const nd of activeNodes){
                    const d=focusDist[nd.id]
                    if(d>0&&nd.fx===null){
                        const distToCenter=Math.hypot(nd.x-graphSim.centerX,nd.y-graphSim.centerY)
                        if(distToCenter>500){
                            const ang=focusAng[nd.id]||0
                            const r=135*d
                            nd.x=graphSim.centerX+Math.cos(ang)*r
                            nd.y=graphSim.centerY+Math.sin(ang)*r
                            nd.vx=0;nd.vy=0
                        }
                    }
                }
                graphSim.alpha=Math.max(graphSim.alpha,0.75)
                for(let k=0;k<45&&graphSim.alpha>0.01;k++)graphIntegrate()
                graphCollidePass(activeNodes,0.85)
                graphCollidePass(activeNodes,0.85)
                graphApply(true,true)
                generation++
                Qt.callLater(fitGraphFocus)
                graphSim.alpha=win.reduced?0:0.16
                if(win.reduced)graphSettle();else graphRun()
                graphFocusFitPending=true;focusFitTimer.restart()
            }else{
                graphFocusFitPending=false
                graphApply(true,true)
                generation++
                lines.requestPaint()
                graphRun(0.25)
                Qt.callLater(fit)
            }
        }else if(cid){
            graphFocusFitPending=true;focusFitTimer.restart()
        }
    }
    onGraphSpotlightCenterIdChanged:if(win.graph)Qt.callLater(()=>updateGraphFocus(true))
    onGraphDepthChanged:if(win.graph)updateGraphFocus(true)
    onLightChanged:lines.requestPaint()
    onSelectedChanged:lines.requestPaint()
    // 关系图状态：节点由力导向自动布局，手工拖动的节点在本次会话内固定；边来自显式关联与正文 [[双链]]。
    property var graphEdges:[]
    property var graphDegrees:({})
    property var graphNeighbors:({})
    property var graphPins:({})
    property var graphCache:({ref:null,keys:"",sig:"",layoutSig:"",pos:{},edges:[],degrees:{},neighbors:{}})
    property bool graphFitPending:false
    // 关系图实时物理模拟状态（速度 + 阻尼 = 惯性；见 graphSetup / graphIntegrate / graphTick）
    property var graphSim:null
    property var graphDragSaved:null
    // 画布不可见（如长条重排视图）时不计算分组树、不保留卡片委托，避免后台整板重算与双重渲染。
    readonly property var tree:win.advanced&&!win.graph&&visible?author.run("collapsed",[win.filtered.filter(p=>!knowledge||!p.knowledgeStaged).map(p=>({sid:p.sid,collapsed:p.collapsed})),win.dataSet.links]):null
    property var groups:visible?G.group(win.filtered.filter(p=>!hidden.includes(p.id)&&!tree?.hidden.includes(p.sid)),knowledge):[]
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
        if(testing&&moving.length===1&&!win.titlesOnly&&!win.graph){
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
        // 关系图：按下即临时固定被拖节点并“加热”模拟，相邻节点会被推开/牵引，带惯性滑动。
        if(win.graph&&graphSim){
            const saved=[]
            for(const item of moving){
                const nd=graphSim.byId[item.tile.part.id]
                if(!nd)continue
                saved.push({id:nd.id,x:nd.x,y:nd.y,fx:nd.fx,fy:nd.fy,vx:nd.vx,vy:nd.vy})
                nd.fx=nd.x;nd.fy=nd.y;nd.vx=0;nd.vy=0
            }
            graphDragSaved=saved
            graphRun(0.4)
        }
    }
    function shift(dx,dy){
        if(!win.advanced){for(let item of moving){dx=Math.max(dx,4-item.x);dy=Math.max(dy,4-item.y)}}
        for(let item of moving){item.tile.x=item.x+dx;item.tile.y=item.y+dy}
        if(win.graph&&graphSim){
            for(const item of moving){
                const nd=graphSim.byId[item.tile.part.id]
                if(!nd)continue
                nd.x=item.tile.x;nd.y=item.tile.y;nd.fx=nd.x;nd.fy=nd.y;nd.vx=0;nd.vy=0
            }
            graphRun(0.32)
        }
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
        if(list.length)commit("batch",{list:list,scatter:win.scatter||win.graph,id:target,release:win.scatter&&!target,members:list.map(v=>v.id)})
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
        if(win.graph){
            // 关系图「重新布局」：清空手工固定的节点，按关系重新做力导向布局并适合窗口。
            graphPins={}
            graphCache={ref:null,keys:"",sig:"",layoutSig:"",pos:{},edges:[],degrees:{},neighbors:{}}
            graphSim=null;graphDragSaved=null;graphTimer.stop()
            graphFitPending=true
            Qt.callLater(()=>{layout();fit()})
            return
        }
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
        else if(store.apply(row.sid?"reference":"referenceConcept",{sid:row.sid,conceptId:row.id,position:{x:p.x,y:p.y},scatter:win.advanced&&(win.scatter||win.graph)})){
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
    function linkedPartIdsFor(focusId){
        const set=Object.create(null)
        if(!focusId)return set
        const items=win.dataSet.items||[]
        const focus=items.find(p=>p.id===focusId)
        if(!focus)return set
        const bySid=Object.create(null),byName=Object.create(null)
        const regName=(raw,id)=>{
            const s=String(raw||"").trim()
            if(!s)return
            const kl=s.toLowerCase()
            if(!byName[kl])byName[kl]=id
            if(s.indexOf("[[")>=0){
                const clean=s.replace(/\[\[([^|#\]\n]+)(?:[|#][^\]\n]*)?\]\]/g,"$1").trim().toLowerCase()
                if(clean&&!byName[clean])byName[clean]=id
            }
            const pm=s.match(/^([^(\uFF08]+?)\s*[(\uFF08]\s*([^)\uFF09]+?)\s*[)\uFF09]\s*$/)
            if(pm){
                const b=pm[1].trim().toLowerCase(),al=pm[2].trim().toLowerCase()
                if(b&&!byName[b])byName[b]=id
                if(al&&!byName[al])byName[al]=id
            }
        }
        for(const p of items){
            if(p.sid)bySid[p.sid]=p.id
            regName(p.title,p.id);regName(p.placementTitle,p.id)
            if(p.aliases&&p.aliases.length)for(let j=0;j<p.aliases.length;j++)regName(p.aliases[j],p.id)
            if(p.concepts&&p.concepts.length)for(let j=0;j<p.concepts.length;j++)regName(p.concepts[j],p.id)
        }
        for(const l of (win.dataSet.links||[])){
            if(l.a===focus.sid&&bySid[l.b])set[bySid[l.b]]=true
            if(l.b===focus.sid&&bySid[l.a])set[bySid[l.a]]=true
        }
        const re=/\[\[([^|#\]\n]+)(?:[|#][^\]\n]*)?\]\]/g
        const fBody=String(focus.body||"")
        if(fBody.includes("[[")){
            let m;while((m=re.exec(fBody))){const tid=byName[m[1].trim().toLowerCase()];if(tid&&tid!==focusId)set[tid]=true}
        }
        if(focus.compareTargets&&focus.compareTargets.length)for(let j=0;j<focus.compareTargets.length;j++){const sid=focus.compareTargets[j];if(bySid[sid])set[bySid[sid]]=true}
        const fNames=[]
        const pushF=raw=>{const s=String(raw||"").trim().toLowerCase();if(s)fNames.push(s)}
        pushF(focus.title);pushF(focus.placementTitle)
        if(focus.aliases&&focus.aliases.length)for(let j=0;j<focus.aliases.length;j++)pushF(focus.aliases[j])
        if(focus.concepts&&focus.concepts.length)for(let j=0;j<focus.concepts.length;j++)pushF(focus.concepts[j])
        for(const p of items){
            if(p.id===focusId)continue
            if(p.compareTargets&&p.compareTargets.length){
                for(let j=0;j<p.compareTargets.length;j++)if(p.compareTargets[j]===focus.sid){set[p.id]=true;break}
            }
            const pb=String(p.body||"")
            if(pb.includes("[[")){
                re.lastIndex=0
                let m;while((m=re.exec(pb))){if(fNames.includes(m[1].trim().toLowerCase())){set[p.id]=true;break}}
            }
        }
        return set
    }
    readonly property string knowledgeFocusId:(typeof editor!=="undefined"&&editor&&editor.pageOpen&&editor.pid)?editor.pid:selected
    // 待选框按「长条重排」中的卡片顺序与分段顺序展示（未入列的卡片排在最后）。
    property var staged:{
        const rev=win.stripRevision
        if(!visible)return []
        let list=win.filtered.filter(p=>p.knowledgeStaged)||[]
        if(onlyLinkedStaged&&knowledgeFocusId){
            const linked=linkedPartIdsFor(knowledgeFocusId)
            list=list.filter(p=>!!linked[p.id])
        }
        const rank=win.stripRank()
        return list.slice().sort((a,b)=>{const ra=rank[a.id],rb=rank[b.id];return (ra===undefined?1e9:ra)-(rb===undefined?1e9:rb)})
    }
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
    function reset(){cancel();pan=false;spotlight=false;shelf=!testing&&prefs.knowledgeTray;multi=[];moving=[];wire=null;frameDrag=null;semanticAnchor=null;zoom=1;scroll.contentX=0;scroll.contentY=0;linking="";previous={}
        if(win.graph){
            graphPins={}
            graphCache={ref:null,keys:"",sig:"",layoutSig:"",pos:{},edges:[],degrees:{},neighbors:{}}
            graphEdges=[];graphDegrees={};graphNeighbors={};graphFitPending=true
            graphSim=null;graphDragSaved=null;graphTimer.stop()
        }else{graphFitPending=false;graphSim=null;graphDragSaved=null;graphTimer.stop()}
        Qt.callLater(layout)}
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
    // ——— 关系图：从显式关联 + 正文 [[双链]] 建图，再做力导向布局（确定性的、自动聚成若干关系簇） ———
    function buildGraph(list){
        const prev=graphCache
        let keyStr=""
        const links=win.dataSet.links||[]
        for(const link of links)keyStr+=(link.a+"~"+link.b+"~"+(link.kind||"")+";")
        for(const t of list){
            keyStr+=t.part.id+"["
            for(const m of (t.members||[]))keyStr+=(m.body||"").length+","+(m.title||"").length+","+((m.aliases&&m.aliases.length)||0)+";"
            keyStr+="]"
        }
        const n=list.length
        if(!n){
            const empty={ref:win.dataSet,keys:keyStr,sig:"",layoutSig:"",pos:{},edges:[],degrees:{},neighbors:{},adj:[]}
            graphCache=empty
            return empty
        }
        if(prev.ref===win.dataSet&&prev.keys===keyStr&&prev.adj&&prev.adj.length===n)return prev
        const edges=[],seen=Object.create(null),degrees={}
        // 使用 Object.create(null) 防止卡片标题（如 "Constructor"）命中 Object.prototype 属性导致崩溃。
        const bySid=Object.create(null),byName=Object.create(null)
        const addName=(raw,idx)=>{
            const s=String(raw||"").trim()
            if(!s)return
            const k=s.toLowerCase()
            if(byName[k]===undefined)byName[k]=idx
            if(s.indexOf("[[")>=0){
                const clean=s.replace(/\[\[([^|#\]\n]+)(?:[|#][^\]\n]*)?\]\]/g,"$1").trim().toLowerCase()
                if(clean&&byName[clean]===undefined)byName[clean]=idx
            }
            const pm=s.match(/^([^(\uFF08]+?)\s*[(\uFF08]\s*([^)\uFF09]+?)\s*[)\uFF09]\s*$/)
            if(pm){
                const base=pm[1].trim().toLowerCase(),al=pm[2].trim().toLowerCase()
                if(base&&byName[base]===undefined)byName[base]=idx
                if(al&&byName[al]===undefined)byName[al]=idx
            }
        }
        for(let i=0;i<n;i++){
            for(const m of (list[i].members||[])){
                if(m.sid&&bySid[m.sid]===undefined)bySid[m.sid]=i
                addName(m.title,i)
                addName(m.placementTitle,i)
                if(m.aliases&&m.aliases.length)for(let j=0;j<m.aliases.length;j++)addName(m.aliases[j],i)
                if(m.concepts&&m.concepts.length)for(let j=0;j<m.concepts.length;j++)addName(m.concepts[j],i)
            }
        }
        const addEdge=(a,b,kind)=>{
            if(typeof a!=="number"||typeof b!=="number"||!isFinite(a)||!isFinite(b)||a===b||a<0||b<0||a>=n||b>=n)return
            const lo=Math.min(a,b),hi=Math.max(a,b),k=lo+"-"+hi
            if(seen[k]!==undefined){
                const e=edges[seen[k]]
                if(e.kind==="wiki"&&kind!=="wiki"){e.kind=kind;e.from=a;e.to=b}
                return
            }
            seen[k]=edges.length
            edges.push({a:lo,b:hi,kind:kind||"legacy",from:a,to:b})
        }
        for(const link of links)addEdge(bySid[link.a],bySid[link.b],link.kind||"legacy")
        const re=/\[\[([^|#\]\n]+)(?:[|#][^\]\n]*)?\]\]/g
        for(let i=0;i<n;i++){
            for(const m of (list[i].members||[])){
                const body=String(m.body||"")
                if(body.indexOf("[[")>=0){
                    re.lastIndex=0
                    let hit
                    while((hit=re.exec(body))){
                        const target=byName[hit[1].trim().toLowerCase()]
                        if(target!==undefined&&target!==i)addEdge(i,target,"wiki")
                    }
                }
                const ct=m.compareTargets
                if(ct&&ct.length)for(let j=0;j<ct.length;j++)addEdge(i,bySid[ct[j]],"compare")
            }
        }
        const adj=[]
        for(let i=0;i<n;i++){degrees[list[i].part.id]=0;adj.push([])}
        for(const e of edges){degrees[list[e.a].part.id]++;degrees[list[e.b].part.id]++;adj[e.a].push(e.b);adj[e.b].push(e.a)}
        const neighbors={}
        for(let i=0;i<n;i++){
            const set=Object.create(null)
            const add=j=>{for(const m of (list[j].members||[]))if(m.sid)set[m.sid]=true}
            add(i)
            for(const j of adj[i])add(j)
            neighbors[list[i].part.id]={sids:Object.keys(set),adjacent:adj[i].map(j=>list[j].part.id)}
        }
        const cache={ref:win.dataSet,keys:keyStr,sig:keyStr+"#"+edges.map(e=>e.a+"-"+e.b+"-"+e.kind).join(","),layoutSig:prev.layoutSig||"",pos:prev.pos||{},edges:edges,degrees:degrees,neighbors:neighbors,adj:adj}
        graphCache=cache
        return cache
    }
    // ——— 关系图物理模拟：默认采用类 Obsidian 的球形/圆形力导向排布 ———
    // 有连线的簇聚在核心，孤立节点均匀落在外圈圆环；聚焦模式下仅模拟并渲染深度内子集。
    function graphSetup(list){
        const g=buildGraph(list)
        graphEdges=g.edges||[]
        graphDegrees=g.degrees||{}
        graphNeighbors=g.neighbors||{}
        const old=graphSim
        const n=list.length,nodes=[],byId=Object.create(null)
        const centerX=0,centerY=0
        const shellR=Math.max(220,42*Math.sqrt(Math.max(1,n)))
        const coreR=Math.max(95,shellR*0.62)
        const connIdx=[],isoIdx=[]
        for(let i=0;i<n;i++){
            const deg=g.degrees[list[i].part.id]||0
            if(deg>0)connIdx.push(i);else isoIdx.push(i)
        }
        const seedPos=new Array(n)
        for(let k=0;k<connIdx.length;k++){
            const ang=k*2.399963
            const rr=coreR*Math.sqrt((k+0.5)/Math.max(1,connIdx.length))
            seedPos[connIdx[k]]={x:centerX+Math.cos(ang)*rr,y:centerY+Math.sin(ang)*rr}
        }
        for(let k=0;k<isoIdx.length;k++){
            const ang=(Math.PI*2*k)/Math.max(1,isoIdx.length)-Math.PI/2
            const ringScale=0.88+0.18*((k*0.618034)%1)
            seedPos[isoIdx[k]]={x:centerX+Math.cos(ang)*shellR*ringScale,y:centerY+Math.sin(ang)*shellR*ringScale}
        }
        let resized=false
        for(let i=0;i<n;i++){
            const t=list[i],id=t.part.id,w=Math.max(24,t.width),h=Math.max(20,t.height)
            const deg=g.degrees[id]||0
            const prev=old?old.byId[id]:null
            if(prev){
                if(Math.abs(prev.w-w)>0.5||Math.abs(prev.h-h)>0.5)resized=true
                const node={id:id,x:prev.x,y:prev.y,vx:prev.vx,vy:prev.vy,w:w,h:h,fx:prev.fx,fy:prev.fy,deg:deg}
                nodes.push(node);byId[id]=node
            }else{
                const p=g.pos[id]
                const sp=seedPos[i]||{x:centerX,y:centerY}
                const pin=!!(graphPins[id]&&p)
                const node={id:id,x:p?p.x:sp.x,y:p?p.y:sp.y,vx:0,vy:0,w:w,h:h,fx:pin?p.x:null,fy:pin?p.y:null,deg:deg}
                nodes.push(node);byId[id]=node
            }
        }
        const fresh=!old||old.n===0
        const structural=!old||old.n!==n||old.sig!==g.sig
        graphSim={nodes:nodes,byId:byId,alpha:fresh?1:0,sig:g.sig,n:n,centerX:centerX,centerY:centerY,shellR:shellR,edges:g.edges||[],frame:0}
        updateGraphFocus(false)
        return {fresh:fresh,structural:structural,resized:resized}
    }
    function graphRest(a,b){return Math.max(90,Math.min(180,95))}
    function graphCollideCircle(nodes,strength){
        let moved=false
        const n=nodes.length
        for(let i=0;i<n;i++){
            const a=nodes[i]
            const ra=26+Math.min(10,Math.sqrt(a.deg||0)*3)
            for(let j=i+1;j<n;j++){
                const b=nodes[j]
                const rb=26+Math.min(10,Math.sqrt(b.deg||0)*3)
                const af=a.fx===null||a.fx===undefined,bf=b.fx===null||b.fx===undefined
                if(!af&&!bf)continue
                let dx=a.x-b.x,dy=a.y-b.y
                let d=Math.hypot(dx,dy)
                const minDist=ra+rb
                if(d>=minDist)continue
                if(d<0.01){dx=(i-j)*0.3+0.5;dy=(i+j+1)*0.2;d=Math.hypot(dx,dy)||1}
                const overlap=(minDist-d)*strength
                const nx=dx/d,ny=dy/d
                const ma=af?1:0,mb=bf?1:0,share=overlap/(ma+mb)
                moved=true
                if(ma){a.x+=nx*share;a.y+=ny*share;a.vx+=nx*share*0.14;a.vy+=ny*share*0.14}
                if(mb){b.x-=nx*share;b.y-=ny*share;b.vx-=nx*share*0.14;b.vy-=ny*share*0.14}
            }
        }
        return moved
    }
    function graphCollidePass(nodes,strength){
        let moved=false
        const n=nodes.length,padX=12,padY=8
        for(let i=0;i<n;i++){
            const a=nodes[i]
            for(let j=i+1;j<n;j++){
                const b=nodes[j]
                const dx=a.x-b.x,dy=a.y-b.y
                const ox=(a.w+b.w)/2+padX-Math.abs(dx)
                if(ox<=0)continue
                const oy=(a.h+b.h)/2+padY-Math.abs(dy)
                if(oy<=0)continue
                const af=a.fx===null||a.fx===undefined,bf=b.fx===null||b.fx===undefined
                if(!af&&!bf)continue
                moved=true
                if(ox<oy){
                    const s=dx>0?1:dx<0?-1:((i+j)%2?1:-1)
                    const ma=af?1:0,mb=bf?1:0,share=ox/(ma+mb)
                    if(ma){a.x+=s*share*strength;a.vx+=s*share*0.16*strength}
                    if(mb){b.x-=s*share*strength;b.vx-=s*share*0.16*strength}
                }else{
                    const s=dy>0?1:dy<0?-1:((i+j)%2?1:-1)
                    const ma=af?1:0,mb=bf?1:0,share=oy/(ma+mb)
                    if(ma){a.y+=s*share*strength;a.vy+=s*share*0.16*strength}
                    if(mb){b.y-=s*share*strength;b.vy-=s*share*0.16*strength}
                }
            }
        }
        return moved
    }
    function graphIntegrate(){
        const sim=graphSim;if(!sim)return
        const nodes=sim.nodes,n=nodes.length,alpha=sim.alpha
        if(!n){sim.alpha=0;return}
        const focusCid=win.graph&&graphFocusState.centerId?graphFocusState.centerId:""
        const focusDist=focusCid?graphFocusState.distById:null
        const focusAng=focusCid?graphFocusState.angleById:null
        const activeNodes=focusCid?nodes.filter(nd=>focusDist[nd.id]!==undefined):nodes
        const an=activeNodes.length
        const kRep=focusCid?5200:2800
        const soft=focusCid?60:120
        for(let i=0;i<an;i++){
            const a=activeNodes[i]
            for(let j=i+1;j<an;j++){
                const b=activeNodes[j]
                let dx=a.x-b.x,dy=a.y-b.y
                let d2=dx*dx+dy*dy
                if(d2<1){dx=(i-j)*0.5+0.1;dy=(i+j+1)*0.3;d2=dx*dx+dy*dy}
                const d=Math.sqrt(d2)
                const f=kRep*alpha/((d2+soft)*d)
                const fx=dx*f,fy=dy*f
                if(a.fx===null){a.vx+=fx;a.vy+=fy}
                if(b.fx===null){b.vx-=fx;b.vy-=fy}
            }
        }
        const kSpring=focusCid?0.032:0.045
        for(const e of sim.edges){
            const a=nodes[e.a],b=nodes[e.b]
            if(!a||!b)continue
            if(focusCid&&(focusDist[a.id]===undefined||focusDist[b.id]===undefined))continue
            const dx=b.x-a.x,dy=b.y-a.y
            const d=Math.max(1,Math.sqrt(dx*dx+dy*dy))
            const rest=focusCid?Math.max(105,Math.min(200,(a.w+b.w)/2*0.75+34)):95
            const f=(d-rest)*kSpring*alpha
            const fx=dx/d*f,fy=dy/d*f
            if(a.fx===null){a.vx+=fx*0.5;a.vy+=fy*0.5}
            if(b.fx===null){b.vx-=fx*0.5;b.vy-=fy*0.5}
        }
        const shellR=sim.shellR||Math.max(220,42*Math.sqrt(Math.max(1,n)))
        const moveNodes=focusCid?activeNodes:nodes
        for(const a of moveNodes){
            if(a.fx!==null)continue
            const dx=a.x-sim.centerX,dy=a.y-sim.centerY
            if(focusCid){
                const d=focusDist[a.id]
                if(d===0){
                    a.vx+=(-dx)*0.08*alpha
                    a.vy+=(-dy)*0.08*alpha
                }else{
                    // 放射状圆环定位：围绕中心节点按深度层均匀散开。
                    const ang=focusAng[a.id]||0
                    const targetR=135*d
                    const tx=sim.centerX+Math.cos(ang)*targetR
                    const ty=sim.centerY+Math.sin(ang)*targetR
                    a.vx+=(tx-a.x)*0.06*alpha
                    a.vy+=(ty-a.y)*0.06*alpha
                }
            }else if((a.deg||0)>0){
                a.vx+=(-dx)*0.022*alpha
                a.vy+=(-dy)*0.022*alpha
            }else{
                const r=Math.max(1,Math.hypot(dx,dy))
                const dr=shellR-r
                a.vx+=(dx/r)*dr*0.018*alpha
                a.vy+=(dy/r)*dr*0.018*alpha
                if(r>shellR*1.15){
                    a.vx+=(-dx)*0.012*alpha
                    a.vy+=(-dy)*0.012*alpha
                }
            }
        }
        const damping=0.86
        for(const a of moveNodes){
            if(a.fx!==null){a.x=a.fx;a.y=a.fy;a.vx=0;a.vy=0;continue}
            a.vx*=damping;a.vy*=damping
            const sp=Math.sqrt(a.vx*a.vx+a.vy*a.vy)
            if(sp>28){a.vx=a.vx/sp*28;a.vy=a.vy/sp*28}
            a.x+=a.vx;a.y+=a.vy
        }
        if(focusCid){
            graphCollidePass(activeNodes,0.6)
            graphCollidePass(activeNodes,0.6)
        }else{
            graphCollideCircle(nodes,0.55)
        }
        sim.alpha*=0.98
        if(sim.alpha<0.0005)sim.alpha=0
    }
    function graphBounds(){
        const list=tiles()
        const focusCid=win.graph&&graphFocusState.centerId?graphFocusState.centerId:""
        const focusDist=focusCid?graphFocusState.distById:null
        let right=4,bottom=4,minX=Infinity,minY=Infinity
        for(const t of list){
            if(focusDist&&focusDist[t.part.id]===undefined)continue
            right=Math.max(right,t.x+t.width);bottom=Math.max(bottom,t.y+t.height)
            minX=Math.min(minX,t.x);minY=Math.min(minY,t.y)
        }
        if(minX===Infinity)minX=0
        if(minY===Infinity)minY=0
        desk.minX=minX;desk.minY=minY;maxX=right;maxY=bottom
    }
    function graphApply(withBounds,paint){
        const sim=graphSim;if(!sim)return
        const list=tiles(),cache=graphCache
        const focusCid=win.graph&&graphFocusState.centerId?graphFocusState.centerId:""
        const focusDist=focusCid?graphFocusState.distById:null
        for(const t of list){
            if(focusDist&&focusDist[t.part.id]===undefined)continue
            const nd=sim.byId[t.part.id]
            if(!nd)continue
            t.homeX=nd.x;t.homeY=nd.y;t.x=nd.x;t.y=nd.y
            if(cache&&cache.pos)cache.pos[nd.id]={x:nd.x,y:nd.y}
        }
        if(withBounds!==false)graphBounds()
        if(paint!==false)lines.requestPaint()
    }
    function graphRun(alpha){
        const sim=graphSim;if(!sim)return
        if(alpha!==undefined)sim.alpha=Math.max(sim.alpha,alpha)
        if(win.reduced){sim.alpha=0;return}
        if(sim.alpha>0&&!graphTimer.running)graphTimer.start()
    }
    function graphSettle(){
        const sim=graphSim;if(!sim)return
        // 聚焦模式下仅弛豫高亮节点，全图模式保持球形圆形间距。
        const focusCid=win.graph&&graphFocusState.centerId?graphFocusState.centerId:""
        const focusDist=focusCid?graphFocusState.distById:null
        if(focusCid){
            const subset=sim.nodes.filter(nd=>focusDist[nd.id]!==undefined)
            for(let k=0;k<60;k++){if(!graphCollidePass(subset,0.9))break}
        }else{
            for(let k=0;k<12;k++){if(!graphCollideCircle(sim.nodes,0.7))break}
        }
        for(const a of sim.nodes){a.vx=0;a.vy=0}
        sim.alpha=0
        graphApply(true,true)
        graphTimer.stop()
        if(graphFocusFitPending){graphFocusFitPending=false;Qt.callLater(fitGraphFocus)}
    }
    function graphRunning(){return graphTimer.running}
    function graphTick(){
        const sim=graphSim
        if(!win.graph||!sim||!visible){graphTimer.stop();return}
        sim.frame=(sim.frame||0)+1
        graphIntegrate()
        graphApply(false,sim.frame%2===0)
        if(sim.frame%12===0)graphBounds()
        if(sim.alpha<0.025&&!desk.dragging)graphSettle()
    }
    // 两个固定节点重叠时释放较早固定的那个，避免手工拖放导致文字叠在一起。
    function graphReleaseFixedOverlaps(keepId){
        const sim=graphSim;if(!sim)return
        const nodes=sim.nodes
        for(let i=0;i<nodes.length;i++){
            const a=nodes[i]
            if(a.fx===null)continue
            for(let j=i+1;j<nodes.length;j++){
                const b=nodes[j]
                if(b.fx===null)continue
                const ox=(a.w+b.w)/2+12-Math.abs(a.x-b.x),oy=(a.h+b.h)/2+8-Math.abs(a.y-b.y)
                if(ox>0&&oy>0){
                    const victim=a.id===keepId?b:a
                    victim.fx=null;victim.fy=null
                    delete graphPins[victim.id]
                }
            }
        }
    }
    function layout(){
        if(dragging || frameDrag || page.width<100)return
        let list=tiles(),bounds
        if(win.graph){
            if(!list.length)return
            const fs=graphSetup(list)
            const focusCid=graphFocusState.centerId
            const focusDist=focusCid?graphFocusState.distById:null
            if(fs.fresh){
                // 同步预热到稳定球形结构（打开即有完整布局，fit 才准确），再以很小的 alpha 让节点带惯性轻微收敛
                if(focusCid){
                    const collideSet=graphSim.nodes.filter(nd=>focusDist[nd.id]!==undefined)
                    for(let k=0;k<45&&graphSim.alpha>0.01;k++)graphIntegrate()
                    for(const nd of collideSet){nd.vx*=0.15;nd.vy*=0.15}
                    graphCollidePass(collideSet,0.8);graphCollidePass(collideSet,0.8)
                    graphSim.alpha=win.reduced?0:0.06
                    graphApply(true,true)
                    if(win.reduced)graphSettle();else graphRun()
                    Qt.callLater(fitGraphFocus)
                }else{
                    const warm=Math.min(180,110+2*list.length)
                    for(let k=0;k<warm&&graphSim.alpha>0.01;k++)graphIntegrate()
                    for(const nd of graphSim.nodes){nd.vx*=0.15;nd.vy*=0.15}
                    graphCollideCircle(graphSim.nodes,0.7);graphCollideCircle(graphSim.nodes,0.7)
                    graphSim.alpha=win.reduced?0:0.06
                    graphApply(true,true)
                    graphFitPending=true
                    if(win.reduced)graphSettle();else graphRun()
                }
            }else{
                if(fs.structural||fs.resized)graphRun(0.35)
                graphApply(false)
                if(graphSim.alpha>0&&!win.reduced)graphRun()
            }
            let right=4,bottom=4
            for(const t of list){
                if(focusDist&&focusDist[t.part.id]===undefined)continue
                right=Math.max(right,t.x+t.width);bottom=Math.max(bottom,t.y+t.height)
            }
            bounds={right:right,bottom:bottom}
        }else{
        bounds=G.place(list,page.width,win.advanced,win.advanced&&win.scatter)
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
        }
        routes=knowledge&&win.dataSet.links.length?(author.run("routes",[rects(list),win.dataSet.links])||[]):[]
        generation++
        for(let i=0;i<areas.count;i++){
            let f=areas.itemAt(i)
            if(f){bounds.bottom=Math.max(bounds.bottom,f.y+f.height);bounds.right=Math.max(bounds.right,f.x+f.width)}
        }
        let minX=Infinity,minY=Infinity
        const focusDistBounds=(win.graph&&graphFocusState.centerId)?graphFocusState.distById:null
        for(let t of list){
            if(focusDistBounds&&focusDistBounds[t.part.id]===undefined)continue
            minX=Math.min(minX,t.x);minY=Math.min(minY,t.y)
        }
        for(let i=0;i<areas.count;i++){
            let f=areas.itemAt(i)
            if(f){minX=Math.min(minX,f.x);minY=Math.min(minY,f.y)}
        }
        if(minX===Infinity)minX=0
        if(minY===Infinity)minY=0
        desk.minX=minX;desk.minY=minY
        maxY=bounds.bottom;maxX=bounds.right
        if(skipNextSettle||win.graph){
            previous={}
            skipNextSettle=false
        }else{
            if(Object.keys(previous).length>0)for(let t of list)t.animateFrom(previous)
            previous={}
        }
        lines.requestPaint()
        if(win.graph&&graphFitPending){graphFitPending=false;Qt.callLater(fit)}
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
            // 关系图拖动被取消：恢复被拖节点的位置/固定状态，让模拟重新收敛。
            if(win.graph&&graphDragSaved&&graphSim){
                for(const s of graphDragSaved){
                    const nd=graphSim.byId[s.id]
                    if(!nd)continue
                    nd.x=s.x;nd.y=s.y;nd.fx=s.fx;nd.fy=s.fy;nd.vx=s.vx;nd.vy=s.vy
                }
                graphDragSaved=null
                graphRun(0.25)
            }
            snapshot();dragging=null
            layout()
        }
    }
    function commit(action,args){
        snapshot()
        if(action==="move"||action==="batch"){skipNextSettle=true;previous={}}
        // 关系图中拖动节点：记住手工位置并固定该节点，其它节点带惯性重新收敛。
        if(win.graph&&graphSim){
            const pins=[]
            if(action==="move"&&args&&args.id)pins.push({id:args.id,x:args.x,y:args.y})
            else if(action==="batch"&&args&&Array.isArray(args.list))for(const it of args.list)pins.push({id:it.id,x:it.x,y:it.y})
            if(pins.length){
                for(const p of pins){
                    graphPins[p.id]=true
                    const nd=graphSim.byId[p.id]
                    if(nd){nd.x=p.x;nd.y=p.y;nd.fx=p.x;nd.fy=p.y;nd.vx=0;nd.vy=0}
                    if(graphCache&&graphCache.pos)graphCache.pos[p.id]={x:p.x,y:p.y}
                }
                graphReleaseFixedOverlaps(pins[pins.length-1].id)
                graphDragSaved=null
                graphRun(0.26)
            }
        }else if(win.graph&&graphCache&&graphCache.pos){
            if(action==="move"&&args&&args.id){graphCache.pos[args.id]={x:args.x,y:args.y};graphPins[args.id]=true}
            else if(action==="batch"&&args&&Array.isArray(args.list)){
                for(const it of args.list){graphCache.pos[it.id]={x:it.x,y:it.y};graphPins[it.id]=true}
            }
        }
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
    Timer{id:graphTimer;interval:16;repeat:true;running:false;onTriggered:desk.graphTick()}
    Timer{id:mergeTimer;interval:16;repeat:true;onTriggered:{
        if(desk.mergeTrace&&Date.now()-desk.mergeTrace.start>=(desk.mergeTrace.duration||720)){desk.mergeTrace=null;stop()}
        requestFxPaint()
    }}
    Timer{id:linesPaintTimer;interval:16;onTriggered:lines.requestPaint()}
    Timer{id:fxPaintTimer;interval:16;onTriggered:mergeFxCanvas.requestPaint()}
    function requestLinesPaint(){if(!linesPaintTimer.running)linesPaintTimer.start()}
    function requestFxPaint(){if(!fxPaintTimer.running)fxPaintTimer.start()}
    onWidthChanged:{
        if(win.graph&&graphSim){
            if(graphFocusState.centerId){graphFocusFitPending=true;focusFitTimer.restart()}
            else lines.requestPaint()
        }else Qt.callLater(layout)
    }
    onKnowledgeChanged:Qt.callLater(layout)
    onVisibleChanged:Qt.callLater(layout)
    Connections {
        target:win
        function onAdvancedChanged(){desk.reset()}
        function onScatterChanged(){desk.reset()}
        function onGraphChanged(){desk.reset()}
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
        onWidthChanged:if(win.graph&&desk.graphFocusState.centerId){desk.graphFocusFitPending=true;focusFitTimer.restart()}
        onHeightChanged:if(win.graph&&desk.graphFocusState.centerId){desk.graphFocusFitPending=true;focusFitTimer.restart()}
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
                    if(win.graph){
                        // 关系图：聚焦模式下仅渲染选中子集内的连线，避免大量无效绘制卡顿。
                        const sel=desk.graphSpotlightCenterId||desk.selected
                        const focusDist=desk.graphFocusState.centerId?desk.graphFocusState.distById:null
                        for(const e of desk.graphEdges){
                            const ai=e.from!==undefined?e.from:e.a,bi=e.to!==undefined?e.to:e.b
                            const a=list[ai],b=list[bi]
                            if(!a||!b)continue
                            const aIn=!focusDist||focusDist[a.part.id]!==undefined
                            const bIn=!focusDist||focusDist[b.part.id]!==undefined
                            if(focusDist&&(!aIn||!bIn))continue
                            const ax=a.x+13,ay=a.y+a.height/2,bx=b.x+13,by=b.y+b.height/2
                            const touchSel=!!sel&&(a.members.some(p=>p.id===sel)||b.members.some(p=>p.id===sel))
                            const dx=bx-ax,dy=by-ay,len=Math.hypot(dx,dy)||1
                            const bend=(e.a<e.b?1:-1)*Math.min(14,len*0.06)
                            const cx=(ax+bx)/2-dy/len*bend,cy=(ay+by)/2+dx/len*bend
                            if(touchSel){
                                c.globalAlpha=0.92
                                c.strokeStyle="#3b82f6"
                                c.lineWidth=1.8
                            }else if(focusDist){
                                c.globalAlpha=0.65
                                c.strokeStyle=win.dark?"#60a5fa":"#64748b"
                                c.lineWidth=1.25
                            }else{
                                c.globalAlpha=0.45
                                c.strokeStyle=win.dark?"#5e6773":"#9aa39c"
                                c.lineWidth=1.0
                            }
                            c.beginPath();c.moveTo(ax,ay);c.quadraticCurveTo(cx,cy,bx,by);c.stroke()
                            if(e.kind==="hierarchy"||e.kind==="derive"){
                                const tx=bx-cx,ty=by-cy,tl=Math.hypot(tx,ty)||1,ux=tx/tl,uy=ty/tl
                                const px=bx-ux*11,py=by-uy*11
                                c.fillStyle=touchSel?"#3b82f6":(win.dark?"#8f98a3":"#9aa197")
                                c.beginPath();c.moveTo(px+ux*5,py+uy*5);c.lineTo(px-uy*3.4,py+ux*3.4);c.lineTo(px+uy*3.4,py-ux*3.4);c.closePath();c.fill()
                            }
                        }
                        c.globalAlpha=1
                    }
                    else if(desk.knowledge&&!desk.dragging)for(let r of desk.routes){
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
        id:modeSwitch;visible:win.advanced;spacing:4;x:16;y:15;z:7
        Repeater{
            model:testing?["知识梳理","散点整理"]:["知识梳理","关系图","长条重排"]
            Tool{
                objectName:current?"activeCanvas":(index===2?"toStripView":"switchCanvas")
                readonly property bool current:index<2&&(index===1?(win.scatter||win.graph):(!win.scatter&&!win.graph))
                text:modelData;hint:index===2?"切换到一维长条重排视图":"切换到"+text;size:12;height:28;inset:10
                tint:current?"white":win.graphite;Accessible.checked:current
                fill:current?(win.dark?"#335c94":"#355f56"):win.card
                onClicked:if(index===2)win.setBoardView("strip");else if(!current)win.switchCanvas(index?(testing?"scatter":"graph"):"knowledge")
            }
        }
    }
    Column {
        visible:desk.knowledge;spacing:0;x:15;y:desk.width<590?102:desk.shelf?56:14;z:6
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
                    Tool{
                        objectName:"stagedOnlyLinked"
                        width:shelfList.width;height:26;size:11;aligned:true
                        symbol:"t-link"
                        text:desk.onlyLinkedStaged?"✓ 仅看当前双链相关":"仅看当前双链相关"
                        tint:desk.onlyLinkedStaged?"white":win.ink
                        fill:desk.onlyLinkedStaged?win.accent:win.soft
                        hint:"勾选后只显示与当前打开/选中碎片存在双链且尚未放上画布的卡片"
                        onClicked:desk.onlyLinkedStaged=!desk.onlyLinkedStaged
                    }
                    Text{visible:!desk.staged.length;text:"暂无待选卡片";font.pixelSize:12;color:win.muted;anchors.horizontalCenter:parent.horizontalCenter;topPadding:12;bottomPadding:8}
                    Repeater {model:desk.staged
                        Tool{id:stagedCard;objectName:"stage-"+modelData.id;Accessible.name:text;text:modelData.placementTitle;aligned:true;width:shelfList.width;implicitHeight:51;symbol:"plus"
                            property var area:win.dataSet.frames.find(f=>f.memberIds.includes(modelData.id))
                            readonly property color zoneColor:area?(desk.colors[area.color]||desk.colors.blue):"transparent"
                            fill:area?Qt.rgba(zoneColor.r,zoneColor.g,zoneColor.b,win.dark?.22:.25):"transparent"
                            hint:text+"  "+(area?.title||"")+"\n"+(modelData.body||"").slice(0,130)
                            topPadding:0;bottomPadding:17
                            Rectangle{visible:!!area;anchors.fill:parent;radius:7;color:"transparent";border.width:1.5;border.color:Qt.rgba(zoneColor.r,zoneColor.g,zoneColor.b,.72)}
                            Rectangle{visible:!!area;x:0;y:0;width:4;height:parent.height;color:zoneColor}
                            Row{
                                x:35;y:27;spacing:4;width:Math.max(80,stagedCard.width-43)
                                Rectangle{
                                    visible:!!stagedCard.area;height:16;radius:4
                                    color:Qt.rgba(stagedCard.zoneColor.r,stagedCard.zoneColor.g,stagedCard.zoneColor.b,win.dark?.3:.32)
                                    width:Math.min(64,areaPill.implicitWidth+12)
                                    Text{id:areaPill;anchors.centerIn:parent;text:stagedCard.area?.title||"";font.pixelSize:10;color:win.ink;textFormat:Text.PlainText}
                                }
                                Text{
                                    width:Math.max(80,stagedCard.width-43)-(stagedCard.area?Math.min(64,areaPill.implicitWidth+12)+4:0)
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
            Item{
                id:depthBtnWrap
                visible:win.graph
                width:38;height:32
                HoverHandler{
                    id:depthBtnHover
                    onHoveredChanged:{
                        if(hovered){depthCloseTimer.stop();depthSliderPopup.open()}
                        else depthCloseTimer.restart()
                    }
                }
                Tool{
                    id:depthBtn;objectName:"graphDepthBtn"
                    anchors.fill:parent;inset:6;text:"";microMotion:true
                    symbol:"t-depth";hint:"关系图深度："+desk.graphDepth+" 跳（悬停拖动滑块）"
                    tint:"#e3eaeb";fill:depthSliderPopup.visible?"#455359":"transparent"
                    onClicked:depthSliderPopup.visible?depthSliderPopup.close():depthSliderPopup.open()
                }
                Rectangle{
                    anchors.right:parent.right;anchors.bottom:parent.bottom
                    anchors.rightMargin:2;anchors.bottomMargin:2
                    width:14;height:14;radius:7;color:win.accent
                    Text{anchors.centerIn:parent;text:String(desk.graphDepth);font.pixelSize:9;font.bold:true;color:"white";textFormat:Text.PlainText}
                }
                Timer{
                    id:depthCloseTimer;interval:180
                    onTriggered:if(!depthBtnHover.hovered&&!depthPopHover.hovered)depthSliderPopup.close()
                }
                Popup{
                    id:depthSliderPopup
                    parent:win.contentItem
                    objectName:"graphDepthPopup"
                    width:196;padding:10;modal:false;focus:false
                    closePolicy:Popup.CloseOnEscape|Popup.CloseOnPressOutsideParent
                    onAboutToShow:{
                        const pt=depthBtnWrap.mapToItem(win.contentItem,depthBtnWrap.width/2-width/2,0)
                        x=Math.max(8,Math.min(win.width-width-8,pt.x))
                        y=Math.max(8,pt.y-height-8)
                    }
                    background:Rectangle{
                        radius:10;color:win.surface;border.width:1;border.color:win.writerLine
                        Shade{blur:20;rise:6;strength:win.dark?.30:.12}
                    }
                    contentItem:Column{
                        spacing:6
                        HoverHandler{
                            id:depthPopHover
                            onHoveredChanged:{
                                if(hovered)depthCloseTimer.stop()
                                else if(!depthBtnHover.hovered)depthCloseTimer.restart()
                            }
                        }
                        Text{
                            text:"展示深度："+desk.graphDepth+" 跳"
                            font.pixelSize:12;font.bold:true;color:win.ink;textFormat:Text.PlainText
                        }
                        Slider{
                            id:depthSlider
                            objectName:"graphDepthSlider"
                            width:parent.width
                            from:1;to:5;stepSize:1;snapMode:Slider.SnapAlways
                            value:desk.graphDepth
                            onMoved:desk.graphDepth=Math.round(value)
                            onValueChanged:{const v=Math.round(value);if(v!==desk.graphDepth)desk.graphDepth=v}
                        }
                        Row{
                            width:parent.width
                            Repeater{model:[1,2,3,4,5]
                                Item{
                                    width:parent.width/5;height:18
                                    Text{
                                        anchors.centerIn:parent
                                        text:String(modelData)
                                        font.pixelSize:10
                                        font.bold:desk.graphDepth===modelData
                                        color:desk.graphDepth===modelData?win.accent:win.muted
                                    }
                                    MouseArea{
                                        anchors.fill:parent;cursorShape:Qt.PointingHandCursor
                                        onClicked:desk.graphDepth=modelData
                                    }
                                }
                            }
                        }
                    }
                }
            }
            Tool{width:32;height:32;inset:6;text:"";microMotion:true;objectName:"relationEdit";visible:testing&&win.advanced&&!win.scatter&&desk.width>515;symbol:"t-link";hint:"编辑关联";tint:"#e3eaeb";fill:hovered?"#455359":"transparent";enabled:!!desk.selected;onClicked:relations.begin(win.dataSet.items.find(p=>p.id===desk.selected))}
            Tool{width:32;height:32;inset:6;text:"";microMotion:true;objectName:"cluster";visible:desk.knowledge;symbol:"t-cluster";hint:"理顺当前簇";tint:"#e3eaeb";fill:hovered?"#455359":"transparent";enabled:!!desk.activePart;onClicked:desk.autoPlace(true)}
            Tool{width:32;height:32;inset:6;text:"";microMotion:true;objectName:"autoLayout";visible:win.advanced;symbol:"t-layout";hint:win.graph?"重新布局":win.scatter?"自动排列":"全局理序";tint:"#e3eaeb";fill:hovered?"#455359":"transparent";enabled:desk.groups.length>0;onClicked:desk.autoPlace()}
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
                const focusDist=(win.graph&&desk.graphFocusState.centerId)?desk.graphFocusState.distById:null
                for(let t of desk.tiles()){
                    if(focusDist&&focusDist[t.part.id]===undefined)continue
                    c.fillStyle=desk.colors[t.part.color]||desk.colors.blue
                    c.fillRect(t.homeX*k,t.homeY*k,Math.max(2,t.width*k),Math.max(2,t.height*k))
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
