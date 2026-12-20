import test from 'node:test'
import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import pngModule from '../electron/ocr-png.cjs'
import preprocessModule from '../electron/ocr-preprocess.cjs'
import tokenizerModule from '../electron/ocr-tokenizer.cjs'
import engineModule from '../electron/ocr-engine.cjs'
import serviceModule from '../electron/ocr-service.cjs'

const { decodePng, bgraToRgbOnWhite } = pngModule as {
  decodePng: (bytes: Uint8Array | Buffer) => { width: number; height: number; rgb: Uint8Array } | null
  bgraToRgbOnWhite: (bgra: Uint8Array, width: number, height: number) => { width: number; height: number; rgb: Uint8Array }
}
const { parsePreprocessConfig, preprocessRgb } = preprocessModule as {
  parsePreprocessConfig: (raw: unknown) => { targetHeight: number; targetWidth: number; mean: number[]; std: number[]; rescaleFactor: number }
  preprocessRgb: (rgb: Uint8Array, width: number, height: number, config: Record<string, unknown>) => Float32Array
}
const { decodeByteLevelBpe, buildByteToUnicode, parseTokenizer, loadTokenizer } = tokenizerModule as {
  decodeByteLevelBpe: (text: string) => string
  buildByteToUnicode: () => Record<number, number>
  parseTokenizer: (json: unknown) => { idToToken: Map<number, string>; specialIds: Set<number> }
  loadTokenizer: (modelDir: string) => {
    idToToken: Map<number, string>
    specialIds: Set<number>
    decoderStartTokenId: number
    bosTokenId: number
    eosTokenId: number
    padTokenId: number
    decode: (ids: number[]) => string
  }
}
const { createOcrEngine } = engineModule as {
  createOcrEngine: (options: Record<string, unknown>) => Promise<{
    activeBackend: string
    lastFallbackError: string | null
    recognize: (pixel: Float32Array, dims?: number[]) => Promise<{ latex: string; backend: string }>
    dispose: () => Promise<void>
  }>
}
const { inspectModelDir, configure, recognize, mirrorBaseUrl, normalizeConfig, defaultModelDir } = serviceModule as {
  inspectModelDir: (dir: string) => Promise<{ modelReady: boolean; missingFiles: string[]; totalBytes: number }>
  configure: (userData: string, patch: Record<string, unknown>) => Promise<{ ok: boolean }>
  recognize: (userData: string, assetPath: string, readAssetFn: (key: string) => Promise<Uint8Array>) => Promise<{ ok: boolean; latex?: string; error?: string }>
  mirrorBaseUrl: (mirror: string) => string
  normalizeConfig: (raw: Record<string, unknown>, userData: string) => { modelDir: string; preferredBackend: string; mirror: string }
  defaultModelDir: (userData: string) => string
}

// —— PNG 构造辅助（不校验 CRC，解码器不读 CRC） ——
function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, 'ascii')
  return Buffer.concat([head, data, Buffer.alloc(4)])
}

function buildPng(width: number, height: number, colorType: number, rows: Buffer[]): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = colorType
  const idat = zlib.deflateSync(Buffer.concat(rows))
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))])
}

function tmpdir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

// —— 1. PNG 解码 ——

test('PNG：灰度 + 全部 5 种扫描线滤波解码', () => {
  const width = 2
  const height = 5
  const rows = [
    Buffer.concat([Buffer.from([0]), Buffer.from([10, 20])]),
    Buffer.concat([Buffer.from([1]), Buffer.from([30, 10])]),
    Buffer.concat([Buffer.from([2]), Buffer.from([20, 20])]),
    Buffer.concat([Buffer.from([3]), Buffer.from([45, 15])]),
    Buffer.concat([Buffer.from([4]), Buffer.from([20, 10])]),
  ]
  const decoded = decodePng(buildPng(width, height, 0, rows))
  assert.ok(decoded)
  assert.equal(decoded!.width, 2)
  assert.equal(decoded!.height, 5)
  // 每行两像素，灰度 → RGB 三通道同值
  const expected = [10, 10, 10, 20, 20, 20, 30, 30, 30, 40, 40, 40, 50, 50, 50, 60, 60, 60, 70, 70, 70, 80, 80, 80, 90, 90, 90, 100, 100, 100]
  assert.deepEqual(Array.from(decoded!.rgb), expected)
})

test('PNG：RGB 解码', () => {
  const decoded = decodePng(buildPng(1, 1, 2, [Buffer.concat([Buffer.from([0]), Buffer.from([255, 0, 128])])]))
  assert.ok(decoded)
  assert.deepEqual(Array.from(decoded!.rgb), [255, 0, 128])
})

