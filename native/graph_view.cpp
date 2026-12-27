#include "graph_view.h"
#include <QCursor>
#include <QHoverEvent>
#include <QMouseEvent>
#include <QSGGeometry>
#include <QSGGeometryNode>
#include <QSGVertexColorMaterial>
#include <QWheelEvent>
#include <algorithm>
#include <cmath>
#include <unordered_set>

namespace {

constexpr float kPi = 3.14159265358979323846f;
constexpr int kCircleSegments = 18;
constexpr int kCurveSegments = 8;
constexpr int kDashCurveSegments = 12;

struct Rgb { uint8_t r, g, b; };
constexpr Rgb kClusterPalette[8] = {
    {96, 165, 250},  // blue
    {52, 211, 153},  // emerald
    {245, 158, 11},  // amber
    {167, 139, 250}, // violet
    {244, 114, 182}, // pink
    {45, 212, 191},  // teal
    {251, 146, 60},  // orange
    {129, 140, 248}  // indigo
};
const char *const kClusterHex[8] = {
    "#60a5fa", "#34d399", "#f59e0b", "#a78bfa",
    "#f472b6", "#2dd4bf", "#fb923c", "#818cf8"
};

inline void setPremulVertex(QSGGeometry::ColoredPoint2D &v, float x, float y,
                            uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
    v.x = x;
    v.y = y;
    v.r = static_cast<unsigned char>((static_cast<unsigned>(r) * a + 127u) / 255u);
    v.g = static_cast<unsigned char>((static_cast<unsigned>(g) * a + 127u) / 255u);
    v.b = static_cast<unsigned char>((static_cast<unsigned>(b) * a + 127u) / 255u);
    v.a = static_cast<unsigned char>(a);
}

inline void pushQuad(std::vector<QSGGeometry::ColoredPoint2D> &verts,
                     float x0, float y0, uint8_t r0, uint8_t g0, uint8_t b0, uint8_t a0,
                     float x1, float y1, uint8_t r1, uint8_t g1, uint8_t b1, uint8_t a1,
                     float x2, float y2, uint8_t r2, uint8_t g2, uint8_t b2, uint8_t a2,
                     float x3, float y3, uint8_t r3, uint8_t g3, uint8_t b3, uint8_t a3) {
    QSGGeometry::ColoredPoint2D v0, v1, v2, v3;
    setPremulVertex(v0, x0, y0, r0, g0, b0, a0);
    setPremulVertex(v1, x1, y1, r1, g1, b1, a1);
    setPremulVertex(v2, x2, y2, r2, g2, b2, a2);
    setPremulVertex(v3, x3, y3, r3, g3, b3, a3);
    verts.push_back(v0);
    verts.push_back(v1);
    verts.push_back(v2);
    verts.push_back(v0);
    verts.push_back(v2);
    verts.push_back(v3);
}

void pushFeatheredSegment(std::vector<QSGGeometry::ColoredPoint2D> &verts,
                          float ax, float ay, float bx, float by,
                          float halfWidth,
                          uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
    const float dx = bx - ax;
    const float dy = by - ay;
    const float len = std::hypot(dx, dy);
    if (len < 0.05f) return;
    const float nx = -dy / len;
    const float ny = dx / len;
    const float inner = std::max(0.25f, halfWidth * 0.65f);
    const float outer = halfWidth + 0.85f;

    // Core opaque-alpha ribbon.
    pushQuad(verts,
             ax + nx * inner, ay + ny * inner, r, g, b, a,
             ax - nx * inner, ay - ny * inner, r, g, b, a,
             bx - nx * inner, by - ny * inner, r, g, b, a,
             bx + nx * inner, by + ny * inner, r, g, b, a);
    // Left anti-alias feather skirt.
    pushQuad(verts,
             ax + nx * outer, ay + ny * outer, r, g, b, 0,
             ax + nx * inner, ay + ny * inner, r, g, b, a,
             bx + nx * inner, by + ny * inner, r, g, b, a,
             bx + nx * outer, by + ny * outer, r, g, b, 0);
    // Right anti-alias feather skirt.
    pushQuad(verts,
             ax - nx * inner, ay - ny * inner, r, g, b, a,
             ax - nx * outer, ay - ny * outer, r, g, b, 0,
             bx - nx * outer, by - ny * outer, r, g, b, 0,
             bx - nx * inner, by - ny * inner, r, g, b, a);
}

void pushDisc(std::vector<QSGGeometry::ColoredPoint2D> &verts,
              float cx, float cy, float radius,
              uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
    QSGGeometry::ColoredPoint2D center;
    setPremulVertex(center, cx, cy, r, g, b, a);
    const float outer = radius + 0.9f;
    for (int i = 0; i < kCircleSegments; ++i) {
        const float a0 = (2.0f * kPi * static_cast<float>(i)) / static_cast<float>(kCircleSegments);
        const float a1 = (2.0f * kPi * static_cast<float>(i + 1)) / static_cast<float>(kCircleSegments);
        const float c0 = std::cos(a0), s0 = std::sin(a0);
        const float c1 = std::cos(a1), s1 = std::sin(a1);
        QSGGeometry::ColoredPoint2D p0, p1;
        setPremulVertex(p0, cx + c0 * radius, cy + s0 * radius, r, g, b, a);
        setPremulVertex(p1, cx + c1 * radius, cy + s1 * radius, r, g, b, a);
        verts.push_back(center);
        verts.push_back(p0);
        verts.push_back(p1);
        // Anti-aliased outer edge fringe.
        pushQuad(verts,
                 cx + c0 * radius, cy + s0 * radius, r, g, b, a,
                 cx + c0 * outer,  cy + s0 * outer,  r, g, b, 0,
                 cx + c1 * outer,  cy + s1 * outer,  r, g, b, 0,
                 cx + c1 * radius, cy + s1 * radius, r, g, b, a);
    }
}

void pushRing(std::vector<QSGGeometry::ColoredPoint2D> &verts,
              float cx, float cy, float rInner, float rOuter,
              uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
    const float fIn = std::max(0.0f, rInner - 0.7f);
    const float fOut = rOuter + 0.7f;
    for (int i = 0; i < kCircleSegments; ++i) {
        const float a0 = (2.0f * kPi * static_cast<float>(i)) / static_cast<float>(kCircleSegments);
        const float a1 = (2.0f * kPi * static_cast<float>(i + 1)) / static_cast<float>(kCircleSegments);
        const float c0 = std::cos(a0), s0 = std::sin(a0);
        const float c1 = std::cos(a1), s1 = std::sin(a1);
        pushQuad(verts,
                 cx + c0 * rInner, cy + s0 * rInner, r, g, b, a,
                 cx + c0 * rOuter, cy + s0 * rOuter, r, g, b, a,
                 cx + c1 * rOuter, cy + s1 * rOuter, r, g, b, a,
                 cx + c1 * rInner, cy + s1 * rInner, r, g, b, a);
        pushQuad(verts,
                 cx + c0 * fIn,    cy + s0 * fIn,    r, g, b, 0,
                 cx + c0 * rInner, cy + s0 * rInner, r, g, b, a,
                 cx + c1 * rInner, cy + s1 * rInner, r, g, b, a,
                 cx + c1 * fIn,    cy + s1 * fIn,    r, g, b, 0);
        pushQuad(verts,
                 cx + c0 * rOuter, cy + s0 * rOuter, r, g, b, a,
                 cx + c0 * fOut,   cy + s0 * fOut,   r, g, b, 0,
                 cx + c1 * fOut,   cy + s1 * fOut,   r, g, b, 0,
                 cx + c1 * rOuter, cy + s1 * rOuter, r, g, b, a);
    }
}

void uploadVerts(QSGGeometryNode *node, const std::vector<QSGGeometry::ColoredPoint2D> &verts) {
    auto *geom = node->geometry();
    geom->allocate(static_cast<int>(verts.size()));
    if (!verts.empty()) {
        std::memcpy(geom->vertexDataAsColoredPoint2D(), verts.data(),
                    verts.size() * sizeof(QSGGeometry::ColoredPoint2D));
    }
    node->markDirty(QSGNode::DirtyGeometry);
}

QSGGeometryNode *makeColoredNode() {
    auto *node = new QSGGeometryNode();
    auto *geom = new QSGGeometry(QSGGeometry::defaultAttributes_ColoredPoint2D(), 0);
    geom->setDrawingMode(QSGGeometry::DrawTriangles);
    node->setGeometry(geom);
    node->setFlag(QSGNode::OwnsGeometry);
    auto *mat = new QSGVertexColorMaterial();
    node->setMaterial(mat);
    node->setFlag(QSGNode::OwnsMaterial);
    return node;
}

} // namespace

