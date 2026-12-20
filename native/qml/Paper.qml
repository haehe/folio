import QtQuick
Rectangle {
    id:paper
    property bool lift:false
    property bool hot:false
    color:win.card
    radius:13
    border.color:win.dark?"#3c3c3c":"#dfdfda"
    Shade{
        curve:paper.radius;blur:paper.lift?20:paper.hot?13:9;rise:paper.lift?9:paper.hot?5:3
        strength:paper.lift?(win.dark?.3:.12):paper.hot?.065:.046
        Behavior on strength{enabled:!win.reduced;NumberAnimation{duration:135;easing.type:Easing.OutCubic}}
    }
    Shade{curve:paper.radius;blur:paper.lift?4:3;rise:paper.lift?2:1;strength:paper.lift?.075:.065}
}
