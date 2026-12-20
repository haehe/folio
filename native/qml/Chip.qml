import QtQuick
Rectangle{
    id:chip
    property var spot:({})
    property bool operation:false
    property bool selected:false
    readonly property bool nested:!!spot.part
    readonly property bool over:!!proof.hoverSpot&&proof.hoverSpot.row===spot.row&&proof.hoverSpot.index===spot.index&&proof.hoverSpot.part===spot.part&&(!nested||proof.hoverSpot.sub-proof.hoverSpot.right===spot.sub)
    objectName:"term"+spot.row+"-"+spot.index+(nested?"-"+spot.part+spot.sub:"")
    width:Math.max(32,Math.min(270,math.implicitWidth*(nested?.37:.52))+16)
    height:nested?32:Math.max(42,Math.min(100,math.implicitHeight*.56+12))
    color:selected||mouse.containsMouse?win.hover:operation?"transparent":win.card
    radius:7;border.color:selected?win.accent:operation?"transparent":win.line
    Image{
        id:math;anchors.centerIn:parent
        width:Math.min(parent.width-10,implicitWidth*(chip.nested?.4:.53))
        height:Math.min(parent.height-6,implicitHeight*(chip.nested?.4:.53))
        fillMode:Image.PreserveAspectFit;mipmap:true;source:chip.spot.raw?win.math(chip.spot.raw):""
    }
    Rectangle{visible:chip.over;height:parent.height;width:2;x:proof.hoverSpot?.right?parent.width-1:-1;color:win.accent}
    MouseArea{
        id:mouse;anchors.fill:parent;hoverEnabled:true;preventStealing:true
        cursorShape:chip.operation?Qt.PointingHandCursor:pressed?Qt.ClosedHandCursor:Qt.OpenHandCursor
        property real sx:0;property real sy:0
        property bool multi:false
        onPressed:m=>{
            sx=m.x;sy=m.y
            multi=chip.selected&&proof.lo!==proof.hi&&!(m.modifiers&Qt.ShiftModifier)
            if(!multi)proof.selectChip(chip.spot.row,chip.spot.index,!!(m.modifiers&Qt.ShiftModifier))
        }
        onPositionChanged:m=>{
            if(!pressed||chip.operation||Math.abs(m.x-sx)+Math.abs(m.y-sy)<6)return
            proof.pointer=mapToItem(proof.contentItem,m.x,m.y)
            proof.drag=Object.assign({},chip.spot,{copy:multi||!!(m.modifiers&Qt.ControlModifier),alt:!!(m.modifiers&Qt.AltModifier),
                raw:multi?author.run("mergeTokenRange",[proof.tokens,proof.lo,proof.hi]):chip.spot.raw})
            proof.hoverSpot=proof.hit(mouse,m.x,m.y)
        }
        onReleased:m=>{
            if(proof.drag)proof.drop(mouse,m.x,m.y)
            else if(multi)proof.selectChip(chip.spot.row,chip.spot.index,false)
        }
        onCanceled:{proof.drag=null;proof.hoverSpot=null}
        onDoubleClicked:if(chip.operation)proof.panel="operators";else proof.action("slots")
    }
}
