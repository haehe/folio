import test from 'node:test'
import assert from 'node:assert/strict'
import {
  addDocument,
  addSegment,
  collectWorkspaceAssetPaths,
  createFormulaAttachment,
  decodeBytesBase64,
  emptyWorkspace,
  editDocument,
  encodeBytesBase64,
  exportWorkspaceBundle,
  exportWorkspaceBundleWithAssets,
  mergeWorkspaces,
  parseWorkspaceBundle,
  remapWorkspaceAssetPaths,
  type Workspace,
} from '../src/core'

const PNG = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4])
const PDF = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55])

function workspaceWithAssets(): Workspace {
  let ws = addDocument(addDocument({ version: 1, documents: [], segments: {}, links: [], history: [] }, '文档', 'document', '封面 ![](../assets/desc.png)'), '概念', 'concept')
  const docId = ws.documents[0].id
  ws = addSegment(ws, docId, {
    title: '图文',
    body: '见图 ![](assets/body.png) 与 [附件](../assets/appendix.pdf)',
    kind: 'image',
    source: { type: 'image', path: 'assets/source.png', label: '图片来源' },
  })
  const segmentId = ws.documents[0].items[0]!.segmentId
  ws = editDocument(ws, docId, {
    pdfSource: { type: 'pdf', path: 'assets/paper.pdf', page: 2, rect: [0.1, 0.2, 0.3, 0.4], label: '论文' },
  })
  ws = {
    ...ws,
    documents: ws.documents.map((doc) =>
      doc.id === docId
        ? {
            ...doc,
            items: doc.items.map((item, index) => (index === 0 ? { ...item, context: '上下文 ![](../assets/context.webp)' } : item)),
          }
        : doc,
    ),
  }
  const attachment = createFormulaAttachment(
    ws.segments[segmentId],
    'assets/formula.png',
    { pdfHash: 'hash', pdfPath: 'assets/paper.pdf', page: 2, rect: [0.2, 0.3, 0.1, 0.1] },
    '2026-12-16T00:00:00.000Z',
    'fa-fixed',
  )
  return { ...ws, formulaAttachments: { 'fa-fixed': attachment } }
}

test('collectWorkspaceAssetPaths 收集正文、说明、上下文、来源与公式附件资源', () => {
  const ws = workspaceWithAssets()
  assert.deepEqual(collectWorkspaceAssetPaths(ws), [
    'assets/appendix.pdf',
    'assets/body.png',
    'assets/context.webp',
    'assets/desc.png',
    'assets/formula.png',
    'assets/paper.pdf',
    'assets/source.png',
  ])
})

test('collectWorkspaceAssetPaths 兼容带空格尖括号路径与 ./assets 形式', () => {
  let ws = addDocument(emptyWorkspace(), '文档', 'document', '封面 ![空格图](<assets/foo bar.png>)')
  const docId = ws.documents[0].id
  ws = addSegment(ws, docId, {
    title: '图文',
    body: '图一 ![示例](<assets/my image.png>)\n图二 ![](./assets/inline.png)\n裸链 ./assets/plain.png',
  })
  ws = {
    ...ws,
    documents: ws.documents.map((doc) =>
      doc.id === docId
        ? {
            ...doc,
            items: doc.items.map((item) => ({ ...item, context: '上下文 ![](./assets/context.webp)' })),
          }
        : doc,
    ),
  }
  assert.deepEqual(collectWorkspaceAssetPaths(ws), [
    'assets/context.webp',
    'assets/foo bar.png',
    'assets/inline.png',
    'assets/my image.png',
    'assets/plain.png',
  ])
})

test('encodeBytesBase64 / decodeBytesBase64 二进制往返', () => {
  const bytes = new Uint8Array(Array.from({ length: 513 }, (_, i) => (i * 17) % 256))
  assert.deepEqual(decodeBytesBase64(encodeBytesBase64(bytes)), bytes)
})

