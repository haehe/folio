import QtQuick
import QtQuick.Controls

MenuItem {
    id:option
    objectName:subMenu?"open-"+subMenu.objectName:""
    property string symbol:""
    property string shortcutLabel:""
    property bool destructive:false
    property bool heading:false
    readonly property var pieces:text.split(/\s{3,}/)
    readonly property bool hot:enabled&&(highlighted||hovered||visualFocus)
    readonly property color face:heading?win.writerMuted:destructive?(win.dark?"#ff9287":"#b13f32"):checked?win.accent:win.writerInk
    implicitHeight:heading?30:win.width<560?37:32
    implicitWidth:Math.max(154,caption.implicitWidth+shortcut.implicitWidth+62)
    font.pixelSize:heading?12:13
    font.weight:heading?Font.DemiBold:Font.Normal
    indicator:null
    arrow:null
    padding:0
    Accessible.name:text
    Accessible.role:heading?Accessible.StaticText:Accessible.MenuItem
    background:Rectangle{
        objectName:"optionSurface"
        radius:6
        color:!option.hot?"transparent":option.destructive?(win.dark?"#452f2d":"#f9eae7"):win.dark?"#3b3b3b":"#eeefeb"
        border.width:option.visualFocus&&option.enabled&&!option.hovered?1:0
        border.color:Qt.alpha(win.accent,.68)
    }
    contentItem:Item{
        opacity:option.enabled||option.heading?1:.52
        Glyph{
            id:icon;width:16;x:10;anchors.verticalCenter:parent.verticalCenter
            symbol:option.symbol||(option.subMenu?.symbol||"")
            visible:!!symbol;tint:option.destructive||option.checked?option.face:option.hot?win.writerInk:win.graphite
        }
        Text{
            id:caption;objectName:"optionText"
            x:icon.visible?36:10
            width:Math.max(0,parent.width-x-10-(shortcut.width>0?shortcut.width+8:0)-(option.subMenu||option.checkable?18:0))
            text:option.pieces[0];font:option.font;color:option.face
            anchors.verticalCenter:parent.verticalCenter;textFormat:Text.PlainText;elide:Text.ElideRight
        }
        Text{
            id:shortcut;anchors.right:parent.right;anchors.rightMargin:option.checkable?30:10;anchors.verticalCenter:parent.verticalCenter
            text:option.shortcutLabel||option.pieces.slice(1).join(" ");font.pixelSize:11;color:win.writerMuted;textFormat:Text.PlainText
        }
        Glyph{
            width:14;anchors.right:parent.right;anchors.rightMargin:9;anchors.verticalCenter:parent.verticalCenter
            visible:!!option.subMenu||option.checked;symbol:option.subMenu?"right":"check";tint:option.checked?win.accent:win.writerMuted
        }
    }
}
