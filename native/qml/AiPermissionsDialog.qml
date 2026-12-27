import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import "OperatorMeta.js" as OpMeta

// Standalone authorization-style modal dialog for granular AI capability permissions.
// Every write capability still stages proposals in Layer 3 and requires manual confirmation + Ctrl+Z undo.
Popup {
    id: permDlg
    objectName: "aiPermissionsDialog"
    parent: win.contentItem
    anchors.centerIn: parent
    modal: true
    focus: true
    z: 260
    padding: 0
    width: Math.min(720, win.width * 0.90)
    height: Math.max(360, Math.min(640, win.height * 0.84))
    closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutside

    Overlay.modal: Rectangle {
        color: win.dark ? "#88000000" : "#5535383b"
        MouseArea {
            anchors.fill: parent
            hoverEnabled: true
            acceptedButtons: Qt.AllButtons
            preventStealing: true
            onPressed: m => { m.accepted = true; permDlg.close() }
            onWheel: e => e.accepted = true
            HoverHandler { blocking: true }
        }
    }

    background: Paper {
        lift: true
        radius: 12
        color: win.surface
        border.width: 1
        border.color: win.line
        MouseArea {
            anchors.fill: parent
            hoverEnabled: true
            acceptedButtons: Qt.AllButtons
            preventStealing: true
            onPressed: m => m.accepted = true
            onWheel: e => e.accepted = true
            HoverHandler { blocking: true }
        }
    }

    readonly property var catalog: ai.featureCatalog || []
    readonly property int totalCount: catalog.length
    readonly property int enabledCount: ai.enabledFeatureCount
    readonly property color tierTone: OpMeta.accent(ai.injectionTier, win.dark)

    contentItem: ColumnLayout {
        spacing: 0

        // Header
        RowLayout {
            Layout.fillWidth: true
            Layout.leftMargin: 20
            Layout.rightMargin: 14
            Layout.topMargin: 16
            Layout.bottomMargin: 12
            spacing: 10

            OperatorEmblem {
                Layout.preferredWidth: 22
                Layout.preferredHeight: 22
                size: 22
                tier: ai.injectionTier
                strokeColor: permDlg.tierTone
            }
            Column {
                Layout.fillWidth: true
                spacing: 2
                Text {
                    text: "AI 功能授权与能力明细"
                    font.pixelSize: 16; font.bold: true; color: win.ink
                    textFormat: Text.PlainText
                }
                Text {
                    text: "当前操作者：" + OpMeta.info(ai.injectionTier).name + " · 已启用 " + permDlg.enabledCount + " / " + permDlg.totalCount + " 项能力（所有写入均经提案核对且支持 Ctrl+Z 撤回）"
                    font.pixelSize: 11; color: win.muted
                    textFormat: Text.PlainText
                    elide: Text.ElideRight
                    width: parent.width
                }
            }
            Tool {
                width: 28; height: 28; inset: 5; steady: true
                symbol: "close"; tint: win.muted; hint: "关闭授权窗口"
                onClicked: permDlg.close()
            }
        }

        // Quick action bar
        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: 42
            color: win.tools

            Rectangle { anchors.top: parent.top; width: parent.width; height: 1; color: win.line }
            Rectangle { anchors.bottom: parent.bottom; width: parent.width; height: 1; color: win.line }

            RowLayout {
                anchors.fill: parent
                anchors.leftMargin: 20
                anchors.rightMargin: 20
                spacing: 8

                Text {
                    Layout.fillWidth: true
                    visible: ai.injectionTier > 0
                    font.pixelSize: 12; color: win.muted
                    text: "默认随档位自动解锁（Metis Lv.2 起已包含智能排序与知识梳理），也可按项单独授权。"
                    textFormat: Text.PlainText
                    elide: Text.ElideRight
                }
                Text {
                    Layout.fillWidth: true
                    visible: ai.injectionTier === 0
                    font.pixelSize: 12; color: win.dark ? "#fbbf24" : "#b45309"
                    text: "当前处于 Off 纯本地模式，所有联网能力已暂停；点右侧「全部启用」将自动切至 Hebe。"
                    textFormat: Text.PlainText
                    elide: Text.ElideRight
                }
                Tool {
                    height: 26; size: 12; inset: 10; steady: true
                    text: "全部启用"
                    fill: win.dark ? "#1e324d" : Qt.alpha(win.accent, 0.14)
                    tint: win.dark ? "#93c5fd" : win.accent
                    onClicked: {
                        ai.enableAllFeatures()
                        win.notify("已启用全部 AI 功能权限")
                    }
                }
                Tool {
                    height: 26; size: 12; inset: 10; steady: true
                    text: "恢复档位默认"
                    fill: "transparent"
                    tint: win.muted
                    onClicked: {
                        ai.resetFeatureOverrides()
                        win.notify("已恢复当前档位默认权限")
                    }
                }
            }
        }

        // Scrollable capability rows
        Flickable {
            id: permFlick
            Layout.fillWidth: true
            Layout.fillHeight: true
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            contentWidth: width
            contentHeight: permCol.implicitHeight + 24
            ScrollBar.vertical: ScrollBar { width: 6 }

            Column {
                id: permCol
                x: 20; y: 12
                width: Math.max(80, permFlick.width - 40)
                spacing: 6

                Repeater {
                    model: permDlg.catalog
                    Rectangle {
                        width: permCol.width
                        implicitHeight: rowContent.implicitHeight + 20
                        height: implicitHeight
                        radius: 8
                        readonly property bool isOn: !!modelData.enabled
                        readonly property bool isCustom: modelData.overrideState !== "auto"
                        color: isOn
                            ? (win.dark ? "#1b2430" : "#f6f8fb")
                            : (win.dark ? "#1a1a1a" : "#f6f6f3")

                        RowLayout {
                            id: rowContent
                            x: 14; y: 10
                            width: parent.width - 28
                            spacing: 12

                            // Status dot
                            Rectangle {
                                Layout.preferredWidth: 8
                                Layout.preferredHeight: 8
                                radius: 4
                                color: isOn ? (win.dark ? "#4ade80" : "#16a34a") : Qt.alpha(win.muted, 0.45)
                            }

                            Column {
                                Layout.fillWidth: true
                                spacing: 3

                                Flow {
                                    width: parent.width
                                    spacing: 6
                                    Text {
                                        text: modelData.name
                                        font.pixelSize: 13; font.bold: true
                                        color: isOn ? win.ink : win.muted
                                        textFormat: Text.PlainText
                                    }
                                    Rectangle {
                                        height: 17; radius: 4
                                        width: tierLbl.implicitWidth + 10
                                        color: Qt.alpha(OpMeta.accent(modelData.minTier, win.dark), win.dark ? 0.18 : 0.10)
                                        Text {
                                            id: tierLbl
                                            anchors.centerIn: parent
                                            text: OpMeta.info(modelData.minTier).name + "+"
                                            font.pixelSize: 10
                                            color: OpMeta.accent(modelData.minTier, win.dark)
                                            textFormat: Text.PlainText
                                        }
                                    }
                                    Rectangle {
                                        height: 17; radius: 4
                                        width: permLbl.implicitWidth + 10
                                        color: modelData.writesViaProposal
                                            ? Qt.alpha("#d97706", win.dark ? 0.20 : 0.10)
                                            : Qt.alpha("#64748b", win.dark ? 0.18 : 0.10)
                                        Text {
                                            id: permLbl
                                            anchors.centerIn: parent
                                            text: modelData.writesViaProposal ? "提案写回" : "只读"
                                            font.pixelSize: 10
                                            color: modelData.writesViaProposal
                                                ? (win.dark ? "#fbbf24" : "#b45309")
                                                : win.muted
                                            textFormat: Text.PlainText
                                        }
                                    }
                                    Text {
                                        visible: isCustom
                                        text: "· 已手动覆盖"
                                        font.pixelSize: 10
                                        color: win.accent
                                        textFormat: Text.PlainText
                                        anchors.verticalCenter: parent.verticalCenter
                                    }
                                }

                                Text {
                                    width: parent.width
                                    wrapMode: Text.Wrap
                                    font.pixelSize: 12
                                    color: win.muted
                                    text: modelData.description
                                    textFormat: Text.PlainText
                                }
                            }

                            Tool {
                                visible: isCustom
                                height: 24; size: 10; inset: 6; steady: true
                                text: "默认"
                                tint: win.muted
                                hint: "恢复跟随当前档位默认规则"
                                onClicked: ai.setFeatureOverride(modelData.key, "auto")
                            }

                            Tool {
                                Layout.preferredWidth: 58
                                height: 26; size: 11; inset: 8; steady: true
                                text: isOn ? "已启用" : "已关闭"
                                fill: isOn ? (win.dark ? "#1e324d" : Qt.alpha(win.accent, 0.14)) : win.soft
                                tint: isOn ? (win.dark ? "#93c5fd" : win.accent) : win.muted
                                onClicked: {
                                    if (ai.injectionTier <= 0 && !isOn) ai.injectionTier = 1
                                    ai.setFeatureOverride(modelData.key, isOn ? "off" : "on")
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
