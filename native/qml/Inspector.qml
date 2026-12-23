import QtQuick
import QtQuick.Controls
Popup{
    id:panel;parent:win.contentItem;focus:true;padding:18
    width:Math.min(368,win.width-24);height:Math.min(win.height-win.bar-92,Math.max(268,column.height+40))
    x:win.width-width-12;y:win.bar+(win.advanced?65:12)
    background:Paper{lift:true}
    enter:Transition{NumberAnimation{properties:"opacity";from:0;to:1;duration:win.reduced?0:125}}
    property var part:null
    property var info:({})
    property var stack:[]
    property var edges:[]
    property var slices:[]
    property bool dirty:!!part?.reference&&(localMemo.text!==(part.context||"")||(slices[slice.currentIndex]?.line??-1)!==part.sliceLine)
    closePolicy:dirty?Popup.NoAutoClose:Popup.CloseOnEscape|Popup.CloseOnPressOutside
    modal:dirty
    property bool loading:false
    function checkpoint(){
        if(loading||!visible||!part?.reference)return
        if(!dirty)store.draft({})
        else editor.checkpoint(part,{mode:"reference",context:localMemo.text,line:slices[slice.currentIndex]?.line??-1})
    }
    function saveLocal(){
        if(!dirty)return true
        const line=slices[slice.currentIndex]?.line??-1,args={id:part.id,context:localMemo.text}
        if(line!==part.sliceLine)args.line=line
        if(!store.apply("edit",args))return false
        store.draft({})
        begin(win.dataSet.items.find(p=>p.id===part.id),stack)
        return true
    }
    property int sourceLine:-1
    function begin(p,trail,line){
        if(!p)return
        loading=true;sourceLine=line??-1
        stack=trail||[]
        part=p;info=store.inspect(p.id)
        edges=author.run("partitions",[p.sid,info.links||[]])||[]
        slices=[{line:-1,text:"引用整个碎片"}].concat(p.body.split("\n").map((s,i)=>({line:i,text:(i+1)+"   "+s.trim().slice(0,60)}))
            .filter(row=>row.line===p.sliceLine||!/^\d+\s+(?:\$\$|!\[|$)/.test(row.text)))
        slice.currentIndex=Math.max(0,slices.findIndex(row=>row.line===p.sliceLine))
        localMemo.text=p.context||""
        scroll.contentY=0;loading=false;open()
        if(sourceLine>=0)win.afterPage(()=>{
            if(!panel.visible||panel.part?.id!==p.id||panel.sourceLine!==line)return
            passage.forceLayout();column.forceLayout()
            scroll.contentY=Math.min(Math.max(0,column.height-scroll.height),Math.max(0,passage.y+passage.targetY-scroll.height*.38))
            passage.pulse()
        })
    }
    function follow(e){
        const peer=win.dataSet.items.find(p=>p.id===e.peerId)
        if(peer)begin(peer,stack.concat([part]))
        else{close();side.go(e.peerDoc,e.peerId)}
    }
    contentItem:Flickable {
        id:scroll;contentHeight:column.height+4;boundsBehavior:Flickable.StopAtBounds;clip:true
        ScrollBar.vertical:ScrollBar{}
        Column{
            id:column;width:scroll.width-5;spacing:11
            Row{
                width:parent.width
                Tool{symbol:"back";visible:panel.stack.length>0;enabled:!panel.dirty;hint:"返回上一张";onClicked:panel.begin(panel.stack[panel.stack.length-1],panel.stack.slice(0,-1))}
                Text{width:parent.width-(panel.stack.length?68:34);anchors.verticalCenter:parent.verticalCenter;color:win.muted;font.pixelSize:13
                    text:"碎片详情   "+(({text:"思考笔记",excerpt:"阅读摘录",formula:"公式推导",image:"图像资料"})[panel.part?.kind]||"")}
                Tool{objectName:"closeDetails";text:"×";size:21;hint:"关闭详情";onClicked:if(panel.saveLocal())panel.close()}
            }
            Content{width:parent.width;strong:true;plain:true;body:panel.part?.placementTitle||"";px:19}
            Text{width:parent.width;elide:Text.ElideRight;color:win.muted;textFormat:Text.PlainText;text:(panel.part?.originTitle||"")+(panel.part?.usage?"   ·   "+panel.part.usage+" 处引用":"")}
            Row{
                enabled:!panel.dirty;spacing:4
                Tool{objectName:"inspectEdit";text:panel.part?.reference?"编辑引用":"编辑";symbol:"pencil";tint:win.link;onClicked:{panel.close();win.edit(panel.part)}}
                Tool{objectName:"inspectLocate";text:"定位";onClicked:{panel.close();win.focusCard(panel.part.id)}}
                Tool{objectName:"inspectRelate";text:"关联";onClicked:{panel.close();board.relate(panel.part)}}
                Tool{text:panel.part?.reference?"移除":"删除";onClicked:{panel.close();win.removeItem(panel.part)}}
            }
            Tool{visible:!!panel.part?.groupId;enabled:!panel.dirty;text:"拆离组合";symbol:"splice";onClicked:{panel.close();board.commit("split",{id:panel.part.id})}}
            Flow{
                enabled:!panel.dirty
                width:parent.width;spacing:5
                Repeater{
                    model:panel.part?.concepts||[]
                    Tool{text:"# "+modelData;size:13;tint:win.link;fill:win.canvas;width:Math.min(column.width,implicitWidth);aligned:true
                        onClicked:{panel.close();win.showSheet(modelData)}}
                }
            }
            Tool{objectName:"inspectSource";enabled:!panel.dirty;visible:!!panel.part?.reference||!!panel.part?.source?.path
                width:parent.width;aligned:true;symbol:"cite";tint:win.link
                text:panel.part?.reference?"引用自《"+panel.part.originTitle+"》":(panel.part?.source?.label||panel.part?.source?.path||"")+(panel.part?.source?.page?"   第 "+panel.part.source.page+" 页":"")
                hint:panel.part?.source?.path||text;onClicked:{panel.close();win.source(panel.part)}}
            Column{
                width:parent.width;visible:!!panel.part?.reference;spacing:7
                Text{text:"当前文档的引用";color:win.muted}
                Picker{id:slice;onActivated:panel.checkpoint();objectName:"detailSlice";width:parent.width;model:panel.slices;textRole:"text"}
                TextArea{id:localMemo;onTextChanged:panel.checkpoint();objectName:"detailMemo";width:parent.width;color:win.ink;wrapMode:TextEdit.Wrap
                    placeholderText:"场景备注，仅在此处保存";background:Rectangle{radius:7;color:win.canvas}}
                Row{visible:panel.dirty
                    Tool{objectName:"saveLocal";text:"保存引用";tint:win.link;onClicked:panel.saveLocal()}
                    Tool{text:"放弃修改";onClicked:{store.draft({});panel.begin(panel.part,panel.stack)}}
                }
            }
            SourcePassage{id:passage;objectName:"inspectorBody";visible:!!body;width:parent.width;line:panel.sourceLine;body:panel.part?.body||""}
            Rectangle{width:parent.width;height:1;color:win.line}
            Text{text:"关联   "+panel.edges.length;color:win.muted}
            Repeater{
                model:panel.edges
                Tool{enabled:!panel.dirty;width:column.width;aligned:true;objectName:"inspectPeer-"+modelData.peerId
                    text:modelData.relation+"    "+modelData.peerTitle+(modelData.label?"    "+modelData.label:"");tint:win.link
                    onClicked:panel.follow(modelData)}
            }
            Repeater{
                model:panel.part?.rows||[]
                RowTrace{objectName:"detailTrace-"+index;enabled:!panel.dirty;width:column.width;refData:modelData}
            }
            Text{visible:!!panel.info.refs?.length;text:"被引用于";color:win.muted}
            Repeater{model:panel.info.refs||[]
                Tool{width:column.width;aligned:true;symbol:"cite";text:modelData.title+"    "+modelData.context;tint:win.link
                    onClicked:{panel.close();side.go(modelData.doc,modelData.id)}}
            }
        }
    }
}
