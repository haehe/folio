import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import "SearchRank.js" as SearchRank
RowLayout {
    id:assist
    property bool floating:false
    parent:floating?panel.contentItem:(host||null)
    property Item host
    readonly property var hostWin:(typeof editPopup!=="undefined"&&editPopup&&editPopup.hostWindow)?editPopup.hostWindow:win
    Popup {
        id:panel;parent:assist.hostWin.contentItem;focus:false;modal:false;closePolicy:Popup.NoAutoClose
        readonly property bool latexMode:!testing&&!assist.linking
        readonly property rect caretRect:{
            if(!latexMode||!assist.field)return Qt.rect(0,0,0,0)
            const r=assist.field.cursorRectangle
            const tl=assist.field.mapToItem(assist.hostWin.contentItem,r.x,r.y)
            return Qt.rect(tl.x,tl.y,r.width,r.height)
        }
        x:latexMode?Math.max(8,Math.min(caretRect.x,assist.hostWin.width-width-8)):(!testing&&assist.linking)?14:16
        y:latexMode?(caretRect.y+caretRect.height+6+height>assist.hostWin.height-8?Math.max(8,caretRect.y-height-6):caretRect.y+caretRect.height+6):(!testing&&assist.linking)?win.bar+10:Math.min(76,Math.max(8,assist.hostWin.height-height-24))
        width:latexMode?340:(!testing&&assist.linking)?Math.min(620,Math.max(420,assist.hostWin.width*.44)):Math.min(390,assist.hostWin.width*.36)
        height:latexMode?Math.min(340,assist.choices.length*42+16):(!testing&&assist.linking)?Math.max(320,assist.hostWin.height-y-20):Math.min(assist.hostWin.height-24,Math.max(126,assist.choices.length*32+28))
        visible:assist.floating&&assist.choices.length>0&&!!assist.host?.visible
        background:Paper{
            lift:true
            radius:panel.latexMode?10:13
            color:panel.latexMode?(win.dark?"#1f2429":"#fbfcf9"):win.card
            border.color:panel.latexMode?(win.dark?"#3f4954":"#cfd6ce"):(win.dark?"#3c3c3c":"#dfdfda")
        }
        enter:Transition{NumberAnimation{property:"opacity";from:0;to:1;duration:win.reduced?0:115}}
    }
    anchors.fill:floating?parent:null
    property var field:null
    property bool mathOnly:false
    property bool suppressed:false
    property string selQuery:""
    property int selStart:-1
    property int selEnd:-1
    property var selField:null
    // Deactivating the window clears activeFocus but retains the focus-scope owner.
    readonly property bool editing:!!field?.visible&&(field.activeFocus||(!win.active&&field.focus))
    property string prefix:editing&&!field.readOnly&&!field.inputMethodComposing?field.text.slice(0,field.cursorPosition):""
    property string dismissed:""
    property var link:mathOnly?null:prefix.match(/\[\[([^\[\]\n|]*)$/)
    property bool linking:!!link||(!suppressed&&selQuery.length>0&&!!selField)
    property var expandedFrag:null
    readonly property string kindNotice:{
        if(testing||!link)return ""
        const q=link[1].trim().toLowerCase()
        if(!q)return ""
        const hit=(store.allFragments()||[]).find(f=>f.kind==="text"&&((f.title||"").toLowerCase()===q||(f.aliases||[]).some(a=>a.toLowerCase()===q)))
        return hit?"思考笔记不参与双链关联，可将碎片设为「概念学习」后关联":""
    }
    property int pageSize:testing?8:18
    property var choices:{
        if(!link||allChoices.length<=pageSize)return allChoices
        let shown=allChoices.slice(0,pageSize)
        let last=allChoices[allChoices.length-1]
        if(last?.create)shown.push(last)
        if(allChoices.length>shown.length)shown.push({more:true,insertText:"展开更多（"+(allChoices.length-shown.length)+"）"})
        return shown
    }
    property var allChoices:{
        if(suppressed)return []
        const selMode=!link&&selQuery.length>0&&!!selField
        if(!selMode&&(!prefix||dismissed===prefix))return []
        if(link||selMode){
            const rawQuery=link?link[1]:selQuery
            if(!testing){
                if(expandedFrag){
                    return (expandedFrag.lines||[]).map(l=>({
                        isLine:true,lineIndex:l.n,lineText:l.text,
                        targetTitle:expandedFrag.aliasUsed||expandedFrag.sheetTitle,
                        fragTitle:expandedFrag.sheetTitle,docTitle:expandedFrag.conceptTitle,
                        insertText:(expandedFrag.aliasUsed||expandedFrag.sheetTitle)+"#L"+(l.n+1)+"|"+l.text.replace(/[\[\]|]/g," ").trim(),
                        previewLines:[l.text]
                    }))
                }
                const q=rawQuery.trim().toLowerCase()
                const frags=(store.allFragments()||[]).filter(f=>f.kind!=="text")
                const aliases=f=>(f.aliases||[]).map(a=>a.toLowerCase())
                const matchedAlias=f=>{
                    const list=aliases(f),exact=list.indexOf(q),prefix=list.findIndex(a=>a.startsWith(q))
                    const at=exact>=0?exact:(prefix>=0?prefix:-1)
                    return at>=0?(f.aliases||[])[at]:null
                }
                let ranked=[]
                if(q){
                    for(const f of frags){
                        const fullTags=(f.tags||[]).concat(win.sheetTagsOf(f))
                        const cls=SearchRank.classify({title:f.title,aliases:f.aliases,body:f.body,tags:fullTags,docTitle:f.docTitle},q)
                        if(cls.tier>0)ranked.push({f:f,tier:cls.tier,score:cls.score,snippetHtml:cls.snippetHtml})
                    }
                    ranked.sort((a,b)=>a.tier-b.tier||b.score-a.score)
                }else{
                    ranked=frags.map(f=>({f:f,tier:0,score:0,snippetHtml:""}))
                }
                const mapped=ranked.map(r=>{
                    const f=r.f
                    const alias=q?matchedAlias(f):null
                    return {insertText:alias||f.title,aliasUsed:alias||null,sheetTitle:f.title,conceptTitle:f.docTitle,
                        previewLines:f.previewLines,docId:f.docId,id:f.id,aliases:f.aliases||[],lines:f.lines||[],
                        tier:r.tier,snippetHtml:r.snippetHtml}
                })
                const out=q?SearchRank.attachTierHeaders(mapped):mapped
                if(q&&!kindNotice&&!ranked.some(r=>(r.f.title||"").toLowerCase()===q||(r.f.aliases||[]).some(a=>a.toLowerCase()===q)))
                    out.push({create:"新建碎片",insertText:rawQuery.trim(),conceptTitle:"当前文档 · "+(win.dataSet.title||""),previewLines:["选择后询问碎片类型，并在当前文档中创建"],tier:0})
                return out
            }
            return author.run("candidates",[win.dataSet.docs.filter(d=>d.concept).map(d=>({id:d.id,title:d.title,description:d.description,concept:true,sheets:d.sheets})),rawQuery])||[]
        }
        if(!/\\[a-zA-Z]*$/.test(prefix))return []
        return author.run("completion",[prefix,mathOnly])||[]
    }
    property int pick:0
    property var stops:[]
    property int stop:-1
    property int previous:0
    property int finish:0
    property var target:null
    onFieldChanged:reset()
    onChoicesChanged:if(pick>=choices.length)pick=0
    onPrefixChanged:{pick=0;pageSize=testing?8:18;expandedFrag=null;if(dismissed&&dismissed!==prefix)dismissed=""}
    visible:choices.length>0
    Layout.fillWidth:true
    Layout.preferredHeight:Math.min(128,choices.length*32)
    Layout.minimumHeight:32
    function reset(){stops=[];stop=-1;target=null;dismissed="";expandedFrag=null;selQuery="";selStart=-1;selEnd=-1;selField=null}
    function selectStop(n){
        let delta=field.length-previous
        if(stop>=0){
            for(let j=stop;j<stops.length;j++){
                if(j>stop)stops[j].start+=delta
                stops[j].end+=delta
            }
            finish+=delta
        }
        previous=field.length
        if(n>=stops.length){field.cursorPosition=finish;reset();return}
        stop=Math.max(0,n)
        field.cursorPosition=stops[stop].start
        field.select(stops[stop].start,stops[stop].end)
    }
    function replaceAt(at,end,s,slots){
        let f=field
        reset()
        f.forceActiveFocus()
        if(end>at)f.remove(at,end)
        f.insert(at,s)
        finish=at+s.length;f.cursorPosition=finish
        dismissed=f.text.slice(0,finish)
        if(slots?.length){
            target=f;previous=f.length
            stops=slots.map(t=>({start:t.start+at,end:t.end+at}))
            selectStop(0)
        }
    }
    function accept(n){
        let entry=choices[n]
        if(!entry)return
        const selMode=!link&&selQuery.length>0&&!!selField
        const f=selMode?selField:field
        if(!f||f.readOnly||f.inputMethodComposing)return
        if(entry.more){
            let first=pageSize
            pageSize+=(testing?12:20);pick=Math.min(first,choices.length-1);f.forceActiveFocus()
            return
        }
        if(selMode){
            const s0=selStart,s1=selEnd,isCreate=!!entry.create,createName=entry.insertText
            reset()
            f.forceActiveFocus()
            if(s1>=s0&&s1<=f.length){
                f.remove(s0,s1)
                f.insert(s0,"[["+createName+"]]")
                f.cursorPosition=s0+createName.length+4
            }
            if(isCreate&&!testing)win.openConvertDialog(createName,f)
            return
        }
        let end=f.cursorPosition
        if(link){
            let after=f.text.slice(end)
            const isCreate=!!entry.create,createName=entry.insertText
            replaceAt(end-link[1].length,end+(after.startsWith("]]")?2:0),createName+"]]",[])
            if(entry.isLine)expandedFrag=null
            if(isCreate&&!testing)win.openConvertDialog(createName,f)
        }else replaceAt(entry.at,end,entry.text,entry.slots)
    }
    function insert(value,plain){
        let f=field
        if(!f||f.readOnly)return
        if(plain||value==="[["){replaceAt(f.selectionStart,f.selectionEnd,value,[]);dismissed="";return}
        let wrap=!mathOnly&&!author.run("mathEnvironment",[f.text.slice(0,f.selectionStart)])
        let item=author.run("snippet",[value])
        if(!item)return
        let slots=item.slots.map(s=>({start:s.start+(wrap?2:0),end:s.end+(wrap?2:0)}))
        replaceAt(f.selectionStart,f.selectionEnd,wrap?"$$"+item.text+"$$":item.text,slots)
    }
    function key(e){
        if(!field||field.readOnly||field.inputMethodComposing)return false
        let k=e.key,shift=e.modifiers&Qt.ShiftModifier,tab=k===Qt.Key_Tab||k===Qt.Key_Backtab
        if(e.modifiers&(Qt.ControlModifier|Qt.AltModifier|Qt.MetaModifier))return false
        if(choices.length&&linking&&!testing){
            if(k===Qt.Key_Down||k===Qt.Key_Up){pick=(pick+(k===Qt.Key_Down?1:choices.length-1))%choices.length;return true}
            if(k===Qt.Key_Escape){
                if(expandedFrag){expandedFrag=null;pick=0;return true}
                if(selQuery){reset();return true}
                dismissed=prefix;return true
            }
            if(k===Qt.Key_Return||k===Qt.Key_Enter||tab){
                if(!expandedFrag&&tab&&choices[pick]?.lines?.length){expandedFrag=choices[pick];pick=0;return true}
                accept(pick);return true
            }
            return false
        }
        if(choices.length){
            if(k===Qt.Key_Down||k===Qt.Key_Up)pick=(pick+(k===Qt.Key_Down?1:choices.length-1))%choices.length
            else if(tab||k===Qt.Key_Return||k===Qt.Key_Enter)accept(pick)
            else if(k===Qt.Key_Escape)dismissed=prefix
            else if(!link&&k>=Qt.Key_1&&k<=Qt.Key_9&&k-Qt.Key_1<choices.length)accept(k-Qt.Key_1)
            else return false
            return true
        }
        if(!tab)return false
        if(target===field&&stop>=0&&field.cursorPosition>=stops[stop].start&&field.cursorPosition<=finish+field.length-previous){
            selectStop(stop+((shift||k===Qt.Key_Backtab)?-1:1));return true
        }
        if(!shift&&(mathOnly||author.run("mathEnvironment",[prefix]))){
            let m=author.run("snippet",[prefix])
            if(m){replaceAt(m.at,field.cursorPosition,m.text,m.slots);return true}
        }
        return false
    }
    ColumnLayout{
        Layout.fillWidth:true;Layout.fillHeight:true;spacing:0
        Text{
            visible:assist.linking&&!testing
            Layout.fillWidth:true;font.pixelSize:13;font.bold:true;color:win.ink;textFormat:Text.PlainText
            padding:10;leftPadding:12;rightPadding:12;bottomPadding:2
            text:assist.expandedFrag?"选择具体行":"关联碎片"
        }
        Text{
            visible:assist.linking&&!testing
            Layout.fillWidth:true;font.pixelSize:11;color:win.muted;textFormat:Text.PlainText
            padding:0;leftPadding:12;rightPadding:12;bottomPadding:8
            text:assist.expandedFrag?
                ("← Esc 返回   ·   "+(assist.expandedFrag?.sheetTitle||"")+"   ·   ↑↓ 选行，Enter 关联")
                :
                ("输入标题或别名匹配碎片   ·   Enter 关联   ·   Tab 展开选行")
        }
        Text{
            visible:!!assist.kindNotice&&!testing
            Layout.fillWidth:true;font.pixelSize:11;color:"#b06f6f";textFormat:Text.PlainText
            padding:0;leftPadding:12;rightPadding:12;bottomPadding:8
            text:assist.kindNotice
        }
        ListView{
            id:menu;clip:true;Layout.fillWidth:true;Layout.fillHeight:true
            model:assist.choices;currentIndex:assist.pick
            onCurrentIndexChanged:if(currentIndex>=0)positionViewAtIndex(currentIndex,ListView.Contain)
            ScrollBar.vertical:ScrollBar{}
            delegate:Item{
                objectName:"candidate"+index
                width:menu.width-10
                readonly property real tierHeaderH:modelData.tierStart?20:0
                height:tierHeaderH+(modelData.isLine?lineBody.implicitHeight+14:(!testing&&!assist.linking?40:34))
                Row{
                    visible:!!modelData.tierStart
                    width:parent.width;height:18;spacing:6;y:1
                    Rectangle{width:10;height:2;radius:1;color:modelData.tierColor||win.accent;anchors.verticalCenter:parent.verticalCenter}
                    Text{text:modelData.tierLabel||"";font.pixelSize:11;font.bold:true;color:modelData.tierColor||win.accent;textFormat:Text.PlainText;anchors.verticalCenter:parent.verticalCenter}
                    Rectangle{height:2;width:Math.max(12,parent.width-96);radius:1;color:modelData.tierColor||win.accent;opacity:.6;anchors.verticalCenter:parent.verticalCenter}
                }
                Item{
                    id:latexRow
                    visible:!testing&&!assist.linking&&!modelData.isLine
                    y:parent.tierHeaderH;width:parent.width;height:parent.height-parent.tierHeaderH
                    property bool active:assist.pick===index
                    Rectangle{anchors.fill:parent;radius:7;color:latexRow.active?Qt.alpha(win.accent,win.dark?0.24:0.14):"transparent"}
                    Rectangle{visible:latexRow.active;x:0;y:0;width:3;height:latexRow.height;color:win.accent}
                    Rectangle{
                        x:9;y:6;width:48;height:28;radius:6
                        color:win.dark?"#2a3139":"#eef2ec"
                        border.color:win.dark?"#3a444f":"#d9e0d7";border.width:1
                        Image{
                            anchors.fill:parent;anchors.margins:3
                            source:latexRow.visible?win.math(modelData.preview||modelData.template||modelData.command,true,latexRow.active?win.accent:win.ink):""
                            mipmap:true;fillMode:Image.PreserveAspectFit
                        }
                    }
                    Column{
                        x:66;y:5;width:parent.width-66-(index<9?28:0);spacing:1
                        Text{width:parent.width;text:modelData.template||modelData.command||"";font.family:"Consolas";font.pixelSize:13;color:latexRow.active?win.accent:win.ink;elide:Text.ElideRight;textFormat:Text.PlainText}
                        Text{width:parent.width;text:modelData.name||"";font.pixelSize:11;color:win.muted;elide:Text.ElideRight;textFormat:Text.PlainText}
                    }
                    Rectangle{
                        visible:index<9
                        anchors.right:parent.right;anchors.rightMargin:9;anchors.verticalCenter:parent.verticalCenter
                        width:20;height:20;radius:5
                        color:win.dark?"#2b323a":"#ecefe9"
                        border.color:win.dark?"#434e5a":"#cfd6ce";border.width:1
                        Text{anchors.centerIn:parent;text:String(index+1);font.pixelSize:11;font.bold:true;color:latexRow.active?win.accent:win.ink}
                    }
                    HoverHandler{onHoveredChanged:if(hovered)assist.pick=index}
                    TapHandler{onTapped:assist.accept(index)}
                }
                Tool{
                    visible:!modelData.isLine&&(testing||assist.linking)
                    y:parent.tierHeaderH;width:parent.width;height:parent.height-parent.tierHeaderH;aligned:true;focusPolicy:Qt.NoFocus
                    text:assist.linking?
                        (modelData.create?"＋ "+modelData.create+"  ":"")+
                        (modelData.aliasUsed?modelData.aliasUsed+"  ·  "+modelData.sheetTitle+(testing?"":"  ·  "+(modelData.conceptTitle||modelData.docTitle||"")):modelData.insertText+(testing?"":"  ·  "+(modelData.conceptTitle||modelData.docTitle||"")))
                        :
                        (index<9?index+1+"    ":"      ")+(modelData.command||"")+"    "+(modelData.name||"")
                    fill:assist.pick===index?win.hover:"transparent"
                    tint:assist.pick===index?win.accent:win.ink
                    onHoveredChanged:if(hovered&&assist.linking)assist.pick=index
                    onClicked:assist.accept(index)
                }
                Item{
                    visible:!!modelData.isLine
                    anchors.fill:parent
                    Rectangle{anchors.fill:parent;radius:7;color:assist.pick===index?win.hover:"transparent"}
                    Text{
                        id:lineBody
                        x:10;y:7;width:parent.width-20
                        font.pixelSize:13;color:assist.pick===index?win.accent:win.ink
                        wrapMode:Text.Wrap;textFormat:Text.PlainText
                        text:(modelData.lineIndex+1)+"   "+modelData.lineText
                    }
                    HoverHandler{onHoveredChanged:if(hovered)assist.pick=index}
                    TapHandler{onTapped:assist.accept(index)}
                }
            }
        }
    }
    ScrollView{
        visible:assist.linking&&assist.width>305;clip:true
        Layout.preferredWidth:assist.width*.48;Layout.fillHeight:true
        Column{
            width:assist.width*.48-12;spacing:6
            property var selected:assist.choices[assist.pick]
            Text{width:parent.width;elide:Text.ElideRight;textFormat:Text.PlainText;font.bold:true;color:win.link
                text:parent.selected?.sheetTitle?win.displayTitle(parent.selected.sheetTitle,parent.selected.aliases):(parent.selected?.fragTitle||parent.selected?.conceptTitle||parent.selected?.docTitle||parent.selected?.create||"")}
            Text{
                visible:!!parent.selected?.snippetHtml
                width:parent.width;wrapMode:Text.Wrap;font.pixelSize:13;color:win.ink;textFormat:Text.RichText
                text:parent.selected?.snippetHtml||""
            }
            Content{width:parent.width;body:parent.selected?.previewLines?.join("\n")||(parent.selected?.more?"继续查看候选":parent.selected?.create?"保存后创建":"暂无定义");px:14}
            Text{width:parent.width;font.pixelSize:11;color:win.muted;textFormat:Text.PlainText
                visible:assist.linking&&!assist.expandedFrag&&!testing
                text:"Enter 关联碎片   ·   Tab 展开选行"}
        }
    }
}
