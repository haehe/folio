import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react'
import { Check, Image as ImageIcon, Sigma, X } from 'lucide-react'
import { readOption } from '../services/preferences'
import { estimateFormulaCardHeight } from '../core'
import { autoFitScreenFormulaRgba } from '../utils/pdfFormulaAutoFit'

export interface ScreenCaptureResult {
  png: Uint8Array
  mode: 'formula' | 'chart'
  estimatedHeight?: number
}

type Point = [number, number]
type ImageFrame = { left: number; top: number; width: number; height: number }

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

function canvasToPng(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(async (blob) => {
      if (!blob) {
        reject(new Error('图像导出失败'))
        return
      }
      resolve(new Uint8Array(await blob.arrayBuffer()))
    }, 'image/png')
  })
}

function measureImageFrame(stage: HTMLDivElement, canvas: HTMLCanvasElement): ImageFrame {
  const rect = stage.getBoundingClientRect()
  const width = Math.max(1, rect.width)
  const height = Math.max(1, rect.height)
  const canvasAspect = canvas.width / Math.max(1, canvas.height)
  const stageAspect = width / Math.max(1, height)
  if (stageAspect > canvasAspect) {
    const imageHeight = height
    const imageWidth = imageHeight * canvasAspect
    return { left: (width - imageWidth) / 2, top: 0, width: imageWidth, height: imageHeight }
  }
  const imageWidth = width
  const imageHeight = imageWidth / Math.max(canvasAspect, 0.0001)
  return { left: 0, top: (height - imageHeight) / 2, width: imageWidth, height: imageHeight }
}

/**
 * 屏幕任意位置截取遮罩：显示冻结的桌面画面，用户拖拽框选公式/图表区域，
 * 公式模式自动适应裁剪 + 白底黑字规范化，图表模式原样导出。
 * 桌面端（`?view=capture`）与 Web 预览（页内浮层）共用。
 */
