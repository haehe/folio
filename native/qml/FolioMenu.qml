import QtQuick
import QtQuick.Controls

Menu {
    id:popupMenu
    z:300
    property string symbol:""
    padding:6
    margins:8
    implicitWidth:win.width<560?Math.min(258,win.width*.9):230
    height:Math.min(implicitHeight,Math.max(120,(parent?.Window.window?.height||win.height)-68))
    delegate:FolioOption{}
    background:Rectangle{
        radius:12;color:win.surface;border.color:win.writerLine
        Shade{blur:26;rise:8;strength:win.dark?.28:.11}
        Shade{blur:3;rise:1;strength:.08}
    }
    contentItem:ListView{
        implicitHeight:contentHeight
        model:popupMenu.contentModel
        currentIndex:popupMenu.currentIndex
        clip:true;boundsBehavior:Flickable.StopAtBounds
        interactive:contentHeight>height
        keyNavigationEnabled:false
        highlightMoveDuration:0
        ScrollBar.vertical:ScrollBar{policy:parent.contentHeight>parent.height+1?ScrollBar.AsNeeded:ScrollBar.AlwaysOff}
    }
    onAboutToShow:contentItem.contentY=0
    enter:Transition{
        NumberAnimation{property:"opacity";from:0;to:1;duration:win.reduced?0:110;easing.type:Easing.OutCubic}
    }
}
