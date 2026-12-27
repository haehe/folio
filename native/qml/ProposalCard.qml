import QtQuick
import QtQuick.Controls
import QtQuick.Layouts

// Minimalist geometric proposal review card for Layer 3 ai_proposals.
// Enforces human confirmation before any document mutation; acceptance routes through Session commit (Ctrl+Z undoable).
Rectangle {
    id: card
    property var proposal: ({})
    property bool compact: false
    property bool checkable: false
    property bool checked: true
    property bool expanded: !compact

    signal accepted(var result)
    signal rejected(string proposalId)
    signal retryRequested(var proposal)

    readonly property string pid: String(proposal?.proposalId || "")
    readonly property string pType: String(proposal?.proposalType || "edit_body")
    readonly property string status: String(proposal?.status || "pending")
    readonly property bool isStale: status === "stale"
    readonly property var patchObj: {
        try {
            const raw = String(proposal?.proposedPatch || "")
            return raw ? JSON.parse(raw) : {}
        } catch (e) {
            return {}
        }
    }
    readonly property string typeLabel: pType === "fill_sheet" ? "补全槽位"
        : pType === "create_fragment" ? "新建碎片"
        : pType === "add_flashcards" ? "新增闪卡"
        : "修改提案"
    readonly property string targetLabel: {
        if (pType === "fill_sheet") {
            const pt = String(patchObj.partTitle || proposal?.proposedTitle || "")
            const sh = String(patchObj.sheetTitle || "")
            return (pt ? pt + " · " : "") + sh
        }
        return String(proposal?.proposedTitle || "")
    }
    readonly property string previewText: {
        if (pType === "fill_sheet" && patchObj.addedBullets) return String(patchObj.addedBullets)
        return String(proposal?.proposedBody || "")
    }
    readonly property string operatorLabel: String(patchObj.operator || "")
    readonly property color barColor: isStale ? "#d97706"
        : pType === "create_fragment" ? (win.dark ? "#2dd4bf" : "#0f766e")
        : pType === "add_flashcards" ? (win.dark ? "#818cf8" : "#4f46e5")
        : win.accent

    width: parent ? parent.width : 320
    implicitHeight: bodyCol.implicitHeight + 18
    height: implicitHeight
    radius: 8
    color: win.dark ? "#171a1f" : "#fbfcfa"
    border.width: 1
    border.color: isStale ? Qt.alpha("#d97706", 0.55) : win.line
    clip: true

    // Crisp 2.5px geometric left accent bar.
    Rectangle {
        x: 0; y: 0; width: 3; height: parent.height
        color: card.barColor
    }

    ColumnLayout {
        id: bodyCol
        x: 11; y: 9
        width: parent.width - 20
        spacing: 6

        RowLayout {
            Layout.fillWidth: true
            spacing: 6

            Rectangle {
                visible: card.checkable && !card.isStale
                Layout.preferredWidth: 15; Layout.preferredHeight: 15
                radius: 4
                color: card.checked ? card.barColor : "transparent"
                border.width: 1.5
                border.color: card.checked ? card.barColor : win.muted
                Text {
                    anchors.centerIn: parent
                    visible: card.checked
                    text: "✓"; font.pixelSize: 10; font.bold: true; color: "#ffffff"
                }
                MouseArea {
                    anchors.fill: parent
                    cursorShape: Qt.PointingHandCursor
                    onClicked: card.checked = !card.checked
                }
            }

            Rectangle {
                height: 18; radius: 4
                width: typeTxt.implicitWidth + 10
                color: Qt.alpha(card.barColor, win.dark ? 0.22 : 0.12)
                Text {
                    id: typeTxt; anchors.centerIn: parent
                    text: card.isStale ? "已过期" : card.typeLabel
                    font.pixelSize: 10; font.bold: true
                    color: card.barColor
                    textFormat: Text.PlainText
                }
            }

            Text {
                Layout.fillWidth: true
                text: card.targetLabel
                font.pixelSize: 12; font.bold: true
                color: win.ink
                elide: Text.ElideRight; textFormat: Text.PlainText
            }

            Text {
                visible: !!card.operatorLabel
                text: card.operatorLabel
                font.pixelSize: 10
                color: win.muted
                textFormat: Text.PlainText
            }

            Tool {
                Layout.preferredWidth: 22; Layout.preferredHeight: 20
                size: 10; inset: 2
                text: card.expanded ? "▾" : "▸"
                tint: win.muted
                onClicked: card.expanded = !card.expanded
            }
        }

        Text {
            visible: !!proposal?.rationale
            Layout.fillWidth: true
            text: String(proposal?.rationale || "")
            font.pixelSize: 11; color: win.muted
            wrapMode: Text.Wrap; textFormat: Text.PlainText
        }

        Rectangle {
            visible: card.expanded && card.previewText.length > 0
            Layout.fillWidth: true
            implicitHeight: Math.min(260, previewRich.implicitHeight + 14)
            radius: 6
            color: win.dark ? "#111317" : "#f4f5f2"
            border.width: 1; border.color: win.line
            clip: true

            Flickable {
                anchors.fill: parent
                anchors.margins: 7
                contentWidth: width
                contentHeight: previewRich.implicitHeight
                boundsBehavior: Flickable.StopAtBounds
                clip: true

                AiRichText {
                    id: previewRich
                    width: parent.width
                    rawText: card.previewText
                    ink: win.ink
                    fontSize: 12
                }
            }
        }

        Text {
            visible: card.isStale
            Layout.fillWidth: true
            wrapMode: Text.Wrap; font.pixelSize: 11
            color: win.dark ? "#fcd34d" : "#b45309"
            text: "原文在提案生成后已修改，为避免覆盖，此提案已锁定。"
        }

        RowLayout {
            Layout.fillWidth: true
            spacing: 6

            Item { Layout.fillWidth: true }

            Tool {
                size: 11; height: 24; inset: 8
                text: "放弃"
                tint: win.muted
                onClicked: {
                    if (store.aiRejectProposal(card.pid)) card.rejected(card.pid)
                }
            }

            Tool {
                visible: card.isStale
                size: 11; height: 24; inset: 9
                text: "重试"
                tint: "#d97706"
                fill: Qt.alpha("#d97706", 0.14)
                onClicked: card.retryRequested(card.proposal)
            }

            Tool {
                visible: !card.isStale
                size: 11; height: 24; inset: 10
                text: "采纳"
                tint: "#ffffff"
                fill: card.barColor
                onClicked: {
                    const res = store.aiAcceptProposal(card.pid)
                    if (res && res.ok) card.accepted(res)
                }
            }
        }
    }
}