export function ScreenCaptureOverlay({
  canvas,
  cropInsetEnabled = true,
  onCommit,
  onCancel,
}: {
  canvas: HTMLCanvasElement
  cropInsetEnabled?: boolean
  onCommit: (result: ScreenCaptureResult) => void
  onCancel: () => void
}) {
  const stageRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [mode, setMode] = useState<'formula' | 'chart'>('formula')
  const [anchor, setAnchor] = useState<Point>()
  const [current, setCurrent] = useState<Point>()
  const [busy, setBusy] = useState(false)
  const shiftRef = useRef(false)
  const modeRef = useRef(mode)
  modeRef.current = mode

  const overlay = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const previous = document.activeElement
    const node = overlay.current!
    node.focus()
    const siblings = [...node.parentElement!.children].filter(
      (el): el is HTMLElement => el instanceof HTMLElement && el !== node && !el.inert,
    )
    siblings.forEach((el) => { el.inert = true })
    return () => {
      siblings.forEach((el) => { el.inert = false })
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true })
    }
  }, [])

  const effectiveMode = useCallback((): 'formula' | 'chart' => {
    return shiftRef.current ? 'chart' : modeRef.current
  }, [])

  useEffect(() => {
    const preview = canvasRef.current
    if (!preview) return
    preview.width = canvas.width
    preview.height = canvas.height
    preview.getContext('2d')?.drawImage(canvas, 0, 0)
  }, [canvas])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Shift') shiftRef.current = e.type === 'keydown'
      if (e.type !== 'keydown' || e.repeat) return
      if (e.key === 'Escape' && !busy) onCancel()
      if (e.target instanceof HTMLButtonElement) return
      if (e.key === 'Enter' && anchor && current && !busy) void commit(anchor, current)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKey)
    }
  })

  function pos(e: PointerEvent): Point {
    const stage = stageRef.current!
    const rect = stage.getBoundingClientRect()
    const frame = measureImageFrame(stage, canvas)
    const x = e.clientX - rect.left
    const y = e.clientY - rect.top
    return [clamp(x, frame.left, frame.left + frame.width), clamp(y, frame.top, frame.top + frame.height)]
  }

  async function commit(a: Point, c: Point) {
    const stage = stageRef.current
    if (!stage) return
    setBusy(true)
    try {
      const frame = measureImageFrame(stage, canvas)
      const sx = canvas.width / Math.max(1, frame.width)
      const sy = canvas.height / Math.max(1, frame.height)
      let x0 = clamp(Math.floor((Math.min(a[0], c[0]) - frame.left) * sx), 0, canvas.width)
      let y0 = clamp(Math.floor((Math.min(a[1], c[1]) - frame.top) * sy), 0, canvas.height)
      const x1 = clamp(Math.ceil((Math.max(a[0], c[0]) - frame.left) * sx), 0, canvas.width)
      const y1 = clamp(Math.ceil((Math.max(a[1], c[1]) - frame.top) * sy), 0, canvas.height)
      const rw = x1 - x0
      const rh = y1 - y0
      if (rw < 4 || rh < 4) return
        const asChart = effectiveMode() === 'chart'

        let out: HTMLCanvasElement
        if (asChart) {
        out = document.createElement('canvas')
          out.width = Math.max(1, rw)
          out.height = Math.max(1, rh)
          out.getContext('2d')!.drawImage(canvas, x0, y0, rw, rh, 0, 0, out.width, out.height)
        } else {
          const pad = Math.max(20, Math.min(24, Math.round(Math.max(rw, rh) * 0.06)))
          const px0 = Math.max(0, x0 - pad)
          const py0 = Math.max(0, y0 - pad)
          const px1 = Math.min(canvas.width, x1 + pad)
        const py1 = Math.min(canvas.height, y1 + pad)
        const pw = px1 - px0
        const ph = py1 - py0
        const padded = document.createElement('canvas')
          padded.width = Math.max(1, pw)
          padded.height = Math.max(1, ph)
          const pctx = padded.getContext('2d', { willReadFrequently: true })!
          pctx.drawImage(canvas, px0, py0, pw, ph, 0, 0, padded.width, padded.height)
          const fit = autoFitScreenFormulaRgba(
            pctx.getImageData(0, 0, padded.width, padded.height).data,
            padded.width,
            padded.height,
            [x0 - px0, y0 - py0, rw, rh],
            cropInsetEnabled ? {} : { insetRatio: 0 },
          )
          const src = document.createElement('canvas')
          src.width = padded.width
          src.height = padded.height
          src.getContext('2d')!.putImageData(new ImageData(fit.rgba, padded.width, padded.height), 0, 0)
          const rx = clamp(Math.floor(fit.rect[0]), 0, padded.width)
          const ry = clamp(Math.floor(fit.rect[1]), 0, padded.height)
          const rw2 = clamp(Math.ceil(fit.rect[2]), 1, padded.width - rx)
        const rh2 = clamp(Math.ceil(fit.rect[3]), 1, padded.height - ry)
        out = document.createElement('canvas')
        out.width = rw2
        out.height = rh2
        out.getContext('2d')!.drawImage(src, rx, ry, rw2, rh2, 0, 0, rw2, rh2)
      }

      const png = await canvasToPng(out)
      onCommit({
        png,
        mode: asChart ? 'chart' : 'formula',
        estimatedHeight: estimateFormulaCardHeight({ width: out.width, height: out.height }),
      })
    } finally {
      setBusy(false)
      setAnchor(undefined)
      setCurrent(undefined)
    }
  }

  const sel =
    anchor && current
      ? {
          left: Math.min(anchor[0], current[0]),
          top: Math.min(anchor[1], current[1]),
          width: Math.abs(current[0] - anchor[0]),
          height: Math.abs(current[1] - anchor[1]),
        }
      : undefined

  return (
    <div className="en-capture-overlay" ref={overlay} tabIndex={-1} aria-modal="true" role="dialog" aria-label="屏幕截取">
      <div
        ref={stageRef}
        className="en-capture-stage"
        onPointerDown={(e) => {
          if (busy) return
          shiftRef.current = e.shiftKey
          e.currentTarget.setPointerCapture(e.pointerId)
          setAnchor(pos(e))
          setCurrent(pos(e))
        }}
        onPointerMove={(e) => {
          if (anchor) setCurrent(pos(e))
        }}
        onPointerUp={(e) => {
          if (anchor && current) {
            const a = anchor
            const end = pos(e)
            setAnchor(undefined)
            setCurrent(undefined)
            void commit(a, end)
          }
        }}
        onPointerCancel={() => {
          setAnchor(undefined)
          setCurrent(undefined)
        }}
      >
        <canvas className="en-capture-image" ref={canvasRef} />
        {sel && <div className="en-capture-sel" style={sel} />}
      </div>
      <div className="en-capture-bar">
        <button
          type="button"
          aria-pressed={mode === 'formula'}
          className={'en-capture-mode' + (mode === 'formula' ? ' active' : '')}
          onClick={() => setMode('formula')}
        >
          <Sigma size={14} />
          公式（自动适应 + OCR）
        </button>
        <button
          type="button"
          aria-pressed={mode === 'chart'}
          className={'en-capture-mode' + (mode === 'chart' ? ' active' : '')}
          onClick={() => setMode('chart')}
        >
          <ImageIcon size={14} />
          图表（原样）
        </button>
        <span className="en-capture-hint">
          {busy ? '正在处理…' : '拖拽框选 · 按住 Shift 临时切图表 · Enter 确认 · Esc 取消'}
        </span>
        <button type="button" className="en-capture-done" disabled={!anchor || !current || busy} onClick={() => anchor && current && void commit(anchor, current)}>
          <Check size={14} />
          确认
        </button>
        <button type="button" className="en-capture-close" aria-label="取消截取" onClick={onCancel}>
          <X size={15} />
        </button>
      </div>
    </div>
  )
}

