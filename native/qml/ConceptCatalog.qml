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
    onVisibleChanged:if(visible){if(testing){query.clear();grid.positionViewAtBeginning();query.forceActiveFocus()}else{qText.forceActiveFocus()}}
    Shortcut{sequence:"Escape";enabled:catalogPage.visible&&win.free;onActivated:catalogPage.dismiss()}
    Item{
        anchors.fill:parent;visible:testing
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
    Item{
        id:orgPage;anchors.fill:parent;visible:!testing
        Connections{
            target:catalogPage
            function onVisibleChanged(){
                if(!catalogPage.visible||!orgPage.visible)return
                qText.clear();orgPage.chip="all";orgPage.wsFilter="";orgPage.tagFilter="";orgPage.confirming=false;orgPage.selected=[]
                wsPicker.currentIndex=0;tagPicker.currentIndex=0
            }
        }
        property string q:""
        readonly property var fragments:{
            if(!visible)return []
            win.dataSet // 库/碎片变化时（view NOTIFY changed）重新求值
            return store.allFragments()||[]
        }
        readonly property var kindMeta:({
            "text":["思考笔记","align","#6f8fb0"],
            "concept":["概念学习","concept","#4f9a72"],
            "compare":["对比总结","t-cluster","#b08354"],
            "formula":["公式推导","sigma","#8a72b0"],
            "excerpt":["阅读摘录","quote","#b06f6f"],
            "image":["图像资料","addImage","#7f9a5e"]
        })
        property string chip:"all"
        property string wsFilter:""
        property string tagFilter:""
        property bool confirming:false
        property var selected:[]
        readonly property var allTags:{
            const s=new Set()
            for(const f of fragments)for(const t of (f.tags||[]))if(t)s.add(t)
            return Array.from(s)
        }
        readonly property var wsModel:["全部工作区"].concat((win.dataSet.workspaces||[]).map(w=>w.name)).concat(["未分组"])
        readonly property var tagModel:["全部标签"].concat(allTags)
        readonly property var chipDefs:[
            {key:"all",label:"全部"},{key:"zeroUsage",label:"0 引用"},{key:"emptyBody",label:"仅标题无正文"},
            {key:"concept",label:"概念学习"},{key:"text",label:"思考笔记"},{key:"compare",label:"对比总结"}]
        readonly property var result:{
            const key=q
            let out=fragments
            if(key)out=out.filter(f=>[f.title,f.docTitle,f.body,...(f.aliases||[]),...(f.tags||[])].some(t=>t&&t.toLowerCase().includes(key)))
            if(chip==="zeroUsage")out=out.filter(f=>(f.usage||0)===0)
            else if(chip==="emptyBody")out=out.filter(f=>!!f.emptyBody)
            else if(chip==="concept"||chip==="text"||chip==="compare")out=out.filter(f=>f.kind===chip)
            if(wsFilter==="§ungrouped")out=out.filter(f=>!f.workspaceId)
            else if(wsFilter)out=out.filter(f=>f.workspaceId===wsFilter)
            if(tagFilter)out=out.filter(f=>(f.tags||[]).includes(tagFilter))
            return out
        }
        function wsName(id){const w=(win.dataSet.workspaces||[]).find(w=>w.id===id);return w?w.name:"未分组"}
        function chipActive(k){return chip===k}
        function toggle(id,on){
            const next=selected.slice()
            const i=next.indexOf(id)
            if(on&&i<0)next.push(id)
            else if(!on&&i>=0)next.splice(i,1)
            selected=next
        }
        function selectAllVisible(){selected=result.map(f=>f.id)}
        function selectEmptyUnused(){selected=result.filter(f=>(f.usage||0)===0&&!!f.emptyBody).map(f=>f.id)}
        function cleanSelected(){
            if(!selected.length)return
            store.apply("batchRemoveFragments",{ids:selected.slice()})
            selected=[];confirming=false
        }
        RowLayout{
            x:12;y:(win.bar-height)/2;width:parent.width-24
            Tool{objectName:"orgBack";symbol:"back";text:orgPage.width>530?"返回文档":"";hint:"返回文档";onClicked:catalogPage.dismiss()}
            Text{Layout.fillWidth:true;text:"概念整理";font.bold:true;font.pixelSize:16;color:win.ink}
            Text{text:"总计 "+orgPage.fragments.length+" · 当前筛选 "+orgPage.result.length;font.pixelSize:12;color:win.muted}
            Tool{objectName:"orgNewConcept";symbol:"plus";text:"新建概念学习";tint:"white";fill:win.dark?"#395f89":"#315f56";onClicked:{win.catalog=false;editor.begin(null,"concept")}}
        }
        Rectangle{y:win.bar-1;width:parent.width;height:1;color:win.line}
        RowLayout{
            id:searchRow;x:catalogPage.inset;y:win.bar+14;width:parent.width-2*x;spacing:10
            InkField{id:qText;objectName:"orgQuery";Layout.fillWidth:true;placeholderText:"搜索标题、别名、正文、文档或标签…";onTextChanged:orgPage.q=text.trim().toLowerCase()}
            Picker{id:wsPicker;objectName:"orgWorkspace";width:150;model:orgPage.wsModel
                onActivated:idx=>{
                    if(idx===0)orgPage.wsFilter=""
                    else if(idx===orgPage.wsModel.length-1)orgPage.wsFilter="§ungrouped"
                    else orgPage.wsFilter=(win.dataSet.workspaces||[])[idx-1]?.id||""
                }
            }
            Picker{id:tagPicker;objectName:"orgTag";width:130;model:orgPage.tagModel
                onActivated:idx=>orgPage.tagFilter=idx===0?"":(orgPage.tagModel[idx]||"")}
        }
        Flow{
            id:chipFlow;x:catalogPage.inset;y:searchRow.y+searchRow.height+10;width:parent.width-2*x;spacing:8
            Repeater{model:orgPage.chipDefs
                Tool{text:modelData.label;height:28;size:12;inset:11;endInset:11;microMotion:true
                    fill:orgPage.chipActive(modelData.key)?Qt.alpha(win.link,.14):"transparent"
                    tint:orgPage.chipActive(modelData.key)?win.link:win.ink
                    Accessible.checked:orgPage.chipActive(modelData.key)
                    onClicked:orgPage.chip=orgPage.chipActive(modelData.key)?"all":modelData.key}
            }
        }
        RowLayout{
            id:toolRow;x:catalogPage.inset;y:chipFlow.y+chipFlow.height+10;width:parent.width-2*x;spacing:8
            Tool{text:"全选当前";onClicked:orgPage.selectAllVisible()}
            Tool{text:"选中无引用且无正文";onClicked:orgPage.selectEmptyUnused()}
            Text{Layout.fillWidth:true;text:orgPage.selected.length?("已选 "+orgPage.selected.length+" 条"):(orgPage.chip==="all"?"可用「0 引用」「仅标题无正文」快速定位冗余碎片":"");font.pixelSize:12;color:win.muted;elide:Text.ElideRight}
            Tool{visible:orgPage.chip!=="zeroUsage";text:"筛选 0 引用";onClicked:orgPage.chip="zeroUsage"}
            Tool{visible:orgPage.chip!=="emptyBody";text:"筛选仅标题无正文";onClicked:orgPage.chip="emptyBody"}
            Tool{visible:orgPage.selected.length>0;objectName:"orgClean";text:"清理已选（"+orgPage.selected.length+"）";fill:Qt.alpha("#b06f6f",.16);tint:"#b06f6f";onClicked:orgPage.confirming=true}
        }
        Row{
            id:confirmRow;visible:orgPage.confirming&&orgPage.selected.length>0
            x:catalogPage.inset;y:toolRow.y+toolRow.height+8;width:parent.width-2*x;spacing:8
            Text{anchors.verticalCenter:parent.verticalCenter;text:"确认删除 "+orgPage.selected.length+" 条碎片？（可用 Ctrl+Z 撤销）";font.pixelSize:13;color:"#b06f6f"}
            Tool{text:"确认删除";fill:"#b06f6f";tint:"white";onClicked:orgPage.cleanSelected()}
            Tool{text:"取消";onClicked:{orgPage.confirming=false;orgPage.selected=[]}}
        }
        ListView{
            id:list;objectName:"orgList"
            x:catalogPage.inset;y:(orgPage.confirming&&orgPage.selected.length>0?confirmRow.y+confirmRow.height:toolRow.y+toolRow.height)+12
            width:parent.width-2*x;height:Math.max(1,parent.height-y-12)
            clip:true;model:orgPage.result;spacing:8
            ScrollBar.vertical:ScrollBar{width:6}
            delegate:Paper{
                id:row;objectName:"catalogFrag-"+index
                width:list.width;height:100;radius:10
                property var f:modelData
                readonly property var km:orgPage.kindMeta[f.kind]||orgPage.kindMeta.text
                property color kc:km[2]
                readonly property bool sel:orgPage.selected.includes(f.id)
                readonly property var shownTags:(f.tags||[]).slice(0,3)
                hot:over.hovered
                border.color:over.hovered||row.sel?win.link:win.line
                HoverHandler{id:over;cursorShape:Qt.PointingHandCursor}
                Rectangle{x:0;y:12;width:4;height:parent.height-24;radius:2;color:kc}
                Tool{anchors.left:parent.left;anchors.leftMargin:14;anchors.verticalCenter:parent.verticalCenter
                    width:26;height:26;aligned:true;inset:0;endInset:0;symbol:row.sel?"check":""
                    fill:row.sel?Qt.alpha(win.link,.18):"transparent";tint:win.link
                    hint:row.sel?"取消选择":"选择以清理";onClicked:orgPage.toggle(f.id,!row.sel)}
                Column{
                    x:56;y:10;width:parent.width-70;spacing:4
                    RowLayout{width:parent.width;spacing:8
                        Rectangle{anchors.verticalCenter:parent.verticalCenter;height:20;width:kindPill.implicitWidth+12;radius:5;color:Qt.alpha(kc,.16)
                            Text{id:kindPill;anchors.centerIn:parent;text:km[0];font.pixelSize:11;color:kc}}
                        Text{Layout.fillWidth:true;text:f.title;font.pixelSize:15;font.bold:true;color:win.ink;elide:Text.ElideRight;textFormat:Text.PlainText}
                        Text{text:(f.usage||0)+" 引用";font.pixelSize:11;color:(f.usage||0)===0?"#b06f6f":win.muted}
                    }
                    Row{width:parent.width;spacing:5
                        Text{anchors.verticalCenter:parent.verticalCenter;text:f.docTitle+" · "+orgPage.wsName(f.workspaceId);font.pixelSize:11;color:win.muted;elide:Text.ElideRight;textFormat:Text.PlainText;width:Math.max(90,parent.width-(shownTags.length?Math.min(3,shownTags.length)*52+8:0))}
                        Repeater{model:row.shownTags
                            Rectangle{anchors.verticalCenter:parent.verticalCenter;height:17;width:Math.min(60,tagLbl.implicitWidth+8);radius:4;color:win.hover
                                Text{id:tagLbl;anchors.centerIn:parent;text:"#"+modelData;font.pixelSize:10;color:win.writerMuted;elide:Text.ElideRight}}
                        }
                    }
                    Text{width:parent.width;text:f.emptyBody?"仅标题，无正文":(f.body||"").replace(/\n/g," ");font.pixelSize:12;color:f.emptyBody?"#b06f6f":win.writerMuted;elide:Text.ElideRight;maximumLineCount:1;textFormat:Text.PlainText}
                    TapHandler{onTapped:side.go(f.docId,f.id)}
                }
            }
            Text{visible:!list.count;anchors.centerIn:parent;text:orgPage.q?"没有匹配的碎片":"还没有碎片";font.pixelSize:14;color:win.muted}
        }
    }
}
