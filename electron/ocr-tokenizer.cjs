'use strict'

/**
 * 零外部依赖的 HuggingFace Byte-Level BPE `tokenizer.json` 解码器。
 *
 * - 从 `model.vocab` 与 `added_tokens` 构建 `id -> token` 映射与 `specialIds` 集合；
 * - 从 `config.json` 与 `generation_config.json` 读取
 *   `decoder_start_token_id` / `bos_token_id` / `eos_token_id` / `pad_token_id`（带安全回落）；
 * - 实现标准 GPT-2 / RoBERTa 字节级 BPE Unicode 逆向字节映射（含 `Ġ` 转空格等）
 *   与 UTF-8 解码，跳过特殊 token，输出干净的 LaTeX 字符串。
 */

const fs = require('node:fs')
const path = require('node:path')

/** 生成 GPT-2 风格的 `byte -> unicode codepoint` 映射（与参考实现字节序一致）。 */
function buildByteToUnicode() {
  const initial = []
  for (let b = 33; b <= 126; b++) initial.push(b) // !..~
  for (let b = 161; b <= 172; b++) initial.push(b) // ¡..¬
  for (let b = 174; b <= 255; b++) initial.push(b) // ®..ÿ
  const present = new Set(initial)
  const bytes = initial.slice()
  const codepoints = initial.slice()
  let n = 0
  for (let b = 0; b < 256; b++) {
    if (!present.has(b)) {
      bytes.push(b)
      codepoints.push(256 + n)
      n++
    }
  }
  const map = {}
  for (let i = 0; i < 256; i++) map[bytes[i]] = codepoints[i]
  return map
}

const BYTE_TO_UNICODE = buildByteToUnicode()
const UNICODE_TO_BYTE = new Map()
for (const [byte, codepoint] of Object.entries(BYTE_TO_UNICODE)) {
  UNICODE_TO_BYTE.set(codepoint, Number(byte))
}

/** 把拼接后的 BPE token 字符串（含 `Ġ` 等占位符）解码为 UTF-8 文本。 */
function decodeByteLevelBpe(text) {
  const bytes = []
  for (const ch of String(text)) {
    const byte = UNICODE_TO_BYTE.get(ch.codePointAt(0))
    if (byte != null) {
      bytes.push(byte)
    } else {
      for (const b of Buffer.from(ch, 'utf8')) bytes.push(b)
    }
  }
  return Buffer.from(bytes).toString('utf8')
}

const SPECIAL_TOKEN_PATTERN = /^<[^<>]*>$/

/** 纯函数：从 tokenizer.json 解析出 id 映射与 special ids。 */
function parseTokenizer(tokenizerJson) {
  const vocab = (tokenizerJson && tokenizerJson.model && tokenizerJson.model.vocab) || {}
  const idToToken = new Map()
  for (const [token, id] of Object.entries(vocab)) {
    const num = Number(id)
    if (Number.isFinite(num)) idToToken.set(num, token)
  }
  const specialIds = new Set()
  for (const entry of tokenizerJson && Array.isArray(tokenizerJson.added_tokens) ? tokenizerJson.added_tokens : []) {
    if (!entry || typeof entry.id !== 'number' && typeof entry.id !== 'string') continue
    const id = Number(entry.id)
    if (!Number.isFinite(id)) continue
    const content = typeof entry.content === 'string' ? entry.content : ''
    idToToken.set(id, content)
    if (entry.special || SPECIAL_TOKEN_PATTERN.test(content)) specialIds.add(id)
  }
  // 词表中形如 `<s>` / `</s>` / `<pad>` 的 token 一律按特殊 token 跳过。
  for (const [id, token] of idToToken) {
    if (SPECIAL_TOKEN_PATTERN.test(token)) specialIds.add(id)
  }
  return { idToToken, specialIds }
}

/** 按优先级在多个 JSON 配置源中查找首个存在的数字 id。 */
function pickId(keys, ...sources) {
  for (const source of sources) {
    if (!source || typeof source !== 'object') continue
    for (const key of keys) {
      const value = source[key]
      if (typeof value === 'number' && Number.isFinite(value)) return value
    }
  }
  return undefined
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return {}
  }
}

/**
 * 加载完整 tokenizer 与生成配置。
 * 返回 `{ decode, idToToken, specialIds, decoderStartTokenId, bosTokenId, eosTokenId, padTokenId }`。
 */
function loadTokenizer(modelDir) {
  const tokenizerJson = readJson(path.join(modelDir, 'tokenizer.json'))
  const config = readJson(path.join(modelDir, 'config.json'))
  const generation = readJson(path.join(modelDir, 'generation_config.json'))
  const { idToToken, specialIds } = parseTokenizer(tokenizerJson)

  const decoderStartTokenId = pickId(['decoder_start_token_id', 'bos_token_id'], generation, config) ?? 0
  const bosTokenId = pickId(['bos_token_id'], generation, config) ?? 0
  const eosTokenId = pickId(['eos_token_id'], generation, config) ?? 2
  const padTokenId = pickId(['pad_token_id'], generation, config) ?? 1

  return {
    idToToken,
    specialIds,
    decoderStartTokenId,
    bosTokenId,
    eosTokenId,
    padTokenId,
    decode(ids) {
      let text = ''
      for (const id of ids) {
        if (specialIds.has(id)) continue
        const token = idToToken.get(id)
        if (token == null || token === '') continue
        text += token
      }
      return decodeByteLevelBpe(text)
    },
  }
}

module.exports = {
  buildByteToUnicode,
  decodeByteLevelBpe,
  parseTokenizer,
  loadTokenizer,
  SPECIAL_TOKEN_PATTERN,
}
