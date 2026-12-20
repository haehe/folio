import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
Rectangle {
    id:catalogPage;objectName:"catalog"
    color:win.tools
    readonly property int inset:width>650?38:18
    readonly property var names:{
        if(!visible)return []
        let unique=new Set(win.dataSet.tags)
        for(const doc of win.dataSet.docs){
            if(doc.concept)unique.add(doc.title)
            const pattern=/\[\[([^|#\]\n]+)(?:[|#][^\]\n]*)?\]\]/g
            let ref
            while((ref=pattern.exec(doc.text||""))!==null)if(ref[1].trim())unique.add(ref[1].trim())
        }
        return Array.from(unique).filter(v=>v.toLowerCase().includes(query.text.trim().toLowerCase()))
    }
    function dismiss(){
        win.catalog=false
        side.show(false,false)
        if(board.visible)board.forceActiveFocus()
    }
    function visit(name){
        const doc=win.dataSet.docs.find(d=>d.concept&&d.title===name)
        win.catalog=false
        if(doc)side.go(doc.id)
        else {side.findTag(name);win.drawer=win.overlaySide}
    }
    onVisibleChanged:if(visible){query.clear();grid.positionViewAtBeginning();query.forceActiveFocus()}
    Shortcut{sequence:"Escape";enabled:catalogPage.visible&&win.free;onActivated:catalogPage.dismiss()}
    RowLayout{
        x:12;y:(win.bar-height)/2;width:parent.width-24
        Tool{objectName:"catalogBack";symbol:"back";text:catalogPage.width>530?"返回文档":"";hint:"返回文档";onClicked:catalogPage.dismiss()}
        Text{Layout.fillWidth:true;text:win.dataSet.title;elide:Text.ElideRight;textFormat:Text.PlainText;color:win.muted;font.pixelSize:13}
        Tool{objectName:"catalogAdd";symbol:"plus";text:"新建概念";tint:"white";fill:win.dark?"#395f89":"#315f56";onClicked:editor.begin(null,"concept")}
    }
    Rectangle{y:win.bar-1;width:parent.width;height:1;color:win.line}
    Column{
        id:head;x:catalogPage.inset;y:win.bar+22;width:parent.width-2*x;spacing:9
        Text{color:win.muted;text:catalogPage.names.length+" 个概念";font.pixelSize:12}
        Text{text:"概念索引";color:win.ink;font.bold:true;font.pixelSize:catalogPage.width>530?34:26;font.family:"SimSun"}
        TextField{
            id:query;objectName:"catalogQuery";width:Math.min(320,parent.width);height:34;leftPadding:32;placeholderText:"搜索概念…";color:win.ink;placeholderTextColor:win.muted
            Glyph{x:9;y:9;symbol:"search";width:16;tint:win.graphite}
            background:Rectangle{radius:7;color:win.surface;border.color:query.activeFocus?win.link:win.line}
            onAccepted:if(!inputMethodComposing&&grid.count)catalogPage.visit(catalogPage.names[Math.max(0,grid.currentIndex)])
            onTextChanged:if(grid)grid.currentIndex=0
            Keys.onPressed:e=>{
                if(inputMethodComposing||!grid.count)return
                if(e.key===Qt.Key_Down||e.key===Qt.Key_Up){
                    grid.currentIndex=Math.max(0,Math.min(grid.count-1,grid.currentIndex+(e.key===Qt.Key_Down?1:-1)))
                    grid.positionViewAtIndex(grid.currentIndex,GridView.Contain)
                    e.accepted=true
                }
            }
        }
    }
    GridView{
        id:grid;objectName:"catalogGrid";x:catalogPage.inset;y:head.y+head.height+18
        width:Math.max(1,parent.width-2*x+12);height:Math.max(1,parent.height-y-12)
        clip:true;cellWidth:width/Math.max(1,Math.floor(width/198));cellHeight:188;model:catalogPage.names
        ScrollBar.vertical:ScrollBar{width:6}
        delegate:Paper{
            id:card;objectName:"concept-"+modelData
            property string name:modelData
            readonly property bool defined:win.dataSet.docs.some(d=>d.concept&&d.title===name)
            readonly property var usages:store.search("#[["+name+"]]").filter(p=>p.owner!==name)
            width:grid.cellWidth-12;height:grid.cellHeight-12;radius:10;hot:over.hovered
            border.color:hot||activeFocus||query.activeFocus&&query.text&&GridView.isCurrentItem?win.link:win.line
            activeFocusOnTab:true
            Accessible.name:name;Accessible.role:Accessible.Button
            Accessible.onPressAction:catalogPage.visit(name)
            Keys.onReturnPressed:catalogPage.visit(name)
            HoverHandler{id:over;cursorShape:Qt.PointingHandCursor}
            TapHandler{gesturePolicy:TapHandler.ReleaseWithinBounds;onTapped:catalogPage.visit(card.name)}
            Rectangle{x:14;y:13;width:28;height:28;radius:7;color:Qt.alpha(win.link,.09)
                Glyph{symbol:"concept";tint:win.link;anchors.centerIn:parent}}
            Tool{anchors.right:parent.right;anchors.rightMargin:8;y:10;symbol:card.defined?"open":"pencil";hint:card.defined?"打开定义":"撰写定义";tint:win.muted
                onClicked:{win.catalog=false;win.openLink("folio:"+encodeURIComponent(card.name))}}
            Column{x:14;y:51;width:parent.width-28;spacing:5
                Text{text:card.name;width:parent.width;color:win.ink;font.pixelSize:16;font.bold:true;textFormat:Text.PlainText;elide:Text.ElideRight}
                Text{text:card.usages.length+" 条关联"+(card.defined?"    已有定义":"");font.pixelSize:12;color:win.muted}
                Repeater{model:card.usages.slice(0,2)
                    Tool{objectName:"catalogLink-"+index+"-"+card.name;width:parent.width;height:25;aligned:true;inset:0;size:12
                        text:modelData.title;symbol:"leaf";tint:win.graphite;hint:modelData.owner+"　"+modelData.title
                        onClicked:side.go(modelData.doc,modelData.id)}
                }
            }
        }
        Text{visible:!grid.count;anchors.centerIn:parent;text:query.text?"没有匹配的概念":"还没有概念";font.pixelSize:14;color:win.muted}
    }
}
