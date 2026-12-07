import { emptyWorkspace, type NoteDocument, type SegmentDraft, type Workspace } from './model'

/** Local example vault. The PDF is a reading guide, with formulas and illustrations reproduced in the app. */
export function createDemoWorkspace(): Workspace {
  const ws = emptyWorkspace(),
    time = '2026-11-27T09:00:00.000Z'
  function document(id: string, title: string, description = '', kind: NoteDocument['kind'] = 'document') {
    const doc: NoteDocument = { id, title, description, kind, items: [], createdAt: time, updatedAt: time }
    ws.documents.push(doc)
    return doc
  }
  function note(doc: NoteDocument, id: string, draft: SegmentDraft, x: number, y: number) {
    const at = new Date(Date.parse(time) + Object.keys(ws.segments).length * 120000).toISOString()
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
    doc.items.push({ id: `p-${id}`, segmentId: id, x, y, capture: { x, y } })
    ws.history.push({
      id: `h-${id}`,
      documentId: doc.id,
      action: 'create',
      at,
      segmentId: id,
      order: doc.items.map((p) => p.id),
    })
  }
  const paper = document('transformer', 'Transformer 精读笔记', 'Attention Is All You Need · Vaswani 等，2017')
  const algebra = document('linear-algebra', '线性代数手记', '整理向量、矩阵与线性映射的关系。')
  const reading = document('paper-reading', '论文阅读方法', '从问题、方法到实验，留下阅读时的判断。')
  const inbox = document('inbox', '灵感收集箱', '记录有待展开的问题与想法。')
  const pdf = { type: 'pdf' as const, path: 'assets/attention-reading.pdf', page: 1 }
  paper.pdfSource = { ...pdf, label: 'Attention Is All You Need · 阅读手记.pdf' }
  note(
    paper,
    'self-attention-idea',
    {
      title: '自注意力的核心思想',
      kind: 'excerpt',
      color: 'peach',
      tags: ['自注意力'],
      source: pdf,
      body: '序列里的每个位置都可以查询其他位置的信息。在一次注意力计算中，模型先比较查询向量与各位置的键向量，再用得到的权重对值向量加权求和。',
    },
    32,
    34,
  )
  note(
    paper,
    'scaled-dot-product',
    {
      title: '缩放点积注意力',
      kind: 'formula',
      color: 'blue',
      tags: ['注意力机制'],
      body: '$$\n\\mathrm{Attention}(Q,K,V)=\\mathrm{softmax}\\!\\left(\\frac{QK^{\\top}}{\\sqrt{d_k}}\\right)V\n$$\n\n点积给出相关性分数，经缩放与归一化后，对值向量加权求和。',
    },
    363,
    58,
  )
  note(
    paper,
    'multi-head',
    {
      title: '多头注意力结构',
      kind: 'image',
      color: 'mint',
      tags: ['注意力机制'],
      body: '![多头注意力结构](assets/multi-head-attention.svg)\n\n不同的注意力头分别投影、并行计算，再拼接为一个输出。',
      source: pdf,
    },
    691,
    16,
  )
  note(
    paper,
    'query-key-value',
    {
      title: '理解 Q、K 与 V',
      color: 'lavender',
      tags: ['自注意力'],
      body: '- Q（查询）表达当前位置想寻找的信息。\n- K（键）描述每个位置可被匹配的特征。\n- V（值）承载匹配后实际传递的内容。',
    },
    58,
    299,
  )
  note(
    paper,
    'variance-question',
    {
      title: '为什么要除以 √dₖ？',
      color: 'sand',
      tags: ['注意力机制'],
      body: '若 Q 和 K 的各维独立、均值为零且方差为一，点积的方差会随维度增大。除以 $\\sqrt{d_k}$ 可以控制分数尺度，避免 softmax 过早饱和。',
    },
    389,
    324,
  )
  note(
    paper,
    'positional-encoding',
    {
      title: '位置编码',
      color: 'rose',
      tags: ['位置编码'],
      body: '自注意力本身无法分辨词序。将不同频率的正弦与余弦位置编码加入词向量，让模型利用序列的位置信息。',
    },
    708,
    302,
  )
  note(
    algebra,
    'dot-product',
    {
      title: '向量点积与投影',
      tags: ['线性代数'],
      body: '点积等于两个向量的模长与夹角余弦之积。固定一个向量时，点积表示另一个向量沿其方向的投影乘以该向量的模长。',
      color: 'blue',
    },
    35,
    55,
  )
  note(
    reading,
    'reading-questions',
    {
      title: '读论文时先记下三个问题',
      body: '- 作者试图解决什么问题？\n- 方法依赖了哪些假设？\n- 哪项实验最能检验主要结论？',
      tags: ['阅读方法'],
      color: 'peach',
    },
    35,
    55,
  )
  note(
    inbox,
    'attention-map',
    {
      title: '比较不同层的注意力分布',
      body: '选取同一句话，看看浅层与深层的注意力图是否呈现不同的依赖模式。',
      tags: ['注意力机制'],
      color: 'sand',
    },
    35,
    55,
  )
  const concept = document('self-attention', '自注意力', '汇集不同文档中的定义、例子与推导。', 'concept')
  note(
    concept,
    'self-attention-definition',
    {
      title: '自注意力',
      body: '查询、键和值都源于同一输入序列，使每个位置可以直接整合序列内其他位置的信息。',
      color: 'mint',
    },
    35,
    55,
  )
  document('attention-mechanism', '注意力机制', '', 'concept')
  document('position-concept', '位置编码', '', 'concept')
  document('algebra-concept', '线性代数', '', 'concept')
  document('reading-method', '阅读方法', '', 'concept')
  const pairs = [
    ['self-attention-idea', 'scaled-dot-product'],
    ['scaled-dot-product', 'variance-question'],
    ['multi-head', 'positional-encoding'],
  ]
  for (const [i, [a, b]] of pairs.entries()) {
    const order = paper.items.map((p) => p.id)
    ws.links.push({ a, b })
    ws.history.push(
      {
        id: `h-connect-${i}`,
        documentId: paper.id,
        action: 'magnetize',
        at: `2026-11-27T10:0${i}:00.000Z`,
        segmentId: a,
        targetId: b,
        order,
      },
      {
        id: `h-detach-${i}`,
        documentId: paper.id,
        action: 'detach',
        at: `2026-11-27T10:1${i}:00.000Z`,
        segmentId: a,
        order,
      },
    )
  }
  return ws
}
