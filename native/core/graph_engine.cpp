#include "graph_engine.h"
#include <QRegularExpression>
#include <QVariantMap>
#include <algorithm>
#include <cmath>
#include <limits>
#include <numeric>
#include <queue>
#include <unordered_map>
#include <unordered_set>

namespace folio {

namespace {
constexpr float kPi = 3.14159265358979323846f;
constexpr float kGoldenAngle = 2.39996322972865332f;
constexpr float kFocusRingStep = 135.0f;

float estimateLabelWidth(const QString &label) {
    float w = 0.0f;
    const int n = std::min<int>(label.size(), 28);
    for (int i = 0; i < n; ++i) {
        w += label.at(i).unicode() > 127 ? 12.2f : 6.9f;
    }
    if (label.size() > 28) w += 12.0f;
    return std::clamp(w, 28.0f, 172.0f);
}

uint8_t edgeKindCode(const QString &kind) {
    if (kind == QLatin1String("wiki")) return 1;
    if (kind == QLatin1String("hierarchy")) return 2;
    if (kind == QLatin1String("derive")) return 3;
    if (kind == QLatin1String("compare")) return 4;
    return 0;
}

void registerName(QHash<QString, int> &byName, const QString &raw, int idx) {
    const QString s = raw.trimmed();
    if (s.isEmpty()) return;
    const QString kl = s.toLower();
    if (!byName.contains(kl)) byName.insert(kl, idx);

    if (s.contains(QLatin1String("[["))) {
        static const QRegularExpression innerLink(R"(\[\[([^|#\]\n]+)(?:[|#][^\]\n]*)?\]\])");
        QString cleaned = s;
        cleaned.replace(innerLink, QStringLiteral("\\1"));
        cleaned = cleaned.trimmed().toLower();
        if (!cleaned.isEmpty() && !byName.contains(cleaned)) byName.insert(cleaned, idx);
    }

    static const QRegularExpression parenRe(QString::fromUtf8(R"(^([^(\xEF\xBC\x88]+?)\s*[(\xEF\xBC\x88]\s*([^)\xEF\xBC\x89]+?)\s*[)\xEF\xBC\x89]\s*$)"));
    const auto pm = parenRe.match(s);
    if (pm.hasMatch()) {
        const QString base = pm.captured(1).trimmed().toLower();
        const QString alias = pm.captured(2).trimmed().toLower();
        if (!base.isEmpty() && !byName.contains(base)) byName.insert(base, idx);
        if (!alias.isEmpty() && !byName.contains(alias)) byName.insert(alias, idx);
    }
}

QString canonicalPairKey(const QString &a, const QString &b) {
    return (a <= b) ? (a + QLatin1Char('|') + b) : (b + QLatin1Char('|') + a);
}

bool detectShellBody(const QString &body) {
    if (body.trimmed().isEmpty()) return true;
    static const QRegularExpression commentRe(R"(<!--[\s\S]*?-->)");
    static const QRegularExpression imgRe(R"(!\[[^\]]*\]\([^)]*\))");
    static const QRegularExpression sheetHdrRe(
        R"(^\s*[-*+]\s*(define|describe|component|pro&con|explain|use|extral|extra|定义|描述|组成|优缺点|解释|应用|扩展)\s*[:：]?\s*$)",
        QRegularExpression::CaseInsensitiveOption);
    static const QRegularExpression bulletLeadRe(R"(^\s*[-*+]\s*)");
    QString clean = body;
    clean.remove(commentRe);
    // Keep image notes as substantive content (only strip pure comment anchors).
    if (imgRe.match(clean).hasMatch()) return false;
    const QStringList lines = clean.split(QLatin1Char('\n'));
    int nonWsChars = 0;
    for (const QString &ln : lines) {
        const QString t = ln.trimmed();
        if (t.isEmpty() || t == QLatin1String("-")) continue;
        if (sheetHdrRe.match(t).hasMatch()) continue;
        QString s = t;
        s.remove(bulletLeadRe);
        for (const QChar &ch : s) {
            if (!ch.isSpace()) ++nonWsChars;
        }
        if (nonWsChars >= 12) return false;
    }
    return nonWsChars < 12;
}

float dotNorm(const std::vector<float> &a, const std::vector<float> &b) {
    const size_t n = std::min(a.size(), b.size());
    float acc = 0.0f;
    for (size_t i = 0; i < n; ++i) acc += a[i] * b[i];
    return acc;
}
} // namespace

int GraphEngine::indexOf(const QString &id) const {
    return m_byId.value(id, -1);
}

bool GraphEngine::setData(const QVariantList &items, const QVariantList &links) {
    // Save surviving positions & pin state across data refreshes.
    struct SavedPos { float x, y, vx, vy, fx, fy; bool pinned; };
    QHash<QString, SavedPos> saved;
    saved.reserve(static_cast<int>(m_nodes.size()));
    for (const auto &nd : m_nodes) {
        saved.insert(nd.id, {nd.x, nd.y, nd.vx, nd.vy, nd.fx, nd.fy, nd.pinned});
    }
    const bool hadNodes = !m_nodes.empty();

    std::vector<GraphNode> nextNodes;
    nextNodes.reserve(static_cast<size_t>(items.size()));
    QHash<QString, int> nextById;
    QHash<QString, int> bySid;
    QHash<QString, int> byName;
    nextById.reserve(static_cast<int>(items.size()));
    bySid.reserve(static_cast<int>(items.size()));
    byName.reserve(static_cast<int>(items.size()) * 2);

    struct MemberMeta { QString body; QStringList compareTargets; };
    std::vector<MemberMeta> metas;
    metas.reserve(static_cast<size_t>(items.size()));

    for (const auto &v : items) {
        const auto m = v.toMap();
        const QString id = m.value("id").toString();
        if (id.isEmpty() || nextById.contains(id)) continue;
        const int idx = static_cast<int>(nextNodes.size());
        GraphNode nd;
        nd.id = id;
        nd.sid = m.value("sid").toString();
        nd.docId = m.value("docId").toString();
        const QString pTitle = m.value("placementTitle").toString().trimmed();
        const QString title = m.value("title").toString().trimmed();
        nd.label = !pTitle.isEmpty() ? pTitle : (!title.isEmpty() ? title : QStringLiteral("未命名"));
        nd.colorKey = m.value("color", QStringLiteral("blue")).toString();
        nd.labelWidth = estimateLabelWidth(nd.label);

        auto sit = saved.constFind(id);
        if (sit != saved.constEnd()) {
            nd.x = sit->x;
            nd.y = sit->y;
            nd.vx = sit->vx;
            nd.vy = sit->vy;
            nd.fx = sit->fx;
            nd.fy = sit->fy;
            nd.pinned = sit->pinned;
        }

        nextById.insert(id, idx);
        if (!nd.sid.isEmpty() && !bySid.contains(nd.sid)) bySid.insert(nd.sid, idx);
        registerName(byName, title, idx);
        registerName(byName, pTitle, idx);
        for (const auto &a : m.value("aliases").toList()) registerName(byName, a.toString(), idx);
        for (const auto &c : m.value("concepts").toList()) registerName(byName, c.toString(), idx);

        MemberMeta mm;
        mm.body = m.value("body").toString();
        nd.isShell = detectShellBody(mm.body);
        nd.doubtCount = static_cast<int>(mm.body.count(QLatin1String("??")));
        if (nd.doubtCount > 0) nd.weakness = 0.35f;
        for (const auto &ct : m.value("compareTargets").toList()) {
            const QString s = ct.toString().trimmed();
            if (!s.isEmpty()) mm.compareTargets.push_back(s);
        }
        nextNodes.push_back(std::move(nd));
        metas.push_back(std::move(mm));
    }

    const int n = static_cast<int>(nextNodes.size());
    std::vector<GraphEdge> nextEdges;
    std::unordered_map<uint64_t, size_t> seen;
    seen.reserve(static_cast<size_t>(links.size() + n));

    auto addEdge = [&](int a, int b, uint8_t kind) {
        if (a < 0 || b < 0 || a >= n || b >= n || a == b) return;
        const int lo = std::min(a, b);
        const int hi = std::max(a, b);
        const uint64_t key = (static_cast<uint64_t>(lo) << 32) | static_cast<uint32_t>(hi);
        auto it = seen.find(key);
        if (it != seen.end()) {
            auto &e = nextEdges[it->second];
            if (e.kind == 1 && kind != 1) {
                e.kind = kind;
                e.from = a;
                e.to = b;
            }
            return;
        }
        seen.emplace(key, nextEdges.size());
        nextEdges.push_back({lo, hi, a, b, kind});
    };

    for (const auto &lv : links) {
        const auto lm = lv.toMap();
        const int a = bySid.value(lm.value("a").toString(), -1);
        const int b = bySid.value(lm.value("b").toString(), -1);
        addEdge(a, b, edgeKindCode(lm.value("kind").toString()));
    }

    static const QRegularExpression wikiRe(R"(\[\[([^|#\]\n]+)(?:[|#][^\]\n]*)?\]\])");
    for (int i = 0; i < n; ++i) {
        const auto &mm = metas[static_cast<size_t>(i)];
        if (mm.body.contains(QLatin1String("[["))) {
            auto it = wikiRe.globalMatch(mm.body);
            while (it.hasNext()) {
                const auto m = it.next();
                const int target = byName.value(m.captured(1).trimmed().toLower(), -1);
                if (target >= 0 && target != i) addEdge(i, target, 1);
            }
        }
        for (const auto &sid : mm.compareTargets) {
            const int target = bySid.value(sid, -1);
            if (target >= 0 && target != i) addEdge(i, target, 4);
        }
    }

    std::vector<std::vector<int>> nextAdj(static_cast<size_t>(n));
    for (const auto &e : nextEdges) {
        nextNodes[static_cast<size_t>(e.a)].degree++;
        nextNodes[static_cast<size_t>(e.b)].degree++;
        nextAdj[static_cast<size_t>(e.a)].push_back(e.b);
        nextAdj[static_cast<size_t>(e.b)].push_back(e.a);
    }

    QString sig;
    sig.reserve(n * 8 + static_cast<int>(nextEdges.size()) * 10);
    for (const auto &nd : nextNodes) sig += nd.id + QChar(',');
    sig += QChar('#');
    for (const auto &e : nextEdges) {
        sig += QString::number(e.a) + QChar('-') + QString::number(e.b) + QChar(':') + QString::number(e.kind) + QChar(',');
    }
    const bool structural = (sig != m_lastStructSig);
    m_lastStructSig = sig;

    m_nodes = std::move(nextNodes);
    m_edges = std::move(nextEdges);
    m_adj = std::move(nextAdj);
    m_byId = std::move(nextById);
    clearSemantics();
    m_shellR = std::max(220.0f, 42.0f * std::sqrt(std::max(1.0f, static_cast<float>(n))));

    bool anyNew = false;
    const float coreR = std::max(95.0f, m_shellR * 0.62f);
    int connCount = 0, isoCount = 0;
    for (const auto &nd : m_nodes) {
        if (nd.degree > 0) connCount++;
        else isoCount++;
    }
    int ck = 0, ik = 0;
    for (auto &nd : m_nodes) {
        const bool existed = saved.contains(nd.id);
        if (nd.degree > 0) {
            if (!existed) {
                const float ang = static_cast<float>(ck) * kGoldenAngle;
                const float rr = coreR * std::sqrt((static_cast<float>(ck) + 0.5f) / std::max(1, connCount));
                nd.x = std::cos(ang) * rr;
                nd.y = std::sin(ang) * rr;
                anyNew = true;
            }
            ck++;
        } else {
            if (!existed) {
                const float ang = (2.0f * kPi * static_cast<float>(ik)) / std::max(1, isoCount) - kPi * 0.5f;
                const float ringScale = 0.88f + 0.18f * std::fmod(static_cast<float>(ik) * 0.618034f, 1.0f);
                nd.x = std::cos(ang) * m_shellR * ringScale;
                nd.y = std::sin(ang) * m_shellR * ringScale;
                anyNew = true;
            }
            ik++;
        }
    }

    rebuildFocus();
    if (!hadNodes && n > 0) {
        m_alpha = 1.0f;
        warmUp(std::min(160, 80 + n / 2));
        m_alpha = 0.0f;
    } else if (structural || anyNew) {
        m_alpha = std::max(m_alpha, 0.35f);
    }
    return structural;
}

void GraphEngine::clearSemantics() {
    m_hasEmbeddings = false;
    m_softSprings.clear();
    m_ghostEdgesByNode.assign(m_nodes.size(), {});
    m_bridgesByNode.assign(m_nodes.size(), {});
    m_clusters.clear();
    for (auto &nd : m_nodes) {
        nd.clusterId = -1;
        nd.bridgeCount = 0;
        nd.hasSoftAnchor = false;
        nd.hasHighSimOrphan = false;
        nd.isGhostTarget = false;
    }
}

void GraphEngine::setSoftClusterEnabled(bool enabled) {
    if (m_softClusterEnabled == enabled) return;
    m_softClusterEnabled = enabled;
    if (m_hasEmbeddings && !m_focusActive) {
        m_alpha = std::max(m_alpha, 0.45f);
    }
}

void GraphEngine::setIncludeFocusGhosts(bool enabled) {
    if (m_includeFocusGhosts == enabled) return;
    m_includeFocusGhosts = enabled;
    if (m_focusActive) {
        rebuildFocus();
        m_alpha = std::max(m_alpha, 0.4f);
        warmUp(32);
        collideBoxes(0.75f);
        m_alpha = 0.0f;
    }
}

const std::vector<GraphGhostEdge> &GraphEngine::ghostEdgesFor(int nodeIdx) const {
    static const std::vector<GraphGhostEdge> kEmpty;
    if (nodeIdx < 0 || nodeIdx >= static_cast<int>(m_ghostEdgesByNode.size())) return kEmpty;
    return m_ghostEdgesByNode[static_cast<size_t>(nodeIdx)];
}

const std::vector<GraphBridgeTarget> &GraphEngine::bridgesFor(int nodeIdx) const {
    static const std::vector<GraphBridgeTarget> kEmpty;
    if (nodeIdx < 0 || nodeIdx >= static_cast<int>(m_bridgesByNode.size())) return kEmpty;
    return m_bridgesByNode[static_cast<size_t>(nodeIdx)];
}

int GraphEngine::shellCount() const {
    int c = 0;
    for (const auto &nd : m_nodes) if (nd.isShell) ++c;
    return c;
}

int GraphEngine::weakCount() const {
    int c = 0;
    for (const auto &nd : m_nodes) if (nd.weakness > 0.2f || nd.doubtCount > 0) ++c;
    return c;
}

int GraphEngine::bridgeNodeCount() const {
    int c = 0;
    for (const auto &nd : m_nodes) if (nd.bridgeCount > 0) ++c;
    return c;
}

void GraphEngine::setSemanticVectors(const std::vector<GraphVectorEntry> &allVaultVectors,
                                     const QSet<QString> &dismissedPairs,
                                     const QHash<QString, float> &weaknessByPartId) {
    clearSemantics();
    const int n = static_cast<int>(m_nodes.size());
    if (n == 0) return;

    // 1. Apply mastery / weakness diagnostics (even when embeddings aren't built yet).
    for (auto &nd : m_nodes) {
        float w = weaknessByPartId.value(nd.id, 0.0f);
        if (nd.doubtCount > 0) w = std::min(1.0f, w + 0.35f);
        nd.weakness = std::clamp(w, -1.0f, 1.0f);
    }

    if (allVaultVectors.size() < 2) return;

    // Map sid -> entry pointer (keep first valid L2-normalized vector).
    QHash<QString, const GraphVectorEntry *> vecBySid;
    vecBySid.reserve(static_cast<int>(allVaultVectors.size()));
    int refDims = 0;
    for (const auto &e : allVaultVectors) {
        if (e.sid.isEmpty() || e.vec.empty()) continue;
        if (refDims == 0) refDims = static_cast<int>(e.vec.size());
        if (static_cast<int>(e.vec.size()) != refDims) continue;
        if (!vecBySid.contains(e.sid)) vecBySid.insert(e.sid, &e);
    }
    if (refDims == 0) return;

    // Gather graph nodes that have vectors (cap M at 600 highest-degree nodes for bounded <30ms compute).
    struct EmbItem { int nodeIdx; const std::vector<float> *vec; };
    std::vector<EmbItem> embNodes;
    embNodes.reserve(static_cast<size_t>(n));
    for (int i = 0; i < n; ++i) {
        const auto *ve = vecBySid.value(m_nodes[static_cast<size_t>(i)].sid, nullptr);
        if (ve) embNodes.push_back({i, &ve->vec});
    }
    if (embNodes.size() < 2) return;
    if (embNodes.size() > 600) {
        std::partial_sort(embNodes.begin(), embNodes.begin() + 600, embNodes.end(),
                          [this](const EmbItem &a, const EmbItem &b) {
                              return m_nodes[static_cast<size_t>(a.nodeIdx)].degree >
                                     m_nodes[static_cast<size_t>(b.nodeIdx)].degree;
                          });
        embNodes.resize(600);
    }

    const int m = static_cast<int>(embNodes.size());
    m_hasEmbeddings = true;

    // 2. Pairwise cosine matrix + CSLS local neighborhood means rT[i].
    std::vector<float> cosMat(static_cast<size_t>(m) * static_cast<size_t>(m), 0.0f);
    std::vector<float> rT(static_cast<size_t>(m), 0.0f);
    const int cslsK = std::min(10, m - 1);
    std::vector<float> rowScores;
    rowScores.reserve(static_cast<size_t>(m));

    for (int i = 0; i < m; ++i) {
        for (int j = i + 1; j < m; ++j) {
            const float c = dotNorm(*embNodes[static_cast<size_t>(i)].vec, *embNodes[static_cast<size_t>(j)].vec);
            cosMat[static_cast<size_t>(i) * static_cast<size_t>(m) + static_cast<size_t>(j)] = c;
            cosMat[static_cast<size_t>(j) * static_cast<size_t>(m) + static_cast<size_t>(i)] = c;
        }
    }
    for (int i = 0; i < m; ++i) {
        rowScores.clear();
        const size_t base = static_cast<size_t>(i) * static_cast<size_t>(m);
        for (int j = 0; j < m; ++j) {
            if (j == i) continue;
            rowScores.push_back(cosMat[base + static_cast<size_t>(j)]);
        }
        std::partial_sort(rowScores.begin(), rowScores.begin() + cslsK, rowScores.end(), std::greater<float>());
        float sum = 0.0f;
        for (int k = 0; k < cslsK; ++k) sum += rowScores[static_cast<size_t>(k)];
        rT[static_cast<size_t>(i)] = sum / static_cast<float>(cslsK);
    }

    auto cslsAt = [&](int ei, int ej) -> float {
        const float c = cosMat[static_cast<size_t>(ei) * static_cast<size_t>(m) + static_cast<size_t>(ej)];
        return 2.0f * c - rT[static_cast<size_t>(ei)] - rT[static_cast<size_t>(ej)];
    };

    // Fast adjacency lookup
    std::vector<std::unordered_set<int>> adjSet(static_cast<size_t>(n));
    for (int i = 0; i < n; ++i) {
        for (int nb : m_adj[static_cast<size_t>(i)]) adjSet[static_cast<size_t>(i)].insert(nb);
    }

    // 3. Missing Links (Top-4 CSLS unlinked neighbors) + Orphan Homing Springs + Gentle Cohesion
    std::unordered_set<uint64_t> seenSoft;
    auto pushSoftSpring = [&](int a, int b, float weight, bool orphanOnly) {
        if (a == b || a < 0 || b < 0 || a >= n || b >= n) return;
        const int lo = std::min(a, b), hi = std::max(a, b);
        const uint64_t key = (static_cast<uint64_t>(lo) << 32) | static_cast<uint32_t>(hi);
        if (seenSoft.contains(key)) return;
        seenSoft.insert(key);
        m_softSprings.push_back({a, b, weight, orphanOnly});
    };

    // Weighted neighbor graph for deterministic Label Propagation clustering
    struct WEdge { int to; float w; };
    std::vector<std::vector<WEdge>> clusterAdj(static_cast<size_t>(n));
    for (const auto &e : m_edges) {
        clusterAdj[static_cast<size_t>(e.a)].push_back({e.b, 0.45f});
        clusterAdj[static_cast<size_t>(e.b)].push_back({e.a, 0.45f});
    }

    struct Cand { int nodeIdx; float rawCos; float csls; float rankScore; };
    std::vector<Cand> cands;
    cands.reserve(static_cast<size_t>(m));

    for (int ei = 0; ei < m; ++ei) {
        const int ni = embNodes[static_cast<size_t>(ei)].nodeIdx;
        const auto &nd = m_nodes[static_cast<size_t>(ni)];
        const size_t base = static_cast<size_t>(ei) * static_cast<size_t>(m);

        // Missing-link discovery
        cands.clear();
        std::vector<Cand> allSemantic;
        allSemantic.reserve(static_cast<size_t>(std::min(m, 64)));
        for (int ej = 0; ej < m; ++ej) {
            if (ej == ei) continue;
            const int nj = embNodes[static_cast<size_t>(ej)].nodeIdx;
            const float raw = cosMat[base + static_cast<size_t>(ej)];
            const float sc = cslsAt(ei, ej);
            if (raw >= 0.66f) {
                const float bonus = (nd.degree == 0 && m_nodes[static_cast<size_t>(nj)].degree > 0) ? 0.025f : 0.0f;
                allSemantic.push_back({nj, raw, sc, sc + bonus});
            }
            if (adjSet[static_cast<size_t>(ni)].contains(nj)) continue;
            if (!nd.sid.isEmpty() && !m_nodes[static_cast<size_t>(nj)].sid.isEmpty()) {
                if (dismissedPairs.contains(canonicalPairKey(nd.sid, m_nodes[static_cast<size_t>(nj)].sid)))
                    continue;
            }
            if (raw >= 0.70f && sc >= 0.02f) {
                cands.push_back({nj, raw, sc, sc});
            }
        }
        if (cands.empty()) {
            for (int ej = 0; ej < m; ++ej) {
                if (ej == ei) continue;
                const int nj = embNodes[static_cast<size_t>(ej)].nodeIdx;
                if (adjSet[static_cast<size_t>(ni)].contains(nj)) continue;
                if (!nd.sid.isEmpty() && !m_nodes[static_cast<size_t>(nj)].sid.isEmpty()) {
                    if (dismissedPairs.contains(canonicalPairKey(nd.sid, m_nodes[static_cast<size_t>(nj)].sid)))
                        continue;
                }
                const float raw = cosMat[base + static_cast<size_t>(ej)];
                const float sc = cslsAt(ei, ej);
                if (raw >= 0.76f && sc >= -0.02f) {
                    cands.push_back({nj, raw, sc, sc});
                }
            }
        }
        std::sort(cands.begin(), cands.end(), [](const Cand &a, const Cand &b) { return a.csls > b.csls; });
        const int ghostKeep = std::min<int>(4, static_cast<int>(cands.size()));
        m_ghostEdgesByNode[static_cast<size_t>(ni)].reserve(static_cast<size_t>(ghostKeep));
        for (int k = 0; k < ghostKeep; ++k) {
            m_ghostEdgesByNode[static_cast<size_t>(ni)].push_back({ni, cands[static_cast<size_t>(k)].nodeIdx,
                                                                   cands[static_cast<size_t>(k)].rawCos,
                                                                   cands[static_cast<size_t>(k)].csls});
        }

        // Orphan homing & gentle subgraph cohesion springs
        std::sort(allSemantic.begin(), allSemantic.end(),
                  [](const Cand &a, const Cand &b) { return a.rankScore > b.rankScore; });
        if (nd.degree == 0) {
            const int take = std::min<int>(2, static_cast<int>(allSemantic.size()));
            for (int k = 0; k < take; ++k) {
                const auto &c = allSemantic[static_cast<size_t>(k)];
                const float wt = std::clamp(0.45f + std::max(0.0f, c.csls) * 1.4f, 0.35f, 1.0f);
                pushSoftSpring(ni, c.nodeIdx, wt, true);
                m_nodes[static_cast<size_t>(ni)].hasSoftAnchor = true;
                if (k == 0 && c.rawCos >= 0.76f) {
                    m_nodes[static_cast<size_t>(ni)].hasHighSimOrphan = true;
                }
            }
        } else if (!cands.empty() && cands[0].rawCos >= 0.76f && cands[0].csls >= 0.06f) {
            pushSoftSpring(ni, cands[0].nodeIdx, 0.25f, false);
        }

        // Semantic clustering edges (Top-4 positive CSLS neighbors)
        int addedC = 0;
        for (const auto &c : allSemantic) {
            if (c.csls <= 0.0f) continue;
            const float wt = std::max(0.10f, c.csls + 0.15f);
            clusterAdj[static_cast<size_t>(ni)].push_back({c.nodeIdx, wt});
            clusterAdj[static_cast<size_t>(c.nodeIdx)].push_back({ni, wt});
            if (++addedC >= 4) break;
        }
    }

    // 4. Deterministic Label Propagation Semantic Clustering (cap at 8 clusters)
    std::vector<int> label(static_cast<size_t>(n));
    std::iota(label.begin(), label.end(), 0);
    for (int iter = 0; iter < 14; ++iter) {
        bool changed = false;
        for (int i = 0; i < n; ++i) {
            const auto &nbrs = clusterAdj[static_cast<size_t>(i)];
            if (nbrs.empty()) continue;
            QHash<int, float> score;
            for (const auto &we : nbrs) score[label[static_cast<size_t>(we.to)]] += we.w;
            int bestLbl = label[static_cast<size_t>(i)];
            float bestW = score.value(bestLbl, -1.0f);
            for (auto it = score.cbegin(); it != score.cend(); ++it) {
                if (it.value() > bestW + 1e-5f || (std::abs(it.value() - bestW) <= 1e-5f && it.key() < bestLbl)) {
                    bestLbl = it.key();
                    bestW = it.value();
                }
            }
            if (bestLbl != label[static_cast<size_t>(i)]) {
                label[static_cast<size_t>(i)] = bestLbl;
                changed = true;
            }
        }
        if (!changed) break;
    }

    // Group members by label
    QHash<int, std::vector<int>> groups;
    for (int i = 0; i < n; ++i) groups[label[static_cast<size_t>(i)]].push_back(i);

    // Merge tiny clusters (size <= 2) into strongest neighbor cluster
    for (auto it = groups.begin(); it != groups.end(); ) {
        if (it.value().size() > 2 || groups.size() <= 1) { ++it; continue; }
        QHash<int, float> ext;
        for (int idx : it.value()) {
            for (const auto &we : clusterAdj[static_cast<size_t>(idx)]) {
                const int nl = label[static_cast<size_t>(we.to)];
                if (nl != it.key() && groups.contains(nl) && groups[nl].size() > 2) {
                    ext[nl] += we.w;
                }
            }
        }
        if (ext.isEmpty()) { ++it; continue; }
        int targetLbl = -1;
        float bestExt = -1.0f;
        for (auto eit = ext.cbegin(); eit != ext.cend(); ++eit) {
            if (eit.value() > bestExt) { bestExt = eit.value(); targetLbl = eit.key(); }
        }
        if (targetLbl >= 0 && targetLbl != it.key()) {
            for (int idx : it.value()) {
                label[static_cast<size_t>(idx)] = targetLbl;
                groups[targetLbl].push_back(idx);
            }
            it = groups.erase(it);
        } else {
            ++it;
        }
    }

    // Sort groups by size descending and cap at 8 clusters
    std::vector<std::vector<int>> sortedGroups;
    sortedGroups.reserve(static_cast<size_t>(groups.size()));
    for (auto it = groups.cbegin(); it != groups.cend(); ++it) {
        sortedGroups.push_back(it.value());
    }
    std::sort(sortedGroups.begin(), sortedGroups.end(),
              [](const std::vector<int> &a, const std::vector<int> &b) {
                  if (a.size() != b.size()) return a.size() > b.size();
                  return (a.empty() ? 0 : a.front()) < (b.empty() ? 0 : b.front());
              });
    if (sortedGroups.size() > 8) {
        for (size_t gi = 8; gi < sortedGroups.size(); ++gi) {
            auto &dst = sortedGroups[7];
            dst.insert(dst.end(), sortedGroups[gi].begin(), sortedGroups[gi].end());
        }
        sortedGroups.resize(8);
    }

    m_clusters.reserve(sortedGroups.size());
    for (size_t ci = 0; ci < sortedGroups.size(); ++ci) {
        auto &members = sortedGroups[ci];
        if (members.empty()) continue;
        std::unordered_set<int> memberSet(members.begin(), members.end());
        GraphCluster c;
        c.id = static_cast<int>(ci);
        c.memberIndices = members;
        int bestCenter = members.front();
        float bestCentrality = -1.0f;
        float weakSum = 0.0f;
        for (int idx : members) {
            m_nodes[static_cast<size_t>(idx)].clusterId = c.id;
            if (m_nodes[static_cast<size_t>(idx)].isShell) c.shellCount++;
            weakSum += m_nodes[static_cast<size_t>(idx)].weakness;
            float cent = static_cast<float>(m_nodes[static_cast<size_t>(idx)].degree) * 0.15f;
            for (const auto &we : clusterAdj[static_cast<size_t>(idx)]) {
                if (memberSet.contains(we.to)) cent += we.w;
            }
            if (cent > bestCentrality) {
                bestCentrality = cent;
                bestCenter = idx;
            }
        }
        c.centerNodeIdx = bestCenter;
        c.label = m_nodes[static_cast<size_t>(bestCenter)].label;
        c.avgWeakness = weakSum / static_cast<float>(members.size());
        m_clusters.push_back(std::move(c));
    }

    // 5. Cross-Document Semantic Bridges
    QSet<QString> graphDocIds;
    for (const auto &nd : m_nodes) {
        if (!nd.docId.isEmpty()) graphDocIds.insert(nd.docId);
    }
    std::vector<const GraphVectorEntry *> others;
    others.reserve(allVaultVectors.size());
    for (const auto &e : allVaultVectors) {
        if (e.docId.isEmpty() || e.vec.size() != static_cast<size_t>(refDims)) continue;
        if (graphDocIds.size() == 1 && graphDocIds.contains(e.docId)) continue;
        others.push_back(&e);
    }
    if (!others.empty()) {
        std::vector<float> rTOther(others.size(), 0.0f);
        const int oK = std::min(10, m);
        std::vector<float> tmp;
        tmp.reserve(static_cast<size_t>(m));
        for (size_t oi = 0; oi < others.size(); ++oi) {
            tmp.clear();
            for (int ei = 0; ei < m; ++ei) {
                tmp.push_back(dotNorm(others[oi]->vec,
                                      *embNodes[static_cast<size_t>(ei)].vec));
            }
            std::partial_sort(tmp.begin(), tmp.begin() + oK, tmp.end(), std::greater<float>());
            float sum = 0.0f;
            for (int k = 0; k < oK; ++k) sum += tmp[static_cast<size_t>(k)];
            rTOther[oi] = sum / static_cast<float>(oK);
        }

        for (int ei = 0; ei < m; ++ei) {
            const int ni = embNodes[static_cast<size_t>(ei)].nodeIdx;
            const auto &nd = m_nodes[static_cast<size_t>(ni)];
            std::vector<GraphBridgeTarget> bHits;
            for (size_t oi = 0; oi < others.size(); ++oi) {
                const auto *oe = others[oi];
                if (!nd.docId.isEmpty() && oe->docId == nd.docId) continue;
                if (oe->sid == nd.sid) continue;
                const float raw = dotNorm(*embNodes[static_cast<size_t>(ei)].vec, oe->vec);
                if (raw < 0.76f) continue;
                const float sc = 2.0f * raw - rT[static_cast<size_t>(ei)] - rTOther[oi];
                if (sc >= 0.03f) {
                    bHits.push_back({oe->docId, oe->docTitle, oe->partId, oe->title, raw, sc});
                }
            }
            if (!bHits.empty()) {
                std::sort(bHits.begin(), bHits.end(),
                          [](const GraphBridgeTarget &a, const GraphBridgeTarget &b) { return a.csls > b.csls; });
                if (bHits.size() > 4) bHits.resize(4);
                m_nodes[static_cast<size_t>(ni)].bridgeCount = static_cast<int>(bHits.size());
                m_bridgesByNode[static_cast<size_t>(ni)] = std::move(bHits);
            }
        }
    }

    rebuildFocus();
    updateClusterGeometry();
    if (m_softClusterEnabled && !m_focusActive) {
        m_alpha = std::max(m_alpha, 0.42f);
    }
}

void GraphEngine::updateClusterGeometry() {
    for (auto &c : m_clusters) {
        if (c.memberIndices.empty()) {
            c.cx = 0.0f; c.cy = 0.0f; c.radius = 40.0f;
            continue;
        }
        float sx = 0.0f, sy = 0.0f;
        for (int idx : c.memberIndices) {
            sx += m_nodes[static_cast<size_t>(idx)].x;
            sy += m_nodes[static_cast<size_t>(idx)].y;
        }
        const float meanX = sx / static_cast<float>(c.memberIndices.size());
        const float meanY = sy / static_cast<float>(c.memberIndices.size());
        std::vector<float> dists;
        dists.reserve(c.memberIndices.size());
        for (int idx : c.memberIndices) {
            dists.push_back(std::hypot(m_nodes[static_cast<size_t>(idx)].x - meanX,
                                       m_nodes[static_cast<size_t>(idx)].y - meanY));
        }
        std::vector<float> sortedD = dists;
        std::sort(sortedD.begin(), sortedD.end());
        const float med = sortedD[sortedD.size() / 2];
        const float cap = std::max(90.0f, med * 2.2f);
        float fx = 0.0f, fy = 0.0f, maxR = 46.0f;
        int kept = 0;
        for (size_t k = 0; k < c.memberIndices.size(); ++k) {
            if (dists[k] <= cap) {
                const auto &nd = m_nodes[static_cast<size_t>(c.memberIndices[k])];
                fx += nd.x; fy += nd.y;
                ++kept;
            }
        }
        c.cx = kept > 0 ? (fx / static_cast<float>(kept)) : meanX;
        c.cy = kept > 0 ? (fy / static_cast<float>(kept)) : meanY;
        for (size_t k = 0; k < c.memberIndices.size(); ++k) {
            const auto &nd = m_nodes[static_cast<size_t>(c.memberIndices[k])];
            const float d = std::hypot(nd.x - c.cx, nd.y - c.cy);
            if (d <= cap) maxR = std::max(maxR, d + 28.0f);
        }
        c.radius = std::clamp(maxR, 52.0f, 360.0f);
    }
}

void GraphEngine::seedNodes() {
    const int n = static_cast<int>(m_nodes.size());
    m_shellR = std::max(220.0f, 42.0f * std::sqrt(std::max(1.0f, static_cast<float>(n))));
    const float coreR = std::max(95.0f, m_shellR * 0.62f);

    int connTotal = 0, isoTotal = 0;
    for (const auto &nd : m_nodes) {
        if (nd.degree > 0) connTotal++;
        else isoTotal++;
    }
    int ck = 0, ik = 0;
    for (auto &nd : m_nodes) {
        nd.pinned = false;
        nd.vx = 0.0f;
        nd.vy = 0.0f;
        if (nd.degree > 0) {
            const float ang = static_cast<float>(ck) * kGoldenAngle;
            const float rr = coreR * std::sqrt((static_cast<float>(ck) + 0.5f) / std::max(1, connTotal));
            nd.x = std::cos(ang) * rr;
            nd.y = std::sin(ang) * rr;
            ck++;
        } else {
            const float ang = (2.0f * kPi * static_cast<float>(ik)) / std::max(1, isoTotal) - kPi * 0.5f;
            const float ringScale = 0.88f + 0.18f * std::fmod(static_cast<float>(ik) * 0.618034f, 1.0f);
            nd.x = std::cos(ang) * m_shellR * ringScale;
            nd.y = std::sin(ang) * m_shellR * ringScale;
            ik++;
        }
    }
}

void GraphEngine::rebuildFocus() {
    const int n = static_cast<int>(m_nodes.size());
    m_activeIndices.clear();
    m_activeIndices.reserve(static_cast<size_t>(n));
    const int maxD = std::clamp(m_focusDepth, 1, 5);
    const int start = m_focusCenterId.isEmpty() ? -1 : m_byId.value(m_focusCenterId, -1);

    if (start < 0 || start >= n) {
        m_focusActive = false;
        for (int i = 0; i < n; ++i) {
            m_nodes[static_cast<size_t>(i)].focusDist = 0;
            m_nodes[static_cast<size_t>(i)].focusAngle = 0.0f;
            m_activeIndices.push_back(i);
        }
        return;
    }

    m_focusActive = true;
    for (auto &nd : m_nodes) {
        nd.focusDist = -1;
        nd.focusAngle = 0.0f;
        nd.isGhostTarget = false;
    }

    std::vector<int> parent(static_cast<size_t>(n), -1);
    std::vector<std::vector<int>> layers(static_cast<size_t>(maxD + 1));
    std::queue<int> q;
    m_nodes[static_cast<size_t>(start)].focusDist = 0;
    layers[0].push_back(start);
    q.push(start);

    while (!q.empty()) {
        const int cur = q.front();
        q.pop();
        const int d = m_nodes[static_cast<size_t>(cur)].focusDist;
        if (d >= maxD) continue;
        for (int nb : m_adj[static_cast<size_t>(cur)]) {
            if (nb < 0 || nb >= n || m_nodes[static_cast<size_t>(nb)].focusDist >= 0) continue;
            m_nodes[static_cast<size_t>(nb)].focusDist = d + 1;
            parent[static_cast<size_t>(nb)] = cur;
            layers[static_cast<size_t>(d + 1)].push_back(nb);
            q.push(nb);
        }
    }

    // Parent-sector radial angle layout keeps multi-hop branches cleanly fanned out.
    m_nodes[static_cast<size_t>(start)].focusAngle = 0.0f;
    for (int d = 1; d <= maxD; ++d) {
        const auto &layer = layers[static_cast<size_t>(d)];
        if (layer.empty()) continue;
        if (d == 1) {
            for (size_t k = 0; k < layer.size(); ++k) {
                m_nodes[static_cast<size_t>(layer[k])].focusAngle =
                    (2.0f * kPi * static_cast<float>(k)) / static_cast<float>(layer.size()) - kPi * 0.5f;
            }
        } else {
            QHash<int, std::vector<int>> byParent;
            for (int idx : layer) byParent[parent[static_cast<size_t>(idx)]].push_back(idx);
            for (auto it = byParent.cbegin(); it != byParent.cend(); ++it) {
                const auto &group = it.value();
                const float baseA = m_nodes[static_cast<size_t>(it.key())].focusAngle;
                const float spread = std::min(kPi * 0.72f, 0.38f * static_cast<float>(group.size()));
                for (size_t k = 0; k < group.size(); ++k) {
                    const float off = group.size() == 1
                        ? 0.0f
                        : (-spread * 0.5f + spread * (static_cast<float>(k) / static_cast<float>(group.size() - 1)));
                    m_nodes[static_cast<size_t>(group[k])].focusAngle = baseA + off;
                }
            }
        }
    }

    for (int d = 0; d <= maxD; ++d) {
        for (int idx : layers[static_cast<size_t>(d)]) {
            m_activeIndices.push_back(idx);
        }
    }

    // Pull up to 3 missing-link ghost targets around the outer ring of focus mode.
    if (m_includeFocusGhosts && m_hasEmbeddings &&
        start < static_cast<int>(m_ghostEdgesByNode.size())) {
        std::vector<int> ghostTargets;
        for (const auto &ge : m_ghostEdgesByNode[static_cast<size_t>(start)]) {
            const int target = ge.b;
            if (target < 0 || target >= n || m_nodes[static_cast<size_t>(target)].focusDist >= 0) continue;
            ghostTargets.push_back(target);
            if (ghostTargets.size() >= 3) break;
        }
        for (size_t k = 0; k < ghostTargets.size(); ++k) {
            auto &gnd = m_nodes[static_cast<size_t>(ghostTargets[k])];
            gnd.focusDist = maxD + 1;
            gnd.isGhostTarget = true;
            gnd.focusAngle = (2.0f * kPi * static_cast<float>(k)) / static_cast<float>(ghostTargets.size()) + kPi * 0.25f;
            m_activeIndices.push_back(ghostTargets[k]);
        }
    }
}

bool GraphEngine::setFocus(const QString &centerId, int maxDepth) {
    const int clamped = std::clamp(maxDepth, 1, 5);
    if (centerId == m_focusCenterId && clamped == m_focusDepth) return false;
    m_focusCenterId = centerId;
    m_focusDepth = clamped;
    rebuildFocus();

    if (m_focusActive) {
        const float cx = m_nodes[static_cast<size_t>(m_activeIndices.front())].x;
        const float cy = m_nodes[static_cast<size_t>(m_activeIndices.front())].y;
        // Bring newly revealed in-depth nodes near their radial target so they don't fly across the screen.
        for (int idx : m_activeIndices) {
            auto &nd = m_nodes[static_cast<size_t>(idx)];
            if (nd.pinned) continue;
            if (nd.focusDist == 0) {
                nd.x = 0.0f;
                nd.y = 0.0f;
                nd.vx = 0.0f;
                nd.vy = 0.0f;
            } else {
                const float dToC = std::hypot(nd.x - cx, nd.y - cy);
                if (dToC > 480.0f || dToC < 10.0f) {
                    const float r = kFocusRingStep * static_cast<float>(nd.focusDist);
                    nd.x = std::cos(nd.focusAngle) * r;
                    nd.y = std::sin(nd.focusAngle) * r;
                    nd.vx = 0.0f;
                    nd.vy = 0.0f;
                }
            }
        }
        m_alpha = 0.78f;
        warmUp(48);
        collideBoxes(0.85f);
        collideBoxes(0.85f);
        m_alpha = 0.0f;
    } else {
        m_alpha = std::max(m_alpha, 0.25f);
    }
    return true;
}

void GraphEngine::relayout() {
    seedNodes();
    rebuildFocus();
    if (m_focusActive) {
        for (int idx : m_activeIndices) {
            auto &nd = m_nodes[static_cast<size_t>(idx)];
            if (nd.focusDist == 0) { nd.x = 0.0f; nd.y = 0.0f; }
            else {
                const float r = kFocusRingStep * static_cast<float>(nd.focusDist);
                nd.x = std::cos(nd.focusAngle) * r;
                nd.y = std::sin(nd.focusAngle) * r;
            }
        }
    }
    m_alpha = 1.0f;
    warmUp(std::min(160, 80 + static_cast<int>(m_activeIndices.size()) / 2));
    m_alpha = 0.0f;
}

void GraphEngine::reheat(float alpha) {
    m_alpha = std::max(m_alpha, alpha);
}

void GraphEngine::pinNode(int idx, float wx, float wy) {
    if (idx < 0 || idx >= static_cast<int>(m_nodes.size())) return;
    auto &nd = m_nodes[static_cast<size_t>(idx)];
    nd.pinned = true;
    nd.x = wx;
    nd.y = wy;
    nd.fx = wx;
    nd.fy = wy;
    nd.vx = 0.0f;
    nd.vy = 0.0f;
}

void GraphEngine::unpinNode(int idx) {
    if (idx < 0 || idx >= static_cast<int>(m_nodes.size())) return;
    m_nodes[static_cast<size_t>(idx)].pinned = false;
}

int GraphEngine::allocCell(float cx, float cy, float half) {
    const int idx = static_cast<int>(m_quadArena.size());
    QuadCell c;
    c.cx = cx;
    c.cy = cy;
    c.half = half;
    m_quadArena.push_back(c);
    return idx;
}

void GraphEngine::insertBody(int cellIdx, int nodeIdx, int depth) {
    const auto &nd = m_nodes[static_cast<size_t>(nodeIdx)];
    // Update aggregate mass & center of mass.
    auto &cell = m_quadArena[static_cast<size_t>(cellIdx)];
    const float newMass = cell.mass + 1.0f;
    cell.comX = (cell.comX * cell.mass + nd.x) / newMass;
    cell.comY = (cell.comY * cell.mass + nd.y) / newMass;
    cell.mass = newMass;

    if (cell.isLeaf && cell.body < 0) {
        cell.body = nodeIdx;
        return;
    }
    if (depth >= 20) return;

    if (cell.isLeaf) {
        const int existingBody = cell.body;
        cell.isLeaf = false;
        cell.body = -1;
        const float ch = cell.half * 0.5f;
        const float ccx = cell.cx, ccy = cell.cy;
        const int c0 = allocCell(ccx - ch, ccy - ch, ch);
        const int c1 = allocCell(ccx + ch, ccy - ch, ch);
        const int c2 = allocCell(ccx - ch, ccy + ch, ch);
        const int c3 = allocCell(ccx + ch, ccy + ch, ch);
        // Re-fetch cell after vector reallocation.
        m_quadArena[static_cast<size_t>(cellIdx)].children[0] = c0;
        m_quadArena[static_cast<size_t>(cellIdx)].children[1] = c1;
        m_quadArena[static_cast<size_t>(cellIdx)].children[2] = c2;
        m_quadArena[static_cast<size_t>(cellIdx)].children[3] = c3;
        const auto &oldNd = m_nodes[static_cast<size_t>(existingBody)];
        const int qOld = (oldNd.x >= ccx ? 1 : 0) | (oldNd.y >= ccy ? 2 : 0);
        insertBody(m_quadArena[static_cast<size_t>(cellIdx)].children[qOld], existingBody, depth + 1);
    }
    const auto &cur = m_quadArena[static_cast<size_t>(cellIdx)];
    const int qNew = (nd.x >= cur.cx ? 1 : 0) | (nd.y >= cur.cy ? 2 : 0);
    insertBody(cur.children[qNew], nodeIdx, depth + 1);
}

void GraphEngine::accumulateForce(int cellIdx, int nodeIdx,
                                  float kRep, float soft, float alpha,
                                  float &fx, float &fy) const {
    const auto &cell = m_quadArena[static_cast<size_t>(cellIdx)];
    if (cell.mass <= 0.0f || (cell.isLeaf && cell.body == nodeIdx)) return;

    const auto &nd = m_nodes[static_cast<size_t>(nodeIdx)];
    float dx = nd.x - cell.comX;
    float dy = nd.y - cell.comY;
    float d2 = dx * dx + dy * dy;
    const float s = cell.half * 2.0f;

    if (cell.isLeaf || (s * s < 0.5625f * d2)) { // theta = 0.75 -> theta^2 = 0.5625
        if (d2 < 1.0f) {
            dx = ((nodeIdx * 7 + cellIdx) % 11 - 5) * 0.25f + 0.1f;
            dy = ((nodeIdx * 13 + cellIdx) % 9 - 4) * 0.25f + 0.1f;
            d2 = dx * dx + dy * dy;
        }
        const float d = std::sqrt(d2);
        const float f = (kRep * alpha * cell.mass) / ((d2 + soft) * d);
        fx += dx * f;
        fy += dy * f;
        return;
    }
    for (int k = 0; k < 4; ++k) {
        const int child = cell.children[k];
        if (child >= 0) accumulateForce(child, nodeIdx, kRep, soft, alpha, fx, fy);
    }
}

void GraphEngine::applyBarnesHutRepulsion(float kRep, float soft, float alpha) {
    float minX = std::numeric_limits<float>::max(), minY = minX;
    float maxX = -minX, maxY = -minX;
    for (int idx : m_activeIndices) {
        const auto &nd = m_nodes[static_cast<size_t>(idx)];
        minX = std::min(minX, nd.x);
        minY = std::min(minY, nd.y);
        maxX = std::max(maxX, nd.x);
        maxY = std::max(maxY, nd.y);
    }
    const float cx = (minX + maxX) * 0.5f;
    const float cy = (minY + maxY) * 0.5f;
    const float half = std::max({64.0f, (maxX - minX) * 0.5f + 16.0f, (maxY - minY) * 0.5f + 16.0f});

    m_quadArena.clear();
    m_quadArena.reserve(m_activeIndices.size() * 3 + 8);
    const int root = allocCell(cx, cy, half);
    for (int idx : m_activeIndices) insertBody(root, idx, 0);

    for (int idx : m_activeIndices) {
        auto &nd = m_nodes[static_cast<size_t>(idx)];
        if (nd.pinned) continue;
        float fx = 0.0f, fy = 0.0f;
        accumulateForce(root, idx, kRep, soft, alpha, fx, fy);
        nd.vx += fx;
        nd.vy += fy;
    }
}

void GraphEngine::collideCircles(float strength) {
    const size_t m = m_activeIndices.size();
    for (size_t i = 0; i < m; ++i) {
        auto &a = m_nodes[static_cast<size_t>(m_activeIndices[i])];
        const float ra = 22.0f + std::min(9.0f, std::sqrt(static_cast<float>(a.degree)) * 2.5f);
        for (size_t j = i + 1; j < m; ++j) {
            auto &b = m_nodes[static_cast<size_t>(m_activeIndices[j])];
            if (a.pinned && b.pinned) continue;
            float dx = a.x - b.x;
            float dy = a.y - b.y;
            const float rb = 22.0f + std::min(9.0f, std::sqrt(static_cast<float>(b.degree)) * 2.5f);
            const float minDist = ra + rb;
            const float d2 = dx * dx + dy * dy;
            if (d2 >= minDist * minDist) continue;
            float d = std::sqrt(d2);
            if (d < 0.01f) {
                dx = static_cast<float>(static_cast<int>(i) - static_cast<int>(j)) * 0.3f + 0.5f;
                dy = static_cast<float>(i + j + 1) * 0.2f;
                d = std::max(0.01f, std::hypot(dx, dy));
            }
            const float overlap = (minDist - d) * strength;
            const float nx = dx / d, ny = dy / d;
            const float ma = a.pinned ? 0.0f : 1.0f;
            const float mb = b.pinned ? 0.0f : 1.0f;
            const float share = overlap / (ma + mb);
            if (ma > 0.0f) { a.x += nx * share; a.y += ny * share; a.vx += nx * share * 0.14f; a.vy += ny * share * 0.14f; }
            if (mb > 0.0f) { b.x -= nx * share; b.y -= ny * share; b.vx -= nx * share * 0.14f; b.vy -= ny * share * 0.14f; }
        }
    }
}

void GraphEngine::collideBoxes(float strength) {
    const size_t m = m_activeIndices.size();
    constexpr float padX = 16.0f;
    constexpr float padY = 12.0f;
    constexpr float hBox = 24.0f;
    for (size_t i = 0; i < m; ++i) {
        auto &a = m_nodes[static_cast<size_t>(m_activeIndices[i])];
        const float wa = a.labelWidth + 24.0f;
        for (size_t j = i + 1; j < m; ++j) {
            auto &b = m_nodes[static_cast<size_t>(m_activeIndices[j])];
            if (a.pinned && b.pinned) continue;
            const float wb = b.labelWidth + 24.0f;
            const float dx = a.x - b.x;
            const float ox = (wa + wb) * 0.5f + padX - std::abs(dx);
            if (ox <= 0.0f) continue;
            const float dy = a.y - b.y;
            const float oy = hBox + padY - std::abs(dy);
            if (oy <= 0.0f) continue;
            const float ma = a.pinned ? 0.0f : 1.0f;
            const float mb = b.pinned ? 0.0f : 1.0f;
            const float share = (ox < oy ? ox : oy) / (ma + mb) * strength;
            if (ox < oy) {
                const float s = dx > 0.0f ? 1.0f : (dx < 0.0f ? -1.0f : ((i + j) % 2 ? 1.0f : -1.0f));
                if (ma > 0.0f) { a.x += s * share; a.vx += s * share * 0.12f; }
                if (mb > 0.0f) { b.x -= s * share; b.vx -= s * share * 0.12f; }
            } else {
                const float s = dy > 0.0f ? 1.0f : (dy < 0.0f ? -1.0f : ((i + j) % 2 ? 1.0f : -1.0f));
                if (ma > 0.0f) { a.y += s * share; a.vy += s * share * 0.12f; }
                if (mb > 0.0f) { b.y -= s * share; b.vy -= s * share * 0.12f; }
            }
        }
    }
}

bool GraphEngine::step() {
    if (m_activeIndices.empty() || m_alpha < 0.001f) {
        m_alpha = 0.0f;
        return false;
    }

    const size_t an = m_activeIndices.size();
    const float kRep = m_focusActive ? 5400.0f : 2800.0f;
    const float soft = m_focusActive ? 65.0f : 120.0f;

    if (an <= 160) {
        for (size_t i = 0; i < an; ++i) {
            auto &a = m_nodes[static_cast<size_t>(m_activeIndices[i])];
            for (size_t j = i + 1; j < an; ++j) {
                auto &b = m_nodes[static_cast<size_t>(m_activeIndices[j])];
                float dx = a.x - b.x;
                float dy = a.y - b.y;
                float d2 = dx * dx + dy * dy;
                if (d2 < 1.0f) {
                    dx = static_cast<float>(static_cast<int>(i) - static_cast<int>(j)) * 0.5f + 0.1f;
                    dy = static_cast<float>(i + j + 1) * 0.3f;
                    d2 = dx * dx + dy * dy;
                }
                const float d = std::sqrt(d2);
                const float f = (kRep * m_alpha) / ((d2 + soft) * d);
                const float fx = dx * f, fy = dy * f;
                if (!a.pinned) { a.vx += fx; a.vy += fy; }
                if (!b.pinned) { b.vx -= fx; b.vy -= fy; }
            }
        }
    } else {
        applyBarnesHutRepulsion(kRep, soft, m_alpha);
    }

    const float kSpring = m_focusActive ? 0.036f : 0.045f;
    for (const auto &e : m_edges) {
        auto &a = m_nodes[static_cast<size_t>(e.a)];
        auto &b = m_nodes[static_cast<size_t>(e.b)];
        if (m_focusActive && (a.focusDist < 0 || b.focusDist < 0)) continue;
        const float dx = b.x - a.x;
        const float dy = b.y - a.y;
        const float d = std::max(1.0f, std::hypot(dx, dy));
        const float rest = m_focusActive ? std::clamp((a.labelWidth + b.labelWidth) * 0.42f + 56.0f, 110.0f, 210.0f) : 95.0f;
        const float f = (d - rest) * kSpring * m_alpha;
        const float fx = (dx / d) * f, fy = (dy / d) * f;
        if (!a.pinned) { a.vx += fx * 0.5f; a.vy += fy * 0.5f; }
        if (!b.pinned) { b.vx -= fx * 0.5f; b.vy -= fy * 0.5f; }
    }

    // Invisible soft-clustering springs: home unlinked orphans into their semantic neighborhood
    // and gently pull strongly related subgraphs together.
    if (!m_focusActive && m_softClusterEnabled && !m_softSprings.empty()) {
        for (const auto &s : m_softSprings) {
            auto &a = m_nodes[static_cast<size_t>(s.a)];
            auto &b = m_nodes[static_cast<size_t>(s.b)];
            const float dx = b.x - a.x;
            const float dy = b.y - a.y;
            const float d = std::max(1.0f, std::hypot(dx, dy));
            const float rest = s.orphanOnly ? 76.0f : 128.0f;
            const float kSoft = (s.orphanOnly ? 0.036f : 0.008f) * s.weight * m_alpha;
            const float f = (d - rest) * kSoft;
            const float fx = (dx / d) * f, fy = (dy / d) * f;
            if (s.orphanOnly) {
                if (!a.pinned) { a.vx += fx * 0.85f; a.vy += fy * 0.85f; }
                if (!b.pinned) { b.vx -= fx * 0.15f; b.vy -= fy * 0.15f; }
            } else {
                if (!a.pinned) { a.vx += fx * 0.5f; a.vy += fy * 0.5f; }
                if (!b.pinned) { b.vx -= fx * 0.5f; b.vy -= fy * 0.5f; }
            }
        }
    }

    for (int idx : m_activeIndices) {
        auto &nd = m_nodes[static_cast<size_t>(idx)];
        if (nd.pinned) continue;
        if (m_focusActive) {
            if (nd.focusDist == 0) {
                nd.vx += (-nd.x) * 0.08f * m_alpha;
                nd.vy += (-nd.y) * 0.08f * m_alpha;
            } else {
                const float r = kFocusRingStep * static_cast<float>(nd.focusDist);
                const float tx = std::cos(nd.focusAngle) * r;
                const float ty = std::sin(nd.focusAngle) * r;
                nd.vx += (tx - nd.x) * 0.065f * m_alpha;
                nd.vy += (ty - nd.y) * 0.065f * m_alpha;
            }
        } else if (nd.degree > 0 || (m_softClusterEnabled && nd.hasSoftAnchor)) {
            const float grav = (nd.degree > 0) ? 0.022f : 0.014f;
            nd.vx += (-nd.x) * grav * m_alpha;
            nd.vy += (-nd.y) * grav * m_alpha;
        } else {
            const float r = std::max(1.0f, std::hypot(nd.x, nd.y));
            const float dr = m_shellR - r;
            nd.vx += (nd.x / r) * dr * 0.018f * m_alpha;
            nd.vy += (nd.y / r) * dr * 0.018f * m_alpha;
            if (r > m_shellR * 1.15f) {
                nd.vx += (-nd.x) * 0.012f * m_alpha;
                nd.vy += (-nd.y) * 0.012f * m_alpha;
            }
        }
    }

    constexpr float damping = 0.84f;
    for (int idx : m_activeIndices) {
        auto &nd = m_nodes[static_cast<size_t>(idx)];
        if (nd.pinned) {
            nd.x = nd.fx;
            nd.y = nd.fy;
            nd.vx = 0.0f;
            nd.vy = 0.0f;
            continue;
        }
        nd.vx *= damping;
        nd.vy *= damping;
        const float sp = std::hypot(nd.vx, nd.vy);
        if (sp > 28.0f) {
            nd.vx = (nd.vx / sp) * 28.0f;
            nd.vy = (nd.vy / sp) * 28.0f;
        }
        nd.x += nd.vx;
        nd.y += nd.vy;
    }

    if (m_focusActive) {
        collideBoxes(0.55f);
    } else if (an <= 260) {
        collideCircles(0.50f);
    }

    m_alpha *= 0.975f;
    if (m_alpha < 0.008f) m_alpha = 0.0f;
    if ((++m_stepCounter % 4 == 0) || m_alpha == 0.0f) {
        updateClusterGeometry();
    }
    return m_alpha > 0.0f;
}

void GraphEngine::warmUp(int maxSteps) {
    for (int k = 0; k < maxSteps && m_alpha > 0.01f; ++k) {
        step();
    }
    for (int idx : m_activeIndices) {
        auto &nd = m_nodes[static_cast<size_t>(idx)];
        nd.vx *= 0.15f;
        nd.vy *= 0.15f;
    }
    updateClusterGeometry();
}

void GraphEngine::settle() {
    if (m_focusActive) collideBoxes(0.7f);
    else if (m_activeIndices.size() <= 260) collideCircles(0.6f);
    for (int idx : m_activeIndices) {
        auto &nd = m_nodes[static_cast<size_t>(idx)];
        nd.vx = 0.0f;
        nd.vy = 0.0f;
    }
    m_alpha = 0.0f;
    updateClusterGeometry();
}

GraphBounds GraphEngine::computeBounds(bool includeLabels) const {
    if (m_activeIndices.empty()) return {};
    float minX = std::numeric_limits<float>::max();
    float minY = minX;
    float maxX = -minX;
    float maxY = -minX;
    for (int idx : m_activeIndices) {
        const auto &nd = m_nodes[static_cast<size_t>(idx)];
        const float lw = includeLabels ? nd.labelWidth : 18.0f;
        minX = std::min(minX, nd.x - 16.0f);
        minY = std::min(minY, nd.y - 18.0f);
        maxX = std::max(maxX, nd.x + 16.0f + lw);
        maxY = std::max(maxY, nd.y + 18.0f);
    }
    if (maxX - minX < 40.0f) { minX -= 20.0f; maxX += 20.0f; }
    if (maxY - minY < 40.0f) { minY -= 20.0f; maxY += 20.0f; }
    return {minX, minY, maxX, maxY};
}

QPointF GraphEngine::worldToScreen(float wx, float wy,
                                   float camX, float camY, float camZoom,
                                   float vw, float vh,
                                   float fishX, float fishY, float fishR, float fishK) {
    float sx = (wx - camX) * camZoom + vw * 0.5f;
    float sy = (wy - camY) * camZoom + vh * 0.5f;
    if (fishK > 0.001f && fishR > 1.0f) {
        const float dx = sx - fishX;
        const float dy = sy - fishY;
        const float r = std::hypot(dx, dy);
        if (r > 1e-4f && r < fishR) {
            const float u = r / fishR;
            const float uPrime = ((fishK + 1.0f) * u) / (fishK * u + 1.0f);
            const float scale = uPrime / u;
            sx = fishX + dx * scale;
            sy = fishY + dy * scale;
        }
    }
    return QPointF(sx, sy);
}

QPointF GraphEngine::screenToWorld(float sx, float sy,
                                   float camX, float camY, float camZoom,
                                   float vw, float vh,
                                   float fishX, float fishY, float fishR, float fishK) {
    float bx = sx;
    float by = sy;
    if (fishK > 0.001f && fishR > 1.0f) {
        const float dx = sx - fishX;
        const float dy = sy - fishY;
        const float rPrime = std::hypot(dx, dy);
        if (rPrime > 1e-4f && rPrime < fishR) {
            const float uPrime = rPrime / fishR;
            const float denom = fishK + 1.0f - fishK * uPrime;
            if (denom > 1e-4f) {
                const float u = uPrime / denom;
                const float invScale = u / uPrime;
                bx = fishX + dx * invScale;
                by = fishY + dy * invScale;
            }
        }
    }
    const float z = std::max(0.01f, camZoom);
    return QPointF((bx - vw * 0.5f) / z + camX, (by - vh * 0.5f) / z + camY);
}

} // namespace folio
