/**
 * 公式推导纯函数引擎统一出口。
 *
 * 对外 API 与拆分前的 `src/editor/derivation.ts` 完全一致；`derivation.ts`
 * 仅作为极简兼容入口 `export * from './derivation/index'`，调用方零修改。
 */

export type {
  ComplexSlot,
  ComplexSlots,
  DerivationRowData,
  InsertOptions,
  MathOpKind,
  TermKind,
  TermToken,
  TokenKind,
  TokenizeResult,
  WrapperKind,
  WrapperStructure,
} from './types'

export {
  deleteTokenRange,
  mergeTokenRange,
  replaceTokenRange,
  splitTermToken,
  stepTermSelection,
  tokenizeLatexTerms,
} from './tokens'

export {
  applyBinaryOpAfterTerm,
  applyMathOperatorToTerm,
  applyOperatorTemplate,
  insertTermIntoLatex,
  isCrossEqualsDrop,
  moveTermInLatex,
  replaceOperatorAt,
  sanitizeOperatorSequence,
} from './ops'

export {
  insertTermIntoWrapperBody,
  parseWrapperTerm,
  rebuildWrapperTerm,
  unwrapWrapperTerm,
} from './wrapper'

export { parseComplexSlots, rebuildComplexSlots } from './slots'

export {
  buildCollapsedDerivationLatex,
  buildContinuationLatex,
  collectFormulaLatex,
  formatDerivationRow,
  parseDerivationRow,
} from './rows'