test('PNG：RGBA 白底合成（不透明 / 全透明 / 半透明）', () => {
  const opaque = decodePng(buildPng(1, 1, 6, [Buffer.concat([Buffer.from([0]), Buffer.from([255, 0, 0, 255])])]))
  assert.deepEqual(Array.from(opaque!.rgb), [255, 0, 0])

  const transparent = decodePng(buildPng(1, 1, 6, [Buffer.concat([Buffer.from([0]), Buffer.from([0, 0, 0, 0])])]))
  assert.deepEqual(Array.from(transparent!.rgb), [255, 255, 255])

  // a=51：合成值恰好为整数（100/5+204=224 等）
  const semi = decodePng(buildPng(1, 1, 6, [Buffer.concat([Buffer.from([0]), Buffer.from([100, 150, 200, 51])])]))
  assert.deepEqual(Array.from(semi!.rgb), [224, 234, 244])
})

test('PNG：隔行 / 调色板 / 非 8-bit 返回 null', () => {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(2, 0)
  ihdr.writeUInt32BE(2, 4)
  ihdr[8] = 8
  ihdr[9] = 0
  ihdr[12] = 1 // interlace
  const interlace = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IEND', Buffer.alloc(0))])
  assert.equal(decodePng(interlace), null)

  const paletteIhdr = Buffer.from(ihdr)
  paletteIhdr[9] = 3 // 调色板
  paletteIhdr[12] = 0
  const palette = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', paletteIhdr), chunk('IEND', Buffer.alloc(0))])
  assert.equal(decodePng(palette), null)
})

test('bgraToRgbOnWhite 白底合成', () => {
  const result = bgraToRgbOnWhite(new Uint8Array([0, 0, 255, 255, 255, 255, 255, 0]), 2, 1)
  // 像素 0：B=0,G=0,R=255,不透明 → 红；像素 1：全透明 → 白
  assert.deepEqual(Array.from(result.rgb), [255, 0, 0, 255, 255, 255])
})

// —— 2. 预处理 ——

test('预处理：缺失字段回落到默认参数', () => {
  const cfg = parsePreprocessConfig({})
  assert.equal(cfg.targetHeight, 384)
  assert.equal(cfg.targetWidth, 384)
  assert.deepEqual(cfg.mean, [0.5, 0.5, 0.5])
  assert.deepEqual(cfg.std, [0.5, 0.5, 0.5])
  assert.equal(cfg.rescaleFactor, 1 / 255)
})

test('预处理：NCHW 排列 + 双线性 + 归一化', () => {
  // 1x2 RGB 图缩放到 1x2（恒等），mean=0,std=1,rescale=1 → 直接输出
  const rgb = new Uint8Array([10, 20, 30, 40, 50, 60])
  const out = preprocessRgb(rgb, 2, 1, { targetHeight: 1, targetWidth: 2, mean: [0, 0, 0], std: [1, 1, 1], rescaleFactor: 1 })
  // NCHW: c*plane + ty*W + tx, plane=2 → 通道 0:[10,40]，通道 1:[20,50]，通道 2:[30,60]
  assert.deepEqual(Array.from(out), [10, 40, 20, 50, 30, 60])

  // 2x2 纯白图 → 1x1，默认归一化 → (1-0.5)/0.5 = 1
  const white = preprocessRgb(new Uint8Array([255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255]), 2, 2, {
    targetHeight: 1, targetWidth: 1, mean: [0.5, 0.5, 0.5], std: [0.5, 0.5, 0.5], rescaleFactor: 1 / 255,
  })
  assert.deepEqual(Array.from(white), [1, 1, 1])
})

test('预处理：双线性插值（纵向 0→255 半采样）', () => {
  // 1x2 图（上黑下白）缩到 1x1，纵向中点插值 = 127.5
  const rgb = new Uint8Array([0, 0, 0, 255, 255, 255])
  const out = preprocessRgb(rgb, 1, 2, { targetHeight: 1, targetWidth: 1, mean: [0, 0, 0], std: [1, 1, 1], rescaleFactor: 1 })
  assert.deepEqual(Array.from(out), [127.5, 127.5, 127.5])
})

// —— 3. tokenizer ——

