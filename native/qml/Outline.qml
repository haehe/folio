import QtQuick
import QtQuick.Controls
FocusScope {
    id:treeRoot
    property var items:[]
    property var input:null
    property int current:0
    property int proposal:-1
    property var folds:[]
    property var selected:[]
    property int origin:-1
    property int dest:-1
    property string placement:""
    property var past:[]
    property var future:[]
    property int editGroup:-1
    function clear(){
        items=[];current=0;input=null;folds=[];selected=[];past=[];future=[];proposal=-1;editGroup=-1
    }
    readonly property bool hasEditor: typeof editPopup !== "undefined" && !!editPopup
    function isRowChecked(srcLine){
        return hasEditor && (editPopup.sourcePart?.checkedLines||[]).includes(srcLine)
    }
    function isCodeBlock(text){return /^\s*"""[ \t]*(?:\n|$)/.test(text)}
    function isDerivationBlock(text){return /^\s*(?::::|：：：)[ \t]*(?:\n|$)/.test(text)}
    function blockFence(text){
        const m=String(text||"").match(/^[ \t]*("""+|:::+|：：：+)/)
        return m?m[1]:null
    }
    function ensureFence(text){
        const fence=blockFence(text)
        if(!fence)return text
        const lines=text.split("\n")
        if(lines.length>1&&lines[lines.length-1].trim()===fence)return text
        return text.replace(/[ \t]*$/,"")+"\n"+fence
    }
    readonly property bool mathLine:{
        if(!input||!items[current])return false
        if(items[current]?.derivRow)return (items[current].depth||0)<=(items[current].derivBase||0)
        if(!isDerivationBlock(items[current].text))return false
        const before=input.text.slice(0,input.cursorPosition)
        const line=before.slice(before.lastIndexOf("\n")+1)
        return !/^[ \t]/.test(line)
    }
    function expandDerivBlocks(list){
        const out=[]
        let i=0
        while(i<list.length){
            const r=list[i]
            if(r.derivFence){out.push(r);i++;continue}
            const fenceLine=String(r.text||"").match(/^[ \t]*(:::+|：：：+)[ \t]*$/)
            if(fenceLine){
                const fence=fenceLine[1]
                let end=-1
                for(let j=i+1;j<list.length;j++)if(String(list[j].text||"").trim()===fence){end=j;break}
                if(end>i){
                    const base=r.depth
                    out.push(Object.assign({},r,{text:fence,derivFence:"start",derivRow:false,derivBase:undefined}))
                    let n=0
                    for(let j=i+1;j<end;j++){
                        const row=list[j]
                        const indented=(row.depth||0)>base
                        out.push(Object.assign({},row,{marker:"",indent:"",depth:indented?base+1:base,derivRow:true,derivBase:base,derivFence:undefined}))
                        n++
                    }
                    if(!n)out.push(Object.assign({},r,{text:"",marker:"",indent:"",depth:base,derivRow:true,derivBase:base,derivFence:undefined}))
                    out.push(Object.assign({},list[end],{text:fence,derivFence:"end",derivRow:false,derivBase:undefined}))
                    i=end+1
                    continue
                }
                out.push(r);i++;continue
            }
            if(isDerivationBlock(r.text)){
                const fence=blockFence(r.text)||":::"
                const lines=r.text.split("\n")
                const base=r.depth
                out.push(Object.assign({},r,{text:fence,derivFence:"start",derivRow:false,derivBase:undefined}))
                let inner=lines.slice(1,-1)
                if(!inner.length)inner=[""]
                for(const line of inner){
                    const indented=/^[ \t]/.test(line)
                    out.push(Object.assign({},r,{text:line.replace(/^[ \t]+/,""),marker:"",indent:"",depth:indented?base+1:base,derivRow:true,derivBase:base,derivFence:undefined}))
                }
                out.push(Object.assign({},r,{text:fence,derivFence:"end",derivRow:false,derivBase:undefined}))
                i++
                continue
            }
            out.push(r);i++
        }
        return out
    }
    function normalizeDerivRows(list){
        let inDeriv=false,activeBase=0
        for(let n=0;n<list.length;n++){
            const r=list[n]
            if(r.derivFence==="start"){
                activeBase=r.depth;inDeriv=true;r.derivRow=false;r.derivBase=activeBase
            }else if(r.derivFence==="end"){
                inDeriv=false;r.derivRow=false;r.derivBase=activeBase;r.depth=activeBase
            }else if(inDeriv){
                r.derivRow=true;r.derivBase=activeBase
                r.depth=Math.max(activeBase,Math.min(activeBase+1,r.depth))
            }else{
                r.derivRow=false;r.derivBase=undefined
            }
        }
        return list
    }
    function packDerivBlocks(list){
        const out=[]
        let i=0
        while(i<list.length){
            const r=list[i]
            if(r.derivFence==="start"){
                const fence=r.text||":::"
                const base=r.depth
                let end=i+1,inner=[]
                while(end<list.length&&list[end].derivFence!=="end"){inner.push(list[end]);end++}
                const text=fence+"\n"+inner.map(x=>(x.depth||0)>base?"    "+x.text:x.text).join("\n")+"\n"+fence
                out.push(Object.assign({},r,{text:text,derivFence:undefined,derivRow:undefined,derivBase:undefined}))
                i=end<list.length?end+1:end
                continue
            }
            if(r.derivFence==="end"){
                out.push(Object.assign({},r,{derivFence:undefined,derivRow:undefined,derivBase:undefined}))
                i++;continue
            }
            out.push(r);i++
        }
        return out
    }
    function insertDerivBlock(){
        const at=Math.max(0,Math.min(current+1,items.length))
        const base=0
        const start=Object.assign(author.run("newRow",[":::",base,"- "]),{derivFence:"start"})
        const inner=Object.assign(author.run("newRow",["",base,"- "]),{derivRow:true,derivBase:base})
        const end=Object.assign(author.run("newRow",[":::",base,"- "]),{derivFence:"end"})
        const next=items.slice()
        next.splice(at,0,start,inner,end)
        change(next,at+1,0)
    }
    function indentCodeLines(field,back){
        if(!field)return
        const start=field.selectionStart,end=field.selectionEnd
        const ls=field.text.slice(0,start).lastIndexOf("\n")+1
        let le=field.text.indexOf("\n",end)
        if(le<0)le=field.text.length
        const seg=field.text.slice(ls,le)
        const out=back?seg.split("\n").map(l=>{const m=l.match(/^( {1,4}|\t)/);return m?l.slice(m[0].length):l}).join("\n")
                     :seg.split("\n").map(l=>"    "+l).join("\n")
        if(out===seg)return
        field.remove(ls,le)
        field.insert(ls,out)
        field.cursorPosition=Math.max(ls,end+(out.length-seg.length))
    }
    function toggleDerivationLine(field,back){
        if(!field)return
        const pos=field.cursorPosition
        const before=field.text.slice(0,pos)
        const lineStart=before.lastIndexOf("\n")+1
        if(lineStart===0)return
        let lineEnd=field.text.indexOf("\n",pos)
        if(lineEnd<0)lineEnd=field.text.length
        const line=field.text.slice(lineStart,lineEnd)
        if(back){
            const m=line.match(/^[ \t]+/)
            if(m){field.remove(lineStart,lineStart+m[0].length);field.cursorPosition=Math.max(lineStart,pos-m[0].length)}
        }else if(!/^[ \t]/.test(line)){
            field.insert(lineStart,"    ");field.cursorPosition=pos+4
        }
    }
    function exitBlock(i,field){
        const list=items.slice()
        list[i]=Object.assign({},items[i],{text:ensureFence(items[i].text)})
        const entry=author.run("newRow",["",items[i].depth,items[i].marker||"- "])
        list.splice(i+1,0,entry)
        change(list,i+1,0)
    }
    function routeCode(e,i,field,ctrl,shift,k){
        if(k===Qt.Key_Return||k===Qt.Key_Enter){
            if(ctrl){exitBlock(i,field);return true}
            if(!field)return false
            if(!shift){
                const fence=blockFence(items[i].text)||"\"\"\""
                const lines=field.text.split("\n")
                let closeIdx=-1
                for(let n=lines.length-1;n>0;n--)if(lines[n].trim()===fence){closeIdx=n;break}
                const curLine=field.text.slice(0,field.cursorPosition).split("\n").length-1
                if(closeIdx>0&&curLine>=closeIdx){
                    const kept=lines.slice(0,closeIdx+1).join("\n")
                    let trailing=""
                    if(curLine>closeIdx)trailing=lines.slice(closeIdx+1).join("\n").replace(/^\n+/,"").replace(/\n+$/,"")
                    const next=items.slice()
                    next[i]=Object.assign({},items[i],{text:kept})
                    const entry=author.run("newRow",[trailing,items[i].depth,items[i].marker||"- "])
                    next.splice(i+1,0,entry)
                    change(next,i+1,0)
                    return true
                }
            }
            const pos=field.cursorPosition
            const before=field.text.slice(0,pos)
            const lineStart=before.lastIndexOf("\n")+1
            const indent=(before.slice(lineStart).match(/^[ \t]*/)||[""])[0]
            field.insert(pos,"\n"+indent)
            field.cursorPosition=pos+1+indent.length
            return true
        }
        if(k===Qt.Key_Tab||k===Qt.Key_Backtab){indentCodeLines(field,k===Qt.Key_Backtab||shift);return true}
        return false
    }
    function routeDerivation(e,i,field,ctrl,shift,k){
        if(k===Qt.Key_Return||k===Qt.Key_Enter){
            if(ctrl){exitBlock(i,field);return true}
            if(!field)return false
            const pos=field.cursorPosition
            let lineEnd=field.text.indexOf("\n",pos)
            if(lineEnd<0)lineEnd=field.text.length
            field.insert(lineEnd,"\n")
            field.cursorPosition=lineEnd+1
            return true
        }
        if(k===Qt.Key_Tab||k===Qt.Key_Backtab){toggleDerivationLine(field,k===Qt.Key_Backtab||shift);return true}
        if(k===Qt.Key_Backspace&&field&&field.selectionStart===field.selectionEnd){
            const pos=field.cursorPosition
            const before=field.text.slice(0,pos)
            const lineStart=before.lastIndexOf("\n")+1
            if(lineStart===0)return false
            let lineEnd=field.text.indexOf("\n",pos)
            if(lineEnd<0)lineEnd=field.text.length
            if(field.text.slice(lineStart,lineEnd).trim()===""){
                const removeEnd=Math.min(lineEnd+1,field.text.length)
                field.remove(lineStart,removeEnd)
                field.cursorPosition=Math.min(lineStart,field.text.length)
                return true
            }
            return false
        }
        return false
    }
    readonly property real naturalHeight:Math.max(32,column.height)
    function lineAt(item,x,y){
        let p=item.mapToItem(column,x,y)
        if(p.x<0||p.x>column.width||p.y<0||p.y>column.height)return -1
        for(let i=0;i<blocks.count;i++){
            let row=blocks.itemAt(i)
            if(row.visible&&p.y<=row.y+row.height)return row.sourceLine
        }
        return -1
    }
    function start(list,line,preview){
        clear();items=normalizeDerivRows(expandDerivBlocks(JSON.parse(JSON.stringify(list))))
        let i=items.findIndex(t=>t.line>line)
        let at=i<0?items.length-1:Math.max(0,i-1)
        if(!preview)focusAt(at)
        else{current=at;input=blocks.itemAt(at)?.editor||null}
    }
    function offset(){
        return items.slice(0,current).reduce((n,r)=>n+r.depth*2+r.text.length+r.marker.length+1,0)+
               (items[current]?.depth||0)*2+(items[current]?.marker.length||0)+(input?.cursorPosition||0)
    }
    function focusAt(n,pos){
        current=Math.max(0,Math.min(items.length-1,n))
        let delegate=blocks.itemAt(current)
        if(!delegate)return
        input=delegate.editor
        input.forceActiveFocus()
        input.cursorPosition=pos===undefined?input.length:Math.min(pos,input.length)
        Qt.callLater(reveal)
    }
    function reveal(){
        let r=blocks.itemAt(current)
        if(!r||!r.visible)return
        let y=r.y+r.editor.cursorRectangle.y
        if(writer.pageMode){sheet.reveal(column,y,36);return}
        flick.contentY=Math.max(0,Math.min(flick.contentHeight-flick.height,Math.min(y,Math.max(flick.contentY,y+36-flick.height))))
    }
    function captureState(){return JSON.stringify([items,current,input?.cursorPosition||0,folds])}
    function checkpoint(){
        past=past.slice(-79).concat(captureState());future=[];editGroup=-1
    }
    function restore(redo){
        let src=redo?future:past
        if(!src.length)return
        let st=JSON.parse(src.pop())
        if(redo)past.push(captureState());else future.push(captureState())
        selected=[];proposal=-1;editGroup=-1;folds=st[3]
        items=normalizeDerivRows(st[0]);writer.sync(packDerivBlocks(items));focusAt(st[1],st[2])
    }
    function change(next,n,pos){
        if(!next)return
        checkpoint();proposal=-1;selected=[]
        items=normalizeDerivRows(JSON.parse(JSON.stringify(next.length?next:[author.run("newRow",[])])))
        writer.sync(packDerivBlocks(items));focusAt(n,pos)
    }
    function typing(i,value){
        if(i<0||!items[i]||items[i].text===value)return
        if(editGroup!==i){checkpoint();editGroup=i}
        groupTimer.restart()
        const fence=value.trim()
        if(fence==="\"\"\""){
            const target=fence,idx=i
            Qt.callLater(()=>{
                if(idx<0||!items[idx])return
                const next=items.slice()
                next[idx]=Object.assign({},items[idx],{text:target+"\n\n"+target})
                change(next,idx,target.length+1)
            })
            return
        }
        if((fence===":::"||fence==="：：：")&&!items[i].derivRow&&!items[i].derivFence){
            const target=fence,idx=i
            Qt.callLater(()=>{
                if(idx<0||!items[idx])return
                const base=items[idx].depth||0
                const marker=items[idx].marker||"- "
                const start=Object.assign(author.run("newRow",[target,base,marker]),{derivFence:"start"})
                const inner=Object.assign(author.run("newRow",["",base,marker]),{derivRow:true,derivBase:base})
                const end=Object.assign(author.run("newRow",[target,base,marker]),{derivFence:"end"})
                const next=items.slice()
                next.splice(idx,1,start,inner,end)
                change(next,idx+1,0)
            })
            return
        }
        items[i].text=value
        proposal=-1;writer.sync(packDerivBlocks(items))
        Qt.callLater(reveal)
    }
    Timer{id:groupTimer;interval:550;onTriggered:treeRoot.editGroup=-1}
    function hidden(i){
        let depth=items[i]?.depth||0
        for(let j=i-1;j>=0&&depth>0;j--)if(items[j].depth<depth){
            if(folds.includes(items[j].id))return true
            depth=items[j].depth
        }
        return false
    }
    function fold(i){
        let id=items[i].id
        folds=folds.includes(id)?folds.filter(x=>x!==id):folds.concat(id)
        if(hidden(current))focusAt(i)
    }
    function condensed(i){
        if(i<0||!items[i]?.mode||!folds.includes(items[i].id))return ""
        let end=author.run("subtreeEnd",[items,i]),formulas=[]
        for(let j=i;j<end;j++){
            let v=author.run("readStep",[items[j]])
            if(v?.data.latex)formulas.push(v.data.latex)
        }
        return formulas.length?author.run("buildCollapsedDerivationLatex",[formulas[0],formulas.slice(1)]):""
    }
    function pick(i,mods){
        let id=items[i].id
        if((mods&Qt.ShiftModifier)&&origin>=0)selected=items.slice(Math.min(origin,i),Math.max(origin,i)+1).map(t=>t.id)
        else{
            origin=i
            selected=mods&Qt.ControlModifier?(selected.includes(id)?selected.filter(t=>t!==id):selected.concat(id)):[id]
        }
        current=i;input=blocks.itemAt(i).editor;selectionFocus.forceActiveFocus()
    }
    function drop(){
        let d=dest;dest=-1
        if(d<0||!selected.length||author.run("isTargetInSelectedSubtrees",[items,selected,items[d].id]))return
        let id=selected[0],next=author.run("moveBlockGroup",[items,selected,items[d].id,placement])
        if(!next)return
        if(placement==="child")folds=folds.filter(t=>t!==items[d].id)
        change(next,next.findIndex(x=>x.id===id))
    }
    function indent(back){
        let list=items,at=current,pos=input?.cursorPosition||0
        if(items[at]?.derivRow&&selected.length<=1){
            const base=items[at].derivBase??(items[at].depth||0)
            const targetDepth=back?base:base+1
            if(items[at].depth!==targetDepth){
                const next=items.slice()
                next[at]=Object.assign({},items[at],{depth:targetDepth})
                change(next,at,pos)
            }
            return
        }
        let ranges=author.run("selectedSubtreeRanges",[items,selected.length?selected:[items[current].id]])
        for(let r of ranges||[])list=author.run("indentSubtree",[list,r.start,back])
        if(!list||JSON.stringify(items)===JSON.stringify(list))return
        folds=folds.filter(id=>!list.slice(0,at).some(t=>t.id===id&&t.depth<list[at].depth))
        change(list,at,pos)
        if(!back&&!items[at].text){
            for(let j=at-1;j>=0;j--)if(items[j].depth<items[at].depth){
                if(author.run("readStep",[items[j]])?.data.latex)proposal=j
                break
            }
        }
    }
    function split(i,pos,end){
        let r=items[i],next=items.slice()
        let entry=author.run("newRow",[r.text.slice(end),r.depth,r.marker||"- "])
        let at=pos===r.text.length?author.run("subtreeEnd",[items,i]):i+1
        next[i]=Object.assign({},r,{text:r.text.slice(0,pos)})
        next.splice(at,0,entry);change(next,at,0)
    }
    function derive(i){
        let r=items[i]
        if(!r)return
        let stop=author.run("subtreeEnd",[items,i]),steps=[]
        for(let n=i;n<stop;n++){
            if(n!==i&&items[n].mode)break
            let data=author.run("readStep",[items[n]])
            if(!data)break
            steps.push(data)
        }
        if(!steps.length){win.notify("选中含公式的行，或在空行开始推导");focusAt(i);return}
        derivation.begin(i,steps,r.mode||"one-sided",proposal===i)
    }
    function writeDerivation(i,count,rows,mode){
        let list=items.slice(),r=items[i]
        let group=rows.map((v,j)=>{
            let original=v.row||author.run("newRow",["",r.depth+1,"- "])
            return Object.assign({},original,{mode:j===0?mode:undefined,depth:j===0?r.depth:Math.max(r.depth+1,original.depth),
                text:author.run("writeStep",[v])})
        })
        list.splice(i,count,...group);change(list,i)
    }
    function unmark(){
        let list=items.slice()
        list[current]=Object.assign({},items[current],{mode:undefined});change(list,current)
    }
    function route(e,i,field){
        let ctrl=e.modifiers&Qt.ControlModifier,shift=e.modifiers&Qt.ShiftModifier,k=e.key
        if(field?.inputMethodComposing)return false
        if(field&&writer.keys(e))return true
        if(ctrl&&(k===Qt.Key_Z||k===Qt.Key_Y)){restore(k===Qt.Key_Y||!!shift);return true}
        const blockText=items[i]?.text||""
        if(isCodeBlock(blockText))return routeCode(e,i,field,ctrl,shift,k)
        const fence=items[i]?.derivFence
        const inDeriv=!!items[i]?.derivRow
        if(fence==="end"&&(k===Qt.Key_Return||k===Qt.Key_Enter)&&!shift&&!ctrl&&field){
            const next=items.slice()
            next.splice(i+1,0,author.run("newRow",["",items[i].depth,items[i].marker||"- "]))
            change(next,i+1,0)
            return true
        }
        if(inDeriv){
            if(k===Qt.Key_Return||k===Qt.Key_Enter){
                if(ctrl&&!shift){
                    let endIdx=-1
                    for(let n=i+1;n<items.length;n++)if(items[n]?.derivFence==="end"){endIdx=n;break}
                    if(endIdx<0)endIdx=items.length-1
                    const next=items.slice()
                    next.splice(endIdx+1,0,author.run("newRow",["",items[i].derivBase??items[i].depth,items[i].marker||"- "]))
                    change(next,endIdx+1,0)
                    return true
                }
                if(shift&&field)return false
                split(i,field?field.selectionStart:items[i].text.length,field?field.selectionEnd:items[i].text.length)
                return true
            }
            if(field&&k===Qt.Key_Backspace&&field.selectionStart===field.selectionEnd&&field.selectionEnd===0&&i>0&&!items[i].text){
                if(items[i-1]?.derivFence==="start")return true
                if(items[i-1]?.derivRow){
                    const prev=items[i-1],next=items.slice()
                    next.splice(i-1,2,Object.assign({},prev,{text:prev.text}))
                    change(next,i-1,prev.text.length)
                    return true
                }
            }
        }
        if(k===Qt.Key_Tab||k===Qt.Key_Backtab){indent(!!shift||k===Qt.Key_Backtab);return true}
        if(k===Qt.Key_Return||k===Qt.Key_Enter){
            if(shift&&field)return false
            if(proposal>=0||items[i].mode)derive(proposal>=0?proposal:i)
            else split(i,field?field.selectionStart:items[i].text.length,field?field.selectionEnd:items[i].text.length)
            return true
        }
        if(k===Qt.Key_Up||k===Qt.Key_Down){
            if(field&&(shift||field.text.includes("\n")))return false
            let step=k===Qt.Key_Down?1:-1,n=i+step
            while(n>=0&&n<items.length&&hidden(n))n+=step
            if(n>=0&&n<items.length){if(field)focusAt(n,field.cursorPosition);else pick(n,e.modifiers)}
            return true
        }
        if(!field){
            if(k===Qt.Key_Escape||k===Qt.Key_F2){selected=[];focusAt(i);return true}
            if(k===Qt.Key_Space){fold(i);return true}
            if(k===Qt.Key_Delete||k===Qt.Key_Backspace||(ctrl&&(k===Qt.Key_C||k===Qt.Key_X))){
                let spans=author.run("selectedSubtreeRanges",[items,selected])
                let next=items.slice(),collected=[]
                for(let r of spans.reverse())collected=next.splice(r.start,r.end-r.start).concat(collected)
                if(ctrl){copyBox.text=author.run("serialize",[collected]).body;copyBox.selectAll();copyBox.copy()}
                if(k!==Qt.Key_C)change(next,i)
                return true
            }
        }else if(k===Qt.Key_Backspace&&field.selectionEnd===0&&i>0){
            if(items[i].depth>0){indent(true);return true}
            let prev=items[i-1],next=items.slice()
            next.splice(i-1,2,Object.assign({},prev,{text:prev.text+items[i].text}))
            change(next,i-1,prev.text.length);return true
        }
        return false
    }
    Item{id:selectionFocus;Keys.onPressed:e=>{if(treeRoot.selected.length)e.accepted=treeRoot.route(e,treeRoot.current,null)}}
    TextEdit{id:copyBox;visible:false}
    Rectangle{visible:!writer.pageMode;anchors.fill:parent;radius:7;border.color:win.line;color:win.tools}
    Flickable{
        id:flick;anchors.fill:parent;anchors.margins:writer.pageMode?0:5;clip:!writer.pageMode;interactive:!writer.pageMode;boundsBehavior:Flickable.StopAtBounds
        contentHeight:column.height;contentWidth:width
        ScrollBar.vertical:ScrollBar{policy:writer.pageMode?ScrollBar.AlwaysOff:ScrollBar.AsNeeded}
        Column{
            id:column;width:parent.width-(writer.pageMode?0:9);spacing:writer.pageMode?5:0
            Repeater{
                id:blocks;model:treeRoot.items
                Rectangle{
                    id:row;property alias editor:area
                    property bool childrenBelow:(treeRoot.items[index+1]?.depth||0)>modelData.depth
                    readonly property bool page:writer.pageMode
                    readonly property bool preview:page&&!area.activeFocus&&!summary
                    readonly property int sourceLine:writer.field.text.split("\n").length&&index>=0?treeRoot.items.slice(0,index).reduce((a,r)=>a+r.text.split("\n").length,0):-1
                    visible:!treeRoot.hidden(index);width:column.width
                    height:!visible?0:preview?Math.max(29,(modelData.derivRow?derivPreview.height:display.height)+5):Math.max(page?29:38,area.implicitHeight)
                    radius:6;color:treeRoot.selected.includes(modelData.id)||writer.targetLine===sourceLine?Qt.alpha(win.accent,.15):area.activeFocus||hover.hovered?Qt.alpha(win.hover,page?.55:1):"transparent"
                    border.color:win.accent;border.width:writer.targetLine===sourceLine?1:0
                    Rectangle{
                        visible:(modelData.derivFence==="start"||modelData.derivRow||modelData.derivFence==="end")&&!(treeRoot.selected.includes(modelData.id)||area.activeFocus||hover.hovered||writer.targetLine===sourceLine)
                        anchors.fill:parent;radius:6;color:Qt.alpha(win.accent,win.dark?0.06:0.045)
                    }
                    Rectangle{
                        visible:modelData.derivFence==="start"||modelData.derivRow||modelData.derivFence==="end"
                        x:0;y:0;width:3;height:row.height;color:Qt.alpha(win.accent,0.55)
                    }
                    HoverHandler{id:hover}
                    Repeater{model:row.page?Math.min(14,modelDataDepth):0
                        property int modelDataDepth:Math.floor(row.indent/22)
                        Rectangle{x:22+row.gutter+index*22;width:1;height:row.height;color:win.writerLine}
                    }
                    property real indent:Math.min(width*.38,modelData.depth*22)
                    readonly property real gutter:row.page&&treeRoot.hasEditor&&editPopup.pickingLines?20:0
                    Rectangle{
                        id:lineCheck;visible:row.page&&treeRoot.hasEditor&&editPopup.pickingLines
                        x:row.indent;y:Math.round((row.height-16)/2);width:16;height:16;radius:3
                        color:treeRoot.isRowChecked(row.sourceLine)?win.accent:"transparent"
                        border.width:treeRoot.isRowChecked(row.sourceLine)?0:1.5;border.color:win.writerMuted
                        Glyph{visible:treeRoot.isRowChecked(row.sourceLine);anchors.centerIn:parent;symbol:"check";width:11;tint:"white"}
                        MouseArea{anchors.fill:parent;preventStealing:true;cursorShape:Qt.PointingHandCursor
                            onClicked:if(treeRoot.hasEditor)editPopup.toggleLineCheck(row.sourceLine)}
                    }
                    Rectangle{
                        visible:row.page&&(!treeRoot.hasEditor||!editPopup.pickingLines)&&treeRoot.isRowChecked(row.sourceLine)
                        x:0;y:0;width:3;height:row.height;color:win.accent
                    }
                    Tool{
                        x:row.indent+row.gutter;width:row.page?15:32;height:row.page?28:32;visible:row.childrenBelow;opacity:!row.page||hover.hovered||visualFocus||treeRoot.folds.includes(modelData.id)?1:0;objectName:"fold"+index
                        text:treeRoot.folds.includes(modelData.id)?"›":"⌄";hint:"折叠或展开子块"
                        onClicked:treeRoot.fold(index)
                    }
                    Text{
                        x:row.indent+(row.page?15:32)+row.gutter;y:row.page?0:6;width:row.page?16:26;height:28;verticalAlignment:Text.AlignVCenter;horizontalAlignment:Text.AlignHCenter
                        color:handle.containsMouse||area.activeFocus||modelData.mode?win.accent:Qt.alpha(win.writerMuted,.75)
                        text:modelData.mode?"∑":handle.containsMouse?"⠿":"•";font.pixelSize:17
                        MouseArea{
                            id:handle;objectName:"handle"+index;anchors.fill:parent;preventStealing:true;hoverEnabled:true
                            cursorShape:pressed?Qt.ClosedHandCursor:Qt.OpenHandCursor
                            property real sy:0
                            onPressed:m=>{
                                if(!treeRoot.selected.includes(modelData.id)||m.modifiers)treeRoot.pick(index,m.modifiers)
                                sy=m.y;treeRoot.dest=-1
                            }
                            onPositionChanged:m=>{
                                if(!pressed||Math.abs(m.y-sy)<5)return
                                let p=mapToItem(column,m.x,m.y)
                                let target=column.childAt(4,p.y)
                                treeRoot.dest=target?target.num:-1
                                if(target)treeRoot.placement=p.x>target.indent+83?"child":p.y-target.y<target.height/2?"before":"after"
                                if(row.page){sheet.reveal(column,p.y-12,24);return}
                                if(p.y<flick.contentY+15)flick.contentY=Math.max(0,flick.contentY-14)
                                if(p.y>flick.contentY+flick.height-15)flick.contentY=Math.max(0,Math.min(flick.contentHeight-flick.height,flick.contentY+14))
                            }
                            onReleased:treeRoot.drop()
                            onCanceled:treeRoot.dest=-1
                            onDoubleClicked:if(modelData.mode)treeRoot.derive(index)
                        }
                    }
                    property int num:index
                    property string summary:treeRoot.condensed(index)
                    Image{
                        visible:!!row.summary;objectName:"collapsedProof"+index
                        x:area.x+8;y:4;width:Math.max(1,area.width-12);height:row.height-8
                        source:visible?win.math(row.summary):"";mipmap:true;fillMode:Image.PreserveAspectFit
                        horizontalAlignment:Image.AlignLeft
                        TapHandler{onTapped:treeRoot.fold(index)}
                    }
                    Content{
                        id:display;objectName:"blockView"+index;visible:row.preview&&!modelData.derivRow&&modelData.derivFence!=="start"&&modelData.derivFence!=="end"
                        x:area.x+2;y:2;width:Math.max(1,area.width-8);pageText:row.page
                        hostPart:row.page&&treeRoot.hasEditor?editPopup.sourcePart:null
                        lineNumber:row.sourceLine
                        body:row.preview?area.text:"";ink:win.writerInk;px:15
                    }
                    Text{
                        visible:row.preview&&(modelData.derivFence==="start"||modelData.derivFence==="end")
                        x:area.x+2;y:row.page?2:6;text:modelData.text||":::";font.family:"Consolas"
                        font.pixelSize:Math.round(12*win.fontScale);color:win.writerMuted;textFormat:Text.PlainText
                    }
                    Item{
                        id:derivPreview
                        visible:row.preview&&modelData.derivRow
                        x:area.x+2;width:Math.max(1,area.width-8)
                        height:eqRow.height+reasonCol.height
                        Item{
                            id:eqRow
                            visible:modelData.depth<=(modelData.derivBase||0)
                            width:parent.width
                            height:visible?(modelData.text.trim()?eqImage.height:18):0
                            Image{
                                id:eqImage
                                visible:!!modelData.text.trim()
                                anchors.horizontalCenter:parent.horizontalCenter
                                source:modelData.text.trim()?win.math(modelData.text,false,win.writerInk):""
                                width:Math.min(parent.width,implicitWidth*15/32)
                                height:implicitWidth?width*implicitHeight/implicitWidth:0
                                mipmap:true;fillMode:Image.PreserveAspectFit
                            }
                            Text{
                                visible:!modelData.text.trim()
                                anchors.horizontalCenter:parent.horizontalCenter
                                text:"输入纯 LaTeX 公式（Tab 切为居中原因）";font.pixelSize:12;color:win.writerMuted
                            }
                        }
                        Column{
                            id:reasonCol
                            visible:modelData.depth>(modelData.derivBase||0)
                            width:parent.width;spacing:2
                            height:visible?implicitHeight:0
                            Text{anchors.horizontalCenter:parent.horizontalCenter;text:"↓";font.pixelSize:13;color:win.writerMuted}
                            Content{id:reasonContent;width:parent.width;body:modelData.text;ink:win.writerMuted;px:13;pageText:row.page;hostPart:row.page&&treeRoot.hasEditor?editPopup.sourcePart:null;lineNumber:row.sourceLine}
                        }
                    }
                    Text{visible:row.preview&&!area.text&&!modelData.derivRow;x:area.x+2;y:4;text:index===0?"开始书写…":"";font.pixelSize:14;color:win.writerMuted}
                    TapHandler{
                        enabled:row.preview
                        onTapped:ev=>{
                            let p=ev.position
                            if(p.x<area.x||p.x>area.x+area.width||display.linkUnderMouse||reasonContent.linkUnderMouse)return
                            comparison.close()
                            const pos=area.positionAt(p.x-area.x,p.y-area.y)
                            treeRoot.focusAt(index,Math.max(0,pos))
                        }
                    }
                    TextArea{
                        id:area;objectName:"block"+index;Accessible.name:"大纲块 "+(index+1)
                        visible:!row.summary
                        opacity:row.preview?0:1;z:row.preview?-1:1
                        activeFocusOnPress:!row.preview
                        x:row.indent+(row.page?35:60)+row.gutter;width:row.width-x-(modelData.mode?62:0)
                        padding:row.page?2:8;color:row.page?win.writerInk:win.ink;font.family:(treeRoot.isCodeBlock(modelData.text)||modelData.derivFence==="start"||modelData.derivFence==="end")?"Consolas":win.font.family;font.pixelSize:Math.round(15*win.fontScale);selectByMouse:true;wrapMode:TextEdit.Wrap;textFormat:TextEdit.PlainText
                        background:null;text:modelData.text;placeholderText:index?"继续书写":"输入正文，回车新增，Tab 缩进"
                        onActiveFocusChanged:{
                            if(activeFocus){treeRoot.current=index;treeRoot.input=area;treeRoot.selected=[]}
                            else if(row.page&&win.active)focus=false
                        }
                        onCursorRectangleChanged:if(activeFocus)Qt.callLater(treeRoot.reveal)
                        onTextChanged:if(activeFocus)treeRoot.typing(index,text)
                        Keys.onPressed:e=>e.accepted=treeRoot.route(e,index,area)
                    }
                    Tool{visible:!!modelData.mode;anchors.right:parent.right;text:"推导";tint:win.accent;onClicked:treeRoot.derive(index)}
                    Text{
                        visible:row.page&&area.activeFocus&&treeRoot.isCodeBlock(modelData.text)
                        anchors.right:parent.right;anchors.rightMargin:6;y:2;font.pixelSize:10;color:win.writerMuted;textFormat:Text.PlainText
                        text:"代码块 · Tab 缩进 · Shift+Tab 反缩进 · Ctrl+Enter 退出"
                    }
                    Text{
                        visible:row.page&&modelData.derivFence==="start"&&(area.activeFocus||hover.hovered)
                        anchors.right:parent.right;anchors.rightMargin:6;y:2;font.pixelSize:10;color:win.writerMuted;textFormat:Text.PlainText
                        text:"推导块 · 行可拖动 · Tab 切居中原因 · 末行回车退出"
                    }
                    Rectangle{
                        visible:treeRoot.dest===index
                        x:row.indent+(treeRoot.placement==="child"?54:30);width:row.width-x
                        height:2;color:win.accent;y:treeRoot.placement==="before"?0:row.height-height
                    }
                }
            }
        }
    }
}
