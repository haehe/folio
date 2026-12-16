import { createDemoWorkspace, type SegmentDraft, type Source, type NoteDocument } from '../core'

// Only used when creating a fresh vault. The example uses the same PDF, source
// anchors, Markdown, links and placements as a user's own notebook.
export function createReadingDemo() {
  const ws = createDemoWorkspace()
  const source: Source = {
    type: 'pdf',
    path: 'assets/position-guide.pdf',
    label: 'Attention Is All You Need · 阅读手记.pdf',
    page: 6,
  }
  const createdAt = '2026-12-12T09:00:00.000Z'
  const doc: NoteDocument = {
    id: 'position-reading',
    title: 'Transformer 精读笔记',
    description: '位置编码 · 阅读手记',
    kind: 'document',
    pdfSource: source,
    items: [],
    createdAt,
    updatedAt: createdAt,
  }
  ws.documents[0].title = '自注意力机制'
  ws.documents.unshift(doc)
  const note = (id: string, draft: SegmentDraft, x: number, y: number, groupId?: string) => {
    const at = new Date(Date.parse(createdAt) + doc.items.length * 120000).toISOString()
    ws.segments[id] = {
      kind: 'text',
      body: '',
      tags: [],
      color: 'mint',
      ...draft,
      id,
      documentId: doc.id,
      createdAt: at,
      updatedAt: at,
    }
    doc.items.push({ id: 'p-' + id, segmentId: id, x, y, groupId, capture: { x, y } })
    ws.history.push({
      id: 'h-' + id,
      documentId: doc.id,
      action: 'create',
      segmentId: id,
      at,
      order: doc.items.map((p) => p.id),
    })
    doc.updatedAt = at
  }
  note(
    'position-quote',
    {
      kind: 'excerpt',
      title: '位置偏移与线性变换',
      tags: ['注意力机制'],
      source: {
        ...source,
        rect: [0.085, 0.357, 0.83, 0.049],
        locator: {
          section: '§ 3.5',
          emphasis: 'linear transformation',
          folioLines: JSON.stringify([
            [0.085, 0.357, 0.83, 0.023],
            [0.085, 0.383, 0.354, 0.023],
          ]),
        },
      },
      body: 'For any fixed offset $k$, a single linear transformation maps $\\mathrm{PE}(p)$ to $\\mathrm{PE}(p+k)$ for every position $p$.',
    },
    46,
    41,
  )
  note(
    'position-question',
    { title: '只留 $\\sin$ 会怎样？', body: '$\\sin 0 = \\sin \\pi = 0$\n再走一步，是正还是负？' },
    436,
    98,
  )
  note(
    'position-vector',
    {
      title: '换个起点，为什么还能用同一个矩阵？',
      tags: ['深度学习'],
      body: '把 $\\cos$ 放前面，先在单位圆上画出第 $i$ 对坐标。\n$$\\mathbf v_i(p) = \\begin{pmatrix}\\cos(p\\,\\omega_i) \\\\ \\sin(p\\,\\omega_i)\\end{pmatrix}$$',
    },
    75,
    249,
    'position-derivation',
  )
  note(
    'position-matrix',
    {
      title: '对偏移量展开',
      tags: ['线性代数'],
      body: '用和角公式展开，把含 $p$ 的项提出来。\n$$\\mathbf v_i(p+k) = \\underbrace{\\begin{pmatrix}\\cos(k\\omega_i)&-\\sin(k\\omega_i)\\\\\\sin(k\\omega_i)&\\phantom{-}\\cos(k\\omega_i)\\end{pmatrix}}_{\\displaystyle R(k\\omega_i)}\\,\\mathbf v_i(p)$$\n果然，矩阵里没有 $p$。 [[旋转矩阵]]',
    },
    75,
    415,
    'position-derivation',
  )
  note(
    'position-rotation',
    {
      kind: 'image',
      title: '固定 $i=16$，走 $3$ 步都转了约 $96.7^\\circ$',
      body: '![三组起点的图解](assets/rotation-steps.svg)',
    },
    185,
    655,
  )
  ws.links.push({ a: 'position-quote', b: 'position-vector', kind: 'derive', documentId: doc.id })
  return ws
}
