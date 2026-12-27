#pragma once
#include "core/graph_engine.h"
#include <QAbstractListModel>
#include <QColor>
#include <QQuickItem>
#include <QTimer>
#include <QVariantList>
#include <QVariantMap>
#include <vector>

class GraphLabelModel final : public QAbstractListModel {
    Q_OBJECT
public:
    enum Roles {
        IdRole = Qt::UserRole + 1,
        LabelRole,
        XRole,
        YRole,
        ColorRole,
        OpacityRole,
        BoldRole,
        VisibleRole
    };

    struct Row {
        QString id;
        QString label;
        qreal x = 0.0;
        qreal y = 0.0;
        QColor color;
        qreal opacity = 1.0;
        bool bold = false;
        bool visible = true;
    };

private:
    std::vector<Row> m_rows;

public:
    explicit GraphLabelModel(QObject *parent = nullptr) : QAbstractListModel(parent) {}

    int rowCount(const QModelIndex &parent = QModelIndex()) const override;
    QVariant data(const QModelIndex &index, int role = Qt::DisplayRole) const override;
    QHash<int, QByteArray> roleNames() const override;
    void syncRows(const std::vector<Row> &next);
};

// Native GPU SceneGraph (QSGGeometryNode + QSGVertexColorMaterial) Graph View.
// Renders halos, edges (including dashed missing-link ghost edges), arrowheads,
// node circles, and semantic/health/bridge rings in 3 GPU draw calls.
class GraphCanvas : public QQuickItem {
    Q_OBJECT
    Q_PROPERTY(bool dark READ dark WRITE setDark NOTIFY darkChanged)
    Q_PROPERTY(bool reduced READ reduced WRITE setReduced NOTIFY reducedChanged)
    Q_PROPERTY(bool panMode READ panMode WRITE setPanMode NOTIFY panModeChanged)
    Q_PROPERTY(int depth READ depth WRITE setDepth NOTIFY depthChanged)
    Q_PROPERTY(QString selectedId READ selectedId WRITE setSelectedId NOTIFY selectedIdChanged)
    Q_PROPERTY(QString focusCenterId READ focusCenterId WRITE setFocusCenterId NOTIFY focusCenterIdChanged)
    Q_PROPERTY(qreal zoom READ zoom WRITE setZoom NOTIFY zoomChanged)
    Q_PROPERTY(qreal fisheyeStrength READ fisheyeStrength WRITE setFisheyeStrength NOTIFY fisheyeStrengthChanged)
    Q_PROPERTY(qreal mouseInfluence READ mouseInfluence WRITE setMouseInfluence NOTIFY mouseInfluenceChanged)
    Q_PROPERTY(bool softCluster READ softCluster WRITE setSoftCluster NOTIFY softClusterChanged)
    Q_PROPERTY(bool showMissingLinks READ showMissingLinks WRITE setShowMissingLinks NOTIFY showMissingLinksChanged)
    Q_PROPERTY(QString overlayMode READ overlayMode WRITE setOverlayMode NOTIFY overlayModeChanged)
    Q_PROPERTY(bool hasEmbeddings READ hasEmbeddings NOTIFY semanticDataChanged)
    Q_PROPERTY(int shellCount READ shellCount NOTIFY semanticDataChanged)
    Q_PROPERTY(int weakCount READ weakCount NOTIFY semanticDataChanged)
    Q_PROPERTY(int bridgeNodeCount READ bridgeNodeCount NOTIFY semanticDataChanged)
    Q_PROPERTY(QVariantList clusterBadges READ clusterBadges NOTIFY clusterBadgesChanged)
    Q_PROPERTY(QVariantList activeGhostLinks READ activeGhostLinks NOTIFY activeGhostLinksChanged)
    Q_PROPERTY(QVariantList activeBridges READ activeBridges NOTIFY activeBridgesChanged)
    Q_PROPERTY(int nodeCount READ nodeCount NOTIFY countsChanged)
    Q_PROPERTY(int edgeCount READ edgeCount NOTIFY countsChanged)
    Q_PROPERTY(int layoutRevision READ layoutRevision NOTIFY layoutRevisionChanged)
    Q_PROPERTY(bool settling READ settling NOTIFY settlingChanged)
    Q_PROPERTY(QObject* labelModel READ labelModel CONSTANT)

