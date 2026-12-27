import QtQuick
import QtQuick.Controls
import QtQuick.Layouts

Window {
    id: annotator
    objectName: "imageAnnotator"
    width: 960; height: 680
    minimumWidth: 520; minimumHeight: 400
    visible: false
    color: win.dark ? "#181a1b" : "#f4f4f1"
    title: "图注模式 · " + (imageTitle || "图片")
    palette: win.palette

    property string partId: ""
    property int rowIndex: -1
    property string assetPath: ""
    property string imageTitle: ""
    property var pins: []
    property var syncCallback: null

    property real zoom: 1.0
    property string editingPinId: ""
    property string selectedPinId: ""
    property string hoveredPinId: ""
    property bool initialFitDone: false

    function openFor(pid, rIdx, asset, titleText, initialPins, cb) {
        partId = String(pid || "")
        rowIndex = rIdx
        assetPath = String(asset || "")
        imageTitle = String(titleText || "图片")
        syncCallback = typeof cb === "function" ? cb : null
        pins = Array.isArray(initialPins) ? initialPins.map(p => ({
            id: String(p.id || ("pin-" + Date.now() + "-" + Math.floor(Math.random() * 10000))),
            x: Math.max(0, Math.min(1, Number(p.x ?? 0.5))),
            y: Math.max(0, Math.min(1, Number(p.y ?? 0.5))),
            text: String(p.text || "")
        })) : []
        editingPinId = ""
        selectedPinId = ""
        hoveredPinId = ""
        initialFitDone = false
        show()
        raise()
        requestActivate()
        Qt.callLater(() => { if (win.syncWindowChrome) win.syncWindowChrome(annotator); fitToView() })
    }
    onVisibleChanged: if (visible && win.syncWindowChrome) Qt.callLater(() => win.syncWindowChrome(annotator))

    function fitToView() {
        if (!img.implicitWidth || !img.implicitHeight) return
        const vw = Math.max(120, canvasScroll.width - 48)
        const vh = Math.max(120, canvasScroll.height - 48)
        zoom = Math.max(0.25, Math.min(2.5, Math.min(vw / img.implicitWidth, vh / img.implicitHeight)))
        canvasScroll.contentX = 0
        canvasScroll.contentY = 0
        initialFitDone = true
    }

    function persistPins() {
        if (partId && assetPath) win.saveImagePins(partId, assetPath, pins)
        if (typeof syncCallback === "function") syncCallback(pins.slice())
    }

    function addPinAt(rx, ry) {
        const id = "pin-" + Date.now() + "-" + Math.floor(Math.random() * 10000)
        const p = {
            id: id,
            x: Math.max(0, Math.min(1, rx)),
            y: Math.max(0, Math.min(1, ry)),
            text: ""
        }
        pins = pins.concat([p])
        editingPinId = id
        noteInput.text = ""
        Qt.callLater(() => noteInput.forceActiveFocus())
    }

    function editPin(pin) {
        if (!pin) return
        editingPinId = pin.id
        noteInput.text = String(pin.text || "")
        Qt.callLater(() => { noteInput.forceActiveFocus(); noteInput.cursorPosition = noteInput.length })
    }

    function commitEditingPin() {
        if (!editingPinId) return
        const txt = String(noteInput.text || "").trim()
        const id = editingPinId
        if (!txt) {
            pins = pins.filter(p => p.id !== id)
        } else {
            pins = pins.map(p => p.id === id ? ({ id: p.id, x: p.x, y: p.y, text: txt }) : p)
        }
        editingPinId = ""
        persistPins()
    }

    function deletePinById(id) {
        if (!id) return
        pins = pins.filter(p => p.id !== id)
        if (editingPinId === id) editingPinId = ""
        if (selectedPinId === id) selectedPinId = ""
        if (hoveredPinId === id) hoveredPinId = ""
        persistPins()
    }

    function movePinById(id, rx, ry) {
        if (!id) return
        const nx = Math.max(0.01, Math.min(0.99, Number(rx)))
        const ny = Math.max(0.01, Math.min(0.99, Number(ry)))
        pins = pins.map(p => p.id === id ? ({ id: p.id, x: nx, y: ny, text: p.text }) : p)
        persistPins()
    }

    function deleteEditingPin() {
        if (!editingPinId) return
        deletePinById(editingPinId)
    }

    function cancelEditingPin() {
        if (!editingPinId) return
        const id = editingPinId
        const cur = pins.find(p => p.id === id)
        if (cur && !String(cur.text || "").trim()) {
            pins = pins.filter(p => p.id !== id)
            if (selectedPinId === id) selectedPinId = ""
        }
        editingPinId = ""
    }

    Shortcut {
        sequences: [StandardKey.Delete, "Backspace"]
        enabled: annotator.visible && !!annotator.selectedPinId && !annotator.editingPinId && !noteInput.activeFocus
        onActivated: annotator.deletePinById(annotator.selectedPinId)
    }

    onClosing: close => {
        if (editingPinId) commitEditingPin()
    }

    // 顶栏工具条
    Rectangle {
        id: topBar
        width: parent.width; height: 46
        color: win.surface
        z: 10
        RowLayout {
            anchors.fill: parent
            anchors.leftMargin: 14; anchors.rightMargin: 14
            spacing: 8
            Text {
                text: "图注模式"
                font.pixelSize: 13; font.bold: true
                color: win.accent
                textFormat: Text.PlainText
            }
            Text {
                Layout.fillWidth: true
                text: (annotator.imageTitle || "图片") + " · " + annotator.pins.length + " 个笔记点"
                elide: Text.ElideRight
                font.pixelSize: 12
                color: win.ink
                textFormat: Text.PlainText
            }
            Text {
                visible: annotator.width >= 760
                text: "双击空白添加 · 左键拖动 · 双击编辑 · 右键选中可删除"
                font.pixelSize: 11
                color: win.muted
                textFormat: Text.PlainText
            }
            Row {
                spacing: 2
                Tool { width: 28; height: 28; symbol: "minus"; hint: "缩小"; onClicked: annotator.zoom = Math.max(0.25, annotator.zoom * 0.85) }
                Tool { width: 46; height: 28; size: 11; text: Math.round(annotator.zoom * 100) + "%"; hint: "重置为 100%"; onClicked: annotator.zoom = 1.0 }
                Tool { width: 28; height: 28; symbol: "plus"; hint: "放大"; onClicked: annotator.zoom = Math.min(4.0, annotator.zoom * 1.18) }
                Tool { width: 44; height: 28; size: 11; text: "适应"; hint: "适应窗口"; onClicked: annotator.fitToView() }
            }
            Tool {
                width: 28; height: 28; symbol: "close"; hint: "关闭图注窗口"
                onClicked: { if (annotator.editingPinId) annotator.commitEditingPin(); annotator.close() }
            }
        }
        Rectangle { anchors.bottom: parent.bottom; width: parent.width; height: 1; color: win.line }
    }

    // 图片画布（支持缩放、拖动与双击添加笔记点）
    Flickable {
        id: canvasScroll
        y: topBar.height
        width: parent.width
        height: Math.max(60, parent.height - topBar.height)
        clip: true
        contentWidth: Math.max(width, imgStage.width + 48)
        contentHeight: Math.max(height, imgStage.height + 48)
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: ScrollBar {}
        ScrollBar.horizontal: ScrollBar {}

        WheelHandler {
            target: null
            acceptedModifiers: Qt.ControlModifier
            onWheel: ev => {
                const factor = ev.angleDelta.y > 0 ? 1.12 : 0.89
                annotator.zoom = Math.max(0.25, Math.min(4.0, annotator.zoom * factor))
                ev.accepted = true
            }
        }

        Item {
            id: imgStage
            width: Math.max(100, Math.round((img.implicitWidth || 400) * annotator.zoom))
            height: Math.max(100, Math.round((img.implicitHeight || 300) * annotator.zoom))
            x: Math.max(24, Math.round((canvasScroll.width - width) / 2))
            y: Math.max(24, Math.round((canvasScroll.height - height) / 2))

            Rectangle {
                anchors.fill: img
                color: "white"
                radius: 4
            }

            Image {
                id: img
                anchors.fill: parent
                source: annotator.assetPath ? store.asset(annotator.assetPath) : ""
                fillMode: Image.PreserveAspectFit
                mipmap: true
                onStatusChanged: if (status === Image.Ready && !annotator.initialFitDone) Qt.callLater(annotator.fitToView)
            }

            // 双击图片空白处新建半透明白色脉动笔记点
            MouseArea {
                anchors.fill: parent
                acceptedButtons: Qt.LeftButton | Qt.RightButton
                onClicked: {
                    annotator.selectedPinId = ""
                    if (annotator.editingPinId) annotator.cancelEditingPin()
                }
                onDoubleClicked: m => {
                    if (m.button !== Qt.LeftButton) return
                    if (img.width <= 0 || img.height <= 0) return
                    annotator.addPinAt(m.x / img.width, m.y / img.height)
                }
            }

            // 笔记点标记（左键拖动、双击编辑、右键选中/删除）
            Repeater {
                id: pinRep
                model: annotator.pins
                Item {
                    id: pinItem
                    property var pin: modelData
                    property bool dragging: false
                    property real dragRx: 0
                    property real dragRy: 0
                    readonly property bool isEditing: annotator.editingPinId === pin.id
                    readonly property bool isSelected: annotator.selectedPinId === pin.id
                    readonly property bool isHovered: !dragging && (pinMouse.containsMouse || annotator.hoveredPinId === pin.id)
                    x: Math.round((dragging ? dragRx : pin.x) * img.width - 13)
                    y: Math.round((dragging ? dragRy : pin.y) * img.height - 13)
                    width: 26; height: 26
                    z: dragging ? 35 : isEditing ? 30 : isSelected ? 25 : isHovered ? 20 : 5

                    // 选中态外环
                    Rectangle {
                        visible: pinItem.isSelected && !pinItem.isEditing
                        anchors.centerIn: parent
                        width: 26; height: 26; radius: 13
                        color: Qt.rgba(0.94, 0.27, 0.27, 0.22)
                        border.width: 2
                        border.color: "#ef4444"
                    }

                    // 外圈柔和脉动光晕（亮底和暗底都清晰显眼）
                    Rectangle {
                        id: pulseRing
                        anchors.centerIn: parent
                        width: 26; height: 26; radius: 13
                        color: Qt.rgba(0.23, 0.51, 0.96, 0.35)
                        border.width: 1.5
                        border.color: "#3b82f6"
                        SequentialAnimation {
                            running: annotator.visible && !win.reduced && !pinItem.isEditing && !pinItem.dragging
                            loops: Animation.Infinite
                            ParallelAnimation {
                                NumberAnimation { target: pulseRing; property: "scale"; from: 0.92; to: 1.38; duration: 1100; easing.type: Easing.InOutSine }
                                NumberAnimation { target: pulseRing; property: "opacity"; from: 0.92; to: 0.32; duration: 1100; easing.type: Easing.InOutSine }
                            }
                            ParallelAnimation {
                                NumberAnimation { target: pulseRing; property: "scale"; from: 1.38; to: 0.92; duration: 1100; easing.type: Easing.InOutSine }
                                NumberAnimation { target: pulseRing; property: "opacity"; from: 0.32; to: 0.92; duration: 1100; easing.type: Easing.InOutSine }
                            }
                        }
                    }

                    // 中心高亮蓝点 + 白色描边（选中态切为醒目红色描边）
                    Rectangle {
                        anchors.centerIn: parent
                        width: 12; height: 12; radius: 6
                        color: isEditing ? "#2563eb" : (isSelected ? "#1d4ed8" : "#3b82f6")
                        border.width: 2
                        border.color: isSelected ? "#fef08a" : "white"
                    }

                    MouseArea {
                        id: pinMouse
                        anchors.fill: parent
                        hoverEnabled: true
                        preventStealing: true
                        acceptedButtons: Qt.LeftButton | Qt.RightButton
                        cursorShape: pinItem.dragging ? Qt.ClosedHandCursor : Qt.OpenHandCursor
                        property real startStageX: 0
                        property real startStageY: 0
                        property real origRx: 0
                        property real origRy: 0
                        onEntered: annotator.hoveredPinId = pinItem.pin.id
                        onExited: if (annotator.hoveredPinId === pinItem.pin.id) annotator.hoveredPinId = ""
                        onPressed: m => {
                            if (m.button === Qt.RightButton) {
                                annotator.selectedPinId = pinItem.pin.id
                                if (annotator.editingPinId && annotator.editingPinId !== pinItem.pin.id) {
                                    annotator.cancelEditingPin()
                                }
                                pinContextMenu.openFor(pinItem.pin, pinItem, m.x, m.y)
                                return
                            }
                            if (m.button === Qt.LeftButton) {
                                annotator.selectedPinId = pinItem.pin.id
                                const p = mapToItem(imgStage, m.x, m.y)
                                startStageX = p.x
                                startStageY = p.y
                                origRx = pinItem.pin.x
                                origRy = pinItem.pin.y
                                pinItem.dragRx = origRx
                                pinItem.dragRy = origRy
                                pinItem.dragging = false
                            }
                        }
                        onPositionChanged: m => {
                            if (!(m.buttons & Qt.LeftButton)) return
                            const p = mapToItem(imgStage, m.x, m.y)
                            const dx = p.x - startStageX
                            const dy = p.y - startStageY
                            if (!pinItem.dragging && Math.hypot(dx, dy) < 4) return
                            pinItem.dragging = true
                            pinItem.dragRx = Math.max(0.01, Math.min(0.99, origRx + dx / Math.max(1, img.width)))
                            pinItem.dragRy = Math.max(0.01, Math.min(0.99, origRy + dy / Math.max(1, img.height)))
                        }
                        onReleased: m => {
                            if (m.button === Qt.LeftButton && pinItem.dragging) {
                                const rx = pinItem.dragRx
                                const ry = pinItem.dragRy
                                pinItem.dragging = false
                                annotator.movePinById(pinItem.pin.id, rx, ry)
                            }
                        }
                        onCanceled: pinItem.dragging = false
                        onDoubleClicked: m => {
                            if (m.button === Qt.LeftButton) {
                                pinItem.dragging = false
                                annotator.editPin(pinItem.pin)
                            }
                        }
                    }

                    // 悬停查看笔记气泡（与正文一致的 Content 富文本/公式/双链格式）
                    Paper {
                        visible: pinItem.isHovered && !pinItem.isEditing && !!String(pinItem.pin.text || "").trim()
                        x: Math.max(-pinItem.x + 8, Math.min(img.width - pinItem.x - width - 8, 13 - width / 2))
                        y: pinItem.y < 140 ? 32 : -height - 10
                        width: Math.min(390, Math.max(220, img.width - 24))
                        height: hoverContent.height + 24
                        radius: 10
                        color: win.surface
                        border.width: 1; border.color: win.accent
                        lift: true
                        Content {
                            id: hoverContent
                            x: 14; y: 12
                            width: Math.max(120, parent.width - 28)
                            body: visible ? String(pinItem.pin.text || "") : ""
                            px: 14
                            pageText: true
                            ink: win.writerInk
                            allowPeek: false
                        }
                    }
                }
            }

            // 选中/新建笔记点的浮动编辑小框
            Rectangle {
                id: pinEditorBox
                readonly property var targetPin: annotator.editingPinId ? annotator.pins.find(p => p.id === annotator.editingPinId) : null
                visible: !!targetPin
                z: 40
                width: 264
                height: editorCol.implicitHeight + 20
                x: {
                    if (!targetPin) return 0
                    const px = targetPin.x * img.width + 18
                    return px + width > img.width ? Math.max(6, targetPin.x * img.width - width - 18) : px
                }
                y: {
                    if (!targetPin) return 0
                    const py = targetPin.y * img.height - 16
                    return Math.max(6, Math.min(img.height - height - 6, py))
                }
                radius: 10
                color: win.surface
                border.width: 1; border.color: win.accent
                Shade { blur: 20; rise: 6; strength: win.dark ? 0.36 : 0.16 }

                Column {
                    id: editorCol
                    x: 10; y: 10; width: parent.width - 20; spacing: 8
                    Text {
                        text: "图注笔记"
                        font.pixelSize: 12; font.bold: true
                        color: win.ink
                        textFormat: Text.PlainText
                    }
                    ScrollView {
                        width: parent.width
                        height: 76
                        TextArea {
                            id: noteInput
                            placeholderText: "输入此位置的说明…（Ctrl+Enter 保存）"
                            placeholderTextColor: win.muted
                            color: win.ink
                            font.pixelSize: 12
                            wrapMode: TextEdit.Wrap
                            background: Rectangle {
                                radius: 6; color: win.soft
                                border.width: 1; border.color: noteInput.activeFocus ? win.accent : win.line
                            }
                            Keys.onPressed: e => {
                                if ((e.key === Qt.Key_Return || e.key === Qt.Key_Enter) && (e.modifiers & Qt.ControlModifier)) {
                                    annotator.commitEditingPin(); e.accepted = true
                                } else if (e.key === Qt.Key_Escape) {
                                    annotator.cancelEditingPin(); e.accepted = true
                                }
                            }
                        }
                    }
                    Row {
                        width: parent.width; spacing: 6
                        Tool { height: 26; size: 11; inset: 9; text: "保存"; tint: "white"; fill: win.accent; onClicked: annotator.commitEditingPin() }
                        Tool { height: 26; size: 11; inset: 9; text: "取消"; tint: win.muted; onClicked: annotator.cancelEditingPin() }
                        Item { width: Math.max(0, parent.width - 156); height: 1 }
                        Tool { height: 26; size: 11; inset: 8; text: "删除"; tint: "#ef4444"; onClicked: annotator.deleteEditingPin() }
                    }
                }
            }
        }
    }

    // 右键图注点快捷菜单（编辑 / 删除）
    Popup {
        id: pinContextMenu
        parent: annotator.contentItem
        width: 146
        padding: 5
        z: 200
        closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutside
        background: Paper { lift: true }
        property var targetPin: null

        function openFor(pin, anchorItem, mx, my) {
            if (!pin || !anchorItem) return
            targetPin = pin
            const pt = anchorItem.mapToItem(annotator.contentItem, mx, my)
            x = Math.max(8, Math.min(annotator.width - width - 8, pt.x + 4))
            y = Math.max(8, Math.min(annotator.height - 80, pt.y + 4))
            open()
        }

        contentItem: Column {
            spacing: 2
            Tool {
                width: parent.width; height: 30; aligned: true; size: 12; inset: 10
                symbol: "pencil"; text: "编辑图注"
                onClicked: {
                    const p = pinContextMenu.targetPin
                    pinContextMenu.close()
                    if (p) annotator.editPin(p)
                }
            }
            Tool {
                width: parent.width; height: 30; aligned: true; size: 12; inset: 10
                symbol: "trash"; text: "删除此图注"; tint: "#ef4444"
                onClicked: {
                    const p = pinContextMenu.targetPin
                    pinContextMenu.close()
                    if (p) annotator.deletePinById(p.id)
                }
            }
        }
    }
}
