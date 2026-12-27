import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import "OperatorMeta.js" as OpMeta

// Reusable interactive renderer for structured multi-type quiz questions:
// - true_false: side-by-side geometric True / False cards (instant local grading, 0 tokens)
// - mcq: A / B / C / D option cards with LaTeX support (instant local grading, 0 tokens)
// - fill_blank: crisp single-line input (exact local match first, Metis+ AI grading fallback)
// - short_answer: spacious multi-line TextArea with char count + AI point-by-point grading
Rectangle {
    id: qv
    property var question: ({})
    property int index: 0
    property int total: 1
    property int tier: 2
    property bool fullscreen: false
    property var savedState: ({})
    property bool grading: false
    property bool socraticPending: false

    signal answerStateChanged(var nextState)
    signal requestGrade(string answer)
    signal requestSocratic(string answer)
    signal requestFlashcard(var question)
    signal jumpSource(string partId, string sheet)
    signal nextClicked()

    property bool showHint: false
    property bool showRef: false
    property string draftText: ""

    readonly property string qId: String(question?.id || ("q" + index))
    readonly property string qType: String(question?.type || "short_answer")
    function toList(v) {
        if (!v) return []
        if (Array.isArray(v)) return v
        if (typeof v.length === "number") {
            const a = []
            for (let i = 0; i < v.length; i++) a.push(v[i])
            return a
        }
        return []
    }

    readonly property var optionsList: toList(question?.options)
    readonly property var blanksList: toList(question?.blanks)
    readonly property var keyPointsList: toList(question?.keyPoints)
    readonly property bool isTF: qType === "true_false"
    readonly property bool isMCQ: qType === "mcq" && optionsList.length >= 2
    readonly property bool isBlank: qType === "fill_blank"
    readonly property bool isShort: !isTF && !isMCQ && !isBlank
    readonly property bool submitted: !!savedState?.submitted
    readonly property bool isCorrect: !!savedState?.correct
    readonly property var gradeObj: savedState?.grade || null
    readonly property string socraticText: String(savedState?.socratic || "")
    readonly property color tone: OpMeta.accent(tier, win.dark)
    readonly property color okColor: win.dark ? "#4ade80" : "#15803d"
    readonly property color okBg: win.dark ? "#132a1d" : "#ecfdf3"
    readonly property color badColor: win.dark ? "#f87171" : "#b91c1c"
    readonly property color badBg: win.dark ? "#2f1517" : "#fef2f2"
    readonly property string typeBadge: isTF ? "判断题" : isMCQ ? "单选题" : isBlank ? "填空题" : "简答题"
    readonly property int stemPx: fullscreen ? 16 : 13
    readonly property int bodyPx: fullscreen ? 14 : 12

    onQIdChanged: {
        showHint = false
        showRef = false
        draftText = String(savedState?.typedAnswer || "")
        if (blankField) blankField.text = draftText
        if (shortArea) shortArea.text = draftText
    }

    function mergeState(patch) {
        var next = Object.assign({}, savedState || {}, patch)
        answerStateChanged(next)
    }

    function normalizeAns(s) {
        return String(s || "").trim().toLowerCase().replace(/\s+/g, " ")
    }

    function chooseBool(val) {
        if (!isTF || submitted) return
        var expected = !!question.correctBool
        var ok = (!!val === expected)
        showRef = true
        mergeState({
            submitted: true,
            correct: ok,
            score: ok ? 100 : 0,
            selectedBool: !!val
        })
    }

    function chooseOption(idx) {
        if (!isMCQ || submitted) return
        if (idx < 0 || idx >= optionsList.length) return
        var expected = Math.max(0, Math.min(optionsList.length - 1, Number(question.correctIndex) || 0))
        var ok = (idx === expected)
        showRef = true
        mergeState({
            submitted: true,
            correct: ok,
            score: ok ? 100 : 0,
            selectedIndex: idx
        })
    }

    function submitText() {
        var ans = isBlank ? (blankField ? blankField.text.trim() : draftText.trim())
                          : (shortArea ? shortArea.text.trim() : draftText.trim())
        if (!ans) return
        draftText = ans
        if (isBlank) {
            var normUser = normalizeAns(ans)
            var exactHit = false
            for (var i = 0; i < blanksList.length; i++) {
                if (normalizeAns(blanksList[i]) === normUser) {
                    exactHit = true
                    break
                }
            }
            if (exactHit) {
                showRef = true
                mergeState({
                    submitted: true,
                    correct: true,
                    score: 100,
                    typedAnswer: ans,
                    grade: { score: 100, verdict: "完全命中", hits: [ans], misses: [] }
                })
                return
            }
            showRef = true
            mergeState({
                submitted: true,
                correct: false,
                typedAnswer: ans
            })
            if (ai.injectionTier >= 2 && ai.configured) {
                requestGrade(ans)
            }
            return
        }
        // short_answer
        showRef = true
        mergeState({
            submitted: true,
            typedAnswer: ans
        })
        if (ai.injectionTier >= 2 && ai.configured) {
            requestGrade(ans)
        }
    }

    width: parent ? parent.width : 400
    implicitHeight: innerCol.implicitHeight + (fullscreen ? 44 : 20)
    height: implicitHeight
    radius: fullscreen ? 14 : 9
    color: fullscreen ? win.surface : win.tools
    border.width: 1
    border.color: submitted
        ? (gradeObj ? (Number(gradeObj.score) >= 60 ? Qt.alpha(okColor, 0.55) : Qt.alpha(badColor, 0.55))
                    : ((isTF || isMCQ) ? (isCorrect ? Qt.alpha(okColor, 0.55) : Qt.alpha(badColor, 0.55)) : Qt.alpha(tone, 0.45)))
        : win.line

    Column {
        id: innerCol
        x: qv.fullscreen ? 26 : 12
        y: qv.fullscreen ? 22 : 10
        width: Math.max(40, qv.width - (qv.fullscreen ? 52 : 24))
        spacing: qv.fullscreen ? 16 : 9

        // Header row: type pill + counter + source jump
        RowLayout {
            width: parent.width
            spacing: 8

            Rectangle {
                height: qv.fullscreen ? 24 : 20
                radius: 5
                width: typeBadgeTxt.implicitWidth + 14
                color: Qt.alpha(qv.tone, win.dark ? 0.20 : 0.11)
                border.width: 1
                border.color: Qt.alpha(qv.tone, 0.35)
                Text {
                    id: typeBadgeTxt
                    anchors.centerIn: parent
                    text: qv.typeBadge
                    font.pixelSize: qv.fullscreen ? 11 : 10
                    font.bold: true
                    color: qv.tone
                    textFormat: Text.PlainText
                }
            }

            Text {
                text: "第 " + (qv.index + 1) + " / " + Math.max(1, qv.total) + " 题"
                font.pixelSize: qv.fullscreen ? 12 : 11
                color: win.muted
                textFormat: Text.PlainText
            }

            Item { Layout.fillWidth: true }

            Tool {
                visible: !!qv.question?.hint && !qv.submitted
                size: 11; height: 22; inset: 7
                text: qv.showHint ? "隐藏提示" : "提示"
                tint: win.muted
                onClicked: qv.showHint = !qv.showHint
            }

            Tool {
                visible: !!qv.question?.sourcePartId
                size: 11; height: 22; inset: 7
                text: (qv.question?.sourceTitle ? String(qv.question.sourceTitle).slice(0, 12) + " " : "原碎片 ") + "↗"
                tint: win.link
                onClicked: qv.jumpSource(String(qv.question.sourcePartId || ""), String(qv.question.sourceSheet || ""))
            }
        }

        // Question stem (rich Markdown + LaTeX + wikilinks)
        AiRichText {
            width: parent.width
            rawText: String(qv.question?.prompt || "")
            fontSize: qv.stemPx
            ink: win.ink
        }

        // Optional hint bar
        Rectangle {
            visible: qv.showHint && !!qv.question?.hint
            width: parent.width
            implicitHeight: hintTxt.implicitHeight + 12
            radius: 7
            color: Qt.alpha(qv.tone, win.dark ? 0.12 : 0.06)
            border.width: 1
            border.color: Qt.alpha(qv.tone, 0.25)
            Text {
                id: hintTxt
                x: 10; y: 6
                width: parent.width - 20
                wrapMode: Text.Wrap
                font.pixelSize: qv.fullscreen ? 12 : 11
                color: win.muted
                text: "提示：" + String(qv.question?.hint || "")
                textFormat: Text.PlainText
            }
        }

        // ===== 1. True / False UI =====
        RowLayout {
            visible: qv.isTF
            width: parent.width
            spacing: qv.fullscreen ? 14 : 8

            Repeater {
                model: [{ val: true, icon: "✓", label: "正确", key: "T" }, { val: false, icon: "✕", label: "错误", key: "F" }]
                Rectangle {
                    Layout.fillWidth: true
                    Layout.preferredHeight: qv.fullscreen ? 62 : 44
                    radius: qv.fullscreen ? 10 : 8
                    readonly property bool isChosen: qv.submitted && (!!qv.savedState?.selectedBool === modelData.val)
                    readonly property bool isAnswer: !!qv.question?.correctBool === modelData.val
                    readonly property bool showOk: qv.submitted && isAnswer
                    readonly property bool showBad: qv.submitted && isChosen && !isAnswer
                    color: showOk ? qv.okBg : (showBad ? qv.badBg : (tfArea.containsMouse && !qv.submitted ? win.hover : win.soft))
                    border.width: (showOk || showBad || (tfArea.containsMouse && !qv.submitted)) ? 2 : 1
                    border.color: showOk ? qv.okColor : (showBad ? qv.badColor : (tfArea.containsMouse && !qv.submitted ? qv.tone : win.line))

                    Row {
                        anchors.centerIn: parent
                        spacing: 8
                        Text {
                            text: modelData.icon
                            font.pixelSize: qv.fullscreen ? 18 : 14
                            font.bold: true
                            color: showOk ? qv.okColor : (showBad ? qv.badColor : (modelData.val ? qv.okColor : qv.badColor))
                        }
                        Text {
                            text: modelData.label
                            font.pixelSize: qv.fullscreen ? 15 : 13
                            font.bold: true
                            color: showOk ? qv.okColor : (showBad ? qv.badColor : win.ink)
                            textFormat: Text.PlainText
                        }
                        Rectangle {
                            visible: qv.fullscreen && !qv.submitted
                            anchors.verticalCenter: parent.verticalCenter
                            width: 18; height: 18; radius: 4
                            color: "transparent"; border.width: 1; border.color: win.line
                            Text { anchors.centerIn: parent; text: modelData.key; font.pixelSize: 10; color: win.muted }
                        }
                    }

                    MouseArea {
                        id: tfArea
                        anchors.fill: parent
                        hoverEnabled: true
                        enabled: !qv.submitted
                        cursorShape: qv.submitted ? Qt.ArrowCursor : Qt.PointingHandCursor
                        onClicked: qv.chooseBool(modelData.val)
                    }
                }
            }
        }

        // ===== 2. Multiple Choice (MCQ) UI =====
        Column {
            visible: qv.isMCQ
            width: parent.width
            spacing: qv.fullscreen ? 10 : 6

            Repeater {
                model: qv.optionsList
                Rectangle {
                    width: parent.width
                    implicitHeight: Math.max(qv.fullscreen ? 48 : 38, optRich.implicitHeight + (qv.fullscreen ? 22 : 14))
                    height: implicitHeight
                    radius: qv.fullscreen ? 10 : 8
                    readonly property bool isChosen: qv.submitted && Number(qv.savedState?.selectedIndex) === index
                    readonly property bool isAnswer: Number(qv.question?.correctIndex) === index
                    readonly property bool showOk: qv.submitted && isAnswer
                    readonly property bool showBad: qv.submitted && isChosen && !isAnswer
                    color: showOk ? qv.okBg : (showBad ? qv.badBg : (optArea.containsMouse && !qv.submitted ? win.hover : win.soft))
                    border.width: (showOk || showBad || (optArea.containsMouse && !qv.submitted)) ? 1.5 : 1
                    border.color: showOk ? qv.okColor : (showBad ? qv.badColor : (optArea.containsMouse && !qv.submitted ? qv.tone : win.line))

                    RowLayout {
                        anchors.fill: parent
                        anchors.leftMargin: qv.fullscreen ? 14 : 9
                        anchors.rightMargin: qv.fullscreen ? 14 : 9
                        spacing: 10

                        Rectangle {
                            Layout.preferredWidth: qv.fullscreen ? 26 : 22
                            Layout.preferredHeight: qv.fullscreen ? 26 : 22
                            radius: qv.fullscreen ? 13 : 11
                            color: showOk ? qv.okColor : (showBad ? qv.badColor : "transparent")
                            border.width: 1.5
                            border.color: showOk ? qv.okColor : (showBad ? qv.badColor : win.muted)
                            Text {
                                anchors.centerIn: parent
                                text: showOk ? "✓" : (showBad ? "✕" : ["A", "B", "C", "D", "E"][index] || String(index + 1))
                                font.pixelSize: qv.fullscreen ? 12 : 10
                                font.bold: true
                                color: (showOk || showBad) ? "#ffffff" : win.ink
                                textFormat: Text.PlainText
                            }
                        }

                        AiRichText {
                            id: optRich
                            Layout.fillWidth: true
                            Layout.preferredHeight: Math.max(20, optRich.implicitHeight)
                            rawText: String(modelData || "")
                            fontSize: qv.bodyPx
                            ink: showOk ? qv.okColor : (showBad ? qv.badColor : win.ink)
                        }
                    }

                    MouseArea {
                        id: optArea
                        anchors.fill: parent
                        hoverEnabled: true
                        enabled: !qv.submitted
                        cursorShape: qv.submitted ? Qt.ArrowCursor : Qt.PointingHandCursor
                        onClicked: qv.chooseOption(index)
                    }
                }
            }
        }

        // ===== 3. Fill-in-the-Blank UI =====
        Column {
            visible: qv.isBlank
            width: parent.width
            spacing: 8

            RowLayout {
                width: parent.width
                spacing: 8
                TextField {
                    id: blankField
                    Layout.fillWidth: true
                    implicitHeight: qv.fullscreen ? 44 : 34
                    readOnly: qv.submitted
                    color: win.ink
                    font.pixelSize: qv.fullscreen ? 14 : 12
                    placeholderText: "填入核心术语或公式（Enter 提交）…"
                    placeholderTextColor: win.muted
                    selectByMouse: true
                    leftPadding: 12; rightPadding: 12
                    background: Rectangle {
                        radius: 8
                        color: win.dark ? "#111418" : "#ffffff"
                        border.width: blankField.activeFocus ? 1.5 : 1
                        border.color: blankField.activeFocus ? qv.tone : win.line
                    }
                    onTextChanged: qv.draftText = text
                    onAccepted: if (!qv.submitted) qv.submitText()
                }
                Tool {
                    visible: !qv.submitted
                    Layout.preferredHeight: qv.fullscreen ? 44 : 34
                    size: qv.fullscreen ? 13 : 11
                    inset: qv.fullscreen ? 16 : 10
                    text: "核对"
                    enabled: !!qv.draftText.trim()
                    fill: qv.tone; tint: "#ffffff"
                    onClicked: qv.submitText()
                }
            }
        }

        // ===== 4. Short-Answer UI (Spacious multi-line box) =====
        Column {
            visible: qv.isShort
            width: parent.width
            spacing: 8

            Rectangle {
                width: parent.width
                height: qv.fullscreen ? 156 : 104
                radius: 9
                color: win.dark ? "#111418" : "#fbfcfa"
                border.width: shortArea.activeFocus ? 1.5 : 1
                border.color: shortArea.activeFocus ? qv.tone : win.line
                clip: true

                ScrollView {
                    anchors.fill: parent
                    anchors.margins: 4
                    clip: true
                    TextArea {
                        id: shortArea
                        font.pixelSize: qv.fullscreen ? 14 : 12
                        color: win.ink
                        wrapMode: TextEdit.Wrap
                        selectByMouse: true
                        textFormat: TextEdit.PlainText
                        placeholderText: "写下你的核心推导、对比要点或工程解释（Ctrl+Enter 提交）…"
                        placeholderTextColor: win.muted
                        background: null
                        onTextChanged: qv.draftText = text
                        Keys.onPressed: e => {
                            if (!inputMethodComposing && (e.modifiers & Qt.ControlModifier) &&
                                (e.key === Qt.Key_Return || e.key === Qt.Key_Enter)) {
                                e.accepted = true
                                qv.submitText()
                            }
                        }
                    }
                }
            }

            RowLayout {
                width: parent.width
                spacing: 8
                Text {
                    text: qv.draftText.length + " 字"
                    font.pixelSize: 10; color: win.muted
                }
                Item { Layout.fillWidth: true }
                Tool {
                    size: 11; height: qv.fullscreen ? 30 : 25; inset: 10
                    text: qv.showRef ? "隐藏参考" : "直接看参考"
                    tint: win.muted
                    onClicked: {
                        qv.showRef = !qv.showRef
                        if (!qv.submitted) qv.mergeState({ submitted: true, typedAnswer: qv.draftText })
                    }
                }
                Tool {
                    visible: ai.injectionTier >= 2
                    size: qv.fullscreen ? 12 : 11
                    height: qv.fullscreen ? 30 : 25
                    inset: qv.fullscreen ? 14 : 10
                    text: qv.grading ? "批改中…" : "提交 AI 批改"
                    enabled: !qv.grading && !ai.busy && !!qv.draftText.trim()
                    fill: qv.tone; tint: "#ffffff"
                    onClicked: qv.submitText()
                }
            }
        }

        // ===== Grading / Result Banner =====
        Rectangle {
            visible: qv.submitted && (qv.isTF || qv.isMCQ || !!qv.gradeObj || qv.grading)
            width: parent.width
            implicitHeight: resCol.implicitHeight + 16
            radius: 8
            readonly property bool goodResult: qv.gradeObj
                ? Number(qv.gradeObj.score) >= 60
                : qv.isCorrect
            color: qv.grading ? Qt.alpha(qv.tone, win.dark ? 0.14 : 0.07) : (goodResult ? qv.okBg : qv.badBg)
            border.width: 1
            border.color: qv.grading ? Qt.alpha(qv.tone, 0.4) : (goodResult ? Qt.alpha(qv.okColor, 0.5) : Qt.alpha(qv.badColor, 0.5))

            Column {
                id: resCol
                x: 12; y: 8
                width: parent.width - 24
                spacing: 5

                Text {
                    visible: qv.grading
                    text: "正在对照你的原笔记逐点批改…"
                    font.pixelSize: qv.bodyPx; color: qv.tone
                    textFormat: Text.PlainText
                }

                Text {
                    visible: !qv.grading && (qv.isTF || qv.isMCQ)
                    font.pixelSize: qv.fullscreen ? 13 : 12; font.bold: true
                    color: qv.isCorrect ? qv.okColor : qv.badColor
                    text: qv.isCorrect ? "✓ 回答正确" : ("✕ 回答有误 · 正确答案：" + (qv.isTF ? (qv.question.correctBool ? "正确" : "错误") : (["A", "B", "C", "D"][Number(qv.question.correctIndex) || 0] || "")))
                    textFormat: Text.PlainText
                }

                Text {
                    visible: !qv.grading && !!qv.gradeObj
                    width: parent.width; wrapMode: Text.Wrap
                    font.pixelSize: qv.fullscreen ? 13 : 12; font.bold: true
                    color: Number(qv.gradeObj?.score || 0) >= 60 ? qv.okColor : qv.badColor
                    text: "得分 " + (qv.gradeObj?.score ?? "--") + " · " + String(qv.gradeObj?.verdict || "")
                    textFormat: Text.PlainText
                }

                Text {
                    visible: !qv.grading && !!(qv.gradeObj?.hits?.length)
                    width: parent.width; wrapMode: Text.Wrap
                    font.pixelSize: qv.fullscreen ? 12 : 11; color: qv.okColor
                    text: "✓ 命中：" + (qv.gradeObj?.hits || []).join("；")
                    textFormat: Text.PlainText
                }

                Text {
                    visible: !qv.grading && !!(qv.gradeObj?.misses?.length)
                    width: parent.width; wrapMode: Text.Wrap
                    font.pixelSize: qv.fullscreen ? 12 : 11; color: qv.badColor
                    text: "△ 漏项：" + (qv.gradeObj?.misses || []).join("；")
                    textFormat: Text.PlainText
                }

                AiRichText {
                    visible: !qv.grading && !!(qv.gradeObj?.correction)
                    width: parent.width
                    rawText: "**修正表达**：" + String(qv.gradeObj?.correction || "")
                    fontSize: qv.fullscreen ? 12 : 11
                    ink: win.ink
                }

                AiRichText {
                    visible: !qv.grading && (qv.isTF || qv.isMCQ) && !!qv.question?.explanation
                    width: parent.width
                    rawText: "**解析**：" + String(qv.question?.explanation || "")
                    fontSize: qv.fullscreen ? 13 : 11
                    ink: win.ink
                }
            }
        }

        // ===== Reference Answer / Key Points =====
        Rectangle {
            visible: qv.showRef && (qv.isBlank || qv.isShort) && (!!qv.question?.referenceAnswer || qv.keyPointsList.length > 0)
            width: parent.width
            implicitHeight: refCol.implicitHeight + 14
            radius: 8
            color: win.dark ? "#131c18" : "#f2f8f5"
            border.width: 1
            border.color: Qt.alpha(qv.okColor, 0.3)

            Column {
                id: refCol
                x: 12; y: 7
                width: parent.width - 24
                spacing: 4
                Text {
                    text: qv.isBlank ? "标准填空" : "参考要点"
                    font.pixelSize: 10; font.bold: true; color: qv.okColor
                }
                AiRichText {
                    width: parent.width
                    rawText: qv.keyPointsList.length > 0
                        ? qv.keyPointsList.map(k => "- " + String(k)).join("\n")
                        : String(qv.question?.referenceAnswer || "")
                    fontSize: qv.fullscreen ? 13 : 11
                    ink: win.ink
                }
            }
        }

        // ===== Socratic Follow-up =====
        Rectangle {
            visible: !!qv.socraticText
            width: parent.width
            implicitHeight: socRich.implicitHeight + 14
            radius: 8
            color: Qt.alpha(OpMeta.accent(3, win.dark), win.dark ? 0.14 : 0.08)
            border.width: 1
            border.color: Qt.alpha(OpMeta.accent(3, win.dark), 0.35)
            AiRichText {
                id: socRich
                x: 12; y: 7; width: parent.width - 24
                rawText: "**苏格拉底反问**：" + qv.socraticText
                fontSize: qv.fullscreen ? 13 : 11
                ink: win.ink
            }
        }

        // Footer actions
        RowLayout {
            width: parent.width
            spacing: 6

            Tool {
                visible: qv.submitted && ai.injectionTier >= 3
                size: 11; height: qv.fullscreen ? 30 : 24; inset: 9
                text: qv.socraticPending ? "追问中…" : "苏格拉底反问"
                enabled: !qv.socraticPending && !ai.busy
                tint: OpMeta.accent(3, win.dark)
                fill: Qt.alpha(OpMeta.accent(3, win.dark), 0.12)
                onClicked: qv.requestSocratic(qv.draftText || String(qv.savedState?.typedAnswer || ""))
            }

            Tool {
                size: 11; height: qv.fullscreen ? 30 : 24; inset: 9
                text: "存入闪卡"
                tint: win.link
                onClicked: qv.requestFlashcard(qv.question)
            }

            Item { Layout.fillWidth: true }

            Tool {
                size: qv.fullscreen ? 13 : 11
                height: qv.fullscreen ? 32 : 25
                inset: qv.fullscreen ? 16 : 10
                text: (qv.index + 1 < qv.total) ? "下一题 →" : "查看结算"
                fill: qv.submitted ? qv.tone : win.hover
                tint: qv.submitted ? "#ffffff" : win.accent
                onClicked: qv.nextClicked()
            }
        }
    }
}
