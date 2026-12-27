#pragma once
#include <QHash>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QRegularExpression>
#include <QSet>
#include <QString>
#include <QStringList>
#include <QVariantList>
#include <QVariantMap>
#include <QVector>
#include <algorithm>

namespace folio::ai {

// Strips accidental ```json ... ``` markdown code fences around LLM JSON outputs.
inline QString stripJsonFences(const QString &raw) {
    QString s = raw.trimmed();
    if (s.startsWith(QLatin1String("```"))) {
        const int nl = s.indexOf(QLatin1Char('\n'));
        if (nl >= 0) s = s.mid(nl + 1);
        const int endFence = s.lastIndexOf(QLatin1String("```"));
        if (endFence >= 0) s = s.left(endFence);
        s = s.trimmed();
    }
    return s;
}

inline QString stripParenthesesTitle(const QString &title) {
    QString t = title.trimmed();
    static const QRegularExpression trailingParenRe(R"(\s*[（(][^()（）\[\]#|\r\n]{1,48}[）)]\s*$)");
    QString stripped = t;
    stripped.remove(trailingParenRe);
    stripped = stripped.trimmed();
    return stripped.isEmpty() ? t : stripped;
}

inline QString stripWrappingMarkup(const QString &raw) {
    QString s = raw.trimmed();
    bool changed = true;
    while (changed && !s.isEmpty()) {
        changed = false;
        if ((s.startsWith(QLatin1String("**")) && s.endsWith(QLatin1String("**")) && s.size() > 4) ||
            (s.startsWith(QLatin1String("__")) && s.endsWith(QLatin1String("__")) && s.size() > 4)) {
            s = s.mid(2, s.size() - 4).trimmed();
            changed = true;
            continue;
        }
        const QChar first = s.front();
        const QChar last = s.back();
        if (s.size() >= 2 &&
            ((first == QLatin1Char('*') && last == QLatin1Char('*')) ||
             (first == QLatin1Char('_') && last == QLatin1Char('_')) ||
             (first == QLatin1Char('"') && last == QLatin1Char('"')) ||
             (first == QLatin1Char('\'') && last == QLatin1Char('\'')) ||
             (first == QChar(0x201C) && last == QChar(0x201D)) ||
             (first == QChar(0x300A) && last == QChar(0x300B)))) {
            s = s.mid(1, s.size() - 2).trimmed();
            changed = true;
        }
    }
    return s;
}

// Masks code blocks, inline code, math, [[wikilinks]], and ??doubts?? so AI auto-link matching
// only accepts phrases occurring in ordinary prose.
inline QString stripProtectedSpans(const QString &bodyText) {
    QStringList outLines;
    bool inCode = false;
    const auto lines = bodyText.split(QLatin1Char('\n'));
    for (const auto &line : lines) {
        static const QRegularExpression fenceRe(R"(^\s*(?:"""+|```+|:::+))");
        if (fenceRe.match(line).hasMatch()) {
            inCode = !inCode;
            continue;
        }
        if (inCode) continue;
        QString s = line;
        static const QRegularExpression protectedRe(R"(\[\[[^\]\n]+\]\]|\?\?[^?\n]+?\?\?|\$\$[^$]+\$\$|\$[^$\n]+\$|`[^`\n]*`)");
        s.replace(protectedRe, QStringLiteral(" "));
        static const QRegularExpression listPrefixRe(R"(^\s*(?:[-*+]|\d+\.)\s+)");
        s.remove(listPrefixRe);
        s.replace(QStringLiteral("**"), QString());
        s.replace(QStringLiteral("__"), QString());
        outLines.append(s);
    }
    return outLines.join(QLatin1Char('\n'));
}

// Validates LLM auto-link suggestions against real non-protected body prose and real candidate titles.
// Rejects hallucinated target titles, missing phrases, duplicates, and caps output to 15 hits.
inline QVariantList validateAutoLinks(const QString &rawContent,
                                      const QString &bodyText,
                                      const QVariantList &candidates) {
    QVariantList out;
    const QString cleaned = stripJsonFences(rawContent);
    const auto doc = QJsonDocument::fromJson(cleaned.toUtf8());
    if (!doc.isObject()) return out;

    // Insert exact canonical titles first so they take precedence over stripped titles and aliases.
    QHash<QString, QString> validTargets;
    for (const auto &cv : candidates) {
        const auto m = cv.toMap();
        const QString title = m.value("title").toString().trimmed();
        if (!title.isEmpty()) validTargets.insert(title.toLower(), title);
    }
    for (const auto &cv : candidates) {
        const auto m = cv.toMap();
        const QString title = m.value("title").toString().trimmed();
        if (title.isEmpty()) continue;
        const QString base = stripParenthesesTitle(title);
        const QString baseKey = base.toLower();
        if (!baseKey.isEmpty() && !validTargets.contains(baseKey)) {
            validTargets.insert(baseKey, title);
        }
    }
    for (const auto &cv : candidates) {
        const auto m = cv.toMap();
        const QString title = m.value("title").toString().trimmed();
        if (title.isEmpty()) continue;
        const auto aliases = m.value("aliases").toList();
        for (const auto &av : aliases) {
            const QString al = av.toString().trimmed();
            if (al.isEmpty()) continue;
            const QString alKey = al.toLower();
            if (!validTargets.contains(alKey)) validTargets.insert(alKey, title);
        }
    }
    if (validTargets.isEmpty()) return out;

    const QString prose = stripProtectedSpans(bodyText);
    const QString proseLow = prose.toLower();
    // Raw prose (keeping emphasis stripped only minimally) already matches phrases inside **bold**
    // because stripProtectedSpans removes ** and __. Also keep a raw-protected copy without list stripping
    // in case a phrase matched an exact raw span.
    QString rawNoEmphasis;
    {
        QStringList rawLines;
        bool inCode = false;
        for (const auto &line : bodyText.split(QLatin1Char('\n'))) {
            static const QRegularExpression fenceRe(R"(^\s*(?:"""+|```+|:::+))");
            if (fenceRe.match(line).hasMatch()) { inCode = !inCode; continue; }
            if (inCode) continue;
            QString s = line;
            static const QRegularExpression protectedRe(R"(\[\[[^\]\n]+\]\]|\?\?[^?\n]+?\?\?|\$\$[^$]+\$\$|\$[^$\n]+\$|`[^`\n]*`)");
            s.replace(protectedRe, QStringLiteral(" "));
            s.replace(QStringLiteral("**"), QString());
            s.replace(QStringLiteral("__"), QString());
            rawLines.append(s);
        }
        rawNoEmphasis = rawLines.join(QLatin1Char('\n')).toLower();
    }
    if (proseLow.trimmed().isEmpty() && rawNoEmphasis.trimmed().isEmpty()) return out;

    const auto arr = doc.object().value("suggestions").toArray();
    QSet<QString> seenPhrases;
    static const QRegularExpression badChars(R"([\[\]#|\r\n])");
    for (const auto &val : arr) {
        if (out.size() >= 15) break;
        const auto obj = val.toObject();
        const QString phrase = stripWrappingMarkup(obj.value("phrase").toString());
        const QString targetRaw = stripWrappingMarkup(obj.value("targetTitle").toString());
        const QString reason = obj.value("reason").toString().trimmed().left(28);
        if (phrase.size() < 2 || phrase.contains(badChars)) continue;
        QString targetKey = targetRaw.toLower();
        if (!validTargets.contains(targetKey)) {
            targetKey = stripParenthesesTitle(targetRaw).toLower();
            if (!validTargets.contains(targetKey)) continue;
        }
        const QString pLow = phrase.toLower();
        if (seenPhrases.contains(pLow)) continue;
        if (!proseLow.contains(pLow) && !rawNoEmphasis.contains(pLow)) continue;

        seenPhrases.insert(pLow);
        out.append(QVariantMap{
            {"phrase", phrase},
            {"targetTitle", validTargets.value(targetKey)},
            {"reason", reason},
            {"source", "ai"}
        });
    }
    return out;
}

// Validates LLM smart-sort ordering so every input card ID appears exactly once (zero loss/duplication).
inline QStringList validateSmartSort(const QString &rawContent,
                                     const QStringList &inputIds,
                                     QString *outRationale = nullptr) {
    QSet<QString> allowed(inputIds.cbegin(), inputIds.cend());
    QSet<QString> used;
    QStringList ordered;
    ordered.reserve(inputIds.size());

    const QString cleaned = stripJsonFences(rawContent);
    const auto doc = QJsonDocument::fromJson(cleaned.toUtf8());
    if (doc.isObject()) {
        const auto obj = doc.object();
        if (outRationale) *outRationale = obj.value("rationale").toString().trimmed().left(80);
        const auto arr = obj.value("order").toArray();
        for (const auto &v : arr) {
            const QString id = v.toString().trimmed();
            if (!allowed.contains(id) || used.contains(id)) continue;
            used.insert(id);
            ordered.append(id);
        }
    }
    for (const auto &id : inputIds) {
        if (!used.contains(id)) {
            used.insert(id);
            ordered.append(id);
        }
    }
    return ordered;
}

inline QString cleanSnippet(const QString &body, int maxLen = 180) {
    QStringList parts;
    bool inCode = false;
    for (const auto &rawLine : body.split(QLatin1Char('\n'))) {
        QString t = rawLine.trimmed();
        if (t.isEmpty()) continue;
        static const QRegularExpression fenceRe(R"(^(?:"""+|```+|:::+|：：：+))");
        if (fenceRe.match(t).hasMatch()) { inCode = !inCode; continue; }
        if (inCode) continue;
        if (t.startsWith(QLatin1String("!["))) continue;
        static const QRegularExpression bulletRe(R"(^(?:[-*+]|\d+\.)\s+)");
        t.remove(bulletRe);
        static const QRegularExpression tableSep(R"(^\|[\s:-]+\|$)");
        if (tableSep.match(t).hasMatch()) continue;
        if (t.isEmpty()) continue;
        parts.append(t);
        if (parts.join(QStringLiteral(" ")).size() >= maxLen) break;
    }
    QString out = parts.join(QStringLiteral(" ")).simplified();
    if (out.size() > maxLen) out = out.left(maxLen).trimmed() + QStringLiteral("…");
    return out;
}

// ============================================================================
// Indexed background direct-match scanner & AI context-based false-positive filter
// ============================================================================

struct AutoLinkTermEntry {
    QString term;
    QString termLower;
    QString targetTitle;
    QString targetSid;
    QString targetPartId;
    QString targetSnippet;
    bool isAscii = false;
    int length = 0;
};

struct AutoLinkTermIndex {
    QVector<AutoLinkTermEntry> entries;
    QHash<QString, QVector<int>> asciiFirstWord;
    QHash<QString, QVector<int>> cjkPrefix2;
};

inline bool isAsciiWordChar(QChar ch) {
    const ushort u = ch.unicode();
    return (u >= 'a' && u <= 'z') || (u >= 'A' && u <= 'Z') ||
           (u >= '0' && u <= '9') || u == '_';
}

inline bool isAsciiTerm(const QString &s) {
    for (QChar ch : s) {
        if (ch.unicode() > 127) return false;
        const ushort u = ch.unicode();
        const bool ok = isAsciiWordChar(ch) || u == ' ' || u == '-' || u == '_' || u == '.' || u == '/';
        if (!ok) return false;
    }
    return !s.isEmpty();
}

inline QString firstAsciiWordLower(const QString &lower) {
    int i = 0;
    while (i < lower.size() && !isAsciiWordChar(lower[i])) ++i;
    const int start = i;
    while (i < lower.size() && isAsciiWordChar(lower[i])) ++i;
    return lower.mid(start, i - start);
}

inline QStringList singularPluralVariants(const QString &term) {
    const QString low = term.trimmed().toLower();
    QStringList out{low};
    if (low.size() >= 2 && isAsciiTerm(low)) {
        if (low.endsWith(QLatin1String("ies")) && low.size() > 4) {
            out.append(low.left(low.size() - 3) + QLatin1Char('y'));
        } else if (low.endsWith(QLatin1Char('y')) && low.size() > 2) {
            const QChar prev = low[low.size() - 2];
            if (prev != 'a' && prev != 'e' && prev != 'i' && prev != 'o' && prev != 'u') {
                out.append(low.left(low.size() - 1) + QLatin1String("ies"));
            }
        }
        if (low.endsWith(QLatin1String("es")) && low.size() > 3) {
            out.append(low.left(low.size() - 2));
        }
        if (low.endsWith(QLatin1Char('s')) && low.size() > 2 && !low.endsWith(QLatin1String("ss"))) {
            out.append(low.left(low.size() - 1));
        } else if (!low.endsWith(QLatin1Char('s'))) {
            out.append(low + QLatin1Char('s'));
            if (low.endsWith(QLatin1Char('s')) || low.endsWith(QLatin1Char('x')) ||
                low.endsWith(QLatin1Char('z')) || low.endsWith(QLatin1String("ch")) ||
                low.endsWith(QLatin1String("sh"))) {
                out.append(low + QLatin1String("es"));
            }
        }
    }
    out.removeDuplicates();
    return out;
}

inline AutoLinkTermIndex buildAutoLinkTermIndex(const QVariantList &allFragments) {
    AutoLinkTermIndex idx;
    idx.entries.reserve(allFragments.size() * 2);
    QSet<QString> seenPair;
    static const QRegularExpression badTermChars(R"([\[\]#|\r\n])");

    auto addTerm = [&](const QString &rawTerm,
                       const QString &targetTitle,
                       const QString &targetSid,
                       const QString &targetPartId,
                       const QString &targetSnippet,
                       bool allowPlural) {
        const QString clean = rawTerm.trimmed();
        if (clean.size() < 2 || clean.contains(badTermChars)) return;
        const bool ascii = isAsciiTerm(clean);
        const QStringList vars = allowPlural ? singularPluralVariants(clean) : QStringList{clean.toLower()};
        for (const QString &v : vars) {
            if (v.size() < 2) continue;
            const QString pairKey = v + QLatin1Char('\x1f') + (targetSid.isEmpty() ? targetTitle.toLower() : targetSid);
            if (seenPair.contains(pairKey)) continue;
            seenPair.insert(pairKey);
            const int entryIdx = static_cast<int>(idx.entries.size());
            AutoLinkTermEntry e;
            e.term = clean;
            e.termLower = v;
            e.targetTitle = targetTitle;
            e.targetSid = targetSid;
            e.targetPartId = targetPartId;
            e.targetSnippet = targetSnippet;
            e.isAscii = ascii;
            e.length = static_cast<int>(v.size());
            idx.entries.push_back(std::move(e));
            if (ascii) {
                const QString fw = firstAsciiWordLower(v);
                if (!fw.isEmpty()) idx.asciiFirstWord[fw].push_back(entryIdx);
            } else {
                idx.cjkPrefix2[v.left(2)].push_back(entryIdx);
            }
        }
    };

    for (const QVariant &fv : allFragments) {
        const QVariantMap m = fv.toMap();
        const QString title = m.value("title").toString().trimmed();
        const QString sid = m.value("sid").toString();
        const QString pid = m.value("id").toString();
        if (title.isEmpty()) continue;
        const QString snippet = cleanSnippet(m.value("body").toString(), 110);
        const QString baseTitle = stripParenthesesTitle(title);
        addTerm(baseTitle, title, sid, pid, snippet, true);
        if (baseTitle.compare(title, Qt::CaseInsensitive) != 0) {
            addTerm(title, title, sid, pid, snippet, false);
        }
        const QVariantList aliases = m.value("aliases").toList();
        for (const QVariant &av : aliases) {
            const QString al = av.toString().trimmed();
            if (al.size() >= 2) addTerm(al, title, sid, pid, snippet, false);
        }
    }

    // Prefer longer phrases first within each bucket.
    auto sortBucket = [&](QHash<QString, QVector<int>> &buckets) {
        for (auto it = buckets.begin(); it != buckets.end(); ++it) {
            std::sort(it.value().begin(), it.value().end(), [&](int a, int b) {
                return idx.entries[a].length > idx.entries[b].length;
            });
        }
    };
    sortBucket(idx.asciiFirstWord);
    sortBucket(idx.cjkPrefix2);
    return idx;
}

inline QVariantList scanDirectAutoLinks(const QString &partId,
                                        const QString &partSid,
                                        const QString &partTitle,
                                        const QStringList &selfAliases,
                                        const QString &bodyText,
                                        const AutoLinkTermIndex &index,
                                        const QSet<QString> &dismissedLow) {
    QVariantList out;
    if (bodyText.trimmed().isEmpty() || index.entries.isEmpty()) return out;

    // Skip already-linked targets and self titles/aliases.
    QSet<QString> skipTargets;
    static const QRegularExpression wikiRe(R"(\[\[([^|#\]\n]+)(?:[|#][^\]\n]*)?\]\])");
    auto wit = wikiRe.globalMatch(bodyText);
    while (wit.hasNext()) {
        const QString t = wit.next().captured(1).trimmed();
        skipTargets.insert(t.toLower());
        skipTargets.insert(stripParenthesesTitle(t).toLower());
    }
    if (!partTitle.trimmed().isEmpty()) {
        skipTargets.insert(partTitle.trimmed().toLower());
        skipTargets.insert(stripParenthesesTitle(partTitle).toLower());
    }
    for (const QString &al : selfAliases) {
        const QString a = al.trimmed().toLower();
        if (!a.isEmpty()) skipTargets.insert(a);
    }

    static const QRegularExpression fenceRe(R"(^\s*(?:"""+|```+|:::+|：：：+))");
    static const QRegularExpression tableRe(R"(^\s*\|.*\|\s*$)");
    static const QRegularExpression protectedRe(R"(\[\[[^\]\n]+\]\]|\?\?[^?\n]+?\?\?|\$\$[^$]+\$\$|\$[^$\n]+\$|`[^`\n]*`)");
    static const QRegularExpression listPrefixRe(R"(^\s*(?:[-*+]|\d+\.)\s+)");

    bool inFence = false;
    QSet<QString> seenPhrases;
    const QStringList lines = bodyText.split(QLatin1Char('\n'));

    auto acceptHit = [&](const AutoLinkTermEntry &e, const QString &originalLine, int pos, int len, const QString &cleanSentence) {
        if (!partId.isEmpty() && e.targetPartId == partId) return;
        if (!partSid.isEmpty() && e.targetSid == partSid) return;
        const QString targetLow = e.targetTitle.toLower();
        const QString targetBaseLow = stripParenthesesTitle(e.targetTitle).toLower();
        if (skipTargets.contains(targetLow) || skipTargets.contains(targetBaseLow)) return;

        const QString phrase = originalLine.mid(pos, len);
        const QString pLow = phrase.toLower();
        if (dismissedLow.contains(pLow) || seenPhrases.contains(pLow)) return;
        seenPhrases.insert(pLow);

        out.append(QVariantMap{
            {"phrase", phrase},
            {"targetTitle", e.targetTitle},
            {"targetSid", e.targetSid},
            {"targetSnippet", e.targetSnippet},
            {"sentence", cleanSentence},
            {"source", "local"}
        });
    };

    for (const QString &rawLine : lines) {
        if (fenceRe.match(rawLine).hasMatch()) {
            inFence = !inFence;
            continue;
        }
        if (inFence) continue;
        if (rawLine.trimmed().isEmpty() || tableRe.match(rawLine).hasMatch()) continue;

        // Mask protected spans with equal-length spaces so substring offsets stay exact.
        QString masked = rawLine;
        auto pit = protectedRe.globalMatch(masked);
        while (pit.hasNext()) {
            const auto m = pit.next();
            masked.replace(m.capturedStart(), m.capturedLength(), QString(m.capturedLength(), QLatin1Char(' ')));
        }
        const QString maskedLow = masked.toLower();
        QString sentence = masked;
        sentence.remove(listPrefixRe);
        sentence.replace(QStringLiteral("**"), QString());
        sentence.replace(QStringLiteral("__"), QString());
        sentence = sentence.simplified();
        if (sentence.size() > 160) sentence = sentence.left(160) + QStringLiteral("…");
        if (sentence.isEmpty()) continue;

        const int lineLen = static_cast<int>(maskedLow.size());
        // 1. ASCII inverted-index word scan
        int i = 0;
        while (i < lineLen) {
            if (isAsciiWordChar(maskedLow[i])) {
                const int wStart = i;
                while (i < lineLen && isAsciiWordChar(maskedLow[i])) ++i;
                const QString word = maskedLow.mid(wStart, i - wStart);
                auto bit = index.asciiFirstWord.constFind(word);
                if (bit != index.asciiFirstWord.cend()) {
                    for (int entryIdx : bit.value()) {
                        const auto &e = index.entries[entryIdx];
                        if (wStart + e.length > lineLen) continue;
                        if (wStart > 0 && isAsciiWordChar(maskedLow[wStart - 1])) continue;
                        if (wStart + e.length < lineLen && isAsciiWordChar(maskedLow[wStart + e.length])) continue;
                        if (QStringView(maskedLow).mid(wStart, e.length) == QStringView(e.termLower)) {
                            acceptHit(e, rawLine, wStart, e.length, sentence);
                        }
                    }
                }
            } else {
                // 2. Non-ASCII / CJK 2-char prefix lookup
                if (i + 2 <= lineLen && maskedLow[i].unicode() > 127) {
                    const QString p2 = maskedLow.mid(i, 2);
                    auto bit = index.cjkPrefix2.constFind(p2);
                    if (bit != index.cjkPrefix2.cend()) {
                        for (int entryIdx : bit.value()) {
                            const auto &e = index.entries[entryIdx];
                            if (i + e.length > lineLen) continue;
                            if (QStringView(maskedLow).mid(i, e.length) == QStringView(e.termLower)) {
                                acceptHit(e, rawLine, i, e.length, sentence);
                            }
                        }
                    }
                }
                ++i;
            }
        }
    }

    std::sort(out.begin(), out.end(), [](const QVariant &a, const QVariant &b) {
        return a.toMap().value("phrase").toString().size() > b.toMap().value("phrase").toString().size();
    });
    if (out.size() > 25) out = out.mid(0, 25);
    return out;
}

// Strict LLM filter validator: ONLY filters existing localMatches, never injects new terms or titles.
// Missing ids default to keep=true; malformed JSON safely keeps all localMatches.
inline QVariantList validateAutoLinkFilter(const QString &rawContent,
                                             const QVariantList &localMatches,
                                             int *outRejectedCount = nullptr) {
    if (outRejectedCount) *outRejectedCount = 0;
    if (localMatches.isEmpty()) return {};

    const QString cleaned = stripJsonFences(rawContent);
    const auto doc = QJsonDocument::fromJson(cleaned.toUtf8());
    if (!doc.isObject()) {
        return localMatches;
    }

    QHash<int, bool> keepById;
    QHash<int, QString> reasonById;
    const auto arr = doc.object().value("decisions").toArray();
    for (const auto &v : arr) {
        if (!v.isObject()) continue;
        const auto obj = v.toObject();
        if (!obj.contains("id")) continue;
        const int id = obj.value("id").toInt(-1);
        if (id < 0 || id >= localMatches.size()) continue;
        keepById[id] = obj.value("keep").toBool(true);
        reasonById[id] = obj.value("reason").toString().trimmed().left(28);
    }

    QVariantList kept;
    int rejected = 0;
    for (int i = 0; i < localMatches.size(); ++i) {
        const bool keep = keepById.contains(i) ? keepById.value(i) : true;
        if (!keep) {
            ++rejected;
            continue;
        }
        QVariantMap item = localMatches[i].toMap();
        item["source"] = QStringLiteral("verified");
        const QString reason = reasonById.value(i);
        if (!reason.isEmpty()) item["reason"] = reason;
        kept.append(item);
    }
    if (outRejectedCount) *outRejectedCount = rejected;
    return kept;
}

// ============================================================================
// Sheet-slot merging helpers (pure, zero side effects, preserves sibling sheets)
// ============================================================================

inline int leadingIndentCols(const QString &line) {
    int cols = 0;
    for (QChar ch : line) {
        if (ch == QLatin1Char(' ')) ++cols;
        else if (ch == QLatin1Char('\t')) cols += 2;
        else break;
    }
    return cols;
}

inline QString extractDepth0BulletLabel(const QString &line) {
    if (leadingIndentCols(line) > 0) return {};
    static const QRegularExpression topBulletRe(R"(^[-*+]\s+(.+?)\s*$)");
    const auto m = topBulletRe.match(line);
    if (!m.hasMatch()) return {};
    QString label = m.captured(1).trimmed();
    if (label.endsWith(QLatin1Char(':')) || label.endsWith(QChar(0xFF1A))) {
        label.chop(1);
        label = label.trimmed();
    }
    return label;
}

inline QStringList normalizeSheetChildLines(const QString &slotBullets) {
    const QString cleaned = slotBullets.trimmed();
    if (cleaned.isEmpty()) return {};
    const auto rawLines = cleaned.split(QLatin1Char('\n'));

    int minIndent = 10000;
    for (const auto &raw : rawLines) {
        if (raw.trimmed().isEmpty()) continue;
        minIndent = std::min(minIndent, leadingIndentCols(raw));
    }
    if (minIndent == 10000) return {};

    QStringList out;
    bool inFence = false;
    static const QRegularExpression fenceRe(R"(^\s*(?:"""+|```+|:::+))");
    static const QRegularExpression listRe(R"(^(?:[-*+]|\d+\.)\s+)");
    for (const auto &raw : rawLines) {
        const QString tr = raw.trimmed();
        if (tr.isEmpty()) continue;
        const int rawIndent = leadingIndentCols(raw);
        const int relIndent = std::max(0, rawIndent - minIndent);
        const QString pad = QString(2 + relIndent, QLatin1Char(' '));
        if (fenceRe.match(tr).hasMatch()) {
            inFence = !inFence;
            out.append(pad + tr);
            continue;
        }
        if (inFence || tr.startsWith(QLatin1Char('|')) || tr.startsWith(QLatin1String("$$"))) {
            out.append(pad + tr);
            continue;
        }
        if (listRe.match(tr).hasMatch()) {
            out.append(pad + tr);
        } else {
            out.append(pad + QStringLiteral("- ") + tr);
        }
    }
    return out;
}

inline bool isPlaceholderBulletLine(const QString &line) {
    const QString tr = line.trimmed();
    if (tr.isEmpty()) return true;
    static const QRegularExpression emptyBulletRe(R"(^[-*+]\s*$)");
    return emptyBulletRe.match(tr).hasMatch();
}

// Merges generated child bullets into the target depth-0 Sheet section of a fragment's Markdown body.
// Replaces empty placeholder bullets (`  - `) if that slot is blank, otherwise appends cleanly.
// Creates the sheet at the end if missing. Sibling sheets & unrelated lines are never altered.
inline QString mergeSheetContent(const QString &body,
                                 const QString &sheetTitle,
                                 const QString &slotBullets) {
    const QString targetTitle = sheetTitle.trimmed();
    const QStringList formatted = normalizeSheetChildLines(slotBullets);
    if (targetTitle.isEmpty() || formatted.isEmpty()) return body;

    QString normalizedBody = body;
    normalizedBody.replace(QStringLiteral("\r\n"), QStringLiteral("\n"));
    normalizedBody.replace(QLatin1Char('\r'), QLatin1Char('\n'));

    QStringList lines = normalizedBody.isEmpty() ? QStringList{} : normalizedBody.split(QLatin1Char('\n'));
    const QString targetLow = targetTitle.toLower();

    int headerIdx = -1;
    bool inFence = false;
    static const QRegularExpression fenceRe(R"(^\s*(?:"""+|```+|:::+))");
    for (int i = 0; i < lines.size(); ++i) {
        if (fenceRe.match(lines[i]).hasMatch()) {
            inFence = !inFence;
            continue;
        }
        if (inFence) continue;
        const QString lbl = extractDepth0BulletLabel(lines[i]);
        if (!lbl.isEmpty() && lbl.toLower() == targetLow) {
            headerIdx = i;
            break;
        }
    }

    if (headerIdx < 0) {
        if (!lines.isEmpty()) {
            while (!lines.isEmpty() && lines.last().trimmed().isEmpty()) lines.removeLast();
        }
        lines.append(QStringLiteral("- ") + targetTitle);
        for (const auto &fl : formatted) lines.append(fl);
        return lines.join(QLatin1Char('\n'));
    }

    int endIdx = headerIdx + 1;
    inFence = false;
    while (endIdx < lines.size()) {
        const QString &cur = lines[endIdx];
        if (fenceRe.match(cur).hasMatch()) {
            if (!inFence && leadingIndentCols(cur) == 0) break;
            inFence = !inFence;
            ++endIdx;
            continue;
        }
        if (inFence) {
            ++endIdx;
            continue;
        }
        if (!cur.trimmed().isEmpty() && leadingIndentCols(cur) == 0) break;
        ++endIdx;
    }

    // Preserve any trailing blank lines separating this sheet from the next depth-0 sheet.
    int contentEnd = endIdx;
    while (contentEnd > headerIdx + 1 && lines[contentEnd - 1].trimmed().isEmpty()) {
        --contentEnd;
    }

    bool onlyPlaceholders = true;
    for (int i = headerIdx + 1; i < contentEnd; ++i) {
        if (!isPlaceholderBulletLine(lines[i])) {
            onlyPlaceholders = false;
            break;
        }
    }

    QStringList rebuilt;
    rebuilt.reserve(lines.size() + formatted.size());
    for (int i = 0; i <= headerIdx; ++i) rebuilt.append(lines[i]);
    if (onlyPlaceholders) {
        for (const auto &fl : formatted) rebuilt.append(fl);
    } else {
        for (int i = headerIdx + 1; i < contentEnd; ++i) rebuilt.append(lines[i]);
        for (const auto &fl : formatted) rebuilt.append(fl);
    }
    for (int i = contentEnd; i < lines.size(); ++i) rebuilt.append(lines[i]);
    return rebuilt.join(QLatin1Char('\n'));
}

// Parses a fragment's Markdown body into ordered depth-0 Sheet sections: [{title, body}].
inline QVariantList parseSheetSections(const QString &body) {
    QVariantList out;
    QString norm = body;
    norm.replace(QStringLiteral("\r\n"), QStringLiteral("\n"));
    const auto lines = norm.split(QLatin1Char('\n'));
    QString curTitle;
    QStringList curLines;
    bool inFence = false;
    static const QRegularExpression fenceRe(R"(^\s*(?:"""+|```+|:::+))");
    auto flush = [&]() {
        if (curTitle.isEmpty()) return;
        QStringList clean;
        for (const auto &cl : curLines) {
            if (isPlaceholderBulletLine(cl)) continue;
            clean.append(cl);
        }
        out.append(QVariantMap{
            {"title", curTitle},
            {"body", clean.join(QLatin1Char('\n')).trimmed()},
            {"hasContent", !clean.isEmpty()}
        });
        curTitle.clear();
        curLines.clear();
    };
    for (const auto &line : lines) {
        if (fenceRe.match(line).hasMatch()) {
            if (!inFence && leadingIndentCols(line) == 0) {
                flush();
                inFence = true;
                continue;
            }
            inFence = !inFence;
            if (!curTitle.isEmpty()) curLines.append(line);
            continue;
        }
        if (inFence) {
            if (!curTitle.isEmpty()) curLines.append(line);
            continue;
        }
        if (!line.trimmed().isEmpty() && leadingIndentCols(line) == 0) {
            const QString lbl = extractDepth0BulletLabel(line);
            flush();
            if (!lbl.isEmpty()) curTitle = lbl;
            continue;
        }
        if (!curTitle.isEmpty()) curLines.append(line);
    }
    flush();
    return out;
}

// Safely applies a single Sheet structural refactor (merge / rename / remove_if_empty)
// to a fragment's Markdown body while preserving fenced blocks and all user content.
inline QString applySheetRefactorToBody(const QString &body,
                                        const QString &op,
                                        const QString &sourceSheet,
                                        const QString &targetSheet,
                                        bool *changedOut = nullptr) {
    if (changedOut) *changedOut = false;
    const QString srcTrim = sourceSheet.trimmed();
    const QString tgtTrim = targetSheet.trimmed();
    const QString opLow = op.trimmed().toLower();
    if (srcTrim.isEmpty()) return body;
    if ((opLow == QLatin1String("merge") || opLow == QLatin1String("rename")) && tgtTrim.isEmpty()) return body;
    if ((opLow == QLatin1String("merge") || opLow == QLatin1String("rename")) &&
        srcTrim.compare(tgtTrim, Qt::CaseInsensitive) == 0) return body;

    const bool hadCrlf = body.contains(QStringLiteral("\r\n"));
    QString norm = body;
    norm.replace(QStringLiteral("\r\n"), QStringLiteral("\n"));
    const QStringList lines = norm.split(QLatin1Char('\n'));

    struct Section {
        bool isSheet = false;
        QString title;
        QString headerLine;
        QStringList children;
    };
    QList<Section> sections;
    Section cur;
    bool hasCur = false;
    bool inFence = false;
    static const QRegularExpression fenceRe(R"(^\s*(?:"""+|```+|:::+))");
    auto flush = [&]() {
        if (hasCur) {
            sections.append(cur);
            cur = Section{};
            hasCur = false;
        }
    };

    for (const auto &line : lines) {
        if (fenceRe.match(line).hasMatch()) {
            if (!inFence && leadingIndentCols(line) == 0) {
                flush();
                inFence = true;
                cur.isSheet = false;
                cur.headerLine = line;
                hasCur = true;
                continue;
            }
            inFence = !inFence;
            if (hasCur) cur.children.append(line);
            else { cur.isSheet = false; cur.headerLine = line; hasCur = true; }
            continue;
        }
        if (inFence) {
            if (hasCur) cur.children.append(line);
            continue;
        }
        if (!line.trimmed().isEmpty() && leadingIndentCols(line) == 0) {
            const QString lbl = extractDepth0BulletLabel(line);
            flush();
            cur.isSheet = !lbl.isEmpty();
            cur.title = lbl;
            cur.headerLine = line;
            hasCur = true;
            continue;
        }
        if (hasCur) {
            cur.children.append(line);
        } else {
            cur.isSheet = false;
            cur.headerLine = line;
            hasCur = true;
        }
    }
    flush();

    auto findIdx = [&](const QString &name) -> int {
        for (int i = 0; i < sections.size(); ++i) {
            if (sections[i].isSheet && sections[i].title.compare(name, Qt::CaseInsensitive) == 0) return i;
        }
        return -1;
    };
    auto nonEmptyChildren = [](const QStringList &ch) {
        QStringList out;
        for (const auto &l : ch) {
            if (l.trimmed().isEmpty() || isPlaceholderBulletLine(l)) continue;
            out.append(l);
        }
        return out;
    };

    const int srcIdx = findIdx(srcTrim);
    if (srcIdx < 0) return body;
    bool changed = false;

    if (opLow == QLatin1String("remove_if_empty")) {
        if (nonEmptyChildren(sections[srcIdx].children).isEmpty()) {
            sections.removeAt(srcIdx);
            changed = true;
        }
    } else if (opLow == QLatin1String("merge") || opLow == QLatin1String("rename")) {
        const int tgtIdx = findIdx(tgtTrim);
        if (tgtIdx < 0) {
            // Preserve bullet marker style when renaming header
            QString hdr = sections[srcIdx].headerLine;
            static const QRegularExpression markerRe(R"(^([-*+]\s+))");
            const auto mm = markerRe.match(hdr);
            const QString prefix = mm.hasMatch() ? mm.captured(1) : QStringLiteral("- ");
            sections[srcIdx].title = tgtTrim;
            sections[srcIdx].headerLine = prefix + tgtTrim;
            changed = true;
        } else if (tgtIdx != srcIdx) {
            // Move non-empty children from src into tgt; keep src's order intact.
            const QStringList srcItems = nonEmptyChildren(sections[srcIdx].children);
            if (!srcItems.isEmpty()) {
                QStringList keptTgt;
                for (const auto &tl : sections[tgtIdx].children) {
                    if (!isPlaceholderBulletLine(tl)) keptTgt.append(tl);
                }
                while (!keptTgt.isEmpty() && keptTgt.last().trimmed().isEmpty()) keptTgt.removeLast();
                keptTgt.append(srcItems);
                sections[tgtIdx].children = keptTgt;
            }
            sections.removeAt(srcIdx);
            changed = true;
        }
    }

    if (!changed) return body;
    QStringList rebuilt;
    for (const auto &sec : sections) {
        rebuilt.append(sec.headerLine);
        for (const auto &cl : sec.children) rebuilt.append(cl);
    }
    QString result = rebuilt.join(QLatin1Char('\n'));
    while (result.endsWith(QStringLiteral("\n\n"))) result.chop(1);
    if (hadCrlf) result.replace(QLatin1Char('\n'), QStringLiteral("\r\n"));
    if (changedOut) *changedOut = true;
    return result;
}

// Language mirroring metadata so English notes are filled/extracted in concise academic English
// even when UI prompts and study context are Chinese.
struct LanguageProfile {
    QString code;        // "en" | "zh" | "bilingual"
    int latinLetters = 0;
    int cjkChars = 0;
    QString directive;
};

inline LanguageProfile detectNoteLanguage(const QString &title,
                                          const QString &body,
                                          const QString &extra = {}) {
    auto countText = [](const QString &raw, int &latin, int &cjk, int weight) {
        if (raw.isEmpty()) return;
        QString cleaned = raw;
        static const QRegularExpression htmlCommentRe(R"(<!--[\s\S]*?-->)");
        static const QRegularExpression mdImageRe(R"(!\[[^\]]*\]\([^)]*\))");
        static const QRegularExpression mdLinkUrlRe(R"(\]\((?:https?:\/\/|file:\/\/|\.\.\/|assets\/)[^)]*\))");
        static const QRegularExpression urlRe(R"(https?:\/\/\S+)");
        static const QRegularExpression blockMathRe(R"(\$\$[\s\S]*?\$\$)");
        static const QRegularExpression inlineMathRe(R"(\$[^$\n]+\$)");
        static const QRegularExpression fenceMarkerRe(R"(^\s*(?:```+|"""+|:::+).*$)", QRegularExpression::MultilineOption);
        cleaned.remove(htmlCommentRe);
        cleaned.remove(mdImageRe);
        cleaned.remove(mdLinkUrlRe);
        cleaned.remove(urlRe);
        cleaned.remove(blockMathRe);
        cleaned.remove(inlineMathRe);
        cleaned.remove(fenceMarkerRe);
        int localLatin = 0;
        int localCjk = 0;
        for (const QChar ch : cleaned) {
            const ushort u = ch.unicode();
            if ((u >= 0x4E00 && u <= 0x9FFF) || (u >= 0x3400 && u <= 0x4DBF)) {
                ++localCjk;
            } else if ((ch >= QLatin1Char('A') && ch <= QLatin1Char('Z')) ||
                       (ch >= QLatin1Char('a') && ch <= QLatin1Char('z'))) {
                ++localLatin;
            }
        }
        latin += localLatin * weight;
        cjk += localCjk * weight;
    };

