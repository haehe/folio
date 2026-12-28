"""Generate the built-in interactive tutorial vault at native/tutorial/.

Produces a clean Layer 1 v2 vault (manifest.json + study.json + docs/*.json + documents/*.md)
plus a real selectable 2-page PDF (tessera-tour-guide.pdf) and an SVG architecture diagram
(tessera-architecture.svg) so new users learn every Tessera workflow hands-on without any
academic paper clutter.
"""
from pathlib import Path
import json
import shutil

ROOT = Path(__file__).resolve().parents[1] / "tutorial"


def pdf_escape(text: str) -> str:
    return text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def build_tutorial_pdf() -> bytes:
    """Create a crisp 2-page PDF 1.4 with exact xref offsets and selectable text."""
    page1_lines = [
        ("F2", 20, 56, 756, "Tessera Interactive PDF Companion"),
        ("F1", 11, 56, 732, "Built-in tutorial guide - Page 1 of 2  |  Searchable & Selectable PDF"),
        ("F2", 14, 56, 682, "1. Split Reading & Precision Excerpting"),
        ("F1", 11, 56, 658, "Select any sentence on this page with your mouse and press Ctrl+Enter to"),
        ("F1", 11, 56, 641, "excerpt it straight onto your canvas with an exact page-and-rect backlink."),
        ("F1", 11, 56, 616, "Key quote to try selecting:"),
        ("F2", 11, 68, 594, "Active knowledge connects notes, PDFs, formulas, and visual anchors."),
        ("F2", 14, 56, 540, "2. Live Golden Citations & Cross-Page Preview"),
        ("F1", 11, 56, 516, "When the AI sidebar reads this page, answers show clickable golden numbers"),
        ("F1", 11, 56, 499, "(1) (2) (3). Hover any number to spotlight the source sentence right here;"),
        ("F1", 11, 56, 482, "hovering a citation on another page previews it and returns automatically."),
        ("F2", 14, 56, 428, "3. Try Keyboard & Window Actions"),
        ("F1", 11, 56, 404, "- Ctrl+F: Search words such as \"formula\" or \"graph\" inside this PDF."),
        ("F1", 11, 56, 387, "- Ctrl+Wheel: Smooth zoom centered on your mouse pointer."),
        ("F1", 11, 56, 370, "- Ctrl+Shift+P: Pop out PDF into a detached window with its own AI sidebar."),
        ("F1", 11, 56, 353, "- Shift+Drag: Crop a diagram or formula image cleanly into your canvas."),
        ("F1", 10, 56, 130, "Tip: Click backlink in your canvas card 'PDF Companion Demo' to jump here."),
    ]
    page2_lines = [
        ("F2", 20, 56, 756, "Formulas, Graphs & Local-First Storage"),
        ("F1", 11, 56, 732, "Built-in tutorial guide - Page 2 of 2  |  Newton's Second Law & Architecture"),
        ("F2", 14, 56, 682, "4. Physics Sheet Example: Newton's Second Law"),
        ("F1", 11, 56, 658, "The acceleration of an object depends directly on the net force acting upon"),
        ("F1", 11, 56, 641, "it and inversely on its mass:  F = m * a   or   a = sum(F) / m."),
        ("F1", 11, 56, 616, "In Tessera, a single concept card can hold separate Sheet tabs for its"),
        ("F1", 11, 56, 599, "definition, formula derivation, and runnable Python code snippets."),
        ("F2", 14, 56, 540, "5. Three-Layer Local-First Storage"),
        ("F1", 11, 56, 516, "Layer 1 (Markdown + JSON): 100% plain-text source of truth, Git friendly."),
        ("F1", 11, 56, 499, "Layer 2 (SQLite FTS5): Disposable fast search & backlink index cache.db."),
        ("F1", 11, 56, 482, "Layer 3 (AI Store): Local embeddings & proposals in ai.db, never overwrites."),
        ("F2", 14, 56, 428, "6. Ready for Your Own Vault"),
        ("F1", 11, 56, 404, "All local features work 100% offline without any API key. When you finish"),
        ("F1", 11, 56, 387, "the tour, click 'Create My Vault' in Step 8 to start your real notes."),
        ("F1", 11, 56, 370, "You can replay this interactive tutorial anytime from Preferences."),
        ("F1", 10, 56, 130, "Need help or found a bug? Click the bright 'Feedback' pill at top right."),
    ]

    def stream_for(lines, accent_rgb):
        r, g, b = accent_rgb
        ops = [
            f"{r:.3f} {g:.3f} {b:.3f} RG 2 w 56 718 m 539 718 l S",
            f"0.945 0.961 0.980 rg 56 576 483 34 re f" if lines is page1_lines else
            f"0.945 0.961 0.980 rg 56 468 483 56 re f",
            "0.15 0.17 0.21 rg",
        ]
        if lines is page1_lines:
            # Highlight border on selectable quote box
            ops.append("0.231 0.510 0.965 RG 1.2 w 56 576 483 34 re S 0.12 0.14 0.18 rg")
            # Simple vector mini diagram
            ops.append("0.92 0.94 0.97 rg 56 176 483 140 re f")
            ops.append("0.35 0.45 0.62 RG 1 w 86 218 112 56 re S 242 218 112 56 re S 398 218 112 56 re S")
            ops.append("0.23 0.51 0.96 RG 1.5 w 198 246 m 242 246 l S 354 246 m 398 246 l S")
            ops.append("0.12 0.14 0.18 rg BT /F2 10 Tf 103 243 Td (PDF Page) Tj ET")
            ops.append("0.12 0.14 0.18 rg BT /F2 10 Tf 264 243 Td (Excerpt) Tj ET")
            ops.append("0.12 0.14 0.18 rg BT /F2 10 Tf 416 243 Td (Canvas Card) Tj ET")
            ops.append("0.38 0.43 0.50 rg BT /F1 9 Tf 180 192 Td (Workflow: Select -> Ctrl+Enter -> Jump Back Anytime) Tj ET")
        else:
            ops.append("0.92 0.94 0.97 rg 56 176 483 140 re f")
            ops.append("0.16 0.62 0.48 RG 1.2 w 80 258 435 34 re S")
            ops.append("0.23 0.51 0.96 RG 1.2 w 80 214 435 34 re S")
            ops.append("0.62 0.40 0.95 RG 1.2 w 80 170 435 34 re S")
            ops.append("0.12 0.14 0.18 rg BT /F2 10 Tf 94 271 Td (L1  Markdown + JSON   -   Human Source of Truth) Tj ET")
            ops.append("0.12 0.14 0.18 rg BT /F2 10 Tf 94 227 Td (L2  SQLite FTS5       -   Instant Search & Backlinks) Tj ET")
            ops.append("0.12 0.14 0.18 rg BT /F2 10 Tf 94 183 Td (L3  Local AI Store    -   Vectors & Safe Proposals) Tj ET")

        ops.append("0.12 0.14 0.18 rg")
        for font, size, x, y, txt in lines:
            ops.append(f"BT /{font} {size} Tf {x} {y} Td ({pdf_escape(txt)}) Tj ET")
        return ("\n".join(ops) + "\n").encode("latin-1")

    s1 = stream_for(page1_lines, (0.231, 0.510, 0.965))
    s2 = stream_for(page2_lines, (0.063, 0.725, 0.506))

    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 7 0 R >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 8 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
        b"<< /Length " + str(len(s1)).encode() + b" >>\nstream\n" + s1 + b"endstream",
        b"<< /Length " + str(len(s2)).encode() + b" >>\nstream\n" + s2 + b"endstream",
    ]

    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = [0]
    for i, body in enumerate(objs, 1):
        offsets.append(len(out))
        out.extend(f"{i} 0 obj\n".encode("ascii"))
        out.extend(body)
        out.extend(b"\nendobj\n")
    xref_pos = len(out)
    out.extend(f"xref\n0 {len(objs) + 1}\n".encode("ascii"))
    out.extend(b"0000000000 65535 f \n")
    for off in offsets[1:]:
        out.extend(f"{off:010d} 00000 n \n".encode("ascii"))
    out.extend(
        f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("ascii")
    )
    return bytes(out)


