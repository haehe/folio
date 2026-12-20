import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
ColumnLayout {
    id:writer
    spacing:6
    property alias field:raw
    property bool pageMode:false
    readonly property bool composing:raw.inputMethodComposing||!!tree.input?.inputMethodComposing
    readonly property bool editing:raw.activeFocus||tree.activeFocus
    readonly property bool configuring:derivation.configuring
    readonly property real blockHeight:tree.naturalHeight+(assist.visible&&!assist.floating?assist.height+6:0)+(tree.proposal>=0?38:0)
    function startPage(focus){
        outline=true
        tree.start(author.run("parseBody",[raw.text,marks]),0,!focus)
    }
    function focusBody(){if(outline)tree.focusAt(0,0);else raw.forceActiveFocus()}
    function selectFormula(){if(tree.input)tree.input.select(2,Math.max(2,tree.input.length-2))}
    function hitLine(item,x,y){return tree.lineAt(item,x,y)}
    function insertSnippet(key){if(!assist.field)focusBody();assist.insert(key)}
    function insertBlock(fence){
        if(!outline){
            if(!assist.field)focusBody()
            assist.insert((assist.field.cursorPosition?"\n":"")+fence+"\n\n"+fence+"\n",true)
            return
        }
        const entry=author.run("newRow",[fence+"\n\n"+fence,0,"- "])
        const list=tree.items.slice()
        const at=Math.max(0,Math.min(tree.current+1,list.length))
        list.splice(at,0,entry)
        tree.change(list,at,fence.length+1)
    }
    function insertCodeBlock(){insertBlock("\"\"\"")}
    function insertDerivationBlock(){
        if(outline){tree.insertDerivBlock();return}
        insertBlock(":::")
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
        id:tree;visible:writer.outline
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
    }
    ScrollView{
        visible:writer.showPreview&&!writer.definition&&!assist.visible&&win.height>590&&!!raw.text&&tree.proposal<0
        Layout.fillWidth:true;Layout.preferredHeight:Math.min(130,win.height*.16);clip:true
        Content{width:writer.width-18;body:visible&&writer.visible?raw.text:"";reading:true}
    }
    Derivation{id:derivation}
}