// --- GraphLabelModel ---
int GraphLabelModel::rowCount(const QModelIndex &parent) const {
    return parent.isValid() ? 0 : static_cast<int>(m_rows.size());
}

QVariant GraphLabelModel::data(const QModelIndex &index, int role) const {
    if (!index.isValid() || index.row() < 0 || index.row() >= static_cast<int>(m_rows.size()))
        return {};
    const auto &row = m_rows[static_cast<size_t>(index.row())];
    switch (role) {
    case IdRole: return row.id;
    case LabelRole: return row.label;
    case XRole: return row.x;
    case YRole: return row.y;
    case ColorRole: return row.color;
    case OpacityRole: return row.opacity;
    case BoldRole: return row.bold;
    case VisibleRole: return row.visible;
    default: return {};
    }
}

QHash<int, QByteArray> GraphLabelModel::roleNames() const {
    return {
        {IdRole, "nodeId"},
        {LabelRole, "label"},
        {XRole, "x"},
        {YRole, "y"},
        {ColorRole, "color"},
        {OpacityRole, "opacity"},
        {BoldRole, "bold"},
        {VisibleRole, "visible"}
    };
}

void GraphLabelModel::syncRows(const std::vector<Row> &next) {
    bool sameShape = (m_rows.size() == next.size());
    if (sameShape) {
        for (size_t i = 0; i < next.size(); ++i) {
            if (m_rows[i].id != next[i].id) { sameShape = false; break; }
        }
    }
    if (!sameShape) {
        beginResetModel();
        m_rows = next;
        endResetModel();
        return;
    }
    if (next.empty()) return;
    m_rows = next;
    emit dataChanged(index(0), index(static_cast<int>(next.size()) - 1),
                     {LabelRole, XRole, YRole, ColorRole, OpacityRole, BoldRole, VisibleRole});
}

// --- GraphCanvas ---
GraphCanvas::GraphCanvas(QQuickItem *parent) : QQuickItem(parent) {
    setFlag(ItemHasContents, true);
    setAcceptHoverEvents(true);
    setAcceptedMouseButtons(Qt::LeftButton | Qt::RightButton | Qt::MiddleButton);
    setClip(true);

    m_timer.setInterval(16);
    connect(&m_timer, &QTimer::timeout, this, &GraphCanvas::onTick);
}

void GraphCanvas::setDark(bool v) {
    if (m_dark == v) return;
    m_dark = v;
    emit darkChanged();
    syncFrameState();
    update();
}

void GraphCanvas::setReduced(bool v) {
    if (m_reduced == v) return;
    m_reduced = v;
    emit reducedChanged();
    if (m_reduced) {
        m_fishMix = 0.0f;
        m_targetFishMix = 0.0f;
        m_engine.settle();
    }
    syncFrameState();
    update();
}

void GraphCanvas::setPanMode(bool v) {
    if (m_panMode == v) return;
    m_panMode = v;
    setCursor(m_panMode ? Qt::OpenHandCursor : Qt::ArrowCursor);
    emit panModeChanged();
}

void GraphCanvas::setDepth(int v) {
    const int clamped = std::clamp(v, 1, 5);
    if (m_depth == clamped) return;
    m_depth = clamped;
    emit depthChanged();
    if (m_engine.setFocus(m_focusCenterId, m_depth)) {
        m_layoutRevision++;
        emit layoutRevisionChanged();
        if (m_engine.focusActive()) fitView(m_reduced);
        else { syncFrameState(); update(); }
    }
}

void GraphCanvas::setSelectedId(const QString &id) {
    if (m_selectedId == id) return;
    m_selectedId = id;
    emit selectedIdChanged();
    updateFisheyeTarget();
    if (!m_reduced) ensureTicking();
    syncFrameState();
    update();
}

void GraphCanvas::setFocusCenterId(const QString &id) {
    if (m_focusCenterId == id) return;
    m_focusCenterId = id;
    emit focusCenterIdChanged();
    if (m_engine.setFocus(m_focusCenterId, m_depth)) {
        m_layoutRevision++;
        emit layoutRevisionChanged();
        fitView(m_reduced);
    }
    updateFisheyeTarget();
    if (!m_reduced) ensureTicking();
    syncFrameState();
    update();
}

void GraphCanvas::setZoom(qreal z) {
    const float clamped = std::clamp(static_cast<float>(z), 0.15f, 3.0f);
    if (std::abs(m_camZoom - clamped) < 1e-4f) return;
    m_camZoom = clamped;
    m_targetZoom = clamped;
    emit zoomChanged();
    syncFrameState();
    update();
}

void GraphCanvas::setFisheyeStrength(qreal s) {
    const qreal clamped = std::clamp(s, 0.0, 0.65);
    if (std::abs(m_fisheyeStrength - clamped) < 1e-4) return;
    m_fisheyeStrength = clamped;
    emit fisheyeStrengthChanged();
    updateFisheyeTarget();
    if (!m_reduced) ensureTicking();
    syncFrameState();
    update();
}

void GraphCanvas::setMouseInfluence(qreal v) {
    const qreal clamped = std::clamp(v, 0.0, 1.0);
    if (std::abs(m_mouseInfluence - clamped) < 1e-4) return;
    m_mouseInfluence = clamped;
    emit mouseInfluenceChanged();
    updateFisheyeTarget();
    if (!m_reduced) ensureTicking();
    syncFrameState();
    update();
}

void GraphCanvas::setSoftCluster(bool v) {
    if (m_softCluster == v) return;
    m_softCluster = v;
    m_engine.setSoftClusterEnabled(v);
    emit softClusterChanged();
    if (!m_reduced && m_engine.isRunning()) ensureTicking();
    syncFrameState();
    update();
}

void GraphCanvas::setShowMissingLinks(bool v) {
    if (m_showMissingLinks == v) return;
    m_showMissingLinks = v;
    m_engine.setIncludeFocusGhosts(v);
    emit showMissingLinksChanged();
    m_layoutRevision++;
    emit layoutRevisionChanged();
    syncFrameState();
    update();
}

void GraphCanvas::setOverlayMode(const QString &mode) {
    const QString norm = (mode == QLatin1String("clusters") || mode == QLatin1String("health") ||
                          mode == QLatin1String("bridges"))
                             ? mode
                             : QStringLiteral("standard");
    if (m_overlayMode == norm) return;
    m_overlayMode = norm;
    emit overlayModeChanged();
    syncFrameState();
    update();
}

void GraphCanvas::setSemanticVectors(const std::vector<folio::GraphVectorEntry> &allVaultVectors,
                                     const QSet<QString> &dismissedPairs,
                                     const QHash<QString, float> &weaknessByPartId) {
    m_engine.setSoftClusterEnabled(m_softCluster);
    m_engine.setIncludeFocusGhosts(m_showMissingLinks);
    m_engine.setSemanticVectors(allVaultVectors, dismissedPairs, weaknessByPartId);
    m_lastClusterSig.clear();
    m_lastGhostSig.clear();
    m_lastBridgeSig.clear();
    emit semanticDataChanged();
    m_layoutRevision++;
    emit layoutRevisionChanged();
    if (!m_reduced && m_engine.isRunning()) ensureTicking();
    syncFrameState();
    update();
}

