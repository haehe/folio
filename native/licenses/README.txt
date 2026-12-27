嵌念 · Tessera / 拾序 · Folio v0.8.0 第三方声明与许可说明
Windows x64（标准安装版 / 便携免安装版）。各组件的版权和许可分别有效。

一、本体开源许可（方案 A · 半开源）
本软件本体代码采用 GNU AGPLv3 与商业双重许可（详见根目录 LICENSE 与 COMMERCIAL_LICENSE.md），包含完整本地离线核心与全部 BYOK（用户自填 API Key）AI 工作流。历史 v0.7.0 及以前版本的声明见 Folio-MIT.txt。示例 PDF 使用 Noto Sans SC 字体子集。

二、Qt 6.8.3（GNU LGPLv3）
本程序动态链接未修改的 Qt 6.8.3 共享库，依 GNU LGPL 第 3 版授权。你可以更换接口兼容的 Qt 库，也可以为调试库的修改进行逆向工程。对应源码获取、构建与替换说明见 Qt/SOURCE.txt；许可全文、Qt 第三方说明及 GPL 第 3 版原文位于 Qt 目录。其他条款不得限制适用的第三方权利。

三、其他第三方组件
公式排版与计算由 KaTeX 和 MathJax 处理（KaTeX 字体适用 SIL OFL 1.1；MathJax 适用 Apache 2.0）。内置脚本引擎 QuickJS-NG、HTTP 库 cpp-httplib、SQLite 3（Public Domain）与 PDFium 声明见本目录及 pdfium 子目录。MinGW 运行库例外条款见 mingw/gcc/COPYING.RUNTIME。

若发行包内置离线向量模型或公式识别组件（embed/ 或 ocr/），另适用 ONNX Runtime、DirectML 与对应模型的开源/专有软件许可（详见对应许可文本）。
