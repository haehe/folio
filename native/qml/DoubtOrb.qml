import QtQuick
import QtQuick.Controls

// 可拖动悬浮球：汇总全库以 ??...?? 荧光标记的疑似概念，点击即可跳转或一键消除疑问。
Item {
    id: orbRoot
    objectName: "doubtOrb"
    visible: !testing && win.ready
    parent: win.contentItem
    anchors.fill: parent
    z: 95

    property bool expanded: false
    property real orbX: (prefs.doubtOrbX >= 0) ? Math.max(12, Math.min(width - 54, prefs.doubtOrbX)) : Math.max(12, width - 66)
    property real orbY: (prefs.doubtOrbY >= 0) ? Math.max(54, Math.min(height - 54, prefs.doubtOrbY)) : Math.max(60, height - 122)

    onWidthChanged: {
        if (orbX > width - 54) orbX = Math.max(12, width - 54)
    }
    onHeightChanged: {
        if (orbY > height - 54) orbY = Math.max(54, height - 54)
    }

    readonly property var items: {
        const rev = win.doubtRevision
        const ds = win.dataSet
        if (!win.ready || testing) return []
        const frags = store.allFragments() || []
        const out = []
        const re = /\?\?([^?\n]+?)\?\?/g
        for (const f of frags) {
            const body = String(f.body || "")
            if (body.indexOf("??") < 0) continue
            const lines = body.split("\n")
            let inCode = false
            for (let li = 0; li < lines.length; li++) {
                const line = lines[li]
                if (/^\s*(?:"""+|```+)/.test(line)) { inCode = !inCode; continue }
                if (inCode || line.indexOf("??") < 0) continue
                re.lastIndex = 0
                let m
                while ((m = re.exec(line))) {
                    const phrase = m[1].trim()
                    if (!phrase) continue
                    out.push({
                        docId: f.docId,
                        docTitle: f.docTitle || "",
                        partId: f.id,
                        title: f.title || "无标题",
                        line: li,
                        phrase: phrase,
                        rawToken: m[0],
                        inCurrentDoc: f.docId === ds.id
                    })
                }
            }
        }
        out.sort((a, b) => (a.inCurrentDoc === b.inCurrentDoc) ? 0 : (a.inCurrentDoc ? -1 : 1))
        return out
    }

    // 悬浮球本体（可拖动，短点击展开/收起小窗口）
    Rectangle {
        id: ball
        x: orbRoot.orbX
        y: orbRoot.orbY
        width: 42; height: 42; radius: 21
        color: orbRoot.expanded ? (win.dark ? "#854d0e" : "#fef08a") : (win.dark ? "#2c3024" : "#fffbe6")
        border.width: 2
        border.color: orbRoot.items.length > 0 ? "#eab308" : win.line
        Shade { blur: 16; rise: 4; strength: win.dark ? .35 : .14 }

        Glyph {
            anchors.centerIn: parent
            symbol: "doubt"; width: 20
            tint: orbRoot.items.length > 0 ? (win.dark ? "#fef08a" : "#854d0e") : win.muted
        }

        Rectangle {
            visible: orbRoot.items.length > 0
            anchors.right: parent.right; anchors.top: parent.top
            anchors.rightMargin: -4; anchors.topMargin: -4
            height: 18; width: Math.max(18, badgeText.implicitWidth + 8); radius: 9
            color: "#eab308"
            border.width: 1.5; border.color: win.dark ? "#1b1d1b" : "#ffffff"
            Text {
                id: badgeText; anchors.centerIn: parent
                text: orbRoot.items.length > 99 ? "99+" : String(orbRoot.items.length)
                font.pixelSize: 10; font.bold: true; color: "#1c1917"; textFormat: Text.PlainText
            }
        }

        MouseArea {
            id: ballDrag
            anchors.fill: parent
            cursorShape: pressed ? Qt.ClosedHandCursor : Qt.PointingHandCursor
            property real startX: 0
            property real startY: 0
            property real origX: 0
            property real origY: 0
            property bool dragged: false
            onPressed: m => {
                startX = m.x; startY = m.y
                origX = orbRoot.orbX; origY = orbRoot.orbY
                dragged = false
            }
            onPositionChanged: m => {
                if (!pressed) return
                const p = mapToItem(orbRoot, m.x, m.y)
                const dx = p.x - (origX + startX), dy = p.y - (origY + startY)
                if (!dragged && Math.hypot(dx, dy) < 5) return
                dragged = true
                orbRoot.orbX = Math.max(12, Math.min(orbRoot.width - 54, origX + dx))
                orbRoot.orbY = Math.max(54, Math.min(orbRoot.height - 54, origY + dy))
            }
            onReleased: {
                if (dragged) {
                    prefs.doubtOrbX = orbRoot.orbX
                    prefs.doubtOrbY = orbRoot.orbY
                } else {
                    orbRoot.expanded = !orbRoot.expanded
                }
                dragged = false
            }
        }
    }

    // 展开后的疑似概念小窗口
    Rectangle {
        id: panel
        visible: orbRoot.expanded
        width: Math.min(324, Math.max(220, orbRoot.width - 28))
        height: Math.min(380, Math.max(110, panelHeader.height + listFlick.contentHeight + 22))
        x: Math.max(12, Math.min(orbRoot.width - width - 12,
            (ball.x + ball.width / 2 > orbRoot.width / 2) ? (ball.x + ball.width - width) : ball.x))
        y: (ball.y > height + 64) ? (ball.y - height - 8) : Math.min(orbRoot.height - height - 12, ball.y + ball.height + 8)
        radius: 12; color: win.surface; border.width: 1; border.color: win.writerLine
        Shade { blur: 24; rise: 6; strength: win.dark ? .32 : .14 }

        Column {
            anchors.fill: parent; anchors.margins: 10; spacing: 8
            Row {
                id: panelHeader
                width: parent.width; height: 24; spacing: 6
                Rectangle {
                    width: 8; height: 8; radius: 4; color: "#eab308"
                    anchors.verticalCenter: parent.verticalCenter
                }
                Text {
                    text: "疑似概念 · " + orbRoot.items.length
                    font.pixelSize: 13; font.bold: true; color: win.ink; textFormat: Text.PlainText
                    anchors.verticalCenter: parent.verticalCenter
                    width: parent.width - 42
                }
                Tool {
                    width: 24; height: 24; inset: 4; symbol: "close"; tint: win.muted
                    onClicked: orbRoot.expanded = false
                }
            }
            Flickable {
                id: listFlick
                width: parent.width
                height: Math.max(48, parent.height - panelHeader.height - 8)
                clip: true; boundsBehavior: Flickable.StopAtBounds
                contentHeight: listCol.implicitHeight
                ScrollBar.vertical: ScrollBar { width: 4 }
                Column {
                    id: listCol
                    width: listFlick.width; spacing: 6
                    Text {
                        visible: orbRoot.items.length === 0
                        width: parent.width; wrapMode: Text.Wrap
                        text: "选中正文连续按 ?? 即可荧光标记疑似概念"
                        font.pixelSize: 12; color: win.muted; topPadding: 12; bottomPadding: 12
                        horizontalAlignment: Text.AlignHCenter
                    }
                    Repeater {
                        model: orbRoot.items
                        Rectangle {
                            width: listCol.width; height: 54; radius: 8
                            color: rowHover.hovered ? win.hover : win.soft
                            HoverHandler { id: rowHover }
                            MouseArea {
                                anchors.left: parent.left; anchors.top: parent.top; anchors.bottom: parent.bottom
                                anchors.right: resolveBtn.left; anchors.rightMargin: 4
                                cursorShape: Qt.PointingHandCursor
                                onClicked: {
                                    orbRoot.expanded = false
                                    win.openFragmentAt(modelData.docId, modelData.partId, modelData.line)
                                }
                            }
                            Column {
                                x: 10; y: 7; width: parent.width - 74; spacing: 3
                                Rectangle {
                                    height: 20; radius: 4
                                    width: Math.min(parent.width, phraseText.implicitWidth + 12)
                                    color: win.dark ? "#854d0e" : "#fef08a"
                                    Text {
                                        id: phraseText; anchors.centerIn: parent
                                        width: Math.min(parent.width - 8, implicitWidth)
                                        elide: Text.ElideRight; textFormat: Text.PlainText
                                        text: modelData.phrase
                                        font.pixelSize: 12; font.bold: true
                                        color: win.dark ? "#fef08a" : "#1c1917"
                                    }
                                }
                                Text {
                                    width: parent.width; elide: Text.ElideRight; textFormat: Text.PlainText
                                    text: modelData.title + (modelData.docTitle ? (" · " + modelData.docTitle) : "")
                                    font.pixelSize: 11; color: win.muted
                                }
                            }
                            Tool {
                                id: resolveBtn
                                anchors.right: parent.right; anchors.rightMargin: 8; anchors.verticalCenter: parent.verticalCenter
                                height: 26; size: 11; inset: 8; text: "消除"
                                tint: win.accent; fill: win.card
                                hint: "消除疑问并恢复正文普通格式"
                                onClicked: win.resolveDoubt(modelData)
                            }
                        }
                    }
                }
            }
        }
    }
}