    folio::GraphEngine m_engine;
    GraphLabelModel m_labelModel;
    QTimer m_timer;

    bool m_dark = false;
    bool m_reduced = false;
    bool m_panMode = false;
    int m_depth = 1;
    QString m_selectedId;
    QString m_focusCenterId;
    qreal m_fisheyeStrength = 0.32;
    qreal m_mouseInfluence = 0.20;
    bool m_softCluster = true;
    bool m_showMissingLinks = true;
    QString m_overlayMode = QStringLiteral("standard");
    int m_layoutRevision = 0;

    QVariantList m_clusterBadges;
    QVariantList m_activeGhostLinks;
    QVariantList m_activeBridges;
    QString m_lastClusterSig;
    QString m_lastGhostSig;
    QString m_lastBridgeSig;

    // Camera state (world coords at viewport center + zoom).
    float m_camX = 0.0f;
    float m_camY = 0.0f;
    float m_camZoom = 1.0f;
    float m_targetCamX = 0.0f;
    float m_targetCamY = 0.0f;
    float m_targetZoom = 1.0f;
    bool m_camAnimating = false;

    // Fisheye pointer/focus center easing.
    float m_fishX = 0.0f;
    float m_fishY = 0.0f;
    float m_targetFishX = 0.0f;
    float m_targetFishY = 0.0f;
    float m_fishMix = 0.0f;
    float m_targetFishMix = 0.0f;
    bool m_pointerInside = false;
    QPointF m_pointerPos;

    // Interaction state.
    int m_hoveredIdx = -1;
    int m_hoveredGhostIdx = -1;
    int m_pressIdx = -1;
    int m_pressGhostIdx = -1;
    int m_dragNodeIdx = -1;
    bool m_panning = false;
    bool m_movedDuringPress = false;
    bool m_doubleClickHandled = false;
    QPointF m_pressPos;
    QPointF m_lastPanPos;
    bool m_pendingFit = false;
    bool m_settling = false;

    // Projected snapshot consumed by updatePaintNode() on the SceneGraph thread.
    struct RenderHalo {
        float sx = 0.0f;
        float sy = 0.0f;
        float radius = 40.0f;
        uint8_t r = 96, g = 165, b = 250, a = 40;
    };
    struct RenderNode {
        float sx = 0.0f;
        float sy = 0.0f;
        float radius = 5.0f;
        bool isCenter = false;
        bool isSelected = false;
        bool isHovered = false;
        bool isNeighbor = false;
        bool isGhost = false;
        bool hasExtraRing = false;
        uint8_t ringR = 59, ringG = 130, ringB = 246, ringA = 200;
        bool visible = true;
        uint8_t r = 200, g = 200, b = 200, a = 255;
    };
    struct RenderEdge {
        float ax = 0.0f, ay = 0.0f;
        float bx = 0.0f, by = 0.0f;
        float bend = 0.0f;
        float width = 1.0f;
        bool arrow = false;
        bool arrowFromA = false;
        bool dashed = false;
        bool hovered = false;
        float targetR = 5.0f;
        uint8_t r = 140, g = 140, b = 140, a = 120;
    };
    struct ActiveGhostHit {
        int fromIdx = -1;
        int toIdx = -1;
        float ax = 0.0f, ay = 0.0f;
        float cx = 0.0f, cy = 0.0f;
        float bx = 0.0f, by = 0.0f;
        float midX = 0.0f, midY = 0.0f;
        float rawCos = 0.0f;
        float csls = 0.0f;
    };
    std::vector<RenderHalo> m_renderHalos;
    std::vector<RenderNode> m_renderNodes;
    std::vector<RenderEdge> m_renderEdges;
    std::vector<ActiveGhostHit> m_ghostHits;
    std::vector<int> m_nodeSlot; // nodeIdx -> index in m_renderNodes (-1 if culled)

    float effectiveFishR() const;
    float effectiveFishK() const;
    void updateFisheyeTarget();
    void syncFrameState();
    void ensureTicking();
    void onTick();
    int hitTest(const QPointF &pos) const;
    int hitTestGhostEdge(const QPointF &pos) const;
    void updateHover(const QPointF &pos);
    void applyFitTargets(bool instant);

public:
    explicit GraphCanvas(QQuickItem *parent = nullptr);

