import QtQuick
import QtQuick.Controls
Rectangle {
    id:panel
    required property string label
    required property string option
    required property var choices
    required property real current
    required property real normal
    required property real minimum
    required property real maximum
    property real step:1
    property bool sample:false
    signal chosen(real n)
    color:win.tools;border.color:win.line;radius:10
    width:parent.width;height:rows.height+26
    Column {
        id:rows;x:14;y:13;width:parent.width-28;spacing:9
        Item {
            width:parent.width;height:26
            Text{width:Math.max(1,count.x-5);elide:Text.ElideRight;anchors.verticalCenter:parent.verticalCenter;text:panel.label;font.pixelSize:13;font.weight:Font.DemiBold;color:win.graphite}
            Rectangle{
                id:count;radius:10;height:20;width:valueText.implicitWidth+16
                anchors.right:reset.left;anchors.rightMargin:6;y:3;color:Qt.alpha(win.link,.1)
                Text{id:valueText;anchors.centerIn:parent;text:Math.round(panel.current*100)/100;color:win.link;font.pixelSize:12}
            }
            Tool{id:reset;objectName:panel.option+"Reset";anchors.right:parent.right;size:12;height:26;inset:5;text:"恢复默认";tint:win.link
                enabled:Math.abs(panel.current-panel.normal)>.0001;onClicked:panel.chosen(panel.normal)}
        }
        Slider{
            id:slide;objectName:panel.option+"Slider"
            width:parent.width;height:24;horizontalPadding:1
            from:panel.minimum;to:panel.maximum;value:panel.current;stepSize:panel.step
            Accessible.name:panel.label;snapMode:Slider.SnapAlways
            onMoved:panel.chosen(Math.round(value*100)/100)
            background:Rectangle{
                width:slide.availableWidth;height:7;x:slide.leftPadding;y:9;radius:4
                color:win.hover;border.color:win.line
                Rectangle{radius:4;height:parent.height;width:8+slide.visualPosition*(parent.width-16);color:win.link}
            }
            handle:Rectangle{
                width:16;height:16;y:4;radius:8;color:win.link
                x:slide.leftPadding+slide.visualPosition*(slide.availableWidth-width)
                scale:slide.pressed?1.14:1
                Rectangle{anchors.fill:parent;anchors.margins:-4;radius:12;color:Qt.alpha(win.link,.18);visible:slide.visualFocus||slide.hovered}
            }
        }
        Flow{
            id:choices;width:parent.width;spacing:6
            Repeater{
                model:panel.choices
                Tool{
                    id:choice;objectName:panel.option==="spacing"&&index===2?"wideSpacing":panel.option+index
                    readonly property bool active:Math.abs(panel.current-modelData[0])<.0001
                    width:Math.floor((choices.width+6)/(choices.width<300?2:4))-6;height:30
                    text:modelData[1];size:12;inset:2;tint:active?win.link:win.graphite
                    Accessible.checked:active
                    background:Rectangle{
                        radius:6;color:choice.active?Qt.alpha(win.link,.11):choice.hovered?win.hover:win.surface
                        border.color:choice.active||choice.visualFocus?win.link:win.line
                    }
                    onClicked:panel.chosen(modelData[0])
                }
            }
        }
        Rectangle{
            visible:panel.sample;width:parent.width;height:preview.implicitHeight+22
            color:win.surface;radius:6;border.color:win.line
            Text{id:preview;width:parent.width-24;anchors.centerIn:parent
                text:"研究笔记 · 有序整理与自由联想    a² + b² = c² · Σxᵢ · √n"
                font.pixelSize:prefs.fontSize;color:win.writerInk;wrapMode:Text.Wrap}
        }
    }
}
