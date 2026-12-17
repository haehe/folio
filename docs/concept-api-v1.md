# 拾序 · Folio Concept API v1 协作协议

本文档冻结 **「拾序 · Folio」概念库与 AI 赋能外部模块** 的本地集成契约，用于双人并行开发（UI/交互打磨 vs. 概念库 RAG / 智能生成 / 自动归纳），确保双方零代码冲突。

---

## 一、零冲突协作铁律

1. **禁止跨界改动前端核心文件**：外部 AI 模块通过本 HTTP 协议或独立仓库/服务接入，不直接修改 `src/ui/`、`src/editor/`、`src/App.tsx`。
2. **只读文件、写入走 API**：
   - **只读（建索引 / Embedding / 图谱分析）**：可直接读取本地笔记库 `concepts/*.md`（标准 `# 概念` + `## 义项名` 二级标题 Markdown）或调用 `GET /v1/concepts`、`GET /v1/concepts/:id`。
   - **写入（建概念 / 新增义项 / 写 AI 总结）**：**严禁直接写 `.chenxi/index.json` 或硬改磁盘 `.md` 文件**；统一调用下方 `POST /v1/concepts*` / `POST /v1/clips` 接口，由 Folio 主进程通过事务锁与锚点系统安全落盘。
3. **AI 私有缓存外置**：向量索引、模型 Key、对话记录与缓存请存储在独立用户目录或 `vault/.folio-ai/` 下，绝不向 `documents/*.md`、`concepts/*.md` 或 `.chenxi/index.json` 写入私有标记。
4. **字段向后兼容承诺**：`v1` 接口响应字段只增不删、不改既有字段含义与类型。

---

## 二、连接与鉴权

- **监听地址**：仅绑定本机回环 `http://127.0.0.1:17369`（实际端口若被占用会顺延，可在 Folio 桌面端 **偏好设置 → PDF 阅读与截取 → Chrome 伴读扩展与本地网关** 查看端口与 Token）。
- **鉴权请求头**（除 `/v1/health` 外全部接口必填）：
  ```http
  Authorization: Bearer <folio_ext_token>
  ```
  或：
  ```http
  X-Folio-Token: <folio_ext_token>
  ```
- **常见通用状态码**：
  - `200` / `201`：成功
  - `400`：请求参数缺失或 JSON 格式错误
  - `401`：Token 缺失或无效
  - `404`：指定概念不存在
  - `503`：桌面工作区尚未完成加载（请稍后重试）

---

## 三、接口清单（Concept API v1）

### 1. 健康检查（免鉴权）
`GET /v1/health`

```json
{
  "ok": true,
  "app": "shixu-folio",
  "version": "0.7.0",
  "channel": "local-test",
  "port": 17369,
  "pendingCount": 0
}
```

### 2. 列出全部概念与义项摘要
`GET /v1/concepts?q=<可选关键词>`

```json
{
  "ok": true,
  "count": 1,
  "concepts": [
    {
      "id": "doc_xxx",
      "title": "卷积",
      "description": "线性系统核心算子",
      "createdAt": "2026-12-17T00:00:00.000Z",
      "updatedAt": "2026-12-17T00:00:00.000Z",
      "refCount": 3,
      "sheets": [
        {
          "id": "seg_main",
          "title": "卷积",
          "isPrimary": true,
          "preview": "连续时间下 $(f * g)(t) = \\int f(\\tau)g(t-\\tau)d\\tau$"
        },
        {
          "id": "seg_prob",
          "title": "概率论",
          "isPrimary": false,
          "preview": "两独立随机变量之和的概率密度分布"
        }
      ]
    }
  ]
}
```

### 3. 获取单个概念详情（完整义项正文 + 各义项关联出处）
`GET /v1/concepts/:idOrTitle`（`idOrTitle` 支持概念 ID 或 URL 编码后的概念名称，例如 `/v1/concepts/%E5%8D%B7%E7%A7%AF`）

