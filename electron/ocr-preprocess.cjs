'use strict'

/**
 * Pix2Text MFR 1.5 图像预处理：双线性缩放 + NCHW 归一化。
 *
 * 读取 `preprocessor_config.json`，缺失字段回落到
 * `breezedeus/pix2text-mfr-1.5` 默认参数：
 *   size: { height: 384, width: 384 }
 *   image_mean: [0.5, 0.5, 0.5]
 *   image_std:  [0.5, 0.5, 0.5]
 *   rescale_factor: 1/255
 *
 * 输出 `Float32Array`，按 NCHW `[1, 3, targetH, targetW]` 排列，
 * 每通道归一化为 `(px * rescale_factor - mean[c]) / std[c]`。
 */

const fs = require('node:fs')
const path = require('node:path')

const DEFAULTS = Object.freeze({
  size: Object.freeze({ height: 384, width: 384 }),
  image_mean: Object.freeze([0.5, 0.5, 0.5]),
  image_std: Object.freeze([0.5, 0.5, 0.5]),
  rescale_factor: 1 / 255,
})

function finiteNumber(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function array3(value, fallback) {
  if (!Array.isArray(value)) return fallback.slice()
  const a = value.map((n) => finiteNumber(n, NaN))
  return a.map((n, i) => (Number.isFinite(n) ? n : fallback[i]))
}

/** 把任意 preprocessor_config.json 解析为归一化后的配置对象。 */
function parsePreprocessConfig(rawJson) {
  let parsed = {}
  try {
    const value = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson
    if (value && typeof value === 'object') parsed = value
  } catch {
    parsed = {}
  }
  const size = parsed.size && typeof parsed.size === 'object' ? parsed.size : {}
  return {
    targetHeight: finiteNumber(size.height, DEFAULTS.size.height),
    targetWidth: finiteNumber(size.width, DEFAULTS.size.width),
    mean: array3(parsed.image_mean, DEFAULTS.image_mean),
    std: array3(parsed.image_std, DEFAULTS.image_std),
    rescaleFactor: finiteNumber(parsed.rescale_factor, DEFAULTS.rescale_factor),
  }
}

function loadPreprocessConfig(modelDir) {
  try {
    const raw = fs.readFileSync(path.join(modelDir, 'preprocessor_config.json'), 'utf8')
    return parsePreprocessConfig(raw)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return parsePreprocessConfig(null)
  }
}

/**
 * 双线性插值缩放到 [targetHeight, targetWidth] 并归一化为 NCHW。
 * `rgb` 为紧凑 RGB888，长度 `width * height * 3`。
 */
function preprocessRgb(rgb, width, height, config) {
  const { targetHeight, targetWidth, mean, std, rescaleFactor } = config
  const out = new Float32Array(3 * targetHeight * targetWidth)
  const sx = width / targetWidth
  const sy = height / targetHeight
  for (let ty = 0; ty < targetHeight; ty++) {
    const fy = Math.max(0, (ty + 0.5) * sy - 0.5)
    const y0 = Math.floor(fy)
    const y1 = Math.min(height - 1, y0 + 1)
    const wy = fy - y0
    const row0 = y0 * width
    const row1 = y1 * width
    for (let tx = 0; tx < targetWidth; tx++) {
      const fx = Math.max(0, (tx + 0.5) * sx - 0.5)
      const x0 = Math.floor(fx)
      const x1 = Math.min(width - 1, x0 + 1)
      const wx = fx - x0
      const i00 = (row0 + x0) * 3
      const i01 = (row0 + x1) * 3
      const i10 = (row1 + x0) * 3
      const i11 = (row1 + x1) * 3
      const plane = targetHeight * targetWidth
      const pixel = ty * targetWidth + tx
      for (let c = 0; c < 3; c++) {
        const top = rgb[i00 + c] + (rgb[i01 + c] - rgb[i00 + c]) * wx
        const bottom = rgb[i10 + c] + (rgb[i11 + c] - rgb[i10 + c]) * wx
        const value = top + (bottom - top) * wy
        out[c * plane + pixel] = (value * rescaleFactor - mean[c]) / std[c]
      }
    }
  }
  return out
}

/**
 * 便捷入口：从 `modelDir` 读取配置，把白底 RGB 预处理为 ONNX 输入。
 * 返回 `{ data, dims }`，`dims = [1, 3, targetHeight, targetWidth]`。
 */
function preprocess(rgb, width, height, modelDir) {
  const config = loadPreprocessConfig(modelDir)
  const data = preprocessRgb(rgb, width, height, config)
  return { data, dims: [1, 3, config.targetHeight, config.targetWidth] }
}

module.exports = { DEFAULTS, parsePreprocessConfig, loadPreprocessConfig, preprocessRgb, preprocess }