QStringList GraphCanvas::weakPartIds() const {
    struct Entry { float score; QString id; };
    std::vector<Entry> list;
    for (const auto &nd : m_engine.nodes()) {
        if (nd.weakness > 0.2f || nd.doubtCount > 0) {
            list.push_back({nd.weakness + (nd.doubtCount > 0 ? 0.1f : 0.0f), nd.id});
        }
    }
    std::sort(list.begin(), list.end(), [](const Entry &a, const Entry &b) { return a.score > b.score; });
    QStringList out;
    out.reserve(static_cast<int>(list.size()));
    for (const auto &e : list) out.append(e.id);
    return out;
}

void GraphCanvas::updateFisheyeTarget() {
    if (m_reduced || m_fisheyeStrength <= 0.001) {
        m_targetFishMix = 0.0f;
        return;
    }
    const float vw = static_cast<float>(width());
    const float vh = static_cast<float>(height());
    if (vw < 4.0f || vh < 4.0f) {
        m_targetFishMix = 0.0f;
        return;
    }
    const auto &nodes = m_engine.nodes();
    const bool focusActive = m_engine.focusActive();
    const int selIdx = m_selectedId.isEmpty() ? -1 : m_engine.indexOf(m_selectedId);
    const int centerIdx = m_focusCenterId.isEmpty() ? -1 : m_engine.indexOf(m_focusCenterId);
    int anchorIdx = (centerIdx >= 0) ? centerIdx : selIdx;
    if (anchorIdx >= 0 && focusActive && nodes[static_cast<size_t>(anchorIdx)].focusDist < 0) {
        anchorIdx = -1;
    }
    const float mi = static_cast<float>(std::clamp(m_mouseInfluence, 0.0, 1.0));

    if (anchorIdx >= 0) {
        const auto &nd = nodes[static_cast<size_t>(anchorIdx)];
        const auto p = folio::GraphEngine::worldToScreen(
            nd.x, nd.y, m_camX, m_camY, m_camZoom, vw, vh, 0, 0, 0, 0);
        float tx = static_cast<float>(p.x());
        float ty = static_cast<float>(p.y());
        if (m_pointerInside && mi > 0.001f) {
            tx += (static_cast<float>(m_pointerPos.x()) - tx) * mi;
            ty += (static_cast<float>(m_pointerPos.y()) - ty) * mi;
        }
        // Bloom directly outward from the selected node rather than sliding from (0, 0).
        if (m_fishMix < 0.01f) {
            m_fishX = tx;
            m_fishY = ty;
        }
        m_targetFishX = tx;
        m_targetFishY = ty;
        m_targetFishMix = 1.0f;
        if (m_panning || m_dragNodeIdx >= 0) {
            m_fishX = tx;
            m_fishY = ty;
        }
    } else if (m_pointerInside && mi > 0.001f) {
        const float px = static_cast<float>(m_pointerPos.x());
        const float py = static_cast<float>(m_pointerPos.y());
        if (m_fishMix < 0.01f) {
            m_fishX = px;
            m_fishY = py;
        }
        m_targetFishX = px;
        m_targetFishY = py;
        m_targetFishMix = mi;
    } else {
        m_targetFishMix = 0.0f;
    }
}

float GraphCanvas::effectiveFishR() const {
    return std::max(140.0f, std::min(static_cast<float>(width()), static_cast<float>(height())) * 0.42f);
}

float GraphCanvas::effectiveFishK() const {
    if (m_reduced || m_fisheyeStrength <= 0.001) return 0.0f;
    return static_cast<float>(m_fisheyeStrength) * m_fishMix;
}

void GraphCanvas::setGraphData(QVariantList items, QVariantList links) {
    const bool firstLoad = m_engine.nodes().empty();
    const bool structural = m_engine.setData(items, links);
    m_engine.setFocus(m_focusCenterId, m_depth);
    emit countsChanged();
    m_layoutRevision++;
    emit layoutRevisionChanged();

    if (firstLoad && !m_engine.nodes().empty()) {
        if (width() > 32 && height() > 32) fitView(true);
        else m_pendingFit = true;
    } else if (structural && m_engine.focusActive()) {
        fitView(m_reduced);
    }
    syncFrameState();
    update();
    if (!m_reduced && m_engine.isRunning()) ensureTicking();
}

void GraphCanvas::applyFitTargets(bool instant) {
    const float vw = static_cast<float>(width());
    const float vh = static_cast<float>(height());
    if (vw < 40.0f || vh < 40.0f || m_engine.activeIndices().empty()) {
        m_pendingFit = true;
        return;
    }
    m_pendingFit = false;
    const auto b = m_engine.computeBounds(m_engine.focusActive());
    const float spanX = std::max(80.0f, b.maxX - b.minX);
    const float spanY = std::max(80.0f, b.maxY - b.minY);
    const float padX = 76.0f;
    const float padTop = 70.0f;
    const float padBottom = 96.0f;
    const float zx = (vw - padX) / spanX;
    const float zy = (vh - padTop - padBottom) / spanY;
    const float fitZ = std::clamp(std::min(zx, zy), 0.16f, m_engine.focusActive() ? 1.15f : 1.05f);
    const float cx = (b.minX + b.maxX) * 0.5f;
    const float cy = (b.minY + b.maxY) * 0.5f + (padBottom - padTop) * 0.5f / fitZ;

    m_targetCamX = cx;
    m_targetCamY = cy;
    m_targetZoom = fitZ;

    if (instant || m_reduced) {
        m_camX = m_targetCamX;
        m_camY = m_targetCamY;
        m_camZoom = m_targetZoom;
        m_camAnimating = false;
        emit zoomChanged();
    } else {
        m_camAnimating = true;
        ensureTicking();
    }
}

void GraphCanvas::fitView(bool instant) {
    applyFitTargets(instant);
    syncFrameState();
    update();
}

void GraphCanvas::relayout() {
    m_engine.relayout();
    m_layoutRevision++;
    emit layoutRevisionChanged();
    fitView(false);
}

void GraphCanvas::resetView() {
    m_hoveredIdx = -1;
    m_dragNodeIdx = -1;
    m_pressIdx = -1;
    m_panning = false;
    m_fishMix = 0.0f;
    m_targetFishMix = 0.0f;
    m_engine.relayout();
    m_layoutRevision++;
    emit layoutRevisionChanged();
    fitView(true);
}

void GraphCanvas::zoomAt(qreal targetZoom, qreal sx, qreal sy) {
    const float nextZ = std::clamp(static_cast<float>(targetZoom), 0.15f, 3.0f);
    if (std::abs(nextZ - m_camZoom) < 1e-4f) return;
    const float vw = static_cast<float>(width());
    const float vh = static_cast<float>(height());
    const float fishR = effectiveFishR();
    const float fishK = effectiveFishK();
    const auto beforeWorld = folio::GraphEngine::screenToWorld(
        static_cast<float>(sx), static_cast<float>(sy),
        m_camX, m_camY, m_camZoom, vw, vh, m_fishX, m_fishY, fishR, fishK);

    m_camAnimating = false;
    m_camZoom = nextZ;
    m_targetZoom = nextZ;

    const float dx = static_cast<float>(sx) - vw * 0.5f;
    const float dy = static_cast<float>(sy) - vh * 0.5f;
    // Keep the unwarped world point anchored tightly under the cursor.
    m_camX = static_cast<float>(beforeWorld.x()) - dx / nextZ;
    m_camY = static_cast<float>(beforeWorld.y()) - dy / nextZ;
    m_targetCamX = m_camX;
    m_targetCamY = m_camY;

    emit zoomChanged();
    syncFrameState();
    update();
}

void GraphCanvas::focusOn(const QString &partId) {
    const int idx = m_engine.indexOf(partId);
    if (idx < 0) return;
    const auto &nd = m_engine.nodes()[static_cast<size_t>(idx)];
    m_targetCamX = nd.x;
    m_targetCamY = nd.y;
    m_targetZoom = std::max(m_camZoom, 0.9f);
    if (m_reduced) {
        m_camX = m_targetCamX;
        m_camY = m_targetCamY;
        m_camZoom = m_targetZoom;
        m_camAnimating = false;
        emit zoomChanged();
    } else {
        m_camAnimating = true;
        ensureTicking();
    }
    syncFrameState();
    update();
}

