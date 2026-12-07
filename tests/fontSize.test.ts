import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_FONT_SIZE,
  MAX_FONT_SIZE,
  MIN_FONT_SIZE,
  clampFontSize,
  fontScaleOf,
} from '../src/core/fontSize'

test('font size constants define the 12..22 range with 14 as default', () => {
  assert.equal(DEFAULT_FONT_SIZE, 14)
  assert.equal(MIN_FONT_SIZE, 12)
  assert.equal(MAX_FONT_SIZE, 22)
})

test('clampFontSize parses numbers and numeric strings, rounding to nearest integer', () => {
  assert.equal(clampFontSize(14), 14)
  assert.equal(clampFontSize('14'), 14)
  assert.equal(clampFontSize(' 16 '), 16)
  assert.equal(clampFontSize(13.4), 13)
  assert.equal(clampFontSize(13.6), 14)
  assert.equal(clampFontSize('13.6'), 14)
  assert.equal(clampFontSize(12.49), 12)
  assert.equal(clampFontSize(21.5), 22)
})

test('clampFontSize bounds values into [12, 22]', () => {
  assert.equal(clampFontSize(10), MIN_FONT_SIZE)
  assert.equal(clampFontSize(30), MAX_FONT_SIZE)
  assert.equal(clampFontSize(-4), MIN_FONT_SIZE)
  assert.equal(clampFontSize(1e6), MAX_FONT_SIZE)
})

test('clampFontSize falls back to 14 for invalid input', () => {
  for (const bad of [undefined, null, NaN, Infinity, -Infinity, '', 'abc', '14px', true, false, {}, []]) {
    assert.equal(clampFontSize(bad), DEFAULT_FONT_SIZE, `expected ${String(bad)} to fall back to 14`)
  }
})

test('fontScaleOf returns the clamped size divided by 14 with limited precision', () => {
  assert.equal(fontScaleOf(14), 1)
  assert.equal(fontScaleOf(13), 0.929)
  assert.equal(fontScaleOf(16), 1.143)
  assert.equal(fontScaleOf(18), 1.286)
  assert.equal(fontScaleOf(12), 0.857)
  assert.equal(fontScaleOf(22), 1.571)
  // out-of-range values are clamped before scaling
  assert.equal(fontScaleOf(10), 0.857)
  assert.equal(fontScaleOf(30), 1.571)
  assert.equal(fontScaleOf('not-a-number'), 1)
})
