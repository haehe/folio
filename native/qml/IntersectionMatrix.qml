import QtQuick
import QtQuick.Controls

// 「❖ 跨文献交集矩阵」可折叠悬浮抽屉。
// 仅在人文脉络 + 画布模式 + 无遮挡时显示于画布右下角，点击行定位碎片。
Item {
    id: matrix
    objectName: "intersectionMatrix"
    z: 80
    property bool open: false
    readonly property bool available: win.studyMode==="humanities"&&win.mode===0&&!win.catalog&&!win.manuscript&&!editor.visible
    visible: available
    readonly property var cores: win.dataSet.items.filter(p => (p.usage||0) >= 2 || p.kind === "conclusion" || p.kind === "definition" || p.reference)
    readonly property var rows: {
        let out = []
        for (let c of cores) {
            let links = win.dataSet.links.filter(e => e.a === c.sid || e.b === c.sid)
            let peers = links.map(e => {
                const other = e.a === c.sid ? e.b : e.a
                const p = win.dataSet.items.find(t => t.sid === other)
                return p ? (p.title || p.placementTitle || other) : other
            })
            out.push({ core: c, peers: peers })
        }
        return out
    }

    Tool {
        id: pill
        objectName: "matrixToggle"
        anchors.right: parent.right; anchors.bottom: parent.bottom
        anchors.rightMargin: 14; anchors.bottomMargin: 86
        text: matrix.open ? "❖ 收起交集" : "❖ 跨文献交集矩阵"
        symbol: "concept"
        tint: matrix.open ? win.accent : win.muted
        onClicked: matrix.open = !matrix.open
    }
    Paper {
        id: drawer
        anchors.right: parent.right; anchors.bottom: pill.top; anchors.bottomMargin: 8
        anchors.rightMargin: 14
        width: Math.min(302, parent.width - 28); height: Math.min(240, parent.height - 110)
        visible: matrix.open
        radius: 12
        Column {
            anchors.fill: parent; anchors.margins: 12; spacing: 6
            Text { text: "跨文献交集矩阵"; font.bold: true; font.pixelSize: 14; color: win.ink }
            Text { text: matrix.rows.length + " 个核心碎片 · 点击定位"; font.pixelSize: 12; color: win.muted }
            Flickable {
                width: parent.width; height: Math.max(0, parent.height - 44); clip: true
                contentHeight: listCol.height; boundsBehavior: Flickable.StopAtBounds
                ScrollBar.vertical: ScrollBar { width: 5 }
                Column {
                    id: listCol; width: parent.width; spacing: 4
                    Repeater {
                        model: matrix.rows
                        delegate: Tool {
                            objectName: "matrixRow-" + index
                            aligned: true; width: listCol.width; height: 30; inset: 24; size: 12
                            text: modelData.core.title || modelData.core.placementTitle || "未命名碎片"
                            hint: modelData.peers.slice(0, 3).join(" · ") || "暂无连线"
                            tint: win.ink
                            onClicked: win.focusCard(modelData.core.id)
                            Rectangle { x: 10; y: 11; width: 7; height: 7; rotation: 45; color: win.accent }
                            Text {
                                visible: modelData.peers.length > 0
                                anchors.right: parent.right; anchors.rightMargin: 8
                                anchors.verticalCenter: parent.verticalCenter
                                text: String(modelData.peers.length); font.pixelSize: 11; color: win.muted
                            }
                        }
                    }
                    Text {
                        visible: matrix.rows.length === 0
                        x: 8; width: parent.width - 16
                        text: "暂无核心碎片。多篇文献中引用 ≥ 2 次，或标记为结论 / 定义的碎片会出现在这里。"
                        color: win.muted; font.pixelSize: 12; wrapMode: Text.Wrap
                    }
                }
            }
        }
    }
}