QVariantMap GraphCanvas::screenToWorldPoint(qreal sx, qreal sy) const {
    const auto pt = folio::GraphEngine::screenToWorld(
        static_cast<float>(sx), static_cast<float>(sy),
        m_camX, m_camY, m_camZoom,
        static_cast<float>(width()), static_cast<float>(height()),
        m_fishX, m_fishY, effectiveFishR(), effectiveFishK());
    return {{"x", pt.x()}, {"y", pt.y()}};
}

QVariantList GraphCanvas::minimapPoints() const {
    QVariantList out;
    const auto &active = m_engine.activeIndices();
    if (active.empty()) return out;
    const auto b = m_engine.computeBounds(false);
    const float spanX = std::max(1.0f, b.maxX - b.minX);
    const float spanY = std::max(1.0f, b.maxY - b.minY);
    const auto &nodes = m_engine.nodes();
    out.reserve(static_cast<int>(active.size()));
    for (int idx : active) {
        const auto &nd = nodes[static_cast<size_t>(idx)];
        out.append(QVariantMap{
            {"nx", (nd.x - b.minX) / spanX},
            {"ny", (nd.y - b.minY) / spanY},
            {"color", nd.colorKey},
            {"active", nd.id == m_selectedId || nd.id == m_focusCenterId}
        });
    }
    return out;
}

void GraphCanvas::ensureTicking() {
    if (!m_timer.isActive()) m_timer.start();
    const bool nowSettling = !m_reduced && m_engine.isRunning();
    if (m_settling != nowSettling) {
        m_settling = nowSettling;
        emit settlingChanged();
    }
}

void GraphCanvas::onTick() {
    bool keepGoing = false;

    if (!m_reduced && (m_engine.isRunning() || m_dragNodeIdx >= 0)) {
        m_engine.step();
        if (m_engine.isRunning() || m_dragNodeIdx >= 0) keepGoing = true;
        else m_engine.settle();
        m_layoutRevision++;
        emit layoutRevisionChanged();
    }

    if (m_camAnimating) {
        const float dx = m_targetCamX - m_camX;
        const float dy = m_targetCamY - m_camY;
        const float dz = m_targetZoom - m_camZoom;
        if (std::abs(dx) < 0.35f && std::abs(dy) < 0.35f && std::abs(dz) < 0.002f) {
            m_camX = m_targetCamX;
            m_camY = m_targetCamY;
            m_camZoom = m_targetZoom;
            m_camAnimating = false;
        } else {
            m_camX += dx * 0.20f;
            m_camY += dy * 0.20f;
            m_camZoom += dz * 0.20f;
            keepGoing = true;
        }
        emit zoomChanged();
    }

    // Smooth fisheye center & intensity easing.
    const float fdx = m_targetFishX - m_fishX;
    const float fdy = m_targetFishY - m_fishY;
    const float fdm = m_targetFishMix - m_fishMix;
    if (std::abs(fdx) > 0.5f || std::abs(fdy) > 0.5f || std::abs(fdm) > 0.006f) {
        m_fishX += fdx * 0.22f;
        m_fishY += fdy * 0.22f;
        m_fishMix += fdm * 0.16f;
        keepGoing = true;
    } else {
        m_fishX = m_targetFishX;
        m_fishY = m_targetFishY;
        m_fishMix = m_targetFishMix;
    }

    syncFrameState();
    update();

    const bool nowSettling = !m_reduced && m_engine.isRunning();
    if (m_settling != nowSettling) {
        m_settling = nowSettling;
        emit settlingChanged();
    }

    if (!keepGoing) {
        m_timer.stop();
        if (m_settling) {
            m_settling = false;
            emit settlingChanged();
        }
    }
}

