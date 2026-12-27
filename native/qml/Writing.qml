import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
ColumnLayout {
    id:writer
    objectName:"writingRoot"
    spacing:6
    property alias field:raw
    property bool pageMode:false
    readonly property bool composing:raw.inputMethodComposing||!!tree.input?.inputMethodComposing
    readonly property bool editing:raw.activeFocus||tree.activeFocus
    readonly property bool configuring:derivation.configuring
    readonly property real blockHeight:tree.naturalHeight+(assist.visible&&!assist.floating?assist.height+6:0)+(tree.proposal>=0?38:0)
    // Sheet 制度：开启后顶层带子项的行变成标签；sheetKey 记录当前标签（"__overview__" 表示顶层叶子行）。
    property bool sheets:false
    property string sheetKey:""
    readonly property var sheetList: outline&&tree?tree.sheetList:[]
    readonly property bool sheetOverview: outline&&tree?tree.hasOverview:false
    readonly property string activeSheet: outline&&tree?(tree.sheetView.active?tree.sheetView.title:""):""
    function startPage(focus){
        outline=true
        if(!testing&&typeof editPopup!=="undefined"&&editPopup&&editPopup.pid){
            const raw=store.vaultState("sheets-"+editPopup.pid,"")
            let state=null
            try{state=raw?JSON.parse(raw):null}catch(e){state=null}
            sheets=!!(state&&state.on)
            sheetKey=state&&state.tab?String(state.tab):""
        }else{sheets=false;sheetKey=""}
        tree.start(author.run("parseBody",[raw.text,marks]),0,!focus)
    }
    function persistState(){
        if(testing||!pageMode||!outline)return
        if(tree&&tree.persistFolds)tree.persistFolds()
        if(typeof editPopup!=="undefined"&&editPopup&&editPopup.pid)
            store.setVaultState("sheets-"+editPopup.pid,JSON.stringify({on:sheets,tab:sheetKey}))
    }
    function setSheet(key){
        if(!outline)return
        sheetKey=key||""
        persistState()
        tree.afterSheetChange()
    }
    function scanAutoLinks(){if(outline&&tree&&tree.scanVisibleRowsAutoLinks)tree.scanVisibleRowsAutoLinks()}
    function clearAutoLinks(){if(outline&&tree&&tree.clearAutoLinks)tree.clearAutoLinks()}
    function triggerUnifiedAutoLinks(forceAi){if(outline&&tree&&tree.triggerUnifiedAutoLinks)tree.triggerUnifiedAutoLinks(forceAi)}
    readonly property var aiSuggestions: outline&&tree?tree.aiSuggestions:[]
    readonly property bool aiLinkPending: outline&&tree?tree.manualAiLinkPending:false
    property alias aiBarOpen: tree.aiBarOpen
    function requestManualAiLinks(){if(outline&&tree&&tree.requestManualAiLinks)tree.requestManualAiLinks()}
    function applyAiSuggestion(sug){if(outline&&tree&&tree.applyAiSuggestion)tree.applyAiSuggestion(sug)}
    function applyAllAiSuggestions(){if(outline&&tree&&tree.applyAllAiSuggestions)tree.applyAllAiSuggestions()}
    function dismissAiSuggestion(sug){if(outline&&tree&&tree.dismissAiSuggestion)tree.dismissAiSuggestion(sug)}
    function jumpToAiSuggestion(sug){if(outline&&tree&&tree.jumpToAiSuggestion)tree.jumpToAiSuggestion(sug)}
    function insertMarkdown(mdText){
        const text=String(mdText||"")
        if(!text.trim())return false
        if(outline&&tree&&tree.insertMarkdownText)return tree.insertMarkdownText(text)
        const pos=raw.cursorPosition
        const before=raw.text.slice(0,pos)
        const prefix=before&&!/\n$/.test(before)?"\n":""
        raw.insert(pos,prefix+text+"\n")
        return true
    }
    function focusSheetForLine(lineIdx){
        if(!outline||!tree||lineIdx<0)return
        if(sheets){
            const sk=tree.sheetForLine(lineIdx)
            if(sk&&sk!==sheetKey)setSheet(sk)
        }
        Qt.callLater(()=>tree.revealRowForLine(lineIdx))
    }
    function openConvertDialog(phrase,field){if(outline&&tree)tree.openConvertPopup(phrase,field)}
    function setSelectionLink(field,start,end,query){
        if(!assist)return
        assist.selField=field
        assist.selStart=start
        assist.selEnd=end
        assist.selQuery=String(query||"")
    }
    function treeFocus(){if(outline&&tree)tree.refocus()}
    // 转换为 Sheet / 一键转为平铺。返回 "on" | "off" | "none"（没有可转的分级条目）。
    function toggleSheets(){
        if(!outline)return "none"
        if(!sheets){
            const list=tree.sheetList
            if(!list.length)return "none"
            sheets=true
            sheetKey=tree.hasOverview&&!list.length?"__overview__":list[0].title
            persistState()
            tree.afterSheetChange()
            return "on"
        }
        const prev=tree.sheetView.active&&!tree.sheetView.overview?tree.sheetView.title:""
        sheets=false
        sheetKey=""
        persistState()
        tree.unfoldAllAndFocus(prev)
        return "off"
    }
    function addSheet(){
        if(!outline)return
        const title="未命名 Sheet"
        const parent=author.run("newRow",[title,0,"- "])
        const child=author.run("newRow",["",1,"- "])
        const list=tree.items.slice()
        list.push(parent);list.push(child)
        sheets=true;sheetKey=title
        persistState()
        tree.change(list,list.length-1,0)
        persistState()
    }
    function renameSheet(oldTitle,title){
        if(!outline)return false
        const t=tree.renameSheet(title)
        if(!t)return false
        if(oldTitle&&sheetKey===oldTitle)sheetKey=t
        persistState()
        return true
    }
    function reorderSheet(fromKey,toKey){
        if(!outline||!tree)return false
        if(!tree.reorderSheet(fromKey,toKey))return false
        persistState()
        return true
    }
    // 新建碎片时套用 Sheet 模板：每个模板 sheet 生成一个顶层父行与一条空子行，并直接进入 Sheet 制度。
    function applyTemplate(names){
        const list=(names||[]).map(n=>String(n||"").trim()).filter(Boolean)
        if(!list.length)return false
        outline=true
        assist.reset()
        const rows=[]
        for(const n of list){
            rows.push(author.run("newRow",[n,0,"- "]))
            rows.push(author.run("newRow",["",1,"- "]))
        }
        sheets=true;sheetKey=list[0]
        persistState()
        tree.replaceAll(rows,1)
        persistState()
        return true
    }
    function focusBody(){
        if(outline){
            const first=tree.firstVisible()
            tree.focusAt(first>=0?first:0,0)
        }else raw.forceActiveFocus()
    }
    // 代码块 / 推导块处于「源码」态时，Esc 先退出源码而不是离开整个书写页。
    readonly property bool sourceMode:outline&&!!tree.sourceId
    function exitSource(){return tree.exitSource()}
    // Ctrl+Enter：焦点在代码块 / 推导块内时退出块并在其后新建一行（否则沿用保存并回到首行）。
    function exitBlock(){return outline&&tree.exitBlockFromFocus()}
    function selectFormula(){if(tree.input)tree.input.select(2,Math.max(2,tree.input.length-2))}
    function hitLine(item,x,y){return tree.lineAt(item,x,y)}
    function insertSnippet(key){if(!assist.field)focusBody();assist.insert(key)}
    function insertBlock(fence){
        if(!outline){
            if(!assist.field)focusBody()
            assist.insert((assist.field.cursorPosition?"\n":"")+fence+"\n\n"+fence+"\n",true)
            return
        }
        // 围栏块不带列表标记，使 """ / ::: 序列化后位于行首。
        let baseDepth = tree.items[tree.current]?.depth || 0
        if (tree.sheetMode && tree.sheetView.active && !tree.sheetView.overview)
            baseDepth = Math.max(1, baseDepth)
        const entry=author.run("newRow",[fence+"\n\n"+fence,baseDepth,""])
        const list=tree.items.slice()
        const at=Math.max(0,Math.min(tree.current+1,list.length))
        list.splice(at,0,entry)
        tree.change(list,at,0)
    }
    function insertCodeBlock(){insertBlock("\"\"\"")}
    function insertDerivationBlock(){
        if(outline){tree.insertDerivBlock();return}
        insertBlock(":::")
    }
    // Markdown 表格：首行为表头，第二行为分隔行，其余为数据行。
    function tableText(rows,cols){
        const line=cells=>"| "+cells.join(" | ")+" |"
        const blank=Array.from({length:cols},()=>"")
        const lines=[line(blank),line(blank.map(()=>"---"))]
        for(let r=1;r<rows;++r)lines.push(line(blank))
        return lines.join("\n")
    }
    function insertTable(rows,cols){
        rows=Math.max(1,Math.min(20,Math.round(rows)));cols=Math.max(1,Math.min(12,Math.round(cols)))
        const text=tableText(rows,cols)
        if(!outline){
            if(!assist.field)focusBody()
            const field=assist.field
            const at=field.selectionStart,end=field.selectionEnd
            const before=field.text.slice(0,at)
            const prefix=before&&!/\n[ \t]*$/.test(before)?"\n":""
            assist.replaceAt(at,end,prefix+text+"\n",[])
            field.cursorPosition=Math.min(field.length,at+prefix.length+2)
            return
        }
        let baseDepth = tree.items[tree.current]?.depth || 0
        if (tree.sheetMode && tree.sheetView.active && !tree.sheetView.overview)
            baseDepth = Math.max(1, baseDepth)
        const entry=author.run("newRow",[text,baseDepth,""])
        const list=tree.items.slice()
        const pos=Math.max(0,Math.min(tree.current+1,list.length))
        list.splice(pos,0,entry)
        tree.change(list,pos,2)
    }
    function unmark(){tree.unmark()}
    readonly property bool marked:!!tree.items[tree.current]?.mode
    property bool definition:false
    property int targetLine:-1
    property bool locked:false
    property bool showPreview:true
    property bool outline:false
    property var marks:[]
    property var savedAnchors:[]
    property bool touched:false
    property bool syncing:false
    readonly property bool suggesting:assist.visible
    readonly property bool deriving:derivation.visible
    signal modified()
    signal saveRequested()
    function load(value,blocks){
        syncing=true;outline=false;assist.reset();tree.clear()
        raw.text=value
        marks=blocks||[];updateAnchors();touched=false;syncing=false
    }
    function updateAnchors(){
        savedAnchors=marks.map(m=>({anchor:author.run("anchor",[raw.text,m.line]),mode:m.mode}))
    }
    function resolvedMarks(){
        if(!savedAnchors.length)return marks
        return savedAnchors.map(m=>({line:author.run("resolve",[raw.text,m.anchor]),mode:m.mode})).filter(m=>m.line>=0)
    }
    function resolve(){marks=resolvedMarks()}
    function switchView(){
        Qt.inputMethod.commit()
        if(outline){
            let offset=tree.offset()
            outline=false;raw.forceActiveFocus();raw.cursorPosition=Math.min(offset,raw.length)
        }else{
            let line=raw.text.slice(0,raw.cursorPosition).split("\n").length-1
            resolve()
            let items=author.run("parseBody",[raw.text,marks])
            if(!items?.length)return
            outline=true;tree.start(items,line)
        }
    }
    function configure(){derivation.configure()}
    function openDerivation(){
        if(!outline)switchView()
        if(outline)tree.derive(tree.proposal>=0?tree.proposal:tree.current)
    }
    function sync(rows){
        let state=author.run("serialize",[rows])
        if(!state)return
        syncing=true;raw.text=state.body;marks=state.marks;updateAnchors();syncing=false
        touched=true;modified()
    }
    function insertImage(value){
        if(!assist.field)focusBody()
        assist.insert((assist.field.cursorPosition?"\n":"")+value+"\n",true)
    }
    function keys(e){
        if(locked||assist.field?.inputMethodComposing)return false
        if((e.modifiers&Qt.ControlModifier)&&e.key===Qt.Key_V){
            let value=store.pasteImage()
            if(value){assist.insert(value,true);return true}
            return false
        }
        return assist.key(e)
    }
    Flow {
        Layout.fillWidth:true;visible:!writer.pageMode&&!writer.locked&&!writer.definition;spacing:3
        Tool{objectName:"outline";text:writer.outline?"源码":"大纲";hint:writer.outline?"切回 Markdown":"切换到大纲";onClicked:writer.switchView()}
        Tool{text:"分式";onClicked:assist.insert("frac")}
        Tool{text:"根号";onClicked:assist.insert("sqrt")}
        Tool{text:"矩阵";onClicked:assist.insert("matrix")}
        Tool{text:"概念";onClicked:assist.insert("[[")}
        Tool{objectName:"derive";text:"推导";hint:"自由推导";tint:win.accent;onClicked:writer.openDerivation()}
        Tool{visible:writer.outline&&tree.items[tree.current]?.mode!==undefined;text:"转普通块";onClicked:tree.unmark()}
    }
    ScrollView{
        id:scroll;visible:!writer.outline
        Layout.fillWidth:true;Layout.fillHeight:true;Layout.minimumHeight:54;clip:true
        TextArea{
            id:raw;objectName:"bodyField";Accessible.name:"碎片正文";textFormat:TextEdit.PlainText
            color:win.ink;wrapMode:TextEdit.Wrap;selectByMouse:true;padding:11;font.pixelSize:15
            readOnly:writer.locked
            Rectangle{
                visible:writer.targetLine>=0
                property int offset:writer.targetLine<1?0:raw.text.split("\n").slice(0,writer.targetLine).join("\n").length+1
                property rect area:raw.positionToRectangle(Math.min(offset,raw.length))
                x:5;width:raw.width-10;y:area.y-1;height:area.height+2;radius:3
                color:Qt.alpha(win.accent,0.12);border.color:win.accent
            }
            placeholderText:writer.definition?"可直接填写定义，也可先建空概念":"输入 Markdown，使用 [[ 链接概念，使用 $$…$$ 编辑公式"
            onTextChanged:if(!writer.syncing){writer.touched=true;writer.modified()}
            background:Rectangle{visible:!writer.pageMode;color:win.tools;radius:7;border.color:raw.activeFocus?win.accent:win.line}
            Keys.onPressed:e=>{
                if(writer.keys(e)){e.accepted=true;return}
                if(!readOnly&&!inputMethodComposing&&(e.modifiers&Qt.ControlModifier)&&!(e.modifiers&Qt.ShiftModifier)&&e.key===Qt.Key_V){
                    const rawClip=tree.clipboardText()
                    const cleaned=tree.normalizePastedLatex(rawClip)
                    if(cleaned!==rawClip){
                        const a=selectionStart,b=selectionEnd
                        remove(a,b);insert(a,cleaned)
                        cursorPosition=a+cleaned.length
                        e.accepted=true
                        return
                    }
                }
                if(readOnly||inputMethodComposing||!(e.key===Qt.Key_Tab||e.key===Qt.Key_Backtab))return
                let start=text.slice(0,cursorPosition).lastIndexOf("\n")+1
                if(e.key===Qt.Key_Backtab||e.modifiers&Qt.ShiftModifier){
                    let lead=text.slice(start).match(/^ {1,2}|\t/)
                    if(lead)remove(start,start+lead[0].length)
                }else insert(start,"  ")
                e.accepted=true
            }
        }
    }
    Outline{
        id:tree;objectName:"outlineTree";visible:writer.outline
        sheetMode:writer.sheets;sheetKey:writer.sheetKey
        Layout.fillWidth:true;Layout.fillHeight:true;Layout.minimumHeight:54
    }
    Tool{
        visible:tree.proposal>=0&&writer.outline
        text:"开启公式推导    Enter";tint:win.accent;onClicked:writer.openDerivation()
    }
    Assist{host:writer;
        id:assist;objectName:"mathCompletion"
        floating:(linking&&(!testing||win.width>=1000))||(!testing&&!linking&&assist.choices.length>0)
        field:(typeof editPopup!=="undefined"&&typeof sheet!=="undefined"&&editPopup.page&&sheet.titleInput.activeFocus)?sheet.titleInput:(writer.outline?tree.input:raw)
        mathOnly:tree.mathLine
        suppressed:writer.outline&&tree.inCodeEditor
    }
    ScrollView{
        visible:writer.showPreview&&!writer.definition&&!assist.visible&&win.height>590&&!!raw.text&&tree.proposal<0
        Layout.fillWidth:true;Layout.preferredHeight:Math.min(130,win.height*.16);clip:true
        Content{width:writer.width-18;body:visible&&writer.visible?raw.text:"";reading:true}
    }
    Derivation{id:derivation}
}
