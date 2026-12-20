import QtQuick
import QtQuick.Controls
SpinBox {
    id:num
    implicitHeight:34;implicitWidth:125
    padding:0;leftPadding:27;rightPadding:27
    hoverEnabled:true
    font.pixelSize:13
    background:Rectangle{radius:7;color:win.tools;border.color:num.activeFocus?win.link:win.writerLine}
    contentItem:TextInput{
        text:num.displayText;font:num.font;color:win.ink
        selectByMouse:true;readOnly:!num.editable
        horizontalAlignment:Text.AlignHCenter;verticalAlignment:Text.AlignVCenter
        validator:num.validator;inputMethodHints:Qt.ImhDigitsOnly
        selectionColor:win.link;selectedTextColor:win.dark?"black":"white"
    }
    component Step:Rectangle{
        width:26;height:num.height;radius:6
        property bool positive:false
        x:positive?num.width-width:0
        readonly property var button:positive?num.up:num.down
        color:button.pressed?Qt.alpha(win.link,.16):button.hovered?win.hover:"transparent"
        Text{anchors.centerIn:parent;text:parent.positive?"+":"−";font.pixelSize:16;color:win.graphite;opacity:parent.enabled?1:.4}
    }
    up.indicator:Step{positive:true}
    down.indicator:Step{}
}