test('Byte-Level BPE：Ġ 转空格与 UTF-8 逆向字节映射', () => {
  assert.equal(decodeByteLevelBpe('Ġhello'), ' hello')
  assert.equal(decodeByteLevelBpe('Ġ'), ' ')
  const btu = buildByteToUnicode()
  const ch = (byte: number) => String.fromCodePoint(btu[byte])
  assert.equal(decodeByteLevelBpe(ch(0x48) + ch(0x69)), 'Hi')
  assert.equal(decodeByteLevelBpe(ch(0xc3) + ch(0xa9)), 'é')
})

test('tokenizer：特殊 token 过滤 + id 映射 + config 读取', () => {
  const dir = tmpdir('ocr-tok-')
  try {
    fs.writeFileSync(path.join(dir, 'tokenizer.json'), JSON.stringify({
      model: { vocab: { 'Ġx': 5, 'Ġy': 6 } },
      added_tokens: [
        { id: 0, content: '<s>', special: true },
        { id: 1, content: '<pad>', special: true },
        { id: 2, content: '</s>', special: true },
      ],
    }))
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ bos_token_id: 0, eos_token_id: 2, pad_token_id: 1 }))
    fs.writeFileSync(path.join(dir, 'generation_config.json'), JSON.stringify({ decoder_start_token_id: 2 }))
    const t = loadTokenizer(dir)
    assert.equal(t.decoderStartTokenId, 2)
    assert.equal(t.bosTokenId, 0)
    assert.equal(t.eosTokenId, 2)
    assert.equal(t.padTokenId, 1)
    assert.equal(t.decode([0, 5, 1, 6, 2]), ' x y')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('parseTokenizer：无 added_tokens 时特殊 token 仍被过滤', () => {
  const { idToToken, specialIds } = parseTokenizer({ model: { vocab: { 'Ġa': 3, '</s>': 2, '<s>': 0 } } })
  assert.ok(specialIds.has(2))
  assert.ok(specialIds.has(0))
  assert.equal(idToToken.get(3), 'Ġa')
})

// —— 4. 推理引擎 ——

class MockTensor {
  type: string
  data: unknown
  dims: number[]
  constructor(type: string, data: unknown, dims: number[]) {
    this.type = type
    this.data = data
    this.dims = dims
  }
}

interface MockSession {
  inputNames: string[]
  outputNames: string[]
  run: (feeds: Record<string, MockTensor>) => Promise<Record<string, MockTensor>>
  release: () => Promise<void>
}

function makeMockOrt(options: {
  dmlFails?: boolean
  decoderInputNames?: string[]
  tokenSequence?: number[]
  maxVocab?: number
} = {}) {
  const dmlFails = options.dmlFails ?? false
  const decoderInputNames = options.decoderInputNames ?? ['input_ids', 'encoder_hidden_states']
  const tokenSequence = options.tokenSequence ?? [5, 6, 2]
  const vocab = options.maxVocab ?? 10
  const sessions: { path: string; options: { executionProviders: string[] } }[] = []
  const runs: { label: string; feeds: Record<string, MockTensor> }[] = []
  let released = 0

  function makeSession(label: 'encoder' | 'decoder'): MockSession {
    return {
      inputNames: label === 'encoder' ? ['pixel_values'] : decoderInputNames,
      outputNames: [label === 'encoder' ? 'last_hidden_state' : 'logits'],
      run: async (feeds) => {
        runs.push({ label, feeds })
        if (label === 'encoder') {
          return { last_hidden_state: new MockTensor('float32', new Float32Array(32), [1, 4, 8]) }
        }
        const seqLen = (feeds.input_ids.dims as number[])[1]
        const logits = new Float32Array(seqLen * vocab)
        const next = tokenSequence[Math.min(seqLen - 1, tokenSequence.length - 1)]
        logits[(seqLen - 1) * vocab + next] = 100
        return { logits: new MockTensor('float32', logits, [1, seqLen, vocab]) }
      },
      release: async () => { released++ },
    }
  }

  return {
    Tensor: MockTensor,
    InferenceSession: {
      create: async (modelPath: string, opts: { executionProviders: string[] }) => {
        if (opts.executionProviders[0] === 'dml' && dmlFails) throw new Error('DML unavailable on this device')
        sessions.push({ path: modelPath, options: opts })
        return makeSession(modelPath.includes('encoder') ? 'encoder' : 'decoder')
      },
    },
    __calls: { sessions, runs, releasedCount: () => released },
  }
}

const baseEngineOptions = (ort: ReturnType<typeof makeMockOrt>) => ({
  modelDir: path.join(os.tmpdir(), 'ocr-engine-nonexistent'),
  ortImpl: ort,
  platform: 'linux',
  tokenizer: { decode: (ids: number[]) => ids.join(','), decoderStartTokenId: 0, eosTokenId: 2 },
})

