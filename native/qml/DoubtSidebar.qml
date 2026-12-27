import QtQuick
import QtQuick.Controls
import QtQuick.Layouts

// 独立的「疑似概念 (??)」可移动/可停靠侧栏（纯疑问汇总与消除，不混杂 AI 助手）。
// 挂载在 Overlay.overlay 上，并以全覆盖 MouseArea 屏蔽底层画布/卡片/编辑器的悬停、点击与滚轮误触。
Item {
    id: sideRoot
    objectName: "doubtSidebar"
    visible: !testing && win.ready
    parent: Overlay.overlay
    anchors.fill: parent
    z: win.frontSidebar === "doubt" ? 61 : 60

    property bool expanded: false
    property string dockMode: prefs.doubtDockMode || "right" // "left" | "right" | "float"
    property string edgeSide: prefs.doubtEdgeSide || "right" // "left" | "right"
    property int panelWidth: Math.max(280, Math.min(600, prefs.doubtWidth || 340))

    property real edgeY: (prefs.doubtEdgeY >= 0) ? Math.max(win.bar + 12, Math.min(height - 76, prefs.doubtEdgeY)) : Math.max(win.bar + 92, height - 150)
    property real floatX: (prefs.doubtFloatX >= 0) ? prefs.doubtFloatX : Math.max(16, width - 384)
    property real floatY: (prefs.doubtFloatY >= 0) ? prefs.doubtFloatY : Math.max(win.bar + 16, 120)
    property int floatW: Math.max(290, Math.min(640, prefs.doubtFloatW || 350))
    property int floatH: Math.max(280, Math.min(780, prefs.doubtFloatH || 460))

    readonly property bool canDock: win.width - win.rail >= 780
    readonly property string resolvedMode: canDock ? dockMode : "float"
    readonly property real effectiveDockWidth: Math.min(panelWidth, Math.max(280, Math.round((width - win.rail) * 0.42)))

    // 拖动标题栏临时状态
    property bool draggingPanel: false
    property real dragPanelX: 0
    property real dragPanelY: 0
    property string snapTarget: "" // "" | "left" | "right"

    onWidthChanged: {
        floatX = Math.max(8, Math.min(Math.max(8, width - floatW - 8), floatX))
    }
    onHeightChanged: {
        if (edgeY > height - 76) edgeY = Math.max(win.bar + 12, height - 76)
        floatY = Math.max(win.bar + 6, Math.min(Math.max(win.bar + 6, height - floatH - 8), floatY))
    }
    onExpandedChanged: {
        if (expanded) {
            win.frontSidebar = "doubt"
            if (typeof aiSidebar !== "undefined" && aiSidebar && aiSidebar.expanded) {
                aiSidebar.expanded = false
            }
        }
    }

    function setDockMode(nextMode) {
        if (nextMode !== "left" && nextMode !== "right" && nextMode !== "float") return
        dockMode = nextMode
        prefs.doubtDockMode = nextMode
        if (nextMode === "left" || nextMode === "right") {
            edgeSide = nextMode
            prefs.doubtEdgeSide = nextMode
            if (expanded) win.claimDockSide("doubt", nextMode)
        } else {
            floatX = Math.max(12, Math.min(width - floatW - 12, floatX))
            floatY = Math.max(win.bar + 10, Math.min(height - floatH - 12, floatY))
        }
    }

    readonly property var items: {
        const rev = win.doubtRevision
        const ds = win.dataSet
        if (!win.ready || testing) return []
        const frags = store.allFragments() || []
        const out = []
        const re = /\?\?([^?\n]+?)\?\?/g
        for (let fi = 0; fi < frags.length; fi++) {
            const f = frags[fi]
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

    // 供主画布/长条列表的 PointerHandler 查询是否位于本侧栏上，彻底阻止点透与抢拖
    function hitTestScene(scenePos) {
        if (!visible || !scenePos) return false
        const target = expanded ? panel : edgeRail
        if (!target || !target.visible) return false
        const pt = sideRoot.mapFromItem(null, scenePos.x, scenePos.y)
        return pt.x >= target.x && pt.x <= target.x + target.width &&
               pt.y >= target.y && pt.y <= target.y + target.height
    }

    // 拖动标题栏时的磁吸预览条
    Rectangle {
        visible: sideRoot.draggingPanel && sideRoot.snapTarget !== "" && sideRoot.canDock
        x: sideRoot.snapTarget === "left" ? win.rail : (sideRoot.width - sideRoot.effectiveDockWidth)
        y: win.bar
        width: sideRoot.effectiveDockWidth
        height: Math.max(100, sideRoot.height - win.bar)
        color: Qt.alpha("#eab308", win.dark ? 0.14 : 0.12)
        border.width: 2
        border.color: "#eab308"
        z: 1
    }

    // 收起态：独立的疑似概念 (?) 贴边按钮
    Rectangle {
        id: edgeRail
        visible: false
        x: sideRoot.edgeSide === "left" ? win.rail : (sideRoot.width - width)
        y: Math.max(win.bar + 12, Math.min(sideRoot.height - height - 12, sideRoot.edgeY))
        width: 38
        height: 58
        radius: 10
        color: sideRoot.items.length > 0 ? (win.dark ? "#2c3024" : "#fffbe6") : win.soft
        border.width: 1
        border.color: sideRoot.items.length > 0 ? "#eab308" : win.writerLine
        Shade { blur: 16; rise: 4; strength: win.dark ? 0.34 : 0.14 }

        // 输入屏障：阻止悬停、点击与滚轮穿透
        MouseArea {
            anchors.fill: parent
            hoverEnabled: true
            acceptedButtons: Qt.AllButtons
            preventStealing: true
            onWheel: e => { e.accepted = true }
        }

        // 遮平贴边一侧圆角
        Rectangle {
            width: 10; height: parent.height
            x: sideRoot.edgeSide === "left" ? 0 : (parent.width - 10)
            color: parent.color
            Rectangle {
                width: 1; height: parent.height
                x: sideRoot.edgeSide === "left" ? 0 : (parent.width - 1)
                color: sideRoot.items.length > 0 ? "#eab308" : win.writerLine
            }
        }

        Column {
            anchors.fill: parent
            anchors.topMargin: 4
            anchors.bottomMargin: 4
            spacing: 2

            Item {
                width: parent.width; height: 12
                Glyph {
                    anchors.centerIn: parent
                    symbol: "drag"; width: 12; height: 12; tint: win.muted; opacity: 0.75
                }
            }
            Item {
                width: parent.width; height: 34
                Glyph {
                    anchors.centerIn: parent
                    symbol: "doubt"; width: 18; height: 18
                    tint: sideRoot.items.length > 0 ? (win.dark ? "#fef08a" : "#854d0e") : win.muted
                }
            }
        }

        Rectangle {
            visible: sideRoot.items.length > 0
            anchors.left: sideRoot.edgeSide === "right" ? parent.left : undefined
            anchors.right: sideRoot.edgeSide === "left" ? parent.right : undefined
            anchors.leftMargin: -6
            anchors.rightMargin: -6
            anchors.top: parent.top; anchors.topMargin: -5
            height: 16; width: Math.max(16, doubtBadge.implicitWidth + 8); radius: 8
            color: "#eab308"
            border.width: 1.5; border.color: win.dark ? "#1b1d1b" : "#ffffff"
            Text {
                id: doubtBadge; anchors.centerIn: parent
                text: sideRoot.items.length > 99 ? "99+" : String(sideRoot.items.length)
                font.pixelSize: 9; font.bold: true; color: "#1c1917"; textFormat: Text.PlainText
            }
        }

        MouseArea {
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: pressed ? Qt.ClosedHandCursor : Qt.PointingHandCursor
            property real startX: 0
            property real startY: 0
            property real origY: 0
            property bool dragged: false
            onPressed: m => {
                const p = mapToItem(sideRoot, m.x, m.y)
                startX = p.x; startY = p.y; origY = sideRoot.edgeY; dragged = false
            }
            onPositionChanged: m => {
                if (!pressed) return
                const p = mapToItem(sideRoot, m.x, m.y)
                if (!dragged && Math.hypot(p.x - startX, p.y - startY) < 5) return
                dragged = true
                sideRoot.edgeY = Math.max(win.bar + 12, Math.min(sideRoot.height - edgeRail.height - 12, origY + (p.y - startY)))
                if (p.x < sideRoot.width * 0.35 && sideRoot.edgeSide !== "left") sideRoot.edgeSide = "left"
                else if (p.x > sideRoot.width * 0.65 && sideRoot.edgeSide !== "right") sideRoot.edgeSide = "right"
            }
            onReleased: {
                if (dragged) {
                    prefs.doubtEdgeY = sideRoot.edgeY
                    prefs.doubtEdgeSide = sideRoot.edgeSide
                    if (sideRoot.dockMode !== "float") {
                        sideRoot.dockMode = sideRoot.edgeSide
                        prefs.doubtDockMode = sideRoot.edgeSide
                    }
                } else {
                    sideRoot.expanded = true
                }
                dragged = false
            }
        }
    }

    // 展开态：独立的疑似概念可移动/可停靠侧栏，含最高鼠标优先级屏障
    Rectangle {
        id: panel
        objectName: "doubtPanel"
        visible: sideRoot.expanded
        z: 2
        readonly property bool isFloating: sideRoot.draggingPanel || sideRoot.resolvedMode === "float"

        x: sideRoot.draggingPanel
            ? sideRoot.dragPanelX
            : (sideRoot.resolvedMode === "left"
                ? win.rail
                : (sideRoot.resolvedMode === "right"
                    ? (sideRoot.width - width)
                    : Math.max(8, Math.min(sideRoot.width - width - 8, sideRoot.floatX))))
        y: sideRoot.draggingPanel
            ? sideRoot.dragPanelY
            : (isFloating
                ? Math.max(win.bar + 6, Math.min(sideRoot.height - height - 8, sideRoot.floatY))
                : win.bar)
        width: isFloating
            ? Math.min(Math.max(290, sideRoot.width - 24), sideRoot.floatW)
            : sideRoot.effectiveDockWidth
        height: isFloating
            ? Math.min(Math.max(280, sideRoot.height - win.bar - 16), sideRoot.floatH)
            : Math.max(200, sideRoot.height - win.bar)

        radius: isFloating ? 12 : 0
        color: win.surface
        border.width: isFloating ? 1 : 0
        border.color: win.writerLine
        Shade { visible: panel.isFloating; blur: 24; rise: 6; strength: win.dark ? 0.36 : 0.16 }

        // 第一子节点：全覆盖鼠标/滚轮/PointerHandler 输入屏障，彻底阻止穿透到后方内容
        MouseArea {
            anchors.fill: parent
            z: 0
            hoverEnabled: true
            acceptedButtons: Qt.AllButtons
            preventStealing: true
            onPressed: m => { win.frontSidebar = "doubt"; m.accepted = true }
            onWheel: e => { e.accepted = true }
            HoverHandler { blocking: true }
            WheelHandler {
                acceptedDevices: PointerDevice.AllDevices
                onWheel: e => { e.accepted = true }
            }
        }

        // 停靠态单边分隔线
        Rectangle {
            visible: !panel.isFloating && sideRoot.resolvedMode === "right"
            x: 0; y: 0; width: 1; height: parent.height; color: win.line; z: 1
        }
        Rectangle {
            visible: !panel.isFloating && sideRoot.resolvedMode === "left"
            x: parent.width - 1; y: 0; width: 1; height: parent.height; color: win.line; z: 1
        }

        ColumnLayout {
            anchors.fill: parent
            anchors.leftMargin: 10
            anchors.rightMargin: 10
            anchors.topMargin: 8
            anchors.bottomMargin: 10
            spacing: 7
            z: 1

            // 顶栏（仅疑似概念，显式锁定高度消除“大额头”）
            RowLayout {
                Layout.fillWidth: true
                Layout.fillHeight: false
                Layout.minimumHeight: 26
                Layout.preferredHeight: 26
                Layout.maximumHeight: 26
                spacing: 4

                Item {
                    Layout.fillWidth: true
                    Layout.fillHeight: true

                    RowLayout {
                        anchors.fill: parent
                        spacing: 5

                        Glyph {
                            symbol: "drag"
                            width: 14; height: 14
                            Layout.preferredWidth: 14; Layout.preferredHeight: 14
                            tint: win.muted; opacity: 0.75
                        }
                        Rectangle {
                            width: 7; height: 7; radius: 4
                            Layout.preferredWidth: 7; Layout.preferredHeight: 7
                            color: "#eab308"
                        }
                        Text {
                            Layout.fillWidth: true
                            text: "疑似概念 · " + sideRoot.items.length
                            font.pixelSize: 13; font.bold: true; color: win.ink
                            elide: Text.ElideRight; textFormat: Text.PlainText
                        }
                    }

                    MouseArea {
                        id: headerDrag
                        anchors.fill: parent
                        hoverEnabled: true
                        acceptedButtons: Qt.LeftButton
                        preventStealing: true
                        cursorShape: sideRoot.draggingPanel ? Qt.ClosedHandCursor : Qt.OpenHandCursor
                        property real grabX: 0
                        property real grabY: 0
                        property real startScreenX: 0
                        property real startScreenY: 0
                        property real startPanelX: 0
                        property real startPanelY: 0
                        property bool moved: false
                        onPressed: m => {
                            m.accepted = true
                            win.frontSidebar = "doubt"
                            const pt = sideRoot.mapFromItem(headerDrag, m.x, m.y)
                            startScreenX = pt.x
                            startScreenY = pt.y
                            startPanelX = panel.x
                            startPanelY = panel.y
                            grabX = pt.x - panel.x
                            grabY = pt.y - panel.y
                            moved = false
                        }
                        onPositionChanged: m => {
                            if (!pressed) return
                            m.accepted = true
                            const pt = sideRoot.mapFromItem(headerDrag, m.x, m.y)
                            if (!moved && Math.hypot(pt.x - startScreenX, pt.y - startScreenY) < 6) return
                            if (!moved) {
                                moved = true
                                sideRoot.draggingPanel = true
                                sideRoot.dragPanelX = startPanelX
                                sideRoot.dragPanelY = startPanelY
                            }
                            const curW = panel.width
                            const curH = panel.height
                            sideRoot.dragPanelX = Math.max(4, Math.min(sideRoot.width - curW - 4, pt.x - grabX))
                            sideRoot.dragPanelY = Math.max(win.bar + 2, Math.min(sideRoot.height - Math.min(curH, 120), pt.y - grabY))
                            if (sideRoot.canDock && sideRoot.dragPanelX < win.rail + 48) {
                                sideRoot.snapTarget = "left"
                            } else if (sideRoot.canDock && sideRoot.dragPanelX + curW > sideRoot.width - 48) {
                                sideRoot.snapTarget = "right"
                            } else {
                                sideRoot.snapTarget = ""
                            }
                        }
                        onReleased: {
                            if (moved) {
                                const snap = sideRoot.snapTarget
                                const fx = sideRoot.dragPanelX
                                const fy = sideRoot.dragPanelY
                                sideRoot.draggingPanel = false
                                sideRoot.snapTarget = ""
                                if (snap === "left" || snap === "right") {
                                    sideRoot.setDockMode(snap)
                                } else {
                                    sideRoot.floatX = fx
                                    sideRoot.floatY = fy
                                    prefs.doubtFloatX = fx
                                    prefs.doubtFloatY = fy
                                    sideRoot.setDockMode("float")
                                }
                            }
                            moved = false
                        }
                        onCanceled: {
                            sideRoot.draggingPanel = false
                            sideRoot.snapTarget = ""
                            moved = false
                        }
                    }
                }

                Tool {
                    Layout.preferredWidth: 24; Layout.preferredHeight: 24
                    size: 11; inset: 2; text: "⇤"
                    hint: "停靠左侧"
                    enabled: sideRoot.canDock
                    fill: sideRoot.resolvedMode === "left" ? Qt.alpha("#eab308", 0.2) : "transparent"
                    tint: sideRoot.resolvedMode === "left" ? (win.dark ? "#fde047" : "#a16207") : win.muted
                    onClicked: sideRoot.setDockMode("left")
                }
                Tool {
                    Layout.preferredWidth: 24; Layout.preferredHeight: 24
                    size: 11; inset: 2; symbol: "window"
                    hint: "悬浮窗口"
                    fill: sideRoot.resolvedMode === "float" ? Qt.alpha("#eab308", 0.2) : "transparent"
                    tint: sideRoot.resolvedMode === "float" ? (win.dark ? "#fde047" : "#a16207") : win.muted
                    onClicked: sideRoot.setDockMode("float")
                }
                Tool {
                    Layout.preferredWidth: 24; Layout.preferredHeight: 24
                    size: 11; inset: 2; text: "⇥"
                    hint: "停靠右侧"
                    enabled: sideRoot.canDock
                    fill: sideRoot.resolvedMode === "right" ? Qt.alpha("#eab308", 0.2) : "transparent"
                    tint: sideRoot.resolvedMode === "right" ? (win.dark ? "#fde047" : "#a16207") : win.muted
                    onClicked: sideRoot.setDockMode("right")
                }
                Tool {
                    Layout.preferredWidth: 24; Layout.preferredHeight: 24
                    inset: 4; symbol: "close"; tint: win.muted
                    hint: "收起疑似概念侧栏"
                    onClicked: sideRoot.expanded = false
                }
            }

            Rectangle { Layout.fillWidth: true; Layout.preferredHeight: 1; color: win.line }

            Flickable {
                id: listFlick
                Layout.fillWidth: true
                Layout.fillHeight: true
                clip: true; boundsBehavior: Flickable.StopAtBounds
                contentWidth: width
                contentHeight: listCol.implicitHeight + 8
                ScrollBar.vertical: ScrollBar { width: 5 }

                Column {
                    id: listCol
                    width: Math.max(40, listFlick.width - 8)
                    spacing: 7

                    Text {
                        visible: sideRoot.items.length === 0
                        width: parent.width; wrapMode: Text.Wrap
                        text: "选中正文连续按 ?? 即可荧光标记疑似概念"
                        font.pixelSize: 12; color: win.muted; topPadding: 18; bottomPadding: 18
                        horizontalAlignment: Text.AlignHCenter
                    }

                    Repeater {
                        model: sideRoot.items
                        Rectangle {
                            width: listCol.width
                            height: rowLayout.implicitHeight + 16
                            radius: 8
                            color: rowHover.hovered ? win.hover : win.soft
                            HoverHandler { id: rowHover }

                            RowLayout {
                                id: rowLayout
                                x: 10; y: 8; width: Math.max(20, parent.width - 18)
                                spacing: 6

                                Item {
                                    Layout.fillWidth: true
                                    Layout.preferredHeight: textCol.implicitHeight
                                    MouseArea {
                                        anchors.fill: parent
                                        cursorShape: Qt.PointingHandCursor
                                        onClicked: win.openFragmentAt(modelData.docId, modelData.partId, modelData.line)
                                    }
                                    Column {
                                        id: textCol
                                        width: parent.width; spacing: 4
                                        Rectangle {
                                            height: 20; radius: 4
                                            width: Math.min(parent.width, phraseLbl.implicitWidth + 12)
                                            color: win.dark ? "#854d0e" : "#fef08a"
                                            Text {
                                                id: phraseLbl; anchors.centerIn: parent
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
                                }

                                Tool {
                                    Layout.preferredHeight: 26; size: 11; inset: 8
                                    text: "消除"
                                    tint: win.accent; fill: win.surface
                                    hint: "消除疑问并恢复正文普通格式"
                                    onClicked: win.resolveDoubt(modelData)
                                }
                            }
                        }
                    }
                }
            }
        }

        // 停靠右侧：左侧调宽
        MouseArea {
            visible: !panel.isFloating && sideRoot.resolvedMode === "right"
            x: -3; y: 0; width: 7; height: parent.height; z: 3
            hoverEnabled: true; cursorShape: Qt.SizeHorCursor; preventStealing: true
            property real startX: 0
            property int startW: 340
            onPressed: m => { win.frontSidebar = "doubt"; startX = mapToItem(sideRoot, m.x, m.y).x; startW = sideRoot.panelWidth }
            onPositionChanged: m => {
                if (!pressed) return
                const curX = mapToItem(sideRoot, m.x, m.y).x
                sideRoot.panelWidth = Math.round(Math.max(280, Math.min(600, Math.round((sideRoot.width - win.rail) * 0.42), startW + (startX - curX))))
            }
            onReleased: prefs.doubtWidth = sideRoot.panelWidth
            Rectangle {
                x: 2; width: 3; height: parent.height
                color: "#eab308"; opacity: parent.containsMouse || parent.pressed ? 0.5 : 0
            }
        }

        // 停靠左侧：右侧调宽
        MouseArea {
            visible: !panel.isFloating && sideRoot.resolvedMode === "left"
            x: parent.width - 4; y: 0; width: 7; height: parent.height; z: 3
            hoverEnabled: true; cursorShape: Qt.SizeHorCursor; preventStealing: true
            property real startX: 0
            property int startW: 340
            onPressed: m => { win.frontSidebar = "doubt"; startX = mapToItem(sideRoot, m.x, m.y).x; startW = sideRoot.panelWidth }
            onPositionChanged: m => {
                if (!pressed) return
                const curX = mapToItem(sideRoot, m.x, m.y).x
                sideRoot.panelWidth = Math.round(Math.max(280, Math.min(600, Math.round((sideRoot.width - win.rail) * 0.42), startW + (curX - startX))))
            }
            onReleased: prefs.doubtWidth = sideRoot.panelWidth
            Rectangle {
                x: 2; width: 3; height: parent.height
                color: "#eab308"; opacity: parent.containsMouse || parent.pressed ? 0.5 : 0
            }
        }

        // 悬浮态：右侧调宽
        MouseArea {
            visible: panel.isFloating && !sideRoot.draggingPanel
            x: parent.width - 4; y: 12; width: 7; height: Math.max(20, parent.height - 24); z: 3
            hoverEnabled: true; cursorShape: Qt.SizeHorCursor; preventStealing: true
            property real startX: 0
            property int startW: 350
            onPressed: m => { win.frontSidebar = "doubt"; startX = mapToItem(sideRoot, m.x, m.y).x; startW = sideRoot.floatW }
            onPositionChanged: m => {
                if (!pressed) return
                const curX = mapToItem(sideRoot, m.x, m.y).x
                sideRoot.floatW = Math.round(Math.max(290, Math.min(sideRoot.width - panel.x - 8, 640, startW + (curX - startX))))
            }
            onReleased: prefs.doubtFloatW = sideRoot.floatW
        }

        // 悬浮态：底部调高
        MouseArea {
            visible: panel.isFloating && !sideRoot.draggingPanel
            x: 12; y: parent.height - 4; width: Math.max(20, parent.width - 24); height: 7; z: 3
            hoverEnabled: true; cursorShape: Qt.SizeVerCursor; preventStealing: true
            property real startY: 0
            property int startH: 460
            onPressed: m => { win.frontSidebar = "doubt"; startY = mapToItem(sideRoot, m.x, m.y).y; startH = sideRoot.floatH }
            onPositionChanged: m => {
                if (!pressed) return
                const curY = mapToItem(sideRoot, m.x, m.y).y
                sideRoot.floatH = Math.round(Math.max(280, Math.min(sideRoot.height - panel.y - 8, 780, startH + (curY - startY))))
            }
            onReleased: prefs.doubtFloatH = sideRoot.floatH
        }

        // 悬浮态：右下角调宽高
        MouseArea {
            visible: panel.isFloating && !sideRoot.draggingPanel
            x: parent.width - 12; y: parent.height - 12; width: 14; height: 14; z: 4
            hoverEnabled: true; cursorShape: Qt.SizeFDiagCursor; preventStealing: true
            property real startX: 0
            property real startY: 0
            property int startW: 350
            property int startH: 460
            onPressed: m => {
                win.frontSidebar = "doubt"
                const pt = mapToItem(sideRoot, m.x, m.y)
                startX = pt.x; startY = pt.y; startW = sideRoot.floatW; startH = sideRoot.floatH
            }
            onPositionChanged: m => {
                if (!pressed) return
                const pt = mapToItem(sideRoot, m.x, m.y)
                sideRoot.floatW = Math.round(Math.max(290, Math.min(sideRoot.width - panel.x - 8, 640, startW + (pt.x - startX))))
                sideRoot.floatH = Math.round(Math.max(280, Math.min(sideRoot.height - panel.y - 8, 780, startH + (pt.y - startY))))
            }
            onReleased: {
                prefs.doubtFloatW = sideRoot.floatW
                prefs.doubtFloatH = sideRoot.floatH
            }
        }
    }
}
