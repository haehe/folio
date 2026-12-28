import QtQuick
import QtQuick.Controls
import QtQuick.Layouts

Popup {
    id: dlg
    objectName: "feedbackDialog"
    modal: true
    focus: true
    parent: Overlay.overlay
    anchors.centerIn: parent
    z: 980
    width: Math.min(540, Math.max(320, win.width - 28))
    padding: 20
    closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutside

    property string category: "功能建议"
    property string screenshotPath: ""
    property bool attachScreenshot: true
    property var sceneContext: ({})
    property bool showContext: false
    property bool showEndpointConfig: false
    property string endpointDraft: ""
    property string shotRev: ""

    function openWithCapture(ctx, shotPath) {
        sceneContext = ctx || ({})
        screenshotPath = shotPath || ""
        attachScreenshot = screenshotPath.length > 0
        shotRev = String(Date.now())
        endpointDraft = services.feedbackEndpoint
        showEndpointConfig = false
        showContext = false
        services.resetFeedbackState()
        open()
        Qt.callLater(() => msgArea.forceActiveFocus())
    }

    function sendViaGitHub() {
        const msg = msgArea.text.trim()
        if (!msg) {
            win.notify("请先写下你的想法或遇到的问题")
            return
        }
        const withShot = attachScreenshot && screenshotPath.length > 0
        if (withShot) services.copyImageToClipboard(screenshotPath)
        const url = services.buildGitHubIssueUrl(category, msg, contactField.text.trim(), sceneContext, withShot)
        Qt.openUrlExternally(url)
        win.notify(withShot ? "已打开 GitHub Issue，截屏已入剪贴板，按 Ctrl+V 即可粘贴" : "已打开预填好的 GitHub Issue 页面")
    }

    function exportLocal() {
        const msg = msgArea.text.trim() || "(未填写具体描述)"
        const url = services.exportFeedbackReport(category, msg, contactField.text.trim(), sceneContext, attachScreenshot ? screenshotPath : "")
        if (url) {
            Qt.openUrlExternally(url)
            win.notify("已导出反馈报告包到本地目录")
        } else {
            win.notify("导出报告失败")
        }
    }

    background: Rectangle {
        radius: 14
        color: win.dark ? "#161b24" : "#ffffff"
        border.width: 1
        border.color: win.dark ? "#2b374d" : "#cbd5e1"
        Shade { blur: 32; rise: 10; strength: win.dark ? 0.5 : 0.2 }
    }

    contentItem: ColumnLayout {
        spacing: 12

        // Header
        RowLayout {
            Layout.fillWidth: true
            spacing: 10
            Rectangle {
                width: 34; height: 34; radius: 10
                gradient: Gradient {
                    orientation: Gradient.Horizontal
                    GradientStop { position: 0.0; color: "#f97316" }
                    GradientStop { position: 1.0; color: "#ec4899" }
                }
                Text {
                    anchors.centerIn: parent
                    text: "✉"
                    font.pixelSize: 16
                    color: "#ffffff"
                }
            }
            ColumnLayout {
                Layout.fillWidth: true
                spacing: 1
                Text {
                    text: "意见箱 · 想法与反馈"
                    font.pixelSize: 16; font.bold: true
                    color: win.ink
                }
                Text {
                    text: "直接说说你的想法，当前界面情景与状态已自动附带"
                    font.pixelSize: 11
                    color: win.muted
                }
            }
            Tool {
                width: 28; height: 28; inset: 4; steady: true
                symbol: "settings"
                tint: dlg.showEndpointConfig ? win.accent : win.muted
                hint: "配置直发接收地址（飞书/钉钉/Discord/Formspree）"
                onClicked: dlg.showEndpointConfig = !dlg.showEndpointConfig
            }
            Tool {
                width: 28; height: 28; inset: 4; steady: true
                text: "×"
                tint: win.muted
                onClicked: dlg.close()
            }
        }

        // Category pills
        Flow {
            Layout.fillWidth: true
            spacing: 6
            Repeater {
                model: ["功能建议", "Bug 反馈", "操作手感", "其他想法"]
                Rectangle {
                    radius: 14
                    implicitWidth: catLabel.implicitWidth + 20
                    implicitHeight: 28
                    readonly property bool active: dlg.category === modelData
                    color: active ? (win.dark ? "#431407" : "#fff7ed") : (win.dark ? "#1f2633" : "#f1f5f9")
                    border.width: 1
                    border.color: active ? "#f97316" : win.line
                    Text {
                        id: catLabel
                        anchors.centerIn: parent
                        text: modelData
                        font.pixelSize: 12; font.bold: parent.active
                        color: parent.active ? (win.dark ? "#fdba74" : "#c2410c") : win.ink
                    }
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: dlg.category = modelData
                    }
                }
            }
        }

        // Main message box
        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: 112
            radius: 10
            color: win.dark ? "#0f141c" : "#f8fafc"
            border.width: 1
            border.color: msgArea.activeFocus ? "#f97316" : win.line
            ScrollView {
                anchors.fill: parent
                anchors.margins: 8
                TextArea {
                    id: msgArea
                    placeholderText: "哪里用着不顺手、遇到了什么异常，或者希望增加什么新功能？不用写步骤，软件会自动带上你当前所处的情景…"
                    placeholderTextColor: win.muted
                    color: win.ink
                    font.pixelSize: 13
                    wrapMode: Text.Wrap
                    selectByMouse: true
                    background: null
                }
            }
        }

        // Optional contact field
        InkField {
            id: contactField
            Layout.fillWidth: true
            placeholderText: "选填：邮箱 / 微信 / GitHub（方便回复或向你确认）"
        }

        // Screenshot preview + toggle
        Rectangle {
            Layout.fillWidth: true
            visible: dlg.screenshotPath.length > 0
            implicitHeight: 74
            radius: 10
            color: win.dark ? "#111620" : "#f8fafc"
            border.width: 1; border.color: win.line
            RowLayout {
                anchors.fill: parent
                anchors.margins: 8
                spacing: 10
                Rectangle {
                    Layout.preferredWidth: 104
                    Layout.preferredHeight: 58
                    radius: 6
                    clip: true
                    color: win.dark ? "#090c12" : "#e2e8f0"
                    border.width: 1; border.color: win.line
                    Image {
                        anchors.fill: parent
                        source: dlg.screenshotPath ? ("file:///" + encodeURI(dlg.screenshotPath.replace(/\\/g, "/")) + "?v=" + dlg.shotRev) : ""
                        fillMode: Image.PreserveAspectCrop
                        cache: false
                        opacity: dlg.attachScreenshot ? 1.0 : 0.35
                    }
                }
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 2
                    Tick {
                        text: "附带当前界面截屏"
                        checked: dlg.attachScreenshot
                        onToggled: dlg.attachScreenshot = checked
                    }
                    Text {
                        text: "在弹出意见箱前自动截取 · 仅用于定位问题界面"
                        font.pixelSize: 11; color: win.muted
                    }
                }
                Tool {
                    height: 26; size: 11; inset: 8; steady: true
                    text: "重截"
                    fill: win.hover
                    onClicked: {
                        dlg.close()
                        Qt.callLater(() => win.openFeedbackBox())
                    }
                }
            }
        }

        // Auto-captured context expander
        ColumnLayout {
            Layout.fillWidth: true
            spacing: 4
            RowLayout {
                Layout.fillWidth: true
                Tool {
                    height: 22; size: 11; inset: 4; steady: true
                    text: (dlg.showContext ? "▾ " : "▸ ") + "已自动捕获当前情景（绝不读取正文与 API Key）"
                    tint: win.muted
                    onClicked: dlg.showContext = !dlg.showContext
                }
            }
            Rectangle {
                visible: dlg.showContext
                Layout.fillWidth: true
                implicitHeight: ctxText.implicitHeight + 14
                radius: 8
                color: win.dark ? "#0f141c" : "#f1f5f9"
                border.width: 1; border.color: win.line
                Text {
                    id: ctxText
                    x: 10; y: 7; width: parent.width - 20
                    font.pixelSize: 11
                    lineHeight: 1.45
                    color: win.muted
                    wrapMode: Text.Wrap
                    textFormat: Text.PlainText
                    text: "版本：v" + services.appVersion + " · 视图：" + (dlg.sceneContext.view || "-")
                        + "\n库状态：" + (dlg.sceneContext.vaultType || "-")
                        + "\n主题/窗口：" + (dlg.sceneContext.theme || "-")
                        + "\nAI 状态：" + (dlg.sceneContext.aiState || "-")
                }
            }
        }

        // Optional direct webhook configuration panel
        Rectangle {
            visible: dlg.showEndpointConfig
            Layout.fillWidth: true
            implicitHeight: epCol.implicitHeight + 16
            radius: 8
            color: win.dark ? "#0f141c" : "#f8fafc"
            border.width: 1; border.color: win.line
            ColumnLayout {
                id: epCol
                x: 10; y: 8; width: parent.width - 20
                spacing: 6
                Text {
                    Layout.fillWidth: true
                    text: "直发接收地址（支持飞书 / 钉钉 / Discord Webhook 或 Formspree HTTPS 接口）"
                    font.pixelSize: 11; color: win.muted; wrapMode: Text.Wrap
                }
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 6
                    InkField {
                        Layout.fillWidth: true
                        placeholderText: "https://open.feishu.cn/open-apis/bot/v2/hook/..."
                        text: dlg.endpointDraft
                        onTextEdited: dlg.endpointDraft = text
                    }
                    Tool {
                        height: 28; size: 11; inset: 10; steady: true
                        text: "保存"
                        fill: win.accent; tint: "#ffffff"
                        onClicked: {
                            services.feedbackEndpoint = dlg.endpointDraft
                            win.notify(services.feedbackEndpoint ? "已保存直发接收地址" : "已清空，将使用 GitHub Issue 备用通道")
                        }
                    }
                }
            }
        }

        // Status message
        Text {
            visible: services.feedbackStatus.length > 0
            Layout.fillWidth: true
            font.pixelSize: 12
            wrapMode: Text.Wrap
            color: services.feedbackState === "sent" ? "#10b981"
                : services.feedbackState === "error" ? "#ef4444"
                : (win.dark ? "#fdba74" : "#c2410c")
            text: services.feedbackStatus
        }

        Rectangle { Layout.fillWidth: true; height: 1; color: win.line }

        // Footer actions
        RowLayout {
            Layout.fillWidth: true
            spacing: 8
            Tool {
                height: 30; size: 11; inset: 9; steady: true
                text: "导出报告包"
                tint: win.muted
                fill: win.hover
                onClicked: dlg.exportLocal()
            }
            Tool {
                visible: services.feedbackEndpoint.length > 0
                height: 30; size: 11; inset: 9; steady: true
                text: "GitHub 提交"
                tint: win.muted
                fill: win.hover
                onClicked: dlg.sendViaGitHub()
            }
            Item { Layout.fillWidth: true }
            Rectangle {
                radius: 8
                implicitWidth: sendBtnLabel.implicitWidth + 28
                implicitHeight: 34
                opacity: services.feedbackBusy ? 0.65 : 1.0
                gradient: Gradient {
                    orientation: Gradient.Horizontal
                    GradientStop { position: 0.0; color: "#f97316" }
                    GradientStop { position: 1.0; color: "#ec4899" }
                }
                Text {
                    id: sendBtnLabel
                    anchors.centerIn: parent
                    font.pixelSize: 12; font.bold: true
                    color: "#ffffff"
                    text: services.feedbackBusy ? "发送中…"
                        : (services.feedbackEndpoint.length > 0 ? "一键直发给作者" : "发送到 GitHub 意见箱")
                }
                MouseArea {
                    anchors.fill: parent
                    enabled: !services.feedbackBusy
                    cursorShape: Qt.PointingHandCursor
                    onClicked: {
                        if (services.feedbackEndpoint.length > 0) {
                            services.submitFeedback(dlg.category, msgArea.text, contactField.text, dlg.sceneContext, dlg.attachScreenshot ? dlg.screenshotPath : "")
                        } else {
                            dlg.sendViaGitHub()
                        }
                    }
                }
            }
        }
    }
}
