# 拾序 · Folio

拾序是一款面向 Windows x64 的本地优先研究笔记工作台，采用 **C++20 + Qt 6.8 QML + QuickJS-NG + PDFium** 原生构建。读论文时，先把摘录、图表与公式推导记成碎片，再通过双模式碎片画布整理、引用并导出为连贯文章。

> **架构变更说明**：自本里程碑起，项目已全面弃用 Electron 壳与 React 前端，以 `native/` Windows 原生版作为唯一桌面端本体；旧版 Electron v0.7.0 存档于 `archive/electron-v0.7` 分支。详见 [半开源架构与 Native 单主线说明](docs/open-core-architecture.md)。

---

## 快速导航

* **半开源架构与协作者同步说明**：[docs/open-core-architecture.md](docs/open-core-architecture.md)
* **Windows 原生版构建、使用与合规验收**：[native/README.md](native/README.md)
* **商业双重许可与贡献协议**：[LICENSE](LICENSE)（AGPL-3.0）、[COMMERCIAL_LICENSE.md](COMMERCIAL_LICENSE.md)、[CLA.md](CLA.md)
* **历史需求与界面规范**：[原始需求](docs/原始需求.md)、[UI 开发规范](docs/UI开发规范.md)

---

## 目录结构（Native 唯一主线）

| 目录 | 说明 |
| :--- | :--- |
| `native/` | 桌面端原生主程序（C++20 / Qt 6.8 QML / PDFium / `FolioOCR.exe` / 本地网关 / 合规与验收套件） |
| `native/core/capabilities.h` | 开源与闭源商业模块共享的抽象能力契约与注册表 |
| `src/core/` & `src/editor/` | 纯 TypeScript 核心规则与算法（Markdown 编解码、画布布局、公式推导 AST、LaTeX 输入法、版本比较），编译时由 `esbuild` 打包进 QuickJS-NG 沙箱 |
| `extensions/folio-chrome-companion/` | 开源配套 Chrome 伴读扩展 |
| `docs/` | 架构说明、设计规范与协议文档 |

---

## 开源与闭源商业版说明

* **开源本体（本仓库 `haehe/folio`）**：完整本地离线研究工作流（笔记库、碎片画布、PDF 阅读、公式推导、离线 OCR、Chrome 伴读）+ 基础 BYOK 接入（用户自带 API Key 进行基础文件读取与问答）。
* **闭源商业版（`folio-pro` 私有仓库，随官方发行版合编）**：深度 AI 联动引擎、云同步、账号与订阅服务。构建时通过 CMake 参数 `-DFOLIO_PRO_DIR=<路径>` 注入，与开源本体共享同一套 UI。
* **开源协议**：自本主线切换起采用 **GNU AGPLv3 + 商业双重许可**（`v0.7.0` 及更早历史版本沿用原 MIT License）。Qt 6.8 运行时严格保持 LGPLv3 动态链接与源码随包分发。
