import QtQuick
import QtQuick.Controls
import QtQuick.Dialogs
Popup {
    id:dialog;objectName:"libraryManager";modal:true;focus:true;parent:win.contentItem;anchors.centerIn:parent;z:200
    width:Math.min(520,win.width-30);padding:18;background:Paper{lift:true}
    property string action:""
    property var plan:null
    onOpened:{plan=null;source=""}
    function start(next){plan=null;source="";action=next}
    function preview(replace){
        action=replace?"replace":"merge"
        let p=store.previewBundle(source,replace)
        plan=p.fingerprint?Object.assign({},p,{replace:replace}):null
    }
    property url source:""
    function run(folder){
        if(action==="import"&&(!plan||plan.missing.length))return
        if(store.manage(action,source,folder,name.text,action==="import"?plan.fingerprint:"")){
            if(action!=="export"){win.updateView();if(action==="text")win.mode=1}
            close()
        }
    }
    FolderDialog {
        id:dest
        title:dialog.action==="export"?"导出数据包到库外目录":"选择父目录，笔记将写入新建的文件夹"
        onAccepted:dialog.run(selectedFolder)
    }
    FolderDialog {
        id:folderPicker
        title:dialog.action==="copy"?"选择旧库的根目录，原库保持不变":"打开原生库或已创建的副本"
        onAccepted:{
            dialog.source=selectedFolder
            if(dialog.action==="copy")dest.open()
            else dialog.run("")
        }
    }
    FileDialog {
        id:picker;nameFilters:dialog.action==="text"?["笔记 (*.md *.markdown *.txt)"]:["拾序数据包 (*.folio.json)"]
        onAccepted:{
            dialog.source=selectedFile
            if(dialog.action==="text")dialog.run("")
            else dialog.preview(false)
        }
    }
    contentItem:Column {
        spacing:12
        Text {text:"本地笔记库";font.pixelSize:18;font.bold:true;color:win.ink}
        InkField {width:parent.width;readOnly:true;text:store.folder;selectByMouse:true;onActiveFocusChanged:if(activeFocus)selectAll()}
        Row {spacing:6
            Tool{text:"打开文件夹";symbol:"folder";onClicked:Qt.openUrlExternally("file:///"+encodeURI(store.folder).replace(/#/g,"%23"))}
            Tool{objectName:"reloadLibrary";text:"重新载入";tint:store.stale?win.accent:win.ink;onClicked:{dialog.start("reload");dialog.run("")}}
        }
        Text {width:parent.width;color:win.muted;wrapMode:Text.Wrap;text:"切换或重新载入会清空撤销记录，并停止本地伴读服务。"}
        Rectangle{width:parent.width;height:1;color:win.line}
        Flow{width:parent.width;spacing:5
            Tool{text:"切换笔记库";onClicked:{dialog.start("open");folderPicker.open()}}
            Tool{text:"复制旧库并打开";onClicked:{dialog.start("copy");folderPicker.open()}}
            Tool{text:"导入正文";onClicked:{dialog.start("text");picker.open()}}
            Tool{text:"导出数据包";onClicked:{dialog.start("export");dest.open()}}
        }
        Column{
            visible:!!dialog.plan;spacing:6;width:parent.width
            Text{width:parent.width;wrapMode:Text.Wrap;color:win.ink;text:dialog.plan?
                dialog.plan.docs+" 篇文档与概念  ·  "+dialog.plan.parts+" 个位置  ·  "+dialog.plan.assets+" 份附件  ·  "+(dialog.plan.bytes/1048576).toFixed(1)+" MB\n"+
                "双链补全 "+dialog.plan.derivedConcepts+" 个概念  ·  "+dialog.plan.conflicts+" 份同名异内容附件将更名  ·  跳过 "+dialog.plan.skippedDocs+" 篇\n"+
                (dialog.plan.missing.length?"缺少附件，已停止导入。请复制完整原库  "+dialog.plan.missing.slice(0,3).join("，"):"将先备份整个当前库，可撤销。替换会移除当前全部笔记。"):""}
            Flow{width:parent.width
                Tool{text:"合并";tint:!dialog.plan?.replace?win.accent:win.muted;onClicked:dialog.preview(false)}
                Tool{text:"替换";tint:dialog.plan?.replace?win.accent:win.muted;onClicked:dialog.preview(true)}
                Tool{text:dialog.plan?.replace?"确认替换":"确认合并";enabled:!!dialog.plan&&!dialog.plan.missing.length;fill:win.hover;onClicked:{
                    if(store.useBundle(dialog.source,dialog.plan.replace,dialog.plan.fingerprint)){win.updateView();dialog.close()}
                }}
                Tool{objectName:"importAsNew";text:"另建新库";enabled:!!dialog.plan&&!dialog.plan.missing.length&&!!name.text.trim();onClicked:{dialog.action="import";dest.open()}}
            }
        }
        InkField{id:name;width:parent.width;placeholderText:"新库名称";text:"我的笔记";selectByMouse:true}
        Flow {width:parent.width;spacing:6
            Tool{text:"新建库";enabled:!!name.text.trim();onClicked:{dialog.start("new");dest.open()}}
            Tool{text:"导入数据包…";enabled:!!name.text.trim();onClicked:{dialog.start("import");picker.open()}}
            Tool{text:"完成";fill:win.hover;onClicked:dialog.close()}
        }
    }
}