void GraphCanvas::syncFrameState() {
    const float vw = static_cast<float>(width());
    const float vh = static_cast<float>(height());
    const auto &nodes = m_engine.nodes();
    const auto &edges = m_engine.edges();
    const auto &active = m_engine.activeIndices();
    const auto &adj = m_engine.adj();
    const bool focusActive = m_engine.focusActive();
    const bool isClusterMode = (m_overlayMode == QLatin1String("clusters"));
    const bool isHealthMode = (m_overlayMode == QLatin1String("health"));
    const bool isBridgeMode = (m_overlayMode == QLatin1String("bridges"));

    m_nodeSlot.assign(nodes.size(), -1);
    m_renderHalos.clear();
    m_renderNodes.clear();
    m_renderNodes.reserve(active.size());
    m_renderEdges.clear();
    m_ghostHits.clear();

    if (vw < 4.0f || vh < 4.0f || active.empty()) {
        m_labelModel.syncRows({});
        if (!m_clusterBadges.isEmpty()) { m_clusterBadges.clear(); m_lastClusterSig.clear(); emit clusterBadgesChanged(); }
        if (!m_activeGhostLinks.isEmpty()) { m_activeGhostLinks.clear(); m_lastGhostSig.clear(); emit activeGhostLinksChanged(); }
        if (!m_activeBridges.isEmpty()) { m_activeBridges.clear(); m_lastBridgeSig.clear(); emit activeBridgesChanged(); }
        return;
    }

    const int selIdx = m_selectedId.isEmpty() ? -1 : m_engine.indexOf(m_selectedId);
    const int centerIdx = m_focusCenterId.isEmpty() ? -1 : m_engine.indexOf(m_focusCenterId);
    const int highlightIdx = (m_hoveredIdx >= 0) ? m_hoveredIdx : (centerIdx >= 0 ? centerIdx : selIdx);
    const int ghostCenterIdx = (centerIdx >= 0) ? centerIdx : (selIdx >= 0 ? selIdx : m_hoveredIdx);

    updateFisheyeTarget();

    std::unordered_set<int> highlightNeighbors;
    if (highlightIdx >= 0 && highlightIdx < static_cast<int>(adj.size())) {
        for (int nb : adj[static_cast<size_t>(highlightIdx)]) highlightNeighbors.insert(nb);
    }

    std::unordered_set<int> ghostTargetsSet;
    if (m_showMissingLinks && m_engine.hasEmbeddings() && ghostCenterIdx >= 0) {
        for (const auto &ge : m_engine.ghostEdgesFor(ghostCenterIdx)) {
            ghostTargetsSet.insert(ge.b);
        }
    }

    const float fishR = effectiveFishR();
    const float fishK = effectiveFishK();
    const float dotScale = std::clamp(std::sqrt(m_camZoom), 0.72f, 1.25f);
    const float overviewLabelFade = std::clamp((m_camZoom - 0.36f) / 0.24f, 0.0f, 1.0f);

    // Translucent semantic cluster halos (overview in clusters/health modes).
    QVariantList nextClusterBadges;
    QString clusterSig;
    if ((isClusterMode || isHealthMode) && !focusActive && m_engine.hasEmbeddings()) {
        for (const auto &c : m_engine.clusters()) {
            if (c.memberIndices.size() < 2) continue;
            const auto sp = folio::GraphEngine::worldToScreen(
                c.cx, c.cy, m_camX, m_camY, m_camZoom, vw, vh, m_fishX, m_fishY, fishR, fishK);
            const float sx = static_cast<float>(sp.x());
            const float sy = static_cast<float>(sp.y());
            const float sr = std::clamp(c.radius * m_camZoom, 30.0f, 420.0f);
            if (sx + sr < -40.0f || sx - sr > vw + 40.0f || sy + sr < -40.0f || sy - sr > vh + 40.0f) continue;

            Rgb rgb = kClusterPalette[c.id % 8];
            uint8_t ha = m_dark ? 28 : 24;
            if (isHealthMode) {
                if (c.avgWeakness > 0.22f) { rgb = {239, 68, 68}; ha = m_dark ? 42 : 34; }
                else if (c.shellCount > 0) { rgb = {234, 179, 8}; ha = m_dark ? 34 : 28; }
                else { rgb = {100, 116, 139}; ha = m_dark ? 18 : 16; }
            }
            m_renderHalos.push_back({sx, sy, sr, rgb.r, rgb.g, rgb.b, ha});

            const float bx = std::clamp(sx, 72.0f, std::max(72.0f, vw - 140.0f));
            const float by = std::clamp(sy - sr - 10.0f, 52.0f, std::max(52.0f, vh - 96.0f));
            QStringList memberIds;
            memberIds.reserve(static_cast<int>(c.memberIndices.size()));
            QVariantList previewTitles;
            for (int mi : c.memberIndices) {
                const auto &mnd = nodes[static_cast<size_t>(mi)];
                memberIds.append(mnd.id);
                if (previewTitles.size() < 5) {
                    previewTitles.append(QVariantMap{{"id", mnd.id}, {"title", mnd.label}, {"isShell", mnd.isShell}});
                }
            }
            nextClusterBadges.append(QVariantMap{
                {"id", c.id},
                {"label", c.label},
                {"count", static_cast<int>(c.memberIndices.size())},
                {"shellCount", c.shellCount},
                {"avgWeakness", c.avgWeakness},
                {"color", QString::fromLatin1(kClusterHex[c.id % 8])},
                {"x", bx},
                {"y", by},
                {"memberIds", memberIds},
                {"previewItems", previewTitles},
                {"centerId", c.centerNodeIdx >= 0 ? nodes[static_cast<size_t>(c.centerNodeIdx)].id : QString()}
            });
            clusterSig += QString::number(c.id) + ':' + QString::number(int(bx)) + ',' + QString::number(int(by)) + ';';
        }
    }
    if (clusterSig != m_lastClusterSig) {
        m_lastClusterSig = clusterSig;
        m_clusterBadges = std::move(nextClusterBadges);
        emit clusterBadgesChanged();
    }

    std::vector<GraphLabelModel::Row> labelRows;
    labelRows.reserve(active.size());

    for (int idx : active) {
        const auto &nd = nodes[static_cast<size_t>(idx)];
        const auto sp = folio::GraphEngine::worldToScreen(
            nd.x, nd.y, m_camX, m_camY, m_camZoom, vw, vh, m_fishX, m_fishY, fishR, fishK);
        const float sx = static_cast<float>(sp.x());
        const float sy = static_cast<float>(sp.y());

        const bool isCenter = (idx == centerIdx);
        const bool isSelected = (idx == selIdx);
        const bool isHovered = (idx == m_hoveredIdx);
        const bool isNeighbor = highlightNeighbors.contains(idx);
        const bool isGhost = nd.isGhostTarget || ghostTargetsSet.contains(idx);
        const bool isLit = isCenter || isSelected || isHovered || isNeighbor || isGhost;

        // Blue highlight for selected/center node — NEVER enlarge the dot radius!
        const float baseR = std::clamp(4.5f + std::sqrt(static_cast<float>(nd.degree)) * 1.4f, 4.5f, 9.5f);
        const float r = baseR * dotScale;

        uint8_t cr = 200, cg = 200, cb = 200, ca = 230;
        bool hasExtraRing = false;
        uint8_t ringR = 59, ringG = 130, ringB = 246, ringA = 200;

        if (isCenter || isSelected || isHovered) {
            cr = 59; cg = 130; cb = 246; ca = 255; // #3b82f6
        } else if (isHealthMode) {
            if (nd.weakness > 0.22f || nd.doubtCount > 0) {
                cr = 239; cg = 68; cb = 68; ca = 245;
                hasExtraRing = true; ringR = 249; ringG = 115; ringB = 22; ringA = 195;
            } else if (nd.isShell) {
                cr = 234; cg = 179; cb = 8; ca = 240;
                hasExtraRing = true; ringR = 234; ringG = 179; ringB = 8; ringA = 185;
            } else if (nd.degree == 0 && nd.hasHighSimOrphan) {
                cr = 168; cg = 85; cb = 247; ca = 235;
                hasExtraRing = true; ringR = 168; ringG = 85; ringB = 247; ringA = 155;
            } else if (nd.weakness < -0.2f) {
                cr = 16; cg = 185; cb = 129; ca = 235;
            } else {
                if (m_dark) { cr = 120; cg = 128; cb = 140; ca = 120; }
                else { cr = 156; cg = 163; cb = 175; ca = 125; }
            }
        } else if (isBridgeMode) {
            if (nd.bridgeCount > 0) {
                cr = 6; cg = 182; cb = 212; ca = 250;
                hasExtraRing = true; ringR = 34; ringG = 211; ringB = 238; ringA = 200;
            } else {
                if (m_dark) { cr = 110; cg = 118; cb = 130; ca = 95; }
                else { cr = 160; cg = 168; cb = 178; ca = 100; }
            }
        } else if (isClusterMode && nd.clusterId >= 0) {
            const Rgb rgb = kClusterPalette[nd.clusterId % 8];
            cr = rgb.r; cg = rgb.g; cb = rgb.b;
            ca = (highlightIdx >= 0 && !focusActive && !isNeighbor && !isGhost) ? 140 : 240;
            if (isGhost) { hasExtraRing = true; ringR = 245; ringG = 158; ringB = 11; ringA = 195; }
        } else if (isGhost && ghostCenterIdx >= 0) {
            cr = 245; cg = 158; cb = 11; ca = 245; // amber potential missing-link target
            hasExtraRing = true; ringR = 245; ringG = 158; ringB = 11; ringA = 190;
        } else if (highlightIdx >= 0 && !focusActive && !isNeighbor) {
            if (m_dark) { cr = 128; cg = 136; cb = 148; ca = 120; }
            else { cr = 148; cg = 156; cb = 166; ca = 120; }
        } else if (isNeighbor && highlightIdx >= 0) {
            if (m_dark) { cr = 147; cg = 197; cb = 253; ca = 245; }
            else { cr = 59; cg = 130; cb = 246; ca = 235; }
        } else {
            if (m_dark) { cr = 216; cg = 222; cb = 230; ca = nd.degree > 0 ? 235 : 165; }
            else { cr = 68; cg = 74; cb = 82; ca = nd.degree > 0 ? 230 : 150; }
        }

        const bool inView = (sx >= -190.0f && sx <= vw + 60.0f && sy >= -40.0f && sy <= vh + 40.0f);
        m_nodeSlot[static_cast<size_t>(idx)] = static_cast<int>(m_renderNodes.size());
        m_renderNodes.push_back({sx, sy, r, isCenter, isSelected, isHovered, isNeighbor, isGhost,
                                 hasExtraRing, ringR, ringG, ringB, ringA, inView, cr, cg, cb, ca});

        qreal lOpacity = 0.0;
        if (focusActive) {
            lOpacity = (nd.focusDist <= 1 || isLit) ? 1.0 : 0.88;
        } else if (isLit) {
            lOpacity = 1.0;
        } else if (isBridgeMode && nd.bridgeCount > 0) {
            lOpacity = 1.0;
        } else if (isHealthMode && (nd.weakness > 0.22f || nd.isShell || nd.doubtCount > 0)) {
            lOpacity = 0.95;
        } else if (nd.degree >= 2) {
            lOpacity = std::max(0.55, static_cast<double>(overviewLabelFade));
        } else {
            lOpacity = overviewLabelFade;
        }

        if (inView && lOpacity > 0.04) {
            GraphLabelModel::Row lr;
            lr.id = nd.id;
            lr.label = nd.label;
            lr.x = sx + r + 6.0f;
            lr.y = sy - 8.5f;
            if (isCenter || isSelected || isHovered) {
                lr.color = m_dark ? QColor("#60a5fa") : QColor("#2563eb");
            } else if (isGhost && ghostCenterIdx >= 0 && !isNeighbor) {
                lr.color = m_dark ? QColor("#fbbf24") : QColor("#b45309");
            } else if (isBridgeMode && nd.bridgeCount > 0) {
                lr.color = m_dark ? QColor("#22d3ee") : QColor("#0e7490");
            } else if (isHealthMode && (nd.weakness > 0.22f || nd.doubtCount > 0)) {
                lr.color = m_dark ? QColor("#fca5a5") : QColor("#b91c1c");
            } else if (isHealthMode && nd.isShell) {
                lr.color = m_dark ? QColor("#fde047") : QColor("#a16207");
            } else if (isNeighbor && highlightIdx >= 0) {
                lr.color = m_dark ? QColor("#dbeafe") : QColor("#1e3a8a");
            } else {
                lr.color = m_dark ? QColor("#e5e7eb") : QColor("#27272a");
            }
            lr.opacity = lOpacity;
            lr.bold = isCenter || isSelected;
            lr.visible = true;
            labelRows.push_back(std::move(lr));
        }
    }

    m_renderEdges.reserve(edges.size() + 6);
    for (const auto &e : edges) {
        const int sa = m_nodeSlot[static_cast<size_t>(e.a)];
        const int sb = m_nodeSlot[static_cast<size_t>(e.b)];
        if (sa < 0 || sb < 0) continue;
        const auto &na = m_renderNodes[static_cast<size_t>(sa)];
        const auto &nb = m_renderNodes[static_cast<size_t>(sb)];
        if (!na.visible && !nb.visible) continue;

        const bool touchHighlight = (highlightIdx >= 0) && (e.a == highlightIdx || e.b == highlightIdx);
        const float len = std::hypot(nb.sx - na.sx, nb.sy - na.sy);
        const float bend = (e.a < e.b ? 1.0f : -1.0f) * std::min(14.0f, len * 0.055f);

        RenderEdge re;
        re.ax = na.sx; re.ay = na.sy;
        re.bx = nb.sx; re.by = nb.sy;
        re.bend = bend;
        re.arrow = (e.kind == 2 || e.kind == 3);
        re.arrowFromA = (e.from == e.a);
        re.targetR = re.arrowFromA ? nb.radius : na.radius;

        if (touchHighlight) {
            re.r = m_dark ? 96 : 59;
            re.g = m_dark ? 165 : 130;
            re.b = m_dark ? 250 : 246;
            re.a = 225;
            re.width = 1.75f;
        } else if (focusActive) {
            re.r = m_dark ? 96 : 100;
            re.g = m_dark ? 165 : 116;
            re.b = m_dark ? 250 : 139;
            re.a = 135;
            re.width = 1.2f;
        } else if (highlightIdx >= 0) {
            re.r = m_dark ? 96 : 148;
            re.g = m_dark ? 104 : 158;
            re.b = m_dark ? 116 : 168;
            re.a = 55;
            re.width = 0.9f;
        } else {
            re.r = m_dark ? 110 : 140;
            re.g = m_dark ? 118 : 150;
            re.b = m_dark ? 130 : 152;
            re.a = isBridgeMode ? 55 : 110;
            re.width = 1.0f;
        }
        m_renderEdges.push_back(re);
    }

    // Active dashed missing-link ghost edges around focused / selected / hovered node.
    QVariantList nextGhostList;
    QString ghostSig;
    if (m_showMissingLinks && m_engine.hasEmbeddings() && ghostCenterIdx >= 0) {
        const auto &ghosts = m_engine.ghostEdgesFor(ghostCenterIdx);
        const int sa = m_nodeSlot[static_cast<size_t>(ghostCenterIdx)];
        if (sa >= 0) {
            const auto &na = m_renderNodes[static_cast<size_t>(sa)];
            for (size_t gi = 0; gi < ghosts.size(); ++gi) {
                const auto &ge = ghosts[gi];
                const int sb = m_nodeSlot[static_cast<size_t>(ge.b)];
                if (sb < 0) continue;
                const auto &nb = m_renderNodes[static_cast<size_t>(sb)];
                if (!na.visible && !nb.visible) continue;
                const float dx = nb.sx - na.sx;
                const float dy = nb.sy - na.sy;
                const float len = std::max(1.0f, std::hypot(dx, dy));
                const float bend = (ge.a < ge.b ? 1.0f : -1.0f) * std::min(22.0f, len * 0.085f);
                const float cx = (na.sx + nb.sx) * 0.5f - (dy / len) * bend;
                const float cy = (na.sy + nb.sy) * 0.5f + (dx / len) * bend;
                const float midX = 0.25f * na.sx + 0.5f * cx + 0.25f * nb.sx;
                const float midY = 0.25f * na.sy + 0.5f * cy + 0.25f * nb.sy;

                const bool gHov = (static_cast<int>(m_ghostHits.size()) == m_hoveredGhostIdx);
                RenderEdge re;
                re.ax = na.sx; re.ay = na.sy;
                re.bx = nb.sx; re.by = nb.sy;
                re.bend = bend;
                re.dashed = true;
                re.hovered = gHov;
                re.width = gHov ? 2.6f : 1.75f;
                re.r = gHov ? 251 : 245;
                re.g = gHov ? 191 : 158;
                re.b = gHov ? 36 : 11;
                re.a = gHov ? 255 : 210;
                m_renderEdges.push_back(re);

                m_ghostHits.push_back({ge.a, ge.b, na.sx, na.sy, cx, cy, nb.sx, nb.sy, midX, midY, ge.rawCos, ge.csls});
                const auto &fa = nodes[static_cast<size_t>(ge.a)];
                const auto &fb = nodes[static_cast<size_t>(ge.b)];
                nextGhostList.append(QVariantMap{
                    {"fromId", fa.id}, {"toId", fb.id},
                    {"fromSid", fa.sid}, {"toSid", fb.sid},
                    {"fromTitle", fa.label}, {"toTitle", fb.label},
                    {"rawCos", ge.rawCos}, {"csls", ge.csls},
                    {"midX", midX}, {"midY", midY}
                });
                ghostSig += fa.id + '>' + fb.id + ':' + QString::number(int(midX)) + ',' + QString::number(int(midY)) + ';';
            }
        }
    }
    if (ghostSig != m_lastGhostSig) {
        m_lastGhostSig = ghostSig;
        m_activeGhostLinks = std::move(nextGhostList);
        emit activeGhostLinksChanged();
    }

    // Active cross-document semantic bridges for selected/focused node.
    QVariantList nextBridges;
    QString bridgeSig;
    const int bridgeIdx = (centerIdx >= 0) ? centerIdx : (selIdx >= 0 ? selIdx : m_hoveredIdx);
    if (m_engine.hasEmbeddings() && bridgeIdx >= 0) {
        const auto &bList = m_engine.bridgesFor(bridgeIdx);
        const auto &src = nodes[static_cast<size_t>(bridgeIdx)];
        for (const auto &bt : bList) {
            nextBridges.append(QVariantMap{
                {"sourceId", src.id},
                {"sourceTitle", src.label},
                {"docId", bt.docId},
                {"docTitle", bt.docTitle},
                {"partId", bt.partId},
                {"title", bt.title},
                {"score", bt.rawCos},
                {"csls", bt.csls}
            });
            bridgeSig += src.id + '>' + bt.partId + ';';
        }
    }
    if (bridgeSig != m_lastBridgeSig) {
        m_lastBridgeSig = bridgeSig;
        m_activeBridges = std::move(nextBridges);
        emit activeBridgesChanged();
    }

    m_labelModel.syncRows(labelRows);
}

