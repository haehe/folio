# 01 · 欢迎与核心功能演练

这份内置教程库带你亲手体验嵌念 · Tessera 的全部核心能力。你可以随时退出或重看，最后一键创建属于自己的笔记库。

<!-- chenxi:block s-tour-welcome p-tour-welcome -->
## 欢迎来到 嵌念 · Tessera

这是你的第一张碎片卡片。试着双击编辑文字、按 Tab 缩进，或点击下方蓝色双链跳转：

- 体验 [[双链网络]] 与语义关系图（深度 1–5 聚焦 + 鱼眼透镜）
- 查看 [[牛顿第二定律]] 的 Sheet 分槽、LaTeX 公式与代码高亮
- 左侧主菜单栏与长条重排默认自动滑出/收回，鼠标移至左边缘即可唤出
- 本软件 100% 本地离线可用，无需填写任何 API Key

<!-- chenxi:block s-tour-sheets p-tour-sheets -->
## 牛顿第二定律 (F=ma)

- 定义
  - 物体的加速度与所受合外力成正比，与质量成反比
  - 方向与合外力方向一致
- 公式推导
  - 标量形式：$F = ma$
  - 矢量形式：$$\vec{a} = \frac{\sum \vec{F}}{m}$$
  - 动量角度：$F = \frac{dp}{dt}$
- 代码示例
  - 用 Python 计算加速度（悬停代码块左上角可一键复制）：
  - """
  - # 计算物体加速度 a = F / m
  - def accel(force: float, mass: float) -> float:
  -     return force / mass
  - """

<!-- chenxi:block s-tour-image p-tour-image -->
## 三层存储架构图注示例

![Tessera 三层架构](assets/tessera-architecture.svg)

- 右键上方图片 → 选择「图注模式」，即可打开独立标注窗口
- 图片上已预设 2 个闪烁笔记点：悬停可预览说明，双击任意位置可新增笔记点

<!-- chenxi:block s-tour-pdf p-tour-pdf -->
## PDF 伴读与原文回溯示例

Active knowledge connects notes, PDFs, formulas, and visual anchors.

- 点击卡片来源徽章，会自动定位到内置教程 PDF 第 1 页对应高亮位置
- 在 PDF 中划选文字按 Ctrl+Enter 即可精准摘录到当前画布