/**
 * 桌面端全屏截取窗口入口（`chenxi://app/index.html?view=capture`）：
 * 从主进程拉取冻结的桌面截图，渲染 `ScreenCaptureOverlay`，确认/取消回传主进程。
 */
export function ScreenCaptureView() {
  const [canvas, setCanvas] = useState<HTMLCanvasElement>()
  const [error, setError] = useState('')
  useEffect(() => {
    const d = window.desktop?.screenCapture
    if (!d) {
      setError('桌面截取不可用')
      return
    }
    let disposed = false
    const load = (bytes: Uint8Array) => {
      if (!bytes || !bytes.byteLength) return
      void createImageBitmap(new Blob([bytes as unknown as BlobPart], { type: 'image/png' }))
        .then((bmp) => {
          if (disposed) {
            bmp.close()
            return
          }
          const c = document.createElement('canvas')
          c.width = bmp.width
          c.height = bmp.height
          c.getContext('2d')!.drawImage(bmp, 0, 0)
          bmp.close()
          setCanvas(c)
        })
        .catch(() => {
          if (!disposed) setError('无法读取屏幕截图')
        })
    }
    const offImage = d.onImage(load)
    void d.image().then(load).catch(() => {
      if (!disposed) setError('无法读取屏幕截图')
    })
    return () => {
      disposed = true
      offImage()
    }
  }, [])
  if (error) {
    return (
      <div className="en-capture-overlay">
        <div className="en-capture-hint" style={{ margin: 'auto' }}>
          {error}
        </div>
      </div>
    )
  }
  if (!canvas) return <div className="en-capture-overlay" />
  return (
    <ScreenCaptureOverlay
      canvas={canvas}
      cropInsetEnabled={readOption('cropInsetEnabled', true)}
      onCommit={(result) => void window.desktop?.screenCapture.commit(result)}
      onCancel={() => void window.desktop?.screenCapture.cancel()}
    />
  )
}
