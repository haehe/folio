import QtQuick

// Open-Core QML extension slot.
// Renders nothing in Community builds; mounts private qrc:/pro/*.qml components when compiled with -DFOLIO_PRO_DIR.
Loader {
    id: slot
    property string slotName: ""
    property var slotContext: ({})
    readonly property url resolvedSource: (typeof capabilities !== "undefined" && capabilities && slotName)
        ? capabilities.slotSource(slotName)
        : ""
    active: resolvedSource.toString().length > 0
    visible: active
    enabled: active
    source: resolvedSource
    onLoaded: {
        if (item && typeof item.slotContext !== "undefined") {
            item.slotContext = slot.slotContext
        }
    }
}
