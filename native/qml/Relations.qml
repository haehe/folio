import QtQuick
import QtQuick.Controls
Popup{
    id:dialog;parent:win.contentItem;anchors.centerIn:parent;focus:true;modal:true
    width:Math.min(460,win.width-30);padding:20;background:Paper{lift:true}
    property var part:null
    property var choices:win.dataSet.items.filter(p=>p.sid!==part?.sid)
    property var target:choices[targets.currentIndex]
    function rows(p){return ["整张碎片"].concat((p?.body||"").split("\n").map((l,i)=>(i+1)+"  "+l.slice(0,80)))}
    property var editing:null
    property var kinds:["derive","hierarchy","parallel"]
    function begin(p,targetId,line){
        if(!p)return
        editing=null;part=p;labelField.text="";kind.currentIndex=0
        targets.currentIndex=Math.max(0,choices.findIndex(t=>t.id===targetId))
        fromRow.currentIndex=0;toRow.currentIndex=line===undefined?0:line+1
        let old=win.dataSet.links.find(e=>e.a===p.sid&&e.b===target?.sid)
        if(old&&targetId)kind.currentIndex=Math.max(0,kinds.indexOf(old.kind))
        open()
    }
    function revise(edge){
        if(!edge)return
        editing=edge;part=win.dataSet.items.find(p=>p.sid===edge.a)
        targets.currentIndex=choices.findIndex(p=>p.sid===edge.b)
        labelField.text=edge.label||"";kind.currentIndex=Math.max(0,kinds.indexOf(edge.kind||"parallel"))
        open();labelField.forceActiveFocus();labelField.selectAll()
    }
    function save(){
        let args={id:part.id,target:target.id,from:fromRow.currentIndex-1,line:toRow.currentIndex-1,kind:kinds[kind.currentIndex]}
        if(editing||labelField.text.trim())args.label=labelField.text.trim()
        if(editing){args.a=editing.a;args.b=editing.b}
        if(store.apply(editing?"revise":"connect",args))close()
    }
    contentItem:Column{
        spacing:9
        Text{width:parent.width;color:win.ink;font.bold:true;text:(dialog.editing?"修改关联   ":"建立关联   ")+(dialog.part?.title||"");textFormat:Text.PlainText;elide:Text.ElideRight}
        Picker{id:fromRow;objectName:"fromRow";visible:!dialog.editing;model:dialog.rows(dialog.part);width:parent.width}
        Picker{id:kind;objectName:"kindRelation";width:parent.width;model:["推导到","下级碎片","并列关系"]}
        Picker{id:targets;enabled:!dialog.editing;width:parent.width;model:dialog.choices;textRole:"title";onActivated:toRow.currentIndex=0}
        Picker{id:toRow;objectName:"toRow";visible:!dialog.editing;width:parent.width;model:dialog.rows(dialog.target)}
        InkField{id:labelField;objectName:"relationLabel";width:parent.width;placeholderText:"关联说明（可选）";onAccepted:if(saveButton.enabled)dialog.save()}
        Text{width:parent.width;visible:!dialog.editing&&fromRow.currentIndex>0&&toRow.currentIndex===0;text:"请选取目标行";color:win.muted}
        Row{spacing:10
            Tool{text:"取消";onClicked:dialog.close()}
            Tool{id:saveButton;objectName:"saveRelation";text:dialog.editing?"保存修改":"建立关联";fill:win.hover;tint:win.accent;enabled:!!dialog.target&&(!!dialog.editing||fromRow.currentIndex===0||toRow.currentIndex>0)
                onClicked:dialog.save()}
            Tool{text:"断开关联";visible:!!dialog.editing;onClicked:if(store.apply("unlink",{a:dialog.editing.a,b:dialog.editing.b}))dialog.close()}
        }
        ListView{
            width:parent.width;height:Math.min(115,count*34);clip:true
            model:dialog.editing?(dialog.editing.rowRefs||[]):win.dataSet.links.filter(e=>e.a===dialog.part?.sid||e.b===dialog.part?.sid)
            delegate:Tool{
                width:ListView.view.width;aligned:true
                objectName:dialog.editing?"removeRow-"+(modelData.id||index):"revise-"+modelData.b
                text:dialog.editing?"移除行关联   "+(modelData.targetAnchor?.text||"第 "+(index+1)+" 项"):
                    "编辑   "+(win.dataSet.items.find(p=>p.sid===modelData.a)?.title||"")+"  →  "+(win.dataSet.items.find(p=>p.sid===modelData.b)?.title||"")+"   "+(modelData.label||"")
                onClicked:{
                    if(!dialog.editing)dialog.revise(modelData)
                    else if(store.apply("revise",{a:dialog.editing.a,b:dialog.editing.b,rowId:modelData.id}))dialog.close()
                }
            }
        }
    }
}
