import QtQuick
import QtQuick.Controls

Popup {
    id:peek
    objectName:"formulaCompare"
    parent:win.contentItem;focus:false;modal:false;padding:1
    property Item owner
    property var part
    property var entry
    property bool inside:false
    readonly property bool latex:entry?.displayMode==="latex"
    width:Math.min(win.width-20,300)
    height:box.height+2
    background:Rectangle{
        color:win.surface;radius:12;border.color:win.dark?"#424242":win.line
        Shade{blur:40;rise:12;strength:.22}
    }
    closePolicy:Popup.CloseOnEscape|Popup.CloseOnPressOutside
    function present(item,p,a){
        if(!item||!a||formulaReview.visible||editor.deriving||editor.visible&&editor.pid!==p.id)return
        delay.stop()
        owner=item;part=p;entry=a;inside=true
        reposition();open()
    }
    function reposition(){
        if(!owner)return
        let start=owner.mapToItem(parent,0,0),end=owner.mapToItem(parent,0,owner.height)
        if(end.y<0||start.y>win.height){close();return}
        x=Math.max(10,Math.min(win.width-width-10,start.x))
        y=end.y+height+18<=win.height?end.y+8:Math.max(10,start.y-height-8)
    }
    onHeightChanged:if(visible)reposition()
    Connections{
        target:win
        function onWidthChanged(){if(peek.visible)peek.reposition()}
        function onHeightChanged(){if(peek.visible)peek.reposition()}
    }
    function leave(item){if(owner===item){inside=false;delay.restart()}}
    function act(which){
        const id=part.id,aid=entry.id
        close()
        if(editor.visible&&!editor.flushPage()){win.notify("请先核对并保存草稿");return}
        const p=win.dataSet.items.find(v=>v.id===id)
        const a=p?.formulas?.find(v=>v.id===aid)
        if(!a){win.notify("公式所在行已发生变化");return}
        if(which==="source"){
            if(typeof store.openFormulaSource==="function"){
                if(!reader.traceFormula(aid))return
                if(editor.pageOpen&&!win.detached&&!editor.finish()){reader.returnFromTrace();return}
                win.manuscript=false;win.advanced=false;win.mode=0
                if(win.detached){
                    if(pdfWindow.visibility===Window.Minimized)pdfWindow.showNormal()
                    pdfWindow.raise();pdfWindow.requestActivate()
                }else main.boardOnly=false
                reader.jump(win.dataSet.pdf.page,win.dataSet.pdf.rect)
            }else if(editor.pageOpen)editor.followSource(p);else win.source(p)
        }else if(which==="revert")win.changeFormula(id,aid,"")
        else formulaReview.review(p,aid)
    }
    onClosed:{owner=null;inside=false;delay.stop()}
    Timer{id:delay;interval:160;onTriggered:if(!zone.hovered&&!peek.inside)peek.close()}
    component Small:Tool{
        size:11;inset:7;height:23;tint:hovered?win.accent:win.writerInk
        background:Rectangle{radius:6;color:parent.hovered?win.hover:"transparent";border.color:parent.hovered?win.accent:win.writerLine}
    }
    contentItem:Item{
        HoverHandler{id:zone;onHoveredChanged:if(hovered)delay.stop();else delay.restart()}
        Column{
            id:box;width:parent.width
            Text{height:32;leftPadding:11;verticalAlignment:Text.AlignVCenter;text:peek.latex?"公式对照":"原图与识别";font.pixelSize:12;font.bold:true;color:win.writerInk}
            Rectangle{
                color:"white";width:parent.width;height:Math.min(196,Math.max(40,original.implicitWidth?original.implicitHeight*(width-16)/original.implicitWidth+4:40))
                Image{id:original;source:peek.entry?store.asset(peek.entry.cropAsset):"";anchors.fill:parent;anchors.leftMargin:8;anchors.rightMargin:8;fillMode:Image.PreserveAspectFit;mipmap:true}
                Rectangle{anchors.fill:parent;color:"#20000000";visible:win.dark}
            }
            Row{
                spacing:4;leftPadding:7;topPadding:7;bottomPadding:7
                Small{objectName:"revertHere";visible:peek.latex;text:"切回原图";symbol:"undo";onClicked:peek.act("revert")}
                Small{objectName:"editHere";text:"编辑 LaTeX";symbol:"open";onClicked:peek.act("edit")}
                Small{objectName:"sourceHere";visible:peek.part?.source?.type==="pdf"||!!peek.entry?.source?.page;text:"回溯 PDF";symbol:"book";onClicked:peek.act("source")}
            }
        }
    }
}
