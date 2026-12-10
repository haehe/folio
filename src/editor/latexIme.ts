/**
 * 中文输入法式 `\` LaTeX 实时候选与智能槽位补齐（纯逻辑，零 DOM 依赖）。
 *
 * 负责：检测光标前正在输入的 `\命令`、按前缀/中文别名过滤候选、
 * 把模板展开为带槽位的 LaTeX、以及连续 `Tab` / `Shift+Tab` 的槽位跳转计算。
 * 视口级浮窗与键盘接管位于 `LatexImePopup.tsx` 与两个 Outliner 中。
 */

import { expandSnippet } from './outline'

export interface LatexImeCandidate {
  /** LaTeX 命令（用于前缀匹配），如 `\frac`。 */
  command: string
  /** 显示/预览用的完整模板，如 `\frac{}{}`。 */
  template: string
  /** 插入用的带槽位片段，如 `\frac{${1}}{${2}}$0`。 */
  snippet: string
  /** 简短中文名。 */
  name: string
  /** 中文别名（用于前缀过滤时同时匹配别名）。 */
  aliases?: string[]
  /** KaTeX 预览示例（带空槽位的命令必须配置可读示例，避免浮窗预览空白）。 */
  preview?: string
}

export interface LatexSlot {
  start: number
  end: number
}

/** 光标前正在输入的 `\命令` 检测结果。 */
export interface LatexCommandQuery {
  /** `\` 在文本中的下标。 */
  start: number
  /** `\` 之后的命令名前缀（可为空串）。 */
  query: string
}

const simple = (command: string, name: string, aliases: string[] = []): LatexImeCandidate => ({
  command,
  template: command,
  snippet: command + '$0',
  name,
  aliases,
})

