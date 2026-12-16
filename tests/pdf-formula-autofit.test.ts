import test from 'node:test'
import assert from 'node:assert/strict'
import {
  autoFitFormulaPixels,
  autoFitFormulaPointPixels,
  autoFitScreenFormulaRgba,
  computeCoreRoughBox,
  regionToNormRect,
  type NormRect,
} from '../src/utils/pdfFormulaAutoFit'

function image(width: number, height: number, ink: Array<[number, number, number, number]>) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 255
    data[i + 1] = 255
    data[i + 2] = 255
    data[i + 3] = 255
  }
  for (const [x, y, w, h] of ink) {
    for (let yy = y; yy < y + h; yy++)
      for (let xx = x; xx < x + w; xx++) {
        const i = (yy * width + xx) * 4
        data[i] = 0
        data[i + 1] = 0
        data[i + 2] = 0
      }
  }
  return data
}

function solid(width: number, height: number, rgb: [number, number, number]) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = rgb[0]
    data[i + 1] = rgb[1]
    data[i + 2] = rgb[2]
    data[i + 3] = 255
  }
  return data
}

function paint(
  data: Uint8ClampedArray,
  width: number,
  rect: [number, number, number, number],
  rgb: [number, number, number],
) {
  const [x, y, w, h] = rect
  for (let yy = y; yy < y + h; yy++) {
    for (let xx = x; xx < x + w; xx++) {
      const i = (yy * width + xx) * 4
      data[i] = rgb[0]
      data[i + 1] = rgb[1]
      data[i + 2] = rgb[2]
      data[i + 3] = 255
    }
  }
}

test('裁除上下边缘 <25% 垂直重叠的蹭字杂带，保留主墨迹带', () => {
  const rgba = image(100, 100, [
    [10, 5, 80, 5], // 顶部蹭字杂带（完全不与框重叠）
    [10, 45, 80, 10], // 主公式带
    [10, 90, 80, 5], // 底部蹭字杂带
  ])
  const fit = autoFitFormulaPixels(rgba, 100, 100, [0, 40, 100, 20])
  assert.equal(fit.fellBack, false)
  assert.deepEqual(fit.inkRect, [10, 45, 80, 10])
})

test('补全被切断的积分号（高且覆盖中心的墨迹带整体保留）', () => {
  const rgba = image(100, 100, [[49, 0, 2, 60]])
  const fit = autoFitFormulaPixels(rgba, 100, 100, [40, 20, 20, 20])
  assert.equal(fit.fellBack, false)
  // 积分号上下沿（y=0 与 y=59）都补全。
  assert.equal(fit.inkRect[1], 0)
  assert.equal(fit.inkRect[1] + fit.inkRect[3], 60)
})

test('补全被粗略框左右边切断的字符', () => {
  const rgba = image(100, 100, [[10, 10, 80, 20]])
  const fit = autoFitFormulaPixels(rgba, 100, 100, [30, 10, 40, 20])
  assert.equal(fit.fellBack, false)
  // 墨迹左/右边界都超出粗略框，被横向投影补全。
  assert.equal(fit.inkRect[0], 10)
  assert.equal(fit.inkRect[0] + fit.inkRect[2], 90)
})

test('统一 10~12px 白边，且最终尺寸为墨迹加双边白边', () => {
  const rgba = image(100, 100, [[20, 30, 40, 20]])
  const fit = autoFitFormulaPixels(rgba, 100, 100, [20, 30, 40, 20])
  assert.equal(fit.fellBack, false)
  assert.equal(fit.rect[2] - fit.inkRect[2], 22)
  assert.equal(fit.rect[3] - fit.inkRect[3], 22)
  assert.equal(fit.inkRect[0] - fit.rect[0], 11)
  assert.equal(fit.inkRect[1] - fit.rect[1], 11)
  assert.equal(fit.pixelSize.width, fit.rect[2])
  assert.equal(fit.pixelSize.height, fit.rect[3])
})

test('旋转后归一化坐标反算', () => {
  // 局部区域在整页的 [0.2, 0.1, 0.4, 0.3]；局部视口浮点尺寸 399.5 x 299.25；裁切区 [39.95, 29.925, 79.9, 59.85]。
  const rect = regionToNormRect([0.2, 0.1, 0.4, 0.3], [39.95, 29.925, 79.9, 59.85] as NormRect, 399.5, 299.25)
  assert.ok(Math.abs(rect[0] - 0.24) < 1e-12)
  assert.ok(Math.abs(rect[1] - 0.13) < 1e-12)
  assert.ok(Math.abs(rect[2] - 0.08) < 1e-12)
  assert.ok(Math.abs(rect[3] - 0.06) < 1e-12)
})

test('全白无墨迹时安全回落到原始框，绝不抛错或返回 0x0', () => {
  const rgba = image(100, 100, [])
  const fit = autoFitFormulaPixels(rgba, 100, 100, [10, 20, 30, 40])
  assert.equal(fit.fellBack, true)
  assert.deepEqual(fit.rect, [10, 20, 30, 40])
  assert.ok(fit.pixelSize.width > 0 && fit.pixelSize.height > 0)
})

