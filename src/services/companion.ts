import { useSyncExternalStore } from 'react'
import {
  applySrs,
  completeSchedule,
  dueFlashcards,
  flashcardSummary,
  rateFlashcard,
  schedulePayload,
  snoozeSchedule,
  sortSchedules,
  toLocalIso,
  truncateChars,
  type FlashcardSummary,
  type FlashcardRating,
  type ScheduleItem,
  type Workspace,
} from '../core'

/**
 * 学习伴侣渲染进程协调器。
 *
 * - 桌面端（`window.desktop.companion`）负责与 Electron 主进程的网关通信；
 * - 网页版（无桥接）优雅降级：番茄钟 / 日程 / 闪卡 100% 本地可用，仅联动不可用。
 * - 所有业务只依赖纯函数核心（`src/core`），本模块不直接改写 Workspace，转而把 Kaguya 请求
 *   交给宿主（App）执行领域操作后，再把权威快照回推给 Kaguya。
 */

export const COMPANION_DEGRADED_NOTICE = '网页版暂不支持直连本地桌宠，番茄钟/日程/闪卡可正常本地使用'
/** Web 预览固定 vaultId；桌面端以主进程登记的稳定 vaultId 为准。 */
export const COMPANION_WEB_VAULT_ID = 'vlt_web_preview'
/** 截断 `context.snippet` 文本到 ≤500 字符（保留纯文本 / LaTeX 原文）。 */
export function truncateForSnippet(text: string): string {
  return truncateChars(text, 500)
}

// —— 协议契约常量 ——
export const COMPANION_PROTOCOL_VERSION = '1.0'
export const COMPANION_CAPABILITIES = [
  'pomodoro.v1',
  'schedule.v1',
  'flashcard.v1',
  'flashcard.quiz.v1',
  'context.v1',
  'kaguya.feed.v1',
  'app.wakeup.v1',
] as const

export interface CompanionClientInfo {
  clientId: string
  displayName: string
  clientVersion: string
  pairedAt: string
  capabilities: string[]
  online: boolean
}

export interface CompanionStatus {
  enabled: boolean
  online: boolean
  serverId: string
  protocolVersion: string
  port: number
  activeVaultId: string | null
  shareStudySnippets: boolean
  capabilities: string[]
  clients: CompanionClientInfo[]
  companionDir: string
}

export interface CompanionPairingRequest {
  socketId: string
  clientId: string
  displayName: string
  clientVersion: string
  capabilities: string[]
}

export interface CompanionIncoming {
  socketId: string
  clientId: string | null
  message: { id: string; type: string; kind: string; payload: Record<string, unknown> }
}

export interface KaguyaFeedLesson {
  id: string
  title: string
  startAt: string
  endAt: string
  location?: string
}
export interface KaguyaFeedTask {
  id: string
  title: string
  date: string
  time?: string
  completed: boolean
  reminderMode?: string
}
export interface KaguyaFeedSnapshot {
  date: string
  readOnly: boolean
  lessons: KaguyaFeedLesson[]
  tasks: KaguyaFeedTask[]
  dailyTodos: Array<{ id: string; title: string; date: string; completedAt: string | null }>
  nextSuggestion?: { reason: string; title: string }
}
export interface KaguyaState {
  companionMode: string
  quietUntil: number
  effectiveMode: string
  language: string
}

// —— 番茄钟视图模型（本地 / 辉夜牵头 / 断线回退本地） ——
export type PomodoroPhase = 'idle' | 'study' | 'rest' | 'choice' | 'select'
export type PomodoroOrigin = 'local' | 'kaguya' | 'local-fallback'
export interface PomodoroView {
  phase: PomodoroPhase
  minutes: number
  remainingSec: number
  paused: boolean
  round: number
  goal: string
  origin: PomodoroOrigin
  awaitingOutcome: boolean
  outcome: 'complete' | 'almost' | null
  fallbackNotice: boolean
}
const IDLE_POMODORO: PomodoroView = {
  phase: 'idle',
  minutes: 25,
  remainingSec: 0,
  paused: false,
  round: 0,
  goal: '',
  origin: 'local',
  awaitingOutcome: false,
  outcome: null,
  fallbackNotice: false,
}

export const POMODORO_PRESETS = [1, 15, 25, 45] as const

