import { useEffect, useState, type ReactNode } from 'react'
import { Icon } from '../folio/Icon'
import { IconButton } from './common'
import { PageMenu } from './Manuscript'
export function PageBar({
  back,
  toggleSidebar,
  collapsed,
  mode,
  changeMode,
  add,
  toggleNotes,
  notes,
  filter,
  menu,
  exportDoc,
  viewTitle,
  position,
  focus,
  hideFocus,
  openFilter,
}: {
  back?: ReactNode
  toggleSidebar: () => void
  collapsed: boolean
  mode: 'read' | 'history' | 'canvas'
  changeMode: (v: 'read' | 'history' | 'canvas') => void
  add: () => void
  notes: boolean
  toggleNotes: () => void
  filter: ReactNode
  menu: ReactNode
  exportDoc: () => void
  viewTitle: string
  position: ReactNode
  focus: boolean
  hideFocus: () => void
  openFilter: () => void
}) {
  const [isNarrow, setIsNarrow] = useState(() => window.matchMedia('(max-width:650px)').matches)
  useEffect(() => {
    const media = window.matchMedia('(max-width:650px)')
    const sync = () => setIsNarrow(media.matches)
    sync()
    media.addEventListener('change', sync)
    return () => media.removeEventListener('change', sync)
  }, [])
  const tabs = [
    { key: 'canvas', label: '碎片画布' },
    { key: 'read', label: '成文' },
    { key: 'history', label: '回溯' },
  ] as const
  return (
    <header className="page-bar">
      <div className="page-navigation">
        <IconButton
          label={collapsed || isNarrow ? '展开左侧栏' : '收起左侧栏'}
          className="open-library"
          onClick={toggleSidebar}
        >
          <Icon name="side" />
        </IconButton>
        {back}
        <span className="page-bar-title" title={viewTitle}>
          {viewTitle}
        </span>
        {position}
      </div>
      <nav className="page-views" aria-label="工作区视图">
        {tabs.map((tab) => (
          <button
            key={tab.key}
            type="button"
            aria-pressed={tab.key === mode}
            title={tab.key === 'read' ? '连贯文档' : tab.key === 'history' ? '思维回溯' : tab.label}
            onClick={() => changeMode(tab.key)}
          >
            {tab.label}
          </button>
        ))}
      </nav>
      <div className="page-actions">
        <button className="write-piece" onClick={add} title="新建碎片 (N)" aria-label="新建碎片">
          <Icon name="plus" />
          <span>新建碎片</span>
        </button>
        <span className="divider" />
        {filter}
        <IconButton
          className="notes-toggle"
          label={notes ? '隐藏旁注' : '显示旁注'}
          aria-pressed={notes}
          onClick={toggleNotes}
        >
          <Icon name="margin" />
        </IconButton>
        <IconButton label="导出文档" className="bar-export" onClick={exportDoc}>
          <Icon name="export" />
        </IconButton>
        <PageMenu>
          <div className="page-options-title">{viewTitle}</div>
          <button className="small-notes" onClick={toggleNotes}>
            <Icon name="margin" />
            {notes ? '隐藏旁注' : '显示旁注'}
          </button>
          <button className="small-notes" onClick={openFilter}>
            <Icon name="filter" />
            筛选碎片
          </button>
          {menu}
          <button className="small-export" onClick={exportDoc}>
            <Icon name="export" />
            导出文档
          </button>
          <button onClick={hideFocus}>
            <Icon name="fit" />
            {focus ? '退出专注阅读' : '专注阅读'}
          </button>
        </PageMenu>
      </div>
    </header>
  )
}