    int latin = 0;
    int cjk = 0;
    countText(title, latin, cjk, 2);
    countText(body, latin, cjk, 1);
    if (latin + cjk < 15 && !extra.isEmpty()) {
        countText(extra, latin, cjk, 1);
    }

    LanguageProfile prof;
    prof.latinLetters = latin;
    prof.cjkChars = cjk;

    if ((latin >= 8 && cjk == 0) || (latin >= 24 && cjk * 8 < latin)) {
        prof.code = QStringLiteral("en");
        prof.directive = QStringLiteral(
            "【Language Mirroring / 语言强制约束】Target note/source is in English. "
            "You MUST write ALL generated note bullets, titles, and flashcard Q&A strictly in concise academic English "
            "— NEVER output Chinese note body even though UI instructions are in Chinese. "
            "Only the short rationale field may be brief Chinese (unless the template persona above explicitly demands another language).");
    } else if (cjk >= 6 && latin < cjk * 2) {
        prof.code = QStringLiteral("zh");
        prof.directive = QStringLiteral(
            "【语言镜像】当前笔记以中文为主，请使用精炼中文（可保留标准英文专业术语）撰写。");
    } else {
        prof.code = QStringLiteral("bilingual");
        prof.directive = QStringLiteral(
            "【语言镜像】当前笔记为中英混排，请严格延续原文的中英混排比例与术语风格。");
    }
    return prof;
}

