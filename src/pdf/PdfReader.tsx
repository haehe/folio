import { useEffect, useRef, useState } from 'react'
import type { DragEvent, PointerEvent } from 'react'
import { ArrowLeft, ArrowRight, BookOpen, Check, FilePlus2, FileText, GripVertical, Minus, Plus, Scan, Scissors, X } from 'lucide-react'
import { getDocument, GlobalWorkerOptions, TextLayer } from 'pdfjs-dist'
import type { PDFDocumentProxy, PDFDocumentLoadingTask, RenderTask } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { clipSource } from '../core'
import type { SegmentDraft, Source } from '../core'
import { archiveAsset, readLocalAsset } from '../editor/assets'
import './pdf.css'

GlobalWorkerOptions.workerSrc = workerUrl
type Rect = NonNullable<Source['rect']>
type Point = [number, number]
export const PDF_CLIP_MIME = 'application/x-chenxi-pdf-clip'
interface Props {
  source?: Source
  onSourceChange?: (source: Source) => void
  onClip: (draft: SegmentDraft) => void
  onClose: () => void
}
const within = (v: number) => Math.max(0, Math.min(1,v))
function rectBetween(a: Point,b: Point): Rect {return [Math.min(a[0],b[0]), Math.min(a[1],b[1]), Math.abs(a[0]-b[0]), Math.abs(a[1]-b[1])]}
function rectStyle(rect: Rect) {return {left:rect[0]*100+'%',top:rect[1]*100+'%',width:rect[2]*100+'%',height:rect[3]*100+'%'}}