/** 内置候选：完整覆盖工科、信号与系统、控制理论、线性代数与概率统计高频符号。 */
export const LATEX_IME_CANDIDATES: LatexImeCandidate[] = [
  // —— 字体与修饰符 ——
  { command: '\\mathbb', template: '\\mathbb{}', snippet: '\\mathbb{${1}}$0', name: '黑板粗体', aliases: ['bb', '黑板粗体'], preview: '\\mathbb{R}' },
  { command: '\\mathcal', template: '\\mathcal{}', snippet: '\\mathcal{${1}}$0', name: '花体', aliases: ['cal', '花体'], preview: '\\mathcal{L}' },
  { command: '\\mathbf', template: '\\mathbf{}', snippet: '\\mathbf{${1}}$0', name: '粗体', aliases: ['加粗'], preview: '\\mathbf{x}' },
  { command: '\\mathrm', template: '\\mathrm{}', snippet: '\\mathrm{${1}}$0', name: '正体', aliases: ['罗马体'], preview: '\\mathrm{d}' },
  { command: '\\mathfrak', template: '\\mathfrak{}', snippet: '\\mathfrak{${1}}$0', name: '哥特体', aliases: ['花体德文'], preview: '\\mathfrak{g}' },
  { command: '\\boldsymbol', template: '\\boldsymbol{}', snippet: '\\boldsymbol{${1}}$0', name: '希腊粗体', aliases: ['向量粗体'], preview: '\\boldsymbol{\\theta}' },
  { command: '\\operatorname', template: '\\operatorname{}', snippet: '\\operatorname{${1}}$0', name: '算子名', aliases: ['函数名'], preview: '\\operatorname{rank}' },
  { command: '\\tilde', template: '\\tilde{}', snippet: '\\tilde{${1}}$0', name: '波浪号', aliases: ['上波浪'], preview: '\\tilde{a}' },
  { command: '\\widetilde', template: '\\widetilde{}', snippet: '\\widetilde{${1}}$0', name: '宽波浪号', aliases: [], preview: '\\widetilde{ab}' },
  { command: '\\hat', template: '\\hat{}', snippet: '\\hat{${1}}$0', name: '帽号', aliases: ['估计值', '帽子'], preview: '\\hat{a}' },
  { command: '\\widehat', template: '\\widehat{}', snippet: '\\widehat{${1}}$0', name: '宽帽号', aliases: [], preview: '\\widehat{ab}' },
  { command: '\\bar', template: '\\bar{}', snippet: '\\bar{${1}}$0', name: '上划线', aliases: ['均值', '平均'], preview: '\\bar{a}' },
  { command: '\\overline', template: '\\overline{}', snippet: '\\overline{${1}}$0', name: '长上划线', aliases: [], preview: '\\overline{ab}' },
  { command: '\\underline', template: '\\underline{}', snippet: '\\underline{${1}}$0', name: '下划线', aliases: [], preview: '\\underline{x}' },
  { command: '\\vec', template: '\\vec{}', snippet: '\\vec{${1}}$0', name: '向量', aliases: ['矢量', '箭头'], preview: '\\vec{v}' },
  { command: '\\dot', template: '\\dot{}', snippet: '\\dot{${1}}$0', name: '点导数', aliases: ['一阶导', '求导点'], preview: '\\dot{x}' },
  { command: '\\ddot', template: '\\ddot{}', snippet: '\\ddot{${1}}$0', name: '二阶导', aliases: ['双点', '二重导'], preview: '\\ddot{x}' },
  { command: '\\dddot', template: '\\dddot{}', snippet: '\\dddot{${1}}$0', name: '三阶导', aliases: [], preview: '\\dddot{x}' },
  { command: '\\check', template: '\\check{}', snippet: '\\check{${1}}$0', name: '抑扬符', aliases: [], preview: '\\check{a}' },
  { command: '\\acute', template: '\\acute{}', snippet: '\\acute{${1}}$0', name: '锐音符', aliases: [], preview: '\\acute{a}' },
  { command: '\\text', template: '\\text{}', snippet: '\\text{${1}}$0', name: '文本', aliases: ['文字', '正文'], preview: '\\text{abc}' },

  // —— 分式 / 结构 / 矩阵 ——
  { command: '\\frac', template: '\\frac{}{}', snippet: '\\frac{${1}}{${2}}$0', name: '分式', aliases: ['分数', '上下分式'], preview: '\\frac{a}{b}' },
  { command: '\\dfrac', template: '\\dfrac{}{}', snippet: '\\dfrac{${1}}{${2}}$0', name: '大分式', aliases: ['行间分式'], preview: '\\dfrac{a}{b}' },
  { command: '\\tfrac', template: '\\tfrac{}{}', snippet: '\\tfrac{${1}}{${2}}$0', name: '小分式', aliases: ['行内分式'], preview: '\\tfrac{a}{b}' },
  { command: '\\sqrt', template: '\\sqrt{}', snippet: '\\sqrt{${1}}$0', name: '开方', aliases: ['根号', '平方根'], preview: '\\sqrt{x}' },
  { command: '\\sqrt[n]{}', template: '\\sqrt[n]{}', snippet: '\\sqrt[${1}]{${2}}$0', name: 'n 次方根', aliases: ['n次根号'], preview: '\\sqrt[n]{x}' },
  { command: '\\binom', template: '\\binom{}{}', snippet: '\\binom{${1}}{${2}}$0', name: '组合数', aliases: ['二项式系数'], preview: '\\binom{n}{k}' },
  { command: '\\left(\\right)', template: '\\left(\\right)', snippet: '\\left(${1}\\right)$0', name: '圆括号', aliases: ['括号', '小括号'], preview: '\\left(a\\right)' },
  { command: '\\left[\\right]', template: '\\left[\\right]', snippet: '\\left[${1}\\right]$0', name: '方括号', aliases: ['中括号'], preview: '\\left[a\\right]' },
  { command: '\\left\\{\\right\\}', template: '\\left\\{\\right\\}', snippet: '\\left\\{${1}\\right\\}$0', name: '花括号', aliases: ['大括号'], preview: '\\left\\{a\\right\\}' },
  { command: '\\left|\\right|', template: '\\left|\\right|', snippet: '\\left|${1}\\right|$0', name: '绝对值', aliases: ['模长'], preview: '\\left|a\\right|' },
  { command: '\\left\\|\\right\\|', template: '\\left\\|\\right\\|', snippet: '\\left\\|${1}\\right\\|$0', name: '范数', aliases: ['二范数'], preview: '\\left\\|a\\right\\|' },
  { command: '\\begin{cases}', template: '\\begin{cases} \\\\ \\end{cases}', snippet: '\\begin{cases}${1}\\\\${2}\\end{cases}$0', name: '分段函数', aliases: ['分段'], preview: '\\begin{cases} a \\\\ b \\end{cases}' },
  { command: '\\begin{pmatrix}', template: '\\begin{pmatrix} \\\\ \\end{pmatrix}', snippet: '\\begin{pmatrix}${1}\\\\${2}\\end{pmatrix}$0', name: '圆括号矩阵', aliases: ['矩阵'], preview: '\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}' },
  { command: '\\begin{bmatrix}', template: '\\begin{bmatrix} \\\\ \\end{bmatrix}', snippet: '\\begin{bmatrix}${1}\\\\${2}\\end{bmatrix}$0', name: '方括号矩阵', aliases: ['矩阵'], preview: '\\begin{bmatrix} a & b \\\\ c & d \\end{bmatrix}' },
  { command: '\\underbrace', template: '\\underbrace{}', snippet: '\\underbrace{${1}}_{${2}}$0', name: '下花括号', aliases: [], preview: '\\underbrace{a+b}' },
  { command: '\\overbrace', template: '\\overbrace{}', snippet: '\\overbrace{${1}}^{${2}}$0', name: '上花括号', aliases: [], preview: '\\overbrace{a+b}' },

  // —— 微积分 / 积分变换 ——
  { command: '\\int', template: '\\int_{}^{} \\,d', snippet: '\\int_{${1}}^{${2}} ${3}\\,d${4}$0', name: '积分', aliases: ['定积分', '不定积分'], preview: '\\int_{a}^{b} f\\,dx' },
  { command: '\\iint', template: '\\iint_{}', snippet: '\\iint_{${1}} ${2}$0', name: '二重积分', aliases: ['双重积分'], preview: '\\iint_{D}' },
  { command: '\\iiint', template: '\\iiint_{}', snippet: '\\iiint_{${1}} ${2}$0', name: '三重积分', aliases: [], preview: '\\iiint_{V}' },
  { command: '\\oint', template: '\\oint_{}', snippet: '\\oint_{${1}} ${2}$0', name: '环路积分', aliases: ['闭曲线积分'], preview: '\\oint_{C}' },
  { command: '\\sum', template: '\\sum_{}^{} ', snippet: '\\sum_{${1}}^{${2}} ${3}$0', name: '求和', aliases: ['累加', '连加'], preview: '\\sum_{k=1}^{n}' },
  { command: '\\prod', template: '\\prod_{}^{} ', snippet: '\\prod_{${1}}^{${2}} ${3}$0', name: '连乘', aliases: ['累乘'], preview: '\\prod_{i=1}^{n}' },
  { command: '\\lim', template: '\\lim_{x \\to 0} ', snippet: '\\lim_{${1:x \\to 0}} ${2}$0', name: '极限', aliases: [], preview: '\\lim_{x \\to 0}' },
  simple('\\partial', '偏导', ['偏微分']),
  simple('\\nabla', '梯度', ['倒三角', '散度']),
  simple('\\infty', '无穷大', ['无穷']),
  simple('\\to', '趋于', ['趋向']),
  simple('\\mapsto', '映射到', ['映射']),
  simple('\\propto', '正比于', ['成正比']),

  // —— 常用工科与矩阵函数 ——
  simple('\\sin', '正弦'),
  simple('\\cos', '余弦'),
  simple('\\tan', '正切'),
  simple('\\cot', '余切'),
  simple('\\arcsin', '反正弦'),
  simple('\\arccos', '反余弦'),
  simple('\\arctan', '反正切'),
  simple('\\sinh', '双曲正弦'),
  simple('\\cosh', '双曲余弦'),
  simple('\\tanh', '双曲正切'),
  simple('\\exp', '指数函数', ['e 的幂']),
  simple('\\ln', '自然对数', ['ln']),
  simple('\\log', '对数', ['log']),
  simple('\\arg', '辐角', ['幅角']),
  simple('\\max', '最大值', ['最大']),
  simple('\\min', '最小值', ['最小']),
  simple('\\sup', '上确界'),
  simple('\\inf', '下确界'),
  simple('\\det', '行列式'),
  simple('\\dim', '维数', ['维度']),
  simple('\\ker', '核', ['零空间']),
  simple('\\rank', '秩'),
  simple('\\Re', '实部'),
  simple('\\Im', '虚部'),

  // —— 关系 / 集合 / 逻辑 / 运算与省略号 ——
  simple('\\approx', '约等于', ['近似']),
  simple('\\equiv', '恒等于', ['恒等']),
  simple('\\cong', '全等', ['同构']),
  simple('\\sim', '相似', ['服从', '等价于']),
  simple('\\simeq', '近似相等'),
  simple('\\neq', '不等于', ['不等']),
  simple('\\le', '小于等于', ['≤', '不大于']),
  simple('\\leq', '小于等于', ['≤', '不大于']),
  simple('\\ge', '大于等于', ['≥', '不小于']),
  simple('\\geq', '大于等于', ['≥', '不小于']),
  simple('\\ll', '远小于'),
  simple('\\gg', '远大于'),
  simple('\\subset', '子集', ['包含于']),
  simple('\\subseteq', '子集或相等'),
  simple('\\supset', '超集', ['包含']),
  simple('\\supseteq', '超集或相等'),
  simple('\\cup', '并集', ['并']),
  simple('\\cap', '交集', ['交']),
  simple('\\setminus', '差集', ['集合差']),
  simple('\\emptyset', '空集', ['空集合']),
  simple('\\in', '属于', ['元素于']),
  simple('\\notin', '不属于'),
  simple('\\forall', '全称', ['任意']),
  simple('\\exists', '存在'),
  simple('\\neg', '非', ['否定']),
  simple('\\land', '与', ['且', '合取']),
  simple('\\lor', '或', ['析取']),
  simple('\\implies', '蕴含', ['推出']),
  simple('\\iff', '当且仅当', ['等价']),
  simple('\\Rightarrow', '推出', ['右双线']),
  simple('\\Leftarrow', '反推出', ['左双线']),
  simple('\\Leftrightarrow', '双向推出'),
  simple('\\rightarrow', '右箭头', ['箭头', '趋于']),
  simple('\\leftarrow', '左箭头'),
  simple('\\leftrightarrow', '双向箭头'),
  simple('\\cdot', '点乘', ['内积']),
  simple('\\times', '乘号', ['叉乘']),
  simple('\\div', '除号', ['除法']),
  simple('\\pm', '正负号', ['加减']),
  simple('\\mp', '负正号'),
  simple('\\circ', '复合', ['圈乘']),
  simple('\\ast', '星乘'),
  simple('\\star', '星号'),
  simple('\\oplus', '直和', ['异或']),
  simple('\\otimes', '张量积'),
  simple('\\odot', '点积'),
  simple('\\dagger', '伴随', ['匕首']),
  simple('\\top', '顶部', ['真']),
  simple('\\perp', '垂直'),
  simple('\\parallel', '平行'),
  simple('\\angle', '角'),
  simple('\\cdots', '中点省略', ['横向省略']),
  simple('\\ldots', '底点省略', ['横向省略']),
  simple('\\vdots', '竖省略', ['纵向省略']),
  simple('\\ddots', '斜省略', ['对角省略']),

  // —— 完整希腊字母（含大写与常见变体） ——
  simple('\\alpha', '阿尔法', ['α']),
  simple('\\beta', '贝塔', ['β']),
  simple('\\gamma', '伽马', ['γ']),
  simple('\\delta', '德尔塔', ['δ']),
  simple('\\epsilon', '艾普西龙', ['ε']),
  simple('\\varepsilon', '变体艾普西龙', ['ε']),
  simple('\\zeta', '泽塔', ['ζ']),
  simple('\\eta', '伊塔', ['η']),
  simple('\\theta', '西塔', ['θ']),
  simple('\\vartheta', '变体西塔', ['θ']),
  simple('\\iota', '约塔', ['ι']),
  simple('\\kappa', '卡帕', ['κ']),
  simple('\\lambda', '拉姆达', ['λ']),
  simple('\\mu', '缪', ['μ']),
  simple('\\nu', '纽', ['ν']),
  simple('\\xi', '克西', ['ξ']),
  simple('\\pi', '派', ['π']),
  simple('\\rho', '柔', ['ρ']),
  simple('\\varrho', '变体柔', ['ρ']),
  simple('\\sigma', '西格玛', ['σ']),
  simple('\\tau', '陶', ['τ']),
  simple('\\upsilon', '宇普西龙', ['υ']),
  simple('\\phi', '斐', ['φ']),
  simple('\\varphi', '变体斐', ['φ']),
  simple('\\chi', '卡伊', ['χ']),
  simple('\\psi', '普西', ['ψ']),
  simple('\\omega', '欧米伽', ['ω']),
  simple('\\Gamma', '大写伽马', ['Γ']),
  simple('\\Delta', '大写德尔塔', ['Δ']),
  simple('\\Theta', '大写西塔', ['Θ']),
  simple('\\Lambda', '大写拉姆达', ['Λ']),
  simple('\\Xi', '大写克西', ['Ξ']),
  simple('\\Pi', '大写派', ['Π']),
  simple('\\Sigma', '大写西格玛', ['Σ']),
  simple('\\Upsilon', '大写宇普西龙', ['Υ']),
  simple('\\Phi', '大写斐', ['Φ']),
  simple('\\Psi', '大写普西', ['Ψ']),
  simple('\\Omega', '大写欧米伽', ['Ω']),
]

