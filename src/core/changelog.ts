// 版本信息与版本日志（结构化数据，供偏好设置弹窗展示）。
// 与根目录 CHANGELOG.md 保持同步；package.json 的 version 字段同为当前版本号。

export const APP_VERSION = '0.8.0'

export interface ChangelogEntry {
  version: string
  title: string
  items: string[]
}

export const CHANGELOG: ChangelogEntry[] = [
  {
    version: '0.8.0',
    title: '原生 C++20 架构、三层存储、离线语义检索、BYOK AI 与安装器自动更新',
    items: [
      '全面切换至 Native 单主线本体（C++20 + Qt 6.8.3 QML + QuickJS-NG + PDFium + SQLite WAL/FTS5），彻底弃用 Electron 壳。',
      '三层分离存储：纯文本 Markdown 与分片元数据、可重建 FTS5 索引（cache.db）及独立 AI 资产与提案库（ai.db），支持后台增量原子保存与文档级撤销。',
      '内置离线 ONNX 语义检索（RAG）、语义软聚合关系图、图片展开与独立图注标注窗口。',
      '完整 BYOK AI 工作流（10+ 兼容厂商与本地 Ollama）：SSE 流式 PDF 金色角标引用、Grill-Me 向导、性格预设与确认式提案。',
      '新增 Windows 标准安装包（Inno Setup）与便携免安装版双形态分发，内置在线检查、SHA-256 校验与一键重启升级。',
    ],
  },
  {
    version: '0.7.0',
    title: '碎片画布散点/知识双模、全局概念检索与纯指针悬停预览',
    items: [
      '碎片画布新增「散点整理 / 知识梳理」双子模式：散点自由摆位与分类区分堆、隐藏连线与端口；知识梳理专注上下推导，配左侧可折叠待选框（一键全部收回 / 全部放上画布，支持拖拽上图）。',
      '取消拖动贴卡与平行关系，改回悬停四方拖线端口（上=双卡合并、下=建立推导、左右=纵深关联），保留拖到书写页行的行级溯源；分类区升级为宣纸水彩极简视觉与 60fps 跟手整框拖动。',
      '编辑器 `[[` 新增左侧全局概念检索浮层（实时过滤、上下键切换、Enter 插入、渐进展开义项上下文、一键新建概念/义项）；`[[概念]]` 词条新增纯指针悬停预览窗（视口级 portal、严格不留存）。',
    ],
  },
  {
    version: '0.6.0',
    title: '纸白黑蓝 UI 美化、全页成文旁注与 Chrome 伴读采摘台',
    items: [
      '新增「纸白 / 黑蓝」两套阅读主题与全新品牌图标，加入深色防白屏启动与全页成文排版（右侧旁注关联卡片、专注阅读、可调缩放与页面顶栏）。',
      '升级无限画布指针中心平滑缩放，并保持磁吸偏好持久化；优化 PDF 远页跳转校准与滚动保护。',
      '修复 `.folio.json` 资产重映射与闪卡/日程/历史合并冲突、公式图文转正校验以及剪贴板后台 OCR 竞态覆盖问题，并新增 Apple 芯片 macOS 本地打包脚本 `package:mac`。',
      'Chrome Companion 升级为 Capture Studio：侧边栏可切换目标文档与连续摘录，并支持公式自动适应+OCR、图表原彩高清两种框选路径。',
      'Chrome Companion 网页端新增可拖拽悬浮墨球：默认停靠左下角，点击即可展开公式/图表框选、目标文档与连续摘录控制，不再依赖 Chrome 侧边栏常驻。',
      '本地 127.0.0.1 AI 网关新增图片 clip、工作区状态同步与网页来源回写；Chrome 伴读普通模式改为先复制到系统剪贴板，连续摘录模式则继续磁吸到草稿柱。',
      '新增 web 来源类型，仅存于 `.chenxi/index.json`；卡片可安全回跳到网页或本地 file 来源，Folio 内建 PDF 阅读器与 DeepSeek / ChatGPT 内嵌侧栏保持不变。',
      'PDF 顶部 Gemini 紧凑条压缩为单行控制，完整配对与 Token 操作继续保留在设置页。',
    ],
  },
  {
    version: '0.5.4',
    title: '自动更新链路验证版本',
    items: ['用于验证安装版从 v0.5.3 在线检测、增量下载与一键重启无损升级到 v0.5.4 的完整闭环。'],
  },
  {
    version: '0.5.3',
    title: '修复安装版内测更新检查失败与镜像源生效',
    items: [
      '修复安装版未将「接收内测版本（Prerelease）」同步至 electron-updater，导致检查更新报 `No published versions on GitHub` 的问题。',
      '修复加速镜像前缀（HTTPS）在安装版在线更新中未生效的问题。',
    ],
  },
  {
    version: '0.5.2',
    title: '本地测试版与安装更新版双环境隔离',
    items: [
      '本地测试版与正式安装版双环境隔离：测试版使用独立配置目录与进程锁，支持与安装版同时双开对比、互不串配置。',
      '本地测试版窗口标题、左侧栏底部与「版本与更新」设置页新增 [本地测试] 通道标识，并禁止静默覆写本地测试目录。',
    ],
  },
  {
    version: '0.5.1',
    title: 'Windows 安装包、桌面自动更新与自动发版流水线',
    items: [
      '新增 Windows 标准安装包（NSIS），支持桌面快捷方式、自定义路径与一键无损升级。',
      '新增桌面端自动更新与差分增量下载，支持在「偏好设置 → 版本与更新」自选自动/手动更新策略、查看更新日志、实时下载进度与重启安装。',
      '保留免安装便携版并支持新版本检测提醒；Web 预览版平滑降级为安装包下载入口。',
      '新增 GitHub Actions Windows 自动发版流水线，推送版本 tag 后自动构建并发布安装产物。',
    ],
  },
  {
    version: '0.5.0',
    title: '学习伴侣（番茄钟/日程/闪卡）与桌宠联动',
    items: [
      '新增轻量独立可用的「番茄钟」「日程表」「复习闪卡」三大模块，桌面端与网页版均 100% 本地可用，支持 .folio.json 导入导出。',
      '可选「桌宠联动」插件与本地协议网关：仅监听 127.0.0.1 随机端口，UTF-8 NDJSON 分帧（单帧 ≤256 KiB），发现文件 bridge.json 原子写入且不含 token。',
      '番茄钟支持本地计时与 Kaguya 单一计时权威牵头，断线自动回退本地计时并在重连后重新对齐。',
      '日程支持新建 / 提醒 / 完成 / 延后，并与 Kaguya 双向投影及离线快照 offline-snapshot.json（≤4 MiB）。',
      '复习闪卡实现轻量 SM-2 间隔重复与 300 字文本上限，支持桌面抽查评分回写。',
      'schedules 与 flashcards 仅随 .chenxi/index.json 序列化，绝不污染用户 Markdown 源文件。',
    ],
  },
  {
    version: '0.4.2',
    title: '剪贴板摘录、PDF 回溯与数据包资产修复',
    items: [
      '默认开启「通过 KaTeX 校验后自动转正公式」，并统一覆盖连续摘录、普通摘录、独立 PDF 窗口与屏幕截取。',
      '普通摘录模式下，PDF 划词与框选图片改为松手即复制到系统剪贴板；桌面端公式图同时后台 OCR，并在粘贴保存后自动绑定来源与原地升级。',
      'PDF 回溯定位改为等待真实渲染后按高亮框精确居中滚动，用户手动滚动超过阈值会自动清除旧高亮。',
      '修复 `.folio.json` 导出遗漏图片 / 小体积 PDF 资源的问题，导入时会自动写回本地资源库并重映射历史资源路径。',
    ],
  },
  {
    version: '0.4.1',
    title: 'PDF 阅读体验与屏幕截取增强',
    items: [
      'PDF 阅读入口移入左侧栏，支持独立 PDF 窗口与一键合并回主软件，Web 预览降级为页内悬浮面板。',
      'PDF 内部缩放扩至 50%~400%，支持 Ctrl+滚轮平滑缩放、拖动视图/空格/中键平移、分页与连续浏览切换。',
      '左侧栏可收起/展开（Ctrl+\\ 快捷键并持久化），偏好设置升级为「大类 + 细调」双栏结构。',
      '新增屏幕任意位置截取（Alt+Shift+S）：桌面端全屏冻结框选、自动适应公式/图表裁剪并触发离线 OCR；Web 预览降级为屏幕选区截图。',
      '框选判定微缩抗蹭字：默认内缩 4%（上限 10px），显著减少手抖时吸进上下邻行杂字。',
    ],
  },
  {
    version: '0.4.0',
    title: 'PDF 公式自动适应裁剪、连续磁吸摘录与离线识别引擎',
    items: [
      'PDF 公式摘录自动适应裁剪：像素投影剔除蹭字杂带、补全被切断的积分号与左右边字符，图表原样裁剪。',
      '连续磁吸摘录：一键连续框选公式/图表，松手即磁吸到草稿柱并后台识别，按住 Shift 临时切换图表原样裁剪。',
      '图码一体公式卡片：OCR 识别后一键转正为 LaTeX，可随时切回原图、编辑 LaTeX 与回溯 PDF 来源。',
      '本地离线公式识别引擎：onnxruntime-node + Pix2Text MFR 1.5 ONNX 独立进程推理，DirectML GPU 优先、CPU 自动回落，崩溃不拖垮主窗口。',
      '模型按需管理：偏好设置内一键下载模型（国内镜像 hf-mirror / Hugging Face 官方）或选择本地目录，进度实时展示，就绪后无需重启。',
    ],
  },
  {
    version: '0.3.0',
    title: '自由推导器（实验性）与离线代数引擎',
    items: [
      '任意大纲支持 Enter + Tab 自由推导块、单边自动续推、退出保留边框与双击重新进入。',
      '\\ 输入法式 LaTeX 候选（覆盖 100+ 工科符号，精确匹配置顶）与 \\frac{}{} 智能槽位跳转。',
      '芯片全面升级为无闪烁 Pointer 拖拽，支持 ( 加括号、单步分配律展开、MathJSON 约分（可选公因式）与 Enter 自动等价校验。',
      '分式与角标支持分数线/主体整选、分子分母与上下标独立编辑及双向拖入/移出（同行入/出分母自动取倒数）。',
      '⚠️ 已知说明：自由推导块仍处于实验性阶段，当前仍有较多边界交互与复杂代数问题，将在后续版本持续修复打磨。',
    ],
  },
  {
    version: '0.2.1',
    title: '画布磁吸与自动排布修正',
    items: [
      '修复上下磁吸高亮错位，四边亮边方向与松手方向一致。',
      '放大自动排布基础间距，无平行关系的并列兄弟也跟随间距偏好缩放。',
      '近距左右平行磁吸松手后弹出确认按钮，确认后才建立平行关系。',
      '确认与连线操作弹层放大至视口面积 1/25 以上，改为视口级浮层、不随画布缩放。',
      '上下磁吸拼接块统一从整块底部出线，块内连线暂隐、脱离后自动恢复。',
      '悬停拼接块下方卡片浮现「脱离磁吸」入口，一键拆离并保留双链。',
      '连贯文档按画布碎片逻辑排版：主逻辑簇优先、拼接块连续、组框眉标与补充碎片区。',
      '双链按纵深 / 推演 / 平行三种关系分区展示，只显示对方碎片名。',
      '行关联来源行以缩进子项呈现，连贯阅读与书写页均可跳转来源。',
      '修复正交绕行连线转角毛刺，圆角不再反向折返。',
      '行引用悬停浮现「上下文小窗」，可调上下文行数并高亮目标来源行。',
      '图像资料卡片在小地图 / 语义缩放下「图片占大、标题占小」，一眼可辨。',
      '收缩推导后折叠行展示「首行 = 结论」，主干阅读更紧凑。',
    ],
  },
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
