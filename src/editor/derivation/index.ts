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
  insertTermIntoFracPart,
  insertTermIntoScriptPart,
  isCrossEqualsDrop,
  moveFracSubTermOut,
  moveFracSubTermOutSameRow,
  moveScriptSubTermOutSameRow,
  moveTermInLatex,
  moveTermIntoFracPart,
  moveTermIntoScriptPart,
  parseScriptTerm,
  rebuildScriptTerm,
  reciprocalTermLatex,
  removeFracSubTerm,
  removeScriptSubTerm,
  replaceOperatorAt,
  sanitizeOperatorSequence,
  wrapRangeInParens,
} from './ops'
export type { ScriptTerm } from './ops'

export {
  insertTermIntoWrapperBody,
  parseWrapperTerm,
  rebuildWrapperTerm,
  unwrapWrapperTerm,
} from './wrapper'

export { splitFrac } from './scan'

export { parseComplexSlots, rebuildComplexSlots } from './slots'

import {
  buildCollapsedDerivationLatex,
  buildContinuationLatex,
  collectFormulaLatex,
  formatDerivationRow,
  isWholeLineFormula,
  parseDerivationRow,
} from './rows'

export {
  buildCollapsedDerivationLatex,
  buildContinuationLatex,
  collectFormulaLatex,
  formatDerivationRow,
  isWholeLineFormula,
  parseDerivationRow,
}

/**
 * 单边推导中判断当前行是否仍为「上一行自动续推出的未修改克隆」或空行：
 * 用于阻止在未做任何改动时按 Enter 机械复制出重复行，此时应退出编辑态展示积木视图。
 */
export function isUnmodifiedContinuation(currLatex: string, prevLatex: string): boolean {
  const curr = (currLatex ?? '').trim()
  if (!curr) return true
  const cont = buildContinuationLatex(prevLatex)
  return !!cont && curr === cont
}

export {
  cancelFactorInFractionLatex,
  canExpandParens,
  canFactorOut,
  canSimplifyOrCancel,
  checkDerivationEquivalence,
  expandParensLatex,
  expandSelectedInLatex,
  factorOutLatex,
  simplifyOrCancelLatex,
  suggestCancelFactors,
} from './algebra'
export type {
  AlgebraGuardResult,
  DerivationEquivalenceResult,
  DerivationEquivalenceStatus,
} from './algebra'
