import QtQuick
import "AiMarkdown.js" as AiMarkdown

// AI 回复 / 每日总结的富文本渲染器：支持 Markdown 分块、KaTeX/MathJax 公式、代码高亮、表格与可点击双链。
Column {
    id: root
    property string rawText: ""
    property int fontSize: 13
    property color ink: win.ink
    property int dataRev: 0

    spacing: 6

    readonly property var enhanced: {
        const rev = root.dataRev
        const ds = win.dataSet
        if (!root.rawText) return { text: "", refs: [] }
        const frags = (typeof store !== "undefined" && store && store.allFragments) ? (store.allFragments() || []) : []
        return AiMarkdown.enhanceAiMarkdown(root.rawText, frags)
    }
    readonly property var refs: enhanced.refs || []
    readonly property var blocks: AiMarkdown.parseBlocks(enhanced.text || "")
    readonly property int basePx: Math.max(10, Math.round(root.fontSize / Math.max(0.5, win.fontScale)))

    Repeater {
        model: root.blocks
        delegate: Item {
            width: root.width
            readonly property string kind: modelData.type || "para"
            height: kind === "heading" ? headContent.height
                : kind === "para" ? paraContent.height
                : kind === "math" ? mathWrap.height
                : kind === "code" ? codeContent.height
                : kind === "table" ? tableContent.height
                : kind === "quote" ? quoteWrap.height
                : kind === "list" ? listRow.height
                : kind === "hr" ? 9
                : 0

            Content {
                id: headContent
                visible: kind === "heading"
                width: parent.width
                body: visible ? String(modelData.text || "") : ""
                strong: true
                px: Math.max(11, root.basePx + (modelData.level === 1 ? 3 : (modelData.level === 2 ? 2 : 1)))
                ink: win.ink
                allowPeek: false
            }

            Content {
                id: paraContent
                visible: kind === "para"
                width: parent.width
                body: visible ? String(modelData.text || "") : ""
                px: root.basePx
                ink: root.ink
                allowPeek: false
            }

            Rectangle {
                id: mathWrap
                visible: kind === "math"
                width: parent.width
                height: mathContent.height + 10
                radius: 7
                color: win.dark ? "#1b212b" : "#f4f6fa"
                border.width: 1
                border.color: win.dark ? "#2c3647" : "#dde3ee"
                Content {
                    id: mathContent
                    x: 8; y: 5
                    width: Math.max(20, parent.width - 16)
                    body: mathWrap.visible ? ("$$\n" + String(modelData.text || "") + "\n$$") : ""
                    px: Math.max(12, root.basePx + 1)
                    ink: root.ink
                    pageText: true
                    allowPeek: false
                }
            }

            Content {
                id: codeContent
                visible: kind === "code"
                width: parent.width
                body: visible ? ('"""\n' + String(modelData.text || "") + '\n"""') : ""
                px: root.basePx
                ink: root.ink
                allowPeek: false
            }

            Content {
                id: tableContent
                visible: kind === "table"
                width: parent.width
                body: visible ? String(modelData.text || "") : ""
                px: Math.max(10, root.basePx - 1)
                ink: root.ink
                allowPeek: false
            }

            Rectangle {
                id: quoteWrap
                visible: kind === "quote"
                width: parent.width
                height: quoteContent.height + 10
                radius: 5
                color: Qt.alpha(win.accent, win.dark ? 0.1 : 0.06)
                Rectangle {
                    width: 3; height: parent.height; radius: 2
                    color: win.accent
                }
                Content {
                    id: quoteContent
                    x: 11; y: 5
                    width: Math.max(20, parent.width - 18)
                    body: quoteWrap.visible ? String(modelData.text || "") : ""
                    px: root.basePx
                    ink: win.writerMuted
                    allowPeek: false
                }
            }

            Row {
                id: listRow
                visible: kind === "list"
                readonly property int indentPx: (modelData.indent || 0) * 14
                x: indentPx
                width: Math.max(20, parent.width - indentPx)
                spacing: 5
                Text {
                    width: Math.max(12, bulletMeasure.implicitWidth)
                    text: String(modelData.bullet || "•")
                    font.pixelSize: Math.max(10, Math.round(root.fontSize))
                    font.bold: modelData.bullet !== "•"
                    color: win.accent
                    textFormat: Text.PlainText
                    y: 2
                    Text { id: bulletMeasure; visible: false; text: String(modelData.bullet || "•"); font.pixelSize: Math.max(10, Math.round(root.fontSize)) }
                }
                Content {
                    width: Math.max(20, listRow.width - Math.max(12, bulletMeasure.implicitWidth) - 5)
                    body: listRow.visible ? String(modelData.text || "") : ""
                    px: root.basePx
                    ink: root.ink
                    allowPeek: false
                }
            }

            Rectangle {
                visible: kind === "hr"
                width: parent.width; height: 1; y: 4
                color: win.line
            }
        }
    }
}
