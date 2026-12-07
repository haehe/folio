import { Fragment, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import katex from 'katex'
import 'katex/dist/katex.min.css'
import { plugins } from '../core'
import { assetBlob, readLocalAsset } from './assets'
import './editor.css'

function LocalImage({ path, alt }: { path: string; alt: string }) {
  const [image, setImage] = useState<{ path: string; url?: string }>()
  useEffect(() => {
    let disposed = false, url = ''
    readLocalAsset(path).then(bytes => {
      if (disposed) return
      url = URL.createObjectURL(assetBlob(bytes, path))
      setImage({ path, url })
    }).catch(() => { if (!disposed) setImage({ path }) })
    return () => { disposed = true; if (url) URL.revokeObjectURL(url) }
  }, [path])
  if (image?.path !== path || !image.url) {
    return <span className="en-image-placeholder">{image?.path === path ? '附件未找到' : '正在读取图片'} · {alt || path.split('/').pop()}</span>
  }
  return <img className="en-inline-image" src={image.url} alt={alt || '笔记图片'} loading="lazy" draggable={false}/>
}

function Formula({ math, display = false }: { math: string; display?: boolean }) {
  const html = katex.renderToString(math, { displayMode: display, throwOnError: false, trust: false, strict: 'ignore', maxSize: 30, maxExpand: 600 })
  return <span className={display ? 'en-display-math' : 'en-inline-math'} dangerouslySetInnerHTML={{ __html: html }}/>
}

const token = /(!\[[^\]]*\]\((?:<[^>]+>|[^)]+)\)|\[\[[^\]\n]+\]\]|\$\$[\s\S]*?\$\$|(?<!\\)\$(?:\\.|[^$\n])+?\$|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*|`[^`\n]+`|#[\p{L}\p{N}_/-]+)/gu
export function InlineContent({ text, onConcept }: {text: string; onConcept?: (name: string) => void}) {
  const parts: ReactNode[] = []
  let start = 0
  for (const match of text.matchAll(token)) {
    const item = match[0], i = match.index!
    parts.push(text.slice(start, i))
    let node: ReactNode
    if (item.startsWith('![')) {
      const m = /^!\[([^\]]*)\]\(<?(.+?)>?\)$/.exec(item)!
      const path = m[2].replace(/^\.\//, '').replace(/^\.\.\/assets\//,'assets/')
      node = <LocalImage path={path} alt={m[1]}/>
    } else if (item.startsWith('[[') || item[0] === '#') {
      const name = item[0] === '#' ? item.slice(1) : item.slice(2,-2)
      const label = item[0] === '#' ? item : name
      node = onConcept ? <button type="button" className="en-concept" onClick={e => { e.stopPropagation(); onConcept(name) }}>{label}</button> : <span className="en-concept">{label}</span>
    } else if (item.startsWith('$$')) node = <Formula math={item.slice(2,-2)} display/>
    else if (item.startsWith('$')) node = <Formula math={item.slice(1,-1)}/>
    else if (item.startsWith('**') || item.startsWith('__')) node = <strong>{item.slice(2,-2)}</strong>
    else if (item.startsWith('*')) node = <em>{item.slice(1,-1)}</em>
    else node = <code>{item.slice(1,-1)}</code>
    parts.push(<Fragment key={i}>{node}</Fragment>)
    start = i + item.length
  }
  parts.push(text.slice(start))
  return <>{parts}</>
}

function ExtensionBlock({render, text}: {render: (text: string) => HTMLElement; text: string}) {
  const element = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const container = element.current
    if (container) container.replaceChildren(render(text))
    return () => { container?.replaceChildren() }
  }, [render, text])
  return <div ref={element}/>
}

export function MarkdownContent({ text, onConcept, className = '' }: { text: string; onConcept?: (name:string)=>void; className?: string }) {
  const [folded, setFolded] = useState<Set<number>>(new Set())
  const [shortened,setShortened] = useState<Set<number>>(new Set())
  // Preserve a multiline display formula as one row.
  const blocks = (text.replace(/\r\n/g, '\n').match(/(?:\$\$[\s\S]*?\$\$|[^\n])+(?:\n|$)|\n/g) || [])
    .map(raw => {
      const line = raw.replace(/\n$/, '')
      const m = /^(\s*)([-*+]\s+|\d+\.\s+)?([\s\S]*)$/.exec(line)!
      return { depth: Math.ceil(m[1].replace(/\t/g,'  ').length / 2), bullet: !!m[2], content: m[3] }
    })
  let hiddenUntilDepth = Infinity
  return <div className={'en-markdown ' + className}>{blocks.map(({depth, bullet, content}, i) => {
    if (depth > hiddenUntilDepth) return null
    hiddenUntilDepth = Infinity
    const children = (blocks[i + 1]?.depth ?? 0) > depth
    if (children && folded.has(i)) hiddenUntilDepth = depth
    const renderer = plugins.renderers().find(extension => extension.match(content))
    const heading = /^#{1,6}\s+(.+)$/.exec(content)
    return <div className={'en-md-line' + (bullet ? ' en-md-bullet' : '')} key={i} style={depth ? { paddingInlineStart: depth * 14 } : undefined}>
      {children ? <button type="button" className="en-fold" aria-label={folded.has(i) ? '展开子块' : '折叠子块'} aria-expanded={!folded.has(i)} onClick={e => { e.stopPropagation(); setFolded(current => { const next = new Set(current); if (next.has(i)) next.delete(i); else next.add(i); return next }) }}>{folded.has(i) ? '▸' : '▾'}</button> : bullet && <span className="en-dot" aria-hidden="true">•</span>}
      <div className={'en-md-text'+(shortened.has(i)?' en-shortened':'')}><div>{renderer ? <ExtensionBlock text={content} render={renderer.render}/> : heading ? <strong><InlineContent text={heading[1]} onConcept={onConcept}/></strong> : <InlineContent text={content} onConcept={onConcept}/>}</div>{content.length>240 && !content.includes('![') && <button type="button" className="en-shorten" onClick={e=>{e.stopPropagation();setShortened(prev=>{const next=new Set(prev);if(next.has(i))next.delete(i);else next.add(i);return next})}}>{shortened.has(i)?'展开全文':'收起长段'}</button>}</div>
    </div>
  })}</div>
}