test('引擎：编码-解码循环、EOS 终止与 backend 透传', async () => {
  const ort = makeMockOrt({ tokenSequence: [5, 6, 2] })
  const engine = await createOcrEngine(baseEngineOptions(ort) as never)
  const result = await engine.recognize(new Float32Array(3 * 384 * 384), [1, 3, 384, 384])
  assert.equal(result.latex, '5,6')
  assert.equal(result.backend, 'cpu')
  // 编码器跑 1 次，解码器跑 3 步（预测 5、6、EOS）
  const encoderRuns = ort.__calls.runs.filter((r) => r.label === 'encoder')
  const decoderRuns = ort.__calls.runs.filter((r) => r.label === 'decoder')
  assert.equal(encoderRuns.length, 1)
  assert.equal(decoderRuns.length, 3)
  // 编码器输入为 NCHW float32
  const pixel = encoderRuns[0].feeds.pixel_values
  assert.equal(pixel.type, 'float32')
  assert.deepEqual(pixel.dims, [1, 3, 384, 384])
  // 首步 input_ids 为 [decoderStartTokenId]
  assert.equal((decoderRuns[0].feeds.input_ids.data as BigInt64Array)[0], 0n)
})

test('引擎：maxNewTokens 限制截断', async () => {
  const ort = makeMockOrt({ tokenSequence: [5, 5, 5, 5, 5] })
  const engine = await createOcrEngine({ ...baseEngineOptions(ort), maxNewTokens: 3 } as never)
  const result = await engine.recognize(new Float32Array(1))
  assert.equal(result.latex, '5,5,5')
  assert.equal(ort.__calls.runs.filter((r) => r.label === 'decoder').length, 3)
})

test('引擎：可选 encoder_attention_mask / use_cache_branch 按需喂入', async () => {
  const ort = makeMockOrt({ decoderInputNames: ['input_ids', 'encoder_hidden_states', 'encoder_attention_mask', 'use_cache_branch'], tokenSequence: [7, 2] })
  const engine = await createOcrEngine(baseEngineOptions(ort) as never)
  await engine.recognize(new Float32Array(1))
  const feeds = ort.__calls.runs.find((r) => r.label === 'decoder')!.feeds
  const mask = feeds.encoder_attention_mask
  assert.ok(mask)
  assert.equal(mask.type, 'int64')
  assert.deepEqual(mask.dims, [1, 4])
  assert.ok((mask.data as BigInt64Array).every((v) => v === 1n))
  const branch = feeds.use_cache_branch
  assert.equal(branch.type, 'bool')
  assert.deepEqual(Array.from(branch.data as Uint8Array), [0])
})

test('引擎：无 encoder_attention_mask 输入时不喂入', async () => {
  const ort = makeMockOrt({ decoderInputNames: ['input_ids', 'encoder_hidden_states'], tokenSequence: [7, 2] })
  const engine = await createOcrEngine(baseEngineOptions(ort) as never)
  await engine.recognize(new Float32Array(1))
  const feeds = ort.__calls.runs.find((r) => r.label === 'decoder')!.feeds
  assert.ok(!('encoder_attention_mask' in feeds))
  assert.ok(!('use_cache_branch' in feeds))
})

test('引擎：DirectML 失败平滑回落 CPU 并记录 activeBackend', async () => {
  const ort = makeMockOrt({ dmlFails: true, tokenSequence: [3, 2] })
  const engine = await createOcrEngine({ ...baseEngineOptions(ort), platform: 'win32', preferredBackend: 'auto' } as never)
  const result = await engine.recognize(new Float32Array(1))
  assert.equal(result.backend, 'cpu')
  assert.equal(engine.activeBackend, 'cpu')
  assert.ok(engine.lastFallbackError)
  const providers = ort.__calls.sessions.map((s) => s.options.executionProviders[0])
  assert.ok(providers.every((p) => p === 'cpu'))
})

test('引擎：DirectML 可用时使用 directml', async () => {
  const ort = makeMockOrt({ tokenSequence: [3, 2] })
  const engine = await createOcrEngine({ ...baseEngineOptions(ort), platform: 'win32', preferredBackend: 'directml' } as never)
  const result = await engine.recognize(new Float32Array(1))
  assert.equal(result.backend, 'directml')
  assert.ok(ort.__calls.sessions.every((s) => s.options.executionProviders[0] === 'dml'))
})

