import QtQuick
import QtQuick.Controls
FocusScope {
    id:treeRoot
    property var items:[]
    property var input:null
    property int current:0
    property int proposal:-1
    property var folds:[]
    property var selected:[]
    property int origin:-1
    property int dest:-1
    property string placement:""
    property var past:[]
    property var future:[]
    property int editGroup:-1
    // 代码块 / 推导块：正常态直接渲染并可输入；双击进入「源码」态显示围栏与原始文本，
    // 选中别的行或 Esc 退出源码态。
    property string sourceId:""
    property string codeRowFocus:""
    property int recentFocusRow:-1
    property double recentFocusAt:0
    property real recentFocusX:0
    property real recentFocusY:0
    // Sheet 制度：碎片开启后，带子项的顶层行变成顶部的 sheet 标签，标签下方编辑该行子树。
    // 纯展示/编辑态，数据仍是同一份大纲；关闭后即回到平铺（父行与其子项）。
    property bool sheetMode:false
    property string sheetKey:""
    function clear(){
        items=[];current=0;input=null;folds=[];selected=[];past=[];future=[];proposal=-1;editGroup=-1;sourceId="";codeRowFocus="";recentFocusRow=-1;recentFocusAt=0;recentFocusX=0;recentFocusY=0
        rowAutoLinks=({})
        const curPid=hasEditor?String(editPopup.pid||""):""
        if(!curPid||curPid!==scannedPartId){
            clearAutoLinks()
        }
    }
    readonly property bool hasEditor: typeof editPopup !== "undefined" && !!editPopup
    function subtreeEndAt(i){
        const depth=items[i]?.depth||0
        let end=i+1
        while(end<items.length&&(items[end].depth||0)>depth)end++
        return end
    }
    function unitTitle(i){return String(items[i]?.text||"").trim()}
    readonly property var sheetUnits:(function(){
        const list=items||[],out=[]
        for(let i=0;i<list.length;){
            if((list[i].depth||0)!==0){i++;continue}
            let end=i+1
            while(end<list.length&&(list[end].depth||0)>0)end++
            out.push({id:list[i].id,title:unitTitle(i),start:i,end:end,hasChildren:end>i+1})
            i=end
        }
        return out
    })()
    readonly property var sheetList:sheetUnits.filter(u=>u.hasChildren)
    readonly property bool hasOverview:sheetUnits.some(u=>!u.hasChildren)
    readonly property var sheetView:(function(){
        if(!sheetMode)return ({active:false,overview:false,start:-1,end:-1,title:"",ids:[]})
        const units=sheetUnits,sheets=units.filter(u=>u.hasChildren),key=String(sheetKey||"")
        if(key==="__overview__"&&units.some(u=>!u.hasChildren))
            return {active:true,overview:true,start:-1,end:-1,title:"__overview__",ids:units.filter(u=>!u.hasChildren).map(u=>u.id)}
        let hit=sheets.find(s=>s.title.toLowerCase()===key.toLowerCase())
        if(!hit)hit=sheets[0]
        if(!hit)return {active:true,overview:true,start:-1,end:-1,title:"__overview__",ids:units.map(x=>x.id)}
        return {active:true,overview:false,start:hit.start,end:hit.end,title:hit.title,ids:[]}
    })()
    // 拖动 Sheet 标签左右交换位置：整棵顶层子树（父行 + 所有子项）整体搬移。
    function reorderSheet(fromKey,toKey){
        if(!sheetMode||!fromKey||!toKey||fromKey==="__overview__"||toKey==="__overview__")return false
        if(String(fromKey).toLowerCase()===String(toKey).toLowerCase())return false
        const sheets=sheetList
        const fromUnit=sheets.find(s=>s.title.toLowerCase()===String(fromKey).toLowerCase())
        const toUnit=sheets.find(s=>s.title.toLowerCase()===String(toKey).toLowerCase())
        if(!fromUnit||!toUnit)return false
        const list=items.slice()
        const moved=list.splice(fromUnit.start,fromUnit.end-fromUnit.start)
        let insertAt=toUnit.start
        if(fromUnit.start<toUnit.start)insertAt=toUnit.end-moved.length
        insertAt=Math.max(0,Math.min(insertAt,list.length))
        list.splice(insertAt,0,...moved)
        const curTitle=sheetView.active&&!sheetView.overview?sheetView.title.toLowerCase():String(fromKey).toLowerCase()
        let focusIdx=Math.min(insertAt+1,list.length-1)
        for(let i=0;i<list.length;i++){
            if((list[i].depth||0)===0&&unitTitle(i).toLowerCase()===curTitle){
                focusIdx=Math.min(i+1,list.length-1)
                break
            }
        }
        change(list,Math.max(0,focusIdx),0)
        return true
    }
    // 行的展开/收缩状态：行 id 每次解析都会重新生成，因此持久化时用「逐级标题路径」作为稳定键。
    function foldKeyOf(i){
        const norm=s=>String(s||"").trim().replace(/\s+/g," ")
        let idx=i,out=[]
        while(idx>=0){
            const depth=items[idx]?.depth||0,text=norm(items[idx]?.text)
            let same=0
            for(let j=idx-1;j>=0;j--){
                const d=items[j].depth||0
                if(d===depth){if(norm(items[j].text)===text)same++}
                else if(d<depth)break
            }
            out.unshift(text+"#"+same)
            let p=idx-1
            while(p>=0&&(items[p].depth||0)>=depth)p--
            if(p<0)break
            idx=p
        }
        return out.join("/")
    }
    function foldKeys(){
        const out=[]
        for(let i=0;i<items.length;i++)if(folds.includes(items[i].id))out.push(foldKeyOf(i))
        return out
    }
    function applyFoldKeys(keys){
        const want=keys||[],next=[]
        for(let i=0;i<items.length;i++)if(want.includes(foldKeyOf(i)))next.push(items[i].id)
        folds=next
    }
    function defaultFolds(){
        const out=[]
        for(let i=0;i<items.length;i++)if(subtreeEndAt(i)>i+1)out.push(items[i].id)
        return out
    }
    function savedFoldKeys(){
        if(testing||!writer.pageMode||!hasEditor)return null
        const pid=editPopup.pid
        if(!pid)return null
        const raw=store.vaultState("folds-"+pid,"")
        if(raw===""||raw===undefined||raw===null)return null
        try{const a=JSON.parse(raw);return Array.isArray(a)?a:null}catch(e){return null}
    }
    function persistFolds(){
        if(testing||!writer.pageMode||!hasEditor)return
        const pid=editPopup.pid
        if(!pid)return
        store.setVaultState("folds-"+pid,JSON.stringify(foldKeys()))
    }
    // 表格列宽：按「同级序号路径」为键随碎片保存在 views 设置中（表格内容可在正文里修改，列宽不写入 Markdown）。
    function siblingPath(i){
        const out=[]
        let idx=i
        while(idx>=0){
            const depth=items[idx]?.depth||0
            let n=0,p=idx-1
            while(p>=0&&(items[p].depth||0)>=depth){
                if((items[p].depth||0)===depth)n++
                p--
            }
            out.unshift(n)
            idx=p
        }
        return out.join("/")
    }
    function savedTableWidths(i){
        if(testing||!writer.pageMode||!hasEditor)return []
        const pid=editPopup.pid
        if(!pid)return []
        try{
            const raw=store.vaultState("tables-"+pid,"")
            const map=raw?JSON.parse(raw):{}
            const w=map[siblingPath(i)]
            return Array.isArray(w)?w:[]
        }catch(e){return []}
    }
    function saveTableWidths(i,values){
        if(testing||!writer.pageMode||!hasEditor)return
        const pid=editPopup.pid
        if(!pid)return
        try{
            const raw=store.vaultState("tables-"+pid,"")
            const map=raw?JSON.parse(raw):{}
            map[siblingPath(i)]=values
            store.setVaultState("tables-"+pid,JSON.stringify(map))
        }catch(e){}
    }
    // 表格单元格逐一修改后，把新的 Markdown 表格写回当前大纲行（沿用 typing 的撤销分组与自动保存）。
    function tableChanged(i,newText){
        if(i<0||!items[i]||items[i].text===newText)return
        current=i
        typing(i,newText)
    }
    function firstVisible(){
        for(let i=0;i<items.length;i++)if(!hidden(i))return i
        return -1
    }
    function refocus(){
        if(!items.length)return
        if(current<0||current>=items.length||hidden(current)){
            const first=firstVisible()
            focusAt(first>=0?first:0,0)
            return
        }
        focusAt(current)
    }
    function sheetForLine(lineIdx){
        let bestRow=-1,bestLine=-1
        for(let i=0;i<items.length;i++){
            const sl=rowSourceLine(i)
            if(sl<=lineIdx&&sl>=bestLine){bestLine=sl;bestRow=i}
        }
        if(bestRow<0)return ""
        const units=sheetUnits
        for(const u of units){
            if(bestRow>=u.start&&bestRow<u.end)return u.hasChildren?u.title:"__overview__"
        }
        return ""
    }
    function revealRowForLine(lineIdx){
        let bestRow=-1,bestLine=-1
        for(let i=0;i<items.length;i++){
            const sl=rowSourceLine(i)
            if(sl<=lineIdx&&sl>=bestLine){bestLine=sl;bestRow=i}
        }
        if(bestRow>=0){current=bestRow;Qt.callLater(reveal)}
    }
    property var rowAutoLinks:({})
    property var scannedAutoLinks:[]
    property string scannedPartId:""
    property bool aiFilterApplied:false
    property int lastRejectedCount:0
    property var aiSuggestions:[]
    property bool manualAiLinkPending:false
    property bool aiBarOpen:false
    property bool pendingRunAiFilter:false
    property bool pendingForceAiFilter:false
    function clearAutoLinks(){
        autoLinkDebounce.stop()
        pendingRunAiFilter=false
        pendingForceAiFilter=false
        if(typeof ai!=="undefined"&&ai&&ai.cancelAutoLinkScan)ai.cancelAutoLinkScan()
        scannedAutoLinks=[]
        scannedPartId=""
        aiFilterApplied=false
        lastRejectedCount=0
        aiSuggestions=[]
        rowAutoLinks=({})
        aiBarOpen=false
        manualAiLinkPending=false
    }
    function scheduleAutoLinkScan(runAi,forceAi,delayMs){
        if(testing||!prefs.autoLinkSuggest||!hasEditor||!editPopup.pid)return
        pendingRunAiFilter=pendingRunAiFilter||!!runAi
        pendingForceAiFilter=pendingForceAiFilter||!!forceAi
        autoLinkDebounce.interval=(delayMs!==undefined&&delayMs>0)?delayMs:2200
        autoLinkDebounce.restart()
    }
    function triggerUnifiedAutoLinks(forceAi){
        if(testing||!hasEditor||!editPopup.pid)return
        const useAi=!!(ai.configured&&(forceAi||prefs.aiAutoLinkOnSave))
        if(forceAi)manualAiLinkPending=true
        scheduleAutoLinkScan(useAi,!!forceAi,forceAi?120:2200)
    }
    Connections{
        target:prefs
        function onAutoLinkSuggestChanged(){
            if(!prefs.autoLinkSuggest)treeRoot.clearAutoLinks()
        }
    }
    Timer{
        id:autoLinkDebounce
        interval:2200;repeat:false
        onTriggered:{
            if(testing||!prefs.autoLinkSuggest||!treeRoot.hasEditor||!editPopup.pid)return
            const runAi=treeRoot.pendingRunAiFilter&&ai.configured
            const forceAi=treeRoot.pendingForceAiFilter&&runAi
            treeRoot.pendingRunAiFilter=false
            treeRoot.pendingForceAiFilter=false
            const liveBody=(typeof writer!=="undefined"&&writer&&writer.field)?String(writer.field.text||""):""
            ai.scanAutoLinks(editPopup.pid,liveBody,win.dismissedAutoLinks(editPopup.pid),runAi,forceAi,!treeRoot.manualAiLinkPending)
        }
    }
    function rowSheetKey(idx){
        if(!sheetMode||idx<0||idx>=items.length)return ""
        const units=sheetUnits
        for(let u=0;u<units.length;u++){
            if(idx>=units[u].start&&idx<units[u].end)return units[u].hasChildren?units[u].title:"__overview__"
        }
        return ""
    }
    function matchPhraseInProse(rawText,phrase){
        const stripped=String(rawText||"").replace(/\[\[[^\]\n]+\]\]|\?\?[^?\n]+?\?\?|\$[^$\n]+\$|`[^`\n]*`/g," ")
        const strippedLow=stripped.toLowerCase()
        const pLow=String(phrase||"").trim().toLowerCase()
        if(!pLow)return false
        if(strippedLow.indexOf(pLow)>=0)return true
        return strippedLow.replace(/\*\*/g,"").replace(/__/g,"").indexOf(pLow)>=0
    }
    function rebuildRowAutoLinks(){
        if(!prefs.autoLinkSuggest){
            rowAutoLinks=({})
            aiSuggestions=[]
            return
        }
        const pid=hasEditor?String(editPopup.pid||""):""
        if(!pid||scannedPartId!==pid||!Array.isArray(scannedAutoLinks)||!scannedAutoLinks.length){
            rowAutoLinks=({})
            aiSuggestions=[]
            return
        }
        const dismissed=win.dismissedAutoLinks(pid)
        const merged=Object.create(null)
        const suggs=[]
        const seenSug=Object.create(null)

        for(let i=0;i<items.length;i++){
            const row=items[i]
            if(!row||!row.id)continue
            const raw=String(row.text||"")
            if(!raw.trim()||isBlockText(raw)||isTableBlock(raw))continue

            const list=[]
            const seen=Object.create(null)
            const sk=rowSheetKey(i)
            const isVis=!hidden(i)
            for(let hi=0;hi<scannedAutoLinks.length;hi++){
                const h=scannedAutoLinks[hi]
                if(!h||!h.phrase||!h.targetTitle)continue
                const ph=String(h.phrase).trim()
                const tg=String(h.targetTitle).trim()
                const pk=ph.toLowerCase()
                if(!ph||!tg||dismissed.includes(pk)||seen[pk])continue
                if(!matchPhraseInProse(raw,ph))continue
                seen[pk]=true
                const src=String(h.source||"local")
                const rsn=String(h.reason||"")
                list.push({phrase:ph,targetTitle:tg,reason:rsn,source:src})
                const sugKey=pk+"|"+tg.toLowerCase()
                if(!seenSug[sugKey]){
                    seenSug[sugKey]=true
                    suggs.push({
                        rowIndex:i,
                        rowId:row.id,
                        phrase:ph,
                        targetTitle:tg,
                        reason:rsn,
                        source:src,
                        sheetKey:sk,
                        sheetTitle:(sk==="__overview__"?"概览":sk),
                        inCurrentSheet:isVis
                    })
                }
            }
            if(list.length)merged[row.id]=list
        }
        rowAutoLinks=merged
        aiSuggestions=suggs
    }
    function requestManualAiLinks(){
        if(!hasEditor||!editPopup.pid)return
        manualAiLinkPending=true
        win.notify("正在后台扫描并调用 AI 滤除无关撞词…")
        scheduleAutoLinkScan(true,true,80)
    }
    function jumpToAiSuggestion(sug){
        if(!sug)return
        let idx=items.findIndex(r=>r&&r.id===sug.rowId)
        if(idx<0&&sug.rowIndex>=0&&sug.rowIndex<items.length)idx=sug.rowIndex
        if(idx<0)return
        const sk=rowSheetKey(idx)
        if(sheetMode&&sk&&sk!==writer.sheetKey)writer.setSheet(sk)
        Qt.callLater(()=>{
            current=idx
            reveal()
        })
    }
    function applyAiSuggestion(sug){
        if(!sug)return
        let idx=items.findIndex(r=>r&&r.id===sug.rowId)
        if(idx<0&&sug.rowIndex>=0&&sug.rowIndex<items.length)idx=sug.rowIndex
        if(idx<0)return
        applyAutoLink(idx,sug.phrase,sug.targetTitle)
        win.notify("已建立双链 → 「"+sug.targetTitle+"」")
    }
    function applyAllAiSuggestions(){
        const list=aiSuggestions.slice()
        if(!list.length)return
        let applied=0
        const next=items.slice()
        const escRe=x=>x.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")
        for(let s=0;s<list.length;s++){
            const sug=list[s]
            let idx=next.findIndex(r=>r&&r.id===sug.rowId)
            if(idx<0)continue
            const row=next[idx]
            const text=String(row.text||"")
            const phrase=String(sug.phrase||"")
            const targetTitle=String(sug.targetTitle||"")
            const isAscii=/^[A-Za-z0-9 _-]+$/.test(phrase)
            const re=isAscii
                ?new RegExp("(^|[^A-Za-z0-9_])("+escRe(phrase)+")(?![A-Za-z0-9_])","i")
                :new RegExp("("+escRe(phrase)+")","i")
            let replaced=false
            const nextText=text.split(/(\[\[[^\]\n]+\]\]|\?\?[^?\n]+?\?\?|`[^`\n]*`|\$[^$\n]+\$)/g).map((seg,k)=>{
                if(k%2===1||replaced)return seg
                if(isAscii){
                    return seg.replace(re,(full,pre,m)=>{
                        replaced=true
                        return pre+(m.toLowerCase()===targetTitle.toLowerCase()?("[["+targetTitle+"]]"):("[["+targetTitle+"|"+m+"]]"))
                    })
                }
                return seg.replace(re,m=>{
                    replaced=true
                    return m.toLowerCase()===targetTitle.toLowerCase()?("[["+targetTitle+"]]"):("[["+targetTitle+"|"+m+"]]")
                })
            }).join("")
            if(replaced){
                next[idx]=Object.assign({},row,{text:nextText})
                applied++
            }
        }
        if(applied>0){
            change(next,current,0,true)
            scannedAutoLinks=[]
            rebuildRowAutoLinks()
            aiBarOpen=false
            win.notify("已批量建立 "+applied+" 处疑似双链")
        }
    }
    function dismissAiSuggestion(sug){
        if(!sug)return
        if(hasEditor&&editPopup.pid)win.dismissAutoLink(editPopup.pid,sug.phrase)
        const pLow=String(sug.phrase||"").toLowerCase()
        scannedAutoLinks=scannedAutoLinks.filter(x=>String(x?.phrase||"").toLowerCase()!==pLow)
        rebuildRowAutoLinks()
    }
    property bool ctrlHeld:false
    property var selLinkTarget:null
    Timer{
        id:selLinkTimer;interval:140;repeat:false
        onTriggered:{
            const t=treeRoot.selLinkTarget
            if(!t||!t.field||!t.field.activeFocus)return
            if(typeof writer!=="undefined"&&writer&&writer.setSelectionLink)
                writer.setSelectionLink(t.field,t.start,t.end,t.query)
        }
    }
    function scanVisibleRowsAutoLinks(){
        if(testing||!prefs.autoLinkSuggest||!hasEditor||!editPopup.pid)return
        scheduleAutoLinkScan(!!(ai.configured&&prefs.aiAutoLinkOnSave),false,650)
    }
    function applyAutoLink(idx,phrase,targetTitle){
        if(idx<0||idx>=items.length)return
        const row=items[idx],text=String(row.text||"")
        const escRe=x=>x.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")
        const isAscii=/^[A-Za-z0-9 _-]+$/.test(phrase)
        const re=isAscii
            ?new RegExp("(^|[^A-Za-z0-9_])("+escRe(phrase)+")(?![A-Za-z0-9_])","i")
            :new RegExp("("+escRe(phrase)+")","i")
        let replaced=false
        const nextText=text.split(/(\[\[[^\]\n]+\]\]|\?\?[^?\n]+?\?\?|`[^`\n]*`|\$[^$\n]+\$)/g).map((seg,k)=>{
            if(k%2===1||replaced)return seg
            if(isAscii){
                return seg.replace(re,(full,pre,m)=>{
                    replaced=true
                    return pre+(m.toLowerCase()===targetTitle.toLowerCase()?("[["+targetTitle+"]]"):("[["+targetTitle+"|"+m+"]]"))
                })
            }
            return seg.replace(re,m=>{
                replaced=true
                return m.toLowerCase()===targetTitle.toLowerCase()?("[["+targetTitle+"]]"):("[["+targetTitle+"|"+m+"]]")
            })
        }).join("")
        if(replaced){
            const list=items.slice()
            list[idx]=Object.assign({},row,{text:nextText})
            change(list,idx,0,true)
        }
        const pLow=String(phrase||"").toLowerCase()
        scannedAutoLinks=scannedAutoLinks.filter(x=>String(x?.phrase||"").toLowerCase()!==pLow)
        rebuildRowAutoLinks()
    }
    function dismissRowAutoLink(idx,phrase){
        if(idx<0||idx>=items.length)return
        if(hasEditor&&editPopup.pid)win.dismissAutoLink(editPopup.pid,phrase)
        const pLow=String(phrase||"").toLowerCase()
        scannedAutoLinks=scannedAutoLinks.filter(x=>String(x?.phrase||"").toLowerCase()!==pLow)
        rebuildRowAutoLinks()
    }
    Connections{
        target:ai
        function onLocalAutoLinksReady(partId,hits){
            if(!treeRoot.hasEditor||editPopup.pid!==partId||!prefs.autoLinkSuggest)return
            const list=win.toArray(hits)
            treeRoot.scannedPartId=partId
            treeRoot.scannedAutoLinks=list
            treeRoot.aiFilterApplied=false
            treeRoot.lastRejectedCount=0
            treeRoot.rebuildRowAutoLinks()
        }
        function onAutoLinksReady(partId,hits,fromCache,rejectedCount){
            if(!treeRoot.hasEditor||editPopup.pid!==partId||!prefs.autoLinkSuggest)return
            const list=win.toArray(hits)
            treeRoot.scannedPartId=partId
            treeRoot.scannedAutoLinks=list
            treeRoot.aiFilterApplied=true
            treeRoot.lastRejectedCount=rejectedCount||0
            treeRoot.rebuildRowAutoLinks()
            const wasManual=treeRoot.manualAiLinkPending
            treeRoot.manualAiLinkPending=false
            const count=treeRoot.aiSuggestions.length
            if(wasManual){
                const filteredTip=(rejectedCount>0)?("（AI 滤除 "+rejectedCount+" 处无关撞词）"):"（无误匹配）"
                if(count>0){
                    treeRoot.aiBarOpen=true
                    win.notify("疑似双链：保留 "+count+" 处"+filteredTip)
                }else{
                    win.notify("疑似双链：暂无有效关联"+filteredTip)
                }
            }else if(!fromCache&&rejectedCount>0){
                win.notify("AI 已滤除 "+rejectedCount+" 处无关撞词")
            }
        }
        function onAiFailed(msg){
            if(treeRoot.manualAiLinkPending){
                treeRoot.manualAiLinkPending=false
            }
        }
    }
    // 切换 sheet 标签后不自动进入第一行编辑，保持阅读/浏览态。
    function afterSheetChange(){
        const first=firstVisible()
        current=first>=0?first:0
        input=null;selected=[];codeRowFocus="";sourceId=""
        if(writer.pageMode&&typeof sheet!=="undefined"&&sheet&&sheet.rest)sheet.rest()
        rebuildRowAutoLinks()
        Qt.callLater(reveal)
        if(!testing&&prefs.autoLinkSuggest)Qt.callLater(scanVisibleRowsAutoLinks)
    }
    // 一键转为平铺：展开全部层级，并把焦点放回原来所在 sheet 的父级行。
    function unfoldAllAndFocus(title){
        folds=[]
        let idx=-1
        for(let i=0;i<items.length;i++)if((items[i].depth||0)===0&&unitTitle(i).toLowerCase()===String(title||"").toLowerCase()){idx=i;break}
        if(idx>=0)focusAt(idx,0)
        if(writer&&writer.persistState)writer.persistState()
        Qt.callLater(reveal)
    }
    function renameSheet(title){
        const v=sheetView
        if(!v.active||v.overview)return ""
        const t=String(title||"").trim()
        if(!t||t===v.title)return v.title
        checkpoint()
        const next=items.slice()
        next[v.start]=Object.assign({},items[v.start],{text:t})
        items=JSON.parse(JSON.stringify(next))
        writer.sync(items)
        return t
    }
    function replaceAll(list,focusIndex){
        checkpoint();proposal=-1;selected=[];sourceId="";codeRowFocus=""
        items=JSON.parse(JSON.stringify(list))
        writer.sync(items);focusAt(focusIndex,0)
    }
    function isRowChecked(srcLine){
        return hasEditor && (editPopup.sourcePart?.checkedLines||[]).includes(srcLine)
    }
    function isCodeBlock(text){return /^\s*"""[ \t]*(?:\n|$)/.test(text)}
    function codeFence(text){const m=String(text||"").match(/^[ \t]*("""+)/);return m?m[1]:'"""'}
    // 去掉首尾围栏后的代码正文（正常态输入区只显示正文）。
    function codeContent(text){
        const s=String(text||""),lines=s.split("\n")
        if(lines.length<2)return ""
        const fence=codeFence(s)
        let end=lines.length
        if(lines[lines.length-1].trim()===fence)end=lines.length-1
        return lines.slice(1,end).join("\n")
    }
    function codeFull(text,content){const fence=codeFence(text);return fence+"\n"+content+"\n"+fence}
    // 点击渲染后的代码块时，把行号/列估算映射回正文光标位置。
    function codePositionAt(i,px,py){
        const lines=codeContent(items[i]?.text||"").split("\n")
        const size=Math.max(1,Math.round(15*win.fontScale))
        const line=Math.max(0,Math.min(lines.length-1,Math.floor((py-13)/(size*1.5))))
        const col=Math.max(0,Math.min(lines[line].length,Math.round((px-11)/(size*.55))))
        let pos=col
        for(let n=0;n<line;n++)pos+=lines[n].length+1
        return pos
    }
    // 推导块（::: … :::）与代码块结构一致：单行多行围栏文本，正常态在块内输入，双击进源码态。
    function isDerivationBlock(text){return /^\s*(?::::+|：：：+)[ \t]*(?:\n|$)/.test(text)}
    function derivFence(text){const m=String(text||"").match(/^[ \t]*((?::::+|：：：+))/);return m?m[1]:":::"}
    // 去掉首尾围栏后的推导正文（正常态输入区只显示正文：每行一条 LaTeX，缩进行为居中原因）。
    function derivContent(text){
        const s=String(text||""),lines=s.split("\n")
        if(lines.length<2)return ""
        const fence=derivFence(s)
        let end=lines.length
        if(lines[lines.length-1].trim()===fence)end=lines.length-1
        return lines.slice(1,end).join("\n")
    }
    function derivFull(text,content){const fence=derivFence(text);return fence+"\n"+content+"\n"+fence}
    // 推导正文按行拆成「公式行」与缩进的「原因行」，供预览和实时渲染使用。
    function derivLines(content){
        return String(content||"").split("\n").map(line=>{
            const indented=/^[ \t]+/.test(line)
            return {kind:indented?"reason":"eq",text:line.replace(/^[ \t]+/,"")}
        })
    }
    function isBlockText(text){return isCodeBlock(text||"")||isDerivationBlock(text||"")}
    function inSource(i){
        const it=items[i];if(!it||!sourceId)return false
        return isBlockText(it.text||"")&&it.id===sourceId
    }
    function tapFocus(i,x,y){recentFocusRow=i;recentFocusAt=Date.now();recentFocusX=x||0;recentFocusY=y||0}
    // 第一次点击把行切到输入态；紧接着在同一位置的第二击视为双击 → 进入源码态。
    // 普通文本行不拦截，保留双击选词；位置不同的快速连点也不算双击。
    function areaTapped(i,x,y){
        if(recentFocusRow===i&&Date.now()-recentFocusAt<450&&Math.abs((x||0)-recentFocusX)<28&&Math.abs((y||0)-recentFocusY)<28){
            recentFocusRow=-1;recentFocusAt=0
            const it=items[i]
            if(it&&isBlockText(it.text||"")){doubleTap(i);return true}
        }
        return false
    }
    // 双击代码块 / 推导块（渲染态或正常输入态均可）进入源码态，光标落在对应正文位置。
    function doubleTap(i){
        const it=items[i];if(!it)return
        const raw=it.text||""
        if(!isBlockText(raw)||inSource(i))return
        const code=isCodeBlock(raw)
        const fence=code?codeFence(raw):derivFence(raw),content=code?codeContent(raw):derivContent(raw)
        const d=blocks.itemAt(i)
        let cpos=content.length
        const editor=d?(code?d.codeEditor:d.derivEditor):null
        if(editor&&editor.activeFocus)cpos=editor.cursorPosition
        sourceId=it.id;codeRowFocus="";recentFocusRow=-1;recentFocusAt=0
        focusAt(i,Math.min(raw.length,fence.length+1+cpos))
    }
    function exitSource(){
        if(!sourceId)return false
        const id=sourceId
        const idx=items.findIndex(r=>r.id===id&&isBlockText(r.text||""))
        let rawPos=-1
        if(idx>=0){const d=blocks.itemAt(idx);if(d&&d.editor)rawPos=d.editor.cursorPosition}
        sourceId=""
        if(idx>=0){
            const raw=items[idx].text||"",code=isCodeBlock(raw)
            const fence=code?codeFence(raw):derivFence(raw),content=code?codeContent(raw):derivContent(raw)
            const pos=rawPos>=0?Math.max(0,Math.min(content.length,rawPos-fence.length-1)):content.length
            // 源码态直接改的是整行原文（内存中的 items 已同步）；普通输入区的绑定可能还是旧值，退出前先对齐。
            const d=blocks.itemAt(idx),normal=d?(code?d.codeArea:d.derivEditor):null
            if(normal&&normal.text!==content)normal.text=content
            focusBlock(idx,pos)
        }
        return true
    }
    function focusBlock(i,pos){
        sourceId=""
        current=Math.max(0,Math.min(items.length-1,i))
        const delegate=blocks.itemAt(current)
        if(!delegate)return
        const it=items[current]
        if(it)codeRowFocus=it.id
        const field=isCodeBlock(it?.text||"")?delegate.codeEditor:delegate.derivEditor
        input=field
        field.forceActiveFocus()
        field.cursorPosition=pos===undefined?field.length:Math.max(0,Math.min(pos,field.length))
        Qt.callLater(reveal)
    }
    function checkSourceFocus(){
        if(!sourceId)return
        const a=win.activeFocusItem
        const idx=a&&a.blockIndex!==undefined?a.blockIndex:-1
        if(idx<0||!inSource(idx))sourceId=""
    }
    // GFM 表格块：首行表头 + 第二行分隔行（| --- | --- |），后续为数据行。
    function isTableBlock(text){
        const lines=String(text||"").split("\n")
        return lines.length>=2&&/^\s*\|.*\|\s*$/.test(lines[0])&&/^\s*\|\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|\s*$/.test(lines[1])
    }
    function routeTable(e,field,ctrl,shift,k){
        if(!field||ctrl||shift||!(k===Qt.Key_Return||k===Qt.Key_Enter))return false
        const text=field.text,lines=text.split("\n")
        const cur=text.slice(0,field.cursorPosition).split("\n").length-1
        const sample=lines[cur<=1?0:cur]||lines[0]
        const count=Math.max(1,sample.trim().replace(/^\|/,"").replace(/\|$/,"").split("|").length)
        const row="| "+Array.from({length:count},()=>"").join(" | ")+" |"
        const atLine=cur<=1?Math.min(2,lines.length):cur+1
        let insertAt=0,payload=""
        if(atLine>=lines.length){insertAt=text.length;payload="\n"+row}
        else{insertAt=atLine===0?0:lines.slice(0,atLine).join("\n").length+1;payload=row+"\n"}
        field.insert(insertAt,payload)
        field.cursorPosition=insertAt+(payload.charAt(0)==="\n"?1:0)+2
        return true
    }
    function blockFence(text){
        const m=String(text||"").match(/^[ \t]*("""+|:::+|：：：+)/)
        return m?m[1]:null
    }
    function ensureFence(text){
        const fence=blockFence(text)
        if(!fence)return text
        const lines=text.split("\n")
        if(lines.length>1&&lines[lines.length-1].trim()===fence)return text
        return text.replace(/[ \t]*$/,"")+"\n"+fence
    }
    // 公式补全（\alp → Tab 等）：推导块内非缩进的公式行按纯数学环境处理。
    readonly property bool mathLine:{
        if(!input||!items[current])return false
        const d=blocks.itemAt(current)
        if(d&&input===d.derivEditor){
            const before=String(input.text).slice(0,input.cursorPosition)
            return !/^[ \t]/.test(before.slice(before.lastIndexOf("\n")+1))
        }
        return isDerivationBlock(items[current].text||"")
    }
    function insertDerivBlock(){
        const at=Math.max(0,Math.min(current+1,items.length))
        // 与代码块相同：单行多行围栏文本，不带列表标记；插入后直接在块内输入。
        let baseDepth=treeRoot.items[treeRoot.current]?.depth||0
        if(treeRoot.sheetMode&&treeRoot.sheetView.active&&!treeRoot.sheetView.overview)
            baseDepth=Math.max(1,baseDepth)
        const entry=author.run("newRow",[":::\n\n:::",baseDepth,""])
        const next=items.slice()
        next.splice(at,0,entry)
        change(next,at,0)
    }
    function indentCodeLines(field,back){
        if(!field)return
        const start=field.selectionStart,end=field.selectionEnd
        const ls=field.text.slice(0,start).lastIndexOf("\n")+1
        let le=field.text.indexOf("\n",end)
        if(le<0)le=field.text.length
        const seg=field.text.slice(ls,le)
        const out=back?seg.split("\n").map(l=>{const m=l.match(/^( {1,4}|\t)/);return m?l.slice(m[0].length):l}).join("\n")
                     :seg.split("\n").map(l=>"    "+l).join("\n")
        if(out===seg)return
        field.remove(ls,le)
        field.insert(ls,out)
        field.cursorPosition=Math.max(ls,end+(out.length-seg.length))
    }
    function toggleDerivationLine(field,back){
        if(!field)return
        const pos=field.cursorPosition
        const before=field.text.slice(0,pos)
        const lineStart=before.lastIndexOf("\n")+1
        let lineEnd=field.text.indexOf("\n",pos)
        if(lineEnd<0)lineEnd=field.text.length
        const line=field.text.slice(lineStart,lineEnd)
        if(back){
            const m=line.match(/^[ \t]+/)
            if(m){field.remove(lineStart,lineStart+m[0].length);field.cursorPosition=Math.max(lineStart,pos-m[0].length)}
        }else if(!/^[ \t]/.test(line)){
            field.insert(lineStart,"    ");field.cursorPosition=pos+4
        }
    }
    // Ctrl+Enter：代码块 / 推导块（正常输入态或源码态）退出到块后的新行。
    function exitBlockFromFocus(){
        const curItem=items[current],curDel=blocks.itemAt(current)
        if(curItem&&curDel&&isTableBlock(curItem.text||"")&&curDel.tableEditor&&curDel.tableEditor.active){
            curDel.tableEditor.endEdit()
            exitTable(current)
            return true
        }
        const a=win.activeFocusItem
        if(!a||a.blockIndex===undefined)return false
        const i=a.blockIndex,it=items[i],d=blocks.itemAt(i)
        if(!it||!d||!isBlockText(it.text||""))return false
        if(a!==d.codeEditor&&a!==d.derivEditor&&a!==d.editor)return false
        exitBlock(i,a)
        return true
    }
    function exitTable(i){
        if(i<0||!items[i])return
        const list=items.slice()
        let depth=items[i].depth||0
        if(sheetMode&&sheetView.active&&!sheetView.overview)depth=Math.max(1,depth)
        const entry=author.run("newRow",["",depth,"- "])
        list.splice(i+1,0,entry)
        change(list,i+1,0)
    }
    function navigateFromTable(i,dir){
        let n=i+dir
        while(n>=0&&n<items.length&&hidden(n))n+=dir
        if(n>=0&&n<items.length)focusAt(n,dir<0?undefined:0)
    }
    function exitBlock(i,field){
        const list=items.slice()
        list[i]=Object.assign({},items[i],{text:ensureFence(items[i].text)})
        const entry=author.run("newRow",["",items[i].depth,items[i].marker||"- "])
        list.splice(i+1,0,entry)
        change(list,i+1,0)
    }
    function routeCode(e,i,field,ctrl,shift,k){
        if(k===Qt.Key_Return||k===Qt.Key_Enter){
            if(ctrl){exitBlock(i,field);return true}
            if(!field)return false
            if(!shift){
                const fence=blockFence(items[i].text)||"\"\"\""
                const lines=field.text.split("\n")
                let closeIdx=-1
                for(let n=lines.length-1;n>0;n--)if(lines[n].trim()===fence){closeIdx=n;break}
                const curLine=field.text.slice(0,field.cursorPosition).split("\n").length-1
                if(closeIdx>0&&curLine>=closeIdx){
                    const kept=lines.slice(0,closeIdx+1).join("\n")
                    let trailing=""
                    if(curLine>closeIdx)trailing=lines.slice(closeIdx+1).join("\n").replace(/^\n+/,"").replace(/\n+$/,"")
                    const next=items.slice()
                    next[i]=Object.assign({},items[i],{text:kept})
                    const entry=author.run("newRow",[trailing,items[i].depth,items[i].marker||"- "])
                    next.splice(i+1,0,entry)
                    change(next,i+1,0)
                    return true
                }
            }
            const pos=field.cursorPosition
            const before=field.text.slice(0,pos)
            const lineStart=before.lastIndexOf("\n")+1
            const indent=(before.slice(lineStart).match(/^[ \t]*/)||[""])[0]
            field.insert(pos,"\n"+indent)
            field.cursorPosition=pos+1+indent.length
            return true
        }
        if(k===Qt.Key_Tab||k===Qt.Key_Backtab){indentCodeLines(field,k===Qt.Key_Backtab||shift);return true}
        return false
    }
    readonly property bool inCodeEditor:!!input&&!!items[current]&&isCodeBlock(items[current].text||"")
    // 代码块正常态：输入区只编辑围栏之间的正文，Tab/Shift+Tab 缩进，Ctrl+Z/Y 行内撤销，Ctrl+Enter 退出。
    function routeCodeNormal(e,i,field){
        const k=e.key,ctrl=e.modifiers&Qt.ControlModifier,shift=e.modifiers&Qt.ShiftModifier
        if(!field||field.inputMethodComposing)return false
        if(ctrl&&(k===Qt.Key_Z||k===Qt.Key_Y)){
            if(k===Qt.Key_Y||shift){if(field.canRedo)field.redo();else restore(true)}
            else{if(field.canUndo)field.undo();else restore(false)}
            return true
        }
        if(k===Qt.Key_Return||k===Qt.Key_Enter){
            if(ctrl&&!shift){exitBlock(i,field);return true}
            return false
        }
        if(k===Qt.Key_Tab||k===Qt.Key_Backtab){indentCodeLines(field,k===Qt.Key_Backtab||shift);return true}
        if(k===Qt.Key_Backspace&&field.selectionStart===0&&field.selectionEnd===0&&!field.text){
            const next=items.slice();next[i]=Object.assign({},items[i],{text:""})
            change(next,i,0);return true
        }
        return false
    }
    // 推导块正常态：与代码块一样的多行输入区，每行一条 LaTeX；Tab/Shift+Tab 把当前行切为缩进的原因行，
    // Ctrl+Z/Y 行内撤销，Ctrl+Enter 退出块；公式补全（\alp 等）沿用 Assist。
    function routeDerivNormal(e,i,field){
        const k=e.key,ctrl=e.modifiers&Qt.ControlModifier,shift=e.modifiers&Qt.ShiftModifier
        if(!field||field.inputMethodComposing)return false
        if(ctrl&&(k===Qt.Key_Z||k===Qt.Key_Y)){
            if(k===Qt.Key_Y||shift){if(field.canRedo)field.redo();else restore(true)}
            else{if(field.canUndo)field.undo();else restore(false)}
            return true
        }
        if(writer.keys(e))return true
        if(ctrl&&!shift&&k===Qt.Key_V){
            const rawClip=clipboardText()
            if(!rawClip)return false
            const cleaned=rawClip.split(/\r?\n/).map(line=>{
                let s=unwrapBoxedLatex(line)
                s=s.replace(/^\s*\$\$([\s\S]*?)\$\$\s*$/,"$1").replace(/^\s*\\\[([\s\S]*?)\\\]\s*$/,"$1").replace(/^\s*\\\(([\s\S]*?)\\\)\s*$/,"$1")
                return s.trim()===s?s:s.replace(/^\s+|\s+$/g,"")
            }).join("\n")
            if(cleaned!==rawClip){
                const a=field.selectionStart,b=field.selectionEnd
                field.remove(a,b);field.insert(a,cleaned)
                field.cursorPosition=a+cleaned.length
                return true
            }
            return false
        }
        if(k===Qt.Key_Return||k===Qt.Key_Enter){
            if(ctrl&&!shift){exitBlock(i,field);return true}
            return false
        }
        if(k===Qt.Key_Tab||k===Qt.Key_Backtab){toggleDerivationLine(field,k===Qt.Key_Backtab||shift);return true}
        if(k===Qt.Key_Backspace&&field.selectionStart===0&&field.selectionEnd===0&&!field.text){
            const next=items.slice();next[i]=Object.assign({},items[i],{text:""})
            change(next,i,0);return true
        }
        return false
    }
    readonly property real naturalHeight:Math.max(32,column.height)
    function lineAt(item,x,y){
        let p=item.mapToItem(column,x,y)
        if(p.x<0||p.x>column.width||p.y<0||p.y>column.height)return -1
        for(let i=0;i<blocks.count;i++){
            let row=blocks.itemAt(i)
            if(row.visible&&p.y<=row.y+row.height)return row.sourceLine
        }
        return -1
    }
    function start(list,line,preview){
        clear();items=JSON.parse(JSON.stringify(list))
        // 恢复上次关闭碎片时保存的展开/收缩状态；首次打开（无保存记录）默认只显示标题（折叠所有带子项的行）。
        const saved=savedFoldKeys()
        if(saved){folds=[];applyFoldKeys(saved)}
        else folds=[]
        let i=items.findIndex(t=>t.line>line)
        let at=i<0?items.length-1:Math.max(0,i-1)
        if(sheetMode&&sheetView.active&&hidden(at)){
            const first=firstVisible()
            if(first>=0)at=first
        }
        if(!preview)focusAt(at)
        else{current=at;input=isBlockText(items[at]?.text||"")?null:(blocks.itemAt(at)?.editor||null)}
        if(!testing&&prefs.autoLinkSuggest)Qt.callLater(scanVisibleRowsAutoLinks)
    }
    function offset(){
        const before=items.slice(0,current).reduce((n,r)=>n+r.depth*2+r.text.length+r.marker.length+1,0)
        const it=items[current]||{}
        const base=(it.depth||0)*2+(it.marker?.length||0)
        const d=blocks.itemAt(current)
        if(input&&d&&(input===d.codeEditor||input===d.derivEditor))return before+base+(blockFence(it.text||"")||"").length+1+(input.cursorPosition||0)
        return before+base+(input?.cursorPosition||0)
    }
    function focusAt(n,pos){
        current=Math.max(0,Math.min(items.length-1,n))
        let delegate=blocks.itemAt(current)
        if(!delegate)return
        const it=items[current]
        if(it&&isBlockText(it.text||"")&&!inSource(current)){
            codeRowFocus=it.id
            const raw=it.text||""
            const content=isCodeBlock(raw)?codeContent(raw):derivContent(raw)
            const field=isCodeBlock(raw)?delegate.codeEditor:delegate.derivEditor
            // 普通输入区可能停留在进入源码/源码编辑之前的旧文本，聚焦前先对齐到最新正文。
            if(field&&field.text!==content)field.text=content
            input=field
            input.forceActiveFocus()
            input.cursorPosition=pos===undefined?input.length:Math.min(pos,input.length)
        }else if(it&&writer.pageMode&&isTableBlock(it.text||"")&&delegate.tableEditor){
            // 书写页中的表格保持可交互表格渲染，聚焦时直接进入第一个单元格。
            codeRowFocus="";input=null;selected=[]
            delegate.tableEditor.beginEdit(0,0)
        }else{
            // 聚焦普通行时清掉代码块 / 推导块的聚焦标记，否则重建后的块行会停留在输入态。
            codeRowFocus=""
            input=delegate.editor
            input.forceActiveFocus()
            input.cursorPosition=pos===undefined?input.length:Math.min(pos,input.length)
        }
        Qt.callLater(reveal)
    }
    function reveal(){
        let r=blocks.itemAt(current)
        if(!r||!r.visible)return
        const field=r.blockNormal?(r.codeRow?r.codeEditor:r.derivEditor):r.editor
        let y=r.y+field.cursorRectangle.y
        if(writer.pageMode){sheet.reveal(column,y,36);return}
        flick.contentY=Math.max(0,Math.min(flick.contentHeight-flick.height,Math.min(y,Math.max(flick.contentY,y+36-flick.height))))
    }
    function captureState(){return JSON.stringify([items,current,input?.cursorPosition||0,folds])}
    function checkpoint(){
        past=past.slice(-79).concat(captureState());future=[];editGroup=-1
    }
    function restore(redo){
        let src=redo?future:past
        if(!src.length)return
        let st=JSON.parse(src.pop())
        if(redo)past.push(captureState());else future.push(captureState())
        selected=[];proposal=-1;editGroup=-1;folds=st[3];sourceId="";codeRowFocus="";recentFocusRow=-1;recentFocusAt=0
        items=st[0];writer.sync(items);focusAt(st[1],st[2])
        if(writer&&writer.persistState)writer.persistState()
    }
    function change(next,n,pos,noFocus){
        if(!next)return
        checkpoint();proposal=-1;selected=[]
        items=JSON.parse(JSON.stringify(next.length?next:[author.run("newRow",[])]))
        if(sourceId&&!items.some(r=>r.id===sourceId))sourceId=""
        if(codeRowFocus&&!items.some(r=>r.id===codeRowFocus))codeRowFocus=""
        writer.sync(items)
        if(!noFocus)focusAt(n,pos)
    }
    function typing(i,value){
        if(i<0||!items[i]||items[i].text===value)return
        if(editGroup!==i){checkpoint();editGroup=i}
        groupTimer.restart()
        const fence=value.trim()
        if(fence==="\"\"\""){
            const target=fence,idx=i
            Qt.callLater(()=>{
                if(idx<0||!items[idx])return
                const next=items.slice()
                next[idx]=Object.assign({},items[idx],{text:target+"\n\n"+target,marker:"",indent:undefined,originalDepth:undefined})
                change(next,idx,0)
            })
            return
        }
        if(fence===":::"||fence==="：：："){
            const target=fence,idx=i
            Qt.callLater(()=>{
                if(idx<0||!items[idx])return
                const next=items.slice()
                // 与代码块相同：转成单个多行围栏块，进入块内正常输入态。
                next[idx]=Object.assign({},items[idx],{text:target+"\n\n"+target,marker:"",indent:undefined,originalDepth:undefined})
                change(next,idx,0)
            })
            return
        }
        items[i].text=value
        proposal=-1;writer.sync(items)
        if(!isTableBlock(value))Qt.callLater(reveal)
    }
    // 代码块正常态输入：把正文重新包回围栏，沿用 typing 的撤销分组与同步。
    // 同时把最新的围栏全文写回该行的源码编辑区（它不在焦点，不会触发二次输入），
    // 这样退出编辑后的渲染预览和双击进入的源码态都能看到最新内容。
    function codeTyping(i,content){
        const it=items[i];if(!it)return
        const full=codeFull(it.text||'"""\n\n"""',content)
        typing(i,full)
        const d=blocks.itemAt(i)
        if(d&&d.editor&&d.editor.text!==full)d.editor.text=full
    }
    // 推导块正常态输入：同代码块，把各行 LaTeX 重新包回 ::: 围栏并同步源码编辑区。
    function derivTyping(i,content){
        const it=items[i];if(!it)return
        const full=derivFull(it.text||':::\n\n:::',content)
        typing(i,full)
        const d=blocks.itemAt(i)
        if(d&&d.editor&&d.editor.text!==full)d.editor.text=full
    }
    Timer{id:groupTimer;interval:550;onTriggered:treeRoot.editGroup=-1}
    function hidden(i){
        const view=sheetView
        if(view.active){
            if(view.overview){if((items[i]?.depth||0)!==0||!view.ids.includes(items[i]?.id))return true}
            else if(i<=view.start||i>=view.end)return true
        }
        let depth=items[i]?.depth||0
        for(let j=i-1;j>=0&&depth>0;j--)if(items[j].depth<depth){
            // Sheet 模式下，正在查看的 sheet 父行本身不参与折叠（它的子项就是本页内容）。
            if(!(view.active&&!view.overview&&j===view.start)&&folds.includes(items[j].id))return true
            depth=items[j].depth
        }
        return false
    }
    function fold(i){
        let id=items[i].id
        folds=folds.includes(id)?folds.filter(x=>x!==id):folds.concat(id)
        if(hidden(current))focusAt(i)
        if(writer&&writer.persistState)writer.persistState()
    }
    function condensed(i){
        if(i<0||!items[i]?.mode||!folds.includes(items[i].id))return ""
        let end=author.run("subtreeEnd",[items,i]),formulas=[]
        for(let j=i;j<end;j++){
            let v=author.run("readStep",[items[j]])
            if(v?.data.latex)formulas.push(v.data.latex)
        }
        return formulas.length?author.run("buildCollapsedDerivationLatex",[formulas[0],formulas.slice(1)]):""
    }
    function pick(i,mods){
        let id=items[i].id
        if((mods&Qt.ShiftModifier)&&origin>=0)selected=items.slice(Math.min(origin,i),Math.max(origin,i)+1).map(t=>t.id)
        else{
            origin=i
            selected=mods&Qt.ControlModifier?(selected.includes(id)?selected.filter(t=>t!==id):selected.concat(id)):[id]
        }
        current=i;input=blocks.itemAt(i).editor;selectionFocus.forceActiveFocus()
    }
    function drop(){
        let d=dest;dest=-1
        if(d<0||!selected.length||author.run("isTargetInSelectedSubtrees",[items,selected,items[d].id]))return
        let id=selected[0],next=author.run("moveBlockGroup",[items,selected,items[d].id,placement])
        if(!next)return
        if(placement==="child")folds=folds.filter(t=>t!==items[d].id)
        change(next,next.findIndex(x=>x.id===id))
    }
    function indent(back){
        let list=items,at=current,pos=input?.cursorPosition||0
        let ranges=author.run("selectedSubtreeRanges",[items,selected.length?selected:[items[current].id]])
        // Sheet 模式下不允许把内容行缩进/反缩进成顶层 sheet 行（保持 sheet 结构稳定）。
        if(sheetMode&&sheetView.active){
            const v=sheetView
            for(const r of ranges||[]){
                const d=items[r.start]?.depth||0
                if(v.overview){if(d===0)return}
                else if(back&&d<=1)return
            }
        }
        for(let r of ranges||[])list=author.run("indentSubtree",[list,r.start,back])
        if(!list||JSON.stringify(items)===JSON.stringify(list))return
        // 仅展开当前行的直接祖先链，避免 Tab 时把其他无关折叠块全部展开。
        const ancestors=Object.create(null)
        let need=list[at]?.depth||0
        for(let j=at-1;j>=0&&need>0;j--){
            const d=list[j]?.depth||0
            if(d<need){
                ancestors[list[j].id]=true
                need=d
            }
        }
        folds=folds.filter(id=>!ancestors[id])
        change(list,at,pos)
        if(!back&&!items[at].text){
            for(let j=at-1;j>=0;j--)if(items[j].depth<items[at].depth){
                if(author.run("readStep",[items[j]])?.data.latex)proposal=j
                break
            }
        }
    }
    function split(i,pos,end){
        let r=items[i],next=items.slice()
        let entry=author.run("newRow",[r.text.slice(end),r.depth,r.marker||"- "])
        let at=pos===r.text.length?author.run("subtreeEnd",[items,i]):i+1
        next[i]=Object.assign({},r,{text:r.text.slice(0,pos)})
        next.splice(at,0,entry);change(next,at,0)
    }
    function derive(i){
        let r=items[i]
        if(!r)return
        let stop=author.run("subtreeEnd",[items,i]),steps=[]
        for(let n=i;n<stop;n++){
            if(n!==i&&items[n].mode)break
            let data=author.run("readStep",[items[n]])
            if(!data)break
            steps.push(data)
        }
        if(!steps.length){win.notify("选中含公式的行，或在空行开始推导");focusAt(i);return}
        derivation.begin(i,steps,r.mode||"one-sided",proposal===i)
    }
    function writeDerivation(i,count,rows,mode){
        let list=items.slice(),r=items[i]
        let group=rows.map((v,j)=>{
            let original=v.row||author.run("newRow",["",r.depth+1,"- "])
            return Object.assign({},original,{mode:j===0?mode:undefined,depth:j===0?r.depth:Math.max(r.depth+1,original.depth),
                text:author.run("writeStep",[v])})
        })
        list.splice(i,count,...group);change(list,i)
    }
    function unmark(){
        let list=items.slice()
        list[current]=Object.assign({},items[current],{mode:undefined});change(list,current)
    }
    property var pendingLinkWrap:null
    property var pendingDoubtWrap:null
    property int menuRowIndex:-1
    property var menuItemsModel:[]
    property var menuRowCtx:null
    property string convertTargetText:""
    property var convertTemplates:[]
    function rowSourceLine(idx){
        if(idx<0||idx>=items.length)return -1
        return items.slice(0,idx).reduce((a,r)=>a+String(r.text||"").split("\n").length,0)
    }
    function extractImageAsset(text){
        const m=String(text||"").match(/!\[[^\]]*\]\(\s*<?((?:\.\.\/)?assets\/[^)>]+)>?\s*\)/)
        return m?m[1]:""
    }
    function openImageAnnotatorForRow(idx,asset){
        if(idx<0||idx>=items.length||!hasEditor)return
        const partId=editPopup.pid
        const row=items[idx]
        const baseDepth=row.depth||0
        const saved=win.imagePins(partId,asset).slice()
        // 同步图片下方直接子行的文本（若用户在正文直接改过字）。
        let end=idx+1
        const childTexts=[]
        while(end<items.length&&(items[end].depth||0)>baseDepth){
            if((items[end].depth||0)===baseDepth+1){
                const ct=String(items[end].text||"").trim()
                if(ct)childTexts.push(ct)
            }
            end++
        }
        const merged=saved.slice()
        for(let k=0;k<merged.length&&k<childTexts.length;k++){
            if(merged[k].text!==childTexts[k])merged[k]=Object.assign({},merged[k],{text:childTexts[k]})
        }
        const titleText=editPopup.sourcePart?.title||editPopup.titleField?.text||"图片"
        win.openImageAnnotator(partId,idx,asset,titleText,merged,pins=>{
            treeRoot.syncImagePinChildren(idx,asset,pins)
        })
    }
    function syncImagePinChildren(hintIdx,asset,pins){
        let idx=hintIdx
        if(idx<0||idx>=items.length||extractImageAsset(items[idx].text)!==asset){
            idx=items.findIndex(r=>extractImageAsset(r?.text||"")===asset)
        }
        if(idx<0)return
        const baseDepth=items[idx].depth||0
        let end=idx+1
        while(end<items.length&&(items[end].depth||0)>baseDepth)end++
        const nextList=items.slice(0,idx+1)
        const newChildren=(pins||[]).filter(p=>p&&String(p.text||"").trim()).map(p=>{
            const row=author.run("newRow",[])
            return Object.assign({},row,{depth:baseDepth+1,text:String(p.text).trim(),marker:"- "})
        })
        const tail=items.slice(end)
        change(nextList.concat(newChildren,tail),idx,0,true)
    }
    function openRowQuickMenu(idx,anchor){
        if(idx<0||idx>=items.length||!hasEditor)return
        const sl=rowSourceLine(idx)
        const end=subtreeEndAt(idx)
        const children=[]
        for(let j=idx+1;j<end;j++){
            const ct=String(items[j]?.text||"").trim()
            if(ct)children.push(ct)
        }
        const ctx={
            docId:win.dataSet.id,
            docTitle:win.dataSet.title,
            partId:editPopup.pid,
            segmentId:editPopup.sourcePart?.sid||"",
            title:editPopup.titleField?.text||"",
            lineIndex:idx,
            sourceLine:sl,
            text:String(items[idx]?.text||""),
            childrenText:children.join("\n"),
            kind:editPopup.kind,
            checked:isRowChecked(sl),
            toggleCheck:()=>{editPopup.toggleLineCheck(sl)}
        }
        menuRowIndex=idx
        menuRowCtx=ctx
        const baseItems=win.rowCompanionMenuItems(ctx)||[]
        const imgAsset=extractImageAsset(items[idx]?.text||"")
        if(imgAsset){
            baseItems.unshift({
                symbol:"addImage",
                label:"转为图注模式…",
                run:()=>treeRoot.openImageAnnotatorForRow(idx,imgAsset)
            })
        }
        menuItemsModel=baseItems
        if(anchor&&Overlay.overlay){
            const pt=anchor.mapToItem(Overlay.overlay,anchor.width/2,anchor.height)
            rowQuickMenu.parent=Overlay.overlay
            rowQuickMenu.x=Math.max(8,Math.min(pt.x,Overlay.overlay.width-rowQuickMenu.width-8))
            rowQuickMenu.y=Math.max(8,Math.min(pt.y,Overlay.overlay.height-260))
        }
        rowQuickMenu.open()
    }
    function deleteRowAt(idx){
        if(idx<0||idx>=items.length)return
        const list=items.slice()
        list.splice(idx,1)
        change(list,Math.max(0,Math.min(idx,list.length-1)),0)
    }
    function openConvertPopup(text,field){
        convertTargetText=String(text||"").trim()
        convertTemplates=(typeof win.readSheetTemplates==="function")?win.readSheetTemplates():[]
        if(field&&Overlay.overlay){
            const r=field.cursorRectangle
            const pt=field.mapToItem(Overlay.overlay,r.x,r.y+r.height+6)
            selectionConvertPopup.x=Math.max(8,Math.min(pt.x,Overlay.overlay.width-selectionConvertPopup.width-8))
            selectionConvertPopup.y=Math.max(8,Math.min(pt.y,Overlay.overlay.height-240))
        }
        selectionConvertPopup.open()
    }
    function route(e,i,field){
        let ctrl=e.modifiers&Qt.ControlModifier,shift=e.modifiers&Qt.ShiftModifier,alt=e.modifiers&Qt.AltModifier,k=e.key
        if(field?.inputMethodComposing)return false
        if(k===Qt.Key_Escape&&sourceId&&inSource(i)){exitSource();return true}
        if(field&&!isBlockText(items[i]?.text||"")&&!isTableBlock(items[i]?.text||"")&&k===Qt.Key_BracketLeft&&!ctrl&&!alt){
            if(field.selectionStart!==field.selectionEnd){
                const sel=field.text.slice(field.selectionStart,field.selectionEnd)
                const clean=sel.trim()
                if(clean&&!sel.includes("\n")&&!/[\[\]]/.test(clean)){
                    const start=field.selectionStart
                    pendingLinkWrap={row:i,start:start,text:clean,at:Date.now()}
                    field.remove(start,field.selectionEnd)
                    field.insert(start,"["+clean)
                    field.cursorPosition=start+1
                    return true
                }
            }else if(pendingLinkWrap&&pendingLinkWrap.row===i&&Date.now()-pendingLinkWrap.at<1800&&
                     field.cursorPosition===pendingLinkWrap.start+1&&
                     field.text.slice(pendingLinkWrap.start,pendingLinkWrap.start+1+pendingLinkWrap.text.length)==="["+pendingLinkWrap.text){
                const pw=pendingLinkWrap
                pendingLinkWrap=null
                const endPos=pw.start+1+pw.text.length
                field.remove(pw.start,endPos)
                field.insert(pw.start,"[["+pw.text+"]]")
                field.cursorPosition=pw.start+pw.text.length+4
                if(!testing)openConvertPopup(pw.text,field)
                return true
            }
        }else if(pendingLinkWrap){
            pendingLinkWrap=null
        }
        // 选中文字连续输入 ?? / ？？：荧光标记为疑似概念（可由悬浮球统一查看与消除）。
        if(field&&!isBlockText(items[i]?.text||"")&&!isTableBlock(items[i]?.text||"")&&
           !ctrl&&!alt&&(k===Qt.Key_Question||e.text==="?"||e.text==="？")){
            if(field.selectionStart!==field.selectionEnd){
                const sel=field.text.slice(field.selectionStart,field.selectionEnd)
                const clean=sel.trim()
                if(clean&&!sel.includes("\n")&&!clean.includes("?")){
                    const start=field.selectionStart
                    pendingDoubtWrap={row:i,start:start,text:clean,at:Date.now()}
                    field.remove(start,field.selectionEnd)
                    field.insert(start,"?"+clean)
                    field.cursorPosition=start+1
                    return true
                }
            }else if(pendingDoubtWrap&&pendingDoubtWrap.row===i&&Date.now()-pendingDoubtWrap.at<1800&&
                     field.cursorPosition===pendingDoubtWrap.start+1&&
                     field.text.slice(pendingDoubtWrap.start,pendingDoubtWrap.start+1+pendingDoubtWrap.text.length)==="?"+pendingDoubtWrap.text){
                const pw=pendingDoubtWrap
                pendingDoubtWrap=null
                const endPos=pw.start+1+pw.text.length
                field.remove(pw.start,endPos)
                field.insert(pw.start,"??"+pw.text+"??")
                field.cursorPosition=pw.start+pw.text.length+4
                if(!testing){
                    win.doubtRevision++
                    win.notify("已标记疑似概念「"+pw.text+"」")
                }
                return true
            }
        }else if(pendingDoubtWrap){
            pendingDoubtWrap=null
        }
        if(field&&writer.keys(e))return true
        if(ctrl&&(k===Qt.Key_Z||k===Qt.Key_Y)){restore(k===Qt.Key_Y||!!shift);return true}
        const blockText=items[i]?.text||""
        if(isTableBlock(blockText)&&routeTable(e,field,ctrl,shift,k))return true
        if(isBlockText(blockText)&&inSource(i))return routeCode(e,i,field,ctrl,shift,k)
        if(field&&ctrl&&!shift&&k===Qt.Key_V&&pasteOutlineLines(i,field))return true
        if(k===Qt.Key_Tab||k===Qt.Key_Backtab){indent(!!shift||k===Qt.Key_Backtab);return true}
        if(k===Qt.Key_Return||k===Qt.Key_Enter){
            if(shift&&field)return false
            const prevRowId=items[i]?.id||""
            const prevRowText=field?field.text.slice(0,field.selectionStart):(items[i]?.text||"")
            if(proposal>=0||items[i].mode)derive(proposal>=0?proposal:i)
            else split(i,field?field.selectionStart:items[i].text.length,field?field.selectionEnd:items[i].text.length)
            // 先立即完成换行，再在后台线程防抖扫描疑似双链（不阻塞 UI 线程）。
            if(!testing&&prefs.autoLinkSuggest&&field&&prevRowText.trim()&&!isBlockText(prevRowText)&&!isTableBlock(prevRowText))
                scheduleAutoLinkScan(!!(ai.configured&&prefs.aiAutoLinkOnSave),false,2200)
            return true
        }
        if(k===Qt.Key_Up||k===Qt.Key_Down){
            if(field&&(shift||field.text.includes("\n")))return false
            let step=k===Qt.Key_Down?1:-1,n=i+step
            while(n>=0&&n<items.length&&hidden(n))n+=step
            if(n>=0&&n<items.length){if(field)focusAt(n,field.cursorPosition);else pick(n,e.modifiers)}
            return true
        }
        if(!field){
            if(k===Qt.Key_Escape||k===Qt.Key_F2){selected=[];focusAt(i);return true}
            if(k===Qt.Key_Space){fold(i);return true}
            if(ctrl&&k===Qt.Key_V&&pasteOutlineRows(i))return true
            if(k===Qt.Key_Delete||k===Qt.Key_Backspace||(ctrl&&(k===Qt.Key_C||k===Qt.Key_X))){
                let spans=author.run("selectedSubtreeRanges",[items,selected])
                // Sheet 模式下不把隐藏的 Sheet 顶层头行一并复制/删除。
                if(sheetMode&&sheetView.active&&!sheetView.overview){
                    spans=spans.filter(r=>r.start!==sheetView.start)
                }
                let next=items.slice(),collected=[]
                for(let r of spans.reverse())collected=next.splice(r.start,r.end-r.start).concat(collected)
                if(ctrl&&collected.length){
                    // 仅复制选中的行及其相对缩进关系，不夹带外层层级或 Sheet 头。
                    let minDepth=collected.reduce((m,x)=>Math.min(m,x.depth||0),Infinity)
                    if(!isFinite(minDepth))minDepth=0
                    const cleanRows=collected.map(x=>Object.assign({},x,{depth:Math.max(0,(x.depth||0)-minDepth),indent:undefined,originalDepth:undefined}))
                    copyBox.text=author.run("serialize",[cleanRows]).body
                    copyBox.selectAll();copyBox.copy()
                }
                if(k!==Qt.Key_C)change(next,i)
                return true
            }
        }else if(k===Qt.Key_Backspace&&field.selectionStart===0&&field.selectionEnd===0&&i>0){
            // 行首 Backspace：无论缩进层级，直接把当前行并入上一行（不做 Shift+Tab 式反缩进）。
            // Sheet 视图中，上一行若是被隐藏的 sheet 头/折叠行则不合并，避免文字跑进不可见的行。
            if(sheetMode&&sheetView.active&&hidden(i-1))return true
            let prev=items[i-1],next=items.slice()
            next.splice(i-1,2,Object.assign({},prev,{text:prev.text+items[i].text}))
            change(next,i-1,prev.text.length);return true
        }else if(k===Qt.Key_Delete&&field.selectionStart===field.length&&field.selectionEnd===field.length&&i<items.length-1){
            // 行尾 Delete：把下一行拉上来合并到当前行末尾（跳过隐藏行与块/表格行）。
            if(sheetMode&&sheetView.active&&hidden(i+1))return true
            if(isBlockText(items[i+1].text||"")||isTableBlock(items[i+1].text||""))return true
            let cur=items[i],nxt=items[i+1],next=items.slice()
            next.splice(i,2,Object.assign({},cur,{text:cur.text+nxt.text}))
            change(next,i,cur.text.length);return true
        }
        return false
    }
    Item{id:selectionFocus;Keys.onPressed:e=>{if(treeRoot.selected.length)e.accepted=treeRoot.route(e,treeRoot.current,null)}}
    TextEdit{id:copyBox;visible:false}
    function clipboardText(){
        const keep=copyBox.text
        copyBox.text=""
        copyBox.paste()
        const value=copyBox.text
        copyBox.text=keep
        return String(value||"")
    }
    function unwrapBoxedLatex(math){
        let s=String(math||"")
        for(let pass=0;pass<24;pass++){
            const re=/\\boxed(?![A-Za-z])\s*\{/g
            const m=re.exec(s)
            if(!m)break
            const openIdx=m.index+m[0].length-1
            let depth=1,j=openIdx+1
            while(j<s.length&&depth>0){
                if(s[j]==="\\"){j+=2;continue}
                if(s[j]==="{")depth++
                else if(s[j]==="}")depth--
                j++
            }
            if(depth!==0)break
            const inner=s.slice(openIdx+1,j-1).trim()
            s=s.slice(0,m.index)+inner+s.slice(j)
        }
        return s
    }
    // 仅在剪贴板粘贴时转换：$$...$$ / \[...\] / \(...\) 转为行内 $...$，并剥离 \boxed{...}；代码块内保持原样。
    function normalizePastedLatex(raw){
        const src=String(raw||"")
        if(!src||(!src.includes("$$")&&!src.includes("\\boxed")&&!src.includes("\\[")&&!src.includes("\\(")))return src
        const cleanMath=(inner,collapseLines)=>{
            let out=unwrapBoxedLatex(inner)
            if(collapseLines)out=out.replace(/\s*\r?\n\s*/g," ")
            return out.trim()
        }
        const transformSegment=seg=>{
            // 先按块边界切分，防止未闭合的 $$ 吞掉后续 <!-- chenxi:... --> 标记；
            // 先处理单行公式再处理多行，避免单行少打一个 $ 的公式吞掉下一行。
            const blocks=seg.split(/(?=<!-- chenxi:(?:block|reference) )/)
            return blocks.map(b=>{
                let s=b.replace(/(^|[^\\])\$\$([^$\n]+?)\$\$/g,(_,pre,inner)=>pre+"$"+cleanMath(inner,false)+"$")
                s=s.replace(/(^|[^\\])\$\$([^$\n]+?)\$(?!\$)/g,(_,pre,inner)=>pre+"$"+cleanMath(inner,false)+"$")
                s=s.replace(/(^|[^\\])\$\$([\s\S]*?)\$\$/g,(_,pre,inner)=>pre+"$"+cleanMath(inner,true)+"$")
                s=s.replace(/\\\[([\s\S]*?)\\\]/g,(_,inner)=>"$"+cleanMath(inner,true)+"$")
                s=s.replace(/\\\(([\s\S]*?)\\\)/g,(_,inner)=>"$"+cleanMath(inner,false)+"$")
                s=s.replace(/(^|[^\\\$])\$([^$\n]+?)\$/g,(whole,pre,inner)=>{
                    if(!inner.includes("\\boxed"))return whole
                    return pre+"$"+unwrapBoxedLatex(inner)+"$"
                })
                return s
            }).join("")
        }
        const codeRe=/(```[\s\S]*?```|"""[\s\S]*?"""|`[^`\n]*`)/g
        let out="",last=0,m
        while((m=codeRe.exec(src))){
            if(m.index>last)out+=transformSegment(src.slice(last,m.index))
            out+=m[0]
            last=m.index+m[0].length
        }
        if(last<src.length)out+=transformSegment(src.slice(last))
        return out
    }
    function pastedParts(raw){
        const text=raw.replace(/\r\n?/g,"\n").replace(/\n+$/,"")
        const parts=text.split("\n")
        return {text:text,parts:parts}
    }
    function isStructuredPaste(parts){
        return parts.some(l=>/^\s*(?:[-*+]|\d+\.)\s+/.test(l))||/^\s*(?::::+|：：：+|""")[ \t]*$/.test(parts[0]||"")||/^\s*\|.*\|\s*$/.test(parts[0]||"")
    }
    // 大纲行内粘贴：先执行粘贴 LaTeX 规整（仅粘贴触发），多行内容拆成多条大纲行。
    function pasteOutlineLines(i,field){
        if(i<0||!items[i]||!field)return false
        const cur=items[i]
        if(isBlockText(cur.text||"")||isTableBlock(cur.text||""))return false
        const rawClip=clipboardText()
        const cleaned=normalizePastedLatex(rawClip)
        const parsedText=pastedParts(cleaned)
        if(parsedText.parts.length<2){
            if(cleaned!==rawClip){
                const a=field.selectionStart,b=field.selectionEnd
                field.remove(a,b);field.insert(a,cleaned)
                field.cursorPosition=a+cleaned.length
                return true
            }
            return false
        }
        const parts=parsedText.parts,text=parsedText.text
        const baseMarker=cur.marker||"- ",baseDepth=cur.depth||0
        const parsed=author.run("parseBody",[text,[]])||[]
        let texts=[],depths=[],markers=[]
        if(isStructuredPaste(parts)&&parsed.length){
            const first=parsed[0].depth||0
            for(const r of parsed){
                const t=r.text||""
                texts.push(t)
                depths.push(Math.max(0,baseDepth+(r.depth||0)-first))
                const block=isBlockText(t)||isTableBlock(t)
                markers.push(r.marker||(block?"":baseMarker))
            }
        }else{
            for(const line of parts){texts.push(line);depths.push(baseDepth);markers.push(baseMarker)}
        }
        const start=field.selectionStart,end=field.selectionEnd
        const before=field.text.slice(0,start),after=field.text.slice(end)
        texts[0]=before+texts[0]
        texts[texts.length-1]=texts[texts.length-1]+after
        const list=items.slice()
        list[i]=Object.assign({},cur,{text:texts[0],depth:depths[0],marker:markers[0]})
        let at=i+1
        for(let n=1;n<texts.length;n++)list.splice(at++,0,author.run("newRow",[texts[n],depths[n],markers[n]]))
        const last=at-1
        change(list,last,texts[texts.length-1].length-after.length)
        return true
    }
    // 多选（无输入框）状态下粘贴：把剪贴板内容规整 LaTeX 并解析成大纲行插入到当前行之后。
    function pasteOutlineRows(i){
        if(i<0||!items[i])return false
        const parsedText=pastedParts(normalizePastedLatex(clipboardText()))
        if(!parsedText.text)return false
        const parsed=author.run("parseBody",[parsedText.text,[]])||[]
        if(!parsed.length)return false
        const baseDepth=items[i].depth||0
        const list=items.slice()
        let at=author.run("subtreeEnd",[items,i])
        for(const r of parsed){
            const t=r.text||"",block=isBlockText(t)||isTableBlock(t)
            list.splice(at++,0,author.run("newRow",[t,Math.max(0,baseDepth+(r.depth||0)),r.marker||(block?"":"- ")]))
        }
        change(list,at-1,0)
        return true
    }
    function insertMarkdownText(mdText){
        const cleaned=normalizePastedLatex(String(mdText||"")).trim()
        if(!cleaned)return false
        const parsed=author.run("parseBody",[cleaned,[]])||[]
        if(!parsed.length)return false
        let baseIdx=(current>=0&&current<items.length)?current:Math.max(0,items.length-1)
        let baseDepth=items[baseIdx]?.depth||0
        if(sheetMode&&sheetView.active&&!sheetView.overview)baseDepth=Math.max(1,baseDepth)
        const list=items.slice()
        const replaceCur=list.length>0&&!String(list[baseIdx]?.text||"").trim()
        let at=replaceCur?baseIdx:Math.min(list.length,baseIdx+1)
        if(replaceCur)list.splice(baseIdx,1)
        for(let n=0;n<parsed.length;n++){
            const r=parsed[n]
            const t=r.text||""
            const block=isBlockText(t)||isTableBlock(t)
            list.splice(at++,0,author.run("newRow",[t,Math.max(0,baseDepth+(r.depth||0)),r.marker||(block?"":"- ")]))
        }
        change(list,Math.max(0,at-1),0,true)
        return true
    }
    Rectangle{visible:!writer.pageMode;anchors.fill:parent;radius:7;border.color:win.line;color:win.tools}
    Flickable{
        id:flick;anchors.fill:parent;anchors.margins:writer.pageMode?0:5;clip:!writer.pageMode;interactive:!writer.pageMode;boundsBehavior:Flickable.StopAtBounds
        contentHeight:column.height;contentWidth:width
        ScrollBar.vertical:ScrollBar{policy:writer.pageMode?ScrollBar.AlwaysOff:ScrollBar.AsNeeded}
        Column{
            id:column;width:parent.width-(writer.pageMode?0:9);spacing:writer.pageMode?5:0
            Repeater{
                id:blocks;model:treeRoot.items
                Rectangle{
                    id:row;property alias editor:area
                    property alias codeEditor:codeArea
                    property alias derivEditor:derivArea
                    property alias tableEditor:tableBlock
                    property bool childrenBelow:(treeRoot.items[index+1]?.depth||0)>modelData.depth
                    readonly property bool page:writer.pageMode
                    readonly property bool codeRow:treeRoot.isCodeBlock(modelData.text||"")
                    readonly property bool derivBlock:treeRoot.isDerivationBlock(modelData.text||"")
                    readonly property bool blockRow:codeRow||derivBlock
                    readonly property bool tableRow:treeRoot.isTableBlock(modelData.text||"")
                    readonly property bool source:treeRoot.inSource(index)
                    readonly property bool blockNormal:blockRow&&!source
                    readonly property bool codeNormal:codeRow&&!source
                    readonly property bool derivNormal:derivBlock&&!source
                    // 推导块正在圆角输入区内编辑（非预览、非源码）。
                    readonly property bool derivEditing:derivNormal&&!preview
                    // 表格行在书写页始终保持可交互表格（点击单元格直接修改、拖动列边界调宽），不切回原始 Markdown。
                    readonly property bool preview:page&&!summary&&!source&&(tableRow||(!area.activeFocus&&!codeArea.activeFocus&&!derivArea.activeFocus&&!(blockRow&&treeRoot.codeRowFocus===modelData.id)))
                    // 推导块正常输入时在下方实时渲染（边打边渲染）；推导正文取自源码编辑区，始终最新。
                    readonly property var derivModel:{
                        if(!derivBlock)return []
                        const content=treeRoot.derivContent(area.text||"")
                        return content.trim()?treeRoot.derivLines(content):[]
                    }
                    readonly property bool derivLive:derivEditing&&page&&derivModel.length>0
                    readonly property real derivLiveY:derivBox.y+derivBox.height+8
                    property bool derivLinkUnder:false
                    // 边打边渲染：聚焦行下方实时渲染含 $ 的 Markdown。
                    readonly property bool liveMath:page&&!preview&&!source&&!blockRow&&!!area.activeFocus&&String(area.text).includes("$")
                    readonly property int sourceLine:writer.field.text.split("\n").length&&index>=0?treeRoot.items.slice(0,index).reduce((a,r)=>a+r.text.split("\n").length,0):-1
                    visible:!treeRoot.hidden(index);width:column.width
                    height:!visible?0
                        :preview?Math.max(29,(tableRow?tableBlock.height:(derivBlock?derivPreview.height:display.height))+5)
                        :blockNormal?Math.max(page?29:38,(codeRow?codeBox.height+codeBox.y:derivBox.y+derivBox.height+(derivLive?8+derivPreview.height+16:0))+(page?4:8))
                        :Math.max(page?29:38,area.height)
                    radius:6;color:treeRoot.selected.includes(modelData.id)||writer.targetLine===sourceLine?Qt.alpha(win.accent,.15):(area.activeFocus||codeArea.activeFocus||derivArea.activeFocus||(tableRow&&tableBlock.active))||hover.hovered?Qt.alpha(win.hover,page?.55:1):"transparent"
                    border.color:win.accent;border.width:writer.targetLine===sourceLine?1:0
                    HoverHandler{id:hover}
                    Repeater{model:row.page?Math.min(14,modelDataDepth):0
                        property int modelDataDepth:Math.floor(row.indent/22)
                        Rectangle{x:22+row.gutter+index*22;width:1;height:row.height;color:win.writerLine}
                    }
                    property real indent:Math.min(width*.38,modelData.depth*22)
                    readonly property real gutter:row.page&&treeRoot.hasEditor&&editPopup.pickingLines?20:0
                    Rectangle{
                        id:lineCheck;visible:row.page&&treeRoot.hasEditor&&editPopup.pickingLines
                        x:row.indent;y:Math.round((row.height-16)/2);width:16;height:16;radius:3
                        color:treeRoot.isRowChecked(row.sourceLine)?win.accent:"transparent"
                        border.width:treeRoot.isRowChecked(row.sourceLine)?0:1.5;border.color:win.writerMuted
                        Glyph{visible:treeRoot.isRowChecked(row.sourceLine);anchors.centerIn:parent;symbol:"check";width:11;tint:"white"}
                        MouseArea{anchors.fill:parent;preventStealing:true;cursorShape:Qt.PointingHandCursor
                            onClicked:if(treeRoot.hasEditor)editPopup.toggleLineCheck(row.sourceLine)}
                    }
                    Rectangle{
                        visible:row.page&&(!treeRoot.hasEditor||!editPopup.pickingLines)&&treeRoot.isRowChecked(row.sourceLine)
                        x:0;y:0;width:3;height:row.height;color:win.accent
                    }
                    Text{
                        visible:row.page&&treeRoot.hasEditor&&win.isRowFavorited(editPopup.pid,row.sourceLine)
                        x:Math.max(0,row.indent+row.gutter-2);y:4;width:12;height:20
                        text:"★";font.pixelSize:10;color:"#eab308";verticalAlignment:Text.AlignVCenter;horizontalAlignment:Text.AlignHCenter
                    }
                    Tool{
                        x:row.indent+row.gutter;width:row.page?15:32;height:row.page?28:32;visible:row.childrenBelow;opacity:!row.page||hover.hovered||visualFocus||treeRoot.folds.includes(modelData.id)?1:0;objectName:"fold"+index
                        text:treeRoot.folds.includes(modelData.id)?"›":"⌄";hint:"折叠或展开子块"
                        onClicked:treeRoot.fold(index)
                    }
                    Text{
                        x:row.indent+(row.page?15:32)+row.gutter;y:row.page?0:6;width:row.page?16:26;height:28;verticalAlignment:Text.AlignVCenter;horizontalAlignment:Text.AlignHCenter
                        color:handle.containsMouse||area.activeFocus||codeArea.activeFocus||derivArea.activeFocus||modelData.mode?win.accent:Qt.alpha(win.writerMuted,.75)
                        text:modelData.mode?"∑":handle.containsMouse?"⠿":"•";font.pixelSize:17
                        MouseArea{
                            id:handle;objectName:"handle"+index;anchors.fill:parent;preventStealing:true;hoverEnabled:true
                            acceptedButtons:Qt.LeftButton
                            cursorShape:pressed?Qt.ClosedHandCursor:Qt.OpenHandCursor
                            property real sy:0
                            onPressed:m=>{
                                if(!treeRoot.selected.includes(modelData.id)||m.modifiers)treeRoot.pick(index,m.modifiers)
                                sy=m.y;treeRoot.dest=-1
                            }
                            onPositionChanged:m=>{
                                if(!pressed||Math.abs(m.y-sy)<5)return
                                let p=mapToItem(column,m.x,m.y)
                                let target=column.childAt(4,p.y)
                                treeRoot.dest=target?target.num:-1
                                if(target)treeRoot.placement=p.x>target.indent+83?"child":p.y-target.y<target.height/2?"before":"after"
                                if(row.page){sheet.reveal(column,p.y-12,24);return}
                                if(p.y<flick.contentY+15)flick.contentY=Math.max(0,flick.contentY-14)
                                if(p.y>flick.contentY+flick.height-15)flick.contentY=Math.max(0,Math.min(flick.contentHeight-flick.height,flick.contentY+14))
                            }
                            onReleased:treeRoot.drop()
                            onCanceled:treeRoot.dest=-1
                            onDoubleClicked:if(modelData.mode)treeRoot.derive(index)
                        }
                        TapHandler{
                            acceptedButtons:Qt.RightButton
                            enabled:!testing&&treeRoot.hasEditor
                            onTapped:treeRoot.openRowQuickMenu(index,handle)
                        }
                    }
                    property int num:index
                    property string summary:treeRoot.condensed(index)
                    Image{
                        visible:!!row.summary;objectName:"collapsedProof"+index
                        x:area.x+8;y:4;width:Math.max(1,area.width-12);height:row.height-8
                        source:visible?win.math(row.summary):"";mipmap:true;fillMode:Image.PreserveAspectFit
                        horizontalAlignment:Image.AlignLeft
                        TapHandler{onTapped:treeRoot.fold(index)}
                    }
                    Content{
                        id:display;objectName:"blockView"+index;visible:row.preview&&!row.derivBlock&&!row.tableRow
                        x:area.x+2;y:2;width:Math.max(1,area.width-8);pageText:row.page
                        hostPart:row.page&&treeRoot.hasEditor?editPopup.sourcePart:null
                        rowIndex:index
                        lineNumber:row.sourceLine
                        body:row.preview?area.text:"";ink:win.writerInk;px:15
                        autoLinks:treeRoot.rowAutoLinks[modelData.id]||[]
                        onAcceptAutoLink:(ph,tg)=>treeRoot.applyAutoLink(index,ph,tg)
                        onDismissAutoLink:ph=>treeRoot.dismissRowAutoLink(index,ph)
                        onOpenAnnotator:asset=>treeRoot.openImageAnnotatorForRow(index,asset)
                    }
                    // 书写页可交互表格：逐一编辑单元格内容 + 拖动列边界调整列宽（Word 式）。
                    TableBlock{
                        id:tableBlock;objectName:"tableBlock"+index
                        visible:row.preview&&row.tableRow&&!row.summary
                        x:area.x+2;y:2;width:Math.max(1,area.width-8)
                        text:row.tableRow?(modelData.text||""):""
                        widths:row.tableRow?treeRoot.savedTableWidths(index):[]
                        ink:win.writerInk
                        onEdited:value=>treeRoot.tableChanged(index,value)
                        onResized:value=>treeRoot.saveTableWidths(index,value)
                        onExitBelow:treeRoot.exitTable(index)
                        onNavigateOut:dir=>treeRoot.navigateFromTable(index,dir)
                        onCellFieldChanged:f=>{
                            if(f){treeRoot.current=index;treeRoot.input=f}
                            else if(treeRoot.input&&!treeRoot.input.activeFocus){treeRoot.input=null}
                        }
                    }
                    // 推导块实时渲染底板（正常输入态，输入框下方）；必须排在 derivPreview 之前，避免盖住渲染内容。
                    Rectangle{
                        id:derivLiveBg;objectName:"derivLive"+index
                        visible:row.derivLive
                        x:derivBox.x;y:row.derivLiveY
                        width:Math.max(1,derivBox.width);height:derivPreview.height+16
                        radius:7;color:win.dark?"#1f1f1f":"#fafaf7"
                        border.width:1;border.color:win.writerLine
                    }
                    // 推导块渲染：预览态显示渲染结果；正常输入态在输入框下方实时渲染每一行。
                    // 直接复用 Content 的推导围栏渲染，与卡片 / 正文预览的中心对齐与原因行样式保持一致。
                    Item{
                        id:derivPreview;objectName:"derivPreview"+index
                        visible:(row.preview||row.derivLive)&&row.derivBlock&&!row.summary
                        x:row.derivEditing?derivBox.x+10:area.x+2
                        y:row.derivEditing?row.derivLiveY+8:(row.page?2:4)
                        width:Math.max(1,row.derivEditing?derivBox.width-20:area.width-8)
                        height:derivBody.height
                        Content{
                            id:derivBody
                            width:parent.width
                            body:derivPreview.visible?(":::\n"+treeRoot.derivContent(area.text||"")+"\n:::"):""
                            ink:win.writerInk;px:15
                            pageText:row.page
                            hostPart:row.page&&treeRoot.hasEditor?editPopup.sourcePart:null
                            lineNumber:row.sourceLine
                            onLinkUnderMouseChanged:row.derivLinkUnder=linkUnderMouse
                        }
                    }
                    Text{visible:row.preview&&!area.text&&!row.derivBlock&&!row.tableRow;x:area.x+2;y:4;text:index===0?"开始书写…":"";font.pixelSize:14;color:win.writerMuted}
                    Text{visible:row.preview&&row.derivBlock&&!row.derivModel.length;x:area.x+2;y:6;text:"空推导块 · 点击输入";font.pixelSize:13;color:win.writerMuted}
                    TapHandler{
                        enabled:row.preview&&!row.tableRow
                        onTapped:ev=>{
                            let p=ev.position
                            if(p.x<area.x||p.x>area.x+area.width||display.linkUnderMouse||row.derivLinkUnder)return
                            comparison.close()
                            if(row.codeRow){
                                treeRoot.focusAt(index,treeRoot.codePositionAt(index,p.x-area.x,p.y-area.y))
                            }else if(row.derivBlock){
                                treeRoot.focusAt(index)
                            }else{
                                const pos=area.positionAt(p.x-area.x,p.y-area.y)
                                treeRoot.focusAt(index,Math.max(0,pos))
                            }
                            treeRoot.tapFocus(index,ev.scenePosition.x,ev.scenePosition.y)
                        }
                        onDoubleTapped:{
                            if(row.blockRow){treeRoot.recentFocusRow=-1;treeRoot.recentFocusAt=0;treeRoot.doubleTap(index)}
                        }
                    }
                    TextArea{
                        id:area;objectName:"block"+index;Accessible.name:"大纲块 "+(index+1)
                        visible:!row.summary&&!row.codeNormal&&!row.derivNormal
                        opacity:row.preview?0:1;z:row.preview?-1:1
                        activeFocusOnPress:!row.preview
                        x:row.indent+(row.page?35:60)+row.gutter;width:row.width-x-(modelData.mode?62:0)
                        leftPadding:row.page?2:8;rightPadding:row.page?6:8;topPadding:row.page?3:8;bottomPadding:row.page?2:8;color:row.page?win.writerInk:win.ink;font.family:(treeRoot.isTableBlock(modelData.text)||row.source)?"Consolas":win.font.family;font.pixelSize:Math.round(15*win.fontScale);selectByMouse:true;wrapMode:TextEdit.Wrap;textFormat:TextEdit.PlainText
                        background:null;text:modelData.text;placeholderText:index?"继续书写":"输入正文，回车新增，Tab 缩进"
                        property int blockIndex:index
                        onActiveFocusChanged:{
                            if(activeFocus){treeRoot.current=index;treeRoot.input=area;treeRoot.selected=[]}
                            else{
                                if(row.page&&win.active)focus=false
                                Qt.callLater(treeRoot.checkSourceFocus)
                            }
                        }
                        onCursorRectangleChanged:if(activeFocus)Qt.callLater(treeRoot.reveal)
                        onTextChanged:if(activeFocus)treeRoot.typing(index,text)
                        onSelectedTextChanged:{
                            if(!testing&&activeFocus&&treeRoot.ctrlHeld&&!row.blockRow&&!row.tableRow){
                                const sel=String(selectedText||"").trim()
                                if(sel&&!sel.includes("\n")&&!/[\[\]]/.test(sel)){
                                    treeRoot.selLinkTarget={field:area,start:selectionStart,end:selectionEnd,query:sel}
                                    selLinkTimer.restart()
                                }
                            }
                        }
                        Keys.onPressed:e=>{
                            if(e.key===Qt.Key_Control)treeRoot.ctrlHeld=true
                            e.accepted=treeRoot.route(e,index,area)
                        }
                        Keys.onReleased:e=>{
                            if(e.key===Qt.Key_Control)treeRoot.ctrlHeld=false
                        }
                        TapHandler{acceptedButtons:Qt.LeftButton
                            onSingleTapped:e=>{if(treeRoot.areaTapped(index,e.scenePosition.x,e.scenePosition.y))e.accepted=true}
                            // 代码块 / 推导块源码行双击进入源码态；普通文本行不受影响。
                            onDoubleTapped:{if(row.blockRow){treeRoot.recentFocusRow=-1;treeRoot.recentFocusAt=0;treeRoot.doubleTap(index)}}
                        }
                    }
                    // 代码块正常态：圆角代码区，只编辑围栏之间的正文；双击切到源码态。
                    Rectangle{
                        id:codeBox;objectName:"codeBox"+index
                        visible:row.codeNormal&&!row.preview&&!row.summary
                        x:area.x;y:row.page?2:4
                        width:Math.max(1,area.width);height:codeArea.implicitHeight+24
                        radius:8;color:win.dark?"#1e2427":"#f2f3ef"
                        border.width:1;border.color:codeArea.activeFocus?win.accent:win.writerLine
                        HoverHandler{id:codeBoxHover}
                        TextArea{
                            id:codeArea;objectName:"code"+index;Accessible.name:"代码块 "+(index+1)
                            x:8;y:12;width:Math.max(1,codeBox.width-16);height:implicitHeight
                            padding:0
                            property int blockIndex:index
                            color:win.ink;font.family:"Consolas";font.pixelSize:Math.round(15*win.fontScale);selectByMouse:true;wrapMode:TextEdit.Wrap;textFormat:TextEdit.PlainText
                            background:null
                            text:row.codeNormal?treeRoot.codeContent(modelData.text||""):""
                            placeholderText:"输入代码；双击进入源码"
                            onActiveFocusChanged:{
                                if(activeFocus){treeRoot.current=index;treeRoot.input=codeArea;treeRoot.selected=[];treeRoot.codeRowFocus=modelData.id}
                                else{if(treeRoot.codeRowFocus===modelData.id)treeRoot.codeRowFocus="";Qt.callLater(treeRoot.checkSourceFocus)}
                            }
                            onCursorRectangleChanged:if(activeFocus)Qt.callLater(treeRoot.reveal)
                            onTextChanged:if(activeFocus&&row.codeNormal)treeRoot.codeTyping(index,text)
                            Keys.onPressed:e=>{if(!inputMethodComposing)e.accepted=treeRoot.routeCodeNormal(e,index,codeArea)}
                            TapHandler{acceptedButtons:Qt.LeftButton
                                onSingleTapped:e=>{if(treeRoot.areaTapped(index,e.scenePosition.x,e.scenePosition.y))e.accepted=true}
                                // 代码块正常态双击进入源码态。
                                onDoubleTapped:{treeRoot.recentFocusRow=-1;treeRoot.recentFocusAt=0;treeRoot.doubleTap(index)}
                            }
                        }
                        Rectangle{
                            id:editCodeCopyBtn
                            property bool copied:false
                            x:6;y:4;z:5;height:20;width:copied?46:38;radius:5
                            opacity:codeBoxHover.hovered||copied?0.85:0
                            Behavior on opacity{enabled:!win.reduced;NumberAnimation{duration:120}}
                            color:win.dark?"#2b3338":"#e6e9e4"
                            border.width:1;border.color:win.dark?"#465159":"#c7cec6"
                            Text{
                                anchors.centerIn:parent
                                text:editCodeCopyBtn.copied?"已复制":"复制"
                                font.pixelSize:10
                                color:editCodeCopyBtn.copied?win.accent:win.ink
                                textFormat:Text.PlainText
                            }
                            Timer{id:editCodeCopyReset;interval:1200;onTriggered:editCodeCopyBtn.copied=false}
                            MouseArea{
                                anchors.fill:parent;cursorShape:Qt.PointingHandCursor
                                onClicked:{
                                    if(typeof store.copyText==="function")store.copyText(codeArea.text)
                                    editCodeCopyBtn.copied=true
                                    editCodeCopyReset.restart()
                                }
                            }
                        }
                    }
                    // 推导块正常态：与代码块相同的圆角输入区，每行一条 LaTeX；Tab 缩进为居中原因；双击切到源码态。
                    Rectangle{
                        id:derivBox;objectName:"derivBox"+index
                        visible:row.derivEditing&&!row.summary
                        x:area.x;y:row.page?2:4
                        width:Math.max(1,area.width);height:derivArea.implicitHeight+16
                        radius:8;color:win.dark?"#1e2427":"#f2f3ef"
                        border.width:1;border.color:derivArea.activeFocus?win.accent:win.writerLine
                        TextArea{
                            id:derivArea;objectName:"deriv"+index;Accessible.name:"推导块 "+(index+1)
                            x:8;y:8;width:Math.max(1,derivBox.width-16);height:implicitHeight
                            padding:0
                            property int blockIndex:index
                            color:win.ink;font.family:win.font.family;font.pixelSize:Math.round(15*win.fontScale);selectByMouse:true;wrapMode:TextEdit.Wrap;textFormat:TextEdit.PlainText
                            background:null
                            text:row.derivBlock?treeRoot.derivContent(modelData.text||""):""
                            placeholderText:"每行一条 LaTeX 公式"
                            onActiveFocusChanged:{
                                if(activeFocus){treeRoot.current=index;treeRoot.input=derivArea;treeRoot.selected=[];treeRoot.codeRowFocus=modelData.id}
                                else{if(treeRoot.codeRowFocus===modelData.id)treeRoot.codeRowFocus="";Qt.callLater(treeRoot.checkSourceFocus)}
                            }
                            onCursorRectangleChanged:if(activeFocus)Qt.callLater(treeRoot.reveal)
                            onTextChanged:if(activeFocus&&row.derivNormal)treeRoot.derivTyping(index,text)
                            Keys.onPressed:e=>{if(!inputMethodComposing)e.accepted=treeRoot.routeDerivNormal(e,index,derivArea)}
                            TapHandler{acceptedButtons:Qt.LeftButton
                                onSingleTapped:e=>{if(treeRoot.areaTapped(index,e.scenePosition.x,e.scenePosition.y))e.accepted=true}
                                onDoubleTapped:{treeRoot.recentFocusRow=-1;treeRoot.recentFocusAt=0;treeRoot.doubleTap(index)}
                            }
                        }
                    }
                    // 边打边渲染浮层预览框（悬浮于编辑行下方，不撑大行高、不顶动下方文字）。
                    Rectangle{
                        id:livePanel;objectName:"mathLive"+index
                        visible:row.liveMath
                        z:35
                        x:area.x+2;y:area.height+4
                        width:Math.max(1,area.width-4)
                        height:liveDoc.height+16
                        radius:7
                        color:win.dark?"#1f1f1f":"#fafaf7"
                        border.width:1;border.color:win.writerLine
                        Shade{blur:14;rise:4;strength:win.dark?0.34:0.12}
                        Content{
                            id:liveDoc
                            x:12;y:8;width:Math.max(1,parent.width-24)
                            body:row.liveMath?String(area.text):""
                            ink:win.writerInk;px:15
                        }
                    }
                    Tool{visible:!!modelData.mode;anchors.right:parent.right;text:"推导";tint:win.accent;onClicked:treeRoot.derive(index)}
                    Text{
                        visible:row.page&&row.codeRow&&(area.activeFocus||codeArea.activeFocus)
                        anchors.right:parent.right;anchors.rightMargin:6;y:2;font.pixelSize:10;color:win.writerMuted;textFormat:Text.PlainText
                        text:row.codeNormal?"代码块 · Tab 缩进 · Ctrl+Enter 退出 · 双击进入源码":"代码块源码 · Esc 或选中其他行退出"
                    }
                    Text{
                        visible:row.page&&row.derivBlock&&(row.source||derivArea.activeFocus||(hover.hovered&&row.preview))
                        anchors.right:parent.right;anchors.rightMargin:6;y:2;font.pixelSize:10;color:win.writerMuted;textFormat:Text.PlainText
                        text:row.source?"推导块源码 · Esc 或选中其他行退出":"推导块 · Tab 缩进为原因 · Ctrl+Enter 退出 · 双击进入源码"
                    }
                    Rectangle{
                        visible:treeRoot.dest===index
                        x:row.indent+(treeRoot.placement==="child"?54:30);width:row.width-x
                        height:2;color:win.accent;y:treeRoot.placement==="before"?0:row.height-height
                    }
                }
            }
        }
    }
    FolioMenu{
        id:rowQuickMenu
        objectName:"rowQuickMenu"
        width:204
        Repeater{
            model:treeRoot.menuItemsModel
            FolioOption{
                symbol:modelData.symbol||"leaf"
                text:modelData.label||""
                onTriggered:{
                    const fn=modelData.run,c=treeRoot.menuRowCtx
                    if(typeof fn==="function"&&c)fn(c)
                }
            }
        }
        MenuRule{}
        FolioOption{
            symbol:"trash";text:"删除此行";destructive:true
            onTriggered:treeRoot.deleteRowAt(treeRoot.menuRowIndex)
        }
    }
    Popup{
        id:selectionConvertPopup
        objectName:"selectionConvertPopup"
        parent:Overlay.overlay
        width:248;padding:8;modal:false;focus:true
        closePolicy:Popup.CloseOnEscape|Popup.CloseOnPressOutside
        background:Rectangle{
            radius:10;color:win.surface;border.width:1;border.color:win.writerLine
            Shade{blur:22;rise:6;strength:win.dark?.30:.12}
        }
        contentItem:Column{
            width:selectionConvertPopup.width-16;spacing:3
            Text{
                width:parent.width;elide:Text.ElideRight;textFormat:Text.PlainText
                font.pixelSize:12;font.bold:true;color:win.ink;leftPadding:6;topPadding:2;bottomPadding:4
                text:"将「"+treeRoot.convertTargetText+"」转为碎片"
            }
            Tool{width:parent.width;height:30;aligned:true;symbol:"align";text:"思考笔记";tint:win.ink
                onClicked:{selectionConvertPopup.close();win.quickCreateLinkedFragment(treeRoot.convertTargetText,"text",null)}}
            Tool{width:parent.width;height:30;aligned:true;symbol:"concept";text:"概念学习";tint:win.accent
                onClicked:{selectionConvertPopup.close();win.quickCreateLinkedFragment(treeRoot.convertTargetText,"concept",null)}}
            Tool{width:parent.width;height:30;aligned:true;symbol:"sheets"
                text:treeRoot.convertTemplates.length?("带模板概念学习（"+treeRoot.convertTemplates[0].name+"）"):"带模板概念学习（默认）"
                tint:win.accent
                onClicked:{
                    const tpl=treeRoot.convertTemplates.length?treeRoot.convertTemplates[0].sheets:["定义","特征","原理"]
                    selectionConvertPopup.close()
                    win.quickCreateLinkedFragment(treeRoot.convertTargetText,"concept",tpl)
                }}
            Tool{width:parent.width;height:30;aligned:true;symbol:"t-cluster";text:"对比总结";tint:win.ink
                onClicked:{selectionConvertPopup.close();win.quickCreateLinkedFragment(treeRoot.convertTargetText,"compare",null)}}
            Rectangle{width:parent.width;height:1;color:win.writerLine}
            Tool{width:parent.width;height:28;aligned:true;text:"仅保留 [[双链]]，不新建";tint:win.muted;size:12
                onClicked:selectionConvertPopup.close()}
        }
    }
}