interface CompanionRuntime {
  status: CompanionStatus | null
  pairing: CompanionPairingRequest | null
  feed: KaguyaFeedSnapshot | null
  kaguyaState: KaguyaState | null
  pomodoro: PomodoroView
  lastError: string
}

let state: CompanionRuntime = {
  status: null,
  pairing: null,
  feed: null,
  kaguyaState: null,
  pomodoro: { ...IDLE_POMODORO },
  lastError: '',
}
const subscribers = new Set<() => void>()
function publish(patch: Partial<CompanionRuntime>) {
  state = { ...state, ...patch }
  subscribers.forEach((fn) => fn())
}
function subscribe(callback: () => void) {
  subscribers.add(callback)
  return () => { subscribers.delete(callback) }
}
export const useCompanion = () => useSyncExternalStore(subscribe, () => state)
export const useCompanionStatus = () => useSyncExternalStore(subscribe, () => state.status)
/** 当前是否开放学习片段共享（默认 true；未知视为开启）。 */
export const shareStudySnippetsEnabled = () => state.status?.shareStudySnippets !== false
/** 辉夜是否处于安静模式（`effectiveMode === 'quiet'`）。 */
export const kaguyaQuietMode = () => state.kaguyaState?.effectiveMode === 'quiet'
/** 当前是否有已认证在线连接。 */
export const companionOnline = () => Boolean(state.status?.clients.some((client) => client.online))

/** 桌面端桥接是否可用；网页版返回 null。 */
function bridge() {
  return typeof window !== 'undefined' ? window.desktop?.companion ?? null : null
}
export const companionSupported = () => Boolean(bridge())

/** 由当前运行态得出业务用 vaultId：桌面端用主进程登记值，网页版固定 web_preview。 */
export function companionVaultId(folderPath?: string): string {
  const status = state.status
  if (status?.activeVaultId) return status.activeVaultId
  if (bridge() && folderPath) return ''
  return COMPANION_WEB_VAULT_ID
}

// —— 本地番茄钟引擎（无联动或断线回退时使用） ——
let localTimer: ReturnType<typeof setInterval> | undefined
let localDeadline = 0
let onElapsed: ((message: string) => void) | undefined
function clearLocalTimer() {
  if (localTimer) clearInterval(localTimer)
  localTimer = undefined
}
// A session belongs to the main window, never to the PDF/capture windows.
// Persist transitions only. The deadline keeps ticking across reloads and sleep.
const timerKey = 'folio.pomodoro.v1'
function setTimer(view: PomodoroView) {
  try {
    if (view.phase === 'idle' || view.origin === 'kaguya') sessionStorage.removeItem(timerKey)
    else sessionStorage.setItem(timerKey, JSON.stringify({ view, deadline: localDeadline }))
  } catch { /* Storage may be disabled. Keep the in-memory clock. */ }
  publish({ pomodoro: view })
}
function tick() {
  const view = state.pomodoro
  if (view.paused || (view.phase !== 'study' && view.phase !== 'rest')) return
  const remainingSec = Math.max(0, Math.ceil((localDeadline - Date.now()) / 1000))
  if (!remainingSec) {
    clearLocalTimer()
    // A mirrored clock must wait for the peer's phase/outcome event.
    if (view.origin !== 'kaguya') {
      setTimer({ ...view, phase: view.phase === 'study' ? 'choice' : 'select',
        remainingSec: 0, awaitingOutcome: view.phase === 'study' })
      if (!kaguyaQuietMode()) onElapsed?.(view.phase === 'study' ? '本轮专注结束，请在陪伴工具中记录进度。' : '休息结束，可以开始下一轮专注。')
      return
    }
  }
  if (remainingSec !== view.remainingSec) publish({ pomodoro: { ...view, remainingSec } })
}
function startLocalTick() {
  clearLocalTimer()
  localTimer = setInterval(tick, 1000)
  tick()
}
function restoreTimer() {
  if (state.pomodoro.phase === 'idle' && state.pomodoro.origin !== 'kaguya') {
    try {
      const { view, deadline } = JSON.parse(sessionStorage.getItem(timerKey) || '{}')
      if (!view || !['local', 'local-fallback'].includes(view.origin) ||
          !['study', 'rest', 'choice', 'select'].includes(view.phase) ||
          !Number.isSafeInteger(deadline) || typeof view.paused !== 'boolean' ||
          typeof view.goal !== 'string' || !Number.isInteger(view.remainingSec) ||
          view.remainingSec < 0 || view.remainingSec > 10800) return
      localDeadline = deadline
      publish({ pomodoro: view })
    } catch { return }
  }
  const { phase, paused } = state.pomodoro
  if (!paused && (phase === 'study' || phase === 'rest')) startLocalTick()
}
function beginLocalStudy(minutes: number, goal: string) {
  const seconds = Math.max(1, Math.min(180, Math.round(minutes))) * 60
  localDeadline = Date.now() + seconds * 1000
  setTimer({ ...IDLE_POMODORO, phase: 'study', minutes: seconds / 60,
    remainingSec: seconds, round: state.pomodoro.round + 1, goal })
  startLocalTick()
}

