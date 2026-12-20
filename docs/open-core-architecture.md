# 拾序 · Folio 半开源（Open-Core）架构与 Native 单主线说明

> 本文档用于同步团队与协作者关于 **主线切换（弃用 Electron → Native 唯一本体）**、**开源/闭源边界**、**双仓同步方式** 以及 **协议调整（AGPLv3 + 双重许可）** 的统一共识。

---

## 一、主线收口：全面切换至 Native 唯一本体

1. **单一界面与运行时栈**：自本里程碑起，全面弃用 Electron 壳与 React 前端，以 `native/`（**C++20 + Qt 6.8 QML + QuickJS-NG + PDFium + `FolioOCR.exe`**）作为拾序 · Folio 唯一的桌面端本体。
2. **历史归档**：原 Electron v0.7.0 冻结并归档至 `archive/electron-v0.7` 分支（及历史 Release），后续不再并行维护两套 UI。
3. **共享纯算法保留**：根目录 `src/core/` 与 `src/editor/` 中的纯 TypeScript 算法（Markdown/索引编解码、画布布局、公式推导 AST、LaTeX 输入法、版本比较等）继续作为单一逻辑源，由 `native/tools/editor-build.ps1` 通过 `esbuild` 打包进 QuickJS-NG 沙箱执行；`extensions/folio-chrome-companion` 继续作为配套开源浏览器扩展保留。

---

## 二、开源本体与闭源商业层的边界

开源版与官方商业版共用**同一套代码与同一套 UI**，通过编译期注入区分：

| 归属 | 仓库 | 包含范围 |
| :--- | :--- | :--- |
| **开源本体（免费公开）** | `haehe/folio`（公开仓） | • 完整本地离线功能：笔记库、双模式碎片画布、PDF 阅读与摘录、公式推导、离线公式 OCR（`FolioOCR`）、Chrome 伴读网关<br>• **基础 BYOK 能力**：允许用户自填 API Key，执行基础文件/当前笔记读取与轻量问答（不免费提供官方模型额度）<br>• 标准化 C++ 能力接口（`native/core/capabilities.h`）与 QML 扩展槽位 |
| **闭源商业层（官方发行版内置）** | `haehe/folio-pro`（私有仓） | • **深度 AI 联动引擎**：画布 / 推导 / PDF / 碎片图谱的结构化深度协同工作流<br>• **云同步**：跨设备加密笔记库同步<br>• **账号与订阅鉴权**：商业授权校验、会员/计费入口与专属侧栏 UI |

> **关键原则**：开源版与商业版**绝不维护两套 UI**。所有本体界面（包括后续七巧板 UI 升级与数据模型演进）一律只在公开仓 `haehe/folio` 开发；私有仓仅存放闭源增量模块。

---

## 三、双仓同步与编译注入机制

```text
haehe/folio (公开仓 · AGPLv3 + 双重许可)
  ├── native/core/capabilities.h      ← 能力契约（formulaOcr / assistant / retrieval / writeSuggestions / account / sync）
  ├── native/core/pro_registry.h      ← 开源默认注册 + 闭源编译期注册入口
  ├── native/qml/ProSlot.qml          ← QML 扩展槽位（开源版渲染轻量占位或隐藏，商业版加载闭源面板）
  └── native/CMakeLists.txt           ← 支持 -DFOLIO_PRO_DIR=<私有模块路径> 编译期注入
            ▲
            │ Git Submodule（单向拉取，绝不把私有代码逆推回公开仓）
            │
haehe/folio-pro (私有仓 · 闭源商用)
  ├── core/                           ← submodule 指向 haehe/folio 的指定 commit/tag
  ├── pro/                            ← 实现 folio::Provider 与商业 QML 资源（qrc:/pro/...）
  └── build-pro.ps1                   ← 传入 -DFOLIO_PRO_DIR 联合编译出官方 Folio.exe
```

### 日常协作规则
1. **改本体 UI / 核心功能**：只在 `haehe/folio` 提 PR 合并到 `main`。
2. **同步商业版**：在 `haehe/folio-pro` 执行 `git submodule update --remote core` 并重新编译即可 100% 同步最新 UI，零冲突、零双倍维护。
3. **Qt LGPLv3 合规门禁**：商业版与开源版一律保持**动态链接 Qt 6.8 DLL**、不引入 GPL-only Qt 模块，继续通过 `native/tools/compliance.py` 校验 PE 导入表、许可声明与 `Qt-6.8.3-sources.zip` 随包分发要求。

---

## 四、开源协议调整（AGPLv3 + 双重许可）

* **历史版本**：`v0.7.0` 及此前提交继续适用原有的 MIT License。
* **新版本起（本主线切换之后）**：公开仓 `haehe/folio` 切换为 **GNU AGPLv3**（详见根目录 `LICENSE`），并配套 **商业双重许可**（详见 `COMMERCIAL_LICENSE.md`）与 **贡献者许可协议**（详见 `CLA.md`）：
  * 个人用户、研究者与开源社区可自由使用、学习、修改与基于 AGPLv3 分发；
  * 外部商业组织不得将开源本体改头换面为闭源竞品售卖，除非另行取得商业授权；
  * 项目版权持有人有权以闭源商业许可形式发行集成了 `folio-pro` 的官方商业版本。
* **协作者提醒**：团队核心成员间将在正式商业发行前完成书面共同版权/商业授权确认，确保对 `haehe/folio-pro` 的商业发行权利清晰无争议。
