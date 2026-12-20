import QtQuick
import QtQuick.Controls
Rectangle {
    id:area
    property var info:modelData
    property var box:{
        let n=desk.generation
        let members=desk.tiles().filter(t=>t.members.some(p=>info.memberIds.includes(p.id)))
        let left=info.anchor?.x||0,top=info.anchor?.y||0,w=info.minSize?.width||400,h=info.minSize?.height||260
        if(members.length){
            left=Math.max(0,Math.min(...members.map(t=>t.homeX))-19)
            top=Math.max(0,Math.min(...members.map(t=>t.homeY))-50)
            w=Math.max(w,Math.max(...members.map(t=>t.homeX+t.width))+19-left)
            h=Math.max(h,Math.max(...members.map(t=>t.homeY+t.height))+20-top)
        }
        if(info.collapsed&&info.memberIds.length){
            const coords=win.dataSet.items.filter(p=>info.memberIds.includes(p.id)).map(p=>p.scatterPos||p)
            if(coords.length){
                left=Math.max(0,Math.min(...coords.map(p=>p.x))-19)
                top=Math.max(0,Math.min(...coords.map(p=>p.y))-50)
            }
        }
        return {x:left,y:top,w:w,h:h}
    }
    readonly property bool moving:desk.frameDrag===area
    x:box.x+(moving?drag.dx:0);y:box.y+(moving?drag.dy:0)
    width:info.collapsed?280:box.w;height:info.collapsed?38:box.h
    property color tone:desk.colors[info.color]||desk.colors.blue
    property bool hovered:desk.dropFrame===info.id
    radius:14;border.color:hovered?win.accent:tone;border.width:hovered?2:1
    color:Qt.rgba(tone.r,tone.g,tone.b,hovered?.32:win.dark?.11:.17)
    MouseArea{
        id:drag;objectName:"frameHeader-"+area.info.id
        x:36;width:parent.width-110;height:36;preventStealing:true;cursorShape:pressed?Qt.ClosedHandCursor:Qt.OpenHandCursor
        property point start
        property real dx:0
        property real dy:0
        onPressed:m=>{
            dx=0;dy=0;start=mapToItem(page,m.x,m.y);desk.frameDrag=area
            desk.moving=desk.tiles().filter(t=>area.info.memberIds.includes(t.part.id)).map(t=>({tile:t,x:t.x,y:t.y}))
        }
        onPositionChanged:m=>{
            if(!pressed||!area.moving)return
            let p=mapToItem(page,m.x,m.y)
            dx=Math.max(-area.box.x,p.x-start.x);dy=Math.max(-area.box.y,p.y-start.y)
            desk.shift(dx,dy)
        }
        onReleased:if(area.moving){
            if(Math.hypot(dx,dy)>2)desk.commit("frame",{command:"move",id:area.info.id,x:dx,y:dy})
            else {desk.frameDrag=null;desk.moving=[];desk.layout()}
        }
        onCanceled:desk.cancel()
        onDoubleClicked:frameEdit.begin(area.info)
        Text{anchors.verticalCenter:parent.verticalCenter;width:parent.width;text:area.info.title+"   "+area.info.memberIds.length;color:win.ink;font.bold:true;elide:Text.ElideRight;textFormat:Text.PlainText}
    }
    Rectangle{
        objectName:"framePort-"+area.info.id
        visible:!area.info.collapsed&&area.info.memberIds.length>0;z:3;anchors.horizontalCenter:parent.horizontalCenter
        y:-6;width:13;height:13;radius:7;color:win.card;border.color:win.accent
        MouseArea{
            anchors.fill:parent;anchors.margins:-3;preventStealing:true;hoverEnabled:true;cursorShape:Qt.CrossCursor
            ToolTip.visible:containsMouse&&!pressed;ToolTip.text:"拖到另一张碎片，建立整组推导";ToolTip.delay:300
            onPressed:m=>desk.beginWire(area.info.id,4,mapToItem(page,m.x,m.y))
            onPositionChanged:m=>{if(pressed)desk.updateWire(mapToItem(page,m.x,m.y))}
            onReleased:desk.endWire()
            onCanceled:desk.cancel()
        }
    }
    Tool{x:3;y:2;objectName:"collapse-"+area.info.id;symbol:area.info.collapsed?"right":"down";hint:area.info.collapsed?"展开分类区":"折叠分类区"
        onClicked:desk.commit("frame",{command:"collapse",id:area.info.id})}
    Tool{x:area.width-67;y:2;symbol:"plus";hint:"加入选中碎片";enabled:desk.chosenIds.length>0;onClicked:desk.commit("frame",{command:"assign",id:area.info.id,members:desk.chosenIds})}
    Tool{x:area.width-35;y:2;symbol:"dots";hint:"分类区选项";onClicked:options.open()
        FolioMenu{id:options
            FolioOption{text:"重命名";onTriggered:frameEdit.begin(area.info)}
            FolioOption{text:"解散并保留碎片";onTriggered:desk.commit("frame",{command:"remove",id:area.info.id})}
        }
    }
}
