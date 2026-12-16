import { useEffect, useMemo, useState } from 'react'
import { CalendarClock, Check, Plus, Timer, Trash2, X, Zap } from 'lucide-react'
import {
  addDeck,
  addFlashcard,
  addSchedule,
  completeSchedule,
  dueFlashcards,
  flashcardSummary,
  nextDueFlashcard,
  rateFlashcard,
  removeDeck,
  removeFlashcard,
  removeSchedule,
  snoozeSchedule,
  sortSchedules,
  truncateChars,
  updateDeck,
  updateFlashcard,
  type Flashcard,
  type FlashcardRating,
  type ScheduleItem,
  type ScheduleReminderMode,
  type Segment,
  type Workspace,
} from '../core'
import { MarkdownContent } from '../editor'
import { change } from '../services/vault'
import './companion.css'
import {
  COMPANION_DEGRADED_NOTICE,
  POMODORO_PRESETS,
  companionOnline,
  companionSupported,
  disableCompanion,
  enableCompanion,
  endPomodoro,
  pausePomodoro,
  reflectPomodoro,
  requestPomodoroEnd,
  requestPomodoroPause,
  requestPomodoroReflect,
  requestPomodoroResume,
  requestPomodoroStart,
  requestPomodoroStartBreak,
  resumePomodoro,
  revokeCompanionClient,
  respondCompanionPairing,
  setShareStudySnippets,
  startLocalBreak,
  startLocalPomodoro,
  useCompanion,
} from '../services/companion'

type Tab = 'pomodoro' | 'schedule' | 'flashcard'
interface DocRef {
  id: string
  title: string
}

function defaultStart(offsetMinutes = 60): string {
  const date = new Date(Date.now() + offsetMinutes * 60_000)
  date.setSeconds(0, 0)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}
