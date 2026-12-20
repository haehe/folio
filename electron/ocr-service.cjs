'use strict'

/**
 * 离线公式识别引擎服务（Phase 2）。
 *
 * 在主进程管理 `utilityProcess` 生命周期，负责模型目录校验、运行时探测、
 * 串行识别队列、超时保护、空闲释放、崩溃恢复、按需模型下载与安全读取。
 *
 * 所有 ONNX 推理都在独立 worker 中执行，主进程绝不加载模型。
 */

const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { createReadStream } = require('node:fs')
const modelManifest = require('../scripts/licenses/model.json')

async function verifyModelFile(file, name) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  if (hash.digest('hex') !== modelManifest.sha256[name]) {
    throw new Error('模型校验失败 ' + name + '，请在空目录下载官方模型。原文件未改动。')
  }
}
const { decodePng, bgraToRgbOnWhite } = require('./ocr-png.cjs')

const CONFIG_FILE = 'ocr-config.json'
const IDLE_TIMEOUT_MS = 5 * 60 * 1000
const RECOGNIZE_TIMEOUT_MS = 45 * 1000

/** inspectModelDir 需要的必需文件（decoder 二选一）。 */
const REQUIRED_FILES = ['encoder_model.onnx', 'tokenizer.json', 'config.json', 'preprocessor_config.json']
const DECODER_FILES = ['decoder_model.onnx', 'decoder_model_merged.onnx']

/** 按需下载清单（generation_config.json 可选）。 */
const DOWNLOAD_FILES = [
  { name: 'encoder_model.onnx', optional: false },
  { name: 'decoder_model.onnx', optional: false },
  { name: 'tokenizer.json', optional: false },
  { name: 'config.json', optional: false },
  { name: 'preprocessor_config.json', optional: false },
  { name: 'generation_config.json', optional: true },
]

const MIRRORS = {
  'hf-mirror': 'https://hf-mirror.com/breezedeus/pix2text-mfr-1.5/resolve/' + modelManifest.revision + '/',
  'huggingface': 'https://huggingface.co/breezedeus/pix2text-mfr-1.5/resolve/' + modelManifest.revision + '/',
}

// —— 模块级状态（单例，供 main.cjs 复用） ——
let worker = null
let nextId = 1
let activeBackend = ''
let lastError = ''
let idleTimer = null
let abortController = null
let downloading = false
let queue = Promise.resolve()
const pending = new Map()

function defaultModelDir(userData) {
  return path.join(userData, 'ocr-models')
}

function sanitizeModelDir(value, userData) {
  if (typeof value !== 'string') return defaultModelDir(userData)
  const trimmed = value.trim()
  if (!trimmed || trimmed.includes('\u0000') || !path.isAbsolute(trimmed)) return defaultModelDir(userData)
  return path.normalize(trimmed)
}

function configPath(userData) {
  return path.join(userData, CONFIG_FILE)
}

function mirrorBaseUrl(mirror) {
  return MIRRORS[mirror] || MIRRORS['hf-mirror']
}

