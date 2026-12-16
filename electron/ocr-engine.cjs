'use strict'

/**
 * Vision-Encoder-Decoder 贪心自回归 ONNX 推理引擎（Pix2Text MFR 1.5）。
 *
 * - 从 `modelDir` 加载 `encoder_model.onnx` 与 `decoder_model.onnx`
 *   （若无 `decoder_model.onnx` 则兼容 `decoder_model_merged.onnx`）；
 * - DirectML GPU → CPU 自动回落：Windows 下 `preferredBackend` 为
 *   `'auto'` / `'directml'` 时先尝试 `['dml']`，失败平滑回落 `['cpu']`，
 *   记录实际生效的 `activeBackend`；
 * - 贪心自回归：编码器出 `encoder_hidden_states`，解码器按最后一步 logits
 *   argmax 逐 token 生成，遇 `eos_token_id` 或 `maxNewTokens` 终止；
 * - 暴露 `dispose()` 释放 ONNX 会话资源。
 */

const fs = require('node:fs')
const path = require('node:path')
const { loadTokenizer } = require('./ocr-tokenizer.cjs')

const DEFAULT_MAX_NEW_TOKENS = 512

function sessionOptions(provider) {
  return provider === 'dml'
    ? { executionProviders: ['dml'], graphOptimizationLevel: 'all' }
    : { executionProviders: ['cpu'], graphOptimizationLevel: 'all' }
}

async function createSession(ort, modelPath, provider) {
  return ort.InferenceSession.create(modelPath, sessionOptions(provider))
}

function argmax(array, start, end) {
  let best = start
  let bestValue = array[start]
  for (let i = start + 1; i < end; i++) {
    if (array[i] > bestValue) {
      bestValue = array[i]
      best = i
    }
  }
  return best
}

function resolveModelPaths(modelDir) {
  const encoder = path.join(modelDir, 'encoder_model.onnx')
  let decoder = path.join(modelDir, 'decoder_model.onnx')
  if (!fs.existsSync(decoder)) decoder = path.join(modelDir, 'decoder_model_merged.onnx')
  return { encoder, decoder }
}

class OcrEngine {
  /**
   * @param {object} options
   * @param {string} options.modelDir 模型目录
   * @param {'auto'|'directml'|'cpu'} [options.preferredBackend='auto']
   * @param {number} [options.maxNewTokens=512]
   * @param {object|null} [options.ortImpl] 测试注入的 onnxruntime 实现
   * @param {string} [options.platform] 测试注入的平台名（默认 process.platform）
   * @param {object|null} [options.tokenizer] 测试注入的 tokenizer（含 decode/decoderStartTokenId/eosTokenId）
   */
  constructor(options) {
    this.modelDir = options.modelDir
    this.preferredBackend = options.preferredBackend || 'auto'
    this.maxNewTokens = options.maxNewTokens || DEFAULT_MAX_NEW_TOKENS
    this.ortImpl = options.ortImpl || null
    this.platform = options.platform || process.platform
    this.tokenizer = options.tokenizer || null
    this.ort = null
    this.encoderSession = null
    this.decoderSession = null
    this.activeBackend = 'cpu'
    this.lastFallbackError = null
  }

  async init() {
    const ort = this.ortImpl || require('onnxruntime-node')
    this.ort = ort
    if (!this.tokenizer) this.tokenizer = loadTokenizer(this.modelDir)
    this.decoderStartTokenId = this.tokenizer.decoderStartTokenId ?? 0
    this.eosTokenId = this.tokenizer.eosTokenId ?? 2

    const { encoder, decoder } = resolveModelPaths(this.modelDir)
    const wantDml = this.platform === 'win32' && (this.preferredBackend === 'auto' || this.preferredBackend === 'directml')
    let backend = 'cpu'
    let encoderSession = null
    let decoderSession = null
    if (wantDml) {
      try {
        encoderSession = await createSession(ort, encoder, 'dml')
        decoderSession = await createSession(ort, decoder, 'dml')
        backend = 'directml'
      } catch (error) {
        this.lastFallbackError = error && error.message ? error.message : String(error)
        await releaseQuietly(encoderSession)
        await releaseQuietly(decoderSession)
        encoderSession = null
        decoderSession = null
      }
    }
    if (!encoderSession) {
      encoderSession = await createSession(ort, encoder, 'cpu')
      decoderSession = await createSession(ort, decoder, 'cpu')
      backend = 'cpu'
    }
    this.encoderSession = encoderSession
    this.decoderSession = decoderSession
    this.activeBackend = backend
    return this
  }

  /** 运行编码器 + 贪心自回归解码，返回 `{ latex, backend }`。 */
  async recognize(pixelValues, dims = [1, 3, 384, 384]) {
    if (!this.encoderSession || !this.decoderSession) throw new Error('识别引擎尚未初始化')
    const ort = this.ort

    const encoderFeed = { pixel_values: new ort.Tensor('float32', pixelValues, dims) }
    const encoderOutputs = await this.encoderSession.run(encoderFeed)
    const hidden = encoderOutputs[this.encoderSession.outputNames[0]]
    const encoderSeqLen = hidden.dims[1]

    const decoderNames = new Set(this.decoderSession.inputNames)
    const inputIds = [this.decoderStartTokenId]
    const generated = []
    for (let step = 0; step < this.maxNewTokens; step++) {
      const feeds = {}
      feeds.input_ids = new ort.Tensor('int64', BigInt64Array.from(inputIds, (v) => BigInt(v)), [1, inputIds.length])
      feeds.encoder_hidden_states = hidden
      if (decoderNames.has('encoder_attention_mask')) {
        feeds.encoder_attention_mask = new ort.Tensor('int64', new BigInt64Array(encoderSeqLen).fill(1n), [1, encoderSeqLen])
      }
      if (decoderNames.has('use_cache_branch')) {
        feeds.use_cache_branch = new ort.Tensor('bool', new Uint8Array([0]), [1])
      }
      const outputs = await this.decoderSession.run(feeds)
      const logits = outputs[this.decoderSession.outputNames[0]]
      const vocab = logits.dims[logits.dims.length - 1]
      const seqLen = logits.dims[logits.dims.length - 2]
      const start = (seqLen - 1) * vocab
      const nextId = argmax(logits.data, start, start + vocab) - start
      if (nextId === this.eosTokenId) break
      generated.push(nextId)
      inputIds.push(nextId)
    }
    const latex = this.tokenizer.decode(generated)
    return { latex, backend: this.activeBackend }
  }

  async dispose() {
    const sessions = [this.encoderSession, this.decoderSession]
    this.encoderSession = null
    this.decoderSession = null
    await releaseQuietly(sessions[0])
    await releaseQuietly(sessions[1])
  }
}

async function releaseQuietly(session) {
  if (!session) return
  try {
    if (typeof session.release === 'function') await session.release()
  } catch {
    /* 忽略释放异常。 */
  }
}

/** 创建并初始化一个引擎实例。 */
async function createOcrEngine(options) {
  const engine = new OcrEngine(options)
  await engine.init()
  return engine
}

module.exports = { OcrEngine, createOcrEngine, createSession, sessionOptions, argmax, resolveModelPaths, DEFAULT_MAX_NEW_TOKENS }
