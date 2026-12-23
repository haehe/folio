import QtQuick

// 卡片/弹窗统一纸张底。默认保持圆角矩形外观；开启 chamfer 后由
// ChamferFrame 以 Canvas 绘制右上 45° 切角五边形，其余调用方 100% 兼容。
Item {
    id:paper
    property bool lift:false
    property bool hot:false
    // 平面模式：不绘制纸面、描边与投影（关系图节点等透明承载物使用）。
    property bool flat:false
    property bool chamfer:false
    property real chamferSize:22
    property color accentBorder:"transparent"
    property color fillSurface:"transparent"
    property color color:win.card
    property real radius:13
    property alias border:body.border

    Rectangle {
        id:body
        anchors.fill:parent
        visible:!paper.chamfer&&!paper.flat
        color:paper.color
        radius:paper.radius
        border.color:paper.accentBorder.a>0?paper.accentBorder:(win.dark?"#3c3c3c":"#dfdfda")
        border.width:paper.accentBorder.a>0?1.6:1
    }
    ChamferFrame {
        anchors.fill:parent
        visible:paper.chamfer&&!paper.flat
        chamfer:paper.chamfer
        chamferSize:paper.chamferSize
        fillColor:paper.fillSurface.a>0?paper.fillSurface:paper.color
        strokeColor:paper.border.color
        accentColor:paper.accentBorder.a>0?paper.accentBorder:win.accent
        accentOpacity:paper.accentBorder.a>0?paper.accentBorder.a:0
        radius:paper.radius
    }
    Shade{
        curve:paper.radius;blur:paper.lift?20:paper.hot?13:9;rise:paper.lift?9:paper.hot?5:3
        visible:!paper.flat&&width>0&&height>0
        strength:paper.lift?(win.dark?.3:.12):paper.hot?.065:.046
        Behavior on strength{enabled:!win.reduced&&!paper.lift;NumberAnimation{duration:135;easing.type:Easing.OutCubic}}
    }
    Shade{curve:paper.radius;blur:paper.lift?4:3;rise:paper.lift?2:1;strength:paper.lift?.075:.065
        visible:!paper.flat&&width>0&&height>0}
}
