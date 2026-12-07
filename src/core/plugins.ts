import type { BubbleColor, NoteDocument, SegmentDraft, Source, Workspace } from './model'

export interface Events {
  'bubble:created': { documentId: string; segmentId: string }
  'bubble:edited': { segmentId: string }
  'bubble:magnetized': { documentId: string; segmentId: string; targetId: string }
  'bubble:detached': { documentId: string; segmentId: string }
  'bubble:removed': { documentId: string; segmentId: string }
  'bubble:referenced': { documentId: string; segmentId: string }
  'markdown:changed': { documentId: string; segmentId?: string }
  'document:saved': { documentId: string }
  'concept:aggregated': { concept: string; segmentIds: string[] }
}
export interface LayoutEdge {
  a: string
  b: string
  weight: number
}
export interface Snippet {
  trigger: string
  expansion: string
}
export interface BlockRenderer {
  id: string
  match: (markdown: string) => boolean
  render: (markdown: string) => HTMLElement
}
export interface ServiceContext {
  workspace: Workspace
  documentId: string
  segmentId?: string
}
export interface UIAction {
  id: string
  title: string
  run: (ctx: ServiceContext) => void | Promise<void>
}
export interface SidebarPanel {
  id: string
  title: string
  mount: (el: HTMLElement, ctx: ServiceContext) => void | (() => void)
}
export interface Theme {
  id: string
  title: string
  colors: Partial<Record<BubbleColor, string>>
}
export interface AIProvider {
  id: string
  suggestTitles?: (draft: SegmentDraft, signal?: AbortSignal) => Promise<string[]>
  answer?: (question: string, ctx: ServiceContext, signal?: AbortSignal) => Promise<string>
}
export interface SourceAdapter {
  id: string
  clip: (source: Source, selection: { text?: string; imagePath?: string }) => SegmentDraft
}
export type LayoutForce = (workspace: Workspace, document: NoteDocument) => LayoutEdge[]
export interface Plugin {
  id: string
  activate: (api: PluginRegistry) => void | (() => void)
}

type ActionSlot = 'command' | 'toolbar' | 'contextMenu'
type Dispose = () => void
function register<T>(bucket: Set<T>, value: T): Dispose {
  bucket.add(value)
  return () => {
    bucket.delete(value)
  }
}
/** Trusted in-process plugins use the same registry as the built-in UI. Registrations return disposers. */
export class PluginRegistry {
  private listeners: { [E in keyof Events]?: Set<(value: Events[E]) => void> } = {}
  private wordSnippets = new Set<Snippet>()
  private blockRenderers = new Set<BlockRenderer>()
  private uiActions = {
    command: new Set<UIAction>(),
    toolbar: new Set<UIAction>(),
    contextMenu: new Set<UIAction>(),
  }
  private sidebars = new Set<SidebarPanel>()
  private palettes = new Set<Theme>()
  private sources = new Set<SourceAdapter>()
  private aiServices = new Set<AIProvider>()
  private forces = new Set<LayoutForce>()
  private installed = new Set<string>()
  on<E extends keyof Events>(event: E, listener: (value: Events[E]) => void): Dispose {
    const bucket = this.listeners[event] ?? new Set<(value: Events[E]) => void>()
    Object.assign(this.listeners, { [event]: bucket })
    return register(bucket, listener)
  }
  emit<E extends keyof Events>(event: E, value: Events[E]): void {
    for (const listener of this.listeners[event] ?? []) {
      try {
        listener(value)
      } catch (error) {
        console.error(`Plugin handler failed (${event})`, error)
      }
    }
  }
  use(plugin: Plugin): Dispose {
    if (this.installed.has(plugin.id)) throw new Error(`插件已注册：${plugin.id}`)
    const deactivate = plugin.activate(this)
    this.installed.add(plugin.id)
    return () => {
      if (this.installed.delete(plugin.id)) deactivate?.()
    }
  }
  registerSnippet(item: Snippet) {
    return register(this.wordSnippets, item)
  }
  snippets() {
    return [...this.wordSnippets]
  }
  registerRenderer(item: BlockRenderer) {
    return register(this.blockRenderers, item)
  }
  renderers() {
    return [...this.blockRenderers]
  }
  registerAction(slot: ActionSlot, item: UIAction) {
    return register(this.uiActions[slot], item)
  }
  actions(slot: ActionSlot) {
    return [...this.uiActions[slot]]
  }
  registerPanel(item: SidebarPanel) {
    return register(this.sidebars, item)
  }
  panels() {
    return [...this.sidebars]
  }
  registerTheme(item: Theme) {
    return register(this.palettes, item)
  }
  themes() {
    return [...this.palettes]
  }
  registerSource(item: SourceAdapter) {
    return register(this.sources, item)
  }
  sourceAdapters() {
    return [...this.sources]
  }
  registerProvider(item: AIProvider) {
    return register(this.aiServices, item)
  }
  providers() {
    return [...this.aiServices]
  }
  registerLayoutForce(item: LayoutForce) {
    return register(this.forces, item)
  }
  edges(ws: Workspace, doc: NoteDocument) {
    return [...this.forces].flatMap((fn) => fn(ws, doc))
  }
}
export const plugins = new PluginRegistry()
export function clipSource(
  adapterId: string,
  source: Source,
  selection: { text?: string; imagePath?: string },
): SegmentDraft {
  const adapter = plugins.sourceAdapters().find((item) => item.id === adapterId)
  if (!adapter) throw new Error(`未注册摘录来源：${adapterId}`)
  return adapter.clip(source, selection)
}
plugins.registerSource({
  id: 'pdf',
  clip(source, selection) {
    return {
      title: '',
      source,
      body: selection.imagePath ? `![摘录图片](<${selection.imagePath}>)` : (selection.text ?? ''),
      kind: selection.imagePath ? 'image' : 'excerpt',
    }
  },
})
