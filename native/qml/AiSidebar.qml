import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import "AiMarkdown.js" as AiMarkdown
import "OperatorMeta.js" as OpMeta

// 独立的「AI 助手」可移动/可停靠侧栏（仅包含 AI 快捷问答与今日总结，不混杂疑似概念）。
// 挂载在 Overlay.overlay 上，并以全覆盖 MouseArea 屏蔽底层画布/卡片/编辑器的悬停、点击与滚轮误触。
Item {
    id: sideRoot
    objectName: "aiSidebar"
    visible: !testing && win.ready
    readonly property bool inPdfWindow: !testing && win.detached
    readonly property real hostRail: inPdfWindow ? 0 : win.rail
    readonly property real hostTopInset: inPdfWindow ? 0 : win.bar
    parent: inPdfWindow ? pdfWindow.contentItem : Overlay.overlay
    anchors.fill: parent
    z: win.frontSidebar === "ai" ? 61 : 60

    property bool expanded: false
    property int activeTab: prefs.aiTab !== undefined ? prefs.aiTab : 0 // 0: 快捷问答, 1: 今日总结
    property string dockMode: prefs.aiDockMode || "right" // "left" | "right" | "float"
    property string edgeSide: prefs.aiEdgeSide || "right" // "left" | "right"
    property int panelWidth: Math.max(300, Math.min(680, prefs.aiWidth || 400))
    property bool includePdf: prefs.aiIncludePdf !== undefined ? !!prefs.aiIncludePdf : true

    property real edgeY: (prefs.aiEdgeY >= 0) ? Math.max(win.bar + 12, Math.min(height - 76, prefs.aiEdgeY)) : Math.max(win.bar + 24, height - 220)
    property real floatX: (prefs.aiFloatX >= 0) ? prefs.aiFloatX : Math.max(16, width - 444)
    property real floatY: (prefs.aiFloatY >= 0) ? prefs.aiFloatY : Math.max(win.bar + 16, 84)
    property int floatW: Math.max(320, Math.min(720, prefs.aiFloatW || 420))
    property int floatH: Math.max(340, Math.min(860, prefs.aiFloatH || 580))

    readonly property bool canDock: inPdfWindow ? (width >= 580) : (win.width - win.rail >= 780)
    readonly property string resolvedMode: canDock ? dockMode : "float"
    readonly property real effectiveDockWidth: Math.min(panelWidth, Math.max(inPdfWindow ? 280 : 300, Math.round((width - hostRail) * (inPdfWindow ? 0.44 : 0.45))))
    function clampToHost() {
        floatX = Math.max(8, Math.min(Math.max(8, width - floatW - 8), floatX))
        floatY = Math.max(win.bar + 6, Math.min(Math.max(win.bar + 6, height - floatH - 8), floatY))
    }

    // 拖动标题栏临时状态
    property bool draggingPanel: false
    property real dragPanelX: 0
    property real dragPanelY: 0
    property string snapTarget: "" // "" | "left" | "right"

    // 业务状态
    property int dayOffset: 0
    property string summaryText: ""
    property bool summaryFromCache: false
    property bool summaryLoading: false
    property string summaryError: ""
    property var chatMessages: [] // [{role:"user"|"ai", text:"...", showRaw:false, agentSteps:[]}]
    property bool chatPending: false
    property var liveAgentSteps: []
    property var pendingProfileProposal: null
    property var pendingUiControls: null
    property int dataRev: 0
    property int propRev: 0
    property var selectedProposalIds: ({})
    property bool auditPending: false
    property var lastAuditReport: null
    readonly property color tierColor: win.syncedToneAt(panel ? panel.x : width)
    readonly property var allProposals: {
        const r = propRev
        if (!win.ready || testing) return []
        const pend = store.aiListProposals("", "pending") || []
        const stale = store.aiListProposals("", "stale") || []
        return pend.concat(stale)
    }
    readonly property int pendingProposalCount: {
        let n = 0
        for (let i = 0; i < allProposals.length; i++) if (allProposals[i].status === "pending") n++
        return n
    }
    function toggleProposalSelected(id) {
        const next = Object.assign({}, selectedProposalIds)
        if (next[id]) delete next[id]
        else next[id] = true
        selectedProposalIds = next
    }
    function selectAllPendingProposals(selectAll) {
        const next = {}
        if (selectAll) {
            for (let i = 0; i < allProposals.length; i++) {
                if (allProposals[i].status === "pending") next[allProposals[i].proposalId] = true
            }
        }
        selectedProposalIds = next
    }
    function selectedPendingIds() {
        const ids = []
        for (let i = 0; i < allProposals.length; i++) {
            const p = allProposals[i]
            if (p.status === "pending" && selectedProposalIds[p.proposalId]) ids.push(p.proposalId)
        }
        return ids
    }

    // 实时 PDF 阅读器状态（与 Chrome 伴读插件一样实时抓取当前页 + 选区）
    readonly property int pdfPage: (store.reader && store.reader.page) ? store.reader.page : 0
    readonly property int pdfCount: (store.reader && store.reader.count) ? store.reader.count : 0
    readonly property int pdfRev: (store.reader && store.reader.revision) ? store.reader.revision : 0
    readonly property bool pdfOpen: pdfPage > 0 && pdfCount > 0
    readonly property string pdfSelectedText: (typeof reader !== "undefined" && reader && reader.selectedText) ? String(reader.selectedText) : ""
    readonly property var pdfMeta: {
        const rev = sideRoot.pdfRev
        const exp = sideRoot.expanded
        const ds = win.dataSet
        if (!win.ready || testing || !sideRoot.pdfOpen) return { available: false, charCount: 0, label: "" }
        return store.pdfLiveContext(0, "") || { available: false, charCount: 0, label: "" }
    }

    onWidthChanged: {
        floatX = Math.max(8, Math.min(Math.max(8, width - floatW - 8), floatX))
    }
    onHeightChanged: {
        if (edgeY > height - 76) edgeY = Math.max(win.bar + 12, height - 76)
        floatY = Math.max(win.bar + 6, Math.min(Math.max(win.bar + 6, height - floatH - 8), floatY))
    }
    onActiveTabChanged: {
        if (!testing) prefs.aiTab = activeTab
        if (expanded && activeTab === 1) { dataRev++; loadCachedSummary() }
    }
    onExpandedChanged: {
        if (expanded) {
            win.frontSidebar = "ai"
            if (!inPdfWindow && typeof doubtSidebar !== "undefined" && doubtSidebar && doubtSidebar.expanded) {
                doubtSidebar.expanded = false
            }
            dataRev++
            if (activeTab === 1) loadCachedSummary()
        }
    }
    onActiveDateChanged: if (expanded && activeTab === 1) loadCachedSummary()

    function openTab(tabIdx) {
        activeTab = Math.max(0, Math.min(2, tabIdx))
        expanded = true
        win.frontSidebar = "ai"
        if (!inPdfWindow && (resolvedMode === "left" || resolvedMode === "right")) {
            win.claimDockSide("ai", resolvedMode)
        }
        if (inPdfWindow) {
            pdfWindow.raise()
            pdfWindow.requestActivate()
        }
        if (activeTab === 0) {
            Qt.callLater(() => { if (chatInput) chatInput.forceActiveFocus() })
        } else if (activeTab === 2) {
            propRev++
        }
    }

    function setDockMode(nextMode) {
        if (nextMode !== "left" && nextMode !== "right" && nextMode !== "float") return
        dockMode = nextMode
        prefs.aiDockMode = nextMode
        if (nextMode === "left" || nextMode === "right") {
            edgeSide = nextMode
            prefs.aiEdgeSide = nextMode
            if (expanded && !inPdfWindow) win.claimDockSide("ai", nextMode)
        } else {
            floatX = Math.max(12, Math.min(width - floatW - 12, floatX))
            floatY = Math.max(win.bar + 10, Math.min(height - floatH - 12, floatY))
        }
    }

    function toggleIncludePdf() {
        includePdf = !includePdf
        prefs.aiIncludePdf = includePdf
    }

    function isoDateWithOffset(offsetDays) {
        const d = new Date()
        d.setDate(d.getDate() + offsetDays)
        const y = d.getFullYear()
        const m = String(d.getMonth() + 1).padStart(2, "0")
        const day = String(d.getDate()).padStart(2, "0")
        return y + "-" + m + "-" + day
    }

    readonly property string activeDate: isoDateWithOffset(dayOffset)
    readonly property string todayDate: isoDateWithOffset(0)
    readonly property string dateLabel: dayOffset === 0 ? "今天" : (dayOffset === -1 ? "昨天" : activeDate.slice(5))

    readonly property var todayItems: {
        const r = sideRoot.dataRev
        const ds = win.dataSet
        if (!win.ready || testing) return []
        return ai.dailyFragments(todayDate) || []
    }
    readonly property var dayItems: {
        const r = sideRoot.dataRev
        const d = sideRoot.activeDate
        const ds = win.dataSet
        if (!win.ready || testing) return []
        return ai.dailyFragments(d) || []
    }
    readonly property int newCount: {
        let n = 0
        for (let i = 0; i < dayItems.length; i++) if (dayItems[i].isCreatedInRange) n++
        return n
    }
    readonly property int editCount: Math.max(0, dayItems.length - newCount)

    function allFragsSafe() {
        return (typeof store !== "undefined" && store && store.allFragments) ? (store.allFragments() || []) : []
    }

    function loadCachedSummary() {
        summaryError = ""
        summaryLoading = false
        const res = ai.cachedDailySummary(activeDate)
        if (res && res.hit) {
            summaryText = res.summary || ""
            summaryFromCache = true
        } else {
            summaryText = ""
            summaryFromCache = false
        }
    }

    function generateSummary(forceRefresh) {
        if (!ai.configured) {
            win.openAiSettings()
            return
        }
        summaryError = ""
        summaryLoading = true
        ai.requestDailySummary(activeDate, !!forceRefresh)
    }

    function saveTextAsCard(rawText, defaultTitle, tags) {
        const noteMd = AiMarkdown.toNoteMarkdown(rawText, allFragsSafe())
        if (!noteMd.trim()) return
        if (store.apply("create", {
            title: defaultTitle,
            body: noteMd,
            kind: "text",
            color: "blue",
            tags: tags || [],
            aliases: [],
            compareTargets: []
        })) {
            win.notify("已存为碎片「" + defaultTitle + "」")
        }
    }

    function copyAsNoteMarkdown(rawText) {
        const noteMd = AiMarkdown.toNoteMarkdown(rawText, allFragsSafe())
        if (!noteMd.trim()) return
        store.copyText(noteMd)
        win.notify("已复制可触发双链与公式的文本")
    }

    function insertIntoEditor(rawText) {
        if (!editor || !editor.pageOpen) {
            win.notify("请先打开一个碎片再插入")
            return
        }
        const noteMd = AiMarkdown.toNoteMarkdown(rawText, allFragsSafe())
        if (!noteMd.trim()) return
        if (editor.insertMarkdownText && editor.insertMarkdownText(noteMd)) {
            win.notify("已插入到当前碎片")
        } else {
            store.copyText(noteMd)
            win.notify("已复制可触发双链的文本，请在正文中粘贴")
        }
    }

    function scrollChatBottom() {
        Qt.callLater(() => {
            if (chatFlick) chatFlick.contentY = Math.max(0, chatFlick.contentHeight - chatFlick.height)
        })
    }

    function sendPrompt(rawQuestion, overridePartId, overridePdfSelection) {
        const q = String(rawQuestion || "").trim()
        if (!q || ai.busy) return
        if (!ai.configured) {
            const localCtrls = ai.detectLocalUiControls ? win.toArray(ai.detectLocalUiControls(q)) : []
            if (localCtrls.length > 0) {
                chatMessages = chatMessages.concat([
                    { role: "user", text: q, showRaw: false },
                    {
                        role: "ai",
                        text: "已为你调出快捷调节条（本地离线可用，无需配置 API Key）：",
                        streaming: false, showRaw: false, agentSteps: [], traceOpen: false, pdfHighlights: [],
                        uiControls: { controls: localCtrls, note: "离线快捷调节" }
                    }
                ])
            } else {
                chatMessages = chatMessages.concat([
                    { role: "user", text: q, showRaw: false },
                    {
                        role: "ai",
                        text: "当前未配置 AI API 接口，但**所有本地核心功能均可离线完整使用**（笔记编辑、双链、PDF 阅读/批注、公式推导、闪卡复习、本地向量语义搜索与关系图）。\n\n如需开启 AI 问答、总结与自动重构，请点右上角齿轮前往「偏好设置 → AI 与接口」，支持 **DeepSeek / OpenAI / Gemini / 通义千问 / Kimi / 智谱 / 硅基流动 / OpenRouter / 本地 Ollama（免 Key）**。",
                        streaming: false, showRaw: false, agentSteps: [], traceOpen: false, pdfHighlights: []
                    }
                ])
            }
            scrollChatBottom()
            return
        }
        const prevHistory = chatMessages.slice(-6).map(m => ({ role: m.role, text: m.text }))
        chatMessages = chatMessages.concat([{ role: "user", text: q, showRaw: false }])
        chatPending = true
        pendingProfileProposal = null
        pendingUiControls = null
        const pid = (overridePartId !== undefined && overridePartId !== "")
            ? overridePartId
            : ((typeof editor !== "undefined" && editor && editor.pageOpen && editor.pid) ? editor.pid : "")
        const sel = (overridePdfSelection !== undefined)
            ? String(overridePdfSelection || "")
            : pdfSelectedText
        ai.askDaily(q, activeDate, pid, prevHistory, includePdf && pdfOpen, sel)
        scrollChatBottom()
    }

    function sendChat() {
        const q = chatInput.text.trim()
        if (!q || ai.busy) return
        chatInput.clear()
        sendPrompt(q, "", undefined)
    }

    function askAboutPdfSelection(selText, pageNum) {
        const t = String(selText || "").trim()
        if (!t) return
        includePdf = true
        prefs.aiIncludePdf = true
        openTab(0)
        const prompt = "请结合 PDF 第 " + (pageNum || pdfPage) + " 页的上下文，清晰解释我选中的内容（若涉及公式请用标准 LaTeX 写出，并关联笔记库里相关的 [[碎片]]）：\n> " + t.slice(0, 600)
        sendPrompt(prompt, "", t)
    }

    function toggleMessageRaw(idx) {
        if (idx < 0 || idx >= chatMessages.length) return
        const next = chatMessages.slice()
        next[idx] = Object.assign({}, next[idx], { showRaw: !next[idx].showRaw })
        chatMessages = next
    }

    Connections {
        target: store
        function onProposalsChanged() { sideRoot.propRev++ }
    }
    property var batchPinItems: []
    property string batchPinColor: "yellow"
    function circledNum(n) {
        const map = ["①","②","③","④","⑤","⑥","⑦","⑧","⑨","⑩"]
        const i = Number(n) - 1
        return (i >= 0 && i < map.length) ? map[i] : String(n)
    }
    function isHighlightPinned(page, quote) {
        const rev = win.pdfAnnRevision
        const path = win.dataSet.pdf?.path || ""
        if (!path || !quote) return false
        const list = win.pdfAnnotations(path, page)
        const needle = String(quote).trim().toLowerCase().slice(0, 28)
        return list.some(a => String(a.quote || "").trim().toLowerCase().indexOf(needle) >= 0)
    }
    function extractPdfHighlights(rawReply) {
        const txt = String(rawReply || "")
        const re = /```pdf-highlights\s*([\s\S]*?)```/i
        const m = re.exec(txt)
        if (!m) return { cleanText: txt, highlights: [] }
        const cleanText = txt.replace(re, "").trim()
        let parsed = []
        try {
            const arr = JSON.parse(String(m[1] || "").trim())
            if (Array.isArray(arr)) parsed = arr
        } catch (e) { parsed = [] }
        const resolved = []
        const lim = Math.min(8, parsed.length)
        for (let i = 0; i < lim; i++) {
            const it = parsed[i]
            if (!it || !it.quote) continue
            const pg = Number(it.page || sideRoot.pdfPage || 0)
            const q = String(it.quote || "").trim()
            if (pg <= 0 || q.length < 3) continue
            const loc = (typeof store !== "undefined" && store && store.locatePdfQuote)
                ? store.locatePdfQuote(pg, q)
                : { found: false }
            resolved.push({
                id: Number(it.id || (i + 1)),
                page: pg,
                quote: q,
                note: String(it.note || "").trim(),
                found: !!(loc && loc.found),
                boxes: (loc && loc.boxes) ? win.toArray(loc.boxes) : [],
                rect: (loc && loc.rect) ? win.toArray(loc.rect) : []
            })
        }
        return { cleanText: cleanText, highlights: resolved }
    }
    function openBatchPinDialog(highlights) {
        const src = win.toArray(highlights)
        if (!src.length) return
        batchPinItems = src.map(h => ({
            id: h.id, page: h.page, quote: h.quote, note: h.note || "",
            boxes: h.boxes || [], rect: h.rect || [], found: !!h.found,
            checked: !sideRoot.isHighlightPinned(h.page, h.quote)
        }))
        batchPinColor = "yellow"
        pdfBatchPinPopup.open()
    }
    function commitBatchPins(insertIntoNote) {
        const path = win.dataSet.pdf?.path || ""
        if (!path) { win.notify("当前未打开 PDF"); return }
        const picked = batchPinItems.filter(it => !!it.checked)
        if (!picked.length) { win.notify("请至少勾选一条标注"); return }
        const mdLines = []
        for (let i = 0; i < picked.length; i++) {
            const it = picked[i]
            win.savePdfAnnotation(path, {
                page: it.page, boxes: it.boxes, rect: it.rect,
                quote: it.quote, note: it.note, color: batchPinColor
            })
            if (typeof reader !== "undefined" && reader && reader.removeAiTempHighlight) {
                reader.removeAiTempHighlight(it.id)
            }
            mdLines.push("- [P." + it.page + "] " + String(it.quote).replace(/\s+/g, " ").trim() + (it.note ? (" — " + it.note) : ""))
        }
        if (insertIntoNote) {
            const block = mdLines.join("\n")
            if (typeof editor !== "undefined" && editor && editor.pageOpen && editor.insertMarkdownText(block)) {
                win.notify("已保存 " + picked.length + " 条标注并写入当前笔记")
            } else {
                store.copyText(block)
                win.notify("已保存 " + picked.length + " 条标注并复制摘录")
            }
        } else {
            win.notify("已保存 " + picked.length + " 条持久 PDF 标注")
        }
        pdfBatchPinPopup.close()
    }
    property int streamMsgIndex: -1
    Connections {
        target: ai
        function onDailySummaryReady(dateStr, summary, fromCache, emptyDay) {
            if (dateStr !== sideRoot.activeDate) return
            sideRoot.summaryLoading = false
            sideRoot.summaryText = summary || ""
            sideRoot.summaryFromCache = !!fromCache
            sideRoot.summaryError = ""
        }
        function onAgentTraceUpdated(steps) {
            sideRoot.liveAgentSteps = steps || []
        }
        function onAiProfileUpdateProposed(prop) {
            if (!prop) return
            sideRoot.pendingProfileProposal = Object.assign({}, prop, { status: "pending", note: "" })
            const idx = sideRoot.streamMsgIndex
            if (idx >= 0 && idx < sideRoot.chatMessages.length) {
                const next = sideRoot.chatMessages.slice()
                next[idx] = Object.assign({}, next[idx], { profileProposal: sideRoot.pendingProfileProposal })
                sideRoot.chatMessages = next
            }
        }
        function onAiUiControlsSuggested(payload) {
            if (!payload) return
            const inc = win.toArray(payload.controls)
            if (!inc.length) return
            const cur = sideRoot.pendingUiControls ? win.toArray(sideRoot.pendingUiControls.controls) : []
            const merged = cur.slice()
            for (let i = 0; i < inc.length; i++) if (merged.indexOf(inc[i]) < 0) merged.push(inc[i])
            sideRoot.pendingUiControls = { controls: merged, note: String(payload.note || "拖动或点击即时生效") }
            const idx = sideRoot.streamMsgIndex
            if (idx >= 0 && idx < sideRoot.chatMessages.length) {
                const next = sideRoot.chatMessages.slice()
                next[idx] = Object.assign({}, next[idx], { uiControls: sideRoot.pendingUiControls })
                sideRoot.chatMessages = next
            }
        }
        function onChatStreamStarted() {
            if (typeof reader !== "undefined" && reader && reader.clearAiTempHighlights) {
                reader.clearAiTempHighlights()
            }
            const next = sideRoot.chatMessages.concat([{
                role: "ai", text: "", streaming: true, showRaw: false,
                agentSteps: [], traceOpen: false, pdfHighlights: []
            }])
            sideRoot.streamMsgIndex = next.length - 1
            sideRoot.chatMessages = next
            sideRoot.scrollChatBottom()
        }
        function onChatStreamDelta(displayText) {
            const idx = sideRoot.streamMsgIndex
            if (idx < 0 || idx >= sideRoot.chatMessages.length) return
            const next = sideRoot.chatMessages.slice()
            next[idx] = Object.assign({}, next[idx], { text: String(displayText || "") })
            sideRoot.chatMessages = next
            sideRoot.scrollChatBottom()
        }
        function onChatStreamHighlight(hl) {
            if (!hl) return
            const normHl = {
                id: Number(hl.id || 0),
                page: Number(hl.page || sideRoot.pdfPage || 0),
                quote: String(hl.quote || ""),
                note: String(hl.note || ""),
                found: !!hl.found,
                boxes: hl.boxes ? win.toArray(hl.boxes) : [],
                rect: hl.rect ? win.toArray(hl.rect) : []
            }
            if (normHl.found && typeof reader !== "undefined" && reader && reader.addAiTempHighlight) {
                reader.addAiTempHighlight(normHl, false)
            }
            const idx = sideRoot.streamMsgIndex
            if (idx >= 0 && idx < sideRoot.chatMessages.length) {
                const next = sideRoot.chatMessages.slice()
                const curList = win.toArray(next[idx].pdfHighlights).filter(x => Number(x.id) !== normHl.id)
                curList.push(normHl)
                next[idx] = Object.assign({}, next[idx], { pdfHighlights: curList })
                sideRoot.chatMessages = next
            }
        }
        function onChatReplyReady(reply, usage) {
            sideRoot.chatPending = false
            const steps = (usage && usage.agentSteps) ? win.toArray(usage.agentSteps) : sideRoot.liveAgentSteps.slice()
            const parsed = sideRoot.extractPdfHighlights(reply || "")
            const idx = sideRoot.streamMsgIndex
            if (idx >= 0 && idx < sideRoot.chatMessages.length) {
                const next = sideRoot.chatMessages.slice()
                const existingHls = win.toArray(next[idx].pdfHighlights)
                const usageHls = (usage && usage.pdfHighlights) ? win.toArray(usage.pdfHighlights).map(h => ({
                    id: Number(h.id || 0), page: Number(h.page || 0), quote: String(h.quote || ""),
                    note: String(h.note || ""), found: !!h.found,
                    boxes: h.boxes ? win.toArray(h.boxes) : [], rect: h.rect ? win.toArray(h.rect) : []
                })) : []
                const finalHls = existingHls.length ? existingHls : (usageHls.length ? usageHls : parsed.highlights)
                next[idx] = Object.assign({}, next[idx], {
                    text: parsed.cleanText, streaming: false, agentSteps: steps, pdfHighlights: finalHls,
                    profileProposal: next[idx].profileProposal || sideRoot.pendingProfileProposal,
                    uiControls: next[idx].uiControls || sideRoot.pendingUiControls
                })
                sideRoot.chatMessages = next
                sideRoot.streamMsgIndex = -1
            } else {
                const matched = parsed.highlights.filter(h => h.found)
                if (matched.length > 0 && typeof reader !== "undefined" && reader && reader.setAiTempHighlights) {
                    reader.setAiTempHighlights(matched)
                }
                sideRoot.chatMessages = sideRoot.chatMessages.concat([{
                    role: "ai", text: parsed.cleanText, streaming: false, showRaw: false, agentSteps: steps, traceOpen: false,
                    pdfHighlights: parsed.highlights,
                    profileProposal: sideRoot.pendingProfileProposal,
                    uiControls: sideRoot.pendingUiControls
                }])
            }
            sideRoot.pendingProfileProposal = null
            sideRoot.pendingUiControls = null
            sideRoot.liveAgentSteps = []
            sideRoot.scrollChatBottom()
        }
        function onPdfBreakdownProposalReady(propId, prop) {
            sideRoot.propRev++
            win.notify("已生成 PDF 模板拆卡提案，请核对后采纳")
        }
        function onFlashcardProposalReady(propId, prop) {
            sideRoot.propRev++
            win.notify("已生成 " + (prop?.count || "") + " 张闪卡提案，请核对后采纳")
        }
        function onDocumentAuditReady(report) {
            sideRoot.auditPending = false
            sideRoot.lastAuditReport = report || null
            sideRoot.propRev++
            sideRoot.selectAllPendingProposals(true)
            win.notify("Nyx 文档体检完成，已生成 " + ((report?.proposalIds || []).length) + " 条待核对提案")
        }
        function onAiFailed(msg) {
            if (sideRoot.summaryLoading) {
                sideRoot.summaryLoading = false
                sideRoot.summaryError = msg || "请求失败"
            }
            if (sideRoot.auditPending) {
                sideRoot.auditPending = false
                win.notify(msg || "文档体检失败")
            }
            if (sideRoot.chatPending) {
                sideRoot.chatPending = false
                sideRoot.liveAgentSteps = []
                const idx = sideRoot.streamMsgIndex
                if (idx >= 0 && idx < sideRoot.chatMessages.length) {
                    const next = sideRoot.chatMessages.slice()
                    next[idx] = Object.assign({}, next[idx], { text: "⚠ " + (msg || "请求失败"), streaming: false })
                    sideRoot.chatMessages = next
                    sideRoot.streamMsgIndex = -1
                } else {
                    sideRoot.chatMessages = sideRoot.chatMessages.concat([{ role: "ai", text: "⚠ " + (msg || "请求失败"), streaming: false, showRaw: false, agentSteps: [] }])
                }
                sideRoot.scrollChatBottom()
            }
        }
    }

    // 供主画布/长条列表的 PointerHandler 查询是否位于本侧栏上，彻底阻止点透与抢拖
    function hitTestScene(scenePos) {
        if (!visible || !scenePos || inPdfWindow) return false
        const target = expanded ? panel : edgeRail
        if (!target || !target.visible) return false
        const pt = sideRoot.mapFromItem(null, scenePos.x, scenePos.y)
        return pt.x >= target.x && pt.x <= target.x + target.width &&
               pt.y >= target.y && pt.y <= target.y + target.height
    }

    // 拖动标题栏时的磁吸预览条
    Rectangle {
        visible: sideRoot.draggingPanel && sideRoot.snapTarget !== "" && sideRoot.canDock
        x: sideRoot.snapTarget === "left" ? sideRoot.hostRail : (sideRoot.width - sideRoot.effectiveDockWidth)
        y: sideRoot.hostTopInset
        width: sideRoot.effectiveDockWidth
        height: Math.max(100, sideRoot.height - sideRoot.hostTopInset)
        color: Qt.alpha("#3b82f6", win.dark ? 0.14 : 0.1)
        border.width: 2
        border.color: "#3b82f6"
        z: 1
    }

    // 收起态：独立的 AI 贴边按钮（上下拖动、跨中线换边，视觉同步算子徽记与色调）
    Rectangle {
        id: edgeRail
        visible: false
        x: sideRoot.edgeSide === "left" ? sideRoot.hostRail : (sideRoot.width - width)
        y: Math.max(win.bar + 12, Math.min(sideRoot.height - height - 12, sideRoot.edgeY))
        width: 40
        height: 62
        radius: 10
        readonly property color railTone: ai.injectionTier === 0 ? win.muted : sideRoot.tierColor
        color: ai.injectionTier === 0
            ? win.soft
            : Qt.tint(win.surface, Qt.alpha(railTone, win.dark ? 0.14 : 0.08))
        border.width: 1
        border.color: ai.busy ? railTone : (ai.configured ? Qt.alpha(railTone, 0.72) : win.writerLine)
        Shade { blur: 16; rise: 4; strength: win.dark ? 0.34 : 0.14 }

        // 输入屏障：阻止悬停、点击与滚轮穿透到后方内容
        MouseArea {
            anchors.fill: parent
            hoverEnabled: true
            acceptedButtons: Qt.AllButtons
            preventStealing: true
            onWheel: e => { e.accepted = true }
        }

        // 遮平贴边一侧圆角
        Rectangle {
            width: 10; height: parent.height
            x: sideRoot.edgeSide === "left" ? 0 : (parent.width - 10)
            color: parent.color
            Rectangle {
                width: 1; height: parent.height
                x: sideRoot.edgeSide === "left" ? 0 : (parent.width - 1)
                color: edgeRail.border.color
            }
        }

        // 呼吸提示圈
        Rectangle {
            anchors.centerIn: parent
            width: 46; height: 68; radius: 12
            color: "transparent"
            border.width: 1.5; border.color: edgeRail.railTone
            visible: ai.busy
            opacity: 0.65
            SequentialAnimation on opacity {
                running: ai.busy && !win.reduced
                loops: Animation.Infinite
                NumberAnimation { from: 0.85; to: 0.15; duration: 720; easing.type: Easing.InOutSine }
                NumberAnimation { from: 0.15; to: 0.85; duration: 720; easing.type: Easing.InOutSine }
            }
        }

        Column {
            anchors.fill: parent
            anchors.topMargin: 5
            anchors.bottomMargin: 5
            spacing: 2

            Item {
                width: parent.width; height: 11
                Glyph {
                    anchors.centerIn: parent
                    symbol: "drag"; width: 11; height: 11; tint: win.muted; opacity: 0.65
                }
            }
            Item {
                width: parent.width; height: 22
                OperatorEmblem {
                    anchors.centerIn: parent
                    size: 19
                    tier: ai.injectionTier
                    strokeColor: edgeRail.railTone
                }
            }
            Text {
                anchors.horizontalCenter: parent.horizontalCenter
                text: ai.injectionTier > 0 ? OpMeta.info(ai.injectionTier).code : "AI"
                font.pixelSize: 8
                font.bold: true
                font.letterSpacing: 0.5
                color: edgeRail.railTone
                textFormat: Text.PlainText
            }
        }

        Rectangle {
            visible: sideRoot.todayItems.length > 0
            anchors.left: sideRoot.edgeSide === "right" ? parent.left : undefined
            anchors.right: sideRoot.edgeSide === "left" ? parent.right : undefined
            anchors.leftMargin: -6
            anchors.rightMargin: -6
            anchors.top: parent.top; anchors.topMargin: -5
            height: 16; width: Math.max(16, aiBadge.implicitWidth + 8); radius: 8
            color: "#2563eb"
            border.width: 1.5; border.color: win.dark ? "#1b1d1b" : "#ffffff"
            Text {
                id: aiBadge; anchors.centerIn: parent
                text: sideRoot.todayItems.length > 99 ? "99+" : String(sideRoot.todayItems.length)
                font.pixelSize: 9; font.bold: true; color: "#ffffff"; textFormat: Text.PlainText
            }
        }

        MouseArea {
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: pressed ? Qt.ClosedHandCursor : Qt.PointingHandCursor
            property real startX: 0
            property real startY: 0
            property real origY: 0
            property bool dragged: false
            onPressed: m => {
                const p = mapToItem(sideRoot, m.x, m.y)
                startX = p.x; startY = p.y; origY = sideRoot.edgeY; dragged = false
            }
            onPositionChanged: m => {
                if (!pressed) return
                const p = mapToItem(sideRoot, m.x, m.y)
                if (!dragged && Math.hypot(p.x - startX, p.y - startY) < 5) return
                dragged = true
                sideRoot.edgeY = Math.max(win.bar + 12, Math.min(sideRoot.height - edgeRail.height - 12, origY + (p.y - startY)))
                if (p.x < sideRoot.width * 0.35 && sideRoot.edgeSide !== "left") sideRoot.edgeSide = "left"
                else if (p.x > sideRoot.width * 0.65 && sideRoot.edgeSide !== "right") sideRoot.edgeSide = "right"
            }
            onReleased: {
                if (dragged) {
                    prefs.aiEdgeY = sideRoot.edgeY
                    prefs.aiEdgeSide = sideRoot.edgeSide
                    if (sideRoot.dockMode !== "float") {
                        sideRoot.dockMode = sideRoot.edgeSide
                        prefs.aiDockMode = sideRoot.edgeSide
                    }
                } else {
                    sideRoot.openTab(sideRoot.activeTab)
                }
                dragged = false
            }
        }
    }

    // 展开态：可拖动、可停靠（左/右/悬浮）、最高鼠标优先级的 AI 面板
    Rectangle {
        id: panel
        objectName: "aiPanel"
        visible: sideRoot.expanded
        z: 2
        readonly property bool isFloating: sideRoot.draggingPanel || sideRoot.resolvedMode === "float"

        x: sideRoot.draggingPanel
            ? sideRoot.dragPanelX
            : (sideRoot.resolvedMode === "left"
                ? sideRoot.hostRail
                : (sideRoot.resolvedMode === "right"
                    ? (sideRoot.width - width)
                    : Math.max(8, Math.min(sideRoot.width - width - 8, sideRoot.floatX))))
        y: sideRoot.draggingPanel
            ? sideRoot.dragPanelY
            : (isFloating
                ? Math.max(win.bar + 6, Math.min(sideRoot.height - height - 8, sideRoot.floatY))
                : sideRoot.hostTopInset)
        width: isFloating
            ? Math.min(Math.max(320, sideRoot.width - 24), sideRoot.floatW)
            : sideRoot.effectiveDockWidth
        height: isFloating
            ? Math.min(Math.max(340, sideRoot.height - win.bar - 16), sideRoot.floatH)
            : Math.max(200, sideRoot.height - sideRoot.hostTopInset)

        radius: isFloating ? 12 : 0
        color: win.surface
        border.width: isFloating ? 1 : 0
        border.color: win.syncedLineAt(panel.x)
        Shade { visible: panel.isFloating; blur: 24; rise: 6; strength: win.dark ? 0.36 : 0.16 }

        // 第一子节点：全覆盖鼠标/滚轮/PointerHandler 输入屏障，彻底杜绝误触或穿透后方画布/卡片
        MouseArea {
            anchors.fill: parent
            z: 0
            hoverEnabled: true
            acceptedButtons: Qt.AllButtons
            preventStealing: true
            onPressed: m => { win.frontSidebar = "ai"; m.accepted = true }
            onWheel: e => { e.accepted = true }
            HoverHandler { blocking: true }
            WheelHandler {
                acceptedDevices: PointerDevice.AllDevices
                onWheel: e => { e.accepted = true }
            }
        }

        // 停靠态单边分隔线
        Rectangle {
            visible: !panel.isFloating && sideRoot.resolvedMode === "right"
            x: 0; y: 0; width: 1; height: parent.height; color: win.syncedLineAt(panel.x); z: 1
        }
        Rectangle {
            visible: !panel.isFloating && sideRoot.resolvedMode === "left"
            x: parent.width - 1; y: 0; width: 1; height: parent.height; color: win.line; z: 1
        }

        ColumnLayout {
            anchors.fill: parent
            anchors.leftMargin: 10
            anchors.rightMargin: 10
            anchors.topMargin: 8
            anchors.bottomMargin: 10
            spacing: 7
            z: 1

            // 顶栏：左侧标题区可自由拖动（与右侧按钮互不遮挡），显式锁定高度消除“大额头”
            RowLayout {
                Layout.fillWidth: true
                Layout.fillHeight: false
                Layout.minimumHeight: 26
                Layout.preferredHeight: 26
                Layout.maximumHeight: 26
                spacing: 4

                Item {
                    Layout.fillWidth: true
                    Layout.fillHeight: true

                    RowLayout {
                        anchors.fill: parent
                        spacing: 5

                        Glyph {
                            symbol: "drag"
                            width: 14; height: 14
                            Layout.preferredWidth: 14; Layout.preferredHeight: 14
                            tint: win.muted; opacity: 0.75
                        }
                        OperatorEmblem {
                            Layout.preferredWidth: 16; Layout.preferredHeight: 16
                            size: 16; tier: ai.injectionTier
                            strokeColor: sideRoot.tierColor
                        }
                        Text {
                            Layout.fillWidth: true
                            text: OpMeta.info(ai.injectionTier).name + " · " + OpMeta.info(ai.injectionTier).zhRole
                            font.pixelSize: 13; font.bold: true; color: win.ink
                            elide: Text.ElideRight; textFormat: Text.PlainText
                        }
                    }

                    MouseArea {
                        id: headerDrag
                        anchors.fill: parent
                        hoverEnabled: true
                        acceptedButtons: Qt.LeftButton
                        preventStealing: true
                        cursorShape: sideRoot.draggingPanel ? Qt.ClosedHandCursor : Qt.OpenHandCursor
                        property real grabX: 0
                        property real grabY: 0
                        property real startScreenX: 0
                        property real startScreenY: 0
                        property real startPanelX: 0
                        property real startPanelY: 0
                        property bool moved: false
                        onPressed: m => {
                            m.accepted = true
                            win.frontSidebar = "ai"
                            const pt = sideRoot.mapFromItem(headerDrag, m.x, m.y)
                            startScreenX = pt.x
                            startScreenY = pt.y
                            startPanelX = panel.x
                            startPanelY = panel.y
                            grabX = pt.x - panel.x
                            grabY = pt.y - panel.y
                            moved = false
                        }
                        onPositionChanged: m => {
                            if (!pressed) return
                            m.accepted = true
                            const pt = sideRoot.mapFromItem(headerDrag, m.x, m.y)
                            if (!moved && Math.hypot(pt.x - startScreenX, pt.y - startScreenY) < 6) return
                            if (!moved) {
                                moved = true
                                sideRoot.draggingPanel = true
                                sideRoot.dragPanelX = startPanelX
                                sideRoot.dragPanelY = startPanelY
                            }
                            const curW = panel.width
                            const curH = panel.height
                            sideRoot.dragPanelX = Math.max(4, Math.min(sideRoot.width - curW - 4, pt.x - grabX))
                            sideRoot.dragPanelY = Math.max(win.bar + 2, Math.min(sideRoot.height - Math.min(curH, 120), pt.y - grabY))
                            if (sideRoot.canDock && sideRoot.dragPanelX < sideRoot.hostRail + 48) {
                                sideRoot.snapTarget = "left"
                            } else if (sideRoot.canDock && sideRoot.dragPanelX + curW > sideRoot.width - 48) {
                                sideRoot.snapTarget = "right"
                            } else {
                                sideRoot.snapTarget = ""
                            }
                        }
                        onReleased: {
                            if (moved) {
                                const snap = sideRoot.snapTarget
                                const fx = sideRoot.dragPanelX
                                const fy = sideRoot.dragPanelY
                                sideRoot.draggingPanel = false
                                sideRoot.snapTarget = ""
                                if (snap === "left" || snap === "right") {
                                    sideRoot.setDockMode(snap)
                                } else {
                                    sideRoot.floatX = fx
                                    sideRoot.floatY = fy
                                    prefs.aiFloatX = fx
                                    prefs.aiFloatY = fy
                                    sideRoot.setDockMode("float")
                                }
                            }
                            moved = false
                        }
                        onCanceled: {
                            sideRoot.draggingPanel = false
                            sideRoot.snapTarget = ""
                            moved = false
                        }
                    }
                }

                Tool {
                    Layout.preferredWidth: 24; Layout.preferredHeight: 24
                    size: 11; inset: 2; text: "⇤"
                    hint: "停靠左侧"
                    enabled: sideRoot.canDock
                    fill: sideRoot.resolvedMode === "left" ? Qt.alpha("#3b82f6", 0.16) : "transparent"
                    tint: sideRoot.resolvedMode === "left" ? "#3b82f6" : win.muted
                    onClicked: sideRoot.setDockMode("left")
                }
                Tool {
                    Layout.preferredWidth: 24; Layout.preferredHeight: 24
                    size: 11; inset: 2; symbol: "window"
                    hint: "悬浮窗口"
                    fill: sideRoot.resolvedMode === "float" ? Qt.alpha("#3b82f6", 0.16) : "transparent"
                    tint: sideRoot.resolvedMode === "float" ? "#3b82f6" : win.muted
                    onClicked: sideRoot.setDockMode("float")
                }
                Tool {
                    Layout.preferredWidth: 24; Layout.preferredHeight: 24
                    size: 11; inset: 2; text: "⇥"
                    hint: "停靠右侧"
                    enabled: sideRoot.canDock
                    fill: sideRoot.resolvedMode === "right" ? Qt.alpha("#3b82f6", 0.16) : "transparent"
                    tint: sideRoot.resolvedMode === "right" ? "#3b82f6" : win.muted
                    onClicked: sideRoot.setDockMode("right")
                }
                Tool {
                    Layout.preferredWidth: 24; Layout.preferredHeight: 24
                    inset: 4; symbol: "settings"; tint: win.muted
                    hint: "配置 AI 接口（DeepSeek / OpenAI / Gemini / 通义千问 / Ollama 等）"
                    onClicked: win.openAiSettings()
                }
                Tool {
                    Layout.preferredWidth: 24; Layout.preferredHeight: 24
                    inset: 4; symbol: "close"; tint: win.muted
                    hint: "收起 AI 助手 (Ctrl+Shift+A)"
                    onClicked: sideRoot.expanded = false
                }
            }

            // 3 个 AI 页签：快捷问答 / 今日总结 / 提案
            Rectangle {
                Layout.fillWidth: true
                Layout.preferredHeight: 30
                radius: 8; color: win.soft
                RowLayout {
                    anchors.fill: parent; anchors.margins: 2; spacing: 2
                    Tool {
                        Layout.fillWidth: true; Layout.fillHeight: true; size: 12; inset: 4
                        text: "问答"
                        fill: sideRoot.activeTab === 0 ? win.surface : "transparent"
                        tint: sideRoot.activeTab === 0 ? sideRoot.tierColor : win.muted
                        onClicked: sideRoot.activeTab = 0
                    }
                    Tool {
                        Layout.fillWidth: true; Layout.fillHeight: true; size: 12; inset: 4
                        text: "总结 (" + sideRoot.dayItems.length + ")"
                        fill: sideRoot.activeTab === 1 ? win.surface : "transparent"
                        tint: sideRoot.activeTab === 1 ? sideRoot.tierColor : win.muted
                        onClicked: sideRoot.activeTab = 1
                    }
                    Tool {
                        Layout.fillWidth: true; Layout.fillHeight: true; size: 12; inset: 4
                        text: sideRoot.pendingProposalCount > 0 ? ("提案 (" + sideRoot.pendingProposalCount + ")") : "提案"
                        fill: sideRoot.activeTab === 2 ? win.surface : "transparent"
                        tint: sideRoot.activeTab === 2 ? sideRoot.tierColor : win.muted
                        onClicked: { sideRoot.activeTab = 2; sideRoot.propRev++ }
                    }
                }
            }

            // Tab 0: 快捷问答（实时读取 PDF 当前页 + 选区 + 笔记上下文）
            ColumnLayout {
                visible: sideRoot.activeTab === 0
                Layout.fillWidth: true
                Layout.fillHeight: true
                spacing: 7

                // 上下文条 + 实时 PDF 开关胶囊
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 5
                    Tool {
                        visible: sideRoot.pdfOpen
                        Layout.preferredHeight: 22
                        size: 11; inset: 7; symbol: "pdf"
                        text: "PDF P." + sideRoot.pdfPage + "/" + sideRoot.pdfCount
                            + (sideRoot.pdfSelectedText.length > 0
                                ? (" · 已选" + sideRoot.pdfSelectedText.length + "字")
                                : (sideRoot.pdfMeta.charCount === 0 ? " · 扫描页" : ""))
                        fill: sideRoot.includePdf ? (win.dark ? "#1e3a5f" : "#dbeafe") : win.soft
                        tint: sideRoot.includePdf ? (win.dark ? "#93c5fd" : "#1d4ed8") : win.muted
                        hint: sideRoot.includePdf ? "AI 正在实时读取 PDF 当前页与选区（点击关闭）" : "点击让 AI 实时读取 PDF 当前页与选区"
                        onClicked: sideRoot.toggleIncludePdf()
                    }
                    Text {
                        Layout.fillWidth: true
                        elide: Text.ElideRight; textFormat: Text.PlainText
                        font.pixelSize: 11; color: win.muted
                        text: (sideRoot.pdfOpen ? "" : (sideRoot.dateLabel + " " + sideRoot.dayItems.length + " 条"))
                            + ((typeof editor !== "undefined" && editor && editor.pageOpen) ? (sideRoot.pdfOpen ? "当前碎片 + 全库" : " + 当前碎片 + 全库") : (sideRoot.pdfOpen ? "全库检索" : " + 全库检索"))
                    }
                    Tool {
                        visible: sideRoot.chatMessages.length > 0
                        Layout.preferredHeight: 22; size: 11; inset: 6
                        text: "清空"; tint: win.muted
                        onClicked: sideRoot.chatMessages = []
                    }
                }

                Flickable {
                    id: chatFlick
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    clip: true; boundsBehavior: Flickable.StopAtBounds
                    contentWidth: width
                    contentHeight: chatCol.implicitHeight + 8
                    ScrollBar.vertical: ScrollBar { width: 5 }

                    Column {
                        id: chatCol
                        width: Math.max(40, chatFlick.width - 8)
                        spacing: 9

                        // 空状态引导与快捷提问
                        Column {
                            visible: sideRoot.chatMessages.length === 0
                            width: parent.width
                            topPadding: 14; spacing: 10

                            Text {
                                width: parent.width; wrapMode: Text.Wrap; textFormat: Text.PlainText
                                horizontalAlignment: Text.AlignHCenter
                                font.pixelSize: 12; color: win.muted
                                text: ai.configured
                                    ? (sideRoot.pdfOpen
                                        ? "已连接 PDF 阅读器，实时读取当前页与选区。\n回答支持 [[双链]]、LaTeX 公式、代码高亮与表格。"
                                        : "回答自动支持 [[双链]] 跳转、LaTeX 公式、代码高亮与表格。")
                                    : "未配置 API 时全部本地功能均可离线使用；点右上角齿轮可接入 DeepSeek / OpenAI / Gemini / Ollama 等"
                            }
                            Flow {
                                visible: ai.configured
                                width: parent.width; spacing: 6
                                Tool {
                                    visible: sideRoot.pdfOpen && sideRoot.pdfSelectedText.length > 0
                                    height: 26; size: 11; inset: 10
                                    fill: win.dark ? "#1e3a5f" : "#dbeafe"
                                    tint: win.dark ? "#93c5fd" : "#1d4ed8"
                                    text: "解释当前选中的 PDF 段落"
                                    onClicked: sideRoot.askAboutPdfSelection(sideRoot.pdfSelectedText, sideRoot.pdfPage)
                                }
                                Tool {
                                    visible: sideRoot.pdfOpen
                                    height: 26; size: 11; inset: 10
                                    fill: win.soft; tint: win.link
                                    text: "总结当前 PDF 第 " + sideRoot.pdfPage + " 页要点"
                                    onClicked: sideRoot.sendPrompt("请总结当前 PDF 第 " + sideRoot.pdfPage + " 页的核心要点，并用 [[双链]] 关联我笔记库中相关的概念。", "", undefined)
                                }
                                Tool {
                                    visible: sideRoot.pdfOpen
                                    height: 26; size: 11; inset: 10
                                    fill: win.soft; tint: win.link
                                    text: "结合已有笔记梳理本页公式与双链"
                                    onClicked: sideRoot.sendPrompt(text, "", undefined)
                                }
                                Tool {
                                    height: 26; size: 11; inset: 10
                                    fill: win.soft; tint: win.link
                                    text: "总结今天学了哪些核心概念"
                                    onClicked: sideRoot.sendPrompt(text, "", undefined)
                                }
                                Tool {
                                    visible: typeof editor !== "undefined" && editor && editor.pageOpen
                                    height: 26; size: 11; inset: 10
                                    fill: win.soft; tint: win.link
                                    text: "梳理当前碎片的重点与公式"
                                    onClicked: sideRoot.sendPrompt(text, "", undefined)
                                }
                            }
                        }

                        Repeater {
                            model: sideRoot.chatMessages
                            delegate: Item {
                                width: chatCol.width
                                readonly property bool isUser: modelData.role === "user"
                                readonly property bool isError: !isUser && String(modelData.text || "").indexOf("⚠") === 0
                                height: isUser ? userBubble.height : aiBubble.height

                                Rectangle {
                                    id: userBubble
                                    visible: isUser
                                    width: Math.min(chatCol.width - 28, Math.max(48, userMsgText.implicitWidth + 20))
                                    height: userMsgText.implicitHeight + 14
                                    x: chatCol.width - width
                                    radius: 10
                                    color: win.dark ? "#1e3a8a" : "#dbeafe"
                                    TextEdit {
                                        id: userMsgText
                                        x: 10; y: 7
                                        width: Math.min(chatCol.width - 48, implicitWidth)
                                        readOnly: true; selectByMouse: true
                                        wrapMode: TextEdit.Wrap; textFormat: TextEdit.PlainText
                                        font.pixelSize: 13
                                        color: win.ink
                                        text: String(modelData.text || "")
                                    }
                                }

                                Rectangle {
                                    id: aiBubble
                                    visible: !isUser
                                    width: chatCol.width
                                    height: aiInnerCol.implicitHeight + 16
                                    radius: 10
                                    color: isError ? (win.dark ? "#3b1d1d" : "#fef2f2") : win.soft
                                    border.width: 1
                                    border.color: isError ? (win.dark ? "#7f1d1d" : "#fecaca") : win.writerLine

                                    Rectangle {
                                        visible: !isError
                                        width: 3; height: parent.height - 12; y: 6; x: 1; radius: 2
                                        color: sideRoot.tierColor
                                    }

                                    Column {
                                        id: aiInnerCol
                                        x: 11; y: 8
                                        width: Math.max(20, parent.width - 20)
                                        spacing: 7

                                        // Collapsible minimalist geometric Agent Trace strip (Athena / Nyx)
                                        Column {
                                            visible: !isError && win.toArray(modelData.agentSteps).length > 0
                                            width: parent.width; spacing: 4
                                            Tool {
                                                width: parent.width; aligned: true; height: 22; size: 10; inset: 5
                                                tint: sideRoot.tierColor
                                                fill: Qt.alpha(sideRoot.tierColor, win.dark ? 0.14 : 0.08)
                                                text: (modelData.traceOpen ? "▾ " : "▸ ") + "◇ 已执行 " + (modelData.agentSteps ? modelData.agentSteps.length : 0) + " 步本地工具检索与核对"
                                                onClicked: {
                                                    const next = sideRoot.chatMessages.slice()
                                                    next[index] = Object.assign({}, next[index], { traceOpen: !next[index].traceOpen })
                                                    sideRoot.chatMessages = next
                                                }
                                            }
                                            Column {
                                                visible: !!modelData.traceOpen
                                                width: parent.width; leftPadding: 8; spacing: 2
                                                Repeater {
                                                    model: modelData.agentSteps || []
                                                    Text {
                                                        width: parent.width - 8; wrapMode: Text.Wrap; textFormat: Text.PlainText
                                                        font.pixelSize: 10; color: win.muted
                                                        text: "· " + (modelData.label || "") + (modelData.detail ? (" — " + modelData.detail) : "")
                                                    }
                                                }
                                            }
                                        }

                                        AiRichText {
                                            id: richMsg
                                            visible: !modelData.showRaw && !isError
                                            width: parent.width
                                            rawText: visible ? String(modelData.text || "") : ""
                                            fontSize: 13
                                            ink: win.ink
                                            dataRev: sideRoot.dataRev
                                        }

                                        TextEdit {
                                            visible: !!modelData.showRaw || isError
                                            width: parent.width
                                            readOnly: true; selectByMouse: true
                                            wrapMode: TextEdit.Wrap; textFormat: TextEdit.PlainText
                                            font.family: modelData.showRaw ? "Consolas" : win.font.family
                                            font.pixelSize: modelData.showRaw ? 12 : 13
                                            color: isError ? (win.dark ? "#fca5a5" : "#b91c1c") : win.ink
                                            text: String(modelData.text || "")
                                        }

                                        Column {
                                            visible: false
                                            width: parent.width; spacing: 4
                                            Text {
                                                font.pixelSize: 10; font.bold: true; color: win.dark ? "#93c5fd" : "#1d4ed8"
                                                text: "PDF 原文引用（悬停/点击定位 · 📌 可选固化）"
                                            }
                                            Repeater {
                                                model: !isError ? win.toArray(modelData.pdfHighlights) : []
                                                RowLayout {
                                                    id: hlRow
                                                    width: aiInnerCol.width; spacing: 4
                                                    readonly property var hl: modelData
                                                    readonly property bool pinned: sideRoot.isHighlightPinned(hl.page, hl.quote)
                                                    Tool {
                                                        Layout.fillWidth: true; Layout.preferredHeight: 24; size: 11; inset: 6; aligned: true; steady: true
                                                        fill: hl.found ? (win.dark ? "#172554" : "#eff6ff") : win.surface
                                                        tint: hl.found ? (win.dark ? "#93c5fd" : "#1d4ed8") : win.muted
                                                        text: "[P." + hl.page + " · " + sideRoot.circledNum(hl.id) + "] " + (hl.note || String(hl.quote || "").slice(0, 26))
                                                        hint: hl.found ? ("原文：" + hl.quote + "\n点击跳转到 PDF 对应句子并聚光") : ("未在页内精确匹配到：" + hl.quote)
                                                        HoverHandler {
                                                            onHoveredChanged: if (hovered && hlRow.hl.found && typeof reader !== "undefined" && reader) reader.spotlightAiHighlight(hlRow.hl.id, false)
                                                        }
                                                        onClicked: if (hlRow.hl.found && typeof reader !== "undefined" && reader) reader.spotlightAiHighlight(hlRow.hl.id, true)
                                                    }
                                                    Tool {
                                                        Layout.preferredHeight: 24; size: 10; inset: 6; steady: true
                                                        text: hlRow.pinned ? "✓ 已标" : "📌"
                                                        tint: hlRow.pinned ? (win.dark ? "#4ade80" : "#15803d") : (win.dark ? "#fbbf24" : "#b45309")
                                                        fill: hlRow.pinned ? (win.dark ? "#143322" : "#dcfce7") : (win.dark ? "#422c0c" : "#fef3c7")
                                                        hint: hlRow.pinned ? "已保存为持久划词标注" : "勾选保存为持久 PDF 标注并可编辑批注"
                                                        onClicked: if (typeof reader !== "undefined" && reader) reader.openPinEditor(hlRow.hl, false)
                                                    }
                                                }
                                            }
                                        }

                                        // Inline Live Preference Control Bar (e.g. font size, theme, temperature, cosine threshold)
                                        Rectangle {
                                            readonly property var ctrlList: (!isError && modelData.uiControls) ? win.toArray(modelData.uiControls.controls) : []
                                            visible: ctrlList.length > 0
                                            width: parent.width
                                            implicitHeight: ctrlBarCol.implicitHeight + 16
                                            height: implicitHeight
                                            radius: 8
                                            color: win.dark ? "#17202b" : "#f3f6fb"
                                            border.width: 1
                                            border.color: Qt.alpha(win.accent, 0.35)

                                            Column {
                                                id: ctrlBarCol
                                                x: 10; y: 8; width: parent.width - 20; spacing: 7
                                                RowLayout {
                                                    width: parent.width; spacing: 6
                                                    Text { Layout.fillWidth: true; font.pixelSize: 11; font.bold: true; color: win.accent; text: "✦ 快捷调节 · 即时生效" }
                                                    Tool {
                                                        height: 20; size: 10; inset: 6; steady: true; text: "全部设置 ↗"
                                                        fill: "transparent"; tint: win.muted
                                                        onClicked: { optionsPage.tab = 14; optionsPage.open() }
                                                    }
                                                }
                                                Repeater {
                                                    model: parent.parent.ctrlList
                                                    Item {
                                                        id: ctrlItem
                                                        width: ctrlBarCol.width
                                                        readonly property string key: String(modelData)
                                                        readonly property bool isToggle: key === "dark" || key === "sidebarPinned" || key === "continuous" || key === "autoLinkSuggest"
                                                        height: isToggle ? 26 : 36
                                                        RowLayout {
                                                            anchors.fill: parent; spacing: 8
                                                            Text {
                                                                Layout.preferredWidth: 88
                                                                font.pixelSize: 11; color: win.ink; elide: Text.ElideRight; textFormat: Text.PlainText
                                                                text: ctrlItem.key === "fontSize" ? "字体大小"
                                                                    : ctrlItem.key === "dark" ? "主题外观"
                                                                    : ctrlItem.key === "spacingScale" ? "画布间距"
                                                                    : ctrlItem.key === "sidebarPinned" ? "左侧栏"
                                                                    : ctrlItem.key === "continuous" ? "PDF 滚动"
                                                                    : ctrlItem.key === "autoLinkSuggest" ? "疑似双链"
                                                                    : ctrlItem.key === "graphFisheyeStrength" ? "鱼眼幅度"
                                                                    : ctrlItem.key === "graphMouseInfluence" ? "鼠标随动"
                                                                    : ctrlItem.key === "aiTemperature" ? "创造温度"
                                                                    : ctrlItem.key === "aiRagCosineThreshold" ? "相似度门槛"
                                                                    : ctrlItem.key === "aiRagTopK" ? "召回 Top-K" : ctrlItem.key
                                                            }
                                                            Slider {
                                                                visible: !ctrlItem.isToggle
                                                                Layout.fillWidth: true
                                                                from: ctrlItem.key === "fontSize" ? 12
                                                                    : ctrlItem.key === "spacingScale" ? 0.7
                                                                    : ctrlItem.key === "graphFisheyeStrength" ? 0
                                                                    : ctrlItem.key === "graphMouseInfluence" ? 0
                                                                    : ctrlItem.key === "aiTemperature" ? 0
                                                                    : ctrlItem.key === "aiRagCosineThreshold" ? 0.40 : 0
                                                                to: ctrlItem.key === "fontSize" ? 30
                                                                    : ctrlItem.key === "spacingScale" ? 2.2
                                                                    : ctrlItem.key === "graphFisheyeStrength" ? 0.6
                                                                    : ctrlItem.key === "graphMouseInfluence" ? 1.0
                                                                    : ctrlItem.key === "aiTemperature" ? 0.9
                                                                    : ctrlItem.key === "aiRagCosineThreshold" ? 0.75 : 8
                                                                stepSize: ctrlItem.key === "fontSize" || ctrlItem.key === "aiRagTopK" ? 1
                                                                    : (ctrlItem.key === "graphFisheyeStrength" || ctrlItem.key === "aiRagCosineThreshold") ? 0.02 : 0.05
                                                                value: ctrlItem.key === "fontSize" ? prefs.fontSize
                                                                    : ctrlItem.key === "spacingScale" ? prefs.spacingScale
                                                                    : ctrlItem.key === "graphFisheyeStrength" ? prefs.graphFisheyeStrength
                                                                    : ctrlItem.key === "graphMouseInfluence" ? prefs.graphMouseInfluence
                                                                    : ctrlItem.key === "aiTemperature" ? Number(ai.effectiveProfile?.temperature ?? 0.35)
                                                                    : ctrlItem.key === "aiRagCosineThreshold" ? Number(ai.effectiveProfile?.ragCosineThreshold ?? 0.56)
                                                                    : Number(ai.effectiveProfile?.ragTopK ?? 4)
                                                                onMoved: {
                                                                    if (ctrlItem.key === "fontSize") prefs.fontSize = Math.round(value)
                                                                    else if (ctrlItem.key === "spacingScale") prefs.spacingScale = Math.round(value * 100) / 100
                                                                    else if (ctrlItem.key === "graphFisheyeStrength") prefs.graphFisheyeStrength = Math.round(value * 100) / 100
                                                                    else if (ctrlItem.key === "graphMouseInfluence") prefs.graphMouseInfluence = Math.round(value * 100) / 100
                                                                    else if (ctrlItem.key === "aiTemperature") ai.applyProfilePatch({ temperature: Math.round(value * 100) / 100, presetId: "custom" }, "auto")
                                                                    else if (ctrlItem.key === "aiRagCosineThreshold") ai.applyProfilePatch({ ragCosineThreshold: Math.round(value * 100) / 100, presetId: "custom" }, "auto")
                                                                    else if (ctrlItem.key === "aiRagTopK") ai.applyProfilePatch({ ragTopK: Math.round(value), presetId: "custom" }, "auto")
                                                                }
                                                            }
                                                            Text {
                                                                visible: !ctrlItem.isToggle
                                                                Layout.preferredWidth: 44; horizontalAlignment: Text.AlignRight
                                                                font.pixelSize: 11; color: win.accent; textFormat: Text.PlainText
                                                                text: ctrlItem.key === "fontSize" ? (prefs.fontSize + "px")
                                                                    : ctrlItem.key === "spacingScale" ? Number(prefs.spacingScale).toFixed(2)
                                                                    : ctrlItem.key === "graphFisheyeStrength" ? Number(prefs.graphFisheyeStrength).toFixed(2)
                                                                    : ctrlItem.key === "graphMouseInfluence" ? Number(prefs.graphMouseInfluence).toFixed(2)
                                                                    : ctrlItem.key === "aiTemperature" ? Number(ai.effectiveProfile?.temperature ?? 0.35).toFixed(2)
                                                                    : ctrlItem.key === "aiRagCosineThreshold" ? Number(ai.effectiveProfile?.ragCosineThreshold ?? 0.56).toFixed(2)
                                                                    : String(ai.effectiveProfile?.ragTopK ?? 4)
                                                            }
                                                            Tool {
                                                                visible: ctrlItem.isToggle
                                                                height: 22; size: 11; inset: 9; steady: true
                                                                fill: Qt.alpha(win.accent, win.dark ? 0.22 : 0.13); tint: win.accent
                                                                text: ctrlItem.key === "dark" ? (win.dark ? "深色（点切换浅色）" : "浅色（点切换深色）")
                                                                    : ctrlItem.key === "sidebarPinned" ? (prefs.sidebarPinned ? "固定常驻" : "自动隐藏")
                                                                    : ctrlItem.key === "continuous" ? (prefs.continuous ? "连续滚动" : "单页翻阅")
                                                                    : (prefs.autoLinkSuggest ? "已开启" : "已关闭")
                                                                onClicked: {
                                                                    if (ctrlItem.key === "dark") win.dark = !win.dark
                                                                    else if (ctrlItem.key === "sidebarPinned") win.toggleSidebarPin()
                                                                    else if (ctrlItem.key === "continuous") { prefs.continuous = !prefs.continuous; if (typeof reader !== "undefined" && reader) reader.continuous = prefs.continuous }
                                                                    else if (ctrlItem.key === "autoLinkSuggest") prefs.autoLinkSuggest = !prefs.autoLinkSuggest
                                                                }
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                        }

                                        // Inline Conversational Profile Update Confirmation Card
                                        Rectangle {
                                            readonly property var prop: (!isError && modelData.profileProposal) ? modelData.profileProposal : null
                                            visible: !!prop && prop.status !== "dismissed"
                                            width: parent.width
                                            implicitHeight: propCol.implicitHeight + 14
                                            height: implicitHeight
                                            radius: 8
                                            color: prop && prop.status === "accepted"
                                                ? (win.dark ? "#132a1d" : "#ecfdf5")
                                                : Qt.alpha(sideRoot.tierColor, win.dark ? 0.14 : 0.08)
                                            border.width: 1
                                            border.color: prop && prop.status === "accepted"
                                                ? (win.dark ? "#22c55e" : "#16a34a")
                                                : Qt.alpha(sideRoot.tierColor, 0.42)

                                            Column {
                                                id: propCol
                                                x: 10; y: 7; width: parent.width - 20; spacing: 6
                                                readonly property var prop: parent.prop
                                                Text {
                                                    width: parent.width; wrapMode: Text.Wrap; font.pixelSize: 11; font.bold: true
                                                    color: propCol.prop?.status === "accepted" ? (win.dark ? "#86efac" : "#15803d") : sideRoot.tierColor
                                                    text: propCol.prop?.status === "accepted"
                                                        ? ("✓ " + String(propCol.prop?.note || "已记住你的偏好"))
                                                        : ("✦ " + String(propCol.prop?.summary || "记住你的长期偏好？"))
                                                    textFormat: Text.PlainText
                                                }
                                                Flow {
                                                    visible: propCol.prop?.status !== "accepted"
                                                    width: parent.width; spacing: 4
                                                    Repeater {
                                                        model: propCol.prop ? win.toArray(propCol.prop.diffLabels) : []
                                                        Rectangle {
                                                            height: 20; radius: 5; width: dLbl.implicitWidth + 10
                                                            color: win.dark ? "#232a36" : "#ffffff"
                                                            border.width: 1; border.color: win.line
                                                            Text { id: dLbl; anchors.centerIn: parent; text: String(modelData); font.pixelSize: 10; color: win.ink; textFormat: Text.PlainText }
                                                        }
                                                    }
                                                }
                                                Row {
                                                    visible: propCol.prop?.status === "pending"
                                                    spacing: 6
                                                    Tool {
                                                        height: 22; size: 10; inset: 8; steady: true; text: "记住到全局"
                                                        fill: sideRoot.tierColor; tint: "#ffffff"
                                                        onClicked: {
                                                            ai.applyProfilePatch(propCol.prop.patch, "global")
                                                            const next = sideRoot.chatMessages.slice()
                                                            next[index] = Object.assign({}, next[index], { profileProposal: Object.assign({}, propCol.prop, { status: "accepted", note: "已更新全局助手配置" }) })
                                                            sideRoot.chatMessages = next
                                                            win.notify("已更新全局助手偏好配置")
                                                        }
                                                    }
                                                    Tool {
                                                        height: 22; size: 10; inset: 8; steady: true; text: "仅当前库"
                                                        fill: win.surface; tint: win.ink
                                                        onClicked: {
                                                            ai.setVaultProfileOverrideEnabled(true)
                                                            ai.applyProfilePatch(propCol.prop.patch, "vault")
                                                            const next = sideRoot.chatMessages.slice()
                                                            next[index] = Object.assign({}, next[index], { profileProposal: Object.assign({}, propCol.prop, { status: "accepted", note: "已保存为当前库独立配置" }) })
                                                            sideRoot.chatMessages = next
                                                            win.notify("已保存为当前库独立配置")
                                                        }
                                                    }
                                                    Tool {
                                                        height: 22; size: 10; inset: 7; steady: true; text: "仅本次"
                                                        fill: "transparent"; tint: win.muted
                                                        onClicked: {
                                                            const next = sideRoot.chatMessages.slice()
                                                            next[index] = Object.assign({}, next[index], { profileProposal: Object.assign({}, propCol.prop, { status: "dismissed" }) })
                                                            sideRoot.chatMessages = next
                                                        }
                                                    }
                                                }
                                            }
                                        }

                                        Flow {
                                            visible: !isError && richMsg.refs && richMsg.refs.length > 0
                                            width: parent.width; spacing: 5
                                            Repeater {
                                                model: (!isError && richMsg.refs) ? richMsg.refs : []
                                                Tool {
                                                    height: 22; size: 11; inset: 7
                                                    text: "↗ " + modelData.title
                                                    fill: win.dark ? "#1e3a5f" : "#e0ecff"
                                                    tint: win.dark ? "#93c5fd" : "#1d4ed8"
                                                    onClicked: win.openLink("folio:" + encodeURIComponent(modelData.title))
                                                }
                                            }
                                        }

                                        Flow {
                                            visible: !isError
                                            width: parent.width; spacing: 5
                                            Tool {
                                                visible: !isError && win.toArray(modelData.pdfHighlights).length > 0
                                                height: 22; size: 11; inset: 7; steady: true
                                                text: "📌 挑选保存 (" + win.toArray(modelData.pdfHighlights).length + ")"
                                                fill: win.dark ? "#422c0c" : "#fef3c7"
                                                tint: win.dark ? "#fbbf24" : "#b45309"
                                                hint: "批量勾选哪些 PDF 高亮要永久保存或写入当前笔记"
                                                onClicked: sideRoot.openBatchPinDialog(modelData.pdfHighlights)
                                            }
                                            Tool {
                                                height: 22; size: 11; inset: 7
                                                text: "复制双链"
                                                fill: win.surface; tint: win.ink
                                                hint: "复制已转换为 [[双链]] 与 Tessera 公式格式的文本"
                                                onClicked: sideRoot.copyAsNoteMarkdown(modelData.text)
                                            }
                                            Tool {
                                                visible: typeof editor !== "undefined" && editor && editor.pageOpen
                                                height: 22; size: 11; inset: 7
                                                text: "插入当前碎片"
                                                fill: win.surface; tint: win.link
                                                onClicked: sideRoot.insertIntoEditor(modelData.text)
                                            }
                                            Tool {
                                                height: 22; size: 11; inset: 7
                                                text: "存为碎片"
                                                fill: win.surface; tint: win.muted
                                                onClicked: sideRoot.saveTextAsCard(modelData.text, "AI 问答 " + sideRoot.activeDate, ["AI问答", sideRoot.activeDate])
                                            }
                                            Tool {
                                                height: 22; size: 11; inset: 7
                                                text: modelData.showRaw ? "渲染" : "源码"
                                                fill: "transparent"; tint: win.muted
                                                onClicked: sideRoot.toggleMessageRaw(index)
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        Rectangle {
                            visible: sideRoot.chatPending && ai.busy
                            width: chatCol.width; height: liveTraceCol.implicitHeight + 14; radius: 8
                            color: Qt.alpha(sideRoot.tierColor, win.dark ? 0.14 : 0.08)
                            border.width: 1; border.color: Qt.alpha(sideRoot.tierColor, 0.35)
                            Column {
                                id: liveTraceCol
                                x: 10; y: 7; width: Math.max(20, parent.width - 18); spacing: 3
                                RowLayout {
                                    width: parent.width; spacing: 6
                                    Text {
                                        Layout.fillWidth: true
                                        text: sideRoot.liveAgentSteps.length > 0
                                            ? (OpMeta.info(ai.injectionTier).name + " 正在：" + sideRoot.liveAgentSteps[sideRoot.liveAgentSteps.length - 1].label)
                                            : (OpMeta.info(ai.injectionTier).name + " 正在思考…")
                                        font.pixelSize: 12; color: sideRoot.tierColor
                                        elide: Text.ElideRight; textFormat: Text.PlainText
                                    }
                                    Tool {
                                        Layout.preferredHeight: 22; size: 11; inset: 8
                                        text: "停止"; fill: win.surface; tint: win.ink
                                        onClicked: { sideRoot.chatPending = false; sideRoot.liveAgentSteps = []; ai.cancelAll() }
                                    }
                                }
                            }
                        }
                    }
                }

                // 多行输入栏（Enter 发送，Shift+Enter 换行）
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 6

                    Rectangle {
                        Layout.fillWidth: true
                        Layout.preferredHeight: Math.min(96, Math.max(36, chatInput.implicitHeight + 10))
                        radius: 8
                        color: win.tools
                        border.width: 1
                        border.color: chatInput.activeFocus ? win.accent : win.line
                        ScrollView {
                            anchors.fill: parent; anchors.margins: 2; clip: true
                            TextArea {
                                id: chatInput
                                objectName: "aiChatInput"
                                font.pixelSize: 13
                                color: win.ink
                                wrapMode: TextEdit.Wrap
                                selectByMouse: true
                                textFormat: TextEdit.PlainText
                                placeholderText: sideRoot.pdfOpen ? "问问当前 PDF 页面或笔记… (Enter 发送)" : "问问你的笔记，支持双链与公式… (Enter 发送)"
                                placeholderTextColor: win.muted
                                background: null
                                Keys.onPressed: e => {
                                    if (inputMethodComposing) return
                                    if ((e.key === Qt.Key_Return || e.key === Qt.Key_Enter) && !(e.modifiers & Qt.ShiftModifier)) {
                                        e.accepted = true
                                        sideRoot.sendChat()
                                    }
                                }
                            }
                        }
                    }

                    Tool {
                        Layout.preferredWidth: 56
                        Layout.preferredHeight: 36
                        Layout.alignment: Qt.AlignBottom
                        size: 12
                        text: (ai.busy && sideRoot.chatPending) ? "停止" : "发送"
                        enabled: (ai.busy && sideRoot.chatPending) || (!ai.busy && chatInput.text.trim().length > 0)
                        fill: (ai.busy && sideRoot.chatPending) ? "#dc2626" : "#2563eb"
                        tint: "#ffffff"
                        onClicked: {
                            if (ai.busy && sideRoot.chatPending) {
                                sideRoot.chatPending = false
                                ai.cancelAll()
                            } else {
                                sideRoot.sendChat()
                            }
                        }
                    }
                }
            }

            // Tab 1: 今日总结
            ColumnLayout {
                visible: sideRoot.activeTab === 1
                Layout.fillWidth: true
                Layout.fillHeight: true
                spacing: 8

                RowLayout {
                    Layout.fillWidth: true
                    spacing: 4
                    Tool {
                        Layout.preferredWidth: 24; Layout.preferredHeight: 24; inset: 3; symbol: "back"; tint: win.muted
                        hint: "前一天"
                        onClicked: sideRoot.dayOffset -= 1
                    }
                    Text {
                        Layout.fillWidth: true
                        text: sideRoot.dateLabel + "（" + sideRoot.activeDate + "）"
                        font.pixelSize: 12; font.bold: true; color: win.link
                        horizontalAlignment: Text.AlignHCenter; elide: Text.ElideRight; textFormat: Text.PlainText
                    }
                    Tool {
                        Layout.preferredWidth: 24; Layout.preferredHeight: 24; inset: 3; symbol: "right"
                        tint: sideRoot.dayOffset < 0 ? win.muted : win.line
                        enabled: sideRoot.dayOffset < 0
                        hint: "后一天"
                        onClicked: sideRoot.dayOffset += 1
                    }
                }

                Flickable {
                    id: summaryFlick
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    clip: true; boundsBehavior: Flickable.StopAtBounds
                    contentWidth: width
                    contentHeight: summaryCol.implicitHeight + 8
                    ScrollBar.vertical: ScrollBar { width: 5 }

                    Column {
                        id: summaryCol
                        width: Math.max(40, summaryFlick.width - 8)
                        spacing: 8

                        Rectangle {
                            width: parent.width
                            height: aiCardCol.implicitHeight + 18
                            radius: 9
                            color: win.dark ? "#172033" : "#f0f6ff"
                            border.width: 1; border.color: win.dark ? "#283a5c" : "#cfe0fb"

                            Column {
                                id: aiCardCol
                                x: 10; y: 9; width: Math.max(20, parent.width - 20); spacing: 7

                                Column {
                                    visible: !ai.configured
                                    width: parent.width; spacing: 7
                                    Text {
                                        width: parent.width; wrapMode: Text.Wrap; textFormat: Text.PlainText
                                        font.pixelSize: 12; color: win.ink
                                        text: "填入任意兼容 API Key（或切换本地 Ollama）即可开启每日总结、AI 问答与模板拷问；不配置时本地笔记与离线搜索同样完整可用。"
                                    }
                                    Tool {
                                        text: "去填写 API Key"; size: 12; height: 26; inset: 10
                                        fill: "#2563eb"; tint: "#ffffff"
                                        onClicked: win.openAiSettings()
                                    }
                                }

                                Flow {
                                    visible: ai.configured
                                    width: parent.width; spacing: 6
                                    Tool {
                                        height: 26; size: 12; inset: 10
                                        enabled: !sideRoot.summaryLoading && !ai.busy && sideRoot.dayItems.length > 0
                                        text: sideRoot.summaryLoading ? "生成中…" : (sideRoot.summaryText ? "重新生成" : "生成总结")
                                        fill: "#2563eb"; tint: "#ffffff"
                                        onClicked: sideRoot.generateSummary(!!sideRoot.summaryText)
                                    }
                                    Rectangle {
                                        visible: sideRoot.summaryFromCache && !!sideRoot.summaryText
                                        height: 22; radius: 6; y: 2
                                        width: cacheTxt.implicitWidth + 12
                                        color: win.dark ? "#1e3a5f" : "#dbeafe"
                                        Text {
                                            id: cacheTxt; anchors.centerIn: parent
                                            text: "已缓存"; font.pixelSize: 10
                                            color: win.dark ? "#93c5fd" : "#1d4ed8"
                                        }
                                    }
                                    Tool {
                                        visible: !!sideRoot.summaryText
                                        height: 26; size: 11; inset: 8; text: "复制双链"
                                        fill: win.surface; tint: win.ink
                                        onClicked: sideRoot.copyAsNoteMarkdown(sideRoot.summaryText)
                                    }
                                    Tool {
                                        visible: !!sideRoot.summaryText && typeof editor !== "undefined" && editor && editor.pageOpen
                                        height: 26; size: 11; inset: 8; text: "插入当前碎片"
                                        fill: win.surface; tint: win.link
                                        onClicked: sideRoot.insertIntoEditor(sideRoot.summaryText)
                                    }
                                    Tool {
                                        visible: !!sideRoot.summaryText
                                        height: 26; size: 11; inset: 8; text: "存为碎片"
                                        fill: win.surface; tint: win.link
                                        onClicked: sideRoot.saveTextAsCard(sideRoot.summaryText, "每日总结 " + sideRoot.activeDate, ["每日总结", sideRoot.activeDate])
                                    }
                                }

                                Text {
                                    visible: !!sideRoot.summaryError
                                    width: parent.width; wrapMode: Text.Wrap; textFormat: Text.PlainText
                                    font.pixelSize: 12; color: win.dark ? "#fca5a5" : "#b91c1c"
                                    text: sideRoot.summaryError
                                }

                                AiRichText {
                                    id: summaryRich
                                    visible: !!sideRoot.summaryText
                                    width: parent.width
                                    rawText: visible ? sideRoot.summaryText : ""
                                    fontSize: 13
                                    ink: win.ink
                                    dataRev: sideRoot.dataRev
                                }

                                Flow {
                                    visible: !!sideRoot.summaryText && summaryRich.refs && summaryRich.refs.length > 0
                                    width: parent.width; spacing: 5
                                    Repeater {
                                        model: (!!sideRoot.summaryText && summaryRich.refs) ? summaryRich.refs : []
                                        Tool {
                                            height: 22; size: 11; inset: 7
                                            text: "↗ " + modelData.title
                                            fill: win.dark ? "#1e3a5f" : "#e0ecff"
                                            tint: win.dark ? "#93c5fd" : "#1d4ed8"
                                            onClicked: win.openLink("folio:" + encodeURIComponent(modelData.title))
                                        }
                                    }
                                }

                                Text {
                                    visible: ai.configured && !sideRoot.summaryText && !sideRoot.summaryLoading && !sideRoot.summaryError
                                    width: parent.width; wrapMode: Text.Wrap; textFormat: Text.PlainText
                                    font.pixelSize: 11; color: win.muted
                                    text: sideRoot.dayItems.length > 0
                                        ? "点击「生成总结」提炼当天新建与修改的碎片要点（结果按内容哈希缓存）。"
                                        : "当天暂无碎片变动。"
                                }
                            }
                        }

                        Text {
                            width: parent.width; topPadding: 2
                            text: "碎片清单 · 共 " + sideRoot.dayItems.length + " 条（新建 " + sideRoot.newCount + " / 修订 " + sideRoot.editCount + "）"
                            font.pixelSize: 11; font.bold: true; color: win.muted; textFormat: Text.PlainText
                        }

                        Text {
                            visible: sideRoot.dayItems.length === 0
                            width: parent.width; topPadding: 10; bottomPadding: 10
                            horizontalAlignment: Text.AlignHCenter
                            text: sideRoot.dateLabel + "还没有新建或修改的碎片"
                            font.pixelSize: 12; color: win.muted; textFormat: Text.PlainText
                        }

                        Repeater {
                            model: sideRoot.dayItems
                            Rectangle {
                                width: summaryCol.width
                                height: rowCol.implicitHeight + 14
                                radius: 8
                                color: rowHover.hovered ? win.hover : win.soft
                                HoverHandler { id: rowHover }
                                MouseArea {
                                    anchors.fill: parent; cursorShape: Qt.PointingHandCursor
                                    onClicked: win.openFragmentAt(modelData.docId, modelData.partId, 0)
                                }
                                Column {
                                    id: rowCol
                                    x: 10; y: 7; width: Math.max(20, parent.width - 20); spacing: 3
                                    RowLayout {
                                        width: parent.width; spacing: 6
                                        Rectangle {
                                            Layout.preferredHeight: 17; Layout.preferredWidth: badgeLbl.implicitWidth + 10
                                            radius: 4
                                            color: modelData.isCreatedInRange
                                                ? (win.dark ? "#14532d" : "#dcfce7")
                                                : (win.dark ? "#1e3a8a" : "#dbeafe")
                                            Text {
                                                id: badgeLbl; anchors.centerIn: parent
                                                text: modelData.isCreatedInRange ? "新建" : "修订"
                                                font.pixelSize: 10; font.bold: true
                                                color: modelData.isCreatedInRange
                                                    ? (win.dark ? "#86efac" : "#166534")
                                                    : (win.dark ? "#93c5fd" : "#1d4ed8")
                                            }
                                        }
                                        Text {
                                            Layout.fillWidth: true
                                            elide: Text.ElideRight; textFormat: Text.PlainText
                                            font.pixelSize: 12; font.bold: true; color: win.ink
                                            text: modelData.title || "无标题"
                                        }
                                        Text {
                                            text: modelData.timeText || ""
                                            font.pixelSize: 10; color: win.muted; textFormat: Text.PlainText
                                        }
                                    }
                                    Text {
                                        width: parent.width; elide: Text.ElideRight; textFormat: Text.PlainText
                                        font.pixelSize: 10; color: win.muted
                                        text: modelData.docTitle || ""
                                    }
                                    Text {
                                        visible: !!(modelData.snippet)
                                        width: parent.width; maximumLineCount: 2
                                        wrapMode: Text.Wrap; elide: Text.ElideRight; textFormat: Text.PlainText
                                        font.pixelSize: 11; color: win.writerInk
                                        text: modelData.snippet || ""
                                    }
                                }
                            }
                        }
                    }
                }
            }
            // Tab 2: 待核对提案队列（所有写入文档的 AI 操作均须在此或碎片内确认，支持批量采纳与 Ctrl+Z 整批撤回）
            ColumnLayout {
                visible: sideRoot.activeTab === 2
                Layout.fillWidth: true
                Layout.fillHeight: true
                spacing: 8

                Flow {
                    Layout.fillWidth: true
                    spacing: 5
                    Tool {
                        visible: sideRoot.pdfOpen && ((ai.featureCatalog || []).length >= 0 && ai.isFeatureEnabled("pdf_breakdown"))
                        height: 25; size: 11; inset: 8; steady: true
                        text: "◇ 拆当前 PDF 页"
                        tint: win.dark ? "#2dd4bf" : "#0f766e"
                        fill: Qt.alpha(win.dark ? "#2dd4bf" : "#0f766e", win.dark ? 0.16 : 0.10)
                        enabled: !ai.busy
                        onClicked: {
                            if (!ai.configured) { win.openAiSettings(); return }
                            const tpls = win.readSheetTemplates()
                            ai.proposeFragmentFromPdf(tpls.length ? tpls[0].name : "", sideRoot.pdfSelectedText, sideRoot.pdfPage)
                            win.notify("正在按模板拆解 PDF 第 " + sideRoot.pdfPage + " 页…")
                        }
                    }
                    Tool {
                        visible: (ai.featureCatalog || []).length >= 0 && ai.isFeatureEnabled("knowledge_organize")
                        height: 25; size: 11; inset: 8; steady: true
                        text: sideRoot.auditPending ? "梳理体检中…" : "✦ 知识梳理体检"
                        tint: "#ffffff"
                        fill: OpMeta.accent(Math.max(2, ai.injectionTier), win.dark)
                        enabled: !sideRoot.auditPending && !ai.busy
                        onClicked: {
                            if (!ai.configured) { win.openAiSettings(); return }
                            sideRoot.auditPending = true
                            ai.runDocumentAudit(win.dataSet.id)
                        }
                    }
                    Tool {
                        visible: sideRoot.pendingProposalCount > 1
                        height: 25; size: 11; inset: 8
                        text: sideRoot.selectedPendingIds().length === sideRoot.pendingProposalCount ? "取消全选" : "全选"
                        tint: win.muted
                        onClicked: sideRoot.selectAllPendingProposals(sideRoot.selectedPendingIds().length < sideRoot.pendingProposalCount)
                    }
                    Tool {
                        visible: sideRoot.selectedPendingIds().length > 0
                        height: 25; size: 11; inset: 9
                        text: "批量采纳 (" + sideRoot.selectedPendingIds().length + ")"
                        tint: "#ffffff"
                        fill: sideRoot.tierColor
                        onClicked: {
                            const res = store.aiAcceptProposalsBatch(sideRoot.selectedPendingIds())
                            if (res && res.ok) {
                                sideRoot.selectedProposalIds = ({})
                                sideRoot.propRev++
                                if (typeof editor !== "undefined" && editor && editor.pageOpen && editor.pid) editor.reloadPart()
                            }
                        }
                    }
                }

                Rectangle {
                    visible: !!sideRoot.lastAuditReport
                    Layout.fillWidth: true
                    implicitHeight: auditCol.implicitHeight + 14
                    radius: 8; color: Qt.alpha(OpMeta.accent(4, win.dark), win.dark ? 0.14 : 0.08)
                    border.width: 1; border.color: Qt.alpha(OpMeta.accent(4, win.dark), 0.35)
                    Column {
                        id: auditCol
                        x: 10; y: 7; width: parent.width - 20; spacing: 4
                        RowLayout {
                            width: parent.width
                            Text { Layout.fillWidth: true; text: "Nyx 体检摘要"; font.pixelSize: 11; font.bold: true; color: OpMeta.accent(4, win.dark) }
                            Tool { size: 10; height: 20; inset: 4; text: "×"; tint: win.muted; onClicked: sideRoot.lastAuditReport = null }
                        }
                        Text {
                            width: parent.width; wrapMode: Text.Wrap; font.pixelSize: 11; color: win.ink
                            text: String(sideRoot.lastAuditReport?.summary || "")
                            textFormat: Text.PlainText
                        }
                    }
                }

                Flickable {
                    id: propFlick
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    clip: true; boundsBehavior: Flickable.StopAtBounds
                    contentWidth: width
                    contentHeight: propListCol.implicitHeight + 8
                    ScrollBar.vertical: ScrollBar { width: 5 }

                    Column {
                        id: propListCol
                        width: Math.max(40, propFlick.width - 8)
                        spacing: 8

                        Text {
                            visible: sideRoot.allProposals.length === 0
                            width: parent.width; topPadding: 24
                            horizontalAlignment: Text.AlignHCenter
                            wrapMode: Text.Wrap; font.pixelSize: 12; color: win.muted
                            text: "暂无待核对提案\n\n可在碎片中点「◇ 补全此槽位」「提炼闪卡」\n或在 PDF 选区点「按模板拆卡」生成"
                        }

                        Repeater {
                            model: sideRoot.allProposals
                            ProposalCard {
                                width: propListCol.width
                                proposal: modelData
                                compact: true
                                checkable: sideRoot.pendingProposalCount > 1
                                checked: !!sideRoot.selectedProposalIds[modelData.proposalId]
                                onCheckedChanged: {
                                    const cur = !!sideRoot.selectedProposalIds[modelData.proposalId]
                                    if (cur !== checked) sideRoot.toggleProposalSelected(modelData.proposalId)
                                }
                                onAccepted: res => {
                                    sideRoot.propRev++
                                    if (res && res.proposalType === "create_fragment" && res.createdPartId) {
                                        win.notify("已创建新碎片「" + (modelData.proposedTitle || "") + "」（Ctrl+Z 可撤回）")
                                    } else if (res && res.proposalType !== "add_flashcards") {
                                        if (typeof editor !== "undefined" && editor && editor.pageOpen && editor.pid) editor.reloadPart()
                                    }
                                }
                                onRejected: sideRoot.propRev++
                            }
                        }
                    }
                }
            }
        }

        // 停靠右侧：左侧调宽手柄
        MouseArea {
            visible: !panel.isFloating && sideRoot.resolvedMode === "right"
            x: -3; y: 0; width: 7; height: parent.height; z: 3
            hoverEnabled: true; cursorShape: Qt.SizeHorCursor; preventStealing: true
            property real startX: 0
            property int startW: 400
            onPressed: m => {
                win.frontSidebar = "ai"
                startX = mapToItem(sideRoot, m.x, m.y).x
                startW = sideRoot.panelWidth
            }
            onPositionChanged: m => {
                if (!pressed) return
                const curX = mapToItem(sideRoot, m.x, m.y).x
                sideRoot.panelWidth = Math.round(Math.max(sideRoot.inPdfWindow ? 280 : 300, Math.min(680, Math.round((sideRoot.width - sideRoot.hostRail) * (sideRoot.inPdfWindow ? 0.44 : 0.45)), startW + (startX - curX))))
            }
            onReleased: prefs.aiWidth = sideRoot.panelWidth
            Rectangle {
                x: 2; width: 3; height: parent.height
                color: win.accent; opacity: parent.containsMouse || parent.pressed ? 0.45 : 0
            }
        }

        // 停靠左侧：右侧调宽手柄
        MouseArea {
            visible: !panel.isFloating && sideRoot.resolvedMode === "left"
            x: parent.width - 4; y: 0; width: 7; height: parent.height; z: 3
            hoverEnabled: true; cursorShape: Qt.SizeHorCursor; preventStealing: true
            property real startX: 0
            property int startW: 400
            onPressed: m => {
                win.frontSidebar = "ai"
                startX = mapToItem(sideRoot, m.x, m.y).x
                startW = sideRoot.panelWidth
            }
            onPositionChanged: m => {
                if (!pressed) return
                const curX = mapToItem(sideRoot, m.x, m.y).x
                sideRoot.panelWidth = Math.round(Math.max(sideRoot.inPdfWindow ? 280 : 300, Math.min(680, Math.round((sideRoot.width - sideRoot.hostRail) * (sideRoot.inPdfWindow ? 0.44 : 0.45)), startW + (curX - startX))))
            }
            onReleased: prefs.aiWidth = sideRoot.panelWidth
            Rectangle {
                x: 2; width: 3; height: parent.height
                color: win.accent; opacity: parent.containsMouse || parent.pressed ? 0.45 : 0
            }
        }

        // 悬浮态：右侧调宽
        MouseArea {
            visible: panel.isFloating && !sideRoot.draggingPanel
            x: parent.width - 4; y: 12; width: 7; height: Math.max(20, parent.height - 24); z: 3
            hoverEnabled: true; cursorShape: Qt.SizeHorCursor; preventStealing: true
            property real startX: 0
            property int startW: 420
            onPressed: m => { win.frontSidebar = "ai"; startX = mapToItem(sideRoot, m.x, m.y).x; startW = sideRoot.floatW }
            onPositionChanged: m => {
                if (!pressed) return
                const curX = mapToItem(sideRoot, m.x, m.y).x
                sideRoot.floatW = Math.round(Math.max(320, Math.min(sideRoot.width - panel.x - 8, 760, startW + (curX - startX))))
            }
            onReleased: prefs.aiFloatW = sideRoot.floatW
        }

        // 悬浮态：底部调高
        MouseArea {
            visible: panel.isFloating && !sideRoot.draggingPanel
            x: 12; y: parent.height - 4; width: Math.max(20, parent.width - 24); height: 7; z: 3
            hoverEnabled: true; cursorShape: Qt.SizeVerCursor; preventStealing: true
            property real startY: 0
            property int startH: 580
            onPressed: m => { win.frontSidebar = "ai"; startY = mapToItem(sideRoot, m.x, m.y).y; startH = sideRoot.floatH }
            onPositionChanged: m => {
                if (!pressed) return
                const curY = mapToItem(sideRoot, m.x, m.y).y
                sideRoot.floatH = Math.round(Math.max(340, Math.min(sideRoot.height - panel.y - 8, 900, startH + (curY - startY))))
            }
            onReleased: prefs.aiFloatH = sideRoot.floatH
        }

        // 悬浮态：右下角调宽高
        MouseArea {
            visible: panel.isFloating && !sideRoot.draggingPanel
            x: parent.width - 12; y: parent.height - 12; width: 14; height: 14; z: 4
            hoverEnabled: true; cursorShape: Qt.SizeFDiagCursor; preventStealing: true
            property real startX: 0
            property real startY: 0
            property int startW: 420
            property int startH: 580
            onPressed: m => {
                win.frontSidebar = "ai"
                const pt = mapToItem(sideRoot, m.x, m.y)
                startX = pt.x; startY = pt.y; startW = sideRoot.floatW; startH = sideRoot.floatH
            }
            onPositionChanged: m => {
                if (!pressed) return
                const pt = mapToItem(sideRoot, m.x, m.y)
                sideRoot.floatW = Math.round(Math.max(320, Math.min(sideRoot.width - panel.x - 8, 760, startW + (pt.x - startX))))
                sideRoot.floatH = Math.round(Math.max(340, Math.min(sideRoot.height - panel.y - 8, 900, startH + (pt.y - startY))))
            }
            onReleased: {
                prefs.aiFloatW = sideRoot.floatW
                prefs.aiFloatH = sideRoot.floatH
            }
        }
    }
    Popup {
        id: pdfBatchPinPopup
        objectName: "pdfBatchPinPopup"
        parent: sideRoot
        anchors.centerIn: parent
        width: Math.min(440, sideRoot.width - 28)
        padding: 14; modal: true; focus: true
        closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutside
        background: Rectangle {
            radius: 10; color: win.surface; border.width: 1; border.color: win.writerLine
            Shade { blur: 24; rise: 6; strength: win.dark ? 0.32 : 0.14 }
        }
        contentItem: Column {
            spacing: 10
            RowLayout {
                width: parent.width
                Text { Layout.fillWidth: true; text: "挑选并保存 PDF 划词标注"; font.pixelSize: 13; font.bold: true; color: win.ink }
                Row {
                    spacing: 5
                    Repeater {
                        model: [["yellow", "#ca8a04"], ["blue", "#2563eb"], ["green", "#059669"], ["pink", "#db2777"]]
                        Rectangle {
                            width: 18; height: 18; radius: 9; color: modelData[1]
                            border.width: sideRoot.batchPinColor === modelData[0] ? 2 : 0; border.color: win.ink
                            MouseArea { anchors.fill: parent; cursorShape: Qt.PointingHandCursor; onClicked: sideRoot.batchPinColor = modelData[0] }
                        }
                    }
                }
            }
            Flickable {
                width: parent.width; height: Math.min(280, batchPinCol.implicitHeight); clip: true
                contentHeight: batchPinCol.implicitHeight; boundsBehavior: Flickable.StopAtBounds
                Column {
                    id: batchPinCol; width: parent.width; spacing: 8
                    Repeater {
                        model: sideRoot.batchPinItems
                        Rectangle {
                            width: batchPinCol.width; height: bpInner.implicitHeight + 12; radius: 7; color: win.soft
                            Column {
                                id: bpInner; x: 8; y: 6; width: parent.width - 16; spacing: 4
                                RowLayout {
                                    width: parent.width; spacing: 6
                                    CheckBox {
                                        checked: !!modelData.checked
                                        padding: 0
                                        onToggled: {
                                            const next = sideRoot.batchPinItems.slice()
                                            next[index] = Object.assign({}, next[index], { checked: checked })
                                            sideRoot.batchPinItems = next
                                        }
                                    }
                                    Text {
                                        Layout.fillWidth: true
                                        text: "[P." + modelData.page + " · " + sideRoot.circledNum(modelData.id) + "] " + String(modelData.quote || "")
                                        font.pixelSize: 11; color: win.ink; elide: Text.ElideRight; textFormat: Text.PlainText
                                    }
                                }
                                TextField {
                                    width: parent.width
                                    font.pixelSize: 11; color: win.ink
                                    text: String(modelData.note || "")
                                    placeholderText: "可编辑简短批注…"
                                    background: Rectangle { radius: 5; color: win.tools; border.width: 1; border.color: win.line }
                                    onTextEdited: {
                                        const next = sideRoot.batchPinItems.slice()
                                        next[index] = Object.assign({}, next[index], { note: text })
                                        sideRoot.batchPinItems = next
                                    }
                                }
                            }
                        }
                    }
                }
            }
            RowLayout {
                width: parent.width; spacing: 6
                Tool { height: 28; size: 11; inset: 8; steady: true; text: "取消"; fill: "transparent"; tint: win.muted; onClicked: pdfBatchPinPopup.close() }
                Item { Layout.fillWidth: true }
                Tool { height: 28; size: 11; inset: 9; steady: true; text: "保存并写入笔记"; fill: win.soft; tint: win.ink; onClicked: sideRoot.commitBatchPins(true) }
                Tool { height: 28; size: 11; inset: 10; steady: true; text: "保存选中标注"; fill: win.accent; tint: "#ffffff"; onClicked: sideRoot.commitBatchPins(false) }
            }
        }
    }
}
