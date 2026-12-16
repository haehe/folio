import { useSyncExternalStore } from 'react'
import { createReadingDemo } from '../folio/readingDemo'
import { parseWorkspace, serializeWorkspace, plugins, type Workspace } from '../core'

const previewKey = 'folio.preview.v1'
type State = {
  ws: Workspace | null
  status: 'loading' | 'saving' | 'saved' | 'error'
  path: string
  message: string
  loaded: number
}
let state: State = { ws: null, status: 'loading', path: '', message: '', loaded: 0 }
const subscribers = new Set<() => void>()
let revision = ''
let saved: Workspace | null = null
let saving: Promise<void> | null = null
let pending: ReturnType<typeof setTimeout> | undefined
let externalReload = 0
function publish(patch: Partial<State>) {
  state = { ...state, ...patch }
  subscribers.forEach((fn) => fn())
}
function report(error: unknown) {
  publish({ status: 'error', message: error instanceof Error ? error.message : String(error) })
}
export const useVault = () =>
  useSyncExternalStore(
    (cb) => {
      subscribers.add(cb)
      return () => subscribers.delete(cb)
    },
    () => state,
  )
export function change(work: (ws: Workspace) => Workspace) {
  if (!state.ws) return
  const next = work(state.ws)
  if (next === state.ws) return
  publish({ ws: next, status: state.status === 'error' ? 'error' : 'saving' })
  if (state.status === 'error') return
  clearTimeout(pending)
  pending = setTimeout(() => {
    void flush().catch(report)
  }, 200)
}
export async function flush(): Promise<void> {
  clearTimeout(pending)
  if (state.status === 'error') throw new Error(state.message)
  if (saving) return saving
  const work = async () => {
    while (state.ws && saved !== state.ws) {
      const ws = state.ws
      const files = serializeWorkspace(ws)
      if (window.desktop) revision = await window.desktop.saveVault(files, revision)
      else localStorage.setItem(previewKey, JSON.stringify(files))
      const previous = saved
      saved = ws
      for (const doc of ws.documents)
        if (doc !== previous?.documents.find((d) => d.id === doc.id)) {
          plugins.emit('document:saved', { documentId: doc.id })
        }
    }
    publish({ status: 'saved', message: '' })
  }
  saving = work()
    .catch((err) => {
      report(err)
      throw err
    })
    .finally(() => {
      saving = null
    })
  return saving
}
type Snapshot = { files: Record<string, string>; revision: string; path: string }
async function useSnapshot(snapshot: Snapshot) {
  const empty = Object.keys(snapshot.files).length === 0
  const ws = empty ? createReadingDemo() : parseWorkspace(snapshot.files)
  revision = snapshot.revision
  saved = empty ? null : ws
  publish({
    ws,
    path: snapshot.path,
    loaded: state.loaded + 1,
    status: empty ? 'saving' : 'saved',
    message: '',
  })
  if (empty) await flush()
}
export async function reload() {
  const snapshot = window.desktop
    ? await window.desktop.loadVault()
    : {
        files: JSON.parse(localStorage.getItem(previewKey) || '{}'),
        revision: '',
        path: '浏览器预览库',
      }
  await useSnapshot(snapshot)
}
async function handleExternal() {
  const token = ++externalReload
  if (saving) await saving
  const snapshot = await window.desktop!.loadVault()
  if (token !== externalReload || (snapshot.revision === revision && snapshot.path === state.path)) return
  if (saved !== state.ws) {
    clearTimeout(pending)
    report(new Error('源文件已被外部修改。请先导出当前文档，再重新读取本地文件。'))
    return
  }
  await useSnapshot(snapshot)
}
export async function openVault() {
  if (!window.desktop) return false
  await flush()
  const snapshot = await window.desktop.chooseVault()
  if (snapshot) await useSnapshot(snapshot)
  return !!snapshot
}
export function startVault() {
  void reload().catch(report)
  window.desktop?.onVaultChange(() => {
    void handleExternal().catch(report)
  })
  window.desktop?.onBeforeClose(flush)
  window.addEventListener('pagehide', () => {
    if (!window.desktop) void flush().catch(report)
  })
}
export function download(name: string, content: string) {
  downloadFile(name, content, 'text/markdown;charset=utf-8')
}
export function downloadFile(name: string, content: string, mime = 'application/json;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([content], { type: mime }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