// Parses DeepSeek DSML XML fallback tool calls (`<｜DSML｜calls>...`) emitted inside
// assistant message content (supports both full-width `｜` U+FF5C and ASCII `|`).
inline QJsonArray parseDsmlToolCalls(const QString &rawContent) {
    QJsonArray out;
    if (!rawContent.contains(QLatin1String("DSML"), Qt::CaseInsensitive)) return out;

    static const QRegularExpression invokeRe(
        R"re(<\s*[|｜\s]+DSML[|｜\s]+invoke\s+name\s*=\s*"([^"]+)"[^>]*>([\s\S]*?)<\s*/\s*[|｜\s]+DSML[|｜\s]+invoke\s*>)re",
        QRegularExpression::CaseInsensitiveOption);
    static const QRegularExpression paramRe(
        R"re(<\s*[|｜\s]+DSML[|｜\s]+parameter\s+name\s*=\s*"([^"]+)"(?:\s+string\s*=\s*"(true|false)")?[^>]*>([\s\S]*?)<\s*/\s*[|｜\s]+DSML[|｜\s]+parameter\s*>)re",
        QRegularExpression::CaseInsensitiveOption);

    int seq = 0;
    auto it = invokeRe.globalMatch(rawContent);
    while (it.hasNext()) {
        const auto m = it.next();
        const QString fnName = m.captured(1).trimmed();
        if (fnName.isEmpty()) continue;
        const QString inner = m.captured(2);
        QJsonObject args;
        auto pit = paramRe.globalMatch(inner);
        while (pit.hasNext()) {
            const auto pm = pit.next();
            const QString pName = pm.captured(1).trimmed();
            if (pName.isEmpty()) continue;
            const QString strFlag = pm.captured(2).trimmed().toLower();
            const QString pVal = pm.captured(3).trimmed();
            if (strFlag == QLatin1String("false")) {
                QJsonParseError err{};
                const auto wrapped = QJsonDocument::fromJson((QStringLiteral("[") + pVal + QLatin1Char(']')).toUtf8(), &err);
                if (err.error == QJsonParseError::NoError && wrapped.isArray() && !wrapped.array().isEmpty()) {
                    args.insert(pName, wrapped.array().first());
                    continue;
                }
            }
            args.insert(pName, pVal);
        }
        ++seq;
        out.append(QJsonObject{
            {"id", QStringLiteral("dsml_%1").arg(seq)},
            {"type", QStringLiteral("function")},
            {"function", QJsonObject{
                {"name", fnName},
                {"arguments", QString::fromUtf8(QJsonDocument(args).toJson(QJsonDocument::Compact))}
            }}
        });
    }
    return out;
}

// Removes complete, orphan, and truncated DSML XML blocks so raw markup never leaks to chat UI.
inline QString stripDsmlMarkup(const QString &rawContent) {
    if (!rawContent.contains(QLatin1String("DSML"), Qt::CaseInsensitive)) return rawContent.trimmed();
    QString s = rawContent;
    static const QRegularExpression callsRe(
        R"(<\s*[|｜\s]+DSML[|｜\s]+calls\s*>[\s\S]*?<\s*/\s*[|｜\s]+DSML[|｜\s]+calls\s*>)",
        QRegularExpression::CaseInsensitiveOption);
    static const QRegularExpression invokeRe(
        R"(<\s*[|｜\s]+DSML[|｜\s]+invoke\b[^>]*>[\s\S]*?<\s*/\s*[|｜\s]+DSML[|｜\s]+invoke\s*>)",
        QRegularExpression::CaseInsensitiveOption);
    static const QRegularExpression tailRe(
        R"(<\s*/?\s*[|｜\s]+DSML[\s\S]*$)",
        QRegularExpression::CaseInsensitiveOption);
    s.remove(callsRe);
    s.remove(invokeRe);
    s.remove(tailRe);
    static const QRegularExpression multiBlankRe(R"(\n{3,})");
    s.replace(multiBlankRe, QStringLiteral("\n\n"));
    return s.trimmed();
}

// Normalizes MCQ option arrays/objects and recovers embedded A./B./C./D. options from prompt text
// so quiz cards never render an empty "单选题" shell.
struct NormalizedQuizOptions {
    QString prompt;
    QStringList options;
};

inline QString stripOptionPrefix(const QString &raw) {
    QString s = raw.trimmed();
    static const QRegularExpression prefixRe(R"re(^\s*(?:[A-Ea-e][.、):：\]）]|[（(][A-Ea-e][)）])\s*)re");
    s.remove(prefixRe);
    return s.trimmed();
}

inline NormalizedQuizOptions normalizeQuizOptions(const QJsonObject &qo, const QString &rawPrompt) {
    NormalizedQuizOptions out;
    out.prompt = rawPrompt.trimmed();

    QJsonValue rawVal = qo.value(QStringLiteral("options"));
    if (rawVal.isUndefined() || rawVal.isNull() ||
        (rawVal.isArray() && rawVal.toArray().isEmpty()) ||
        (rawVal.isObject() && rawVal.toObject().isEmpty())) {
        rawVal = qo.value(QStringLiteral("choices"));
    }

    if (rawVal.isArray()) {
        for (const auto &v : rawVal.toArray()) {
            QString item;
            if (v.isString()) item = v.toString();
            else if (v.isObject()) {
                const auto o = v.toObject();
                item = o.value(QStringLiteral("text")).toString();
                if (item.isEmpty()) item = o.value(QStringLiteral("label")).toString();
                if (item.isEmpty()) item = o.value(QStringLiteral("value")).toString();
            }
            item = stripOptionPrefix(item);
            if (!item.isEmpty()) out.options.append(item);
        }
    } else if (rawVal.isObject()) {
        const auto obj = rawVal.toObject();
        QStringList keys = obj.keys();
        std::sort(keys.begin(), keys.end(), [](const QString &a, const QString &b) {
            return a.trimmed().toUpper() < b.trimmed().toUpper();
        });
        for (const auto &k : keys) {
            const QString item = stripOptionPrefix(obj.value(k).toString());
            if (!item.isEmpty()) out.options.append(item);
        }
    }

    if (out.options.size() < 2 && !out.prompt.isEmpty()) {
        static const QRegularExpression lineOptRe(R"re(^\s*([A-Ea-e])[.、):：）]\s*(.+)$)re");
        const QStringList lines = out.prompt.split(QLatin1Char('\n'));
        QStringList extracted;
        QStringList stemLines;
        bool startedOpts = false;
        for (const auto &ln : lines) {
            const auto m = lineOptRe.match(ln);
            if (m.hasMatch()) {
                startedOpts = true;
                const QString txt = m.captured(2).trimmed();
                if (!txt.isEmpty()) extracted.append(txt);
            } else if (!startedOpts) {
                stemLines.append(ln);
            }
        }
        if (extracted.size() >= 2) {
            out.options = extracted;
            const QString cleanedStem = stemLines.join(QLatin1Char('\n')).trimmed();
            if (!cleanedStem.isEmpty()) out.prompt = cleanedStem;
        }
    }

    return out;
}

// Validates AI staged-card Top-2 recommendations against real staged IDs; never emits hallucinations.
inline QVariantList validateKnowledgeTop2(const QString &rawContent, const QStringList &validStagedIds) {
    QVariantList out;
    const auto doc = QJsonDocument::fromJson(stripJsonFences(rawContent).toUtf8());
    if (!doc.isObject()) return out;
    QSet<QString> validSet;
    for (const auto &id : validStagedIds) {
        if (!id.isEmpty()) validSet.insert(id);
    }
    QSet<QString> seen;
    const auto arr = doc.object().value(QStringLiteral("recommendations")).toArray();
    for (const auto &v : arr) {
        if (!v.isObject()) continue;
        const auto o = v.toObject();
        const QString id = o.value(QStringLiteral("id")).toString().trimmed();
        if (id.isEmpty() || !validSet.contains(id) || seen.contains(id)) continue;
        seen.insert(id);
        QString reason = o.value(QStringLiteral("reason")).toString().trimmed();
        if (reason.isEmpty()) reason = o.value(QStringLiteral("relation")).toString().trimmed();
        if (reason.size() > 16) reason = reason.left(16);
        out.append(QVariantMap{
            {"id", id},
            {"reason", reason.isEmpty() ? QStringLiteral("语义相关") : reason},
            {"isAi", true}
        });
        if (out.size() >= 2) break;
    }
    return out;
}

// Validates AI knowledge drop placement against real placed anchor IDs.
inline QVariantMap validateKnowledgePlacement(const QString &rawContent, const QStringList &validAnchorIds) {
    const auto doc = QJsonDocument::fromJson(stripJsonFences(rawContent).toUtf8());
    if (!doc.isObject()) return {};
    const auto obj = doc.object();
    const QString anchorId = obj.value(QStringLiteral("anchorId")).toString().trimmed();
    if (anchorId.isEmpty() || !validAnchorIds.contains(anchorId)) return {};
    QString side = obj.value(QStringLiteral("side")).toString().trimmed().toLower();
    if (side != QLatin1String("right") && side != QLatin1String("below") &&
        side != QLatin1String("left") && side != QLatin1String("above")) {
        side = QStringLiteral("right");
    }
    QString reason = obj.value(QStringLiteral("reason")).toString().trimmed();
    if (reason.size() > 18) reason = reason.left(18);
    return QVariantMap{
        {"anchorId", anchorId},
        {"side", side},
        {"reason", reason.isEmpty() ? QStringLiteral("语义相关") : reason}
    };
}

// Validates AI grill-me Sheet template wizard reply (either next interview question or final draft).
inline QVariantMap validateTemplateGrill(const QString &rawContent) {
    const auto doc = QJsonDocument::fromJson(stripJsonFences(rawContent).toUtf8());
    if (!doc.isObject()) return {{"ok", false}};
    const auto obj = doc.object();
    const bool done = obj.value(QStringLiteral("done")).toBool(false);
    if (done) {
        const auto tplObj = obj.value(QStringLiteral("template")).toObject();
        const QString name = tplObj.value(QStringLiteral("name")).toString().trimmed();
        QVariantList sheets;
        for (const auto &sv : tplObj.value(QStringLiteral("sheets")).toArray()) {
            const QString s = sv.toString().trimmed();
            if (!s.isEmpty()) sheets.append(s);
        }
        if (name.isEmpty() || sheets.isEmpty()) return {{"ok", false}};
        QVariantMap slotPrompts;
        const auto spObj = tplObj.value(QStringLiteral("slotPrompts")).toObject();
        for (auto it = spObj.begin(); it != spObj.end(); ++it) {
            const QString p = it.value().toString().trimmed();
            if (!p.isEmpty()) slotPrompts.insert(it.key().trimmed(), p);
        }
        QVariantList changes;
        for (const auto &cv : obj.value(QStringLiteral("changes")).toArray()) {
            const QString s = cv.toString().trimmed();
            if (!s.isEmpty()) changes.append(s);
            if (changes.size() >= 8) break;
        }
        QVariantList migrations;
        for (const auto &mv : obj.value(QStringLiteral("migrations")).toArray()) {
            if (!mv.isObject()) continue;
            const auto mo = mv.toObject();
            const QString op = mo.value(QStringLiteral("op")).toString().trimmed().toLower();
            const QString source = mo.value(QStringLiteral("source")).toString().trimmed();
            const QString target = mo.value(QStringLiteral("target")).toString().trimmed();
            const QString reason = mo.value(QStringLiteral("reason")).toString().trimmed();
            if (source.isEmpty()) continue;
            if (op != QLatin1String("merge") && op != QLatin1String("rename") && op != QLatin1String("remove_if_empty")) continue;
            if ((op == QLatin1String("merge") || op == QLatin1String("rename")) && target.isEmpty()) continue;
            migrations.append(QVariantMap{
                {"op", op},
                {"source", source},
                {"target", target},
                {"reason", reason}
            });
            if (migrations.size() >= 6) break;
        }
        return QVariantMap{
            {"ok", true},
            {"done", true},
            {"summary", obj.value(QStringLiteral("summary")).toString().trimmed()},
            {"changes", changes},
            {"migrations", migrations},
            {"template", QVariantMap{
                {"name", name},
                {"sheets", sheets},
                {"persona", tplObj.value(QStringLiteral("persona")).toString().trimmed()},
                {"slotPrompts", slotPrompts}
            }}
        };
    }
    const QString q = obj.value(QStringLiteral("question")).toString().trimmed();
    if (q.isEmpty()) return {{"ok", false}};
    QVariantList opts;
    for (const auto &ov : obj.value(QStringLiteral("options")).toArray()) {
        const QString s = ov.toString().trimmed();
        if (!s.isEmpty()) opts.append(s);
        if (opts.size() >= 5) break;
    }
    return QVariantMap{
        {"ok", true},
        {"done", false},
        {"round", obj.value(QStringLiteral("round")).toInt(1)},
        {"totalHint", obj.value(QStringLiteral("totalHint")).toInt(4)},
        {"question", q},
        {"why", obj.value(QStringLiteral("why")).toString().trimmed()},
        {"options", opts}
    };
}

// Validates AI-picked key logical line indices per canvas card:
// - drops unknown card IDs and out-of-range line numbers
// - deduplicates, sorts ascending by original order, caps at 4 lines per card.
inline QVariantMap validateCardKeyLines(const QString &rawContent,
                                        const QHash<QString, QSet<int>> &validLinesByPartId) {
    QVariantMap out;
    const auto doc = QJsonDocument::fromJson(stripJsonFences(rawContent).toUtf8());
    if (!doc.isObject()) return out;
    const auto arr = doc.object().value(QStringLiteral("cards")).toArray();
    for (const auto &v : arr) {
        if (!v.isObject()) continue;
        const auto o = v.toObject();
        const QString id = o.value(QStringLiteral("id")).toString().trimmed();
        if (id.isEmpty() || !validLinesByPartId.contains(id)) continue;
        const auto &validSet = validLinesByPartId.value(id);
        QList<int> picked;
        QSet<int> seen;
        for (const auto &lv : o.value(QStringLiteral("lines")).toArray()) {
            bool ok = false;
            int n = -1;
            if (lv.isDouble()) { n = lv.toInt(-1); ok = true; }
            else if (lv.isString()) { n = lv.toString().trimmed().toInt(&ok); }
            if (!ok || !validSet.contains(n) || seen.contains(n)) continue;
            seen.insert(n);
            picked.append(n);
        }
        std::sort(picked.begin(), picked.end());
        if (picked.size() > 4) picked = picked.mid(0, 4);
        if (!picked.isEmpty()) {
            QVariantList vl;
            for (int n : picked) vl.append(n);
            out.insert(id, vl);
        }
    }
    return out;
}

// Reciprocal Rank Fusion (RRF) for Hybrid RAG: merges FTS5 lexical hits with
// offline ONNX cosine semantic hits while tracking hit source ("hybrid" | "vector" | "fts").
struct HybridHit {
    QString id;
    double score = 0.0;
    QString source; // "hybrid" | "vector" | "fts"
};

inline QVector<HybridHit> fuseHybridRanks(const QStringList &ftsIds,
                                          const QStringList &vecIds,
                                          int topK = 10,
                                          double kConst = 60.0,
                                          double vecWeight = 1.15) {
    QHash<QString, double> scoreMap;
    QHash<QString, bool> inFts;
    QHash<QString, bool> inVec;

    for (int i = 0; i < ftsIds.size(); ++i) {
        const QString id = ftsIds[i].trimmed();
        if (id.isEmpty() || inFts.contains(id)) continue;
        inFts.insert(id, true);
        scoreMap[id] += 1.0 / (kConst + static_cast<double>(i + 1));
    }
    for (int i = 0; i < vecIds.size(); ++i) {
        const QString id = vecIds[i].trimmed();
        if (id.isEmpty() || inVec.contains(id)) continue;
        inVec.insert(id, true);
        scoreMap[id] += vecWeight / (kConst + static_cast<double>(i + 1));
    }

    QVector<HybridHit> merged;
    merged.reserve(scoreMap.size());
    for (auto it = scoreMap.cbegin(); it != scoreMap.cend(); ++it) {
        const bool f = inFts.contains(it.key());
        const bool v = inVec.contains(it.key());
        merged.append({it.key(), it.value(),
                       (f && v) ? QStringLiteral("hybrid") : (v ? QStringLiteral("vector") : QStringLiteral("fts"))});
    }
    std::sort(merged.begin(), merged.end(), [](const HybridHit &a, const HybridHit &b) {
        return a.score > b.score;
    });
    if (topK > 0 && merged.size() > topK) merged.resize(topK);
    return merged;
}

// ============================================================================
// AI Personalization Profile, Built-in Personality Presets & Grill Validator
// ============================================================================

inline QVariantList builtInAiPersonalityPresets() {
    return QVariantList{
        QVariantMap{
            {"id", QStringLiteral("concise_engineer")},
            {"name", QStringLiteral("极简直球")},
            {"tagline", QStringLiteral("结论先行 · 少废话 · 工程术语保留英文")},
            {"temperature", 0.25},
            {"ragCosineThreshold", 0.60},
            {"ragTopK", 3},
            {"wikiLinkPolicy", QStringLiteral("restrained")},
            {"pdfCitePolicy", QStringLiteral("core")},
            {"verbosity", QStringLiteral("concise")},
            {"languagePolicy", QStringLiteral("zh_en_terms")},
            {"customRules", QVariantList{
                QStringLiteral("先给核心结论与关键机制，跳过客套开场"),
                QStringLiteral("专业名词保留英文原文，解释用简练中文")
            }}
        },
        QVariantMap{
            {"id", QStringLiteral("deep_derivation")},
            {"name", QStringLiteral("硬核推演")},
            {"tagline", QStringLiteral("先物理直觉再逐步推导 · 边界条件严密")},
            {"temperature", 0.20},
            {"ragCosineThreshold", 0.56},
            {"ragTopK", 4},
            {"wikiLinkPolicy", QStringLiteral("restrained")},
            {"pdfCitePolicy", QStringLiteral("core")},
            {"verbosity", QStringLiteral("deep")},
            {"languagePolicy", QStringLiteral("mirror")},
            {"customRules", QVariantList{
                QStringLiteral("先给物理/工程直觉再逐步推导，绝不跳步"),
                QStringLiteral("明确标出公式成立条件、单位与边界情况")
            }}
        },
        QVariantMap{
            {"id", QStringLiteral("socratic_coach")},
            {"name", QStringLiteral("苏格拉底导师")},
            {"tagline", QStringLiteral("启发式提问 · 主动回忆 · 暴露盲区")},
            {"temperature", 0.45},
            {"ragCosineThreshold", 0.55},
            {"ragTopK", 4},
            {"wikiLinkPolicy", QStringLiteral("active")},
            {"pdfCitePolicy", QStringLiteral("core")},
            {"verbosity", QStringLiteral("balanced")},
            {"languagePolicy", QStringLiteral("mirror")},
            {"customRules", QVariantList{
                QStringLiteral("讲完核心要点后抛出 1 个直击易错点的追问"),
                QStringLiteral("鼓励主动回忆，帮助暴露概念混淆")
            }}
        },
        QVariantMap{
            {"id", QStringLiteral("exam_sprint")},
            {"name", QStringLiteral("考前冲刺")},
            {"tagline", QStringLiteral("高频考点 · 易混对比 · 陷阱清单")},
            {"temperature", 0.20},
            {"ragCosineThreshold", 0.52},
            {"ragTopK", 5},
            {"wikiLinkPolicy", QStringLiteral("active")},
            {"pdfCitePolicy", QStringLiteral("core")},
            {"verbosity", QStringLiteral("concise")},
            {"languagePolicy", QStringLiteral("zh_en_terms")},
            {"customRules", QVariantList{
                QStringLiteral("聚焦高频考点、易混淆对比与典型陷阱"),
                QStringLiteral("优先使用对比清单与精简表格呈现")
            }}
        },
        QVariantMap{
            {"id", QStringLiteral("zero_noise")},
            {"name", QStringLiteral("纯粹通识")},
            {"tagline", QStringLiteral("关闭主动检索与标号 · 纯净直答")},
            {"temperature", 0.40},
            {"ragCosineThreshold", 0.70},
            {"ragTopK", 0},
            {"wikiLinkPolicy", QStringLiteral("off")},
            {"pdfCitePolicy", QStringLiteral("off")},
            {"verbosity", QStringLiteral("balanced")},
            {"languagePolicy", QStringLiteral("mirror")},
            {"customRules", QVariantList{
                QStringLiteral("纯通用问答，不强行关联笔记库与 PDF，专注直接解释问题")
            }}
        }
    };
}

inline QVariantMap findAiPersonalityPreset(const QString &presetId) {
    const QString key = presetId.trimmed();
    if (key.isEmpty()) return {};
    for (const auto &v : builtInAiPersonalityPresets()) {
        const auto m = v.toMap();
        if (m.value(QStringLiteral("id")).toString() == key) return m;
    }
    return {};
}

inline QVariantMap defaultAiProfile() {
    return QVariantMap{
        {"presetId", QStringLiteral("custom")},
        {"temperature", 0.35},
        {"ragCosineThreshold", 0.56},
        {"ragTopK", 4},
        {"wikiLinkPolicy", QStringLiteral("restrained")},
        {"pdfCitePolicy", QStringLiteral("core")},
        {"verbosity", QStringLiteral("balanced")},
        {"languagePolicy", QStringLiteral("mirror")},
        {"customRules", QVariantList{}}
    };
}

inline QVariantMap sanitizeAiProfile(const QVariantMap &raw, const QVariantMap &fallback = defaultAiProfile()) {
    QVariantMap out = fallback;
    auto pickEnum = [](const QVariant &v, const QStringList &allowed, const QString &fb) {
        const QString s = v.toString().trimmed().toLower();
        return allowed.contains(s) ? s : fb;
    };
    const QString pid = raw.contains(QStringLiteral("presetId"))
        ? raw.value(QStringLiteral("presetId")).toString().trimmed()
        : out.value(QStringLiteral("presetId")).toString();
    out["presetId"] = (pid == QLatin1String("custom") || !findAiPersonalityPreset(pid).isEmpty())
        ? pid : QStringLiteral("custom");

    bool ok = false;
    if (raw.contains(QStringLiteral("temperature"))) {
        const double t = raw.value(QStringLiteral("temperature")).toDouble(&ok);
        if (ok) out["temperature"] = std::round(std::clamp(t, 0.0, 0.9) * 100.0) / 100.0;
    }
    if (raw.contains(QStringLiteral("ragCosineThreshold"))) {
        const double c = raw.value(QStringLiteral("ragCosineThreshold")).toDouble(&ok);
        if (ok) out["ragCosineThreshold"] = std::round(std::clamp(c, 0.40, 0.75) * 100.0) / 100.0;
    }
    if (raw.contains(QStringLiteral("ragTopK"))) {
        const int k = raw.value(QStringLiteral("ragTopK")).toInt(&ok);
        if (ok) out["ragTopK"] = std::clamp(k, 0, 8);
    }
    if (raw.contains(QStringLiteral("wikiLinkPolicy"))) {
        out["wikiLinkPolicy"] = pickEnum(raw.value(QStringLiteral("wikiLinkPolicy")),
            {QStringLiteral("off"), QStringLiteral("restrained"), QStringLiteral("active")},
            out.value(QStringLiteral("wikiLinkPolicy")).toString());
    }
    if (raw.contains(QStringLiteral("pdfCitePolicy"))) {
        out["pdfCitePolicy"] = pickEnum(raw.value(QStringLiteral("pdfCitePolicy")),
            {QStringLiteral("off"), QStringLiteral("core"), QStringLiteral("detailed")},
            out.value(QStringLiteral("pdfCitePolicy")).toString());
    }
    if (raw.contains(QStringLiteral("verbosity"))) {
        out["verbosity"] = pickEnum(raw.value(QStringLiteral("verbosity")),
            {QStringLiteral("concise"), QStringLiteral("balanced"), QStringLiteral("deep")},
            out.value(QStringLiteral("verbosity")).toString());
    }
    if (raw.contains(QStringLiteral("languagePolicy"))) {
        out["languagePolicy"] = pickEnum(raw.value(QStringLiteral("languagePolicy")),
            {QStringLiteral("mirror"), QStringLiteral("zh_en_terms"), QStringLiteral("en_only")},
            out.value(QStringLiteral("languagePolicy")).toString());
    }
    if (raw.contains(QStringLiteral("customRules"))) {
        QVariantList rules;
        QSet<QString> seen;
        const auto srcRules = raw.value(QStringLiteral("customRules")).toList();
        for (const auto &rv : srcRules) {
            const QString s = rv.toString().trimmed();
            if (s.isEmpty()) continue;
            const QString low = s.toLower();
            if (seen.contains(low)) continue;
            seen.insert(low);
            rules.append(s.left(120));
            if (rules.size() >= 12) break;
        }
        out["customRules"] = rules;
    }
    return out;
}

inline QVariantMap mergeAiProfilePatch(const QVariantMap &base, const QVariantMap &patch) {
    QVariantMap working = sanitizeAiProfile(base);
    if (patch.contains(QStringLiteral("presetId"))) {
        const QString pid = patch.value(QStringLiteral("presetId")).toString().trimmed();
        const QVariantMap preset = findAiPersonalityPreset(pid);
        if (!preset.isEmpty()) {
            working = sanitizeAiProfile(preset, working);
            working["presetId"] = pid;
        }
    }
    working = sanitizeAiProfile(patch, working);

    QStringList rules;
    QSet<QString> seen;
    for (const auto &rv : working.value(QStringLiteral("customRules")).toList()) {
        const QString s = rv.toString().trimmed();
        if (!s.isEmpty() && !seen.contains(s.toLower())) {
            seen.insert(s.toLower());
            rules.append(s);
        }
    }
    if (patch.contains(QStringLiteral("removeRules"))) {
        for (const auto &rv : patch.value(QStringLiteral("removeRules")).toList()) {
            const QString needle = rv.toString().trimmed().toLower();
            if (needle.isEmpty()) continue;
            QStringList kept;
            for (const auto &r : rules) {
                if (!r.toLower().contains(needle)) kept.append(r);
                else seen.remove(r.toLower());
            }
            rules = kept;
        }
    }
    if (patch.contains(QStringLiteral("addRules"))) {
        for (const auto &rv : patch.value(QStringLiteral("addRules")).toList()) {
            const QString s = rv.toString().trimmed().left(120);
            if (!s.isEmpty() && !seen.contains(s.toLower()) && rules.size() < 12) {
                seen.insert(s.toLower());
                rules.append(s);
            }
        }
    }
    QVariantList outRules;
    for (const auto &r : rules) outRules.append(r);
    working["customRules"] = outRules;
    return working;
}

inline QStringList describeAiProfileDiff(const QVariantMap &before, const QVariantMap &after, const QVariantMap &patch) {
    QStringList labels;
    auto linkLbl = [](const QString &k) {
        return k == QLatin1String("off") ? QStringLiteral("关闭")
            : k == QLatin1String("active") ? QStringLiteral("积极关联") : QStringLiteral("仅关键处");
    };
    auto pdfLbl = [](const QString &k) {
        return k == QLatin1String("off") ? QStringLiteral("关闭")
            : k == QLatin1String("detailed") ? QStringLiteral("详细标注") : QStringLiteral("仅核心 1–3 处");
    };
    auto verbLbl = [](const QString &k) {
        return k == QLatin1String("concise") ? QStringLiteral("精炼要点")
            : k == QLatin1String("deep") ? QStringLiteral("深度推导") : QStringLiteral("适中");
    };
    auto langLbl = [](const QString &k) {
        return k == QLatin1String("zh_en_terms") ? QStringLiteral("中文+英文术语")
            : k == QLatin1String("en_only") ? QStringLiteral("全英文") : QStringLiteral("镜像笔记语言");
    };

    const QString bPreset = before.value(QStringLiteral("presetId")).toString();
    const QString aPreset = after.value(QStringLiteral("presetId")).toString();
    if (bPreset != aPreset && aPreset != QLatin1String("custom")) {
        const auto p = findAiPersonalityPreset(aPreset);
        if (!p.isEmpty()) labels << QStringLiteral("性格模板 → %1").arg(p.value("name").toString());
    }
    const double bTemp = before.value("temperature").toDouble(), aTemp = after.value("temperature").toDouble();
    if (std::abs(bTemp - aTemp) > 0.005) {
        labels << QStringLiteral("创造温度 %1 → %2").arg(bTemp, 0, 'f', 2).arg(aTemp, 0, 'f', 2);
    }
    const double bCos = before.value("ragCosineThreshold").toDouble(), aCos = after.value("ragCosineThreshold").toDouble();
    if (std::abs(bCos - aCos) > 0.005) {
        labels << QStringLiteral("相似度门槛 %1 → %2").arg(bCos, 0, 'f', 2).arg(aCos, 0, 'f', 2);
    }
    const int bTop = before.value("ragTopK").toInt(), aTop = after.value("ragTopK").toInt();
    if (bTop != aTop) {
        labels << QStringLiteral("RAG 召回上限 %1 → %2").arg(bTop).arg(aTop);
    }
    if (before.value("wikiLinkPolicy").toString() != after.value("wikiLinkPolicy").toString()) {
        labels << QStringLiteral("双链克制度 → %1").arg(linkLbl(after.value("wikiLinkPolicy").toString()));
    }
    if (before.value("pdfCitePolicy").toString() != after.value("pdfCitePolicy").toString()) {
        labels << QStringLiteral("PDF 标号密度 → %1").arg(pdfLbl(after.value("pdfCitePolicy").toString()));
    }
    if (before.value("verbosity").toString() != after.value("verbosity").toString()) {
        labels << QStringLiteral("表达篇幅 → %1").arg(verbLbl(after.value("verbosity").toString()));
    }
    if (before.value("languagePolicy").toString() != after.value("languagePolicy").toString()) {
        labels << QStringLiteral("语言策略 → %1").arg(langLbl(after.value("languagePolicy").toString()));
    }
    for (const auto &rv : patch.value(QStringLiteral("addRules")).toList()) {
        const QString s = rv.toString().trimmed();
        if (!s.isEmpty()) labels << QStringLiteral("新增准则：%1").arg(s.left(32));
    }
    for (const auto &rv : patch.value(QStringLiteral("removeRules")).toList()) {
        const QString s = rv.toString().trimmed();
        if (!s.isEmpty()) labels << QStringLiteral("移除准则：%1").arg(s.left(28));
    }
    return labels;
}

inline QVariantMap validateProfileGrill(const QString &rawContent) {
    const auto doc = QJsonDocument::fromJson(stripJsonFences(rawContent).toUtf8());
    if (!doc.isObject()) return {{"ok", false}};
    const auto obj = doc.object();
    const bool done = obj.value(QStringLiteral("done")).toBool(false);
    if (done) {
        const auto profObj = obj.value(QStringLiteral("profile")).toObject();
        QVariantMap rawProf = profObj.toVariantMap();
        QVariantMap cleanProf = defaultAiProfile();
        const QString presetId = rawProf.value(QStringLiteral("presetId")).toString().trimmed();
        const auto preset = findAiPersonalityPreset(presetId);
        if (!preset.isEmpty()) cleanProf = sanitizeAiProfile(preset, cleanProf);
        cleanProf = sanitizeAiProfile(rawProf, cleanProf);
        return QVariantMap{
            {"ok", true},
            {"done", true},
            {"summary", obj.value(QStringLiteral("summary")).toString().trimmed()},
            {"profile", cleanProf}
        };
    }
    const QString q = obj.value(QStringLiteral("question")).toString().trimmed();
    if (q.isEmpty()) return {{"ok", false}};
    QVariantList opts;
    for (const auto &ov : obj.value(QStringLiteral("options")).toArray()) {
        const QString s = ov.toString().trimmed();
        if (!s.isEmpty()) opts.append(s);
        if (opts.size() >= 5) break;
    }
    return QVariantMap{
        {"ok", true},
        {"done", false},
        {"round", obj.value(QStringLiteral("round")).toInt(1)},
        {"totalHint", obj.value(QStringLiteral("totalHint")).toInt(4)},
        {"question", q},
        {"why", obj.value(QStringLiteral("why")).toString().trimmed()},
        {"options", opts}
    };
}

// ============================================================================
// Multi-Provider OpenAI-Compatible Catalog & Local Endpoint Detection
// ============================================================================

inline bool isLocalAiEndpoint(const QString &baseUrl) {
    const QString low = baseUrl.trimmed().toLower();
    return low.contains(QStringLiteral("://localhost")) ||
           low.contains(QStringLiteral("://127.0.0.1")) ||
           low.contains(QStringLiteral("://[::1]")) ||
           low.contains(QStringLiteral("://::1"));
}

inline QVariantList builtInAiProviders() {
    return QVariantList{
        QVariantMap{
            {"id", QStringLiteral("deepseek")},
            {"name", QStringLiteral("DeepSeek")},
            {"baseUrl", QStringLiteral("https://api.deepseek.com/v1")},
            {"models", QVariantList{QStringLiteral("deepseek-chat"), QStringLiteral("deepseek-reasoner")}},
            {"requiresKey", true},
            {"hint", QStringLiteral("官方 DeepSeek API（支持前缀缓存与 Reasoner）")}
        },
        QVariantMap{
            {"id", QStringLiteral("openai")},
            {"name", QStringLiteral("OpenAI")},
            {"baseUrl", QStringLiteral("https://api.openai.com/v1")},
            {"models", QVariantList{QStringLiteral("gpt-4o-mini"), QStringLiteral("gpt-4o"), QStringLiteral("o4-mini")}},
            {"requiresKey", true},
            {"hint", QStringLiteral("OpenAI 官方接口")}
        },
        QVariantMap{
            {"id", QStringLiteral("gemini")},
            {"name", QStringLiteral("Gemini")},
            {"baseUrl", QStringLiteral("https://generativelanguage.googleapis.com/v1beta/openai")},
            {"models", QVariantList{QStringLiteral("gemini-2.5-flash"), QStringLiteral("gemini-2.5-pro")}},
            {"requiresKey", true},
            {"hint", QStringLiteral("Google Gemini OpenAI 兼容接口")}
        },
        QVariantMap{
            {"id", QStringLiteral("qwen")},
            {"name", QStringLiteral("通义千问")},
            {"baseUrl", QStringLiteral("https://dashscope.aliyuncs.com/compatible-mode/v1")},
            {"models", QVariantList{QStringLiteral("qwen-plus"), QStringLiteral("qwen-max"), QStringLiteral("qwen-turbo")}},
            {"requiresKey", true},
            {"hint", QStringLiteral("阿里云百炼 OpenAI 兼容接口")}
        },
        QVariantMap{
            {"id", QStringLiteral("kimi")},
            {"name", QStringLiteral("Kimi")},
            {"baseUrl", QStringLiteral("https://api.moonshot.cn/v1")},
            {"models", QVariantList{QStringLiteral("kimi-k2-0711-preview"), QStringLiteral("moonshot-v1-8k")}},
            {"requiresKey", true},
            {"hint", QStringLiteral("月之暗面 Moonshot API")}
        },
        QVariantMap{
            {"id", QStringLiteral("zhipu")},
            {"name", QStringLiteral("智谱 GLM")},
            {"baseUrl", QStringLiteral("https://open.bigmodel.cn/api/paas/v4")},
            {"models", QVariantList{QStringLiteral("glm-4-plus"), QStringLiteral("glm-4-flash")}},
            {"requiresKey", true},
            {"hint", QStringLiteral("智谱清言开放平台 API")}
        },
        QVariantMap{
            {"id", QStringLiteral("siliconflow")},
            {"name", QStringLiteral("硅基流动")},
            {"baseUrl", QStringLiteral("https://api.siliconflow.cn/v1")},
            {"models", QVariantList{QStringLiteral("deepseek-ai/DeepSeek-V3"), QStringLiteral("deepseek-ai/DeepSeek-R1"), QStringLiteral("Qwen/Qwen2.5-72B-Instruct")}},
            {"requiresKey", true},
            {"hint", QStringLiteral("SiliconFlow 国内聚合高速通道")}
        },
        QVariantMap{
            {"id", QStringLiteral("openrouter")},
            {"name", QStringLiteral("OpenRouter")},
            {"baseUrl", QStringLiteral("https://openrouter.ai/api/v1")},
            {"models", QVariantList{QStringLiteral("deepseek/deepseek-chat-v3-0324"), QStringLiteral("anthropic/claude-3.7-sonnet"), QStringLiteral("openai/gpt-4o-mini")}},
            {"requiresKey", true},
            {"hint", QStringLiteral("聚合海外主流模型（Claude / GPT / DeepSeek）")}
        },
        QVariantMap{
            {"id", QStringLiteral("ollama")},
            {"name", QStringLiteral("本地 Ollama")},
            {"baseUrl", QStringLiteral("http://127.0.0.1:11434/v1")},
            {"models", QVariantList{QStringLiteral("qwen2.5:7b"), QStringLiteral("deepseek-r1:8b"), QStringLiteral("llama3.1:8b")}},
            {"requiresKey", false},
            {"hint", QStringLiteral("完全本地运行，无需 API Key（亦兼容 LM Studio）")}
        },
        QVariantMap{
            {"id", QStringLiteral("custom")},
            {"name", QStringLiteral("自定义兼容")},
            {"baseUrl", QString()},
            {"models", QVariantList{}},
            {"requiresKey", true},
            {"hint", QStringLiteral("任意 OpenAI /chat/completions 兼容中转站或私有部署")}
        }
    };
}

inline QString detectAiProviderId(const QString &baseUrl) {
    const QString low = baseUrl.trimmed().toLower();
    if (low.contains(QStringLiteral("deepseek.com"))) return QStringLiteral("deepseek");
    if (low.contains(QStringLiteral("openai.com"))) return QStringLiteral("openai");
    if (low.contains(QStringLiteral("generativelanguage.googleapis.com"))) return QStringLiteral("gemini");
    if (low.contains(QStringLiteral("dashscope.aliyuncs.com"))) return QStringLiteral("qwen");
    if (low.contains(QStringLiteral("moonshot.cn"))) return QStringLiteral("kimi");
    if (low.contains(QStringLiteral("bigmodel.cn"))) return QStringLiteral("zhipu");
    if (low.contains(QStringLiteral("siliconflow.cn"))) return QStringLiteral("siliconflow");
    if (low.contains(QStringLiteral("openrouter.ai"))) return QStringLiteral("openrouter");
    if (isLocalAiEndpoint(low)) return QStringLiteral("ollama");
    return QStringLiteral("custom");
}

} // namespace folio::ai
