import QtQuick
import QtQuick.Controls
CheckBox {
    id:box
    hoverEnabled:true
    spacing:9
    leftPadding:3;rightPadding:3
    font.pixelSize:13
    opacity:enabled?1:.56
    indicator:Rectangle{
        x:box.leftPadding;y:Math.round((box.height-height)/2)
        width:15;height:15;radius:4
        color:box.checked?win.link:box.hovered?win.hover:win.surface
        border.color:box.visualFocus||box.hovered||box.checked?win.link:win.writerMuted
        border.width:box.visualFocus?2:1
        Glyph{anchors.centerIn:parent;symbol:"check";width:12;visible:box.checked;tint:win.dark?"#161616":"white"}
    }
    contentItem:Text{
        leftPadding:box.indicator.width+box.spacing
        font:box.font;color:win.writerInk;text:box.text;textFormat:Text.PlainText
        verticalAlignment:Text.AlignVCenter;wrapMode:Text.Wrap
    }
}