/** 启动本地番茄钟（预设 1 / 15 / 25 / 45 分钟，含 1 分钟联调档）。 */
export function startLocalPomodoro(minutes: number, goal = '') {
  beginLocalStudy(minutes, truncateChars(goal, 100))
}

// —— 番茄钟联动指令（仅在已配对且在线时生效；离线时退化本地计时） ——
/** 发起或附着专注：默认 `start_or_attach`；仅用户显式确认替换时才用 `replace`。 */
export function requestPomodoroStart(minutes: number, goal: string, link?: { kind: string; documentId?: string; title?: string }, mode: 'start_or_attach' | 'replace' = 'start_or_attach') {
  const clamped = Math.max(1, Math.min(180, Math.round(minutes)))
  return requestCompanion('pomodoro.start', {
    minutes: clamped,
    goal: truncateChars(goal, 100),
    mode,
    ...(link ? { link } : {}),
  })
}
export function requestPomodoroPause(sessionId?: string) {
  return requestCompanion('pomodoro.pause', sessionId ? { sessionId } : {})
}
export function requestPomodoroResume(sessionId?: string) {
  return requestCompanion('pomodoro.resume', sessionId ? { sessionId } : {})
}
export function requestPomodoroStartBreak(minutes: number) {
  return requestCompanion('pomodoro.startBreak', { minutes: Math.max(1, Math.min(180, Math.round(minutes))) })
}
export function requestPomodoroEnd(sessionId?: string) {
  return requestCompanion('pomodoro.end', sessionId ? { sessionId } : {})
}
export function requestPomodoroReflect(outcome: 'complete' | 'almost', sessionId?: string) {
  return requestCompanion('pomodoro.reflect', { outcome, ...(sessionId ? { sessionId } : {}) })
}
export function requestPomodoroChoose(choice: 'rest' | 'continue', sessionId?: string) {
  return requestCompanion('pomodoro.choose', { choice, ...(sessionId ? { sessionId } : {}) })
}
/** 是否由 Kaguya 牵头计时（已配对在线且当前来源为 kaguya）。 */
export const pomodoroLedByKaguya = () => state.pomodoro.origin === 'kaguya' && companionOnline()

export function pausePomodoro() {
  tick()
  const view = state.pomodoro
  if (view.phase !== 'study' && view.phase !== 'rest') return
  clearLocalTimer()
  setTimer({ ...view, paused: true })
}
export function resumePomodoro() {
  const view = state.pomodoro
  if (!view.paused || (view.phase !== 'study' && view.phase !== 'rest')) return
  localDeadline = Date.now() + view.remainingSec * 1000
  setTimer({ ...view, paused: false, origin: view.origin === 'kaguya' ? 'local-fallback' : view.origin })
  startLocalTick()
}
export function startLocalBreak(minutes: number) {
  const seconds = Math.max(1, Math.min(180, Math.round(minutes))) * 60
  localDeadline = Date.now() + seconds * 1000
  setTimer({ ...state.pomodoro, phase: 'rest', minutes: seconds / 60, remainingSec: seconds,
    paused: false, origin: 'local', awaitingOutcome: false, fallbackNotice: false })
  startLocalTick()
}
export function endPomodoro() {
  clearLocalTimer()
  setTimer({ ...IDLE_POMODORO, minutes: state.pomodoro.minutes })
}
export function reflectPomodoro(outcome: 'complete' | 'almost') {
  setTimer({ ...state.pomodoro, awaitingOutcome: false, outcome })
}

