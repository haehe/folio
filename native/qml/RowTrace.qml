import QtQuick
import QtQuick.Controls
Tool{
    id:trace
    property var refData
    aligned:true;symbol:"cite";tint:win.link
    readonly property string number:refData.whole?"整张碎片":refData.sourceLine<0?"来源行已变化":"第 "+(refData.sourceLine+1)+" 行"
    text:(refData.line<0?"目标行已变化":refData.target||"第 "+(refData.line+1)+" 行")+"   ←   "+refData.title+"   "+number
    readonly property bool showing:preview.visible
    readonly property int contextCount:excerpt.count
    property bool dismissed:false
    onHoveredChanged:if(!hovered)dismissed=false
    onClicked:{dismissed=true;win.trace(refData)}
    ToolTip{
        id:preview;visible:trace.hovered&&trace.enabled&&trace.visible&&!trace.pressed&&!trace.dismissed
        delay:320;timeout:-1;width:Math.min(388,win.width-24);padding:14;margins:8
        contentItem:Column{
            spacing:6
            Text{width:parent.width;color:win.ink;font.bold:true;elide:Text.ElideRight;textFormat:Text.PlainText;text:trace.refData.title+"   "+trace.number}
            Text{width:parent.width;color:win.muted;elide:Text.ElideRight;textFormat:Text.PlainText;text:trace.refData.sourceDoc}
            RowContext{id:excerpt;width:parent.width;body:trace.refData.sourceBody;line:trace.refData.sourceLine}
        }
        background:Paper{lift:true}
    }
}
