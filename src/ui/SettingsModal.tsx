import { useState, type ReactNode } from 'react'
import {
  BookOpen,
  ChevronRight,
  Keyboard,
  LayoutDashboard,
  Library,
  Palette,
  Settings,
  Sigma,
  Sparkles,
  X,
} from 'lucide-react'
import { CANVAS_SPACING_PRESETS, clampCanvasSpacing, DEFAULT_CANVAS_SPACING, MAX_CANVAS_SPACING, MIN_CANVAS_SPACING } from '../core/canvasSpacing'
import { clampFontSize, DEFAULT_FONT_SIZE, MAX_FONT_SIZE, MIN_FONT_SIZE } from '../core/fontSize'
import { clampRowRefContextLines, DEFAULT_ROW_REF_CONTEXT_LINES, MAX_ROW_REF_CONTEXT_LINES, MIN_ROW_REF_CONTEXT_LINES } from '../core/rowRefContext'
import { plugins } from '../core'
import type { FormulaOcrDownloadProgress, FormulaOcrStatus } from '../services/formulaOcr'
import type { PdfViewMode } from '../pdf/PdfReader'
import { IconButton } from './common'

interface SettingsModalProps {
  theme: string
  setTheme: (t: string) => void
  fontSize: number
  setFontSize: (n: number) => void
  collapsed: boolean
  setCollapsed: (b: boolean) => void
  canvasSpacing: number
  setCanvasSpacing: (n: number) => void
  rowRefContextLines: number
  setRowRefContextLines: (n: number) => void
  pdfViewMode: PdfViewMode
  setPdfViewMode: (m: PdfViewMode) => void
  cropInsetEnabled: boolean
  setCropInsetEnabled: (b: boolean) => void
  autoPromoteFormula: boolean
  setAutoPromoteFormula: (b: boolean) => void
  ocrStatus?: FormulaOcrStatus
  ocrDownload: FormulaOcrDownloadProgress | null
  ocrBadge: () => string
  onOcrConfigure: (patch: Record<string, unknown>) => void
  onDownloadFormulaModel: () => void
  onCancelFormulaDownload: () => void
  onChooseFormulaModelDir: () => void
  onOpenLibrary: () => void
  onOpenShortcuts: () => void
  onOpenDerivation: () => void
  onOpenChangelog: () => void
  onPlugins: (id: string) => void
  companionPanel: ReactNode
  close: () => void
  version: string
}

type CategoryId = 'appearance' | 'canvas' | 'pdf' | 'derivation' | 'ocr' | 'companion' | 'library'

const CATEGORIES: Array<{ id: CategoryId; label: string; icon: typeof Palette }> = [
  { id: 'appearance', label: '外观与通用', icon: Palette },
  { id: 'canvas', label: '画布与排版', icon: LayoutDashboard },
  { id: 'pdf', label: 'PDF 阅读与截取', icon: BookOpen },
  { id: 'derivation', label: '公式与推导', icon: Settings },
  { id: 'ocr', label: '离线公式识别', icon: Sigma },
  { id: 'companion', label: '桌宠联动', icon: Sparkles },
  { id: 'library', label: '笔记库与快捷键', icon: Library },
]

function SliderBlock({
  label,
  value,
  onValue,
  min,
  max,
  step,
  reset,
  disabled,
  presets,
  preview,
  aria,
}: {
  label: string
  value: number
  onValue: (n: number) => void
  min: number
  max: number
  step: number
  reset: () => void
  disabled?: boolean
  presets?: Array<[number | string, string]>
  preview?: ReactNode
  aria: string
}) {
  return (
    <div className="font-size-block">
      <div className="font-size-head">
        <span className="font-size-label">{label}</span>
        <span className="font-size-value">{value}</span>
        <button className="font-size-reset" disabled={disabled} onClick={reset}>
          恢复默认
        </button>
      </div>
      <input className="font-size-slider" type="range" min={min} max={max} step={step} value={value} aria-label={aria} onChange={(e) => onValue(Number(e.target.value))} />
      {presets && (
        <div className="font-size-presets">
          {presets.map(([v, text]) => (
            <button key={String(v)} className={value === v ? 'on' : ''} onClick={() => onValue(Number(v))}>
              {text}
            </button>
          ))}
        </div>
      )}
      {preview}
    </div>
  )
}