export function PdfReader({ source, onSourceChange, onClip, onClose }: Props) {
  const [selected,setSelected]=useState<Source | undefined>(()=>source?.type==='pdf'?source:undefined)
  const [pdf,setPdf]=useState<PDFDocumentProxy>()
  const [page,setPage]=useState(source?.page ?? 1)
  const [pageInput,setPageInput]=useState(String(source?.page ?? 1))
  const [zoom,setZoom]=useState(1), [width,setWidth]=useState(410)
  const [crop,setCrop]=useState(false), [mark,setMark]=useState<Rect | undefined>(source?.rect)
  const [clip,setClip]=useState<SegmentDraft>()
  const [error,setError]=useState(''), [loading,setLoading]=useState(false)
  const [attaching,setAttaching]=useState(false), [rendered,setRendered]=useState(false)
  const [password,setPassword]=useState(''),[locked,setLocked]=useState(false)
  const passwordHandler=useRef<(value:string)=>void>(null)
  const [size,setSize]=useState({width:300,height:424})
  const viewport=useRef<HTMLDivElement>(null), stage=useRef<HTMLDivElement>(null)
  const surface=useRef<HTMLDivElement>(null), picker=useRef<HTMLInputElement>(null)
  const anchor=useRef<Point | null>(null), generation=useRef(0)
  const onSource=useRef(onSourceChange)
  onSource.current=onSourceChange
  const path=selected?.path
  const label=selected?.label || path?.split('/').pop()
  useEffect(()=>{
    if(source?.type==='pdf') {setSelected(source); setPage(source.page ?? 1); setMark(source.rect)}
  },[source?.path,source?.page,source?.rect?.join(','),source?.type])
  useEffect(()=>{setPageInput(String(page))},[page])
  useEffect(()=>{
    const el=viewport.current
    if(!el) return
    const observer=new ResizeObserver(entries=>setWidth(Math.max(120,Math.floor(entries[0].contentRect.width))))
    observer.observe(el)
    return ()=>observer.disconnect()
  },[path])
  useEffect(()=>{
    setPdf(undefined); setError(''); setLoading(!!path); setClip(undefined); setLocked(false); setPassword(''); setRendered(false)
    if(!path) return
    let disposed=false, task:PDFDocumentLoadingTask | undefined
    const base=new URL('pdf-resources/',document.baseURI).href
    readLocalAsset(path).then(bytes=>{
      if(disposed) return
      task=getDocument({data:new Uint8Array(bytes),isEvalSupported:false,cMapUrl:base+'cmaps/',cMapPacked:true,standardFontDataUrl:base+'standard_fonts/',useWorkerFetch:false})
      task.onPassword=(update: (value: string) => void) => {if(!disposed){passwordHandler.current=update; setLocked(true); setPassword(''); setLoading(false)}}
      return task.promise
    }).then(doc=>{
      if(disposed || !doc) return
      setPassword(''); setLocked(false); passwordHandler.current=null
      setPdf(doc); setLoading(false); setPage(p=>Math.max(1,Math.min(p,doc.numPages)))
    }).catch(e=>{if(!disposed){setLoading(false); setError('无法打开 PDF。'+(e instanceof Error?e.message:String(e)))}})
    return ()=>{disposed=true; if(task) void task.destroy().catch(()=>{}); passwordHandler.current=null}
  },[path])
  useEffect(()=>{
    generation.current++
    anchor.current=null; setClip(undefined); setRendered(false)
    if(!pdf || !surface.current) return
    let disposed=false, task:RenderTask | undefined, layer:TextLayer | undefined
    const container=surface.current
    container.replaceChildren()
    void (async()=>{
      try {
        const raw=await pdf.getPage(page)
        if(disposed) return
        const natural=raw.getViewport({scale:1})
        const view=raw.getViewport({scale:Math.min(4,width*zoom/natural.width)})
        const density=Math.min(window.devicePixelRatio || 1,2,4096/Math.max(view.width,view.height))
        const canvas=document.createElement('canvas')
        canvas.width=Math.max(1,Math.floor(view.width*density)); canvas.height=Math.max(1,Math.floor(view.height*density))
        canvas.style.width='100%'; canvas.style.height='100%'
        const context=canvas.getContext('2d')!
        const text=document.createElement('div')
        text.className='en-pdf-text'
        text.style.setProperty('--scale-factor',String(view.scale))
        setSize({width:view.width,height:view.height})
        container.replaceChildren(canvas,text)
        task=raw.render({canvasContext:context,viewport:view,transform:[density,0,0,density,0,0]})
        layer=new TextLayer({textContentSource:raw.streamTextContent(),container:text,viewport:view})
        await Promise.all([task.promise,layer.render()])
        if(!disposed) {setRendered(true); setError('')}
      } catch(e) {if(!disposed) setError('第 '+page+' 页读取失败。'+(e instanceof Error?e.message:''))}
    })()
    return ()=>{disposed=true; task?.cancel(); layer?.cancel(); container.replaceChildren()}
  },[pdf,page,zoom,width])
  useEffect(()=>{
    function selectionChanged() {
      const sel=window.getSelection(), el=stage.current
      if(!el || !selected || crop || !sel || !sel.rangeCount || sel.isCollapsed) return
      const range=sel.getRangeAt(0), value=sel.toString().trim()
      if(!value || !el.contains(range.commonAncestorContainer)) return
      const box=el.getBoundingClientRect(), selectedBox=range.getBoundingClientRect()
      const rect=rectBetween([within((selectedBox.left-box.left)/box.width),within((selectedBox.top-box.top)/box.height)],[within((selectedBox.right-box.left)/box.width),within((selectedBox.bottom-box.top)/box.height)])
      setClip(clipSource('pdf',{...selected,page,rect},{text:value}))
    }
    document.addEventListener('selectionchange',selectionChanged)
    return ()=>document.removeEventListener('selectionchange',selectionChanged)
  },[selected,page,crop])
  async function openFile(file?:File) {
    if(!file) return
    setError(''); setAttaching(true)
    try {
      const path=await archiveAsset(file,file.name)
      const next={type:'pdf' as const,path,label:file.name,page:1}
      setSelected(next); setPage(1); setMark(undefined); setCrop(false); setZoom(1); onSource.current?.(next)
    } catch(e) {setError(e instanceof Error ? e.message : '归档 PDF 失败')}
    finally {setAttaching(false)}
  }
  function navigate(n:number) {
    if(!pdf) return
    const dest=Math.max(1,Math.min(pdf.numPages,Math.trunc(n)||1))
    setPage(dest); setPageInput(String(dest)); setMark(undefined); setClip(undefined)
    if(selected) onSource.current?.({...selected,page:dest,rect:undefined})
    viewport.current?.scrollTo(0,0)
  }
  function position(e:PointerEvent) : Point {
    const box=e.currentTarget.getBoundingClientRect()
    return [within((e.clientX-box.left)/box.width),within((e.clientY-box.top)/box.height)]
  }
  async function finishCrop(e:PointerEvent<HTMLDivElement>) {
    if(!crop || !anchor.current || !selected || !rendered) return
    const rect=rectBetween(anchor.current,position(e))
    anchor.current=null
    if(e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    if(rect[2]*size.width<4 || rect[3]*size.height<4) {setMark(undefined); return}
    const canvas=surface.current?.querySelector('canvas')
    if(!canvas) return
    const output=document.createElement('canvas')
    output.width=Math.max(1,Math.round(canvas.width*rect[2])); output.height=Math.max(1,Math.round(canvas.height*rect[3]))
    output.getContext('2d')!.drawImage(canvas,canvas.width*rect[0],canvas.height*rect[1],canvas.width*rect[2],canvas.height*rect[3],0,0,output.width,output.height)
    const version=generation.current
    setMark(rect); setAttaching(true)
    try {
      const blob=await new Promise<Blob>((resolve,reject)=>output.toBlob(b=>b?resolve(b):reject(new Error('图像截取失败')),'image/png'))
      const imagePath=await archiveAsset(blob,'第'+page+'页摘图.png')
      if(generation.current===version) setClip(clipSource('pdf',{...selected,page,rect},{imagePath}))
    } catch(e) {setError(e instanceof Error?e.message:'图像摘录失败')}
    finally {setAttaching(false)}
  }
  function drag(e:DragEvent) {
    if(!clip) return
    e.dataTransfer.setData(PDF_CLIP_MIME,JSON.stringify(clip))
    e.dataTransfer.setData('text/plain',clip.body ?? '')
    e.dataTransfer.effectAllowed='copy'
  }
  return <aside className="en-reader" aria-label="PDF 阅读器">
    <header className="en-reader-head"><div className="en-reader-icon"><BookOpen size={19}/></div><div><span className="en-reader-kicker">PDF 阅读器</span><strong title={label}>{label || '论文原文'}</strong></div><button type="button" className="en-icon" title="关闭分屏" aria-label="关闭分屏" onClick={onClose}><X size={18}/></button></header>
    <input hidden type="file" accept=".pdf,application/pdf" ref={picker} onChange={e=>{void openFile(e.target.files?.[0]); e.target.value=''}}/>
    {path && <div className="en-reader-tools">
      <button className="en-icon" type="button" aria-label="打开其他 PDF" title="打开其他 PDF" disabled={attaching} onClick={()=>picker.current?.click()}><FilePlus2 size={16}/></button>
      <button className={'en-icon'+(crop?' active':'')} type="button" disabled={!rendered} aria-pressed={crop} aria-label="框选截图" title="框选截图" onClick={()=>{setCrop(!crop); setClip(undefined); setMark(undefined); window.getSelection()?.removeAllRanges()}}><Scan size={17}/></button>
      <div className="en-toolbar-spacer"/>
      <button className="en-icon" type="button" title="缩小" aria-label="缩小 PDF" disabled={zoom<=0.75} onClick={()=>setZoom(z=>Math.max(.75,z-.25))}><Minus size={14}/></button>
      <span>{Math.round(zoom*100)}%</span>
      <button className="en-icon" type="button" title="放大" aria-label="放大 PDF" disabled={zoom>=3} onClick={()=>setZoom(z=>Math.min(3,z+.25))}><Plus size={14}/></button>
    </div>}
    {error && <div className="en-error" role="alert">{error}</div>}
    {!path ? <div className="en-reader-empty"><FileText size={36} strokeWidth={1.2}/><h3>打开论文原文</h3><p>从本地 PDF 选择文字或图表，摘录到当前文档。</p><button type="button" className="en-primary" disabled={attaching} onClick={()=>picker.current?.click()}><FilePlus2 size={15}/>{attaching?'正在归档…':'选择 PDF 文件'}</button></div> :
    <div className="en-reader-scroll" ref={viewport}>
      {loading && <div className="en-pdf-status">正在读取原文…</div>}
      {locked && <form className="en-password" onSubmit={e=>{e.preventDefault(); if(password) passwordHandler.current?.(password)}}><label>PDF 打开密码<input type="password" autoFocus value={password} onChange={e=>setPassword(e.target.value)}/></label><button className="en-primary" type="submit">打开 PDF</button></form>}
      {pdf && <div ref={stage} className={'en-pdf-page'+(crop?' cropping':'')} style={size} onDragStart={drag}
        onPointerDown={e=>{if(crop && rendered && !attaching){e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); anchor.current=position(e); setClip(undefined); setMark(undefined)}}}
        onPointerMove={e=>{if(crop && anchor.current) setMark(rectBetween(anchor.current,position(e)))}}
        onPointerCancel={()=>{anchor.current=null}} onPointerUp={e=>{void finishCrop(e)}}>
        <div className="en-pdf-surface" ref={surface}/>
        {mark && <div className="en-pdf-mark" style={rectStyle(mark)}/>}
      </div>}
    </div>}
    {pdf && <><div className="en-clipbar">{clip ? <button draggable onDragStart={drag} onClick={()=>onClip(clip)} type="button" className="en-clip-button"><GripVertical size={14}/><Scissors size={15}/>{clip.kind==='image'?'摘录选中图像':'摘录选中文字'}<Check size={14}/></button> : <span>{attaching?'正在保存附件…':crop ? '在页面上拖出矩形，选取图表区域。':'选择原文后，可点击摘录或拖入画布。'}</span>}</div>
    <footer className="en-reader-foot"><button type="button" className="en-icon" aria-label="上一页" disabled={page<=1} onClick={()=>navigate(page-1)}><ArrowLeft size={16}/></button><label><input aria-label="PDF 页码" inputMode="numeric" value={pageInput} onChange={e=>setPageInput(e.target.value)} onBlur={()=>{if(pageInput!==String(page)) navigate(Number(pageInput))}} onKeyDown={e=>{if(e.key==='Enter') navigate(Number(pageInput))}}/> / {pdf.numPages}</label><button type="button" className="en-icon" aria-label="下一页" disabled={page>=pdf.numPages} onClick={()=>navigate(page+1)}><ArrowRight size={16}/></button></footer></>}
  </aside>
}
