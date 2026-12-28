# 02 · 双链网络与语义关系图

切换到「关系图」视图，观察以下 4 张卡片如何通过双链与语义聚合成清晰网络。

<!-- chenxi:block s-tour-links p-tour-links -->
## 双链网络

在任意编辑器输入 `[[` 或按住 Ctrl 划选文字，即可快速建立双链并跳转到目标碎片：

- 底层检索依托 [[三层分离存储]]，万级碎片也能毫秒级联想
- 在 [[语义软聚合关系图]] 中，你可以拖动节点并切换深度 1–5 聚焦浏览
- 若启用可选 AI，关联建议会以 [[AI 确认式提案]] 的方式交由你核对

<!-- chenxi:block s-tour-layers p-tour-layers -->
## 三层分离存储

- Layer 1：纯文本 Markdown 与精简 JSON 元数据（Git / 网盘同步友好）
- Layer 2：SQLite WAL + FTS5 全文索引（cache.db，删掉可瞬间重建）
- Layer 3：独立 AI 资产与提案库（ai.db，绝不随缓存重建丢失）

<!-- chenxi:block s-tour-graph-node p-tour-graph-node -->
## 语义软聚合关系图

- 双链硬连接优先，同时支持离线向量相似度软聚合
- 深度 1 仅看直接相邻；深度 2–5 逐层展开并自动镜头缩放居中
- 悬浮深度图标可拖动滑块，支持鱼眼透镜与惯性阻尼手势

<!-- chenxi:block s-tour-ai-prop p-tour-ai-prop -->
## AI 确认式提案

- 任何对文档、Sheet 模板或个性化参数的修改，均以卡片形式等待你点击「采纳」
- 后台运行期间若你同时改了正文，旧提案会自动标记 stale，绝不覆盖人类内容
- 批量应用支持单步 Ctrl+Z 完整撤销
