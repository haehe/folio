import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
Popup{
    id:options
    parent:win.contentItem;anchors.centerIn:parent;modal:true;focus:true
    width:Math.min(575,win.width-30);height:Math.min(656,win.height-48);padding:16
    background:Paper{lift:true}
    property var working:({})
    function start(){working=JSON.parse(JSON.stringify(proof.config));open()}
    function save(){
        let values=Object.values(working.keys).map(k=>k.trim().toLowerCase())
        if(values.some(k=>!k||!(k.length===1||/^f([1-9]|1[0-2])$/.test(k)))||new Set(values).size!==4){
            win.notify("请使用四个不同的单键或 F1 至 F12");return
        }
        if(label.text||template.text){
            if(!label.text.trim()||!template.text.includes("$1")){win.notify("请填写名称并用 $1 表示选中的项");return}
            working.operators.push({id:"user-"+Date.now(),label:label.text,symbol:label.text,template:template.text,enabled:true})
        }
        proof.config=author.run("sanitizeConfig",[working])
        if(!testing)store.setVaultState("derivation-json",JSON.stringify(proof.config))
        label.clear();template.clear();close()
    }
    ColumnLayout{
        anchors.fill:parent
        Text{text:"键位与算子";font.pixelSize:18;font.bold:true;color:win.ink}
        Flow{
            Layout.fillWidth:true;spacing:6
            Repeater{
                model:options.working.keys?[["popover","算子"],["pack","括号"],["split","拆开"],["edit","源码"]]:[]
                Row{
                    Text{anchors.verticalCenter:parent.verticalCenter;text:modelData[1]+"  ";color:win.muted}
                    InkField{width:60;text:options.working.keys[modelData[0]];onTextEdited:options.working.keys[modelData[0]]=text}
                }
            }
        }
        Text{Layout.fillWidth:true;wrapMode:Text.Wrap;text:"Alt+F 提取    Alt+E 展开    Alt+S 化简    Ctrl+Enter 续推";color:win.muted}
        ListView{
            Layout.fillWidth:true;Layout.fillHeight:true;clip:true;model:options.working.operators||[]
            ScrollBar.vertical:ScrollBar{}
            delegate:RowLayout{
                width:ListView.view.width-10
                Tick{checked:modelData.enabled;text:modelData.label;onToggled:options.working.operators[index].enabled=checked}
                Text{text:modelData.template;textFormat:Text.PlainText;elide:Text.ElideRight;color:win.muted;Layout.fillWidth:true}
                Tool{visible:!modelData.builtin;text:"删除";onClicked:{
                    let copy=options.working;copy.operators.splice(index,1);options.working=JSON.parse(JSON.stringify(copy))
                }}
            }
        }
        RowLayout{
            InkField{id:label;objectName:"customLabel";placeholderText:"自定义名称";Layout.preferredWidth:100}
            InkField{id:template;objectName:"customTemplate";placeholderText:"LaTeX 模板，$1 表示所选项";Layout.fillWidth:true}
        }
        RowLayout{
            Tool{text:"恢复默认";onClicked:{options.working=author.run("config",[]);label.clear();template.clear()}}
            Item{Layout.fillWidth:true}
            Tool{text:"取消";onClicked:options.close()}
            Tool{objectName:"saveOperators";text:"保存";tint:win.accent;onClicked:options.save()}
        }
    }
}
