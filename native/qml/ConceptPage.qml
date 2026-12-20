import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
Rectangle{
    id:conceptView
    color:win.card;clip:true
    property string target:""
    property bool all:false
    readonly property var sheets:visible?win.dataSet.items.filter(p=>!p.reference):[]
    readonly property var active:sheets.find(p=>p.id===target)||sheets.find(p=>p.title.toLowerCase()===win.dataSet.title.toLowerCase())||sheets[0]||null
    readonly property var related:visible?author.run("related",[store.sources(),win.dataSet.title,all?"":active?.title||""])||[]:[]
    readonly property bool editing:inlineEdit.visible
    function activate(name){
        let p=sheets.find(t=>t.id===name||t.title.toLowerCase()===name.toLowerCase())
        target=p?.id||"";all=false;page.contentY=0
        Qt.callLater(reveal)
    }
    function reveal(){
        tabs.forceLayout()
        let t=tabItems.itemAt(sheets.findIndex(v=>v.id===active?.id))
        if(t)tabScroll.contentX=Math.max(0,Math.min(t.x,Math.max(tabScroll.contentX,t.x+t.width-tabScroll.width)))
    }
    function write(){
        if(!active)return
        page.contentY=0
        draft.load(active.body,active.derivations)
        inlineEdit.source=active;inlineEdit.initial=inlineEdit.value();inlineEdit.discard=false;inlineEdit.open()
        draft.switchView()
    }
    function main(){
        if(store.apply("openSheet",{title:win.dataSet.title})){
            activate(win.dataSet.title);write()
        }
    }
    onVisibleChanged:if(visible)Qt.callLater(reveal)
    Flickable{
        id:page;anchors.fill:parent;contentHeight:article.height+70;boundsBehavior:Flickable.StopAtBounds
        ScrollBar.vertical:ScrollBar{}
        Column{
            id:article;y:28;anchors.horizontalCenter:parent.horizontalCenter
            width:Math.min(840,page.width-(page.width>620?88:38));spacing:16
            Text{
                width:parent.width;elide:Text.ElideRight;textFormat:Text.PlainText
                text:win.dataSet.title;font.pixelSize:24;font.bold:true;color:win.ink
                TapHandler{onDoubleTapped:win.edit(null,"rename",null,win.dataSet.title)}
            }
            RowLayout{
                width:parent.width
                Flickable{
                    id:tabScroll;Layout.fillWidth:true;Layout.preferredHeight:40;clip:true
                    contentWidth:tabs.width;boundsBehavior:Flickable.StopAtBounds;ScrollBar.horizontal:ScrollBar{}
                    Row{
                        id:tabs;spacing:4
                        Repeater{
                            id:tabItems;model:conceptView.sheets
                            Tool{
                                id:sheetTab;objectName:"sheetTab"+index
                                property bool current:conceptView.active?.id===modelData.id
                                text:modelData.title.toLowerCase()===win.dataSet.title.toLowerCase()?"主定义":modelData.title
                                width:Math.min(190,Math.max(64,labelSize.advanceWidth+22));aligned:true
                                TextMetrics{id:labelSize;font.pixelSize:14;text:sheetTab.text}
                                fill:current?win.hover:"transparent";tint:current?win.accent:win.muted;Accessible.checked:current
                                onClicked:conceptView.activate(modelData.id)
                            }
                        }
                    }
                }
                Tool{symbol:"plus";text:article.width>470?"新建义项":"";hint:"新建义项";onClicked:win.edit(null)}
            }
            Row{
                visible:!!conceptView.active;spacing:6
                Tool{objectName:"editSheet";text:"编辑正文";tint:win.accent;onClicked:conceptView.write()}
                Tool{objectName:"renameSheet";text:"重命名";onClicked:win.edit(conceptView.active)}
                Tool{objectName:"deleteSheet";visible:conceptView.sheets.length>1;text:"删除义项";tint:win.muted;onClicked:win.removeItem(conceptView.active)}
            }
            Item{
                id:body;width:parent.width;height:Math.max(160,preview.height+12)
                TapHandler{onDoubleTapped:if(conceptView.active)conceptView.write()}
                Content{id:preview;width:parent.width;reading:true;body:conceptView.active?.body||"";px:16}
                Tool{
                    objectName:"writeMain";visible:!conceptView.active?.body;text:conceptView.active?"开始书写":"撰写主定义"
                    tint:win.accent;onClicked:if(conceptView.active)conceptView.write();else conceptView.main()
                }
            }
            Rectangle{width:parent.width;height:1;color:win.line}
            RowLayout{
                width:parent.width
                Text{
                    Layout.fillWidth:true;elide:Text.ElideRight;color:win.ink;font.pixelSize:15;font.bold:true
                    text:(conceptView.all?"全部关联出处":"当前义项关联出处")+"   "+conceptView.related.length
                }
                Tool{objectName:"toggleSources";text:conceptView.all?"只看当前义项":"查看全部关联出处";onClicked:conceptView.all=!conceptView.all}
            }
            Repeater{
                model:conceptView.related
                Tool{
                    objectName:"sourceSheet"+index;aligned:true;width:article.width
                    text:modelData.origin+"    /    "+modelData.title+"     "+modelData.body.replace(/\n/g," ")
                    onClicked:side.go(modelData.documentId,modelData.id)
                }
            }
        }
    }
    Popup{
        id:inlineEdit;modal:true;focus:true;dim:false;closePolicy:Popup.NoAutoClose
        parent:conceptView;x:Math.max(4,(parent.width-width)/2);y:Math.min(body.y+article.y-18,parent.height-height-10)
        width:Math.min(parent.width-14,article.width+30);height:Math.min(parent.height-40,Math.max(410,parent.height*.63))
        padding:14;background:Paper{lift:true}
        property bool discard:false
        property string initial:""
        function value(){return JSON.stringify([draft.field.text,draft.marks])}
        property var source:null
        function checkpoint(){
            discard=false
            if(!visible||!source)return
            if(value()===initial)store.draft({})
            else editor.checkpoint(source,{mode:"sheet",body:draft.field.text,marks:draft.resolvedMarks()})
        }
        function save(){
            Qt.inputMethod.commit()
            let p=conceptView.active
            if(!p||p.id!==source.id||editor.stamp(p)!==editor.stamp(source)){win.notify("义项已变化，保留草稿");return}
            let args={id:p.id,title:p.title,body:draft.field.text}
            if(draft.touched){draft.resolve();args.derivations=draft.marks}
            if(initial===value()||store.apply("edit",args)){store.draft({});close()}
        }
        function cancel(){
            if(!discard&&value()!==initial){discard=true;return}
            store.draft({});close()
        }
        Shortcut{sequence:"Ctrl+S";enabled:inlineEdit.visible&&!draft.deriving;onActivated:inlineEdit.save()}
        Shortcut{sequence:"Escape";enabled:inlineEdit.visible&&!draft.deriving&&!draft.suggesting;onActivated:inlineEdit.cancel()}
        ColumnLayout{
            anchors.fill:parent
            Writing{id:draft;Layout.fillWidth:true;Layout.fillHeight:true;onModified:inlineEdit.checkpoint();onSaveRequested:inlineEdit.save()}
            RowLayout{
                Item{Layout.fillWidth:true}
                Tool{text:inlineEdit.discard?"放弃修改":"取消";onClicked:inlineEdit.cancel()}
                Tool{objectName:"saveSheet";text:"保存   Ctrl+S";tint:win.accent;onClicked:inlineEdit.save()}
            }
        }
    }
}
