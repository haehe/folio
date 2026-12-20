import QtQuick
import QtQuick.Controls
ComboBox{
    id:picker
    implicitHeight:34
    leftPadding:10;rightPadding:30
    background:Rectangle{radius:7;color:picker.hovered?win.hover:win.soft;border.color:picker.visualFocus||picker.down?win.accent:win.line}
    indicator:Glyph{symbol:"down";width:14;x:picker.width-width-9;y:(picker.height-height)/2;tint:win.muted}
    contentItem:Text{color:win.ink;text:picker.displayText;verticalAlignment:Text.AlignVCenter;font.pixelSize:13;textFormat:Text.PlainText;elide:Text.ElideRight}
    delegate:ItemDelegate{
        id:row
        required property int index
        objectName:picker.objectName+"-option-"+index
        width:picker.popup.availableWidth;height:33
        text:picker.textAt(index)
        highlighted:picker.highlightedIndex===index
        background:Rectangle{radius:6;color:row.highlighted||row.hovered?(win.dark?"#3b3b3b":"#eeefeb"):"transparent"}
        contentItem:Text{
            text:row.text;textFormat:Text.PlainText;font.pixelSize:13;rightPadding:16;elide:Text.ElideRight
            color:picker.currentIndex===row.index?win.accent:win.writerInk;verticalAlignment:Text.AlignVCenter
        }
        Glyph{visible:picker.currentIndex===row.index;symbol:"check";width:14;x:parent.width-23;y:10;tint:win.accent}
    }
    popup:Popup{
        y:picker.height+4;width:picker.width;padding:5;margins:8
        implicitHeight:Math.min(286,contentItem.implicitHeight+10)
        background:Paper{color:win.surface;lift:true;radius:10}
        contentItem:ListView{
            clip:true;implicitHeight:contentHeight
            model:picker.popup.visible?picker.delegateModel:null
            currentIndex:picker.highlightedIndex;highlightMoveDuration:0
            boundsBehavior:Flickable.StopAtBounds
            ScrollBar.vertical:ScrollBar{}
        }
    }
}
