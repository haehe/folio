// 版本信息与版本日志（结构化数据，供偏好设置弹窗展示）。
// 与根目录 CHANGELOG.md 保持同步；package.json 的 version 字段同为当前版本号。

export const APP_VERSION = '1.0.0'

export interface ChangelogEntry {
  version: string
  title: string
  items: string[]
}

export const CHANGELOG: ChangelogEntry[] = [
  {
    version: '1.0.0',
    title: '正式版里程碑：交互式教程库、智能意见箱与原生架构成熟',
    items: [
      '内置可交互使用教程（取代旧论文示例）：8 步非阻塞引导带你实操工作台、长条重排、Sheet 分槽与公式/代码、图片定点图注、PDF 伴读、双链语义关系图、闪卡与 BYOK AI；可随时退出与在设置重看，结尾引导新建专属笔记库。',
      '右上角新增醒目「意见箱」：打开瞬间自动截取当前画面与非隐私界面状态（绝不采集正文与 Key），支持飞书 / 钉钉 / Discord / Formspree 直发上报与 GitHub Issue（截屏自动入剪贴板）备用回退。',
      '精简归档 v0.1 – v0.8 早期说明，自 v1.0.0 起逐版详尽记录后续更新。',
    ],
  },
  {
    version: '0.1–0.8',
    title: '历史演进摘要',
    items: [
      'v0.8：切换至 C++20 + Qt 6.8.3 原生单主线，落地三层分离存储（Markdown + SQLite FTS5 + 独立 AI 资产库）、离线 ONNX 语义关系图、BYOK AI 与 SSE PDF 角标、Inno Setup 安装器与自动更新。',
      'v0.6–v0.7：双模画布、[[ 全局概念检索、纸白/黑蓝双主题、全页成文与 Chrome 伴读扩展。',
      'v0.1–v0.5：纯文本锚点存储、自由推导器、PDF 连续摘录与离线公式 OCR、学习伴侣（番茄钟/日程/闪卡）。',
    ],
  },
]