def build_architecture_svg() -> str:
    return """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 920 500" width="920" height="500">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0f172a"/>
      <stop offset="100%" stop-color="#1e293b"/>
    </linearGradient>
    <linearGradient id="l1" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#059669"/>
      <stop offset="100%" stop-color="#10b981"/>
    </linearGradient>
    <linearGradient id="l2" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#2563eb"/>
      <stop offset="100%" stop-color="#38bdf8"/>
    </linearGradient>
    <linearGradient id="l3" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#7c3aed"/>
      <stop offset="100%" stop-color="#a855f7"/>
    </linearGradient>
  </defs>
  <rect width="920" height="500" rx="20" fill="url(#bg)"/>
  <text x="48" y="60" fill="#f8fafc" font-family="Microsoft YaHei UI, Segoe UI, sans-serif" font-size="28" font-weight="bold">Tessera 三层分离本地架构</text>
  <text x="48" y="90" fill="#94a3b8" font-family="Microsoft YaHei UI, Segoe UI, sans-serif" font-size="15">右键此图片 → 转化为图注模式，可在任意坐标双击添加闪烁笔记点</text>

  <!-- Layer 1 -->
  <rect x="48" y="128" width="824" height="96" rx="14" fill="#064e3b" fill-opacity="0.45" stroke="#10b981" stroke-width="2"/>
  <rect x="66" y="146" width="136" height="60" rx="10" fill="url(#l1)"/>
  <text x="134" y="173" text-anchor="middle" fill="#ffffff" font-family="Segoe UI, sans-serif" font-size="16" font-weight="bold">Layer 1</text>
  <text x="134" y="194" text-anchor="middle" fill="#d1fae5" font-family="Microsoft YaHei UI, sans-serif" font-size="13">人类真相源</text>
  <text x="228" y="168" fill="#ecfdf5" font-family="Microsoft YaHei UI, sans-serif" font-size="18" font-weight="bold">Markdown 正文 + manifest.json + docs/*.json</text>
  <text x="228" y="196" fill="#a7f3d0" font-family="Microsoft YaHei UI, sans-serif" font-size="14">100% 纯文本，Git / 网盘同步友好，后台增量原子写</text>

  <!-- Layer 2 -->
  <rect x="48" y="250" width="824" height="96" rx="14" fill="#1e3a8a" fill-opacity="0.45" stroke="#38bdf8" stroke-width="2"/>
  <rect x="66" y="268" width="136" height="60" rx="10" fill="url(#l2)"/>
  <text x="134" y="295" text-anchor="middle" fill="#ffffff" font-family="Segoe UI, sans-serif" font-size="16" font-weight="bold">Layer 2</text>
  <text x="134" y="316" text-anchor="middle" fill="#dbeafe" font-family="Microsoft YaHei UI, sans-serif" font-size="13">本地高速索引</text>
  <text x="228" y="290" fill="#eff6ff" font-family="Microsoft YaHei UI, sans-serif" font-size="18" font-weight="bold">SQLite WAL + FTS5 全文倒排（cache.db）</text>
  <text x="228" y="318" fill="#bfdbfe" font-family="Microsoft YaHei UI, sans-serif" font-size="14">零成本可重建，支撑万级碎片秒搜、双链反查与增量指纹同步</text>

  <!-- Layer 3 -->
  <rect x="48" y="372" width="824" height="96" rx="14" fill="#4c1d95" fill-opacity="0.45" stroke="#a855f7" stroke-width="2"/>
  <rect x="66" y="390" width="136" height="60" rx="10" fill="url(#l3)"/>
  <text x="134" y="417" text-anchor="middle" fill="#ffffff" font-family="Segoe UI, sans-serif" font-size="16" font-weight="bold">Layer 3</text>
  <text x="134" y="438" text-anchor="middle" fill="#f3e8ff" font-family="Microsoft YaHei UI, sans-serif" font-size="13">AI 资产与提案</text>
  <text x="228" y="412" fill="#faf5ff" font-family="Microsoft YaHei UI, sans-serif" font-size="18" font-weight="bold">向量库 + 异步任务 + 安全提案区（ai.db）</text>
  <text x="228" y="440" fill="#e9d5ff" font-family="Microsoft YaHei UI, sans-serif" font-size="14">AI 绝不直接覆写正文；所有变更须经用户确认并支持一键撤销</text>

  <!-- Connector arrows -->
  <path d="M460 224 L460 250 M460 346 L460 372" stroke="#64748b" stroke-width="3" stroke-dasharray="5,4"/>
</svg>
"""


