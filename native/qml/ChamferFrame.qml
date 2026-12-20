import QtQuick

// 45° 切角描边组件：基于 Canvas 的矢量五边形背景与全周描边。
// 只在 chamfer === true 时切右上角；其余调用方保持圆角矩形外观。
Canvas {
    id: frame
    property bool chamfer: false
    property real chamferSize: 22
    property color fillColor: "transparent"
    property color strokeColor: win.line
    property color accentColor: win.accent
    property real accentOpacity: 0
    property real strokeWidth: 1.35
    property real radius: 10

    antialiasing: true
    Accessible.ignored: true

    onWidthChanged: requestPaint()
    onHeightChanged: requestPaint()
    onChamferChanged: requestPaint()
    onChamferSizeChanged: requestPaint()
    onFillColorChanged: requestPaint()
    onStrokeColorChanged: requestPaint()
    onAccentColorChanged: requestPaint()
    onAccentOpacityChanged: requestPaint()
    onStrokeWidthChanged: requestPaint()
    onRadiusChanged: requestPaint()

    function clamp(v, a, b) { return Math.max(a, Math.min(b, v)) }

    // 圆角（除右上切角外）五边形路径；chamfer 为 0 时退化为圆角矩形。
    function trace(c, w, h, r, cs) {
        r = clamp(r, 0, Math.min(w, h) / 2)
        cs = chamfer ? clamp(cs, 0, Math.min(w, h)) : 0
        c.beginPath()
        c.moveTo(r, 0)
        c.lineTo(w - cs, 0)
        if (cs > 0) c.lineTo(w, cs)
        else c.quadraticCurveTo(w, 0, w, r)
        c.lineTo(w, h - r)
        c.quadraticCurveTo(w, h, w - r, h)
        c.lineTo(r, h)
        c.quadraticCurveTo(0, h, 0, h - r)
        c.lineTo(0, r)
        c.quadraticCurveTo(0, 0, r, 0)
        c.closePath()
    }

    onPaint: {
        const c = getContext("2d")
        c.reset()
        const w = width, h = height
        if (w <= 0 || h <= 0) return
        const r = clamp(radius, 0, Math.min(w, h) / 2)
        const cs = chamfer ? clamp(chamferSize, 0, Math.min(w, h)) : 0

        // 五边形主体填充
        trace(c, w, h, r, cs)
        c.fillStyle = fillColor
        c.fill()

        // 右上切角内侧折面微填充（严格位于五边形内部）
        if (cs > 0) {
            c.beginPath()
            c.moveTo(w - cs, 0)
            c.lineTo(w, cs)
            c.lineTo(w - cs, cs)
            c.closePath()
            c.fillStyle = Qt.alpha(accentColor, 0.13)
            c.fill()
        }

        // 全周描边
        trace(c, w, h, r, cs)
        c.strokeStyle = strokeColor
        c.lineWidth = strokeWidth
        c.stroke()

        // 切角斜边强调描边
        if (cs > 0) {
            c.beginPath()
            c.moveTo(w - cs, 0)
            c.lineTo(w, cs)
            c.strokeStyle = accentColor
            c.lineWidth = 2.3
            c.stroke()
        }

        // 全周高亮描边（accentOpacity 超过阈值时叠加）
        if (accentOpacity > 0.01) {
            trace(c, w, h, r, cs)
            c.strokeStyle = accentColor
            c.lineWidth = 2.0
            c.globalAlpha = clamp(accentOpacity, 0, 1)
            c.stroke()
            c.globalAlpha = 1
        }
    }
}