/** 检测光标前是否正在输入 `\命令`；不在命令上下文时返回 `null`。 */
export function detectLatexCommand(beforeCursor: string): LatexCommandQuery | null {
  const s = beforeCursor ?? ''
  const slash = s.lastIndexOf('\\')
  if (slash < 0) return null
  // 双反斜杠 `\\` 是换行，不是命令。
  if (slash > 0 && s[slash - 1] === '\\') return null
  const query = s.slice(slash + 1)
  // 命令名只允许字母前缀；含空格/括号/数字等说明不在活跃命令上下文。
  if (!/^[a-zA-Z]*$/.test(query)) return null
  return { start: slash, query }
}

function matches(candidate: LatexImeCandidate, query: string): boolean {
  if (candidate.command.slice(1).startsWith(query)) return true
  const lower = query.toLocaleLowerCase()
  if (candidate.name.toLocaleLowerCase().includes(lower)) return true
  return (candidate.aliases ?? []).some((alias) => alias.toLocaleLowerCase().includes(lower))
}

/** 分级：数字越小优先级越高；-1 表示不匹配。 */
function rankCandidate(candidate: LatexImeCandidate, q: string, qLower: string): number {
  const cmd = candidate.command.slice(1)
  if (cmd === q) return 0
  if (cmd.toLocaleLowerCase() === qLower) return 1
  if (cmd.startsWith(q)) return 2
  if (cmd.toLocaleLowerCase().startsWith(qLower)) return 3
  const name = candidate.name.toLocaleLowerCase()
  const aliases = candidate.aliases ?? []
  if (cmd.toLocaleLowerCase().includes(qLower)) return 4
  if (name.includes(qLower)) return 4
  if (aliases.some((alias) => alias.toLocaleLowerCase().includes(qLower))) return 4
  return -1
}

