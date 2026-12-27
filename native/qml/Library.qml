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
    // Repeater recreates delegates at (0,0). Commit their new positions before
    // keyboard navigation or a second click, even when rendering is throttled.
    function layoutResults(){
        list.forceLayout()
        scroller.returnToBounds()
    }
    onRowsChanged:Qt.callLater(layoutResults)
    onQueryChanged:Qt.callLater(layoutResults)
    property string query:filter.text.trim().toLowerCase()
    property int favRev:0
    property var favoriteDocList:{
        const r=favRev
        const d=win.dataSet?.id
        if(testing)return []
        try{
            const raw=store.vaultState("library-favorites","[]")
            const arr=JSON.parse(raw||"[]")
            return Array.isArray(arr)?arr:[]
        }catch(e){return []}
    }
    property var hits:query&&win.dataSet.id?store.search(query).filter(h=>!stars||favoriteDocList.includes(h.doc)):[]
    property var rows: {
        let all=win.dataSet.docs
        let docs=all.filter(d=>!stars||favoriteDocList.includes(d.id))
        if(query)return docs.filter(d=>[d.title,d.description,d.label].some(t=>t&&t.toLowerCase().includes(query)))
            .concat(hits.slice(0,limit))
        if(concepts)return docs.filter(d=>d.concept)
        if(testing){
            let papers=docs.filter(d=>!d.concept&&d.paper),notes=docs.filter(d=>!d.concept&&!d.paper)
            return (papers.length?[{section:"paper",title:"论文精读"}]:[]).concat(papersOpen?papers:[],
                notes.length?[{section:"notes",title:"笔记"}]:[],notesOpen?notes:[])
        }
        let ws=win.dataSet.workspaces||[]
        let inbox=all.find(d=>d.inbox)
        let out=[]
        if(!stars)out.push({section:"inbox",id:inbox?.id||"",title:"待整理",count:inbox?.itemCount||0})
        for(let w of ws){
            let member=docs.filter(d=>d.workspaceId===w.id&&!d.concept&&!d.inbox)
            out.push({section:"ws",wsId:w.id,title:w.name})
            if(library.wsOpen(w.id))out=out.concat(member)
        }
        let ungrouped=docs.filter(d=>!d.concept&&!d.inbox&&!ws.some(w=>w.id===d.workspaceId))
        if(ws.length&&ungrouped.length)out.push({section:"ungrouped",title:"未分组笔记"})
        return out.concat(ungrouped)
    }
    Settings {id:settings;category:store.profile+"/library";property string openWorkspaces:""}
    Connections{target:store;function onLibraryChanged(){library.favRev++}}
    function wsOpen(id){return !settings.openWorkspaces.split(",").includes(id)}
    function toggleWs(id){
        let closed=settings.openWorkspaces.split(",").filter(Boolean)
        settings.openWorkspaces=wsOpen(id)?closed.concat(id).join(","):closed.filter(k=>k!==id).join(",")
    }
    readonly property bool pointerInside: libraryHover.hovered
    readonly property bool keepOpen: (filter.activeFocus && filter.text.trim().length > 0) || wsMenu.visible || docMenu.visible || wsDialog.visible || wsNoteDialog.visible || vaultPopup.visible
    function clearSearchFocus(){ if (filter.activeFocus) filter.focus = false }
    onKeepOpenChanged: if (!keepOpen && !pointerInside) win.scheduleSideClose()
    HoverHandler {
        id: libraryHover
        blocking: !testing && win.floatingSide && win.sideDrawerOpen
        onHoveredChanged: {
            if (hovered) sideCloseTimer.stop()
            else win.scheduleSideClose()
        }
    }
    MouseArea {
        anchors.fill: parent
        z: -1
        enabled: !testing && win.floatingSide && win.sideDrawerOpen
        acceptedButtons: Qt.AllButtons
        onPressed: e => e.accepted = true
        onWheel: e => e.accepted = true
    }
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
        // 切换文档前先保存并关闭独立的碎片窗口（它们的编辑依赖当前文档）。
        if(id!==win.dataSet.id&&!win.finishFragmentWindows()){win.notify("请先保存或关闭其他碎片窗口");return}
        win.hideSidePanels()
        show(d.concept,false)
        win.drawer=false
        win.sideHoverOpen=false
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
        if(testing){
            if(row.section==="paper")papersOpen=!papersOpen
            else if(row.section==="notes")notesOpen=!notesOpen
            else {win.navTrail=[];go(row.doc||row.id,row.doc?row.id:"")}
            return
        }
        if(row.section==="ws"){toggleWs(row.wsId);return}
        if(row.section==="inbox"){
            if(store.apply("openInbox",{})){
                win.navTrail=[]
                win.hideSidePanels();show(false,false);win.drawer=false;win.sideHoverOpen=false;win.advanced=false;win.manuscript=false;board.reset();board.selected="";board.forceActiveFocus()
            }
            return
        }
        if(row.section==="ungrouped")return
        win.navTrail=[]
        go(row.doc||row.id,row.doc?row.id:"")
    }
    function favorite(id){return favoriteDocList.includes(id)}
    function toggleStar(id){
        const cur=favoriteDocList.slice()
        const next=cur.includes(id)?cur.filter(k=>k!==id):[...cur,id]
        store.setVaultState("library-favorites",JSON.stringify(next))
        favRev++
    }
    function addReference(sid,conceptId){
        if(store.apply(sid?"reference":"referenceConcept",{sid:sid,conceptId:conceptId})){
            show(win.dataSet.concept,false);win.drawer=false;win.sideHoverOpen=false;board.forceActiveFocus()
        }
    }
    Keys.onEscapePressed:e=>{
        if(query||stars||concepts){show(false,false);search()}
        else if(win.drawer||win.sideHoverOpen){win.drawer=false;win.sideHoverOpen=false;board.forceActiveFocus()}
        else {filter.focus=false;board.forceActiveFocus()}
    }
    Rectangle{anchors.right:parent.right;width:1;height:parent.height;color:win.floatingSide&&win.sideDrawerOpen?win.syncedLineAt(width):win.line}
    Shade{
        visible:win.floatingSide&&win.sideDrawerOpen
        x:parent.width;y:0;width:18;height:parent.height
        curve:0;blur:18;rise:0;strength:win.dark?0.42:0.16
    }
    Row {
        x:20;y:win.bar/2-10;spacing:8
        Glyph{symbol:"brand";width:27;tint:win.dark?win.ink:"#263531"}
        Text {text:"嵌念";font.pixelSize:18;font.bold:true;color:win.ink}
        Text {text:"Tessera";font.family:"Cambria";font.italic:true;font.pixelSize:18;color:win.graphite;anchors.verticalCenter:parent.verticalCenter}
    }
    Tool {
        objectName:"pinSide";x:parent.width-78;y:win.bar/2-16;symbol:"pin"
        visible:!testing&&!win.overlaySide&&(win.solo||win.detached)
        tint:prefs.sidebarPinned?win.accent:win.muted
        fill:prefs.sidebarPinned?Qt.alpha(win.accent,0.14):"transparent"
        hint:prefs.sidebarPinned?"取消固定（移开鼠标自动收回）":"固定左侧栏常驻"
        onClicked:win.toggleSidebarPin()
    }
    Tool {
        objectName:"collapseSide";x:parent.width-46;y:win.bar/2-16;symbol:"side"
        tint:win.muted
        fill:"transparent"
        hint:"收起文库"
        onClicked:{
            if(testing||win.overlaySide){win.toggle();return}
            if(win.floatingSide&&win.sideDrawerOpen){
                library.clearSearchFocus()
                sideOpenTimer.stop();sideCloseTimer.stop()
                win.sideHoverOpen=false;win.drawer=false
                board.forceActiveFocus()
            }else{
                win.toggleSidebarPin()
            }
        }
    }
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
            onClicked:{win.hideSidePanels();library.show(false,false);win.drawer=false;win.sideHoverOpen=false;library.revealCurrent()}}
        Tool {objectName:"conceptDocs";aligned:true;width:parent.width;height:36;text:testing?"核心碎片":"概念整理";symbol:"concept"
            tint:win.catalog?win.link:win.ink;fill:win.catalog?Qt.alpha(win.link,.09):"transparent";Accessible.checked:win.catalog
            onClicked:{const next=!win.catalog;win.hideSidePanels();library.show(next,false);win.drawer=false;win.sideHoverOpen=false;win.catalog=next}}
        Tool {objectName:"favoriteDocs";visible:!testing;aligned:true;width:parent.width;height:36;text:"收藏文档";symbol:"filledStar";iconTint:"#eab308"
            tint:win.favoritesOpen?win.link:win.ink;fill:win.favoritesOpen?Qt.alpha(win.link,.09):"transparent";Accessible.checked:win.favoritesOpen
            onClicked:{const next=!win.favoritesOpen;win.hideSidePanels();win.drawer=false;win.sideHoverOpen=false;win.catalog=false;win.favoritesOpen=next}}
        Tool {objectName:"readPaper";aligned:true;Accessible.checked:reader.visible&&!win.detached&&!win.catalog
            fill:Accessible.checked?Qt.alpha(win.link,.09):"transparent";width:parent.width;height:36;text:"阅读 PDF";symbol:"pdf";iconTint:"#c6533d";onClicked:{win.sideHoverOpen=false;win.goToPaper()}}
        Tool {objectName:"showStudy";aligned:true;width:parent.width;height:36;text:"学习伴侣";symbol:"clock";Accessible.checked:study.visible
            tint:study.visible?win.link:win.ink;fill:study.visible?Qt.alpha(win.link,.09):"transparent"
            onClicked:{win.drawer=false;win.sideHoverOpen=false;if(study.visible)study.close();else study.openTab(0)}}
        Item {
            width:parent.width;height:60
            Text{x:10;y:32;text:library.query?"搜索结果":library.concepts?"我的概念":library.stars?"星标文档":"我的文档";font.pixelSize:12;color:win.muted}
            Tool {objectName:"starDocs";x:parent.width-(testing?62:104);y:23;symbol:library.stars?"filledStar":"star";hint:library.stars?"显示全部文档":"只看星标文档"
                tint:library.stars?"#c88736":win.muted;Accessible.checked:library.stars;onClicked:library.show(false,!library.stars)}
            Tool {objectName:"newWorkspace";visible:!testing&&!library.query&&!library.stars;x:parent.width-68;y:23;symbol:"folder";hint:"新建工作区";onClicked:wsDialog.begin()}
            Tool {objectName:"newDocument";x:parent.width-32;y:23;symbol:"plus";hint:library.concepts?"新建概念":"新建文档";onClicked:editor.begin(null,library.concepts?"concept":"document")}
        }
    }
    Flickable {
        id:scroller;x:12;y:nav.y+nav.height;width:parent.width-25;height:Math.max(20,parent.height-y-60-(panel.visible?panel.height+8:0))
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
                    readonly property bool isWs:row.section==="ws"
                    readonly property bool isInbox:row.section==="inbox"
                    readonly property bool isUngrouped:row.section==="ungrouped"
                    readonly property bool isHeader:!!row.section
                    property bool current:isInbox?(!!row.id&&row.id===win.dataSet.id):(!isHeader&&!row.doc&&row.id===win.dataSet.id)
                    property bool canPull:!!library.query&&!!row.concept&&!row.doc&&!current
                    property bool favorite:!isHeader&&!row.doc&&library.favoriteDocList.includes(row.id)
                    property bool expanded:isWs?library.wsOpen(row.wsId):row.section==="paper"?library.papersOpen:library.notesOpen
                    width:list.width;height:isUngrouped?28:isHeader?36:row.doc?50:34
                    HoverHandler{id:hoverRow}
                    Text{
                        visible:entry.isUngrouped
                        x:14;anchors.verticalCenter:parent.verticalCenter
                        text:entry.row.title;font.pixelSize:12;color:win.muted
                    }
                    Tool {
                        id:rowButton;visible:!entry.isUngrouped
                        objectName:entry.isWs?"ws-"+entry.row.wsId:entry.isInbox?"inboxEntry":entry.row.section?"folder-"+entry.row.section:entry.row.doc?"result-"+entry.row.sid:"doc-"+entry.row.id
                        anchors.fill:parent
                        symbol:entry.isWs?"folder":entry.isInbox?"case":entry.row.section?"folder":entry.row.doc?"quote":entry.row.concept?"concept":"leaf"
                        text:entry.row.title;aligned:true
                        inset:entry.isHeader?32:library.concepts||library.query?10:34
                        size:entry.isHeader?14:13
                        endInset:entry.isWs?34:entry.isInbox?40:entry.row.section?5:(entry.row.doc||star.visible?34:6)+(entry.canPull?33:0)
                        bottomPadding:entry.row.doc?16:0
                        fill:entry.current?win.selected:library.result===index?win.hover:"transparent"
                        font.weight:entry.current?Font.DemiBold:Font.Normal
                        tint:entry.current||entry.isHeader?win.ink:win.graphite
                        Accessible.description:entry.current?"当前文档":entry.row.owner||""
                        Accessible.checked:entry.current
                        onClicked:library.choose(entry.row)
                        DragHandler{
                            target:null;enabled:(!!entry.row.doc||entry.canPull)&&board.visible
                            onCentroidChanged:if(active)board.ghostAt(rowButton,centroid.position,entry.row.title)
                            onActiveChanged:if(!active){board.clearGhost();board.dropAt(rowButton,centroid.position.x,centroid.position.y,entry.row,false)}
                        }
                        Glyph{x:9;y:10;visible:(entry.row.section==="paper"||entry.row.section==="notes"||entry.isWs);symbol:entry.expanded?"down":"right";width:16}
                        Text{visible:!!entry.row.doc;x:36;y:26;width:parent.width-75;text:entry.row.owner||"";font.pixelSize:11;color:win.muted;elide:Text.ElideRight;textFormat:Text.PlainText}
                        TapHandler{
                            acceptedButtons:Qt.RightButton
                            enabled:entry.isWs
                            onTapped:event=>{wsMenu.ws={id:entry.row.wsId,name:entry.row.title};wsMenu.popup()}
                        }
                        TapHandler{
                            acceptedButtons:Qt.RightButton
                            enabled:!entry.isHeader&&!entry.row.doc&&!entry.row.concept&&!entry.row.inbox
                            onTapped:event=>{docMenu.doc=entry.row;docMenu.popup()}
                        }
                    }
                    Text{
                        visible:entry.isInbox
                        anchors.right:parent.right;anchors.rightMargin:12;anchors.verticalCenter:parent.verticalCenter
                        text:String(entry.row.count||0);font.pixelSize:12;color:win.muted
                    }
                    Tool {
                        visible:entry.isWs&&hoverRow.hovered
                        objectName:"wsAdd-"+entry.row.wsId
                        x:parent.width-width-4;anchors.verticalCenter:parent.verticalCenter
                        symbol:"plus";hint:"在此工作区新建笔记";tint:win.link
                        onClicked:wsNoteDialog.begin(entry.row.wsId)
                    }
                    Tool {
                        objectName:"citeConcept-"+(entry.row.id||"");visible:entry.canPull
                        x:parent.width-width-1;anchors.verticalCenter:parent.verticalCenter
                        symbol:"plus";hint:"引用概念「"+entry.row.title+"」";tint:win.link
                        onClicked:library.addReference("",entry.row.id)
                    }
                    Tool {
                        id:star;objectName:entry.row.doc?"cite-"+entry.row.sid:"star-"+(entry.row.id||"")
                        visible:!entry.isHeader&&(!!entry.row.doc||entry.favorite||hoverRow.hovered||rowButton.visualFocus||visualFocus)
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
    Popup {
        id:wsDialog;parent:win.contentItem;anchors.centerIn:parent;modal:true;focus:true;padding:18
        property string wsId:""
        width:Math.min(340,win.width-28);background:Paper{lift:true}
        contentItem:Column{spacing:12
            Text{color:win.ink;text:wsDialog.wsId?"重命名工作区":"新建工作区";font.pixelSize:16;font.bold:true}
            InkField{id:wsName;objectName:"wsName";width:parent.width;placeholderText:"工作区名称";onAccepted:wsDialog.save()}
            Row{spacing:10
                Tool{text:"取消";onClicked:wsDialog.close()}
                Tool{objectName:"wsSave";text:"保存";fill:win.hover;tint:win.accent;onClicked:wsDialog.save()}
            }
        }
        function begin(id,name){wsId=id||"";wsName.text=name||"";open();wsName.forceActiveFocus();wsName.selectAll()}
        function save(){
            if(!wsName.text.trim())return
            if(wsId)store.apply("renameWorkspace",{id:wsId,name:wsName.text.trim()})
            else store.apply("createWorkspace",{name:wsName.text.trim()})
            close()
        }
    }
    Popup {
        id:wsNoteDialog;parent:win.contentItem;anchors.centerIn:parent;modal:true;focus:true;padding:18
        property string wsId:""
        width:Math.min(340,win.width-28);background:Paper{lift:true}
        contentItem:Column{spacing:12
            Text{color:win.ink;text:"新建笔记到该工作区";font.pixelSize:16;font.bold:true}
            InkField{id:wsNoteName;objectName:"wsNoteName";width:parent.width;placeholderText:"笔记标题";onAccepted:wsNoteDialog.save()}
            Row{spacing:10
                Tool{text:"取消";onClicked:wsNoteDialog.close()}
                Tool{objectName:"wsNoteSave";text:"保存";fill:win.hover;tint:win.accent;onClicked:wsNoteDialog.save()}
            }
        }
        function begin(id){wsId=id||"";wsNoteName.text="";open();wsNoteName.forceActiveFocus()}
        function save(){
            if(!wsNoteName.text.trim())return
            store.apply("document",{title:wsNoteName.text.trim(),workspaceId:wsId})
            close()
        }
    }
    FolioMenu {
        id:wsMenu;objectName:"wsMenu";property var ws:null;width:210
        FolioOption{objectName:"wsNewNote";symbol:"plus";text:"在此工作区新建笔记";onTriggered:wsNoteDialog.begin(wsMenu.ws?.id||"")}
        FolioOption{objectName:"wsRename";symbol:"pencil";text:"重命名工作区";onTriggered:wsDialog.begin(wsMenu.ws?.id||"",wsMenu.ws?.name||"")}
        MenuRule{}
        FolioOption{objectName:"wsDelete";destructive:true;symbol:"trash";text:"删除工作区（保留笔记）";onTriggered:store.apply("removeWorkspace",{id:wsMenu.ws?.id||""})}
    }
    FolioMenu {
        id:docMenu;objectName:"docMenu";property var doc:null;width:210
        FolioMenu{
            objectName:"moveWorkspace";title:"移入工作区";symbol:"folder";visible:(win.dataSet.workspaces||[]).length>0
            Repeater{model:win.dataSet.workspaces||[]
                FolioOption{checkable:true;checked:docMenu.doc?.workspaceId===modelData.id;text:modelData.name;onTriggered:store.apply("moveDocumentWorkspace",{id:docMenu.doc?.id,workspaceId:modelData.id})}
            }
            MenuRule{}
            FolioOption{text:"移出工作区";enabled:!!docMenu.doc?.workspaceId;onTriggered:store.apply("moveDocumentWorkspace",{id:docMenu.doc?.id,workspaceId:""})}
        }
        FolioOption{objectName:"docStar";symbol:docMenu.doc&&library.favorite(docMenu.doc.id)?"filledStar":"star";text:docMenu.doc&&library.favorite(docMenu.doc.id)?"取消星标":"添加星标";onTriggered:library.toggleStar(docMenu.doc?.id||"")}
        FolioOption{objectName:"docOpen";symbol:"open";text:"打开";onTriggered:library.go(docMenu.doc?.id||"")}
    }
}
