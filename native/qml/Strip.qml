import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import "SearchRank.js" as SearchRank

// 一维「长条重排」主视图：恒定字号纵向卡片列表 + 抽出换位 + 暂存栏 + 可折叠分段条。
// 顺序、分段与暂存状态按文档保存在 views 设置（"strip-<docId>"），不改写文档 Markdown。
Rectangle {
    id:strip
    objectName:"stripView"
    color:win.canvas;clip:true;focus:true

    property bool dense: prefs.stripCompact
    property string query:""
    property string selected:""
    property bool trayOpen:false
    property var orderState:[]     // [{t:"card",id,seg:""} | {t:"seg",id,title,collapsed,zone:"note"|"concept"}]
    property var zoneCollapsed:({concept:false,note:false})
    property var holdState:[]      // 暂存栏中的卡片 id
    property var viewModel:[]      // 当前可见行 [{kind:"card"|"seg",id,key,...}]
    property bool loaded:false
    property string docId:""
    property string editingSeg:""
    property string pendingSegId:""
    property string sortMode:"manual"
    property bool aiSorting:false
    property var preAiOrderState:null
    readonly property bool pointerInteractive: visible && !win.canvasOverlayBlocking && !win.assistantDragging
    onPointerInteractiveChanged:{
        if(!pointerInteractive&&dragging){
            autoScroll.stop()
            dragging=false;dragSource="";dragKind="";dragId="";dragKey="";dragTitle=""
            dropSlot=-1;dropTarget=-1;dropTray=false;dropSegId="";dropOnSegId=""
            dropLine.visible=false
        }
    }
    property string aiSortRationale:""
    property int aiSortPendingCount:0
    function triggerAiSmartSort(forceRefresh){
        if(testing)return
        if(!ai.isFeatureEnabled("smart_sort")){
            win.notify("已执行本地双链聚类排序；如需 AI 语义重排，请切至 Metis（Lv.2）或在 AI 授权窗口开启")
            return
        }
        if(!ai.configured){
            win.notify("已执行本地双链聚类排序；配置 DeepSeek API Key 后可启用 AI 语义重排")
            return
        }
        if(!prefs.aiSmartSortEnabled){
            win.notify("已在「AI 与接口」关闭 AI 智能排序开关，当前仅使用本地聚类")
            return
        }
        const curDoc=docId
        const allFrags=store.allFragments()||[]
        const hashBySid=Object.create(null)
        for(let i=0;i<allFrags.length;i++){
            const f=allFrags[i]
            if(f&&f.sid)hashBySid[f.sid]=f.contentHash||""
        }
        // Build complete lookup of titles & aliases within current doc to extract [[wikilinks]].
        const idByKey=Object.create(null)
        for(let i=0;i<orderState.length;i++){
            const e=orderState[i]
            if(e.t==="seg")continue
            const p=partOf(e.id)
            if(!p)continue
            const addK=raw=>{
                const k=String(raw||"").trim().toLowerCase()
                if(k)idByKey[k]=e.id
            }
            addK(partTitle(p))
            const bare=partTitle(p).replace(/\s*[（(][^()（）]{1,48}[）)]\s*$/,"").trim()
            addK(bare)
            for(const al of (p.aliases||[]))addK(al)
        }
        const sections=[]
        let curKey="__root__",curCards=[]
        const pushSec=()=>{
            if(curCards.length>=3)sections.push({key:curKey,cards:curCards.slice()})
            curCards=[]
        }
        for(let i=0;i<orderState.length;i++){
            const e=orderState[i]
            if(e.t==="seg"){pushSec();curKey=e.id||("seg"+i)}
            else curCards.push(e)
        }
        pushSec()
        if(!sections.length)return
        preAiOrderState=orderState.slice()
        aiSorting=true
        aiSortPendingCount=0
        stripAiSweep.pulse()
        const links=win.dataSet.links||[]
        const wikilinkRe=/\[\[([^\]|#\n]+)(?:[|#][^\]\n]*)?\]\]/g
        const buildEdgeHints=(sids,cardList)=>{
            const seen=Object.create(null),out=[]
            const addEdge=(a,b,k)=>{
                if(!a||!b||a===b)return
                const key=a<b?(a+"|"+b):(b+"|"+a)
                if(seen[key])return
                seen[key]=true;out.push([a,b,k])
            }
            for(const l of links){
                if(sids[l.a]&&sids[l.b])addEdge(sids[l.a],sids[l.b],l.kind||"link")
            }
            for(const ce of cardList){
                const p=partOf(ce.id)
                if(!p||!p.body)continue
                wikilinkRe.lastIndex=0
                let m
                while((m=wikilinkRe.exec(String(p.body)))){
                    const targetId=idByKey[String(m[1]||"").trim().toLowerCase()]
                    if(targetId&&targetId!==ce.id)addEdge(ce.id,targetId,"wikilink")
                }
            }
            return out
        }
        for(const sec of sections){
            const sids=Object.create(null)
            for(const ce of sec.cards){
                const p=partOf(ce.id)
                if(p&&p.sid)sids[p.sid]=ce.id
            }
            const edgeHints=buildEdgeHints(sids,sec.cards)
            // Global single-call semantic + PDF-outline sort up to 120 cards per section.
            const maxBatch=120
            for(let off=0;off<sec.cards.length;off+=maxBatch){
                const sub=sec.cards.slice(off,off+maxBatch)
                if(sub.length<2)continue
                const subIds=Object.create(null)
                const cardPayload=[]
                for(const ce of sub){
                    const p=partOf(ce.id)
                    if(!p)continue
                    subIds[ce.id]=true
                    cardPayload.push({
                        id:ce.id,
                        title:partTitle(p),
                        kind:p.kind||"text",
                        snippet:previewTextOf(p).slice(0,160),
                        pdfPage:(p.source&&p.source.page)?Number(p.source.page):0,
                        contentHash:hashBySid[p.sid]||String((p.title||"").length+":"+(p.body||"").length)
                    })
                }
                const subEdges=edgeHints.filter(ed=>subIds[ed[0]]&&subIds[ed[1]])
                aiSortPendingCount++
                ai.smartSortSection(curDoc,sec.key,cardPayload,subEdges,!!forceRefresh)
            }
        }
        if(aiSortPendingCount===0)aiSorting=false
    }
    Connections{
        target:ai
        function onSmartSortReady(dId,secKey,orderedIds,rationale,fromCache){
            const ids=win.toArray(orderedIds)
            if(dId!==strip.docId||strip.sortMode!=="smart"||!ids.length){
                strip.aiSortPendingCount=Math.max(0,strip.aiSortPendingCount-1)
                if(strip.aiSortPendingCount===0)strip.aiSorting=false
                return
            }
            const rank=Object.create(null)
            for(let i=0;i<ids.length;i++)rank[String(ids[i])]=i
            const next=strip.orderState.slice()
            let curKey="__root__",startIdx=-1
            const applyRange=(s,e)=>{
                if(curKey!==secKey||s<0||e<=s)return
                // Only reorder the contiguous subset belonging to this batch so multi-batch sections never fight each other.
                const subsetIdxs=[]
                for(let i=s;i<e;i++)if(rank[next[i].id]!==undefined)subsetIdxs.push(i)
                if(subsetIdxs.length<2)return
                const items=subsetIdxs.map(idx=>next[idx]).sort((a,b)=>rank[a.id]-rank[b.id])
                for(let k=0;k<subsetIdxs.length;k++)next[subsetIdxs[k]]=items[k]
            }
            for(let i=0;i<next.length;i++){
                if(next[i].t==="seg"){
                    if(startIdx>=0)applyRange(startIdx,i)
                    curKey=next[i].id||("seg"+i);startIdx=-1
                }else if(startIdx<0)startIdx=i
            }
            if(startIdx>=0)applyRange(startIdx,next.length)
            strip.orderState=next
            strip.aiSortPendingCount=Math.max(0,strip.aiSortPendingCount-1)
            if(strip.aiSortPendingCount===0)strip.aiSorting=false
            strip.aiSortRationale=rationale||""
            strip.commit()
            stripAiSweep.pulse()
            win.notify("✦ AI 语义排序完成"+(fromCache?"（缓存）":"")+(rationale?(" · "+rationale):""))
        }
        function onAiFailed(msg){
            if(strip.aiSorting){strip.aiSortPendingCount=0;strip.aiSorting=false}
        }
    }
    readonly property var sortOptions:[
        {key:"manual",label:"手动顺序"},
        {key:"smart",label:"智能排序"},
        {key:"created_desc",label:"加入时间（新→旧）"},
        {key:"created_asc",label:"加入时间（旧→新）"},
        {key:"updated_desc",label:"最近修改"},
        {key:"lines_desc",label:"文件行数（多→少）"},
        {key:"lines_asc",label:"文件行数（少→多）"},
        {key:"title_asc",label:"标题（A→Z）"}
    ]
    // 拖拽状态
    property bool dragging:false
    property string dragSource:""  // "list" | "tray"
    property string dragKind:""    // "card" | "seg"
    property string dragId:""
    property string dragKey:""
    property string dragTitle:""
    property int dropSlot:-1
    property int dropTarget:-1
    property real dropY:0
    property bool dropTray:false
    property string dropSegId:""
    property string dropOnSegId:""
    property real pointerX:0
    property real pointerY:0
    // 卡片 id -> part 字典（避免每个委托绑定里 O(n) 扫描文档条目，长文档下数据变化时不再 O(n²)）。
    property var partsById:({})

    readonly property bool searchActive: query.trim().length>0
    readonly property bool dropLineShown: dropLine.visible
    readonly property bool dropZoneShown: trayDropZone.visible

    function refreshParts(){
        const map={},items=win.dataSet.items||[]
        for(let i=0;i<items.length;i++)map[items[i].id]=items[i]
        partsById=map
    }
    function partOf(id){return partsById[id]||null}
    // 含公式/双链/Markdown 强调等富文本时才走 Content 渲染，普通纯文本走轻量 Text。
    function hasRich(s){return /\$|\[\[|`|\*\*|__|!\[/.test(String(s||""))}
    function filteredIds(){
        const s={};const list=win.filtered||[]
        for(const p of list)s[p.id]=true
        return s
    }
    function partTitle(p){return p?win.displayTitle(p.placementTitle||p.title||"",p.aliases):""}
    function zoneOfPart(id){
        const p=partOf(id)
        return (p&&(p.kind==="concept"||p.kind==="compare"))?"concept":"note"
    }
    function toggleZone(zoneKey){
        const next=Object.assign({},zoneCollapsed)
        next[zoneKey]=!next[zoneKey]
        zoneCollapsed=next
        commit()
    }
    function matches(p,q){
        if(!p)return false
        return SearchRank.classify(p,q).tier>0
    }
    function segTailIndex(segId,list){
        const arr=list||orderState
        const si=arr.findIndex(e=>e.t==="seg"&&e.id===segId)
        if(si<0)return arr.length
        let end=si+1
        for(let i=si+1;i<arr.length;i++)if(arr[i].t==="card"&&arr[i].seg===segId)end=i+1
        return end
    }
    function sectionCount(i){
        const seg=orderState[i]
        if(!seg||seg.t!=="seg")return 0
        let n=0
        for(const e of orderState)if(e.t==="card"&&e.seg===seg.id&&!holdState.includes(e.id))n++
        return n
    }
    function entrySig(m){
        if(m.kind==="tier")return "T\u001f"+m.tier+"\u001f"+m.label
        if(m.kind==="zone")return "Z\u001f"+m.zone+"\u001f"+(m.collapsed?1:0)+"\u001f"+m.count
        return m.kind==="seg"
            ?("S\u001f"+m.key+"\u001f"+m.title+"\u001f"+(m.collapsed?1:0)+"\u001f"+m.count+"\u001f"+(m.zone||""))
            :("C\u001f"+m.key+"\u001f"+m.id+"\u001f"+(m.seg||"")+"\u001f"+(m.matchTier||0)+"\u001f"+(m.snippetHtml||""))
    }
    function rebuild(){
        const q=query.trim().toLowerCase(),out=[]
        if(q){
            const hits=[]
            for(const e of orderState){
                if(e.t!=="card"||holdState.includes(e.id))continue
                const p=partOf(e.id)
                if(!p)continue
                const fullTags=(p.tags||[]).concat(win.sheetTagsOf(p))
                const cls=SearchRank.classify({title:p.title,placementTitle:p.placementTitle,aliases:p.aliases,body:p.body,tags:fullTags},q)
                if(cls.tier>0)hits.push({id:e.id,seg:e.seg||"",tier:cls.tier,score:cls.score,snippetHtml:cls.snippetHtml})
            }
            hits.sort((a,b)=>a.tier-b.tier||b.score-a.score)
            let prevTier=0
            for(const h of hits){
                if(h.tier!==prevTier){
                    prevTier=h.tier
                    const meta=SearchRank.tierMeta(h.tier)
                    out.push({kind:"tier",id:"tier:"+h.tier,key:"tier:"+h.tier,tier:h.tier,label:meta.label,color:meta.color,ord:-1})
                }
                out.push({kind:"card",id:h.id,key:"card:"+h.id,seg:h.seg,matchTier:h.tier,snippetHtml:h.snippetHtml,ord:-1})
            }
        }else{
            const fids=filteredIds()
            const collapsedMap={}
            for(const e of orderState)if(e.t==="seg")collapsedMap[e.id]=!!e.collapsed
            const emitZone=(zoneKey,zoneLabel)=>{
                const zItems=[]
                let zCount=0
                for(let i=0;i<orderState.length;i++){
                    const e=orderState[i]
                    if(e.t==="seg"){
                        const ez=e.zone||"note"
                        if(ez!==zoneKey)continue
                        zItems.push({kind:"seg",id:e.id,key:"seg:"+i,title:e.title,collapsed:!!e.collapsed,count:sectionCount(i),zone:ez,ord:i})
                        continue
                    }
                    if(zoneOfPart(e.id)!==zoneKey)continue
                    if(holdState.includes(e.id)||!fids[e.id])continue
                    zCount++
                    const sg=e.seg||""
                    if(sg&&collapsedMap[sg])continue
                    zItems.push({kind:"card",id:e.id,key:"card:"+e.id,seg:sg,zone:zoneKey,ord:i})
                }
                if(zCount===0&&!zItems.some(x=>x.kind==="seg"))return
                const col=!!(zoneCollapsed&&zoneCollapsed[zoneKey])
                out.push({kind:"zone",id:"zone:"+zoneKey,key:"zone:"+zoneKey,zone:zoneKey,title:zoneLabel,collapsed:col,count:zCount,ord:-1})
                if(!col)for(const item of zItems)out.push(item)
            }
            emitZone("concept","概念")
            emitZone("note","笔记")
        }
        const nextSig=out.map(entrySig).join("\u001e")
        const prevSig=viewModel.map(entrySig).join("\u001e")
        if(nextSig!==prevSig)viewModel=out
    }
    function save(){
        if(testing||!docId)return
        store.setVaultState("strip-"+docId,JSON.stringify({v:2,order:orderState,hold:holdState,sort:sortMode,zones:zoneCollapsed}))
        win.stripRevision++
    }
    function flushOrder(){
        if(testing||!loaded||!docId)return
        save()
    }
    function commit(){save();rebuild()}

    function load(){
        if(!win.ready||testing)return
        refreshParts()
        docId=win.dataSet.id;loaded=false;editingSeg="";pendingSegId=""
        const raw=testing?"":store.vaultState("strip-"+docId,"")
        let saved=null
        try{saved=raw?JSON.parse(raw):null}catch(e){saved=null}
        const items=win.dataSet.items||[]
        const idSet={};for(const p of items)idSet[p.id]=true
        const hasV2=!!(saved&&Number(saved.v)>=2)
        const segIds={}
        if(saved&&Array.isArray(saved.order)){
            for(const e of saved.order)if(e&&e.t==="seg"&&e.id)segIds[String(e.id)]=true
        }
        const order=[],seen={}
        if(saved&&Array.isArray(saved.order)){
            for(const e of saved.order){
                if(!e||!e.t)continue
                if(e.t==="card"&&idSet[e.id]&&!seen[e.id]){
                    seen[e.id]=true
                    const sg=(hasV2&&e.seg&&segIds[String(e.seg)])?String(e.seg):""
                    order.push({t:"card",id:e.id,seg:sg})
                }
                else if(e.t==="seg"&&e.id)order.push({t:"seg",id:String(e.id),title:String(e.title||"未命名分段"),collapsed:!!e.collapsed,zone:e.zone==="concept"?"concept":"note"})
            }
        }
        // 初始排序继承文档内已有卡片顺序；未入列的新卡片（含连续摘录新增卡）按序追加（默认不属于任何分段）。
        for(const p of items)if(!seen[p.id]){seen[p.id]=true;order.push({t:"card",id:p.id,seg:""})}
        const hold=(saved&&Array.isArray(saved.hold)?saved.hold:[]).filter(id=>idSet[id]&&!seen[id])
        const zc=(saved&&saved.zones&&typeof saved.zones==="object")?{concept:!!saved.zones.concept,note:!!saved.zones.note}:{concept:false,note:false}
        orderState=order;holdState=hold;trayOpen=hold.length>0;zoneCollapsed=zc
        const savedSort=saved&&typeof saved.sort==="string"?saved.sort:"manual"
        sortMode=sortOptions.some(o=>o.key===savedSort)?savedSort:"manual"
        loaded=true
        if(selected&&!idSet[selected])selected=""
        viewModel=[];rebuild()
    }
    function sync(){
        if(!win.ready||testing)return
        const cur=win.dataSet.id
        if(!loaded||cur!==docId){load();return}
        refreshParts()
        const items=win.dataSet.items||[]
        const idSet={};for(const p of items)idSet[p.id]=true
        const segIds={};for(const e of orderState)if(e.t==="seg")segIds[e.id]=true
        let changed=false
        const next=[]
        for(const e of orderState){
            if(e.t==="seg"){next.push(e);continue}
            if(idSet[e.id]){
                const sg=e.seg&&segIds[e.seg]?e.seg:""
                if(sg!==(e.seg||"")){next.push({t:"card",id:e.id,seg:sg});changed=true}
                else next.push(e)
            }else changed=true
        }
        const placed={};for(const e of next)if(e.t==="card")placed[e.id]=true
        for(const p of items){
            if(placed[p.id])continue
            placed[p.id]=true;changed=true
            let ins=next.length,sg=""
            if(pendingSegId){
                const si=next.findIndex(e=>e.t==="seg"&&e.id===pendingSegId)
                if(si>=0){ins=segTailIndex(pendingSegId,next);sg=pendingSegId;pendingSegId=""}
            }
            next.splice(ins,0,{t:"card",id:p.id,seg:sg})
        }
        if(pendingSegId&&!next.some(e=>e.t==="seg"&&e.id===pendingSegId))pendingSegId=""
        const hold=holdState.filter(id=>idSet[id]&&!placed[id])
        if(hold.length!==holdState.length)changed=true
        if(changed){
            orderState=next;holdState=hold
            if(!hold.length)trayOpen=false
            save()
        }
        if(changed||searchActive||(!viewModel.length&&next.length))rebuild()
        if(selected&&!idSet[selected])selected=""
    }

    // ——— 选中 / 打开编辑 ———
    function selectCard(id){
        if(!id)return
        selected=id
        openCard(id)
    }
    function openCard(id){
        const p=partOf(id)
        if(!p)return
        if(editor.visible&&editor.pageOpen&&editor.pid===id){
            if(win.stripDrawerOpen&&!win.stripDrawerPinned)win.stripDrawerOpen=false
            return
        }
        win.edit(p)
        if(win.stripDrawerOpen&&!win.stripDrawerPinned)win.stripDrawerOpen=false
    }
    function setQuery(text){
        query=String(text||"")
        rebuild()
        if(searchActive&&viewModel.length){
            selected=viewModel[0].id
            const key=viewModel[0].key
            Qt.callLater(()=>scrollToKey(key))
        }
    }
    function scrollToKey(key){
        const i=viewModel.findIndex(m=>m.key===key)
        if(i<0)return
        const it=rowRep.itemAt(i)
        if(!it)return
        const maxY=Math.max(0,flick.contentHeight-flick.height)
        scrollAnim.to=Math.max(0,Math.min(it.y-70,maxY))
        if(win.reduced)flick.contentY=scrollAnim.to
        else scrollAnim.restart()
    }
    function ensureSelected(){
        if(!selected)return
        const i=viewModel.findIndex(m=>m.kind==="card"&&m.id===selected)
        if(i>=0){const it=rowRep.itemAt(i);if(it&&(it.y<flick.contentY+10||it.y+it.height>flick.contentY+flick.height-20))scrollToKey("card:"+selected)}
    }

    // ——— 分段条 ———
    function newSegId(){return "seg-"+Date.now().toString(36)+"-"+Math.floor(Math.random()*46656).toString(36)}
    function insertSegment(){
        let at=orderState.length,zone="note"
        if(selected){
            const i=orderState.findIndex(e=>e.t==="card"&&e.id===selected)
            if(i>=0){
                zone=zoneOfPart(selected)
                at=orderState[i].seg?segTailIndex(orderState[i].seg,orderState):i+1
            }
        }
        const seg={t:"seg",id:newSegId(),title:"未命名分段",collapsed:false,zone:zone}
        const next=orderState.slice()
        next.splice(at,0,seg)
        orderState=next;editingSeg=seg.id
        commit()
        Qt.callLater(()=>scrollToKey("seg:"+at))
    }
    function insertSegmentAfter(orderIdx){
        const next=orderState.slice()
        let at=Math.max(0,Math.min(orderIdx+1,next.length))
        const ref=next[orderIdx]
        let zone="note"
        if(ref&&ref.t==="card"){
            zone=zoneOfPart(ref.id)
            if(ref.seg)at=segTailIndex(ref.seg,next)
        }else if(ref&&ref.t==="seg"){
            zone=ref.zone||"note"
            at=segTailIndex(ref.id,next)
        }
        const seg={t:"seg",id:newSegId(),title:"未命名分段",collapsed:false,zone:zone}
        next.splice(at,0,seg)
        orderState=next;editingSeg=seg.id
        commit()
    }
    function commitSegTitle(id,text){
        const t=String(text||"").trim()||"未命名分段"
        const next=orderState.map(e=>e.t==="seg"&&e.id===id?Object.assign({},e,{title:t}):e)
        orderState=next;editingSeg=""
        commit()
    }
    function toggleSeg(id){
        const next=orderState.map(e=>e.t==="seg"&&e.id===id?Object.assign({},e,{collapsed:!e.collapsed}):e)
        orderState=next;commit()
    }
    function removeSeg(id){
        orderState=orderState.filter(e=>!(e.t==="seg"&&e.id===id)).map(e=>e.t==="card"&&e.seg===id?Object.assign({},e,{seg:""}):e)
        if(editingSeg===id)editingSeg=""
        commit()
    }
    function ejectFromSeg(id){
        const i=orderState.findIndex(e=>e.t==="card"&&e.id===id)
        if(i<0||!orderState[i].seg)return
        const segId=orderState[i].seg
        const next=orderState.slice()
        const card=Object.assign({},next.splice(i,1)[0],{seg:""})
        const at=segTailIndex(segId,next)
        next.splice(at,0,card)
        orderState=next
        sortMode="manual"
        commit()
        selected=id
    }
    function allCollapsed(){
        const segs=orderState.filter(e=>e.t==="seg")
        return segs.length>0&&segs.every(e=>e.collapsed)
    }
    function toggleAll(){
        const collapse=!allCollapsed()
        orderState=orderState.map(e=>e.t==="seg"?Object.assign({},e,{collapsed:collapse}):e)
        commit()
    }
    function quickNewCardAfterSeg(orderIdx){
        const seg=orderState[orderIdx]
        if(!seg||seg.t!=="seg")return
        pendingSegId=seg.id
        if(seg.collapsed){
            orderState=orderState.map(e=>e.t==="seg"&&e.id===seg.id?Object.assign({},e,{collapsed:false}):e)
            commit()
        }
        win.edit(null)
    }
    // 一键整理（默认按正文行数从多到少排序：行数多的卡片在上方、行数少的在下方）。
    // 有分段条时只在每个分段内部排序，分段条本身与其他分段的位置不变；同分行数保持原有相对顺序。
    function lineCountOf(id){
        const p=partOf(id)
        return p?String(p.body||"").split("\n").filter(s=>s.trim()).length:0
    }
    // 智能排序：根据引用关系（显式连线 + 对比目标 + [[双链]] + 共同邻居）把相近卡片聚在一起。
    // 外部可通过 win.registerSmartSortProvider(fn) 挂载自定义 API 排序。
    function smartOrderSection(section){
        if(section.length<=1)return section
        const bySid={},byName={},idxById={},adj=[]
        for(let i=0;i<section.length;i++){
            idxById[section[i].id]=i
            adj.push({})
            const p=partOf(section[i].id)
            if(!p)continue
            if(p.sid&&bySid[p.sid]===undefined)bySid[p.sid]=i
            const names=[p.title,p.placementTitle].concat(Array.isArray(p.aliases)?p.aliases:[],Array.isArray(p.concepts)?p.concepts:[])
            for(const nm of names){
                const k=String(nm||"").trim().toLowerCase()
                if(k&&byName[k]===undefined)byName[k]=i
            }
        }
        const addEdge=(a,b,w)=>{
            if(a===undefined||b===undefined||a===b||a<0||b<0)return
            adj[a][b]=(adj[a][b]||0)+w
            adj[b][a]=(adj[b][a]||0)+w
        }
        for(const link of (win.dataSet.links||[]))addEdge(bySid[link.a],bySid[link.b],3)
        const wikiRe=/\[\[([^|#\]\n]+)(?:[|#][^\]\n]*)?\]\]/g
        for(let i=0;i<section.length;i++){
            const p=partOf(section[i].id)
            if(!p)continue
            const body=String(p.body||"")
            if(body.indexOf("[[")>=0){
                wikiRe.lastIndex=0
                let hit
                while((hit=wikiRe.exec(body)))addEdge(i,byName[hit[1].trim().toLowerCase()],2)
            }
            for(const sid of (Array.isArray(p.compareTargets)?p.compareTargets:[]))addEdge(i,bySid[sid],3)
        }
        // 共同邻居微加权：引用了同一概念的卡片自动靠拢。
        for(let i=0;i<section.length;i++){
            const nbs=Object.keys(adj[i]).map(Number)
            for(let x=0;x<nbs.length;x++){
                for(let y=x+1;y<nbs.length;y++)addEdge(nbs[x],nbs[y],0.5)
            }
        }
        if(typeof win.smartSortProvider==="function"){
            try{
                const res=win.smartSortProvider(section.map(e=>partOf(e.id)),adj,{docId:docId})
                if(Array.isArray(res)&&res.length){
                    const used={},out=[]
                    for(const id of res){
                        const idx=idxById[id]
                        if(idx!==undefined&&!used[idx]){used[idx]=true;out.push(section[idx])}
                    }
                    for(let i=0;i<section.length;i++)if(!used[i])out.push(section[i])
                    return out
                }
            }catch(e){}
        }
        const degree=i=>Object.keys(adj[i]).reduce((s,k)=>s+adj[i][k],0)
        const visited={},out=[],isolated=[]
        const indices=section.map((_,i)=>i).sort((a,b)=>degree(b)-degree(a)||a-b)
        for(const start of indices){
            if(visited[start])continue
            if(degree(start)<=0){visited[start]=true;isolated.push(section[start]);continue}
            let cur=start
            while(cur>=0&&!visited[cur]){
                visited[cur]=true
                out.push(section[cur])
                let best=-1,bestW=0
                const nbs=adj[cur]
                for(const k in nbs){
                    const nb=Number(k)
                    if(visited[nb])continue
                    if(nbs[k]>bestW||(nbs[k]===bestW&&degree(nb)>degree(best))){bestW=nbs[k];best=nb}
                }
                if(best<0){
                    // 回溯到当前簇中仍连接未访问节点的最强锚点。
                    let alt=-1,altW=0
                    for(const placed of out){
                        const pi=idxById[placed.id]
                        if(pi===undefined)continue
                        const pn=adj[pi]
                        for(const k in pn){
                            const nb=Number(k)
                            if(!visited[nb]&&pn[k]>altW){altW=pn[k];alt=nb}
                        }
                    }
                    cur=alt
                }else cur=best
            }
        }
        for(const e of isolated)out.push(e)
        return out
    }
    function applySort(mode){
        if(!sortOptions.some(o=>o.key===mode))mode="manual"
        sortMode=mode
        if(mode==="manual"){save();return}
        const ts=v=>Date.parse(v)||0
        const cmp=(a,b)=>{
            const pa=partOf(a.e.id)||{},pb=partOf(b.e.id)||{}
            if(mode==="created_desc")return ts(pb.createdAt)-ts(pa.createdAt)||a.i-b.i
            if(mode==="created_asc")return ts(pa.createdAt)-ts(pb.createdAt)||a.i-b.i
            if(mode==="updated_desc")return ts(pb.updatedAt||pb.createdAt)-ts(pa.updatedAt||pa.createdAt)||a.i-b.i
            if(mode==="lines_desc")return lineCountOf(b.e.id)-lineCountOf(a.e.id)||a.i-b.i
            if(mode==="lines_asc")return lineCountOf(a.e.id)-lineCountOf(b.e.id)||a.i-b.i
            if(mode==="title_asc")return partTitle(pa).localeCompare(partTitle(pb),"zh-Hans-CN")||a.i-b.i
            return a.i-b.i
        }
        if(mode==="smart"){
            const useAiGlobal=!testing&&ai.configured&&prefs.aiSmartSortEnabled&&ai.isFeatureEnabled("smart_sort")
            if(useAiGlobal){
                // Let AI arrange globally by PDF outline + pure semantic order without scrambling via local link clusters first.
                triggerAiSmartSort(false)
                return
            }
        }
        const result=[]
        let section=[],sectionSeg=null
        const flush=()=>{
            if(!section.length)return
            if(mode==="smart"){
                section=smartOrderSection(section)
            }else{
                section=section.map((e,i)=>({e:e,i:i}))
                    .sort(cmp)
                    .map(x=>x.e)
            }
            for(const e of section)result.push(e)
            section=[];sectionSeg=null
        }
        for(const e of orderState){
            if(e.t==="seg"){flush();result.push(e)}
            else{
                const sg=e.seg||""
                if(sectionSeg!==null&&sectionSeg!==sg)flush()
                sectionSeg=sg
                section.push(e)
            }
        }
        flush()
        orderState=result
        commit()
        if(mode==="smart")triggerAiSmartSort()
        else {aiSorting=false;preAiOrderState=null}
    }

    // ——— 键盘微调：Alt+↑/↓ 上下移动一位（自动沿用目标位置所属分段） ———
    function moveSelected(step){
        if(!selected)return
        const i=orderState.findIndex(e=>e.t==="card"&&e.id===selected)
        if(i<0)return
        let target=-1
        for(let j=i+step;j>=0&&j<orderState.length;j+=step)if(orderState[j].t==="card"){target=j;break}
        if(target<0)return
        const next=orderState.slice()
        const targetSeg=next[target].seg||""
        const entry=Object.assign({},next.splice(i,1)[0],{seg:targetSeg})
        next.splice(target,0,entry)
        orderState=next
        sortMode="manual"
        commit()
        Qt.callLater(()=>scrollToKey("card:"+selected))
    }
    function stepSelection(step){
        if(!selected){
            for(let i=0;i<viewModel.length;i++)if(viewModel[i].kind==="card"){chooseOnly(viewModel[i].id,true);return}
            return
        }
        const cur=viewModel.findIndex(m=>m.kind==="card"&&m.id===selected)
        if(cur<0){ensureSelected();return}
        let n=cur+step
        while(n>=0&&n<viewModel.length&&viewModel[n].kind!=="card")n+=step
        if(n<0||n>=viewModel.length)return
        chooseOnly(viewModel[n].id,true)
    }
    function chooseOnly(id,scroll){
        selected=id
        if(scroll)Qt.callLater(ensureSelected)
    }

    // ——— 拖拽：抽出换位 / 分段移动 / 暂存栏 ———
    function sceneToLocal(p){return strip.mapFromItem(win.contentItem,p.x,p.y)}
    function beginDrag(kind,id,key,title,trayStart,scenePos){
        const p=sceneToLocal(scenePos)
        pointerX=p.x;pointerY=p.y
        dragging=true;dragKind=kind;dragId=id;dragKey=String(key||"");dragTitle=title||""
        dragSource=kind==="seg"?"list":(trayStart?"tray":"list")
        dropSlot=-1;dropTarget=-1;dropTray=false;dropSegId="";dropOnSegId=""
        updateDrag(p)
        autoScroll.restart()
    }
    function moveDrag(scenePos){
        if(!dragging)return
        const p=sceneToLocal(scenePos)
        pointerX=p.x;pointerY=p.y
        updateDrag(p)
    }
    function updateDrag(p){
        if(!dragging)return
        const inTray=p.y>header.height&&p.x>strip.width-trayDropZone.width-16
        const inList=p.y>=flick.y-24&&p.y<=flick.y+flick.height+24
        const viewY=p.y-flick.y+flick.contentY-rows.y
        const refs=[]
        for(let i=0;i<viewModel.length;i++){
            const m=viewModel[i]
            if(m.kind==="tier"||m.kind==="zone")continue
            if(dragKind==="card"&&m.kind==="card"&&m.id===dragId)continue
            if(dragKind==="seg"&&((m.kind==="seg"&&m.key===dragKey)||(m.kind==="card"&&m.seg===dragId)))continue
            const it=rowRep.itemAt(i)
            if(!it)continue
            refs.push({idx:m.ord,kind:m.kind,id:m.id,seg:m.seg||"",y:it.y,h:it.height})
        }
        // 拖出到暂存栏（仅列表中的卡片可暂存；暂存栏里的卡片拖回列表）
        if(dragSource==="list"&&dragKind==="card"&&inTray){
            dropTray=true;dropSlot=-1;dropTarget=-1;dropSegId="";dropOnSegId=""
            dropLine.visible=false
            return
        }
        dropTray=false
        dropOnSegId=""
        if(!inList){
            dropSlot=-1;dropTarget=-1;dropSegId="";dropLine.visible=false
            return
        }
        // 拖卡片直接悬停在分段条中央：松开即加入该分段。
        if(dragKind==="card"){
            for(const r of refs){
                if(r.kind==="seg"&&viewY>=r.y+r.h*0.18&&viewY<=r.y+r.h*0.82){
                    dropOnSegId=r.id
                    dropSegId=r.id
                    dropSlot=0
                    dropTarget=segTailIndex(r.id,orderState)
                    dropLine.visible=false
                    return
                }
            }
        }
        let k=refs.length
        for(let i=0;i<refs.length;i++)if(viewY<refs[i].y+refs[i].h/2){k=i;break}
        let target
        if(!refs.length)target=orderState.length
        else if(k===0)target=refs[0].idx
        else if(k>=refs.length)target=refs[refs.length-1].idx+1
        else target=refs[k].idx
        let assignedSeg=""
        if(dragKind==="card"&&refs.length){
            const prevRef=k>0?refs[k-1]:null
            const nextRef=k<refs.length?refs[k]:null
            if(prevRef&&nextRef&&prevRef.kind==="card"&&prevRef.seg&&nextRef.kind==="card"&&nextRef.seg===prevRef.seg){
                assignedSeg=prevRef.seg
            }else if(prevRef&&(prevRef.kind==="seg"||(prevRef.kind==="card"&&prevRef.seg))&&p.x>rows.x+28){
                assignedSeg=prevRef.kind==="seg"?prevRef.id:prevRef.seg
            }
        }else if(dragKind==="seg"&&k>0&&k<refs.length){
            // 分段不能插入到另一个分段的成员中间，自动贴到该分段末尾。
            const nextRef=refs[k]
            if(nextRef.kind==="card"&&nextRef.seg){
                target=segTailIndex(nextRef.seg,orderState)
                while(k<refs.length&&refs[k].kind==="card"&&refs[k].seg===nextRef.seg)k++
            }
        }
        let ly
        if(!refs.length)ly=8
        else if(k===0)ly=Math.max(0,refs[0].y-5)
        else if(k>=refs.length)ly=refs[refs.length-1].y+refs[refs.length-1].h+3
        else ly=(refs[k-1].y+refs[k-1].h+refs[k].y)/2
        dropSlot=k;dropTarget=target;dropY=ly;dropSegId=assignedSeg
        const indent=assignedSeg?18:0
        dropLine.x=rows.x+indent
        dropLine.width=Math.max(40,rows.width-indent)
        dropLine.y=flick.y+rows.y+ly-flick.contentY
        dropLine.visible=dropLine.y>flick.y+2&&dropLine.y<flick.y+flick.height-2
    }
    function expandSeg(segId){
        if(!segId)return
        const si=orderState.findIndex(e=>e.t==="seg"&&e.id===segId)
        if(si>=0&&orderState[si].collapsed){
            const next=orderState.slice()
            next[si]=Object.assign({},next[si],{collapsed:false})
            orderState=next
        }
    }
    function endDrag(scenePos){
        if(!dragging)return
        const p=sceneToLocal(scenePos)
        pointerX=p.x;pointerY=p.y
        updateDrag(p)
        autoScroll.stop()
        const src=dragSource,kind=dragKind,id=dragId
        const wantTray=dropTray,slot=dropSlot,target=dropTarget
        const assignedSeg=dropSegId,onSeg=dropOnSegId
        dragging=false;dragSource="";dragKind="";dragId="";dragKey="";dragTitle=""
        dropSlot=-1;dropTarget=-1;dropTray=false;dropSegId="";dropOnSegId="";dropLine.visible=false
        if(src==="tray"){
            if(slot>=0&&target>=0){
                const next=orderState.slice()
                const ins=onSeg?segTailIndex(onSeg,next):Math.max(0,Math.min(target,next.length))
                next.splice(ins,0,{t:"card",id:id,seg:onSeg||assignedSeg||""})
                orderState=next
                holdState=holdState.filter(x=>x!==id)
                expandSeg(onSeg||assignedSeg)
                if(!holdState.length)trayOpen=false
                sortMode="manual"
                commit()
                selected=id
            }
            return
        }
        if(kind==="seg"){
            if(slot<0||target<0)return
            const from=orderState.findIndex(e=>e.t==="seg"&&e.id===id)
            if(from<0)return
            const head=orderState[from]
            const block=[head]
            const removedIdx={}
            removedIdx[from]=true
            for(let i=0;i<orderState.length;i++){
                if(orderState[i].t==="card"&&orderState[i].seg===id){block.push(orderState[i]);removedIdx[i]=true}
            }
            let ins=0
            for(let i=0;i<Math.min(target,orderState.length);i++)if(!removedIdx[i])ins++
            const next=[]
            for(let i=0;i<orderState.length;i++)if(!removedIdx[i])next.push(orderState[i])
            ins=Math.max(0,Math.min(ins,next.length))
            next.splice(ins,0,...block)
            orderState=next
            sortMode="manual"
            commit()
            return
        }
        const from=orderState.findIndex(e=>e.t==="card"&&e.id===id)
        if(from<0)return
        if(wantTray){
            const next=orderState.slice()
            next.splice(from,1)
            orderState=next
            holdState=holdState.filter(x=>x!==id).concat([id])
            trayOpen=true
            if(selected===id)selected=""
            sortMode="manual"
            commit()
            return
        }
        if(slot<0||target<0)return
        const next=orderState.slice()
        next.splice(from,1)
        const finalSeg=onSeg||assignedSeg||""
        let ins=onSeg?segTailIndex(onSeg,next):target
        if(!onSeg&&from<ins)ins--
        ins=Math.max(0,Math.min(ins,next.length))
        next.splice(ins,0,{t:"card",id:id,seg:finalSeg})
        orderState=next
        expandSeg(finalSeg)
        sortMode="manual"
        commit()
        selected=id
    }
    function returnHeld(id){
        if(!id||!holdState.includes(id))return
        const next=orderState.slice()
        next.push({t:"card",id:id,seg:""})
        orderState=next
        holdState=holdState.filter(x=>x!==id)
        if(!holdState.length)trayOpen=false
        commit()
        selected=id
        Qt.callLater(()=>scrollToKey("card:"+id))
    }

    // ——— 卡片显示辅助 ———
    function kindLabel(part){
        if(!part)return ""
        return ({text:"笔记",concept:"概念",compare:"对比",formula:"公式",image:"图像",excerpt:"摘录"})[part.kind]||"笔记"
    }
    function badges(part){
        if(!part)return []
        const out=[]
        if(part.reference)out.push("引用")
        out.push(kindLabel(part))
        if(part.formula){
            const f=part.formula
            out.push(f&&(f.displayMode==="latex"||f.ocrStatus==="ready")?"公式 OCR":"公式原图")
        }
        if(part.tags&&part.tags.length)out.push("#"+part.tags[0])
        return out
    }
    function summary(part){
        if(!part)return ""
        const n=String(part.body||"").split("\n").filter(s=>s.trim()).length
        return n+" 行"
    }
    function metaLine(part){
        if(!part)return ""
        const list=badges(part).slice()
        const s=summary(part)
        if(s)list.push(s)
        return list.join(" · ")
    }
    function thumbnailOf(part){
        if(!part)return ""
        const m=/!\[[^\]]*\]\(\s*<?((?:\.\.\/)?assets\/[^)>]+)>?\s*\)/.exec(part.body||"")
        return m?m[1]:""
    }
    function previewTextOf(part){
        if(!part)return ""
        const rawLines=String(part.body||"").split("\n")
        const nonEmpty=[]
        for(let i=0;i<rawLines.length;i++){
            const r=rawLines[i]
            if(!r.trim())continue
            const indent=(r.match(/^[ \t]*/)||[""])[0].replace(/\t/g,"  ").length
            const trimmed=r.trim()
            const bare=trimmed.replace(/^(?:[-*+]|\d+\.)\s+/,"").trim()
            nonEmpty.push({indent:indent,trimmed:trimmed,bare:bare})
        }
        if(!nonEmpty.length)return ""
        const isNoise=e=>!e.bare||/^!\[/.test(e.trimmed)||/^(?:_{3,}|"""+|:::+|：：：+)$/.test(e.bare)||/^\|[\s:-]+\|$/.test(e.bare)
        // 跳过所有顶层 Sheet 头（有子项的 0 缩进行），寻找全文中第一个真正的非 Sheet 正文内容。
        const sheetHeaders={}
        for(let i=0;i<nonEmpty.length;i++){
            const cur=nonEmpty[i]
            if(cur.indent===0&&i+1<nonEmpty.length&&nonEmpty[i+1].indent>0)sheetHeaders[i]=true
        }
        const picked=[],fallback=[]
        for(let i=0;i<nonEmpty.length;i++){
            const cur=nonEmpty[i]
            if(isNoise(cur))continue
            if(fallback.length<2)fallback.push(cur.bare)
            if(sheetHeaders[i])continue
            // 跳过空壳短父级标签（如 - define / - feature / - 定义），展示其子内容。
            const next=i+1<nonEmpty.length?nonEmpty[i+1]:null
            if(next&&next.indent>cur.indent&&cur.bare.length<=24)continue
            picked.push(cur.bare)
            if(picked.length>=2)break
        }
        const chosen=picked.length?picked:fallback
        let text=chosen.join("   ")
        if(text.length>150)text=text.slice(0,150)+"…"
        return text
    }

    Component.onCompleted:load()
    Connections{
        target:win
        // 长条不可见（画布视图）时不做任何同步/重建，避免长文档每 600ms 自动写回都触发整列表重算。
        function onDataSetChanged(){if(strip.visible)strip.sync()}
        function onFilteredChanged(){if(strip.visible)strip.rebuild()}
    }
    onVisibleChanged:{
        if(visible){refreshParts();sync();strip.rebuild()}
        else if(loaded)flushOrder()
    }

    // ——— 顶部工具条（侧边栏极简扁平无框风，与 Board.qml 严格对齐） ———
    Rectangle{
        id:header
        readonly property bool drawerCompact: win.stripDrawerVisible || width < 320
        width:parent.width;height:Math.max(46,headerFlow.implicitHeight+(drawerCompact?12:20));color:win.canvas
        Flow{
            id:headerFlow
            anchors.left:parent.left;anchors.right:parent.right;anchors.leftMargin:parent.drawerCompact?8:16;anchors.rightMargin:parent.drawerCompact?8:16
            y:parent.drawerCompact?6:10;spacing:4
            CanvasModeBar{id:stripModeBar;activeMode:"strip";visible:!header.drawerCompact}
            Item{width:9;height:30;visible:!header.drawerCompact
                Rectangle{anchors.centerIn:parent;width:1;height:14;color:win.line;opacity:0.8}
            }
            Tool{objectName:"stripDense";height:28;steady:true;symbol:strip.dense?"preview":"compact";text:header.drawerCompact?"":(strip.dense?"预览":"紧凑");size:12;inset:header.drawerCompact?5:9
                fill:strip.dense?"transparent":Qt.alpha(win.accent,win.dark?0.18:0.11)
                hint:strip.dense?"当前：紧凑态（单行），点击切换到展开预览态":"当前：展开预览态，点击切换到紧凑态"
                tint:strip.dense?win.muted:win.accent;iconTint:tint
                onClicked:{strip.dense=!strip.dense;if(!testing)prefs.stripCompact=strip.dense}}
            Tool{objectName:"stripAddSeg";height:28;steady:true;symbol:"segment";text:header.drawerCompact?"":"插入分段";size:12;inset:header.drawerCompact?5:9;fill:"transparent";tint:win.muted;iconTint:win.muted
                hint:"在选中卡片后插入分段条（未选中时插到末尾）";onClicked:strip.insertSegment()}
            Picker{
                id:sortPicker;objectName:"stripSort"
                width:header.drawerCompact?118:148;implicitHeight:28;height:28
                model:strip.sortOptions.map(o=>o.label)
                currentIndex:Math.max(0,strip.sortOptions.findIndex(o=>o.key===strip.sortMode))
                onActivated:i=>strip.applySort(strip.sortOptions[i].key)
            }
            Tool{
                visible:!testing&&strip.sortMode==="smart"&&ai.configured&&((ai.featureCatalog||[]).length>=0&&ai.isFeatureEnabled("smart_sort"))
                height:30;steady:true;size:11;inset:8
                enabled:!strip.aiSorting
                text:strip.aiSorting?"✦ AI 重排中…":"✦ 重排"
                tint:strip.aiSorting?win.muted:win.accent
                fill:Qt.alpha(win.accent,win.dark?0.16:0.10)
                hint:"强制重新调用 AI 按双链优先 + 同级从属语义排序"
                onClicked:strip.triggerAiSmartSort(true)
            }
            Tool{
                visible:strip.aiSorting||(!!strip.preAiOrderState&&strip.sortMode==="smart")
                height:30;steady:true;size:11;inset:8
                enabled:!strip.aiSorting
                text:strip.aiSorting?"AI 排序中…":"撤销 AI 排序"
                tint:strip.aiSorting?win.muted:win.link
                fill:Qt.alpha(win.link,win.dark?0.14:0.08)
                hint:strip.aiSortRationale||"恢复 AI 排序前的本地顺序"
                onClicked:{
                    if(strip.preAiOrderState){
                        strip.orderState=strip.preAiOrderState.slice()
                        strip.preAiOrderState=null
                        strip.aiSortRationale=""
                        strip.commit()
                    }
                }
            }
            Tool{objectName:"stripToggleAll";height:30;steady:true;symbol:"align";text:strip.allCollapsed()?"展开全部":"收起全部";size:12;inset:9;fill:"transparent";tint:win.muted;iconTint:win.muted
                visible:strip.orderState.some(e=>e.t==="seg");onClicked:strip.toggleAll()}
            Text{visible:strip.searchActive;text:strip.viewModel.length+" 条命中";font.pixelSize:12;color:win.muted;height:30;verticalAlignment:Text.AlignVCenter}
            InkField{
                id:searchField;objectName:"stripSearch";width:Math.min(180,Math.max(120,header.width-32));height:30;padding:4;leftPadding:9;rightPadding:9;font.pixelSize:12
                placeholderText:"搜索卡片…";Accessible.name:"搜索卡片"
                onTextEdited:strip.setQuery(text)
                Keys.onEscapePressed:e=>{text="";strip.setQuery("");e.accepted=true}
            }
            Tool{objectName:"stripTray";height:30;steady:true;symbol:"tray";text:"暂存 "+strip.holdState.length;size:12;inset:9
                fill:strip.holdState.length?Qt.alpha(win.accent,win.dark?0.18:0.11):"transparent"
                tint:strip.holdState.length?win.accent:win.muted;iconTint:tint
                hint:strip.holdState.length?"暂存栏：把待换位卡片先拎出挂着，稍后拖回插槽":"暂存栏（把卡片拖到右侧可暂存）"
                enabled:strip.holdState.length>0||strip.trayOpen
                onClicked:strip.trayOpen=!strip.trayOpen}
        }
    }

    // ——— 长条列表 ———
    Flickable{
        id:flick
        objectName:"stripFlick"
        anchors.top:header.bottom;anchors.left:parent.left;anchors.right:parent.right;anchors.bottom:parent.bottom
        clip:true;boundsBehavior:Flickable.StopAtBounds
        interactive:!strip.dragging&&strip.pointerInteractive
        contentWidth:width
        contentHeight:Math.max(height,rows.y+rows.height+90)
        ScrollBar.vertical:ScrollBar{}
        onContentYChanged:{
            if(strip.dragging)strip.updateDrag(Qt.point(strip.pointerX,strip.pointerY))
            if(!strip.searchActive&&contentY>40&&strip.orderState.some(e=>e.t==="seg")){
                strip.updateScrollChapter()
                scrollChapterTimer.restart()
            }else if(contentY<=40){
                strip.scrollChapterVisible=false
            }
        }
        Item{
            id:rows
            readonly property bool rightOccupied:(strip.trayOpen&&strip.holdState.length>0)||(strip.dragging&&strip.dragSource==="list")
            readonly property real rightReserve:(strip.dragging&&strip.dragSource==="list")?(trayDropZone.width+20):(strip.trayOpen&&strip.holdState.length>0?204:0)
            x:rightOccupied?14:Math.max(18,(flick.width-width)/2);y:14
            width:rightOccupied?Math.max(200,Math.min(820,flick.width-rightReserve-24)):Math.max(260,Math.min(820,flick.width-36))
            readonly property Item lastRow:rowRep.count>0?rowRep.itemAt(rowRep.count-1):null
            height:lastRow?(lastRow.y+lastRow.height):0
            Repeater{
                id:rowRep;model:strip.viewModel
                delegate:Item{
                    id:rowItem
                    objectName:modelData.kind==="seg"?("stripSeg-"+modelData.id):(modelData.kind==="zone"?("stripZone-"+modelData.zone):(modelData.kind==="tier"?("stripTier-"+modelData.tier):("stripCard-"+modelData.id)))
                    readonly property var m:modelData
                    readonly property bool seg:m.kind==="seg"
                    readonly property bool zoneRow:m.kind==="zone"
                    readonly property bool tierRow:m.kind==="tier"
                    readonly property bool isCard:m.kind==="card"
                    readonly property bool isDragged:strip.dragging&&((strip.dragKind==="card"&&isCard&&m.id===strip.dragId)||(strip.dragKind==="seg"&&((seg&&m.key===strip.dragKey)||(isCard&&m.seg===strip.dragId))))
                    readonly property var part:isCard?(strip.partsById[m.id]||null):null
                    readonly property bool hovered:rowHover.hovered
                    readonly property bool selectedCard:isCard&&strip.selected===m.id
                    property Item prev:index>0?rowRep.itemAt(index-1):null
                    readonly property string thumb:isCard?strip.thumbnailOf(part):""
                    readonly property string preview:isCard?strip.previewTextOf(part):""
                    readonly property bool previewRich:isCard&&strip.hasRich(preview)
                    readonly property string hitSnippet:isCard&&strip.searchActive?String(m.snippetHtml||""):""
                    // 标题一律纯文本渲染：名字里的 [[引用]] / 公式等标记不影响标题格式。
                    readonly property string titleText:isCard?strip.partTitle(part):""
                    readonly property string metaLine:isCard?strip.metaLine(part):""
                    readonly property bool chipShown:rowItem.hovered&&!strip.dragging&&!strip.searchActive&&isCard
                    readonly property real naturalH:tierRow?24:(zoneRow?30:(seg?32:(strip.dense?42:(thumb.length>0?156:((hitSnippet.length>0||preview.length>0)?98:60)))))
                    width:rows.width
                    height:isDragged?0:naturalH
                    opacity:isDragged?0:1
                    clip:true
                    y:index===0?0:(prev?prev.y+prev.height+((prev.seg||seg||prev.zoneRow||zoneRow||prev.tierRow||tierRow)?4:6):0)
                    Behavior on height{enabled:!win.reduced;NumberAnimation{duration:150;easing.type:Easing.OutCubic}}
                    HoverHandler{id:rowHover;enabled:strip.pointerInteractive}

                    // —— 搜索分层彩色横线 ——
                    Row{
                        visible:rowItem.tierRow
                        anchors.verticalCenter:parent.verticalCenter
                        width:parent.width;spacing:8
                        Rectangle{height:2;width:16;radius:1;color:rowItem.tierRow?(rowItem.m.color||win.accent):"transparent";anchors.verticalCenter:parent.verticalCenter}
                        Text{
                            text:rowItem.tierRow?(rowItem.m.label||""):""
                            font.pixelSize:11;font.bold:true
                            color:rowItem.tierRow?(rowItem.m.color||win.accent):win.muted
                            textFormat:Text.PlainText;anchors.verticalCenter:parent.verticalCenter
                        }
                        Rectangle{height:2;width:Math.max(20,parent.width-120);radius:1;color:rowItem.tierRow?(rowItem.m.color||win.accent):"transparent";opacity:.65;anchors.verticalCenter:parent.verticalCenter}
                    }

                    // —— 自动分区头（概念 / 笔记） ——
                    Rectangle{
                        visible:rowItem.zoneRow;anchors.fill:parent;anchors.bottomMargin:2
                        radius:6;color:rowItem.hovered?(win.dark?"#1c2228":"#edf1ee"):"transparent"
                        Row{
                            anchors.verticalCenter:parent.verticalCenter;anchors.left:parent.left;anchors.leftMargin:2;spacing:6
                            Tool{width:22;height:24;inset:4;symbol:rowItem.m.collapsed?"right":"down";tint:rowItem.m.zone==="concept"?win.accent:win.muted
                                hint:rowItem.m.collapsed?"展开分区":"收起分区";onClicked:strip.toggleZone(rowItem.m.zone)}
                            Text{
                                text:rowItem.zoneRow?(rowItem.m.title||""):""
                                font.pixelSize:12;font.bold:true
                                color:rowItem.m.zone==="concept"?win.accent:win.ink
                                textFormat:Text.PlainText;anchors.verticalCenter:parent.verticalCenter
                            }
                            Text{
                                text:rowItem.zoneRow?((rowItem.m.count||0)+" 张"):""
                                font.pixelSize:11;color:win.muted;textFormat:Text.PlainText;anchors.verticalCenter:parent.verticalCenter
                            }
                        }
                    }

                    // —— 卡片行（归属某分段时右缩进并显示左侧竖线，与下方未分组卡片明确区分） ——
                    Rectangle{
                        visible:rowItem.isCard&&!!rowItem.m.seg
                        x:7;width:2;height:parent.height;radius:1
                        color:Qt.alpha(win.accent,.35)
                    }
                    Rectangle{
                        id:cardBox
                        visible:rowItem.isCard
                        anchors.top:parent.top;anchors.bottom:parent.bottom;anchors.right:parent.right;anchors.left:parent.left
                        anchors.leftMargin:(rowItem.isCard&&rowItem.m.seg)?18:0
                        anchors.bottomMargin:2
                        radius:9
                        color:rowItem.selectedCard?(win.dark?"#1b3150":"#edf3fb"):(rowItem.hovered?(win.dark?"#232323":"#ffffff"):win.card)
                        border.width:rowItem.selectedCard?1.6:1
                        border.color:rowItem.selectedCard||rowItem.hovered?win.accent:win.line
                        clip:true
                        Glyph{x:9;anchors.verticalCenter:parent.verticalCenter;symbol:"drag";width:15;tint:rowItem.selectedCard?win.accent:win.muted;opacity:.85}

                        // 紧凑态：单行标题 + 类型/状态微标 + 摘要计数（标题纯文本，悬停时给「+ 分段」按钮让出位置避免重叠）
                        Item{
                            visible:strip.dense;anchors.fill:parent;anchors.leftMargin:30;anchors.rightMargin:12
                            Text{
                                id:compactMeta;objectName:"stripMeta-"+rowItem.m.id
                                anchors.right:parent.right;anchors.verticalCenter:parent.verticalCenter
                                anchors.rightMargin:rowItem.chipShown?(rowItem.m.seg?104:64):0
                                visible:text.length>0
                                text:rowItem.metaLine;font.pixelSize:11;color:win.muted;textFormat:Text.PlainText
                            }
                            Item{
                                anchors.left:parent.left;anchors.right:compactMeta.left;anchors.rightMargin:8;anchors.verticalCenter:parent.verticalCenter
                                height:24;clip:true
                                Text{
                                    objectName:"stripTitle-"+rowItem.m.id
                                    anchors.verticalCenter:parent.verticalCenter;width:parent.width
                                    text:rowItem.titleText;font.pixelSize:14;font.bold:true;color:win.ink
                                    elide:Text.ElideRight;textFormat:Text.PlainText;maximumLineCount:1
                                }
                            }
                        }

                        // 展开预览态：标题 + 徽标 + 首行/公式/缩略图预览
                        Item{
                            visible:!strip.dense;anchors.fill:parent;anchors.leftMargin:30;anchors.rightMargin:12;anchors.topMargin:8
                            Column{
                                width:parent.width;spacing:5
                                Item{
                                    width:parent.width;height:Math.max(prevTitlePlain.implicitHeight,prevMeta.height)
                                    Text{
                                        id:prevMeta;anchors.right:parent.right;anchors.top:parent.top
                                        anchors.rightMargin:strip.dense&&rowItem.chipShown?58:0
                                        visible:text.length>0;text:rowItem.metaLine;font.pixelSize:11;color:win.muted;textFormat:Text.PlainText;topPadding:2
                                    }
                                    Text{
                                        id:prevTitlePlain
                                        objectName:"stripPrevTitle-"+rowItem.m.id
                                        width:Math.max(40,parent.width-prevMeta.width-8)
                                        text:rowItem.titleText;font.pixelSize:15;font.bold:true;color:win.ink
                                        wrapMode:Text.Wrap;maximumLineCount:2;elide:Text.ElideRight;textFormat:Text.PlainText
                                    }
                                }
                                Text{
                                    visible:rowItem.hitSnippet.length>0
                                    width:parent.width;text:rowItem.hitSnippet;font.pixelSize:12;color:win.muted
                                    wrapMode:Text.Wrap;maximumLineCount:2;elide:Text.ElideRight;textFormat:Text.RichText
                                }
                                Text{
                                    visible:rowItem.hitSnippet.length===0&&rowItem.thumb.length===0&&rowItem.preview.length>0&&!rowItem.previewRich
                                    width:parent.width;text:rowItem.preview;font.pixelSize:12;color:win.muted
                                    wrapMode:Text.Wrap;maximumLineCount:2;elide:Text.ElideRight;textFormat:Text.PlainText
                                }
                                Content{
                                    visible:rowItem.hitSnippet.length===0&&rowItem.thumb.length===0&&rowItem.preview.length>0&&rowItem.previewRich
                                    width:parent.width;body:rowItem.preview;px:12;ink:win.muted;allowPeek:false
                                }
                                Rectangle{
                                    visible:rowItem.hitSnippet.length===0&&rowItem.thumb.length>0;width:132;height:86;radius:6
                                    color:win.dark?"#2a2f35":"#f4f5f2";border.color:win.line;border.width:1
                                    Image{anchors.fill:parent;anchors.margins:3;fillMode:Image.PreserveAspectFit;source:rowItem.thumb.length>0?store.asset(rowItem.thumb):"";mipmap:true}
                                }
                            }
                        }

                        // 行尾悬停：在此卡片后插入分段条 / 移出分段（悬停时才创建按钮，降低整列表实例数）
                        Loader{
                            active:rowItem.chipShown
                            anchors.right:parent.right;anchors.bottom:parent.bottom;anchors.rightMargin:10;anchors.bottomMargin:2
                            sourceComponent:Component{
                                Row{
                                    spacing:4
                                    Tool{
                                        visible:!!rowItem.m.seg
                                        objectName:"segEject-"+rowItem.m.id
                                        height:18;size:10;inset:4;text:"移出";tint:win.muted;fill:win.card
                                        hint:"将此卡片移出当前分段"
                                        onClicked:strip.ejectFromSeg(rowItem.m.id)
                                    }
                                    Tool{
                                        objectName:"segAfter-"+rowItem.m.id
                                        height:18;size:10;inset:4;text:"+ 分段";tint:win.accent;fill:win.card
                                        hint:"在此卡片后插入分段条"
                                        onClicked:strip.insertSegmentAfter(rowItem.m.ord)
                                    }
                                }
                            }
                        }

                        TapHandler{
                            id:cardTap;acceptedButtons:Qt.LeftButton
                            enabled:strip.pointerInteractive
                            onSingleTapped:eventPoint=>{if(!strip.pointerInteractive||win.pointOverAssistant(eventPoint.scenePosition))return;strip.chooseOnly(rowItem.m.id,false);strip.forceActiveFocus()}
                            onDoubleTapped:eventPoint=>{if(!strip.pointerInteractive||win.pointOverAssistant(eventPoint.scenePosition))return;strip.selectCard(rowItem.m.id);strip.forceActiveFocus()}
                        }
                        DragHandler{
                            id:cardDrag;target:null;xAxis.enabled:true;yAxis.enabled:true
                            enabled:strip.pointerInteractive&&!strip.searchActive&&!rowItem.seg
                            grabPermissions:PointerHandler.CanTakeOverFromItems|PointerHandler.CanTakeOverFromHandlersOfDifferentType
                            onActiveChanged:{
                                if(active){
                                    if(!strip.pointerInteractive||win.pointOverAssistant(centroid.scenePosition))return
                                    strip.beginDrag("card",rowItem.m.id,"card:"+rowItem.m.id,strip.partTitle(rowItem.part),false,centroid.scenePosition)
                                }
                                else if(strip.dragging&&strip.dragKind==="card"&&strip.dragId===rowItem.m.id&&strip.dragSource==="list")strip.endDrag(centroid.scenePosition)
                            }
                            onCentroidChanged:if(active&&strip.pointerInteractive)strip.moveDrag(centroid.scenePosition)
                        }
                    }

                    // —— 分段头行 ——
                    Rectangle{
                        visible:rowItem.seg;anchors.fill:parent;anchors.bottomMargin:2
                        radius:6
                        color:(strip.dropOnSegId&&strip.dropOnSegId===rowItem.m.id)?Qt.alpha(win.accent,.16):(rowItem.hovered?(win.dark?"#1f1f1f":"#eef0ec"):"transparent")
                        border.width:(strip.dropOnSegId&&strip.dropOnSegId===rowItem.m.id)?1.5:0
                        border.color:win.accent
                        Row{
                            id:segRow
                            anchors.verticalCenter:parent.verticalCenter;anchors.left:parent.left;anchors.leftMargin:2
                            spacing:2
                            width:parent.width-4
                            Tool{width:24;height:26;inset:4;symbol:rowItem.m.collapsed?"right":"down";tint:win.muted
                                hint:rowItem.m.collapsed?"展开分段":"折叠分段";onClicked:strip.toggleSeg(rowItem.m.id)}
                            // 标题占满剩余宽度，右侧固定留给「＋ 新建卡片」和「垃圾桶 删除分段」两个按钮（避免被挤出裁剪区）。
                            Item{
                                width:Math.max(60,segRow.width-24*3-segRow.spacing*3);height:26
                                Row{
                                    visible:strip.editingSeg!==rowItem.m.id
                                    anchors.verticalCenter:parent.verticalCenter
                                    width:parent.width;spacing:8
                                    Text{
                                        id:segTitleText
                                        width:Math.min(implicitWidth,Math.max(24,parent.width-segCountText.implicitWidth-10))
                                        elide:Text.ElideRight;textFormat:Text.PlainText
                                        text:rowItem.seg?(rowItem.m.title||""):"";font.pixelSize:13;font.bold:true;color:win.link
                                        anchors.verticalCenter:parent.verticalCenter
                                    }
                                    Text{
                                        id:segCountText
                                        text:(strip.dropOnSegId&&strip.dropOnSegId===rowItem.m.id)?"松开加入分段":((rowItem.m.count||0)+" 张")
                                        font.pixelSize:11;color:(strip.dropOnSegId&&strip.dropOnSegId===rowItem.m.id)?win.accent:win.muted;textFormat:Text.PlainText
                                        anchors.verticalCenter:parent.verticalCenter
                                    }
                                }
                                InkField{
                                    id:segField;visible:strip.editingSeg===rowItem.m.id
                                    width:parent.width-4;height:26;padding:3;leftPadding:7;rightPadding:7;font.pixelSize:13
                                    text:rowItem.seg?(rowItem.m.title||""):"";placeholderText:"分段名称"
                                    onVisibleChanged:if(visible){Qt.callLater(()=>{forceActiveFocus();selectAll()})}
                                    Component.onCompleted:if(visible)Qt.callLater(()=>{forceActiveFocus();selectAll()})
                                    onAccepted:strip.commitSegTitle(rowItem.m.id,text)
                                    onActiveFocusChanged:if(!activeFocus&&strip.editingSeg===rowItem.m.id)strip.commitSegTitle(rowItem.m.id,text)
                                    Keys.onEscapePressed:e=>{strip.editingSeg="";e.accepted=true}
                                }
                                TapHandler{
                                    acceptedButtons:Qt.LeftButton
                                    enabled:strip.pointerInteractive&&strip.editingSeg!==rowItem.m.id
                                    onDoubleTapped:eventPoint=>{if(!strip.pointerInteractive||win.pointOverAssistant(eventPoint.scenePosition))return;strip.editingSeg=rowItem.m.id}
                                }
                                DragHandler{
                                    target:null;xAxis.enabled:false;yAxis.enabled:true
                                    enabled:strip.pointerInteractive&&strip.editingSeg!==rowItem.m.id
                                    grabPermissions:PointerHandler.CanTakeOverFromItems|PointerHandler.CanTakeOverFromHandlersOfDifferentType
                                    onActiveChanged:{
                                        if(active){
                                            if(!strip.pointerInteractive||win.pointOverAssistant(centroid.scenePosition))return
                                            strip.beginDrag("seg",rowItem.m.id,rowItem.m.key,rowItem.m.title,false,centroid.scenePosition)
                                        }
                                        else if(strip.dragging&&strip.dragKind==="seg"&&strip.dragKey===rowItem.m.key)strip.endDrag(centroid.scenePosition)
                                    }
                                    onCentroidChanged:if(active&&strip.pointerInteractive)strip.moveDrag(centroid.scenePosition)
                                }
                            }
                            Tool{objectName:"segNew-"+rowItem.m.id;width:24;height:26;inset:5;symbol:"plus";tint:win.accent
                                hint:"在此分段内新建卡片（连续摘录也会归入此处）";onClicked:strip.quickNewCardAfterSeg(rowItem.m.ord)}
                            Tool{objectName:"segDelete-"+rowItem.m.id;width:24;height:26;inset:5;symbol:"trash";tint:win.muted
                                hint:"删除分段条（只合并卡片，不删内容）";onClicked:strip.removeSeg(rowItem.m.id)}
                        }
                    }
                }
            }
        }
        // 插入位置指示线
        Rectangle{
            id:dropLine;objectName:"stripDropLine";visible:false;z:40
            height:2;radius:1;color:win.accent
        }
    }
    AiSweepEffect{
        id:stripAiSweep
        anchors.fill:flick
        z:55
        orientation:"vertical"
        active:strip.aiSorting
        badgeText:strip.aiSorting?"✦ AI 正在按双链与从属语义重排…":""
    }

    // 拖拽残影
    Paper{
        id:ghost;visible:strip.dragging;z:60;radius:8;lift:true
        x:Math.max(4,Math.min(strip.width-width-4,strip.pointerX+16))
        y:Math.max(4,Math.min(strip.height-height-4,strip.pointerY-17))
        width:Math.min(300,strip.width-40);height:34
        Row{anchors.fill:parent;anchors.leftMargin:10;anchors.rightMargin:10;spacing:7
            Glyph{symbol:strip.dragKind==="seg"?"segment":"drag";width:14;tint:win.accent;anchors.verticalCenter:parent.verticalCenter}
            Text{width:parent.width-30;anchors.verticalCenter:parent.verticalCenter;elide:Text.ElideRight;textFormat:Text.PlainText
                text:strip.dragTitle||"卡片";font.pixelSize:13;font.bold:true;color:win.ink}
        }
    }

    // 暂存栏（右侧窄栏；为空时收起不占空间）
    Rectangle{
        id:trayPanel;objectName:"stripTrayPanel"
        visible:strip.trayOpen&&strip.holdState.length>0
        x:strip.width-width-14;y:header.height+10;width:184
        height:Math.min(420,trayCol.height+24)
        radius:9;color:win.card;border.width:1;border.color:win.line
        Column{
            id:trayCol;x:10;y:10;width:parent.width-20;spacing:6
            Text{text:"暂存栏 · "+strip.holdState.length;font.pixelSize:12;font.bold:true;color:win.ink;textFormat:Text.PlainText}
            Repeater{model:strip.holdState
                Rectangle{
                    id:heldChip;width:trayCol.width;height:34;radius:6
                    color:win.soft;border.width:1;border.color:"transparent"
                    Text{
                        anchors.fill:parent;anchors.leftMargin:9;anchors.rightMargin:9;verticalAlignment:Text.AlignVCenter
                        elide:Text.ElideRight;textFormat:Text.PlainText;font.pixelSize:12;color:win.ink
                        text:strip.partTitle(strip.partOf(modelData))
                    }
                    HoverHandler{id:heldHover;enabled:strip.pointerInteractive}
                    TapHandler{
                        enabled:strip.pointerInteractive
                        onDoubleTapped:eventPoint=>{if(!strip.pointerInteractive||win.pointOverAssistant(eventPoint.scenePosition))return;strip.returnHeld(modelData)}
                    }
                    Tool{visible:heldHover.hovered;anchors.right:parent.right;anchors.verticalCenter:parent.verticalCenter;width:24;height:26;inset:5;symbol:"undo";tint:win.accent;hint:"放回列表末尾";onClicked:strip.returnHeld(modelData)}
                    DragHandler{
                        target:null;xAxis.enabled:true;yAxis.enabled:true
                        grabPermissions:PointerHandler.CanTakeOverFromItems|PointerHandler.CanTakeOverFromHandlersOfDifferentType
                        enabled:strip.pointerInteractive
                        onActiveChanged:{
                            if(active){
                                if(!strip.pointerInteractive||win.pointOverAssistant(centroid.scenePosition))return
                                strip.beginDrag("card",modelData,"card:"+modelData,strip.partTitle(strip.partOf(modelData)),true,centroid.scenePosition)
                            }
                            else if(strip.dragging&&strip.dragSource==="tray")strip.endDrag(centroid.scenePosition)
                        }
                        onCentroidChanged:if(active&&strip.pointerInteractive)strip.moveDrag(centroid.scenePosition)
                    }
                }
            }
            Text{width:parent.width;wrapMode:Text.Wrap;font.pixelSize:10;color:win.muted;textFormat:Text.PlainText
                text:"拖回左侧长条的插槽插入；双击或点 ↩ 放回末尾"}
        }
    }

    // 拖拽时的暂存投放区（始终出现在右侧边缘，窄化不遮挡左侧卡片主体）
    Rectangle{
        id:trayDropZone;visible:strip.dragging&&strip.dragSource==="list";z:45
        x:strip.width-width-12;y:header.height+8;width:Math.min(156,Math.max(108,strip.width*0.26));height:strip.height-y-14;radius:10
        color:strip.dropTray?Qt.alpha(win.accent,.16):Qt.alpha(win.soft,.6)
        border.width:1.4;border.color:strip.dropTray?win.accent:win.line
        Column{anchors.centerIn:parent;spacing:6
            Glyph{symbol:"tray";width:20;tint:strip.dropTray?win.accent:win.muted;anchors.horizontalCenter:parent.horizontalCenter}
            Text{text:strip.dropTray?"松开 · 暂存此卡片":"拖到这里暂存";font.pixelSize:12;color:strip.dropTray?win.accent:win.muted;textFormat:Text.PlainText;anchors.horizontalCenter:parent.horizontalCenter}
        }
        MouseArea{anchors.fill:parent;acceptedButtons:Qt.NoButton;hoverEnabled:true
            onPositionChanged:m=>{if(strip.dragging){const p=m.mapToItem(strip,m.x,m.y);strip.pointerX=p.x;strip.pointerY=p.y;strip.updateDrag(p)}}}
    }

    // 空状态
    Text{
        visible:strip.loaded&&!strip.viewModel.length&&!strip.searchActive
        anchors.centerIn:parent;color:win.muted;font.pixelSize:14;textFormat:Text.PlainText
        text:"暂无卡片 · 点击「新建碎片」或双击画布新建"
    }
    Text{
        visible:strip.searchActive&&!strip.viewModel.length
        anchors.centerIn:parent;color:win.muted;font.pixelSize:14;textFormat:Text.PlainText
        text:"没有匹配的卡片"
    }

    property bool scrollChapterVisible:false
    property string scrollChapterTitle:""
    function updateScrollChapter(){
        const viewY=flick.contentY+24-rows.y
        let cur=""
        for(let i=0;i<viewModel.length;i++){
            const m=viewModel[i]
            if(m.kind!=="seg")continue
            const it=rowRep.itemAt(i)
            if(!it)continue
            if(it.y<=viewY)cur=m.title||""
            else break
        }
        if(cur){
            scrollChapterTitle=cur
            scrollChapterVisible=true
        }else{
            scrollChapterVisible=false
        }
    }
    Timer{id:scrollChapterTimer;interval:900;repeat:false;onTriggered:strip.scrollChapterVisible=false}
    Rectangle{
        objectName:"stripChapterBubble"
        anchors.top:flick.top;anchors.right:flick.right
        anchors.topMargin:12;anchors.rightMargin:16
        z:8;enabled:false
        visible:opacity>0.01
        opacity:strip.scrollChapterVisible&&!strip.searchActive&&!!strip.scrollChapterTitle?1:0
        Behavior on opacity{enabled:!win.reduced;NumberAnimation{duration:180}}
        height:26;radius:13
        width:Math.min(260,chapterBubbleText.implicitWidth+22)
        color:win.dark?Qt.rgba(0.11,0.13,0.16,0.9):Qt.rgba(1,1,1,0.94)
        border.width:1;border.color:win.accent
        Text{
            id:chapterBubbleText
            anchors.centerIn:parent
            width:Math.min(implicitWidth,236)
            elide:Text.ElideRight
            font.pixelSize:11;font.weight:Font.DemiBold
            color:win.accent
            textFormat:Text.PlainText
            text:strip.scrollChapterTitle
        }
    }

    // 拖拽自动滚动
    Timer{
        id:autoScroll;interval:16;repeat:true;running:false
        onTriggered:{
            if(!strip.dragging)return
            const vy=strip.pointerY-flick.y
            if(vy<60)flick.contentY=Math.max(0,flick.contentY-16)
            else if(vy>flick.height-60)flick.contentY=Math.min(flick.contentHeight-flick.height,flick.contentY+16)
            else return
            strip.updateDrag(Qt.point(strip.pointerX,strip.pointerY))
        }
    }
    NumberAnimation{id:scrollAnim;target:flick;property:"contentY";duration:win.reduced?0:190;easing.type:Easing.OutCubic}

    Keys.onPressed:event=>{
        const ctrl=event.modifiers&Qt.ControlModifier,alt=event.modifiers&Qt.AltModifier
        if(alt&&event.key===Qt.Key_Up){moveSelected(-1);event.accepted=true;return}
        if(alt&&event.key===Qt.Key_Down){moveSelected(1);event.accepted=true;return}
        if(event.key===Qt.Key_Down){stepSelection(1);event.accepted=true;return}
        if(event.key===Qt.Key_Up){stepSelection(-1);event.accepted=true;return}
        if(event.key===Qt.Key_Return||event.key===Qt.Key_Enter||event.key===Qt.Key_F2){
            if(selected){openCard(selected);event.accepted=true}
            return
        }
        if(event.key===Qt.Key_Escape){
            if(searchActive){searchField.text="";setQuery("")}
            else if(selected){selected=""}
            event.accepted=true
            return
        }
        if(ctrl&&(event.key===Qt.Key_F||event.key===Qt.Key_K)){event.accepted=true;searchField.forceActiveFocus();searchField.selectAll();return}
        if(event.key===Qt.Key_Delete&&selected){win.removeItem(partOf(selected));event.accepted=true;return}
    }
}