```json
{
  "ok": true,
  "concept": {
    "id": "doc_xxx",
    "title": "卷积",
    "description": "线性系统核心算子",
    "createdAt": "2026-12-17T00:00:00.000Z",
    "updatedAt": "2026-12-17T00:00:00.000Z",
    "sheets": [
      {
        "id": "seg_main",
        "title": "卷积",
        "isPrimary": true,
        "body": "- 定义与积分表达式...",
        "updatedAt": "2026-12-17T00:00:00.000Z",
        "references": [
          {
            "segmentId": "seg_ref_1",
            "title": "LTI 系统响应",
            "documentId": "doc_sns",
            "documentTitle": "信号与系统",
            "preview": "输出等于输入与冲激响应的 [[卷积]]。"
          }
        ]
      }
    ],
    "allReferences": []
  }
}
```

### 4. 全局检索概念义项与笔记碎片
`GET /v1/search?q=<关键词>&limit=<默认20,最大100>`

```json
{
  "ok": true,
  "query": "卷积",
  "concepts": [
    {
      "conceptId": "doc_xxx",
      "conceptTitle": "卷积",
      "isPrimary": true,
      "insertText": "卷积",
      "previewLines": ["..."]
    }
  ],
  "segments": [
    {
      "segmentId": "seg_ref_1",
      "title": "LTI 系统响应",
      "documentId": "doc_sns",
      "documentTitle": "信号与系统",
      "kind": "text",
      "tags": ["卷积"],
      "preview": "..."
    }
  ]
}
```

### 5. 创建概念（幂等）
`POST /v1/concepts`

请求体：
```json
{
  "title": "傅里叶变换",
  "description": "时域到频域的正交基分解",
  "initialSheetTitle": "信号处理",
  "body": "- $$X(j\\omega) = \\int_{-\\infty}^{\\infty} x(t)e^{-j\\omega t}\\,dt$$"
}
```
说明：
- 若同名概念已存在，返回 `200` 且 `"created": false`（不会覆盖已有内容）；
- 若为新建，返回 `201` 且 `"created": true`；`body` 与 `initialSheetTitle` 可选（不传 `initialSheetTitle` 但传了 `body` 时写入主定义 Sheet）。

### 6. 为概念新增或更新义项 Sheet
`POST /v1/concepts/:idOrTitle/sheets`

请求体：
```json
{
  "title": "AI 直觉对比",
  "body": "- 相比于拉普拉斯变换，这里只关注 $j\\omega$ 虚轴上的稳态频率分量。",
  "mode": "replace"
}
```
说明：
- `title`：义项名称（如传与概念同名的标题，则更新主定义 Sheet）；
- `mode`：`"replace"`（默认，覆盖该义项正文）或 `"append"`（在原正文末尾空行追加）；
- 新增义项返回 `201`（`"created": true`），更新既有义项返回 `200`（`"created": false`）。

### 7. 推送普通摘录 / AI 笔记进当前文档（已有接口）
`POST /v1/clips`

```json
{
  "kind": "text",
  "title": "AI 解析笔记",
  "markdown": "推导要点...",
  "mode": "stream"
}
```

---

## 四、快速调试示例（Python / curl）

```bash
# 1. 列出概念
curl -H "Authorization: Bearer folio_ext_xxxx" http://127.0.0.1:17369/v1/concepts

# 2. 写入一个新的 AI 义项 Sheet
curl -X POST http://127.0.0.1:17369/v1/concepts/%E5%8D%B7%E7%A7%AF/sheets \
  -H "Authorization: Bearer folio_ext_xxxx" \
  -H "Content-Type: application/json" \
  -d '{"title":"AI 总结","body":"- 核心直觉：滑动加权叠加。","mode":"replace"}'
```

```python
import requests

BASE = "http://127.0.0.1:17369"
HEADERS = {"Authorization": "Bearer folio_ext_xxxx"}

concepts = requests.get(f"{BASE}/v1/concepts", headers=HEADERS, timeout=5).json()["concepts"]
detail = requests.get(f"{BASE}/v1/concepts/{concepts[0]['id']}", headers=HEADERS, timeout=5).json()["concept"]

requests.post(
    f"{BASE}/v1/concepts/{detail['id']}/sheets",
    headers=HEADERS,
    json={"title": "AI 费曼讲解", "body": "- 用一句话讲清...", "mode": "replace"},
    timeout=5,
)
```
