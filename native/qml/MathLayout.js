// Local KaTeX produces the same node tree as the web editor. Return a compact
// paint list in ems. Unsupported structures fall back as an entire expression.
// Syntax errors return ["error"] so the native renderer can paint the raw
// source in red, like KaTeX's .katex-error.
function typeset(source,display) {
    let root
    try{
        root=katex.__renderToDomTree(source,{output:"html",displayMode:display,
            trust:false,throwOnError:true,strict:"ignore",maxSize:40,maxExpand:300})
    }catch(e){return JSON.stringify(["error"])}
    const sizes=[0,.5,.6,.7,.8,.9,1,1.2,1.44,1.728,2.074,2.488]
    let visits=0
    const num=v=>v?parseFloat(v):0
    function move(box,x,y) {
        if(!x&&!y)return
        for(const cmd of box.ops){cmd[0]+=x;cmd[1]+=y}
        box.top+=y;box.bottom+=y
    }
    // Fraction stack in the spirit of the Electron derivation chips: numerator
    // and denominator stay at text size (minus signs match normal size), are
    // centred over a bar as wide as the wider side, and sit close to the bar.
    function fraction(list,em,left,right,style){
        let bar=null,rows=[]
        for(const row of list){
            const [strut,inner]=row.children||[]
            if(!inner||!strut||!strut.classes||!strut.classes.includes("pstrut"))throw Error()
            const offset=em*(num(row.style.top)+num(strut.style.height))
            if((inner.classes||[]).includes("frac-line")){bar=inner;continue}
            if((inner.classes||[]).includes("fbox"))throw Error()
            const child=build(inner,em,false,true)
            rows.push({child,offset,marginLeft:num(row.style.marginLeft)*em,marginRight:num(row.style.marginRight)*em})
        }
        if(rows.length!==2)throw Error()
        rows.sort((a,b)=>a.offset-b.offset)
        const n=rows[0],d=rows[1]
        const wN=n.child.w+n.marginLeft+n.marginRight,wD=d.child.w+d.marginLeft+d.marginRight
        const w=Math.max(wN,wD)
        const thickness=bar?(num(bar.style.borderBottomWidth)||num(bar.style.borderWidth)||.04)*em:0
        const barMid=-.25*em
        const gap=Math.max(.12*em,thickness*1.6)
        const barTop=barMid-thickness/2,barBottom=barMid+thickness/2
        const yN=barTop-gap-Math.max(0,n.child.bottom)
        const yD=barBottom+gap+Math.max(0,-d.child.top)
        const box={w:w,ops:[],top:0,bottom:0}
        move(n.child,(w-wN)/2+n.marginLeft,yN)
        box.ops.push(...n.child.ops)
        if(bar)box.ops.push([0,barBottom,thickness,"line",w])
        move(d.child,(w-wD)/2+d.marginLeft,yD)
        box.ops.push(...d.child.ops)
        box.top=Math.min(n.child.top,bar?barTop:0,d.child.top)
        box.bottom=Math.max(n.child.bottom,bar?barBottom:0,d.child.bottom)
        if(left||style.top)move(box,left,num(style.top)*em)
        box.w+=left+right
        return box
    }
    function build(node,em,center=false,plain=false){
        if(++visits>3500)throw Error()
        const cl=node.classes||[],has=name=>cl.includes(name),style=node.style||{}
        if(has("strut")||has("pstrut")||has("vlist-s"))return {w:0,ops:[],top:0,bottom:0}
        if(has("stretchy")&&!has("fbox")||has("svg-align")||has("lap")||has("mtable")||
            has("accent")||has("sqrt")||has("delimsizing")||has("llap")||has("rlap")||
            has("op-limits")||has("overline")||has("underline")||has("sizing")&&!cl.some(s=>/^size\d+$/.test(s)))throw Error()
        if(has("sizing")){
            const from=cl.find(s=>s.startsWith("reset-size"))
            const to=cl.find(s=>/^size\d+$/.test(s))
            // `plain` marks a fraction row: skip KaTeX's script-size shrink so
            // the numerator/denominator (and their minus signs) keep full size.
            if(!(plain&&from==="reset-size6"&&to==="size3"))em*=sizes[+to.slice(4)]/sizes[+from.slice(10)]
        }
        let left=em*(num(style.marginLeft)+num(style.paddingLeft)+(has("boxpad")?.3:0))
        let right=em*(num(style.marginRight)+num(style.paddingRight)+(has("boxpad")?.3:0))
        let box={w:0,ops:[],top:0,bottom:0}
        if(node.text!==undefined){
            let font=has("mathnormal")?"Math-Italic":has("boldsymbol")?"Math-BoldItalic":has("mathit")?"Main-Italic":
                has("mathbf")?"Main-Bold":has("amsrm")?"AMS-Regular":has("mathbb")?"AMS-Regular":
                has("mathcal")?"Caligraphic-Regular":has("large-op")?"Size2-Regular":has("small-op")?"Size1-Regular":"Main-Regular"
            for(const ch of node.text){
                const glyph=folioMetrics[font][ch.codePointAt(0)]
                if(!glyph)throw Error()
                box.ops.push([box.w,0,em,font,ch])
                box.top=Math.min(box.top,-glyph[1]*em)
                box.bottom=Math.max(box.bottom,glyph[0]*em)
                box.w+=glyph[4]*em
            }
            box.w+=(node.italic||0)*em
        }else if(has("nulldelimiter"))box.w=em*.12
        else if(has("vlist-t")){
            const list=node.children[0].children[0].children
            if(center)return fraction(list,em,left,right,style)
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
                if(row.child){
                    move(row.child,row.start,row.offset)
                    box.ops.push(...row.child.ops)
                    box.top=Math.min(box.top,row.child.top)
                    box.bottom=Math.max(box.bottom,row.child.bottom)
                }else{
                    const border=row.inner.style
                    const thickness=(num(border.borderBottomWidth)||num(border.borderWidth)||.04)*em
                    const height=num(border.height)*em
                    box.ops.push([0,row.offset,thickness,height?"box":"line",box.w,height])
                    box.top=Math.min(box.top,row.offset-(height||thickness))
                    box.bottom=Math.max(box.bottom,row.offset)
                }
            }
        }else{
            if(!node.children)throw Error()
            for(const child of node.children){
                const value=build(child,em,has("mfrac"))
                move(value,box.w,0)
                box.ops.push(...value.ops)
                box.w+=value.w
                box.top=Math.min(box.top,value.top)
                box.bottom=Math.max(box.bottom,value.bottom)
            }
        }
        if(left||style.top)move(box,left,num(style.top)*em)
        box.w+=left+right
        return box
    }
    const result=build(root,1)
    return JSON.stringify([result.w,Math.max(0,-result.top),Math.max(0,result.bottom),result.ops])
}
