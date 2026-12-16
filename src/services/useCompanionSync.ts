import { useEffect, useRef } from 'react'
import { completeSchedule, dueSchedules, nextDueFlashcard, plugins, rateFlashcard, snoozeSchedule,
  type NoteDocument, type Workspace } from '../core'
import { change } from './vault'
import {
  companionOnline,
  onCompanionWakeup,
  type CompanionWakeupAction,
  companionSupported,
  companionVaultId,
  consumeCompanionWakeups,
  kaguyaQuietMode,
  onCompanionIncoming,
  onCompanionOnline,
  pushContextActivity,
  pushContextFocus,
  pushFlashcardSummary,
  pushOfflineSnapshot,
  pushScheduleReminder,
  pushScheduleSnapshot,
  pushScheduleUpsert,
  pushScheduleRemove,
  refreshCompanionStatus,
  respondToCompanion,
  shareStudySnippetsEnabled,
  startCompanion,
  truncateForSnippet,
  useCompanionStatus,
} from './companion'

export type Wakeup = Pick<CompanionWakeupAction, 'action'> & Partial<CompanionWakeupAction>

// Only the main window owns the bridge, including when it shows the three-column reader.
export function useCompanionSync(ws: Workspace, path: string, doc: NoteDocument | undefined,
  mode: string, notify: (message: string) => void, applyWakeup: (action: Wakeup) => void) {
  useEffect(() => startCompanion(notify), [notify])
  const status = useCompanionStatus()
  const workspaceRef = useRef(ws)
  workspaceRef.current = ws
  const wakeup = useRef(applyWakeup)
  wakeup.current = applyWakeup
  const companionVaultRef = useRef('')
  companionVaultRef.current = companionVaultId(path)
  const schedulePushRef = useRef<Record<string, string>>({})

  const activeSinceRef = useRef(Date.now())
  // 日程变化时向已认证在线连接补推 snapshot（切库）/ upsert / remove，并刷新离线快照。
  useEffect(() => {
    const vaultId = companionVaultRef.current
    if (!companionSupported()) return
    void refreshCompanionStatus().then(() => {
      // 切库 / 首次加载时补推全量日程快照（vaultId 由状态刷新后确定）。
      if (companionVaultRef.current) pushScheduleSnapshot(workspaceRef.current, companionVaultRef.current)
    })
    const previous = schedulePushRef.current
    const current = ws.schedules ?? {}
    const currentKeys = Object.keys(current)
    for (const id of currentKeys) {
      const serialized = JSON.stringify(current[id])
      if (vaultId && previous[id] !== serialized) pushScheduleUpsert(ws, vaultId, id)
    }
    if (vaultId) {
      for (const id of Object.keys(previous)) if (!(id in current)) pushScheduleRemove(vaultId, id)
    }
    schedulePushRef.current = Object.fromEntries(currentKeys.map((id) => [id, JSON.stringify(current[id])]))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws.schedules, status?.activeVaultId])
  // 闪卡排期变化后推送权威摘要。
  useEffect(() => {
    if (!companionSupported() || !companionVaultRef.current) return
    pushFlashcardSummary(ws, companionVaultRef.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws.flashcards, ws.flashcardDecks, status?.activeVaultId])
  // 离线快照（日程 + 闪卡摘要）变更时刷新（主进程负责 2s 防抖 + 关闭前写入）。
  useEffect(() => {
    if (!companionSupported() || !companionVaultRef.current) return
    pushOfflineSnapshot(
      ws,
      companionVaultRef.current,
      path.split(/[\\/]/).filter(Boolean).pop() ?? path,
      shareStudySnippetsEnabled(),
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    ws.schedules,
    ws.flashcards,
    ws.flashcardDecks,
    status?.activeVaultId,
    status?.shareStudySnippets,
  ])
  // 日程到点提醒（辉夜非 quiet 模式时发送）。
  useEffect(() => {
    if (!companionSupported()) return
    const key = 'folio.reminders.' + path
    let reminded: Record<string, string> = {}
    try { reminded = JSON.parse(sessionStorage.getItem(key) || '{}') ?? {} } catch { /* in-memory only */ }
    const timer = setInterval(() => {
      const vaultId = companionVaultRef.current
      if (!vaultId || !companionOnline() || kaguyaQuietMode()) return
      const now = new Date()
      for (const item of dueSchedules(Object.values(workspaceRef.current.schedules ?? {}), now)) {
        const reminderKey = `${item.startAt}|${item.snoozedUntil ?? ''}|${item.completed ? '1' : '0'}`
        if (reminded[item.id] === reminderKey) continue
        reminded[item.id] = reminderKey
        try { sessionStorage.setItem(key, JSON.stringify(reminded)) } catch { /* in-memory only */ }
        pushScheduleReminder(workspaceRef.current, vaultId, item.id, kaguyaQuietMode())
      }
    }, 30_000)
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status?.activeVaultId])
  // 文档聚焦 / 视图切换推送 context.focus（500ms 防抖）。
  useEffect(() => {
    if (!companionSupported() || !doc) return
    const timer = setTimeout(() => {
      if (!companionVaultRef.current) return
      pushContextFocus(companionVaultRef.current, {
        vaultName: path.split(/[\\/]/).filter(Boolean).pop() ?? path,
        documentId: doc.id,
        documentTitle: doc.title,
        viewMode: mode === 'read' ? 'reading' : 'canvas',
      })
    }, 500)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc?.id, mode, status?.activeVaultId])
  // 处理 Kaguya → Folio 业务请求：更新 Workspace 后返回成功响应，并补推权威 upsert。
  useEffect(() => {
    if (!companionSupported()) return
    return onCompanionIncoming(({ socketId, message }) => {
      const reply = (type: string, payload?: Record<string, unknown>) =>
        respondToCompanion({ socketId, replyTo: message.id, type, payload })
      const vaultId = companionVaultRef.current
      try {
        if (message.type === 'schedule.complete') {
          const scheduleId = String(message.payload.scheduleId ?? '')
          const completed = Boolean(message.payload.completed)
          let updated = workspaceRef.current
          change((w) => {
            updated = completeSchedule(w, scheduleId, completed)
            return updated
          })
          reply(message.type, { ok: true, data: { scheduleId, completed } })
          pushScheduleUpsert(updated, vaultId, scheduleId)
        } else if (message.type === 'schedule.snooze') {
          const scheduleId = String(message.payload.scheduleId ?? '')
          const minutes = Number(message.payload.minutes ?? 10)
          let updated = workspaceRef.current
          change((w) => {
            updated = snoozeSchedule(w, scheduleId, minutes)
            return updated
          })
          reply(message.type, { ok: true, data: { scheduleId, minutes } })
          pushScheduleUpsert(updated, vaultId, scheduleId)
        } else if (message.type === 'schedule.open') {
          const scheduleId = String(message.payload.scheduleId ?? '')
          wakeup.current({ action: 'schedule.open', id: scheduleId })
          reply(message.type, { ok: true, data: { scheduleId } })
        } else if (message.type === 'flashcard.quiz.request') {
          const deckId = message.payload.deckId ? String(message.payload.deckId) : null
          const card = nextDueFlashcard(workspaceRef.current, deckId)
          if (!card)
            reply(message.type, {
              ok: false,
              error: { code: 'NOT_FOUND', message: '当前库中没有到期闪卡', retryable: false },
            })
          else {
            const deck = workspaceRef.current.flashcardDecks?.[card.deckId]
            reply(message.type, {
              ok: true,
              data: {
                cardId: card.id,
                deckId: card.deckId,
                deckTitle: deck?.title ?? '',
                front: truncateForSnippet(card.front),
                hint: truncateForSnippet(card.hint),
                back: truncateForSnippet(card.back),
                format: 'markdown+latex',
                dueAt: card.dueAt,
              },
            })
          }
        } else if (message.type === 'flashcard.quiz.rate') {
          const cardId = String(message.payload.cardId ?? '')
          const rating = String(message.payload.rating ?? 'good') as 'again' | 'hard' | 'good' | 'easy'
          let updated = workspaceRef.current
          change((w) => {
            updated = rateFlashcard(w, cardId, rating)
            return updated
          })
          reply(message.type, { ok: true, data: { cardId, rating } })
          pushFlashcardSummary(updated, vaultId)
        } else if (message.type === 'flashcard.openReview') {
          const deckId = message.payload.deckId ? String(message.payload.deckId) : null
          wakeup.current({ action: 'flashcard.openReview', deck: deckId })
          reply(message.type, { ok: true, data: { deckId } })
        } else if (message.type === 'kaguya.feed.refresh') {
          reply(message.type, { ok: true, data: { refreshedAt: new Date().toISOString() } })
          pushScheduleSnapshot(workspaceRef.current, vaultId)
          pushFlashcardSummary(workspaceRef.current, vaultId)
        } else {
          reply(message.type, {
            ok: false,
            error: { code: 'UNSUPPORTED_CAPABILITY', message: '暂不支持的消息类型', retryable: false },
          })
        }
      } catch (error) {
        reply(message.type, {
          ok: false,
          error: {
            code: 'NOT_FOUND',
            message: error instanceof Error ? error.message : '操作失败',
            retryable: false,
          },
        })
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws])
  // 冷启动 / second-instance 唤醒动作：一并消费并导航。
  useEffect(() => {
    if (!companionSupported()) return
    const off = onCompanionWakeup((action) => wakeup.current(action))
    let disposed = false
    void consumeCompanionWakeups().then((actions) => {
      if (disposed) return
      for (const action of actions) wakeup.current(action)
    })
    return () => {
      off()
      disposed = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // 配对 / 重连后第一时间补推当前库的 context.focus / schedule.snapshot / flashcard.summary。
  useEffect(() => {
    if (!companionSupported()) return
    return onCompanionOnline(() => {
      const vaultId = companionVaultRef.current
      pushScheduleSnapshot(workspaceRef.current, vaultId)
      pushFlashcardSummary(workspaceRef.current, vaultId)
      if (doc)
        pushContextFocus(vaultId, {
          vaultName: path.split(/[\\/]/).filter(Boolean).pop() ?? path,
          documentId: doc.id,
          documentTitle: doc.title,
          viewMode: mode === 'read' ? 'reading' : 'canvas',
        })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc?.id, mode])
  // context.activity（≥30s 节流或 active/idle 切换及里程碑时发送）。
  useEffect(() => {
    if (!companionSupported()) return
    const started = Date.now()
    let lastState: 'active' | 'idle' = 'active'
    let lastSent = 0
    const touch = () => {
      activeSinceRef.current = Date.now()
    }
    window.addEventListener('pointerdown', touch)
    window.addEventListener('keydown', touch)
    const tick = setInterval(() => {
      const idleFor = Date.now() - activeSinceRef.current
      const nowState: 'active' | 'idle' = idleFor > 120_000 ? 'idle' : 'active'
      const now = Date.now()
      if (nowState !== lastState || now - lastSent >= 30_000) {
        lastState = nowState
        lastSent = now
        pushContextActivity(companionVaultRef.current, {
          state: nowState,
          continuousActiveSec: Math.round((Date.now() - started) / 1000),
        })
      }
    }, 5_000)
    const offMilestone = plugins.on('bubble:created', () => {
      pushContextActivity(companionVaultRef.current, {
        state: 'active',
        continuousActiveSec: 0,
        milestone: 'bubble_created',
        milestoneLabel: '记录了一张新卡片',
      })
    })
    return () => {
      clearInterval(tick)
      offMilestone()
      window.removeEventListener('pointerdown', touch)
      window.removeEventListener('keydown', touch)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return companionVaultRef
}
