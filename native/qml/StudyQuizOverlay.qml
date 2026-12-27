import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import "OperatorMeta.js" as OpMeta

// Fullscreen distraction-free Focus Review & Exam Theater.
// Shares live state 1:1 with Study.qml (`study`) so expanding or collapsing never loses progress.
Item {
    id: overlay
    objectName: "studyQuizOverlay"
    parent: Overlay.overlay
    anchors.fill: parent
    z: 220
    visible: open && !testing

    property bool open: false

    readonly property color activeTone: OpMeta.accent(ai.injectionTier, win.dark)
    readonly property int activeUnifiedMode: study.reviewSubTab === 0 ? 0
        : (study.reviewSubTab === 1 ? (study.blindMode === 0 ? 1 : 2) : 3)

    Shortcut {
        sequence: "Escape"
        enabled: overlay.open
        onActivated: overlay.open = false
    }
    Shortcut {
        sequence: "T"
        enabled: overlay.open && overlay.activeUnifiedMode === 3 && !!study.activeQuizQ && !study.quizFinished && study.activeQuizQ.type === "true_false"
        onActivated: if (fullQuizView) fullQuizView.chooseBool(true)
    }
    Shortcut {
        sequence: "F"
        enabled: overlay.open && overlay.activeUnifiedMode === 3 && !!study.activeQuizQ && !study.quizFinished && study.activeQuizQ.type === "true_false"
        onActivated: if (fullQuizView) fullQuizView.chooseBool(false)
    }
    Shortcut {
        sequence: "A"
        enabled: overlay.open && overlay.activeUnifiedMode === 3 && !!study.activeQuizQ && !study.quizFinished && study.activeQuizQ.type === "mcq"
        onActivated: if (fullQuizView) fullQuizView.chooseOption(0)
    }
    Shortcut {
        sequence: "B"
        enabled: overlay.open && overlay.activeUnifiedMode === 3 && !!study.activeQuizQ && !study.quizFinished && study.activeQuizQ.type === "mcq"
        onActivated: if (fullQuizView) fullQuizView.chooseOption(1)
    }
    Shortcut {
        sequence: "C"
        enabled: overlay.open && overlay.activeUnifiedMode === 3 && !!study.activeQuizQ && !study.quizFinished && study.activeQuizQ.type === "mcq"
        onActivated: if (fullQuizView) fullQuizView.chooseOption(2)
    }
    Shortcut {
        sequence: "D"
        enabled: overlay.open && overlay.activeUnifiedMode === 3 && !!study.activeQuizQ && !study.quizFinished && study.activeQuizQ.type === "mcq"
        onActivated: if (fullQuizView) fullQuizView.chooseOption(3)
    }

    function selectUnifiedMode(idx) {
        if (idx === 0) {
            study.reviewSubTab = 0
        } else if (idx === 1) {
            study.reviewSubTab = 1; study.blindMode = 0; study.blindRev++
        } else if (idx === 2) {
            study.reviewSubTab = 1; study.blindMode = 1; study.blindRev++
        } else {
            study.reviewSubTab = 2
        }
        study.lastGrade = null
        study.socraticPrompt = ""
    }

    // Full-screen solid backdrop + input barrier
    Rectangle {
        anchors.fill: parent
        color: win.dark ? "#0d0f13" : "#f6f7f4"
        MouseArea {
            anchors.fill: parent
            hoverEnabled: true
            acceptedButtons: Qt.AllButtons
            preventStealing: true
            onPressed: m => m.accepted = true
            onWheel: e => e.accepted = true
        }
    }

    // Top Header Bar
    Rectangle {
        id: headerBar
        width: parent.width
        height: 54
        color: win.dark ? "#13161b" : "#ffffff"
        border.width: 0

        Rectangle {
            anchors.bottom: parent.bottom
            width: parent.width; height: 1
            color: win.line
        }

        // Thin animated progress track along header bottom
        Rectangle {
            visible: overlay.activeUnifiedMode === 3 && !!study.activeQuiz && (study.activeQuiz.questions || []).length > 0
            anchors.bottom: parent.bottom; x: 0; height: 2
            readonly property int n: (study.activeQuiz?.questions || []).length
            width: n > 0 ? parent.width * ((study.quizFinished ? n : study.quizIdx + 1) / n) : 0
            color: overlay.activeTone
            Behavior on width { enabled: !win.reduced; NumberAnimation { duration: 220; easing.type: Easing.OutCubic } }
        }

        RowLayout {
            anchors.fill: parent
            anchors.leftMargin: 18
            anchors.rightMargin: 18
            spacing: 12

            // Left: 4 mode pills
            Rectangle {
                height: 32; radius: 8; color: win.soft
                Layout.preferredWidth: modeRow.implicitWidth + 6
                Row {
                    id: modeRow
                    anchors.centerIn: parent
                    spacing: 2
                    Repeater {
                        model: ["闪卡 SRS", "Sheet 盲测", "图注遮挡", "AI 抽考"]
                        Tool {
                            visible: index !== 3 || ((ai.featureCatalog || []).length >= 0 && ai.isFeatureEnabled("recall_quiz"))
                            size: 12; height: 26; inset: 10
                            text: modelData
                            fill: overlay.activeUnifiedMode === index ? win.surface : "transparent"
                            tint: overlay.activeUnifiedMode === index ? (index === 3 ? overlay.activeTone : win.ink) : win.muted
                            onClicked: overlay.selectUnifiedMode(index)
                        }
                    }
                }
            }

            Item { Layout.fillWidth: true }

            // Center: subtle operator emblem & name
            Row {
                spacing: 7
                OperatorEmblem {
                    anchors.verticalCenter: parent.verticalCenter
                    size: 16; tier: ai.injectionTier; strokeColor: overlay.activeTone
                }
                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    text: OpMeta.info(ai.injectionTier).name + " · " + OpMeta.info(ai.injectionTier).levelTag
                    font.pixelSize: 12; font.weight: Font.DemiBold
                    color: overlay.activeTone
                    textFormat: Text.PlainText
                }
            }

            Item { Layout.fillWidth: true }

            Tool {
                size: 12; height: 30; inset: 12
                text: "收起回侧栏  Esc"
                fill: win.soft; tint: win.ink
                onClicked: overlay.open = false
            }
        }
    }

    // Spacious Centered Stage
    Flickable {
        id: stageFlick
        y: headerBar.height
        width: parent.width
        height: parent.height - y
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        contentWidth: width
        contentHeight: stageCol.implicitHeight + 64
        ScrollBar.vertical: ScrollBar { width: 6 }

        Column {
            id: stageCol
            width: Math.min(780, Math.max(320, stageFlick.width - 48))
            x: Math.round((stageFlick.width - width) / 2)
            y: 28
            spacing: 18

            // ==================== MODE 0: SRS Flashcard ====================
            Column {
                visible: overlay.activeUnifiedMode === 0
                width: parent.width
                spacing: 16

                RowLayout {
                    width: parent.width; spacing: 10
                    Text {
                        Layout.fillWidth: true
                        text: study.quiz ? "到期闪卡主动提取" : "当前卡组已全部复习完毕"
                        font.pixelSize: 18; font.bold: true; color: win.ink
                        textFormat: Text.PlainText
                    }
                    ComboBox {
                        visible: (study.dataView.decks || []).length > 0
                        Layout.preferredWidth: 160; Layout.preferredHeight: 30
                        model: study.dataView.decks || []
                        textRole: "title"
                        currentIndex: {
                            const list = study.dataView.decks || []
                            for (let i = 0; i < list.length; i++) if (list[i].id === study.deck) return i
                            return list.length ? 0 : -1
                        }
                        onActivated: idx => {
                            const list = study.dataView.decks || []
                            if (idx >= 0 && idx < list.length) {
                                study.selectDeckId(list[idx].id)
                            }
                        }
                    }
                    Tool {
                        size: 11; height: 28; inset: 9; steady: true
                        text: "侧栏管理"
                        fill: win.soft; tint: win.muted
                        hint: "在侧栏新建/重命名卡组或手动增删闪卡"
                        onClicked: { overlay.open = false; study.tab = 2; study.reviewSubTab = 0; study.refresh(); study.open() }
                    }
                    Text {
                        text: "今日 " + (study.dataView.summary.reviewedToday || 0) + " 张 · 连续 " + (study.dataView.summary.streakDays || 0) + " 天"
                        font.pixelSize: 12; color: win.muted
                        textFormat: Text.PlainText
                    }
                }

                Rectangle {
                    visible: !!study.quiz
                    width: parent.width
                    implicitHeight: srsCol.implicitHeight + 44
                    radius: 14
                    color: win.surface
                    border.width: 1; border.color: win.line

                    Column {
                        id: srsCol
                        x: 26; y: 22; width: parent.width - 52; spacing: 16

                        RowLayout {
                            width: parent.width
                            Rectangle {
                                height: 22; radius: 5; width: deckTag.implicitWidth + 12
                                color: Qt.alpha(win.accent, 0.12)
                                Text {
                                    id: deckTag; anchors.centerIn: parent
                                    text: study.dataView.decks.find(d => d.id === study.deck)?.title || "闪卡"
                                    font.pixelSize: 11; font.bold: true; color: win.accent
                                }
                            }
                            Item { Layout.fillWidth: true }
                            Tool {
                                visible: !!study.currentCardSource
                                size: 11; height: 24; inset: 8; text: "回原碎片 ↗"; tint: win.link
                                onClicked: {
                                    overlay.open = false
                                    study.jumpToFragment(study.currentCardSource.docId, study.currentCardSource.partId, study.currentCardSource.sheet)
                                }
                            }
                        }

                        AiRichText {
                            width: parent.width
                            rawText: String(study.quiz?.front || "")
                            fontSize: 17
                            ink: win.ink
                        }

                        Text {
                            visible: !!study.quiz?.hint
                            width: parent.width; wrapMode: Text.Wrap
                            font.pixelSize: 12; color: win.muted
                            text: "提示：" + String(study.quiz?.hint || "")
                            textFormat: Text.PlainText
                        }

                        // Active recall multiline box (gated by recall_quiz)
                        Column {
                            visible: (ai.featureCatalog || []).length >= 0 && ai.isFeatureEnabled("recall_quiz")
                            width: parent.width; spacing: 8
                            Rectangle {
                                width: parent.width; height: 116; radius: 9
                                color: win.dark ? "#111418" : "#fbfcfa"
                                border.width: fullSrsInput.activeFocus ? 1.5 : 1
                                border.color: fullSrsInput.activeFocus ? OpMeta.accent(2, win.dark) : win.line
                                ScrollView {
                                    anchors.fill: parent; anchors.margins: 4; clip: true
                                    TextArea {
                                        id: fullSrsInput
                                        font.pixelSize: 14; color: win.ink
                                        wrapMode: TextEdit.Wrap; selectByMouse: true
                                        placeholderText: "先凭记忆写出答案要点，再交由 Metis 逐点批改…"
                                        placeholderTextColor: win.muted
                                        background: null
                                    }
                                }
                            }
                            Row {
                                spacing: 8
                                Tool {
                                    size: 12; height: 30; inset: 14
                                    text: study.grading ? "批改中…" : "AI 批改"
                                    enabled: !study.grading && !ai.busy && !!fullSrsInput.text.trim()
                                    fill: OpMeta.accent(2, win.dark); tint: "#ffffff"
                                    onClicked: {
                                        if (!ai.configured) { win.openAiSettings(); return }
                                        study.grading = true; study.revealed = true
                                        ai.gradeRecallAnswer(study.quiz.front, study.quiz.back, fullSrsInput.text,
                                            study.currentCardSource?.partId || "", study.currentCardSource?.sheet || "")
                                    }
                                }
                                Tool {
                                    visible: !!study.lastGrade && ((ai.featureCatalog || []).length >= 0 && ai.isFeatureEnabled("socratic_reasoner"))
                                    size: 12; height: 30; inset: 12
                                    text: study.socraticPending ? "追问中…" : "苏格拉底反问"
                                    enabled: !study.socraticPending && !ai.busy
                                    tint: OpMeta.accent(3, win.dark); fill: Qt.alpha(OpMeta.accent(3, win.dark), 0.12)
                                    onClicked: {
                                        study.socraticPending = true
                                        ai.askSocraticFollowUp(study.quiz.front, fullSrsInput.text, study.quiz.back, study.currentCardSource?.partId || "")
                                    }
                                }
                            }
                        }

                        Tool {
                            visible: !study.revealed
                            size: 13; height: 34; inset: 18
                            text: "显示参考答案"
                            fill: win.hover; tint: win.accent
                            onClicked: study.revealed = true
                        }

                        Rectangle {
                            visible: study.revealed
                            width: parent.width; implicitHeight: srsBack.implicitHeight + 20
                            radius: 9; color: win.dark ? "#131c18" : "#f2f8f5"
                            border.width: 1; border.color: Qt.alpha(win.accent, 0.3)
                            AiRichText {
                                id: srsBack; x: 14; y: 10; width: parent.width - 28
                                rawText: String(study.quiz?.back || "")
                                fontSize: 15; ink: win.ink
                            }
                        }

                        Rectangle {
                            visible: !!study.lastGrade
                            width: parent.width; implicitHeight: fsGradeCol.implicitHeight + 16
                            radius: 9; color: win.tools; border.width: 1; border.color: OpMeta.accent(2, win.dark)
                            Column {
                                id: fsGradeCol; x: 14; y: 8; width: parent.width - 28; spacing: 4
                                Text {
                                    font.pixelSize: 13; font.bold: true; color: OpMeta.accent(2, win.dark)
                                    text: "得分 " + (study.lastGrade?.score ?? "--") + " · " + String(study.lastGrade?.verdict || "")
                                    textFormat: Text.PlainText
                                }
                                Text {
                                    visible: !!(study.lastGrade?.hits?.length); width: parent.width; wrapMode: Text.Wrap
                                    font.pixelSize: 12; color: win.dark ? "#4ade80" : "#15803d"
                                    text: "✓ " + (study.lastGrade?.hits || []).join("；")
                                    textFormat: Text.PlainText
                                }
                                Text {
                                    visible: !!(study.lastGrade?.misses?.length); width: parent.width; wrapMode: Text.Wrap
                                    font.pixelSize: 12; color: win.dark ? "#f87171" : "#b91c1c"
                                    text: "△ " + (study.lastGrade?.misses || []).join("；")
                                    textFormat: Text.PlainText
                                }
                                Text {
                                    visible: !!study.socraticPrompt; width: parent.width; wrapMode: Text.Wrap
                                    font.pixelSize: 12; color: OpMeta.accent(3, win.dark)
                                    text: "？ " + study.socraticPrompt
                                    textFormat: Text.PlainText
                                }
                            }
                        }

                        RowLayout {
                            visible: study.revealed
                            width: parent.width; spacing: 10
                            Repeater {
                                model: ["重来", "困难", "良好", "简单"]
                                Rectangle {
                                    Layout.fillWidth: true; Layout.preferredHeight: 40; radius: 8
                                    readonly property string rCode: ["again", "hard", "good", "easy"][index]
                                    readonly property bool rec: !!study.lastGrade && study.lastGrade.suggestedRating === rCode
                                    color: rec ? Qt.alpha(OpMeta.accent(2, win.dark), 0.18) : (rateArea.containsMouse ? win.hover : win.soft)
                                    border.width: rec ? 2 : 1
                                    border.color: rec ? OpMeta.accent(2, win.dark) : win.line
                                    Text {
                                        anchors.centerIn: parent
                                        text: (index + 1) + " · " + modelData
                                        font.pixelSize: 13; font.bold: rec
                                        color: rec ? OpMeta.accent(2, win.dark) : win.ink
                                    }
                                    MouseArea {
                                        id: rateArea; anchors.fill: parent; hoverEnabled: true; cursorShape: Qt.PointingHandCursor
                                        onClicked: {
                                            if (study.mutate("rateFlashcard", [study.quiz.id, rCode])) {
                                                study.revealed = false; study.lastGrade = null; study.socraticPrompt = ""
                                                fullSrsInput.clear()
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // ==================== MODE 1 & 2: Zero-Token Blind Test ====================
            Column {
                visible: overlay.activeUnifiedMode === 1 || overlay.activeUnifiedMode === 2
                width: parent.width
                spacing: 16

                RowLayout {
                    width: parent.width
                    Text {
                        Layout.fillWidth: true
                        text: overlay.activeUnifiedMode === 1 ? "Sheet 槽位盲测（零 Token）" : "图注点位遮挡盲测（零 Token）"
                        font.pixelSize: 18; font.bold: true; color: win.ink
                        textFormat: Text.PlainText
                    }
                    Tick {
                        text: "仅当前文档"
                        checked: study.blindCurrentDocOnly
                        onToggled: study.blindCurrentDocOnly = checked
                    }
                }

                Text {
                    visible: !study.activeBlindItem
                    width: parent.width; topPadding: 36
                    horizontalAlignment: Text.AlignHCenter; wrapMode: Text.Wrap
                    font.pixelSize: 14; color: win.muted
                    text: overlay.activeUnifiedMode === 1
                        ? "当前范围暂无带内容的 Sheet 槽位。"
                        : "当前范围暂无带坐标的图注点位，在图片右键打开图注并双击添加点位即可盲测。"
                }

                Rectangle {
                    visible: !!study.activeBlindItem
                    width: parent.width
                    implicitHeight: fBlindCol.implicitHeight + 42
                    radius: 14; color: win.surface; border.width: 1; border.color: win.line

                    Column {
                        id: fBlindCol
                        x: 26; y: 21; width: parent.width - 52; spacing: 14

                        RowLayout {
                            width: parent.width; spacing: 8
                            Rectangle {
                                height: 22; radius: 5; width: fbPill.implicitWidth + 12
                                color: Qt.alpha(win.accent, 0.12)
                                Text {
                                    id: fbPill; anchors.centerIn: parent
                                    font.pixelSize: 11; font.bold: true; color: win.accent
                                    text: overlay.activeUnifiedMode === 1
                                        ? String(study.activeBlindItem?.sheet || "")
                                        : ("标记点 #" + ((study.activeBlindItem?.targetPinIndex || 0) + 1))
                                }
                            }
                            Text {
                                Layout.fillWidth: true; elide: Text.ElideRight
                                font.pixelSize: 16; font.bold: true; color: win.ink
                                text: String(study.activeBlindItem?.title || "")
                                textFormat: Text.PlainText
                            }
                            Text {
                                font.pixelSize: 12; color: win.muted
                                text: ((study.blindIndex % Math.max(1, study.activeBlindList.length)) + 1) + " / " + study.activeBlindList.length
                            }
                        }

                        // Large crisp Image Occlusion diagram viewport
                        Rectangle {
                            visible: overlay.activeUnifiedMode === 2 && !!study.activeBlindItem?.asset
                            width: parent.width
                            height: Math.min(480, Math.max(280, Math.round(overlay.height * 0.50)))
                            radius: 10; color: win.dark ? "#111317" : "#f2f3f0"
                            border.width: 1; border.color: win.line; clip: true

                            Image {
                                id: fullBlindImg
                                anchors.fill: parent; anchors.margins: 10
                                fillMode: Image.PreserveAspectFit
                                source: (overlay.activeUnifiedMode === 2 && study.activeBlindItem?.asset) ? store.asset(study.activeBlindItem.asset) : ""

                                Repeater {
                                    model: (overlay.activeUnifiedMode === 2 && study.activeBlindItem?.pins) ? study.activeBlindItem.pins : []
                                    Rectangle {
                                        readonly property bool isTarget: index === study.activeBlindItem.targetPinIndex
                                        readonly property real drawW: fullBlindImg.paintedWidth
                                        readonly property real drawH: fullBlindImg.paintedHeight
                                        readonly property real ox: (fullBlindImg.width - drawW) / 2
                                        readonly property real oy: (fullBlindImg.height - drawH) / 2
                                        x: ox + (Number(modelData.x) || 0.5) * drawW - width / 2
                                        y: oy + (Number(modelData.y) || 0.5) * drawH - height / 2
                                        width: isTarget ? 22 : 12; height: width; radius: width / 2
                                        color: isTarget ? (study.blindRevealed ? "#16a34a" : "#ef4444") : Qt.rgba(1, 1, 1, 0.52)
                                        border.width: 2; border.color: "#ffffff"
                                        SequentialAnimation on opacity {
                                            running: isTarget && !study.blindRevealed && !win.reduced
                                            loops: Animation.Infinite
                                            NumberAnimation { from: 1.0; to: 0.35; duration: 540 }
                                            NumberAnimation { from: 0.35; to: 1.0; duration: 540 }
                                        }
                                    }
                                }
                            }
                        }

                        Rectangle {
                            width: parent.width; height: 96; radius: 9
                            color: win.dark ? "#111418" : "#fbfcfa"
                            border.width: fullBlindInput.activeFocus ? 1.5 : 1
                            border.color: fullBlindInput.activeFocus ? overlay.activeTone : win.line
                            ScrollView {
                                anchors.fill: parent; anchors.margins: 4; clip: true
                                TextArea {
                                    id: fullBlindInput
                                    font.pixelSize: 14; color: win.ink; wrapMode: TextEdit.Wrap; selectByMouse: true
                                    placeholderText: "可选：先写出你记得的内容…"
                                    placeholderTextColor: win.muted; background: null
                                }
                            }
                        }

                        Flow {
                            width: parent.width; spacing: 8
                            Tool {
                                size: 12; height: 32; inset: 14
                                text: study.blindRevealed ? "收起答案" : "揭晓答案"
                                fill: win.hover; tint: win.accent
                                onClicked: study.blindRevealed = !study.blindRevealed
                            }
                            Tool {
                                visible: (ai.featureCatalog || []).length >= 0 && ai.isFeatureEnabled("recall_quiz")
                                size: 12; height: 32; inset: 14
                                text: study.grading ? "批改中…" : "AI 批改"
                                enabled: !study.grading && !ai.busy && !!fullBlindInput.text.trim()
                                fill: OpMeta.accent(2, win.dark); tint: "#ffffff"
                                onClicked: {
                                    if (!ai.configured) { win.openAiSettings(); return }
                                    study.grading = true; study.blindRevealed = true
                                    const q = overlay.activeUnifiedMode === 1
                                        ? (study.activeBlindItem.title + " 的 " + study.activeBlindItem.sheet)
                                        : (study.activeBlindItem.title + " 原理图标记点说明")
                                    ai.gradeRecallAnswer(q, study.activeBlindItem.answer, fullBlindInput.text,
                                        study.activeBlindItem.partId, overlay.activeUnifiedMode === 1 ? study.activeBlindItem.sheet : "")
                                }
                            }
                            Tool { size: 12; height: 32; inset: 12; text: "转为 SRS 闪卡"; tint: win.link; onClicked: study.convertBlindToFlashcard() }
                            Tool {
                                size: 12; height: 32; inset: 12; text: "原碎片 ↗"; tint: win.muted
                                onClicked: {
                                    overlay.open = false
                                    study.jumpToFragment(study.activeBlindItem.docId, study.activeBlindItem.partId, overlay.activeUnifiedMode === 1 ? study.activeBlindItem.sheet : "")
                                }
                            }
                        }

                        Rectangle {
                            visible: study.blindRevealed
                            width: parent.width; implicitHeight: fbAns.implicitHeight + 18
                            radius: 9; color: win.dark ? "#131c18" : "#f2f8f5"
                            border.width: 1; border.color: Qt.alpha(win.accent, 0.35)
                            AiRichText {
                                id: fbAns; x: 14; y: 9; width: parent.width - 28
                                rawText: String(study.activeBlindItem?.answer || "")
                                fontSize: 14; ink: win.ink
                            }
                        }

                        RowLayout {
                            width: parent.width
                            Tool { size: 12; height: 32; inset: 14; text: "← 上一题"; onClicked: { study.blindIndex = Math.max(0, study.blindIndex - 1); study.blindRevealed = false; study.lastGrade = null; fullBlindInput.clear() } }
                            Item { Layout.fillWidth: true }
                            Tool { size: 12; height: 32; inset: 14; text: "下一题 →"; fill: overlay.activeTone; tint: "#ffffff"; onClicked: { study.blindIndex++; study.blindRevealed = false; study.lastGrade = null; fullBlindInput.clear() } }
                        }
                    }
                }
            }

            // ==================== MODE 3: AI Quizzing Theater ====================
            Column {
                visible: overlay.activeUnifiedMode === 3
                width: parent.width
                spacing: 16

                // Launcher when no quiz is active
                Column {
                    visible: !study.activeQuiz
                    width: parent.width
                    spacing: 16

                    Text {
                        text: "选择抽考模式与题型"
                        font.pixelSize: 20; font.bold: true; color: win.ink
                    }

                    // Question format selector pills
                    Row {
                        spacing: 8
                        Text { anchors.verticalCenter: parent.verticalCenter; text: "题型："; font.pixelSize: 12; color: win.muted }
                        Repeater {
                            model: [
                                { id: "mixed", label: "综合混排（推荐）" },
                                { id: "objective", label: "客观速测（判断+选择）" },
                                { id: "deep", label: "深度提取（填空+简答）" }
                            ]
                            Tool {
                                size: 12; height: 28; inset: 12
                                text: modelData.label
                                fill: study.quizFormatPref === modelData.id ? Qt.alpha(overlay.activeTone, 0.16) : win.soft
                                tint: study.quizFormatPref === modelData.id ? overlay.activeTone : win.ink
                                onClicked: study.quizFormatPref = modelData.id
                            }
                        }
                    }

                    // 3 clean geometric mode cards
                    RowLayout {
                        width: parent.width; spacing: 12
                        Repeater {
                            model: [
                                { mode: "slot", req: 2, gate: "recall_quiz", title: "槽位主动提取", desc: "围绕当前碎片或文档的 Sheet 槽位精准出题", count: 4 },
                                { mode: "interleave", req: 3, gate: "socratic_reasoner", title: "双链交错辨析", desc: "跨 1-2 跳邻居出场景对比题，优先抽考 ?? 疑问", count: 4 },
                                { mode: "exam", req: 4, gate: "socratic_reasoner", title: "综合模拟卷", desc: "覆盖定义、辨析、公式推导与工程陷阱", count: 6 }
                            ]
                            Rectangle {
                                Layout.fillWidth: true
                                Layout.preferredHeight: 132
                                radius: 12
                                readonly property bool unlocked: (ai.featureCatalog || []).length >= 0 && ai.isFeatureEnabled(modelData.gate)
                                visible: unlocked
                                readonly property color cTone: OpMeta.accent(modelData.req, win.dark)
                                color: unlocked ? win.surface : win.soft
                                border.width: 1
                                border.color: (modeCardArea.containsMouse && unlocked) ? cTone : win.line
                                opacity: unlocked ? 1.0 : 0.6

                                Column {
                                    x: 16; y: 14; width: parent.width - 32; spacing: 8
                                    RowLayout {
                                        width: parent.width
                                        OperatorEmblem { Layout.preferredWidth: 18; Layout.preferredHeight: 18; size: 18; tier: modelData.req; strokeColor: cTone }
                                        Text { text: "LV." + modelData.req + " · " + OpMeta.info(modelData.req).name; font.pixelSize: 11; font.bold: true; color: cTone }
                                    }
                                    Text { text: modelData.title; font.pixelSize: 15; font.bold: true; color: win.ink; textFormat: Text.PlainText }
                                    Text { width: parent.width; wrapMode: Text.Wrap; font.pixelSize: 12; color: win.muted; text: modelData.desc; textFormat: Text.PlainText }
                                }
                                MouseArea {
                                    id: modeCardArea; anchors.fill: parent; hoverEnabled: true
                                    enabled: unlocked && !study.quizLoading && !ai.busy
                                    cursorShape: enabled ? Qt.PointingHandCursor : Qt.ArrowCursor
                                    onClicked: {
                                        if (!ai.configured) { win.openAiSettings(); return }
                                        study.quizLoading = true
                                        const pid = (typeof editor !== "undefined" && editor && editor.pageOpen) ? editor.pid : ""
                                        ai.generateStudyQuiz(modelData.mode, modelData.mode === "exam" ? "" : pid, win.dataSet.id, modelData.count, study.quizFormatPref)
                                    }
                                }
                            }
                        }
                    }

                    Text {
                        visible: study.quizLoading
                        width: parent.width; horizontalAlignment: Text.AlignHCenter; topPadding: 14
                        font.pixelSize: 14; color: overlay.activeTone
                        text: "正在结合你的笔记与双链图谱编排题目…"
                    }
                    Text {
                        visible: !study.quizLoading && !((ai.featureCatalog || []).length >= 0 && ai.isFeatureEnabled("recall_quiz"))
                        width: parent.width; horizontalAlignment: Text.AlignHCenter; topPadding: 10
                        font.pixelSize: 13; color: win.muted
                        text: "请先切换至 Metis（Lv.2）或在 AI 权限授权窗口启用「抽考出题与主动批改」。"
                    }
                }

                // Active question view with dot navigator
                Column {
                    visible: !!study.activeQuiz && !study.quizFinished && !!study.activeQuizQ
                    width: parent.width
                    spacing: 14

                    RowLayout {
                        width: parent.width
                        spacing: 10
                        Text {
                            Layout.fillWidth: true
                            text: String(study.activeQuiz?.title || "AI 抽考")
                            font.pixelSize: 17; font.bold: true; color: win.ink
                            elide: Text.ElideRight; textFormat: Text.PlainText
                        }
                        Row {
                            spacing: 6
                            Repeater {
                                model: study.activeQuiz?.questions || []
                                Rectangle {
                                    readonly property var st: (study.quizStates || {})[modelData.id] || {}
                                    readonly property bool cur: index === study.quizIdx
                                    width: cur ? 28 : 22; height: 22; radius: 11
                                    color: cur ? overlay.activeTone
                                        : st.submitted
                                            ? ((st.grade ? Number(st.grade.score) >= 60 : !!st.correct) ? (win.dark ? "#166534" : "#dcfce7") : (win.dark ? "#7f1d1d" : "#fee2e2"))
                                            : win.soft
                                    border.width: cur ? 0 : 1
                                    border.color: win.line
                                    Text {
                                        anchors.centerIn: parent
                                        text: String(index + 1)
                                        font.pixelSize: 10; font.bold: cur
                                        color: cur ? "#ffffff" : win.ink
                                    }
                                    MouseArea {
                                        anchors.fill: parent; cursorShape: Qt.PointingHandCursor
                                        onClicked: { study.quizIdx = index; study.quizFinished = false }
                                    }
                                }
                            }
                        }
                        Tool {
                            size: 11; height: 26; inset: 10; text: "重出"
                            tint: win.muted
                            onClicked: { study.activeQuiz = null; study.quizFinished = false; study.quizStates = ({}) }
                        }
                    }

                    QuizQuestionView {
                        id: fullQuizView
                        width: parent.width
                        fullscreen: true
                        question: study.activeQuizQ || ({})
                        index: study.quizIdx
                        total: (study.activeQuiz?.questions || []).length
                        tier: study.activeQuiz?.tier || ai.injectionTier
                        savedState: study.activeQuizQ ? ((study.quizStates || {})[study.activeQuizQ.id] || ({})) : ({})
                        grading: study.grading
                        socraticPending: study.socraticPending
                        onAnswerStateChanged: nextSt => {
                            if (study.activeQuizQ) study.setQuizState(study.activeQuizQ.id, nextSt)
                        }
                        onRequestGrade: ans => {
                            if (!study.activeQuizQ) return
                            study.grading = true
                            ai.gradeRecallAnswer(study.activeQuizQ.prompt, study.activeQuizQ.referenceAnswer, ans,
                                study.activeQuizQ.sourcePartId || "", study.activeQuizQ.sourceSheet || "")
                        }
                        onRequestSocratic: ans => {
                            if (!study.activeQuizQ) return
                            study.socraticPending = true
                            ai.askSocraticFollowUp(study.activeQuizQ.prompt, ans, study.activeQuizQ.referenceAnswer,
                                study.activeQuizQ.sourcePartId || "")
                        }
                        onRequestFlashcard: q => study.saveQuizQuestionAsFlashcard(q)
                        onJumpSource: (pid, sh) => {
                            overlay.open = false
                            study.jumpToFragment(win.dataSet.id, pid, sh)
                        }
                        onNextClicked: {
                            const totalN = (study.activeQuiz?.questions || []).length
                            if (study.quizIdx + 1 < totalN) study.quizIdx++
                            else study.quizFinished = true
                        }
                    }
                }

                // Mastery Summary Screen
                Rectangle {
                    visible: !!study.activeQuiz && study.quizFinished
                    width: parent.width
                    implicitHeight: sumCol.implicitHeight + 48
                    radius: 14; color: win.surface; border.width: 1; border.color: win.line

                    Column {
                        id: sumCol
                        x: 28; y: 24; width: parent.width - 56; spacing: 18
                        readonly property var stats: study.quizStats()

                        RowLayout {
                            width: parent.width
                            Column {
                                Layout.fillWidth: true; spacing: 4
                                Text { text: "本次抽考结算"; font.pixelSize: 20; font.bold: true; color: win.ink }
                                Text {
                                    text: String(study.activeQuiz?.title || "") + " · 已答 " + sumCol.stats.answered + " / " + sumCol.stats.total + " 题"
                                    font.pixelSize: 12; color: win.muted; textFormat: Text.PlainText
                                }
                            }
                            Column {
                                Text {
                                    anchors.right: parent.right
                                    text: sumCol.stats.avgScore + " 分"
                                    font.pixelSize: 28; font.bold: true
                                    color: sumCol.stats.avgScore >= 75 ? (win.dark ? "#4ade80" : "#15803d") : overlay.activeTone
                                }
                                Text {
                                    anchors.right: parent.right
                                    text: "正确 / 达标 " + sumCol.stats.passed + " 题"
                                    font.pixelSize: 11; color: win.muted
                                }
                            }
                        }

                        Column {
                            width: parent.width; spacing: 8
                            Repeater {
                                model: study.activeQuiz?.questions || []
                                Rectangle {
                                    width: parent.width; height: 42; radius: 8
                                    color: win.soft
                                    readonly property var st: (study.quizStates || {})[modelData.id] || {}
                                    readonly property int sc: st.grade ? Number(st.grade.score) : (st.submitted ? (st.correct ? 100 : 0) : -1)
                                    RowLayout {
                                        anchors.fill: parent; anchors.leftMargin: 12; anchors.rightMargin: 12; spacing: 10
                                        Text {
                                            text: sc >= 60 ? "✓" : (sc >= 0 ? "✕" : "·")
                                            font.bold: true; font.pixelSize: 13
                                            color: sc >= 60 ? (win.dark ? "#4ade80" : "#15803d") : (sc >= 0 ? (win.dark ? "#f87171" : "#b91c1c") : win.muted)
                                        }
                                        Text {
                                            Layout.fillWidth: true; elide: Text.ElideRight; font.pixelSize: 12; color: win.ink
                                            text: (index + 1) + ". " + String(modelData.prompt || "").replace(/\s+/g, " ")
                                            textFormat: Text.PlainText
                                        }
                                        Text {
                                            font.pixelSize: 11; color: win.muted
                                            text: sc >= 0 ? (sc + " 分") : "未作答"
                                        }
                                    }
                                    MouseArea {
                                        anchors.fill: parent; cursorShape: Qt.PointingHandCursor
                                        onClicked: { study.quizIdx = index; study.quizFinished = false }
                                    }
                                }
                            }
                        }

                        RowLayout {
                            width: parent.width; spacing: 10
                            Tool {
                                visible: sumCol.stats.wrongCount > 0
                                size: 12; height: 34; inset: 14
                                text: "将 " + sumCol.stats.wrongCount + " 道错题打包生成闪卡提案"
                                fill: OpMeta.accent(1, win.dark); tint: "#ffffff"
                                onClicked: study.saveWrongQuizQuestionsAsFlashcards()
                            }
                            Item { Layout.fillWidth: true }
                            Tool {
                                size: 12; height: 34; inset: 14
                                text: "再出一套"
                                fill: win.hover; tint: win.accent
                                onClicked: { study.activeQuiz = null; study.quizFinished = false; study.quizStates = ({}) }
                            }
                        }
                    }
                }
            }
        }
    }
}
