/**
 * 纯函数 LaTeX 项级解析与拼装引擎（兼容入口）。
 *
 * 实现已按职责拆分到 `./derivation/` 子模块（types / scan / tokens / ops /
 * wrapper / slots / rows），本文件仅作为极简兼容入口统一重导出，
 * 保证既有调用方与 `tests/derivation.test.ts` 零修改即可通过。
 *
 * 注意：引擎严禁引入任何 DOM / React 依赖，以便在 node:test 下直接运行。
 */

export * from './derivation/index'
