import QtQuick
import QtQuick.Controls
TextField{
    id:inkField
    padding:8;leftPadding:11;rightPadding:11
    font.pixelSize:15;color:win.ink;placeholderTextColor:win.muted
    selectByMouse:true;selectionColor:win.accent;selectedTextColor:win.dark?"#080808":"white"
    background:Rectangle{
        implicitHeight:36;implicitWidth:120
        radius:7;color:win.tools;border.color:inkField.activeFocus?win.accent:win.line
    }
}
