// Trusted, statically bundled plugins use the original registry and disposers.
// A renderer returns plain text plus a role. QML owns the visual tree.
import {plugins,clipSource} from '../../src/core/plugins'
import {parseWorkspace} from '../../src/core/markdown'
import {pickLatestRelease,compareSemver} from '../../src/core/releases'

let stop:undefined|(()=>void), edits=0
const install=(enabled:boolean)=>{
  if(!enabled){stop?.();stop=undefined}
  if(enabled&&!stop)stop=plugins.use({id:'native.study',activate(api){
    const stats=(ctx:any)=>{
      const ws=ctx.workspace
      const items=ws.documents.find(d=>d.id===ctx.documentId)?.items??[]
      const text=items.map(p=>ws.segments[p.segmentId]?.body||'').join('')
      return items.length+' 个碎片  ·  '+Array.from(text.replace(/\s/g,'')).length+' 字  ·  本次写入 '+edits+' 次'
    }
    const off=[
      api.on('document:saved',()=>edits++),
      api.registerAction('command',{id:'stats',title:'本文统计',run:stats as any}),
      api.registerAction('toolbar',{id:'count',title:'统计',run:stats as any}),
      api.registerAction('contextMenu',{id:'copy',title:'复制双链',run:((c:any)=>({copy:'[['+c.workspace.segments[c.segmentId].title+']]'})) as any}),
      api.registerPanel({id:'stats',title:'写作统计',mount:((_:any,c:any)=>stats(c)) as any}),
      api.registerRenderer({id:'quote',match:t=>t.startsWith('> '),render:((t:string)=>({quote:true,text:t.slice(2)})) as any}),
      api.registerSnippet({trigger:'avg',expansion:'\\bar{$1}'}),
      api.registerTheme({id:'ink',title:'青墨',colors:{mint:'#478674',blue:'#4984b8'}})
    ]
    return ()=>off.reverse().forEach(f=>f())
  }})
  const actions=(slot:any)=>plugins.actions(slot).map(({id,title})=>({id,title}))
  return {command:actions('command'),toolbar:actions('toolbar'),contextMenu:actions('contextMenu'),
    panels:plugins.panels().map(({id,title})=>({id,title})),themes:plugins.themes(),snippets:plugins.snippets()}
}
function invokePlugin(slot:any,id:string,files:any,documentId:string,segmentId?:string){
  if(!['panel','contextMenu','command','toolbar'].includes(slot))return null
  const context={workspace:parseWorkspace(files),documentId,segmentId}
  if(slot==='contextMenu'&&(!segmentId||!Object.prototype.hasOwnProperty.call(context.workspace.segments,segmentId)))return null
  if(slot==='panel')return plugins.panels().find(p=>p.id===id)?.mount(null as any,context)
  return plugins.actions(slot).find(p=>p.id===id)?.run(context)
}
function pluginRender(body:string){return plugins.renderers().find(r=>r.match(body))?.render(body)??null}
function releaseInfo(list:any[],preview:boolean,currentVersion?:string){
  const cur=(typeof currentVersion==='string'&&currentVersion.trim())?currentVersion.trim():'1.0.0'
  const result=pickLatestRelease(list,{allowPrerelease:preview})
  if(!result)return null
  // Use exactly the selected release. Never accept an asset from another tag,
  // a draft, or an ambiguous second entry for the same version.
  const matches=list.filter(r=>pickLatestRelease([r],{allowPrerelease:preview})?.version===result.version)
  const source=matches.length===1?matches[0]?.assets:null
  const assets=Array.isArray(source)?source.filter(a=>typeof a?.name==='string'&&a.name.length<=200&&
    /^[A-Za-z0-9][A-Za-z0-9._ -]*$/.test(a.name)&&Number.isSafeInteger(a.size)&&a.size>0&&
    typeof a.digest==='string'&&/^sha256:[0-9a-f]{64}$/i.test(a.digest))
    .map(a=>({
      name:a.name,
      size:a.size,
      sha256:a.digest.slice(7).toLowerCase(),
      url:(typeof a.browser_download_url==='string'&&a.browser_download_url.startsWith('https://'))?a.browser_download_url:''
    })):[]
  return {...result,newer:compareSemver(result.version,cur)>0,assets}
}
export const extensions={install,invokePlugin,pluginRender,releaseInfo,clipSource,emitPlugin:(name:any,data:any)=>{plugins.emit(name,data);return true}}
