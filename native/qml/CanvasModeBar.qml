import QtQuick
import QtQuick.Controls

// Flat borderless view-mode switcher aligned with the left sidebar style.
// No outer track, no blue frame border, no press bounce.
Row {
    id: switcher
    objectName: "canvasModeBar"
    property string activeMode: "strip" // "strip" | "knowledge" | "graph" | "scatter"

    readonly property var items: testing
        ? [
            { key: "knowledge", label: "知识梳理", symbol: "concept", hint: "切换到知识梳理画布" },
            { key: "scatter",   label: "散点整理", symbol: "scatter", hint: "切换到散点整理画布" }
        ]
        : [
            { key: "strip",     label: "长条重排", symbol: "compact", hint: "切换到一维长条重排视图" },
            { key: "knowledge", label: "知识梳理", symbol: "concept", hint: "切换到知识梳理画布" },
            { key: "graph",     label: "关系图",   symbol: "scatter", hint: "切换到关系图视图" }
        ]

    height: 30
    spacing: 4

    Repeater {
        model: switcher.items
        Tool {
            readonly property bool isCurrent: switcher.activeMode === modelData.key
            objectName: {
                if (testing) return isCurrent ? "activeCanvas" : "switchCanvas"
                if (isCurrent) return modelData.key === "strip" ? "activeStripMode" : "activeCanvas"
                if (modelData.key === "strip") return "toStripView"
                if (switcher.activeMode === "strip" && modelData.key === "knowledge") return "stripKnowledge"
                if (switcher.activeMode === "strip" && modelData.key === "graph") return "stripGraph"
                return "switchCanvas"
            }
            height: 30
            inset: 10
            size: 13
            steady: true
            symbol: modelData.symbol
            text: modelData.label
            hint: modelData.hint
            Accessible.checked: isCurrent
            fill: isCurrent ? (win.dark ? "#1e324d" : Qt.alpha(win.accent, 0.12)) : "transparent"
            tint: isCurrent ? (win.dark ? "#f2f2f2" : win.ink) : win.muted
            iconTint: isCurrent ? (win.dark ? "#76adff" : win.accent) : win.muted
            font.weight: isCurrent ? Font.DemiBold : Font.Normal
            onClicked: {
                if (modelData.key === "strip") {
                    if (switcher.activeMode !== "strip") win.setBoardView("strip")
                } else if (switcher.activeMode !== modelData.key) {
                    win.switchCanvas(modelData.key)
                }
            }
        }
    }
}
