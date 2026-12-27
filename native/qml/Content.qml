import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
Column {
    id: content
    property string body: ""
    property bool pageText:false
    property var hostPart:null
    property int lineNumber:-1
    property bool linkUnderMouse:false
    property var autoLinks:[]
    property int rowIndex:-1
    property string dismissingAutoLink:""
    Timer{
        id:dismissRedTimer;interval:220;repeat:false;property string phrase:""
        onTriggered:{
            const ph=phrase
            phrase=""
            content.dismissingAutoLink=""
            if(ph)content.dismissAutoLink(ph)
        }
    }
    signal acceptAutoLink(string phrase, string targetTitle)
    signal dismissAutoLink(string phrase)
    signal openAnnotator(string asset)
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
    // 标题等纯名称渲染：不解析 [[引用]]、公式、强调或 Markdown 标题记号，整段保持统一字体格式。
    property bool plain: false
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
        if(content.plain)return escapeText(String(s||"")).replace(/\n/g,"<br/>")
        const keepIndent=(v,atStart)=>{
            const expand=seg=>seg.replace(/ /g,"&nbsp;").replace(/\t/g,"&nbsp;&nbsp;")
            if(atStart)v=v.replace(/^[ \t]+/,expand)
            return v.replace(/\n[ \t]+/g,m=>"\n"+expand(m.slice(1)))
        }
        const applyAutoLinks=rawHtml=>{
            if(!content.autoLinks||!content.autoLinks.length)return rawHtml
            try{
                const escRe=x=>x.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")
                let res=rawHtml
                for(const item of content.autoLinks){
                    const phrase=String(item?.phrase||"").trim()
                    const target=String(item?.targetTitle||"").trim()
                    if(!phrase||!target)continue
                    const isRed=phrase.toLowerCase()===content.dismissingAutoLink
                    const isAi=(String(item?.source||"")==="ai")
                    const reason=String(item?.reason||"")
                    const hlBg=isRed?"#dc2626":(isAi?(win.dark?"#312e81":"#e0e7ff"):(win.dark?"#6b3e16":"#ffedd5"))
                    const hlFg=isRed?"#ffffff":(isAi?(win.dark?"#c7d2fe":"#3730a3"):(win.dark?"#fed7aa":"#9a3412"))
                    const ep=escapeText(phrase)
                    const isAscii=/^[A-Za-z0-9 _-]+$/.test(phrase)
                    const href="autolink:"+encodeURIComponent(phrase).replace(/'/g,"%27")+"|"+encodeURIComponent(target).replace(/'/g,"%27")+"|"+encodeURIComponent(isAi?"ai":"local").replace(/'/g,"%27")+"|"+encodeURIComponent(reason).replace(/'/g,"%27")
                    const re=isAscii
                        ?new RegExp("(^|[^A-Za-z0-9_])("+escRe(ep)+")(?![A-Za-z0-9_])","gi")
                        :new RegExp("("+escRe(ep)+")","gi")
                    const rep=isAscii
                        ?("$1<a href='"+href+"' style='text-decoration:none;background-color:"+hlBg+";color:"+hlFg+";'>$2</a>")
                        :("<a href='"+href+"' style='text-decoration:none;background-color:"+hlBg+";color:"+hlFg+";'>$1</a>")
                    res=res.split(/(<[^>]+>)/g).map((seg,idx)=>{
                        if(idx%2===1)return seg
                        return seg.replace(re,rep)
                    }).join("")
                }
                return res
            }catch(e){return rawHtml}
        }
        let tokens=s.split(/(\x60[^\x60\n]*\x60|\$[^$\n]+\$|\[\[[^\]\n]+\]\]|\?\?[^?\n]+?\?\?)/g)
        let rendered=[]
        let proseWithPh=""
        for(let i=0;i<tokens.length;i++){
            const t=tokens[i]
            if(i%2===0){
                proseWithPh+=t
                continue
            }
            let h=""
            if(t.startsWith("??")&&t.endsWith("??")&&t.length>4){
                const bg=win.dark?"#854d0e":"#fef08a",fg=win.dark?"#fef08a":"#1c1917"
                h="<span style='background-color:"+bg+";color:"+fg+";'>"+escapeText(t.slice(2,-2))+"</span>"
            }else if(t.startsWith("\x60")){
                h="<code>"+escapeText(t.slice(1,-1))+"</code>"
            }else if(t.startsWith("[[")){
                let key=t.slice(2,-2).split("|")
                if(key[0].startsWith("pdfcite:")){
                    const hlId=key[0].slice(8)
                    const label=key.slice(1).join("|")||hlId
                    const citeColor=win.dark?"#fbbf24":"#d97706"
                    h="<a href='pdfcite:"+hlId+"' style='text-decoration:none;color:"+citeColor+";'><font color='"+citeColor+"'>"+escapeText(label)+"</font></a>"
                }else{
                    let href="folio:"+encodeURIComponent(key[0]).replace(/'/g,"%27")
                    if(/#L\d+$/i.test(key[0])){
                        let inner=renderLineLinkInner(key.slice(1).join("|"))
                        const lineColor=win.dark?"#7aa2f7":"#3b82f6"
                        h="<a href='"+href+"' style='text-decoration:underline;color:"+lineColor+";'><font color='"+lineColor+"'><u>"+inner+"</u></font></a>"
                    }else{
                        h="<a href='"+href+"'>"+escapeText(key.pop())+"</a>"
                    }
                }
            }else{
                const latex=t.slice(1,-1),size=graphicMetrics.measure(latex)
                const ratio=Math.min(scaled/38,Math.max(px*2,width-5)/Math.max(1,size.width))
                const w=Math.max(1,Math.round(size.width*ratio)),hPx=Math.max(1,Math.round(size.height*ratio))
                h="<img src='"+win.math(latex,true,ink).replace(/'/g,"%27")+"' width='"+w+"' height='"+hPx+"' align='middle'/>"
            }
            const idx=rendered.length
            rendered.push(h)
            proseWithPh+="\uE000"+idx+"\uE001"
        }
        let v=keepIndent(escapeText(proseWithPh),true)
        // GFM 表格单元格里的 <br> 换行标记按换行渲染（其余 HTML 标签仍按纯文本转义显示）。
        v=v.replace(/&lt;br\s*\/?&gt;/gi,"<br/>")
        if(emphasis&&!/[<>&]/.test(emphasis))v=v.replace(emphasis,"<u>"+emphasis+"</u>")
        v=v.replace(/\*\*([^\n]+?)\*\*|__([^\n]+?)__/g,"<b>$1$2</b>").replace(/\*([^*\n]+)\*/g,"<i>$1</i>").replace(/\n/g,"<br/>")
        v=applyAutoLinks(v)
        v=v.replace(/\uE000(\d+)\uE001/g,(_,idx)=>rendered[Number(idx)]||"")
        return v
    }
    // 段落内行内公式图片的最大显示高度（像素）。固定行距的段落按它加高，避免分式等较高的公式压住上下行。
    function inlineImageHeight(s){
        let maxH=0
        if(content.plain)return 0
        const measureLatex=latex=>{
            const size=graphicMetrics.measure(latex)
            if(!size.width||!size.height)return
            const ratio=Math.min(scaled/38,Math.max(px*2,width-5)/Math.max(1,size.width))
            maxH=Math.max(maxH,Math.round(size.height*ratio))
        }
        const tokens=String(s||"").split(/(\x60[^\x60\n]*\x60|\$[^$\n]+\$|\[\[[^\]\n]+\]\])/g)
        for(let i=1;i<tokens.length;i+=2){
            const t=tokens[i]
            if(t.startsWith("$"))measureLatex(t.slice(1,-1))
            else if(t.startsWith("[[")){
                const key=t.slice(2,-2).split("|")
                if(!/#L\d+$/i.test(key[0]))continue
                // QML 的 JS 引擎不支持 String.prototype.matchAll，用 exec 循环逐条测量行内公式。
                const inner=key.slice(1).join("|"),re=/\$\$([\s\S]*?)\$\$|\$([^$\n]+)\$/g
                let m
                while((m=re.exec(inner)))measureLatex(m[1]??m[2])
            }
        }
        return maxH
    }
    // 从第 i 行开始的 GFM 表格（表头 + | --- | 分隔行 + 数据行）所占行数；不是表格返回 0。
    function tableSpan(lines,i){
        if(i+1>=lines.length)return 0
        if(!/^\s*\|.*\|\s*$/.test(lines[i]))return 0
        if(!/^\s*\|\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|\s*$/.test(lines[i+1]))return 0
        let j=i+2
        while(j<lines.length&&/^\s*\|.*\|\s*$/.test(lines[j]))j++
        return j-i
    }
    // 解析表格为单元格（按行展开为一维列表，行优先），供 GridLayout 渲染。对齐取自分隔行（:--- / :---: / ---:）。
    function tableData(source){
        const lines=String(source||"").split("\n")
        const split=line=>{
            let t=line.trim()
            if(t.charAt(0)==="|")t=t.slice(1)
            if(t.charAt(t.length-1)==="|")t=t.slice(0,-1)
            return t.split("|").map(c=>c.trim())
        }
        const align=cell=>{
            const s=cell.trim()
            if(s.length>1&&s.charAt(0)===":"&&s.charAt(s.length-1)===":")return Text.AlignHCenter
            if(s.charAt(s.length-1)===":")return Text.AlignRight
            return Text.AlignLeft
        }
        const header=lines.length?split(lines[0]):[]
        const aligns=lines.length>1?split(lines[1]).map(align):[]
        const body=lines.slice(2).map(split)
        const cols=Math.max(1,header.length,...body.map(r=>r.length))
        const pad=row=>{const out=row.slice();while(out.length<cols)out.push("");return out}
        const rows=[{head:true,values:pad(header)}].concat(body.map(r=>({head:false,values:pad(r)})))
        const cells=[]
        for(const r of rows)for(const value of r.values)cells.push({head:r.head,value:value})
        return {cols:cols,aligns:aligns,cells:cells}
    }
    function pieces(s) {
        if(content.plain)return String(s||"").trim()?[{type:0,value:String(s)}]:[]
        // 先保护 [[...]] 双链（可能内嵌 $$...$$），仅在其外侧按公式 / 插图切分；
        // 相邻纯文本（含双链）合并为同一段，保持段落与空白不被破坏。
        // 围栏块（""" 代码、::: / ：：： 推导）优先整体切分，保护内部不被拆碎。
        const linkRe=/(\[\[[^\]\n]+\]\])/g
        const blockRe=/(\$\$[\s\S]*?\$\$|!\[[^\]]*\]\(\s*<?(?:\.\.\/|\.\/)?assets\/[^)>]+>?\s*\))/
        const fenceRe=/(^|\n)[ \t]*("""+|:::+|：：：+)[^\n]*\n([\s\S]*?)\n[ \t]*\2[ \t]*(?=\n|$)/g
        let out=[],text=""
        const flush=()=>{
            let v=text.replace(/^\n+|\n+$/g,"")
            if(v.trim()){
                let custom=prefs.extension?author.run("pluginRender",[v]):null
                out.push({type:0,value:custom?.text||v,quote:!!custom?.quote})
            }
            text=""
        }
        const scanInline=seg=>{
            for(let t of seg.split(blockRe)){
                if(!t)continue
                if(t.startsWith("$$")){flush();out.push({type:1,value:t.slice(2,-2)})}
                else if(t.startsWith("![")){
                    flush()
                    const m=/^!\[[^\]]*\]\(\s*<?((?:\.\.\/|\.\/)?assets\/[^)>]+)>?\s*\)$/.exec(t)
                    const target=(m?m[1]:t.slice(t.indexOf("](")+2,-1)).trim().replace(/^<|>$/g,"").replace(/^\.\//,"")
                    out.push({type:2,value:target})
                }
                else text+=t
            }
        }
        const scan=seg=>{
            const parts=seg.split(linkRe)
            for(let i=0;i<parts.length;i++){
                if(!parts[i])continue
                if(i%2===1)text+=parts[i]
                else scanInline(parts[i])
            }
        }
        const scanBlock=seg=>{
            let last=0,m
            fenceRe.lastIndex=0
            while((m=fenceRe.exec(seg))){
                scan(seg.slice(last,m.index))
                flush()
                if(m[2][0]==='"')out.push({type:3,value:m[3]})
                else out.push({type:4,value:m[3]})
                last=m.index+m[0].length
            }
            scan(seg.slice(last))
            flush()
        }
        // 表格块按整行切出（type 5），其余行仍交给原有围栏/公式扫描，行为不变。
        const lines=String(s||"").split("\n")
        let buf=[],i=0
        while(i<lines.length){
            const span=tableSpan(lines,i)
            if(span){
                if(buf.length){scanBlock(buf.join("\n"));buf=[]}
                out.push({type:5,value:lines.slice(i,i+span).join("\n")})
                i+=span
                continue
            }
            buf.push(lines[i++])
        }
        if(buf.length)scanBlock(buf.join("\n"))
        return out
    }
    function highlightCodeHtml(raw){
        const src=String(raw||"")
        const cComment=win.dark?"#6a9955":"#2e7d32"
        const cPre=win.dark?"#c586c0":"#7c3aed"
        const cStr=win.dark?"#ce9178":"#b45309"
        const cKw=win.dark?"#569cd6":"#1d4ed8"
        const cNum=win.dark?"#b5cea8":"#0f766e"
        const keepSp=s=>escapeText(s).replace(/ /g,"&nbsp;").replace(/\t/g,"&nbsp;&nbsp;&nbsp;&nbsp;").replace(/\n/g,"<br/>")
        const span=(col,txt)=>"<font color='"+col+"'>"+keepSp(txt)+"</font>"
        const re=/(\/\/[^\n]*|\/\*[\s\S]*?\*\/|^[ \t]*#(?:include|define|ifdef|ifndef|endif|pragma|if|else|elif)\b[^\n]*|(?:^|[ \t])#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b(?:if|else|for|while|do|switch|case|break|continue|return|function|const|let|var|class|struct|enum|typedef|void|int|uint8_t|uint16_t|uint32_t|int32_t|float|double|char|bool|unsigned|signed|static|extern|volatile|public|private|protected|new|delete|try|catch|throw|import|export|from|def|lambda|pass|True|False|None|true|false|null|nullptr|this|self|async|await)\b|\b0x[0-9a-fA-F]+\b|\b\d+(?:\.\d+)?\b)/gm
        let out="",last=0,m
        while((m=re.exec(src))){
            if(m.index>last)out+=keepSp(src.slice(last,m.index))
            const tok=m[0]
            if(tok.startsWith("//")||tok.startsWith("/*"))out+=span(cComment,tok)
            else if(/^[ \t]*#(?:include|define|ifdef|ifndef|endif|pragma|if|else|elif)\b/.test(tok))out+=span(cPre,tok)
            else if(/^[ \t]*#/.test(tok))out+=span(cComment,tok)
            else if(tok[0]==='"'||tok[0]==="'")out+=span(cStr,tok)
            else if(/^\d/.test(tok))out+=span(cNum,tok)
            else out+=span(cKw,tok)
            last=m.index+tok.length
        }
        if(last<src.length)out+=keepSp(src.slice(last))
        return out
    }
    function derivationRows(s){
        return String(s||"").split("\n").map(line=>{
            const indented=/^[ \t]+/.test(line)
            return {kind:indented?"reason":"eq",text:line.replace(/^[ \t]+/,"")}
        })
    }
    Repeater {
        model: content.pieces(content.body)
        Item {
            width: content.width
            height: modelData.type===0?paragraph.implicitHeight:(modelData.type===1||modelData.type===2)?viewport.height:(modelData.type===3?codeView.height:(modelData.type===4?derivView.height:tableBlock.height))
            readonly property string heading:modelData.type===0?(content.plain?"":(modelData.value.match(/^#{1,3}(?=\s)/)?.[0]||"")):""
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
                readonly property bool useRich: modelData.type===0&&(String(modelData.value||"").includes("??")||String(modelData.value||"").includes("pdfcite:")||(content.autoLinks&&content.autoLinks.length>0))
                readonly property real naturalLine: Math.round(content.scaled*(content.pageText?1.78:content.reading?(width<490?1.82:1.9):content.excerpt?1.38:1.57))
                // RichText 模式使用比例行距，避免 Qt6 QTextDocument 对较高分式等行内公式发生上下行重叠。
                lineHeight: useRich
                    ? (content.pageText?1.52:content.reading?1.50:1.42)
                    : Math.max(naturalLine,content.inlineImageHeight(parent.heading?modelData.value.slice(parent.heading.length+1):modelData.value)+Math.round(content.scaled*.4))
                lineHeightMode: useRich ? Text.ProportionalHeight : Text.FixedHeight
                textFormat: useRich ? Text.RichText : Text.StyledText
                wrapMode: Text.Wrap
                property string hoveredAutoLink:""
                property int hoveredPdfCiteId: -1
                onLinkActivated: link=>{
                    if(String(link||"").startsWith("pdfcite:")){
                        content.linkUnderMouse=true
                        win.clearPreview(paragraph)
                        const hlId=Number(String(link).slice(8))
                        if(hlId>0&&typeof reader!=="undefined"&&reader&&reader.spotlightAiHighlight){
                            paragraph.hoveredPdfCiteId=hlId
                            reader.spotlightAiHighlight(hlId,true,false)
                        }
                        return
                    }
                    if(String(link||"").startsWith("autolink:")){
                        paragraph.hoveredAutoLink=""
                        win.hideAutoLinkHint(paragraph)
                        content.linkUnderMouse=true
                        Qt.callLater(content.releaseLink)
                        const parts=String(link).slice(9).split("|")
                        const phrase=decodeURIComponent(parts[0]||"")
                        const target=decodeURIComponent(parts[1]||"")
                        if(phrase&&target)content.acceptAutoLink(phrase,target)
                        return
                    }
                    content.linkUnderMouse=true
                    Qt.callLater(content.releaseLink)
                    win.openLink(link,content.lineNumber)
                }
                MouseArea{
                    anchors.fill:parent
                    acceptedButtons:Qt.RightButton
                    enabled:paragraph.text.includes("autolink:")
                    propagateComposedEvents:true
                    onPressed:m=>{
                        const tok=paragraph.hoveredAutoLink||paragraph.linkAt(m.x,m.y)
                        if(tok&&tok.startsWith("autolink:")){
                            m.accepted=true
                            const phrase=decodeURIComponent(tok.slice(9).split("|")[0]||"")
                            if(phrase){
                                paragraph.hoveredAutoLink=""
                                win.hideAutoLinkHint(paragraph)
                                content.dismissingAutoLink=phrase.toLowerCase()
                                dismissRedTimer.phrase=phrase
                                dismissRedTimer.restart()
                            }
                        }else{
                            m.accepted=false
                        }
                    }
                }
                HoverHandler {
                    id:pointer
                    enabled:paragraph.text.includes("href=")
                    onHoveredChanged:if(!hovered){
                        paragraph.hoveredAutoLink=""
                        if(paragraph.hoveredPdfCiteId>0){
                            paragraph.hoveredPdfCiteId=-1
                            if(typeof reader!=="undefined"&&reader&&reader.clearAiSpotlight)reader.clearAiSpotlight()
                        }
                        win.clearPreview(paragraph);win.hideAutoLinkHint(paragraph)
                    }
                    onPointChanged:if(hovered){
                        const p=point.position
                        const token=paragraph.linkAt(p.x,p.y)||paragraph.hoveredAutoLink
                        if(token&&token.startsWith("autolink:")){
                            if(paragraph.hoveredPdfCiteId>0){
                                paragraph.hoveredPdfCiteId=-1
                                if(typeof reader!=="undefined"&&reader&&reader.clearAiSpotlight)reader.clearAiSpotlight()
                            }
                            paragraph.hoveredAutoLink=token
                            win.clearPreview(paragraph)
                            const parts=token.slice(9).split("|")
                            const target=decodeURIComponent(parts[1]||"")
                            const src=decodeURIComponent(parts[2]||"")
                            const reason=decodeURIComponent(parts.slice(3).join("|")||"")
                            win.showAutoLinkHint(target,paragraph,p,src,reason)
                        }else if(token&&token.startsWith("pdfcite:")){
                            paragraph.hoveredAutoLink=""
                            win.clearPreview(paragraph)
                            win.hideAutoLinkHint(paragraph)
                            const hlId=Number(token.slice(8))
                            if(hlId>0&&hlId!==paragraph.hoveredPdfCiteId&&typeof reader!=="undefined"&&reader&&reader.spotlightAiHighlight){
                                paragraph.hoveredPdfCiteId=hlId
                                reader.spotlightAiHighlight(hlId,true,true)
                            }
                        }else if(token){
                            if(paragraph.hoveredPdfCiteId>0){
                                paragraph.hoveredPdfCiteId=-1
                                if(typeof reader!=="undefined"&&reader&&reader.clearAiSpotlight)reader.clearAiSpotlight()
                            }
                            paragraph.hoveredAutoLink=""
                            win.hideAutoLinkHint(paragraph)
                            win.previewLink(token,paragraph,p)
                        }else{
                            if(paragraph.hoveredPdfCiteId>0){
                                paragraph.hoveredPdfCiteId=-1
                                if(typeof reader!=="undefined"&&reader&&reader.clearAiSpotlight)reader.clearAiSpotlight()
                            }
                            win.clearPreview(paragraph)
                            win.hideAutoLinkHint(paragraph)
                        }
                    }
                }
                onLinkHovered: link=>{
                    if(String(link||"").startsWith("pdfcite:")){
                        content.linkUnderMouse=true
                        win.clearPreview(paragraph)
                        const hlId=Number(String(link).slice(8))
                        if(hlId>0&&hlId!==paragraph.hoveredPdfCiteId&&typeof reader!=="undefined"&&reader&&reader.spotlightAiHighlight){
                            paragraph.hoveredPdfCiteId=hlId
                            reader.spotlightAiHighlight(hlId,true,true)
                        }
                        return
                    }
                    if(paragraph.hoveredPdfCiteId>0){
                        paragraph.hoveredPdfCiteId=-1
                        if(typeof reader!=="undefined"&&reader&&reader.clearAiSpotlight)reader.clearAiSpotlight()
                    }
                    if(String(link||"").startsWith("autolink:")){
                        paragraph.hoveredAutoLink=String(link)
                        content.linkUnderMouse=true
                        win.clearPreview(paragraph)
                        const parts=String(link).slice(9).split("|")
                        const target=decodeURIComponent(parts[1]||"")
                        const src=decodeURIComponent(parts[2]||"")
                        const reason=decodeURIComponent(parts.slice(3).join("|")||"")
                        win.showAutoLinkHint(target,paragraph,pointer.point.position,src,reason)
                        return
                    }
                    paragraph.hoveredAutoLink=""
                    win.hideAutoLinkHint(paragraph)
                    content.linkUnderMouse=!!link;win.previewLink(link,paragraph,pointer.point.position)
                }
                onVisibleChanged:if(!visible&&win.ready){win.clearPreview(paragraph);win.hideAutoLinkHint(paragraph)}
                onTextChanged:if(win.ready){win.clearPreview(paragraph);win.hideAutoLinkHint(paragraph)}
            }
            Flickable{
                id:viewport
                readonly property bool equation:modelData.type===1
                readonly property bool isImg:modelData.type===2
                readonly property bool imgExpanded:isImg&&win.isImageExpanded(modelData.value)
                readonly property var imgPinList:isImg?win.imagePins(content.hostPart?.id||"",modelData.value):[]
                readonly property bool scrollable:equation&&(content.pageText||content.reading)
                readonly property bool overflow:picture.width>width+.5
                readonly property var entry:content.attachment(modelData)
                objectName:equation?"equation-"+content.lineNumber:"illustration-"+content.lineNumber
                visible:modelData.type!==0
                width:parent.width
                height:picture.height+(overflow?13:0)+(content.pageText&&equation?14:0)
                contentWidth:Math.max(width,picture.width);contentHeight:height
                clip:true;interactive:overflow;flickableDirection:Flickable.HorizontalFlick;boundsBehavior:Flickable.StopAtBounds
                HoverHandler{id:imgHover;enabled:viewport.isImg}
                Rectangle {anchors.fill:picture;visible:viewport.isImg;color:"white"}
                Image{
                    id:picture
                    Accessible.role:Accessible.Graphic
                    Accessible.name:viewport.equation?"公式 "+modelData.value:"插图 "+modelData.value
                    x:content.pageText?0:Math.max(0,(viewport.width-width)/2)
                    y:content.pageText&&viewport.equation?4:0
                    source:viewport.equation?win.math(modelData.value,false,content.ink):viewport.isImg?store.asset(modelData.value):""
                    // 缩略模式限制约 210px 高；展开模式默认与正文栏宽对齐。
                    width:!viewport.equation?((content.pageText&&!viewport.imgExpanded&&implicitHeight>0)?Math.min(viewport.width,Math.round(210*implicitWidth/Math.max(1,implicitHeight))):viewport.width):viewport.scrollable?implicitWidth*(content.pageText?.68:.56)*win.fontScale:Math.min(viewport.width,implicitWidth*content.px/32)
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
                    TapHandler{
                        acceptedButtons:Qt.RightButton
                        enabled:viewport.isImg&&!testing
                        onTapped:imgMenu.popup()
                    }
                    // 图注笔记点预览（高亮蓝色脉动圆点，悬停以富文本 Content 预览）
                    Repeater{
                        model:viewport.isImg?viewport.imgPinList:[]
                        Item{
                            property var pin:modelData
                            x:Math.round(pin.x*picture.width-9)
                            y:Math.round(pin.y*picture.height-9)
                            width:18;height:18
                            Rectangle{
                                id:miniPulse
                                anchors.centerIn:parent
                                width:18;height:18;radius:9
                                color:Qt.rgba(0.23,0.51,0.96,0.38)
                                border.width:1;border.color:"#3b82f6"
                                SequentialAnimation{
                                    running:viewport.visible&&!win.reduced
                                    loops:Animation.Infinite
                                    ParallelAnimation{
                                        NumberAnimation{target:miniPulse;property:"scale";from:0.9;to:1.35;duration:1100;easing.type:Easing.InOutSine}
                                        NumberAnimation{target:miniPulse;property:"opacity";from:0.92;to:0.32;duration:1100;easing.type:Easing.InOutSine}
                                    }
                                    ParallelAnimation{
                                        NumberAnimation{target:miniPulse;property:"scale";from:1.35;to:0.9;duration:1100;easing.type:Easing.InOutSine}
                                        NumberAnimation{target:miniPulse;property:"opacity";from:0.32;to:0.92;duration:1100;easing.type:Easing.InOutSine}
                                    }
                                }
                            }
                            Rectangle{
                                anchors.centerIn:parent
                                width:9;height:9;radius:5
                                color:"#3b82f6"
                                border.width:1.6;border.color:"white"
                            }
                            HoverHandler{
                                onHoveredChanged:{
                                    if(hovered&&String(pin.text||"").trim())win.showPinPreview(pin.text,picture,Qt.point(pin.x*picture.width,pin.y*picture.height))
                                    else win.hidePinPreview(picture)
                                }
                            }
                        }
                    }
                    Component.onDestruction:if(win.ready&&comparison&&comparison.owner===picture)comparison.close()
                }
                // 图片右上角悬停控制条：展开/缩略 + 图注
                Row{
                    visible:viewport.isImg&&!testing&&(imgHover.hovered||viewport.imgPinList.length>0)
                    anchors.right:picture.right;anchors.top:picture.top
                    anchors.margins:6;spacing:4;z:10
                    opacity:imgHover.hovered?0.95:0.72
                    Rectangle{
                        visible:content.pageText
                        height:22;width:expandLbl.implicitWidth+12;radius:5
                        color:Qt.rgba(0.10,0.12,0.14,0.78)
                        Text{id:expandLbl;anchors.centerIn:parent;text:viewport.imgExpanded?"缩略":"展开";font.pixelSize:10;color:"white";textFormat:Text.PlainText}
                        MouseArea{anchors.fill:parent;cursorShape:Qt.PointingHandCursor;onClicked:win.toggleImageExpanded(modelData.value)}
                    }
                    Rectangle{
                        visible:!!content.hostPart
                        height:22;width:pinLbl.implicitWidth+12;radius:5
                        color:Qt.rgba(0.10,0.12,0.14,0.78)
                        Text{id:pinLbl;anchors.centerIn:parent;text:viewport.imgPinList.length?("图注 "+viewport.imgPinList.length):"图注";font.pixelSize:10;color:"white";textFormat:Text.PlainText}
                        MouseArea{anchors.fill:parent;cursorShape:Qt.PointingHandCursor;onClicked:content.openAnnotator(modelData.value)}
                    }
                }
                FolioMenu{
                    id:imgMenu;width:188
                    FolioOption{
                        visible:content.pageText;height:visible?implicitHeight:0
                        text:viewport.imgExpanded?"切换为缩略显示":"展开图片（宽对齐）"
                        onTriggered:win.toggleImageExpanded(modelData.value)
                    }
                    FolioOption{
                        visible:!!content.hostPart;height:visible?implicitHeight:0
                        text:"转为图注模式…"
                        onTriggered:content.openAnnotator(modelData.value)
                    }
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
            Item{
                visible:modelData.type===3
                width:parent.width
                height:codeView.height
                HoverHandler{id:codeHover}
                Flickable{
                    id:codeView
                    width:parent.width
                    height:codeText.implicitHeight+24
                    contentWidth:Math.max(width,codeText.implicitWidth+24)
                    contentHeight:height
                    clip:true;interactive:codeText.implicitWidth+24>width
                    flickableDirection:Flickable.HorizontalFlick;boundsBehavior:Flickable.StopAtBounds
                    Rectangle{anchors.fill:parent;radius:8;color:win.dark?"#1e2427":"#f2f3ef";border.color:win.writerLine}
                    Text{
                        id:codeText
                        x:10;y:12
                        text:modelData.type===3?content.highlightCodeHtml(modelData.value):""
                        font.family:"Consolas"
                        font.pixelSize:Math.round(content.scaled*.92)
                        color:win.ink
                        textFormat:Text.RichText
                        wrapMode:Text.NoWrap
                        lineHeight:1.5
                    }
                    ScrollBar.horizontal:ScrollBar{height:9;policy:codeText.implicitWidth+24>codeView.width?ScrollBar.AlwaysOn:ScrollBar.AlwaysOff}
                }
                Rectangle{
                    id:codeCopyBtn
                    property bool copied:false
                    x:6;y:6;z:5;height:22;width:copied?48:40;radius:5
                    opacity:codeHover.hovered||copied?0.85:0
                    Behavior on opacity{enabled:!win.reduced;NumberAnimation{duration:120}}
                    color:win.dark?"#2b3338":"#e6e9e4"
                    border.width:1;border.color:win.dark?"#465159":"#c7cec6"
                    Text{
                        anchors.centerIn:parent
                        text:codeCopyBtn.copied?"已复制":"复制"
                        font.pixelSize:11
                        color:codeCopyBtn.copied?win.accent:win.ink
                        textFormat:Text.PlainText
                    }
                    Timer{id:codeCopyReset;interval:1200;onTriggered:codeCopyBtn.copied=false}
                    MouseArea{
                        anchors.fill:parent;cursorShape:Qt.PointingHandCursor
                        onClicked:{
                            if(typeof store.copyText==="function")store.copyText(modelData.value)
                            codeCopyBtn.copied=true
                            codeCopyReset.restart()
                        }
                    }
                }
            }
            Column{
                id:derivView
                visible:modelData.type===4
                width:parent.width
                spacing:3
                Repeater{
                    model:content.derivationRows(modelData.value)
                    delegate:Item{
                        width:derivView.width
                        height:modelData.kind==="reason"?reasonRow.height:eqImage.height
                        Image{
                            id:eqImage
                            visible:modelData.kind==="eq"&&!!modelData.text
                            anchors.horizontalCenter:parent.horizontalCenter
                            source:modelData.kind==="eq"&&modelData.text.trim()?win.math(modelData.text,false,content.ink):""
                            width:Math.min(parent.width,implicitWidth*content.px/32)
                            height:implicitWidth?width*implicitHeight/implicitWidth:0
                            mipmap:true;fillMode:Image.PreserveAspectFit
                        }
                        Column{
                            id:reasonRow
                            visible:modelData.kind==="reason"
                            width:parent.width
                            spacing:0
                            Text{
                                anchors.horizontalCenter:parent.horizontalCenter
                                text:"↓";font.pixelSize:content.scaled;color:win.muted;textFormat:Text.PlainText
                            }
                            Text{
                                width:parent.width
                                horizontalAlignment:Text.AlignHCenter
                                text:content.html(modelData.text)
                                font.pixelSize:Math.round(content.scaled*.86)
                                color:win.muted
                                textFormat:Text.StyledText
                                wrapMode:Text.Wrap
                                linkColor:win.link
                                onLinkActivated:link=>{content.linkUnderMouse=true;Qt.callLater(content.releaseLink);win.openLink(link)}
                            }
                        }
                    }
                }
            }
            GridLayout{
                id:tableBlock
                objectName:"tableBlock-"+content.lineNumber
                visible:modelData.type===5
                readonly property var table:modelData.type===5?content.tableData(modelData.value):({cols:1,aligns:[],cells:[]})
                readonly property real cellSize:Math.max(10,Math.round(content.scaled*.95))
                width:parent.width
                columns:table.cols;columnSpacing:0;rowSpacing:0
                Repeater{
                    model:modelData.type===5?tableBlock.table.cells:[]
                    delegate:Rectangle{
                        readonly property var cell:modelData
                        readonly property int column:index%tableBlock.table.cols
                        Layout.fillWidth:true;Layout.preferredWidth:8;Layout.fillHeight:true
                        implicitHeight:cellText.implicitHeight+12
                        color:cell.head?Qt.alpha(win.accent,.09):"transparent"
                        border.width:1;border.color:win.writerLine
                        Text{
                            id:cellText
                            x:7;y:5;width:Math.max(1,parent.width-14)
                            text:content.html(cell.value||"")
                            textFormat:Text.StyledText;wrapMode:Text.Wrap
                            font.family:win.font.family
                            font.pixelSize:tableBlock.cellSize
                            font.weight:cell.head?Font.DemiBold:Font.Normal
                            color:content.ink;linkColor:win.link
                            lineHeight:1.45
                            horizontalAlignment:tableBlock.table.aligns[column]||Text.AlignLeft
                            onLinkActivated:link=>{content.linkUnderMouse=true;Qt.callLater(content.releaseLink);win.openLink(link)}
                        }
                    }
                }
            }
        }
    }
}