QSGNode *GraphCanvas::updatePaintNode(QSGNode *oldNode, UpdatePaintNodeData *) {
    QSGNode *root = oldNode;
    QSGGeometryNode *haloNode = nullptr;
    QSGGeometryNode *edgesNode = nullptr;
    QSGGeometryNode *nodesNode = nullptr;

    if (!root) {
        root = new QSGNode();
        haloNode = makeColoredNode();
        edgesNode = makeColoredNode();
        nodesNode = makeColoredNode();
        root->appendChildNode(haloNode);
        root->appendChildNode(edgesNode);
        root->appendChildNode(nodesNode);
    } else {
        haloNode = static_cast<QSGGeometryNode *>(root->firstChild());
        edgesNode = static_cast<QSGGeometryNode *>(haloNode->nextSibling());
        nodesNode = static_cast<QSGGeometryNode *>(edgesNode->nextSibling());
    }

    std::vector<QSGGeometry::ColoredPoint2D> haloVerts;
    haloVerts.reserve(m_renderHalos.size() * (kCircleSegments * 9 + 18));
    for (const auto &h : m_renderHalos) {
        pushDisc(haloVerts, h.sx, h.sy, h.radius, h.r, h.g, h.b, h.a);
        pushRing(haloVerts, h.sx, h.sy, std::max(0.0f, h.radius - 1.2f), h.radius + 0.6f,
                 h.r, h.g, h.b, static_cast<uint8_t>(std::min<int>(255, int(h.a) * 3)));
    }
    uploadVerts(haloNode, haloVerts);

    std::vector<QSGGeometry::ColoredPoint2D> edgeVerts;
    edgeVerts.reserve(m_renderEdges.size() * (kCurveSegments * 18 + 3));
    for (const auto &e : m_renderEdges) {
        const float dx = e.bx - e.ax;
        const float dy = e.by - e.ay;
        const float len = std::max(1.0f, std::hypot(dx, dy));
        const float cx = (e.ax + e.bx) * 0.5f - (dy / len) * e.bend;
        const float cy = (e.ay + e.by) * 0.5f + (dx / len) * e.bend;
        const float hw = e.width * 0.5f;

        if (e.dashed) {
            float px = e.ax, py = e.ay;
            for (int s = 1; s <= kDashCurveSegments; ++s) {
                const float t = static_cast<float>(s) / static_cast<float>(kDashCurveSegments);
                const float omt = 1.0f - t;
                const float qx = omt * omt * e.ax + 2.0f * omt * t * cx + t * t * e.bx;
                const float qy = omt * omt * e.ay + 2.0f * omt * t * cy + t * t * e.by;
                if (s % 2 == 1) {
                    pushFeatheredSegment(edgeVerts, px, py, qx, qy, hw, e.r, e.g, e.b, e.a);
                }
                px = qx;
                py = qy;
            }
            continue;
        }

        float px = e.ax, py = e.ay;
        for (int s = 1; s <= kCurveSegments; ++s) {
            const float t = static_cast<float>(s) / static_cast<float>(kCurveSegments);
            const float omt = 1.0f - t;
            const float qx = omt * omt * e.ax + 2.0f * omt * t * cx + t * t * e.bx;
            const float qy = omt * omt * e.ay + 2.0f * omt * t * cy + t * t * e.by;
            pushFeatheredSegment(edgeVerts, px, py, qx, qy, hw, e.r, e.g, e.b, e.a);
            px = qx;
            py = qy;
        }

        if (e.arrow) {
            const float sx = e.arrowFromA ? e.bx : e.ax;
            const float sy = e.arrowFromA ? e.by : e.ay;
            const float tx = sx - cx;
            const float ty = sy - cy;
            const float tl = std::max(1.0f, std::hypot(tx, ty));
            const float ux = tx / tl, uy = ty / tl;
            const float tipX = sx - ux * (e.targetR + 2.0f);
            const float tipY = sy - uy * (e.targetR + 2.0f);
            const float backX = tipX - ux * 7.5f;
            const float backY = tipY - uy * 7.5f;
            QSGGeometry::ColoredPoint2D v0, v1, v2;
            setPremulVertex(v0, tipX, tipY, e.r, e.g, e.b, e.a);
            setPremulVertex(v1, backX - uy * 3.6f, backY + ux * 3.6f, e.r, e.g, e.b, e.a);
            setPremulVertex(v2, backX + uy * 3.6f, backY - ux * 3.6f, e.r, e.g, e.b, e.a);
            edgeVerts.push_back(v0);
            edgeVerts.push_back(v1);
            edgeVerts.push_back(v2);
        }
    }
    uploadVerts(edgesNode, edgeVerts);

    std::vector<QSGGeometry::ColoredPoint2D> nodeVerts;
    nodeVerts.reserve(m_renderNodes.size() * (kCircleSegments * 9 + 18));
    for (const auto &n : m_renderNodes) {
        if (!n.visible) continue;
        if (n.isCenter || n.isSelected) {
            // Concentric blue ring around focus/selected node — dot itself stays un-enlarged!
            pushRing(nodeVerts, n.sx, n.sy, n.radius + 2.6f, n.radius + 4.4f, 59, 130, 246, 230);
        } else if (n.isHovered) {
            pushRing(nodeVerts, n.sx, n.sy, n.radius + 2.0f, n.radius + 4.2f, 96, 165, 250, 140);
        } else if (n.hasExtraRing) {
            pushRing(nodeVerts, n.sx, n.sy, n.radius + 2.0f, n.radius + 3.7f, n.ringR, n.ringG, n.ringB, n.ringA);
        }
        pushDisc(nodeVerts, n.sx, n.sy, n.radius, n.r, n.g, n.b, n.a);
    }
    uploadVerts(nodesNode, nodeVerts);

    return root;
}