    bool dark() const { return m_dark; }
    void setDark(bool v);
    bool reduced() const { return m_reduced; }
    void setReduced(bool v);
    bool panMode() const { return m_panMode; }
    void setPanMode(bool v);
    int depth() const { return m_depth; }
    void setDepth(int v);
    QString selectedId() const { return m_selectedId; }
    void setSelectedId(const QString &id);
    QString focusCenterId() const { return m_focusCenterId; }
    void setFocusCenterId(const QString &id);
    qreal zoom() const { return m_camZoom; }
    void setZoom(qreal z);
    qreal fisheyeStrength() const { return m_fisheyeStrength; }
    void setFisheyeStrength(qreal s);
    qreal mouseInfluence() const { return m_mouseInfluence; }
    void setMouseInfluence(qreal v);
    bool softCluster() const { return m_softCluster; }
    void setSoftCluster(bool v);
    bool showMissingLinks() const { return m_showMissingLinks; }
    void setShowMissingLinks(bool v);
    QString overlayMode() const { return m_overlayMode; }
    void setOverlayMode(const QString &mode);
    bool hasEmbeddings() const { return m_engine.hasEmbeddings(); }
    int shellCount() const { return m_engine.shellCount(); }
    int weakCount() const { return m_engine.weakCount(); }
    int bridgeNodeCount() const { return m_engine.bridgeNodeCount(); }
    QVariantList clusterBadges() const { return m_clusterBadges; }
    QVariantList activeGhostLinks() const { return m_activeGhostLinks; }
    QVariantList activeBridges() const { return m_activeBridges; }
    int nodeCount() const { return static_cast<int>(m_engine.nodes().size()); }
    int edgeCount() const { return static_cast<int>(m_engine.edges().size()); }
    int layoutRevision() const { return m_layoutRevision; }
    bool settling() const { return m_settling; }
    QObject *labelModel() { return &m_labelModel; }

    void setSemanticVectors(const std::vector<folio::GraphVectorEntry> &allVaultVectors,
                            const QSet<QString> &dismissedPairs,
                            const QHash<QString, float> &weaknessByPartId);

    Q_INVOKABLE void setGraphData(QVariantList items, QVariantList links);
    Q_INVOKABLE QStringList weakPartIds() const;
    Q_INVOKABLE void fitView(bool instant = false);
    Q_INVOKABLE void relayout();
    Q_INVOKABLE void resetView();
    Q_INVOKABLE void zoomAt(qreal targetZoom, qreal sx, qreal sy);
    Q_INVOKABLE void focusOn(const QString &partId);
    Q_INVOKABLE QVariantMap screenToWorldPoint(qreal sx, qreal sy) const;
    Q_INVOKABLE QVariantList minimapPoints() const;

protected:
    QSGNode *updatePaintNode(QSGNode *oldNode, UpdatePaintNodeData *data) override;
    void geometryChange(const QRectF &newGeometry, const QRectF &oldGeometry) override;
    void mousePressEvent(QMouseEvent *event) override;
    void mouseMoveEvent(QMouseEvent *event) override;
    void mouseReleaseEvent(QMouseEvent *event) override;
    void mouseDoubleClickEvent(QMouseEvent *event) override;
    void hoverMoveEvent(QHoverEvent *event) override;
    void hoverLeaveEvent(QHoverEvent *event) override;
    void wheelEvent(QWheelEvent *event) override;

signals:
    void nodeClicked(QString partId);
    void nodeDoubleClicked(QString partId);
    void nodeContextMenu(QString partId, qreal sx, qreal sy);
    void ghostEdgeClicked(QString fromId, QString toId,
                          QString fromSid, QString toSid,
                          QString fromTitle, QString toTitle,
                          qreal score, qreal sx, qreal sy);
    void blankClicked();
    void blankDoubleClicked(qreal wx, qreal wy);

    void darkChanged();
    void reducedChanged();
    void panModeChanged();
    void depthChanged();
    void selectedIdChanged();
    void focusCenterIdChanged();
    void zoomChanged();
    void fisheyeStrengthChanged();
    void mouseInfluenceChanged();
    void softClusterChanged();
    void showMissingLinksChanged();
    void overlayModeChanged();
    void semanticDataChanged();
    void clusterBadgesChanged();
    void activeGhostLinksChanged();
    void activeBridgesChanged();
    void countsChanged();
    void layoutRevisionChanged();
    void settlingChanged();
};