/** 处理 Kaguya 权威 `pomodoro.state`：镜像剩余时间并标记牵头来源。 */
export function applyKaguyaPomodoro(payload: Record<string, unknown>) {
  const phase = typeof payload.phase === 'string' ? payload.phase : 'idle'
  const remainingSec = typeof payload.remainingSec === 'number' ? payload.remainingSec : 0
  const phases = ['study', 'rest', 'choice', 'select'] as const
  const view: PomodoroView = {
    phase: (phases as readonly string[]).includes(phase) ? (phase as PomodoroPhase) : phase === 'idle' ? 'idle' : 'study',
    minutes: typeof payload.minutes === 'number' ? payload.minutes : state.pomodoro.minutes,
    remainingSec: Math.max(0, Math.round(remainingSec)),
    paused: Boolean(payload.paused),
    round: typeof payload.round === 'number' ? payload.round : state.pomodoro.round,
    goal: typeof payload.goal === 'string' ? payload.goal : state.pomodoro.goal,
    origin: 'kaguya',
    awaitingOutcome: Boolean(payload.awaitingOutcome),
    outcome: payload.outcome === 'complete' || payload.outcome === 'almost' ? payload.outcome : null,
    fallbackNotice: false,
  }
  setTimer(view)
  if (view.phase === 'idle') {
    clearLocalTimer()
  } else if (!view.paused && (view.phase === 'study' || view.phase === 'rest')) {
    // 本地每秒平滑递减展示，等待下一次权威校准覆盖。
    localDeadline = Date.now() + view.remainingSec * 1000
    startLocalTick()
  } else {
    clearLocalTimer()
  }
}

/**
 * 断线本地接管：若专注进行中（`study` / `rest` 且 `!paused`）掉线，
 * 从最后已知 `remainingSec` 无缝切入本地倒计时，并显示「断线回退本地计时」提示。
 */
export function fallbackPomodoroOnDisconnect() {
  const view = state.pomodoro
  const active = (view.phase === 'study' || view.phase === 'rest') && !view.paused
  if (!active || view.origin !== 'kaguya') return
  const fallback: PomodoroView = { ...view, origin: 'local-fallback', fallbackNotice: true }
  localDeadline = Date.now() + view.remainingSec * 1000
  setTimer(fallback)
  startLocalTick()
}

// —— 传输层 ——
export async function refreshCompanionStatus(): Promise<CompanionStatus | null> {
  const api = bridge()
  if (!api) {
    publish({ status: null, lastError: '' })
    return null
  }
  try {
    const status = await api.status()
    if (companionOnline() && !status.clients.some((client) => client.online)) fallbackPomodoroOnDisconnect()
    publish({ status, lastError: '' })
    return status
  } catch (error) {
    publish({ lastError: error instanceof Error ? error.message : String(error) })
    return null
  }
}
export async function enableCompanion(shareStudySnippets = true): Promise<CompanionStatus | null> {
  const api = bridge()
  if (!api) throw new Error(COMPANION_DEGRADED_NOTICE)
  const status = await api.enable({ shareStudySnippets })
  publish({ status, lastError: '' })
  return status
}
export async function disableCompanion(): Promise<CompanionStatus | null> {
  const api = bridge()
  if (!api) return null
  const status = await api.disable()
  fallbackPomodoroOnDisconnect()
  publish({ status, lastError: '' })
  return status
}
export async function setShareStudySnippets(share: boolean): Promise<CompanionStatus | null> {
  const api = bridge()
  if (!api) return null
  const status = await api.setPermissions({ shareStudySnippets: share })
  publish({ status, lastError: '' })
  return status
}
export async function revokeCompanionClient(clientId: string): Promise<CompanionClientInfo[]> {
  const api = bridge()
  if (!api) return []
  const clients = await api.revokeClient(clientId)
  await refreshCompanionStatus()
  return clients
}
export async function respondCompanionPairing(socketId: string, allow: boolean): Promise<boolean> {
  const api = bridge()
  if (!api) return false
  const ok = await api.respondPairing(socketId, allow)
  publish({ pairing: null })
  if (allow) await refreshCompanionStatus()
  return ok
}
/** 推送一条事件给已认证在线连接（桌面端）。 */
export function sendCompanionEvent(code: string, payload: Record<string, unknown>, vaultId?: string | null) {
  const api = bridge()
  if (!api) return
  void api.sendEvent({ type: code, payload, vaultId: vaultId ?? undefined }).catch(() => {})
}
export function requestCompanion(code: string, payload: Record<string, unknown>, vaultId?: string | null) {
  const api = bridge()
  if (!api) return Promise.resolve(null)
  return api.request({ type: code, payload, vaultId: vaultId ?? undefined })
}
/** 宿主（App）对 Kaguya 请求的响应回执。 */
export function respondToCompanion(reply: { socketId: string; replyTo: string; type: string; payload?: Record<string, unknown> }) {
  const api = bridge()
  if (!api) return
  void api.respond(reply).catch(() => {})
}

