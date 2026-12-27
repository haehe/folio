import QtQuick

// 嵌念 · Tessera 45° 切面几何算子徽记（5 阶：Off / Hebe / Metis / Athena / Nyx）。
// 兼容原有公共 API：tier / strokeColor / size / rotationDeg / morphProgress，
// 新增可选 glowPhase (0..1) 供大尺寸或活跃场景做微弱光棱呼吸。
Canvas {
    id: emblem
    property int tier: 0
    property color strokeColor: "#3b82f6"
    property real size: 18
    property real rotationDeg: 0
    property real morphProgress: 1.0
    property real glowPhase: 0.0

    width: size
    height: size
    antialiasing: true
    renderTarget: Canvas.FramebufferObject
    transformOrigin: Item.Center
    rotation: rotationDeg

    onTierChanged: requestPaint()
    onStrokeColorChanged: requestPaint()
    onMorphProgressChanged: requestPaint()
    onGlowPhaseChanged: requestPaint()
    onWidthChanged: requestPaint()
    onHeightChanged: requestPaint()

    function clamp01(v) { return Math.max(0, Math.min(1, v)) }

    function poly(ctx, pts, close) {
        if (!pts || pts.length === 0) return
        ctx.beginPath()
        ctx.moveTo(pts[0][0], pts[0][1])
        for (var i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1])
        if (close !== false) ctx.closePath()
    }

    function diamondPts(cx, cy, r) {
        return [[cx, cy - r], [cx + r, cy], [cx, cy + r], [cx - r, cy]]
    }

    function chamferOctPts(cx, cy, r, cut) {
        var c = r * cut
        return [
            [cx - c, cy - r], [cx + c, cy - r],
            [cx + r, cy - c], [cx + r, cy + c],
            [cx + c, cy + r], [cx - c, cy + r],
            [cx - r, cy + c], [cx - r, cy - c]
        ]
    }

    onPaint: {
        var ctx = getContext("2d")
        ctx.reset()
        var w = width, h = height
        if (w <= 0 || h <= 0) return

        var cx = w * 0.5
        var cy = h * 0.5
        var s = Math.min(w, h)
        var r = s * 0.41
        var p = clamp01(morphProgress)
        if (p <= 0.01) return

        var col = strokeColor.toString()
        // 统一精细建筑线宽：小尺寸 (>=1.15px) 清晰锐利，大尺寸按比例收敛保持精致
        var lw = s <= 22 ? Math.max(1.15, s * 0.072) : Math.max(1.4, s * 0.036)
        var thinLw = Math.max(0.75, lw * 0.62)
        var pulse = 0.5 + 0.5 * Math.sin(glowPhase * Math.PI * 2)

        ctx.strokeStyle = col
        ctx.fillStyle = col
        ctx.lineCap = "round"
        ctx.lineJoin = "miter"
        ctx.miterLimit = 4

        if (tier === 0) {
            // LV.0 Off — 休眠瓦片：空心 45° 菱形外框 + 虚影内菱 + 顶点微刻
            var r0 = r * (0.86 + 0.14 * p)
            ctx.globalAlpha = 0.92 * p
            ctx.lineWidth = lw
            poly(ctx, diamondPts(cx, cy, r0), true)
            ctx.stroke()

            // 内侧休眠虚影菱框
            ctx.globalAlpha = 0.24 * p
            ctx.lineWidth = thinLw
            poly(ctx, diamondPts(cx, cy, r0 * 0.52), true)
            ctx.stroke()

            // 顶部与底部精密微刻（仅在大尺寸或中等清晰度时显现）
            if (s >= 15) {
                var tk = r0 * 0.17
                ctx.globalAlpha = 0.55 * p
                ctx.lineWidth = thinLw
                ctx.beginPath()
                ctx.moveTo(cx, cy - r0 - tk * 0.7)
                ctx.lineTo(cx, cy - r0 + tk * 0.7)
                ctx.moveTo(cx, cy + r0 - tk * 0.7)
                ctx.lineTo(cx, cy + r0 + tk * 0.7)
                ctx.stroke()
            }
        } else if (tier === 1) {
            // LV.1 Hebe — 启明切面：45° 菱形框 + 右上高亮实心嵌片三角（呼应 brand.svg）+ 左下平衡半透面
            var r1 = r * (0.84 + 0.16 * p)
            var slide = (1.0 - p) * r1 * 0.34

            // 左下平衡半透面
            ctx.globalAlpha = 0.16 * p
            poly(ctx, [[cx - r1, cy], [cx, cy + r1], [cx, cy]], true)
            ctx.fill()

            // 右上高亮实心 45° 嵌片三角（沿 45° 滑入锁位）
            ctx.globalAlpha = (0.94 + 0.06 * pulse) * p
            poly(ctx, [
                [cx + slide * 0.7, cy - r1 - slide * 0.7],
                [cx + r1 + slide * 0.7, cy - slide * 0.7],
                [cx + slide * 0.7, cy - slide * 0.7]
            ], true)
            ctx.fill()

            // 外轮廓菱框
            ctx.globalAlpha = 0.92 * p
            ctx.lineWidth = lw
            poly(ctx, diamondPts(cx, cy, r1), true)
            ctx.stroke()

            // 斜向光轴细线
            ctx.globalAlpha = 0.52 * p
            ctx.lineWidth = thinLw
            ctx.beginPath()
            ctx.moveTo(cx - r1 * 0.72, cy + r1 * 0.72)
            ctx.lineTo(cx + r1 * 0.16, cy - r1 * 0.16)
            ctx.stroke()
        } else if (tier === 2) {
            // LV.2 Metis — 双嵌互锁：两枚沿 45° 互锁的平行斜片 + 中心实心微菱核
            var r2 = r * 0.94
            var gap = (1.0 - p) * r2 * 0.38
            var d = r2 * 0.24

            // 后层斜片（半透填充 + 细描边，从左下方滑入）
            var back = [
                [cx - r2 * 0.78 - gap, cy + r2 * 0.06 + gap * 0.6],
                [cx - d * 0.15 - gap, cy - r2 * 0.72 + gap * 0.6],
                [cx + r2 * 0.28 - gap, cy - r2 * 0.28 + gap * 0.6],
                [cx - r2 * 0.35 - gap, cy + r2 * 0.48 + gap * 0.6]
            ]
            ctx.globalAlpha = 0.26 * p
            poly(ctx, back, true)
            ctx.fill()
            ctx.globalAlpha = 0.76 * p
            ctx.lineWidth = thinLw
            poly(ctx, back, true)
            ctx.stroke()

            // 前层斜片（实描边 + 轻透填面，从右上方滑入）
            var front = [
                [cx + r2 * 0.78 + gap, cy - r2 * 0.06 - gap * 0.6],
                [cx + d * 0.15 + gap, cy + r2 * 0.72 - gap * 0.6],
                [cx - r2 * 0.28 + gap, cy + r2 * 0.28 - gap * 0.6],
                [cx + r2 * 0.35 + gap, cy - r2 * 0.48 - gap * 0.6]
            ]
            ctx.globalAlpha = 0.14 * p
            poly(ctx, front, true)
            ctx.fill()
            ctx.globalAlpha = 0.96 * p
            ctx.lineWidth = lw
            poly(ctx, front, true)
            ctx.stroke()

            // 中心精密微菱核
            var coreR = r2 * (0.20 + 0.05 * pulse) * p
            ctx.globalAlpha = 0.98 * p
            poly(ctx, diamondPts(cx, cy, coreR), true)
            ctx.fill()
        } else if (tier === 3) {
            // LV.3 Athena — 星棱星座：切角八边外晕 + 四芒切面棱镜 + 三颗连线星图节点
            var r3 = r * 1.02
            var rot3 = -(1.0 - p) * (Math.PI * 0.18)

            ctx.save()
            ctx.translate(cx, cy)
            ctx.rotate(rot3)

            // 外层建筑切角八边形光晕
            ctx.globalAlpha = 0.42 * p
            ctx.lineWidth = thinLw
            poly(ctx, chamferOctPts(0, 0, r3 * 0.96, 0.40), true)
            ctx.stroke()

            // 四芒切面棱镜：交错半透面与高亮面构成立体折射
            var outerS = r3 * (0.70 + 0.26 * p)
            var innerS = outerS * 0.30
            var arms = [
                [0, -outerS], [innerS, -innerS],
                [outerS, 0], [innerS, innerS],
                [0, outerS], [-innerS, innerS],
                [-outerS, 0], [-innerS, -innerS]
            ]
            // 右上 & 左下亮切面
            ctx.globalAlpha = (0.90 + 0.10 * pulse) * p
            poly(ctx, [[0, 0], arms[0], arms[1], arms[2]], true)
            ctx.fill()
            ctx.globalAlpha = 0.30 * p
            poly(ctx, [[0, 0], arms[4], arms[5], arms[6]], true)
            ctx.fill()
            // 四芒整体细锋描边
            ctx.globalAlpha = 0.95 * p
            ctx.lineWidth = Math.max(0.95, lw * 0.84)
            poly(ctx, arms, true)
            ctx.stroke()

            // 三颗星图顶点及纤细弦线
            var nodes = [
                [0, -r3 * 0.96],
                [r3 * 0.78, r3 * 0.56],
                [-r3 * 0.78, r3 * 0.56]
            ]
            ctx.globalAlpha = 0.36 * p
            ctx.lineWidth = Math.max(0.65, thinLw * 0.82)
            poly(ctx, nodes, true)
            ctx.stroke()

            var nodeR = s <= 22 ? Math.max(1.1, s * 0.068) : Math.max(1.8, s * 0.036)
            ctx.globalAlpha = 0.98 * p
            for (var n = 0; n < nodes.length; n++) {
                ctx.beginPath()
                ctx.arc(nodes[n][0], nodes[n][1], nodeR * p, 0, Math.PI * 2)
                ctx.fill()
            }

            ctx.restore()
        } else {
            // LV.4 Nyx — 冠冕日蚀：双叠交错八芒建筑星（正方 + 45° 菱形）+ 幽光核心 + 四极细针芒
            var r4 = r * 0.94
            var rotSq = (1.0 - p) * (Math.PI * 0.20)
            var sqR = r4 * 0.62 * (0.78 + 0.22 * p)

            ctx.save()
            ctx.translate(cx, cy)

            // 四极精密针芒（沿十字主轴向外射出）
            var rayIn = r4 * 0.90
            var rayOut = r4 * (1.08 + 0.06 * pulse)
            ctx.globalAlpha = 0.78 * p
            ctx.lineWidth = Math.max(0.85, thinLw * 0.95)
            ctx.beginPath()
            ctx.moveTo(0, -rayIn); ctx.lineTo(0, -rayOut)
            ctx.moveTo(0, rayIn); ctx.lineTo(0, rayOut)
            ctx.moveTo(-rayIn, 0); ctx.lineTo(-rayOut, 0)
            ctx.moveTo(rayIn, 0); ctx.lineTo(rayOut, 0)
            ctx.stroke()

            // 正方建筑外框（顺时针旋入）
            ctx.save()
            ctx.rotate(rotSq)
            ctx.globalAlpha = 0.18 * p
            ctx.fillRect(-sqR, -sqR, sqR * 2, sqR * 2)
            ctx.globalAlpha = 0.88 * p
            ctx.lineWidth = Math.max(0.95, lw * 0.86)
            ctx.strokeRect(-sqR, -sqR, sqR * 2, sqR * 2)
            ctx.restore()

            // 45° 菱形叠合（逆时针旋入，组成 Rub el Hizb 八芒星）
            ctx.save()
            ctx.rotate(-rotSq)
            var dmR = sqR * 1.38
            ctx.globalAlpha = 0.14 * p
            poly(ctx, diamondPts(0, 0, dmR), true)
            ctx.fill()
            ctx.globalAlpha = 0.96 * p
            ctx.lineWidth = Math.max(0.95, lw * 0.86)
            poly(ctx, diamondPts(0, 0, dmR), true)
            ctx.stroke()
            ctx.restore()

            // 中心日蚀切面棱核
            var cR = r4 * (0.34 + 0.04 * pulse) * p
            ctx.globalAlpha = 0.98 * p
            poly(ctx, diamondPts(0, 0, cR), true)
            ctx.fill()

            // 内核高光十字缝（大尺寸下更显精密）
            if (s >= 28) {
                ctx.globalAlpha = 0.50 * p
                ctx.strokeStyle = "#ffffff"
                ctx.lineWidth = Math.max(0.9, thinLw * 0.85)
                ctx.beginPath()
                ctx.moveTo(-cR * 0.45, 0); ctx.lineTo(cR * 0.45, 0)
                ctx.moveTo(0, -cR * 0.45); ctx.lineTo(0, cR * 0.45)
                ctx.stroke()
            }

            ctx.restore()
        }

        ctx.globalAlpha = 1.0
    }
}
