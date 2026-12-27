import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import "OperatorMeta.js" as OpMeta

// Grill-Me style interactive wizard for calibrating the user's personal AI assistant profile
// (personality preset + RAG/inference parameters + long-term custom rules).
Popup {
    id: wizard
    objectName: "aiProfileWizard"
    parent: win.contentItem
    anchors.centerIn: parent
    modal: true
    focus: true
    z: 270
    padding: 0
    width: Math.min(680, win.width * 0.90)
    height: Math.max(400, Math.min(620, win.height * 0.84))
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

    property var qaHistory: []
    property var currentStep: null
    property bool loading: false
    property string errorMsg: ""
    readonly property color tone: OpMeta.accent(Math.max(1, ai.injectionTier), win.dark)

    function presetLabel(id) {
        const list = ai.personalityPresets || []
        for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i].name
        return "自定义"
    }
    function policyLabel(key, val) {
        if (key === "wikiLinkPolicy") return val === "off" ? "关闭" : (val === "active" ? "积极关联" : "仅关键处")
        if (key === "pdfCitePolicy") return val === "off" ? "关闭" : (val === "detailed" ? "详细标注" : "仅核心 1–3 处")
        if (key === "verbosity") return val === "concise" ? "精炼" : (val === "deep" ? "深度推导" : "适中")
        if (key === "languagePolicy") return val === "zh_en_terms" ? "中文+英文术语" : (val === "en_only" ? "全英文" : "镜像笔记")
        return String(val)
    }

    function start() {
        qaHistory = []
        currentStep = null
        errorMsg = ""
        loading = false
        open()
        if (ai.configured) askNext(false)
        else errorMsg = "请先在「AI 与接口」填写 DeepSeek API Key。"
    }

    function askNext(forceDone) {
        if (!ai.configured) {
            errorMsg = "请先在「AI 与接口」填写 DeepSeek API Key。"
            return
        }
        loading = true
        errorMsg = ""
        ai.grillAiProfile(qaHistory, !!forceDone)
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
        qaHistory = qaHistory.concat([{ q: "对个性化底子的微调要求", a: clean }])
        askNext(true)
    }

    function applyDraft(scope) {
        if (!currentStep || !currentStep.done || !currentStep.profile) return
        if (scope === "vault") {
            ai.setVaultProfileOverrideEnabled(true)
            ai.applyProfilePatch(currentStep.profile, "vault")
            win.notify("已将个性化配置应用为当前笔记库独立覆盖")
        } else {
            ai.applyProfilePatch(currentStep.profile, "global")
            win.notify("已将个性化配置应用到全局助手")
        }
        close()
    }

    Connections {
        target: ai
        function onProfileGrillReply(reply) {
            if (!wizard.visible) return
            wizard.loading = false
            wizard.errorMsg = ""
            wizard.currentStep = reply
            profSweep.pulse()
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

            RowLayout {
                Layout.fillWidth: true
                Layout.preferredHeight: 54
                Layout.leftMargin: 20; Layout.rightMargin: 14
                spacing: 10
                OperatorEmblem { Layout.preferredWidth: 20; Layout.preferredHeight: 20; size: 20; tier: Math.max(1, ai.injectionTier); strokeColor: wizard.tone }
                Column {
                    Layout.fillWidth: true; spacing: 1
                    Text { text: "Grill-Me 个性化助手打底"; font.pixelSize: 15; font.bold: true; color: win.ink; textFormat: Text.PlainText }
                    Text { text: "3–4 轮对话定调你的专属性格模板、调参阈值与长期准则"; font.pixelSize: 11; color: win.muted; textFormat: Text.PlainText }
                }
                Tool { width: 28; height: 28; inset: 5; steady: true; symbol: "close"; tint: win.muted; onClicked: wizard.close() }
            }

            Rectangle { Layout.fillWidth: true; Layout.preferredHeight: 1; color: win.line }

            Flickable {
                id: flick
                Layout.fillWidth: true
                Layout.fillHeight: true
                clip: true
                boundsBehavior: Flickable.StopAtBounds
                contentWidth: width
                contentHeight: col.implicitHeight + 28
                ScrollBar.vertical: ScrollBar { width: 5 }

                Column {
                    id: col
                    x: 20; y: 14; width: Math.max(80, flick.width - 40); spacing: 12

                    Repeater {
                        model: wizard.qaHistory
                        Rectangle {
                            width: col.width; implicitHeight: hCol.implicitHeight + 14; height: implicitHeight; radius: 8
                            color: win.dark ? "#1b1d22" : "#f4f5f2"
                            Column {
                                id: hCol; x: 12; y: 7; width: parent.width - 24; spacing: 3
                                Text { width: parent.width; wrapMode: Text.Wrap; font.pixelSize: 11; color: win.muted; text: "Q" + (index + 1) + " · " + modelData.q; textFormat: Text.PlainText }
                                Text { width: parent.width; wrapMode: Text.Wrap; font.pixelSize: 12; color: win.ink; font.weight: Font.Medium; text: "→ " + modelData.a; textFormat: Text.PlainText }
                            }
                        }
                    }

                    Rectangle {
                        visible: !!wizard.errorMsg
                        width: col.width; implicitHeight: errTxt.implicitHeight + 16; height: implicitHeight; radius: 8
                        color: win.dark ? "#2f1517" : "#fef2f2"
                        Text { id: errTxt; x: 12; y: 8; width: parent.width - 24; wrapMode: Text.Wrap; font.pixelSize: 12; color: win.dark ? "#fca5a5" : "#b91c1c"; text: wizard.errorMsg; textFormat: Text.PlainText }
                    }

                    Text {
                        visible: wizard.loading
                        width: col.width; font.pixelSize: 13; color: wizard.tone; topPadding: 14; horizontalAlignment: Text.AlignHCenter
                        text: wizard.qaHistory.length === 0 ? "正在构思第 1 个个性化问题…" : "正在校准你的参数与性格准则…"
                    }

                    Column {
                        visible: !wizard.loading && !!wizard.currentStep && !wizard.currentStep.done
                        width: col.width; spacing: 10
                        RowLayout {
                            width: parent.width; spacing: 8
                            Text {
                                text: "第 " + (wizard.currentStep?.round || (wizard.qaHistory.length + 1)) + " / " + (wizard.currentStep?.totalHint || 4) + " 问"
                                font.pixelSize: 11; font.bold: true; color: wizard.tone
                            }
                            Text { visible: !!wizard.currentStep?.why; text: "· " + String(wizard.currentStep?.why || ""); font.pixelSize: 11; color: win.muted; textFormat: Text.PlainText }
                        }
                        Text { width: parent.width; wrapMode: Text.Wrap; font.pixelSize: 15; font.bold: true; color: win.ink; lineHeight: 1.35; text: String(wizard.currentStep?.question || ""); textFormat: Text.PlainText }
                        Column {
                            width: parent.width; spacing: 6
                            Repeater {
                                model: wizard.currentStep ? win.toArray(wizard.currentStep.options) : []
                                Tool {
                                    width: parent.width; height: 36; aligned: true; inset: 12; size: 13; steady: true
                                    text: String(modelData)
                                    fill: win.dark ? "#1e2633" : "#f2f5fa"; tint: win.ink
                                    onClicked: wizard.answer(modelData)
                                }
                            }
                        }
                    }

                    Rectangle {
                        visible: !wizard.loading && !!wizard.currentStep && !!wizard.currentStep.done && !!wizard.currentStep.profile
                        width: col.width; implicitHeight: dCol.implicitHeight + 28; height: implicitHeight; radius: 10
                        color: win.dark ? "#17202b" : "#f4f8fc"
                        border.width: 1; border.color: Qt.alpha(wizard.tone, 0.45)

                        Column {
                            id: dCol; x: 16; y: 14; width: parent.width - 32; spacing: 10
                            readonly property var prof: wizard.currentStep?.profile || ({})
                            Text { text: "✦ 你的个性化助手底子已就绪"; font.pixelSize: 12; font.bold: true; color: wizard.tone }
                            Text { visible: !!wizard.currentStep?.summary; width: parent.width; wrapMode: Text.Wrap; font.pixelSize: 13; color: win.ink; text: String(wizard.currentStep?.summary || ""); textFormat: Text.PlainText }
                            Flow {
                                width: parent.width; spacing: 6
                                Repeater {
                                    model: [
                                        "性格：" + wizard.presetLabel(dCol.prof.presetId),
                                        "温度 " + Number(dCol.prof.temperature || 0.35).toFixed(2),
                                        "门槛 " + Number(dCol.prof.ragCosineThreshold || 0.56).toFixed(2),
                                        "Top-K " + Number(dCol.prof.ragTopK !== undefined ? dCol.prof.ragTopK : 4),
                                        "双链：" + wizard.policyLabel("wikiLinkPolicy", dCol.prof.wikiLinkPolicy),
                                        "PDF 标号：" + wizard.policyLabel("pdfCitePolicy", dCol.prof.pdfCitePolicy),
                                        "篇幅：" + wizard.policyLabel("verbosity", dCol.prof.verbosity),
                                        "语言：" + wizard.policyLabel("languagePolicy", dCol.prof.languagePolicy)
                                    ]
                                    Rectangle {
                                        height: 24; radius: 6; width: pTxt.implicitWidth + 14
                                        color: Qt.alpha(wizard.tone, win.dark ? 0.2 : 0.11)
                                        Text { id: pTxt; anchors.centerIn: parent; text: String(modelData); font.pixelSize: 11; color: win.ink; textFormat: Text.PlainText }
                                    }
                                }
                            }
                            Column {
                                visible: win.toArray(dCol.prof.customRules).length > 0
                                width: parent.width; spacing: 3
                                Text { font.pixelSize: 11; font.bold: true; color: wizard.tone; text: "长期准则" }
                                Repeater {
                                    model: win.toArray(dCol.prof.customRules)
                                    Text { width: parent.width; wrapMode: Text.Wrap; font.pixelSize: 12; color: win.ink; text: "• " + String(modelData); textFormat: Text.PlainText }
                                }
                            }
                        }
                    }
                }
            }

            Rectangle { Layout.fillWidth: true; Layout.preferredHeight: 1; color: win.line }

            ColumnLayout {
                Layout.fillWidth: true; spacing: 0
                RowLayout {
                    visible: !!wizard.currentStep?.done
                    Layout.fillWidth: true; Layout.preferredHeight: 46; Layout.leftMargin: 16; Layout.rightMargin: 16; spacing: 8
                    InkField {
                        id: refineField; Layout.fillWidth: true; height: 30; font.pixelSize: 12
                        placeholderText: "还想微调？例如：再严格一点别扯无关笔记 / 改成全英文…（Enter）"
                        enabled: !wizard.loading
                        onAccepted: { const t = text; refineField.text = ""; wizard.refineDraft(t) }
                    }
                    Tool {
                        height: 28; size: 11; inset: 10; steady: true; text: "微调"
                        tint: wizard.tone; fill: Qt.alpha(wizard.tone, win.dark ? 0.18 : 0.11)
                        enabled: !wizard.loading && refineField.text.trim().length > 0
                        onClicked: { const t = refineField.text; refineField.text = ""; wizard.refineDraft(t) }
                    }
                }
                RowLayout {
                    Layout.fillWidth: true; Layout.preferredHeight: 52; Layout.leftMargin: 16; Layout.rightMargin: 16; spacing: 8
                    InkField {
                        id: customField; visible: !wizard.currentStep?.done
                        Layout.fillWidth: true; height: 32; font.pixelSize: 12
                        placeholderText: "或输入你的自定义偏好…（Enter 提交）"
                        enabled: !wizard.loading && !!wizard.currentStep && !wizard.currentStep.done
                        onAccepted: wizard.answer(text)
                    }
                    Tool {
                        visible: !wizard.currentStep?.done; height: 30; size: 12; inset: 10; steady: true
                        text: "直接生成"; tint: win.muted
                        enabled: !wizard.loading && wizard.qaHistory.length >= 1
                        onClicked: wizard.askNext(true)
                    }
                    Tool {
                        visible: !wizard.currentStep?.done; height: 30; size: 12; inset: 12; steady: true
                        text: "发送"; fill: wizard.tone; tint: "#ffffff"
                        enabled: !wizard.loading && customField.text.trim().length > 0
                        onClicked: wizard.answer(customField.text)
                    }
                    Tool {
                        visible: !!wizard.currentStep?.done; height: 30; size: 12; inset: 10; steady: true
                        text: "重新问答"; tint: win.muted
                        onClicked: wizard.start()
                    }
                    Item { visible: !!wizard.currentStep?.done; Layout.fillWidth: true }
                    Tool {
                        visible: !!wizard.currentStep?.done; height: 30; size: 12; inset: 12; steady: true
                        text: "仅覆盖当前库"; fill: win.dark ? "#1e2633" : "#f2f5fa"; tint: win.ink
                        onClicked: wizard.applyDraft("vault")
                    }
                    Tool {
                        visible: !!wizard.currentStep?.done; height: 30; size: 12; inset: 14; steady: true
                        text: "应用到全局助手"; fill: wizard.tone; tint: "#ffffff"
                        onClicked: wizard.applyDraft("global")
                    }
                }
            }
        }

        AiSweepEffect { id: profSweep; anchors.fill: parent; z: 10; active: wizard.loading; tone: wizard.tone; orientation: "vertical" }
    }
}
