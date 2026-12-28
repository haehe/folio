import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import QtQuick.Dialogs
import QtCore
import "OperatorMeta.js" as OpMeta

ApplicationWindow {
    id: win
    width: testing?1600:1480
    height: testing?1000:950
    minimumWidth:360;minimumHeight:440
    title: "嵌念 · Tessera  ·  "+dataSet.title+"  —  "+store.folder.split("/").pop()
    property var placement
    property var pdfPlacement
    property var navTrail: []
    property bool navJumping: false
    Shortcut{sequence:"F11";enabled:win.active&&!testing;onActivated:win.placement.toggle()}
    onDetachedChanged:{
        if(!ready)return
        if(detached){
            if(testing){pdfWindow.x=-4300;pdfWindow.show()}
            else pdfPlacement.showOn(win)
        }else {
            pdfWindow.hide()
            if(visible&&dataSet.pdf?.path){manuscript=false;advanced=false;main.boardOnly=false}
        }
        Qt.callLater(()=>{if(typeof aiSidebar!=="undefined"&&aiSidebar&&aiSidebar.clampToHost)aiSidebar.clampToHost()})
    }
    onVisibleChanged:if(ready&&!visible&&detached)detached=false
    Shortcut{sequence:"Ctrl+Shift+P";enabled:win.free&&!!win.dataSet.pdf?.path;onActivated:win.detached=!win.detached}
    property bool allowQueuedExit:false
    onClosing:e=>{
        if(editor.visible&&editor.composing){e.accepted=false;win.notify("请先完成当前输入");return}
        if(formulaReview.dirty){e.accepted=false;formulaReview.discard=true;return}
        if(inspector.dirty){e.accepted=false;win.notify("请先保存或放弃引用修改");return}
        if(conceptPage.editing||editor.deriving){e.accepted=false;win.notify("请先保存或取消当前编辑");return}
        for(const fw of fragmentWindows){
            const ed=fw.ed
            if(!ed||!ed.visible)continue
            if(ed.composing){e.accepted=false;win.notify("请先完成当前输入");return}
            if(ed.deriving){e.accepted=false;win.notify("请先保存或取消当前编辑");return}
        }
        for(const fw of fragmentWindows){
            const ed=fw.ed
            if(!ed||!ed.visible)continue
            if(ed.discard||(ed.snapshot()!==ed.initial&&!ed.flushPage())){e.accepted=false;win.notify("其他碎片窗口有未保存的修改，请先保存或关闭");return}
        }
        if(editor.visible&&editor.snapshot()!==editor.initial&&!editor.flushPage()){
            e.accepted=false
            editor.discard=true
            win.notify("编辑尚未保存，请先保存或放弃修改")
        }else if(store.queued>0&&!allowQueuedExit){
            e.accepted=false
            if(!exitQueue.visible)exitQueue.open()
        }
        if(e.accepted!==false){
            for(const fw of fragmentWindows.slice()){
                if(fw.ed&&fw.ed.visible)fw.ed.closeExternal()
                if(fw.w)fw.w.close()
            }
            if(typeof store.flushSync==="function")store.flushSync()
        }
    }
    Popup{
        id:exitQueue;modal:true;focus:true;anchors.centerIn:parent;padding:20;z:200
        width:Math.min(370,win.width-32);background:Paper{lift:true}
        contentItem:Column{spacing:16
            Text{width:parent.width;wrapMode:Text.Wrap;color:win.ink;text:"退出会停止尚未完成的识别。原图已保存，可以稍后重新识别。"}
            Row{spacing:10
                Tool{text:"继续识别";onClicked:exitQueue.close()}
                Tool{objectName:"exitWithQueue";text:"退出";onClicked:{
                    win.allowQueuedExit=true
                    try{win.close()}finally{win.allowQueuedExit=false}
                }}
            }
        }
    }
    font.family: Qt.platform.os==="windows" ? "Segoe UI":"PingFang SC"
    font.pixelSize: prefs.fontSize
    readonly property real fontScale:prefs.fontSize/14
    property var dataSet: store.view
    property bool dark: !testing && prefs.dark
    property bool reduced: reduceMotion||(!testing&&prefs.reduced)
    function toArray(v){
        if(!v)return []
        if(Array.isArray(v))return v.slice()
        if(typeof v.length==="number"){
            const out=[]
            for(let i=0;i<v.length;i++)out.push(v[i])
            return out
        }
        return []
    }
    property bool titlesOnly:false
    property bool stripView:false
    property int stripRevision:0
    property string cardDisplayMode:"full"
    onTitlesOnlyChanged:{
        if(titlesOnly)cardDisplayMode="titles"
        else if(cardDisplayMode==="titles")cardDisplayMode="full"
    }
    onCardDisplayModeChanged:{
        titlesOnly=(cardDisplayMode==="titles")
        if(ready)Qt.callLater(()=>board.layout())
    }
    readonly property var filtered:{
        if(!filters.active)return dataSet.items
        const zone=dataSet.frames.find(f=>f.id===filters.frame)
        return dataSet.items.filter(p=>(!filters.kind||p.kind===filters.kind)&&
            (!filters.tag||p.concepts.some(n=>n===filters.tag||n.startsWith(filters.tag+"/"))||sheetTagsOf(p).some(n=>n===filters.tag||n.startsWith(filters.tag+"/")))&&
            (!zone||zone.memberIds.includes(p.id)))
    }
    function stripState(){
        if(testing||!dataSet)return null
        try{
            const raw=store.vaultState("strip-"+dataSet.id,"")
            const s=raw?JSON.parse(raw):null
            return s&&Array.isArray(s.order)?s:null
        }catch(e){return null}
    }
    function stripRank(){
        const s=stripState(),map={}
        if(!s)return map
        let n=0
        for(const e of s.order)if(e&&e.t==="card"&&e.id)map[e.id]=n++
        for(const id of (Array.isArray(s.hold)?s.hold:[]))if(id&&map[id]===undefined)map[id]=n++
        return map
    }
    function plan(items){
        const positions=dataSet.items.map(p=>({id:p.id,sid:p.sid,x:p.x,y:p.y,groupId:p.groupId}))
        return author.run("chapters",[positions,dataSet.links,dataSet.frames,items.map(p=>p.id)])||[]
    }
    function inspect(p){if(p)inspector.begin(p)}
    function trace(r){
        if(inspector.dirty)return
        let owner=dataSet.items.find(p=>p.sid===r.sid)
        const trail=owner&&inspector.visible?inspector.stack.concat([inspector.part]):[]
        if(!owner){side.go(r.doc,r.source);owner=dataSet.items.find(p=>p.id===r.source)}
        if(!owner){notify("未找到引用来源");return}
        inspector.begin(owner,trail,r.sourceLine)
        if(!r.whole&&r.sourceLine<0)notify("来源行已变化，已打开原文")
    }
    function source(p){
        if(p.reference){side.go(p.owner,p.ownerId);return}
        const src=p.source
        if(src?.type==="web"&&/^https?:\/\//i.test(src.path)){Qt.openUrlExternally(src.path);return}
        if(src?.path&&src.path===dataSet.pdf?.path){
            manuscript=false;advanced=false;mode=0;reader.jump(src.page||1,src.rect)
        }else if(src?.path)notify("来源 "+src.path)
    }
    property bool advanced: false
    property bool scatter: false
    property bool graph: false
    property int mode: 0
    property bool manuscript: false
    property bool folded: false
    property bool drawer: false
    property bool catalog:false
    onCatalogChanged:if(catalog){navTrail=[];favoritesOpen=false}
    property bool favoritesOpen:false
    onFavoritesOpenChanged:if(favoritesOpen){navTrail=[];catalog=false}
    property int favRevision:0
    property int imgExpandRevision:0
    property int imgPinRevision:0
    function imgExpandMap(){
        const rev=imgExpandRevision
        if(testing)return Object.create(null)
        try{
            const raw=store.vaultState("img-expand-v1","")
            const obj=raw?JSON.parse(raw):null
            return obj&&typeof obj==="object"?obj:Object.create(null)
        }catch(e){return Object.create(null)}
    }
    function isImageExpanded(asset){
        if(testing||!asset)return false
        return !!imgExpandMap()[String(asset)]
    }
    function toggleImageExpanded(asset){
        if(testing||!asset)return false
        const m=Object.assign({},imgExpandMap())
        const k=String(asset)
        m[k]=!m[k]
        store.setVaultState("img-expand-v1",JSON.stringify(m))
        imgExpandRevision++
        return m[k]
    }
    function imagePinKey(partId,asset){return "img-pins-"+String(partId||"")+"-"+String(asset||"")}
    function imagePins(partId,asset){
        const rev=imgPinRevision
        if(testing||!partId||!asset)return []
        try{
            const raw=store.vaultState(imagePinKey(partId,asset),"")
            const arr=raw?JSON.parse(raw):[]
            return Array.isArray(arr)?arr:[]
        }catch(e){return []}
    }
    function saveImagePins(partId,asset,pins){
        if(testing||!partId||!asset)return
        store.setVaultState(imagePinKey(partId,asset),JSON.stringify(Array.isArray(pins)?pins:[]))
        imgPinRevision++
        if(editor.visible&&editor.pid===partId)editor.baseStamp=editor.stampFor(partId)
        for(let i=0;i<fragmentWindows.length;i++){
            const ed=fragmentWindows[i]?.ed
            if(ed&&ed.visible&&ed.pid===partId)ed.baseStamp=ed.stampFor(partId)
        }
    }
    function openImageAnnotator(partId,rowIndex,asset,titleText,initialPins,syncCb){
        if(!asset)return
        imageAnnotator.openFor(partId,rowIndex,asset,titleText,initialPins,syncCb)
    }
    function todayDateStr(){
        const d=new Date()
        return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0")
    }
    function dailyFavoritesKey(){return "daily-favorites-v1"}
    function allFavorites(){
        const rev=favRevision
        if(testing)return []
        try{
            const raw=store.vaultState(dailyFavoritesKey(),"")
            const arr=raw?JSON.parse(raw):[]
            if(!Array.isArray(arr))return []
            return arr.slice().sort((a,b)=>String(b?.createdAt||"").localeCompare(String(a?.createdAt||"")))
        }catch(e){return []}
    }
    function favMatch(a,kind,partId,sheetKey,sourceLine){
        if(!a||a.kind!==kind||a.partId!==partId)return false
        if(kind==="sheet")return String(a.sheetKey||"")===String(sheetKey||"")
        if(kind==="row")return Number(a.sourceLine??-1)===Number(sourceLine??-1)
        return true
    }
    function isFavorited(kind,partId,sheetKey,sourceLine){
        if(testing||!partId)return false
        const list=allFavorites()
        for(let i=0;i<list.length;i++)if(favMatch(list[i],kind,partId,sheetKey,sourceLine))return true
        return false
    }
    function toggleFavorite(entry){
        if(testing||!entry||!entry.partId)return false
        const kind=entry.kind||"fragment"
        const partId=String(entry.partId)
        const sheetKey=String(entry.sheetKey||"")
        const sourceLine=entry.sourceLine!==undefined?Number(entry.sourceLine):-1
        const cur=allFavorites()
        let exists=-1
        for(let i=0;i<cur.length;i++)if(favMatch(cur[i],kind,partId,sheetKey,sourceLine)){exists=i;break}
        let added=false
        if(exists>=0){
            cur.splice(exists,1)
        }else{
            cur.unshift({
                id:"fav-"+Date.now()+"-"+Math.floor(Math.random()*10000),
                kind:kind,
                date:todayDateStr(),
                createdAt:new Date().toISOString(),
                docId:String(entry.docId||dataSet.id||""),
                docTitle:String(entry.docTitle||dataSet.title||""),
                partId:partId,
                title:String(entry.title||""),
                sheetKey:sheetKey,
                sheetTitle:String(entry.sheetTitle||""),
                sourceLine:sourceLine,
                snippet:String(entry.snippet||"").slice(0,140)
            })
            added=true
        }
        store.setVaultState(dailyFavoritesKey(),JSON.stringify(cur))
        favRevision++
        if(kind==="row"&&sourceLine>=0){
            const rf=rowFavorites(partId)
            const nextRf=added?(rf.includes(sourceLine)?rf:rf.concat([sourceLine])):rf.filter(x=>x!==sourceLine)
            store.setVaultState(rowFavKey(partId),JSON.stringify(nextRf))
            rowFavRevision++
        }
        notify(added?"已加入今日收藏":"已取消收藏")
        return added
    }
    function openFavorite(entry){
        if(!entry||!entry.partId)return
        favoritesOpen=false;catalog=false;drawer=false
        const applyTarget=()=>{
            const p=(dataSet.items||[]).find(v=>v.id===entry.partId)
            if(p){
                win.edit(p)
                Qt.callLater(()=>{
                    if(entry.kind==="sheet"&&entry.sheetKey&&editor.openSheetKey)editor.openSheetKey(entry.sheetKey)
                    else if(entry.kind==="row"&&entry.sourceLine>=0&&editor.revealSheetLine)editor.revealSheetLine(entry.sourceLine)
                })
            }else if(entry.docId){
                side.go(entry.docId,entry.partId)
                Qt.callLater(()=>{
                    if(entry.kind==="sheet"&&entry.sheetKey&&editor.openSheetKey)editor.openSheetKey(entry.sheetKey)
                    else if(entry.kind==="row"&&entry.sourceLine>=0&&editor.revealSheetLine)editor.revealSheetLine(entry.sourceLine)
                })
            }
        }
        if(entry.docId&&entry.docId!==dataSet.id){
            side.go(entry.docId,entry.partId)
            Qt.callLater(()=>{
                if(entry.kind==="sheet"&&entry.sheetKey&&editor.openSheetKey)editor.openSheetKey(entry.sheetKey)
                else if(entry.kind==="row"&&entry.sourceLine>=0&&editor.revealSheetLine)editor.revealSheetLine(entry.sourceLine)
            })
        }else{
            applyTarget()
        }
    }
    function showPinPreview(text,ownerItem,pt){
        if(!String(text||"").trim()||!ownerItem){hidePinPreview();return}
        const loc=ownerItem.mapToItem(win.contentItem,pt.x,pt.y)
        pinPreview.owner=ownerItem
        pinPreview.bodyText=String(text)
        pinPreview.anchorPoint=loc
    }
    function hidePinPreview(ownerItem){
        if(!ownerItem||pinPreview.owner===ownerItem)pinPreview.owner=null
    }
    function showAutoLinkHint(targetTitle,ownerItem,pt,source,reason){
        if(!targetTitle||!ownerItem){hideAutoLinkHint();return}
        const loc=ownerItem.mapToItem(win.contentItem,pt.x,pt.y)
        autoLinkHint.owner=ownerItem
        autoLinkHint.targetTitle=String(targetTitle)
        autoLinkHint.isAi=(String(source||"")==="ai")
        autoLinkHint.reasonText=String(reason||"")
        autoLinkHint.anchorPoint=loc
    }
    function hideAutoLinkHint(ownerItem){
        if(!ownerItem||autoLinkHint.owner===ownerItem)autoLinkHint.owner=null
    }
    property string studyMode:"stem"
    function setStudyMode(m){
        if(m!=="stem"&&m!=="humanities")m="stem"
        studyMode=m
        if(!testing)views.setValue("study-"+dataSet.id,m)
    }
    function restoreStudyMode(){studyMode=testing?"stem":String(views.value("study-"+dataSet.id,"stem"))}
    readonly property real dockWidth:study.visible&&study.docked?study.width:searchPane.visible&&searchPane.docked?searchPane.width:0
    function hideSidePanels(){
        if(study.visible)study.close()
        if(searchPane.visible)searchPane.close()
    }
    function findInLibrary(){
        if(searchPane.visible){searchPane.close();return}
        if(!overlaySide&&!drawer){searchPane.show();return}
        if(study.visible)study.close()
        keyboardRail=true;folded=false;drawer=overlaySide
        afterPage(()=>{side.search();keyboardRail=false})
    }
    function goToPaper(){
        catalog=false;favoritesOpen=false;drawer=false
        if(!dataSet.pdf?.path){pdfDialog.open();return}
        if(detached){pdfWindow.raise();pdfWindow.requestActivate();return}
        if(!solo&&reader.visible){hidePaper();return}
        advanced=false;manuscript=false;reading.quiet=false;main.boardOnly=false
        if(!editor.pageOpen)reader.forceActiveFocus()
    }
    function hidePaper(){
        if(mode===1)manuscript=true
        else {advanced=true;manuscript=false}
    }
    function showView(next){
        if(catalog)catalog=false
        if(favoritesOpen)favoritesOpen=false
        navTrail=[]
        if(manuscript&&next!==1){
            manuscript=false;advanced=true
            if(!testing){
                const st=views.value("canvas-"+dataSet.id,"")
                if(st==="scatter"||st==="graph"){graph=true;scatter=false}
            }
            board.reset()
        }
        mode=next
        if(next===0)board.forceActiveFocus()
    }
    property real ratio: 0.491
    property int bar: !narrow&&height<=870?50:56
    readonly property bool narrow: width<=800
    readonly property bool overlaySide: width<(manuscript?651:1100)
    property bool detached:false
    readonly property bool solo: reading.quiet||detached||advanced||manuscript||!dataSet.pdf?.path
    // ——— 滑出式长条重排抽屉 + 顺次快切（Alt+↑ / Alt+↓） ———
    property bool stripDrawerOpen: false
    property bool stripDrawerPinned: false
    readonly property bool stripDrawerVisible: !testing && win.pdfSideBySide && !win.dataSet.concept && (stripDrawerOpen || stripDrawerPinned)
    readonly property real stripPinnedWidth: (!testing && win.pdfSideBySide && !win.dataSet.concept && stripDrawerPinned) ? 272 : 0
    Timer {
        id: stripHoverOpenTimer; interval: 160
        onTriggered: if (win.pdfSideBySide && !win.dataSet.concept) win.stripDrawerOpen = true
    }
    Timer {
        id: stripHoverCloseTimer; interval: 260
        onTriggered: if (!win.stripDrawerPinned && !(typeof strip !== "undefined" && strip && strip.dragging)) win.stripDrawerOpen = false
    }
    function stripOrderedCardIds() {
        const items = win.dataSet.items || []
        const byId = Object.create(null)
        for (let i = 0; i < items.length; i++) {
            const p = items[i]
            if (p && p.id && !p.reference) byId[p.id] = p
        }
        const rank = win.stripRank()
        const out = []
        const seen = Object.create(null)
        const rankedIds = Object.keys(rank).filter(id => !!byId[id])
        rankedIds.sort((a, b) => rank[a] - rank[b])
        for (let j = 0; j < rankedIds.length; j++) {
            const id = rankedIds[j]
            if (!seen[id]) { seen[id] = true; out.push(id) }
        }
        for (let k = 0; k < items.length; k++) {
            const p = items[k]
            if (p && p.id && !p.reference && !seen[p.id]) {
                seen[p.id] = true; out.push(p.id)
            }
        }
        return out
    }
    function stepStripFragment(delta) {
        if (testing || !editor.pageOpen || editor.external) return
        const ids = stripOrderedCardIds()
        if (ids.length < 2) return
        const curIdx = ids.indexOf(editor.pid)
        let nextIdx = curIdx < 0 ? 0 : (curIdx + delta)
        if (nextIdx < 0) nextIdx = ids.length - 1
        else if (nextIdx >= ids.length) nextIdx = 0
        const target = (win.dataSet.items || []).find(p => p && p.id === ids[nextIdx])
        if (target) {
            win.edit(target)
            if (typeof strip !== "undefined" && strip) strip.selected = target.id
            win.notify("已切换至 " + (nextIdx + 1) + "/" + ids.length + "：" + (target.title || "无标题"))
        }
    }
    Shortcut { sequence: "Alt+Up"; enabled: !testing && editor.pageOpen && !editor.external && !editor.composing; onActivated: win.stepStripFragment(-1) }
    Shortcut { sequence: "Alt+Down"; enabled: !testing && editor.pageOpen && !editor.external && !editor.composing; onActivated: win.stepStripFragment(1) }

    onDataSetChanged:{if(ready)clearPreview();if(!dataSet.pdf?.path)detached=false;if(ready&&dataSet.id!==fragmentDocId){fragmentDocId=dataSet.id;openFragmentTabs=[];stripDrawerOpen=false;closeAllFragmentWindows(true)}if(ready&&pet.online)sendFocus.restart();restoreStudyMode()}
    Window{
        id:pdfWindow;title:"原文   "+(win.dataSet.pdf?.label||"")
        palette:win.palette
        objectName:"independentPdf"
        transientParent:null
        width:760;height:940
        onVisibleChanged: if(visible)Qt.callLater(()=>win.syncWindowChrome(pdfWindow))
        Shortcut{sequence:"Ctrl+Shift+P";enabled:win.detached;onActivated:win.detached=false}
        Shortcut{sequence:"Ctrl+Shift+A";enabled:win.detached&&!testing&&win.ready;onActivated:aiSidebar.expanded=!aiSidebar.expanded}
        Shortcut{sequence:"F11";enabled:pdfWindow.active&&!testing;onActivated:win.pdfPlacement.toggle()}
        Shortcut{sequence:"Ctrl+Return";enabled:win.detached&&win.free&&!!reader.selection;onActivated:reader.capture()}
        minimumWidth:360;minimumHeight:440;color:win.bed
        onClosing:e=>{
            // Redock a live reader. During application quit Qt also sends Close
            // to previously shown, hidden windows. Vetoing that cancels quit.
            if(win.detached&&win.visible&&pdfWindow.visible){
                e.accepted=false
                win.detached=false
            }else e.accepted=true
        }
    }
    readonly property color surface:dark?"#2b2b2b":"#ffffff"
    readonly property color soft:dark?"#333333":"#f2f3f1"
    readonly property color writerInk:dark?"#dedede":"#252826"
    readonly property color writerMuted:dark?"#adadad":"#70736e"
    readonly property color writerLine:dark?"#373737":"#e6e7e4"
    readonly property color sidebar: dark?"#080808":"#efefeb"
    readonly property color tools: dark?"#131313":"#fafaf8"
    readonly property color canvas: dark?"#0e0e0e":"#f5f5f1"
    readonly property color bed: dark?"#171717":"#e6e7e2"
    readonly property color card: dark?"#1b1b1b":"#ffffff"
    readonly property color ink: dark?"#f2f2f2":"#252826"
    readonly property color muted: dark?"#aaaaaa":"#62645f"
    readonly property color graphite: dark?"#ababab":"#555955"
    readonly property color line: dark?"#303030":"#dedfd9"
    readonly property color accent: dark?"#76adff":"#3569bf"
    readonly property color link: dark?accent:"#37675e"
    readonly property color hover: dark?"#343434":"#e5e6e1"
    readonly property color selected: dark?"#152c4c":"#fffefa"
    readonly property var ease: [.22,.75,.22,1,1,1]
    property bool magnet: testing || prefs.magnet
    color:tools
    palette.text: ink; palette.buttonText: ink; palette.windowText: ink; palette.base: card
    palette.window:tools; palette.highlight:accent; palette.button:hover
    palette.placeholderText:muted;palette.highlightedText:dark?"#080808":"#ffffff"
    Settings {id:prefs; category:"reading"; property bool dark:false; property bool magnet:true;property bool reduced:false;property int rowRadius:2;property real spacingScale:1;property int writerWidth:540;property bool writerWide:false
        property int fontSize:14
        property bool defaultFold:false
        property bool sidebarPinned:false
        property bool continuous:false
        property bool knowledgeTray:true
        property bool stripCompact:true
        property bool autoFormula:false
        property string backend:"auto"
        property bool avoidEdges:true
        property bool extension:false
        property bool palette:false
        property bool releasesAtStartup:true
        property bool autoDownloadUpdate:false
        property bool tutorialDismissed:false
        property bool preRelease:true
        property string mirror:""
        property bool hfMirror:false
        property string sheetTemplates:"[]"
        property real doubtOrbX:-1
        property real doubtOrbY:-1
        property real aiOrbX:-1
        property real aiOrbY:-1
        property string aiDockMode:"right"
        property string aiEdgeSide:"right"
        property real aiEdgeY:-1
        property int aiWidth:400
        property real aiFloatX:-1
        property real aiFloatY:-1
        property int aiFloatW:420
        property int aiFloatH:580
        property int aiTab:0
        property bool aiIncludePdf:true
        property string doubtDockMode:"right"
        property string doubtEdgeSide:"right"
        property real doubtEdgeY:-1
        property int doubtWidth:340
        property real doubtFloatX:-1
        property real doubtFloatY:-1
        property int doubtFloatW:350
        property int doubtFloatH:460
        property bool aiAutoLinkOnSave:true
        property bool aiSmartSortEnabled:true
        property bool autoLinkSuggest:true
        property real graphFisheyeStrength:0.32
        property real graphMouseInfluence:0.20
    }
    property string frontSidebar: "ai"
    function claimDockSide(who, side) {
        if (who === "ai" && doubtSidebar.expanded) {
            doubtSidebar.expanded = false
        } else if (who === "doubt" && aiSidebar.expanded) {
            aiSidebar.expanded = false
        }
    }
    readonly property bool pdfSideBySide: !testing && !detached && !solo && !narrow && editor.pageOpen
    readonly property bool assistantCanDock: !testing && ready && (width - rail >= 780)
    readonly property real pdfAiLeftInset: (!testing && detached && aiSidebar.expanded && aiSidebar.resolvedMode === "left") ? aiSidebar.effectiveDockWidth : 0
    readonly property real pdfAiRightInset: (!testing && detached && aiSidebar.expanded && aiSidebar.resolvedMode === "right") ? aiSidebar.effectiveDockWidth : 0
    readonly property real assistantLeftInset: !assistantCanDock ? 0 : (
        (!detached && aiSidebar.expanded && aiSidebar.resolvedMode === "left") ? aiSidebar.effectiveDockWidth :
        ((doubtSidebar.expanded && doubtSidebar.resolvedMode === "left") ? doubtSidebar.effectiveDockWidth : 0))
    readonly property real assistantRightInset: !assistantCanDock ? 0 : (
        (!detached && aiSidebar.expanded && aiSidebar.resolvedMode === "right") ? aiSidebar.effectiveDockWidth :
        ((doubtSidebar.expanded && doubtSidebar.resolvedMode === "right") ? doubtSidebar.effectiveDockWidth : 0))
    function openAiSettings(){optionsPage.tab=13;optionsPage.open()}
    // ——— 换行疑似双链检测（可扩展外部 API 钩子） ———
    property var autoLinkProvider:null
    function registerAutoLinkProvider(fn){
        if(fn!==null&&typeof fn!=="function")return false
        autoLinkProvider=fn
        return true
    }
    function dismissedAutoLinksKey(pid){return "dismissed-autolinks-"+String(pid||"")}
    function dismissedAutoLinks(pid){
        if(testing||!pid)return []
        try{
            const raw=store.vaultState(dismissedAutoLinksKey(pid),"")
            const arr=raw?JSON.parse(raw):[]
            return Array.isArray(arr)?arr:[]
        }catch(e){return []}
    }
    function dismissAutoLink(pid,phrase){
        if(testing||!pid||!phrase)return
        const low=String(phrase).trim().toLowerCase()
        const cur=dismissedAutoLinks(pid)
        if(!cur.includes(low)){
            store.setVaultState(dismissedAutoLinksKey(pid),JSON.stringify(cur.concat([low])))
        }
    }
    function singularPluralVariants(term){
        const low=String(term||"").trim().toLowerCase()
        const out=[low]
        if(/^[a-z][a-z0-9 _-]{1,}$/.test(low)){
            if(low.endsWith("ies")&&low.length>4)out.push(low.slice(0,-3)+"y")
            else if(low.endsWith("y")&&low.length>2&&!/[aeiou]y$/.test(low))out.push(low.slice(0,-1)+"ies")
            if(low.endsWith("es")&&low.length>3)out.push(low.slice(0,-2))
            if(low.endsWith("s")&&low.length>2&&!low.endsWith("ss"))out.push(low.slice(0,-1))
            else if(!low.endsWith("s")){
                out.push(low+"s")
                if(/(?:s|x|z|ch|sh)$/.test(low))out.push(low+"es")
            }
        }
        return out
    }
    function prepareAutoLinkScan(lineText,currentPartId){
        if(testing||!prefs.autoLinkSuggest)return null
        const raw=String(lineText||"")
        if(!raw.trim())return null
        // 屏蔽已有 [[...]]、??...??、$...$、`...` 内容，避免重复标记。
        const stripped=raw.replace(/\[\[[^\]\n]+\]\]|\?\?[^?\n]+?\?\?|\$[^$\n]+\$|`[^`\n]*`/g," ")
        if(!stripped.trim())return null
        return {
            raw:raw,
            stripped:stripped,
            strippedLow:stripped.toLowerCase(),
            partId:String(currentPartId||""),
            dismissed:dismissedAutoLinks(currentPartId),
            frags:store.allFragments()||[],
            cursor:0,
            candidates:[],
            found:[],
            seenPhrase:Object.create(null)
        }
    }
    function stepAutoLinkScan(job,batchSize){
        if(!job||!job.frags)return true
        const limit=Math.min(job.frags.length,job.cursor+(batchSize||25))
        const isWordChar=ch=>!!ch&&/[A-Za-z0-9_]/.test(ch)
        const s=job.stripped,sLow=job.strippedLow,sLen=sLow.length
        const tryMatch=(term,targetTitle,allowPlural)=>{
            const clean=String(term||"").trim()
            if(clean.length<2||/[\[\]#|\r\n]/.test(clean))return
            job.candidates.push({term:clean,targetTitle:targetTitle})
            const vars=allowPlural?singularPluralVariants(clean):[clean.toLowerCase()]
            const isAscii=/^[A-Za-z0-9 _-]+$/.test(clean)
            for(let vi=0;vi<vars.length;vi++){
                const v=vars[vi],vLen=v.length
                if(vLen<2)continue
                let pos=0,matched=false
                while((pos=sLow.indexOf(v,pos))>=0){
                    if(!isAscii||(!isWordChar(pos>0?s[pos-1]:"")&&!isWordChar(pos+vLen<sLen?s[pos+vLen]:""))){
                        const phrase=s.slice(pos,pos+vLen)
                        const key=phrase.toLowerCase()
                        if(!job.dismissed.includes(key)&&!job.seenPhrase[key]){
                            job.seenPhrase[key]=true
                            job.found.push({phrase:phrase,targetTitle:targetTitle})
                        }
                        matched=true
                        break
                    }
                    pos+=1
                }
                if(matched)break
            }
        }
        for(;job.cursor<limit;job.cursor++){
            const f=job.frags[job.cursor]
            if(!f||f.id===job.partId)continue
            const title=String(f.title||"").replace(/\s*[（(][^()（）\[\]#|\r\n]{1,40}[）)]\s*$/g,"").trim()
            if(title)tryMatch(title,f.title||title,true)
            const aliases=f.aliases
            if(aliases&&aliases.length){
                for(let j=0;j<aliases.length;j++)tryMatch(aliases[j],f.title||aliases[j],false)
            }
        }
        return job.cursor>=job.frags.length
    }
    function finishAutoLinkScan(job){
        if(!job)return []
        if(typeof autoLinkProvider==="function"){
            try{
                const extra=autoLinkProvider(job.raw,job.candidates,{partId:job.partId,docId:dataSet.id})
                if(extra&&extra.length){
                    for(let i=0;i<extra.length;i++){
                        const it=extra[i]
                        const ph=String(it?.phrase||"").trim(),tg=String(it?.targetTitle||"").trim()
                        const k=ph.toLowerCase()
                        if(ph&&tg&&!job.dismissed.includes(k)&&!job.seenPhrase[k]){job.seenPhrase[k]=true;job.found.push({phrase:ph,targetTitle:tg})}
                    }
                }
            }catch(e){}
        }
        job.found.sort((a,b)=>b.phrase.length-a.phrase.length)
        return job.found
    }
    function detectSuspectedLinks(lineText,currentPartId){
        try{
            const job=prepareAutoLinkScan(lineText,currentPartId)
            if(!job)return []
            while(!stepAutoLinkScan(job,200)){}
            return finishAutoLinkScan(job)
        }catch(e){return []}
    }
    function openConvertDialog(phrase,field){
        if(editor.pageOpen&&editor.openConvertDialog)editor.openConvertDialog(phrase,field)
    }
    property int doubtRevision:0
    function resolveDoubt(item){
        if(!item||!item.partId||!item.rawToken)return false
        const replaceOnce=(body,tok,plain)=>{
            const s=String(body||"")
            const idx=s.indexOf(tok)
            if(idx<0)return s
            return s.slice(0,idx)+plain+s.slice(idx+tok.length)
        }
        // 1) 若该碎片正在编辑器中打开，直接更新并原地写回。
        if(editor.pageOpen&&editor.pid===item.partId){
            const curBody=editor.bodyText()
            const nextBody=replaceOnce(curBody,item.rawToken,item.phrase)
            if(nextBody!==curBody){
                editor.replaceBodyText(nextBody)
                editor.save(true,true)
                doubtRevision++
                notify("已消除疑问「"+item.phrase+"」")
                return true
            }
        }
        // 2) 切换到目标文档后更新对应碎片正文并保存。
        if(item.docId&&item.docId!==dataSet.id){
            store.select(item.docId)
            updateView()
        }
        const p=(dataSet.items||[]).find(x=>x.id===item.partId)
        if(!p)return false
        const nextBody=replaceOnce(p.body,item.rawToken,item.phrase)
        if(nextBody===p.body)return false
        const ok=store.apply("edit",{id:p.id,title:p.title,body:nextBody,kind:p.kind||"text",color:p.color||"mint",tags:p.tags||[],aliases:p.aliases||[],compareTargets:p.compareTargets||[],live:false})
        if(ok){doubtRevision++;notify("已消除疑问「"+item.phrase+"」")}
        return ok
    }
    property int sheetTplRevision:0
    function syncedToneAt(sceneX){
        if(testing||!operatorScan||!operatorScan.active)return OpMeta.accent(ai.injectionTier,win.dark)
        return Math.abs(sceneX-win.width*0.5)<=operatorScan.waveHalfSpan?operatorScan.nextTone:operatorScan.prevTone
    }
    function syncedLineAt(sceneX){
        if(testing)return win.line
        const scanning=operatorScan&&operatorScan.active
        const tierAtX=scanning?(Math.abs(sceneX-win.width*0.5)<=operatorScan.waveHalfSpan?operatorScan.targetTier:operatorScan.prevTier):ai.injectionTier
        if(tierAtX===0)return win.line
        return Qt.tint(win.line,Qt.alpha(syncedToneAt(sceneX),win.dark?0.28:0.20))
    }
    function readSheetTemplates(){
        const rev=sheetTplRevision
        try{
            const raw=store.vaultState("sheet-templates",prefs.sheetTemplates||"[]")
            const a=JSON.parse(raw||"[]")
            return Array.isArray(a)?a.filter(t=>t&&typeof t.name==="string").map(t=>({
                name:t.name,
                sheets:Array.isArray(t.sheets)?t.sheets.map(String):[],
                persona:typeof t.persona==="string"?t.persona:"",
                slotPrompts:(t.slotPrompts&&typeof t.slotPrompts==="object"&&!Array.isArray(t.slotPrompts))?t.slotPrompts:({})
            })):[]
        }catch(e){return []}
    }
    function writeSheetTemplates(list){
        const raw=JSON.stringify(Array.isArray(list)?list:[])
        store.setVaultState("sheet-templates",raw)
        prefs.sheetTemplates=raw
        sheetTplRevision++
    }
    readonly property var extensions:author.run("install",[prefs.extension])||({})
    property string openPanel:""
    onExtensionsChanged:if(!prefs.extension)openPanel=""
    function invoke(slot,id,sid){
        let response=store.plugin(slot,id,sid||"")
        if(response?.copy)store.copyText(response.copy)
        else if(response)notify(response)
        return response||""
    }
    Connections{
        target:store
        function onOptionsChanged(){if(win.ready){prefs.backend=store.backend;prefs.autoFormula=store.autoPromote;prefs.avoidEdges=store.avoidEdges}}
    }
    property int rowRadius:testing?2:Math.max(0,Math.min(6,prefs.rowRadius))
    onRowRadiusChanged:if(ready&&!testing)prefs.rowRadius=rowRadius
    Settings {id:views;category:store.profile+"/views"}
    property bool ready:false
    function savedMode(id){return testing?(id==="position-reading"?0:1):Number(views.value(id,id==="transformer"?0:1))}
    property var testCanvas:({})
    function restoreCanvas(id){
        const raw=testing?testCanvas[id]:views.value("canvas-"+id,"knowledge")
        // 旧版「散点整理」保存的 scatter 状态在正常界面统一迁移为「关系图」。
        const state=(!testing&&raw==="scatter")?"graph":raw
        scatter=state==="scatter"
        graph=state==="graph"
        advanced=scatter||graph||state==="knowledge"
        stripView=!testing&&views.value("stripView-"+id,"strip")==="strip"
    }
    function switchCanvas(state){
        navTrail=[]
        if(testing)testCanvas[dataSet.id]=state
        else views.setValue("canvas-"+dataSet.id,state)
        restoreCanvas(dataSet.id)
        if(stripView)strip.flushOrder()
        if(!testing){stripView=false;views.setValue("stripView-"+dataSet.id,"canvas")}
        manuscript=false;mode=0;board.reset();board.selected="";board.forceActiveFocus()
    }
    function setBoardView(v){
        if(testing)return
        if(v==="strip"&&dataSet.concept)return
        navTrail=[]
        if(stripView&&v!=="strip")strip.flushOrder()
        stripView=v==="strip"
        if(stripView){mode=0;manuscript=false}
        views.setValue("stripView-"+dataSet.id,stripView?"strip":"canvas")
        Qt.callLater(()=>{if(stripView)strip.forceActiveFocus();else board.forceActiveFocus()})
    }
    Component.onCompleted:{
        if(testing){prefs.writerWide=false;prefs.writerWidth=540;x=-4800;y=0;show()}
        else{
            placement=desktopWindows.attach(win,false)
            pdfPlacement=desktopWindows.attach(pdfWindow,true)
            placement.showOn(null)
            folded=testing?prefs.defaultFold:(!prefs.sidebarPinned||prefs.defaultFold);reader.continuous=prefs.continuous
            store.autoPromote=prefs.autoFormula;store.avoidEdges=prefs.avoidEdges;store.backend=prefs.backend
            if(prefs.releasesAtStartup)services.check(prefs.preRelease,prefs.mirror)
        }
        restoreCanvas(dataSet.id);mode=savedMode(dataSet.id);restoreStudyMode();side.show(dataSet.concept,false);ready=true
        Qt.callLater(win.syncAllWindowChromes)
        Qt.callLater(side.revealCurrent)
        Qt.callLater(()=>{editor.recover();if(wakeRequest.action&&win.free)study.wakeup(wakeRequest.action,wakeRequest)})
        if(!testing&&store.isTutorial&&!prefs.tutorialDismissed)Qt.callLater(()=>tutorialGuide.start(0))
        if(!testing&&dataSet.docs&&dataSet.docs.some(d=>d.concept))Qt.callLater(()=>store.apply("migrateConcepts",{}))
    }
    property string lastNoticeText:""
    function openInteractiveTutorial(resetFresh){
        if(store.openTutorial(!!resetFresh)){
            prefs.tutorialDismissed=false
            win.updateView()
            tutorialGuide.start(0)
        }
    }
    function captureFeedbackContext(){
        const viewLabel = win.mode===1 ? "全页成文"
            : win.mode===2 ? "历史时间线"
            : (win.stripView ? "长条重排" : (win.canvasMode==="graph" ? ("关系图(深度"+win.graphDepth+")") : win.canvasMode==="knowledge" ? "知识梳理" : "自由画布"))
        const pdfPart = (reader.visible && !win.detached) ? (" + PDF第"+(store.reader.page||1)+"页") : (win.detached ? " + 独立PDF窗" : "")
        const docCount = (win.dataSet.docs||[]).length
        const partCount = (win.dataSet.items||[]).length
        const aiDesc = aiSidebar.expanded ? ("展开·"+OpMeta.info(ai.injectionTier).name) : ("收起·"+OpMeta.info(ai.injectionTier).name)
        return {
            view: viewLabel + pdfPart,
            vaultType: (store.isTutorial ? "内置教程库" : "用户笔记库") + " · " + docCount + "文档 / 当前" + partCount + "碎片",
            theme: (win.dark ? "黑蓝" : "纸白") + " · " + win.width + "×" + win.height,
            aiState: aiDesc,
            lastNotice: lastNoticeText
        }
    }
    function openFeedbackBox(){
        const ctx = captureFeedbackContext()
        win.contentItem.grabToImage(function(res){
            const path = store.folder + "/.chenxi/local/feedback-shot.png"
            let saved = ""
            if(res && res.saveToFile(path)) saved = path
            feedbackDialog.openWithCapture(ctx, saved)
        })
    }
    onModeChanged:{if(ready&&pet.online)sendFocus.restart();if(ready&&!testing&&mode!==2)views.setValue(dataSet.id,mode);if(ready)inspector.close()}
    onReducedChanged:if(ready&&!testing)prefs.reduced=reduced
    function syncWindowChrome(w){
        if(testing||!w)return
        const cap=win.dark?"#131313":"#fafaf8"
        const txt=win.dark?"#f2f2f2":"#252826"
        const brd=win.dark?"#262626":"#dedfd9"
        desktopWindows.syncTitleBar(w,win.dark,cap,txt,brd)
    }
    function syncAllWindowChromes(){
        if(testing)return
        syncWindowChrome(win)
        if(pdfWindow&&pdfWindow.visible)syncWindowChrome(pdfWindow)
        if(typeof imageAnnotator!=="undefined"&&imageAnnotator&&imageAnnotator.visible)syncWindowChrome(imageAnnotator)
        for(const fw of fragmentWindows)if(fw.w)syncWindowChrome(fw.w)
    }
    readonly property bool assistantDragging:(!testing)&&(((typeof aiSidebar!=="undefined"&&aiSidebar&&aiSidebar.draggingPanel)||(typeof doubtSidebar!=="undefined"&&doubtSidebar&&doubtSidebar.draggingPanel)))
    function pointOverAssistant(scenePos){
        if(testing||!scenePos)return false
        if(typeof aiSidebar!=="undefined"&&aiSidebar&&aiSidebar.hitTestScene(scenePos))return true
        if(typeof doubtSidebar!=="undefined"&&doubtSidebar&&doubtSidebar.hitTestScene(scenePos))return true
        return false
    }
    onDarkChanged:{if(!testing){prefs.dark=dark;Qt.callLater(win.syncAllWindowChromes)}}
    onMagnetChanged: if(!testing)prefs.magnet=magnet
    onOverlaySideChanged: {drawer=false;sideHoverOpen=false}
    function math(latex,inline,tone){return "image://graphic/"+(inline?"inline/":"math/")+(tone||ink).toString().slice(-6)+"/"+encodeURIComponent(latex)}
    property bool keyboardRail:false
    property bool sideHoverOpen:false
    readonly property bool floatingSide:!testing&&(overlaySide||!prefs.sidebarPinned||(!solo&&!detached))
    readonly property bool sideDrawerOpen:floatingSide&&(drawer||sideHoverOpen)
    function scheduleSideClose(){
        sideOpenTimer.stop()
        if(!testing&&win.sideDrawerOpen&&!edgeHotspotHover.hovered&&!side.pointerInside&&!side.keepOpen)sideCloseTimer.restart()
    }
    function toggleSidebarPin(){
        const next=!prefs.sidebarPinned
        prefs.sidebarPinned=next
        prefs.defaultFold=!next
        sideOpenTimer.stop();sideCloseTimer.stop()
        sideHoverOpen=false;drawer=false
        folded=!next
        if(next)notify("已固定左侧栏")
        else notify("左侧栏已自动隐藏：移至最左边缘滑出")
    }
    Timer{
        id:sideOpenTimer;interval:105
        onTriggered:{
            if(!testing&&win.floatingSide&&!sideDrawerOpen&&!win.canvasOverlayBlocking&&!board.dragging&&!board.wire&&!board.frameDrag&&!split.activeDrag&&!win.assistantDragging&&edgeHotspotHover.hovered){
                sideHoverOpen=true
            }
        }
    }
    Timer{
        id:sideCloseTimer;interval:280
        onTriggered:{
            if(!testing&&win.sideDrawerOpen&&!edgeHotspotHover.hovered&&!side.pointerInside&&!side.keepOpen){
                side.clearSearchFocus()
                sideHoverOpen=false
                drawer=false
            }
        }
    }
    function toggle(keyboard){
        if(reading.quiet)reading.quiet=false
        keyboardRail=!!keyboard
        if(testing){
            if(overlaySide)drawer=!drawer;else folded=!folded
            if(drawer||(!overlaySide&&!folded))Qt.callLater(side.search)
            else board.forceActiveFocus()
            Qt.callLater(()=>keyboardRail=false)
            return
        }
        sideOpenTimer.stop();sideCloseTimer.stop()
        if(overlaySide){
            drawer=false
            sideHoverOpen=!sideHoverOpen
        }
        else if(prefs.sidebarPinned&&win.floatingSide){
            if(sideHoverOpen||drawer){side.clearSearchFocus();sideHoverOpen=false;drawer=false}
            else sideHoverOpen=true
        }
        else if(prefs.sidebarPinned){prefs.sidebarPinned=false;prefs.defaultFold=true;folded=true;sideHoverOpen=false;drawer=false}
        else if(sideHoverOpen||drawer){side.clearSearchFocus();sideHoverOpen=false;drawer=false}
        else sideHoverOpen=true
        if((drawer||sideHoverOpen||(!floatingSide&&!folded))&&keyboardRail)Qt.callLater(side.search)
        else if(!(drawer||sideHoverOpen||(!floatingSide&&!folded)))board.forceActiveFocus()
        Qt.callLater(()=>keyboardRail=false)
    }
    // A reload may keep the same path and document id. A queued gesture still
    // belongs to the original incarnation of that page.
    property int libraryEpoch:0
    function afterPage(action){
        const epoch=libraryEpoch, doc=dataSet.id
        Qt.callLater(()=>{
            if(ready&&epoch===libraryEpoch&&doc===dataSet.id)action()
        })
    }
    // ——— 多碎片窗口：钉住的碎片窗口作为锚点，之后打开的碎片在它左侧的新窗口中打开 ———
    property var fragmentWindows: []
    property int fragmentWindowSeq: 0
    property string fragmentDocId:""
    function pinnedEditor(){
        if(editor.visible&&editor.pageOpen&&editor.pinned)return {ed:editor,w:win}
        for(const e of fragmentWindows)if(e.ed&&e.ed.visible&&e.ed.pinned)return {ed:e.ed,w:e.w}
        return null
    }
    function existingFragmentWindow(pid){
        if(!pid)return null
        if(editor.visible&&editor.pageOpen&&editor.pid===pid)return {ed:editor,w:win}
        for(const e of fragmentWindows)if(e.ed&&e.ed.visible&&e.ed.pid===pid)return {ed:e.ed,w:e.w}
        return null
    }
    function togglePinned(ed){
        const next=!ed.pinned
        if(next){
            if(editor!==ed)editor.pinned=false
            for(const e of fragmentWindows)if(e.ed&&e.ed!==ed)e.ed.pinned=false
        }
        ed.pinned=next
        notify(next?"已钉住：之后打开的碎片将在本窗口左侧打开":"已取消钉住")
    }
    function focusWindow(w){
        if(!w)return
        w.requestActivate();w.raise()
    }
    function openFragmentWindow(p,kind,rect,body,position,anchor,templateSheets){
        if(testing||!anchor)return false
        const have=existingFragmentWindow(p?.id)
        if(have){focusWindow(have.w);return true}
        const host=anchor.w===win?win:anchor.w
        const taken=[]
        for(const e of fragmentWindows)if(e.w)taken.push({x:e.w.x,y:e.w.y,width:e.w.width,height:e.w.height})
        const area=desktopWindows.fragmentLeft(host,560,Math.max(560,Math.min(860,host.height||800)),14,taken)
        if(!area||!area.width)return false
        const w=fragmentWindowComponent.createObject(win.contentItem,{pid:p?.id||"",x:area.x,y:area.y,width:area.width,height:area.height})
        if(!w)return false
        const ed=w.ed
        const entry={id:"fw"+(++fragmentWindowSeq),w:w,ed:ed,closed:false}
        fragmentWindows=fragmentWindows.concat([entry])
        ed.externalDone.connect(()=>win.closeFragmentWindow(entry))
        ed.begin(p,kind||p?.kind||"text",rect,body,position,templateSheets)
        w.requestActivate()
        return true
    }
    function closeFragmentWindow(entry){
        if(!entry||entry.closed)return
        if(entry.w&&entry.w.visible&&!entry.closing)entry.w.close()
        else dropFragmentWindow(entry)
    }
    function dropFragmentWindow(entry){
        if(!entry||entry.closed)return
        entry.closed=true
        fragmentWindows=fragmentWindows.filter(e=>e!==entry)
        if(entry.w)Qt.callLater(()=>{try{entry.w.destroy()}catch(err){}})
    }
    // 文档切换前保存并关闭所有独立碎片窗口；有无法自动保存的窗口时返回 false 阻止切换。
    function finishFragmentWindows(){
        const list=fragmentWindows.slice()
        for(const e of list){
            if(!e.ed||!e.ed.visible){dropFragmentWindow(e);continue}
            if(!e.ed.closeExternal())return false
            if(e.w)e.w.close()
        }
        return true
    }
    function closeAllFragmentWindows(force){
        const list=fragmentWindows.slice()
        for(const e of list){
            if(force){dropFragmentWindow(e);continue}
            if(!e.ed||!e.ed.visible){dropFragmentWindow(e);continue}
            if(e.ed.closeExternal()&&e.w)e.w.close()
        }
        editor.pinned=false
    }
    function openBacklink(entry){
        if(!entry)return
        clearPreview()
        openFragmentAt(entry.docId,entry.id,entry.line!==undefined?entry.line:-1)
    }
    Component{
        id:fragmentWindowComponent
        Window{
            id:fragWin
            objectName:"fragmentWindow"
            visible:true
            width:560;height:800;minimumWidth:360;minimumHeight:440
            color:win.surface
            property string pid:""
            property var ed:fragEditor
            title:((fragEditor.pageOpen&&fragEditor.titleField&&fragEditor.titleField.text)?fragEditor.titleField.text:"碎片")+"  —  嵌念 · Tessera"
            onClosing:e=>{
                const allow=fragEditor.closeExternal()
                e.accepted=allow
            }
            onVisibleChanged:if(!visible){
                const entry=win.fragmentWindows.find(x=>x.w===fragWin)
                if(entry&&!entry.closing){entry.closing=true;win.dropFragmentWindow(entry)}
            }else{
                Qt.callLater(()=>win.syncWindowChrome(fragWin))
            }
            Component.onCompleted:Qt.callLater(()=>win.syncWindowChrome(fragWin))
            Editor{id:fragEditor;host:fragWin}
        }
    }
    function nextWriter(){
        afterPage(()=>{if(free)win.edit(null)})
    }
    // ——— 多碎片标签页（默认主编辑器内标签切换，显式点「弹出独立窗」才新建独立窗口） ———
    property var openFragmentTabs: []
    function registerFragmentTab(part) {
        if (testing || !part || !part.id) return
        const id = String(part.id)
        const docId = String(part.docId || dataSet.id || "")
        const title = String(part.title || part.placementTitle || "无标题").trim() || "无标题"
        const kind = String(part.kind || "text")
        const next = openFragmentTabs.slice()
        const idx = next.findIndex(t => t.id === id)
        if (idx >= 0) {
            next[idx] = { id: id, docId: docId, title: title, kind: kind }
        } else {
            next.push({ id: id, docId: docId, title: title, kind: kind })
            if (next.length > 8) next.shift()
        }
        openFragmentTabs = next
    }
    function activateFragmentTab(tabId) {
        if (!tabId) return
        if (editor.pageOpen && editor.pid === tabId) return
        const p = (dataSet.items || []).find(x => x.id === tabId)
        if (p) {
            editor.begin(p, p.kind || "text")
            registerFragmentTab(p)
        } else {
            closeFragmentTab(tabId)
        }
    }
    function closeFragmentTab(tabId) {
        const next = openFragmentTabs.filter(t => t.id !== tabId)
        openFragmentTabs = next
        if (editor.pageOpen && editor.pid === tabId) {
            if (next.length > 0) {
                const target = next[next.length - 1]
                const p = (dataSet.items || []).find(x => x.id === target.id)
                if (p) editor.begin(p, p.kind || "text")
                else editor.finish()
            } else {
                editor.finish()
            }
        }
    }
    function popoutFragment(part) {
        if (testing || !part || !part.id) return false
        if (editor.pageOpen && editor.pid === part.id) {
            if (!editor.finish()) return false
        }
        return openFragmentWindow(part, part.kind || "text", null, "", null, { w: win, ed: editor }, null)
    }

    // ——— PDF 持久划词标注（类图注：相对坐标 + 原句 + 可编辑批注 + 颜色） ———
    property int pdfAnnRevision: 0
    function pdfAnnotationsMap() {
        const rev = pdfAnnRevision
        if (testing) return Object.create(null)
        try {
            const raw = store.vaultState("pdf-annotations-v1", "{}")
            const obj = raw ? JSON.parse(raw) : null
            return obj && typeof obj === "object" ? obj : Object.create(null)
        } catch (e) { return Object.create(null) }
    }
    function pdfAnnotations(pdfPath, pageFilter) {
        const rev = pdfAnnRevision
        if (testing || !pdfPath) return []
        const all = pdfAnnotationsMap()[String(pdfPath)]
        if (!Array.isArray(all)) return []
        if (pageFilter > 0) return all.filter(a => Number(a.page) === Number(pageFilter))
        return all
    }
    function savePdfAnnotation(pdfPath, ann) {
        if (testing || !pdfPath || !ann) return ""
        const map = Object.assign({}, pdfAnnotationsMap())
        const key = String(pdfPath)
        const list = Array.isArray(map[key]) ? map[key].slice() : []
        const id = String(ann.id || ("pa-" + Date.now() + "-" + Math.floor(Math.random() * 10000)))
        const entry = {
            id: id,
            page: Number(ann.page || 1),
            boxes: Array.isArray(ann.boxes) ? ann.boxes : (ann.rect ? [ann.rect] : []),
            rect: ann.rect || [0, 0, 0, 0],
            quote: String(ann.quote || "").slice(0, 400),
            note: String(ann.note || "").slice(0, 500),
            color: String(ann.color || "yellow"),
            createdAt: ann.createdAt || new Date().toISOString()
        }
        const idx = list.findIndex(x => x && x.id === id)
        if (idx >= 0) list[idx] = entry
        else list.push(entry)
        map[key] = list
        store.setVaultState("pdf-annotations-v1", JSON.stringify(map))
        pdfAnnRevision++
        return id
    }
    function deletePdfAnnotation(pdfPath, annId) {
        if (testing || !pdfPath || !annId) return false
        const map = Object.assign({}, pdfAnnotationsMap())
        const key = String(pdfPath)
        const list = Array.isArray(map[key]) ? map[key].slice() : []
        const next = list.filter(x => x && x.id !== annId)
        if (next.length === list.length) return false
        map[key] = next
        store.setVaultState("pdf-annotations-v1", JSON.stringify(map))
        pdfAnnRevision++
        return true
    }

    function edit(p,kind,rect,body,position,templateSheets){
        if(!navJumping&&navTrail.length)navTrail=[]
        hideSidePanels();catalog=false;favoritesOpen=false;toast.close()
        if(!testing&&p&&p.id&&kind!=="document"&&kind!=="rename"&&!(p&&p.reference)){
            registerFragmentTab(p)
        }
        editor.begin(p,kind||"text",rect,body,position,templateSheets)
    }
    // 外部智能排序接口钩子：后续可接入 AI / 语义 API，返回排序后的卡片 id 数组。
    property var smartSortProvider:null
    function registerSmartSortProvider(fn){
        if(fn!==null&&typeof fn!=="function")return false
        smartSortProvider=fn
        return true
    }
    // 开启 Sheet 模式的碎片，其所有顶层父级 Sheet 头自动视为可统一追踪的 tag。
    function sheetTagsOf(part){
        if(testing||!part||!part.id)return []
        let state=null
        try{
            const raw=store.vaultState("sheets-"+part.id,"")
            state=raw?JSON.parse(raw):null
        }catch(e){return []}
        if(!state||!state.on)return []
        const lines=String(part.body||"").split("\n")
        const nonEmpty=[]
        for(let i=0;i<lines.length;i++){
            const raw=lines[i]
            if(!raw.trim())continue
            const lead=(raw.match(/^[ \t]*/)||[""])[0].replace(/\t/g,"  ").length
            nonEmpty.push({raw:raw,indent:lead})
        }
        const out=[],seen={}
        for(let i=0;i<nonEmpty.length;i++){
            const cur=nonEmpty[i]
            if(cur.indent!==0)continue
            const next=i+1<nonEmpty.length?nonEmpty[i+1]:null
            if(!next||next.indent<=0)continue
            const label=cur.raw.trim().replace(/^(?:[-*+]|\d+\.)\s+/,"").trim()
            if(!label||/^!\[/.test(label)||/^(?:"""+|:::+|：：：+|---+|___+)$/.test(label)||/^\|/.test(label))continue
            const key=label.toLowerCase()
            if(!seen[key]){seen[key]=true;out.push(label)}
        }
        return out
    }
    function displayTitle(rawTitle,aliases){
        const base=String(rawTitle||"")
        const list=Array.isArray(aliases)?aliases.map(a=>String(a||"").trim()).filter(Boolean):[]
        if(!list.length)return base
        const missing=list.filter(a=>!base.includes("("+a+")")&&!base.includes("（"+a+"）"))
        return missing.length?(base+" ("+missing.join(" / ")+")"):base
    }
    // ——— 大纲行右键快捷菜单 & 学习伴侣扩展钩子 ———
    property var rowCompanionActions:[]
    property int rowFavRevision:0
    function registerRowCompanionAction(def){
        if(!def||!def.id||typeof def.run!=="function")return false
        rowCompanionActions=rowCompanionActions.filter(x=>x.id!==def.id).concat([def])
        return true
    }
    function rowFavKey(pid){return "row-favs-"+String(pid||"")}
    function rowFavorites(pid){
        if(testing||!pid)return []
        try{
            const raw=store.vaultState(rowFavKey(pid),"")
            const arr=raw?JSON.parse(raw):[]
            return Array.isArray(arr)?arr:[]
        }catch(e){return []}
    }
    function isRowFavorited(pid,lineIdx){
        const rev=rowFavRevision
        if(testing||!pid||lineIdx<0)return false
        return rowFavorites(pid).includes(lineIdx)
    }
    function toggleRowFavorite(pid,lineIdx){
        if(testing||!pid||lineIdx<0)return false
        const part=(dataSet.items||[]).find(p=>p.id===pid)
        const lines=String(part?.body||"").split("\n")
        const snippet=(lines[lineIdx]||"").trim()
        return toggleFavorite({
            kind:"row",
            docId:dataSet.id,
            docTitle:dataSet.title,
            partId:pid,
            title:part?.title||part?.placementTitle||"未命名碎片",
            sourceLine:lineIdx,
            snippet:snippet
        })
    }
    function createFlashcardFromRow(ctx){
        if(!ctx)return false
        let st=store.study()||{}
        let decks=st.decks||[]
        if(!decks.length){
            if(!store.learn("addDeck",[{name:(dataSet.title||"默认卡组")}]))return false
            st=store.study()||{}
            decks=st.decks||[]
        }
        if(!decks.length)return false
        const deckId=(typeof study!=="undefined"&&study&&study.deck)?study.deck:decks[0].id
        const rowText=String(ctx.text||"").trim()
        const children=String(ctx.childrenText||"").trim()
        const title=String(ctx.title||"").trim()
        const front=children?(title?title+" — "+rowText:rowText):(title||rowText)
        const back=children||rowText
        if(!front){notify("空行无法建立闪卡");return false}
        const ok=store.learn("addFlashcard",[{deckId:deckId,front:front,hint:ctx.docTitle||"",back:back}])
        if(ok){
            if(typeof study!=="undefined"&&study&&study.refresh)study.refresh()
            notify("已建立闪卡")
        }
        return ok
    }
    function rowCompanionMenuItems(ctx){
        const fav=isRowFavorited(ctx?.partId,ctx?.sourceLine??-1)
        const out=[
            {id:"flashcard",label:"建立闪卡",symbol:"clock",run:c=>createFlashcardFromRow(c)},
            {id:"favorite",label:fav?"取消收藏此行":"收藏此行",symbol:fav?"filledStar":"star",run:c=>toggleRowFavorite(c.partId,c.sourceLine)},
            {id:"check",label:ctx?.checked?"取消勾选展示行":"勾选为展示行",symbol:"check",run:c=>{if(c.toggleCheck)c.toggleCheck()}},
            {id:"copyLink",label:"复制此行双链",symbol:"link",run:c=>{
                const clean=String(c.text||"").replace(/[\[\]|]/g," ").trim()
                const token="[["+(c.title||"")+"#L"+((c.sourceLine??0)+1)+"|"+clean+"]]"
                if(typeof store.copyText==="function")store.copyText(token)
                notify("已复制双链")
            }}
        ]
        for(const ext of (rowCompanionActions||[])){
            try{
                if(ext.visible&&!ext.visible(ctx))continue
                out.push({id:ext.id,label:typeof ext.label==="function"?ext.label(ctx):String(ext.label||ext.id),symbol:ext.symbol||"leaf",run:ext.run})
            }catch(e){}
        }
        return out
    }
    function quickCreateLinkedFragment(title,kind,templateSheets){
        const t=String(title||"").trim()
        if(!t)return false
        const k=kind||"text"
        const tpl=Array.isArray(templateSheets)&&templateSheets.length?templateSheets.map(x=>String(x||"").trim()).filter(Boolean):[]
        const body=tpl.length?tpl.map(s=>"- "+s+"\n  - ").join("\n"):""
        if(!store.apply("create",{title:t,body:body,kind:k,color:"mint",tags:[],aliases:[],compareTargets:[]}))return false
        if(tpl.length&&store.created&&!testing){
            store.setVaultState("sheets-"+store.created,JSON.stringify({on:true,tab:tpl[0]}))
        }
        notify("已创建「"+t+"」并建立双链")
        return true
    }
    function createFragment(kind,templateSheets){
        const k=kind||"text"
        const tpl=Array.isArray(templateSheets)&&templateSheets.length?templateSheets:null
        if(editor.pageOpen){
            if(!editor.finish())return
            afterPage(()=>{if(free)win.edit(null,k,null,"",null,tpl)})
            return
        }
        win.edit(null,k,null,"",null,tpl)
    }
    function focusCard(id){
        if(!id)return
        catalog=false
        if(filters.active&&!filtered.some(p=>p.id===id))filters.clear()
        if(stripView&&!dataSet.concept){
            mode=0;manuscript=false;strip.chooseOnly(id,false)
            return
        }
        if(testing&&advanced&&!board.groups.some(g=>g.some(p=>p.id===id)))advanced=false
        mode=0;manuscript=false;board.selected=id
        afterPage(()=>{if(board.selected===id){board.layout();board.locate(id)}})
    }
    function updateView(){catalog=false;filters.clear();titlesOnly=false;inspector.close();side.show(dataSet.concept,false);drawer=false;restoreCanvas(dataSet.id);restoreStudyMode();manuscript=false;board.reset();board.selected="";mode=savedMode(dataSet.id);Qt.callLater(side.revealCurrent)}
    function removeItem(p){
        if(!p)return
        if(!p.reference&&p.usage){notify("此碎片仍有 "+p.usage+" 处引用，请先移除引用");return}
        removal.target=p;removal.open()
    }
    readonly property bool canvasOverlayBlocking:
        optionsPage.visible||searchPane.visible||draftShelf.visible||study.visible||
        (typeof studyOverlay!=="undefined"&&studyOverlay.open)||
        (typeof aiPermissions!=="undefined"&&aiPermissions.visible)||
        (typeof templateWizard!=="undefined"&&templateWizard.visible)||
        (typeof profileWizard!=="undefined"&&profileWizard.visible)||
        inspector.visible||filters.visible||formulaReview.visible||
        connection.visible||vaultPopup.visible||removal.visible||
        more.visible||tierPop.visible||drawer||catalog||favoritesOpen
    readonly property bool free:!searchPane.visible&&!draftShelf.visible&&!optionsPage.visible&&!study.visible&&!(typeof studyOverlay!=="undefined"&&studyOverlay.open)&&!(typeof aiPermissions!=="undefined"&&aiPermissions.visible)&&!(typeof templateWizard!=="undefined"&&templateWizard.visible)&&!(typeof profileWizard!=="undefined"&&profileWizard.visible)&&!inspector.visible&&!filters.visible&&!board.modalOpen&&!drawer&&!conceptPage.editing&&!editor.visible&&fragmentWindows.length===0&&!formulaReview.visible&&!connection.visible&&!vaultPopup.visible&&!removal.visible&&!reader.searching&&!more.visible
    function openAiPermissions(){if(typeof aiPermissions!=="undefined"&&aiPermissions)aiPermissions.open()}
    function openTemplateWizard(targetIdx){if(typeof templateWizard!=="undefined"&&templateWizard)templateWizard.start(targetIdx===undefined?-1:targetIdx)}
    function openProfileWizard(){if(typeof profileWizard!=="undefined"&&profileWizard)profileWizard.start()}
    function conceptFor(url){
        let key=decodeURIComponent(url.slice(6)).split("#")
        let name=key[0].trim(),sheetName=key[1]?.trim()||name
        let doc=dataSet.docs.find(d=>d.concept&&d.title.toLowerCase()===name.toLowerCase())
        let sheet=doc?.sheets.find(s=>s.title.toLowerCase()===sheetName.toLowerCase())
        return {doc:doc,sheet:sheet,name:name,sheetName:sheetName}
    }
    function fragmentFor(url){
        let decoded=decodeURIComponent(url.slice(6))
        let line=-1
        const lm=decoded.match(/#L(\d+)$/i)
        if(lm){line=Math.max(0,parseInt(lm[1],10)-1);decoded=decoded.slice(0,decoded.length-lm[0].length)}
        let name=decoded.split("#")[0].trim()
        if(!name)return null
        let frags=store.allFragments()||[]
        let current=frags.filter(f=>f.docId===dataSet.id)
        const matchName=f=>f.title.toLowerCase()===name.toLowerCase()||(f.aliases||[]).some(a=>a.toLowerCase()===name.toLowerCase())
        let found=current.find(matchName)||frags.find(matchName)||null
        return found?Object.assign({},found,{line:line}):null
    }
    function showSheet(name){
        mode=1;drawer=false;advanced=false;manuscript=false
        conceptPage.activate(name)
    }
    function openFragmentAt(docId,pid,line,fromNav){
        if(fromNav)navJumping=true
        if(docId&&docId!==dataSet.id)side.go(docId,pid)
        else if(pid)focusCard(pid)
        const epoch=libraryEpoch, targetDoc=docId||dataSet.id
        Qt.callLater(()=>{
            try{
                if(!ready||epoch!==libraryEpoch||dataSet.id!==targetDoc)return
                let part=dataSet.items.find(p=>p.id===pid)
                if(!part)return
                editor.hoverLine=line>=0?line:-1
                win.edit(part)
                if(line>=0){
                    Qt.callLater(()=>{
                        if(editor.pageOpen&&editor.pid===pid&&editor.revealSheetLine)editor.revealSheetLine(line)
                    })
                }
            }finally{
                if(fromNav)win.navJumping=false
            }
        })
    }
    function jumpTrail(index){
        const entry=navTrail[index]
        if(!entry)return
        navTrail=index<=0?[]:navTrail.slice(0,index+1)
        navJumping=true
        if(editor.visible&&!editor.finish()){navJumping=false;return}
        const line=(entry.line!==undefined&&entry.line>=0)?entry.line:-1
        openFragmentAt(entry.docId,entry.id,line,true)
        if(line<0&&entry.sheetKey){
            const sk=entry.sheetKey
            Qt.callLater(()=>{if(editor.openSheetKey)editor.openSheetKey(sk)})
        }
    }
    function openLink(url,sourceLine){
        if(String(url||"").startsWith("pdfcite:")){
            const hlId=Number(String(url).slice(8))
            if(hlId>0&&typeof reader!=="undefined"&&reader&&reader.spotlightAiHighlight){
                reader.spotlightAiHighlight(hlId,true,false)
            }
            return
        }
        clearPreview()
        const sourceId=(editor.visible&&editor.pid)?editor.pid:(board.selected||"")
        const srcLine=(sourceLine!==undefined&&sourceLine>=0)?sourceLine:-1
        const srcSheet=(editor.visible&&editor.pid===sourceId&&editor.currentSheetKey)?editor.currentSheetKey():""
        const pinned=!testing?pinnedEditor():null
        // 钉住的碎片窗口在打开链接时保持不动（新碎片会打开在它左侧）。
        const keep=pinned&&editor.visible&&pinned.ed===editor
        const frag=fragmentFor(url)
        if(frag&&!testing){
            navJumping=true
            if((!keep&&editor.visible&&!editor.finish())||conceptPage.editing){navJumping=false;notify("请先保存当前编辑再打开概念");return}
            if(sourceId){
                const source=dataSet.items.find(p=>p.id===sourceId)
                const last=navTrail[navTrail.length-1]
                const lastIsSource=source&&last&&last.docId===dataSet.id&&last.id===source.id
                if(source){
                    const srcEntry={docId:dataSet.id,id:source.id,title:source.title,line:srcLine,sheetKey:srcSheet}
                    if(lastIsSource)navTrail=navTrail.slice(0,-1).concat([srcEntry])
                    else navTrail=navTrail.concat([srcEntry])
                }
            }
            const target={docId:frag.docId,id:frag.id,title:frag.title,line:frag.line}
            const last=navTrail[navTrail.length-1]
            if(last&&last.docId===frag.docId&&last.id===frag.id)navTrail=navTrail.slice(0,-1).concat([target])
            else navTrail=navTrail.concat([target])
            navTrail=navTrail.slice(-12)
            openFragmentAt(frag.docId,frag.id,frag.line,true)
            return
        }
        if((!keep&&editor.visible&&!editor.finish())||conceptPage.editing){notify("请先保存当前编辑再打开概念");return}
        if(frag){
            if(frag.docId===dataSet.id)focusCard(frag.id)
            else side.go(frag.docId,frag.id)
            return
        }
        let result=conceptFor(url)
        if(result.sheet){
            if(result.doc.id!==dataSet.id&&!finishFragmentWindows()){notify("请先保存或关闭其他碎片窗口");return}
            store.select(result.doc.id);updateView();showSheet(result.sheetName);return
        }
        if(!testing){
            // 新建双链目标直接落在当前文档，不再丢进「待整理」。
            if(!store.apply("create",{title:result.name,kind:"concept",body:""}))notify("无法创建碎片："+result.name)
            return
        }
        if(!store.apply("openSheet",{title:result.name,sheet:result.sheetName}))return
        updateView();showSheet(result.sheetName)
    }
    function clearPreview(item){
        if(item&&tip.owner!==item)return
        tip.owner=null
        tipTitle.text="";tipText.text=""
    }
    function previewLink(url,item,pos){
        if(!url){clearPreview(item);return}
        const frag=fragmentFor(url)
        if(frag){
            let p=pos?item.mapToItem(tip.parent,pos.x,pos.y):item.mapToItem(tip.parent,0,0)
            tipTitle.text=frag.title+"   ·   "+frag.docTitle
            tipText.text=(frag.previewLines||[]).slice(0,3).join("\n")||"尚无正文"
            tip.anchorPoint=p
            tip.owner=item
            return
        }
        let r=conceptFor(url)
        if(!r.doc){clearPreview();return}
        let p=pos?item.mapToItem(tip.parent,pos.x,pos.y):item.mapToItem(tip.parent,0,0)
        tipTitle.text=r.name+(r.sheetName!==r.name?"   /   "+r.sheetName:"")
        tipText.text=r.sheet?.body?.split("\n").filter(s=>s.trim()).slice(0,3).join("\n")||"尚无正文"
        tip.anchorPoint=p
        tip.owner=item
    }
    onActiveChanged:if(ready&&!active){clearPreview();editor.flushPage();comparison.close()}
    onWidthChanged:if(ready)clearPreview()
    onHeightChanged:if(ready)clearPreview()
    function notify(message){lastNoticeText=String(message||"");toastText.text=message;toast.open();dismiss.restart()}
    Connections {
        target:store
        function onLibraryChanged(){
            win.libraryEpoch++
            win.hideSidePanels();win.catalog=false;win.favoritesOpen=false
            comparison.close()
            editor.libraryReplaced()
            win.closeAllFragmentWindows(true)
            board.cancel()
            Qt.callLater(editor.recover)
            if(!testing&&win.dataSet.docs&&win.dataSet.docs.some(d=>d.concept))Qt.callLater(()=>store.apply("migrateConcepts",{}))
        }
        function onNotice(message){win.notify(message)}
        function onFailed(message){win.notify(message)}
        function onReveal(placement){if(!searchPane.adding)win.focusCard(placement)}
        function onDiskChanged(){
            // Watcher events are debounced in Session. Check twice so that a
            // newly opened editor or mouse grab cannot lose its working copy.
            if(!win.canRefresh())return
            const folder=store.folder,id=win.dataSet.id
            win.afterPage(()=>{
                if(!win.canRefresh()||folder!==store.folder||id!==win.dataSet.id)return
                if(store.manage("reload","","","")){
                    if(id!==win.dataSet.id)win.updateView()
                    else side.show(win.dataSet.concept,false)
                    win.notify("已载入外部修改")
                }
            })
        }
    }
    function canRefresh(){return store.stale&&ready&&free&&!store.queued&&!board.dragging&&!board.wire&&!board.frameDrag&&!split.activeDrag&&!pdfDialog.visible&&!exportDialog.visible}
    FileDialog { id:pdfDialog; nameFilters:["PDF (*.pdf)"];onAccepted: {store.attach(selectedFile);win.advanced=false;win.manuscript=false;win.drawer=false} }
    FolderDialog {id:exportDialog;title:"选择导出位置，将新建文档文件夹";onAccepted:store.exportNote(selectedFolder,win.plan(win.dataSet.items))}
    function undo(redo){
        if(fragmentWindows.length&&!finishFragmentWindows()){notify("请先保存或关闭其他碎片窗口");return}
        let old=dataSet.id;store.undo(redo);if(old!==dataSet.id)updateView()
    }
    readonly property bool typing:!!activeFocusItem&&activeFocusItem.hasOwnProperty("cursorPosition")
    Shortcut {sequence:"Ctrl+Shift+F";enabled:win.free&&!win.dataSet.concept;onActivated:filters.show()}
    Shortcut {sequence:"Alt+Return";enabled:testing&&win.free&&board.visible&&!!board.selected;onActivated:win.inspect(win.dataSet.items.find(p=>p.id===board.selected))}
    Shortcut {sequence:"Ctrl+Z";enabled:win.free&&!win.typing;onActivated:win.undo(false)}
    Shortcut {sequences:["Ctrl+Y","Ctrl+Shift+Z"];enabled:win.free&&!win.typing;onActivated:win.undo(true)}
    Shortcut {sequence:"Ctrl+N";enabled:win.free;onActivated:if(win.catalog)editor.begin(null,"concept");else win.edit(null)}
    Shortcut {sequence:"N";enabled:win.free&&!win.typing;onActivated:if(win.catalog)editor.begin(null,"concept");else win.edit(null)}
    Shortcut {sequence:"Ctrl+K";enabled:win.free||win.drawer;onActivated:win.findInLibrary()}
    Shortcut {sequence:"Ctrl+\\";enabled:win.free||win.drawer;onActivated:win.toggle(true)}
    Shortcut {sequence:"Ctrl+O";enabled:win.free;onActivated:pdfDialog.open()}
    Shortcut {sequence:"Ctrl+Return";enabled:!win.detached&&win.free&&reader.visible&&!!reader.selection;onActivated:reader.capture()}
    readonly property bool article:mode===1&&!dataSet.concept
    // Animate deliberate fold/unfold actions only. Monitor changes, F11 and
    // window resizes must use the new split immediately for painting and input.
    property real railReveal:folded||reading.quiet?0:1
    readonly property real rail:(testing?overlaySide:floatingSide)?0:railReveal*Math.max(218,Math.min(262,width*.148))
    Behavior on railReveal {enabled:!win.keyboardRail&&!win.reduced;NumberAnimation {duration:185;easing.type:Easing.BezierSpline;easing.bezierCurve:win.ease}}
    Rectangle {z:67;anchors.fill:parent;visible:testing&&drawer&&overlaySide;color:"#40131512";MouseArea{anchors.fill:parent;onClicked:{drawer=false;sideHoverOpen=false}}}
    ConceptCatalog{x:win.rail+win.assistantLeftInset;width:Math.max(1,parent.width-x-win.assistantRightInset);height:parent.height;visible:win.catalog;enabled:!win.drawer;z:4}
    FavoritesView{x:win.rail+win.assistantLeftInset;width:Math.max(1,parent.width-x-win.assistantRightInset);height:parent.height;visible:win.favoritesOpen;enabled:!win.drawer;z:4}
    // Left-edge hotspot & minimal Tessera handle for auto-hide floating library sidebar
    Item {
        id:sideEdgeTrigger
        parent:testing?win.contentItem:Overlay.overlay
        x:0;y:0;width:12;height:parent.height;z:56
        visible:!testing&&win.floatingSide&&!win.sideDrawerOpen&&!reading.quiet&&!win.canvasOverlayBlocking
        HoverHandler{
            id:edgeHotspotHover
            onHoveredChanged:{
                if(hovered&&!board.dragging&&!board.wire&&!board.frameDrag&&!split.activeDrag&&!win.assistantDragging){
                    sideCloseTimer.stop();sideOpenTimer.restart()
                }else{
                    sideOpenTimer.stop();win.scheduleSideClose()
                }
            }
        }
        MouseArea{
            anchors.fill:parent
            acceptedButtons:Qt.LeftButton
            cursorShape:Qt.PointingHandCursor
            onClicked:{
                sideCloseTimer.stop()
                sideOpenTimer.stop()
                win.sideHoverOpen=true
            }
        }
        Rectangle{
            x:0;y:0;width:1;height:parent.height
            color:win.accent
            opacity:edgeHotspotHover.hovered?0.42:0.0
            Behavior on opacity{enabled:!win.reduced;NumberAnimation{duration:160;easing.type:Easing.OutCubic}}
        }
        Rectangle{
            x:0
            y:Math.max(win.bar+32,Math.min(parent.height-96,parent.height*0.38))
            width:edgeHotspotHover.hovered?5:3
            height:edgeHotspotHover.hovered?56:40
            radius:3
            color:edgeHotspotHover.hovered?win.accent:Qt.alpha(win.muted,win.dark?0.34:0.38)
            opacity:edgeHotspotHover.hovered?0.92:0.78
            Behavior on width{enabled:!win.reduced;NumberAnimation{duration:150;easing.type:Easing.OutCubic}}
            Behavior on height{enabled:!win.reduced;NumberAnimation{duration:150;easing.type:Easing.OutCubic}}
            Behavior on opacity{enabled:!win.reduced;NumberAnimation{duration:150;easing.type:Easing.OutCubic}}
        }
    }
    Library {
        id: side
        parent:(!testing&&win.floatingSide)?Overlay.overlay:win.contentItem
        z:(!testing&&win.floatingSide)?57:6
        height:parent.height
        width:win.overlaySide?238:Math.max(228,Math.min(264,win.width*.152))
        x:(testing?win.overlaySide:win.floatingSide)?((testing?win.drawer:win.sideDrawerOpen)?0:-width):win.rail-width
        enabled:(!editor.visible||editor.pageOpen)&&((testing?win.overlaySide:win.floatingSide)?(testing?win.drawer:win.sideDrawerOpen):!win.folded)
        Behavior on x {enabled:(testing?win.overlaySide:win.floatingSide)&&!win.keyboardRail&&!win.reduced; NumberAnimation{duration:195;easing.type:Easing.BezierSpline;easing.bezierCurve:win.ease}}
    }
    Item {
        id: main
        readonly property bool stacked:win.narrow&&!win.solo&&!editor.pageOpen
        property bool boardOnly:false
        onStackedChanged:boardOnly=false
        y:stacked&&boardOnly?-reader.height:0
        Behavior on y{enabled:main.stacked&&!win.reduced;NumberAnimation{duration:185;easing.type:Easing.BezierSpline;easing.bezierCurve:win.ease}}
        x:win.rail+win.assistantLeftInset;width:Math.max(1,parent.width-x-win.dockWidth-win.assistantRightInset);height:parent.height;enabled:!win.catalog&&!win.favoritesOpen&&!(win.drawer&&win.overlaySide)
        Reader {
            id:reader
            parent:win.detached?pdfWindow.contentItem:main
            visible:win.detached||((!testing||!editor.pageOpen)&&!win.solo)
            x:win.detached?win.pdfAiLeftInset:0
            width:win.detached?Math.max(200,pdfWindow.width-win.pdfAiLeftInset-win.pdfAiRightInset):win.narrow?main.width:Math.round((main.width-1)*win.ratio)
            height:win.detached?pdfWindow.height:win.narrow?Math.max(340,Math.min(main.height*.88,900,win.bar+24+(width-24)*1.414)):main.height
        }
        Rectangle {
            visible:(!testing||!editor.pageOpen)&&!win.solo&&!win.narrow
            width:1;x:reader.width;height:main.height;color:win.syncedLineAt(main.x+reader.width);z:4
            Rectangle{width:4;height:34;anchors.centerIn:parent;radius:2;color:split.containsMouse?win.accent:win.muted;opacity:.48}
            MouseArea {
                id:split
                objectName:"splitter"
                property real prev
                property real start
                property bool activeDrag:false
                readonly property real minRatio:testing?.4:.18
                readonly property real maxRatio:testing?.6:.68
                width:10;height:parent.height;anchors.centerIn:parent
                cursorShape:Qt.SplitHCursor;hoverEnabled:true;activeFocusOnTab:true
                onPressed: mouse=>{forceActiveFocus();activeDrag=true;prev=win.ratio;start=mapToItem(main,mouse.x,0).x}
                onPositionChanged: mouse=>{if(activeDrag)win.ratio=Math.max(minRatio,Math.min(maxRatio,prev+(mapToItem(main,mouse.x,0).x-start)/main.width))}
                onReleased:activeDrag=false
                onCanceled:{if(activeDrag)win.ratio=prev;activeDrag=false}
                onDoubleClicked:{win.ratio=.491;activeDrag=false}
                Accessible.role:Accessible.Separator;Accessible.name:"调整原文与画布宽度"
                preventStealing:true
                Keys.onPressed: event=>{
                    if(event.key===Qt.Key_Escape && activeDrag){win.ratio=prev;activeDrag=false}
                    if(event.key===Qt.Key_Home)win.ratio=minRatio
                    if(event.key===Qt.Key_End)win.ratio=maxRatio
                    if(event.key===Qt.Key_Left||event.key===Qt.Key_Right)
                        win.ratio=Math.max(minRatio,Math.min(maxRatio,win.ratio+(event.key===Qt.Key_Left?-1:1)*(event.modifiers&Qt.ShiftModifier?.05:.01)))
                }
            }
        }
        Item {
            id: right
            x:(testing&&editor.pageOpen)||win.solo||win.narrow?0:reader.width+1;y:main.stacked?reader.height:0
            width:parent.width-x;height:main.stacked?parent.height:parent.height-y
            Rectangle {
                width:parent.width;height:win.bar;color:editor.pageOpen&&win.dark?"#242424":win.tools
                Rectangle{
                    anchors.bottom:parent.bottom;width:parent.width;height:1
                    color:win.syncedLineAt(right.x+right.width)
                }
                Row {
                    id:leading;anchors.verticalCenter:parent.verticalCenter;x:width>0?10:0;visible:win.solo&&!editor.pageOpen
                    // 可用标题宽度：不与居中页签/右侧工具重叠（窄宽度下省略号截断）。
                    readonly property real titleLimit:Math.max(0,(right.width-tabs.width)/2-leading.x-74)
                    Tool {symbol:"side";hint:"文库";visible:win.rail===0;onClicked:win.toggle()}
                    Tool {visible:win.advanced&&!win.article&&!tabs.tight&&win.rail>0;symbol:"side";hint:"收起文库";onClicked:win.toggle()}
                    Text {visible:right.width>600&&leading.titleLimit>36;text:win.dataSet.title;font.weight:Font.DemiBold;font.pixelSize:13;width:Math.min(implicitWidth,leading.titleLimit);elide:Text.ElideRight;clip:true;anchors.verticalCenter:parent.verticalCenter;color:win.ink;textFormat:Text.PlainText}
                }
                Rectangle {
                    id:tabs;objectName:"viewTabs";visible:!editor.pageOpen
                    readonly property bool tight:right.width<530
                    x:win.solo?Math.max(leading.x+leading.width+2,Math.round((parent.width-width)/2)):tight?10:22
                    anchors.verticalCenter:parent.verticalCenter
                    height:33;width:tabButtons.width+6;radius:10;color:win.dark?"#242424":"#e9eae6"
                    Rectangle{
                        y:3;height:27;radius:7;color:win.dark?"#3b3b3b":"white"
                        x:3+(win.mode===0?0:first.width+(win.mode===2?second.width:0))
                        width:win.mode===0?first.width:second.width
                        Behavior on x {NumberAnimation{duration:win.reduced?0:175;easing.type:Easing.BezierSpline;easing.bezierCurve:win.ease}}
                        Behavior on width {NumberAnimation{duration:win.reduced?0:175}}
                    }
                    Row {
                        id:tabButtons;x:3;y:3
                        Tool{id:first;objectName:"boardTab";width:tabs.tight?72:85;height:27;text:"碎片画布";size:13;Accessible.checked:win.mode===0;tint:win.mode===0?win.ink:win.muted;onClicked:win.showView(0)}
                        Tool{id:second;objectName:"readingTab";width:tabs.tight?42:59;height:27;text:"成文";size:13;Accessible.checked:win.mode===1;tint:win.mode===1?win.ink:win.muted;onClicked:win.showView(1)}
                        Tool{objectName:"historyTab";width:second.width;height:27;text:"回溯";size:13;Accessible.checked:win.mode===2;tint:win.mode===2?win.ink:win.muted;onClicked:win.showView(2)}
                    }
                }
                Tool{
                    objectName:"stackToggle";visible:main.stacked;inset:right.width<380?3:8;anchors.verticalCenter:parent.verticalCenter
                    x:Math.min(tabs.x+tabs.width+7,Math.max(tabs.x+tabs.width+2,right.width-150))
                    text:right.width<470?"原文":(main.boardOnly?"显示原文":"收起原文");size:13
                    clip:true
                    onClicked:main.boardOnly=!main.boardOnly
                }
                WheelHandler{
                    enabled:main.stacked;target:null;onWheel:e=>{
                        if(e.angleDelta.y)main.boardOnly=e.angleDelta.y<0
                    }
                }
                Row {
                    anchors.verticalCenter:parent.verticalCenter;anchors.right:parent.right;anchors.rightMargin:tabs.tight?8:18;spacing:6

                    Repeater{model:win.extensions.toolbar||[]
                        Tool{visible:right.width>780;text:modelData.title;onClicked:win.invoke("toolbar",modelData.id)}
                    }
                    Tool{objectName:"toggleTools";visible:!editor.pageOpen&&board.compact&&win.mode===0&&!win.stripView;text:"工具";inset:4;size:13
                        hint:board.showTools?"收起画布工具":"显示画布工具";Accessible.checked:board.showTools
                        tint:board.showTools?win.accent:win.ink;fill:board.showTools?win.hover:"transparent"
                        onClicked:board.showTools=!board.showTools}
                    Tool {id:writerNewBtn;visible:editor.pageOpen;objectName:"writerNew";symbol:"plus";text:right.width>430?"新建碎片":"";hint:"新建碎片（悬停选择类型）";inset:12;tint:"#f1f6ff";fill:win.dark?"#2c64bc":"#3469bf"
                        onClicked:{if(!testing&&!win.dataSet.concept)writerNewMenu.showNow();else if(editor.finish())win.nextWriter()}
                        HoverHandler{id:writerNewHover}
                        NewCardMenu{id:writerNewMenu;anchorItem:writerNewBtn;triggerHovered:writerNewHover.hovered;allowHover:!testing&&!win.dataSet.concept&&writerNewBtn.visible}
                    }
                    Tool {id:newCardBtn;visible:!editor.pageOpen;objectName:"newCard";symbol:"plus"
                        fill:win.advanced&&win.mode!==1?(win.dark?"#345e99":"#315f56"):"transparent"
                        tint:win.advanced&&win.mode!==1?"white":win.ink;text:right.width>(win.solo?680:win.narrow?460:395)?(win.dataSet.concept?"新增义项":"新建碎片"):"";hint:win.dataSet.concept?"新增义项":"新建碎片（悬停选择类型）"
                        onClicked:{if(!testing&&!win.dataSet.concept)newCardMenu.showNow();else win.edit(null)}
                        HoverHandler{id:newCardHover}
                        NewCardMenu{id:newCardMenu;anchorItem:newCardBtn;triggerHovered:newCardHover.hovered;allowHover:!testing&&!win.dataSet.concept&&newCardBtn.visible}
                    }
                    Rectangle{visible:!editor.pageOpen&&win.article&&right.width>760;width:1;height:18;y:7;color:win.line}
                    Tool {objectName:"filterButton";visible:!win.dataSet.concept&&(editor.pageOpen||win.article||win.advanced||filters.active||win.titlesOnly||(win.stripView&&win.mode===0))&&right.width>570;text:editor.pageOpen?"筛选":""
                        symbol:"filter";hint:"筛选碎片";tint:filters.active||win.titlesOnly?win.accent:win.ink;onClicked:filters.show()}
                    Tool{objectName:"readNotes";visible:!editor.pageOpen&&win.article&&!reading.quiet&&right.width>670;symbol:"margin";hint:reading.notes?"隐藏旁注":"显示旁注";tint:reading.notes?win.link:win.muted;onClicked:reading.notes=!reading.notes}
                    Tool{objectName:"pageExport";visible:!editor.pageOpen&&win.article&&right.width>830;symbol:"export";hint:"导出文档";onClicked:exportDialog.open()}
                    Tool{objectName:"readFocus";visible:!editor.pageOpen&&win.article&&(right.width>930||reading.quiet);symbol:"fit";hint:reading.quiet?"退出专注阅读":"专注阅读";tint:reading.quiet?win.accent:win.muted;onClicked:reading.quiet=!reading.quiet}
                    Rectangle{
                        id:tierCapsule
                        objectName:"aiTierCapsule"
                        visible:!testing&&win.ready
                        height:28;radius:14
                        width:tierCapRow.implicitWidth+18
                        anchors.verticalCenter:parent.verticalCenter
                        readonly property color liveTone:win.syncedToneAt(win.width-60)
                        color:tierPop.visible?Qt.alpha(liveTone,win.dark?0.18:0.12):(tierHover.hovered?Qt.alpha(liveTone,win.dark?0.12:0.07):win.soft)
                        border.width:1
                        border.color:tierPop.visible||ai.busy?liveTone:(tierHover.hovered?Qt.alpha(liveTone,0.55):win.syncedLineAt(win.width-60))
                        Behavior on color{enabled:!win.reduced;ColorAnimation{duration:140}}
                        Behavior on border.color{enabled:!win.reduced;ColorAnimation{duration:140}}
                        Rectangle{
                            anchors.fill:parent;anchors.margins:-1;radius:parent.radius+1
                            color:"transparent";border.width:1;border.color:tierCapsule.liveTone
                            visible:ai.busy&&!win.reduced
                            SequentialAnimation on opacity{
                                running:ai.busy&&!win.reduced;loops:Animation.Infinite
                                NumberAnimation{from:0.75;to:0.12;duration:720;easing.type:Easing.InOutSine}
                                NumberAnimation{from:0.12;to:0.75;duration:720;easing.type:Easing.InOutSine}
                            }
                        }
                        Row{
                            id:tierCapRow;anchors.centerIn:parent;spacing:6
                            OperatorEmblem{
                                size:16;tier:ai.injectionTier
                                strokeColor:ai.injectionTier===0?win.muted:tierCapsule.liveTone
                                anchors.verticalCenter:parent.verticalCenter
                            }
                            Text{
                                visible:right.width>=520
                                text:OpMeta.info(ai.injectionTier).name
                                font.pixelSize:11;font.weight:Font.DemiBold;font.letterSpacing:0.4
                                color:ai.injectionTier===0?win.muted:tierCapsule.liveTone
                                anchors.verticalCenter:parent.verticalCenter
                                textFormat:Text.PlainText
                            }
                            // 4 枚 45° 微菱形刻度点（替代手机信号格）
                            Row{
                                anchors.verticalCenter:parent.verticalCenter;spacing:4
                                Repeater{
                                    model:[1,2,3,4]
                                    Rectangle{
                                        width:4.5;height:4.5;rotation:45
                                        anchors.verticalCenter:parent.verticalCenter
                                        color:ai.injectionTier>=modelData?tierCapsule.liveTone:"transparent"
                                        border.width:1
                                        border.color:ai.injectionTier>=modelData?tierCapsule.liveTone:Qt.alpha(win.muted,0.42)
                                    }
                                }
                            }
                        }
                        MouseArea{
                            anchors.fill:parent;cursorShape:Qt.PointingHandCursor
                            onClicked:tierPop.visible?tierPop.close():tierPop.open()
                        }
                        ToolTip.visible:tierHover.hovered&&!tierPop.visible;ToolTip.delay:220
                        ToolTip.text:"AI 介入等级："+OpMeta.info(ai.injectionTier).name+" · "+OpMeta.info(ai.injectionTier).zhRole+"\n今日 Token："+ai.todayTotalTokens
                        HoverHandler{id:tierHover}
                    }
                    Rectangle {
                        id: feedbackPill
                        objectName: "feedbackPill"
                        visible: !testing
                        height: 26; width: fbRow.implicitWidth + 18; radius: 13; y: 1
                        gradient: Gradient {
                            orientation: Gradient.Horizontal
                            GradientStop { position: 0.0; color: fbHover.hovered ? "#fb923c" : "#f97316" }
                            GradientStop { position: 1.0; color: fbHover.hovered ? "#f472b6" : "#ec4899" }
                        }
                        border.width: 1
                        border.color: Qt.alpha("#ffffff", 0.35)
                        Row {
                            id: fbRow
                            anchors.centerIn: parent
                            spacing: 4
                            Text { text: "✉"; font.pixelSize: 12; color: "#ffffff"; anchors.verticalCenter: parent.verticalCenter }
                            Text { text: "意见箱"; font.pixelSize: 11; font.bold: true; color: "#ffffff"; anchors.verticalCenter: parent.verticalCenter }
                        }
                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: win.openFeedbackBox()
                        }
                        HoverHandler { id: fbHover }
                        ToolTip.visible: fbHover.hovered; ToolTip.delay: 200
                        ToolTip.text: "随时提意见或报 Bug（自动截取当前画面与非隐私界面状态）"
                    }
                    Tool {
                        id: topAiToggle
                        objectName: "topAiToggle"
                        visible: !testing
                        width: 28; height: 28; inset: 5; steady: true
                        symbol: "star"
                        tint: aiSidebar.expanded ? win.accent : win.muted
                        fill: aiSidebar.expanded ? (win.dark ? "#1e324d" : Qt.alpha(win.accent, 0.14)) : "transparent"
                        hint: aiSidebar.expanded ? "收起 AI 助手 (Ctrl+Shift+A)" : "展开 AI 助手 (Ctrl+Shift+A)"
                        onClicked: {
                            const next = !aiSidebar.expanded
                            if (next) {
                                if (!win.detached) { doubtSidebar.expanded = false; win.frontSidebar = "ai" }
                                else { pdfWindow.raise(); pdfWindow.requestActivate() }
                            }
                            aiSidebar.expanded = next
                        }
                        Rectangle {
                            visible: aiSidebar.pendingProposalCount > 0 && !aiSidebar.expanded
                            width: 7; height: 7; radius: 4; color: "#f59e0b"
                            anchors.right: parent.right; anchors.top: parent.top
                            anchors.rightMargin: 2; anchors.topMargin: 2
                        }
                    }
                    Tool {
                        id: topDoubtToggle
                        objectName: "topDoubtToggle"
                        visible: !testing
                        height: 28; size: 11; inset: 6; steady: true
                        text: doubtSidebar.items.length > 0 ? ("? " + doubtSidebar.items.length) : "?"
                        tint: doubtSidebar.expanded ? (win.dark ? "#fbbf24" : "#b45309") : (doubtSidebar.items.length > 0 ? (win.dark ? "#fbbf24" : "#b45309") : win.muted)
                        fill: doubtSidebar.expanded ? (win.dark ? "#422c0c" : "#fef3c7") : "transparent"
                        hint: doubtSidebar.expanded ? "收起疑似概念列表" : ("疑似概念 (??) · " + doubtSidebar.items.length + " 条")
                        onClicked: {
                            const next = !doubtSidebar.expanded
                            if (next) { aiSidebar.expanded = false; win.frontSidebar = "doubt" }
                            doubtSidebar.expanded = next
                        }
                    }
                    Rectangle{
                        id:saveDot
                        visible:editor.pageOpen;width:6;height:6;radius:3;y:13
                        color:store.stale?"#db8e62":store.pendingSaves>0?"#3b82f6":win.accent
                        ToolTip.visible:saveDotHover.hovered;ToolTip.delay:180
                        ToolTip.text:store.stale?"文件已在外部修改":store.pendingSaves>0?"正在后台保存…":"已同步"
                        HoverHandler{id:saveDotHover}
                        SequentialAnimation on opacity{
                            running:store.pendingSaves>0&&!win.reduced
                            loops:Animation.Infinite
                            NumberAnimation{from:1.0;to:0.28;duration:420;easing.type:Easing.InOutSine}
                            NumberAnimation{from:0.28;to:1.0;duration:420;easing.type:Easing.InOutSine}
                        }
                        onVisibleChanged:if(store.pendingSaves===0)opacity=1.0
                    }
                    Tool {objectName:"more";symbol:"dots";hint:"更多";onClicked:if(!editor.pageOpen||editor.finish())more.open()
                        FolioMenu {
                            id:more;objectName:"pageOptions";x:parent.width-width;y:36
                            FolioOption{heading:true;enabled:false;text:win.dataSet.title}
                            FolioOption{objectName:"renameDoc";symbol:"pencil";text:win.dataSet.concept?"编辑概念信息":"编辑文档信息";onTriggered:editor.begin(null,"rename",null,win.dataSet.title)}
                            FolioOption{objectName:"menuFavorite";symbol:side.favorite(win.dataSet.id)?"filledStar":"star";text:side.favorite(win.dataSet.id)?"取消星标":"添加星标";onTriggered:side.toggleStar(win.dataSet.id)}
                            FolioOption{objectName:"menuSearch";symbol:"search";text:"检索并引用碎片";shortcutLabel:"Ctrl+K";onTriggered:searchPane.show()}
                            FolioOption{objectName:"studyMenu";symbol:"clock";text:"学习伴侣";onTriggered:study.openTab(0)}
                            MenuRule{}
                            FolioMenu{
                                objectName:"viewOptions";title:"画布与视图";symbol:"panels"
                                FolioOption{objectName:"filterMenu";symbol:"filter";text:"筛选与复习";enabled:!win.dataSet.concept;onTriggered:filters.show()}
                                FolioOption{visible:testing;height:visible?implicitHeight:0;objectName:"menuDetails";symbol:"leaf";text:"碎片详情";shortcutLabel:"Alt+Enter";enabled:board.visible&&!!board.selected;onTriggered:win.inspect(win.dataSet.items.find(p=>p.id===board.selected))}
                                FolioOption{objectName:"stripMode";symbol:"segment";text:"长条重排";checkable:true;checked:win.stripView;onTriggered:win.setBoardView(win.stripView?"canvas":"strip")}
                                FolioOption{objectName:"scatterMode";symbol:"scatter";text:"关系图";onTriggered:win.switchCanvas(testing?"scatter":"graph")}
                                FolioOption{objectName:"knowledgeMode";symbol:"concept";text:"知识梳理";onTriggered:win.switchCanvas("knowledge")}
                                FolioOption{symbol:"book";text:"全页成文";onTriggered:{win.manuscript=true;win.mode=1}}
                                FolioOption{visible:win.article&&!reading.quiet;height:visible?implicitHeight:0;symbol:"margin";text:reading.notes?"隐藏旁注":"显示旁注";onTriggered:reading.notes=!reading.notes}
                                FolioOption{visible:win.article;height:visible?implicitHeight:0;symbol:"fit";text:reading.quiet?"退出专注阅读":"专注阅读";onTriggered:reading.quiet=!reading.quiet}
                                MenuRule{}
                                FolioOption{symbol:"expand";text:win.visibility===Window.FullScreen?"退出全屏":"全屏";shortcutLabel:"F11";onTriggered:win.placement.toggle()}
                                FolioOption{symbol:"motion";text:"减少动态效果";checkable:true;checked:win.reduced;onTriggered:win.reduced=!win.reduced}
                            }
                            FolioMenu{
                                objectName:"editOptions";title:"编辑与恢复";symbol:"history"
                                FolioOption{objectName:"menuUndo";symbol:"undo";text:"撤销";shortcutLabel:"Ctrl+Z";enabled:!!win.dataSet.canUndo;onTriggered:win.undo(false)}
                                FolioOption{symbol:"redo";text:"重做";shortcutLabel:"Ctrl+Y";enabled:!!win.dataSet.canRedo;onTriggered:win.undo(true)}
                                FolioOption{visible:draftShelf.supported;height:visible?implicitHeight:0;objectName:"draftMenu";symbol:"history";text:"恢复草稿…";onTriggered:draftShelf.open()}
                                MenuRule{}
                                FolioOption{symbol:"sigma";text:"公式推导键位与扩展";onTriggered:editor.configure()}
                                FolioMenu{
                                    title:"行引用上下文";symbol:"cite"
                                    Repeater{model:7
                                        FolioOption{text:index?"上下各 "+index+" 行":"仅来源行";checkable:true;checked:win.rowRadius===index;onTriggered:win.rowRadius=index}
                                    }
                                }
                                FolioOption{symbol:"link";text:"Chrome 伴读与本地 API";onTriggered:connection.open()}
                            }
                            FolioOption{symbol:"pdf";text:"打开 PDF";shortcutLabel:"Ctrl+O";onTriggered:pdfDialog.open()}
                            FolioOption{objectName:"menuExport";symbol:"export";text:"导出当前文档";onTriggered:exportDialog.open()}
                            MenuRule{}
                            FolioOption{objectName:"menuTheme";symbol:win.dark?"sun":"moon";text:win.dark?"切换纸白":"切换黑蓝";onTriggered:win.dark=!win.dark}
                            FolioOption{objectName:"preferencesMenu";symbol:"settings";text:"偏好设置";shortcutLabel:"Ctrl+,";onTriggered:{optionsPage.tab=0;optionsPage.open()}}
                            FolioOption{objectName:"menuTutorial";symbol:"book";visible:!testing;text:"交互式使用教程";onTriggered:win.openInteractiveTutorial(false)}
                            FolioOption{objectName:"menuFeedback";symbol:"star";visible:!testing;text:"意见箱 · 反馈与建议";onTriggered:win.openFeedbackBox()}
                            FolioOption{objectName:"menuShortcuts";symbol:"keyboard";text:"快捷键帮助";onTriggered:{optionsPage.tab=6;optionsPage.open()}}
                            MenuRule{}
                            FolioOption{objectName:"menuDelete";symbol:"trash";destructive:true;text:win.dataSet.concept?"删除概念…":"删除当前文档…";enabled:win.dataSet.docs.length>1;onTriggered:{removal.target=null;removal.open()}}
                        }
                    }
                }
            }
            readonly property bool historySide:win.mode===2&&win.advanced&&width>810&&!editor.pageOpen&&!timeline.expanded&&!timeline.chosen
            Board {id:board;objectName:"board";y:win.bar;width:Math.max(1,parent.width-(editor.docked?editor.width:0)-(right.historySide?timeline.width:0));height:parent.height-y-(editor.pageOpen?26:0);visible:(win.mode===0&&(!win.stripView||win.dataSet.concept))||right.historySide;enabled:win.mode===0&&(!win.stripView||win.dataSet.concept)}
            Strip {
                id:strip;objectName:"strip"
                parent:win.stripDrawerVisible?stripDrawerSlot:right
                y:win.stripDrawerVisible?0:win.bar
                width:win.stripDrawerVisible?stripDrawerSlot.width:Math.max(1,right.width-(editor.docked?editor.width:0))
                height:win.stripDrawerVisible?stripDrawerSlot.height:(right.height-y-(editor.pageOpen?26:0))
                visible:win.stripDrawerVisible||(win.mode===0&&win.stripView&&!win.dataSet.concept)
                enabled:visible
            }
            Reading {id:reading;objectName:"article";y:win.bar;width:Math.max(1,parent.width-(editor.docked?editor.width:0));height:parent.height-y-(editor.pageOpen?26:0);visible:win.mode===1&&!win.dataSet.concept}
            Timeline {id:timeline;aside:right.historySide;y:win.bar;width:aside?290:parent.width;x:parent.width-width;height:parent.height-y;visible:win.mode===2}
            ConceptPage{id:conceptPage;objectName:"conceptPage";y:win.bar;width:parent.width;height:parent.height-y;visible:testing&&win.mode===1&&win.dataSet.concept}
            IntersectionMatrix{id:intersectionMatrix}
        }
    }
    Filters{id:filters}
    Inspector{id:inspector}
    VaultMenu {id:vaultPopup}
    Paper{
        visible:(store.stale||store.queued>0)&&!editor.visible&&!formulaReview.visible
        z:9;y:win.bar+12;x:win.width-width-14;width:Math.min(win.width-28,310);height:44
        Tool{
            anchors.centerIn:parent;text:store.stale?"文件已在外部修改，查看并重新载入":"本地公式识别中  "+store.queued+" 张"
            tint:win.accent;onClicked:if(store.stale)vaultPopup.open()
        }
    }
    Popup {
        id:removal;modal:true;focus:true;parent:win.contentItem;anchors.centerIn:parent;z:200;property var target:null
        width:Math.min(440,win.width-36);padding:22;background:Paper{lift:true}
        onOpened:cancelRemoval.forceActiveFocus()
        contentItem:Column{
            spacing:14
            Text{width:parent.width;text:"移除「"+(removal.target?.title||win.dataSet.title)+"」？";font.pixelSize:17;font.bold:true;color:win.ink;wrapMode:Text.Wrap;textFormat:Text.PlainText}
            Text{width:parent.width;color:win.muted;wrapMode:Text.Wrap;text:removal.target?(removal.target.reference?"将移除此处的引用和说明，保留原始碎片。":"将移除此碎片及相关连线。"):"将移除当前文档、所属碎片及 "+win.dataSet.affected+" 处引用。可在本次会话中撤销。"}
            Row{spacing:12
                Tool{id:cancelRemoval;text:"取消";onClicked:removal.close()}
                Tool{objectName:"confirmRemoval";text:"确认移除";tint:win.dark?"#ffafa3":"#a1392a";fill:win.hover;onClicked:{
                    let p=removal.target
                    if(store.apply(p?"remove":"removeDocument",{id:p?p.id:win.dataSet.id})){
                        removal.close();if(p){board.selected="";board.forceActiveFocus()}else win.updateView()
                    }
                }}
            }
        }
    }
    OperatorScanOverlay{id:operatorScan}
    Connections{
        target:ai
        function onTierChanged(tier,prevTier){
            if(!testing&&win.ready&&tier!==prevTier)operatorScan.trigger(tier,prevTier)
        }
        function onAgentUiAction(action,payload){
            if(testing||!win.ready)return
            if(action==="open_study_quiz"){
                const fmt=String(payload.formatPref||"mixed")
                const cnt=Math.max(1,Math.min(10,Number(payload.count||4)))
                const mode=String(payload.mode||"doc")
                const pid=String(payload.partId||"")
                const did=String(payload.docId||win.dataSet.id)
                study.quizFormatPref=fmt
                study.reviewSubTab=2
                study.quizLoading=true
                study.quizFinished=false
                study.quizIdx=0
                study.activeQuiz=null
                study.quizStates=({})
                study.lastGrade=null
                study.socraticPrompt=""
                if(payload.fullscreen!==false){
                    studyOverlay.open=true
                }else{
                    study.openTab(0)
                }
                ai.generateStudyQuiz(mode,pid,did,cnt,fmt)
                win.notify("已进入全屏出题界面，正在生成 "+cnt+" 道题目…")
            }else if(action==="navigate_to_fragment"){
                const pid=String(payload.partId||"")
                const did=String(payload.docId||win.dataSet.id)
                const sh=String(payload.sheetTitle||"")
                if(pid){
                    win.openFragmentAt(did,pid,-1)
                    if(sh)Qt.callLater(()=>{if(typeof editor!=="undefined"&&editor&&editor.openSheetKey)editor.openSheetKey(sh)})
                }
            }
        }
    }
    Popup{
        id:tierPop
        parent:Overlay.overlay;z:960;padding:8
        width:Math.min(340,win.width-24)
        closePolicy:Popup.CloseOnEscape|Popup.CloseOnPressOutside
        onAboutToShow:{
            const pt=tierCapsule.mapToItem(win.contentItem,tierCapsule.width-width,tierCapsule.height+8)
            x=Math.max(10,Math.min(win.width-width-10,pt.x))
            y=Math.max(10,Math.min(win.height-height-10,pt.y))
        }
        background:Rectangle{
            radius:11;color:win.surface;border.width:1;border.color:win.line
            Shade{blur:24;rise:7;strength:win.dark?.38:.15}
        }
        contentItem:Column{
            spacing:4
            RowLayout{
                x:6;width:parent.width-12;height:26
                Text{text:"AI 介入等级";font.pixelSize:12;font.bold:true;color:win.ink;Layout.fillWidth:true}
                Text{text:"今日 "+ai.todayTotalTokens+" tok";font.pixelSize:11;color:win.muted;textFormat:Text.PlainText}
            }
            Repeater{
                model:OpMeta.TIERS
                Rectangle{
                    width:parent.width;height:50;radius:8
                    readonly property bool selected:ai.injectionTier===modelData.tier
                    readonly property color tone:OpMeta.accent(modelData.tier,win.dark)
                    color:selected?Qt.alpha(tone,win.dark?0.16:0.09):(rowArea.containsMouse?win.soft:"transparent")
                    border.width:selected?1:0
                    border.color:Qt.alpha(tone,0.48)
                    Rectangle{
                        visible:selected
                        x:3;anchors.verticalCenter:parent.verticalCenter
                        width:3;height:26;radius:1.5;color:tone
                    }
                    RowLayout{
                        anchors.fill:parent;anchors.leftMargin:11;anchors.rightMargin:11;spacing:10
                        OperatorEmblem{
                            Layout.preferredWidth:22;Layout.preferredHeight:22
                            size:22;tier:modelData.tier;strokeColor:selected||rowArea.containsMouse?tone:win.muted
                            scale:rowArea.containsMouse&&!win.reduced?1.12:1.0
                            Behavior on scale{enabled:!win.reduced;NumberAnimation{duration:140;easing.type:Easing.OutCubic}}
                        }
                        Column{
                            Layout.fillWidth:true;spacing:2
                            Row{
                                spacing:6
                                Text{text:modelData.name;font.pixelSize:12;font.bold:true;font.letterSpacing:0.3;color:win.ink;textFormat:Text.PlainText}
                                Text{text:modelData.zhRole;font.pixelSize:11;color:selected?tone:win.muted;textFormat:Text.PlainText}
                            }
                            Text{width:parent.width;elide:Text.ElideRight;text:modelData.shortDesc;font.pixelSize:10;color:win.muted;textFormat:Text.PlainText}
                        }
                        Item{
                            Layout.preferredWidth:34;Layout.preferredHeight:14
                            Text{
                                visible:modelData.tier===0
                                anchors.right:parent.right;anchors.verticalCenter:parent.verticalCenter
                                text:"OFF";font.pixelSize:9;font.bold:true;font.letterSpacing:0.8;color:selected?tone:win.muted
                            }
                            Row{
                                visible:modelData.tier>0
                                anchors.right:parent.right;anchors.verticalCenter:parent.verticalCenter;spacing:4
                                Repeater{
                                    model:modelData.tier
                                    Rectangle{
                                        width:4.5;height:4.5;rotation:45
                                        color:selected?tone:Qt.alpha(tone,0.65)
                                    }
                                }
                            }
                        }
                    }
                    MouseArea{
                        id:rowArea;anchors.fill:parent;hoverEnabled:true;cursorShape:Qt.PointingHandCursor
                        onClicked:{
                            tierPop.close()
                            ai.injectionTier=modelData.tier
                        }
                    }
                }
            }
            Item{width:parent.width;height:5
                Rectangle{width:parent.width;height:1;anchors.bottom:parent.bottom;color:win.line}
            }
            RowLayout{
                x:6;width:parent.width-10
                Text{Layout.fillWidth:true;wrapMode:Text.Wrap;font.pixelSize:10;color:win.muted
                    text:"高档位包含低档全部能力 · 所有写回须核对且可 Ctrl+Z 撤回"}
                Tool{size:11;height:22;inset:6;text:"配置";tint:win.accent;onClicked:{tierPop.close();win.openAiSettings()}}
            }
        }
    }
    DraftShelf{id:draftShelf}
    AiSidebar{id:aiSidebar}
    DoubtSidebar{id:doubtSidebar}
    Shortcut{sequence:"Ctrl+Shift+A";enabled:!testing&&win.ready;onActivated:aiSidebar.expanded=!aiSidebar.expanded}
    Preferences{id:optionsPage}
    AiPermissionsDialog{id:aiPermissions}
    SheetTemplateWizard{id:templateWizard}
    AiProfileWizard{id:profileWizard}
    SheetRefactorDialog{id:sheetRefactorDialog}
    Connections{
        target:ai
        function onSheetRefactorProposed(plan){
            if(typeof sheetRefactorDialog!=="undefined"&&sheetRefactorDialog)sheetRefactorDialog.openPlan(plan)
        }
    }
    Shortcut{sequence:"Ctrl+,";enabled:win.free;onActivated:optionsPage.open()}
    SearchPanel{id:searchPane}
    Study{id:study}
    StudyQuizOverlay{id:studyOverlay}
    Shortcut{sequence:"Ctrl+Shift+L";enabled:win.free;onActivated:study.openTab(0)}
    Paper{
        visible:win.free&&(study.running||!!study.reminder||!!pet.request||study.awaiting)
        z:32;x:win.width-width-12;y:win.bar+12;radius:10;width:Math.min(win.width-24,study.reminder?355:205);height:42
        RowLayout{anchors.fill:parent;anchors.margins:5
            Tool{Layout.fillWidth:true;Layout.minimumWidth:65;tint:win.accent
                text:pet.request?"待确认配对":study.reminder?study.reminder.title.slice(0,7):study.running?"计时  "+Math.floor(study.remaining/60)+":"+String(study.remaining%60).padStart(2,"0"):"回顾目标"
                onClicked:study.openTab(pet.request?3:study.reminder?1:0)}
            Tool{text:"稍后";visible:!!study.reminder;onClicked:study.mutate("snoozeSchedule",[study.reminder.id,10])}
            Tool{text:"完成";visible:!!study.reminder;onClicked:study.mutate("completeSchedule",[study.reminder.id,true])}
        }
    }
    Connections{target:pet;function onChanged(){if(pet.online)sendFocus.restart()}}
    Timer{id:sendFocus;interval:500;onTriggered:if(pet.online)pet.event("context.focus",{documentId:win.dataSet.id,documentTitle:win.dataSet.title,vaultName:store.folder.split("/").pop(),viewMode:win.mode===1?"reading":"canvas"})}
    // 编辑器左缘 14px 悬停/点击触发条（滑出长条重排抽屉，挂载于 Overlay.overlay 避免被 Editor Popup 遮挡）
    Item {
        id: stripEdgeTrigger
        parent: Overlay.overlay
        z: 54
        visible: !testing && win.pdfSideBySide && !win.dataSet.concept && !win.stripDrawerVisible
        x: win.rail + win.assistantLeftInset + reader.width + 1
        y: win.bar
        width: 14
        height: Math.max(20, win.height - win.bar - 26)
        HoverHandler {
            id: stripEdgeHover
            onHoveredChanged: {
                if (hovered) { stripHoverCloseTimer.stop(); stripHoverOpenTimer.restart() }
                else stripHoverOpenTimer.stop()
            }
        }
        MouseArea {
            anchors.fill: parent
            acceptedButtons: Qt.LeftButton
            cursorShape: Qt.PointingHandCursor
            onClicked: {
                stripHoverCloseTimer.stop()
                stripHoverOpenTimer.stop()
                win.stripDrawerOpen = true
            }
        }
        Rectangle {
            anchors.left: parent.left; anchors.verticalCenter: parent.verticalCenter
            width: stripEdgeHover.hovered ? 4 : 2; height: 64; radius: 2
            color: stripEdgeHover.hovered ? win.accent : win.muted
            opacity: stripEdgeHover.hovered ? 0.85 : 0.28
        }
    }
    // 滑出式长条重排抽屉容器（挂载于 Overlay.overlay 高于 Editor Popup、低于 AI/疑问侧栏）
    Rectangle {
        id: stripDrawerHost
        objectName: "stripDrawerHost"
        parent: Overlay.overlay
        z: 55
        visible: win.stripDrawerVisible
        x: win.rail + win.assistantLeftInset + reader.width + 1
        y: win.bar
        width: 272
        height: Math.max(40, win.height - win.bar - 26)
        color: win.canvas
        MouseArea { anchors.fill: parent; acceptedButtons: Qt.AllButtons; onPressed: e => e.accepted = true }
        HoverHandler {
            blocking: true
            onHoveredChanged: {
                if (hovered) stripHoverCloseTimer.stop()
                else if (!win.stripDrawerPinned) stripHoverCloseTimer.restart()
            }
        }
        Rectangle { anchors.right: parent.right; width: 1; height: parent.height; color: win.writerLine; z: 5 }
        Shade { visible: !win.stripDrawerPinned; blur: 20; rise: 4; strength: win.dark ? 0.34 : 0.14 }
        Rectangle {
            width: parent.width; height: 30; color: win.tools; z: 4
            RowLayout {
                anchors.fill: parent; anchors.leftMargin: 10; anchors.rightMargin: 6; spacing: 4
                Text {
                    Layout.fillWidth: true
                    text: "长条重排 · " + (win.dataSet.items || []).filter(p => p && !p.reference).length
                    font.pixelSize: 11; font.bold: true; color: win.ink; textFormat: Text.PlainText
                }
                Tool {
                    width: 24; height: 22; inset: 4; steady: true; symbol: "pin"
                    tint: win.stripDrawerPinned ? win.accent : win.muted
                    fill: win.stripDrawerPinned ? Qt.alpha(win.accent, 0.16) : "transparent"
                    hint: win.stripDrawerPinned ? "取消固定（改为悬停滑出）" : "固定长条抽屉在编辑器左侧"
                    onClicked: win.stripDrawerPinned = !win.stripDrawerPinned
                }
                Tool {
                    width: 24; height: 22; inset: 4; steady: true; symbol: "close"; tint: win.muted
                    hint: "收起长条抽屉"
                    onClicked: { win.stripDrawerPinned = false; win.stripDrawerOpen = false }
                }
            }
            Rectangle { anchors.bottom: parent.bottom; width: parent.width; height: 1; color: win.writerLine }
        }
        Item { id: stripDrawerSlot; anchors.fill: parent; anchors.topMargin: 30; clip: true }
    }
    Rectangle{
        visible:editor.pageOpen;anchors.bottom:parent.bottom;x:win.rail+win.assistantLeftInset+(win.pdfSideBySide?(reader.width+1+win.stripPinnedWidth):0)
        width:Math.max(1,parent.width-x-win.assistantRightInset);height:26;color:win.dark?"#242424":win.tools
        Rectangle{width:parent.width;height:1;color:win.writerLine}
        Text{anchors.right:parent.right;anchors.rightMargin:18;anchors.verticalCenter:parent.verticalCenter
            text:editor.hoverLine>=0?"关联第 "+(editor.hoverLine+1)+" 行":store.pendingSaves>0?"正在后台保存…":store.stale?"源文件有变动":editor.recovered?"待核对草稿":editor.snapshot()!==editor.initial?"正在编辑":"本地工作区";font.pixelSize:11;color:store.pendingSaves>0?win.accent:win.writerMuted}
    }
    Editor {id:editor}
    Connections{
        target:editor
        function onVisibleChanged(){if(!editor.visible){win.stripDrawerOpen=false;if(!win.navJumping&&win.navTrail.length)win.navTrail=[]}}
    }
    FormulaPeek{id:comparison}
    function changeFormula(id,aid,value){
        if(!store.apply("formula",{id:id,attachment:aid,latex:value}))return false
        if(editor.pageOpen&&editor.pid===id)editor.reloadPart()
        return true
    }
    Binding {target:store;property:"interacting";value:(store.autoPromote&&editor.visible)||!!(board.dragging||board.frameDrag||board.wire)}
    Binding {target:gateway;property:"editing";value:editor.visible||fragmentWindows.length>0||conceptPage.editing||formulaReview.visible||inspector.dirty||!!(board.dragging||board.frameDrag||board.wire)}
    Popup {
        id:formulaReview
        parent:win.contentItem;anchors.centerIn:parent;modal:true;focus:true;padding:24;z:200
        width:Math.min(win.width-30,640)
        property string key:""
        closePolicy:dirty?Popup.NoAutoClose:Popup.CloseOnEscape|Popup.CloseOnPressOutside
        property var entries:win.dataSet.items.find(p=>p.id===key)?.formulas||[]
        property string selected:""
        property var attachment:entries.find(a=>a.id===selected)
        property string initial:""
        property bool discard:false
        readonly property bool dirty:visible&&(field.text!==initial||field.inputMethodComposing)
        function fill(){initial=attachment?.candidateLatex||"";field.text=initial;discard=false}
        function review(p,aid){
            if(editor.visible&&(!editor.pageOpen||editor.pid!==p.id||!editor.flushPage()))return
            key=p.id;selected=aid||p.formula.id;fill();open();field.forceActiveFocus()
        }
        onAttachmentChanged:if(visible&&!dirty)fill()
        function resume(p,d){
            const a=p.formulas?.find(t=>t.id===d.attachment&&t.cropAsset===d.crop)
            if(!a||a.candidateLatex!==d.initial&&!(d.initial===""&&!a.candidateLatex))return false
            key=p.id;selected=a.id;fill();open();field.text=d.latex||"";field.forceActiveFocus()
            win.notify("已找回公式校对草稿，请核对后采用")
            return true
        }
        function checkpoint(){
            discard=false
            if(!visible||!attachment)return
            let p=win.dataSet.items.find(t=>t.id===key)
            if(field.text===initial)store.draft({})
            else if(p)editor.checkpoint(p,{mode:"review",attachment:selected,crop:attachment.cropAsset,initial:initial,latex:field.text})
        }
        function cancel(){if(dirty&&!discard)discard=true;else{store.draft({});close()}}
        Shortcut{enabled:formulaReview.dirty;sequence:"Escape";onActivated:formulaReview.cancel()}
        background:Paper{lift:true}
        contentItem:Column {
            spacing:14
            Text{text:"公式校对";font.pixelSize:19;font.bold:true;color:win.ink}
            Picker {
                objectName:"formulaChoice";visible:count>1;width:parent.width
                enabled:!formulaReview.dirty
                model:formulaReview.entries.map((a,i)=>"公式 "+(i+1)+"    第 "+(a.row+1)+" 行")
                currentIndex:formulaReview.entries.findIndex(a=>a.id===formulaReview.selected)
                onActivated:index=>{formulaReview.selected=formulaReview.entries[index].id;formulaReview.fill()}
            }
            Rectangle {
                color:"white";width:parent.width;height:100
                Image{anchors.fill:parent;fillMode:Image.PreserveAspectFit;source:formulaReview.attachment?store.asset(formulaReview.attachment.cropAsset):""}
            }
            InkField {id:field;objectName:"candidate";width:parent.width;placeholderText:"填写或校正 LaTeX，无需 $$";selectByMouse:true;onTextEdited:formulaReview.checkpoint();onTextChanged:if(!activeFocus)cursorPosition=0}
            Image {source:field.text?win.math(field.text):"";width:parent.width;height:96;fillMode:Image.PreserveAspectFit}
            Flow {
                width:parent.width;spacing:6
                Tool{text:"重新识别";visible:store.ocrAvailable&&formulaReview.attachment?.ocrStatus!=="confirmed";enabled:!!formulaReview.attachment&&!formulaReview.dirty&&!store.queued;onClicked:store.recognize(formulaReview.attachment.id)}
                Tool{text:"切回原图";enabled:formulaReview.attachment?.displayMode==="latex"&&!formulaReview.dirty;onClicked:formulaReview.replace("")}
                Tool{objectName:"confirmFormula";text:"采用公式";fill:win.hover;tint:win.accent;enabled:!!formulaReview.attachment&&!!field.text.trim();onClicked:formulaReview.replace(field.text)}
                Tool{text:formulaReview.discard?"放弃修改":"关闭";onClicked:formulaReview.cancel()}
            }
            Text{visible:formulaReview.discard;text:"公式尚未采用。再次按 Esc 可放弃修改。";color:win.muted;wrapMode:Text.Wrap;width:parent.width}
        }
        function replace(value){
            if(attachment&&win.changeFormula(key,attachment.id,value)){store.draft({});close()}
        }
    }
    Popup {
        id:connection;modal:true;focus:true;parent:win.contentItem;anchors.centerIn:parent;z:200
        width:Math.min(500,win.width-36);padding:24
        background:Paper{lift:true}
        contentItem:Column {
            spacing:15
            Text {text:"Chrome 伴读与本地 API";font.pixelSize:18;font.bold:true;color:win.ink}
            Text {width:parent.width;wrapMode:Text.Wrap;color:win.muted
                text:gateway.port?"本机端口  "+gateway.port+"     令牌保存在本机，按库隔离":"开启后，持有令牌的本机程序可读写测试副本。请只将令牌交给可信扩展。"}
            InkField{visible:!!gateway.port;width:parent.width;readOnly:true;selectByMouse:true;text:gateway.token;onActiveFocusChanged:if(activeFocus)selectAll()}
            Text{width:parent.width;wrapMode:Text.Wrap;color:win.muted;text:"开启连续摘录后，网页片段将拼接到当前文档。关闭时，扩展发送的片段会替换剪贴板内容。"}
            Flow{width:parent.width
                Tool{text:"扩展目录";onClicked:Qt.openUrlExternally(gateway.extension())}
                Tool{text:"重置令牌";enabled:!!gateway.port;onClicked:gateway.rotate()}
                Tool{text:"复制令牌";enabled:!!gateway.port;onClicked:store.copyText(gateway.token)}
            }
            Tool{text:win.dataSet.stream?"关闭连续摘录":"开启连续摘录";symbol:"magnet";tint:win.accent;onClicked:store.apply("stream",{value:!win.dataSet.stream})}
            Row {
                spacing:12
                Tool{text:gateway.port?"停止服务":"启动本地服务";fill:win.hover;onClicked:{if(gateway.port)gateway.stop();else if(!gateway.start())win.notify("本地端口不可用")}}
                Tool{text:"完成";onClicked:connection.close()}
            }
        }
    }
    Paper{
        id:trailBar
        parent:win.contentItem;z:950;y:8;height:36;radius:11;lift:true;clip:true
        width:Math.min(trailRow.implicitWidth+28,Math.max(180,win.width-win.rail-28))
        x:win.rail+Math.max(12,(win.width-win.rail-width)/2)
        visible:!testing&&win.navTrail.length>1
        Flickable{
            id:trailScroll
            anchors.fill:parent;anchors.margins:2
            contentWidth:Math.max(width,trailRow.implicitWidth)
            contentHeight:height
            boundsBehavior:Flickable.StopAtBounds
            interactive:trailRow.implicitWidth>width
            Row{
                id:trailRow;height:trailScroll.height;spacing:2
                x:Math.max(0,(trailScroll.contentWidth-trailRow.implicitWidth)/2)
                Glyph{symbol:"brand";width:15;anchors.verticalCenter:parent.verticalCenter}
                Repeater{
                    model:win.navTrail
                    Row{spacing:2
                        TextMetrics{
                            id:crumbMetrics
                            font.pixelSize:13
                            font.weight:index===win.navTrail.length-1?Font.DemiBold:Font.Normal
                            text:modelData.title
                        }
                        Text{visible:index>0;text:"→";color:win.muted;font.pixelSize:13;anchors.verticalCenter:parent.verticalCenter}
                        Tool{
                            text:modelData.title;hint:"返回 "+modelData.title
                            width:Math.min(220,Math.max(48,Math.ceil(crumbMetrics.width)+22));height:26;size:13;aligned:false;inset:7;endInset:7;microMotion:true
                            tint:index===win.navTrail.length-1?win.accent:win.ink
                            fill:index===win.navTrail.length-1?Qt.alpha(win.accent,0.12):"transparent"
                            font.weight:index===win.navTrail.length-1?Font.DemiBold:Font.Normal
                            Accessible.checked:index===win.navTrail.length-1
                            onClicked:if(index<win.navTrail.length-1)win.jumpTrail(index)
                        }
                    }
                }
                Tool{width:24;height:26;text:"×";hint:"清除路径";onClicked:win.navTrail=[]}
            }
        }
    }
    Paper {
        id:tip;objectName:"conceptPreview";parent:Overlay.overlay;z:1001
        property Item owner:null
        property point anchorPoint
        x:Math.max(8,Math.min(win.width-width-8,anchorPoint.x-12))
        y:Math.max(8,Math.min(win.height-height-8,anchorPoint.y>height+26?anchorPoint.y-height-20:anchorPoint.y+24))
        enabled:false;visible:!!owner&&owner.visible
        width:Math.min(win.width-16,312);height:tipText.y+tipText.implicitHeight+15;lift:true
        Text{id:tipTitle;objectName:"conceptPreviewTitle";font.bold:true;elide:Text.ElideRight;x:15;y:13;width:parent.width-30;color:win.link;textFormat:Text.PlainText}
        Text{id:tipText;objectName:"conceptPreviewBody";maximumLineCount:6;elide:Text.ElideRight;x:15;y:tipTitle.y+tipTitle.height+7;width:parent.width-30;color:win.ink;wrapMode:Text.Wrap;textFormat:Text.PlainText}
    }
    ImageAnnotator{id:imageAnnotator}
    Paper {
        id:pinPreview;objectName:"pinPreview";parent:Overlay.overlay;z:1003
        property Item owner:null
        property string bodyText:""
        property point anchorPoint
        x:Math.max(8,Math.min(win.width-width-8,anchorPoint.x-width/2))
        y:Math.max(8,Math.min(win.height-height-8,anchorPoint.y>height+28?anchorPoint.y-height-18:anchorPoint.y+22))
        enabled:false;visible:!!owner&&owner.visible&&!!bodyText
        width:Math.min(win.width-24,420)
        height:pinPreviewContent.height+24
        radius:10;color:win.surface;border.width:1;border.color:win.accent;lift:true
        Content{
            id:pinPreviewContent
            x:14;y:12;width:Math.max(120,parent.width-28)
            body:pinPreview.visible?pinPreview.bodyText:""
            px:14;pageText:true;ink:win.writerInk;allowPeek:false
        }
    }
    Paper {
        id:autoLinkHint;objectName:"autoLinkHint";parent:Overlay.overlay;z:1002
        property Item owner:null
        property string targetTitle:""
        property bool isAi:false
        property string reasonText:""
        property point anchorPoint
        x:Math.max(8,Math.min(win.width-width-8,anchorPoint.x-12))
        y:Math.max(8,Math.min(win.height-height-8,anchorPoint.y>height+24?anchorPoint.y-height-16:anchorPoint.y+22))
        enabled:false;visible:!!owner&&owner.visible&&!!targetTitle
        width:Math.min(win.width-16,Math.max(140,alHintText.implicitWidth+24))
        height:alHintText.implicitHeight+14;lift:true
        Text{
            id:alHintText
            anchors.centerIn:parent
            text:autoLinkHint.targetTitle.startsWith("图注：")
                ?autoLinkHint.targetTitle
                :(autoLinkHint.isAi
                    ?("AI 语义双链 → 「"+autoLinkHint.targetTitle+"」"+(autoLinkHint.reasonText?("（"+autoLinkHint.reasonText+"）"):"")+" · 左键建立 / 右键忽略")
                    :("疑似双链 → 「"+autoLinkHint.targetTitle+"」 · 左键建立 / 右键忽略"))
            font.pixelSize:11
            color:autoLinkHint.isAi?(win.dark?"#c7d2fe":"#3730a3"):(win.dark?"#fed7aa":"#9a3412")
            textFormat:Text.PlainText
        }
    }
    ProSlot {
        id: proOverlaySlot
        parent: win.contentItem
        anchors.fill: parent
        z: 960
        slotName: "mainOverlay"
        slotContext: ({
            edition: capabilities ? capabilities.edition : "community",
            documentId: win.dataSet.id,
            documentTitle: win.dataSet.title,
            dark: win.dark
        })
    }
    Popup{
        id:toast;x:(win.width-width)/2;y:win.height-height-90;width:Math.min(toastText.implicitWidth+24,win.width-32);closePolicy:Popup.NoAutoClose;z:999
        background:Paper {color:win.ink}
        contentItem: Text{id:toastText;color:win.card;padding:8;textFormat:Text.PlainText;wrapMode:Text.Wrap}
        Timer{id:dismiss;interval:3600;onTriggered:toast.close()}
    }
    SplashOverlay { id: splashOverlay; parent: Overlay.overlay; anchors.fill: parent; z: 2000 }
    TutorialGuide { id: tutorialGuide; visible: !testing && (open || exitBarOpen) }
    FeedbackDialog { id: feedbackDialog }
    Connections {
        target: services
        function onUpdateAvailable(ver) {
            if (!testing && prefs.autoDownloadUpdate && services.canAutoUpdate && !services.busy && services.updateState === "available") {
                services.downloadUpdate(prefs.mirror)
            }
        }
    }
}
