// Local KaTeX produces the same node tree as the web editor. Return a compact
// paint list in ems. Unsupported structures fall back as an entire expression.
function typeset(source,display) {
    const root=katex.__renderToDomTree(source,{output:"html",displayMode:display,
        trust:false,throwOnError:true,strict:"ignore",maxSize:40,maxExpand:300})
    const sizes=[0,.5,.6,.7,.8,.9,1,1.2,1.44,1.728,2.074,2.488]
    let visits=0
    const num=v=>v?parseFloat(v):0
    function move(box,x,y) {
        for(const cmd of box.ops){cmd[0]+=x;cmd[1]+=y}
        return box.ops
    }
    function build(node,em,center=false){
        if(++visits>3500)throw Error()
        const cl=node.classes||[],has=name=>cl.includes(name),style=node.style||{}
        if(has("strut")||has("pstrut")||has("vlist-s"))return {w:0,ops:[]}
        if(has("stretchy")&&!has("fbox")||has("svg-align")||has("lap")||has("mtable")||
            has("accent")||has("sqrt")||has("delimsizing")||has("llap")||has("rlap")||
            has("op-limits")||has("overline")||has("underline")||has("sizing")&&!cl.some(s=>/^size\d+$/.test(s)))throw Error()
        if(has("sizing")){
            const from=cl.find(s=>s.startsWith("reset-size"))
            const to=cl.find(s=>/^size\d+$/.test(s))
            em*=sizes[+to.slice(4)]/sizes[+from.slice(10)]
        }
        let left=em*(num(style.marginLeft)+num(style.paddingLeft)+(has("boxpad")?.3:0))
        let right=em*(num(style.marginRight)+num(style.paddingRight)+(has("boxpad")?.3:0))
        let box={w:0,ops:[]}
        if(node.text!==undefined){
            let font=has("mathnormal")?"Math-Italic":has("boldsymbol")?"Math-BoldItalic":has("mathit")?"Main-Italic":
                has("mathbf")?"Main-Bold":has("amsrm")?"AMS-Regular":has("mathbb")?"AMS-Regular":
                has("mathcal")?"Caligraphic-Regular":has("large-op")?"Size2-Regular":has("small-op")?"Size1-Regular":"Main-Regular"
            for(const ch of node.text){
                const glyph=folioMetrics[font][ch.codePointAt(0)]
                if(!glyph)throw Error()
                box.ops.push([box.w,0,em,font,ch])
                box.w+=glyph[4]*em
            }
            box.w+=(node.italic||0)*em
        }else if(has("nulldelimiter"))box.w=em*.12
        else if(has("vlist-t")){
            const list=node.children[0].children[0].children
            let stack=[]
            for(const row of list){
                const [strut,inner]=row.children
                if(!inner||row.children.length!==2||!strut.classes.includes("pstrut"))throw Error()
                const offset=em*(num(row.style.top)+num(strut.style.height))
                if(inner.classes.includes("frac-line")||inner.classes.includes("fbox")){
                    stack.push({inner,offset})
                    continue
                }
                const child=build(inner,em)
                const start=num(row.style.marginLeft)*em
                const width=child.w+start+num(row.style.marginRight)*em
                box.w=Math.max(box.w,width)
                stack.push({child,start,width,offset})
            }
            for(const row of stack){
                if(row.child)box.ops.push(...move(row.child,row.start+(center?(box.w-row.width)/2:0),row.offset))
                else{
                    const border=row.inner.style
                    const thickness=(num(border.borderBottomWidth)||num(border.borderWidth)||.04)*em
                    const height=num(border.height)*em
                    box.ops.push([0,row.offset,thickness,height?"box":"line",box.w,height])
                }
            }
        }else{
            if(!node.children)throw Error()
            for(const child of node.children){
                const value=build(child,em,has("mfrac"))
                box.ops.push(...move(value,box.w,0))
                box.w+=value.w
            }
        }
        if(left||style.top)move(box,left,num(style.top)*em)
        box.w+=left+right
        return box
    }
    const result=build(root,1)
    return JSON.stringify([result.w,root.height,root.depth,result.ops])
}