def write_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


def write_text(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8", newline="\n")


def main() -> None:
    if ROOT.exists():
        shutil.rmtree(ROOT)
    (ROOT / ".chenxi" / "docs").mkdir(parents=True, exist_ok=True)
    (ROOT / "documents").mkdir(parents=True, exist_ok=True)
    (ROOT / "concepts").mkdir(parents=True, exist_ok=True)
    (ROOT / "assets").mkdir(parents=True, exist_ok=True)

    # Markers
    write_text(ROOT / ".chenxi" / "native-sample", "FolioNative-1\n")
    write_text(ROOT / ".chenxi" / "tessera-tutorial", "version=1.0.0\n")
    write_text(ROOT / ".chenxi" / ".gitignore", "local/\n*.db\n*.db-wal\n*.db-shm\n")

    # Real selectable PDF + SVG architecture diagram
    (ROOT / "assets" / "tessera-tour-guide.pdf").write_bytes(build_tutorial_pdf())
    write_text(ROOT / "assets" / "tessera-architecture.svg", build_architecture_svg())

    # Document 1: 01 · 欢迎与核心功能演练
    doc1_md = """# 01 · 欢迎与核心功能演练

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
  - 矢量形式：$$\\vec{a} = \\frac{\\sum \\vec{F}}{m}$$
  - 动量角度：$F = \\frac{dp}{dt}$
- 代码示例
  - 用 Python 计算加速度（悬停代码块左上角可一键复制）：
  - \"\"\"
  - # 计算物体加速度 a = F / m
  - def accel(force: float, mass: float) -> float:
  -     return force / mass
  - \"\"\"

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
"""
    write_text(ROOT / "documents" / "tour-start.md", doc1_md)

    tour_start_meta = {
        "document": {
            "pdfSource": "assets/tessera-tour-guide.pdf",
            "workspaceId": "ws-tutorial",
            "createdAt": "2026-12-28T08:00:00Z",
            "updatedAt": "2026-12-28T08:00:00Z",
        },
        "placements": {
            "p-tour-welcome": {"x": 40, "y": 48},
            "p-tour-sheets": {"x": 420, "y": 48},
            "p-tour-image": {"x": 40, "y": 360},
            "p-tour-pdf": {"x": 420, "y": 360},
        },
        "segments": {
            "s-tour-welcome": {"kind": "note", "createdAt": "2026-12-28T08:00:00Z"},
            "s-tour-sheets": {"kind": "note", "aliases": ["F=ma"], "createdAt": "2026-12-28T08:00:00Z"},
            "s-tour-image": {"kind": "image", "createdAt": "2026-12-28T08:00:00Z"},
            "s-tour-pdf": {
                "kind": "excerpt",
                "createdAt": "2026-12-28T08:00:00Z",
                "source": {
                    "type": "pdf",
                    "asset": "assets/tessera-tour-guide.pdf",
                    "page": 1,
                    "rect": {"x": 0.09, "y": 0.27, "w": 0.82, "h": 0.05},
                    "label": "Tessera 教程 PDF · 第 1 页",
                },
            },
        },
        "links": [
            {"id": "lk-tour-1", "a": "s-tour-welcome", "b": "s-tour-sheets", "relation": "reference", "documentId": "tour-start"},
            {"id": "lk-tour-2", "a": "s-tour-image", "b": "s-tour-pdf", "relation": "related", "documentId": "tour-start"},
        ],
        "formulaAttachments": {},
        "ui": {
            "sheets": {
                "p-tour-sheets": {"on": True, "tab": "定义"},
            }
        },
    }
    write_json(ROOT / ".chenxi" / "docs" / "tour-start.json", tour_start_meta)

    # Document 2: 02 · 双链网络与语义关系图
    doc2_md = """# 02 · 双链网络与语义关系图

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
"""
    write_text(ROOT / "documents" / "tour-graph.md", doc2_md)

    tour_graph_meta = {
        "document": {
            "workspaceId": "ws-tutorial",
            "createdAt": "2026-12-28T08:00:00Z",
            "updatedAt": "2026-12-28T08:00:00Z",
        },
        "placements": {
            "p-tour-links": {"x": 230, "y": 48},
            "p-tour-layers": {"x": 40, "y": 320},
            "p-tour-graph-node": {"x": 420, "y": 320},
            "p-tour-ai-prop": {"x": 230, "y": 580},
        },
        "segments": {
            "s-tour-links": {"kind": "note", "createdAt": "2026-12-28T08:00:00Z"},
            "s-tour-layers": {"kind": "note", "createdAt": "2026-12-28T08:00:00Z"},
            "s-tour-graph-node": {"kind": "note", "createdAt": "2026-12-28T08:00:00Z"},
            "s-tour-ai-prop": {"kind": "note", "createdAt": "2026-12-28T08:00:00Z"},
        },
        "links": [
            {"id": "lk-g-1", "a": "s-tour-links", "b": "s-tour-layers", "relation": "derives", "documentId": "tour-graph"},
            {"id": "lk-g-2", "a": "s-tour-links", "b": "s-tour-graph-node", "relation": "derives", "documentId": "tour-graph"},
            {"id": "lk-g-3", "a": "s-tour-layers", "b": "s-tour-ai-prop", "relation": "related", "documentId": "tour-graph"},
            {"id": "lk-g-4", "a": "s-tour-graph-node", "b": "s-tour-ai-prop", "relation": "related", "documentId": "tour-graph"},
        ],
        "formulaAttachments": {},
        "ui": {},
    }
    write_json(ROOT / ".chenxi" / "docs" / "tour-graph.json", tour_graph_meta)

    # Document 3: 03 · 复习闪卡与 BYOK AI
    doc3_md = """# 03 · 复习闪卡与 BYOK AI

所有本地功能开箱即用；你也可以按需填入自己的 API Key 解锁进阶工作流。

<!-- chenxi:block s-tour-study p-tour-study -->
## 学习伴侣与每日收藏

- 点击左侧栏「学习伴侣 → 闪卡」，即可自动进入全屏复习模式（支持 SM-2 间隔重复与盲测）
- 本教程已为你预置 3 张入门闪卡，现在就能直接上手体验
- 任意碎片或 Sheet 点击星标即可进入「收藏文档」，按日期范围筛选回顾

<!-- chenxi:block s-tour-byok p-tour-byok -->
## 多厂商 BYOK 与个性化助手

- 偏好设置 →「AI 与接口」内置 DeepSeek、OpenAI、Gemini、通义千问、Kimi、智谱、硅基流动、OpenRouter 与本地 Ollama 等 10 个预设入口
- 偏好设置 →「助手调参与性格」提供 5 套性格模板与 Grill-Me 个性化向导，让你按自己的学习节奏调校 AI
- 顶部「意见箱」支持一键附带当前画面截屏与环境状态向作者反馈建议或 Bug
"""
    write_text(ROOT / "documents" / "tour-study.md", doc3_md)

    tour_study_meta = {
        "document": {
            "workspaceId": "ws-tutorial",
            "createdAt": "2026-12-28T08:00:00Z",
            "updatedAt": "2026-12-28T08:00:00Z",
        },
        "placements": {
            "p-tour-study": {"x": 40, "y": 48},
            "p-tour-byok": {"x": 420, "y": 48},
        },
        "segments": {
            "s-tour-study": {"kind": "note", "createdAt": "2026-12-28T08:00:00Z"},
            "s-tour-byok": {"kind": "note", "createdAt": "2026-12-28T08:00:00Z"},
        },
        "links": [
            {"id": "lk-s-1", "a": "s-tour-study", "b": "s-tour-byok", "relation": "related", "documentId": "tour-study"},
        ],
        "formulaAttachments": {},
        "ui": {},
    }
    write_json(ROOT / ".chenxi" / "docs" / "tour-study.json", tour_study_meta)

    # Starter concept page so concepts/ directory exists cleanly and is tracked by Git
    concept_md = """# 嵌念核心概念

用于演示「概念整理」与 `[[双链]]` 汇总的概念页。

<!-- chenxi:block s-tour-concept-link p-tour-concept-link -->
## 双链 (Wikilink)

在任意卡片中输入 `[[` 或按住 Ctrl 划选文字即可建立双向关联，点击蓝色双链即可瞬间跳转并保留回溯记录。
"""
    write_text(ROOT / "concepts" / "tour-concept.md", concept_md)
    write_json(ROOT / ".chenxi" / "docs" / "tour-concept.json", {
        "document": {"workspaceId": "ws-tutorial", "createdAt": "2026-12-28T08:00:00Z", "updatedAt": "2026-12-28T08:00:00Z"},
        "placements": {"p-tour-concept-link": {"x": 40, "y": 48}},
        "segments": {"s-tour-concept-link": {"kind": "note", "createdAt": "2026-12-28T08:00:00Z"}},
        "links": [],
        "formulaAttachments": {},
        "ui": {},
    })

    # Manifest with preset Sheet templates & Image Annotator pins
    manifest = {
        "schemaVersion": 2,
        "order": ["tour-start", "tour-graph", "tour-study", "tour-concept"],
        "workspaces": [
            {"id": "ws-tutorial", "name": "使用教程", "collapsed": False},
        ],
        "globalLinks": [],
        "orphanFormulas": {},
        "vaultState": {
            "sheet-templates": json.dumps(
                [
                    {"name": "概念学习", "sheets": ["定义", "原理", "公式推导", "例题"]},
                    {"name": "论文精读", "sheets": ["核心问题", "方法设计", "实验结论", "启发反思"]},
                ],
                ensure_ascii=False,
            ),
            "sheets-p-tour-sheets": json.dumps({"on": True, "tab": "定义"}, ensure_ascii=False),
            "image-pins-p-tour-image-assets/tessera-architecture.svg": json.dumps(
                [
                    {
                        "id": "pin-tour-l1",
                        "x": 0.62,
                        "y": 0.35,
                        "text": "Layer 1 是纯文本 Markdown + JSON，删掉任何缓存都不影响笔记本体。",
                    },
                    {
                        "id": "pin-tour-l3",
                        "x": 0.62,
                        "y": 0.84,
                        "text": "Layer 3 独立保存向量与 AI 提案，未获你确认前绝不会覆写正文。",
                    },
                ],
                ensure_ascii=False,
            ),
        },
        "extra": {},
    }
    write_json(ROOT / ".chenxi" / "manifest.json", manifest)

    # Study data with 3 due starter flashcards + 1 schedule item
    study = {
        "schedules": {
            "sch-tour-1": {
                "id": "sch-tour-1",
                "title": "完成 Tessera 交互教程并新建我的笔记库",
                "startAt": "2026-12-28T09:00:00Z",
                "completed": False,
                "note": "体验完 8 步引导后，在最后一步点击「立即新建我的笔记库」。",
            }
        },
        "flashcardDecks": {
            "deck-tour": {
                "id": "deck-tour",
                "name": "Tessera 快速入门",
                "createdAt": "2026-12-28T08:00:00Z",
            }
        },
        "flashcards": {
            "fc-tour-1": {
                "id": "fc-tour-1",
                "deckId": "deck-tour",
                "front": "在 PDF 中划选文字后，按哪个快捷键可以把选区精准摘录到当前画布？",
                "back": "Ctrl + Enter（摘录会自动绑定 PDF 页码与坐标框，点击来源可瞬间回溯）。",
                "dueAt": "2025-01-01T00:00:00Z",
                "intervalDays": 0,
                "ease": 2.5,
                "reps": 0,
                "lapses": 0,
                "createdAt": "2026-12-28T08:00:00Z",
            },
            "fc-tour-2": {
                "id": "fc-tour-2",
                "deckId": "deck-tour",
                "front": "Tessera 的三层分离存储中，如果删除 cache.db 会丢失笔记吗？",
                "back": "不会！笔记真相源全部位于 Layer 1（纯文本 Markdown + JSON），cache.db 仅是可随时重建的高速索引。",
                "dueAt": "2025-01-01T00:00:00Z",
                "intervalDays": 0,
                "ease": 2.5,
                "reps": 0,
                "lapses": 0,
                "createdAt": "2026-12-28T08:00:00Z",
            },
            "fc-tour-3": {
                "id": "fc-tour-3",
                "deckId": "deck-tour",
                "front": "退出教程后，以后想重新观看交互式引导应该去哪里？",
                "back": "偏好设置 →「外观与通用」或「笔记库与学习」中的「打开交互式使用教程」，或右上角更多菜单。",
                "dueAt": "2025-01-01T00:00:00Z",
                "intervalDays": 0,
                "ease": 2.5,
                "reps": 0,
                "lapses": 0,
                "createdAt": "2026-12-28T08:00:00Z",
            },
        },
        "uiSaved": "2026-12-28T08:00:00Z",
    }
    write_json(ROOT / ".chenxi" / "study.json", study)
    print(f"Generated tutorial vault at {ROOT}")
    for p in sorted(ROOT.rglob("*")):
        if p.is_file():
            print(f"  {p.relative_to(ROOT)} ({p.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
