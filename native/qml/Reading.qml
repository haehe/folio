import QtQuick
import QtQuick.Controls
Rectangle {
    id:leaf;clip:true;color:win.dark?"#101010":"white"
    property bool notes:true
    TextMetrics{id:headingMetrics;font:heading.font;text:win.dataSet.title}
    property bool quiet:false
    property bool wide:width>935&&notes&&!quiet
    property var entries:{
        if(!visible)return []
        const byId=new Map(win.filtered.map(p=>[p.id,p]))
        return win.plan(win.filtered).map(b=>Object.assign({},byId.get(b.id),b))
    }
    Shortcut{sequence:"Escape";enabled:leaf.visible&&leaf.quiet&&win.free;onActivated:leaf.quiet=false}
    property string doc:win.dataSet.id
    property var expanded:[]
    onDocChanged:{scroll.contentY=0;expanded=[];quiet=false}
    onVisibleChanged:{if(visible)scroll.contentY=0;else quiet=false}
    Flickable {
        id:scroll;anchors.fill:parent;clip:true;contentHeight:column.height+140
        ScrollBar.vertical:ScrollBar{}
        Column {
            id:column;width:Math.min(leaf.wide?960:670,parent.width-(leaf.width<560?46:100));x:(parent.width-width)/2;y:leaf.wide?64:30;spacing:28
            Column {
                width:parent.width;spacing:14
                Row{
                    width:parent.width;spacing:4
                    Text {id:heading;width:Math.min(Math.ceil(headingMetrics.advanceWidth)+2,parent.width-78);text:win.dataSet.title;font.family:"SimSun";font.bold:true;font.pixelSize:Math.round((leaf.width<=550?29:37)*win.fontScale);lineHeight:1.13;color:win.ink;wrapMode:Text.Wrap;textFormat:Text.PlainText}
                    Tool{anchors.verticalCenter:parent.verticalCenter;symbol:"star";hint:side.favorite(win.dataSet.id)?"取消星标":"添加星标";tint:side.favorite(win.dataSet.id)?win.accent:win.muted;onClicked:side.toggleStar(win.dataSet.id)}
                    Tool{anchors.verticalCenter:parent.verticalCenter;objectName:"pageInfo";symbol:"pencil";hint:"编辑文档信息";tint:win.muted;onClicked:editor.begin(null,"rename",null,win.dataSet.title)}
                }
                Row {
                    width:parent.width;spacing:8
                    Tool{symbol:"pdf";height:24;hint:"查看 PDF 原文";tint:"#c15141";visible:!!win.dataSet.pdf?.path;onClicked:if(!reader.visible||win.detached)win.goToPaper();else reader.forceActiveFocus()}
                    Text {width:parent.width-(leaf.wide?255:44);text:win.dataSet.description||win.dataSet.pdf?.label||"";elide:Text.ElideRight;color:win.muted;textFormat:Text.PlainText}
                    Text {visible:leaf.wide;text:leaf.entries.length+" 个碎片  ·  "+win.dataSet.links.length+" 条关联";color:win.muted}
                }
                Tool{objectName:"readFilter";visible:filters.active;text:"清除筛选  ×";tint:win.link;onClicked:filters.clear()}
                Rectangle{width:parent.width;height:1;color:win.line}
            }
            Repeater {
                model:leaf.visible?leaf.entries:[]
                Item {
                    id:section
                    HoverHandler{id:overSection}
                    property var part:modelData
                    property bool folded:!!part.reference&&!leaf.expanded.includes(part.id)
                    property var annotations:section.folded||!leaf.notes||leaf.quiet?[]:(author.run("partitions",[part.sid,win.dataSet.links])||[]).map(e=>{
                        const peer=win.dataSet.items.find(p=>p.sid===e.peer)
                        return peer?{id:peer.id,body:e.a===part.sid?e.label||"":"",title:(e.relation==="关联"?"":e.relation+"   ")+peer.title}:null
                    }).filter(Boolean)
                    width:column.width;height:annotations.length?Math.max(mainText.height,note.y+note.height):mainText.height
                    Column {
                        id:mainText;width:leaf.wide?Math.min(section.width-note.width-52,670):parent.width;spacing:12
                        Text{
                            visible:!!section.part.extra&&!leaf.entries[index-1]?.extra
                            text:"补充碎片";font.pixelSize:22;font.bold:true;color:win.ink
                        }
                        Text{
                            visible:!!section.part.frameTitle&&section.part.frameTitle!==leaf.entries[index-1]?.frameTitle
                            text:section.part.frameTitle||"";color:win.link;textFormat:Text.PlainText
                        }
                        Row{
                            width:parent.width;spacing:5
                            Tool{visible:!!section.part.reference;objectName:"expand-"+section.part.id;symbol:section.folded?"right":"down";hint:section.folded?"展开引用":"折叠引用"
                                onClicked:leaf.expanded=section.folded?leaf.expanded.concat([section.part.id]):leaf.expanded.filter(id=>id!==section.part.id)}
                            Content{objectName:"heading-"+section.part.id;width:parent.width-(section.part.reference?74:37)-(originPage.visible?37:0);body:section.part.placementTitle;strong:true;plain:true;px:leaf.width<=550?18:21}
                            Tool{id:originPage;objectName:"noteSource-"+section.part.id;visible:leaf.wide&&!!section.part.source?.page&&section.part.source?.path===win.dataSet.pdf?.path
                                opacity:overSection.hovered||visualFocus?1:0;symbol:"pdf";tint:win.link
                                hint:"回到第 "+(section.part.source?.page||"")+" 页"
                                onClicked:{win.manuscript=false;win.advanced=false;reader.jump(section.part.source.page,section.part.source.rect)}}
                            Tool{objectName:"readDetails-"+section.part.id;opacity:overSection.hovered||visualFocus||!leaf.wide?1:0;symbol:"glass";tint:win.muted;hint:"查看"+section.part.title;onClicked:win.inspect(section.part)}
                        }
                        Content {objectName:"passage-"+section.part.id;visible:!section.folded&&!!body;width:parent.width;body:section.folded?"":section.part.body;hostPart:section.part;reading:true;px:leaf.width<=550?15:16;ink:win.dark?"#d8d8d8":"#303632"}
                        Repeater{
                            model:section.folded?[]:section.part.rows||[]
                            RowTrace{objectName:"rowTrace-"+section.part.id+"-"+index;width:mainText.width;refData:modelData}
                        }
                        Content{visible:!section.folded&&!!section.part.context;width:parent.width;body:section.part.context||"";ink:win.muted;reading:true}
                        Tool{
                            visible:win.mode!==2&&!!section.part.reference
                            text:"引用自《"+(section.part.originTitle||"")+"》";symbol:"cite";aligned:true
                            tint:win.link;width:parent.width;onClicked:side.go(section.part.owner,section.part.ownerId)
                        }
                        Tool{
                            visible:!leaf.wide&&win.mode!==2&&!!section.part.source?.page&&section.part.source?.path===win.dataSet.pdf?.path
                            text:"回到第 "+(section.part.source?.page||"")+" 页";symbol:"pdf";tint:win.link
                            onClicked:{win.manuscript=false;win.advanced=false;reader.jump(section.part.source.page,section.part.source.rect)}
                        }
                        TapHandler{onDoubleTapped:win.edit(section.part)}
                    }
                    Column {
                        id:note;y:leaf.wide?45:mainText.height+12;width:leaf.wide?Math.max(176,Math.min(section.width-722,218)):section.width;x:section.width-width
                        opacity:leaf.visible?1:0
                        Behavior on opacity {enabled:!win.reduced;NumberAnimation{duration:140}}
                        Repeater {
                            model:section.annotations
                            Item {
                                id:marginNote;width:note.width;height:aside.height+14
                                property bool shown:win.reduced
                                Component.onCompleted:shown=true
                                opacity:shown?1:0
                                transform:Translate{y:marginNote.shown?0:-2;Behavior on y{enabled:!win.reduced;NumberAnimation{duration:140;easing.type:Easing.OutCubic}}}
                                Behavior on opacity{enabled:!win.reduced;NumberAnimation{duration:140}}
                                Rectangle{width:1;height:aside.height;color:win.link;opacity:.48}
                                Column {
                                    id:aside;x:16;spacing:7;width:parent.width-x
                                    Text{visible:!!modelData.body;width:parent.width;text:modelData.body;color:win.muted;font.pixelSize:Math.round(13.5*win.fontScale);lineHeight:1.48;maximumLineCount:4;elide:Text.ElideRight;wrapMode:Text.Wrap;textFormat:Text.PlainText}
                                    AbstractButton{
                                        id:openNote;objectName:"note-"+section.part.id+"-"+modelData.id
                                        width:parent.width;implicitHeight:Math.max(24,noteLabel.implicitHeight+4)
                                        text:modelData.title;hoverEnabled:true
                                        contentItem:Item{
                                            Glyph{symbol:"cite";y:4;width:15;tint:win.link}
                                            Text{id:noteLabel;x:21;y:2;width:parent.width-21;text:openNote.text;textFormat:Text.PlainText
                                                color:win.link;font.pixelSize:Math.round(13*win.fontScale);lineHeight:1.4;wrapMode:Text.Wrap
                                                font.underline:openNote.hovered||openNote.visualFocus}
                                        }
                                        onClicked:win.inspect(win.dataSet.items.find(p=>p.id===modelData.id))
                                    }
                                }
                            }
                        }
                    }
                }
            }
            Tool{
                objectName:"emptyCreate";visible:win.mode===1&&!leaf.entries.length&&!filters.active
                symbol:"plus";text:win.dataSet.concept?"新增义项":"新建第一个碎片";tint:win.link;onClicked:win.edit(null)
            }
        }
    }
}
