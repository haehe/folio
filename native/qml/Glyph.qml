import QtQuick
Image {
    Accessible.ignored:true
    property string symbol
    property color tint: win.graphite
    width: 17; height: width
    source: symbol ? "image://graphic/" + symbol + "/" + tint.toString().slice(-6) : ""
    mipmap: true
}