/** 把 `<input type="datetime-local">` 的本地时间串补齐为带时区偏移的 ISO8601。 */
function toIsoLocal(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const offsetMin = -date.getTimezoneOffset()
  const sign = offsetMin >= 0 ? '+' : '-'
  const pad = (n: number) => String(Math.abs(Math.floor(n))).padStart(2, '0')
  return `${value.length === 16 ? value + ':00' : value}${sign}${pad(offsetMin / 60)}:${pad(offsetMin % 60)}`
}
function formatClock(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`
}
function formatRemaining(sec: number): string {
  const m = Math.floor(sec / 60)
  const s = Math.max(0, sec % 60)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

function PomodoroTab({ doc }: { doc: DocRef }) {
  const { pomodoro } = useCompanion()
  const [minutes, setMinutes] = useState(25)
  const [goal, setGoal] = useState('')
  const [breakMinutes, setBreakMinutes] = useState(5)
  const active = pomodoro.phase !== 'idle'
  const linked = companionOnline() && companionSupported() && (!active || pomodoro.origin === 'kaguya')
  const [requestError, setRequestError] = useState('')
  async function send(command: Promise<unknown>) {
    setRequestError('')
    try {
      const response = await command as { payload?: { ok?: boolean; error?: { message?: string } } } | null
      if (response?.payload?.ok === false) setRequestError(response.payload.error?.message || '辉夜未能执行操作，请重试。')
    } catch {
      setRequestError('未能连接辉夜，请稍后重试。')
    }
  }
  const sourceBadge =
    pomodoro.origin === 'kaguya' ? '辉夜牵头' : pomodoro.origin === 'local-fallback' ? '断线回退本地' : '本地计时'
  // 联动在线时经由 Kaguya 单一计时权威；否则纯本地计时。
  const startStudy = (replace = false) => {
    if (linked) {
      void send(requestPomodoroStart(minutes, truncateChars(goal, 100), { kind: 'document', documentId: doc.id, title: doc.title }, replace ? 'replace' : 'start_or_attach'))
    } else startLocalPomodoro(minutes, goal)
  }
  const startBreak = () => {
    if (linked) void send(requestPomodoroStartBreak(breakMinutes))
    else startLocalBreak(breakMinutes)
  }
  const togglePause = () => {
    if (linked) void send(pomodoro.paused ? requestPomodoroResume() : requestPomodoroPause())
    else if (pomodoro.paused) resumePomodoro()
    else pausePomodoro()
  }
  const finish = () => {
    if (linked) void send(requestPomodoroEnd())
    else endPomodoro()
  }
  const reflect = (outcome: 'complete' | 'almost') => {
    if (linked) void send(requestPomodoroReflect(outcome))
    else reflectPomodoro(outcome)
  }
  return (
    <div className="companion-tab">
      <div className="pomodoro-clock">
        <span className="pomodoro-phase">
          {pomodoro.phase === 'study'
            ? '专注中'
            : pomodoro.phase === 'rest'
              ? '休息中'
              : pomodoro.phase === 'choice'
                ? '本轮完成'
                : pomodoro.phase === 'select'
                  ? '准备下一轮'
                  : '待机'}
        </span>
        <span className="pomodoro-time">{formatRemaining(pomodoro.remainingSec)}</span>
        <span className={'pomodoro-badge ' + pomodoro.origin}>{sourceBadge}</span>
      </div>
      {requestError && <p role="alert">{requestError}</p>}
      {pomodoro.fallbackNotice && <p className="companion-hint">已转为本地计时（与桌宠的连接中断）</p>}
      {pomodoro.goal && <p className="companion-goal">目标：{pomodoro.goal}</p>}
      {pomodoro.origin === 'kaguya' && active && (
        <p className="companion-hint">辉夜正在进行另一场专注，已热附着镜像显示。如需替换请显式确认。</p>
      )}
      {pomodoro.awaitingOutcome ? (
        <div className="companion-actions">
          <button className="btn primary" onClick={() => reflect('complete')}>
            完成了
          </button>
          <button className="btn" onClick={() => reflect('almost')}>
            差不多
          </button>
        </div>
      ) : active ? (
        <div className="companion-actions">
          {pomodoro.phase === 'choice' || pomodoro.phase === 'select' ? (
            <button className="btn primary" onClick={() => startStudy(false)}>开始专注</button>
          ) : pomodoro.paused ? (
            <button className="btn primary" onClick={togglePause}>
              继续
            </button>
          ) : (
            <button className="btn" onClick={togglePause}>
              暂停
            </button>
          )}
          <button className="btn" onClick={startBreak}>
            休息 {breakMinutes} 分
          </button>
          <button className="btn danger" onClick={finish}>
            结束
          </button>
        </div>
      ) : (
        <>
          <div className="companion-presets">
            {POMODORO_PRESETS.map((m) => (
              <button key={m} className={minutes === m ? 'on' : ''} onClick={() => setMinutes(m)}>
                {m} 分
              </button>
            ))}
          </div>
          <label>
            本轮目标（≤100 字）
            <input value={goal} maxLength={100} placeholder="例如：推导热力学第二定律熵增" onChange={(e) => setGoal(e.target.value)} />
          </label>
          <div className="companion-actions">
            <button className="btn primary" onClick={() => startStudy(false)}>
              开始专注
            </button>
            <button className="btn" onClick={startBreak}>
              直接休息
            </button>
          </div>
          {pomodoro.origin === 'kaguya' && (
            <div className="companion-actions">
              <button className="btn danger" onClick={() => startStudy(true)}>
                确认替换当前专注
              </button>
            </div>
          )}
          <label className="companion-inline">
            休息时长
            <select value={breakMinutes} onChange={(e) => setBreakMinutes(Number(e.target.value))}>
              {[5, 10, 15].map((m) => (
                <option key={m} value={m}>
                  {m} 分钟
                </option>
              ))}
            </select>
          </label>
        </>
      )}
      {doc && <p className="companion-hint">当前文档：{doc.title}</p>}
    </div>
  )
}

function ScheduleTab({ ws, doc }: { ws: Workspace; doc: DocRef }) {
  const { feed, kaguyaState } = useCompanion()
  const [title, setTitle] = useState('')
  const [startAt, setStartAt] = useState(defaultStart())
  const [leadMinutes, setLeadMinutes] = useState(15)
  const [reminderMode, setReminderMode] = useState<ScheduleReminderMode>('normal')
  const [linkDocument, setLinkDocument] = useState(true)
  const items = useMemo(() => sortSchedules(Object.values(ws.schedules ?? {})), [ws.schedules])
  const quiet = kaguyaState?.effectiveMode === 'quiet'
  const add = () => {
    if (!title.trim()) return
    change((w) =>
      addSchedule(w, {
        title,
        startAt: toIsoLocal(startAt),
        leadMinutes,
        reminderMode,
        ...(linkDocument ? { link: { documentId: doc.id, label: doc.title } } : {}),
      }),
    )
    setTitle('')
    setStartAt(defaultStart())
  }
  return (
    <div className="companion-tab">
      <div className="companion-field">
        <input value={title} placeholder="日程标题" onChange={(e) => setTitle(e.target.value)} />
        <input type="datetime-local" value={startAt} onChange={(e) => setStartAt(e.target.value)} />
      </div>
      <div className="companion-field">
        <label className="companion-inline">
          提前提醒
          <input
            type="number"
            min={0}
            max={1440}
            value={leadMinutes}
            style={{ width: 64 }}
            onChange={(e) => setLeadMinutes(Number(e.target.value))}
          />
          分钟
        </label>
        <select value={reminderMode} onChange={(e) => setReminderMode(e.target.value as ScheduleReminderMode)}>
          <option value="normal">普通提醒</option>
          <option value="strong">强提醒</option>
        </select>
        <label className="companion-check">
          <input type="checkbox" checked={linkDocument} onChange={(e) => setLinkDocument(e.target.checked)} />
          关联当前文档
        </label>
      </div>
      <div className="companion-actions">
        <button className="btn primary" onClick={add} disabled={!title.trim()}>
          <Plus size={14} />
          新建日程
        </button>
      </div>
      <ul className="companion-list">
        {items.map((item) => (
          <ScheduleRow key={item.id} item={item} />
        ))}
        {!items.length && <li className="companion-empty">还没有日程，添加一条开始规划。</li>}
      </ul>
      {feed && (
        <details className="companion-feed">
          <summary>
            <CalendarClock size={14} /> 来自辉夜 · 今日课表与待办 {feed.lessons.length + feed.tasks.length} 项
          </summary>
          <div className="companion-feed-body">
            {feed.lessons.map((lesson) => (
              <div className="companion-feed-row" key={lesson.id}>
                <b>{lesson.title}</b>
                <span>{formatClock(lesson.startAt)} – {formatClock(lesson.endAt)}</span>
                {lesson.location && <span className="muted">{lesson.location}</span>}
              </div>
            ))}
            {feed.tasks.map((task) => (
              <div className="companion-feed-row" key={task.id}>
                <b>{task.title}</b>
                <span>
                  {task.date} {task.time ?? ''} {task.completed ? '· 已完成' : ''}
                </span>
              </div>
            ))}
            {feed.dailyTodos.map((todo) => (
              <div className="companion-feed-row" key={todo.id}>
                <b>{todo.title}</b>
                <span className="muted">今日待办 {todo.completedAt ? '· 已完成' : ''}</span>
              </div>
            ))}
            {!feed.lessons.length && !feed.tasks.length && !feed.dailyTodos.length && (
              <p className="companion-empty">辉夜今天暂无课表或待办。</p>
            )}
          </div>
        </details>
      )}
      {quiet && <p className="companion-hint">辉夜当前处于安静模式，主动提醒已降噪。</p>}
    </div>
  )
}

function ScheduleRow({ item }: { item: ScheduleItem }) {
  return (
    <li className={'companion-row' + (item.completed ? ' done' : '')}>
      <input type="checkbox" checked={item.completed} onChange={(e) => change((w) => completeSchedule(w, item.id, e.target.checked))} />
      <div className="companion-row-main">
        <span className="companion-row-title">{item.title}</span>
        <span className="companion-row-meta">
          {formatClock(item.startAt)}
          {item.reminderMode === 'strong' && <em className="strong">强</em>}
          {item.leadMinutes ? ` · 提前 ${item.leadMinutes} 分` : ''}
        </span>
      </div>
      <button className="icon-btn" title="延后 10 分钟" onClick={() => change((w) => snoozeSchedule(w, item.id, 10))}>
        <Timer size={14} />
      </button>
      <button className="icon-btn" title="删除日程" onClick={() => change((w) => removeSchedule(w, item.id))}>
        <Trash2 size={14} />
      </button>
    </li>
  )
}

function FlashcardTab({ ws, doc, initialDeckId }: { ws: Workspace; doc: DocRef; initialDeckId?: string }) {
  const decks = Object.values(ws.flashcardDecks ?? {})
  const cards = Object.values(ws.flashcards ?? {})
  const summary = useMemo(() => flashcardSummary(decks, cards), [decks, cards])
  const [deckId, setDeckId] = useState(decks[0]?.id ?? '')
  const [newDeck, setNewDeck] = useState('')
  const [front, setFront] = useState('')
  const [hint, setHint] = useState('')
  const [back, setBack] = useState('')
  const [editing, setEditing] = useState<Flashcard | null>(null)
  const [revealed, setRevealed] = useState(false)
  useEffect(() => {
    if (!decks.length) {
      if (deckId) setDeckId('')
      return
    }
    if (initialDeckId && decks.some((deck) => deck.id === initialDeckId) && initialDeckId !== deckId) {
      setDeckId(initialDeckId)
      setRevealed(false)
      return
    }
    if (!decks.some((deck) => deck.id === deckId)) {
      setDeckId(decks[0]?.id ?? '')
      setRevealed(false)
    }
  }, [deckId, decks, initialDeckId])
  const due = useMemo(() => dueFlashcards(cards, new Date(), deckId || null), [cards, deckId])
  const activeDeck = decks.find((d) => d.id === deckId) ?? decks[0]
  const current = due[0] ?? nextDueFlashcard(ws, deckId || null)
  const addCard = () => {
    if (!activeDeck || !front.trim()) return
    if (editing) change((w) => updateFlashcard(w, editing.id, { deckId: activeDeck.id, front, hint, back }))
    else change((w) => addFlashcard(w, { deckId: activeDeck.id, front, hint, back }))
    setFront('')
    setHint('')
    setBack('')
    setEditing(null)
  }
  const editCard = (card: Flashcard) => {
    setEditing(card)
    setDeckId(card.deckId)
    setFront(card.front)
    setHint(card.hint)
    setBack(card.back)
  }
  const rate = (rating: FlashcardRating) => {
    if (!current) return
    change((w) => rateFlashcard(w, current.id, rating))
    setRevealed(false)
  }
  return (
    <div className="companion-tab">
      <div className="companion-summary">
        <span>到期 <b>{summary.totalDue}</b></span>
        <span>逾期 <b>{summary.overdueCount}</b></span>
        <span>今日已复习 <b>{summary.reviewedToday}</b></span>
        <span>连续 <b>{summary.streakDays}</b> 天</span>
      </div>
      <div className="companion-field">
        <select value={activeDeck?.id ?? ''} onChange={(e) => { setDeckId(e.target.value); setRevealed(false) }}>
          {decks.map((d) => (
            <option key={d.id} value={d.id}>
              {d.title}（{summary.decks.find((x) => x.deckId === d.id)?.dueCount ?? 0} 到期）
            </option>
          ))}
          {!decks.length && <option value="">还没有卡组</option>}
        </select>
        {activeDeck && (
          <>
            <button className="icon-btn" title="重命名卡组" onClick={() => {
              const name = window.prompt('重命名卡组', activeDeck.title)
              if (name?.trim()) change((w) => updateDeck(w, activeDeck.id, name))
            }}>
              ✎
            </button>
            <button className="icon-btn" title="删除卡组" onClick={() => {
              if (window.confirm(`删除卡组「${activeDeck.title}」及其全部闪卡？`)) change((w) => removeDeck(w, activeDeck.id))
            }}>
              <Trash2 size={14} />
            </button>
          </>
        )}
      </div>
      <div className="companion-field">
        <input value={newDeck} placeholder="新卡组名称" onChange={(e) => setNewDeck(e.target.value)} />
        <button className="btn" disabled={!newDeck.trim()} onClick={() => { change((w) => addDeck(w, newDeck)); setNewDeck('') }}>
          <Plus size={14} /> 新建卡组
        </button>
      </div>
      {current && activeDeck && (
        <div className="companion-review">
          <div className="companion-card">
            <div className="companion-card-side">
              <MarkdownContent text={current.front} />
            </div>
            {revealed ? (
              <div className="companion-card-side companion-card-back">
                {current.hint && <p className="companion-card-hint">提示：{current.hint}</p>}
                <MarkdownContent text={current.back} />
              </div>
            ) : (
              <button className="btn primary" onClick={() => setRevealed(true)}>
                翻看答案
              </button>
            )}
          </div>
          {revealed && (
            <div className="companion-actions">
              {(['again', 'hard', 'good', 'easy'] as FlashcardRating[]).map((r) => (
                <button key={r} className={'btn rate-' + r} onClick={() => rate(r)}>
                  {r === 'again' ? '重来' : r === 'hard' ? '困难' : r === 'good' ? '记得' : '轻松'}
                </button>
              ))}
            </div>
          )}
          <p className="companion-hint">卡组：{activeDeck.title} · 剩余到期 {Math.max(0, due.length)} 张</p>
        </div>
      )}
      <div className="companion-card-form">
        <label>
          正面（≤300 字）
          <textarea value={front} maxLength={300} rows={2} onChange={(e) => setFront(truncateChars(e.target.value, 300))} />
          <span className="char-count">{front.length}/300</span>
        </label>
        <label>
          提示（≤300 字）
          <textarea value={hint} maxLength={300} rows={1} onChange={(e) => setHint(truncateChars(e.target.value, 300))} />
          <span className="char-count">{hint.length}/300</span>
        </label>
        <label>
          背面（≤300 字）
          <textarea value={back} maxLength={300} rows={2} onChange={(e) => setBack(truncateChars(e.target.value, 300))} />
          <span className="char-count">{back.length}/300</span>
        </label>
        {(front || hint || back) && (
          <div className="companion-card-preview">
            <MarkdownContent text={front} />
          </div>
        )}
        <div className="companion-actions">
          <button className="btn primary" disabled={!activeDeck || !front.trim()} onClick={addCard}>
            {editing ? '保存修改' : '新增闪卡'}
          </button>
          {editing && (
            <button className="btn" onClick={() => { setEditing(null); setFront(''); setHint(''); setBack('') }}>
              取消编辑
            </button>
          )}
        </div>
      </div>
      <ul className="companion-list">
        {cards
          .filter((c) => !activeDeck || c.deckId === activeDeck.id)
          .map((card) => (
            <li className="companion-row" key={card.id}>
              <div className="companion-row-main">
                <span className="companion-row-title">{card.front}</span>
                <span className="companion-row-meta">间隔 {card.intervalDays} 天 · ease {Math.round(card.ease * 100) / 100}</span>
              </div>
              <button className="icon-btn" title="编辑" onClick={() => editCard(card)}>
                ✎
              </button>
              <button className="icon-btn" title="删除闪卡" onClick={() => change((w) => removeFlashcard(w, card.id))}>
                <Trash2 size={14} />
              </button>
            </li>
          ))}
        {!cards.filter((c) => !activeDeck || c.deckId === activeDeck.id).length && (
          <li className="companion-empty">这个卡组还没有闪卡。</li>
        )}
      </ul>
      <p className="companion-hint">当前文档：{doc.title}</p>
    </div>
  )
}

export function Companion({
  ws,
  doc,
  close,
  initialTab = 'pomodoro',
  initialDeckId,
}: {
  ws: Workspace
  doc: Segment | DocRef
  close: () => void
  initialTab?: Tab
  initialDeckId?: string
}) {
  const [tab, setTab] = useState<Tab>(initialTab)
  useEffect(() => {
    setTab(initialTab)
  }, [initialTab])
  const docRef: DocRef = { id: doc.id, title: doc.title }
  const tabs: Array<{ id: Tab; label: string; icon: typeof Timer }> = [
    { id: 'pomodoro', label: '番茄钟', icon: Timer },
    { id: 'schedule', label: '日程', icon: CalendarClock },
    { id: 'flashcard', label: '闪卡', icon: Zap },
  ]
  return (
    <aside className="dock companion-dock">
      <div className="panel-heading">
        <h2>学习伴侣</h2>
        <button className="icon-btn" title="关闭" onClick={close}>
          <X size={14} />
        </button>
      </div>
      <div className="companion-tabs" role="tablist">
        {tabs.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}>
            <t.icon size={14} />
            {t.label}
          </button>
        ))}
      </div>
      <div className="dock-scroll">
        {tab === 'pomodoro' && <PomodoroTab doc={docRef} />}
        {tab === 'schedule' && <ScheduleTab ws={ws} doc={docRef} />}
        {tab === 'flashcard' && <FlashcardTab ws={ws} doc={docRef} initialDeckId={initialDeckId} />}
      </div>
    </aside>
  )
}

export function PairingBanner() {
  const { pairing } = useCompanion()
  if (!pairing) return null
  return (
    <div className="companion-pairing-banner" role="alertdialog" aria-label="桌宠关联请求">
      <span className="companion-pairing-text">
        <b>{pairing.displayName}</b> 请求关联拾序（{pairing.clientVersion || '桌宠'}）
      </span>
      <div className="companion-pairing-actions">
        <button className="btn danger" onClick={() => void respondCompanionPairing(pairing.socketId, false)}>
          拒绝
        </button>
        <button className="btn primary" onClick={() => void respondCompanionPairing(pairing.socketId, true)}>
          <Check size={14} /> 允许
        </button>
      </div>
    </div>
  )
}

export function CompanionSettingsPanel({ onOpen }: { onOpen: () => void }) {
  const { status } = useCompanion()
  const supported = companionSupported()
  const [busy, setBusy] = useState(false)
  if (!supported) {
    return (
      <div className="companion-settings">
        <p className="muted">{COMPANION_DEGRADED_NOTICE}</p>
      </div>
    )
  }
  return (
    <div className="companion-settings">
      <div className="font-size-head">
        <span className="font-size-label">联动状态</span>
        <span className="font-size-value">{status?.enabled ? (status.online ? '已开启 · 在线' : '已开启 · 等待连接') : '未开启'}</span>
      </div>
      <label className="check-label">
        <input
          type="checkbox"
          checked={Boolean(status?.enabled)}
          disabled={busy}
          onChange={async (e) => {
            setBusy(true)
            try {
              if (e.target.checked) await enableCompanion(status?.shareStudySnippets ?? true)
              else await disableCompanion()
            } finally {
              setBusy(false)
            }
          }}
        />
        开启桌宠联动（本地 127.0.0.1 网关）
      </label>
      <label className="check-label">
        <input
          type="checkbox"
          checked={status?.shareStudySnippets !== false}
          disabled={busy || !status?.enabled}
          onChange={async (e) => {
            setBusy(true)
            try {
              await setShareStudySnippets(e.target.checked)
            } finally {
              setBusy(false)
            }
          }}
        />
        共享学习片段（关闭后将停止发 context.snippet 与桌面抽查）
      </label>
      {status?.enabled && (
        <>
          <p className="muted">
            serverId：{status.serverId} · 端口 {status.port} · 协议 v{status.protocolVersion}
          </p>
          <p className="muted">离线目录：{status.companionDir}</p>
        </>
      )}
      <div className="companion-clients">
        <div className="font-size-label">已配对设备</div>
        {status?.clients.length ? (
          status.clients.map((client) => (
            <div className="companion-client-row" key={client.clientId}>
              <span>
                <b>{client.displayName}</b>
                <small>
                  {client.online ? '在线' : '离线'} · {client.clientId.slice(0, 12)}
                </small>
              </span>
              <button className="btn danger" onClick={() => void revokeCompanionClient(client.clientId)}>
                撤销授权
              </button>
            </div>
          ))
        ) : (
          <p className="muted">还没有已配对的桌宠设备。</p>
        )}
      </div>
      <button className="list-row" onClick={onOpen}>
        <Zap size={14} />
        打开学习伴侣面板
      </button>
    </div>
  )
}
