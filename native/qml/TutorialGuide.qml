import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import QtQuick.Dialogs

Item {
    id: guide
    parent: Overlay.overlay
    anchors.fill: parent
    z: 920
    visible: open || exitBarOpen

    property bool open: false
    property bool exitBarOpen: false
    property int step: 0
    property real dragX: -1
    property real dragY: -1
    property string newVaultName: "我的笔记"

    readonly property var steps: [
        {
            tag: "工作台",
            title: "欢迎来到 嵌念 · Tessera 1.0",
            body: "这是一个 100% 本地优先的卡片与 PDF 知识工作台。\n左侧主菜单栏默认自动收回，鼠标移至左边缘即可唤出；顶栏右侧的「意见箱」可随时附带当前画面向作者提建议。",
            actionText: "展开左侧栏看看",
            actionId: "sidebar"
        },
        {
            tag: "整理",
            title: "长条重排：快速梳理碎片",
            body: "在「长条重排」中，所有卡片会排成紧凑清单，支持拖动排序、插入分段、按修改时间或语义智能排序。鼠标停留在左侧边缘同样可快速唤出。",
            actionText: "切换长条重排",
            actionId: "strip"
        },
        {
            tag: "编辑",
            title: "Sheet 分槽、LaTeX 与代码块",
            body: "概念卡片支持将顶层标题自动转为 Sheet 分槽（如「定义 / 公式推导 / 代码示例」），内建 KaTeX 公式渲染与带一键复制的代码高亮。",
            actionText: "打开牛顿第二定律",
            actionId: "sheets"
        },
        {
            tag: "图注",
            title: "图片定点笔记（图注模式）",
            body: "卡片中已预置一张「三层架构图」和 2 个笔记点。右键图片 → 选择「图注模式」，即可打开独立标注窗口，在任意位置双击添加闪烁笔记点。",
            actionText: "打开图注示例卡片",
            actionId: "image"
        },
        {
            tag: "伴读",
            title: "PDF 伴读与精准摘录",
            body: "右侧内置教程 PDF 含真实可选文字。用鼠标划选句子后按 Ctrl+Enter 即可精准摘录并绑定坐标；Ctrl+Shift+P 可弹出独立 PDF 窗口。",
            actionText: "打开内置教程 PDF",
            actionId: "pdf"
        },
        {
            tag: "图谱",
            title: "双链网络与语义关系图",
            body: "输入 [[ 或按住 Ctrl 划选文字即可建立双链。切换到「关系图」后，你可以拖动节点、调整深度 1–5 聚焦层级，体验惯性布局与鱼眼透镜。",
            actionText: "进入语义关系图",
            actionId: "graph"
        },
        {
            tag: "学习 & AI",
            title: "闪卡复习与按需 BYOK AI",
            body: "所有核心功能离线免 Key 可用。「学习伴侣 → 闪卡」已为你准备 3 张入门卡，点击即可全屏复习；如需 AI 辅助，可在设置中填入你自己的 API Key。",
            actionText: "打开全屏闪卡复习",
            actionId: "flashcards"
        },
        {
            tag: "毕业",
            title: "准备好了！建立你的专属笔记库",
            body: "你已体验完 嵌念 · Tessera 的全部核心能力。\n现在可以一键新建一个干净的个人笔记库（之后随时能在「偏好设置 → 外观与通用 / 笔记库与学习」重看本教程）。",
            actionText: "",
            actionId: "done"
        }
    ]

    readonly property var cur: steps[Math.max(0, Math.min(steps.length - 1, step))]
    readonly property bool isLast: step >= steps.length - 1

    function start(idx) {
        exitBarOpen = false
        step = Math.max(0, Math.min(steps.length - 1, idx || 0))
        open = true
        if (dragX < 0 || dragY < 0) {
            dragX = Math.max(16, guide.width - card.width - 20)
            dragY = Math.max(60, guide.height - card.height - 24)
        }
    }

    function dismiss() {
        open = false
        prefs.tutorialDismissed = true
        exitBarOpen = true
    }

    function finishQuietly() {
        open = false
        exitBarOpen = false
        prefs.tutorialDismissed = true
    }

    function runStepAction() {
        const id = cur.actionId
        if (id === "sidebar") {
            win.sideHoverOpen = true
            win.drawer = true
        } else if (id === "strip") {
            if (store.view.docs.some(d => d.id === "tour-start")) {
                store.select("tour-start")
                win.updateView()
            }
            win.setBoardView("strip")
        } else if (id === "sheets") {
            if (store.view.docs.some(d => d.id === "tour-start")) {
                store.select("tour-start")
                win.updateView()
            }
            const p = (win.dataSet.items || []).find(it => it.id === "p-tour-sheets")
            if (p) win.edit(p, "text")
        } else if (id === "image") {
            if (store.view.docs.some(d => d.id === "tour-start")) {
                store.select("tour-start")
                win.updateView()
            }
            const p = (win.dataSet.items || []).find(it => it.id === "p-tour-image")
            if (p) win.edit(p, "text")
        } else if (id === "pdf") {
            if (store.view.docs.some(d => d.id === "tour-start")) {
                store.select("tour-start")
                win.updateView()
            }
            win.goToPaper()
        } else if (id === "graph") {
            if (store.view.docs.some(d => d.id === "tour-graph")) {
                store.select("tour-graph")
                win.updateView()
            }
            win.switchCanvas("graph")
        } else if (id === "flashcards") {
            if (typeof study !== "undefined" && study) {
                study.openTab(2)
            }
        }
    }

    FolderDialog {
        id: newVaultDirDialog
        title: "选择父目录，将新建你的专属笔记库文件夹"
        onAccepted: {
            const nm = guide.newVaultName.trim() || "我的笔记"
            if (store.manage("new", "", selectedFolder, nm)) {
                guide.finishQuietly()
                win.updateView()
                win.notify("已创建并切换到你的专属笔记库「" + nm + "」")
            }
        }
    }

    // Floating interactive tutorial card
    Rectangle {
        id: card
        visible: guide.open
        width: Math.min(390, Math.max(290, guide.width - 28))
        height: cardCol.implicitHeight + 30
        radius: 14
        x: guide.dragX < 0 ? Math.max(16, guide.width - width - 20) : Math.max(10, Math.min(guide.width - width - 10, guide.dragX))
        y: guide.dragY < 0 ? Math.max(60, guide.height - height - 24) : Math.max(46, Math.min(guide.height - height - 10, guide.dragY))
        color: win.dark ? "#171c26" : "#ffffff"
        border.width: 1
        border.color: win.dark ? "#2f3e59" : "#cbd5e1"
        Shade { blur: 28; rise: 8; strength: win.dark ? 0.5 : 0.18 }

        // Top accent progress line
        Rectangle {
            x: 1; y: 1; height: 3; radius: 2
            width: Math.max(12, (card.width - 2) * ((guide.step + 1) / guide.steps.length))
            color: win.accent
        }

        // Draggable header background
        MouseArea {
            x: 0; y: 0; width: card.width - 78; height: 38
            cursorShape: Qt.SizeAllCursor
            property real startX: 0
            property real startY: 0
            property real origX: 0
            property real origY: 0
            onPressed: mouse => {
                startX = mouse.x + card.x
                startY = mouse.y + card.y
                origX = card.x
                origY = card.y
            }
            onPositionChanged: mouse => {
                if (!pressed) return
                guide.dragX = origX + (mouse.x + card.x - startX)
                guide.dragY = origY + (mouse.y + card.y - startY)
            }
        }

        ColumnLayout {
            id: cardCol
            x: 16; y: 14; width: card.width - 32
            spacing: 10

            RowLayout {
                Layout.fillWidth: true
                spacing: 8
                Rectangle {
                    radius: 5
                    color: Qt.alpha(win.accent, win.dark ? 0.22 : 0.12)
                    implicitWidth: tagText.implicitWidth + 12
                    implicitHeight: 20
                    Text {
                        id: tagText
                        anchors.centerIn: parent
                        text: (guide.step + 1) + " / " + guide.steps.length + " · " + guide.cur.tag
                        font.pixelSize: 11; font.bold: true; color: win.accent
                    }
                }
                Item { Layout.fillWidth: true }
                Tool {
                    objectName: "exitTutorialBtn"
                    height: 22; size: 11; inset: 6; steady: true
                    text: "退出教程"
                    tint: win.muted
                    onClicked: guide.dismiss()
                }
            }

            Text {
                Layout.fillWidth: true
                text: guide.cur.title
                font.pixelSize: 15; font.bold: true
                color: win.ink
                wrapMode: Text.Wrap
                textFormat: Text.PlainText
            }

            Text {
                Layout.fillWidth: true
                text: guide.cur.body
                font.pixelSize: 12
                lineHeight: 1.48
                color: win.dark ? "#cbd5e1" : "#334155"
                wrapMode: Text.Wrap
                textFormat: Text.PlainText
            }

            // Interactive action button for steps 1..7
            Tool {
                visible: !guide.isLast && guide.cur.actionText.length > 0
                Layout.fillWidth: true
                height: 32; size: 12; steady: true
                text: "▸ " + guide.cur.actionText
                fill: Qt.alpha(win.accent, win.dark ? 0.2 : 0.11)
                tint: win.dark ? "#93c5fd" : win.accent
                onClicked: guide.runStepAction()
            }

            // Graduation vault creation form for step 8
            ColumnLayout {
                visible: guide.isLast
                Layout.fillWidth: true
                spacing: 8
                InkField {
                    Layout.fillWidth: true
                    placeholderText: "输入新笔记库名称"
                    text: guide.newVaultName
                    onTextEdited: guide.newVaultName = text
                }
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 8
                    Tool {
                        Layout.fillWidth: true
                        height: 34; size: 12; steady: true
                        text: "立即新建我的笔记库"
                        fill: win.accent
                        tint: "#ffffff"
                        onClicked: newVaultDirDialog.open()
                    }
                    Tool {
                        visible: store.hasPreviousVault
                        height: 34; size: 12; steady: true; inset: 10
                        text: "返回原库"
                        fill: win.hover
                        onClicked: {
                            if (store.exitTutorialToPrevious()) {
                                guide.finishQuietly()
                                win.updateView()
                            }
                        }
                    }
                }
                Tool {
                    Layout.fillWidth: true
                    height: 28; size: 11; steady: true
                    text: "打开已有笔记库…"
                    tint: win.muted
                    onClicked: {
                        guide.finishQuietly()
                        vaultPopup.open()
                    }
                }
            }

            Rectangle { Layout.fillWidth: true; height: 1; color: win.line }

            RowLayout {
                Layout.fillWidth: true
                spacing: 8
                Tool {
                    height: 28; size: 12; inset: 10; steady: true
                    text: "上一步"
                    enabled: guide.step > 0
                    tint: win.muted
                    onClicked: guide.step = Math.max(0, guide.step - 1)
                }
                Item { Layout.fillWidth: true }
                Tool {
                    visible: !guide.isLast
                    height: 28; size: 12; inset: 12; steady: true
                    text: "下一步"
                    fill: win.accent
                    tint: "#ffffff"
                    onClicked: {
                        guide.step = Math.min(guide.steps.length - 1, guide.step + 1)
                    }
                }
                Tool {
                    visible: guide.isLast
                    height: 28; size: 12; inset: 12; steady: true
                    text: "先留在教程库"
                    fill: win.hover
                    onClicked: guide.finishQuietly()
                }
            }
        }
    }

    // Compact post-exit banner so exiting gives immediate clear next step
    Rectangle {
        visible: guide.exitBarOpen && !guide.open
        width: Math.min(460, guide.width - 28)
        height: exitRow.implicitHeight + 16
        anchors.bottom: parent.bottom
        anchors.horizontalCenter: parent.horizontalCenter
        anchors.bottomMargin: 24
        radius: 10
        color: win.dark ? "#171c26" : "#ffffff"
        border.width: 1; border.color: win.line
        Shade { blur: 20; rise: 6; strength: win.dark ? 0.42 : 0.14 }

        RowLayout {
            id: exitRow
            anchors.fill: parent
            anchors.leftMargin: 14; anchors.rightMargin: 10
            spacing: 8
            Text {
                Layout.fillWidth: true
                text: "已退出引导（随时可在偏好设置重看）"
                font.pixelSize: 12; color: win.ink
                elide: Text.ElideRight
            }
            Tool {
                visible: store.hasPreviousVault
                height: 26; size: 11; inset: 8; steady: true
                text: "返回原笔记库"
                fill: win.accent; tint: "#ffffff"
                onClicked: {
                    if (store.exitTutorialToPrevious()) {
                        guide.exitBarOpen = false
                        win.updateView()
                    }
                }
            }
            Tool {
                visible: !store.hasPreviousVault
                height: 26; size: 11; inset: 8; steady: true
                text: "新建我的笔记库"
                fill: win.accent; tint: "#ffffff"
                onClicked: {
                    guide.exitBarOpen = false
                    newVaultDirDialog.open()
                }
            }
            Tool {
                height: 24; size: 11; inset: 6; steady: true
                text: "留在这里"
                tint: win.muted
                onClicked: guide.exitBarOpen = false
            }
        }
    }
}