void GraphCanvas::geometryChange(const QRectF &newGeometry, const QRectF &oldGeometry) {
    QQuickItem::geometryChange(newGeometry, oldGeometry);
    if (newGeometry.size() == oldGeometry.size()) return;
    if (m_pendingFit && newGeometry.width() > 32 && newGeometry.height() > 32) {
        applyFitTargets(true);
    } else if (m_engine.focusActive() && newGeometry.width() > 32 && newGeometry.height() > 32) {
        applyFitTargets(m_reduced);
    }
    syncFrameState();
    update();
}

int GraphCanvas::hitTest(const QPointF &pos) const {
    const auto &active = m_engine.activeIndices();
    const auto &nodes = m_engine.nodes();
    const bool focusActive = m_engine.focusActive();
    int bestIdx = -1;
    float bestDist = 1e9f;

    for (int idx : active) {
        const int slot = m_nodeSlot[static_cast<size_t>(idx)];
        if (slot < 0) continue;
        const auto &rn = m_renderNodes[static_cast<size_t>(slot)];
        if (!rn.visible) continue;
        const float dx = static_cast<float>(pos.x()) - rn.sx;
        const float dy = static_cast<float>(pos.y()) - rn.sy;
        const float hitR = std::max(12.0f, rn.radius + 6.0f);
        const float d = std::hypot(dx, dy);
        if (d <= hitR && d < bestDist) {
            bestDist = d;
            bestIdx = idx;
            continue;
        }
        if (bestIdx < 0 && (focusActive || m_camZoom >= 0.48f)) {
            const float lw = nodes[static_cast<size_t>(idx)].labelWidth;
            if (pos.x() >= rn.sx + rn.radius && pos.x() <= rn.sx + rn.radius + lw + 8.0f &&
                pos.y() >= rn.sy - 11.0f && pos.y() <= rn.sy + 11.0f) {
                bestIdx = idx;
            }
        }
    }
    return bestIdx;
}

int GraphCanvas::hitTestGhostEdge(const QPointF &pos) const {
    if (m_ghostHits.empty()) return -1;
    const float px = static_cast<float>(pos.x());
    const float py = static_cast<float>(pos.y());
    int best = -1;
    float bestDist = 11.5f;
    for (size_t i = 0; i < m_ghostHits.size(); ++i) {
        const auto &g = m_ghostHits[i];
        for (int s = 1; s < 12; ++s) {
            const float t = static_cast<float>(s) / 12.0f;
            const float omt = 1.0f - t;
            const float qx = omt * omt * g.ax + 2.0f * omt * t * g.cx + t * t * g.bx;
            const float qy = omt * omt * g.ay + 2.0f * omt * t * g.cy + t * t * g.by;
            const float d = std::hypot(px - qx, py - qy);
            if (d < bestDist) {
                bestDist = d;
                best = static_cast<int>(i);
            }
        }
    }
    return best;
}

