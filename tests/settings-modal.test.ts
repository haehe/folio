import test from 'node:test'
import assert from 'node:assert/strict'
import { isPdfViewMode, SETTINGS_CATEGORIES } from '../src/ui/SettingsModal'

test('SettingsModal 大类导航包含全部八类（含版本与更新、桌宠联动）', () => {
  assert.deepEqual(SETTINGS_CATEGORIES, ['appearance', 'canvas', 'pdf', 'derivation', 'ocr', 'updates', 'companion', 'library'])
})

test('isPdfViewMode 校验 PDF 浏览模式白名单', () => {
  assert.equal(isPdfViewMode('paged'), true)
  assert.equal(isPdfViewMode('continuous'), true)
  assert.equal(isPdfViewMode('foo'), false)
  assert.equal(isPdfViewMode(''), false)
  assert.equal(isPdfViewMode(undefined), false)
  assert.equal(isPdfViewMode(null), false)
})
