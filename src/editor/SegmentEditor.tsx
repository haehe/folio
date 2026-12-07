import { useEffect, useRef, useState } from 'react'
import { Check, FileText, ImagePlus, Link2, ListTree, Sigma, X } from 'lucide-react'
import type { BubbleColor, SegmentDraft } from '../core'
import { archiveAsset, imageMarkdown } from './assets'
import { OutlineEditor } from './OutlineEditor'
import './editor.css'

const colors: {key:BubbleColor; title:string; value:string}[]=[
  {key:'mint',title:'竹青',value:'#c7d3b8'}, {key:'sand',title:'古宣',value:'#e5d9b8'},
  {key:'lavender',title:'烟紫',value:'#d3c9dd'}, {key:'blue',title:'花青',value:'#bfd3dc'},
  {key:'rose',title:'淡朱磦',value:'#e3c4b8'}, {key:'peach',title:'淡赭',value:'#e0cab0'},
]
export interface SegmentEditorProps {
  initial?: Partial<SegmentDraft>
  editing?: boolean
  contextName?: string
  referenceCount?: number
  suggestions?: string[]
  onSave:(draft:SegmentDraft)=>void
  onLiveChange?:(draft:SegmentDraft)=>void
  onClose:()=>void
}
export function SegmentEditor({ initial, editing = false, contextName, referenceCount = 0, suggestions = [], onSave, onLiveChange, onClose }:SegmentEditorProps) {
  const [draft,setDraft]=useState<SegmentDraft>(()=>({title:'',body:'',kind:'text',tags:[],color:'mint',...initial}))
  const [tagField,setTagField]=useState((initial?.tags ?? []).map(s=>'#'+s).join(' '))
  const latest=useRef(draft)
  const manualKind=useRef(!!initial?.kind)
  const [revision,setRevision]=useState(0)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [formulaHelp,setFormulaHelp]=useState(false)
  const [palette,setPalette]=useState(false)
  const picker=useRef<HTMLInputElement>(null)
  const title=useRef<HTMLInputElement>(null)
  const dialog=useRef<HTMLDivElement>(null)
  const live=useRef(true)
  const previouslyFocused=useRef(document.activeElement as HTMLElement | null)
  useEffect(()=>{
    live.current=true
    title.current?.focus()
    return ()=>{live.current=false; previouslyFocused.current?.focus()}
  },[])
  function update(patch:Partial<SegmentDraft>) {
    const next={...latest.current,...patch}
    if (patch.body !== undefined && !manualKind.current && !patch.kind) {
      const first = patch.body.trimStart().replace(/^[-*+]\s+/, '')
      next.kind = first.startsWith('![') ? 'image' : first.startsWith('$') ? 'formula' : 'text'
    }
    latest.current=next
    setDraft(next)
    if(editing && next.title.trim()) onLiveChange?.(next)
  }
  async function attach(file?:File) {
    if(!file || busy) return
    if(!/^image\/(png|jpeg|webp|gif|avif|bmp|svg\+xml)$/.test(file.type)) {setError('请选择 PNG、JPG、WebP 或 SVG 等图片文件'); return}
    setBusy(true); setError('')
    try {
      const path=await archiveAsset(file,file.name || '粘贴图片.png')
      if(!live.current) return
      const body=(latest.current.body ?? '').trimEnd()
      update({body:(body ? body+'\n' : '')+'- '+imageMarkdown(path,file.name || '粘贴图片'),kind:latest.current.kind==='text' && !body?'image':latest.current.kind})
      setRevision(n=>n+1)
    } catch(e) {if(live.current) setError(e instanceof Error?e.message:'图片归档失败')}
    finally {if(live.current) setBusy(false)}
  }
  function save() {
    if(!draft.title.trim()) {setError('请先为这条碎片拟一个标题'); title.current?.focus(); return}
    onSave({...draft,title:draft.title.trim()})
  }
  const source=draft.source
  return <div className="en-overlay" onMouseDown={e=>{if(e.target===e.currentTarget && editing && onLiveChange) onClose()}}>
    <div className="en-dialog" role="dialog" aria-modal="true" aria-labelledby="en-edit-heading" ref={dialog}
      onPaste={e=>{const file=Array.from(e.clipboardData.files).find(f=>f.type.startsWith('image/')); if(file){e.preventDefault(); void attach(file)}}}
      onKeyDown={e=>{
        if(e.nativeEvent.isComposing) return
        if(e.key==='Escape') {e.stopPropagation(); onClose()}
        if(e.key==='Enter' && (e.ctrlKey || e.metaKey)) {e.preventDefault(); if(!busy) save()}
        if(e.key==='Tab'){
          const items=Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not([hidden]),textarea,[tabindex="0"]') ?? []).filter(el=>el.getClientRects().length)
          if(e.shiftKey && document.activeElement===items[0]) {e.preventDefault(); items.at(-1)?.focus()}
          else if(!e.shiftKey && document.activeElement===items.at(-1)){e.preventDefault(); items[0]?.focus()}
        }
      }}>
      <header className="en-head">
        <div className="en-head-symbol"><ListTree size={21}/></div>
        <div><h2 id="en-edit-heading">{editing ? '编辑碎片' : '新建碎片'}</h2>{contextName && <div className="en-context">{contextName}</div>}</div>
        <button type="button" className="en-icon en-head-close" aria-label="关闭编辑器" onClick={onClose}><X size={19}/></button>
      </header>
      <div className="en-fields">
        {editing && referenceCount>0 && <div className="en-sync"><Link2 size={14}/>源片段的修改将同步到 {referenceCount} 处引用。</div>}
        {source && <div className="en-source"><FileText size={14}/>{source.label || source.path.split('/').pop()}{source.page ? ' · 第 '+source.page+' 页' : ''}</div>}
        <label className="en-field-label" htmlFor="en-title">碎片标题</label>
        <input ref={title} id="en-title" className="en-title" value={draft.title} onChange={e=>{setError(''); update({title:e.target.value})}} placeholder="用自己的话概括这个想法" autoComplete="off"/>
        <div className="en-tools"><span className="en-field-label">大纲内容</span><div>
          <select className="en-kind" aria-label="碎片类型" value={draft.kind || 'text'} onChange={e=>{manualKind.current=true;update({kind:e.target.value as SegmentDraft['kind']})}}>
            <option value="text">思考笔记</option><option value="formula">公式推导</option><option value="excerpt">阅读摘录</option><option value="image">图像资料</option>
          </select>
          <button className="en-icon" type="button" title="公式快捷片段" aria-label="公式快捷片段" aria-expanded={formulaHelp} onClick={()=>setFormulaHelp(v=>!v)}><Sigma size={16}/></button>
          <button className="en-icon" type="button" title="添加图片" aria-label="添加图片" disabled={busy} onClick={()=>picker.current?.click()}><ImagePlus size={16}/></button>
        </div></div>
        {formulaHelp && <div className="en-help">用 $…$ 输入行内公式，$$…$$ 输入独立公式。在公式中输入 frac、sqrt、int、sum、alpha、sub 或 matrix，再按 Tab 展开。继续按 Tab 可跳至下一个参数。</div>}
        <input type="file" hidden accept="image/*" ref={picker} onChange={e=>{void attach(e.target.files?.[0]); e.target.value=''}}/>
        <OutlineEditor initial={draft.body ?? ''} key={revision} suggestions={suggestions} onChange={body=>update({body})}/>
        <div className="en-kbd-hint"><kbd>Enter</kbd> 新建块 <span>·</span> <kbd>Tab</kbd> 缩进 <span>·</span> <kbd>Shift Tab</kbd> 减少缩进</div>
        <label className="en-field-label" htmlFor="en-tag">标签</label>
        <input className="en-tag-input" id="en-tag" placeholder="#标签　#学科/主题" value={tagField} onChange={e=>{setTagField(e.target.value); update({tags:[...new Set(e.target.value.split(/[\s,#，]+/).filter(Boolean))]})}}/>
        {error && <div className="en-error" role="alert">{error}</div>}
      </div>
      <footer className="en-footer"><div className="en-color-wrap"><button className="en-color-current" type="button" onClick={()=>setPalette(v=>!v)} aria-expanded={palette}><i style={{background:colors.find(c=>c.key===draft.color)?.value}}/>碎片颜色</button>
        {palette && <div className="en-color-options">{colors.map(c=><button key={c.key} type="button" title={c.title} aria-label={c.title} aria-pressed={c.key===draft.color} style={{background:c.value}} onClick={()=>{update({color:c.key}); setPalette(false)}}>{draft.color===c.key && <Check size={13}/>}</button>)}</div>}
      </div><button type="button" className="en-secondary" onClick={onClose}>{editing && onLiveChange ? '关闭' : '取消'}</button><button type="button" className="en-primary" disabled={busy} onClick={save}>{busy ? '正在归档…' : editing ? '完成编辑' : '创建碎片'}</button></footer>
    </div>
  </div>
}
