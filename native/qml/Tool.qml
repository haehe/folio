import QtQuick
import QtQuick.Controls
AbstractButton {
    id: control
    property string symbol
    property string hint: text
    property color tint: win.ink
    property color fill: "transparent"
    property bool aligned: false
    property int size: 14
    property int inset: 8
    property int endInset: 6
    property color iconTint:tint
    property bool microMotion: false
    property bool steady: false
    Accessible.name: hint
    implicitWidth: Math.max(32, row.implicitWidth + inset*2)
    implicitHeight: 32
    hoverEnabled: true
    Loader{
        active:control.hovered&&control.enabled&&!control.down&&control.hint!==control.text&&!!control.hint
        sourceComponent:Component{
            ToolTip{
                parent:control;visible:true;delay:480;timeout:4800
                text:control.hint;padding:7;horizontalPadding:10;margins:7
                x:(control.width-width)/2;y:control.height+6
                contentItem:Text{text:control.hint;font.pixelSize:12;color:win.writerInk;textFormat:Text.PlainText}
                background:Paper{lift:true;radius:7;color:win.surface;border.color:win.writerLine}
            }
        }
    }
    opacity: enabled?1:0.45
    scale: pressed && !win.reduced && !aligned && !steady ? 0.968 : 1
    Behavior on scale { enabled:!win.reduced;NumberAnimation {duration: control.pressed?76:140;easing.type:Easing.BezierSpline;easing.bezierCurve:win.ease} }
    background: Rectangle {
        radius: control.aligned?8:7
        color: control.fill
        // Keep the tint fixed. Interpolating RGBA from transparent black
        // causes a dark flash. List rows hand off the hover in one frame.
        Rectangle {
            anchors.fill:parent;anchors.margins:parent.border.width
            radius:parent.radius
            color:win.hover
            opacity:control.hovered && control.enabled && !control.Accessible.checked ? (control.fill.a>0?.28:1) : 0
            Behavior on opacity { enabled:!control.aligned&&!win.reduced;NumberAnimation{duration:100;easing.type:Easing.OutCubic} }
        }
        border.width: control.visualFocus?2:0; border.color: win.accent
    }
    contentItem: Item {
        Row {
            id: row
            anchors.verticalCenter: parent.verticalCenter
            x: control.aligned?control.inset:Math.round((parent.width-width)/2)
            spacing: control.aligned?10:9
            Glyph {
                visible: !!control.symbol; symbol: control.symbol; width:control.aligned?16:17;tint: control.iconTint; anchors.verticalCenter: parent.verticalCenter
                scale: control.microMotion && control.hovered && control.enabled && !control.pressed && !win.reduced ? 1.13 : 1
                rotation: control.microMotion && control.hovered && control.enabled && !control.pressed && !win.reduced ? -5 : 0
                transform: Translate {
                    y: control.microMotion && control.hovered && control.enabled && !control.pressed && !win.reduced ? -1.5 : 0
                    Behavior on y { enabled: !win.reduced; NumberAnimation { duration: 150; easing.type: Easing.OutBack } }
                }
                Behavior on scale { enabled: !win.reduced; NumberAnimation { duration: 150; easing.type: Easing.OutBack } }
                Behavior on rotation { enabled: !win.reduced; NumberAnimation { duration: 160; easing.type: Easing.OutCubic } }
            }
            Text {
                visible: !!control.text; text: control.text; font.pixelSize: control.size
                color: control.tint; font.weight: control.font.weight
                anchors.verticalCenter: parent.verticalCenter
                width: control.aligned ? Math.max(0,control.width-control.inset-control.endInset-(control.symbol?26:0)) : implicitWidth
                elide: Text.ElideRight; textFormat: Text.PlainText
            }
        }
    }
}