/**
 * 前缀智能过滤：严格分级排序，保证最精确匹配永远排最顶上。
 * - Tier 0：区分大小写精确匹配（输入 `in` → `\in` 第 1）
 * - Tier 1：忽略大小写精确匹配（输入 `delta` → `\delta` 第 1、`\Delta` 第 2）
 * - Tier 2：区分大小写前缀匹配（输入 `D` → `\Delta` 第 1）
 * - Tier 3：忽略大小写前缀匹配
 * - Tier 4：命令子串包含或中文 `name` / `aliases` 匹配
 * 同级按命令名长度升序，再保持原配置顺序作为稳定次序。
 */
export function filterLatexCandidates(query: string, limit = 12): LatexImeCandidate[] {
  const q = (query ?? '').trim()
  if (!q) return LATEX_IME_CANDIDATES.slice(0, limit)
  const qLower = q.toLocaleLowerCase()
  const tiers: LatexImeCandidate[][] = [[], [], [], [], []]
  for (const candidate of LATEX_IME_CANDIDATES) {
    const tier = rankCandidate(candidate, q, qLower)
    if (tier >= 0) tiers[tier].push(candidate)
  }
  for (const tier of tiers) {
    tier.sort((a, b) => a.command.slice(1).length - b.command.slice(1).length)
  }
  return tiers.flat().slice(0, limit)
}

