// 版本信息与版本日志（结构化数据，供偏好设置弹窗展示）。
// 与根目录 CHANGELOG.md 保持同步；package.json 的 version 字段同为当前版本号。

export const APP_VERSION = '0.2.0'

export interface ChangelogEntry {
  version: string
  title: string
  items: string[]
}

export const CHANGELOG: ChangelogEntry[] = [
  {
    version: '0.2.0',
    title: '画布多维关系与自动排布',
    items: [
      '拖卡靠近四边可建立纵深、推演或平行关系。',
      '连线区分层级横梁与推导汇流，点击即可切换类型与短注。',
      '框选多卡打包为「宣纸组框」，支持折叠与一键理序。',
      '跨画布拖卡到书写页行上，建立行级溯源。',
    ],
  },
  {
    version: '0.1.5',
    title: '删除文档、数据包互通与批量编辑',
    items: [
      '左侧文档栏悬停可删除文档。',
      '工作区导出/导入 `.folio.json`，网页版与桌面端互通。',
      '画布输入标题即自动创建碎片。',
      '全部类型笔记支持多行选中与批量操作。',
      '新版本首次打开自动提示更新。',
    ],
  },
  {
    version: '0.1.4',
    title: '字号调节与版本日志',
    items: ['偏好设置可调字体大小，内容区随字号缩放。', '新增「版本日志」弹窗。'],
  },
  {
    version: '0.1.3',
    title: '多选行项拖动分组复制与顶部栏收起',
    items: [
      '多选行项拖动自动分组并复制。',
      '选中行按 Enter 出现虚影公式，Tab 一键补全。',
      '顶部栏可收起，新增 GitHub Pages 静态预览发布。',
    ],
  },
  {
    version: '0.1.2',
    title: '交互式公式推导引擎',
    items: ['新增交互式公式推导大纲与嵌套包裹块。', '支持方向键选 term、拖拽拼装与键位设置。'],
  },
  {
    version: '0.1.1',
    title: '中国传统水墨双主题',
    items: ['重构为「水墨宣纸 / 宿墨夜砚」双主题。'],
  },
  {
    version: '0.1.0',
    title: '拾序 Folio 初始研究工作台',
    items: ['本地优先研究笔记工作台：碎片画布、连贯阅读、思维回溯与概念索引。', '支持 Markdown 导入导出、PDF 摘录与双链引用。'],
  },
]

/** 解析 `v` 前缀可选的 `主.次.补丁` 版本号；无法解析时返回 `null`。 */
function parseSemver(v: string): [number, number, number] | null {
  const m = /^\s*v?(\d+)\.(\d+)\.(\d+)/i.exec(String(v))
  if (!m) return null
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

/** 比较两个语义化版本号：a < b 返回 -1，a === b 返回 0，a > b 返回 1；任一无法解析时返回 `NaN`。 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) return NaN
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1
  }
  return 0
}

/** 返回「比上次打开更新」的版本条目（未读更新）。 */
export function unseenChangelog(lastSeenVersion: string, currentVersion = APP_VERSION): ChangelogEntry[] {
  if (!lastSeenVersion || !lastSeenVersion.trim()) return CHANGELOG[0] ? [CHANGELOG[0]] : []
  const last = compareSemver(lastSeenVersion, currentVersion)
  if (Number.isNaN(last)) return CHANGELOG[0] ? [CHANGELOG[0]] : []
  if (last >= 0) return []
  return CHANGELOG.filter((entry) => {
    const afterLast = compareSemver(entry.version, lastSeenVersion)
    const withinCurrent = compareSemver(entry.version, currentVersion)
    return afterLast > 0 && withinCurrent <= 0
  })
}
