import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import QtQuick.Dialogs
Popup {
    id:editPopup
    objectName:"editor"
    parent:external?hostWindow.contentItem:win.contentItem
    readonly property bool page:!naming&&!reference&&(!testing||!win.dataSet.concept)
    readonly property bool pageOpen:visible&&page
    // 独立碎片窗口（host 为承载本编辑器的 Window）；主窗口内使用时 host 为空。
    property var host: null
    readonly property bool external:!!host
    readonly property var hostWindow:host||win
    property bool pinned:false
    property bool everShown:false
    signal externalDone()
    readonly property real hostSpan:Math.max(1,win.width-win.rail-win.assistantLeftInset-win.assistantRightInset-win.dockWidth-(win.pdfSideBySide?(reader.width+1+win.stripPinnedWidth):0))
    readonly property bool docked:pageOpen&&!external&&!win.pdfSideBySide&&(win.mode===0||win.article)&&hostSpan>=(testing?720:460)
    readonly property var titleField:page?sheet.titleInput:normalTitle
    readonly property bool composing:titleField.inputMethodComposing||writing.composing||sheet.tagComposing||sheet.aliasComposing
    x:external?0:(page?(win.width-width-win.dockWidth-win.assistantRightInset):Math.round((win.width-width)/2))
    y:external?0:(page?win.bar:Math.round((win.height-height)/2))
    modal:!page
    focus:true
    width:external?hostWindow.width:(page?(docked?Math.max(testing?360:280,Math.min(hostSpan-(testing?170:180),prefs.writerWide?Math.min(820,hostSpan*.72):Math.min(hostSpan*.78,Math.max(testing?360:280,win.article&&prefs.writerWidth===540?Math.round(hostSpan*.42):prefs.writerWidth)))):hostSpan):Math.min(win.width-24,650))
    height:external?hostWindow.height:(page?win.height-win.bar-26:(testing&&kind==="concept")?Math.min(410,win.height-20):kind==="rename"?Math.min(318,win.height-22):naming?190:Math.min(win.height-30,reference?730:650))
    padding:page?0:win.width<540?14:22
    enter:Transition{
        NumberAnimation{property:"opacity";from:0;to:1;duration:win.reduced?0:165}
    }
    property bool saving:false
    property bool leaving:false
    property int openedAt:-1
    function libraryReplaced(){
        flush.stop()
        aiAutoLinkDebounce.stop()
        again=false
        if(!visible)return
        // A saved draft belongs to the previous vault. Do not release it via
        // the replacement Session or allow focus-out to submit it there.
        leaving=true
        aux.reset()
        close()
    }
    onAboutToShow:{
        leaving=false
        everShown=true
        openedAt=win.libraryEpoch
        if(page){sheet.resetScroll();if(!external)sheet.animateIn()}
    }
    onVisibleChanged:if(external&&everShown&&!visible)Qt.callLater(()=>editPopup.externalDone())
    onAboutToHide:{leaving=true;comparison.close();flush.stop();aiAutoLinkDebounce.stop()}
    closePolicy: Popup.NoAutoClose
    property var position:null
    property var sourcePart:null
    readonly property bool reference:!!sourcePart?.reference
    property bool writeSource:false
    readonly property var bodyField:writing.field
    readonly property bool deriving:writing.deriving
    property int pickedLine:-1
    onPickedLineChanged:changed()
    property bool pickingLines:false
    property var aliases:[]
    property var compareTargets:[]
    // 对比总结不填写标题：标题自动为「概念A vs 概念B」。
    readonly property bool compareMode:!testing&&!naming&&!reference&&kind==="compare"
    readonly property string autoTitle:compareMode?sheet.compareTitle:""
    // C++ 传入的 QVariantList 在 QML 中是序列对象，Array.isArray 会返回 false。
    // 统一复制成真正的 JS 数组，避免已有缩略与对比对象被当作空列表覆盖。
    function toList(value){
        if(Array.isArray(value))return value.slice()
        if(!value||typeof value==="string"||typeof value.length!=="number")return []
        const out=[]
        for(let i=0;i<value.length;++i)out.push(value[i])
        return out
    }
    function toggleLineCheck(lineNum){
        if(!pid){
            if(!flushPage()||!pid){win.notify("请先输入标题以保存碎片");return}
        }
        if(store.apply("toggleCheckedLine",{id:pid,line:lineNum})){
            sourcePart=win.dataSet.items.find(p=>p.id===pid)||sourcePart
            baseStamp=stampFor(pid)
        }
    }
    // 缩略主编辑权在标题的 () 内：直接解析标题里的括号内容同步为 aliases，不再从标题剥离。
    function syncAliasesFromTitle(){
        if(naming||reference||compareMode)return false
        const f=titleField
        if(!f)return false
        const text=String(f.text||"")
        const valid=a=>a&&!/[\[\]#|\r\n]/.test(a)
        const next=[],seen={}
        const add=raw=>{
            for(const piece of String(raw||"").split(/[,，、/]/)){
                const a=piece.trim()
                const k=a.toLowerCase()
                if(valid(a)&&!seen[k]){seen[k]=true;next.push(a)}
            }
        }
        const outside=text.replace(/[（(][^()（）\[\]#|\r\n]{1,40}[）)]/g,"").trim()
        if(outside.length>0){
            const parenRe=/[（(]([^()（）\[\]#|\r\n]{1,40})[）)]/g
            let m
            while((m=parenRe.exec(text)))add(m[1])
        }
        const starRe=/\*\*([^\s*\[\]#|]+)\*\*/g
        let sm
        while((sm=starRe.exec(text)))add(sm[1])
        const same=next.length===aliases.length&&next.every((v,i)=>v===aliases[i])
        if(same)return false
        aliases=next
        return true
    }
    function extractTitleAliases(){
        return syncAliasesFromTitle()
    }
    function rowLabels(text){
        return ["引用整个碎片"].concat(text.split("\n").map((v,i)=>(i+1)+"   "+(v.trim()||"空行").slice(0,65)))
    }
    property string initial:""
    property string origin:""
    property string libraryPath:""
    property int originPage:0
    property bool discard:false
    property string swatch:"mint"
    property string group:""
    property bool liveSaved:false
    property bool recovered:false
    property bool restoring:false
    property int hoverLine:-1
    property bool again:false
    DraftSlot{id:aux;mode:"card"}
    function resumeName(d){
        if(visible)return false
        const moved=d.mode==="rename"&&(!d.revision||d.revision!==store.editStamp(""))
        if(moved){win.notify("原文档已变化，说明已保留在独立稿中");return resumeCopy(d)}
        if(!aux.acquire(d._key,d.revision))return false
        restoring=true;begin(null,d.mode,null,d.mode==="rename"?win.dataSet.title:"",null)
        normalTitle.text=d.title||"";descriptionField.text=d.description||""
        recovered=true;restoring=false
        return true
    }
    function resumeCopy(d){
        if(visible||!aux.acquire(d._key,""))return false
        restoring=true;begin(null,"text",null,"",null);recovered=true
        titleField.text=d.title||"恢复草稿"
        tagField.text=Array.isArray(d.tags)?d.tags.join("，"):(d.tags||"")
        swatch=d.color||"mint"
        writing.load([d.body,d.description,d.context,d.latex?"$$"+d.latex+"$$":""].filter(Boolean).join("\n"),d.marks||[])
        writing.touched=true
        if(page){writing.startPage(false);sheet.rest()}
        restoring=false
        return true
    }
    function releaseDraft(){
        if(aux.token)return aux.end(true)
        if(!naming||kind==="concept")return store.draft({})
        return true
    }
    // A special editor can resume in place only while its source is unchanged.
    function stamp(p){
        return p?JSON.stringify([p.sid,p.reference,p.title,p.body,p.context,p.sliceLine,p.color,p.tags,p.derivations]):""
    }
    function checkpoint(p,details){
        return store.draft(Object.assign({doc:win.dataSet.id,id:p?.id||"",base:stamp(p),title:p?.title||"",
            body:p?.body||"",tags:p?.tags?.join("，")||"",marks:p?.derivations||[],color:p?.color||"mint",
            line:p?.sliceLine??-1,context:p?.context||""},details))
    }
    function recover(){
        if(win.ready)draftShelf.inspect()
        let d=store.recoverDraft()
        if(!d.doc||visible||conceptPage.editing||formulaReview.visible)return
        let found=win.dataSet.docs.some(p=>p.id===d.doc)
        if(found&&win.dataSet.id!==d.doc){store.select(d.doc);win.updateView()}
        let source=found&&d.id?win.dataSet.items.find(p=>p.id===d.id):null
        let unchanged=!!source&&stamp(source)===d.base
        if(d.mode==="review"&&unchanged&&formulaReview.resume(source,d))return
        let target=unchanged&&(d.mode==="reference"||d.mode==="sheet")?source:null
        let newConcept=testing&&d.mode==="concept"&&!win.dataSet.docs.some(v=>v.concept&&v.title.toLowerCase()===d.title.toLowerCase())
        let extra=""
        if(!target&&d.mode==="reference")extra="\n\n引用说明"+(d.line>=0?"（第 "+(d.line+1)+" 行）":"")+"  "+d.context
        if(!newConcept&&testing&&d.mode==="concept"&&d.sheet)extra="\n\n义项  "+d.sheet
        restoring=true
        begin(target,newConcept?"concept":"text",null,"",null)
        recovered=true
        if(page&&["text","image","formula","excerpt","concept","compare"].includes(d.kind))kind=d.kind
        if(reference){
            writeSource=!!d.writeSource
            contextField.text=d.context||""
            pickedLine=d.line??-1
        }
        if(newConcept)sheetName.text=d.sheet||""
        titleField.text=d.title||""
        tagField.text=d.tags||""
        swatch=d.color||"mint"
        compareTargets=toList(d.compareTargets)
        let content=d.mode==="review"?"$$"+(d.latex||"")+"$$":(d.body||"")+extra
        writing.load(content,d.mode==="review"?[]:d.marks||[])
        writing.touched=true
        restoring=false
        if(reference&&!writeSource)contextField.forceActiveFocus()
        else if(page){writing.startPage(false);if(titleField.text)sheet.rest();else titleField.forceActiveFocus()}
        else if(!titleField.text)titleField.forceActiveFocus()
        else bodyField.forceActiveFocus()
        win.notify(target?"已找回草稿，请核对后保存":newConcept?"已找回新概念草稿":"已找回草稿，将另存以保留原文")
    }
    function dragLine(item,x,y){
        if(docked&&writing.outline)return hoverLine=writing.hitLine(item,x,y)
        let f=bodyField,p=item.mapToItem(f,x,y)
        if(!docked||!f.visible||p.x<0||p.x>f.width||p.y<0||p.y>f.height)return hoverLine=-1
        return hoverLine=f.text.slice(0,f.positionAt(p.x,p.y)).split("\n").length-1
    }
    function bindRow(linked,line){
        if(line<0||linked===pid||!titleField.text.trim()){win.notify("请拖到已命名碎片的正文行");return}
        if((!pid||snapshot()!==initial)&&!save(true))return
        if(store.apply("connect",{id:linked,target:pid,kind:"derive",line:line}))win.notify("已关联第 "+(line+1)+" 行")
    }
    function changed(){
        if(restoring||leaving||!visible||openedAt!==win.libraryEpoch||libraryPath!==store.folder||origin!==win.dataSet.id)return
        if(naming&&kind!=="concept"){
            discard=false
            if(snapshot()===initial&&!recovered){aux.end(true);return}
            aux.mode=kind
            aux.keep({title:normalTitle.text,description:descriptionField.text},baseStamp)
            return
        }
        if(aux.token){
            discard=false;aux.mode="card"
            aux.keep({title:titleField.text,body:bodyField.text,marks:writing.resolvedMarks(),tags:tagField.text,color:swatch})
            return
        }
        discard=false
        if(snapshot()===initial){flush.stop();if(!external)store.draft({});return}
        const mode=reference?"reference":(testing&&kind==="concept")?"concept":(testing&&win.dataSet.concept)?"sheet":"card"
        // 独立窗口共用同一个单槽草稿会互相覆盖；它们依靠自动写回（flush）与关闭前保存。
        if(!external)checkpoint(mode==="card"?null:sourcePart,{id:pid,mode:mode,title:titleField.text,body:bodyField.text,tags:tagField.text,color:swatch,
            kind:kind,marks:writing.resolvedMarks(),sheet:sheetName.text,context:contextField.text,line:pickedLine,writeSource:writeSource,compareTargets:compareTargets.slice()})
        if(!recovered&&mode==="card")flush.restart()
    }
    Timer{id:aiAutoLinkDebounce;interval:1400;repeat:false;onTriggered:{
        if(!testing&&editPopup.visible&&editPopup.page&&editPopup.pid&&ai.configured&&prefs.autoLinkSuggest&&prefs.aiAutoLinkOnSave)
            writing.triggerUnifiedAutoLinks(false)
    }}
    Timer{id:flush;interval:600;onTriggered:{
        if(!editPopup.visible||editPopup.leaving||editPopup.saving||editPopup.discard||editPopup.recovered||store.stale||!(editPopup.autoTitle||titleField.text.trim()))return
        if(editPopup.deriving||editPopup.composing||board.dragging||formulaReview.visible){restart();return}
        if(editPopup.snapshot()!==editPopup.initial)editPopup.save(true)
    }}
    onClosed:{flush.stop();aux.end(false);pickingLines=false;hoverLine=-1;if(again){again=false;win.nextWriter()}}
    FileDialog{id:imagePicker;nameFilters:["图片 (*.jpg *.jpeg *.png *.bmp *.webp *.gif *.svg)"]
        onAccepted:{let value=store.importImage(selectedFile);if(value)writing.insertImage(value)}}
    function configure(){writing.configure()}
    function snapshot(){return JSON.stringify([kind,titleField.text,bodyField.text,tagField.text,contextField.text,pickedLine,sheetName.text,writing.marks,swatch,aliases,descriptionField.text,compareTargets])}
    function cancel(){
        flush.stop()
        if(page)writing.persistState()
        if(!discard&&(snapshot()!==initial||liveSaved)){discard=true;if(page)sheet.resetScroll();return}
        if(discard&&liveSaved&&!store.stale&&!store.discardWrite(group)){
            win.notify("保留此前已写回的内容，只放弃尚未保存的修改")
        }
        if(libraryPath===store.folder)releaseDraft()
        close()
    }
    background:Rectangle{
        color:editPopup.page?win.surface:win.card
        radius:editPopup.page?0:14;border.width:editPopup.page?0:1;border.color:win.line
        Rectangle{visible:editPopup.page;width:1;height:parent.height;color:win.writerLine}
    }
    function flushPage(){
        if(!pageOpen||leaving||saving||discard||recovered||deriving||composing||store.stale||formulaReview.visible||restoring)return false
        sheet.commitTag()
        sheet.commitAlias()
        return snapshot()===initial||!!save(true)
    }
    function finish(){
        if(!pageOpen||deriving||formulaReview.visible||composing||discard)return false
        sheet.commitTag()
        sheet.commitAlias()
        if(page)writing.persistState()
        if(snapshot()!==initial||recovered)return !!save(false)
        close();return true
    }
    // 独立碎片窗口收到系统关闭请求时调用：保存并关闭；不能自动保存时阻止关闭并提示。
    function closeExternal(){
        if(!external||!visible)return true
        if(composing){win.notify("请先完成当前输入");return false}
        if(deriving){win.notify("请先退出推导编辑");return false}
        if(discard){win.notify("请先确认放弃修改或继续编辑");return false}
        return finish()
    }
    function bodyText(){return bodyField?bodyField.text:""}
    function currentSheetKey(){return (page&&writing&&writing.sheets)?String(writing.sheetKey||""):""}
    function openSheetKey(key){if(page&&writing&&writing.setSheet)writing.setSheet(key)}
    function revealSheetLine(lineIdx){if(page&&writing&&writing.focusSheetForLine)writing.focusSheetForLine(lineIdx)}
    function openConvertDialog(phrase,field){if(page&&writing&&writing.openConvertDialog)writing.openConvertDialog(phrase,field)}
    function insertMarkdownText(mdText){
        if(!page||!writing||!writing.insertMarkdown)return false
        const ok=writing.insertMarkdown(String(mdText||""))
        if(ok)changed()
        return !!ok
    }
    function replaceBodyText(nextBody){
        if(!bodyField)return
        restoring=true
        writing.load(String(nextBody||""),writing.marks)
        if(page)writing.startPage(false)
        restoring=false
        changed()
    }
    function reloadPart(){
        let p=win.dataSet.items.find(v=>v.id===pid)
        if(!p)return
        restoring=true;sourcePart=p;writing.load(p.body,p.derivations);writing.startPage(false)
        initial=snapshot();baseStamp=stampFor(pid);restoring=false
    }
    function stampFor(id){return typeof store.editStamp==="function"&&id?store.editStamp(id):""}
    property string baseStamp:""
    function followSource(p){
        if(!p?.source)return
        if(testing&&!win.detached&&!finish())return
        win.source(p)
        if(win.detached){if(pdfWindow.visibility===Window.Minimized)pdfWindow.showNormal();pdfWindow.raise();pdfWindow.requestActivate()}
    }
    property bool confirmDelete:false
    function removeCurrent(){
        if(!confirmDelete){confirmDelete=true;sheet.resetScroll();return}
        if(!flushPage()){win.notify("请先保存或放弃修改");return}
        if(sourcePart?.usage){win.notify("此碎片仍有引用，请先移除引用");return}
        let p=sourcePart;close();win.removeItem(p)
    }
    property string pid:""
    property string kind:""
    property var clipRect:null
    property var sourceLines:[]
    readonly property bool naming:kind==="document"||kind==="rename"||(testing&&kind==="concept")
    function begin(p,k,r,b,point,templateSheets){
        if(visible&&(!pageOpen||p?.id===pid||!finish()))return
        confirmDelete=false;sheet.reset()
        origin=win.dataSet.id;libraryPath=store.folder;originPage=store.reader.page||0
        group=store.beginWrite();liveSaved=false;recovered=false;swatch=p?.color||"mint"
        sourceLines=[]
        sourcePart=p||null;sheetName.text="";pickedLine=p?.sliceLine??-1;writeSource=false;position=point||null;discard=false
        pickingLines=false;aliases=toList(p?.aliases)
        compareTargets=toList(p?.compareTargets)
        pid=p?.id||"";kind=p?.kind||k||"text";clipRect=r||null
        baseStamp=kind==="rename"&&aux.supported?store.editStamp(""):stampFor(pid)
        descriptionField.text=kind==="rename"?win.dataSet.description||"":""
        const baseTitle=p?.title||(naming?b||"":(!testing&&k==="concept"&&b)?b:kind==="formula"?"公式":kind==="excerpt"?"第 "+store.reader.page+" 页摘录":"")
        titleField.text=(!naming&&!reference&&p&&aliases.length>0)?win.displayTitle(baseTitle,aliases):baseTitle
        writing.load(p?p.body:(!testing&&k==="concept"&&b)?"":kind==="formula"?"$$\\frac{a}{b}$$":naming?"":b||"",p?.derivations)
        contextField.text=p?.context||""
        tagField.text=(p?.tags||[]).join("，")
        initial=snapshot()
        open()
        if(page){
            writing.startPage(!pid&&kind==="formula")
            if(!pid&&Array.isArray(templateSheets)&&templateSheets.length){
                writing.applyTemplate(templateSheets)
                initial=snapshot()
            }
            // 旧对比碎片仍带手写标题时，打开即把标题迁移为自动生成的「概念A vs 概念B」。
            if(compareMode&&pid&&sourcePart?.title&&sheet.compareReady&&sourcePart.title!==sheet.compareTitle)
                Qt.callLater(()=>{if(editPopup.visible&&editPopup.pid===pid&&!editPopup.saving)editPopup.save(true)})
            if(!titleField.text){titleField.forceActiveFocus();titleField.selectAll()}
            else if(!pid&&kind==="formula")writing.selectFormula()
            else sheet.rest()
        }
        else if(reference)contextField.forceActiveFocus()
        else if(naming||!titleField.text){titleField.forceActiveFocus();titleField.selectAll()}
        else if(p?.derivations?.length)writing.switchView()
        else {bodyField.forceActiveFocus();if(!pid&&kind==="formula")bodyField.select(2,bodyField.length-2)}
    }
    function save(live,explicitSave){
        if(!visible||saving||leaving||openedAt!==win.libraryEpoch)return false
        if(composing||deriving)return false
        saving=true
        try{return submit(live,explicitSave)}
        finally{saving=false}
    }
    function saveInPlace(){
        if(!testing&&page&&!reference&&!naming&&!(testing&&win.dataSet.concept)){
            if(save(true,true))win.notify("已保存")
            return true
        }
        return save()
    }
    function submit(live,explicitSave){
        flush.stop()
        if(composing||deriving)return false
        Qt.inputMethod.commit()
        if(page)sheet.commitTag()
        if(!compareMode)syncAliasesFromTitle()
        flush.stop()
        if(origin!==win.dataSet.id||libraryPath!==store.folder||(clipRect&&originPage!==store.reader.page)){
            win.notify("来源已切换，请核对文档和页码。草稿已保留")
            return
        }
        if(live&&(!visible||(!explicitSave&&recovered)||reference||naming||(testing&&win.dataSet.concept)))return false
        if(!live&&liveSaved&&snapshot()===initial){close();return true}
        // 对比总结的标题只来自所选概念，不使用标题输入框。
        const finalTitle=compareMode?autoTitle:titleField.text
        let args={id:pid,title:finalTitle,body:bodyField.text,kind:kind,concept:testing&&kind==="concept"}
        if(aux.token)Object.assign(args,aux.guard())
        if(baseStamp){args.expectedBase=baseStamp;args.expectedDoc=origin;args.expectedFolder=libraryPath}
        if(!naming&&!reference){args.color=swatch;args.writeGroup=group;args.live=!!live}
        args.tags=tagField.text.split(/[,，、]/).map(s=>s.trim().replace(/^#/,"")).filter(Boolean)
        args.context=contextField.text;args.writeSource=writeSource
        if(!naming&&!reference)args.aliases=aliases.slice()
        if(!naming&&!reference)args.compareTargets=compareTargets.slice()
        if(kind==="rename"&&descriptionField.text!==win.dataSet.description)args.description=descriptionField.text
        if(reference&&pickedLine!==(sourcePart?.sliceLine??-1))args.line=pickedLine
        if(testing&&kind==="concept"&&sheetName.text.trim())args.sheet=sheetName.text.trim()
        if(writing.touched){writing.resolve();args.derivations=writing.marks}
        let savedSheet=(testing&&kind==="concept")?args.sheet||titleField.text.trim():(testing&&win.dataSet.concept&&!naming)?titleField.text.trim():""
        if(position)args.position=position
        if(!pid&&!naming)args.scatter=win.advanced&&(win.scatter||win.graph)
        if(clipRect){args.rect=clipRect;args.lines=sourceLines}
        if(compareMode&&!finalTitle){
            if(live)return false
            win.notify("对比总结需至少选择 2 个「概念学习」碎片")
            if(sheet)sheet.openComparePicker()
            return false
        }
        if(!compareMode&&!titleField.text.trim()){titleField.forceActiveFocus();win.notify("请填写标题");return}
        if(!naming)board.snapshot()
        if(store.apply(kind==="rename"?"rename":naming?"document":pid?"edit":"create",args)){
            if(libraryPath===store.folder)releaseDraft()
            if(!pid&&!naming&&!reference)pid=store.created
            if(page)writing.persistState()
            if(!testing&&page&&!naming&&!reference&&pid&&ai.configured&&prefs.autoLinkSuggest&&prefs.aiAutoLinkOnSave)
                aiAutoLinkDebounce.restart()
            if(live){
                clipRect=null;sourceLines=[]
                baseStamp=stampFor(pid)
                sourcePart=win.dataSet.items.find(p=>p.id===pid)||sourcePart
                initial=snapshot();liveSaved=true;recovered=false;discard=false
                return true
            }
            close()
            if(naming&&kind!=="rename")win.updateView()
            if(testing&&savedSheet&&win.dataSet.concept)win.showSheet(savedSheet)
            else if(win.mode===0)board.forceActiveFocus()
            return true
        }else {board.previous={};again=false;return false}
    }
    Shortcut{sequence:"Ctrl+S";enabled:editPopup.visible&&!editPopup.deriving&&!formulaReview.visible&&!editPopup.composing;onActivated:editPopup.saveInPlace()}
    Shortcut{sequence:"Ctrl+Return";enabled:editPopup.pageOpen&&!editPopup.deriving&&!formulaReview.visible&&!editPopup.composing;onActivated:{if(writing.exitBlock())return;if(editPopup.flushPage())writing.focusBody()}}
    Shortcut{sequence:"Escape";enabled:editPopup.visible&&!editPopup.deriving&&!editPopup.composing&&!writing.suggesting&&!sheet.popupOpen&&!formulaReview.visible&&!comparison.visible&&!writing.configuring
        onActivated:{
            if(!editPopup.page){editPopup.cancel();return}
            if(writing.sourceMode&&writing.exitSource())return
            if(editPopup.confirmDelete){editPopup.confirmDelete=false;return}
            if(editPopup.discard){editPopup.discard=false;return}
            if(!titleField.activeFocus&&(writing.editing||sheet.tagActive)){sheet.rest();editPopup.flushPage();return}
            editPopup.finish()
        }
    }
    WritingPage{id:sheet;anchors.fill:parent;visible:editPopup.page}
    ColumnLayout {
        id:legacy;visible:!editPopup.page
        anchors.fill:parent;spacing:12
        RowLayout{
        Layout.fillWidth:true
        Text{Accessible.role:Accessible.StaticText;Accessible.name:text;Layout.fillWidth:true;elide:Text.ElideRight;text:editPopup.recovered?(pid||(testing&&kind==="concept")?"已找回草稿":"找回草稿 · 另存"):editPopup.hoverLine>=0?"关联第 "+(editPopup.hoverLine+1)+" 行":kind==="rename"?(testing&&win.dataSet.concept?"重命名概念与链接":"重命名文档"):editPopup.naming?(kind==="concept"?"新建概念":"新建文档"):reference?"引用与说明":pid?"编辑碎片":(testing&&win.dataSet.concept)?"新增义项":kind==="formula"?"编辑公式":"新建碎片";font.pixelSize:19;font.bold:true;color:win.ink}
        Tool{visible:!editPopup.naming&&!editPopup.reference;objectName:"selectImage";text:"选图";onClicked:imagePicker.open()}
        Tool{visible:editPopup.docked;text:prefs.writerWidth>560?"收窄":"加宽";onClicked:prefs.writerWidth=prefs.writerWidth>560?480:770}
        Repeater{model:!editPopup.naming&&!editPopup.reference?[["mint","竹青","#c7d3b8"],["sand","古宣","#e5d9b8"],["lavender","烟紫","#d3c9dd"],["blue","花青","#bfd3dc"],["rose","淡朱磦","#e3c4b8"],["peach","淡赭","#e0cab0"]]:[]
            Tool{objectName:"swatch-"+index;implicitWidth:win.width<540?21:25;hint:modelData[1];onClicked:{editPopup.swatch=modelData[0];editPopup.changed()}
                Rectangle{anchors.centerIn:parent;width:16;height:16;radius:8;color:modelData[2];border.color:editPopup.swatch===modelData[0]?win.accent:"transparent";border.width:2}}
        }
        }
        RowLayout{
            visible:editPopup.reference||(!editPopup.naming&&!!sourcePart?.usage);Layout.fillWidth:true
            Text{Layout.fillWidth:true;elide:Text.ElideRight;color:win.muted;textFormat:Text.PlainText;text:(sourcePart?.originTitle||"")+"   ·   "+(sourcePart?.usage||0)+" 处引用"}
            Tool{objectName:"writeSource";visible:editPopup.reference;text:editPopup.writeSource?"同步修改源碎片":"编辑原文";tint:win.accent;onClicked:{editPopup.writeSource=true;bodyField.forceActiveFocus()}}
        }
        TextField{
            visible:editPopup.reference;Layout.fillWidth:true;id:contextField;objectName:"contextField";onTextChanged:editPopup.changed()
            placeholderText:"仅在此处保存的补充说明";color:win.ink
        }
        Picker {
            id:slice;objectName:"referenceLine";visible:editPopup.reference;Layout.fillWidth:true
            model:editPopup.reference?editPopup.rowLabels(bodyField.text):[]
            currentIndex:editPopup.pickedLine+1;onActivated:i=>editPopup.pickedLine=i-1
        }
        TextField {
            id:normalTitle;objectName:"titleField";Accessible.name:"碎片标题";Layout.fillWidth:true;color:win.ink;placeholderText:!editPopup.naming&&testing&&win.dataSet.concept?"义项名称":"标题";readOnly:editPopup.reference&&!editPopup.writeSource
            onTextChanged:editPopup.changed()
            onTextEdited:editPopup.discard=false
            background:Rectangle{color:win.tools;radius:7;border.color:titleField.activeFocus?win.accent:win.line}
            onAccepted:if(editPopup.naming)editPopup.save();else bodyField.forceActiveFocus()
        }
        ScrollView {
            visible:kind==="rename";Layout.fillWidth:true;Layout.preferredHeight:106;clip:true
            TextArea{id:descriptionField;onTextChanged:editPopup.changed();objectName:"descriptionField";Accessible.name:"文档说明";placeholderText:"文档说明";color:win.ink;wrapMode:TextEdit.Wrap}
        }
        TextField{
            id:sheetName;objectName:"sheetName";onTextChanged:editPopup.changed();visible:testing&&kind==="concept";Layout.fillWidth:true;placeholderText:"首个义项名称，留空作为主定义"
        }
        TextField{
            id:tagField;onTextChanged:editPopup.changed();objectName:"tagField";Layout.fillWidth:true;visible:!editPopup.naming&&(!editPopup.reference||editPopup.writeSource)
            placeholderText:"标签，用逗号分隔";color:win.ink
            background:Rectangle{color:win.tools;radius:7;border.color:tagField.activeFocus?win.accent:win.line}
        }
        Writing {
            id:writing;parent:editPopup.page?sheet.bodySlot:legacy
            pageMode:editPopup.page
            Layout.preferredHeight:editPopup.page?(outline?blockHeight:Math.max(220,sheet.height-270)):-1
            targetLine:editPopup.hoverLine;visible:!editPopup.naming||(testing&&kind==="concept");definition:testing&&kind==="concept"
            Layout.fillWidth:true;Layout.fillHeight:true
            locked:editPopup.reference&&!editPopup.writeSource
            showPreview:!editPopup.page&&(!editPopup.reference||win.height>680)
            onModified:{editPopup.discard=false;editPopup.changed()}
            onSaveRequested:editPopup.save()
        }
        RowLayout {
            Layout.fillWidth:true
            Tool {objectName:"removeCard";visible:!!pid&&!editPopup.discard;text:reference?"移除引用":"删除";tint:win.muted;onClicked:{
                if(editPopup.snapshot()!==editPopup.initial){win.notify("请先保存或放弃修改");return}
                if(!sourcePart.reference&&sourcePart.usage){win.notify("此碎片仍有引用，请先移除引用");return}
                let p=sourcePart;editPopup.close();win.removeItem(p)
            }}
            Item {Layout.fillWidth:true}
            Tool{visible:testing&&win.dataSet.concept&&!editPopup.naming&&win.width>500;text:"保存并新增";onClicked:{if(titleField.text.trim()){editPopup.again=true;editPopup.save()}}}
            Tool{objectName:"cancelEdit";text:editPopup.discard?"放弃修改":editPopup.liveSaved?"已写回 · 关闭":"取消";onClicked:editPopup.cancel()}
            Tool{objectName:"save";text:"保存   Ctrl+S";tint:win.accent;fill:win.hover;enabled:!!titleField.text.trim();onClicked:editPopup.save()}
        }
    }
}
