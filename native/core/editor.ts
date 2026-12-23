// No DOM, file, process, or network bindings. Only fixed exports are callable.
import * as terms from '../../src/editor/derivation'
import * as rows from '../../src/editor/outline'
import * as ime from '../../src/editor/latexIme'
import * as embed from '../../src/editor/derivationEmbed'
import {sanitizeConfig, DEFAULT_CONFIG, SHORTCUT_MATRIX} from '../../src/editor/derivationConfig'
import {anchorLine, slicePatch} from '../../src/core/slices'
import {extractRowContextWindow} from '../../src/core/rowRefContext'
import katex from 'katex'
let seq=0
globalThis.crypto={randomUUID:()=>Date.now().toString(36)+'-'+(++seq).toString(36)+'-'+Math.random().toString(36).slice(2)} as any
const noop=()=>{}
globalThis.console={log:noop,info:noop,warn:noop,error:noop,debug:noop} as any
function completion(prefix:string,force:boolean=false){
  if(!force&&!rows.mathEnvironment(prefix))return []
  const m=ime.detectLatexCommand(prefix)
  if(!m)return []
  return ime.filterLatexCandidates(m.query).map(c=>({command:c.command,name:c.name,template:c.template,preview:c.preview??c.template,at:m.start,...ime.completionFor(c)}))
}
function snippet(prefix:string){
  const s=[...plugins.snippets(),...rows.latexSnippets].find(s=>prefix.endsWith(s.trigger))
  if(!s)return null
  const {text,stops}=rows.expandSnippet(s.expansion)
  return {text,at:prefix.length-s.trigger.length,slots:stops.filter(t=>t.start<text.length)}
}
function lines(input:any[]){return Object.fromEntries(rows.assignBodyLines(input))}
function validate(latex:string){
  try{katex.renderToString(latex,{throwOnError:true,strict:false,trust:false,maxExpand:500});return ''}
  catch(e){return String(e.message).replace(/^KaTeX parse error: /,'')}
}
import {searchConceptCandidates,conceptSheetEntries} from '../../src/core/workspace'
function candidates(docs:any[],query:string){
  const segments=Object.create(null)
  const documents=docs.filter(d=>d.concept).map(d=>({id:d.id,title:d.title,kind:'concept',description:d.description,
    items:d.sheets.map((s:any)=>{segments[s.id]={...s,documentId:d.id};return {segmentId:s.id}})}))
  const q=query.trim(), [head,tail]=q.toLowerCase().split('#')
  let hits=searchConceptCandidates({documents,segments} as any,head)
  if(tail!==undefined)hits=hits.filter(h=>h.conceptTitle.toLowerCase()===head&&h.sheetTitle?.toLowerCase().includes(tail))
  const result:any[]=hits.slice()
  if(q&&!/[\[\]|]/.test(q)&&/^[^#]+(#[^#]+)?$/.test(q)&&!hits.some(h=>h.insertText.toLowerCase()===q.toLowerCase())){
    result.push({insertText:q,previewLines:[],create:tail!==undefined?'新建义项':'新建概念'})
  }
  return result
}
function related(list:any[],title:string,sheet:string){
  const segments=Object.fromEntries(list.map(s=>[s.id,s]))
  return conceptSheetEntries({segments,documents:[]} as any,title,sheet||undefined).map(s=>({...s,body:s.body.slice(0,160)}))
}
// Keep empty paragraphs and original whitespace for existing Markdown. The original
// block parser consumes annotated display equations as multiline runs; isolate them.
function parseBody(body:string,marks:any[]){
  const source=body.split('\n'),result:any[]=[]
  const listFence=(s:string)=>s.trim().replace(/^([-*+]|\d+\.)[ \t]+/,"")
  const tableRow=/^\s*\|.*\|\s*$/
  const tableSep=/^\s*\|\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|\s*$/
  for(let line=0;line<source.length;){
    const start=line, raw=source[line++]
    const m=raw.match(/^(\s*)([-*+]\s+|\d+\.\s+)?(.*)$/)!
    let text=m[3]
    let marker=m[2]||''
    if(/^\s*(∎\s*)?\$\$/.test(text)&&!terms.isWholeLineFormula(text)){
      const end=source.findIndex((s,i)=>i>=line&&s.includes('$$'))
      if(end>=line){text+='\n'+source.slice(line,end+1).join('\n');line=end+1}
    }
    // GFM 表格（首行表头 + 分隔行 | --- | 及其后数据行）合并为一个多行大纲块，
    // 与推导/代码围栏一样保持整表完整；保留大纲缩进，列表标记不进入表格正文。
    if(tableRow.test(text)&&line<source.length&&tableSep.test(source[line])){
      const parts=[text.trim()]
      while(line<source.length&&tableRow.test(source[line]))parts.push(source[line++].trim())
      text=parts.join('\n')
      marker=''
    }
    // 代码围栏（""" … """）同样合并为一个多行大纲块，重开后保持为完整的代码块；
    // 未闭合的围栏保留原样逐行处理，不吞掉后续内容。
    // 旧版本写入的围栏可能带列表标记（"- \"\"\""、"- :::"）或缩进，首尾围栏行规整为无标记无缩进围栏。
    if(/^\s*"""[ \t]*$/.test(text)){
      const fence=text.trim(),parts=[fence]
      let end=line,closed=false
      while(end<source.length){
        const next=source[end++],bare=listFence(next)
        parts.push(bare===fence?fence:next)
        if(bare===fence){closed=true;break}
      }
      if(closed){text=parts.join('\n');line=end;marker=''}
    }
    // 推导围栏（::: … :::）与代码围栏一致，合并为一个多行大纲块；旧版带列表标记（"- :::"）或缩进的读取时规整。
    if(/^\s*(?::::+|：：：+)[ \t]*$/.test(text)){
      const fence=text.trim(),parts=[fence]
      let end=line,closed=false
      while(end<source.length){
        const next=source[end++],bare=listFence(next)
        parts.push(bare===fence?fence:next)
        if(bare===fence){closed=true;break}
      }
      if(closed){text=parts.join('\n');line=end;marker=''}
    }
    const depth=Math.ceil(m[1].replace(/\t/g,'  ').length/2)
    result.push({...rows.newRow(text,depth,marker,start),indent:m[1],originalDepth:depth,
      mode:marks.find(b=>b.line===start)?.mode})
  }
  return result
}
function serialize(input:any[]){
  const lines=rows.assignBodyLines(input)
  const marks=input.filter(r=>r.mode).map(r=>({mode:r.mode,line:lines.get(r.id)!.start}))
  const body=input.map(r=>{
    const prefix=r.originalDepth===r.depth&&typeof r.indent==='string'&&
      Math.ceil(r.indent.replace(/\t/g,'  ').length/2)===r.depth?r.indent:'  '.repeat(Math.max(0,r.depth||0))
    return prefix+(r.marker||'')+r.text
  }).join('\n')
  return {marks,body}
}
// An inline formula may start a derivation. Preserve surrounding prose verbatim.
function readStep(row:any){
  const raw=row.text.trim()
  const s=raw.replace(/^∎\s*/,'')
  const hit=/\$\$([\s\S]+?)\$\$|(?<!\\)\$((?:\\.|[^$\n])+?)\$/.exec(s)
  if(!hit){
    if(s&&!s.startsWith('='))return null
    return {row,data:terms.parseDerivationRow(raw)}
  }
  const tail=s.slice(hit.index+hit[0].length)
  const note=tail.match(/^(.*?)\s*\/\/\s*(.*)$/s)
  const frame={left:s.slice(0,hit.index),right:note?note[1]:tail,delimiter:hit[1]===undefined?'$':'$$'}
  return {row,data:{latex:(hit[1]??hit[2]).trim(),note:note?.[2],done:raw.startsWith('∎')},frame}
}
function writeStep(item:any){
  const d=item.data,f=item.frame
  if(!f||(!f.left&&!f.right))return terms.formatDerivationRow(d)
  const note=d.note?.trim()?' // '+d.note.trim():''
  return (d.done?'∎ ':'')+f.left+f.delimiter+d.latex.trim()+f.delimiter+f.right+note
}
function chips(latex:string){
  const p=terms.tokenizeLatexTerms(latex)
  if(!p.canTokenize)return []
  return p.tokens.map((t,i)=>{
    const frac=terms.splitFrac(t.raw), sc=terms.parseScriptTerm(t.raw), w=terms.parseWrapperTerm(t.raw)
    const sub=(key:string,s:string)=>({key,items:terms.tokenizeLatexTerms(s).tokens})
    const inside=w?[sub('body',w.bodyLatex)]:frac?[sub('num',frac[0]),sub('den',frac[1])]:sc?
      [...(sc.sup?[sub('sup',sc.sup)]:[]),...(sc.sub?[sub('sub',sc.sub)]:[])]:[]
    return {...t,i,inside}
  })
}
function dropTerm(source:string,a:any,target:string,b:any,copy:boolean){
  const tok=chips(target)[b.index],part=a.part?{part:a.part,subTokenIndex:a.sub}:undefined
  const flipSign=!!a.alt&&terms.isCrossEqualsDrop(source,a.index,target,b.slot)
  if(!target.trim())return a.part==='den'?terms.reciprocalTermLatex(a.raw):a.raw
  if(b.part){
    if(!tok)return target
    if(b.part==='body'||copy){
      let expr=b.part==='body'?terms.insertTermIntoWrapperBody(tok.raw,a.raw,b.sub):
        b.part==='num'||b.part==='den'?terms.insertTermIntoFracPart(tok.raw,b.part,a.raw,b.sub):
        terms.insertTermIntoScriptPart(tok.raw,b.part,a.raw,b.sub)
      if(!expr||expr===tok.raw)return target
      const result=terms.replaceTokenRange(target,b.index,b.index,expr)
      if(copy)return result
      if(a.index===b.index||a.part)return target
      return terms.deleteTokenRange(result,a.index,a.index)
    }
    const frac=b.part==='num'||b.part==='den'
    if(part&&frac!==(a.part==='num'||a.part==='den'))return target
    return frac?terms.moveTermIntoFracPart(target,a.index,b.index,b.part,b.sub,part):
      terms.moveTermIntoScriptPart(target,a.index,b.index,b.part,b.sub,part)
  }
  if(copy)return terms.insertTermIntoLatex(target,a.part==='den'?terms.reciprocalTermLatex(a.raw):a.raw,b.slot,{flipSign})
  if(a.part==='num'||a.part==='den')return terms.moveFracSubTermOutSameRow(source,a.index,a.part,a.sub,b.slot).latex
  if(a.part==='sup'||a.part==='sub')return terms.moveScriptSubTermOutSameRow(source,a.index,a.part,a.sub,b.slot)
  if(a.part==='body'){
    const t=chips(source)[a.index],w=terms.parseWrapperTerm(t.raw)
    if(!w)return target
    const remaining=terms.deleteTokenRange(w.bodyLatex,a.sub,a.sub)
    const rebuilt=terms.rebuildWrapperTerm(w,remaining||'0')
    return terms.insertTermIntoLatex(terms.replaceTokenRange(source,a.index,a.index,rebuilt),a.raw,b.slot,{flipSign})
  }
  return terms.moveTermInLatex(source,a.index,b.slot,{flipSign})
}
import {canvas} from './canvas'
import {cleanAndValidateLatex} from '../../src/core/latexCleaner'
import {parseWorkspace,serializeWorkspace} from '../../src/core/markdown'
import {mergeWorkspaces,remapWorkspaceAssetPaths,collectWorkspaceAssetPaths} from '../../src/core/bundle'
function planBundle(left:any,right:any,paths:any,replace:boolean) {
  const incoming=parseWorkspace(right)
  const mapped=remapWorkspaceAssetPaths(incoming,paths)
  const info=replace?{workspace:mapped,addedDocs:mapped.documents.length,skippedDocs:0,updatedConcepts:0}:
    mergeWorkspaces(parseWorkspace(left),mapped)
  const {workspace,...stats}=info
  return {...stats,assets:collectWorkspaceAssetPaths(incoming),files:serializeWorkspace(workspace)}
}
import {addSchedule,updateSchedule,completeSchedule,snoozeSchedule,removeSchedule,addDeck,updateDeck,removeDeck,addFlashcard,updateFlashcard,rateFlashcard,removeFlashcard} from '../../src/core/workspace'
import {dueFlashcards,flashcardSummary,dueSchedules,sortSchedules,schedulePayload} from '../../src/core/studyTools'
function studyChange(data:any,name:string,args:any[]){
  const operations={addSchedule,updateSchedule,completeSchedule,snoozeSchedule,removeSchedule,addDeck,updateDeck,removeDeck,addFlashcard,updateFlashcard,rateFlashcard,removeFlashcard}
  if(!Object.prototype.hasOwnProperty.call(operations,name))throw Error('未知学习操作')
  if(name==='updateSchedule'){
    const patch=args[1]??{}
    for(const key of ['startAt','endAt']){
      if(key in patch&&!(key==='endAt'&&patch[key]==null)&&(!patch[key]||Number.isNaN(new Date(patch[key]).getTime())))
        throw Error('请选择有效的日程时间')
    }
  }
  if(name==='rateFlashcard'&&!['again','hard','good','easy'].includes(args[1]))throw Error('无效的评分')
  return operations[name](data,...args)
}
function studyView(data:any,vault:string){
  const cards=Object.values(data.flashcards||{}),decks=Object.values(data.flashcardDecks||{})
  const events=sortSchedules(Object.values(data.schedules||{}))
  return {summary:flashcardSummary(decks,cards),due:dueFlashcards(cards),decks,cards,events,
    reminders:dueSchedules(events),items:events.map(e=>schedulePayload(e,vault))}
}
import {handleConceptApiRequest} from '../../src/core/conceptApi'
function queryConcept(files:Record<string,string>,req:any){
  if(!['list','get','search'].includes(req.action))throw Error('Expected a read operation')
  return handleConceptApiRequest(parseWorkspace(files),req)
}
import {extensions} from './extensions'
import {plugins} from '../../src/core/plugins'
const actions={...extensions,queryConcept,studyChange,studyView,planBundle,cleanAndValidateLatex,...canvas,readStep,writeStep,parseBody,serialize,candidates,related,chips,dropTerm,...terms,...rows,...ime,...embed,sanitizeConfig,completion,snippet,validate,lines,
  contextWindow:(body:string,line:number,radius:number)=>extractRowContextWindow(body,line<0?undefined:line,radius),
  config:()=>DEFAULT_CONFIG,shortcuts:()=>SHORTCUT_MATRIX,count:()=>ime.LATEX_IME_CANDIDATES.length,
  anchor:(body:string,line:number)=>slicePatch({body},line).sliceAnchor,
  resolve:(body:string,anchor:any)=>anchorLine({body},anchor)}
globalThis.folioDispatch=(request:string)=>{
  const [name,args]=JSON.parse(request)
  if(!Object.prototype.hasOwnProperty.call(actions,name)||typeof actions[name]!=='function')throw Error('Unsupported operation')
  return JSON.stringify([actions[name](...args)])
}
