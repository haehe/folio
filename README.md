# 拾序 Folio

这个分支用于 Windows 原生版 R12 的开发与评审。构建、测试和许可说明见 [native/README.md](native/README.md)。[main 分支](https://github.com/haehe/folio/tree/main) 保留原来的 Electron 版本。

拾序是一款面向 Windows x64 的本地研究笔记工作台。读论文时，先把摘录、图表和推导记成碎片，再拖动卡片拼成文章。一段定义可以在多篇笔记中引用，修改定义会同步到各处。

## 交接文档

- [原始需求](docs/原始需求.md)与[需求和交付范围](docs/需求与交付.md)
- [界面规范](docs/UI开发规范.md)
- [开发与架构](docs/开发与架构.md)
- [构建与验收](docs/构建与验收.md)

## 运行 Windows 便携版

收到完整交接包时，先完整解压，再打开顶层的 `Windows/Folio.exe`。单独分发的便携版位于 `release/Folio-Windows-x64.zip`，解压后打开 `Folio/Folio.exe`。请保留同目录的 `resources` 等配套文件。便携包自带桌面运行时，日常使用可以离线进行。

首次打开空库会载入示例。「Transformer 精读笔记」从碎片画布开始，内含配套阅读手记 PDF 和注意力结构图。普通文档默认以「连贯文档」打开，手动切换过的文档会记住视图。

## 从摘录到成文

1. 在左侧「我的文档」旁点 `＋` 创建论文专属文档。点「阅读 PDF」选择本地原文。选中文字，或启用「框选截图」圈出图表，然后点击摘录按钮或将它拖到画布，自拟标题后保存。之后可在碎片详情中跳回来源页。
2. 按 `N` 新建碎片，也可以双击画布空白处指定位置。编辑时用 `Enter` 新建大纲块，`Tab` 和 `Shift+Tab` 调整层级。支持粘贴图片、`$…$` 行内公式和 `$$…$$` 独立公式。在数学环境里输入 `frac` 并按 `Tab` 展开分式，再按 `Tab` 跳到分母。
3. 在「碎片画布」中，将卡片拖到目标卡片的上半部或下半部，看见磁吸提示后松手。它们会组成可一起拖动的块，拼接顺序直接反映在「连贯文档」和导出结果中。详情中可拆离组合，已有双链会保留。「思维回溯」展示原始位置以及拼接、拆离记录。点时间线中的操作可以查看当时的碎片顺序。
4. 按 `Ctrl+K` 搜索全文、`#标签` 或 `[[概念]]`。把结果拖入当前文档，或点 `＋` 引用。引用默认折叠，可展开复习并另写当前推导的说明。在详情里可选取源笔记的一行作为卡片标题。该行改写后，标题会随之更新。若该行被删除且无法定位，卡片会显示源碎片标题。概念页面汇集相关碎片，并标出各自的来源文档。
5. 右上角「导出」会生成一篇普通 Markdown，展开引用并保留公式、场景说明和出处。桌面版会把文中引用的本地图片与 PDF 一起复制到导出文件旁的 `assets` 目录。

## 笔记库、备份与外部编辑

桌面默认库位于系统的「文档」目录下的 `拾序笔记库`。在左下角「本地笔记库」可查看实际路径、打开文件夹或切换库。桌面会把最近使用的库路径记在 Electron 用户数据目录的 `workspace.json` 中。

| 库内位置 | 保存内容 |
| --- | --- |
| `documents/*.md` | 每篇文档一个文件，每个原始碎片对应一个带稳定锚点的二级标题与正文块。文件中的块顺序就是成文顺序。 |
| `concepts/*.md` | 独立概念页面、概念自己的定义和解释。 |
| `assets/` | 原始 PDF、截图和插入的图片。导入资源按内容散列归档，Markdown 使用相对路径。 |
| `.chenxi/index.json` | 空间坐标、磁吸分组、双链、历史、引用切片、关联 PDF 和摘录定位。 |

跨文档引用在目标文档里保存 `((块标识))` 和当前语境的补充说明。通过引用编辑源片段时，拾序会写回原始 `.md`，同时显示受影响的引用数量。用外部编辑器时可直接更改正文，请保留 `<!-- chenxi:… -->` 块锚点。已有普通 Markdown 可复制到 `documents/`，二级标题会拆成碎片，只有正文的文件会载入为一个碎片。整库迁移或备份时，关闭程序并复制整个库目录，包含隐藏的 `.chenxi`。

应用监视库内文件。遇到外部修改与尚待保存的编辑同时发生，界面会提示保存异常。先把需要保留的工作台文档导出到另一目录，再点「重新读取」，对照导出副本合并修改。意外退出后，程序下次打开库时会恢复未完成的保存事务。如果恢复期间也检测到外部改动，错误提示会给出 `.chenxi/.conflict-….json` 的位置，可对照其中的 `previous` 和 `after` 找回写入前后的内容。

## 从源码运行和打包

使用 Node.js **22.12 或更高版本**及 npm。在项目根目录执行下列命令。`npm ci` 按锁文件安装依赖，`npx install-electron` 使用已安装的 Electron 45.5.0 包下载或确认本机桌面运行时。

```sh
npm ci
npx install-electron
npm start
```

```sh
npm test
npm run package:win
npm run package:mac
```

`npm start` 会先执行 TypeScript 检查与前端构建，再启动桌面程序。测试覆盖 Markdown 往返、外部编辑、引用回写、磁吸成文、大纲与数学补全、事务恢复、附件导出等流程。

`package:win` 构建前端，下载或复用 Windows x64 的 Electron 运行时，校验 SHA-256 后输出 `release/Folio-Windows-x64.zip`。首次获取依赖与运行时需要网络。打包机需有 `curl`，Windows 使用 `tar.exe`，macOS 或 Linux 使用 `unzip` 和 `zip`。仅调试界面时可运行 `npm run dev`。浏览器预览使用该浏览器的本地存储，桌面端使用磁盘上的 Markdown 笔记库。

`package:mac` 仅供 Apple Silicon Mac 本地联调使用。它要求在 `darwin arm64` 环境下先完成 `npm run build`，随后使用 `electron-builder` 输出未 notarize 的本地测试包 `release/mac-arm64-*/Folio-<版本>-mac-arm64-local.dmg`，并沿用 `拾序-本地测试` 通道的独立用户数据目录，不会覆盖正式安装版设置。

## 制作完整交接包

在项目根目录先运行 `npm run package:win` 构建当前源码对应的 Windows 程序，再用 Python 3.8 或以上版本运行交接脚本。Windows 可执行 `py -3 scripts/package-handoff.py`，macOS 或 Linux 可执行 `python3 scripts/package-handoff.py`。

成品为 `release/Folio-<版本>-Complete.zip`。接收方一次解压即可获得可运行的 `Windows/`、可独立构建的 `project/` 和逐文件校验清单 `SHA256SUMS.txt`。构建依赖的确切版本由 `project/package-lock.json` 锁定。

## 扩展接口与当前范围

`src/core/plugins.ts` 定义了事件、命令、工具栏、右键菜单、侧栏、主题、块渲染器、摘录器、公式片段和布局权重接口。可信扩展随应用源码注册。例如，把下面的代码加入 `src/main.tsx`，放在 `startVault()` 调用之前，再构建应用。在公式中输入 `norm` 并按 `Tab`，会得到可替换参数的范数模板。

```ts
import { plugins } from './core'

plugins.use({
  id: 'math.norm',
  activate(api) {
    return api.registerSnippet({
      trigger: 'norm',
      expansion: '\\lVert ${1:x} \\rVert$0',
    })
  },
})
```

此版的交付范围是 Windows 本地桌面工作流。内置 AI 推理、云同步、插件市场与第三方插件动态安装属于后续阶段。复用现有 Obsidian 或 Logseq 资料时，可先将所需 Markdown 文档复制到独立的拾序笔记库。
