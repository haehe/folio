import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  addDocument,
  addSegment,
  clipSource,
  emptyWorkspace,
  exportMarkdown,
  parseWorkspace,
  referenceSegment,
  serializeWorkspace,
} from '../src/core'
import { imageMarkdown } from '../src/editor/assets'
const require = createRequire(import.meta.url)
const { Vault } = require('../electron/vault.cjs')
const { writeExport } = require('../electron/export.cjs')

test('cross-document captures retain PDF page and both PDF and pasted PNG bytes through save, reopen and standalone export', async (t) => {
  const temp = await mkdtemp(path.join(tmpdir(), 'shixu-roundtrip-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const vault = await Vault.open(path.join(temp, 'vault'))
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/9V8AAAAASUVORK5CYII=',
    'base64',
  )
  const pdf = await readFile(new URL('../public/demo/assets/attention-reading.pdf', import.meta.url))
  const sourcePath = await vault.importAsset('阅读手记.pdf', pdf),
    imagePath = await vault.importAsset('图 1.png', png)
  let ws = addDocument(emptyWorkspace(), '原文摘录')
  const doc = ws.documents[0],
    source = {
      type: 'pdf' as const,
      path: sourcePath,
      page: 1,
      rect: [0.1, 0.1, 0.3, 0.2] as [number, number, number, number],
    }
  const clip = clipSource('pdf', source, { text: '从论文摘录的文字。' })
  ws = addSegment(ws, doc.id, {
    ...clip,
    title: '相关工作',
    body: `${clip.body}\n- ${imageMarkdown(imagePath, '粘贴图 1')}`,
  })
  const segmentId = ws.documents[0].items[0].segmentId
  ws = addDocument(ws, '另一个推导')
  const other = ws.documents.at(-1)!
  ws = referenceSegment(ws, other.id, segmentId)
  await vault.save(serializeWorkspace(ws), (await vault.load()).revision)
  const reopened = parseWorkspace((await (await Vault.open(vault.path)).load()).files)
  assert.deepEqual(reopened, ws)
  const markdown = exportMarkdown(reopened, other.id),
    file = path.join(temp, 'out.md')
  await writeExport(vault, file, markdown)
  assert.equal(await readFile(file, 'utf8'), markdown)
  assert.match(markdown, /#page=1>/)
  assert.deepEqual(await readFile(path.join(temp, sourcePath)), pdf)
  assert.deepEqual(await readFile(path.join(temp, imagePath)), png)
})
