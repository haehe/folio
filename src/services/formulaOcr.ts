import { cleanAndValidateLatex } from '../core/latexCleaner'

/** 与 `electron/bridge.d.ts` 的 `OcrStatus` 保持字段一致（渲染层独立定义，避免跨模块导入）。 */
export interface FormulaOcrStatus {
  available: boolean
  runtimeAvailable: boolean
  backend: string
  preferredBackend: 'auto' | 'directml' | 'cpu'
  modelReady: boolean
  modelDir: string
  missingFiles: string[]
  mirror: 'hf-mirror' | 'huggingface'
  downloading: boolean
  lastError: string
}
export interface FormulaOcrResult {
  ok: boolean
  latex?: string
  equationTag?: string
  error?: string
}
export interface FormulaOcrChooseResult {
  canceled: boolean
  modelDir?: string
  modelReady?: boolean
  missingFiles?: string[]
}
export interface FormulaOcrDownloadProgress {
  file: string
  fileIndex: number
  totalFiles: number
  receivedBytes: number
  totalBytes: number
  percent: number
}
export interface FormulaOcrProvider {
  status(): Promise<FormulaOcrStatus>
  recognize(assetPath: string): Promise<{ ok: boolean; latex?: string; error?: string }>
}

const EMPTY_STATUS: FormulaOcrStatus = {
  available: false,
  runtimeAvailable: false,
  backend: 'none',
  preferredBackend: 'auto',
  modelReady: false,
  modelDir: '',
  missingFiles: [],
  mirror: 'hf-mirror',
  downloading: false,
  lastError: '',
}

let injected: FormulaOcrProvider | null = null
/** 注入测试用 Mock Provider 完成端到端验证（传 null 恢复默认）。 */
export function setFormulaOcrProvider(provider: FormulaOcrProvider | null): void {
  injected = provider
}

function desktopProvider(): FormulaOcrProvider | null {
  if (typeof window === 'undefined') return null
  const ocr = window.desktop?.ocr
  if (!ocr) return null
  return {
    status: () => ocr.status(),
    recognize: (assetPath) => ocr.recognize(assetPath),
  }
}

/** Web 预览或未就绪时平滑返回不可用，静默保持高清白底原图。 */
export async function formulaOcrStatus(): Promise<FormulaOcrStatus> {
  const provider = injected ?? desktopProvider()
  if (!provider) return { ...EMPTY_STATUS }
  try {
    return await provider.status()
  } catch {
    return { ...EMPTY_STATUS }
  }
}

/** 识别并经 KaTeX 清洗校验；不通过则返回 `ok: false`，由调用方静默标记 `failed`。 */
export async function recognizeFormula(assetPath: string): Promise<FormulaOcrResult> {
  const provider = injected ?? desktopProvider()
  if (!provider) return { ok: false, error: '离线公式识别引擎未就绪（Web 预览版已降级保持高清原图）' }
  let raw: { ok: boolean; latex?: string; error?: string }
  try {
    raw = await provider.recognize(assetPath)
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
  if (!raw.ok) return { ok: false, latex: raw.latex, error: raw.error }
  const cleaned = cleanAndValidateLatex(raw.latex ?? '')
  if (!cleaned.ok) return { ok: false, latex: raw.latex, error: cleaned.error }
  return { ok: true, latex: cleaned.latex, equationTag: cleaned.equationTag }
}

let tail: Promise<unknown> = Promise.resolve()
/** 异步非阻塞识别调度队列：逐个串行识别，绝不阻塞摘录主流程。 */
export function scheduleFormulaOcr(assetPath: string, onResult: (r: FormulaOcrResult) => void): void {
  tail = tail
    .then(() => recognizeFormula(assetPath))
    .then(onResult, (e) => onResult({ ok: false, error: e instanceof Error ? e.message : String(e) }))
}

/** 持久化 OCR 配置（modelDir / preferredBackend / mirror）；Web 预览安全返回 false。 */
export async function configureFormulaOcr(patch: Record<string, unknown>): Promise<boolean> {
  const ocr = window.desktop?.ocr
  if (!ocr) return false
  try {
    await ocr.configure(patch)
    return true
  } catch {
    return false
  }
}

/** 弹出目录选择框并保存新 modelDir；Web 预览安全返回 null。 */
export async function chooseFormulaModelDir(): Promise<FormulaOcrChooseResult | null> {
  const ocr = window.desktop?.ocr
  if (!ocr) return null
  try {
    return await ocr.chooseModelDir()
  } catch {
    return null
  }
}

/** 启动按需模型下载；Web 预览安全返回 false。 */
export async function downloadFormulaModel(): Promise<boolean> {
  const ocr = window.desktop?.ocr
  if (!ocr) return false
  try {
    await ocr.downloadModel()
    return true
  } catch {
    return false
  }
}

/** 中止模型下载；Web 预览安全返回 false。 */
export async function cancelFormulaModelDownload(): Promise<boolean> {
  const ocr = window.desktop?.ocr
  if (!ocr) return false
  try {
    await ocr.cancelDownload()
    return true
  } catch {
    return false
  }
}

/** 订阅下载进度；返回取消订阅函数（Web 预览返回 no-op）。 */
export function onFormulaDownloadProgress(callback: (p: FormulaOcrDownloadProgress) => void): () => void {
  const ocr = window.desktop?.ocr
  if (!ocr) return () => {}
  try {
    return ocr.onDownloadProgress(callback)
  } catch {
    return () => {}
  }
}
