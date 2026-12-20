import QtQuick

// Each side uses the same blurred mask. The corners stay fixed when the paper resizes.
BorderImage {
    id:shade
    property int blur:16
    property int rise:5
    property int curve:12
    property real strength:.14
    readonly property int edge:Math.ceil(blur*1.5)+1
    x:-edge;y:rise-edge
    width:parent.width+edge*2;height:parent.height+edge*2
    border.left:edge+curve+1;border.top:border.left;border.right:border.left;border.bottom:border.left
    source:"image://graphic/shadow/"+blur+"/"+curve
    opacity:strength
    z:-1
    visible:width>0&&height>0
    Accessible.ignored:true
}
