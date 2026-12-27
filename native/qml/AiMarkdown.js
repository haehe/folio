.pragma library

function stripParenthesesTitle(title) {
    var t = String(title || "").trim()
    var stripped = t.replace(/\s*[（(][^()（）\[\]#|\r\n]{1,48}[）)]\s*$/, "").trim()
    return stripped || t
}

function buildTitleMap(fragments) {
    var map = Object.create(null)
    if (!fragments || typeof fragments.length !== "number") return map
    // Pass 1: exact canonical titles win over stripped titles & aliases.
    for (var i = 0; i < fragments.length; i++) {
        var f = fragments[i]
        if (!f) continue
        var title = String(f.title || "").trim()
        if (!title) continue
        var low = title.toLowerCase()
        if (!map[low]) map[low] = f
    }
    // Pass 2: stripped-parentheses base titles.
    for (var j = 0; j < fragments.length; j++) {
        var f2 = fragments[j]
        if (!f2) continue
        var title2 = String(f2.title || "").trim()
        if (!title2) continue
        var base = stripParenthesesTitle(title2).toLowerCase()
        if (base && !map[base]) map[base] = f2
    }
    // Pass 3: aliases.
    for (var k = 0; k < fragments.length; k++) {
        var f3 = fragments[k]
        if (!f3 || !f3.aliases || typeof f3.aliases.length !== "number") continue
        for (var a = 0; a < f3.aliases.length; a++) {
            var al = String(f3.aliases[a] || "").trim().toLowerCase()
            if (al && !map[al]) map[al] = f3
        }
    }
    return map
}

function lookupFrag(map, rawName) {
    var key = String(rawName || "").trim()
    if (!key) return null
    var low = key.toLowerCase()
    if (map[low]) return map[low]
    var base = stripParenthesesTitle(key).toLowerCase()
    if (base && map[base]) return map[base]
    return null
}

function unwrapBoxed(math) {
    var s = String(math || "")
    for (var pass = 0; pass < 24; pass++) {
        var re = /\\boxed(?![A-Za-z])\s*\{/g
        var m = re.exec(s)
        if (!m) break
        var openIdx = m.index + m[0].length - 1
        var depth = 1
        var j = openIdx + 1
        while (j < s.length && depth > 0) {
            if (s[j] === "\\") { j += 2; continue }
            if (s[j] === "{") depth++
            else if (s[j] === "}") depth--
            j++
        }
        if (depth !== 0) break
        var inner = s.slice(openIdx + 1, j - 1).trim()
        s = s.slice(0, m.index) + inner + s.slice(j)
    }
    return s
}

function normalizeMathToken(tok) {
    if (tok.indexOf("\\[") === 0 && tok.slice(-2) === "\\]") {
        var inner1 = unwrapBoxed(tok.slice(2, -2)).trim()
        return "\n$$\n" + inner1 + "\n$$\n"
    }
    if (tok.indexOf("\\(") === 0 && tok.slice(-2) === "\\)") {
        var inner2 = unwrapBoxed(tok.slice(2, -2)).trim()
        return "$" + inner2 + "$"
    }
    if (tok.indexOf("$$") === 0 && tok.slice(-2) === "$$" && tok.length > 4) {
        var inner3 = unwrapBoxed(tok.slice(2, -2)).trim()
        return "$$" + inner3 + "$$"
    }
    if (tok.charAt(0) === "$" && tok.charAt(tok.length - 1) === "$" && tok.length > 2) {
        var inner4 = unwrapBoxed(tok.slice(1, -1))
        return "$" + inner4 + "$"
    }
    return tok
}

function enhanceAiMarkdown(rawText, fragments) {
    var src = String(rawText || "").replace(/\r\n?/g, "\n")
    if (!src) return { text: "", refs: [] }

    var map = buildTitleMap(fragments)
    var seenRefs = Object.create(null)
    var refs = []

    function recordRef(frag) {
        if (!frag) return
        var title = String(frag.title || "").trim()
        if (!title) return
        var key = String(frag.docId || "") + "|" + String(frag.id || title.toLowerCase())
        if (seenRefs[key]) return
        seenRefs[key] = true
        refs.push({
            title: title,
            docId: String(frag.docId || ""),
            id: String(frag.id || "")
        })
    }

    function enhanceProse(seg) {
        // First handle existing [[target]] or [[target|label]]
        var parts = seg.split(/(\[\[[^\]\n]+\]\])/g)
        for (var i = 0; i < parts.length; i++) {
            if (i % 2 === 1) {
                if (/^\[\[pdfcite:/i.test(parts[i])) continue
                var inner = parts[i].slice(2, -2)
                var bar = inner.indexOf("|")
                var rawTarget = (bar >= 0 ? inner.slice(0, bar) : inner).trim()
                var label = (bar >= 0 ? inner.slice(bar + 1) : "").trim()
                var hashIdx = rawTarget.indexOf("#")
                var baseTarget = (hashIdx >= 0 ? rawTarget.slice(0, hashIdx) : rawTarget).trim()
                var suffix = hashIdx >= 0 ? rawTarget.slice(hashIdx) : ""
                var frag = lookupFrag(map, baseTarget)
                if (frag) {
                    recordRef(frag)
                    var canon = String(frag.title || "").trim()
                    if (bar >= 0) {
                        parts[i] = "[[" + canon + suffix + "|" + label + "]]"
                    } else if (baseTarget.toLowerCase() === canon.toLowerCase() || suffix) {
                        parts[i] = "[[" + canon + suffix + "]]"
                    } else {
                        parts[i] = "[[" + canon + "|" + baseTarget + "]]"
                    }
                }
            } else {
                // Convert 《name》 to [[canonical]] whenever name resolves to a vault fragment
                parts[i] = parts[i].replace(/《([^《》\r\n]{1,80})》/g, function(full, name) {
                    var clean = String(name || "").trim()
                    var frag2 = lookupFrag(map, clean)
                    if (!frag2) return full
                    recordRef(frag2)
                    var canon2 = String(frag2.title || "").trim()
                    return clean.toLowerCase() === canon2.toLowerCase()
                        ? ("[[" + canon2 + "]]")
                        : ("[[" + canon2 + "|" + clean + "]]")
                })
            }
        }
        return parts.join("")
    }

    // Protect fenced code blocks, inline code, and math spans while enhancing prose
    var protectedRe = /(```[^\n]*\n[\s\S]*?\n```|"""[^\n]*\n[\s\S]*?\n"""|`[^`\n]*`|\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$[^$\n]+\$)/g
    var out = ""
    var last = 0
    var m
    while ((m = protectedRe.exec(src))) {
        if (m.index > last) out += enhanceProse(src.slice(last, m.index))
        var tok = m[0]
        if (tok.indexOf("```") === 0 || tok.indexOf('"""') === 0 || tok.charAt(0) === "`") {
            out += tok
        } else {
            out += normalizeMathToken(tok)
        }
        last = m.index + tok.length
    }
    if (last < src.length) out += enhanceProse(src.slice(last))

    return { text: out, refs: refs }
}

// Converts AI markdown into Tessera-native note markdown ready for pasting or inserting:
// - 《Title》 -> [[CanonicalTitle]]
// - $$...$$ -> inline $...$ (collapsing newlines and stripping \boxed{})
// - ```lang ... ``` -> """ ... """
function toNoteMarkdown(rawText, fragments) {
    var enhanced = enhanceAiMarkdown(rawText, fragments).text
    var out = ""
    var last = 0
    var fenceRe = /(```[^\n]*\n([\s\S]*?)\n```|"""[^\n]*\n([\s\S]*?)\n"""|`[^`\n]*`)/g
    var m

    function convertMathToInline(seg) {
        var s = seg.replace(/\$\$([\s\S]*?)\$\$/g, function(_, inner) {
            var clean = unwrapBoxed(inner).replace(/\s*\r?\n\s*/g, " ").trim()
            return "$" + clean + "$"
        })
        s = s.replace(/\$([^$\n]+?)\$/g, function(full, inner) {
            if (inner.indexOf("\\boxed") < 0) return full
            return "$" + unwrapBoxed(inner).trim() + "$"
        })
        return s
    }

    while ((m = fenceRe.exec(enhanced))) {
        if (m.index > last) out += convertMathToInline(enhanced.slice(last, m.index))
        var tok = m[0]
        if (tok.indexOf("```") === 0) {
            out += '"""\n' + (m[2] || "") + '\n"""'
        } else {
            out += tok
        }
        last = m.index + tok.length
    }
    if (last < enhanced.length) out += convertMathToInline(enhanced.slice(last))
    return out.trim()
}

function isTableStart(lines, i) {
    if (i + 1 >= lines.length) return false
    return /^\s*\|.*\|\s*$/.test(lines[i]) &&
        /^\s*\|\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|\s*$/.test(lines[i + 1])
}

function parseBlocks(markdownText) {
    var lines = String(markdownText || "").replace(/\r\n?/g, "\n").split("\n")
    var blocks = []
    var i = 0
    var para = []

    function flushPara() {
        if (!para.length) return
        var text = para.join("\n").replace(/^\n+|\n+$/g, "")
        if (text.trim()) blocks.push({ type: "para", text: text })
        para = []
    }

    while (i < lines.length) {
        var line = lines[i]
        var trimmed = line.trim()

        if (!trimmed) {
            flushPara()
            i++
            continue
        }

        // Fenced code blocks: ``` or """
        var fenceMatch = line.match(/^[ \t]*(```+|"""+)[ \t]*([A-Za-z0-9_+-]*)[ \t]*$/)
        if (fenceMatch) {
            flushPara()
            var fence = fenceMatch[1]
            var lang = fenceMatch[2] || ""
            var codeLines = []
            i++
            while (i < lines.length && lines[i].trim() !== fence) {
                codeLines.push(lines[i])
                i++
            }
            if (i < lines.length) i++
            blocks.push({ type: "code", text: codeLines.join("\n"), lang: lang })
            continue
        }

        // Display math block: single-line $$...$$ or multi-line $$ ... $$
        if (/^[ \t]*\$\$/.test(line)) {
            flushPara()
            var afterOpen = line.replace(/^[ \t]*\$\$/, "")
            var closeIdx = afterOpen.indexOf("$$")
            if (closeIdx >= 0) {
                var single = afterOpen.slice(0, closeIdx).trim()
                if (single) blocks.push({ type: "math", text: single })
                var tail = afterOpen.slice(closeIdx + 2).trim()
                if (tail) para.push(tail)
                i++
                continue
            }
            var mathLines = afterOpen.trim() ? [afterOpen] : []
            i++
            while (i < lines.length) {
                var ml = lines[i]
                var endPos = ml.indexOf("$$")
                if (endPos >= 0) {
                    var before = ml.slice(0, endPos)
                    if (before.trim()) mathLines.push(before)
                    var afterClose = ml.slice(endPos + 2).trim()
                    if (afterClose) para.push(afterClose)
                    i++
                    break
                }
                mathLines.push(ml)
                i++
            }
            var mathBody = mathLines.join("\n").trim()
            if (mathBody) blocks.push({ type: "math", text: mathBody })
            continue
        }

        // GFM table
        if (isTableStart(lines, i)) {
            flushPara()
            var tbl = [lines[i], lines[i + 1]]
            i += 2
            while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
                tbl.push(lines[i])
                i++
            }
            blocks.push({ type: "table", text: tbl.join("\n") })
            continue
        }

        // Horizontal rule
        if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
            flushPara()
            blocks.push({ type: "hr" })
            i++
            continue
        }

        // Heading (#, ##, ###)
        var headMatch = line.match(/^[ \t]*(#{1,3})[ \t]+(.+)$/)
        if (headMatch) {
            flushPara()
            blocks.push({ type: "heading", level: headMatch[1].length, text: headMatch[2].trim() })
            i++
            continue
        }

        // Blockquote (> ...)
        if (/^[ \t]*>[ \t]?/.test(line)) {
            flushPara()
            var quoteLines = []
            while (i < lines.length && /^[ \t]*>[ \t]?/.test(lines[i])) {
                quoteLines.push(lines[i].replace(/^[ \t]*>[ \t]?/, ""))
                i++
            }
            blocks.push({ type: "quote", text: quoteLines.join("\n") })
            continue
        }

        // List item (-, *, +, or 1.)
        var listMatch = line.match(/^([ \t]*)([-*+]|\d+\.)[ \t]+(.+)$/)
        if (listMatch) {
            flushPara()
            var indentSpaces = listMatch[1].replace(/\t/g, "  ").length
            var bullet = listMatch[2]
            if (bullet === "-" || bullet === "*" || bullet === "+") bullet = "•"
            blocks.push({
                type: "list",
                indent: Math.min(3, Math.floor(indentSpaces / 2)),
                bullet: bullet,
                text: listMatch[3]
            })
            i++
            continue
        }

        // Single-line embedded $$...$$ inside paragraph line
        if (line.indexOf("$$") >= 0) {
            var inlineSplit = line.split(/(\$\$[^$]+\$\$)/g)
            var hasDisplay = false
            for (var s = 0; s < inlineSplit.length; s++) {
                var seg = inlineSplit[s]
                if (!seg) continue
                if (seg.indexOf("$$") === 0 && seg.slice(-2) === "$$" && seg.length > 4) {
                    hasDisplay = true
                    break
                }
            }
            if (hasDisplay) {
                flushPara()
                for (var s2 = 0; s2 < inlineSplit.length; s2++) {
                    var seg2 = inlineSplit[s2]
                    if (!seg2 || !seg2.trim()) continue
                    if (seg2.indexOf("$$") === 0 && seg2.slice(-2) === "$$" && seg2.length > 4) {
                        blocks.push({ type: "math", text: seg2.slice(2, -2).trim() })
                    } else {
                        blocks.push({ type: "para", text: seg2.trim() })
                    }
                }
                i++
                continue
            }
        }

        para.push(line)
        i++
    }

    flushPara()
    return blocks
}
