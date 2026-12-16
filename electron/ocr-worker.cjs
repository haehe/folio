'use strict'

/**
 * Electron `utilityProcess` 公式识别 Worker。
 *
 * 所有 ONNX 模型加载、张量预处理与自回归解码都在此独立进程中执行，
 * 绝不阻塞主进程/渲染进程，Native 崩溃也不会拖垮主窗口。
 *
 * - 通过 `process.parentPort` 与主进程通信；
 * - 缓存同 `(modelDir, preferredBackend)` 的 `OcrEngine`，后续识别秒级复用；
 * - 处理 `{ id, type: 'init' | 'recognize' | 'dispose', ... }`；
 * - 全量捕获异常，避免未捕获报错导致进程静默退出。
 */

const { createOcrEngine } = require('./ocr-engine.cjs')
const { preprocess } = require('./ocr-preprocess.cjs')
const { decodePng } = require('./ocr-png.cjs')

const engines = new Map()

function engineKey(modelDir, preferredBackend) {
  return `${modelDir}\u0000${preferredBackend || 'auto'}`
}

async function getEngine(modelDir, preferredBackend) {
  const key = engineKey(modelDir, preferredBackend)
  const existing = engines.get(key)
  if (existing) return existing
  const engine = await createOcrEngine({ modelDir, preferredBackend: preferredBackend || 'auto' })
  engines.set(key, engine)
  return engine
}

async function runRecognize(message) {
  if (!message || typeof message.modelDir !== 'string') throw new Error('缺少模型目录')
  const engine = await getEngine(message.modelDir, message.preferredBackend)
  let rgb
  let width
  let height
  if (message.rgbBytes) {
    rgb = new Uint8Array(message.rgbBytes.buffer || message.rgbBytes, message.rgbBytes.byteOffset || 0, message.rgbBytes.byteLength)
    width = message.width
    height = message.height
  } else if (message.pngBytes) {
    const decoded = decodePng(message.pngBytes)
    if (!decoded) throw new Error('无法解析 PNG 图像')
    rgb = decoded.rgb
    width = decoded.width
    height = decoded.height
  } else {
    throw new Error('缺少图像数据')
  }
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error('图像尺寸无效')
  }
  const { data, dims } = preprocess(rgb, width, height, message.modelDir)
  const result = await engine.recognize(data, dims)
  return { latex: result.latex, backend: result.backend }
}

async function disposeAll() {
  const list = [...engines.values()]
  engines.clear()
  for (const engine of list) {
    try { await engine.dispose() } catch { /* 忽略 */ }
  }
}

function respond(id, payload) {
  try {
    process.parentPort.postMessage({ id, ...payload })
  } catch {
    /* 父进程可能已退出。 */
  }
}

process.parentPort.on('message', (event) => {
  const message = event && event.data !== undefined ? event.data : event
  const id = message && message.id
  const type = message && message.type
  void (async () => {
    try {
      if (type === 'dispose') {
        await disposeAll()
        respond(id, { ok: true })
        setTimeout(() => process.exit(0), 20)
        return
      }
      if (type === 'init') {
        const engine = await getEngine(message.modelDir, message.preferredBackend)
        respond(id, { ok: true, backend: engine.activeBackend })
        return
      }
      if (type === 'recognize') {
        const result = await runRecognize(message)
        respond(id, { ok: true, latex: result.latex, backend: result.backend })
        return
      }
      respond(id, { ok: false, error: `未知消息类型：${String(type)}` })
    } catch (error) {
      respond(id, { ok: false, error: error && error.message ? error.message : String(error) })
    }
  })()
})

process.on('uncaughtException', (error) => {
  try { process.parentPort.postMessage({ id: null, ok: false, error: error && error.message ? error.message : String(error) }) } catch { /* 忽略 */ }
})
process.on('unhandledRejection', (reason) => {
  try { process.parentPort.postMessage({ id: null, ok: false, error: reason && reason.message ? reason.message : String(reason) }) } catch { /* 忽略 */ }
})
