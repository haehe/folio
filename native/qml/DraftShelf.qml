import QtQuick
import QtQuick.Controls
import QtQuick.Layouts

Popup{
    id:shelf;parent:win.contentItem;anchors.centerIn:parent;modal:true;focus:true;z:200
    width:Math.min(win.width-20,560);height:Math.min(win.height-36,465);padding:20
    background:Paper{lift:true}
    readonly property bool supported:typeof store.drafts==="function"
    property var rows:[]
    property string discarding:""
    readonly property var labels:({document:"新文档",rename:"重命名",proof:"公式推导",schedule:"日程",flash:"闪卡",concept:"概念",reference:"引用",review:"公式对照",sheet:"义项",card:"碎片"})
    function list(){
        if(!supported)return
        rows=store.drafts()
        discarding=""
    }
    function inspect(){
        list()
        if(rows.some(v=>!v._busy&&["document","rename","proof","schedule","flash"].includes(v.mode)))
            win.notify("有未提交的草稿，可从「更多 → 恢复草稿」核对")
    }
    function resume(d){
        if(d._busy)return
        if(!win.dataSet.docs.some(v=>v.id===d.doc)){
            win.notify("原文档已移除，请从草稿预览复制文字")
            return
        }
        if(win.dataSet.id!==d.doc){store.select(d.doc);win.updateView()}
        if(d.mode==="schedule"||d.mode==="flash"){
            if(study.resume(d))close()
        }else if(d.mode==="document"||d.mode==="rename"){
            if(editor.resumeName(d))close()
        }else{
            if(editor.resumeCopy(d))close()
        }
    }
    contentItem:ColumnLayout{
        spacing:12
        RowLayout{
            Text{Layout.fillWidth:true;font.pixelSize:18;font.bold:true;color:win.ink;text:"恢复草稿"}
            Tool{symbol:"close";hint:"关闭";onClicked:shelf.close()}
        }
        Text{visible:!shelf.rows.length;color:win.muted;text:"没有待恢复的草稿"}
        ListView{
            id:listView;Layout.fillWidth:true;Layout.fillHeight:true;clip:true;spacing:12;model:shelf.rows
            ScrollBar.vertical:ScrollBar{}
            delegate:Column{
                width:listView.width-12;spacing:7
                Text{width:parent.width;color:win.ink;font.bold:true;textFormat:Text.PlainText;elide:Text.ElideRight
                    text:(shelf.labels[modelData.mode]||"碎片")+"    "+(modelData.title||"未命名")}
                Text{width:parent.width;color:win.muted;font.pixelSize:12
                    text:(modelData._busy?"编辑中    ":"")+Qt.formatDateTime(new Date(modelData._updated),"yyyy-MM-dd HH:mm")}
                TextEdit{
                    width:parent.width;readOnly:true;selectByMouse:true;color:win.ink;wrapMode:TextEdit.Wrap
                    textFormat:TextEdit.PlainText;font.pixelSize:13;text:[modelData.body,modelData.description,modelData.context,modelData.latex].filter(Boolean).join("\n")
                }
                Row{
                    visible:!modelData._busy;spacing:6
                    Tool{objectName:"resumeDraft"+index;fill:win.hover;tint:win.accent
                        text:["schedule","flash","document","rename"].includes(modelData.mode)?"核对":"作为独立稿核对";onClicked:shelf.resume(modelData)}
                    Tool{text:shelf.discarding===modelData._key?"确认删除草稿":"放弃";onClicked:{
                        if(shelf.discarding!==modelData._key){shelf.discarding=modelData._key;return}
                        let token=store.beginDraft(modelData._key)
                        if(token)store.endDraft(token,true)
                        shelf.list()
                    }}
                }
                Rectangle{width:parent.width;height:1;color:win.line}
            }
        }
    }
    onAboutToShow:list()
}
