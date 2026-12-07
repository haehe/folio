import { useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { plugins } from '../core'
import { expandSnippet, indentSubtree, latexSnippets, mathEnvironment, newRow, parseRows, rowsToBody, subtreeEnd } from './outline'
import type { OutlineRow, TabStop } from './outline'
import { MarkdownContent } from './MarkdownContent'

interface Props {
  initial: string
  onChange: (body: string) => void
  suggestions: string[]
}
export function OutlineEditor({ initial, onChange, suggestions }: Props) {
  const [rows, setRows] = useState(() => parseRows(initial))
  const [folded, setFolded] = useState<Set<string>>(new Set())
  const [focus, setFocus] = useState('')
  const [caret, setCaret] = useState(0)
  const [highlight, setHighlight] = useState(0)
  const refs = useRef(new Map<string, HTMLTextAreaElement>())
  const tabStops = useRef<{ row: string; stops: TabStop[] }>({ row: '', stops: [] })
  const commit = (next: OutlineRow[]) => { setRows(next); onChange(rowsToBody(next)) }
  const select = (id: string, start: number, end = start) => queueMicrotask(() => {
    const field = refs.current.get(id)
    if (field) { field.focus(); field.setSelectionRange(start, end); setCaret(start) }
  })
  const replace = (i: number, from: number, to: number, value: string, cursor = from + value.length, end = cursor) => {
    const row = rows[i]
    const next = [...rows]
    next[i] = { ...row, text: row.text.slice(0, from) + value + row.text.slice(to) }
    commit(next); select(row.id, cursor, end)
  }
  const current = rows.find(row => row.id === focus)
  const prefix = current?.text.slice(0, caret) ?? ''
  const conceptMatch = /(?:\[\[([^\]\[]*)|(?:^|\s)#([\p{L}\p{N}_\-/]*))$/u.exec(prefix)
  const conceptQuery = conceptMatch?.[1] ?? conceptMatch?.[2] ?? ''
  const choices = conceptMatch ? [...new Set(suggestions)].filter(s => s.toLocaleLowerCase().includes(conceptQuery.toLocaleLowerCase())).slice(0,6) : []
  function insertConcept(i: number, name: string) {
    const wiki = conceptMatch?.[1] !== undefined
    const start = caret - conceptQuery.length
    const end = wiki && rows[i].text.slice(caret, caret+2) === ']]' ? caret + 2 : caret
    replace(i, start, end, wiki ? name + ']]' : name + ' ')
    setHighlight(0)
  }
  const snippetOptions = [...plugins.snippets(), ...latexSnippets]
  function keyboard(e: KeyboardEvent<HTMLTextAreaElement>, i: number) {
    if (e.nativeEvent.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey) return
    const row = rows[i], field = e.currentTarget, from = field.selectionStart, to = field.selectionEnd
    const left = row.text.slice(0,from)
    const math = mathEnvironment(rows.slice(0,i).map(r=>r.text).join('\n') + '\n' + left)
    if (choices.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault(); setHighlight((highlight + (e.key === 'ArrowDown' ? 1 : choices.length - 1)) % choices.length); return
    }
    if (choices.length && !e.shiftKey && (e.key === 'Enter' || e.key === 'Tab')) {
      e.preventDefault(); insertConcept(i, choices[highlight % choices.length]); return
    }
    if (e.key === 'Tab') {
      e.preventDefault()
      const snippet = math && !e.shiftKey && snippetOptions.find(s => left.endsWith(s.trigger) && !/[a-zA-Z]/.test(left.charAt(left.length - s.trigger.length - 1)))
      if (snippet) {
        let start = from - snippet.trigger.length
        if (left[start - 1] === '\\' && snippet.expansion.startsWith('\\')) start--
        const result = expandSnippet(snippet.expansion)
        const stops = result.stops.map(s => ({start:start+s.start, end:start+s.end}))
        const first = stops.shift()
        tabStops.current = { row: row.id, stops }
        replace(i,start,to,result.text,first?.start ?? start+result.text.length,first?.end)
      } else if (!e.shiftKey && tabStops.current.row === row.id && tabStops.current.stops.length) {
        const stop = tabStops.current.stops.shift()!
        select(row.id,stop.start,stop.end)
      } else commit(indentSubtree(rows,i,e.shiftKey))
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      const next = [...rows], newBlock = newRow(row.text.slice(to),row.depth,e.shiftKey ? '' : row.marker || '- ')
      next[i] = { ...row, text:left }
      next.splice(i+1,0,newBlock)
      commit(next); select(newBlock.id,0); return
    }
    if (e.key === 'Backspace' && from === 0 && to === 0 && i > 0) {
      e.preventDefault()
      if (row.depth > 0) { commit(indentSubtree(rows,i,true)); return }
      const prev = rows[i-1], next = [...rows]
      next.splice(i-1,2,{ ...prev, text:prev.text+row.text })
      commit(next); select(prev.id,prev.text.length); return
    }
    if (e.key === '$' && left.endsWith('$') && row.text[from] === '$' && !left.endsWith('$$') && mathEnvironment(left.slice(0,-1)) === '') {
      e.preventDefault(); replace(i,from,to,'$$',from+1); return
    }
    if (from === to && '$)]}'.includes(e.key) && row.text[from] === e.key && (math || e.key !== '$')) {
      e.preventDefault(); select(row.id,from+1); return
    }
    const pair = e.key === '$' ? '$' : math ? ({ '(':')', '[':']', '{':'}' } as Record<string,string>)[e.key] : undefined
    if (pair && left[left.length-1] !== '\\') { e.preventDefault(); replace(i,from,to,e.key+row.text.slice(from,to)+pair,from+1,to+1) }
  }
  let hidden = Infinity
  return <div className="en-outline">{rows.map((row,i) => {
    if (row.depth > hidden) return null
    hidden = Infinity
    const children = subtreeEnd(rows,i) > i+1, collapsed = folded.has(row.id)
    if (children && collapsed) hidden = row.depth
    return <div key={row.id} className="en-outline-row" style={{paddingInlineStart:Math.min(row.depth,16)*17}}>
      {children ? <button type="button" className="en-fold" aria-label={collapsed ? '展开子块' : '折叠子块'} aria-expanded={!collapsed} onClick={()=>setFolded(prev=>{const next=new Set(prev); if(collapsed) next.delete(row.id); else next.add(row.id); return next})}>{collapsed ? <ChevronRight size={13}/> : <ChevronDown size={13}/>}</button> : <span className="en-dot" aria-hidden="true">•</span>}
      <div className="en-row-main">
        <textarea aria-label={'第 '+(i+1)+' 个大纲块'} placeholder={i === 0 ? '写下想法、摘录或公式…' : '继续写…'} rows={1} value={row.text}
          ref={el=>{if(el) refs.current.set(row.id,el); else refs.current.delete(row.id)}}
          onFocus={e=>{setFocus(row.id); setCaret(e.target.selectionStart)}}
          onSelect={e=>setCaret(e.currentTarget.selectionStart)}
          onBlur={()=>setFocus('')}
          onChange={e=>{
            const value = e.target.value
            const next = [...rows]
            const lines = value.split('\n')
            next.splice(i,1,{...row,text:lines[0]},...lines.slice(1).map(line=>{const parsed=parseRows(line)[0]; return {...parsed,depth:row.depth+parsed.depth}}))
            const stops = tabStops.current
            const pos=e.target.selectionStart, delta=value.length-row.text.length
            if(stops.row===row.id) stops.stops=stops.stops.map(s=>s.start>=pos-delta?{start:s.start+delta,end:s.end+delta}:s)
            commit(next); setCaret(pos); setHighlight(0)
            if(lines.length>1) {const before=value.slice(0,pos).split('\n'); select(next[i+before.length-1].id,before[before.length-1].length)}
          }}
          onKeyDown={e=>keyboard(e,i)} />
        {row.id===focus && choices.length>0 && <div className="en-complete" role="listbox" aria-label="概念联想">{choices.map((name,n)=><button role="option" aria-selected={n===highlight%choices.length} type="button" key={name} onMouseDown={e=>e.preventDefault()} onClick={()=>insertConcept(i,name)}>{name}</button>)}</div>}
      </div>
    </div>
  })}
  {rows.some(r=>r.text.includes('$') || r.text.includes('![')) && <div className="en-live-preview"><div className="en-field-label">实时预览</div><MarkdownContent text={rowsToBody(rows)}/></div>}
  </div>
}