async function readConfig(userData) {
  try {
    const parsed = JSON.parse(await fs.readFile(configPath(userData), 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return {}
  }
}

function normalizeConfig(raw, userData) {
  const modelDir = sanitizeModelDir(raw.modelDir, userData)
  return {
    modelDir,
    preferredBackend: ['auto', 'directml', 'cpu'].includes(raw.preferredBackend) ? raw.preferredBackend : 'auto',
    mirror: ['hf-mirror', 'huggingface'].includes(raw.mirror) ? raw.mirror : 'hf-mirror',
  }
}

async function resolveConfig(userData) {
  return normalizeConfig(await readConfig(userData), userData)
}

/** 安全探测 onnxruntime-node 是否存在（缺运行时不崩）。 */
function runtimeAvailable() {
  try {
    require.resolve('onnxruntime-node')
    return true
  } catch {
    return false
  }
}

function electronApi() {
  try {
    const electron = require('electron')
    if (electron && electron.utilityProcess && electron.nativeImage) return electron
  } catch {
    /* 非 Electron 环境（如单元测试）返回 null。 */
  }
  return null
}

async function safeStat(target) {
  try {
    return await fs.stat(target)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return null
  }
}

async function isFile(dir, name) {
  const stat = await safeStat(path.join(dir, name))
  return !!stat && stat.isFile() && stat.size > 0
}

async function fileSize(dir, name) {
  const stat = await safeStat(path.join(dir, name))
  return stat && stat.isFile() ? stat.size : 0
}

/** 校验模型目录，返回 `{ modelReady, missingFiles, totalBytes }`。 */
async function inspectModelDir(dir) {
  const missingFiles = []
  for (const name of REQUIRED_FILES) {
    if (!(await isFile(dir, name))) missingFiles.push(name)
  }
  let hasDecoder = false
  for (const name of DECODER_FILES) {
    if (await isFile(dir, name)) { hasDecoder = true; break }
  }
  if (!hasDecoder) missingFiles.push('decoder_model.onnx')

  let totalBytes = 0
  for (const name of new Set([...REQUIRED_FILES, ...DECODER_FILES])) {
    totalBytes += await fileSize(dir, name)
  }
  return { modelReady: missingFiles.length === 0, missingFiles, totalBytes }
}

// —— utilityProcess 生命周期 ——

function ensureWorker() {
  if (worker) return worker
  const electron = electronApi()
  if (!electron) throw new Error('onnxruntime-node 运行时不可用')
  const child = electron.utilityProcess.fork(path.join(__dirname, 'ocr-worker.cjs'))
  child.on('message', (message) => handleMessage(message))
  child.on('exit', () => handleExit(child))
  worker = child
  return child
}

function rejectAllPending(error) {
  for (const entry of pending.values()) {
    clearTimeout(entry.timer)
    entry.reject(error)
  }
  pending.clear()
}

function stopWorker(reason) {
  const w = worker
  worker = null
  activeBackend = ''
  if (w) {
    rejectAllPending(new Error(reason))
    try { w.postMessage({ id: nextId++, type: 'dispose' }) } catch { /* 忽略 */ }
    // 给 worker 短暂时间释放 ONNX 会话（显存），随后兜底强杀。
    setTimeout(() => { try { w.kill() } catch { /* 忽略 */ } }, 2000)
  }
}

function handleExit(child) {
  if (worker !== child) return
  worker = null
  activeBackend = ''
  lastError = '识别进程异常退出，将在下次识别时自动重建'
  rejectAllPending(new Error(lastError))
}

function handleMessage(raw) {
  // 兼容父进程侧 MessageEvent 包裹与直接透传两种形态。
  const message = raw && typeof raw === 'object' && 'data' in raw && !('id' in raw) ? raw.data : raw
  if (!message || typeof message.id !== 'number') return
  const entry = pending.get(message.id)
  if (!entry) return
  clearTimeout(entry.timer)
  pending.delete(message.id)
  if (message.ok) entry.resolve(message)
  else entry.reject(new Error(message.error || '识别失败'))
}

function request(w, message, timeoutMs) {
  return new Promise((resolve, reject) => {
    const id = nextId++
    const timer = setTimeout(() => {
      pending.delete(id)
      if (worker === w) stopWorker('识别超时（45 秒）')
      reject(new Error('识别超时（45 秒）'))
    }, timeoutMs)
    pending.set(id, { resolve, reject, timer })
    try {
      w.postMessage({ ...message, id })
    } catch (error) {
      clearTimeout(timer)
      pending.delete(id)
      reject(error)
    }
  })
}

function resetIdleTimer() {
  clearTimeout(idleTimer)
  idleTimer = setTimeout(() => {
    if (worker) stopWorker('识别进程已空闲释放')
  }, IDLE_TIMEOUT_MS)
}

// —— 图像安全读取与回落 ——

function toRgbImage(bytes) {
  const decoded = decodePng(bytes)
  if (decoded) return decoded
  const electron = electronApi()
  if (!electron || !electron.nativeImage) throw new Error('无法解析图像格式（隔行/调色板等）')
  const image = electron.nativeImage.createFromBuffer(Buffer.from(bytes))
  if (!image || image.isEmpty()) throw new Error('无法解析图像格式')
  const size = image.getSize()
  const bitmap = image.toBitmap()
  if (!bitmap) throw new Error('无法解析图像格式')
  return bgraToRgbOnWhite(bitmap, size.width, size.height)
}

// —— 对外 API ——

async function status(userData) {
  const config = await resolveConfig(userData)
  const runtime = runtimeAvailable()
  const inspected = await inspectModelDir(config.modelDir)
  return {
    available: runtime && inspected.modelReady,
    runtimeAvailable: runtime,
    backend: activeBackend,
    preferredBackend: config.preferredBackend,
    modelReady: inspected.modelReady,
    modelDir: config.modelDir,
    missingFiles: inspected.missingFiles,
    mirror: config.mirror,
    downloading,
    lastError,
  }
}

async function runRecognize(userData, assetPath, readAssetFn) {
  const config = await resolveConfig(userData)
  if (!runtimeAvailable()) return { ok: false, error: 'onnxruntime-node 运行时不可用' }
  const inspected = await inspectModelDir(config.modelDir)
  if (!inspected.modelReady) {
    return { ok: false, error: '未安装模型（Pix2Text MFR 1.5 ONNX），请在偏好设置中下载或选择本地模型目录' }
  }
  const bytes = await readAssetFn(assetPath)
  const image = toRgbImage(bytes)
  const w = ensureWorker()
  resetIdleTimer()
  try {
    const response = await request(w, {
      type: 'recognize',
      modelDir: config.modelDir,
      preferredBackend: config.preferredBackend,
      rgbBytes: image.rgb,
      width: image.width,
      height: image.height,
    }, RECOGNIZE_TIMEOUT_MS)
    activeBackend = response.backend || activeBackend
    lastError = ''
    resetIdleTimer()
    return { ok: true, latex: response.latex, backend: response.backend }
  } catch (error) {
    lastError = error && error.message ? error.message : String(error)
    throw error
  }
}

/** 串行调度识别，绝不阻塞摘录主流程。返回 `{ ok, latex, backend }` 或 `{ ok: false, error }`。 */
function recognize(userData, assetPath, readAssetFn) {
  const run = () => runRecognize(userData, assetPath, readAssetFn)
  const result = queue.then(run, run)
  queue = result.then(() => {}, () => {})
  return result
}

async function configure(userData, patch) {
  const raw = await readConfig(userData)
  const next = { ...raw }
  let resetNeeded = false
  if (patch && typeof patch === 'object') {
    if (typeof patch.modelDir === 'string' && patch.modelDir) {
      const modelDir = sanitizeModelDir(patch.modelDir, userData)
      if (next.modelDir !== modelDir) resetNeeded = true
      next.modelDir = modelDir
    }
    if (['auto', 'directml', 'cpu'].includes(patch.preferredBackend)) {
      if (next.preferredBackend !== patch.preferredBackend) resetNeeded = true
      next.preferredBackend = patch.preferredBackend
    }
    if (['hf-mirror', 'huggingface'].includes(patch.mirror)) {
      next.mirror = patch.mirror
    }
  }
  await fs.mkdir(userData, { recursive: true })
  await fs.writeFile(configPath(userData), JSON.stringify(next, null, 2), 'utf8')
  if (resetNeeded) stopWorker('模型配置已变更')
  return { ok: true }
}

async function chooseModelDir(userData, showOpenDialog) {
  const config = await resolveConfig(userData)
  const result = await showOpenDialog({
    title: '选择公式识别模型目录',
    defaultPath: config.modelDir,
    properties: ['openDirectory', 'createDirectory'],
    buttonLabel: '选择模型目录',
  })
  if (!result || result.canceled || !result.filePaths || !result.filePaths[0]) return { canceled: true }
  const modelDir = result.filePaths[0]
  await configure(userData, { modelDir })
  const inspected = await inspectModelDir(modelDir)
  return { canceled: false, modelDir, modelReady: inspected.modelReady, missingFiles: inspected.missingFiles }
}

async function downloadToFile(res, part, file, fileIndex, total, onProgress) {
  const handle = await fs.open(part, 'w')
  try {
    const reader = res.body.getReader()
    let received = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      received += value.byteLength
      await handle.writeFile(value)
      onProgress?.({
        file,
        fileIndex,
        totalFiles: DOWNLOAD_FILES.length,
        receivedBytes: received,
        totalBytes: total,
        percent: total ? Math.min(100, Math.round((received / total) * 100)) : 0,
      })
    }
  } finally {
    await handle.close()
  }
}

async function downloadModel(userData, opts, onProgress) {
  if (downloading) throw new Error('模型下载已在进行中')
  const config = await resolveConfig(userData)
  const mirror = opts && ['hf-mirror', 'huggingface'].includes(opts.mirror) ? opts.mirror : config.mirror
  const modelDir = opts && typeof opts.modelDir === 'string' && opts.modelDir ? opts.modelDir : config.modelDir
  const base = mirrorBaseUrl(mirror)
  downloading = true
  abortController = new AbortController()
  const signal = abortController.signal
  try {
    await fs.mkdir(modelDir, { recursive: true })
    for (let i = 0; i < DOWNLOAD_FILES.length; i++) {
      const file = DOWNLOAD_FILES[i]
      const target = path.join(modelDir, file.name)
      const stat = await safeStat(target)
      if (stat && stat.isFile() && stat.size > 0) {
        await verifyModelFile(target, file.name)
        onProgress?.({
          file: file.name,
          fileIndex: i,
          totalFiles: DOWNLOAD_FILES.length,
          receivedBytes: stat.size,
          totalBytes: stat.size,
          percent: 100,
        })
        continue
      }
      const res = await fetch(base + file.name, { signal })
      if (!res.ok) {
        if (file.optional && (res.status === 404 || res.status === 403)) continue
        throw new Error(`下载失败 ${file.name}：HTTP ${res.status}`)
      }
      const total = Number(res.headers.get('content-length') || 0)
      const part = `${target}.part`
      try {
        await downloadToFile(res, part, file.name, i, total, onProgress)
        await verifyModelFile(part, file.name)
        await fs.rename(part, target)
      } catch (error) {
        await fs.rm(part, { force: true }).catch(() => {})
        throw error
      }
    }
    stopWorker('模型已更新')
    return { ok: true }
  } finally {
    downloading = false
    abortController = null
  }
}

async function cancelDownload() {
  if (abortController) abortController.abort()
  return { ok: true }
}

function shutdown() {
  clearTimeout(idleTimer)
  idleTimer = null
  if (abortController) abortController.abort()
  const w = worker
  worker = null
  if (w) {
    try { w.postMessage({ id: nextId++, type: 'dispose' }) } catch { /* 忽略 */ }
    try { w.kill() } catch { /* 忽略 */ }
  }
  rejectAllPending(new Error('应用正在退出'))
}

module.exports = {
  status,
  recognize,
  configure,
  chooseModelDir,
  downloadModel,
  cancelDownload,
  shutdown,
  inspectModelDir,
  mirrorBaseUrl,
  runtimeAvailable,
  defaultModelDir,
  normalizeConfig,
  REQUIRED_FILES,
  DECODER_FILES,
  DOWNLOAD_FILES,
  MIRRORS,
}
