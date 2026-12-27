import QtQuick
import QtQuick.Controls
import QtQuick.Layouts

// User-confirmed modal preview for bulk Sheet structural refactors
// (merge / rename / remove_if_empty) triggered by Grill-Me or DeepSeek Agent.
Popup {
    id: dlg
    objectName: "sheetRefactorDialog"
    parent: Overlay.overlay
    anchors.centerIn: parent
    modal: true
    focus: true
    z: 280
    padding: 0
    width: Math.min(640, win.width * 0.88)
    height: Math.max(320, Math.min(560, win.height * 0.80))
    closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutside

    property var plan: null
    readonly property var ops: plan ? win.toArray(plan.operations) : []
    readonly property var items: plan ? win.toArray(plan.items) : []
    readonly property int matchedCount: plan ? Number(plan.matchedCount || items.length) : 0

    function openPlan(p) {
        if (!p) return
        plan = p
        open()
    }

    function opLabel(o) {
        const op = String(o.op || "")
        if (op === "merge") return "合并：" + o.source + " → " + o.target
        if (op === "rename") return "重命名：" + o.source + " → " + o.target
        if (op === "remove_if_empty") return "清理空槽位：" + o.source
        return op + "：" + o.source
    }

    Overlay.modal: Rectangle {
        color: win.dark ? "#88000000" : "#5535383b"
        MouseArea {
            anchors.fill: parent; hoverEnabled: true; acceptedButtons: Qt.AllButtons; preventStealing: true
            onPressed: m => { m.accepted = true; dlg.close() }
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

    contentItem: ColumnLayout {
        spacing: 0

        RowLayout {
            Layout.fillWidth: true
            Layout.preferredHeight: 54
            Layout.leftMargin: 20; Layout.rightMargin: 14
            spacing: 10
            Column {
                Layout.fillWidth: true; spacing: 2
                Text { text: "确认批量迁移 Sheet 槽位"; font.pixelSize: 15; font.bold: true; color: win.ink; textFormat: Text.PlainText }
                Text { text: "将在 " + dlg.matchedCount + " 个碎片中应用以下改动，支持 Ctrl+Z 一键撤回"; font.pixelSize: 11; color: win.muted; textFormat: Text.PlainText }
            }
            Tool { width: 28; height: 28; inset: 5; steady: true; symbol: "close"; tint: win.muted; onClicked: dlg.close() }
        }

        Rectangle { Layout.fillWidth: true; Layout.preferredHeight: 1; color: win.line }

        Flickable {
            id: flick
            Layout.fillWidth: true
            Layout.fillHeight: true
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            contentWidth: width
            contentHeight: bodyCol.implicitHeight + 28
            ScrollBar.vertical: ScrollBar { width: 5 }

            Column {
                id: bodyCol
                x: 20; y: 14; width: Math.max(80, flick.width - 40)
                spacing: 12

                Flow {
                    width: parent.width; spacing: 6
                    Repeater {
                        model: dlg.ops
                        Rectangle {
                            height: 26; radius: 6; width: opTxt.implicitWidth + 16
                            color: Qt.alpha(win.accent, win.dark ? 0.22 : 0.12)
                            border.width: 1; border.color: Qt.alpha(win.accent, 0.45)
                            Text { id: opTxt; anchors.centerIn: parent; text: dlg.opLabel(modelData); font.pixelSize: 12; font.bold: true; color: win.accent; textFormat: Text.PlainText }
                        }
                    }
                }

                Text {
                    visible: dlg.matchedCount === 0
                    width: parent.width; font.pixelSize: 13; color: win.muted
                    text: "当前范围内没有需要变更的碎片。"
                }

                Column {
                    width: parent.width; spacing: 6
                    Repeater {
                        model: dlg.items
                        Rectangle {
                            width: bodyCol.width
                            implicitHeight: itemCol.implicitHeight + 14
                            height: implicitHeight
                            radius: 8
                            color: win.dark ? "#181c22" : "#f5f6f3"
                            border.width: 1; border.color: win.line
                            Column {
                                id: itemCol
                                x: 12; y: 7; width: parent.width - 24; spacing: 3
                                RowLayout {
                                    width: parent.width; spacing: 6
                                    Text { Layout.fillWidth: true; elide: Text.ElideRight; text: String(modelData.title || "无标题"); font.pixelSize: 13; font.bold: true; color: win.ink; textFormat: Text.PlainText }
                                    Text { font.pixelSize: 11; color: win.muted; text: String(modelData.docTitle || ""); textFormat: Text.PlainText }
                                }
                                Text {
                                    width: parent.width; wrapMode: Text.Wrap; font.pixelSize: 11; color: win.muted; textFormat: Text.PlainText
                                    text: win.toArray(modelData.beforeSheets).join(" · ") + "  →  " + win.toArray(modelData.afterSheets).join(" · ")
                                }
                            }
                        }
                    }
                }
            }
        }

        Rectangle { Layout.fillWidth: true; Layout.preferredHeight: 1; color: win.line }

        RowLayout {
            Layout.fillWidth: true
            Layout.preferredHeight: 54
            Layout.leftMargin: 16; Layout.rightMargin: 16
            spacing: 8
            Text { Layout.fillWidth: true; font.pixelSize: 11; color: win.muted; text: "所有非空内容均完整保留，不会覆盖或丢失正文。" }
            Tool { height: 30; size: 12; inset: 12; steady: true; text: "取消"; tint: win.muted; onClicked: dlg.close() }
            Tool {
                height: 30; size: 12; inset: 14; steady: true
                enabled: dlg.matchedCount > 0
                text: "确认批量执行 (" + dlg.matchedCount + " 个碎片)"
                fill: win.accent; tint: "#ffffff"
                onClicked: {
                    const res = ai.applySheetRefactor(dlg.ops, String(dlg.plan?.docId || ""))
                    dlg.close()
                    if (res && res.ok) win.notify("已完成 " + (res.updatedCount || 0) + " 个碎片的 Sheet 批量迁移（可 Ctrl+Z 撤回）")
                    else win.notify(res?.reason || "批量迁移失败")
                }
            }
        }
    }
}