void GraphCanvas::updateHover(const QPointF &pos) {
    m_pointerInside = true;
    m_pointerPos = pos;
    const int hit = hitTest(pos);
    const int gHit = (hit < 0) ? hitTestGhostEdge(pos) : -1;
    const bool changed = (hit != m_hoveredIdx) || (gHit != m_hoveredGhostIdx);
    m_hoveredIdx = hit;
    m_hoveredGhostIdx = gHit;
    updateFisheyeTarget();
    if (!m_reduced && (m_mouseInfluence > 0.001 || m_targetFishMix > 0.001f)) {
        ensureTicking();
    }
    if (changed) {
        setCursor((hit >= 0 || gHit >= 0) ? Qt::PointingHandCursor : (m_panMode ? Qt::OpenHandCursor : Qt::ArrowCursor));
        syncFrameState();
        update();
    }
}

void GraphCanvas::mousePressEvent(QMouseEvent *event) {
    forceActiveFocus();
    m_pressPos = event->position();
    m_lastPanPos = event->position();
    m_movedDuringPress = false;
    m_doubleClickHandled = false;
    m_pressGhostIdx = -1;

    const int hit = hitTest(event->position());
    if (event->button() == Qt::RightButton) {
        if (hit >= 0) {
            const QString id = m_engine.nodes()[static_cast<size_t>(hit)].id;
            setSelectedId(id);
            emit nodeContextMenu(id, event->position().x(), event->position().y());
        }
        event->accept();
        return;
    }

    if (event->button() == Qt::LeftButton && hit < 0 && !m_panMode) {
        const int gHit = hitTestGhostEdge(event->position());
        if (gHit >= 0) {
            m_pressGhostIdx = gHit;
            m_pressIdx = -1;
            m_panning = false;
            setCursor(Qt::PointingHandCursor);
            event->accept();
            return;
        }
    }

    if (event->button() == Qt::MiddleButton || m_panMode || (event->button() == Qt::LeftButton && hit < 0)) {
        m_panning = true;
        m_pressIdx = -1;
        setCursor(Qt::ClosedHandCursor);
        event->accept();
        return;
    }

    if (event->button() == Qt::LeftButton && hit >= 0) {
        m_pressIdx = hit;
        m_dragNodeIdx = -1;
        setCursor(Qt::ClosedHandCursor);
        event->accept();
    }
}

void GraphCanvas::mouseMoveEvent(QMouseEvent *event) {
    const QPointF pos = event->position();
    m_pointerInside = true;
    m_pointerPos = pos;
    if (m_panning) {
        const QPointF delta = pos - m_lastPanPos;
        if (!m_movedDuringPress && std::hypot(pos.x() - m_pressPos.x(), pos.y() - m_pressPos.y()) > 3.5)
            m_movedDuringPress = true;
        m_lastPanPos = pos;
        m_camAnimating = false;
        m_camX -= static_cast<float>(delta.x()) / std::max(0.05f, m_camZoom);
        m_camY -= static_cast<float>(delta.y()) / std::max(0.05f, m_camZoom);
        m_targetCamX = m_camX;
        m_targetCamY = m_camY;
        syncFrameState();
        update();
        event->accept();
        return;
    }

    if (m_pressIdx >= 0) {
        if (!m_movedDuringPress && std::hypot(pos.x() - m_pressPos.x(), pos.y() - m_pressPos.y()) > 4.0) {
            m_movedDuringPress = true;
            m_dragNodeIdx = m_pressIdx;
            if (!m_reduced) {
                m_engine.reheat(0.36f);
                ensureTicking();
            }
        }
        if (m_dragNodeIdx >= 0) {
            const auto wp = folio::GraphEngine::screenToWorld(
                static_cast<float>(pos.x()), static_cast<float>(pos.y()),
                m_camX, m_camY, m_camZoom,
                static_cast<float>(width()), static_cast<float>(height()),
                m_fishX, m_fishY, effectiveFishR(), effectiveFishK());
            m_engine.pinNode(m_dragNodeIdx, static_cast<float>(wp.x()), static_cast<float>(wp.y()));
            if (!m_reduced) m_engine.reheat(0.28f);
            m_layoutRevision++;
            emit layoutRevisionChanged();
            syncFrameState();
            update();
        }
        event->accept();
        return;
    }

    updateHover(pos);
}

void GraphCanvas::mouseReleaseEvent(QMouseEvent *event) {
    if (m_doubleClickHandled) {
        m_doubleClickHandled = false;
        m_panning = false;
        m_pressIdx = -1;
        m_pressGhostIdx = -1;
        m_dragNodeIdx = -1;
        setCursor(m_panMode ? Qt::OpenHandCursor : Qt::ArrowCursor);
        event->accept();
        return;
    }
    if (m_pressGhostIdx >= 0) {
        const int gi = m_pressGhostIdx;
        m_pressGhostIdx = -1;
        if (gi < static_cast<int>(m_ghostHits.size())) {
            const auto &gh = m_ghostHits[static_cast<size_t>(gi)];
            const auto &nodes = m_engine.nodes();
            if (gh.fromIdx >= 0 && gh.toIdx >= 0 &&
                gh.fromIdx < static_cast<int>(nodes.size()) &&
                gh.toIdx < static_cast<int>(nodes.size())) {
                const auto &fa = nodes[static_cast<size_t>(gh.fromIdx)];
                const auto &fb = nodes[static_cast<size_t>(gh.toIdx)];
                emit ghostEdgeClicked(fa.id, fb.id, fa.sid, fb.sid, fa.label, fb.label,
                                      gh.rawCos, event->position().x(), event->position().y());
            }
        }
        event->accept();
        return;
    }
    if (m_panning) {
        m_panning = false;
        setCursor(m_panMode ? Qt::OpenHandCursor : Qt::ArrowCursor);
        if (!m_movedDuringPress && event->button() == Qt::LeftButton) emit blankClicked();
        event->accept();
        return;
    }
    if (m_pressIdx >= 0) {
        const int releasedIdx = m_pressIdx;
        const bool dragged = m_movedDuringPress;
        m_pressIdx = -1;
        m_dragNodeIdx = -1;
        setCursor(Qt::PointingHandCursor);
        if (!dragged) {
            const QString id = m_engine.nodes()[static_cast<size_t>(releasedIdx)].id;
            setSelectedId(id);
            emit nodeClicked(id);
        } else if (!m_reduced) {
            m_engine.reheat(0.18f);
            ensureTicking();
        }
        event->accept();
    }
}

void GraphCanvas::mouseDoubleClickEvent(QMouseEvent *event) {
    if (event->button() != Qt::LeftButton) return;
    m_doubleClickHandled = true;
    const int hit = hitTest(event->position());
    if (hit >= 0) {
        const QString id = m_engine.nodes()[static_cast<size_t>(hit)].id;
        setSelectedId(id);
        emit nodeDoubleClicked(id);
    } else {
        const auto wp = folio::GraphEngine::screenToWorld(
            static_cast<float>(event->position().x()), static_cast<float>(event->position().y()),
            m_camX, m_camY, m_camZoom,
            static_cast<float>(width()), static_cast<float>(height()),
            m_fishX, m_fishY, effectiveFishR(), effectiveFishK());
        emit blankDoubleClicked(wp.x(), wp.y());
    }
    event->accept();
}

void GraphCanvas::hoverMoveEvent(QHoverEvent *event) {
    updateHover(event->position());
}

void GraphCanvas::hoverLeaveEvent(QHoverEvent *) {
    m_pointerInside = false;
    if (m_hoveredIdx >= 0) {
        m_hoveredIdx = -1;
        setCursor(m_panMode ? Qt::OpenHandCursor : Qt::ArrowCursor);
    }
    updateFisheyeTarget();
    if (!m_reduced) ensureTicking();
    syncFrameState();
    update();
}

void GraphCanvas::wheelEvent(QWheelEvent *event) {
    const float delta = event->pixelDelta().y() != 0
        ? static_cast<float>(event->pixelDelta().y())
        : static_cast<float>(event->angleDelta().y());
    if (std::abs(delta) < 0.01f) return;
    const float factor = std::exp(std::clamp(delta / 240.0f, -0.22f, 0.22f));
    zoomAt(m_camZoom * factor, event->position().x(), event->position().y());
    event->accept();
}
