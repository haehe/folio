import QtQuick
import QtQuick.Controls

// 悬停在「新建碎片」按钮上时展开的创建菜单，提供思考笔记、概念学习、带模板的概念学习、对比总结四个入口。
Popup {
    id: menu
    property Item anchorItem: null
    property bool triggerHovered: false
    property bool allowHover: true
    property var templates: []
    padding: 6
    margins: 8
    closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutsideParent
    modal: false
    focus: false
    width: 224

    parent: Overlay.overlay
    function reposition(){
        if(!anchorItem||!Overlay.overlay)return
        const pt=anchorItem.mapToItem(Overlay.overlay,0,anchorItem.height+2)
        x=Math.max(8,Math.min(pt.x,Overlay.overlay.width-width-8))
        y=Math.max(8,Math.min(pt.y,Overlay.overlay.height-implicitHeight-8))
    }
    function refreshTemplates(){
        templates=(typeof win!=="undefined"&&win.readSheetTemplates)?win.readSheetTemplates():[]
    }
    function showNow(){
        if(!allowHover)return
        refreshTemplates()
        reposition()
        if(!visible)open()
    }
    function pick(kind, tplSheets){
        closeTimer.stop()
        close()
        win.createFragment(kind, tplSheets || null)
    }

    onTriggerHoveredChanged: {
        if(!allowHover){closeTimer.stop();if(visible)close();return}
        if(triggerHovered){closeTimer.stop();showNow()}
        else closeTimer.restart()
    }
    onAboutToShow: {refreshTemplates();reposition()}

    Timer {
        id: closeTimer
        interval: 160
        onTriggered: {
            if(!menu.triggerHovered&&!popHover.hovered)menu.close()
        }
    }

    background: Rectangle {
        radius: 10; color: win.surface; border.width: 1; border.color: win.writerLine
        Shade { blur: 22; rise: 6; strength: win.dark ? .30 : .12 }
    }

    contentItem: Column {
        width: menu.width - menu.padding * 2
        spacing: 2
        HoverHandler {
            id: popHover
            onHoveredChanged: {
                if(hovered)closeTimer.stop()
                else if(!menu.triggerHovered)closeTimer.restart()
            }
        }
        component Entry: Rectangle {
            id: entry
            property string symbol: ""
            property string label: ""
            property string sublabel: ""
            property real leftInset: 0
            signal triggered()
            width: parent.width; height: sublabel ? 38 : 31; radius: 7
            color: entryHover.hovered ? win.hover : "transparent"
            HoverHandler { id: entryHover }
            Row {
                anchors.fill: parent
                anchors.leftMargin: 10 + entry.leftInset
                anchors.rightMargin: 10
                spacing: 8
                Glyph {
                    visible: !!entry.symbol
                    symbol: entry.symbol; width: 14
                    tint: entryHover.hovered ? win.accent : win.muted
                    anchors.verticalCenter: parent.verticalCenter
                }
                Column {
                    width: parent.width - (entry.symbol ? 22 : 0)
                    anchors.verticalCenter: parent.verticalCenter
                    spacing: 1
                    Text {
                        width: parent.width; text: entry.label; textFormat: Text.PlainText
                        elide: Text.ElideRight; font.pixelSize: 12.5
                        color: entryHover.hovered ? win.accent : win.ink
                    }
                    Text {
                        visible: !!entry.sublabel
                        width: parent.width; text: entry.sublabel; textFormat: Text.PlainText
                        elide: Text.ElideRight; font.pixelSize: 10.5
                        color: win.muted
                    }
                }
            }
            TapHandler {
                acceptedButtons: Qt.LeftButton
                onTapped: entry.triggered()
            }
        }

        Entry {
            objectName: "newMenuText"
            symbol: "align"
            label: "新建思考笔记"
            onTriggered: menu.pick("text", null)
        }
        Entry {
            objectName: "newMenuConcept"
            symbol: "concept"
            label: "新建概念学习"
            onTriggered: menu.pick("concept", null)
        }
        Entry {
            objectName: "newMenuConceptTemplate"
            symbol: "sheets"
            label: "新建带模板的概念学习"
            sublabel: menu.templates.length ? ("默认：" + menu.templates[0].name) : "默认：定义 · 特征 · 原理"
            onTriggered: {
                const tpls = menu.templates
                if (tpls.length) menu.pick("concept", tpls[0].sheets)
                else {
                    win.notify("已套用默认模板（可在偏好设置 → Sheet 模板自定义）")
                    menu.pick("concept", ["定义", "特征", "原理"])
                }
            }
        }
        Repeater {
            model: menu.templates.length > 1 ? menu.templates : []
            Entry {
                objectName: "newMenuTemplate" + index
                leftInset: 18
                label: modelData.name
                onTriggered: menu.pick("concept", modelData.sheets)
            }
        }
        Entry {
            objectName: "newMenuCompare"
            symbol: "t-cluster"
            label: "新建对比"
            onTriggered: menu.pick("compare", null)
        }
    }
}
