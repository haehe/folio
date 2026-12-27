import QtQuick
import QtQuick.Controls
Popup {
    id:panel;parent:win.contentItem;anchors.centerIn:parent;focus:true;modal:true
    padding:20;width:Math.min(354,win.width-24);background:Paper{lift:true}
    property string kind:""
    property string tag:""
    property string frame:""
    readonly property bool active:!!(kind||tag||frame)
    readonly property var names:{
        let names=[]
        for(let p of win.dataSet.items){
            const all=(p.concepts||[]).concat(win.sheetTagsOf(p))
            for(let name of all){
                let path=""
                for(let n of String(name||"").split("/")){
                    path=path?path+"/"+n:n
                    if(path&&!names.includes(path))names.push(path)
                }
            }
        }
        return [""].concat(names)
    }
    readonly property var kinds:testing?["","text","excerpt","formula","image"]:["","text","concept","compare"]
    readonly property var zones:[{id:"",title:"全部分类区"}].concat(win.dataSet.frames)
    readonly property var displayModes:["full","titles","checked","ai"]
    function clear(){kind="";tag="";frame=""}
    function show(){
        types.currentIndex=kinds.indexOf(kind);tags.currentIndex=Math.max(0,names.indexOf(tag))
        frames.currentIndex=Math.max(0,zones.findIndex(f=>f.id===frame))
        titles.checked=win.titlesOnly
        displayMode.currentIndex=Math.max(0,displayModes.indexOf(win.cardDisplayMode))
        open()
    }
    onZonesChanged:if(frame&&!zones.some(f=>f.id===frame))frame=""
    onNamesChanged:if(tag&&!names.includes(tag))tag=""
    contentItem:Column {
        spacing:12
        Text{text:"筛选碎片";font.pixelSize:18;font.bold:true;color:win.ink}
        Picker{id:types;objectName:"kindFilter";Accessible.name:"碎片类型";width:parent.width;model:testing?["全部类型","思考笔记","阅读摘录","公式推导","图像资料"]:["全部类型","思考笔记","概念学习","对比总结"]}
        Picker{id:tags;objectName:"tagFilter";Accessible.name:"概念";width:parent.width;model:panel.names.map(n=>n||"全部概念")}
        Picker{id:frames;objectName:"frameFilter";Accessible.name:"分类区";width:parent.width;model:panel.zones;textRole:"title"}
        Picker{id:displayMode;objectName:"displayMode";Accessible.name:"显示模式";width:parent.width;model:["显示全文","仅显示标题","仅显示勾选内容","AI 推荐要点"]
            onActivated:index=>titles.checked=(panel.displayModes[index]==="titles")}
        Tick{id:titles;objectName:"titlesToggle";text:"复习时仅显示标题";palette.text:win.ink
            onCheckedChanged:if(titles.checked)displayMode.currentIndex=1}
        Row{spacing:10
            Tool{objectName:"clearFilters";text:"全部重置";onClicked:{panel.clear();win.titlesOnly=false;win.cardDisplayMode="full";panel.close()}}
            Tool{text:"取消";onClicked:panel.close()}
            Tool{objectName:"applyFilters";text:"完成筛选";fill:win.hover;tint:win.accent
                onClicked:{
                    panel.kind=panel.kinds[types.currentIndex]||""
                    panel.tag=panel.names[tags.currentIndex]||""
                    panel.frame=panel.zones[frames.currentIndex]?.id||""
                    win.cardDisplayMode=panel.displayModes[displayMode.currentIndex]||"full";panel.close()
                }
            }
        }
    }
}
