import QtQuick
import QtQuick.Controls
Column {
    id: content
    property string body: ""
    property bool pageText:false
    property var hostPart:null
    property int lineNumber:-1
    property bool linkUnderMouse:false
    // The link may replace its whole page before this pointer event has finished.
    function releaseLink(){linkUnderMouse=false}
    function attachment(t){
        if(!hostPart?.formulas?.length||hostPart.reference||!t.type)return null
        return hostPart.formulas.find(a=>(lineNumber<0||a.row===lineNumber)&&
            (t.type===1?a.displayMode==="latex"&&a.candidateLatex?.trim()===t.value.trim():a.displayMode==="image"&&a.cropAsset===t.value.replace(/^\.\.\//,"")))||null
    }
    readonly property int scaled:Math.round(px*win.fontScale)
    property int px: 15
    property bool excerpt: false
    property bool reading: false
    property bool strong: false
    property bool allowPeek: true
    property color ink: win.ink
    property string emphasis: ""
    spacing: reading ? 14 : 9
    function escapeText(s){
        return s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;")
    }
    function renderLineLinkInner(label){
        let s=String(label||"").replace(/^[-*]\s+/,"")
        let tokens=s.split(/(\$\$[\s\S]*?\$\$|\$[^$\n]+\$)/g)
        return tokens.map((t,i)=>{
            if(i%2===0)return escapeText(t)
            const latex=t.startsWith("$$")?t.slice(2,-2):t.slice(1,-1)
            const size=graphicMetrics.measure(latex)
            const ratio=Math.min(scaled/38,Math.max(px*2,width-5)/Math.max(1,size.width))
            const w=Math.max(1,Math.round(size.width*ratio)),h=Math.max(1,Math.round(size.height*ratio))
            return "<img src='"+win.math(latex,true,content.ink).replace(/'/g,"%27")+"' width='"+w+"' height='"+h+"' align='middle'/>"
        }).join("")
    }
    function html(s) {
        let tokens=s.split(/(\x60[^\x60\n]*\x60|\$[^$\n]+\$|\[\[[^\]\n]+\]\])/g)
        return tokens.map((t,i)=>{
            if(i%2===0){
                let v=escapeText(t)
                if(emphasis&&!/[<>&]/.test(emphasis))v=v.replace(emphasis,"<u>"+emphasis+"</u>")
                return v.replace(/\*\*(.+?)\*\*|__(.+?)__/g,"<b>$1$2</b>").replace(/\*([^*\n]+)\*/g,"<i>$1</i>").replace(/\n/g,"<br/>")
            }
            if(t.startsWith("\x60"))return "<code>"+escapeText(t.slice(1,-1))+"</code>"
            if(t.startsWith("[[")){
                let key=t.slice(2,-2).split("|")
                let href="folio:"+encodeURIComponent(key[0]).replace(/'/g,"%27")
                if(/#L\d+$/i.test(key[0])){
                    let inner=renderLineLinkInner(key.slice(1).join("|"))
                    return "<a href='"+href+"' style='text-decoration:underline;color:"+content.ink+";'><font color='"+content.ink+"'><u>"+inner+"</u></font></a>"
                }
                return "<a href='"+href+"'>"+escapeText(key.pop())+"</a>"
            }
            const latex=t.slice(1,-1),size=graphicMetrics.measure(latex)
            const ratio=Math.min(scaled/38,Math.max(px*2,width-5)/Math.max(1,size.width))
            const w=Math.max(1,Math.round(size.width*ratio)),h=Math.max(1,Math.round(size.height*ratio))
            return "<img src='"+win.math(latex,true,ink).replace(/'/g,"%27")+"' width='"+w+"' height='"+h+"' align='middle'/>"
        }).join("")
    }
    function pieces(s) {
        // 先保护 [[...]] 双链（可能内嵌 $$...$$），仅在其外侧按公式 / 插图切分；
        // 相邻纯文本（含双链）合并为同一段，保持段落与空白不被破坏。
        const linkRe=/(\[\[[^\]\n]+\]\])/g
        const blockRe=/(\$\$[\s\S]*?\$\$|!\[[^\]]*\]\((?:\.\.\/)?assets\/[^)]+\))/
        let out=[],text=""
        const flush=()=>{
            let v=text.trim()
            if(v){
                let custom=prefs.extension?author.run("pluginRender",[v]):null
                out.push({type:0,value:custom?.text||v,quote:!!custom?.quote})
            }
            text=""
        }
        const scan=seg=>{
            for(let t of seg.split(blockRe)){
                if(!t)continue
                if(t.startsWith("$$")){flush();out.push({type:1,value:t.slice(2,-2)})}
                else if(t.startsWith("![")){flush();out.push({type:2,value:t.split("](").pop().slice(0,-1)})}
                else text+=t
            }
        }
        let last=0,m
        while((m=linkRe.exec(s))){
            scan(s.slice(last,m.index))
            text+=m[0]
            last=m.index+m[0].length
        }
        scan(s.slice(last))
        flush()
        return out
    }
    Repeater {
        model: content.pieces(content.body)
        Item {
            width: content.width
            height: modelData.type===0?paragraph.implicitHeight:viewport.height
            readonly property string heading:modelData.type===0?(modelData.value.match(/^#{1,3}(?=\s)/)?.[0]||""):""
            Text {
                id: paragraph
                visible: modelData.type===0
                Accessible.role: Accessible.StaticText
                Accessible.name: visible?modelData.value:""
                width: parent.width
                text: visible ? content.html(parent.heading?modelData.value.slice(parent.heading.length+1):modelData.value) : ""
                font.family: content.excerpt||parent.heading?"Cambria":win.font.family
                font.pixelSize: parent.heading?[0,21,18,16][parent.heading.length]:content.scaled
                font.weight: content.strong||parent.heading?Font.DemiBold:Font.Normal
                color: modelData.quote?win.link:content.ink
                linkColor: win.link
                lineHeight: Math.round(content.scaled*(content.pageText?1.78:content.reading?(width<490?1.82:1.9):content.excerpt?1.38:1.57))
                lineHeightMode: Text.FixedHeight
                textFormat: Text.StyledText
                wrapMode: Text.Wrap
                onLinkActivated: link=>{
                    content.linkUnderMouse=true
                    Qt.callLater(content.releaseLink)
                    win.openLink(link)
                }
                HoverHandler {
                    id:pointer
                    enabled:paragraph.text.includes("href=")
                    onHoveredChanged:if(!hovered)win.clearPreview(paragraph)
                    onPointChanged:if(hovered){
                        const p=point.position
                        const token=paragraph.linkAt(p.x,p.y)
                        if(token)win.previewLink(token,paragraph,p)
                        else win.clearPreview(paragraph)
                    }
                }
                onLinkHovered: link=>{content.linkUnderMouse=!!link;win.previewLink(link,paragraph,pointer.point.position)}
                onVisibleChanged:if(!visible&&win.ready)win.clearPreview(paragraph)
                onTextChanged:if(win.ready)win.clearPreview(paragraph)
            }
            Flickable{
                id:viewport
                readonly property bool equation:modelData.type===1
                readonly property bool scrollable:equation&&(content.pageText||content.reading)
                readonly property bool overflow:picture.width>width+.5
                readonly property var entry:content.attachment(modelData)
                objectName:equation?"equation-"+content.lineNumber:"illustration-"+content.lineNumber
                visible:modelData.type!==0
                width:parent.width
                height:picture.height+(overflow?13:0)+(content.pageText&&equation?14:0)
                contentWidth:Math.max(width,picture.width);contentHeight:height
                clip:true;interactive:overflow;flickableDirection:Flickable.HorizontalFlick;boundsBehavior:Flickable.StopAtBounds
                Rectangle {anchors.fill:picture;visible:modelData.type===2;color:"white"}
                Image{
                    id:picture
                    Accessible.role:Accessible.Graphic
                    Accessible.name:viewport.equation?"公式 "+modelData.value:"插图 "+modelData.value
                    x:content.pageText?0:Math.max(0,(viewport.width-width)/2)
                    y:content.pageText&&viewport.equation?4:0
                    source:viewport.equation?win.math(modelData.value,false,content.ink):modelData.type===2?store.asset(modelData.value):""
                    width:!viewport.equation?viewport.width:viewport.scrollable?implicitWidth*(content.pageText?.68:.56)*win.fontScale:Math.min(viewport.width,implicitWidth*content.px/32)
                    height:implicitWidth?width*implicitHeight/implicitWidth:0
                    mipmap:true;fillMode:Image.PreserveAspectFit
                    TapHandler{
                        acceptedButtons:Qt.LeftButton
                        enabled:content.allowPeek&&!!viewport.entry
                        onSingleTapped:comparison.present(picture,content.hostPart,viewport.entry)
                        onDoubleTapped:{
                            comparison.close()
                            if(content.hostPart&&!content.pageText&&!content.reading)win.edit(content.hostPart)
                        }
                    }
                    Component.onDestruction:if(win.ready&&comparison&&comparison.owner===picture)comparison.close()
                }
                WheelHandler{
                    target:null
                    enabled:viewport.overflow
                    acceptedModifiers:Qt.ShiftModifier
                    onWheel:event=>{
                        const dx=event.pixelDelta.x||event.pixelDelta.y||event.angleDelta.x/2||event.angleDelta.y/2
                        viewport.cancelFlick()
                        viewport.contentX=Math.min(viewport.contentWidth-viewport.width,Math.max(0,viewport.contentX-dx))
                        event.accepted=true
                    }
                }
                ScrollBar.horizontal:ScrollBar{
                    objectName:"mathScroll-"+content.lineNumber
                    height:11;policy:viewport.overflow?ScrollBar.AlwaysOn:ScrollBar.AlwaysOff
                }
            }
        }
    }
}
