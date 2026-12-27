#pragma once
#include <QHash>
#include <QPointF>
#include <QSet>
#include <QString>
#include <QVariantList>
#include <cstdint>
#include <vector>

namespace folio {

struct GraphNode {
    QString id;
    QString sid;
    QString docId;
    QString label;
    QString colorKey;
    float x = 0.0f;
    float y = 0.0f;
    float vx = 0.0f;
    float vy = 0.0f;
    float fx = 0.0f;
    float fy = 0.0f;
    bool pinned = false;
    int degree = 0;
    int focusDist = 0;   // 0..depth in focus mode, -1 when culled out-of-depth
    float focusAngle = 0.0f;
    float labelWidth = 80.0f;

    // Semantic & diagnostic metadata
    int clusterId = -1;
    bool isShell = false;
    int doubtCount = 0;
    float weakness = 0.0f; // >0 weak/lapsed/doubt, <0 mastered, 0 neutral
    int bridgeCount = 0;
    bool hasSoftAnchor = false;
    bool hasHighSimOrphan = false;
    bool isGhostTarget = false;
};

struct GraphEdge {
    int a = 0;
    int b = 0;
    int from = 0;
    int to = 0;
    uint8_t kind = 0; // 0=legacy, 1=wiki, 2=hierarchy, 3=derive, 4=compare
};

struct GraphBounds {
    float minX = -100.0f;
    float minY = -100.0f;
    float maxX = 100.0f;
    float maxY = 100.0f;
};

struct GraphVectorEntry {
    QString sid;
    QString docId;
    QString docTitle;
    QString partId;
    QString title;
    std::vector<float> vec; // L2-normalized float32 vector
};

struct GraphSoftSpring {
    int a = 0;
    int b = 0;
    float weight = 0.0f;
    bool orphanOnly = false;
};

struct GraphGhostEdge {
    int a = 0;
    int b = 0;
    float rawCos = 0.0f;
    float csls = 0.0f;
};

struct GraphCluster {
    int id = 0;
    QString label;
    int centerNodeIdx = -1;
    std::vector<int> memberIndices;
    float cx = 0.0f;
    float cy = 0.0f;
    float radius = 60.0f;
    float avgWeakness = 0.0f;
    int shellCount = 0;
};

struct GraphBridgeTarget {
    QString docId;
    QString docTitle;
    QString partId;
    QString title;
    float rawCos = 0.0f;
    float csls = 0.0f;
};

// Pure C++20 graph construction, BFS depth culling, Barnes-Hut physics,
// semantic soft-clustering (CSLS + orphan homing + label propagation + cross-doc bridges),
// and Sarkar-Brown fisheye.
// Depends only on Qt6::Core so roundtrip.exe can benchmark and unit test it headless.
class GraphEngine {
    struct QuadCell {
        float cx = 0.0f, cy = 0.0f, half = 1.0f;
        float mass = 0.0f;
        float comX = 0.0f, comY = 0.0f;
        int body = -1;     // >= 0 leaf body index; -1 empty or internal
        int children[4] = {-1, -1, -1, -1};
        bool isLeaf = true;
    };

    std::vector<GraphNode> m_nodes;
    std::vector<GraphEdge> m_edges;
    std::vector<std::vector<int>> m_adj;
    std::vector<int> m_activeIndices;
    std::vector<QuadCell> m_quadArena;
    QHash<QString, int> m_byId;

    // Semantic intelligence state
    bool m_hasEmbeddings = false;
    bool m_softClusterEnabled = true;
    bool m_includeFocusGhosts = true;
    std::vector<GraphSoftSpring> m_softSprings;
    std::vector<std::vector<GraphGhostEdge>> m_ghostEdgesByNode;
    std::vector<GraphCluster> m_clusters;
    std::vector<std::vector<GraphBridgeTarget>> m_bridgesByNode;
    int m_stepCounter = 0;

    QString m_focusCenterId;
    int m_focusDepth = 1;
    bool m_focusActive = false;
    float m_alpha = 0.0f;
    float m_shellR = 220.0f;
    QString m_lastStructSig;

    void seedNodes();
    void rebuildFocus();
    void collideCircles(float strength);
    void collideBoxes(float strength);
    void applyBarnesHutRepulsion(float kRep, float soft, float alpha);
    int allocCell(float cx, float cy, float half);
    void insertBody(int cellIdx, int nodeIdx, int depth);
    void accumulateForce(int cellIdx, int nodeIdx, float kRep, float soft, float alpha, float &fx, float &fy) const;
    void clearSemantics();
    void updateClusterGeometry();

public:
    bool setData(const QVariantList &items, const QVariantList &links);
    void setSemanticVectors(const std::vector<GraphVectorEntry> &allVaultVectors,
                            const QSet<QString> &dismissedPairs,
                            const QHash<QString, float> &weaknessByPartId);
    void setSoftClusterEnabled(bool enabled);
    void setIncludeFocusGhosts(bool enabled);

    bool setFocus(const QString &centerId, int maxDepth);
    void relayout();
    void reheat(float alpha = 0.35f);
    bool step();
    void warmUp(int maxSteps = 120);
    void settle();

    void pinNode(int idx, float wx, float wy);
    void unpinNode(int idx);
    int indexOf(const QString &id) const;

    const std::vector<GraphNode> &nodes() const { return m_nodes; }
    std::vector<GraphNode> &mutableNodes() { return m_nodes; }
    const std::vector<GraphEdge> &edges() const { return m_edges; }
    const std::vector<std::vector<int>> &adj() const { return m_adj; }
    const std::vector<int> &activeIndices() const { return m_activeIndices; }

    bool hasEmbeddings() const { return m_hasEmbeddings; }
    bool softClusterEnabled() const { return m_softClusterEnabled; }
    bool includeFocusGhosts() const { return m_includeFocusGhosts; }
    const std::vector<GraphCluster> &clusters() const { return m_clusters; }
    const std::vector<GraphGhostEdge> &ghostEdgesFor(int nodeIdx) const;
    const std::vector<GraphBridgeTarget> &bridgesFor(int nodeIdx) const;
    const std::vector<GraphSoftSpring> &softSprings() const { return m_softSprings; }
    int shellCount() const;
    int weakCount() const;
    int bridgeNodeCount() const;

    bool focusActive() const { return m_focusActive; }
    const QString &focusCenterId() const { return m_focusCenterId; }
    int focusDepth() const { return m_focusDepth; }
    float alpha() const { return m_alpha; }
    bool isRunning() const { return m_alpha > 0.008f; }

    GraphBounds computeBounds(bool includeLabels = false) const;

    // Sarkar-Brown radial fisheye warp + exact analytic inverse.
    static QPointF worldToScreen(float wx, float wy,
                                 float camX, float camY, float camZoom,
                                 float vw, float vh,
                                 float fishX, float fishY, float fishR, float fishK);
    static QPointF screenToWorld(float sx, float sy,
                                 float camX, float camY, float camZoom,
                                 float vw, float vh,
                                 float fishX, float fishY, float fishR, float fishK);
};

} // namespace folio