export function SettingsModal(props: SettingsModalProps) {
  const [active, setActive] = useState<CategoryId>('appearance')
  const current = CATEGORIES.find((c) => c.id === active) ?? CATEGORIES[0]

  const appearance = (
    <>
      <label>
        主题
        <select value={props.theme} onChange={(e) => props.setTheme(e.target.value)}>
          <option value="light">浅色 · 水墨宣纸</option>
          <option value="dark">深色 · 宿墨夜砚</option>
          {plugins.themes().map((t) => (
            <option key={t.id} value={t.id}>
              {t.title}
            </option>
          ))}
        </select>
      </label>
      <SliderBlock
        label="字体大小"
        value={props.fontSize}
        onValue={(n) => props.setFontSize(clampFontSize(n))}
        min={MIN_FONT_SIZE}
        max={MAX_FONT_SIZE}
        step={1}
        reset={() => props.setFontSize(DEFAULT_FONT_SIZE)}
        disabled={props.fontSize === DEFAULT_FONT_SIZE}
        presets={[
          [13, '紧凑 13'],
          [14, '标准 14'],
          [16, '舒适 16'],
          [18, '大字 18'],
        ]}
        aria="字体大小"
        preview={
          <div className="font-size-preview" aria-hidden="true">
            <span>研究笔记 · 有序整理与自由联想</span>
            <span className="font-size-preview-math">a² + b² = c² · Σxᵢ · √n</span>
          </div>
        }
      />
      <label className="check-label">
        <input type="checkbox" checked={props.collapsed} onChange={(e) => props.setCollapsed(e.target.checked)} />
        默认收起左侧栏（Ctrl+\ 切换）
      </label>
      <button className="list-row" onClick={props.onOpenChangelog}>
        <BookOpen />
        版本日志
        <ChevronRight />
      </button>
    </>
  )

  const canvasPanel = (
    <>
      <SliderBlock
        label="画布排布间距"
        value={props.canvasSpacing}
        onValue={(n) => props.setCanvasSpacing(clampCanvasSpacing(n))}
        min={MIN_CANVAS_SPACING}
        max={MAX_CANVAS_SPACING}
        step={0.05}
        reset={() => props.setCanvasSpacing(DEFAULT_CANVAS_SPACING)}
        disabled={props.canvasSpacing === DEFAULT_CANVAS_SPACING}
        presets={CANVAS_SPACING_PRESETS.map((p) => [p.value, p.label + ' ' + p.value])}
        aria="画布排布间距"
      />
      <SliderBlock
        label="行引用悬停上下文行数"
        value={props.rowRefContextLines}
        onValue={(n) => props.setRowRefContextLines(clampRowRefContextLines(n))}
        min={MIN_ROW_REF_CONTEXT_LINES}
        max={MAX_ROW_REF_CONTEXT_LINES}
        step={1}
        reset={() => props.setRowRefContextLines(DEFAULT_ROW_REF_CONTEXT_LINES)}
        disabled={props.rowRefContextLines === DEFAULT_ROW_REF_CONTEXT_LINES}
        presets={[
          [0, '仅此行'],
          [1, '前后 1 行'],
          [2, '前后 2 行'],
          [4, '前后 4 行'],
        ]}
        aria="行引用悬停上下文行数"
      />
    </>
  )

  const pdfPanel = (
    <>
      <label>
        PDF 默认浏览模式
        <select value={props.pdfViewMode} onChange={(e) => props.setPdfViewMode(e.target.value as PdfViewMode)}>
          <option value="paged">分页浏览</option>
          <option value="continuous">连续浏览</option>
        </select>
      </label>
      <label className="check-label">
        <input type="checkbox" checked={props.cropInsetEnabled} onChange={(e) => props.setCropInsetEnabled(e.target.checked)} />
        框选判定微缩抗蹭字（默认开启）
      </label>
      <p className="muted">屏幕截取快捷键：<kbd className="kbd">Alt + Shift + S</kbd>，截取屏幕上任意软件/网页/视频中的公式或图表。</p>
    </>
  )

  const derivationPanel = (
    <>
      <p className="muted">自由推导块的键位、分式/角标交互与代数引擎扩展设置。</p>
      <button className="list-row" onClick={props.onOpenDerivation}>
        <Settings />
        公式推导键位与扩展
        <ChevronRight />
      </button>
    </>
  )

  const ocrPanel = (
    <>
      <div className="font-size-head">
        <span className="font-size-label">引擎状态</span>
        <span className="font-size-value">{props.ocrBadge()}</span>
      </div>
      <label className="check-label">
        <input type="checkbox" checked={props.autoPromoteFormula} onChange={(e) => props.setAutoPromoteFormula(e.target.checked)} />
        通过 KaTeX 校验后自动转正公式（默认开启）
      </label>
      {window.desktop ? (
        <>
          <p className="muted">{props.ocrStatus?.modelDir || '模型目录：默认（用户数据目录）'}</p>
          <div className="ocr-row">
            <label>
              后端偏好
              <select value={props.ocrStatus?.preferredBackend ?? 'auto'} onChange={(e) => props.onOcrConfigure({ preferredBackend: e.target.value })}>
                <option value="auto">自动 DirectML 优先</option>
                <option value="cpu">仅 CPU</option>
              </select>
            </label>
            <label>
              下载镜像
              <select value={props.ocrStatus?.mirror ?? 'hf-mirror'} onChange={(e) => props.onOcrConfigure({ mirror: e.target.value })}>
                <option value="hf-mirror">国内镜像 hf-mirror</option>
                <option value="huggingface">Hugging Face 官方</option>
              </select>
            </label>
          </div>
          {props.ocrStatus?.downloading ? (
            <div className="ocr-download">
              <div className="ocr-progress">
                <div className="ocr-progress-bar" style={{ width: (props.ocrDownload?.percent ?? 0) + '%' }} />
              </div>
              <div className="ocr-download-line">
                <span className="muted">{props.ocrDownload ? `${props.ocrDownload.file} · ${props.ocrDownload.percent}%` : '准备下载…'}</span>
                <button className="btn" onClick={props.onCancelFormulaDownload}>
                  取消下载
                </button>
              </div>
            </div>
          ) : (
            <div className="ocr-download-line">
              <button className="btn" onClick={props.onDownloadFormulaModel}>
                下载模型
              </button>
              <button className="btn" onClick={props.onChooseFormulaModelDir}>
                选择本地目录
              </button>
            </div>
          )}
        </>
      ) : (
        <p className="muted">Web 预览版：离线识别已平滑降级，保持高清原图</p>
      )}
    </>
  )

  const libraryPanel = (
    <>
      <button className="list-row" onClick={props.onOpenLibrary}>
        <Library />
        管理本地笔记库
        <ChevronRight />
      </button>
      <button className="list-row" onClick={props.onOpenShortcuts}>
        <Keyboard />
        快捷操作速查
        <ChevronRight />
      </button>
      {plugins.panels().map((p) => (
        <button
          className="list-row"
          key={p.id}
          onClick={() => {
            props.onPlugins(p.id)
          }}
        >
          {p.title}
          <ChevronRight />
        </button>
      ))}
    </>
  )

  const panels: Record<CategoryId, ReactNode> = {
    appearance,
    canvas: canvasPanel,
    pdf: pdfPanel,
    derivation: derivationPanel,
    ocr: ocrPanel,
    companion: props.companionPanel,
    library: libraryPanel,
  }

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.currentTarget === e.target) props.close()
      }}
    >
      <div className="settings-modal" role="dialog" aria-modal="true" aria-label="偏好设置">
        <aside className="settings-nav">
          <div className="settings-nav-title">偏好设置</div>
          {CATEGORIES.map((cat) => (
            <button key={cat.id} className={'settings-nav-item' + (active === cat.id ? ' on' : '')} onClick={() => setActive(cat.id)}>
              <cat.icon />
              {cat.label}
            </button>
          ))}
          <div className="settings-nav-foot">拾序 Folio v{props.version}</div>
        </aside>
        <section className="settings-panel">
          <div className="settings-panel-head">
            <h2>{current.label}</h2>
            <IconButton label="关闭" onClick={props.close}>
              <X />
            </IconButton>
          </div>
          <div className="settings-panel-body">{panels[active]}</div>
        </section>
      </div>
    </div>
  )
}

/** 供测试使用的分类配置纯数据（允许来源/分类名等纯逻辑校验）。 */
export const SETTINGS_CATEGORIES = CATEGORIES.map((c) => c.id)
export const SCREEN_CAPTURE_SHORTCUT = 'Alt+Shift+S'
export function isPdfViewMode(value: unknown): value is PdfViewMode {
  return value === 'paged' || value === 'continuous'
}