test('exportWorkspaceBundleWithAssets 到 parseWorkspaceBundle 可完整往返资源与公式附件', async () => {
  const ws = workspaceWithAssets()
  const assets = new Map<string, Uint8Array>([
    ['assets/appendix.pdf', PDF],
    ['assets/body.png', PNG],
    ['assets/context.webp', new Uint8Array([1, 2, 3])],
    ['assets/desc.png', new Uint8Array([4, 5, 6])],
    ['assets/formula.png', new Uint8Array([7, 8, 9])],
    ['assets/paper.pdf', PDF],
    ['assets/source.png', new Uint8Array([10, 11, 12])],
  ])
  const exported = await exportWorkspaceBundleWithAssets(ws, '0.4.2', async (path) => {
    const found = assets.get(path)
    if (!found) throw new Error('missing asset ' + path)
    return found
  })
  const parsed = parseWorkspaceBundle(exported.json)
  const parsedDoc = parsed.workspace.documents[0]!
  const parsedSegment = parsed.workspace.segments[parsedDoc.items[0]!.segmentId]!
  assert.equal(parsedDoc.description, '封面 ![](assets/desc.png)')
  assert.equal(parsedDoc.items[0]!.context, '上下文 ![](assets/context.webp)')
  assert.equal(parsedSegment.body, '见图 ![](assets/body.png) 与 [附件](assets/appendix.pdf)')
  assert.equal(parsed.workspace.formulaAttachments?.['fa-fixed']?.cropAsset, 'assets/formula.png')
  assert.equal(parsed.stats.assets, assets.size)
  assert.deepEqual(parsed.assets['assets/formula.png'], assets.get('assets/formula.png'))
  assert.deepEqual(parsed.assets['assets/paper.pdf'], PDF)
  assert.equal(parsed.bundle.assets?.['assets/body.png'], encodeBytesBase64(PNG))
})

test('exportWorkspaceBundleWithAssets 会跳过超过阈值的 PDF 但继续导出其余资源', async () => {
  const ws = workspaceWithAssets()
  const exported = await exportWorkspaceBundleWithAssets(
    ws,
    '0.4.2',
    async (path) => (path.endsWith('.pdf') ? new Uint8Array([1, 2, 3, 4, 5, 6]) : PNG),
    { maxPdfBytes: 4 },
  )
  assert.deepEqual(exported.skippedAssets.sort(), ['assets/appendix.pdf', 'assets/paper.pdf'])
  assert.ok(exported.bundle.assets?.['assets/body.png'])
  assert.equal(exported.bundle.assets?.['assets/paper.pdf'], undefined)
})

test('exportWorkspaceBundleWithAssets 遇到单个缺失资源时跳过并继续导出其他资源', async () => {
  const ws = workspaceWithAssets()
  const exported = await exportWorkspaceBundleWithAssets(ws, '0.4.2', async (path) => {
    if (path === 'assets/formula.png') throw new Error('missing')
    return path.endsWith('.pdf') ? PDF : PNG
  })
  assert.ok(exported.bundle.assets?.['assets/body.png'])
  assert.ok(exported.bundle.assets?.['assets/paper.pdf'])
  assert.equal(exported.bundle.assets?.['assets/formula.png'], undefined)
  assert.deepEqual(exported.skippedAssets, ['assets/formula.png'])
})

test('parseWorkspaceBundle 拒绝非法资源路径，同时兼容旧版无 assets 数据包', () => {
  const ws = workspaceWithAssets()
  const raw = exportWorkspaceBundle(ws, '0.4.2')
  const parsed = parseWorkspaceBundle(raw)
  assert.equal(parsed.workspace.documents[0]?.description, '封面 ![](assets/desc.png)')
  assert.equal(parsed.workspace.documents[0]?.items[0]?.context, '上下文 ![](assets/context.webp)')
  assert.equal(
    parsed.workspace.segments[parsed.workspace.documents[0]!.items[0]!.segmentId]?.body,
    '见图 ![](assets/body.png) 与 [附件](assets/appendix.pdf)',
  )
  assert.equal(parsed.stats.assets, 0)

  const evil = JSON.stringify({
    ...JSON.parse(raw),
    assets: { '../evil.png': encodeBytesBase64(PNG) },
  })
  assert.throws(() => parseWorkspaceBundle(evil), /资源路径/)
})

