import QtQuick
import QtQuick.Controls
Popup {
    id:pane
    parent:win.contentItem
    readonly property bool docked:win.width>=1220
    width:Math.min(win.width,312)
    y:win.bar
    x:win.width-width
    height:Math.max(1,win.height-y)
    padding:14;topPadding:12
    modal:!docked
    Shortcut{sequence:"Ctrl+K";enabled:pane.visible;onActivated:win.findInLibrary()}
    Shortcut{sequence:"Ctrl+Shift+L";enabled:pane.visible;onActivated:if(study.visible)study.close();else study.openTab(0)}
    focus:true
    closePolicy:docked?Popup.CloseOnEscape:Popup.CloseOnEscape|Popup.CloseOnPressOutside
    background:Rectangle{
        color:win.surface
        Rectangle{width:1;height:parent.height;color:win.line}
        Shade{visible:!pane.docked;blur:24;rise:3;strength:.13}
    }
    enter:Transition{
        NumberAnimation{property:"opacity";from:0;to:1;duration:win.reduced?0:140;easing.type:Easing.OutCubic}
    }
}