// —— 业务推送（由 App 在领域操作后调用） ——
export function pushScheduleSnapshot(ws: Workspace, vaultId: string) {
  const items = sortSchedules(Object.values(ws.schedules ?? {})).map((item) => schedulePayload(item, vaultId))
  sendCompanionEvent('schedule.snapshot', { items }, vaultId)
}
export function pushScheduleUpsert(ws: Workspace, vaultId: string, scheduleId: string) {
  const item = ws.schedules?.[scheduleId]
  if (!item) return
  sendCompanionEvent('schedule.upsert', { item: schedulePayload(item, vaultId) }, vaultId)
}
export function pushScheduleRemove(vaultId: string, scheduleId: string) {
  sendCompanionEvent('schedule.remove', { scheduleId }, vaultId)
}
export function pushScheduleReminder(ws: Workspace, vaultId: string, scheduleId: string, quiet = false) {
  if (quiet) return
  const item = ws.schedules?.[scheduleId]
  if (!item) return
  sendCompanionEvent('schedule.reminder', { scheduleId, item: schedulePayload(item, vaultId) }, vaultId)
}
export function pushFlashcardSummary(ws: Workspace, vaultId: string): FlashcardSummary {
  const summary = flashcardSummary(Object.values(ws.flashcardDecks ?? {}), Object.values(ws.flashcards ?? {}))
  sendCompanionEvent('flashcard.summary', { ...summary }, vaultId)
  return summary
}
export function pushContextFocus(
  vaultId: string,
  payload: {
    vaultName: string
    documentId: string
    documentTitle: string
    viewMode: string
    heading?: string
    segmentId?: string
    segmentTitle?: string
  },
) {
  sendCompanionEvent('context.focus', payload, vaultId)
}
export function pushContextSnippet(
  vaultId: string,
  payload: { trigger: string; documentTitle: string; excerpt: string; hasLatex: boolean },
) {
  if (state.status && !state.status.shareStudySnippets) return
  sendCompanionEvent('context.snippet', { ...payload, excerpt: truncateChars(payload.excerpt, 500) }, vaultId)
}
export function pushContextActivity(
  vaultId: string,
  payload: { state: 'active' | 'idle'; continuousActiveSec: number; milestone?: string; milestoneLabel?: string },
) {
  sendCompanionEvent('context.activity', payload, vaultId)
}

/** 构建离线快照数据并推送（≤4 MiB，节流 2 秒由主进程负责）。 */
export function pushOfflineSnapshot(
  ws: Workspace,
  activeVaultId: string,
  vaultName: string,
  shareStudySnippets: boolean,
) {
  const api = bridge()
  if (!api) return
  const schedules = sortSchedules(Object.values(ws.schedules ?? {}))
  const decks = Object.values(ws.flashcardDecks ?? {})
  const cards = Object.values(ws.flashcards ?? {})
  const summary = flashcardSummary(decks, cards)
  const sampleCards = shareStudySnippets
    ? cards.slice(0, 5).map((card) => ({
        cardId: card.id,
        deckId: card.deckId,
        deckTitle: ws.flashcardDecks?.[card.deckId]?.title ?? '',
        front: truncateChars(card.front),
        back: truncateChars(card.back),
      }))
    : []
  const vaults = {
    [activeVaultId]: {
      vaultName,
      updatedAt: toLocalIso(),
      schedules: schedules.map((item) => ({
        id: item.id,
        title: item.title,
        startAt: item.startAt,
        leadMinutes: item.leadMinutes ?? 0,
        reminderMode: item.reminderMode,
        completed: item.completed,
        launchArgs: ['--companion-action=schedule.open', `--vault=${activeVaultId}`, `--id=${item.id}`],
      })),
      flashcards: {
        totalDue: summary.totalDue,
        overdueCount: summary.overdueCount,
        launchArgs: decks[0]
          ? ['--companion-action=flashcard.openReview', `--vault=${activeVaultId}`, `--deck=${decks[0].id}`]
          : ['--companion-action=flashcard.openReview', `--vault=${activeVaultId}`],
        sampleCards,
      },
    },
  }
  void api.pushOffline({ activeVaultId, vaults }).catch(() => {})
}

