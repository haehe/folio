import QtQuick
import QtQuick.Controls
import QtQuick.Layouts

Rectangle {
    id: favPage
    objectName: "favoritesView"
    color: win.tools

    readonly property int inset: width > 680 ? 40 : 18
    property string fromDate: ""
    property string toDate: ""
    property string kindFilter: "all" // "all" | "fragment" | "sheet" | "row"

    function formatDate(d) {
        const y = d.getFullYear()
        const m = String(d.getMonth() + 1).padStart(2, "0")
        const day = String(d.getDate()).padStart(2, "0")
        return y + "-" + m + "-" + day
    }
    function applyQuickRange(days) {
        if (days <= 0) {
            fromDate = ""
            toDate = ""
            return
        }
        const now = new Date()
        const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1))
        fromDate = formatDate(start)
        toDate = formatDate(now)
    }
    function dismiss() {
        win.favoritesOpen = false
        if (board.visible) board.forceActiveFocus()
    }

    readonly property var allItems: visible ? win.allFavorites() : []
    readonly property var filteredItems: {
        const f = fromDate.trim()
        const t = toDate.trim()
        const k = kindFilter
        const out = []
        for (let i = 0; i < allItems.length; i++) {
            const it = allItems[i]
            if (!it) continue
            if (k !== "all" && it.kind !== k) continue
            const d = String(it.date || "")
            if (f && d < f) continue
            if (t && d > t) continue
            out.push(it)
        }
        return out
    }
    readonly property var dayGroups: {
        const map = Object.create(null)
        const order = []
        for (let i = 0; i < filteredItems.length; i++) {
            const it = filteredItems[i]
            const d = String(it.date || "未知日期")
            if (!map[d]) {
                map[d] = []
                order.push(d)
            }
            map[d].push(it)
        }
        order.sort((a, b) => a < b ? 1 : a > b ? -1 : 0)
        return order.map(d => ({ date: d, items: map[d] }))
    }

    Shortcut {
        sequence: "Escape"
        enabled: favPage.visible && win.free
        onActivated: favPage.dismiss()
    }

    // 顶栏
    RowLayout {
        x: 12; y: Math.round((win.bar - height) / 2); width: parent.width - 24
        Tool {
            objectName: "favBack"
            symbol: "back"
            text: favPage.width > 520 ? "返回文档" : ""
            hint: "返回文档"
            onClicked: favPage.dismiss()
        }
        Text {
            Layout.fillWidth: true
            text: "收藏文档 · 按日汇总"
            color: win.muted
            font.pixelSize: 13
            textFormat: Text.PlainText
        }
        Text {
            text: favPage.filteredItems.length + " / " + favPage.allItems.length + " 项"
            color: win.muted
            font.pixelSize: 12
            textFormat: Text.PlainText
        }
    }
    Rectangle { y: win.bar - 1; width: parent.width; height: 1; color: win.line }

    // 标题与日期范围/类型筛选栏
    Column {
        id: headerCol
        x: favPage.inset; y: win.bar + 20; width: parent.width - 2 * x; spacing: 12
        Row {
            spacing: 10
            Text {
                text: "★"
                color: "#eab308"
                font.pixelSize: favPage.width > 520 ? 28 : 22
                anchors.verticalCenter: parent.verticalCenter
            }
            Text {
                text: "收藏文档"
                color: win.ink
                font.bold: true
                font.pixelSize: favPage.width > 520 ? 28 : 22
                font.family: "SimSun"
                anchors.verticalCenter: parent.verticalCenter
            }
        }
        Flow {
            width: parent.width
            spacing: 8
            Row {
                spacing: 6
                Text {
                    text: "从"
                    color: win.muted
                    font.pixelSize: 12
                    anchors.verticalCenter: parent.verticalCenter
                }
                TextField {
                    id: fromField
                    objectName: "favFromDate"
                    width: 118; height: 30
                    text: favPage.fromDate
                    placeholderText: "YYYY-MM-DD"
                    placeholderTextColor: win.muted
                    color: win.ink
                    font.pixelSize: 12
                    leftPadding: 8; rightPadding: 8
                    onTextChanged: if (favPage.fromDate !== text) favPage.fromDate = text
                    background: Rectangle {
                        radius: 6; color: win.surface
                        border.width: 1; border.color: fromField.activeFocus ? win.accent : win.line
                    }
                }
                Text {
                    text: "到"
                    color: win.muted
                    font.pixelSize: 12
                    anchors.verticalCenter: parent.verticalCenter
                }
                TextField {
                    id: toField
                    objectName: "favToDate"
                    width: 118; height: 30
                    text: favPage.toDate
                    placeholderText: "YYYY-MM-DD"
                    placeholderTextColor: win.muted
                    color: win.ink
                    font.pixelSize: 12
                    leftPadding: 8; rightPadding: 8
                    onTextChanged: if (favPage.toDate !== text) favPage.toDate = text
                    background: Rectangle {
                        radius: 6; color: win.surface
                        border.width: 1; border.color: toField.activeFocus ? win.accent : win.line
                    }
                }
            }
            Row {
                spacing: 4
                Repeater {
                    model: [["全部", 0], ["今天", 1], ["近 7 天", 7], ["近 30 天", 30]]
                    Tool {
                        height: 30; size: 11; inset: 9
                        text: modelData[0]
                        fill: win.soft
                        tint: win.ink
                        onClicked: favPage.applyQuickRange(modelData[1])
                    }
                }
            }
            Row {
                spacing: 4
                Repeater {
                    model: [["all", "全部"], ["fragment", "碎片"], ["sheet", "Sheet"], ["row", "行"]]
                    Tool {
                        readonly property bool active: favPage.kindFilter === modelData[0]
                        height: 30; size: 11; inset: 9
                        text: modelData[1]
                        fill: active ? (win.dark ? "#2c4a78" : "#e4eeea") : "transparent"
                        tint: active ? win.accent : win.muted
                        onClicked: favPage.kindFilter = modelData[0]
                    }
                }
            }
        }
        Rectangle { width: parent.width; height: 1; color: win.line }
    }

    // 按日期分组内容
    Flickable {
        id: favScroll
        x: favPage.inset; y: headerCol.y + headerCol.height + 12
        width: parent.width - 2 * x
        height: Math.max(40, parent.height - y - 16)
        clip: true
        contentHeight: groupsCol.height + 24
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: ScrollBar { width: 6 }

        Column {
            id: groupsCol
            width: parent.width
            spacing: 20

            Repeater {
                model: favPage.dayGroups
                Column {
                    width: groupsCol.width
                    spacing: 8
                    property var grp: modelData

                    Row {
                        width: parent.width
                        spacing: 10
                        Text {
                            text: grp.date
                            color: win.ink
                            font.pixelSize: 14
                            font.bold: true
                            textFormat: Text.PlainText
                        }
                        Text {
                            text: grp.items.length + " 项"
                            color: win.muted
                            font.pixelSize: 12
                            anchors.verticalCenter: parent.verticalCenter
                            textFormat: Text.PlainText
                        }
                    }

                    Repeater {
                        model: grp.items
                        Paper {
                            id: favCard
                            property var entry: modelData
                            readonly property string kindText: entry.kind === "sheet" ? "Sheet" : entry.kind === "row" ? "行" : "碎片"
                            readonly property color kindBg: entry.kind === "sheet"
                                ? (win.dark ? "#1e3a5f" : "#dbeafe")
                                : entry.kind === "row"
                                    ? (win.dark ? "#422006" : "#fef3c7")
                                    : (win.dark ? "#14532d" : "#dcfce7")
                            readonly property color kindFg: entry.kind === "sheet"
                                ? (win.dark ? "#93c5fd" : "#1d4ed8")
                                : entry.kind === "row"
                                    ? (win.dark ? "#fcd34d" : "#b45309")
                                    : (win.dark ? "#86efac" : "#15803d")
                            width: groupsCol.width
                            height: cardInner.height + 22
                            radius: 9
                            hot: cardHover.hovered
                            border.color: cardHover.hovered ? win.accent : win.line
                            HoverHandler { id: cardHover; cursorShape: Qt.PointingHandCursor }
                            TapHandler {
                                onTapped: win.openFavorite(favCard.entry)
                            }
                            Column {
                                id: cardInner
                                x: 14; y: 11
                                width: Math.max(80, parent.width - 56)
                                spacing: 5
                                Row {
                                    width: parent.width
                                    spacing: 7
                                    Rectangle {
                                        height: 18; radius: 4
                                        width: kLabel.implicitWidth + 12
                                        color: favCard.kindBg
                                        anchors.verticalCenter: parent.verticalCenter
                                        Text {
                                            id: kLabel
                                            anchors.centerIn: parent
                                            text: favCard.kindText
                                            font.pixelSize: 10
                                            font.bold: true
                                            color: favCard.kindFg
                                            textFormat: Text.PlainText
                                        }
                                    }
                                    Text {
                                        width: Math.max(60, parent.width - (kLabel.implicitWidth + 20) - (sheetBadge.visible ? sheetBadge.width + 8 : 0))
                                        text: String(favCard.entry.title || "未命名碎片")
                                        color: win.ink
                                        font.pixelSize: 14
                                        font.bold: true
                                        elide: Text.ElideRight
                                        textFormat: Text.PlainText
                                        anchors.verticalCenter: parent.verticalCenter
                                    }
                                    Rectangle {
                                        id: sheetBadge
                                        visible: favCard.entry.kind === "sheet" && !!favCard.entry.sheetTitle
                                        height: 18; radius: 4
                                        width: Math.min(120, sLabel.implicitWidth + 12)
                                        color: win.soft
                                        border.width: 1; border.color: win.line
                                        anchors.verticalCenter: parent.verticalCenter
                                        Text {
                                            id: sLabel
                                            anchors.centerIn: parent
                                            width: Math.min(108, implicitWidth)
                                            elide: Text.ElideRight
                                            text: String(favCard.entry.sheetTitle || "")
                                            font.pixelSize: 10
                                            color: win.accent
                                            textFormat: Text.PlainText
                                        }
                                    }
                                }
                                Text {
                                    visible: !!favCard.entry.snippet
                                    width: parent.width
                                    text: String(favCard.entry.snippet || "")
                                    color: win.muted
                                    font.pixelSize: 12
                                    elide: Text.ElideRight
                                    maximumLineCount: 2
                                    wrapMode: Text.Wrap
                                    textFormat: Text.PlainText
                                }
                                Text {
                                    width: parent.width
                                    text: (favCard.entry.docTitle || "未知文档") + (favCard.entry.kind === "row" && favCard.entry.sourceLine >= 0 ? (" · 第 " + (favCard.entry.sourceLine + 1) + " 行") : "")
                                    color: win.writerMuted
                                    font.pixelSize: 11
                                    elide: Text.ElideRight
                                    textFormat: Text.PlainText
                                }
                            }
                            Tool {
                                anchors.right: parent.right
                                anchors.rightMargin: 10
                                anchors.verticalCenter: parent.verticalCenter
                                width: 28; height: 28
                                text: "★"
                                tint: "#eab308"
                                hint: "取消收藏"
                                onClicked: win.toggleFavorite(favCard.entry)
                            }
                        }
                    }
                }
            }

            Text {
                visible: !favPage.dayGroups.length
                width: parent.width
                topPadding: 48
                horizontalAlignment: Text.AlignHCenter
                text: favPage.allItems.length ? "当前日期或类型范围内没有收藏项" : "还没有收藏内容，在碎片、Sheet 标签或大纲行上点击 ★ 收藏"
                color: win.muted
                font.pixelSize: 13
                textFormat: Text.PlainText
            }
        }
    }
}
