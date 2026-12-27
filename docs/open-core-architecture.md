# 拾序 · Folio 半开源（Open-Core）架构与 Native 单主线说明

> 本文档用于同步团队与协作者关于 **主线切换（弃用 Electron → Native 唯一本体）**、**开源/闭源边界**、**双仓同步方式** 以及 **协议调整（AGPLv3 + 双重许可）** 的统一共识。

---

## 一、主线收口：全面切换至 Native 唯一本体

1. **单一界面与运行时栈**：自本里程碑起，全面弃用 Electron 壳与 React 前端，以 `native/`（**C++20 + Qt 6.8 QML + QuickJS-NG + PDFium + `FolioOCR.exe`**）作为拾序 · Folio 唯一的桌面端本体。
2. **历史归档**：原 Electron v0.7.0 冻结并归档至 `archive/electron-v0.7` 分支（及历史 Release），后续不再并行维护两套 UI。
3. **共享纯算法保留**：根目录 `src/core/` 与 `src/editor/` 中的纯 TypeScript 算法（Markdown/索引编解码、画布布局、公式推导 AST、LaTeX 输入法、版本比较等）继续作为单一逻辑源，由 `native/tools/editor-build.ps1` 通过 `esbuild` 打包进 QuickJS-NG 沙箱执行；`extensions/folio-chrome-companion` 继续作为配套开源浏览器扩展保留。

---

## 二、开源本体与闭源商业层的边界（方案 A）

开源版与官方商业版共用**同一套代码与同一套 UI**，通过编译期注入区分：

| 归属 | 仓库 | 包含范围 |
| :--- | :--- | :--- |
| **开源本体（免费公开）** | `haehe/folio`（公开仓） | • **完整本地离线核心**：三层分离存储（纯文本 Markdown + SQLite WAL/FTS5 索引 + 本地 AI 资产库）、双模式/长条/语义关系图画布、PDF 阅读与图注标注、公式推导与离线 OCR（`FolioOCR`）、Chrome 伴读网关、本地离线 ONNX 语义检索<br>• **全部 BYOK（用户自填 Key）AI 工作流**：10+ OpenAI 兼容厂商与本地 Ollama 入口、AI 侧栏、SSE 流式 PDF 角标引用、Grill-Me 模板/个性向导、经用户确认的变更提案与单步撤销（不免费提供官方托管额度）<br>• 标准化 C++ 能力接口（`native/core/capabilities.h`）与 QML 扩展槽位 |
| **闭源商业层（官方发行版内置）** | `haehe/Tessera`（私有全量仓 `pro/` 模块） | • **云同步**：跨设备加密笔记库同步<br>• **官方托管额度与计费**：托管模型网关、额度包与账号订阅<br>• **账号与团队协作**：商业授权校验、会员/计费入口与团队共享空间 |

> **关键原则**：开源版与商业版**绝不维护两套 UI**。所有本体界面、本地核心与 BYOK AI 能力一律在公开仓 `haehe/folio` 开发；闭源商业扩展仅存放于私有仓的 `pro/` 模块中。

---

## 三、双仓同步、编译注入与分发机制

```text
haehe/folio (公开仓 · AGPLv3 + 双重许可)
  ├── native/core/capabilities.h      ← 能力契约（formulaOcr / assistant / retrieval / writeSuggestions / account / sync）
  ├── native/core/pro_registry.h      ← 开源默认注册 + 闭源编译期注册入口
  ├── native/qml/ProSlot.qml          ← QML 扩展槽位（开源版渲染轻量占位或隐藏，商业版加载闭源面板）
  ├── native/packaging/               ← Windows 安装包（Inno Setup）与合规打包脚本
  └── native/CMakeLists.txt           ← 支持 -DFOLIO_PRO_DIR=<私有模块路径> 编译期注入
            ▲
            │ 单向同步（main → tessera 合并，绝不将 pro/ 逆推回公开仓）
            │
haehe/Tessera (私有全量仓 · 含闭源商用模块)
  ├── (同步 haehe/folio 全部 main 提交)
  ├── pro/                            ← 实现 folio::Provider 与商业 QML 资源（qrc:/pro/...）
  └── build-pro.ps1                   ← 传入 -DFOLIO_PRO_DIR 联合编译出官方商业版 Tessera.exe
```

### 日常协作与发行规则
1. **改本体 UI / 核心 / BYOK AI 功能**：在 `main` 分支开发并同步至公开仓 `haehe/folio`。
2. **同步商业全量仓**：将 `main` 单向合并至 `tessera` 分支（保留 `pro/` 与 `build-pro.ps1`）并推送至私有仓 `haehe/Tessera`；**严禁**将 `tessera` 反向合并回 `main` 或推向 `origin`。
3. **双发行形态与自动更新**：官方 Release 同时提供 **Windows 标准安装版**（`Tessera-Setup-<version>-win-x64.exe`，通过 `installed.marker` 自动将配置与默认库隔离至用户目录，支持静默覆写升级）与 **便携免安装版**（`Tessera-<version>-win-x64.zip`，配置与库就地保存在 `profile/` 与 `Sample/`，原地升级时严格保留用户数据）；两者均内置客户端在线检查、SHA-256 校验与一键重启安装更新。
4. **Qt LGPLv3 合规门禁**：商业版与开源版一律保持**动态链接 Qt 6.8.3 DLL**、不引入 GPL-only Qt 模块；发行包随附根目录 `LICENSE`、`COMMERCIAL_LICENSE.md`、`licenses/README.txt`、`licenses/Qt/LGPL-3.0-only.txt` 与 `licenses/Qt/SOURCE.txt`（对应 Qt 源码获取与替换说明），并通过打包脚本与 PE 导入表校验。

---

## 四、开源协议调整（AGPLv3 + 双重许可）

* **历史版本**：`v0.7.0` 及此前提交继续适用原有的 MIT License。
* **新版本起（本主线切换之后）**：公开仓 `haehe/folio` 切换为 **GNU AGPLv3**（详见根目录 `LICENSE`），并配套 **商业双重许可**（详见 `COMMERCIAL_LICENSE.md`）与 **贡献者许可协议**（详见 `CLA.md`）：
  * 个人用户、研究者与开源社区可自由使用、学习、修改与基于 AGPLv3 分发；
  * 外部商业组织不得将开源本体改头换面为闭源竞品售卖，除非另行取得商业授权；
  * 项目版权持有人有权以闭源商业许可形式发行集成了 `folio-pro` 的官方商业版本。
* **协作者提醒**：团队核心成员间将在正式商业发行前完成书面共同版权/商业授权确认，确保对 `haehe/folio-pro` 的商业发行权利清晰无争议。