/** 冷启动 / second-instance 唤醒动作消费（渲染进程就绪后拉取）。 */
export async function consumeCompanionWakeups() {
  const api = bridge()
  if (!api) return []
  return api.consumeWakeups()
}

// —— 传入消息订阅与分发 ——
type IncomingHandler = (incoming: CompanionIncoming) => void
const incomingHandlers = new Set<IncomingHandler>()
export function onCompanionIncoming(handler: IncomingHandler): () => void {
  incomingHandlers.add(handler)
  return () => incomingHandlers.delete(handler)
}
type WakeupHandler = (action: CompanionWakeupAction) => void
const wakeupHandlers = new Set<WakeupHandler>()
export function onCompanionWakeup(handler: WakeupHandler): () => void {
  wakeupHandlers.add(handler)
  return () => wakeupHandlers.delete(handler)
}
type OnlineHandler = () => void
const onlineHandlers = new Set<OnlineHandler>()
/** 配对 / 重连成功后触发，用于第一时间补推 context.focus / schedule.snapshot / flashcard.summary。 */
export function onCompanionOnline(handler: OnlineHandler): () => void {
  onlineHandlers.add(handler)
  return () => onlineHandlers.delete(handler)
}
export interface CompanionWakeupAction {
  action: string
  vaultId: string | null
  id: string | null
  deck: string | null
  doc: string | null
}

/** 在桌面端挂载桥接订阅（App 启动时调用一次）。 */
export function startCompanion(notify?: (message: string) => void): () => void {
  onElapsed = notify
  const stop = () => {
    onElapsed = undefined
    clearLocalTimer()
  }
  restoreTimer()
  const api = bridge()
  if (!api) return stop
  void refreshCompanionStatus()
  // The bridge announces authentication, but socket closure has no push event.
  const checkConnection = setInterval(() => {
    if (companionOnline()) void refreshCompanionStatus()
  }, 5000)
  const offMessage = api.onMessage((incoming) => {
    const payload = incoming.message?.payload ?? {}
    if (incoming.message?.kind === 'event') {
      if (incoming.message.type === 'kaguya.state') {
        publish({ kaguyaState: payload as unknown as KaguyaState })
      } else if (incoming.message.type === 'kaguya.feed.snapshot') {
        publish({ feed: payload as unknown as KaguyaFeedSnapshot })
      } else if (incoming.message.type === 'pomodoro.state') {
        applyKaguyaPomodoro(payload)
      }
      return
    }
    incomingHandlers.forEach((handler) => handler(incoming))
  })
  const offPairing = api.onPairing((request) => publish({ pairing: request }))
  const offOnline = api.onOnline(() => {
    void refreshCompanionStatus().then(() => {
      onlineHandlers.forEach((handler) => handler())
    })
  })
  const offPermissions = api.onPermissions((p) => {
    if (state.pomodoro.origin === 'kaguya' && !p.shareStudySnippets) {
      publish({ kaguyaState: state.kaguyaState })
    }
    void refreshCompanionStatus()
  })
  const offWakeup = api.onWakeup((action) => {
    wakeupHandlers.forEach((handler) => handler(action))
  })
  void api.markWakeupReady?.().catch(() => {})
  return () => {
    clearInterval(checkConnection)
    offMessage()
    offPairing()
    offOnline()
    offPermissions()
    offWakeup()
    stop()
  }
}

/** 供测试使用：重置本地番茄钟引擎与运行态。 */
export function __resetCompanion() {
  onElapsed = undefined
  clearLocalTimer()
  state = { status: null, pairing: null, feed: null, kaguyaState: null, pomodoro: { ...IDLE_POMODORO }, lastError: '' }
}
export function __getState() {
  return state
}
