// MathJax 3.2.2 fallback, compiled for QuickJS. Only the packages imported
// below are enabled. No DOM, network, autoload, HTML or file access.
import {mathjax} from 'mathjax-full/js/mathjax.js'
import {TeX} from 'mathjax-full/js/input/tex.js'
import {SVG} from 'mathjax-full/js/output/svg.js'
import {liteAdaptor} from 'mathjax-full/js/adaptors/liteAdaptor.js'
import {RegisterHTMLHandler} from 'mathjax-full/js/handlers/html.js'
import 'mathjax-full/js/input/tex/base/BaseConfiguration.js'
import 'mathjax-full/js/input/tex/ams/AmsConfiguration.js'
import 'mathjax-full/js/input/tex/boldsymbol/BoldsymbolConfiguration.js'
import 'mathjax-full/js/input/tex/newcommand/NewcommandConfiguration.js'
import 'mathjax-full/js/input/tex/textmacros/TextMacrosConfiguration.js'

const adaptor=liteAdaptor()
RegisterHTMLHandler(adaptor)
const output=new SVG({fontCache:'none'})
globalThis.folioSvg=(source,display)=>{
    // Do not share user-defined macros, labels or counters between notes.
    const input=new TeX({packages:['base','ams','boldsymbol','newcommand','textmacros'],
        maxBuffer:8192,maxMacros:300,formatError:(_jax,error)=>{throw error}})
    const doc=mathjax.document('',{InputJax:input,OutputJax:output})
    const node=doc.convert(source,{display})
    const svg=adaptor.innerHTML(node)
    if(!svg.startsWith('<svg ') || /<merror|data-mml-node="merror"|href=|<image|<script|<foreignObject/i.test(svg))return ''
    // Qt SVG Tiny skips nested svg viewports. MathJax uses those to
    // position repeated glyphs for stretchy braces, arrows and delimiters.
    return svg.replace(/<svg (?!style=)([^>]+)>([^]*?)<\/svg>/g,(_,attrs,content)=>{
        const attr=name=>attrs.match(new RegExp('(?:^| )'+name+'="([^"]+)"'))?.[1]
        const [left,top,width,height]=attr('viewBox').split(' ').map(Number)
        const x=+attr('x'),y=+attr('y'),w=+attr('width'),h=+attr('height')
        if(![x,y,w,h,left,top,width,height].every(Number.isFinite)||width<=0||height<=0)throw Error()
        return '<g transform="translate(' + x + ',' + y + ') scale('+(w/width)+','+(h/height)+') translate('+(-left)+','+(-top)+')">'+content+'</g>'
    })
}
