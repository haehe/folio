import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import "OperatorMeta.js" as OpMeta

// Grill-Me style interactive wizard for auditing/upgrading existing Sheet templates
// (backed by real vault usage telemetry) or creating a new template from scratch.
Popup {
    id: wizard
    objectName: "sheetTemplateWizard"
    parent: win.contentItem
    anchors.centerIn: parent
    modal: true
    focus: true
    z: 270
    padding: 0
    width: Math.min(720, win.width * 0.90)
    height: Math.max(420, Math.min(660, win.height * 0.86))
    closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutside

    Overlay.modal: Rectangle {
        color: win.dark ? "#88000000" : "#5535383b"
        MouseArea {
            anchors.fill: parent; hoverEnabled: true; acceptedButtons: Qt.AllButtons; preventStealing: true
            onPressed: m => { m.accepted = true; wizard.close() }
            onWheel: e => e.accepted = true
            HoverHandler { blocking: true }
        }
    }
    background: Paper {
        lift: true; radius: 12; color: win.surface; border.width: 1; border.color: win.line
        MouseArea {
            anchors.fill: parent; hoverEnabled: true; acceptedButtons: Qt.AllButtons; preventStealing: true
            onPressed: m => m.accepted = true
            onWheel: e => e.accepted = true
            HoverHandler { blocking: true }
        }
    }

    property int targetIndex: -1
    property var targetTemplate: null
    property bool pickingMode: false
    property var existingTemplates: []
    property var qaHistory: []      // [{q, a}]
    property var currentStep: null  // {done, round, totalHint, question, why, options, summary, changes, template}
    property bool loading: false
    property string errorMsg: ""

    readonly property bool isRefine: !pickingMode && targetIndex >= 0 && !!targetTemplate
    readonly property color tone: OpMeta.accent(Math.max(2, ai.injectionTier), win.dark)
    signal templateAccepted(var tpl)

    function sampleVaultTitles() {
        const frags = (store && store.allFragments) ? (store.allFragments() || []) : []
        const titles = []
        for (let i = 0; i < frags.length && titles.length < 22; i++) {
            const t = String(frags[i].title || "").trim()
            if (t) titles.push(t)
        }
        return titles.join("、")
    }

    function diffSheets(oldList, newList) {
        const oldArr = win.toArray(oldList).map(s => String(s || "").trim()).filter(Boolean)
        const newArr = win.toArray(newList).map(s => String(s || "").trim()).filter(Boolean)
        const oldLow = oldArr.map(s => s.toLowerCase())
        const newLow = newArr.map(s => s.toLowerCase())
        const out = []
        for (let i = 0; i < newArr.length; i++) {
            const isAdded = oldLow.indexOf(newArr[i].toLowerCase()) < 0
            out.push({ label: newArr[i], kind: isAdded ? "added" : "kept" })
        }
        for (let i = 0; i < oldArr.length; i++) {
            if (newLow.indexOf(oldArr[i].toLowerCase()) < 0) {
                out.push({ label: oldArr[i], kind: "removed" })
            }
        }
        return out
    }

    function askNext(forceDone) {
        if (!ai.configured) {
            errorMsg = "请先在「AI 与接口」填写 DeepSeek API Key。"
            return
        }
        loading = true
        errorMsg = ""
        const curTpls = JSON.stringify(win.readSheetTemplates() || [])
        const targetJson = targetTemplate ? JSON.stringify(targetTemplate) : ""
        ai.grillSheetTemplate(qaHistory, curTpls, sampleVaultTitles(), targetJson, !!forceDone)
    }

    function beginInterview() {
        qaHistory = []
        currentStep = null
        errorMsg = ""
        loading = false
        if (ai.configured && ai.isFeatureEnabled("template_wizard")) {
            askNext(false)
        } else if (!ai.isFeatureEnabled("template_wizard")) {
            errorMsg = "当前档位未启用「Sheet 模板对话共建」，请切至 Metis（Lv.2）或在 AI 授权窗口开启。"
        } else {
            errorMsg = "请先在「AI 与接口」填写 DeepSeek API Key。"
        }
    }

    function start(idx) {
        existingTemplates = win.readSheetTemplates() || []
        qaHistory = []
        currentStep = null
        errorMsg = ""
        loading = false
        const hasIdx = (idx !== undefined && idx !== null && Number(idx) >= 0 && Number(idx) < existingTemplates.length)
        if (hasIdx) {
            pickingMode = false
            targetIndex = Number(idx)
            targetTemplate = existingTemplates[targetIndex]
            open()
            beginInterview()
        } else if (existingTemplates.length > 0) {
            pickingMode = true
            targetIndex = -1
            targetTemplate = null
            open()
        } else {
            pickingMode = false
            targetIndex = -1
            targetTemplate = null
            open()
            beginInterview()
        }
    }

    function selectExisting(idx) {
        if (idx < 0 || idx >= existingTemplates.length) return
        pickingMode = false
        targetIndex = idx
        targetTemplate = existingTemplates[idx]
        beginInterview()
    }

    function startCreateNew() {
        pickingMode = false
        targetIndex = -1
        targetTemplate = null
        beginInterview()
    }

    function answer(ansText) {
        const clean = String(ansText || "").trim()
        if (!clean || !currentStep || currentStep.done || loading) return
        qaHistory = qaHistory.concat([{ q: String(currentStep.question || ""), a: clean }])
        customField.text = ""
        askNext(false)
    }

    function refineDraft(noteText) {
        const clean = String(noteText || "").trim()
        if (!clean || !currentStep || !currentStep.done || loading) return
        qaHistory = qaHistory.concat([{ q: "对草案的微调要求", a: clean }])
        customField.text = ""
        askNext(true)
    }

    function normalizedDraft() {
        const t = currentStep?.template || ({})
        return {
            name: String(t.name || (targetTemplate ? targetTemplate.name : "AI 共建模板")),
            sheets: win.toArray(t.sheets).length ? win.toArray(t.sheets).map(String) : ["定义", "原理", "应用"],
            persona: String(t.persona || ""),
            slotPrompts: (t.slotPrompts && typeof t.slotPrompts === "object") ? t.slotPrompts : ({})
        }
    }

    function saveDraftTemplate(overwriteOriginal) {
        if (!currentStep || !currentStep.done || !currentStep.template) return
        const cleanTpl = normalizedDraft()
        const existing = (win.readSheetTemplates() || []).slice()
        if (overwriteOriginal && targetIndex >= 0 && targetIndex < existing.length) {
            existing[targetIndex] = cleanTpl
            win.writeSheetTemplates(existing)
            templateAccepted(cleanTpl)
            win.notify("已原地升级模板「" + cleanTpl.name + "」")
            const migs = currentStep ? win.toArray(currentStep.migrations) : []
            if (migs.length > 0 && typeof sheetRefactorDialog !== "undefined" && sheetRefactorDialog) {
                const plan = ai.previewSheetRefactor(migs, "")
                if (plan && Number(plan.matchedCount || 0) > 0) {
                    close()
                    sheetRefactorDialog.openPlan(plan)
                    return
                }
            }
        } else {
            existing.push(cleanTpl)
            win.writeSheetTemplates(existing)
            templateAccepted(cleanTpl)
            win.notify("已添加 Sheet 模板「" + cleanTpl.name + "」")
        }
        close()
    }

    Connections {
        target: ai
        function onTemplateGrillReply(reply) {
            if (!wizard.visible) return
            wizard.loading = false
            wizard.errorMsg = ""
            wizard.currentStep = reply
            wizSweep.pulse()
        }
        function onAiFailed(msg) {
            if (!wizard.visible || !wizard.loading) return
            wizard.loading = false
            wizard.errorMsg = msg || "请求失败"
        }
    }

    Item {
        anchors.fill: parent

        ColumnLayout {
            anchors.fill: parent
            spacing: 0

            // Header
            RowLayout {
                Layout.fillWidth: true
                Layout.fillHeight: false
                Layout.preferredHeight: 56
                Layout.leftMargin: 20
                Layout.rightMargin: 14
                spacing: 10

                OperatorEmblem { Layout.preferredWidth: 20; Layout.preferredHeight: 20; size: 20; tier: Math.max(2, ai.injectionTier); strokeColor: wizard.tone }
                Column {
                    Layout.fillWidth: true; spacing: 1
                    Text {
                        text: wizard.pickingMode
                            ? "选择要拷问升级的 Sheet 模板"
                            : (wizard.isRefine
                                ? ("拷问升级模板 · " + String(wizard.targetTemplate?.name || ""))
                                : "AI 对话共建新 Sheet 模板")
                        font.pixelSize: 15; font.bold: true; color: win.ink; textFormat: Text.PlainText; elide: Text.ElideRight
                    }
                    Text {
                        text: wizard.pickingMode
                            ? "基于笔记库真实填充率与高频手加槽位，帮你体检并原地升级现有模板"
                            : (wizard.isRefine
                                ? "逐轮拷问（Grill-Me）· 结合真实碎片统计优化冗余槽位与 AI 指令"
                                : "逐轮追问（Grill-Me）· 每次只问 1 个关键问题，3–4 轮收敛成定制结构")
                        font.pixelSize: 11; color: win.muted; textFormat: Text.PlainText; elide: Text.ElideRight
                    }
                }
                Tool {
                    visible: !wizard.pickingMode && wizard.existingTemplates.length > 0 && !wizard.loading
                    height: 26; size: 11; inset: 8; steady: true
                    text: "换个模板"
                    tint: win.muted
                    onClicked: { wizard.pickingMode = true; wizard.currentStep = null; wizard.qaHistory = []; wizard.errorMsg = "" }
                }
                Tool { width: 28; height: 28; inset: 5; steady: true; symbol: "close"; tint: win.muted; onClicked: wizard.close() }
            }

            Rectangle { Layout.fillWidth: true; Layout.preferredHeight: 1; color: win.line }

            Flickable {
                id: wizFlick
                Layout.fillWidth: true
                Layout.fillHeight: true
                clip: true
                boundsBehavior: Flickable.StopAtBounds
                contentWidth: width
                contentHeight: wizCol.implicitHeight + 28
                ScrollBar.vertical: ScrollBar { width: 5 }

                Column {
                    id: wizCol
                    x: 20; y: 14
                    width: Math.max(80, wizFlick.width - 40)
                    spacing: 12

                    // Picker mode: choose an existing template to grill & refine
                    Column {
                        visible: wizard.pickingMode
                        width: wizCol.width
                        spacing: 8

                        Text {
                            font.pixelSize: 11; font.bold: true; color: win.muted
                            text: "已创建的模板（点击开始拷问优化）"
                        }

                        Repeater {
                            model: wizard.pickingMode ? wizard.existingTemplates : []
                            Rectangle {
                                width: wizCol.width
                                implicitHeight: tplCardCol.implicitHeight + 20
                                height: implicitHeight
                                radius: 9
                                color: tplCardHover.hovered ? (win.dark ? "#1f2630" : "#eef3f9") : (win.dark ? "#181b20" : "#f6f7f4")
                                border.width: 1
                                border.color: tplCardHover.hovered ? Qt.alpha(wizard.tone, 0.65) : win.line

                                HoverHandler { id: tplCardHover }
                                MouseArea {
                                    anchors.fill: parent
                                    cursorShape: Qt.PointingHandCursor
                                    onClicked: wizard.selectExisting(index)
                                }

                                Column {
                                    id: tplCardCol
                                    x: 14; y: 10; width: parent.width - 28; spacing: 6
                                    readonly property int promptCount: Object.keys(modelData.slotPrompts || {}).length
                                    RowLayout {
                                        width: parent.width; spacing: 8
                                        Text {
                                            Layout.fillWidth: true
                                            text: String(modelData.name || "未命名模板")
                                            font.pixelSize: 14; font.bold: true; color: win.ink; textFormat: Text.PlainText
                                        }
                                        Text {
                                            font.pixelSize: 11; color: win.muted
                                            text: ((modelData.persona && String(modelData.persona).trim().length > 0) ? "含画像" : "无画像")
                                                  + " · 槽位提示 " + tplCardCol.promptCount
                                        }
                                        Rectangle {
                                            height: 24; radius: 6; width: grillBtnTxt.implicitWidth + 14
                                            color: Qt.alpha(wizard.tone, win.dark ? 0.24 : 0.14)
                                            Text {
                                                id: grillBtnTxt; anchors.centerIn: parent
                                                text: "✦ 拷问此模板"; font.pixelSize: 11; font.bold: true; color: wizard.tone
                                            }
                                        }
                                    }
                                    Flow {
                                        width: parent.width; spacing: 5
                                        Repeater {
                                            model: win.toArray(modelData.sheets)
                                            Rectangle {
                                                height: 22; radius: 5; width: pickSlotLbl.implicitWidth + 12
                                                color: win.dark ? "#242933" : "#e9ece7"
                                                Text { id: pickSlotLbl; anchors.centerIn: parent; text: String(modelData); font.pixelSize: 11; color: win.ink; textFormat: Text.PlainText }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // Active target banner in refine mode
                    Rectangle {
                        visible: wizard.isRefine
                        width: wizCol.width
                        implicitHeight: targetBannerRow.implicitHeight + 14
                        height: implicitHeight
                        radius: 8
                        color: Qt.alpha(wizard.tone, win.dark ? 0.12 : 0.08)
                        border.width: 1
                        border.color: Qt.alpha(wizard.tone, 0.3)

                        Flow {
                            id: targetBannerRow
                            x: 12; y: 7; width: parent.width - 24; spacing: 6
                            Text {
                                font.pixelSize: 11; font.bold: true; color: wizard.tone
                                height: 20; verticalAlignment: Text.AlignVCenter
                                text: "原模板槽位："
                            }
                            Repeater {
                                model: wizard.isRefine ? win.toArray(wizard.targetTemplate?.sheets) : []
                                Rectangle {
                                    height: 20; radius: 4; width: tbLbl.implicitWidth + 10
                                    color: win.dark ? "#202733" : "#ffffff"
                                    border.width: 1; border.color: win.line
                                    Text { id: tbLbl; anchors.centerIn: parent; text: String(modelData); font.pixelSize: 11; color: win.muted; textFormat: Text.PlainText }
                                }
                            }
                        }
                    }

                    // Past Q&A compact trail
                    Repeater {
                        model: wizard.pickingMode ? [] : wizard.qaHistory
                        Rectangle {
                            width: wizCol.width
                            implicitHeight: histCol.implicitHeight + 14
                            height: implicitHeight
                            radius: 8
                            color: win.dark ? "#1b1d22" : "#f4f5f2"
                            Column {
                                id: histCol
                                x: 12; y: 7; width: parent.width - 24; spacing: 3
                                Text { width: parent.width; wrapMode: Text.Wrap; font.pixelSize: 11; color: win.muted; text: "Q" + (index + 1) + " · " + modelData.q; textFormat: Text.PlainText }
                                Text { width: parent.width; wrapMode: Text.Wrap; font.pixelSize: 12; color: win.ink; font.weight: Font.Medium; text: "→ " + modelData.a; textFormat: Text.PlainText }
                            }
                        }
                    }

                    // Error banner
                    Rectangle {
                        visible: !wizard.pickingMode && !!wizard.errorMsg
                        width: wizCol.width
                        implicitHeight: errTxt.implicitHeight + 16
                        height: implicitHeight
                        radius: 8
                        color: win.dark ? "#2f1517" : "#fef2f2"
                        Text { id: errTxt; x: 12; y: 8; width: parent.width - 24; wrapMode: Text.Wrap; font.pixelSize: 12; color: win.dark ? "#fca5a5" : "#b91c1c"; text: wizard.errorMsg; textFormat: Text.PlainText }
                    }

                    // Loading state
                    Text {
                        visible: !wizard.pickingMode && wizard.loading
                        width: wizCol.width
                        font.pixelSize: 13
                        color: wizard.tone
                        topPadding: 14
                        horizontalAlignment: Text.AlignHCenter
                        text: wizard.qaHistory.length === 0
                            ? (wizard.isRefine ? "正在统计该模板的真实填充率与高频手加槽位，构思第 1 个拷问…" : "正在读取笔记库样本并构思第 1 个问题…")
                            : "正在分析你的回答…"
                    }

                    // Active question card
                    Column {
                        visible: !wizard.pickingMode && !wizard.loading && !!wizard.currentStep && !wizard.currentStep.done
                        width: wizCol.width
                        spacing: 10

                        RowLayout {
                            width: parent.width; spacing: 8
                            Text {
                                text: "第 " + (wizard.currentStep?.round || (wizard.qaHistory.length + 1)) + " / " + (wizard.currentStep?.totalHint || 4) + " 问"
                                font.pixelSize: 11; font.bold: true; color: wizard.tone
                            }
                            Text {
                                visible: !!wizard.currentStep?.why
                                text: "· " + String(wizard.currentStep?.why || "")
                                font.pixelSize: 11; color: win.muted; textFormat: Text.PlainText
                            }
                        }

                        Text {
                            width: parent.width; wrapMode: Text.Wrap
                            font.pixelSize: 15; font.bold: true; color: win.ink; lineHeight: 1.35
                            text: String(wizard.currentStep?.question || "")
                            textFormat: Text.PlainText
                        }

                        Column {
                            width: parent.width; spacing: 6
                            Repeater {
                                model: wizard.currentStep ? win.toArray(wizard.currentStep.options) : []
                                Tool {
                                    width: parent.width
                                    height: 36; aligned: true; inset: 12; size: 13; steady: true
                                    text: String(modelData)
                                    fill: win.dark ? "#1e2633" : "#f2f5fa"
                                    tint: win.ink
                                    onClicked: wizard.answer(modelData)
                                }
                            }
                        }
                    }

                    // Final draft template preview + diff
                    Rectangle {
                        visible: !wizard.pickingMode && !wizard.loading && !!wizard.currentStep && !!wizard.currentStep.done && !!wizard.currentStep.template
                        width: wizCol.width
                        implicitHeight: draftCol.implicitHeight + 28
                        height: implicitHeight
                        radius: 10
                        color: win.dark ? "#17202b" : "#f4f8fc"
                        border.width: 1
                        border.color: Qt.alpha(wizard.tone, 0.45)

                        Column {
                            id: draftCol
                            x: 16; y: 14; width: parent.width - 32; spacing: 10
                            readonly property var tpl: wizard.currentStep?.template || ({})
                            readonly property var changesList: wizard.currentStep ? win.toArray(wizard.currentStep.changes) : []
                            readonly property var sheetDiff: wizard.isRefine ? wizard.diffSheets(wizard.targetTemplate?.sheets, tpl.sheets) : []

                            Text {
                                text: wizard.isRefine ? "✦ 模板升级草案已就绪" : "✦ 定制模板草案已就绪"
                                font.pixelSize: 12; font.bold: true; color: wizard.tone
                            }
                            Text {
                                width: parent.width; wrapMode: Text.Wrap
                                font.pixelSize: 16; font.bold: true; color: win.ink
                                text: String(draftCol.tpl.name || "")
                                textFormat: Text.PlainText
                            }
                            Text {
                                visible: !!wizard.currentStep?.summary
                                width: parent.width; wrapMode: Text.Wrap; font.pixelSize: 12; color: win.muted
                                text: String(wizard.currentStep?.summary || "")
                                textFormat: Text.PlainText
                            }

                            // Diff chips for refine mode, or plain chips for create mode
                            Flow {
                                width: parent.width; spacing: 6
                                Repeater {
                                    model: wizard.isRefine ? draftCol.sheetDiff : win.toArray(draftCol.tpl.sheets).map(s => ({ label: String(s), kind: "kept" }))
                                    Rectangle {
                                        height: 24; radius: 6; width: slotLbl.implicitWidth + 16
                                        color: modelData.kind === "added"
                                            ? (win.dark ? "#143322" : "#dcfce7")
                                            : modelData.kind === "removed"
                                                ? (win.dark ? "#3b181b" : "#fee2e2")
                                                : Qt.alpha(wizard.tone, win.dark ? 0.22 : 0.12)
                                        border.width: modelData.kind === "kept" ? 0 : 1
                                        border.color: modelData.kind === "added"
                                            ? (win.dark ? "#22c55e" : "#16a34a")
                                            : (win.dark ? "#ef4444" : "#dc2626")
                                        Text {
                                            id: slotLbl; anchors.centerIn: parent
                                            text: (modelData.kind === "added" ? "+ " : (modelData.kind === "removed" ? "− " : "")) + String(modelData.label)
                                            font.pixelSize: 12
                                            font.strikeout: modelData.kind === "removed"
                                            color: modelData.kind === "added"
                                                ? (win.dark ? "#86efac" : "#15803d")
                                                : modelData.kind === "removed"
                                                    ? (win.dark ? "#fca5a5" : "#b91c1c")
                                                    : win.ink
                                            textFormat: Text.PlainText
                                        }
                                    }
                                }
                            }

                            // Change summary bullets
                            Column {
                                visible: draftCol.changesList.length > 0
                                width: parent.width; spacing: 3
                                Text { font.pixelSize: 11; font.bold: true; color: wizard.tone; text: wizard.isRefine ? "本次升级改动" : "结构要点" }
                                Repeater {
                                    model: draftCol.changesList
                                    Text {
                                        width: parent.width; wrapMode: Text.Wrap; font.pixelSize: 11; color: win.ink
                                        text: "• " + String(modelData)
                                        textFormat: Text.PlainText
                                    }
                                }
                            }

                            // Proposed bulk Sheet migration preview trigger
                            Rectangle {
                                readonly property var migList: wizard.currentStep ? win.toArray(wizard.currentStep.migrations) : []
                                visible: wizard.isRefine && migList.length > 0
                                width: parent.width
                                implicitHeight: migCol.implicitHeight + 14
                                height: implicitHeight
                                radius: 7
                                color: Qt.alpha(win.accent, win.dark ? 0.14 : 0.08)
                                border.width: 1; border.color: Qt.alpha(win.accent, 0.35)
                                Column {
                                    id: migCol
                                    x: 10; y: 7; width: parent.width - 20; spacing: 4
                                    Text { font.pixelSize: 11; font.bold: true; color: win.accent; text: "同步迁移已有碎片（保存时将弹窗二次确认）" }
                                    Repeater {
                                        model: parent.parent.migList
                                        Text {
                                            width: parent.width; wrapMode: Text.Wrap; font.pixelSize: 11; color: win.ink; textFormat: Text.PlainText
                                            text: "• " + (modelData.op === "merge" ? ("合并 " + modelData.source + " → " + modelData.target)
                                                : modelData.op === "rename" ? ("重命名 " + modelData.source + " → " + modelData.target)
                                                : ("清理空槽位 " + modelData.source))
                                        }
                                    }
                                }
                            }

                            Text {
                                visible: !!draftCol.tpl.persona
                                width: parent.width; wrapMode: Text.Wrap; font.pixelSize: 11; color: win.muted
                                text: "模板画像：" + String(draftCol.tpl.persona || "")
                                textFormat: Text.PlainText
                            }
                            Column {
                                width: parent.width; spacing: 4
                                Repeater {
                                    model: Object.keys(draftCol.tpl.slotPrompts || {})
                                    Text {
                                        width: parent.width; wrapMode: Text.Wrap; font.pixelSize: 11; color: win.ink
                                        text: "• " + modelData + "：" + String((draftCol.tpl.slotPrompts || {})[modelData] || "")
                                        textFormat: Text.PlainText
                                    }
                                }
                            }
                        }
                    }
                }
            }

            Rectangle { Layout.fillWidth: true; Layout.preferredHeight: 1; color: win.line }

            // Footer input / actions
            ColumnLayout {
                Layout.fillWidth: true
                Layout.fillHeight: false
                spacing: 0

                // Picker footer
                RowLayout {
                    visible: wizard.pickingMode
                    Layout.fillWidth: true
                    Layout.preferredHeight: 54
                    Layout.leftMargin: 16; Layout.rightMargin: 16; spacing: 8
                    Text { Layout.fillWidth: true; font.pixelSize: 11; color: win.muted; text: "点选上方任意模板开始体检拷问；也可从零创建一个新模板。" }
                    Tool {
                        height: 30; size: 12; inset: 12; steady: true
                        text: "+ 从零新建模板"
                        fill: win.dark ? "#1e2633" : "#f2f5fa"; tint: win.ink
                        onClicked: wizard.startCreateNew()
                    }
                }

                // Fine-tune input row visible after draft is generated
                RowLayout {
                    visible: !wizard.pickingMode && !!wizard.currentStep?.done
                    Layout.fillWidth: true
                    Layout.preferredHeight: 46
                    Layout.leftMargin: 16; Layout.rightMargin: 16; spacing: 8
                    InkField {
                        id: refineField
                        Layout.fillWidth: true
                        height: 30
                        font.pixelSize: 12
                        placeholderText: "还想微调？例如：合并「原理」和「推导」 / 保留英文槽位名…（Enter 微调）"
                        enabled: !wizard.loading
                        onAccepted: { const t = text; refineField.text = ""; wizard.refineDraft(t) }
                    }
                    Tool {
                        height: 28; size: 11; inset: 10; steady: true
                        text: "微调草案"
                        tint: wizard.tone
                        fill: Qt.alpha(wizard.tone, win.dark ? 0.18 : 0.11)
                        enabled: !wizard.loading && refineField.text.trim().length > 0
                        onClicked: { const t = refineField.text; refineField.text = ""; wizard.refineDraft(t) }
                    }
                }

                // Interview / finalize action row
                RowLayout {
                    visible: !wizard.pickingMode
                    Layout.fillWidth: true
                    Layout.preferredHeight: 52
                    Layout.leftMargin: 16; Layout.rightMargin: 16; spacing: 8

                    InkField {
                        id: customField
                        visible: !wizard.currentStep?.done
                        Layout.fillWidth: true
                        height: 32
                        font.pixelSize: 12
                        placeholderText: "或输入你的自定义补充…（Enter 提交）"
                        enabled: !wizard.loading && !!wizard.currentStep && !wizard.currentStep.done
                        onAccepted: wizard.answer(text)
                    }
                    Tool {
                        visible: !wizard.currentStep?.done
                        height: 30; size: 12; inset: 10; steady: true
                        text: "直接生成"
                        tint: win.muted
                        enabled: !wizard.loading && wizard.qaHistory.length >= 1
                        onClicked: wizard.askNext(true)
                    }
                    Tool {
                        visible: !wizard.currentStep?.done
                        height: 30; size: 12; inset: 12; steady: true
                        text: "发送"
                        fill: wizard.tone; tint: "#ffffff"
                        enabled: !wizard.loading && customField.text.trim().length > 0
                        onClicked: wizard.answer(customField.text)
                    }
                    Tool {
                        visible: !!wizard.currentStep?.done
                        height: 30; size: 12; inset: 10; steady: true
                        text: wizard.isRefine ? "重新拷问" : "重新问答"
                        tint: win.muted
                        onClicked: wizard.beginInterview()
                    }
                    Item { visible: !!wizard.currentStep?.done; Layout.fillWidth: true }
                    Tool {
                        visible: !!wizard.currentStep?.done && wizard.isRefine
                        height: 30; size: 12; inset: 12; steady: true
                        text: "另存为新模板"
                        fill: win.dark ? "#1e2633" : "#f2f5fa"; tint: win.ink
                        onClicked: wizard.saveDraftTemplate(false)
                    }
                    Tool {
                        visible: !!wizard.currentStep?.done
                        height: 30; size: 12; inset: 14; steady: true
                        text: wizard.isRefine ? "覆盖升级原模板" : "加入我的 Sheet 模板"
                        fill: wizard.tone; tint: "#ffffff"
                        onClicked: wizard.saveDraftTemplate(wizard.isRefine)
                    }
                }
            }
        }

        AiSweepEffect {
            id: wizSweep
            anchors.fill: parent
            z: 10
            active: wizard.loading
            tone: wizard.tone
            orientation: "vertical"
        }
    }
}
