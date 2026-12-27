import QtQuick
import QtQuick.Controls
import "OperatorMeta.js" as OpMeta

// 嵌念 · Tessera 光学棱镜局部扫描叠加层（60fps Canvas）。
// 兼容原有公共 API：active / tone / orientation ("vertical"|"horizontal") / badgeText / pulse()
// 特性：四角 45° 建筑准星框 + 多层光棱拖尾 + 尾迹内局部 Blueprint 微网格 + 算子徽记状态胶囊。
// 100% 鼠标/键盘穿透（enabled: false），空闲时 Timer 严格停止。
Item {
    id: sweep
    enabled: false
    clip: true
    visible: !testing && (active || pulseRunning)

    property bool active: false
    property color tone: OpMeta.accent(ai.injectionTier, win.dark)
    property string orientation: "vertical" // "vertical" | "horizontal"
    property string badgeText: ""
    property real progress: 0.0
    property real intensity: 0.0
    property bool pulseRunning: false

    readonly property bool isVert: orientation !== "horizontal"
    readonly property string cleanBadge: String(badgeText || "").replace(/^[✦✧◆◇]\s*/, "")

    function clamp01(v) { return Math.max(0, Math.min(1, v)) }
    function mixWhite(c, ratio) {
        var a = clamp01(ratio)
        return Qt.rgba(c.r + (1 - c.r) * a, c.g + (1 - c.g) * a, c.b + (1 - c.b) * a, 1.0)
    }

    function pulse() {
        if (testing) return
        if (win.reduced) {
            pulseRunning = true
            reducedPulse.restart()
            return
        }
        pulseRunning = true
        pulseTimer.t0 = 0
        pulseTimer.start()
        loopTimer.stop()
        prismCanvas.requestPaint()
    }

    onActiveChanged: {
        if (active && !win.reduced) {
            intensity = 1.0
            loopTimer.t0 = 0
            loopTimer.start()
            prismCanvas.requestPaint()
        } else {
            loopTimer.stop()
            if (!pulseRunning) { progress = 0; intensity = 0 }
        }
    }

    Timer {
        id: loopTimer
        interval: 16
        repeat: true
        property real t0: 0
        onTriggered: {
            if (!sweep.active || win.reduced) { stop(); return }
            if (t0 === 0) t0 = Date.now()
            var cycle = ((Date.now() - t0) % 1450) / 1450.0
            // 丝滑 Sine 缓动推进
            sweep.progress = 0.5 - 0.5 * Math.cos(Math.PI * cycle)
            sweep.intensity = 1.0
            prismCanvas.requestPaint()
        }
    }

    Timer {
        id: pulseTimer
        interval: 16
        repeat: true
        property real t0: 0
        onTriggered: {
            if (t0 === 0) t0 = Date.now()
            var u = Math.min(1.0, (Date.now() - t0) / 680.0)
            sweep.progress = 1.0 - Math.pow(1.0 - u, 3)
            if (u < 0.16) sweep.intensity = u / 0.16
            else if (u < 0.58) sweep.intensity = 1.0
            else sweep.intensity = Math.max(0, 1.0 - (u - 0.58) / 0.42)
            prismCanvas.requestPaint()
            if (u >= 1.0) {
                stop()
                sweep.pulseRunning = false
                if (sweep.active && !win.reduced) {
                    sweep.intensity = 1.0
                    loopTimer.t0 = 0
                    loopTimer.start()
                } else {
                    sweep.progress = 0
                    sweep.intensity = 0
                }
            }
        }
    }

    Canvas {
        id: prismCanvas
        anchors.fill: parent
        visible: !win.reduced
        antialiasing: true

        onPaint: {
            var ctx = getContext("2d")
            var W = width, H = height
            if (W <= 0 || H <= 0) return
            ctx.reset()

            var dark = win.dark
            var a = sweep.intensity
            if (a <= 0.01) return

            var tone = sweep.tone
            var spec = sweep.mixWhite(tone, dark ? 0.65 : 0.45)
            var toneStr = tone.toString()
            var isV = sweep.isVert
            var bandLen = Math.min(isV ? H * 0.42 : W * 0.42, isV ? 82 : 96)
            var head = (isV ? (H + bandLen) : (W + bandLen)) * sweep.progress - bandLen * 0.15

            // 1. 极淡环境色幕
            ctx.globalAlpha = (dark ? 0.042 : 0.028) * a
            ctx.fillStyle = toneStr
            ctx.fillRect(0, 0, W, H)

            // 2. 光棱拖尾渐变带
            var grad = isV
                ? ctx.createLinearGradient(0, head - bandLen, 0, head + 4)
                : ctx.createLinearGradient(head - bandLen, 0, head + 4, 0)
            grad.addColorStop(0.0, "rgba(0,0,0,0)")
            grad.addColorStop(0.55, Qt.alpha(tone, (dark ? 0.09 : 0.06) * a).toString())
            grad.addColorStop(0.92, Qt.alpha(tone, (dark ? 0.24 : 0.15) * a).toString())
            grad.addColorStop(1.0, Qt.alpha(spec, (dark ? 0.34 : 0.22) * a).toString())
            ctx.globalAlpha = 1.0
            ctx.fillStyle = grad
            if (isV) ctx.fillRect(0, Math.max(0, head - bandLen), W, Math.min(H, head + 4) - Math.max(0, head - bandLen))
            else ctx.fillRect(Math.max(0, head - bandLen), 0, Math.min(W, head + 4) - Math.max(0, head - bandLen), H)

            // 3. 尾迹内局部 Blueprint 微网格（限制最大点数避免大画布开销）
            var step = Math.max(26, Math.round(Math.max(W, H) / 28))
            var gridAlpha = (dark ? 0.38 : 0.24) * a
            ctx.strokeStyle = toneStr
            ctx.lineWidth = 0.9
            if (isV) {
                var yStart = Math.max(step, Math.floor((head - bandLen) / step) * step)
                var yEnd = Math.min(H - 2, head)
                for (var gy = yStart; gy <= yEnd; gy += step) {
                    var distV = head - gy
                    var gv = Math.exp(-Math.pow((distV - bandLen * 0.24) / (bandLen * 0.44), 2))
                    if (gv < 0.08) continue
                    ctx.globalAlpha = gridAlpha * gv
                    for (var gx = step * 0.5; gx < W - 4; gx += step) {
                        ctx.beginPath()
                        ctx.moveTo(gx - 2.6, gy); ctx.lineTo(gx + 2.6, gy)
                        ctx.moveTo(gx, gy - 2.6); ctx.lineTo(gx, gy + 2.6)
                        ctx.stroke()
                    }
                }
            } else {
                var xStart = Math.max(step, Math.floor((head - bandLen) / step) * step)
                var xEnd = Math.min(W - 2, head)
                for (var gx2 = xStart; gx2 <= xEnd; gx2 += step) {
                    var distH = head - gx2
                    var gh = Math.exp(-Math.pow((distH - bandLen * 0.24) / (bandLen * 0.44), 2))
                    if (gh < 0.08) continue
                    ctx.globalAlpha = gridAlpha * gh
                    for (var gy2 = step * 0.5; gy2 < H - 4; gy2 += step) {
                        ctx.beginPath()
                        ctx.moveTo(gx2 - 2.6, gy2); ctx.lineTo(gx2 + 2.6, gy2)
                        ctx.moveTo(gx2, gy2 - 2.6); ctx.lineTo(gx2, gy2 + 2.6)
                        ctx.stroke()
                    }
                }
            }

            // 4. 锐利前缘高光棱线（主辉光 + 细白高光刃）
            ctx.strokeStyle = toneStr
            ctx.lineWidth = 4.0
            ctx.globalAlpha = (dark ? 0.28 : 0.20) * a
            ctx.beginPath()
            if (isV) { ctx.moveTo(0, head); ctx.lineTo(W, head) }
            else { ctx.moveTo(head, 0); ctx.lineTo(head, H) }
            ctx.stroke()

            ctx.strokeStyle = spec.toString()
            ctx.lineWidth = 1.5
            ctx.globalAlpha = 0.92 * a
            ctx.beginPath()
            if (isV) { ctx.moveTo(0, head); ctx.lineTo(W, head) }
            else { ctx.moveTo(head, 0); ctx.lineTo(head, H) }
            ctx.stroke()

            // 5. 四角 45° 建筑准星框 + 细边框
            ctx.strokeStyle = toneStr
            ctx.lineWidth = 1.0
            ctx.globalAlpha = (sweep.active ? 0.22 : 0.30) * a
            ctx.strokeRect(0.5, 0.5, W - 1, H - 1)

            var cLen = Math.min(18, Math.min(W, H) * 0.16)
            var m = 1.0
            ctx.strokeStyle = spec.toString()
            ctx.lineWidth = 1.6
            ctx.globalAlpha = (sweep.active ? 0.72 : 0.88) * a
            var corners = [
                [[m, m + cLen], [m, m], [m + cLen, m]],
                [[W - m - cLen, m], [W - m, m], [W - m, m + cLen]],
                [[W - m, H - m - cLen], [W - m, H - m], [W - m - cLen, H - m]],
                [[m + cLen, H - m], [m, H - m], [m, H - m - cLen]]
            ]
            for (var ci = 0; ci < 4; ci++) {
                var p = corners[ci]
                ctx.beginPath()
                ctx.moveTo(p[0][0], p[0][1])
                ctx.lineTo(p[1][0], p[1][1])
                ctx.lineTo(p[2][0], p[2][1])
                ctx.stroke()
            }

            ctx.globalAlpha = 1.0
        }
    }

    // 减少动态效果模式下的轻柔边框显现
    Rectangle {
        visible: win.reduced
        anchors.fill: parent
        color: Qt.alpha(sweep.tone, 0.04 * sweep.intensity)
        border.width: 1
        border.color: Qt.alpha(sweep.tone, 0.45 * sweep.intensity)
    }

    // 右上角精密状态胶囊（内嵌算子徽记，替代裸 ✦ 字符）
    Rectangle {
        visible: !!sweep.cleanBadge
        anchors.top: parent.top
        anchors.right: parent.right
        anchors.topMargin: 8
        anchors.rightMargin: 12
        height: 24
        radius: 12
        width: badgeRow.implicitWidth + 16
        color: win.dark ? Qt.rgba(0.07, 0.08, 0.11, 0.88) : Qt.rgba(1, 1, 1, 0.92)
        border.width: 1
        border.color: Qt.alpha(sweep.tone, 0.58)
        Row {
            id: badgeRow
            anchors.centerIn: parent
            spacing: 5
            OperatorEmblem {
                size: 13
                tier: ai.injectionTier
                strokeColor: sweep.tone
                anchors.verticalCenter: parent.verticalCenter
            }
            Text {
                text: sweep.cleanBadge
                font.pixelSize: 10
                font.weight: Font.DemiBold
                font.letterSpacing: 0.3
                color: sweep.tone
                anchors.verticalCenter: parent.verticalCenter
                textFormat: Text.PlainText
            }
        }
    }

    SequentialAnimation {
        id: reducedPulse
        onFinished: { sweep.pulseRunning = false; sweep.intensity = 0 }
        NumberAnimation { target: sweep; property: "intensity"; from: 0.0; to: 0.85; duration: 90 }
        PauseAnimation { duration: 180 }
        NumberAnimation { target: sweep; property: "intensity"; from: 0.85; to: 0.0; duration: 180 }
    }
}
