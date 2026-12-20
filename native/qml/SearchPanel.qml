import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
SidePanel {
    id:searchPane
    objectName:"globalSearch"
    property int scope:0
    property bool adding:false
    property var moving:null
    function cancelDrag(){
        moving=null
        board.clearGhost()
    }
    function resolve(row){
        if(!row||!row.doc||row.sid)return row
        return store.search(row.title||row.owner).find(p=>p.doc===row.doc&&p.id===row.id)
    }
    Shortcut{sequence:"Escape";enabled:!!searchPane.moving;onActivated:searchPane.cancelDrag()}
    property string token:""
    readonly property var rows:{
        if(!visible)return []
        const data=win.dataSet
        const key=token.toLowerCase()
        let found=[]
        if(scope!==1)for(const doc of data.docs){
            if(!key||[doc.title,doc.label,doc.description].some(v=>v&&v.toLowerCase().includes(key)))
                found.push({id:doc.id,title:doc.title,owner:doc.concept?"概念":doc.paper?"论文精读":"文档",concept:doc.concept})
        }
        if(scope!==2){
            if(key)found=found.concat(store.search(token))
            else {
                for(const p of data.items)if(!p.reference)
                    found.push({title:p.title,sid:p.sid,id:p.id,doc:data.id,owner:data.title,body:p.body})
                for(const p of store.sources())
                    found.push({title:p.title,id:p.id,doc:p.documentId,owner:p.origin,body:p.body})
            }
        }
        return found
    }
    function update(){
        delay.stop()
        if(field.inputMethodComposing)return
        token=field.text.trim()
        list.currentIndex=rows.length?0:-1
        list.positionViewAtBeginning()
    }
    function show(){
        if(study.visible)study.close()
        win.catalog=false;win.drawer=false
        scope=0;field.clear();open();update();field.forceActiveFocus()
    }
    function visit(row){
        if(!row)return
        close()
        side.go(row.doc||row.id,row.doc?row.id:"")
    }
    function insert(row){
        if(!row)return
        row=resolve(row)
        if(!row||!row.sid&&!row.concept||row.concept&&row.id===win.dataSet.id)return
        adding=true
        try{
            if(store.apply(row.sid?"reference":"referenceConcept",{sid:row.sid,conceptId:row.id})){
                win.notify("已引用到《"+win.dataSet.title+"》")
                field.forceActiveFocus()
            }
        }finally{adding=false}
    }
    onClosed:{cancelDrag();delay.stop();field.clear();token=""}
    Timer{id:delay;interval:90;onTriggered:searchPane.update()}
    contentItem:ColumnLayout{
        spacing:10
        RowLayout{
            Glyph{objectName:"queryIcon";symbol:"search";tint:win.link;Layout.preferredWidth:17;Layout.preferredHeight:17}
            Text{text:"全库检索";font.pixelSize:14;font.bold:true;color:win.ink;Layout.fillWidth:true}
            Tool{objectName:"closeSearch";symbol:"close";hint:"关闭检索";tint:win.muted;onClicked:searchPane.close()}
        }
        TextField{
            id:field;objectName:"globalQuery";Layout.fillWidth:true;implicitHeight:35
            placeholderText:"检索碎片、文档与概念";Accessible.name:placeholderText;selectByMouse:true
            color:win.ink;placeholderTextColor:win.writerMuted;leftPadding:10;rightPadding:30
            background:Rectangle{radius:7;color:win.surface;border.color:field.activeFocus?win.link:win.writerLine}
            Tool{visible:!!field.text;symbol:"close";width:26;height:26;tint:win.writerMuted;hint:"清空搜索";anchors.right:parent.right;anchors.verticalCenter:parent.verticalCenter;onClicked:{field.clear();searchPane.update();field.forceActiveFocus()}}
            onTextChanged:if(searchPane.visible&&!inputMethodComposing)delay.restart()
            onInputMethodComposingChanged:if(!inputMethodComposing&&searchPane.visible)delay.restart()
            Keys.onPressed:e=>{
                if(inputMethodComposing)return
                if(delay.running)searchPane.update()
                if(e.key===Qt.Key_Return||e.key===Qt.Key_Enter){
                    let row=searchPane.rows[list.currentIndex]
                    if(e.modifiers&Qt.ControlModifier)searchPane.insert(row);else searchPane.visit(row)
                }else if(e.key===Qt.Key_Up||e.key===Qt.Key_Down){
                    list.currentIndex=Math.min(list.count-1,Math.max(0,list.currentIndex+(e.key===Qt.Key_Up?-1:1)))
                    list.positionViewAtIndex(list.currentIndex,ListView.Contain)
                }else return
                e.accepted=true
            }
        }
        Row{
            spacing:4
            Repeater{
                model:["全部","碎片","文档与概念"]
                Tool{objectName:"scope"+index;text:modelData;height:28;size:12
                    tint:searchPane.scope===index?win.link:win.muted
                    fill:searchPane.scope===index?Qt.alpha(win.link,.10):"transparent"
                    Accessible.checked:searchPane.scope===index
                    onClicked:{searchPane.scope=index;searchPane.update();field.forceActiveFocus()}}
            }
        }
        Text{color:win.muted;font.pixelSize:12;text:searchPane.token?"找到 "+list.count+" 条结果":searchPane.scope===1?"全库碎片":searchPane.scope===2?"文档与概念":"文档与碎片"}
        ListView{
            id:list;objectName:"searchResults";Layout.fillWidth:true;Layout.fillHeight:true;clip:true;model:searchPane.rows
            boundsBehavior:Flickable.StopAtBounds;highlightMoveDuration:0;spacing:3
            ScrollBar.vertical:ScrollBar{width:5}
            delegate:Rectangle{
                id:row;width:list.width-5;height:modelData.doc?61:46;radius:7
                color:row.ListView.isCurrentItem&&field.activeFocus?Qt.alpha(win.link,.1):rowHover.hovered?win.hover:"transparent"
                HoverHandler{id:rowHover}
                Glyph{x:8;y:10;width:15;symbol:modelData.sid?"quote":modelData.concept?"concept":"leaf";tint:win.muted}
                Column{
                    x:30;y:7;width:parent.width-63;spacing:3
                    Text{width:parent.width;text:modelData.title||"未命名";color:win.ink;font.pixelSize:13;font.weight:Font.DemiBold;elide:Text.ElideRight;textFormat:Text.PlainText}
                    Text{visible:!!modelData.doc;width:parent.width;color:win.muted;text:(modelData.body||"").replace(/\s+/g," ");font.pixelSize:11;elide:Text.ElideRight;textFormat:Text.PlainText}
                    Text{width:parent.width;text:modelData.owner;color:win.writerMuted;font.pixelSize:11;elide:Text.ElideRight;textFormat:Text.PlainText}
                }
                MouseArea{
                    id:target;objectName:"hit-"+modelData.id;width:parent.width-32;height:parent.height;cursorShape:Qt.PointingHandCursor
                    preventStealing:board.visible&&board.enabled&&searchPane.docked
                    property point origin
                    property bool moved:false
                    onPressed:m=>{origin=Qt.point(m.x,m.y);moved=false}
                    onPositionChanged:m=>{
                        if(!pressed||!board.visible||!board.enabled||!searchPane.docked)return
                        if(!moved&&Math.hypot(m.x-origin.x,m.y-origin.y)>=5){
                            moved=true
                            searchPane.moving=searchPane.resolve(modelData)
                        }
                        if(searchPane.moving)board.ghostAt(target,Qt.point(m.x,m.y),modelData.title)
                    }
                    onReleased:m=>{
                        const row=searchPane.moving
                        searchPane.cancelDrag()
                        if(row&&(row.sid||row.concept))board.dropAt(target,m.x,m.y,row,false)
                    }
                    onCanceled:searchPane.cancelDrag()
                    onClicked:if(!moved)searchPane.visit(modelData)
                    Accessible.role:Accessible.Button;Accessible.name:modelData.title
                    Accessible.onPressAction:searchPane.visit(modelData)
                }
                Tool{objectName:"insert-"+modelData.id;anchors.right:parent.right;anchors.verticalCenter:parent.verticalCenter
                    visible:!!modelData.doc||!!modelData.concept&&modelData.id!==win.dataSet.id
                    hint:"引用「"+modelData.title+"」";symbol:"plus";tint:win.link;onClicked:searchPane.insert(modelData)}
            }
            Text{visible:!list.count;anchors.centerIn:parent;text:"没有匹配内容";color:win.muted;font.pixelSize:13}
        }
    }
}