test('引擎：非 Windows 直接使用 CPU', async () => {
  const ort = makeMockOrt({ tokenSequence: [3, 2] })
  const engine = await createOcrEngine({ ...baseEngineOptions(ort), platform: 'darwin', preferredBackend: 'auto' } as never)
  const result = await engine.recognize(new Float32Array(1))
  assert.equal(result.backend, 'cpu')
  assert.ok(ort.__calls.sessions.every((s) => s.options.executionProviders[0] === 'cpu'))
})

test('引擎：dispose 释放两个会话', async () => {
  const ort = makeMockOrt({ tokenSequence: [3, 2] })
  const engine = await createOcrEngine(baseEngineOptions(ort) as never)
  await engine.dispose()
  assert.equal(ort.__calls.releasedCount(), 2)
})

// —— 5. 服务 ——

test('服务：inspectModelDir 完整与缺失检测', async () => {
  const dir = tmpdir('ocr-models-')
  try {
    const files = ['encoder_model.onnx', 'decoder_model.onnx', 'tokenizer.json', 'config.json', 'preprocessor_config.json']
    for (const f of files.slice(0, 3)) fs.writeFileSync(path.join(dir, f), 'x')
    const missing = await inspectModelDir(dir)
    assert.equal(missing.modelReady, false)
    assert.deepEqual(missing.missingFiles.sort(), ['config.json', 'preprocessor_config.json'].sort())
    for (const f of files) fs.writeFileSync(path.join(dir, f), 'x')
    const ready = await inspectModelDir(dir)
    assert.equal(ready.modelReady, true)
    assert.deepEqual(ready.missingFiles, [])
    assert.ok(ready.totalBytes > 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('服务：inspectModelDir 兼容 decoder_model_merged.onnx', async () => {
  const dir = tmpdir('ocr-models-merged-')
  try {
    for (const f of ['encoder_model.onnx', 'decoder_model_merged.onnx', 'tokenizer.json', 'config.json', 'preprocessor_config.json']) {
      fs.writeFileSync(path.join(dir, f), 'x')
    }
    const ready = await inspectModelDir(dir)
    assert.equal(ready.modelReady, true)
    assert.deepEqual(ready.missingFiles, [])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('服务：configure 持久化 OCR 配置', async () => {
  const dir = tmpdir('ocr-user-')
  try {
    await configure(dir, { modelDir: '/custom/models', preferredBackend: 'cpu', mirror: 'huggingface' })
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'ocr-config.json'), 'utf8'))
    assert.equal(saved.modelDir, path.normalize('/custom/models'))
    assert.equal(saved.preferredBackend, 'cpu')
    assert.equal(saved.mirror, 'huggingface')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('服务：无模型时 recognize 安全降级返回 error', async () => {
  const dir = tmpdir('ocr-user-')
  try {
    let readCalled = false
    const result = await recognize(dir, 'assets/x.png', async () => {
      readCalled = true
      return new Uint8Array()
    })
    assert.equal(result.ok, false)
    assert.match(result.error ?? '', /未安装模型/)
    assert.equal(readCalled, false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('服务：镜像 URL 生成与非法镜像回落', () => {
  assert.equal(mirrorBaseUrl('hf-mirror'), 'https://hf-mirror.com/breezedeus/pix2text-mfr-1.5/resolve/1cef9f0bdcd6a4c63df7de1311fb0894593340cc/')
  assert.equal(mirrorBaseUrl('huggingface'), 'https://huggingface.co/breezedeus/pix2text-mfr-1.5/resolve/1cef9f0bdcd6a4c63df7de1311fb0894593340cc/')
  assert.equal(mirrorBaseUrl('bogus'), 'https://hf-mirror.com/breezedeus/pix2text-mfr-1.5/resolve/1cef9f0bdcd6a4c63df7de1311fb0894593340cc/')
})

test('服务：normalizeConfig 与默认模型目录', () => {
  const dir = tmpdir('ocr-user-')
  try {
    const cfg = normalizeConfig({}, dir)
    assert.equal(cfg.modelDir, defaultModelDir(dir))
    assert.equal(cfg.preferredBackend, 'auto')
    assert.equal(cfg.mirror, 'hf-mirror')
    const over = normalizeConfig({ modelDir: '/x', preferredBackend: 'cpu', mirror: 'huggingface' }, dir)
    assert.equal(over.modelDir, path.normalize('/x'))
    assert.equal(over.preferredBackend, 'cpu')
    assert.equal(over.mirror, 'huggingface')
    const invalid = normalizeConfig({ modelDir: 'relative-path' }, dir)
    assert.equal(invalid.modelDir, defaultModelDir(dir))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