test('remapWorkspaceAssetPaths 会重写正文、上下文、来源与公式附件中的历史路径', () => {
  const ws = workspaceWithAssets()
  const remapped = remapWorkspaceAssetPaths(ws, {
    'assets/body.png': 'assets/body-new.png',
    'assets/context.webp': 'assets/context-new.webp',
    'assets/desc.png': 'assets/desc-new.png',
    'assets/formula.png': 'assets/formula-new.png',
    'assets/paper.pdf': 'assets/paper-new.pdf',
    'assets/source.png': 'assets/source-new.png',
  })
  const doc = remapped.documents[0]!
  const segment = remapped.segments[doc.items[0]!.segmentId]!
  assert.match(doc.description, /\.\.\/assets\/desc-new\.png/)
  assert.match(doc.items[0]!.context ?? '', /\.\.\/assets\/context-new\.webp/)
  assert.equal(doc.pdfSource?.path, 'assets/paper-new.pdf')
  assert.match(segment.body, /assets\/body-new\.png/)
  assert.match(segment.body, /\.\.\/assets\/appendix\.pdf/)
  assert.equal(segment.source?.path, 'assets/source-new.png')
  assert.equal(remapped.formulaAttachments?.['fa-fixed']?.cropAsset, 'assets/formula-new.png')
  assert.equal(remapped.formulaAttachments?.['fa-fixed']?.source.pdfPath, 'assets/paper-new.pdf')
})

test('merge 前先重映射当前与导入工作区，可让同 doc.id 的旧资源路径与新落盘路径对齐', () => {
  const t = '2026-12-16T00:00:00.000Z'
  const current: Workspace = {
    version: 1,
    documents: [{ id: 'motor', title: '电机', kind: 'document', description: '', items: [{ id: 'p-cur', segmentId: 's-cur', x: 10, y: 10 }], createdAt: t, updatedAt: t }],
    segments: {
      's-cur': {
        id: 's-cur',
        documentId: 'motor',
        title: '现有卡片',
        body: '![](assets/old-web-image.png)',
        tags: [],
        kind: 'image',
        color: 'mint',
        createdAt: t,
        updatedAt: t,
      },
    },
    links: [],
    history: [],
  }
  const incoming: Workspace = {
    version: 1,
    documents: [{ id: 'motor', title: '电机', kind: 'document', description: '', items: [{ id: 'p-in', segmentId: 's-in', x: 20, y: 20 }], createdAt: t, updatedAt: t }],
    segments: {
      's-in': {
        id: 's-in',
        documentId: 'motor',
        title: '现有卡片',
        body: '![](assets/new-bundle-image.png)',
        tags: [],
        kind: 'image',
        color: 'mint',
        createdAt: t,
        updatedAt: t,
      },
    },
    links: [],
    history: [],
  }
  const pathMap = new Map([['assets/new-bundle-image.png', 'assets/sha256-image.png'], ['assets/old-web-image.png', 'assets/sha256-image.png']])
  const merged = mergeWorkspaces(
    remapWorkspaceAssetPaths(current, pathMap),
    remapWorkspaceAssetPaths(incoming, pathMap),
  )
  assert.equal(merged.skippedDocs, 1)
  assert.equal(merged.addedDocs, 0)
  assert.equal(merged.workspace.documents.length, 1)
  assert.equal(merged.workspace.segments['s-cur']?.body, '![](assets/sha256-image.png)')
})

test('导入仅一次替换完整本地路径，保留前缀、链接参数、外部地址与同前缀资源', () => {
  const ws = workspaceWithAssets()
  const s = Object.values(ws.segments)[0]
  s.body = '![](<../assets/a.png>) ![](assets/b.png) ![](assets/a.png.bak) [跳转](assets/book.pdf#page=9) https://host/assets/a.png'
  const result = remapWorkspaceAssetPaths(ws, {
    'assets/a.png':'assets/b.png', 'assets/b.png':'assets/c.png', 'assets/book.pdf':'assets/x.pdf',
  })
  assert.equal(result.segments[s.id].body, '![](<../assets/b.png>) ![](assets/c.png) ![](assets/a.png.bak) [跳转](assets/x.pdf#page=9) https://host/assets/a.png')
  assert.ok(collectWorkspaceAssetPaths(ws).includes('assets/book.pdf'))
})
