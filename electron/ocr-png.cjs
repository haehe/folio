'use strict'

/**
 * 纯 Node.js 8-bit 非隔行 PNG 解码器（零外部依赖，仅 node:zlib）。
 *
 * 支持颜色类型：灰度(0)、RGB(2)、灰度+Alpha(4)、RGBA(6)；
 * 支持全部 5 种扫描线滤波（0=None, 1=Sub, 2=Up, 3=Average, 4=Paeth）。
 * Alpha 一律合成到纯白 #FFFFFF 底色，输出紧凑的 `{ width, height, rgb: Uint8Array }`。
 *
 * 无法解析（隔行、调色板、非 8-bit、损坏数据）时返回 `null`，由主进程回落
 * `nativeImage.createFromBuffer(bytes).toBitmap()` 走 `bgraToRgbOnWhite` 转换。
 */

const zlib = require('node:zlib')

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function channelsFor(colorType) {
  switch (colorType) {
    case 0: return 1 // 灰度
    case 2: return 3 // RGB
    case 4: return 2 // 灰度 + Alpha
    case 6: return 4 // RGBA
    default: return 0 // 调色板(3) 等不支持
  }
}

function paeth(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

/** 将 8-bit 非隔行 PNG 解码为白底 RGB。失败返回 null。 */
function decodePng(bytes) {
  const input = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
  if (input.length < 8 || !input.subarray(0, 8).equals(SIGNATURE)) return null

  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let interlace = 0
  const idat = []
  let offset = 8

  while (offset + 8 <= input.length) {
    const length = input.readUInt32BE(offset)
    const type = input.toString('ascii', offset + 4, offset + 8)
    const data = input.subarray(offset + 8, offset + 8 + length)
    offset += 12 + length
    if (type === 'IHDR') {
      if (length !== 13) return null
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
      interlace = data[12]
    } else if (type === 'IDAT') {
      idat.push(data)
    } else if (type === 'IEND') {
      break
    }
  }

  if (width <= 0 || height <= 0 || width > 0xffff || height > 0xffff) return null
  if (bitDepth !== 8 || interlace !== 0) return null
  const channels = channelsFor(colorType)
  if (channels === 0) return null

  const stride = width * channels
  const expected = height * (stride + 1)
  let raw
  try {
    raw = zlib.inflateSync(Buffer.concat(idat))
  } catch {
    return null
  }
  if (raw.length < expected) return null

  const out = Buffer.alloc(height * stride)
  let previous = Buffer.alloc(stride)
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1)
    const filter = raw[rowStart]
    const line = raw.subarray(rowStart + 1, rowStart + 1 + stride)
    const current = Buffer.alloc(stride)
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? current[x - channels] : 0
      const b = previous[x]
      const c = x >= channels ? previous[x - channels] : 0
      let value = line[x]
      if (filter === 0) {
        // None
      } else if (filter === 1) {
        value += a
      } else if (filter === 2) {
        value += b
      } else if (filter === 3) {
        value += (a + b) >> 1
      } else if (filter === 4) {
        value += paeth(a, b, c)
      } else {
        return null
      }
      current[x] = value & 0xff
    }
    out.set(current, y * stride)
    previous = current
  }

  const rgb = new Uint8Array(width * height * 3)
  for (let i = 0; i < width * height; i++) {
    const o = i * channels
    const d = i * 3
    if (channels === 1) {
      const v = out[o]
      rgb[d] = v; rgb[d + 1] = v; rgb[d + 2] = v
    } else if (channels === 2) {
      const v = out[o]
      const a = out[o + 1]
      const composed = (v * a + 255 * (255 - a)) / 255
      rgb[d] = composed; rgb[d + 1] = composed; rgb[d + 2] = composed
    } else if (channels === 3) {
      rgb[d] = out[o]; rgb[d + 1] = out[o + 1]; rgb[d + 2] = out[o + 2]
    } else {
      const r = out[o], g = out[o + 1], b = out[o + 2], a = out[o + 3]
      rgb[d] = (r * a + 255 * (255 - a)) / 255
      rgb[d + 1] = (g * a + 255 * (255 - a)) / 255
      rgb[d + 2] = (b * a + 255 * (255 - a)) / 255
    }
  }
  return { width, height, rgb }
}

/**
 * 将 BGRA 位图（如 Electron `nativeImage.toBitmap()` 的原始像素）合成到白底 RGB。
 * 供主进程在纯 Node 解码器无法解析（隔行/调色板等）时回落使用。
 */
function bgraToRgbOnWhite(bgra, width, height) {
  const source = bgra instanceof Uint8Array ? bgra : new Uint8Array(bgra.buffer, bgra.byteOffset, bgra.byteLength)
  const rgb = new Uint8Array(width * height * 3)
  const count = width * height
  for (let i = 0; i < count; i++) {
    const o = i * 4
    const b = source[o]
    const g = source[o + 1]
    const r = source[o + 2]
    const a = source[o + 3]
    const d = i * 3
    rgb[d] = (r * a + 255 * (255 - a)) / 255
    rgb[d + 1] = (g * a + 255 * (255 - a)) / 255
    rgb[d + 2] = (b * a + 255 * (255 - a)) / 255
  }
  return { width, height, rgb }
}

module.exports = { decodePng, bgraToRgbOnWhite }
