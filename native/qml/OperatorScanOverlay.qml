import QtQuick
import QtQuick.Controls
import "OperatorMeta.js" as OpMeta

// 嵌念 · Tessera 全窗口光学波前算子交接动画（60fps 连续数学时间线 + Canvas 矢量光棱）。
// 保留公共 API：active / prevTier / targetTier / waveHalfSpan / prevTone / nextTone / trigger(nextTier, oldTier)
// 100% 鼠标/键盘穿透（enabled: false），空闲时 Timer 严格停止。
Item {
    id: scanRoot
    parent: Overlay.overlay
    anchors.fill: parent
    z: 995
    enabled: false
    visible: active && !testing
    clip: true

    property bool active: false
    property int prevTier: 0
    property int targetTier: 0
    property real t: 0.0
    property real centerOpacity: 0.0
    property real emblemMorph: 1.0
    property real waveHalfSpan: 0.0

    readonly property real durationMs: 960.0
    readonly property color prevTone: OpMeta.accent(prevTier, win.dark)
    readonly property color nextTone: OpMeta.accent(targetTier, win.dark)
    readonly property var nextMeta: OpMeta.info(targetTier)
    readonly property real emblemSize: 96
    readonly property bool isDeactivating: targetTier === 0

    function clamp01(x) { return Math.max(0, Math.min(1, x)) }
    function lerp(a, b, x) { return a + (b - a) * x }
    function smoothstep(e0, e1, x) {
        var u = clamp01((x - e0) / (e1 - e0))
        return u * u * (3 - 2 * u)
    }
    function easeOutCubic(x) { return 1 - Math.pow(1 - clamp01(x), 3) }
    function easeOutQuart(x) { return 1 - Math.pow(1 - clamp01(x), 4) }
    function easeInQuad(x) { var c = clamp01(x); return c * c }

    function mixHex(c1, c2, ratio) {
        var a = clamp01(ratio)
        return Qt.rgba(
            lerp(c1.r, c2.r, a),
            lerp(c1.g, c2.g, a),
            lerp(c1.b, c2.b, a),
            1.0
        )
    }

    function trigger(nextTier, oldTier) {
        if (testing || !win.ready) return
        prevTier = Math.max(0, Math.min(4, Number(oldTier) || 0))
        targetTier = Math.max(0, Math.min(4, Number(nextTier) || 0))
        frameTimer.stop()
        reducedAnim.stop()
        t = 0.0
        emblemMorph = 0.12
        centerOpacity = 0.0
        waveHalfSpan = isDeactivating ? (width * 0.5 + 48) : 0.0
        active = true
        if (win.reduced) {
            emblemMorph = 1.0
            reducedAnim.restart()
        } else {
            frameTimer.t0 = 0
            frameTimer.start()
            waveCanvas.requestPaint()
        }
    }

    Timer {
        id: frameTimer
        interval: 16
        repeat: true
        property real t0: 0
        onTriggered: {
            if (t0 === 0) t0 = Date.now()
            var u = Math.min(1.0, (Date.now() - t0) / scanRoot.durationMs)
            scanRoot.t = u

            // 同步给 Main.qml 的接缝染色波前
            var maxHalf = scanRoot.width * 0.5 + 48
            if (scanRoot.isDeactivating) {
                scanRoot.waveHalfSpan = maxHalf * (1.0 - scanRoot.easeOutCubic(u / 0.72))
            } else {
                scanRoot.waveHalfSpan = maxHalf * scanRoot.easeOutCubic(u / 0.76)
            }

            // 中心徽记构建进度与淡入淡出
            var mRaw = scanRoot.clamp01((u - 0.02) / 0.44)
            scanRoot.emblemMorph = 0.12 + 0.88 * scanRoot.easeOutQuart(mRaw)
            if (u < 0.16) scanRoot.centerOpacity = scanRoot.easeOutCubic(u / 0.16)
            else if (u < 0.70) scanRoot.centerOpacity = 1.0
            else scanRoot.centerOpacity = 1.0 - scanRoot.easeInQuad((u - 0.70) / 0.30)

            waveCanvas.requestPaint()

            if (u >= 1.0) {
                stop()
                scanRoot.waveHalfSpan = 0
                scanRoot.active = false
            }
        }
    }

    Canvas {
        id: waveCanvas
        anchors.fill: parent
        visible: !win.reduced && scanRoot.active
        antialiasing: true

        function strokeDiamond(ctx, cx, cy, r) {
            ctx.beginPath()
            ctx.moveTo(cx, cy - r)
            ctx.lineTo(cx + r, cy)
            ctx.lineTo(cx, cy + r)
            ctx.lineTo(cx - r, cy)
            ctx.closePath()
            ctx.stroke()
        }

        function strokeChamferDiamond(ctx, cx, cy, r, cutRatio) {
            var k = r * cutRatio
            ctx.beginPath()
            ctx.moveTo(cx - k, cy - r + k)
            ctx.lineTo(cx + k, cy - r + k)
            ctx.lineTo(cx + r - k, cy - k)
            ctx.lineTo(cx + r - k, cy + k)
            ctx.lineTo(cx + k, cy + r - k)
            ctx.lineTo(cx - k, cy + r - k)
            ctx.lineTo(cx - r + k, cy + k)
            ctx.lineTo(cx - r + k, cy - k)
            ctx.closePath()
            ctx.stroke()
        }

        function drawGlowWave(ctx, cx, cy, r, tone, specTone, alphaMul, isDiamond) {
            if (r < 4 || alphaMul <= 0.005) return
            var layers = [
                { lw: 26, a: 0.055, col: tone },
                { lw: 11, a: 0.13, col: tone },
                { lw: 3.5, a: 0.38, col: tone },
                { lw: 1.5, a: 0.90, col: specTone }
            ]
            for (var i = 0; i < layers.length; i++) {
                ctx.strokeStyle = layers[i].col.toString()
                ctx.lineWidth = layers[i].lw
                ctx.globalAlpha = layers[i].a * alphaMul
                if (isDiamond) strokeChamferDiamond(ctx, cx, cy, r, 0.085)
                else ctx.strokeRect(cx - r, cy - r, r * 2, r * 2)
            }
        }

        onPaint: {
            var ctx = getContext("2d")
            var W = width, H = height
            if (W <= 0 || H <= 0) return
            ctx.reset()

            var u = scanRoot.t
            var cx = W * 0.5
            var cy = H * 0.5
            var maxR = Math.hypot(cx, cy) + 80
            var maxDiamondR = (cx + cy) + 80
            var dark = win.dark
            var tone = scanRoot.nextTone
            var specTone = scanRoot.mixHex(tone, Qt.rgba(1, 1, 1, 1), dark ? 0.62 : 0.42)
            var toneStr = tone.toString()

            // 全局进入与柔和退场包络
            var env = scanRoot.smoothstep(0.0, 0.08, u) * (1.0 - scanRoot.smoothstep(0.62, 1.0, u))

            // 1. 柔和径向聚焦暗角/光晕（无硬边圆盘）
            var vignR = Math.max(W, H) * 0.52
            var grad = ctx.createRadialGradient(cx, cy, 12, cx, cy, vignR)
            if (dark) {
                grad.addColorStop(0.0, "rgba(8, 10, 14, " + (0.64 * scanRoot.centerOpacity).toFixed(3) + ")")
                grad.addColorStop(0.32, "rgba(10, 14, 22, " + (0.30 * scanRoot.centerOpacity).toFixed(3) + ")")
                grad.addColorStop(1.0, "rgba(0, 0, 0, 0)")
            } else {
                grad.addColorStop(0.0, "rgba(250, 250, 248, " + (0.76 * scanRoot.centerOpacity).toFixed(3) + ")")
                grad.addColorStop(0.32, "rgba(245, 245, 241, " + (0.36 * scanRoot.centerOpacity).toFixed(3) + ")")
                grad.addColorStop(1.0, "rgba(245, 245, 241, 0)")
            }
            ctx.globalAlpha = 1.0
            ctx.fillStyle = grad
            ctx.fillRect(0, 0, W, H)

            // 2. 波前尾迹显现的微建筑网格（Blueprint Micro-Grid）
            var pMain = scanRoot.easeOutCubic(u / 0.78)
            var waveD = scanRoot.isDeactivating
                ? lerp(maxDiamondR * 0.92, 0, pMain)
                : maxDiamondR * pMain
            var bandW = Math.min(240, maxDiamondR * 0.22)
            var gridStep = 44
            var gridBaseAlpha = (dark ? 0.36 : 0.24) * env
            if (gridBaseAlpha > 0.01 && waveD > 8) {
                var minGx = Math.max(0, Math.floor((cx - waveD - bandW) / gridStep) * gridStep)
                var maxGx = Math.min(W, Math.ceil((cx + waveD + bandW) / gridStep) * gridStep)
                var minGy = Math.max(0, Math.floor((cy - waveD - bandW) / gridStep) * gridStep)
                var maxGy = Math.min(H, Math.ceil((cy + waveD + bandW) / gridStep) * gridStep)
                ctx.strokeStyle = toneStr
                ctx.lineWidth = 1.0
                for (var gy = minGy; gy <= maxGy; gy += gridStep) {
                    for (var gx = minGx; gx <= maxGx; gx += gridStep) {
                        var md = Math.abs(gx - cx) + Math.abs(gy - cy)
                        var delta = scanRoot.isDeactivating ? (md - waveD) : (waveD - md)
                        if (delta < -14 || delta > bandW) continue
                        var g = Math.exp(-Math.pow((delta - bandW * 0.28) / (bandW * 0.42), 2))
                        var ga = g * gridBaseAlpha
                        if (ga < 0.018) continue
                        ctx.globalAlpha = ga
                        var arm = 3.2 + g * 1.8
                        ctx.beginPath()
                        ctx.moveTo(gx - arm, gy); ctx.lineTo(gx + arm, gy)
                        ctx.moveTo(gx, gy - arm); ctx.lineTo(gx, gy + arm)
                        ctx.stroke()
                    }
                }
            }

            // 3. 主几何光学波前 + 谐波回响
            ctx.lineJoin = "miter"
            ctx.lineCap = "round"
            var waveAlpha = env * (dark ? 1.0 : 0.82) * (1.0 - pMain * 0.28)
            drawGlowWave(ctx, cx, cy, waveD, tone, specTone, waveAlpha, true)

            if (!scanRoot.isDeactivating) {
                // 正交外框微光波（呼应开机动画）
                var pSq = scanRoot.easeOutCubic((u - 0.04) / 0.78)
                if (pSq > 0.01) {
                    var sqHalf = Math.max(W, H) * 0.68 * pSq
                    drawGlowWave(ctx, cx, cy, sqHalf, tone, specTone, env * 0.40 * (1.0 - pSq * 0.45), false)
                }
                // 延迟谐波回响
                var pEcho = scanRoot.easeOutCubic((u - 0.11) / 0.80)
                if (pEcho > 0.01) {
                    var echoD = maxDiamondR * 0.88 * pEcho
                    ctx.strokeStyle = toneStr
                    ctx.lineWidth = 1.25
                    ctx.globalAlpha = env * 0.42 * (1.0 - pEcho)
                    strokeChamferDiamond(ctx, cx, cy, echoD, 0.085)
                }
                // LV.4 Nyx 双重谐波冲击波
                if (scanRoot.targetTier >= 4) {
                    var pEcho2 = scanRoot.easeOutCubic((u - 0.22) / 0.74)
                    if (pEcho2 > 0.01) {
                        var echoD2 = maxDiamondR * 0.72 * pEcho2
                        ctx.strokeStyle = specTone.toString()
                        ctx.lineWidth = 1.1
                        ctx.globalAlpha = env * 0.34 * (1.0 - pEcho2)
                        strokeDiamond(ctx, cx, cy, echoD2)
                    }
                }
            }

            // 4. 分阶专属几何射线花纹
            if (!scanRoot.isDeactivating && scanRoot.targetTier >= 3) {
                var raySpan = maxR * 0.86 * scanRoot.easeOutQuart(u / 0.68)
                var rayFade = env * (1.0 - scanRoot.smoothstep(0.45, 0.92, u))
                ctx.strokeStyle = toneStr
                ctx.lineWidth = 1.0
                if (scanRoot.targetTier === 3) {
                    // Athena: 三向星图射线
                    ctx.globalAlpha = (dark ? 0.34 : 0.22) * rayFade
                    for (var ri = 0; ri < 3; ri++) {
                        var ang = -Math.PI / 2 + ri * (Math.PI * 2 / 3)
                        ctx.beginPath()
                        ctx.moveTo(cx + Math.cos(ang) * 76, cy + Math.sin(ang) * 76)
                        ctx.lineTo(cx + Math.cos(ang) * raySpan, cy + Math.sin(ang) * raySpan)
                        ctx.stroke()
                    }
                } else {
                    // Nyx: 八轴建筑地平线
                    ctx.globalAlpha = (dark ? 0.30 : 0.20) * rayFade
                    for (var nj = 0; nj < 8; nj++) {
                        var nang = nj * (Math.PI / 4)
                        var rIn = nj % 2 === 0 ? 78 : 96
                        ctx.beginPath()
                        ctx.moveTo(cx + Math.cos(nang) * rIn, cy + Math.sin(nang) * rIn)
                        ctx.lineTo(cx + Math.cos(nang) * raySpan, cy + Math.sin(nang) * raySpan)
                        ctx.stroke()
                    }
                }
            }

            // 5. 中心精密校准光圈（围绕算子徽记锁合）
            var lockE = scanRoot.easeOutQuart(u / 0.42)
            var apR = lerp(92, 68, lockE)
            var apY = cy - 18
            ctx.save()
            ctx.translate(cx, apY)
            // Metis 及以上反向旋入双菱准星
            if (scanRoot.targetTier >= 2) {
                ctx.save()
                ctx.rotate((1.0 - lockE) * Math.PI * 0.25)
                ctx.strokeStyle = toneStr
                ctx.lineWidth = 1.0
                ctx.globalAlpha = 0.34 * scanRoot.centerOpacity
                strokeDiamond(ctx, 0, 0, apR * 1.12)
                ctx.restore()
            }
            ctx.rotate(-(1.0 - lockE) * Math.PI * 0.14)
            ctx.strokeStyle = toneStr
            ctx.lineWidth = 1.35
            ctx.globalAlpha = 0.65 * scanRoot.centerOpacity
            strokeDiamond(ctx, 0, 0, apR)

            // 4 枚精密 L 型角标
            var bOff = apR * 0.90
            var bLen = 10
            ctx.strokeStyle = specTone.toString()
            ctx.lineWidth = 1.6
            ctx.globalAlpha = 0.80 * scanRoot.centerOpacity
            var dirs = [[-1, -1], [1, -1], [1, 1], [-1, 1]]
            for (var d = 0; d < 4; d++) {
                var sx = dirs[d][0], sy = dirs[d][1]
                ctx.beginPath()
                ctx.moveTo(sx * (bOff - bLen), sy * bOff)
                ctx.lineTo(sx * bOff, sy * bOff)
                ctx.lineTo(sx * bOff, sy * (bOff - bLen))
                ctx.stroke()
            }
            ctx.restore()

            // 6. 建筑接缝高光脉冲（顶边、底边、顶栏分割线、原文/画布分栏线）
            var seamSpan = scanRoot.waveHalfSpan
            if (seamSpan > 4 && env > 0.02) {
                var x0 = Math.max(0, cx - seamSpan)
                var x1 = Math.min(W, cx + seamSpan)
                var sw = Math.max(0, x1 - x0)
                ctx.strokeStyle = specTone.toString()
                ctx.lineWidth = 1.8
                ctx.globalAlpha = 0.78 * env
                ctx.beginPath()
                ctx.moveTo(x0, 1); ctx.lineTo(x1, 1)
                ctx.moveTo(x0, H - 1); ctx.lineTo(x1, H - 1)
                ctx.moveTo(x0, win.bar); ctx.lineTo(x1, win.bar)
                ctx.stroke()

                // 左边缘高亮（若文库固定常驻）
                if (win.rail > 0 && seamSpan >= Math.abs(win.rail - cx)) {
                    ctx.beginPath()
                    ctx.moveTo(win.rail, 0); ctx.lineTo(win.rail, H)
                    ctx.stroke()
                }
                // 阅读/画布分割线脉冲
                if (!win.solo && !win.narrow && typeof main !== "undefined" && typeof reader !== "undefined") {
                    var splitX = main.x + reader.width
                    if (splitX > 0 && seamSpan >= Math.abs(splitX - cx)) {
                        var sPulse = Math.max(0, Math.min(1, (seamSpan - Math.abs(splitX - cx)) / 64))
                        ctx.globalAlpha = 0.85 * env * sPulse
                        ctx.beginPath()
                        ctx.moveTo(splitX, 0); ctx.lineTo(splitX, H)
                        ctx.stroke()
                    }
                }
            }

            ctx.globalAlpha = 1.0
        }
    }

    // 中心算子徽记与字标舞台
    Item {
        id: centerStage
        anchors.centerIn: parent
        width: 280
        height: 204
        opacity: scanRoot.centerOpacity

        Item {
            width: scanRoot.emblemSize
            height: scanRoot.emblemSize
            anchors.horizontalCenter: parent.horizontalCenter
            y: 34

            // 退场旧算子
            OperatorEmblem {
                anchors.fill: parent
                size: scanRoot.emblemSize
                tier: scanRoot.prevTier
                strokeColor: scanRoot.prevTone
                morphProgress: 1.0
                opacity: Math.max(0, 1.0 - scanRoot.emblemMorph * 1.65)
                scale: 1.0 + (scanRoot.emblemMorph - 0.12) * 0.16
            }
            // 进场新算子（含微弹回缩）
            OperatorEmblem {
                anchors.fill: parent
                size: scanRoot.emblemSize
                tier: scanRoot.targetTier
                strokeColor: scanRoot.nextTone
                morphProgress: scanRoot.emblemMorph
                glowPhase: scanRoot.t
                opacity: Math.min(1.0, scanRoot.emblemMorph * 1.25)
                scale: 0.84 + 0.16 * scanRoot.emblemMorph + Math.sin(Math.min(1.0, scanRoot.emblemMorph) * Math.PI) * 0.045
            }
        }

        Column {
            anchors.horizontalCenter: parent.horizontalCenter
            y: 144
            spacing: 5

            Text {
                anchors.horizontalCenter: parent.horizontalCenter
                text: scanRoot.nextMeta.name.toUpperCase()
                font.pixelSize: 21
                font.bold: true
                font.letterSpacing: 2.2 + 2.4 * scanRoot.easeOutCubic(scanRoot.t / 0.65)
                color: win.ink
                textFormat: Text.PlainText
            }
            Row {
                anchors.horizontalCenter: parent.horizontalCenter
                spacing: 6
                Rectangle {
                    width: 4.5; height: 4.5; rotation: 45
                    color: scanRoot.nextTone
                    anchors.verticalCenter: parent.verticalCenter
                }
                Text {
                    text: scanRoot.nextMeta.levelTag + " · " + scanRoot.nextMeta.zhRole
                    font.pixelSize: 11
                    font.weight: Font.DemiBold
                    font.letterSpacing: 1.4
                    color: scanRoot.nextTone
                    textFormat: Text.PlainText
                }
                Rectangle {
                    width: 4.5; height: 4.5; rotation: 45
                    color: scanRoot.nextTone
                    anchors.verticalCenter: parent.verticalCenter
                }
            }
        }
    }

    SequentialAnimation {
        id: reducedAnim
        onFinished: scanRoot.active = false
        NumberAnimation { target: scanRoot; property: "centerOpacity"; from: 0; to: 1; duration: 75 }
        PauseAnimation { duration: 130 }
        NumberAnimation { target: scanRoot; property: "centerOpacity"; from: 1; to: 0; duration: 115 }
    }
}
