import QtQuick
Column {
    id:context
    property string body:""
    property int line:-1
    readonly property var excerpt:visible?author.run("contextWindow",[body,line,win.rowRadius]):null
    readonly property int count:excerpt?.lines.length||0
    spacing:3
    Text{visible:!!context.excerpt?.truncatedTop;text:"   …";color:win.muted}
    Repeater{
        model:context.excerpt?.lines||[]
        Rectangle{
            width:context.width;height:lineText.height+8;radius:5
            color:modelData.isTarget?win.hover:"transparent"
            Text{x:4;y:4;width:38;text:modelData.lineIndex+1;color:modelData.isTarget?win.link:win.muted;font.pixelSize:12;horizontalAlignment:Text.AlignRight}
            Text{
                id:lineText;x:52;y:4;width:parent.width-60;wrapMode:Text.Wrap;font.pixelSize:13
                textFormat:Text.PlainText;text:modelData.text||" ";color:modelData.isTarget?win.ink:win.graphite
                font.weight:modelData.isTarget?Font.DemiBold:Font.Normal
                maximumLineCount:win.height<740?1:2;elide:Text.ElideRight
            }
        }
    }
    Text{visible:!!context.excerpt?.truncatedBottom;text:"   …";color:win.muted}
}
