import QtQuick

// 「嵌念 · Tessera」全窗口几何冲击波开机动画（v8 终版）。
// 纯 60fps 连续数学时间线（16ms Timer + Date.now + Canvas），零粒子、零卡顿、零瞬移。
Item {
    id: splash
    objectName: "splashOverlay"
    property bool done: false
    property real t: 0
    readonly property bool active: !testing && !win.reduced && !done
    visible: active
    enabled: active

    function clamp01(x){ return Math.max(0, Math.min(1, x)) }
    function lerp(a, b, x){ return a + (b - a) * x }
    function smoothstep(e0, e1, x){ const u = clamp01((x - e0) / (e1 - e0)); return u * u * (3 - 2 * u) }
    function easeOut(x, p){ return 1 - Math.pow(1 - clamp01(x), p) }
    function easeInOutSine(x){ return -(Math.cos(Math.PI * clamp01(x)) - 1) / 2 }

    function replay() {
        fadeAnim.stop()
        hold.stop()
        done = false
        opacity = 1
        t = 0
        tick.t0 = 0
        tick.start()
    }

    Component.onCompleted: if (active) tick.start()

    Timer {
        id: tick; interval: 16; repeat: true
        property real t0: 0
        onTriggered: {
            if (t0 === 0) t0 = Date.now()
            splash.t = Math.min(1, (Date.now() - t0) / 1580)
            canvas.requestPaint()
            if (splash.t >= 1) { stop(); hold.restart() }
        }
    }
    Timer { id: hold; interval: 220; onTriggered: fadeAnim.start() }
    NumberAnimation {
        id: fadeAnim; target: splash; property: "opacity"; to: 0; duration: 260
        easing.type: Easing.OutQuad
        onStopped: splash.done = true
    }

    Rectangle { anchors.fill: parent; color: win.dark ? "#0e1013" : "#f5f4ef" }

    Canvas {
        id: canvas
        anchors.fill: parent
        onPaint: {
            const ctx = getContext("2d")
            const W = width, H = height
            if (W <= 0 || H <= 0) return
            const cx = W / 2, cy = H / 2 - 14
            ctx.reset()
            ctx.clearRect(0, 0, W, H)

            const u = splash.t
            const s = 2.0
            const ink = win.dark ? "#eceeeb" : "#1d221f"
            const blue = win.dark ? "#74a8f7" : "#2b5ca8"

            const whites = [
                { pts: [[11,11],[53,11],[41,23],[11,23]], alpha: 0.95, sx: -92, sy: -80, rx: -11, ry: -5, rrz: -0.073, t0: 0.30, t1: 0.50 },
                { pts: [[11,27.5],[40,27.5],[28.5,39],[11,39]], alpha: 0.80, sx: -110, sy: 10, rx: 9, ry: 3, rrz: 0.063, t0: 0.40, t1: 0.60 },
                { pts: [[11,43.5],[24.5,43.5],[11,55]], alpha: 0.90, sx: -82, sy: 92, rx: -9, ry: 7, rrz: -0.080, t0: 0.50, t1: 0.70 }
            ]
            const bluePts = [[38,39.5],[53,24.5],[53,53],[24.5,53]]

            // 1. Impact recoil & elastic rebound (0.68 -> 0.90)
            let wsc = splash.lerp(1.12, 1.0, splash.easeOut(u / 0.42, 5))
            if (u > 0.68) {
                const r = splash.clamp01((u - 0.68) / 0.22)
                if (r < 0.30) {
                    wsc = splash.lerp(1.0, 0.895, splash.easeInOutSine(r / 0.30))
                } else {
                    const b = (r - 0.30) / 0.70
                    const spring = 1 - Math.exp(-6.2 * b) * Math.cos(Math.PI * 1.45 * b)
                    wsc = splash.lerp(0.895, 1.0, spring)
                }
            }

            // 2. Draw 3 combed white shards + 1 strictly 45° blue triangle
            ctx.save()
            ctx.translate(cx, cy)
            ctx.scale(wsc, wsc)

            for (let i = 0; i < whites.length; i++) {
                const w = whites[i]
                const ent = splash.easeOut((u - i * 0.025) / 0.34, 3)
                const combRaw = splash.clamp01((u - w.t0) / (w.t1 - w.t0))
                const comb = splash.easeInOutSine(combRaw)
                const wave = Math.sin(Math.PI * combRaw)
                const ox = splash.lerp(w.sx, splash.lerp(w.rx, 0, comb) - wave * 2.6, ent)
                const oy = splash.lerp(w.sy, splash.lerp(w.ry, 0, comb) - wave * 3.4, ent)
                const rot = splash.lerp(w.rrz * 2.4, splash.lerp(w.rrz, 0, comb), ent)
                const a = w.alpha * splash.smoothstep(i * 0.025, i * 0.025 + 0.14, u)
                if (a <= 0.005) continue

                ctx.save()
                ctx.translate(ox, oy)
                ctx.rotate(rot)
                ctx.beginPath()
                for (let j = 0; j < w.pts.length; j++) {
                    const px = (w.pts[j][0] - 32) * s
                    const py = (w.pts[j][1] - 32) * s
                    if (j === 0) ctx.moveTo(px, py)
                    else ctx.lineTo(px, py)
                }
                ctx.closePath()
                ctx.globalAlpha = a
                ctx.fillStyle = ink
                ctx.fill()
                ctx.restore()
            }

            const buRaw = splash.clamp01((u - 0.18) / 0.53)
            const bu = 1 - Math.pow(1 - buRaw, 3.1)
            const diagSpan = Math.min(260, Math.max(W, H) * 0.32)
            const bx = splash.lerp(diagSpan, 0, bu)
            const by = splash.lerp(-diagSpan, 0, bu)
            const ba = splash.smoothstep(0.18, 0.26, u)
            if (ba > 0.005) {
                ctx.save()
                ctx.translate(bx, by)
                ctx.beginPath()
                for (let j = 0; j < bluePts.length; j++) {
                    const px = (bluePts[j][0] - 32) * s
                    const py = (bluePts[j][1] - 32) * s
                    if (j === 0) ctx.moveTo(px, py)
                    else ctx.lineTo(px, py)
                }
                ctx.closePath()
                ctx.globalAlpha = ba
                ctx.fillStyle = blue
                ctx.fill()
                ctx.restore()
            }
            ctx.restore()

            // 3. Full-Window Geometric Square Shockwave (primary + subtle echo)
            const maxSpan = Math.max(W, H) * 1.48
            const shockwaves = [
                { t0: 0.735, dur: 0.265, minS: 12, maxS: maxSpan, w0: 2.6, w1: 0.6, opMul: 0.92 },
                { t0: 0.775, dur: 0.225, minS: 16, maxS: maxSpan * 0.82, w0: 1.4, w1: 0.4, opMul: 0.45 }
            ]
            for (let k = 0; k < shockwaves.length; k++) {
                const wv = shockwaves[k]
                const p = (u - wv.t0) / wv.dur
                if (p <= 0 || p >= 1) continue
                const e = 1 - Math.pow(1 - p, 3.6)
                const size = splash.lerp(wv.minS, wv.maxS, e)
                const half = size / 2
                const lw = splash.lerp(wv.w0, wv.w1, e)
                const op = splash.smoothstep(0, 0.08, p) * Math.pow(1 - p, 1.45) * wv.opMul
                ctx.globalAlpha = op
                ctx.strokeStyle = blue
                ctx.lineWidth = lw
                ctx.strokeRect(cx - half, cy - half, size, size)
            }
            ctx.globalAlpha = 1
        }
    }

    Row {
        anchors.horizontalCenter: parent.horizontalCenter
        anchors.top: parent.verticalCenter; anchors.topMargin: 76
        spacing: 9
        opacity: splash.easeOut((splash.t - 0.77) / 0.22, 3)
        Text { text: "嵌念"; font.pixelSize: 26; font.bold: true; color: win.dark ? "#eceeeb" : "#1d221f" }
        Text { text: "Tessera"; font.family: "Cambria"; font.italic: true; font.pixelSize: 26; color: win.dark ? "#74a8f7" : "#2b5ca8" }
    }

    MouseArea { anchors.fill: parent }
}
