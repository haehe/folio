import QtQuick
import QtQuick.Controls
import QtCore
Rectangle {
    id:library
    color:win.sidebar
    clip:true
    property bool concepts:false
    property bool stars:false
    property bool papersOpen:true
    property bool notesOpen:true
    property int limit:24
    property int result:-1
    readonly property var coreRows:{
        let rows=[],seen=new Set()
        for(let p of win.dataSet.items){
            if(p.reference||seen.has(p.sid))continue
            if((p.usage||0)>=2||p.kind==="conclusion"||p.kind==="definition"){
                seen.add(p.sid);rows.push({kind:"frag",id:p.id,sid:p.sid,title:p.placementTitle})
            }
        }
        for(let d of win.dataSet.docs)if(d.concept)rows.push({kind:"concept",id:d.id,title:d.title})
        return rows
    }
    // Repeater recreates delegates at (0,0). Commit their new positions before
    // keyboard navigation or a second click, even when rendering is throttled.
    function layoutResults(){
        list.forceLayout()
        scroller.returnToBounds()
    }
    onRowsChanged:Qt.callLater(layoutResults)
    onQueryChanged:Qt.callLater(layoutResults)
    property string query:filter.text.trim().toLowerCase()
    property var hits:query&&win.dataSet.id?store.search(query).filter(h=>!stars||settings.favorites.includes(h.doc)):[]
    property var rows: {
        let docs=win.dataSet.docs.filter(d=>!stars||settings.favorites.includes(d.id))
        if(query)return docs.filter(d=>[d.title,d.description,d.label].some(t=>t&&t.toLowerCase().includes(query)))
            .concat(hits.slice(0,limit))
        if(concepts)return docs.filter(d=>d.concept)
        let papers=docs.filter(d=>!d.concept&&d.paper),notes=docs.filter(d=>!d.concept&&!d.paper)
        return (papers.length?[{section:"paper",title:"论文精读"}]:[]).concat(papersOpen?papers:[],
            notes.length?[{section:"notes",title:"笔记"}]:[],notesOpen?notes:[])
    }
    Settings {id:settings;category:store.profile+"/library";property list<string> favorites:[]}
    function search(){filter.forceActiveFocus();filter.selectAll()}
    function findTag(name){win.catalog=false;concepts=false;stars=false;filter.forceActiveFocus();filter.text="#[["+name+"]]"}
    function show(c,starred){
        win.catalog=false
        concepts=c;stars=starred;filter.clear();papersOpen=true;notesOpen=true
        scroller.contentY=0
    }
    function go(id,pid){
        let d=win.dataSet.docs.find(d=>d.id===id)
        if(!d)return
        win.hideSidePanels()
        show(d.concept,false)
        win.drawer=false
        win.advanced=false
        win.manuscript=false
        if(id!==win.dataSet.id){filters.clear();win.titlesOnly=false;inspector.close()}
        store.select(id)
        win.restoreCanvas(id)
        board.reset()
        if(pid)win.focusCard(pid)
        else {win.mode=win.savedMode(id);board.selected="";board.forceActiveFocus()}
        Qt.callLater(revealCurrent)
    }
    function revealCurrent(){
        list.forceLayout()
        for(let i=0;i<entries.count;i++){
            let entry=entries.itemAt(i)
            if(entry?.current){revealRow(entry);break}
        }
    }
    function revealRow(entry){
        if(!entry)return
        let y=entry.y
        if(y<scroller.contentY)scroller.contentY=y
        if(y+entry.height>scroller.contentY+scroller.height)scroller.contentY=y+entry.height-scroller.height
        scroller.returnToBounds()
    }
    function choose(row){
        if(row.section==="paper")papersOpen=!papersOpen
        else if(row.section==="notes")notesOpen=!notesOpen
        else go(row.doc||row.id,row.doc?row.id:"")
    }
    function favorite(id){return settings.favorites.includes(id)}
    function toggleStar(id){
        settings.favorites=settings.favorites.includes(id)?settings.favorites.filter(k=>k!==id):[...settings.favorites,id]
    }
    function addReference(sid,conceptId){
        if(store.apply(sid?"reference":"referenceConcept",{sid:sid,conceptId:conceptId})){
            show(win.dataSet.concept,false);win.drawer=false;board.forceActiveFocus()
        }
    }
    Keys.onEscapePressed:e=>{
        if(query||stars||concepts){show(false,false);search()}
        else if(win.drawer){win.drawer=false;board.forceActiveFocus()}
        else {filter.focus=false;board.forceActiveFocus()}
    }
    Rectangle{anchors.right:parent.right;width:1;height:parent.height;color:win.line}
    Row {
        x:20;y:win.bar/2-10;spacing:8
        Glyph{symbol:"brand";width:27;tint:win.dark?win.ink:"#263531"}
        Text {text:"嵌念";font.pixelSize:18;font.bold:true;color:win.ink}
        Text {text:"Tessera";font.family:"Cambria";font.italic:true;font.pixelSize:18;color:win.graphite;anchors.verticalCenter:parent.verticalCenter}
    }
    Tool {objectName:"collapseSide";x:parent.width-46;y:win.bar/2-16;symbol:"side";hint:"收起文库";onClicked:win.toggle()}
    TextField {
        id:filter;objectName:"librarySearch";Accessible.name:"搜索文库"
        x:16;y:win.bar+9;width:parent.width-33;height:34;leftPadding:34;rightPadding:30;placeholderText:"搜索文库…";placeholderTextColor:win.muted;color:win.ink
        Glyph{x:10;anchors.verticalCenter:parent.verticalCenter;symbol:"search"}
        Text{visible:!filter.text;x:parent.width-51;anchors.verticalCenter:parent.verticalCenter;text:"Ctrl K";font.pixelSize:11;color:win.muted}
        Tool{visible:!!filter.text;x:parent.width-32;y:1;text:"×";hint:"清除搜索";onClicked:{filter.clear();library.search()}}
        background:Rectangle{color:win.dark?"#1c1c1c":"#e5e6e1";border.color:filter.activeFocus?win.accent:win.line;radius:8}
        onTextChanged:{library.limit=24;library.result=-1;if(scroller)scroller.contentY=0}
        onAccepted:if(library.query&&library.rows.length)library.choose(library.rows[Math.max(0,library.result)])
        Keys.onPressed:e=>{
            if(!library.query||!library.rows.length||inputMethodComposing)return
            if(e.key!==Qt.Key_Down&&e.key!==Qt.Key_Up)return
            library.result=Math.max(0,Math.min(library.rows.length-1,library.result+(e.key===Qt.Key_Down?1:-1)))
            library.revealRow(entries.itemAt(library.result));e.accepted=true
        }
    }
    Column {
        id:nav;x:12;y:filter.y+filter.height+18;width:parent.width-25
        Tool {objectName:"allDocs";aligned:true;width:parent.width;height:36;text:"文档工作台";symbol:"library"
            onClicked:{win.hideSidePanels();library.show(false,false);win.drawer=false;library.revealCurrent()}}
        Tool {objectName:"conceptDocs";aligned:true;width:parent.width;height:36;text:"核心碎片";symbol:"concept"
            tint:win.catalog?win.link:win.ink;fill:win.catalog?Qt.alpha(win.link,.09):"transparent";Accessible.checked:win.catalog
            onClicked:{const next=!win.catalog;win.hideSidePanels();library.show(next,false);win.drawer=false;win.catalog=next}}
        Tool {objectName:"readPaper";aligned:true;Accessible.checked:reader.visible&&!win.detached&&!win.catalog
            fill:Accessible.checked?Qt.alpha(win.link,.09):"transparent";width:parent.width;height:36;text:"阅读 PDF";symbol:"pdf";iconTint:"#c6533d";onClicked:win.goToPaper()}
        Tool {objectName:"showStudy";aligned:true;width:parent.width;height:36;text:"学习伴侣";symbol:"clock";Accessible.checked:study.visible
            tint:study.visible?win.link:win.ink;fill:study.visible?Qt.alpha(win.link,.09):"transparent"
            onClicked:{win.drawer=false;if(study.visible)study.close();else study.openTab(0)}}
        Item {
            width:parent.width;height:60
            Text{x:10;y:32;text:library.query?"搜索结果":library.concepts?"我的概念":library.stars?"星标文档":"我的文档";font.pixelSize:12;color:win.muted}
            Tool {objectName:"starDocs";x:parent.width-62;y:23;symbol:library.stars?"filledStar":"star";hint:library.stars?"显示全部文档":"只看星标文档"
                tint:library.stars?"#c88736":win.muted;Accessible.checked:library.stars;onClicked:library.show(false,!library.stars)}
            Tool {objectName:"newDocument";x:parent.width-32;y:23;symbol:"plus";hint:library.concepts?"新建概念":"新建文档";onClicked:editor.begin(null,library.concepts?"concept":"document")}
        }
    }
    Flickable {
        id:scroller;x:12;y:nav.y+nav.height;width:parent.width-25;height:Math.max(20,parent.height-y-60-(panel.visible?panel.height+8:0)-(corePanel.visible?corePanel.height+10:0))
        contentHeight:list.height;clip:true;boundsBehavior:Flickable.StopAtBounds
        ScrollBar.vertical:ScrollBar{width:5}
        Column {
            id:list;width:parent.width
            Repeater {
                id:entries;model:library.rows
                onCountChanged:Qt.callLater(library.layoutResults)
                Item {
                    id:entry
                    property var row:modelData
                    property bool current:!row.section&&!row.doc&&row.id===win.dataSet.id
                    property bool canPull:!!library.query&&!!row.concept&&!row.doc&&!current
                    property bool favorite:!row.section&&!row.doc&&settings.favorites.includes(row.id)
                    property bool expanded:row.section==="paper"?library.papersOpen:library.notesOpen
                    width:list.width;height:row.section?36:row.doc?50:34
                    HoverHandler{id:hoverRow}
                    Tool {
                        id:rowButton;objectName:entry.row.section?"folder-"+entry.row.section:entry.row.doc?"result-"+entry.row.sid:"doc-"+entry.row.id
                        anchors.fill:parent
                        symbol:entry.row.section?"folder":entry.row.doc?"quote":entry.row.concept?"concept":"leaf"
                        text:entry.row.title;aligned:true
                        inset:entry.row.section?32:library.concepts||library.query?10:34
                        size:entry.row.section?14:13
                        endInset:entry.row.section?5:(entry.row.doc||star.visible?34:6)+(entry.canPull?33:0)
                        bottomPadding:entry.row.doc?16:0
                        fill:entry.current?win.selected:library.result===index?win.hover:"transparent"
                        font.weight:entry.current?Font.DemiBold:Font.Normal
                        tint:entry.current||entry.row.section?win.ink:win.graphite
                        Accessible.description:entry.current?"当前文档":entry.row.owner||""
                        Accessible.checked:entry.current
                        onClicked:library.choose(entry.row)
                        DragHandler{
                            target:null;enabled:(!!entry.row.doc||entry.canPull)&&board.visible
                            onCentroidChanged:if(active)board.ghostAt(rowButton,centroid.position,entry.row.title)
                            onActiveChanged:if(!active){board.clearGhost();board.dropAt(rowButton,centroid.position.x,centroid.position.y,entry.row,false)}
                        }
                        Glyph{x:9;y:10;visible:!!entry.row.section;symbol:entry.expanded?"down":"right";width:16}
                        Text{visible:!!entry.row.doc;x:36;y:26;width:parent.width-75;text:entry.row.owner||"";font.pixelSize:11;color:win.muted;elide:Text.ElideRight;textFormat:Text.PlainText}
                    }
                    Tool {
                        objectName:"citeConcept-"+(entry.row.id||"");visible:entry.canPull
                        x:parent.width-width-1;anchors.verticalCenter:parent.verticalCenter
                        symbol:"plus";hint:"引用概念「"+entry.row.title+"」";tint:win.link
                        onClicked:library.addReference("",entry.row.id)
                    }
                    Tool {
                        id:star;objectName:entry.row.doc?"cite-"+entry.row.sid:"star-"+(entry.row.id||"")
                        visible:!entry.row.section&&(!!entry.row.doc||entry.favorite||hoverRow.hovered||rowButton.visualFocus||visualFocus)
                        x:parent.width-width-1-(entry.canPull?33:0);anchors.verticalCenter:parent.verticalCenter
                        symbol:entry.row.doc?"plus":"star"
                        hint:entry.row.doc?"引用到《"+win.dataSet.title+"》":entry.favorite?"取消星标":"添加星标"
                        tint:entry.favorite?"#c88736":win.muted
                        onClicked:entry.row.doc?library.addReference(entry.row.sid):library.toggleStar(entry.row.id)
                    }
                }
            }
            Tool {text:"显示更多碎片";visible:library.hits.length>library.limit;onClicked:library.limit+=24}
            Text{visible:!library.rows.length;x:12;text:library.query?"没有匹配内容":library.stars?"还没有星标文档":"暂无内容";color:win.muted}
            Item {height:56;visible:labels.model.length>0;width:list.width
                Text {x:10;y:30;text:"标签";font.pixelSize:12;color:win.muted}
            }
            Repeater {
                id:labels;model:!library.concepts&&!library.query&&!library.stars?win.dataSet.tags:[]
                Tool {
                    objectName:"tag-"+index;height:33;width:list.width;aligned:true;inset:38;size:13;text:modelData;tint:win.graphite
                    Rectangle {x:15;y:12;width:9;height:9;radius:5;color:["#c98b55","#759888","#9786ac","#7a98af","#b69755"][index%5]}
                    onClicked:library.findTag(modelData)
                }
            }
        }
    }
    Column {
        id:corePanel;x:12;width:parent.width-25;spacing:2
        anchors.bottom:parent.bottom;anchors.bottomMargin:58
        visible:!library.query&&!library.concepts&&!library.stars&&coreRows.length>0&&!win.catalog
        Text{x:8;text:"核心切角碎片";font.pixelSize:12;color:win.muted}
        Repeater{model:coreRows.slice(0,3)
            Tool{objectName:"coreFrag-"+index;aligned:true;width:parent.width;height:26;inset:26;size:12
                text:modelData.title;tint:win.graphite
                Rectangle{x:10;y:9;width:8;height:8;rotation:45;color:win.accent}
                onClicked:if(modelData.kind==="concept")side.go(modelData.id);else win.focusCard(modelData.id)
            }
        }
    }
    Rectangle{
        id:panel;x:12;width:parent.width-24;y:parent.height-height-60;height:96
        visible:!!win.openPanel&&prefs.extension;radius:8;border.color:win.line;color:win.card
        Text{x:10;y:11;text:win.extensions.panels?.find(p=>p.id===win.openPanel)?.title||"";font.bold:true;color:win.ink}
        Tool{x:parent.width-width-3;y:3;text:"×";hint:"关闭插件侧栏";onClicked:win.openPanel=""}
        Text{id:stats;x:10;y:39;width:parent.width-18;wrapMode:Text.Wrap;color:win.muted;font.pixelSize:13;textFormat:Text.PlainText;objectName:"panelResult"}
        Timer{id:refreshPanel;interval:150;onTriggered:if(panel.visible)stats.text=store.plugin("panel",win.openPanel,"")||""}
        Connections{target:store;function onChanged(){if(panel.visible)refreshPanel.restart()}}
        onVisibleChanged:if(visible)refreshPanel.restart()
    }
    Tool{objectName:"vaultInfo";x:13;y:parent.height-50;symbol:"case";text:"本地笔记库";hint:"查看笔记库路径";onClicked:vaultPopup.open()}
    Tool{objectName:"librarySettings";x:parent.width-46;y:parent.height-50;symbol:"settings";hint:"偏好设置";onClicked:optionsPage.open()}
}