/**
 * 把一个候选展开为「待插入文本 + 槽位列表」。
 * 槽位为插入文本内的相对区间（空槽时 `start === end`）；末尾 `$0` 退出位不列入槽位。
 */
export function completionFor(candidate: LatexImeCandidate): { text: string; slots: LatexSlot[] } {
  const { text, stops } = expandSnippet(candidate.snippet)
  const slots: LatexSlot[] = []
  for (const stop of stops) {
    // 末尾 $0 的 stop 落在 text.length，作为退出位，不进入槽位列表。
    if (stop.start >= text.length) continue
    slots.push({ start: stop.start, end: stop.end })
  }
  return { text, slots }
}

/**
 * 连续跳槽：给出活动槽位（按位置升序）、当前光标与方向，返回目标槽位。
 * 前方无槽位时返回 `{ exit: true }`（表示退出槽位队列）。
 */
export function nextLatexSlot(
  slots: LatexSlot[],
  cursor: number,
  direction: 1 | -1,
): LatexSlot | { exit: true } {
  if (!slots.length) return { exit: true }
  if (direction === 1) {
    for (const slot of slots) if (slot.start > cursor) return slot
    return { exit: true }
  }
  let previous: LatexSlot | null = null
  for (const slot of slots) {
    if (slot.end < cursor) previous = slot
    else break
  }
  return previous ?? slots[0]
}
