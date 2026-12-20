import QtQuick
Column{
    id:passage
    property string body:""
    property int line:-1
    readonly property real targetY:highlight.y
    readonly property string selected:segments[1]
    // A multi-line display formula must stay intact when its interior is targeted.
    readonly property var segments:{
        if(line<0)return [body,"",""]
        const list=body.split("\n")
        if(line>=list.length)return [body,"",""]
        let start=line,end=line,inside=false,first=0
        for(let i=0;i<list.length;i++){
            if(!inside)first=i
            if((list[i].match(/\$\$/g)||[]).length%2)inside=!inside
            if(i>=line&&!inside){start=first;end=i;break}
        }
        return [list.slice(0,start).join("\n"),list.slice(start,end+1).join("\n"),list.slice(end+1).join("\n")]
    }
    spacing:8
    function pulse(){
        flash.stop();glow.opacity=0
        if(!win.reduced)flash.restart()
    }
    onSegmentsChanged:{flash.stop();glow.opacity=0}
    SequentialAnimation{
        id:flash
        NumberAnimation{target:glow;property:"opacity";to:0.21;duration:125;easing.type:Easing.OutCubic}
        PauseAnimation{duration:850}
        NumberAnimation{target:glow;property:"opacity";to:0;duration:525;easing.type:Easing.OutCubic}
    }
    Content{width:parent.width;visible:!!body;body:passage.segments[0]}
    Rectangle{
        id:highlight;width:parent.width;height:Math.max(26,target.height)+10
        visible:passage.line>=0;color:win.hover;radius:6
        Rectangle{id:glow;anchors.fill:parent;radius:6;opacity:0;color:win.accent}
        Rectangle{width:3;height:parent.height;color:win.link;radius:2}
        Text{x:6;width:38;anchors.verticalCenter:parent.verticalCenter;horizontalAlignment:Text.AlignHCenter;text:passage.line+1;color:win.link;font.pixelSize:12}
        Content{id:target;x:48;width:parent.width-54;anchors.verticalCenter:parent.verticalCenter;body:passage.selected}
    }
    Content{width:parent.width;visible:!!body;body:passage.segments[2]}
}
