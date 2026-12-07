/**
 * 公式推导纯函数引擎：公共与内部类型。
 *
 * 本文件只包含类型定义，严禁引入任何 DOM / React / 运行时代码依赖，
 * 以便在 node:test 下直接被引用与类型检查。
 */

export type TermKind = 'term' | 'op'

/** 兼容别名：部分文档以 TokenKind 指代项级 token 种类。 */
export type TokenKind = TermKind

export interface TermToken {
  id: string
  kind: TermKind
  /** 该 token 的原始 LaTeX 片段（term 已去除首尾空白）。 */
  raw: string
  /** 仅当该 term 最外层是一对显式 `{...}` 分组时为 true。 */
  grouped?: boolean
}

export interface TokenizeResult {
  canTokenize: boolean
  tokens: TermToken[]
}

export interface DerivationRowData {
  /** 去掉外层 `$$…$$` 后的纯 LaTeX 内容。 */
  latex: string
  /** 右侧依据批注（如「移项整理」「分部积分」「[[Cauchy-Schwarz]]」）。 */
  note?: string
  /** 结论标记 ∎。 */
  done?: boolean
}

export interface InsertOptions {
  /** 移项变号：把待插入项的原符号取反。 */
  flipSign?: boolean
  /** 显式指定连接运算符（默认依据符号取 `+` / `-`）。 */
  operator?: string
}

export type MathOpKind =
  | 'add'
  | 'sub'
  | 'mul'
  | 'div'
  | 'eq'
  | 'int'
  | 'deriv'
  | 'pderiv'
  | 'sqrt'
  | 'pow2'

export interface ComplexSlot {
  key: string
  label: string
  value: string
}

export interface ComplexSlots {
  kind: 'int' | 'sum' | 'prod' | 'lim' | 'deriv' | 'pderiv' | 'frac' | 'sqrt' | 'subsup' | 'plain'
  slots: ComplexSlot[]
}

export type WrapperKind = 'int' | 'sum' | 'prod' | 'lim' | 'deriv' | 'pderiv' | 'sqrt'

export interface WrapperStructure {
  kind: WrapperKind
  coeff: string
  /** 壳头，如 `\int_{3}^{d}` / `\sum_{i=1}^{n}` / `\frac{d}{dx}`。 */
  headLatex: string
  /** 剥掉保护性外括号后的内部表达式，如 `sdcs` 或 `sdcs + a`。 */
  bodyLatex: string
  /** 壳尾，如 `\,dx`；求和/根式等为空字符串。 */
  tailLatex: string
  /** 仅外壳自身参数（不含内部式）。 */
  shellSlots: ComplexSlot[]
  raw: string
}