test('单点行间公式自动吸边：吸附到最近的水平墨迹带', () => {
  const rgba = image(100, 100, [
    [10, 5, 80, 8], // 上方带
    [10, 70, 80, 8], // 下方带
  ])
  // 点位于两带之间，更靠近上方带。
  const up = autoFitFormulaPointPixels(rgba, 100, 100, [50, 30])
  assert.equal(up.fellBack, false)
  assert.deepEqual(up.inkRect, [10, 5, 80, 8])
  // 更靠近下方带。
  const down = autoFitFormulaPointPixels(rgba, 100, 100, [50, 60])
  assert.equal(down.fellBack, false)
  assert.deepEqual(down.inkRect, [10, 70, 80, 8])
})

test('computeCoreRoughBox 内缩 0 时返回原始像素框（向后兼容）', () => {
  assert.deepEqual(computeCoreRoughBox([0, 40, 100, 20], 100, 100, { insetRatio: 0 }), [0, 40, 100, 20])
  // 小数坐标按原 floor/ceil 取整，与旧版 rough 框行为一致。
  assert.deepEqual(computeCoreRoughBox([10.4, 20.6, 30.1, 40.9], 100, 100, { insetRatio: 0 }), [10, 20, 31, 41])
})

test('computeCoreRoughBox 默认内缩受比例与像素封顶约束，小框不会缩没', () => {
  // 大框：每边内缩 min(maxInsetPx=10, 200*0.04=8)=8px。
  assert.deepEqual(computeCoreRoughBox([0, 100, 200, 100], 300, 300), [8, 104, 184, 92])
  // 小框：至少保留原框 60% 且不小于 6px。
  const small = computeCoreRoughBox([0, 0, 10, 8], 100, 100)
  assert.ok(small[2] >= 6 && small[2] >= 10 * 0.6)
  assert.ok(small[3] >= 6 && small[3] >= 8 * 0.6)
  // 极限小框：核心框不会超出粗略框。
  const tiny = computeCoreRoughBox([0, 0, 3, 3], 100, 100)
  assert.equal(tiny[2], 3)
  assert.equal(tiny[3], 3)
})

test('默认内缩可剔除被框边轻微擦到的上下邻行，insetRatio 0 保持原行为', () => {
  const rgba = image(300, 300, [
    [20, 97, 200, 6], // 上邻行：仅底部 3px 探入粗略框上沿
    [20, 130, 200, 40], // 主公式带（完整落在框内）
  ])
  // 默认内缩：上邻行不再跨越核心框上沿，被剔除。
  const withInset = autoFitFormulaPixels(rgba, 300, 300, [0, 100, 200, 100])
  assert.equal(withInset.fellBack, false)
  assert.equal(withInset.inkRect[1], 130)
  assert.equal(withInset.inkRect[1] + withInset.inkRect[3], 170)
  // 关闭内缩：与旧版一致，上邻行因跨越粗略框上沿仍被带入。
  const noInset = autoFitFormulaPixels(rgba, 300, 300, [0, 100, 200, 100], { insetRatio: 0 })
  assert.equal(noInset.fellBack, false)
  assert.equal(noInset.inkRect[1], 97)
  assert.equal(noInset.inkRect[1] + noInset.inkRect[3], 170)
})

test('屏幕截取自动适应可抹除深色背景中的窗口边框线，并输出抗锯齿白底黑字', () => {
  const rgba = solid(120, 80, [28, 30, 34])
  paint(rgba, 120, [0, 8, 120, 2], [255, 255, 255])
  paint(rgba, 120, [44, 30, 28, 8], [246, 246, 246])
  paint(rgba, 120, [44, 29, 28, 1], [176, 176, 176])
  paint(rgba, 120, [44, 38, 28, 1], [176, 176, 176])

  const fit = autoFitScreenFormulaRgba(rgba, 120, 80, [36, 26, 44, 18])
  assert.equal(fit.fellBack, false)
  assert.ok(fit.darkBg)
  assert.deepEqual(fit.inkRect, [44, 29, 28, 10])
  assert.ok(fit.rect[0] <= 33)
  assert.ok(fit.rect[1] <= 18)
  assert.ok(Array.from(fit.rgba).some((v, i) => i % 4 === 0 && v > 0 && v < 255))
})

test('屏幕截取自动适应可抹除浅色背景中的 UI 分隔线，并保留紧贴公式的裁剪结果', () => {
  const rgba = solid(120, 80, [245, 245, 245])
  paint(rgba, 120, [0, 52, 120, 1], [18, 18, 18])
  paint(rgba, 120, [40, 28, 24, 10], [12, 12, 12])
  paint(rgba, 120, [40, 27, 24, 1], [168, 168, 168])
  paint(rgba, 120, [40, 38, 24, 1], [168, 168, 168])

  const fit = autoFitScreenFormulaRgba(rgba, 120, 80, [34, 24, 38, 18])
  assert.equal(fit.fellBack, false)
  assert.equal(fit.darkBg, false)
  assert.deepEqual(fit.inkRect, [40, 27, 24, 12])
  for (let x = 0; x < 120; x++) {
    const i = (52 * 120 + x) * 4
    assert.equal(fit.rgba[i], 255)
  }
})
