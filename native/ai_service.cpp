#include "ai_service.h"
#include "core/ai_helpers.h"
#include "core/ai_store.h"
#include "core/cache_index.h"
#include "core/graph_engine.h"
#include "core/onnx_embedder.h"
#include "graph_view.h"
#include "session.h"
#include <QCryptographicHash>
#include <QDate>
#include <QElapsedTimer>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QMetaObject>
#include <QNetworkRequest>
#include <QRegularExpression>
#include <QSettings>
#include <QThread>
#include <QThreadPool>
#include <QTimer>
#include <QUrl>
#include <algorithm>

using namespace folio;

namespace {
constexpr const char *kDefaultBaseUrl = "https://api.deepseek.com/v1";
constexpr const char *kDefaultModel = "deepseek-chat";
constexpr const char *kPromptVersion = "v2";
constexpr int kRequestTimeoutMs = 45000;

QString sha256Hex(const QString &input) {
    return QString::fromLatin1(QCryptographicHash::hash(input.toUtf8(), QCryptographicHash::Sha256).toHex());
}

QString normalizeDateStr(const QString &raw) {
    const QDate d = QDate::fromString(raw.trimmed(), QStringLiteral("yyyy-MM-dd"));
    return (d.isValid() ? d : QDate::currentDate()).toString(QStringLiteral("yyyy-MM-dd"));
}

QString extractHttpError(int status, const QByteArray &body, const QString &fallback) {
    if (status == 401) return QStringLiteral("API Key 无效，请在偏好设置 → AI 与接口检查密钥");
    if (status == 402) return QStringLiteral("DeepSeek 账户余额不足，请先充值后重试");
    if (status == 429) return QStringLiteral("API 请求过于频繁，请稍后重试");
    const auto doc = QJsonDocument::fromJson(body);
    if (doc.isObject()) {
        const auto errObj = doc.object().value("error").toObject();
        const QString msg = errObj.value("message").toString().trimmed();
        if (!msg.isEmpty()) return QStringLiteral("请求失败 (%1)：%2").arg(status).arg(msg);
    }
    return status > 0 ? QStringLiteral("请求失败（HTTP %1）").arg(status) : fallback;
}
} // namespace

AiService::AiService(Session &session, QObject *parent)
    : QObject(parent), m_session(session) {
    QSettings settings;
    m_baseUrl = settings.value("ai/baseUrl", QString::fromLatin1(kDefaultBaseUrl)).toString().trimmed();
    if (m_baseUrl.isEmpty()) m_baseUrl = QString::fromLatin1(kDefaultBaseUrl);
    m_model = settings.value("ai/model", QString::fromLatin1(kDefaultModel)).toString().trimmed();
    if (m_model.isEmpty()) m_model = QString::fromLatin1(kDefaultModel);
    m_apiKey = settings.value("ai/apiKey").toString().trimmed();
    m_useReasonerAtHighTier = settings.value("ai/useReasonerAtHighTier", true).toBool();
    const int defaultTier = m_apiKey.isEmpty() ? 1 : 2;
    m_injectionTier = std::clamp(settings.value("ai/injectionTier", defaultTier).toInt(), 0, 4);
    loadFeatureOverrides();
    {
        const QString rawGlobal = settings.value("ai/profileGlobalJson").toString().trimmed();
        const auto gdoc = QJsonDocument::fromJson(rawGlobal.toUtf8());
        m_globalProfile = gdoc.isObject()
            ? ai::sanitizeAiProfile(gdoc.object().toVariantMap())
            : ai::defaultAiProfile();
    }
    m_lastVaultFolder = m_session.folder();
    loadTokenCounters();
    m_embedder = std::make_shared<folio::OnnxEmbedder>();
    m_embedAvailable = m_embedder->initialize();
    m_embedStatus = m_embedder->statusMessage();
    m_embedSyncTimer.setSingleShot(true);
    m_embedSyncTimer.setInterval(2500);
    connect(&m_embedSyncTimer, &QTimer::timeout, this, [this] { syncLocalEmbeddings(false); });

    connect(&m_session, &Session::changed, this, [this] {
        m_termIndexDirty = true;
        ++m_termIndexGen;
        if (m_embedAvailable) m_embedSyncTimer.start();
    });
    connect(&m_session, &Session::libraryChanged, this, [this] {
        m_termIndexDirty = true;
        ++m_termIndexGen;
        m_termIndex.reset();
        cancelAutoLinkScan();
        m_embedCancel.store(true);
        if (m_session.folder() != m_lastVaultFolder) {
            m_lastVaultFolder = m_session.folder();
            emit profileChanged();
        }
        if (m_embedAvailable) {
            QTimer::singleShot(1800, this, [this] { syncLocalEmbeddings(false); });
        }
    });
    if (m_embedAvailable) {
        QTimer::singleShot(1800, this, [this] { syncLocalEmbeddings(false); });
    }
}

AiService::~AiService() {
    m_embedCancel.store(true);
    cancelAll();
    // Wait briefly so any background ONNX worker sees cancel and exits before destruction.
    for (int i = 0; i < 60 && m_embedRunning.load(); ++i) QThread::msleep(15);
}

QString AiService::localEmbedModelId() const {
    return m_embedder ? m_embedder->modelId() : QStringLiteral("multilingual-e5-small-int8");
}

void AiService::syncLocalEmbeddings(bool forceAll) {
    if (!m_embedAvailable || !m_embedder || !m_embedder->isAvailable()) return;
    auto *aiStore = m_session.aiStorePtr();
    if (!aiStore || !aiStore->isOpen()) return;
    if (m_embedRunning.exchange(true)) return;

    m_embedCancel.store(false);
    const QString modelId = m_embedder->modelId();
    const QVariantList frags = m_session.allFragments();
    QMap<QString, QString> currentHashes;
    struct WorkItem { QString sid; QString hash; QString title; QString body; };
    QHash<QString, WorkItem> bySid;
    for (const auto &fv : frags) {
        const auto m = fv.toMap();
        const QString sid = m.value("sid").toString().trimmed();
        if (sid.isEmpty()) continue;
        const QString ch = m.value("contentHash").toString().trimmed();
        const QString title = m.value("title").toString();
        const QString body = m.value("body").toString();
        const QString effHash = ch.isEmpty() ? sha256Hex(title + QLatin1Char('\n') + body) : ch;
        currentHashes.insert(sid, effHash);
        bySid.insert(sid, {sid, effHash, title, body});
    }

    QStringList todoSids;
    if (forceAll) {
        todoSids = currentHashes.keys();
    } else {
        todoSids = aiStore->staleEmbeddingSegments(modelId, currentHashes);
    }

    m_embedTotalCount = currentHashes.size();
    m_embedIndexedCount = std::max(0, m_embedTotalCount - static_cast<int>(todoSids.size()));

    if (todoSids.isEmpty()) {
        m_embedIndexing = false;
        m_embedRunning.store(false);
        m_embedStatus = QStringLiteral("已同步 · %1 / %2 张碎片（离线 0 Token）").arg(m_embedIndexedCount).arg(m_embedTotalCount);
        emit embedStatusChanged();
        return;
    }

    QVector<WorkItem> batch;
    batch.reserve(todoSids.size());
    for (const auto &sid : todoSids) {
        if (bySid.contains(sid)) batch.append(bySid.value(sid));
    }

    m_embedIndexing = true;
    m_embedStatus = QStringLiteral("后台向量化中… %1 / %2").arg(m_embedIndexedCount).arg(m_embedTotalCount);
    emit embedStatusChanged();

    auto embedder = m_embedder;
    QPointer<AiService> self(this);
    QThreadPool::globalInstance()->start([self, embedder, modelId, batch]() {
        const int dims = embedder->dims();
        int doneInRun = 0;
        for (const auto &item : batch) {
            if (!self || self->m_embedCancel.load()) break;
            const QByteArray blob = embedder->embedPassage(item.title, item.body, 256);
            if (!self || self->m_embedCancel.load()) break;
            if (!blob.isEmpty()) {
                ++doneInRun;
                const bool emitUi = (doneInRun % 4 == 0) || (doneInRun == batch.size());
                QMetaObject::invokeMethod(self, [self, modelId, dims, item, blob, emitUi]() {
                    if (!self || self->m_embedCancel.load()) return;
                    if (auto *store = self->m_session.aiStorePtr(); store && store->isOpen()) {
                        try {
                            store->putEmbedding(item.sid, modelId, dims, item.hash, blob);
                            ++self->m_embedIndexedCount;
                            if (self->m_embedIndexedCount > self->m_embedTotalCount) {
                                self->m_embedIndexedCount = self->m_embedTotalCount;
                            }
                        } catch (...) {}
                    }
                    if (emitUi) {
                        self->m_embedStatus = QStringLiteral("后台向量化中… %1 / %2")
                                                  .arg(self->m_embedIndexedCount).arg(self->m_embedTotalCount);
                        emit self->embedStatusChanged();
                    }
                }, Qt::QueuedConnection);
            }
        }
        if (self) {
            QMetaObject::invokeMethod(self, [self]() {
                if (!self) return;
                self->m_embedIndexing = false;
                self->m_embedRunning.store(false);
                self->m_embedStatus = self->m_embedCancel.load()
                    ? QStringLiteral("已暂停 · %1 / %2").arg(self->m_embedIndexedCount).arg(self->m_embedTotalCount)
                    : QStringLiteral("已同步 · %1 / %2 张碎片（离线 0 Token）").arg(self->m_embedIndexedCount).arg(self->m_embedTotalCount);
                emit self->embedStatusChanged();
            }, Qt::QueuedConnection);
        }
    });
}

QVariantList AiService::semanticSearch(QString query, int topK) const {
    const QString q = query.trimmed();
    const int k = std::clamp(topK, 1, 30);
    if (q.isEmpty()) return {};

    // 1. Lexical recall via SQLite FTS5
    const QVariantList ftsHits = m_session.search(q, std::max(k * 2, 16));
    QStringList ftsSids;
    QHash<QString, QVariantMap> bySid;
    for (const auto &hv : ftsHits) {
        const auto m = hv.toMap();
        const QString sid = m.value("sid").toString();
        if (sid.isEmpty()) continue;
        if (!bySid.contains(sid)) bySid.insert(sid, m);
        ftsSids.append(sid);
    }

    // 2. Semantic recall via offline ONNX multilingual-e5-small cosine search
    QStringList vecSids;
    QHash<QString, double> cosBySid;
    if (m_embedAvailable && m_embedder && m_embedder->isAvailable()) {
        if (auto *aiStore = m_session.aiStorePtr(); aiStore && aiStore->isOpen()) {
            const QByteArray qVec = m_embedder->embedQuery(q, 128);
            if (!qVec.isEmpty()) {
                const QVariantList vHits = aiStore->searchCosine(m_embedder->modelId(), qVec, std::max(k * 2, 16));
                for (const auto &vv : vHits) {
                    const auto vm = vv.toMap();
                    const QString sid = vm.value("segmentId").toString();
                    if (sid.isEmpty()) continue;
                    vecSids.append(sid);
                    cosBySid.insert(sid, vm.value("score").toDouble());
                }
            }
        }
    }

    if (vecSids.isEmpty()) {
        QVariantList out;
        for (int i = 0; i < std::min<int>(ftsHits.size(), k); ++i) {
            QVariantMap m = ftsHits[i].toMap();
            m["ragSource"] = QStringLiteral("fts");
            out.append(m);
        }
        return out;
    }

    // Lazily enrich vector-only hits from the live library.
    const auto &lib = m_session.library();
    for (const auto &sid : vecSids) {
        if (bySid.contains(sid)) continue;
        if (!lib.owners.contains(sid)) continue;
        const QString pid = lib.owners.value(sid);
        if (!lib.hasPart(pid)) continue;
        const auto p = lib.part(pid);
        const QString docId = lib.ownerDocumentOf(sid);
        const QString docTitle = lib.hasDoc(docId) ? lib.docSlice(docId)->doc.title : QString();
        bySid.insert(sid, QVariantMap{
            {"id", pid},
            {"sid", sid},
            {"docId", docId},
            {"docTitle", docTitle},
            {"title", p.title},
            {"body", p.body}
        });
    }

    const auto fused = ai::fuseHybridRanks(ftsSids, vecSids, k);
    QVariantList out;
    for (const auto &h : fused) {
        if (!bySid.contains(h.id)) continue;
        QVariantMap m = bySid.value(h.id);
        m["ragScore"] = h.score;
        m["ragSource"] = h.source;
        if (cosBySid.contains(h.id)) m["cosine"] = cosBySid.value(h.id);
        out.append(m);
    }
    return out;
}

void AiService::setBaseUrl(const QString &url) {
    const QString cleaned = url.trimmed();
    const QString next = cleaned.isEmpty() ? QString::fromLatin1(kDefaultBaseUrl) : cleaned;
    if (m_baseUrl == next) return;
    m_baseUrl = next;
    QSettings().setValue("ai/baseUrl", m_baseUrl);
    emit configChanged();
}

void AiService::setModel(const QString &m) {
    const QString cleaned = m.trimmed();
    const QString next = cleaned.isEmpty() ? QString::fromLatin1(kDefaultModel) : cleaned;
    if (m_model == next) return;
    m_model = next;
    QSettings().setValue("ai/model", m_model);
    emit configChanged();
}

bool AiService::configured() const {
    return !m_apiKey.trimmed().isEmpty() || ai::isLocalAiEndpoint(m_baseUrl);
}

QVariantList AiService::providerCatalog() const {
    return ai::builtInAiProviders();
}

QString AiService::activeProviderId() const {
    return ai::detectAiProviderId(m_baseUrl);
}

void AiService::setApiKey(const QString &key) {
    const QString cleaned = key.trimmed();
    if (m_apiKey == cleaned) return;
    m_apiKey = cleaned;
    QSettings s;
    s.setValue("ai/apiKey", m_apiKey);
    const QString pid = activeProviderId();
    QJsonObject keysObj = QJsonDocument::fromJson(s.value("ai/providerKeysJson").toString().toUtf8()).object();
    if (m_apiKey.isEmpty()) keysObj.remove(pid);
    else keysObj.insert(pid, m_apiKey);
    s.setValue("ai/providerKeysJson", QString::fromUtf8(QJsonDocument(keysObj).toJson(QJsonDocument::Compact)));
    emit configChanged();
}

void AiService::setInjectionTier(int tier) {
    const int clamped = std::clamp(tier, 0, 4);
    if (m_injectionTier == clamped) return;
    const int prev = m_injectionTier;
    m_injectionTier = clamped;
    QSettings().setValue("ai/injectionTier", m_injectionTier);
    emit tierChanged(m_injectionTier, prev);
    emit featurePermissionsChanged();
}

namespace {
struct FeatureSpec {
    const char *key;
    const char *name;
    const char *category;
    const char *description;
    int minTier;
    bool writesViaProposal;
};

constexpr FeatureSpec kFeatureSpecs[] = {
    {"auto_links",         "AI 双链降噪过滤",   "链接与整理", "在本地字面匹配后调用模型滤除无关撞词（如语境不符的同名缩略词），命中缓存 0 Token。", 1, false},
    {"daily_qa",           "问答、总结与 PDF 伴读", "对话与总结", "支持 AI 侧栏自由问答、实时读取当前 PDF 页/选区、生成每日学习总结与 [[双链]] 引用。", 1, false},
    {"flashcards",         "原子闪卡提炼",     "复习与制卡", "从当前碎片或选区提炼 2–5 张原子化间隔重复闪卡，经提案确认后加入卡组。", 1, true},
    {"sheet_fill",         "Sheet 槽位补全",   "写作与模板", "按模板协议、历史范例、双链邻居与语言镜像补全单个 Sheet 槽位，生成待核对提案。", 2, true},
    {"pdf_breakdown",      "PDF 一键拆卡",     "写作与模板", "将当前 PDF 页面或选中段落按你的 Sheet 模板拆解成结构化概念碎片提案。", 2, true},
    {"smart_sort",         "AI 语义智能排序",  "链接与整理", "长条重排「智能排序」时，依据引用关系与概念脉络对分组内卡片做语义重排（Metis+ 默认开放）。", 2, false},
    {"knowledge_organize", "知识梳理与文档体检", "链接与整理", "扫描文档骨架、空白槽位与 ?? 疑问，汇总薄弱点并生成批量补强提案（Metis+ 默认开放）。", 2, true},
    {"recall_quiz",        "抽考出题与主动批改", "复习与制卡", "按当前库语言（英文/双语/中文）生成判断、选择、填空、简答题目，并支持要点批改。", 2, false},
    {"agent_tools",        "多步查库与 UI 操作 Agent", "高阶代理", "允许模型自动调用检索、读取碎片、双链邻域、打开全屏出题与跳转碎片等安全工具。", 3, false},
    {"socratic_reasoner",  "交错辨析、模拟卷与深度推演", "高阶代理", "启用双链交错辨析题、苏格拉底反问、综合模拟卷及高阶 Reasoner 深度综合。", 3, false},
    {"knowledge_assist",   "知识梳理画布辅助",   "高阶代理", "从待选框拖卡时给出推荐落位框，放下或选中卡片后在左侧待选框置顶推荐 2 张最相关卡片。", 3, false},
    {"formula_assist",     "公式推导辅助",       "高阶代理", "在自由推导器内建议下一步 LaTeX 变换或核查等价/跳步风险，采纳后可 Ctrl+Z 撤回。", 3, false},
    {"template_wizard",    "Sheet 模板对话共建", "写作与模板", "参照 Grill-Me 逐轮问答方式，帮你量身定制 Sheet 槽位、模板画像与各槽位提示词。", 2, false},
    {"card_key_info",      "画布 AI 推荐要点",   "阅读与展示", "在画布显示模式切换为「AI 推荐要点」时，按卡提炼并仅展示最核心的 1–3 行定义/公式/图示（按内容哈希缓存）。", 2, false}
};
} // namespace

void AiService::loadFeatureOverrides() {
    m_featureOverrides.clear();
    const QString raw = QSettings().value("ai/featureOverrides").toString().trimmed();
    if (raw.isEmpty()) return;
    const auto doc = QJsonDocument::fromJson(raw.toUtf8());
    if (!doc.isObject()) return;
    const auto obj = doc.object();
    for (auto it = obj.begin(); it != obj.end(); ++it) {
        const QString v = it.value().toString().trimmed().toLower();
        if (v == QLatin1String("on") || v == QLatin1String("off")) {
            m_featureOverrides.insert(it.key(), v);
        }
    }
}

void AiService::saveFeatureOverrides() const {
    const QJsonObject obj = QJsonObject::fromVariantMap(m_featureOverrides);
    QSettings().setValue("ai/featureOverrides",
                         QString::fromUtf8(QJsonDocument(obj).toJson(QJsonDocument::Compact)));
}

int AiService::defaultMinTierForFeature(const QString &key) const {
    for (const auto &spec : kFeatureSpecs) {
        if (key == QLatin1String(spec.key)) return spec.minTier;
    }
    return 1;
}

bool AiService::isFeatureEnabled(const QString &key) const {
    if (m_injectionTier <= 0) return false;
    if (m_featureOverrides.contains(key)) {
        return m_featureOverrides.value(key).toString() == QLatin1String("on");
    }
    return m_injectionTier >= defaultMinTierForFeature(key);
}

QVariantList AiService::featureCatalog() const {
    QVariantList out;
    for (const auto &spec : kFeatureSpecs) {
        const QString key = QString::fromLatin1(spec.key);
        const QString ov = m_featureOverrides.contains(key)
            ? m_featureOverrides.value(key).toString()
            : QStringLiteral("auto");
        const bool defaultOn = (m_injectionTier > 0) && (m_injectionTier >= spec.minTier);
        const bool enabled = isFeatureEnabled(key);
        out.append(QVariantMap{
            {"key", key},
            {"name", QString::fromUtf8(spec.name)},
            {"category", QString::fromUtf8(spec.category)},
            {"description", QString::fromUtf8(spec.description)},
            {"minTier", spec.minTier},
            {"writesViaProposal", spec.writesViaProposal},
            {"overrideState", ov},
            {"defaultEnabled", defaultOn},
            {"enabled", enabled}
        });
    }
    return out;
}

int AiService::enabledFeatureCount() const {
    int n = 0;
    for (const auto &spec : kFeatureSpecs) {
        if (isFeatureEnabled(QString::fromLatin1(spec.key))) ++n;
    }
    return n;
}

void AiService::setFeatureOverride(const QString &key, const QString &state) {
    bool valid = false;
    for (const auto &spec : kFeatureSpecs) {
        if (key == QLatin1String(spec.key)) { valid = true; break; }
    }
    if (!valid) return;
    const QString st = state.trimmed().toLower();
    if (st == QLatin1String("on") || st == QLatin1String("off")) {
        m_featureOverrides.insert(key, st);
    } else {
        m_featureOverrides.remove(key);
    }
    saveFeatureOverrides();
    emit featurePermissionsChanged();
}

void AiService::enableAllFeatures() {
    for (const auto &spec : kFeatureSpecs) {
        m_featureOverrides.insert(QString::fromLatin1(spec.key), QStringLiteral("on"));
    }
    saveFeatureOverrides();
    if (m_injectionTier <= 0) {
        setInjectionTier(1);
    } else {
        emit featurePermissionsChanged();
    }
}

void AiService::resetFeatureOverrides() {
    if (m_featureOverrides.isEmpty()) return;
    m_featureOverrides.clear();
    saveFeatureOverrides();
    emit featurePermissionsChanged();
}

QString AiService::tierCode() const {
    switch (m_injectionTier) {
    case 0: return QStringLiteral("OFF");
    case 1: return QStringLiteral("HEBE");
    case 2: return QStringLiteral("METIS");
    case 3: return QStringLiteral("ATHENA");
    case 4: return QStringLiteral("NYX");
    default: return QStringLiteral("HEBE");
    }
}

QString AiService::tierName() const {
    switch (m_injectionTier) {
    case 0: return QStringLiteral("Off");
    case 1: return QStringLiteral("Hebe");
    case 2: return QStringLiteral("Metis");
    case 3: return QStringLiteral("Athena");
    case 4: return QStringLiteral("Nyx");
    default: return QStringLiteral("Hebe");
    }
}

QString AiService::tierSubtitle() const {
    switch (m_injectionTier) {
    case 0: return QStringLiteral("纯本地模式 · 零网络调用");
    case 1: return QStringLiteral("轻辅 · 降噪过滤与基础问答");
    case 2: return QStringLiteral("槽位协作 · 补全、排序、梳理与抽考");
    case 3: return QStringLiteral("图谱深研 · 多步工具调用与辨析");
    case 4: return QStringLiteral("全局推演 · 文档体检与批量提案");
    default: return QStringLiteral("轻辅");
    }
}

void AiService::setUseReasonerAtHighTier(bool enabled) {
    if (m_useReasonerAtHighTier == enabled) return;
    m_useReasonerAtHighTier = enabled;
    QSettings().setValue("ai/useReasonerAtHighTier", m_useReasonerAtHighTier);
    emit configChanged();
}

void AiService::loadTokenCounters() {
    const QString today = QDate::currentDate().toString(QStringLiteral("yyyy-MM-dd"));
    QSettings s;
    const QString savedDay = s.value("ai/tokenDay").toString();
    m_tokenDayKey = today;
    if (savedDay == today) {
        m_todayPromptTokens = s.value("ai/tokenPrompt", 0).toInt();
        m_todayCompletionTokens = s.value("ai/tokenCompletion", 0).toInt();
        m_todayTotalTokens = s.value("ai/tokenTotal", 0).toInt();
        m_todayRequests = s.value("ai/tokenRequests", 0).toInt();
    } else {
        m_todayPromptTokens = 0;
        m_todayCompletionTokens = 0;
        m_todayTotalTokens = 0;
        m_todayRequests = 0;
    }
}

void AiService::recordTokenUsage(const QJsonObject &usageObj) {
    const QString today = QDate::currentDate().toString(QStringLiteral("yyyy-MM-dd"));
    if (m_tokenDayKey != today) {
        m_tokenDayKey = today;
        m_todayPromptTokens = 0;
        m_todayCompletionTokens = 0;
        m_todayTotalTokens = 0;
        m_todayRequests = 0;
    }
    const int p = usageObj.value("prompt_tokens").toInt(0);
    const int c = usageObj.value("completion_tokens").toInt(0);
    const int t = usageObj.value("total_tokens").toInt(p + c);
    m_todayPromptTokens += std::max(0, p);
    m_todayCompletionTokens += std::max(0, c);
    m_todayTotalTokens += std::max(0, t);
    m_todayRequests += 1;
    QSettings s;
    s.setValue("ai/tokenDay", m_tokenDayKey);
    s.setValue("ai/tokenPrompt", m_todayPromptTokens);
    s.setValue("ai/tokenCompletion", m_todayCompletionTokens);
    s.setValue("ai/tokenTotal", m_todayTotalTokens);
    s.setValue("ai/tokenRequests", m_todayRequests);
    emit tokenUsageChanged();
}

bool AiService::canUseDeepSeekReasoner() const {
    return m_useReasonerAtHighTier && m_baseUrl.contains(QLatin1String("deepseek.com"), Qt::CaseInsensitive);
}

void AiService::applyPreset(QString preset) {
    const QString p = preset.trimmed().toLower();
    if (p == QLatin1String("deepseek-reasoner")) {
        applyProvider(QStringLiteral("deepseek"), QStringLiteral("deepseek-reasoner"));
    } else if (p == QLatin1String("deepseek-chat")) {
        applyProvider(QStringLiteral("deepseek"), QStringLiteral("deepseek-chat"));
    } else {
        applyProvider(p);
    }
}

void AiService::applyProvider(QString providerId, QString modelName) {
    const QString targetId = providerId.trimmed().toLower();
    QVariantMap found;
    for (const auto &v : ai::builtInAiProviders()) {
        const auto m = v.toMap();
        if (m.value("id").toString() == targetId) { found = m; break; }
    }
    if (found.isEmpty()) return;

    QSettings s;
    QJsonObject keysObj = QJsonDocument::fromJson(s.value("ai/providerKeysJson").toString().toUtf8()).object();
    const QString oldPid = activeProviderId();
    if (!m_apiKey.trimmed().isEmpty()) keysObj.insert(oldPid, m_apiKey.trimmed());
    s.setValue("ai/providerKeysJson", QString::fromUtf8(QJsonDocument(keysObj).toJson(QJsonDocument::Compact)));

    const QString newBase = found.value("baseUrl").toString().trimmed();
    if (!newBase.isEmpty()) {
        m_baseUrl = newBase;
        s.setValue("ai/baseUrl", m_baseUrl);
    }
    const QStringList models = found.value("models").toStringList();
    const QString wantModel = modelName.trimmed();
    if (!wantModel.isEmpty()) {
        m_model = wantModel;
        s.setValue("ai/model", m_model);
    } else if (!models.isEmpty() && !models.contains(m_model)) {
        m_model = models.first();
        s.setValue("ai/model", m_model);
    }
    m_apiKey = keysObj.value(targetId).toString().trimmed();
    s.setValue("ai/apiKey", m_apiKey);
    emit configChanged();
}

QString AiService::endpointUrl() const {
    QString base = m_baseUrl.trimmed();
    while (base.endsWith(QLatin1Char('/'))) base.chop(1);
    if (base.endsWith(QLatin1String("/chat/completions"), Qt::CaseInsensitive)) return base;
    return base + QStringLiteral("/chat/completions");
}

void AiService::setLastError(const QString &err) {
    if (m_lastError == err) return;
    m_lastError = err;
    emit errorChanged();
}

void AiService::cancelAll() {
    const auto list = m_replies;
    m_replies.clear();
    m_inFlightKeys.clear();
    for (const auto &r : list) {
        if (r) r->abort();
    }
}

void AiService::sendRawChatCompletion(
    const QJsonArray &messages,
    const QJsonArray &tools,
    double temperature,
    int maxTokens,
    bool jsonMode,
    const QString &modelOverride,
    const QString &inFlightKey,
    std::function<void(bool, const QJsonObject &, const QString &, const QString &, int)> done) {
    if (!configured()) {
        const QString msg = QStringLiteral("请先在偏好设置 → AI 与接口中填写 API Key（或切换本地 Ollama）");
        setLastError(msg);
        done(false, {}, {}, msg, 0);
        return;
    }
    if (!inFlightKey.isEmpty() && m_inFlightKeys.contains(inFlightKey)) return;

    const QUrl url(endpointUrl());
    if (!url.isValid() || (url.scheme() != QLatin1String("https") && url.scheme() != QLatin1String("http"))) {
        const QString msg = QStringLiteral("API 地址格式无效，请检查 Base URL");
        setLastError(msg);
        done(false, {}, {}, msg, 0);
        return;
    }

    const QString activeModel = modelOverride.trimmed().isEmpty() ? m_model : modelOverride.trimmed();
    QJsonObject body{
        {"model", activeModel},
        {"messages", messages},
        {"max_tokens", maxTokens}
    };
    const bool isReasoner = activeModel.contains(QLatin1String("reasoner"), Qt::CaseInsensitive);
    if (!isReasoner) body["temperature"] = temperature;
    if (!tools.isEmpty() && !isReasoner) {
        body["tools"] = tools;
        body["tool_choice"] = QStringLiteral("auto");
    } else if (jsonMode && !isReasoner) {
        body["response_format"] = QJsonObject{{"type", "json_object"}};
    }

    QNetworkRequest req(url);
    req.setHeader(QNetworkRequest::ContentTypeHeader, QStringLiteral("application/json"));
    if (!m_apiKey.trimmed().isEmpty()) {
        req.setRawHeader("Authorization", ("Bearer " + m_apiKey.trimmed()).toUtf8());
    }

    if (!inFlightKey.isEmpty()) m_inFlightKeys.insert(inFlightKey);
    m_activeRequests++;
    emit busyChanged();

    auto timer = std::make_shared<QElapsedTimer>();
    timer->start();

    QPointer<QNetworkReply> reply = m_net.post(req, QJsonDocument(body).toJson(QJsonDocument::Compact));
    m_replies.append(reply);

    auto timedOut = std::make_shared<bool>(false);
    auto *timeoutTimer = new QTimer(reply);
    timeoutTimer->setSingleShot(true);
    timeoutTimer->start(isReasoner ? 90000 : kRequestTimeoutMs);
    connect(timeoutTimer, &QTimer::timeout, reply, [reply, timedOut] {
        if (reply && reply->isRunning()) {
            *timedOut = true;
            reply->abort();
        }
    });

    connect(reply, &QNetworkReply::finished, this, [this, reply, timer, timedOut, inFlightKey, isReasoner, done]() {
        const int latencyMs = static_cast<int>(timer->elapsed());
        if (!inFlightKey.isEmpty()) m_inFlightKeys.remove(inFlightKey);
        m_replies.removeAll(reply);
        if (m_activeRequests > 0) {
            m_activeRequests--;
            emit busyChanged();
        }
        if (!reply) return;

        const int httpStatus = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
        const QByteArray raw = reply->readAll();
        const auto netErr = reply->error();
        const QString errStr = reply->errorString();
        reply->deleteLater();

        if (*timedOut) {
            const QString msg = isReasoner
                ? QStringLiteral("深度推演超时（超过 90 秒），请稍后重试")
                : QStringLiteral("AI 请求超时（超过 45 秒），请稍后重试");
            setLastError(msg);
            done(false, {}, {}, msg, latencyMs);
            return;
        }
        if (netErr != QNetworkReply::NoError || httpStatus >= 400) {
            const QString msg = (netErr == QNetworkReply::OperationCanceledError && httpStatus == 0)
                ? QStringLiteral("请求已取消")
                : extractHttpError(httpStatus, raw, errStr);
            setLastError(msg);
            done(false, {}, {}, msg, latencyMs);
            return;
        }

        const auto doc = QJsonDocument::fromJson(raw);
        const auto root = doc.object();
        const auto choices = root.value("choices").toArray();
        if (choices.isEmpty()) {
            const QString msg = QStringLiteral("AI 返回结果为空，请检查模型名称");
            setLastError(msg);
            done(false, {}, {}, msg, latencyMs);
            return;
        }
        const QJsonObject assistantMsg = choices.first().toObject().value("message").toObject();
        const QJsonObject usageObj = root.value("usage").toObject();
        recordTokenUsage(usageObj);
        const QString usageJson = QString::fromUtf8(QJsonDocument(usageObj).toJson(QJsonDocument::Compact));
        setLastError({});
        done(true, assistantMsg, usageJson, {}, latencyMs);
    });
}

void AiService::sendChatCompletion(
    const QJsonArray &messages,
    double temperature,
    int maxTokens,
    bool jsonMode,
    const QString &inFlightKey,
    std::function<void(bool, const QString &, const QString &, const QString &, int)> done,
    const QString &modelOverride) {
    sendRawChatCompletion(messages, {}, temperature, maxTokens, jsonMode, modelOverride, inFlightKey,
        [done](bool ok, const QJsonObject &msg, const QString &usageJson, const QString &err, int ms) {
            if (!ok) { done(false, {}, usageJson, err, ms); return; }
            const QString content = msg.value("content").toString().trimmed();
            done(true, content, usageJson, {}, ms);
        });
}

namespace {
QString circledCiteNum(int n) {
    static const QString kNums[10] = {
        QStringLiteral("①"), QStringLiteral("②"), QStringLiteral("③"), QStringLiteral("④"), QStringLiteral("⑤"),
        QStringLiteral("⑥"), QStringLiteral("⑦"), QStringLiteral("⑧"), QStringLiteral("⑨"), QStringLiteral("⑩")
    };
    return (n >= 1 && n <= 10) ? kNums[n - 1] : QString::number(n);
}

QVariantMap resolveInlinePdfCite(Session &session, int id, int page, const QString &quote, const QString &note) {
    const QString q = quote.trimmed();
    const QVariantMap loc = (page > 0 && q.size() >= 3) ? session.locatePdfQuote(page, q) : QVariantMap{{"found", false}};
    return QVariantMap{
        {"id", id},
        {"page", page},
        {"quote", q},
        {"note", note.trimmed()},
        {"found", loc.value("found").toBool()},
        {"boxes", loc.value("boxes").toList()},
        {"rect", loc.value("rect").toList()}
    };
}

// Incrementally scans raw[processedPos..] for complete [[pdf:page|quote|note]] tags,
// emits newly resolved highlights immediately, and returns safe display tail (hiding partial [[pdf:...).
QString drainInlinePdfCites(const QString &raw,
                            int &processedPos,
                            QString &displayPrefix,
                            int &nextId,
                            QVariantList &outHighlights,
                            Session &session,
                            bool trimIncompleteTail,
                            const std::function<void(const QVariantMap &)> &onHighlight) {
    static const QRegularExpression kCiteRe(R"(\[\[pdf:(\d+)\|([^|\]]+?)(?:\|([^\]\n]*))?\]\])",
                                            QRegularExpression::CaseInsensitiveOption);
    while (processedPos < raw.size()) {
        const auto m = kCiteRe.match(raw, processedPos);
        if (!m.hasMatch()) break;
        displayPrefix.append(QStringView(raw).mid(processedPos, m.capturedStart() - processedPos));
        const int page = m.captured(1).toInt();
        const QString quote = m.captured(2).trimmed();
        const QString note = m.captured(3).trimmed();
        if (page > 0 && quote.size() >= 3) {
            const int id = ++nextId;
            const QVariantMap hl = resolveInlinePdfCite(session, id, page, quote, note);
            outHighlights.append(hl);
            displayPrefix.append(QStringLiteral("[[pdfcite:%1|%2]]").arg(id).arg(circledCiteNum(id)));
            if (onHighlight) onHighlight(hl);
        }
        processedPos = m.capturedEnd();
    }
    const QString tail = raw.mid(processedPos);
    if (!trimIncompleteTail) {
        displayPrefix.append(tail);
        processedPos = raw.size();
        // Also strip any legacy trailing ```pdf-highlights ... ``` block
        static const QRegularExpression kLegacyBlock(R"(```pdf-highlights[\s\S]*?```)", QRegularExpression::CaseInsensitiveOption);
        QString finalOut = displayPrefix;
        finalOut.remove(kLegacyBlock);
        return finalOut.trimmed();
    }
    // Hide unclosed trailing [[pdf:... or partial [[pd... so raw markup never flashes mid-stream.
    int hideIdx = -1;
    const int lastOpen = tail.lastIndexOf(QStringLiteral("[["));
    if (lastOpen >= 0 && tail.indexOf(QStringLiteral("]]"), lastOpen) < 0) {
        const QString rem = tail.mid(lastOpen).toLower();
        if (rem.startsWith(QStringLiteral("[[pdf")) ||
            QStringLiteral("[[pdf:").startsWith(rem)) {
            hideIdx = lastOpen;
        }
    }
    // Also hide partial legacy ```pdf-highlights block if model emits one
    const int legOpen = tail.indexOf(QStringLiteral("```pdf-highlights"), 0, Qt::CaseInsensitive);
    if (legOpen >= 0 && (hideIdx < 0 || legOpen < hideIdx)) hideIdx = legOpen;
    if (hideIdx >= 0) return displayPrefix + tail.left(hideIdx);
    return displayPrefix + tail;
}

bool isPdfSummaryOrQaOnly(const QString &q) {
    static const QRegularExpression kActionRe(
        QStringLiteral("(出题|抽考|测验|小测|考我|打开|跳转|前往|补全|写入|提案|填入|生成闪卡|拆卡|合并|重命名|清理空|字太大|字太小|字体|字号|太亮|太暗|深色|浅色|暗色|护眼|间距|侧栏|鱼眼|调参|参数|偏好|设置|性格|风格|温度|门槛|以后|记住|别老|别总|不要总|少加|少给|换个风格|切换性格|调整)"));
    return !kActionRe.match(q).hasMatch();
}

QStringList detectImmediateUiControls(const QString &q) {
    QStringList out;
    auto add = [&](const QString &k) { if (!out.contains(k)) out.append(k); };
    static const QRegularExpression kFontRe(QStringLiteral("(字太大|字太小|字体|字号|看不清|太小了|太大了|font\\s*size)"), QRegularExpression::CaseInsensitiveOption);
    static const QRegularExpression kThemeRe(QStringLiteral("(太亮|太暗|刺眼|护眼|深色|浅色|暗色|夜间|主题|dark\\s*mode|light\\s*mode)"), QRegularExpression::CaseInsensitiveOption);
    static const QRegularExpression kSpaceRe(QStringLiteral("(间距|太挤|太松|画布排布|spacing)"), QRegularExpression::CaseInsensitiveOption);
    static const QRegularExpression kSideRe(QStringLiteral("(左侧栏|主菜单栏|侧边栏.*固定|自动隐藏|sidebar)"), QRegularExpression::CaseInsensitiveOption);
    static const QRegularExpression kContRe(QStringLiteral("(连续阅读|单页阅读|翻页模式)"), QRegularExpression::CaseInsensitiveOption);
    static const QRegularExpression kAutoLinkRe(QStringLiteral("(疑似双链|自动双链|autolink)"), QRegularExpression::CaseInsensitiveOption);
    static const QRegularExpression kFishRe(QStringLiteral("(鱼眼|fisheye)"), QRegularExpression::CaseInsensitiveOption);
    static const QRegularExpression kTempRe(QStringLiteral("(温度|创造性|发散|死板|temperature)"), QRegularExpression::CaseInsensitiveOption);
    static const QRegularExpression kRagRe(QStringLiteral("(相似度门槛|门槛|硬扯|召回|top\\s*-?\\s*k|强行关联|乱连)"), QRegularExpression::CaseInsensitiveOption);

    if (kFontRe.match(q).hasMatch()) add(QStringLiteral("fontSize"));
    if (kThemeRe.match(q).hasMatch()) add(QStringLiteral("dark"));
    if (kSpaceRe.match(q).hasMatch()) add(QStringLiteral("spacingScale"));
    if (kSideRe.match(q).hasMatch()) add(QStringLiteral("sidebarPinned"));
    if (kContRe.match(q).hasMatch()) add(QStringLiteral("continuous"));
    if (kAutoLinkRe.match(q).hasMatch()) add(QStringLiteral("autoLinkSuggest"));
    if (kFishRe.match(q).hasMatch()) { add(QStringLiteral("graphFisheyeStrength")); add(QStringLiteral("graphMouseInfluence")); }
    if (kTempRe.match(q).hasMatch()) add(QStringLiteral("aiTemperature"));
    if (kRagRe.match(q).hasMatch()) { add(QStringLiteral("aiRagCosineThreshold")); add(QStringLiteral("aiRagTopK")); }
    return out;
}

} // namespace

QStringList AiService::detectLocalUiControls(QString question) const {
    return detectImmediateUiControls(question);
}

namespace {

bool wantsTuningToolCall(const QString &q) {
    static const QRegularExpression kTuneRe(
        QStringLiteral("(以后|记住|别老|别总|不要总|少加|少给|换个风格|切换性格|性格|调参|参数|偏好|设置|温度|门槛|字太大|字太小|字体|字号|太亮|太暗|深色|浅色|暗色|护眼|间距|鱼眼|侧栏|连续阅读|单页阅读)"));
    return kTuneRe.match(q).hasMatch();
}

QStringList sanitizeUiControlKeys(const QJsonArray &arr) {
    static const QSet<QString> kAllowed{
        QStringLiteral("fontSize"), QStringLiteral("dark"), QStringLiteral("spacingScale"),
        QStringLiteral("sidebarPinned"), QStringLiteral("continuous"), QStringLiteral("autoLinkSuggest"),
        QStringLiteral("graphFisheyeStrength"), QStringLiteral("graphMouseInfluence"),
        QStringLiteral("aiTemperature"), QStringLiteral("aiRagCosineThreshold"), QStringLiteral("aiRagTopK")
    };
    QStringList out;
    for (const auto &v : arr) {
        const QString k = v.toString().trimmed();
        if (kAllowed.contains(k) && !out.contains(k)) out.append(k);
        if (out.size() >= 6) break;
    }
    return out;
}
} // namespace

void AiService::sendStreamChatCompletion(
    const QJsonArray &messages,
    double temperature,
    int maxTokens,
    const QString &modelOverride,
    const QString &inFlightKey,
    std::function<void(bool, const QString &, const QVariantList &, const QString &, const QString &, int)> done) {
    if (!configured()) {
        const QString msg = QStringLiteral("请先在偏好设置 → AI 与接口中填写 API Key（或切换本地 Ollama）");
        setLastError(msg);
        done(false, {}, {}, {}, msg, 0);
        return;
    }
    if (!inFlightKey.isEmpty() && m_inFlightKeys.contains(inFlightKey)) return;

    const QUrl url(endpointUrl());
    if (!url.isValid() || (url.scheme() != QLatin1String("https") && url.scheme() != QLatin1String("http"))) {
        const QString msg = QStringLiteral("API 地址格式无效，请检查 Base URL");
        setLastError(msg);
        done(false, {}, {}, {}, msg, 0);
        return;
    }

    const QString activeModel = modelOverride.trimmed().isEmpty() ? m_model : modelOverride.trimmed();
    QJsonObject body{
        {"model", activeModel},
        {"messages", messages},
        {"max_tokens", maxTokens},
        {"stream", true},
        {"stream_options", QJsonObject{{"include_usage", true}}}
    };
    const bool isReasoner = activeModel.contains(QLatin1String("reasoner"), Qt::CaseInsensitive);
    if (!isReasoner) body["temperature"] = temperature;

    QNetworkRequest req(url);
    req.setHeader(QNetworkRequest::ContentTypeHeader, QStringLiteral("application/json"));
    req.setRawHeader("Accept", "text/event-stream");
    if (!m_apiKey.trimmed().isEmpty()) {
        req.setRawHeader("Authorization", ("Bearer " + m_apiKey.trimmed()).toUtf8());
    }

    if (!inFlightKey.isEmpty()) m_inFlightKeys.insert(inFlightKey);
    m_activeRequests++;
    emit busyChanged();
    emit chatStreamStarted();

    struct StreamState {
        QByteArray sseBuffer;
        QString rawContent;
        QString displayPrefix;
        int processedPos = 0;
        int nextHlId = 0;
        QVariantList highlights;
        QJsonObject usageObj;
        QElapsedTimer totalTimer;
        QElapsedTimer emitThrottle;
        bool timedOut = false;
        bool finishedOnce = false;
    };
    auto st = std::make_shared<StreamState>();
    st->totalTimer.start();
    st->emitThrottle.start();

    QPointer<QNetworkReply> reply = m_net.post(req, QJsonDocument(body).toJson(QJsonDocument::Compact));
    m_replies.append(reply);

    auto *timeoutTimer = new QTimer(reply);
    timeoutTimer->setSingleShot(true);
    timeoutTimer->start(isReasoner ? 90000 : kRequestTimeoutMs);
    connect(timeoutTimer, &QTimer::timeout, reply, [reply, st] {
        if (reply && reply->isRunning()) {
            st->timedOut = true;
            reply->abort();
        }
    });

    auto consumeSseLines = [this, st](bool flushAll) {
        bool appendedText = false;
        int nl = -1;
        while ((nl = st->sseBuffer.indexOf('\n')) >= 0) {
            const QByteArray line = st->sseBuffer.left(nl).trimmed();
            st->sseBuffer.remove(0, nl + 1);
            if (!line.startsWith("data:")) continue;
            const QByteArray payload = line.mid(5).trimmed();
            if (payload.isEmpty() || payload == "[DONE]") continue;
            const auto obj = QJsonDocument::fromJson(payload).object();
            if (obj.value("usage").isObject()) {
                st->usageObj = obj.value("usage").toObject();
            }
            const auto choices = obj.value("choices").toArray();
            if (!choices.isEmpty()) {
                const QJsonObject delta = choices.first().toObject().value("delta").toObject();
                const QString chunk = delta.value("content").toString();
                if (!chunk.isEmpty()) {
                    st->rawContent.append(chunk);
                    appendedText = true;
                }
            }
        }
        if (flushAll && !st->sseBuffer.trimmed().isEmpty()) {
            const QByteArray line = st->sseBuffer.trimmed();
            st->sseBuffer.clear();
            if (line.startsWith("data:")) {
                const QByteArray payload = line.mid(5).trimmed();
                if (!payload.isEmpty() && payload != "[DONE]") {
                    const auto obj = QJsonDocument::fromJson(payload).object();
                    if (obj.value("usage").isObject()) st->usageObj = obj.value("usage").toObject();
                    const auto choices = obj.value("choices").toArray();
                    if (!choices.isEmpty()) {
                        const QString chunk = choices.first().toObject().value("delta").toObject().value("content").toString();
                        if (!chunk.isEmpty()) { st->rawContent.append(chunk); appendedText = true; }
                    }
                }
            }
        }
        if (!appendedText && !flushAll) return QString();
        bool gotNewHl = false;
        const QString display = drainInlinePdfCites(
            st->rawContent, st->processedPos, st->displayPrefix, st->nextHlId, st->highlights,
            m_session, !flushAll,
            [this, &gotNewHl](const QVariantMap &hl) {
                gotNewHl = true;
                emit chatStreamHighlight(hl);
            });
        if (!flushAll && (gotNewHl || st->emitThrottle.elapsed() >= 45)) {
            st->emitThrottle.restart();
            emit chatStreamDelta(display);
        }
        return display;
    };

    connect(reply, &QNetworkReply::readyRead, this, [reply, st, consumeSseLines]() {
        if (!reply || st->finishedOnce) return;
        st->sseBuffer.append(reply->readAll());
        (void)consumeSseLines(false);
    });

    connect(reply, &QNetworkReply::finished, this, [this, reply, st, inFlightKey, isReasoner, consumeSseLines, done]() {
        if (st->finishedOnce) return;
        st->finishedOnce = true;
        const int latencyMs = static_cast<int>(st->totalTimer.elapsed());
        if (!inFlightKey.isEmpty()) m_inFlightKeys.remove(inFlightKey);
        m_replies.removeAll(reply);
        if (m_activeRequests > 0) {
            m_activeRequests--;
            emit busyChanged();
        }
        if (!reply) return;

        st->sseBuffer.append(reply->readAll());
        const int httpStatus = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
        const auto netErr = reply->error();
        const QString errStr = reply->errorString();
        reply->deleteLater();

        if (st->timedOut) {
            const QString msg = isReasoner
                ? QStringLiteral("深度推演超时（超过 90 秒），请稍后重试")
                : QStringLiteral("AI 请求超时（超过 45 秒），请稍后重试");
            setLastError(msg);
            done(false, {}, {}, {}, msg, latencyMs);
            return;
        }
        if (netErr != QNetworkReply::NoError || httpStatus >= 400) {
            const QString rawErr = st->sseBuffer;
            const QString msg = (netErr == QNetworkReply::OperationCanceledError && httpStatus == 0)
                ? QStringLiteral("请求已取消")
                : extractHttpError(httpStatus, rawErr.toUtf8(), errStr);
            setLastError(msg);
            done(false, {}, {}, {}, msg, latencyMs);
            return;
        }

        const QString finalText = ai::stripDsmlMarkup(consumeSseLines(true));
        if (finalText.isEmpty() && st->highlights.isEmpty()) {
            const QString msg = QStringLiteral("AI 返回结果为空，请检查模型名称");
            setLastError(msg);
            done(false, {}, {}, {}, msg, latencyMs);
            return;
        }
        if (!st->usageObj.isEmpty()) recordTokenUsage(st->usageObj);
        const QString usageJson = QString::fromUtf8(QJsonDocument(st->usageObj).toJson(QJsonDocument::Compact));
        setLastError({});
        done(true, finalText, st->highlights, usageJson, {}, latencyMs);
    });
}

void AiService::testConnection() {
    if (!configured()) {
        emit testFinished(false, QStringLiteral("请先填写 API Key（或切换本地 Ollama）"), 0);
        return;
    }
    const QJsonArray msgs{
        QJsonObject{{"role", "user"}, {"content", "Reply OK"}}
    };
    sendChatCompletion(msgs, 0.0, 8, false, QStringLiteral("test:ping"),
                       [this](bool ok, const QString &, const QString &, const QString &err, int ms) {
        if (ok) emit testFinished(true, QStringLiteral("连接成功 · %1 ms").arg(ms), ms);
        else emit testFinished(false, err, ms);
    });
}

namespace {
QStringList extractSearchTokens(const QString &text, int maxTokens = 4) {
    static const QSet<QString> enStop{
        "the", "and", "for", "with", "that", "this", "from", "are", "was", "were",
        "have", "has", "had", "not", "but", "can", "will", "what", "how", "why",
        "when", "where", "which", "who", "into", "about", "than", "then", "also",
        "only", "more", "some", "each", "used", "using", "use", "its", "their", "there"
    };
    QStringList tokens;
    QSet<QString> seen;
    static const QRegularExpression enRe(R"([A-Za-z][A-Za-z0-9_+-]{1,})");
    auto eit = enRe.globalMatch(text);
    while (eit.hasNext() && tokens.size() < maxTokens) {
        const QString tok = eit.next().captured(0);
        const QString low = tok.toLower();
        if (enStop.contains(low) || seen.contains(low)) continue;
        seen.insert(low);
        tokens.append(tok);
    }
    if (tokens.size() < maxTokens) {
        static const QRegularExpression zhRe(R"([\x{4e00}-\x{9fff}]{2,4})");
        static const QSet<QString> zhStop{
            QStringLiteral("什么"), QStringLiteral("怎么"), QStringLiteral("如何"),
            QStringLiteral("为什么"), QStringLiteral("可以"), QStringLiteral("没有"),
            QStringLiteral("我们"), QStringLiteral("他们"), QStringLiteral("这个"),
            QStringLiteral("那个"), QStringLiteral("一个"), QStringLiteral("一些"),
            QStringLiteral("今天"), QStringLiteral("昨天"), QStringLiteral("一下"),
            QStringLiteral("帮我"), QStringLiteral("请问"), QStringLiteral("总结"),
            QStringLiteral("整理"), QStringLiteral("内容"), QStringLiteral("方法"),
            QStringLiteral("系统"), QStringLiteral("问题"), QStringLiteral("概念"),
            QStringLiteral("笔记"), QStringLiteral("碎片"), QStringLiteral("公式"),
            QStringLiteral("相关"), QStringLiteral("介绍"), QStringLiteral("解释"),
            QStringLiteral("哪些"), QStringLiteral("一下吧")
        };
        auto zit = zhRe.globalMatch(text);
        while (zit.hasNext() && tokens.size() < maxTokens) {
            const QString tok = zit.next().captured(0);
            if (zhStop.contains(tok) || seen.contains(tok)) continue;
            seen.insert(tok);
            tokens.append(tok);
        }
    }
    return tokens;
}
} // namespace

// --- #1 Background Direct-Match Scanner + AI False-Positive Filter ---
void AiService::cancelAutoLinkScan() {
    ++m_scanSeq;
}

void AiService::suggestAutoLinks(QString partId, bool forceRefresh, bool silentIfUnconfigured) {
    scanAutoLinks(partId, {}, {}, true, forceRefresh, silentIfUnconfigured);
}

void AiService::scanAutoLinks(QString partId,
                              QString liveBody,
                              QStringList dismissed,
                              bool runAiFilter,
                              bool forceRefresh,
                              bool silentIfUnconfigured) {
    if (partId.isEmpty()) return;
    const auto &lib = m_session.library();
    if (!lib.hasPart(partId)) return;
    const auto part = lib.part(partId);
    const QString sid = part.segment;
    const QString partTitle = part.title;
    const QString bodyToScan = liveBody.isEmpty() ? part.body : liveBody;
    QStringList selfAliases;
    for (const auto &av : lib.meta("segments", sid).value("aliases").toArray()) {
        const QString a = av.toString().trimmed();
        if (!a.isEmpty()) selfAliases.append(a);
    }
    const QString contentHash = CacheIndex::fragmentContentHash(partTitle, bodyToScan, part.tags());

    QSet<QString> dismissedLow;
    for (const QString &d : dismissed) {
        const QString low = d.trimmed().toLower();
        if (!low.isEmpty()) dismissedLow.insert(low);
    }

    const uint64_t seq = ++m_scanSeq;
    const bool needRebuild = m_termIndexDirty || !m_termIndex;
    const uint64_t capturedGen = m_termIndexGen;
    std::shared_ptr<const ai::AutoLinkTermIndex> existingIdx = needRebuild ? nullptr : m_termIndex;
    QVariantList fragsSnapshot;
    if (needRebuild) {
        fragsSnapshot = m_session.allFragmentLightTerms();
    }

    QPointer<AiService> self(this);
    QThreadPool::globalInstance()->start([self, seq, needRebuild, capturedGen, existingIdx, fragsSnapshot,
                                          partId, sid, partTitle, selfAliases, bodyToScan, contentHash,
                                          dismissedLow, runAiFilter, forceRefresh, silentIfUnconfigured]() mutable {
        std::shared_ptr<const ai::AutoLinkTermIndex> idxToUse = existingIdx;
        std::shared_ptr<const ai::AutoLinkTermIndex> rebuiltIdx;
        if (needRebuild) {
            rebuiltIdx = std::make_shared<const ai::AutoLinkTermIndex>(ai::buildAutoLinkTermIndex(fragsSnapshot));
            idxToUse = rebuiltIdx;
        }
        QVariantList localHits;
        if (idxToUse) {
            localHits = ai::scanDirectAutoLinks(partId, sid, partTitle, selfAliases, bodyToScan, *idxToUse, dismissedLow);
        }
        if (!self) return;
        QMetaObject::invokeMethod(self, [self, seq, rebuiltIdx, capturedGen, partId, sid, partTitle,
                                         contentHash, localHits, runAiFilter, forceRefresh, silentIfUnconfigured]() {
            if (!self) return;
            if (rebuiltIdx && capturedGen == self->m_termIndexGen) {
                self->m_termIndex = rebuiltIdx;
                self->m_termIndexDirty = false;
            }
            if (seq != self->m_scanSeq) return;

            const bool willRunAi = runAiFilter && self->isFeatureEnabled(QStringLiteral("auto_links")) && self->configured();
            // Only emit raw lexical hits immediately when AI semantic filtering will NOT run,
            // preventing the visual flicker where unfiltered matches flash and then vanish.
            if (!willRunAi) {
                emit self->localAutoLinksReady(partId, localHits);
            }

            if (localHits.isEmpty()) {
                emit self->autoLinksReady(partId, {}, true, 0);
                return;
            }
            if (!runAiFilter || !self->isFeatureEnabled(QStringLiteral("auto_links"))) return;
            if (!self->configured()) {
                if (!silentIfUnconfigured) {
                    emit self->aiFailed(QStringLiteral("已显示本地字面匹配；填写 DeepSeek API Key 后可自动滤除无关撞词"));
                }
                return;
            }

            // Per-candidate sentence-level semantic cache: editing another line never re-filters unchanged sentences!
            QVector<QString> candKeys(localHits.size());
            QJsonArray uncachedCandJson;
            QVariantList cachedKept;
            int cachedRejected = 0;
            int uncachedCount = 0;
            for (int i = 0; i < localHits.size(); ++i) {
                const auto m = localHits[i].toMap();
                const QString phrase = m.value("phrase").toString();
                const QString targetTitle = m.value("targetTitle").toString();
                const QString sentence = m.value("sentence").toString();
                const QString targetSnippet = m.value("targetSnippet").toString();
                const QString ckey = sha256Hex(sentence.trimmed() + QLatin1Char('|') +
                                               phrase.trimmed().toLower() + QLatin1Char('|') +
                                               targetTitle.trimmed().toLower());
                candKeys[i] = ckey;
                if (!forceRefresh && self->m_autoLinkDecisionCache.contains(ckey)) {
                    const auto dec = self->m_autoLinkDecisionCache.value(ckey);
                    if (dec.first) {
                        QVariantMap kept = m;
                        if (!dec.second.isEmpty()) kept["reason"] = dec.second;
                        kept["source"] = QStringLiteral("ai");
                        cachedKept.append(kept);
                    } else {
                        ++cachedRejected;
                    }
                    continue;
                }
                ++uncachedCount;
                uncachedCandJson.append(QJsonObject{
                    {"id", i},
                    {"phrase", phrase},
                    {"sentence", sentence},
                    {"targetTitle", targetTitle},
                    {"targetSnippet", targetSnippet}
                });
            }

            if (!forceRefresh && uncachedCount == 0) {
                emit self->autoLinksReady(partId, cachedKept, true, cachedRejected);
                return;
            }

            QStringList sigParts;
            sigParts.reserve(localHits.size());
            for (int i = 0; i < localHits.size(); ++i) {
                const auto m = localHits[i].toMap();
                sigParts << (m.value("phrase").toString().toLower() + QLatin1Char('>') +
                             m.value("targetTitle").toString().toLower());
            }
            const QString filterHash = sha256Hex(contentHash + QLatin1Char('|') + sigParts.join(QLatin1Char(',')));
            constexpr const char *kFilterPromptVer = "v3";

            if (!forceRefresh && uncachedCount == localHits.size()) {
                if (auto *aiStore = self->m_session.aiStorePtr(); aiStore && aiStore->isOpen()) {
                    auto hit = aiStore->findArtifact(sid, QStringLiteral("autolink_filter"), filterHash,
                                                     self->m_model, QString::fromLatin1(kFilterPromptVer));
                    if (hit.has_value()) {
                        int rejected = 0;
                        const QVariantList filtered = ai::validateAutoLinkFilter(hit->resultJson, localHits, &rejected);
                        // Warm in-memory per-candidate cache from stored artifact
                        const auto doc = QJsonDocument::fromJson(hit->resultJson.toUtf8());
                        if (doc.isObject()) {
                            for (const auto &dv : doc.object().value(QStringLiteral("decisions")).toArray()) {
                                const auto o = dv.toObject();
                                const int id = o.value(QStringLiteral("id")).toInt(-1);
                                if (id >= 0 && id < candKeys.size()) {
                                    self->m_autoLinkDecisionCache.insert(candKeys[id],
                                        {o.value(QStringLiteral("keep")).toBool(true), o.value(QStringLiteral("reason")).toString().trimmed()});
                                }
                            }
                        }
                        emit self->autoLinksReady(partId, filtered, true, rejected);
                        return;
                    }
                }
            }

            const QString sysPrompt = QStringLiteral(
                "你是知识笔记双链误匹配过滤器。你的唯一任务是从已有的字面匹配候选中，判断每一条在当前句子语境里是否真的指向对应的目标概念。\n"
                "严格要求：\n"
                "1. 不要抓取新词，不要新增任何候选项，只对输入中的每条 id 给出 keep: true 或 keep: false。\n"
                "2. 如果只是偶然撞词或跨领域歧义（例如讲人物/日常句子里的 \"car\" 撞上了某个无关概念、或者泛词/缩写在本句中并非目标概念），必须标记 keep: false。\n"
                "3. 如果本句确实在讨论、解释或依赖该目标概念，标记 keep: true。\n"
                "4. 仅输出 JSON 对象：{\"decisions\":[{\"id\":0,\"keep\":true,\"reason\":\"12字以内简短理由\"},...]}，reason 可为空。");

            const QString userPrompt = QStringLiteral("当前碎片标题：%1\n\n待审核的字面匹配候选：\n%2")
                .arg(partTitle, QString::fromUtf8(QJsonDocument(uncachedCandJson).toJson(QJsonDocument::Compact)));

            const QJsonArray msgs{
                QJsonObject{{"role", "system"}, {"content", sysPrompt}},
                QJsonObject{{"role", "user"}, {"content", userPrompt}}
            };

            const QString flightKey = QStringLiteral("autolink_filter:%1").arg(partId);
            self->sendChatCompletion(msgs, 0.0, 800, true, flightKey,
                [self, seq, partId, sid, filterHash, localHits, candKeys, kFilterPromptVer](
                    bool ok, const QString &content, const QString &usageJson, const QString &err, int) {
                    if (!self) return;
                    if (!ok) {
                        emit self->aiFailed(err);
                        return;
                    }
                    if (seq != self->m_scanSeq) return;
                    const QString stripped = ai::stripJsonFences(content);
                    const auto doc = QJsonDocument::fromJson(stripped.toUtf8());
                    if (doc.isObject()) {
                        if (self->m_autoLinkDecisionCache.size() > 4096) self->m_autoLinkDecisionCache.clear();
                        for (const auto &dv : doc.object().value(QStringLiteral("decisions")).toArray()) {
                            const auto o = dv.toObject();
                            const int id = o.value(QStringLiteral("id")).toInt(-1);
                            if (id >= 0 && id < candKeys.size()) {
                                self->m_autoLinkDecisionCache.insert(candKeys[id],
                                    {o.value(QStringLiteral("keep")).toBool(true), o.value(QStringLiteral("reason")).toString().trimmed()});
                            }
                        }
                    }
                    QVariantList mergedKept;
                    int totalRejected = 0;
                    for (int i = 0; i < localHits.size(); ++i) {
                        if (self->m_autoLinkDecisionCache.contains(candKeys[i])) {
                            const auto dec = self->m_autoLinkDecisionCache.value(candKeys[i]);
                            if (dec.first) {
                                QVariantMap kept = localHits[i].toMap();
                                if (!dec.second.isEmpty()) kept["reason"] = dec.second;
                                kept["source"] = QStringLiteral("ai");
                                mergedKept.append(kept);
                            } else {
                                ++totalRejected;
                            }
                        } else {
                            mergedKept.append(localHits[i]);
                        }
                    }
                    if (auto *aiStore = self->m_session.aiStorePtr(); aiStore && aiStore->isOpen()) {
                        try {
                            AiArtifact art;
                            art.segmentId = sid;
                            art.taskType = QStringLiteral("autolink_filter");
                            art.contentHash = filterHash;
                            art.modelId = self->m_model;
                            art.promptVersion = QString::fromLatin1(kFilterPromptVer);
                            art.resultJson = stripped;
                            art.tokenUsageJson = usageJson;
                            aiStore->putArtifact(art);
                        } catch (...) {}
                    }
                    emit self->autoLinksReady(partId, mergedKept, false, totalRejected);
                });
        }, Qt::QueuedConnection);
    });
}

// --- #2 Strip AI Smart Sort ---
void AiService::smartSortSection(QString docId,
                                 QString sectionKey,
                                 QVariantList cards,
                                 QVariantList edgeHints,
                                 bool forceRefresh) {
    if (cards.size() < 2) return;
    if (!isFeatureEnabled(QStringLiteral("smart_sort"))) {
        emit aiFailed(QStringLiteral("AI 语义排序未启用（需 Metis Lv.2+ 或在 AI 权限窗口手动开启）"));
        return;
    }
    if (!configured()) {
        emit aiFailed(QStringLiteral("请先在偏好设置 → AI 与接口中填写 DeepSeek API Key"));
        return;
    }
    QStringList inputIds;
    QStringList hashParts;
    hashParts << docId << sectionKey;
    QJsonArray cardJson;
    bool hasAnyPdfPage = false;
    const int limit = std::min<int>(cards.size(), 120);
    for (int i = 0; i < limit; ++i) {
        const auto m = cards[i].toMap();
        const QString id = m.value("id").toString();
        if (id.isEmpty()) continue;
        inputIds << id;
        const QString title = m.value("title").toString();
        const QString ch = m.value("contentHash").toString();
        const int pdfPage = m.value("pdfPage").toInt();
        if (pdfPage > 0) hasAnyPdfPage = true;
        hashParts << QStringLiteral("%1:%2:p%3").arg(id, ch).arg(pdfPage);
        QJsonObject obj{
            {"id", id},
            {"title", title},
            {"kind", m.value("kind").toString()},
            {"snippet", m.value("snippet").toString().left(160)}
        };
        if (pdfPage > 0) obj.insert("pdfPage", pdfPage);
        cardJson.append(obj);
    }
    if (inputIds.size() < 2) return;

    const QVariantMap curView = m_session.view();
    const QString pdfLabel = curView.value("pdf").toMap().value("label").toString().trimmed();
    const QVariantList outline = m_session.pdfOutline(70);
    QStringList outlineLines;
    for (const auto &ov : outline) {
        const auto om = ov.toMap();
        const int lvl = om.value("level").toInt();
        const int pg = om.value("page").toInt();
        const QString t = om.value("title").toString().trimmed();
        if (t.isEmpty()) continue;
        outlineLines << QStringLiteral("%1[P.%2] %3").arg(QString(lvl * 2, QLatin1Char(' '))).arg(pg).arg(t);
    }
    const bool hasPdfContext = !outlineLines.isEmpty() || hasAnyPdfPage;

    QStringList sortedHashParts = hashParts.mid(2);
    sortedHashParts.sort();
    const QString secHash = sha256Hex(docId + QLatin1Char('|') + sectionKey + QLatin1Char('|') +
                                      pdfLabel + QLatin1Char('|') +
                                      sortedHashParts.join(QLatin1Char(',')) + QLatin1Char('|') +
                                      QString::number(outlineLines.size()));
    const QString segKey = QStringLiteral("doc:%1:%2").arg(docId, sectionKey);
    const QString sortPromptVer = QStringLiteral("smart_sort_v3_pdf");

    if (!forceRefresh) {
        if (auto *aiStore = m_session.aiStorePtr(); aiStore && aiStore->isOpen()) {
            auto hit = aiStore->findArtifact(segKey, QStringLiteral("smart_sort"), secHash, m_model, sortPromptVer);
            if (hit.has_value()) {
                const auto obj = QJsonDocument::fromJson(hit->resultJson.toUtf8()).object();
                QStringList ordered;
                for (const auto &v : obj.value("order").toArray()) ordered << v.toString();
                if (!ordered.isEmpty()) {
                    emit smartSortReady(docId, sectionKey, ordered, obj.value("rationale").toString(), true);
                    return;
                }
            }
        }
    }

    const QString sysPrompt = hasPdfContext
        ? QStringLiteral(
            "你是课程知识结构排序专家。请**纯按教材/课件 PDF 章节脉络与语义逻辑**对全部卡片做一次全局重排（不要被零散双链交叉引用绑死）：\n"
            "1. 优先遵循关联 PDF 的章节大纲顺序与卡片 `pdfPage` 页码推进；没有页码的卡片按语义归入最契合的章节位置。\n"
            "2. 同一章节/主题内部，严格按「总概念/定义 → 组成/分类（如寄存器种类）→ 具体对象/参数（如 GPIOx_MODER）→ 原理/公式/算法 → 对比/应用」排列。\n"
            "3. 仅输出 JSON 对象：{\"order\":[\"id1\",\"id2\",...],\"rationale\":\"一句话说明排序逻辑（25字以内）\"}。"
            "order 必须且只能包含输入中的所有 id，不能遗漏或新增。")
        : QStringLiteral(
            "你是课程知识结构排序专家。请**纯按全局主题语义与学习递进逻辑**重排全部卡片（不要被零散双链交叉引用绑死）：\n"
            "1. 先把同一知识主题的卡片自然聚在一起，按学科从基础到进阶推进。\n"
            "2. 每个主题内部严格遵循「父概念/定义 → 分类/组成（如寄存器种类）→ 具体对象/参数 → 原理/公式/算法 → 对比/应用」排列。\n"
            "3. 仅输出 JSON 对象：{\"order\":[\"id1\",\"id2\",...],\"rationale\":\"一句话说明排序逻辑（25字以内）\"}。"
            "order 必须且只能包含输入中的所有 id，不能遗漏或新增。");

    QString userPrompt = QStringLiteral("卡片列表（共 %1 张）：\n%2")
                             .arg(inputIds.size())
                             .arg(QString::fromUtf8(QJsonDocument(cardJson).toJson(QJsonDocument::Compact)));
    if (!pdfLabel.isEmpty()) userPrompt += QStringLiteral("\n\n关联 PDF：《%1》").arg(pdfLabel);
    if (!outlineLines.isEmpty()) {
        userPrompt += QStringLiteral("\n\nPDF 目录大纲：\n%1").arg(outlineLines.join(QLatin1Char('\n')));
    }

    const QJsonArray msgs{
        QJsonObject{{"role", "system"}, {"content", sysPrompt}},
        QJsonObject{{"role", "user"}, {"content", userPrompt}}
    };

    const QString flightKey = QStringLiteral("sort:%1:%2").arg(segKey, secHash);
    sendChatCompletion(msgs, 0.15, 2600, true, flightKey,
                       [this, docId, sectionKey, segKey, secHash, inputIds, sortPromptVer](
                           bool ok, const QString &content, const QString &usageJson, const QString &err, int) {
        if (!ok) {
            emit aiFailed(err);
            return;
        }
        QString rationale;
        const QStringList ordered = ai::validateSmartSort(content, inputIds, &rationale);
        if (auto *aiStore = m_session.aiStorePtr(); aiStore && aiStore->isOpen()) {
            try {
                AiArtifact art;
                art.segmentId = segKey;
                art.taskType = QStringLiteral("smart_sort");
                art.contentHash = secHash;
                art.modelId = m_model;
                art.promptVersion = sortPromptVer;
                QJsonArray ordArr;
                for (const auto &id : ordered) ordArr.append(id);
                art.resultJson = QString::fromUtf8(QJsonDocument(QJsonObject{
                    {"order", ordArr},
                    {"rationale", rationale}
                }).toJson(QJsonDocument::Compact));
                art.tokenUsageJson = usageJson;
                aiStore->putArtifact(art);
            } catch (...) {}
        }
        emit smartSortReady(docId, sectionKey, ordered, rationale, false);
    });
}

// --- #3 Daily Summary & Quick Q&A ---
QVariantList AiService::dailyFragments(QString dateStr) const {
    const QString day = normalizeDateStr(dateStr);
    return m_session.fragmentsByDateRange(day, day);
}

QString AiService::dailyContentHash(const QString &dateStr, const QVariantList &items) const {
    QStringList parts;
    parts.reserve(items.size());
    for (const auto &v : items) {
        const auto m = v.toMap();
        parts << QStringLiteral("%1:%2:%3")
                     .arg(m.value("sid").toString(),
                          m.value("contentHash").toString(),
                          m.value("isCreatedInRange").toBool() ? QStringLiteral("N") : QStringLiteral("U"));
    }
    parts.sort();
    return sha256Hex(dateStr + QLatin1Char('|') + parts.join(QLatin1Char(',')));
}

QVariantMap AiService::cachedDailySummary(QString dateStr) const {
    const QString day = normalizeDateStr(dateStr);
    const auto items = dailyFragments(day);
    if (items.isEmpty()) return {{"hit", false}, {"emptyDay", true}};
    auto *aiStore = m_session.aiStorePtr();
    if (!aiStore || !aiStore->isOpen()) return {{"hit", false}, {"emptyDay", false}};
    const QString dayHash = dailyContentHash(day, items);
    auto hit = aiStore->findArtifact(QStringLiteral("daily:") + day, QStringLiteral("daily_summary"),
                                     dayHash, m_model, QString::fromLatin1(kPromptVersion));
    if (!hit.has_value()) return {{"hit", false}, {"emptyDay", false}};
    const auto obj = QJsonDocument::fromJson(hit->resultJson.toUtf8()).object();
    return {
        {"hit", true},
        {"emptyDay", false},
        {"summary", obj.value("summary").toString()},
        {"updatedAt", hit->updatedAt}
    };
}

void AiService::requestDailySummary(QString dateStr, bool forceRefresh) {
    const QString day = normalizeDateStr(dateStr);
    const auto items = dailyFragments(day);
    if (items.isEmpty()) {
        emit dailySummaryReady(day, QStringLiteral("这一天还没有新建或修改的碎片记录。"), false, true);
        return;
    }
    if (!isFeatureEnabled(QStringLiteral("daily_qa"))) {
        emit aiFailed(QStringLiteral("问答与总结未启用（请在顶栏切换档位或在 AI 权限窗口开启）"));
        return;
    }
    if (!configured()) {
        emit aiFailed(QStringLiteral("请先在偏好设置 → AI 与接口中填写 DeepSeek API Key"));
        return;
    }
    const QString dayHash = dailyContentHash(day, items);
    const QString segKey = QStringLiteral("daily:") + day;
    if (!forceRefresh) {
        if (auto *aiStore = m_session.aiStorePtr(); aiStore && aiStore->isOpen()) {
            auto hit = aiStore->findArtifact(segKey, QStringLiteral("daily_summary"),
                                             dayHash, m_model, QString::fromLatin1(kPromptVersion));
            if (hit.has_value()) {
                const auto obj = QJsonDocument::fromJson(hit->resultJson.toUtf8()).object();
                const QString summary = obj.value("summary").toString();
                if (!summary.isEmpty()) {
                    emit dailySummaryReady(day, summary, true, false);
                    return;
                }
            }
        }
    }

    QStringList blocks;
    int totalChars = 0;
    for (const auto &v : items) {
        const auto m = v.toMap();
        const QString status = m.value("isCreatedInRange").toBool() ? QStringLiteral("新建") : QStringLiteral("修订");
        const QString bodyPreview = ai::cleanSnippet(m.value("body").toString(), 320);
        const QString line = QStringLiteral("[%1][%2 · %3] [[%4]]：%5")
            .arg(status, m.value("docTitle").toString(), m.value("kind").toString(),
                 m.value("title").toString(), bodyPreview.isEmpty() ? QStringLiteral("（暂无正文）") : bodyPreview);
        if (totalChars + line.size() > 12000) {
            blocks.append(QStringLiteral("…（其余碎片因长度限制略去）"));
            break;
        }
        totalChars += line.size();
        blocks.append(line);
    }

    const QString sysPrompt = QStringLiteral(
        "你是嵌入在笔记软件「嵌念 · Tessera」中的学习助理。请根据用户在指定日期内新建与修订的碎片，生成简洁、清晰、具体的中文每日总结。\n"
        "格式要求：\n"
        "1. 凡引用笔记库中的碎片，一律使用双链语法 [[标题]]（与上下文中标题完全一致），方便点击跳转或直接复制进正文触发双链；\n"
        "2. 数学公式使用标准 LaTeX：行内公式用 $...$，独立公式用单独成行的 $$...$$，不要使用 \\boxed{} 或 \\[...\\]；\n"
        "3. 按以下 Markdown 结构输出，不要寒暄：\n"
        "## 今日概览\n2-3句总结今天聚焦的主题和收获。\n\n"
        "## 新建碎片\n逐条用「- [[标题]]：具体内容要点」列出当天新建了什么知识。\n\n"
        "## 修订与复习建议\n概括修改内容，并给出 2-3 个简短的巩固/串联建议。");

    const QString userPrompt = QStringLiteral("日期：%1（共 %2 条碎片）\n\n%3")
        .arg(day).arg(items.size()).arg(blocks.join(QLatin1Char('\n')));

    const QJsonArray msgs{
        QJsonObject{{"role", "system"}, {"content", sysPrompt}},
        QJsonObject{{"role", "user"}, {"content", userPrompt}}
    };

    const QString flightKey = QStringLiteral("daily:%1:%2").arg(day, dayHash);
    sendChatCompletion(msgs, 0.3, 1200, false, flightKey,
                       [this, day, segKey, dayHash](bool ok, const QString &content, const QString &usageJson, const QString &err, int) {
        if (!ok) {
            emit aiFailed(err);
            return;
        }
        if (auto *aiStore = m_session.aiStorePtr(); aiStore && aiStore->isOpen()) {
            try {
                AiArtifact art;
                art.segmentId = segKey;
                art.taskType = QStringLiteral("daily_summary");
                art.contentHash = dayHash;
                art.modelId = m_model;
                art.promptVersion = QString::fromLatin1(kPromptVersion);
                art.resultJson = QString::fromUtf8(QJsonDocument(QJsonObject{{"summary", content}}).toJson(QJsonDocument::Compact));
                art.tokenUsageJson = usageJson;
                aiStore->putArtifact(art);
            } catch (...) {}
        }
        emit dailySummaryReady(day, content, false, false);
    });
}

void AiService::askDaily(QString question,
                         QString dateStr,
                         QString currentPartId,
                         QVariantList history,
                         bool includePdf,
                         QString pdfSelection) {
    const QString q = question.trimmed();
    if (q.isEmpty()) return;
    if (!isFeatureEnabled(QStringLiteral("daily_qa"))) {
        emit aiFailed(QStringLiteral("问答与总结未启用（请在顶栏切换档位或在 AI 权限窗口开启）"));
        return;
    }
    if (!configured()) {
        emit aiFailed(QStringLiteral("请先在偏好设置 → AI 与接口中填写 DeepSeek API Key"));
        return;
    }

    const QString day = normalizeDateStr(dateStr);
    QStringList contextParts;

    // 0. Profile parameters & intent-aware context gating
    const QVariantMap prof = effectiveProfile();
    const double profTemp = prof.contains(QStringLiteral("temperature")) ? prof.value(QStringLiteral("temperature")).toDouble() : 0.35;
    const double profCosThresh = prof.contains(QStringLiteral("ragCosineThreshold")) ? prof.value(QStringLiteral("ragCosineThreshold")).toDouble() : 0.56;
    const int profTopK = prof.contains(QStringLiteral("ragTopK")) ? prof.value(QStringLiteral("ragTopK")).toInt() : 4;
    const QString profWikiPolicy = prof.value(QStringLiteral("wikiLinkPolicy"), QStringLiteral("restrained")).toString();
    const QString profPdfPolicy = prof.value(QStringLiteral("pdfCitePolicy"), QStringLiteral("core")).toString();

    // Immediately surface matching inline preference sliders/toggles when user mentions UI/param tweaks.
    const QStringList autoControls = detectImmediateUiControls(q);
    if (!autoControls.isEmpty()) {
        emit aiUiControlsSuggested(QVariantMap{
            {"controls", autoControls},
            {"note", QStringLiteral("已为你调出快捷调节条，拖动或点击即时生效")}
        });
    }

    static const QRegularExpression kDailyIntentRe(QStringLiteral("(今天|今日|每日|当天|学了什么|学了哪些|复习总结|日报|today)"),
                                                   QRegularExpression::CaseInsensitiveOption);
    static const QRegularExpression kPdfIntentRe(QStringLiteral("(pdf|这页|本页|当前页|上一页|下一页|原文|上面|这段|讲了什么|总结本页|总结这页|推导|页码|page|slide)"),
                                                 QRegularExpression::CaseInsensitiveOption);
    static const QRegularExpression kFavIntentRe(QStringLiteral("(收藏|书签|焦点|favorite|bookmark)"),
                                                 QRegularExpression::CaseInsensitiveOption);
    const bool wantsDaily = kDailyIntentRe.match(q).hasMatch();
    const bool wantsFav = wantsDaily || kFavIntentRe.match(q).hasMatch();
    const bool hasExplicitPdfSel = !pdfSelection.trimmed().isEmpty();

    int livePdfPage = 0;
    bool hasLivePdfText = false;
    bool pdfRelevant = false;
    if (includePdf) {
        const QVariantMap pdfCtx = m_session.pdfLiveContext(1, pdfSelection);
        if (pdfCtx.value("available").toBool()) {
            const QString label = pdfCtx.value("label").toString();
            const int page = pdfCtx.value("page").toInt();
            const int count = pdfCtx.value("count").toInt();
            const QString selText = pdfCtx.value("selectedText").toString().trimmed();
            const QString curText = pdfCtx.value("currentPageText").toString().trimmed();
            const QString prevText = pdfCtx.value("prevPageText").toString().trimmed();
            const QString nextText = pdfCtx.value("nextPageText").toString().trimmed();
            livePdfPage = page;
            hasLivePdfText = !curText.isEmpty() || !selText.isEmpty();

            const QString curLow = curText.toLower();
            int pdfOverlap = 0;
            if (!curLow.isEmpty()) {
                for (const auto &tok : extractSearchTokens(q, 5)) {
                    if (tok.size() >= 3 && curLow.contains(tok.toLower())) ++pdfOverlap;
                }
            }
            pdfRelevant = hasLivePdfText && (hasExplicitPdfSel || kPdfIntentRe.match(q).hasMatch() || isPdfSummaryOrQaOnly(q) || pdfOverlap >= 1);

            if (pdfRelevant) {
                QStringList pdfLines;
                pdfLines << QStringLiteral("文件：《%1》 · 当前第 %2 / %3 页").arg(label).arg(page).arg(count);
                if (!selText.isEmpty()) {
                    pdfLines << QStringLiteral("【用户当前在 PDF 中选中的内容】\n%1").arg(selText);
                }
                if (!curText.isEmpty()) {
                    pdfLines << QStringLiteral("【第 %1 页正文】\n%2").arg(page).arg(curText);
                } else {
                    pdfLines << QStringLiteral("（当前页为扫描图像或无可选文字层，未提取到文本）");
                }
                if (!prevText.isEmpty()) {
                    pdfLines << QStringLiteral("【上一页末尾衔接（第 %1 页）】\n%2").arg(page - 1).arg(prevText);
                }
                if (!nextText.isEmpty()) {
                    pdfLines << QStringLiteral("【下一页开头衔接（第 %1 页）】\n%2").arg(page + 1).arg(nextText);
                }
                contextParts << QStringLiteral("【当前 PDF 阅读器实时内容】\n%1").arg(pdfLines.join(QStringLiteral("\n\n")));
            }
        }
    }

    // 1. Daily fragments — ONLY inject when user actually asks about today/daily summary!
    if (wantsDaily) {
        const auto dayItems = dailyFragments(day);
        if (!dayItems.isEmpty()) {
            QStringList dayLines;
            const int lim = std::min<int>(dayItems.size(), 18);
            for (int i = 0; i < lim; ++i) {
                const auto m = dayItems[i].toMap();
                const QString tag = m.value("isCreatedInRange").toBool() ? QStringLiteral("新建") : QStringLiteral("修订");
                dayLines << QStringLiteral("- [%1] [[%2]](%3): %4")
                                .arg(tag, m.value("title").toString(), m.value("docTitle").toString(),
                                     m.value("snippet").toString().left(220));
            }
            contextParts << QStringLiteral("【%1 碎片记录】\n%2").arg(day, dayLines.join(QLatin1Char('\n')));
        }
    }

    // 2. Currently open fragment + restrained graph neighbors
    QStringList currentSheets;
    if (!currentPartId.isEmpty() && m_session.library().hasPart(currentPartId)) {
        const auto p = m_session.library().part(currentPartId);
        const auto secs = ai::parseSheetSections(p.body);
        for (const auto &sv : secs) currentSheets << sv.toMap().value("title").toString();
        contextParts << QStringLiteral("【当前打开碎片 (partId=%1)】[[%2]]\n%3")
                            .arg(currentPartId, p.title, p.body.left(m_injectionTier >= 2 ? 1600 : 1000));
        if (m_injectionTier >= 2 && !isPdfSummaryOrQaOnly(q)) {
            const int hopDepth = m_injectionTier >= 3 ? 2 : 1;
            const auto nbrs = m_session.graphNeighbors(currentPartId, hopDepth, m_injectionTier >= 3 ? 6 : 4);
            if (!nbrs.isEmpty()) {
                QStringList nLines;
                for (const auto &nv : nbrs) {
                    const auto nm = nv.toMap();
                    nLines << QStringLiteral("- [%1跳] [[%2]](%3): %4")
                                  .arg(nm.value("hop").toInt())
                                  .arg(nm.value("title").toString(), nm.value("docTitle").toString(),
                                       nm.value("snippet").toString().left(120));
                }
                contextParts << QStringLiteral("【关联双链邻居（按需参考）】\n%1").arg(nLines.join(QLatin1Char('\n')));
            }
        }
    }

    // 2b. Daily favorites only when explicitly relevant
    if (m_injectionTier >= 3 && wantsFav) {
        const QString favRaw = m_session.vaultState(QStringLiteral("daily-favorites-v1"), QStringLiteral("[]"));
        const auto favArr = QJsonDocument::fromJson(favRaw.toUtf8()).array();
        if (!favArr.isEmpty()) {
            QStringList fLines;
            for (int i = 0; i < std::min<int>(favArr.size(), 6); ++i) {
                const auto fo = favArr[i].toObject();
                fLines << QStringLiteral("- [%1] [[%2]] %3").arg(fo.value("kind").toString(),
                                                                  fo.value("title").toString(),
                                                                  fo.value("snippet").toString().left(100));
            }
            contextParts << QStringLiteral("【近期收藏焦点】\n%1").arg(fLines.join(QLatin1Char('\n')));
        }
    }

    // 3. Profile-driven RAG hits (top-K & cosine threshold from active profile)
    QVariantList mergedHits;
    if (profTopK > 0) {
        QSet<QString> seenHitSids;
        auto addHits = [&](const QVariantList &rawHits) {
            for (const auto &hv : rawHits) {
                if (mergedHits.size() >= profTopK) break;
                const auto m = hv.toMap();
                bool cosOk = false;
                const double cosVal = m.value("cosine").toDouble(&cosOk);
                if (m.value("ragSource").toString() == QLatin1String("vector") && cosOk && cosVal < profCosThresh) continue;
                const QString hs = m.value("sid").toString();
                const QString key = hs.isEmpty() ? m.value("title").toString().toLower() : hs;
                if (key.isEmpty() || seenHitSids.contains(key)) continue;
                seenHitSids.insert(key);
                mergedHits.append(m);
            }
        };
        addHits(semanticSearch(q, std::max(profTopK + 2, 5)));
        if (mergedHits.size() < std::min(2, profTopK)) {
            const QStringList tokens = extractSearchTokens(q, 3);
            for (const auto &tok : tokens) {
                if (mergedHits.size() >= profTopK) break;
                addHits(m_session.search(tok));
            }
        }
    }
    if (!mergedHits.isEmpty()) {
        QStringList hitLines;
        for (const auto &hv : mergedHits) {
            const auto m = hv.toMap();
            hitLines << QStringLiteral("- [[%1]](%2): %3")
                            .arg(m.value("title").toString(), m.value("docTitle").toString(),
                                 ai::cleanSnippet(m.value("body").toString(), 180));
        }
        contextParts << QStringLiteral("【按需参考的笔记片段（无关则直接忽略，不要强行扯上关系）】\n%1").arg(hitLines.join(QLatin1Char('\n')));
    }

    // Dynamic wiki-link & PDF citation rules driven by active profile
    const QString wikiRule = (profWikiPolicy == QLatin1String("off"))
        ? QStringLiteral("2. **不要主动添加 [[双链]]**：除非用户明确要求查找库内笔记，否则直接用普通文本解释即可。")
        : (profWikiPolicy == QLatin1String("active"))
            ? QStringLiteral("2. **积极关联相关笔记**：凡当前问题与上下文中的笔记碎片有明确联系，可使用 [[碎片标题]] 串联并简要说明联系，但不要硬凑无关概念。")
            : QStringLiteral("2. **克制使用双链**：仅当某条已有笔记对当前问题有**实质补充或纠正**时，才自然引用 1–2 个 [[碎片标题]]（与上下文标题一致）；普通概念名词不要见词就加双链，无关碎片完全忽略。");

    // Deterministic prefix for DeepSeek Prefix Context Caching!
    const QString personalPrefix = buildPersonalizationPrefix({}, currentSheets);
    QString sysPrompt = personalPrefix + QStringLiteral(
        "你是嵌入在笔记软件「嵌念 · Tessera」中的专属学习助手（当前操作者等级：%1 · %2）。请严格遵循以下规则：\n"
        "1. **先直接、自然、清晰地回答用户的问题本身**。上下文里附带的 PDF 与笔记碎片只是**按需背景参考**；若问题本身不涉及它们，请直接作答，切忌东拉西扯、刻意凑关联。\n"
        "%3\n"
        "3. 数学公式使用标准 LaTeX：行内公式用 $...$，独立公式用单独成行的 $$...$$，不要使用 \\boxed{} 或 \\[...\\]。\n"
        "4. 绝不声称已直接修改用户文档或参数；如需写入某个 Sheet 请调用 propose_fill_sheet；批量合并/重命名/清理空 Sheet 请调用 propose_sheet_refactor；若用户表达了**长期偏好调整**（如“以后少加双链”“记住先讲直觉”“把温度调低”或切换性格模板），请调用 propose_ai_profile_update（仅生成轻确认条等待用户确认，单次临时要求如“这题细一点”不要调用）；若用户提到字太大/太亮/间距/鱼眼/门槛等界面或参数不便，可调用 suggest_ui_controls 弹出实时调节条。\n"
        "5. 当用户要求「前往出题界面 / 抽考 / 出几道题 / 打开某碎片」时，请直接调用 open_study_quiz 或 navigate_to_fragment 工具，随后用简短中文确认；严禁在正文输出任何 `<｜DSML｜...>` 标记。")
        .arg(tierName(), tierSubtitle(), wikiRule);

    if (m_injectionTier >= 2 && !currentSheets.isEmpty()) {
        const QString fewShot = collectFewShotExamples(currentPartId, currentSheets, 2);
        if (!fewShot.isEmpty()) sysPrompt += QStringLiteral("\n\n") + fewShot;
    }
    if (pdfRelevant && livePdfPage > 0 && profPdfPolicy != QLatin1String("off")) {
        const int maxCites = (profPdfPolicy == QLatin1String("detailed")) ? 6 : 3;
        sysPrompt += QStringLiteral(
            "\n\n【PDF 原文实时流式标注协议】\n"
            "仅当你正在直接总结、解释或引用第 %1 页（或附带的上一页/下一页）的**具体原句**时，对最关键的 1–%2 处原句在句末插入标签：\n"
            "[[pdf:<页码>|从对应页 PDF 正文逐字原样复制的 15-55 字符连续片段|20字以内要点说明]]\n"
            "严格要求：不要无意义地给每个短语都加编号！若用户在问通用概念而非原文内容，则**完全不要输出** [[pdf:...]]；<页码> 填写原文实际所在页码；quote 必须逐字取自提供的 PDF 原文（不含 | 或 ]），最多 %2 条；不要在末尾再附加 JSON 块。")
            .arg(livePdfPage).arg(maxCites);
    }

    const QString userPrompt = contextParts.isEmpty()
        ? q
        : QStringLiteral("%1\n\n---\n用户问题：%2").arg(contextParts.join(QStringLiteral("\n\n")), q);

    QJsonArray msgs{
        QJsonObject{{"role", "system"}, {"content", sysPrompt}}
    };
    const int histStart = std::max(0, static_cast<int>(history.size()) - 6);
    for (int i = histStart; i < history.size(); ++i) {
        const auto m = history[i].toMap();
        const QString roleRaw = m.value("role").toString().trimmed().toLower();
        const QString text = m.value("text").toString().trimmed();
        if (text.isEmpty() || text.startsWith(QStringLiteral("⚠"))) continue;
        const QString apiRole = (roleRaw == QLatin1String("user")) ? QStringLiteral("user") : QStringLiteral("assistant");
        msgs.append(QJsonObject{{"role", apiRole}, {"content", text.left(1200)}});
    }
    msgs.append(QJsonObject{{"role", "user"}, {"content", userPrompt}});

    // Fast live streaming completion when agent tools are disabled (and user isn't tuning prefs),
    // or when directly summarizing/explaining the open PDF.
    const bool tuningIntent = wantsTuningToolCall(q);
    const bool fullAgentEnabled = isFeatureEnabled(QStringLiteral("agent_tools"));
    const bool directPdfStream = hasLivePdfText && isPdfSummaryOrQaOnly(q);
    if ((!fullAgentEnabled && !tuningIntent) || directPdfStream) {
        emit agentTraceUpdated({});
        sendStreamChatCompletion(msgs, profTemp, m_injectionTier >= 2 ? 1900 : 1500, {}, {},
            [this](bool ok, const QString &cleanText, const QVariantList &pdfHighlights, const QString &usageJson, const QString &err, int) {
                if (!ok) { emit aiFailed(err); return; }
                QVariantMap usage = QJsonDocument::fromJson(usageJson.toUtf8()).object().toVariantMap();
                usage["pdfHighlights"] = pdfHighlights;
                emit chatReplyReady(cleanText, usage);
            });
        return;
    }

    const QJsonObject profileTool{
        {"type", "function"},
        {"function", QJsonObject{
            {"name", "propose_ai_profile_update"},
            {"description", "当用户表达长期偏好修改（例如：以后少贴双链、记住我喜欢先直觉后公式、换个性格模板、调整温度/相似度门槛/召回上限）时调用。只会生成轻确认条等待用户点击确认，绝不会静默改写配置。"},
            {"parameters", QJsonObject{
                {"type", "object"},
                {"properties", QJsonObject{
                    {"presetId", QJsonObject{{"type", "string"}, {"enum", QJsonArray{"concise_engineer", "deep_derivation", "socratic_coach", "exam_sprint", "zero_noise"}}}},
                    {"temperature", QJsonObject{{"type", "number"}, {"description", "0.0 到 0.9"}}},
                    {"ragCosineThreshold", QJsonObject{{"type", "number"}, {"description", "0.40 到 0.75，越高越严格"}}},
                    {"ragTopK", QJsonObject{{"type", "integer"}, {"description", "0 到 8"}}},
                    {"wikiLinkPolicy", QJsonObject{{"type", "string"}, {"enum", QJsonArray{"off", "restrained", "active"}}}},
                    {"pdfCitePolicy", QJsonObject{{"type", "string"}, {"enum", QJsonArray{"off", "core", "detailed"}}}},
                    {"verbosity", QJsonObject{{"type", "string"}, {"enum", QJsonArray{"concise", "balanced", "deep"}}}},
                    {"languagePolicy", QJsonObject{{"type", "string"}, {"enum", QJsonArray{"mirror", "zh_en_terms", "en_only"}}}},
                    {"addRules", QJsonObject{{"type", "array"}, {"items", QJsonObject{{"type", "string"}}}}},
                    {"removeRules", QJsonObject{{"type", "array"}, {"items", QJsonObject{{"type", "string"}}}}},
                    {"summary", QJsonObject{{"type", "string"}, {"description", "一句话概括为什么要做此调整"}}}
                }}
            }}
        }}
    };
    const QJsonObject uiControlsTool{
        {"type", "function"},
        {"function", QJsonObject{
            {"name", "suggest_ui_controls"},
            {"description", "在聊天回复里直接插入可拖动/切换的实时偏好调节条（如字号、主题、间距、鱼眼、温度、相似度门槛等），方便用户亲手调整。"},
            {"parameters", QJsonObject{
                {"type", "object"},
                {"properties", QJsonObject{
                    {"controls", QJsonObject{
                        {"type", "array"},
                        {"items", QJsonObject{{"type", "string"}, {"enum", QJsonArray{"fontSize", "dark", "spacingScale", "sidebarPinned", "continuous", "autoLinkSuggest", "graphFisheyeStrength", "graphMouseInfluence", "aiTemperature", "aiRagCosineThreshold", "aiRagTopK"}}}}
                    }},
                    {"note", QJsonObject{{"type", "string"}}}
                }},
                {"required", QJsonArray{"controls"}}
            }}
        }}
    };

    if (!fullAgentEnabled && tuningIntent) {
        const QJsonArray liteTools{profileTool, uiControlsTool};
        emit agentTraceUpdated({});
        runAgentLoop(msgs, liteTools, {}, 2, m_injectionTier,
            [this](bool ok, const QString &content, const QJsonObject &totalUsage, const QVariantList &steps, const QString &err) {
                if (!ok) { emit aiFailed(err); return; }
                emit agentTraceUpdated(steps);
                QVariantMap usageMap = totalUsage.toVariantMap();
                usageMap["agentSteps"] = steps;
                emit chatReplyReady(content, usageMap);
            });
        return;
    }

    // Tier 3 (Athena) & Tier 4 (Nyx): real multi-step Function Calling Agent Loop!
    const QJsonArray tools{
        profileTool,
        uiControlsTool,
        QJsonObject{
            {"type", "function"},
            {"function", QJsonObject{
                {"name", "search_vault"},
                {"description", "在本地 SQLite FTS5 全库索引中检索相关笔记碎片"},
                {"parameters", QJsonObject{
                    {"type", "object"},
                    {"properties", QJsonObject{
                        {"query", QJsonObject{{"type", "string"}, {"description", "检索关键词"}}},
                        {"limit", QJsonObject{{"type", "integer"}, {"description", "返回条数上限，默认 8"}}}
                    }},
                    {"required", QJsonArray{"query"}}
                }}
            }}
        },
        QJsonObject{
            {"type", "function"},
            {"function", QJsonObject{
                {"name", "get_fragment"},
                {"description", "按 partId 或标题读取某张碎片的完整正文、Sheet 列表、图注摘要和 ?? 疑问"},
                {"parameters", QJsonObject{
                    {"type", "object"},
                    {"properties", QJsonObject{
                        {"id_or_title", QJsonObject{{"type", "string"}, {"description", "碎片 ID 或精确标题"}}}
                    }},
                    {"required", QJsonArray{"id_or_title"}}
                }}
            }}
        },
        QJsonObject{
            {"type", "function"},
            {"function", QJsonObject{
                {"name", "get_graph_neighbors"},
                {"description", "沿双链图谱获取某碎片的 1-2 跳关联邻居"},
                {"parameters", QJsonObject{
                    {"type", "object"},
                    {"properties", QJsonObject{
                        {"part_id", QJsonObject{{"type", "string"}}},
                        {"depth", QJsonObject{{"type", "integer"}, {"description", "1 或 2"}}}
                    }},
                    {"required", QJsonArray{"part_id"}}
                }}
            }}
        },
        QJsonObject{
            {"type", "function"},
            {"function", QJsonObject{
                {"name", "get_pdf_pages"},
                {"description", "翻阅当前打开 PDF 的指定页码文字内容（最多 3 页），用于核对前文定义或符号"},
                {"parameters", QJsonObject{
                    {"type", "object"},
                    {"properties", QJsonObject{
                        {"page_from", QJsonObject{{"type", "integer"}}},
                        {"page_to", QJsonObject{{"type", "integer"}}}
                    }},
                    {"required", QJsonArray{"page_from"}}
                }}
            }}
        },
        QJsonObject{
            {"type", "function"},
            {"function", QJsonObject{
                {"name", "get_template_examples"},
                {"description", "读取指定 Sheet 模板下用户亲手写得最完整的范例碎片以模仿风格"},
                {"parameters", QJsonObject{
                    {"type", "object"},
                    {"properties", QJsonObject{
                        {"template_name", QJsonObject{{"type", "string"}}}
                    }},
                    {"required", QJsonArray{"template_name"}}
                }}
            }}
        },
        QJsonObject{
            {"type", "function"},
            {"function", QJsonObject{
                {"name", "propose_fill_sheet"},
                {"description", "仅在 Layer 3 生成一条待用户核对确认的 Sheet 补全提案（绝不直接修改用户原文）。必须严格匹配目标碎片原文语言（全英文碎片必须使用英文撰写 bullets）。"},
                {"parameters", QJsonObject{
                    {"type", "object"},
                    {"properties", QJsonObject{
                        {"part_id", QJsonObject{{"type", "string"}}},
                        {"sheet_title", QJsonObject{{"type", "string"}}},
                        {"bullets", QJsonObject{{"type", "string"}, {"description", "简洁 Markdown 要点列表（语言须与目标碎片一致）"}}},
                        {"rationale", QJsonObject{{"type", "string"}, {"description", "简短说明"}}}
                    }},
                    {"required", QJsonArray{"part_id", "sheet_title", "bullets"}}
                }}
            }}
        },
        QJsonObject{
            {"type", "function"},
            {"function", QJsonObject{
                {"name", "open_study_quiz"},
                {"description", "打开学习复习/全屏抽考界面并自动出题（纯 UI 与只读出题，不修改任何笔记文件）。当用户说去出题界面、抽考、出几道题时直接调用。"},
                {"parameters", QJsonObject{
                    {"type", "object"},
                    {"properties", QJsonObject{
                        {"mode", QJsonObject{{"type", "string"}, {"description", "出题范围：current | doc | doubts | recent，默认 doc"}}},
                        {"part_id", QJsonObject{{"type", "string"}, {"description", "可选：指定碎片 ID 或标题"}}},
                        {"count", QJsonObject{{"type", "integer"}, {"description", "题量 1–10，默认 4"}}},
                        {"format_pref", QJsonObject{{"type", "string"}, {"description", "题型偏好：mixed | mcq | true_false | fill_blank | short_answer，默认 mixed"}}},
                        {"fullscreen", QJsonObject{{"type", "boolean"}, {"description", "是否打开全屏专注抽考界面，默认 true"}}}
                    }}
                }}
            }}
        },
        QJsonObject{
            {"type", "function"},
            {"function", QJsonObject{
                {"name", "navigate_to_fragment"},
                {"description", "在编辑器中跳转到指定笔记碎片（可同时定位到某个 Sheet 槽位），纯导航操作不修改任何文件。"},
                {"parameters", QJsonObject{
                    {"type", "object"},
                    {"properties", QJsonObject{
                        {"id_or_title", QJsonObject{{"type", "string"}, {"description", "碎片 ID 或精确标题"}}},
                        {"sheet_title", QJsonObject{{"type", "string"}, {"description", "可选：要打开的 Sheet 槽位名"}}}
                    }},
                    {"required", QJsonArray{"id_or_title"}}
                }}
            }}
        },
        QJsonObject{
            {"type", "function"},
            {"function", QJsonObject{
                {"name", "propose_sheet_refactor"},
                {"description", "提议批量合并、重命名或清理空的 Sheet 槽位。本工具只做只读影响范围预览并弹出确认窗口等待用户确认，绝不会自动修改任何文件。"},
                {"parameters", QJsonObject{
                    {"type", "object"},
                    {"properties", QJsonObject{
                        {"operations", QJsonObject{
                            {"type", "array"},
                            {"items", QJsonObject{
                                {"type", "object"},
                                {"properties", QJsonObject{
                                    {"op", QJsonObject{{"type", "string"}, {"enum", QJsonArray{"merge", "rename", "remove_if_empty"}}}},
                                    {"source", QJsonObject{{"type", "string"}, {"description", "原槽位名"}}},
                                    {"target", QJsonObject{{"type", "string"}, {"description", "合并/重命名目标槽位名"}}},
                                    {"reason", QJsonObject{{"type", "string"}, {"description", "简短原因"}}}
                                }},
                                {"required", QJsonArray{"op", "source"}}
                            }}
                        }},
                        {"scope", QJsonObject{{"type", "string"}, {"enum", QJsonArray{"current_doc", "vault"}}, {"description", "影响范围，默认 vault"}}},
                        {"rationale", QJsonObject{{"type", "string"}}}
                    }},
                    {"required", QJsonArray{"operations"}}
                }}
            }}
        }
    };

    const int maxRounds = m_injectionTier >= 4 ? 6 : 4;
    emit agentTraceUpdated({});
    runAgentLoop(msgs, tools, {}, maxRounds, m_injectionTier,
        [this](bool ok, const QString &content, const QJsonObject &totalUsage, const QVariantList &steps, const QString &err) {
            if (!ok) { emit aiFailed(err); return; }
            emit agentTraceUpdated(steps);
            QVariantMap usageMap = totalUsage.toVariantMap();
            usageMap["agentSteps"] = steps;
            emit chatReplyReady(content, usageMap);
        });
}

// ============================================================================
// #4 Personalization Builders, Tool Loop & Tiered Active-Recall Engine
// ============================================================================

namespace {
QJsonArray readTemplatesArray(const Session &session) {
    const QString raw = session.vaultState(QStringLiteral("sheet-templates"), QStringLiteral("[]"));
    const auto doc = QJsonDocument::fromJson(raw.toUtf8());
    return doc.isArray() ? doc.array() : QJsonArray{};
}

QJsonObject findBestTemplate(const Session &session, const QString &nameHint, const QStringList &partSheets) {
    const QJsonArray arr = readTemplatesArray(session);
    if (arr.isEmpty()) return {};
    if (!nameHint.trimmed().isEmpty()) {
        for (const auto &v : arr) {
            const auto o = v.toObject();
            if (o.value("name").toString().trimmed().compare(nameHint.trimmed(), Qt::CaseInsensitive) == 0) return o;
        }
    }
    if (!partSheets.isEmpty()) {
        QSet<QString> sSet;
        for (const auto &s : partSheets) sSet.insert(s.trimmed().toLower());
        int bestScore = 0;
        QJsonObject best;
        for (const auto &v : arr) {
            const auto o = v.toObject();
            int score = 0;
            for (const auto &sv : o.value("sheets").toArray()) {
                if (sSet.contains(sv.toString().trimmed().toLower())) ++score;
            }
            if (score > bestScore) { bestScore = score; best = o; }
        }
        if (bestScore >= 1) return best;
    }
    return {};
}

QStringList extractDoubtsList(const QString &body) {
    QStringList out;
    static const QRegularExpression re(R"(\?\?([^?\n]{1,120})\?\?)");
    auto it = re.globalMatch(body);
    while (it.hasNext() && out.size() < 12) {
        const QString d = it.next().captured(1).trimmed();
        if (!d.isEmpty()) out.append(d);
    }
    return out;
}

QString summarizePartPins(const Session &session, const QString &partId) {
    if (partId.isEmpty()) return {};
    const auto entries = session.allImagePinEntries();
    QStringList lines;
    for (const auto &ev : entries) {
        const auto m = ev.toMap();
        if (m.value("partId").toString() != partId) continue;
        for (const auto &pv : m.value("pins").toList()) {
            const auto pm = pv.toMap();
            lines << QStringLiteral("- (%1%, %2%) %3")
                         .arg(qRound(pm.value("x").toDouble() * 100))
                         .arg(qRound(pm.value("y").toDouble() * 100))
                         .arg(pm.value("text").toString());
            if (lines.size() >= 10) break;
        }
    }
    return lines.join(QLatin1Char('\n'));
}

QString findPartIdByIdOrTitle(const Session &session, const QString &idOrTitle) {
    const QString key = idOrTitle.trimmed();
    if (key.isEmpty()) return {};
    const auto &lib = session.library();
    if (lib.hasPart(key)) return key;
    if (lib.owners.contains(key)) return lib.owners.value(key);
    const QString low = key.toLower();
    for (auto it = lib.owners.cbegin(); it != lib.owners.cend(); ++it) {
        const auto p = lib.part(it.value());
        if (p.title.trimmed().toLower() == low) return it.value();
    }
    for (auto it = lib.owners.cbegin(); it != lib.owners.cend(); ++it) {
        const auto p = lib.part(it.value());
        if (p.title.trimmed().toLower().contains(low)) return it.value();
    }
    return {};
}
} // namespace

QString AiService::buildPersonalizationPrefix(const QString &templateNameHint, const QStringList &partSheets) const {
    QStringList lines;
    const QVariantMap prof = effectiveProfile();
    const QString presetId = prof.value(QStringLiteral("presetId")).toString();
    if (presetId != QLatin1String("custom")) {
        const auto preset = ai::findAiPersonalityPreset(presetId);
        if (!preset.isEmpty()) {
            lines << QStringLiteral("【助手性格模板】%1（%2）")
                         .arg(preset.value("name").toString(), preset.value("tagline").toString());
        }
    }
    const QString verb = prof.value(QStringLiteral("verbosity")).toString();
    if (verb == QLatin1String("concise")) {
        lines << QStringLiteral("【表达篇幅】精炼直给，优先结论与短要点，省略冗余铺垫。");
    } else if (verb == QLatin1String("deep")) {
        lines << QStringLiteral("【表达篇幅】深度透彻，先给直觉再分步推导，讲清成立条件与边界。");
    }
    const QString langPol = prof.value(QStringLiteral("languagePolicy")).toString();
    if (langPol == QLatin1String("zh_en_terms")) {
        lines << QStringLiteral("【语言策略】使用中文讲解，核心专业术语保留英文原文。");
    } else if (langPol == QLatin1String("en_only")) {
        lines << QStringLiteral("【语言策略】Respond strictly in English unless user explicitly asks for Chinese.");
    }
    const QVariantList customRules = prof.value(QStringLiteral("customRules")).toList();
    if (!customRules.isEmpty()) {
        QStringList rLines;
        for (const auto &rv : customRules) {
            const QString s = rv.toString().trimmed();
            if (!s.isEmpty()) rLines << QStringLiteral("- %1").arg(s);
        }
        if (!rLines.isEmpty()) lines << QStringLiteral("【用户长期准则】\n%1").arg(rLines.join(QLatin1Char('\n')));
    }
    const QString vaultPersona = m_session.vaultState(QStringLiteral("ai-vault-persona")).trimmed();
    if (!vaultPersona.isEmpty()) {
        lines << QStringLiteral("【用户笔记库画像】%1").arg(vaultPersona);
    }
    const QJsonObject tpl = findBestTemplate(m_session, templateNameHint, partSheets);
    if (!tpl.isEmpty()) {
        const QString tName = tpl.value("name").toString().trimmed();
        const QString tPersona = tpl.value("persona").toString().trimmed();
        QStringList slotsList;
        for (const auto &sv : tpl.value("sheets").toArray()) {
            const QString s = sv.toString().trimmed();
            if (!s.isEmpty()) slotsList.append(s);
        }
        if (!tName.isEmpty()) {
            lines << QStringLiteral("【当前思维协议 / Sheet 模板】%1（槽位：%2）").arg(tName, slotsList.join(QStringLiteral(" | ")));
        }
        if (!tPersona.isEmpty()) {
            lines << QStringLiteral("模板风格指令：%1").arg(tPersona);
        }
        const QJsonObject slotPrompts = tpl.value("slotPrompts").toObject();
        if (!slotPrompts.isEmpty()) {
            QStringList spLines;
            for (const auto &s : slotsList) {
                const QString p = slotPrompts.value(s).toString().trimmed();
                if (!p.isEmpty()) spLines << QStringLiteral("  - %1：%2").arg(s, p);
            }
            if (!spLines.isEmpty()) lines << QStringLiteral("各槽位要求：\n%1").arg(spLines.join(QLatin1Char('\n')));
        }
    }
    return lines.isEmpty() ? QString() : (lines.join(QLatin1Char('\n')) + QStringLiteral("\n\n"));
}

QString AiService::collectFewShotExamples(const QString &excludePid, const QStringList &targetSheets, int maxCount) const {
    if (targetSheets.isEmpty() || maxCount <= 0) return {};
    QSet<QString> targetSet;
    for (const auto &s : targetSheets) {
        const QString low = s.trimmed().toLower();
        if (!low.isEmpty()) targetSet.insert(low);
    }
    if (targetSet.isEmpty()) return {};

    struct Cand { int filled; int overlap; QString title; QString snippet; };
    QVector<Cand> cands;
    const auto &lib = m_session.library();
    for (auto it = lib.owners.cbegin(); it != lib.owners.cend(); ++it) {
        const QString pid = it.value();
        if (pid == excludePid || !lib.hasPart(pid)) continue;
        const auto p = lib.part(pid);
        if (p.body.size() < 40) continue;
        const auto secs = ai::parseSheetSections(p.body);
        int overlap = 0, filled = 0;
        QStringList rendered;
        for (const auto &sv : secs) {
            const auto m = sv.toMap();
            const QString t = m.value("title").toString();
            const bool has = m.value("hasContent").toBool();
            if (targetSet.contains(t.trimmed().toLower())) {
                ++overlap;
                if (has) {
                    ++filled;
                    rendered << QStringLiteral("- %1\n  %2").arg(t, m.value("body").toString().left(160).replace(QLatin1Char('\n'), QStringLiteral("\n  ")));
                }
            }
        }
        if (overlap >= 2 && filled >= 2) {
            cands.append({filled, overlap, p.title, rendered.join(QLatin1Char('\n')).left(580)});
        }
    }
    std::sort(cands.begin(), cands.end(), [](const Cand &a, const Cand &b) {
        if (a.filled != b.filled) return a.filled > b.filled;
        return a.overlap > b.overlap;
    });
    if (cands.isEmpty()) return {};
    QStringList blocks;
    const int lim = std::min<int>(cands.size(), maxCount);
    for (int i = 0; i < lim; ++i) {
        blocks << QStringLiteral("范例 %1《%2》：\n%3").arg(i + 1).arg(cands[i].title, cands[i].snippet);
    }
    return QStringLiteral("【用户同模板历史写作范例（请对齐中英混排、术语密度与精炼度，不要照抄内容）】\n%1")
        .arg(blocks.join(QStringLiteral("\n\n")));
}

QString AiService::executeAgentTool(const QString &toolName,
                                    const QJsonObject &args,
                                    QVariantList &traceSteps,
                                    bool &stagedAnyProposal) {
    auto pushTrace = [&](const QString &label, const QString &detail) {
        traceSteps.append(QVariantMap{
            {"tool", toolName},
            {"label", label},
            {"detail", detail.left(140)}
        });
        emit agentTraceUpdated(traceSteps);
    };

    if (toolName == QLatin1String("search_vault")) {
        const QString query = args.value("query").toString().trimmed();
        const int lim = std::clamp(args.value("limit").toInt(8), 1, 15);
        const auto hits = semanticSearch(query, lim);
        QJsonArray arr;
        for (const auto &hv : hits) {
            const auto m = hv.toMap();
            arr.append(QJsonObject{
                {"id", m.value("id").toString()},
                {"title", m.value("title").toString()},
                {"docTitle", m.value("docTitle").toString()},
                {"ragSource", m.value("ragSource").toString().isEmpty() ? QStringLiteral("fts") : m.value("ragSource").toString()},
                {"snippet", ai::cleanSnippet(m.value("body").toString(), 180)}
            });
        }
        pushTrace(QStringLiteral("混合检索「%1」").arg(query), QStringLiteral("命中 %1 条碎片").arg(arr.size()));
        return QString::fromUtf8(QJsonDocument(QJsonObject{{"hits", arr}}).toJson(QJsonDocument::Compact));
    }

    if (toolName == QLatin1String("get_fragment")) {
        const QString key = args.value("id_or_title").toString().trimmed();
        const QString pid = findPartIdByIdOrTitle(m_session, key);
        if (pid.isEmpty()) {
            pushTrace(QStringLiteral("读取碎片「%1」").arg(key), QStringLiteral("未找到"));
            return QStringLiteral("{\"error\":\"fragment not found\"}");
        }
        const auto p = m_session.library().part(pid);
        const auto secs = ai::parseSheetSections(p.body);
        QJsonArray sheetNames;
        for (const auto &sv : secs) sheetNames.append(sv.toMap().value("title").toString());
        const QStringList doubts = extractDoubtsList(p.body);
        const QString pins = summarizePartPins(m_session, pid);
        pushTrace(QStringLiteral("读取《%1》").arg(p.title),
                  QStringLiteral("%1 字符 · %2 个 Sheet").arg(p.body.size()).arg(sheetNames.size()));
        return QString::fromUtf8(QJsonDocument(QJsonObject{
            {"id", pid},
            {"sid", p.segment},
            {"title", p.title},
            {"sheets", sheetNames},
            {"doubts", QJsonArray::fromStringList(doubts)},
            {"imagePins", pins},
            {"body", p.body.left(2600)}
        }).toJson(QJsonDocument::Compact));
    }

    if (toolName == QLatin1String("get_graph_neighbors")) {
        const QString rawId = args.value("part_id").toString().trimmed();
        const QString pid = findPartIdByIdOrTitle(m_session, rawId);
        const int depth = std::clamp(args.value("depth").toInt(1), 1, 2);
        const auto nbrs = pid.isEmpty() ? QVariantList{} : m_session.graphNeighbors(pid, depth, 14);
        QJsonArray arr;
        for (const auto &nv : nbrs) {
            const auto m = nv.toMap();
            arr.append(QJsonObject{
                {"id", m.value("id").toString()},
                {"title", m.value("title").toString()},
                {"hop", m.value("hop").toInt()},
                {"snippet", m.value("snippet").toString().left(140)}
            });
        }
        pushTrace(QStringLiteral("双链邻域（%1 跳）").arg(depth), QStringLiteral("发现 %1 张关联碎片").arg(arr.size()));
        return QString::fromUtf8(QJsonDocument(QJsonObject{{"neighbors", arr}}).toJson(QJsonDocument::Compact));
    }

    if (toolName == QLatin1String("get_pdf_pages")) {
        const int fromP = std::max(1, args.value("page_from").toInt(1));
        const int toP = std::clamp(args.value("page_to").toInt(fromP), fromP, fromP + 2);
        QJsonArray pages;
        for (int p = fromP; p <= toP; ++p) {
            const QString txt = m_session.pdfPageText(p).left(1800);
            if (!txt.isEmpty()) pages.append(QJsonObject{{"page", p}, {"text", txt}});
        }
        pushTrace(QStringLiteral("翻阅 PDF P.%1–%2").arg(fromP).arg(toP),
                  pages.isEmpty() ? QStringLiteral("无可选文本") : QStringLiteral("已读取 %1 页").arg(pages.size()));
        return QString::fromUtf8(QJsonDocument(QJsonObject{{"pages", pages}}).toJson(QJsonDocument::Compact));
    }

    if (toolName == QLatin1String("get_template_examples")) {
        const QString tName = args.value("template_name").toString().trimmed();
        const QJsonObject tpl = findBestTemplate(m_session, tName, {});
        QStringList slotsList;
        for (const auto &sv : tpl.value("sheets").toArray()) slotsList.append(sv.toString());
        const QString ex = collectFewShotExamples({}, slotsList, 2);
        pushTrace(QStringLiteral("提取模板范例「%1」").arg(tpl.value("name").toString(tName)),
                  ex.isEmpty() ? QStringLiteral("暂无完整范例") : QStringLiteral("已载入风格样例"));
        return QString::fromUtf8(QJsonDocument(QJsonObject{
            {"template", tpl.value("name").toString()},
            {"examples", ex}
        }).toJson(QJsonDocument::Compact));
    }

    if (toolName == QLatin1String("propose_fill_sheet")) {
        const QString pid = findPartIdByIdOrTitle(m_session, args.value("part_id").toString());
        const QString sheetTitle = args.value("sheet_title").toString().trimmed();
        const QString bullets = args.value("bullets").toString().trimmed();
        const QString rationale = args.value("rationale").toString().trimmed();
        if (pid.isEmpty() || sheetTitle.isEmpty() || bullets.isEmpty()) {
            return QStringLiteral("{\"error\":\"invalid arguments\"}");
        }
        const auto part = m_session.library().part(pid);
        const QString merged = ai::mergeSheetContent(part.body, sheetTitle, bullets);
        const QString liveHash = CacheIndex::fragmentContentHash(part.title, part.body, part.tags());
        const QString patchJson = QString::fromUtf8(QJsonDocument(QJsonObject{
            {"sheetTitle", sheetTitle},
            {"addedBullets", bullets},
            {"partTitle", part.title},
            {"partId", pid},
            {"operator", tierName()}
        }).toJson(QJsonDocument::Compact));
        const QString propId = m_session.aiCreateProposal({
            {"segmentId", part.segment},
            {"docId", m_session.library().ownerDocumentOf(part.segment)},
            {"proposalType", "fill_sheet"},
            {"baseContentHash", liveHash},
            {"proposedTitle", part.title},
            {"proposedBody", merged},
            {"proposedPatch", patchJson},
            {"rationale", rationale.isEmpty() ? QStringLiteral("%1 生成：%2").arg(tierName(), sheetTitle) : rationale}
        });
        stagedAnyProposal = !propId.isEmpty();
        pushTrace(QStringLiteral("生成提案《%1 · %2》").arg(part.title, sheetTitle),
                  propId.isEmpty() ? QStringLiteral("暂存失败") : QStringLiteral("已存入 Layer 3 待核对"));
        if (!propId.isEmpty()) {
            emit sheetFillProposalReady(pid, sheetTitle, propId, {
                {"proposalId", propId},
                {"segmentId", part.segment},
                {"proposalType", "fill_sheet"},
                {"proposedPatch", patchJson},
                {"proposedBody", merged},
                {"rationale", rationale}
            });
        }
        return QString::fromUtf8(QJsonDocument(QJsonObject{
            {"proposalId", propId},
            {"status", propId.isEmpty() ? "failed" : "staged_pending_user_confirmation"}
        }).toJson(QJsonDocument::Compact));
    }

    if (toolName == QLatin1String("open_study_quiz")) {
        QString mode = args.value("mode").toString(QStringLiteral("doc")).trimmed().toLower();
        if (mode != QLatin1String("current") && mode != QLatin1String("doc") &&
            mode != QLatin1String("doubts") && mode != QLatin1String("recent")) {
            mode = QStringLiteral("doc");
        }
        const QString rawPid = args.value("part_id").toString().trimmed();
        const QString resolvedPid = rawPid.isEmpty() ? QString() : findPartIdByIdOrTitle(m_session, rawPid);
        const int count = std::clamp(args.value("count").toInt(4), 1, 10);
        QString fmt = args.value("format_pref").toString(QStringLiteral("mixed")).trimmed().toLower();
        if (fmt != QLatin1String("mixed") && fmt != QLatin1String("mcq") &&
            fmt != QLatin1String("true_false") && fmt != QLatin1String("fill_blank") &&
            fmt != QLatin1String("short_answer")) {
            fmt = QStringLiteral("mixed");
        }
        const bool fullscreen = args.contains("fullscreen") ? args.value("fullscreen").toBool(true) : true;
        const QString docId = (!resolvedPid.isEmpty() && m_session.library().hasPart(resolvedPid))
            ? m_session.library().ownerDocumentOf(m_session.library().part(resolvedPid).segment)
            : m_session.view().value("id").toString();
        const QVariantMap payload{
            {"mode", mode},
            {"partId", resolvedPid},
            {"docId", docId},
            {"count", count},
            {"formatPref", fmt},
            {"fullscreen", fullscreen}
        };
        pushTrace(QStringLiteral("打开出题界面 · 生成 %1 题").arg(count),
                  QStringLiteral("范围：%1 · 题型：%2").arg(mode, fmt));
        emit agentUiAction(QStringLiteral("open_study_quiz"), payload);
        return QString::fromUtf8(QJsonDocument(QJsonObject{
            {"status", "opened_and_generating"},
            {"mode", mode},
            {"part_id", resolvedPid},
            {"count", count},
            {"format_pref", fmt},
            {"fullscreen", fullscreen}
        }).toJson(QJsonDocument::Compact));
    }

    if (toolName == QLatin1String("navigate_to_fragment")) {
        const QString key = args.value("id_or_title").toString().trimmed();
        const QString sheetTitle = args.value("sheet_title").toString().trimmed();
        const QString pid = findPartIdByIdOrTitle(m_session, key);
        if (pid.isEmpty()) {
            pushTrace(QStringLiteral("跳转碎片「%1」").arg(key), QStringLiteral("未找到目标碎片"));
            return QStringLiteral("{\"error\":\"fragment not found\"}");
        }
        const auto part = m_session.library().part(pid);
        const QString docId = m_session.library().ownerDocumentOf(part.segment);
        pushTrace(QStringLiteral("跳转至《%1》").arg(part.title),
                  sheetTitle.isEmpty() ? QStringLiteral("已打开碎片编辑器") : QStringLiteral("定位槽位：%1").arg(sheetTitle));
        emit agentUiAction(QStringLiteral("navigate_to_fragment"), QVariantMap{
            {"docId", docId},
            {"partId", pid},
            {"title", part.title},
            {"sheetTitle", sheetTitle}
        });
        return QString::fromUtf8(QJsonDocument(QJsonObject{
            {"status", "navigated"},
            {"id", pid},
            {"title", part.title},
            {"sheet_title", sheetTitle}
        }).toJson(QJsonDocument::Compact));
    }

    if (toolName == QLatin1String("propose_sheet_refactor")) {
        const QString scope = args.value("scope").toString(QStringLiteral("vault")).trimmed().toLower();
        const QString docFilter = (scope == QLatin1String("current_doc")) ? m_session.view().value("id").toString() : QString();
        QVariantList ops;
        for (const auto &ov : args.value("operations").toArray()) {
            if (!ov.isObject()) continue;
            ops.append(ov.toObject().toVariantMap());
        }
        const QVariantMap plan = previewSheetRefactor(ops, docFilter);
        const int matched = plan.value("matchedCount").toInt();
        pushTrace(QStringLiteral("预览 Sheet 批量重构"),
                  matched > 0 ? QStringLiteral("命中 %1 个碎片，已弹窗等待你确认").arg(matched) : QStringLiteral("未命中需调整的碎片"));
        if (matched > 0) emit sheetRefactorProposed(plan);
        return QString::fromUtf8(QJsonDocument(QJsonObject{
            {"status", matched > 0 ? "awaiting_user_confirmation" : "no_matching_fragments"},
            {"matchedCount", matched}
        }).toJson(QJsonDocument::Compact));
    }

    if (toolName == QLatin1String("propose_ai_profile_update")) {
        const QVariantMap patch = args.toVariantMap();
        const QVariantMap before = effectiveProfile();
        const QVariantMap after = ai::mergeAiProfilePatch(before, patch);
        const QStringList diffLabels = ai::describeAiProfileDiff(before, after, patch);
        const QString summary = args.value("summary").toString().trimmed();
        if (diffLabels.isEmpty()) {
            return QStringLiteral("{\"status\":\"no_change\"}");
        }
        pushTrace(QStringLiteral("提议更新助手偏好"), diffLabels.join(QStringLiteral(" · ")));
        emit aiProfileUpdateProposed(QVariantMap{
            {"patch", patch},
            {"summary", summary.isEmpty() ? QStringLiteral("检测到你的长期偏好，确认后写入配置") : summary},
            {"diffLabels", diffLabels}
        });
        return QString::fromUtf8(QJsonDocument(QJsonObject{
            {"status", "awaiting_user_confirmation"},
            {"changes", QJsonArray::fromStringList(diffLabels)}
        }).toJson(QJsonDocument::Compact));
    }

    if (toolName == QLatin1String("suggest_ui_controls")) {
        const QStringList valid = sanitizeUiControlKeys(args.value("controls").toArray());
        const QString note = args.value("note").toString().trimmed();
        if (valid.isEmpty()) return QStringLiteral("{\"status\":\"no_valid_controls\"}");
        pushTrace(QStringLiteral("调出快捷调节条"), valid.join(QStringLiteral(", ")));
        emit aiUiControlsSuggested(QVariantMap{
            {"controls", valid},
            {"note", note.isEmpty() ? QStringLiteral("拖动或点击即时生效") : note}
        });
        return QString::fromUtf8(QJsonDocument(QJsonObject{
            {"status", "rendered_inline_controls"},
            {"controls", QJsonArray::fromStringList(valid)}
        }).toJson(QJsonDocument::Compact));
    }

    return QStringLiteral("{\"error\":\"unknown tool\"}");
}

static void mergeUsageJson(QJsonObject &accumUsage, const QString &uJson) {
    if (uJson.isEmpty()) return;
    const auto u = QJsonDocument::fromJson(uJson.toUtf8()).object();
    accumUsage["prompt_tokens"] = accumUsage.value("prompt_tokens").toInt(0) + u.value("prompt_tokens").toInt(0);
    accumUsage["completion_tokens"] = accumUsage.value("completion_tokens").toInt(0) + u.value("completion_tokens").toInt(0);
    accumUsage["total_tokens"] = accumUsage.value("total_tokens").toInt(0) + u.value("total_tokens").toInt(0);
}

void AiService::runAgentLoop(
    QJsonArray messages,
    const QJsonArray &tools,
    QVariantList traceSteps,
    int remainingRounds,
    int tier,
    std::function<void(bool, const QString &, const QJsonObject &, const QVariantList &, const QString &)> done,
    QJsonObject accumUsage) {
    const QString gatherModel = (m_baseUrl.contains(QLatin1String("deepseek.com"), Qt::CaseInsensitive) &&
                                 m_model.contains(QLatin1String("reasoner"), Qt::CaseInsensitive))
        ? QStringLiteral("deepseek-chat")
        : m_model;

    const QVariantMap curProf = effectiveProfile();
    const double effTemp = curProf.contains(QStringLiteral("temperature")) ? curProf.value(QStringLiteral("temperature")).toDouble() : 0.30;
    sendRawChatCompletion(messages, remainingRounds > 0 ? tools : QJsonArray{}, effTemp, 1800, false, gatherModel, {},
        [this, messages, tools, traceSteps, remainingRounds, tier, done, accumUsage](
            bool ok, const QJsonObject &assistantMsg, const QString &usageJson, const QString &err, int) mutable {
            if (!ok) {
                done(false, {}, accumUsage, traceSteps, err);
                return;
            }
            mergeUsageJson(accumUsage, usageJson);
            QJsonArray toolCalls = assistantMsg.value("tool_calls").toArray();
            QJsonObject normalizedMsg = assistantMsg;
            if (toolCalls.isEmpty() && remainingRounds > 0) {
                const QJsonArray dsmlCalls = ai::parseDsmlToolCalls(assistantMsg.value("content").toString());
                if (!dsmlCalls.isEmpty()) {
                    toolCalls = dsmlCalls;
                    normalizedMsg = QJsonObject{
                        {"role", "assistant"},
                        {"content", ai::stripDsmlMarkup(assistantMsg.value("content").toString())},
                        {"tool_calls", dsmlCalls}
                    };
                }
            }
            if (!toolCalls.isEmpty() && remainingRounds > 0) {
                messages.append(normalizedMsg);
                bool stagedAny = false;
                for (const auto &tcv : toolCalls) {
                    const QJsonObject tc = tcv.toObject();
                    const QString tcId = tc.value("id").toString();
                    const QJsonObject fn = tc.value("function").toObject();
                    const QString name = fn.value("name").toString();
                    const QJsonObject args = QJsonDocument::fromJson(fn.value("arguments").toString().toUtf8()).object();
                    const QString resultStr = executeAgentTool(name, args, traceSteps, stagedAny);
                    messages.append(QJsonObject{
                        {"role", "tool"},
                        {"tool_call_id", tcId},
                        {"content", resultStr}
                    });
                }
                if (stagedAny) {
                    traceSteps.append(QVariantMap{{"tool", "guard"}, {"label", "已锁定写回通道"}, {"detail", "提案待人工核对确认"}});
                }
                runAgentLoop(messages, tools, traceSteps, remainingRounds - 1, tier, done, accumUsage);
                return;
            }

            // Tier 4 (Nyx) optional dual-stage deep synthesis using deepseek-reasoner.
            QString draftContent = ai::stripDsmlMarkup(assistantMsg.value("content").toString());
            if (draftContent.isEmpty() && !traceSteps.isEmpty()) {
                draftContent = QStringLiteral("已完成：%1。").arg(traceSteps.last().toMap().value("label").toString());
            }
            if (tier >= 4 && canUseDeepSeekReasoner() && !traceSteps.isEmpty()) {
                QJsonArray synthMsgs = messages;
                synthMsgs.append(QJsonObject{
                    {"role", "user"},
                    {"content", QStringLiteral("请基于以上已收集的全部工具证据，进行更严密、深入的最终综合回答。保持 [[双链]] 与 $...$/$$...$$ 格式；引用 PDF 原文时使用行内 [[pdf:页码|原文片段|简短要点]] 实时标注。不要寒暄，不要输出任何 DSML 标记。")}
                });
                traceSteps.append(QVariantMap{
                    {"tool", "reasoner"},
                    {"label", "Nyx 深度推演"},
                    {"detail", "切换至 deepseek-reasoner 综合"}
                });
                emit agentTraceUpdated(traceSteps);
                sendStreamChatCompletion(synthMsgs, 0.2, 2400, QStringLiteral("deepseek-reasoner"), {},
                    [this, done, accumUsage, traceSteps, draftContent](
                        bool rok, const QString &rClean, const QVariantList &rHls, const QString &rUsage, const QString &, int) mutable {
                        if (rok && !rClean.isEmpty()) {
                            mergeUsageJson(accumUsage, rUsage);
                            accumUsage["_hasStreamHls"] = !rHls.isEmpty();
                            done(true, rClean, accumUsage, traceSteps, {});
                        } else {
                            int pos = 0, nextId = 0; QString pref; QVariantList hls;
                            const QString cleanDraft = drainInlinePdfCites(draftContent, pos, pref, nextId, hls, m_session, false,
                                [this](const QVariantMap &hl) { emit chatStreamHighlight(hl); });
                            done(true, cleanDraft, accumUsage, traceSteps, {});
                        }
                    });
                return;
            }

            {
                int pos = 0, nextId = 0; QString pref; QVariantList hls;
                const QString cleanDraft = drainInlinePdfCites(draftContent, pos, pref, nextId, hls, m_session, false,
                    [this](const QVariantMap &hl) { emit chatStreamHighlight(hl); });
                done(true, cleanDraft, accumUsage, traceSteps, {});
            }
        });
}

void AiService::proposeSheetFill(QString partId, QString sheetTitle, QString userHint, bool includePdf) {
    if (!isFeatureEnabled(QStringLiteral("sheet_fill"))) {
        emit aiFailed(QStringLiteral("Sheet 槽位补全未启用（需 Metis Lv.2+ 或在 AI 权限窗口手动开启）"));
        return;
    }
    if (!configured()) {
        emit aiFailed(QStringLiteral("请先在偏好设置 → AI 与接口中填写 DeepSeek API Key"));
        return;
    }
    if (partId.isEmpty() || sheetTitle.trimmed().isEmpty() || !m_session.library().hasPart(partId)) return;

    const auto part = m_session.library().part(partId);
    const QString cleanSheet = sheetTitle.trimmed();
    const auto secs = ai::parseSheetSections(part.body);
    QStringList sheetNames;
    QString existingSlotText;
    for (const auto &sv : secs) {
        const auto m = sv.toMap();
        const QString t = m.value("title").toString();
        sheetNames << t;
        if (t.compare(cleanSheet, Qt::CaseInsensitive) == 0) existingSlotText = m.value("body").toString();
    }
    const QString liveHash = CacheIndex::fragmentContentHash(part.title, part.body, part.tags());

    QStringList ctx;
    ctx << QStringLiteral("【当前碎片标题】%1").arg(part.title);
    ctx << QStringLiteral("【目标补全 Sheet 槽位】%1").arg(cleanSheet);
    if (!existingSlotText.isEmpty()) {
        ctx << QStringLiteral("【该槽位已有内容（请在其基础上补充，勿重复）】\n%1").arg(existingSlotText.left(800));
    }
    ctx << QStringLiteral("【碎片当前全文】\n%1").arg(part.body.left(2000));
    const QString pins = summarizePartPins(m_session, partId);
    if (!pins.isEmpty()) ctx << QStringLiteral("【图片图注】\n%1").arg(pins);

    const int depth = m_injectionTier >= 3 ? 2 : 1;
    const auto nbrs = m_session.graphNeighbors(partId, depth, m_injectionTier >= 3 ? 10 : 5);
    if (!nbrs.isEmpty()) {
        QStringList nLines;
        for (const auto &nv : nbrs) {
            const auto nm = nv.toMap();
            nLines << QStringLiteral("- [%1跳] [[%2]]: %3")
                          .arg(nm.value("hop").toInt()).arg(nm.value("title").toString(), nm.value("snippet").toString().left(160));
        }
        ctx << QStringLiteral("【双链邻居】\n%1").arg(nLines.join(QLatin1Char('\n')));
    }
    QString pdfSnippet;
    if (includePdf) {
        const QVariantMap pdf = m_session.pdfLiveContext(0);
        if (pdf.value("available").toBool() && !pdf.value("currentPageText").toString().isEmpty()) {
            pdfSnippet = pdf.value("currentPageText").toString().left(1800);
            ctx << QStringLiteral("【当前 PDF P.%1】\n%2")
                       .arg(pdf.value("page").toInt())
                       .arg(pdfSnippet);
        }
    }
    if (!userHint.trimmed().isEmpty()) {
        ctx << QStringLiteral("【用户补充要求】%1").arg(userHint.trimmed());
    }

    const auto lang = ai::detectNoteLanguage(part.title, part.body, pdfSnippet);
    QString sysPrompt = buildPersonalizationPrefix({}, sheetNames);
    const QString fewShot = collectFewShotExamples(partId, sheetNames, 2);
    if (!fewShot.isEmpty()) sysPrompt += fewShot + QStringLiteral("\n\n");
    sysPrompt += lang.directive + QStringLiteral("\n\n");
    if (lang.code == QLatin1String("en")) {
        sysPrompt += QStringLiteral(
            "You are completing a single Sheet slot \"%1\" inside a note fragment.\n"
            "Strict rules:\n"
            "1. Output ONLY child bullet points inside this slot (concise `- ` items, max 2 indent levels, may include existing [[wikilinks]] and inline $...$ LaTeX). Do NOT repeat the parent slot header \"- %1\";\n"
            "2. Match the user's template style: concise, accurate, zero filler;\n"
            "3. Output ONLY a JSON object: {\"bullets\":\"- Concise English point 1\\n- Concise English point 2\",\"rationale\":\"简短依据\"}.")
            .arg(cleanSheet);
    } else {
        sysPrompt += QStringLiteral(
            "你正在协助用户补全笔记碎片中的单一 Sheet 槽位「%1」。\n"
            "严格要求：\n"
            "1. 只输出该槽位内的子要点（用简洁 `- ` 列表，最多 2 层缩进，可包含 [[已有双链]] 与 $...$ 行内公式），不要重复输出父级槽位名「- %1」；\n"
            "2. 紧贴用户模板风格、精炼准确、零寒暄；\n"
            "3. 仅输出 JSON 对象：{\"bullets\":\"- 要点1\\n- 要点2\",\"rationale\":\"20字内说明依据\"}。")
            .arg(cleanSheet);
    }

    const QJsonArray msgs{
        QJsonObject{{"role", "system"}, {"content", sysPrompt}},
        QJsonObject{{"role", "user"}, {"content", ctx.join(QStringLiteral("\n\n"))}}
    };
    const QString flightKey = QStringLiteral("fill_sheet:%1:%2").arg(partId, cleanSheet.toLower());
    const QString opName = tierName();
    sendChatCompletion(msgs, 0.25, 900, true, flightKey,
        [this, partId, cleanSheet, part, liveHash, opName](bool ok, const QString &content, const QString &, const QString &err, int) {
            if (!ok) { emit aiFailed(err); return; }
            const auto doc = QJsonDocument::fromJson(ai::stripJsonFences(content).toUtf8());
            const auto obj = doc.object();
            QString bullets = obj.value("bullets").toString().trimmed();
            if (bullets.isEmpty() && obj.value("bullets").isArray()) {
                QStringList ls;
                for (const auto &v : obj.value("bullets").toArray()) ls << (QStringLiteral("- ") + v.toString().trimmed());
                bullets = ls.join(QLatin1Char('\n'));
            }
            if (bullets.isEmpty()) bullets = ai::stripJsonFences(content);
            const QString rationale = obj.value("rationale").toString().trimmed();
            const QString merged = ai::mergeSheetContent(part.body, cleanSheet, bullets);
            const QString patchJson = QString::fromUtf8(QJsonDocument(QJsonObject{
                {"sheetTitle", cleanSheet},
                {"addedBullets", bullets},
                {"partTitle", part.title},
                {"partId", partId},
                {"operator", opName}
            }).toJson(QJsonDocument::Compact));
            const QString propId = m_session.aiCreateProposal({
                {"segmentId", part.segment},
                {"docId", m_session.library().ownerDocumentOf(part.segment)},
                {"proposalType", "fill_sheet"},
                {"baseContentHash", liveHash},
                {"proposedTitle", part.title},
                {"proposedBody", merged},
                {"proposedPatch", patchJson},
                {"rationale", rationale.isEmpty() ? QStringLiteral("%1 补全「%2」").arg(opName, cleanSheet) : rationale}
            });
            if (propId.isEmpty()) return;
            emit sheetFillProposalReady(partId, cleanSheet, propId, {
                {"proposalId", propId},
                {"segmentId", part.segment},
                {"proposalType", "fill_sheet"},
                {"proposedTitle", part.title},
                {"proposedBody", merged},
                {"proposedPatch", patchJson},
                {"rationale", rationale}
            });
        });
}

void AiService::proposeFragmentFromPdf(QString templateName, QString selectedText, int pageNumber) {
    if (!isFeatureEnabled(QStringLiteral("pdf_breakdown"))) {
        emit aiFailed(QStringLiteral("PDF 按模板拆卡未启用（需 Metis Lv.2+ 或在 AI 权限窗口手动开启）"));
        return;
    }
    if (!configured()) {
        emit aiFailed(QStringLiteral("请先在偏好设置 → AI 与接口中填写 DeepSeek API Key"));
        return;
    }
    const QJsonObject tpl = findBestTemplate(m_session, templateName, {});
    QStringList sheets;
    for (const auto &sv : tpl.value("sheets").toArray()) {
        const QString s = sv.toString().trimmed();
        if (!s.isEmpty()) sheets.append(s);
    }
    if (sheets.isEmpty()) sheets = QStringList{QStringLiteral("define"), QStringLiteral("describe"), QStringLiteral("explain"), QStringLiteral("use")};
    const QString tName = tpl.value("name").toString(templateName.isEmpty() ? QStringLiteral("概念拆解") : templateName);

    const QVariantMap pdfCtx = m_session.pdfLiveContext(1, selectedText);
    const QString sel = selectedText.trimmed().isEmpty() ? pdfCtx.value("selectedText").toString().trimmed() : selectedText.trimmed();
    const QString curText = pdfCtx.value("currentPageText").toString().trimmed();
    const int page = pageNumber > 0 ? pageNumber : pdfCtx.value("page", 1).toInt();
    if (sel.isEmpty() && curText.isEmpty()) {
        emit aiFailed(QStringLiteral("当前 PDF 页没有可提取的文本内容"));
        return;
    }

    // Supply lightweight list of existing titles for accurate [[wikilink]] reuse.
    QStringList knownTitles;
    const auto light = m_session.allFragmentLightTerms();
    for (int i = 0; i < std::min<int>(light.size(), 80); ++i) {
        const QString t = light[i].toMap().value("title").toString().trimmed();
        if (!t.isEmpty()) knownTitles.append(t);
    }

    const auto lang = ai::detectNoteLanguage({}, sel.isEmpty() ? curText : sel, curText);
    QString sysPrompt = buildPersonalizationPrefix(tName, sheets);
    const QString fewShot = collectFewShotExamples({}, sheets, 1);
    if (!fewShot.isEmpty()) sysPrompt += fewShot + QStringLiteral("\n\n");
    sysPrompt += lang.directive + QStringLiteral("\n\n");
    if (lang.code == QLatin1String("en")) {
        sysPrompt += QStringLiteral(
            "Distill the provided PDF excerpt into one structured concept fragment using template \"%1\" slots [%2].\n"
            "Strict rules:\n"
            "1. Output ONLY a JSON object: {\"title\":\"Exact concept name\",\"tags\":[\"tag1\"],\"sheets\":{\"slot_name\":[\"Concise point 1\",\"Concise point 2\"]},\"rationale\":\"简短说明\"};\n"
            "2. Reuse existing [[Title]] wikilinks where relevant and use $...$ for math; leave unsupported slots as []; never fabricate;\n"
            "3. Write concise academic note bullets, not verbatim paragraphs.")
            .arg(tName, sheets.join(QStringLiteral(" | ")));
    } else {
        sysPrompt += QStringLiteral(
            "请根据提供的 PDF 原文内容，按模板「%1」的槽位 [%2] 拆解成一张结构化概念碎片。\n"
            "严格要求：\n"
            "1. 仅输出 JSON 对象：{\"title\":\"精确概念名\",\"tags\":[\"标签1\"],\"sheets\":{\"槽位名\":[\"要点1\",\"要点2\"]},\"rationale\":\"一句话说明\"}；\n"
            "2. 已有概念可优先使用 [[标题]] 双链，数学公式用 $...$；没有依据的槽位留空数组 []，绝不编造；\n"
            "3. 保持精炼笔记体，不要抄大段论文原文。")
            .arg(tName, sheets.join(QStringLiteral(" | ")));
    }

    QStringList userParts;
    userParts << QStringLiteral("PDF《%1》 第 %2 页").arg(pdfCtx.value("label").toString()).arg(page);
    if (!sel.isEmpty()) userParts << QStringLiteral("【用户重点选区】\n%1").arg(sel);
    if (!curText.isEmpty()) userParts << QStringLiteral("【本页正文参考】\n%1").arg(curText.left(2400));
    if (!knownTitles.isEmpty()) userParts << QStringLiteral("【库中已有碎片标题（可按需 [[双链]]）】\n%1").arg(knownTitles.join(QStringLiteral("、")));

    const QJsonArray msgs{
        QJsonObject{{"role", "system"}, {"content", sysPrompt}},
        QJsonObject{{"role", "user"}, {"content", userParts.join(QStringLiteral("\n\n"))}}
    };
    const QString targetDoc = m_session.view().value("id").toString();
    const QString opName = tierName();
    sendChatCompletion(msgs, 0.25, 1400, true, QStringLiteral("pdf_breakdown:%1").arg(page),
        [this, sheets, targetDoc, page, opName](bool ok, const QString &content, const QString &, const QString &err, int) {
            if (!ok) { emit aiFailed(err); return; }
            const auto doc = QJsonDocument::fromJson(ai::stripJsonFences(content).toUtf8());
            const auto obj = doc.object();
            const QString title = obj.value("title").toString().trimmed();
            if (title.isEmpty()) {
                emit aiFailed(QStringLiteral("未能解析出概念标题，请重试"));
                return;
            }
            const QJsonObject sheetMap = obj.value("sheets").toObject();
            QStringList bodyLines;
            QString firstFilled;
            for (const auto &s : sheets) {
                bodyLines << (QStringLiteral("- ") + s);
                const QJsonArray bullets = sheetMap.value(s).toArray();
                bool any = false;
                for (const auto &bv : bullets) {
                    const QString b = bv.toString().trimmed();
                    if (b.isEmpty()) continue;
                    any = true;
                    bodyLines << (QStringLiteral("  - ") + b);
                }
                if (!any) bodyLines << QStringLiteral("  - ");
                else if (firstFilled.isEmpty()) firstFilled = s;
            }
            QJsonArray tagsArr = obj.value("tags").toArray();
            const QString patchJson = QString::fromUtf8(QJsonDocument(QJsonObject{
                {"kind", "concept"},
                {"tags", tagsArr},
                {"enableSheets", true},
                {"initialSheet", firstFilled.isEmpty() ? sheets.first() : firstFilled},
                {"source", QJsonObject{{"type", "pdf"}, {"page", page}}},
                {"operator", opName}
            }).toJson(QJsonDocument::Compact));
            const QString body = bodyLines.join(QLatin1Char('\n'));
            const QString rationale = obj.value("rationale").toString().trimmed();
            const QString propId = m_session.aiCreateProposal({
                {"segmentId", QStringLiteral("new:pdf:") + QString::number(page) + QLatin1Char(':') + title},
                {"docId", targetDoc},
                {"proposalType", "create_fragment"},
                {"baseContentHash", "new"},
                {"proposedTitle", title},
                {"proposedBody", body},
                {"proposedPatch", patchJson},
                {"rationale", rationale.isEmpty() ? QStringLiteral("%1 从 PDF P.%2 拆解").arg(opName).arg(page) : rationale}
            });
            if (propId.isEmpty()) return;
            emit pdfBreakdownProposalReady(propId, {
                {"proposalId", propId},
                {"proposalType", "create_fragment"},
                {"proposedTitle", title},
                {"proposedBody", body},
                {"proposedPatch", patchJson},
                {"rationale", rationale}
            });
        });
}

void AiService::proposeFlashcards(QString partId, QString focusText, QString deckId, QString deckTitle) {
    if (!isFeatureEnabled(QStringLiteral("flashcards"))) {
        emit aiFailed(QStringLiteral("AI 制卡提案未启用（需 Hebe Lv.1+ 或在 AI 权限窗口手动开启）"));
        return;
    }
    if (!configured()) {
        emit aiFailed(QStringLiteral("请先在偏好设置 → AI 与接口中填写 DeepSeek API Key"));
        return;
    }
    QString title = QStringLiteral("当前选区");
    QString srcText = focusText.trimmed();
    QString docId = m_session.view().value("id").toString();
    QString segId = QStringLiteral("cards:") + partId;
    if (!partId.isEmpty() && m_session.library().hasPart(partId)) {
        const auto part = m_session.library().part(partId);
        title = part.title;
        segId = part.segment;
        docId = m_session.library().ownerDocumentOf(part.segment);
        if (srcText.isEmpty()) srcText = part.body;
    }
    if (srcText.trimmed().isEmpty()) {
        emit aiFailed(QStringLiteral("没有可用于生成闪卡的正文内容"));
        return;
    }
    const auto lang = ai::detectNoteLanguage(title, srcText);
    QString sysPrompt = buildPersonalizationPrefix({}, {}) + lang.directive + QStringLiteral("\n\n");
    if (lang.code == QLatin1String("en")) {
        sysPrompt += QStringLiteral(
            "You are a spaced-repetition flashcard specialist. Distill the note into 2–5 atomic flashcards (one core concept per card, concise and precise).\n"
            "Strict rules:\n"
            "1. Use $...$ for math formulas;\n"
            "2. Output ONLY a JSON object: {\"cards\":[{\"front\":\"Clear question\",\"hint\":\"Optional short hint\",\"back\":\"Concise answer\",\"sheet\":\"Slot name or empty\"}],\"rationale\":\"简短说明\"}.");
    } else {
        sysPrompt += QStringLiteral(
            "你是认知科学间隔重复闪卡设计专家。请把笔记内容提炼成 2–5 张「原子化」闪卡（一问一核心，短而精准，避免背诵大段原文）。\n"
            "严格要求：\n"
            "1. 数学公式使用 $...$；\n"
            "2. 仅输出 JSON 对象：{\"cards\":[{\"front\":\"明确提问\",\"hint\":\"可选短提示\",\"back\":\"精准核心答案\",\"sheet\":\"所属槽位名或空\"}],\"rationale\":\"一句话说明\"}。");
    }
    const QString userPrompt = QStringLiteral("来源碎片：《%1》\n内容：\n%2").arg(title, srcText.left(2600));
    const QJsonArray msgs{
        QJsonObject{{"role", "system"}, {"content", sysPrompt}},
        QJsonObject{{"role", "user"}, {"content", userPrompt}}
    };
    const QString targetDeckTitle = deckTitle.trimmed().isEmpty()
        ? m_session.view().value("title", QStringLiteral("AI 复习卡组")).toString()
        : deckTitle.trimmed();
    const QString opName = tierName();
    sendChatCompletion(msgs, 0.25, 1100, true, QStringLiteral("cards:%1").arg(partId),
        [this, partId, segId, docId, title, deckId, targetDeckTitle, opName](
            bool ok, const QString &content, const QString &, const QString &err, int) {
            if (!ok) { emit aiFailed(err); return; }
            const auto doc = QJsonDocument::fromJson(ai::stripJsonFences(content).toUtf8());
            const auto obj = doc.object();
            const QJsonArray rawCards = obj.value("cards").toArray();
            QJsonArray normalized;
            QStringList previewLines;
            for (const auto &cv : rawCards) {
                if (!cv.isObject()) continue;
                const auto co = cv.toObject();
                const QString f = co.value("front").toString().trimmed();
                const QString b = co.value("back").toString().trimmed();
                if (f.isEmpty() || b.isEmpty()) continue;
                const QString h = co.value("hint").toString().trimmed();
                const QString sh = co.value("sheet").toString().trimmed();
                normalized.append(QJsonObject{
                    {"front", f}, {"hint", h}, {"back", b},
                    {"sourcePartId", partId}, {"sourceDocId", docId},
                    {"sourceTitle", title}, {"sourceSheet", sh}
                });
                previewLines << QStringLiteral("- **Q**：%1\n  - **A**：%2").arg(f, b);
            }
            if (normalized.isEmpty()) {
                emit aiFailed(QStringLiteral("未能生成有效闪卡，请重试"));
                return;
            }
            const QString patchJson = QString::fromUtf8(QJsonDocument(QJsonObject{
                {"deckId", deckId},
                {"deckTitle", targetDeckTitle},
                {"cards", normalized},
                {"partTitle", title},
                {"count", normalized.size()},
                {"operator", opName}
            }).toJson(QJsonDocument::Compact));
            const QString rationale = obj.value("rationale").toString().trimmed();
            const QString propId = m_session.aiCreateProposal({
                {"segmentId", segId},
                {"docId", docId},
                {"proposalType", "add_flashcards"},
                {"baseContentHash", "new"},
                {"proposedTitle", QStringLiteral("%1 · %2 张原子闪卡").arg(title).arg(normalized.size())},
                {"proposedBody", previewLines.join(QLatin1Char('\n'))},
                {"proposedPatch", patchJson},
                {"rationale", rationale.isEmpty() ? QStringLiteral("%1 提炼至「%2」").arg(opName, targetDeckTitle) : rationale}
            });
            if (propId.isEmpty()) return;
            emit flashcardProposalReady(propId, {
                {"proposalId", propId},
                {"proposalType", "add_flashcards"},
                {"count", normalized.size()},
                {"proposedBody", previewLines.join(QLatin1Char('\n'))},
                {"proposedPatch", patchJson}
            });
        });
}

namespace {
ai::LanguageProfile detectScopeLanguage(const Session &session, const QString &partId, const QString &docId) {
    const auto &lib = session.library();
    QStringList titles;
    QStringList snippets;
    auto collectPart = [&](const QString &pid, int bodyLim) {
        if (pid.isEmpty() || !lib.hasPart(pid)) return;
        const auto p = lib.part(pid);
        if (p.reference) return;
        if (!p.title.trimmed().isEmpty()) titles.append(p.title.trimmed());
        if (!p.body.trimmed().isEmpty()) snippets.append(p.body.left(bodyLim));
    };

    if (!partId.isEmpty() && lib.hasPart(partId)) {
        collectPart(partId, 1200);
        const auto nbrs = session.graphNeighbors(partId, 1, 6);
        for (const auto &nv : nbrs) collectPart(nv.toMap().value("id").toString(), 320);
    }
    if (snippets.size() < 3 && !docId.isEmpty() && lib.hasDoc(docId)) {
        if (const auto *ds = lib.docSlice(docId)) {
            for (const auto &pid : ds->doc.order) {
                collectPart(pid, 320);
                if (snippets.size() >= 12) break;
            }
        }
    }
    if (snippets.isEmpty()) {
        for (auto it = lib.owners.cbegin(); it != lib.owners.cend() && snippets.size() < 12; ++it) {
            collectPart(it.value(), 280);
        }
    }
    return ai::detectNoteLanguage(titles.join(QLatin1Char(' ')), snippets.join(QLatin1Char('\n')));
}
} // namespace

void AiService::gradeRecallAnswer(QString question,
                                  QString referenceAnswer,
                                  QString userAnswer,
                                  QString sourcePartId,
                                  QString sourceSheet) {
    if (!isFeatureEnabled(QStringLiteral("recall_quiz"))) {
        emit aiFailed(QStringLiteral("AI 主动提取批改未启用（需 Metis Lv.2+ 或在 AI 权限窗口手动开启）"));
        return;
    }
    if (!configured()) {
        emit aiFailed(QStringLiteral("请先在偏好设置 → AI 与接口中填写 DeepSeek API Key"));
        return;
    }
    if (userAnswer.trimmed().isEmpty()) {
        emit aiFailed(QStringLiteral("请先输入你的回答再批改"));
        return;
    }
    QString extraContext;
    if (!sourcePartId.isEmpty() && m_session.library().hasPart(sourcePartId)) {
        extraContext = m_session.library().part(sourcePartId).body.left(1200);
    }
    const auto lang = ai::detectNoteLanguage(question, referenceAnswer + QLatin1Char('\n') + extraContext);
    const QString langRule = (lang.code == QLatin1String("en"))
        ? QStringLiteral("Note: This question/note is in English. Preserve exact English terminology; write verdict/hits/misses/correction in concise English or bilingual English + brief Chinese explanation.")
        : lang.directive;
    const QString sysPrompt = buildPersonalizationPrefix({}, {}) + langRule + QStringLiteral("\n\n") + QStringLiteral(
        "你是严格的理工科/综合学科主动提取批改教练。请对照参考要点与原笔记，逐点评估用户回答。\n"
        "严格要求：\n"
        "1. 仅输出 JSON 对象：{\"score\":0-100,\"verdict\":\"一句话总评\",\"hits\":[\"答对的点\"],\"misses\":[\"遗漏或混淆的点\"],\"correction\":\"精炼修正表达\",\"suggestedRating\":\"again|hard|good|easy\",\"noteGap\":\"如发现原笔记本身缺漏可简写一句，否则空串\"}；\n"
        "2. score >= 85 推荐 easy/good，60-84 推荐 hard，低于 60 推荐 again；公式用 $...$。");
    const QString userPrompt = QStringLiteral("问题：%1\n参考答案：%2\n原笔记上下文：%3\n用户作答：%4")
        .arg(question, referenceAnswer, extraContext, userAnswer);
    const QJsonArray msgs{
        QJsonObject{{"role", "system"}, {"content", sysPrompt}},
        QJsonObject{{"role", "user"}, {"content", userPrompt}}
    };
    sendChatCompletion(msgs, 0.15, 700, true, QStringLiteral("grade:%1").arg(sha256Hex(question + userAnswer).left(12)),
        [this, sourcePartId, sourceSheet](bool ok, const QString &content, const QString &, const QString &err, int) {
            if (!ok) { emit aiFailed(err); return; }
            const auto obj = QJsonDocument::fromJson(ai::stripJsonFences(content).toUtf8()).object();
            QVariantMap res = obj.toVariantMap();
            res["sourcePartId"] = sourcePartId;
            res["sourceSheet"] = sourceSheet;
            if (!res.contains("suggestedRating")) res["suggestedRating"] = QStringLiteral("good");
            emit recallGraded(res);
        });
}

void AiService::askSocraticFollowUp(QString question,
                                    QString userAnswer,
                                    QString referenceAnswer,
                                    QString sourcePartId) {
    if (!isFeatureEnabled(QStringLiteral("socratic_reasoner"))) {
        emit aiFailed(QStringLiteral("苏格拉底反问追问未启用（需 Athena Lv.3+ 或在 AI 权限窗口手动开启）"));
        return;
    }
    if (!configured()) {
        emit aiFailed(QStringLiteral("请先在偏好设置 → AI 与接口中填写 DeepSeek API Key"));
        return;
    }
    QString nbrCtx;
    if (!sourcePartId.isEmpty() && m_session.library().hasPart(sourcePartId)) {
        const auto nbrs = m_session.graphNeighbors(sourcePartId, 1, 5);
        QStringList ls;
        for (const auto &nv : nbrs) ls << (QStringLiteral("[[") + nv.toMap().value("title").toString() + QStringLiteral("]]"));
        nbrCtx = ls.join(QStringLiteral("、"));
    }
    const auto lang = ai::detectNoteLanguage(question, referenceAnswer + QLatin1Char('\n') + userAnswer);
    const QString langRule = (lang.code == QLatin1String("en"))
        ? QStringLiteral("Ask in concise English (you may include brief bilingual terms in parentheses if helpful).")
        : lang.directive;
    const QJsonArray msgs{
        QJsonObject{{"role", "system"}, {"content", buildPersonalizationPrefix({}, {}) + langRule + QStringLiteral("\n") +
            QStringLiteral("你是苏格拉底式导师。不要直接给出完整答案，请针对用户回答中的盲区或可深化处，结合关联概念提出 1 个直击本质的反问或边界条件思考题（不超过 90 字，公式用 $...$）。")}},
        QJsonObject{{"role", "user"}, {"content", QStringLiteral("原题：%1\n用户作答：%2\n参考：%3\n关联概念：%4")
            .arg(question, userAnswer, referenceAnswer, nbrCtx)}}
    };
    sendChatCompletion(msgs, 0.45, 220, false, {},
        [this, sourcePartId](bool ok, const QString &content, const QString &, const QString &err, int) {
            if (!ok) { emit aiFailed(err); return; }
            emit socraticReady(content, sourcePartId);
        });
}

void AiService::generateStudyQuiz(QString mode, QString partId, QString docId, int count, QString formatPref) {
    const QString m = mode.trimmed().toLower();
    const bool needsHigh = (m == QLatin1String("exam") || m == QLatin1String("interleave"));
    const QString gateKey = needsHigh ? QStringLiteral("socratic_reasoner") : QStringLiteral("recall_quiz");
    if (!isFeatureEnabled(gateKey)) {
        emit aiFailed(needsHigh
            ? QStringLiteral("该高阶抽考模式未启用（需 Athena Lv.3+ 或在 AI 权限窗口手动开启）")
            : QStringLiteral("AI 抽考出题未启用（需 Metis Lv.2+ 或在 AI 权限窗口手动开启）"));
        return;
    }
    if (!configured()) {
        emit aiFailed(QStringLiteral("请先在偏好设置 → AI 与接口中填写 DeepSeek API Key"));
        return;
    }
    const int qCount = std::clamp(count, 2, 8);
    const QString targetDocId = docId.isEmpty() ? m_session.view().value("id").toString() : docId;
    QStringList contextBlocks;
    const auto &lib = m_session.library();

    if (!partId.isEmpty() && lib.hasPart(partId)) {
        const auto p = lib.part(partId);
        contextBlocks << QStringLiteral("【聚焦碎片 id=%1】《%2》\n%3").arg(partId, p.title, p.body.left(1400));
        const auto nbrs = m_session.graphNeighbors(partId, m == QLatin1String("interleave") ? 2 : 1, 8);
        for (const auto &nv : nbrs) {
            const auto nm = nv.toMap();
            contextBlocks << QStringLiteral("【关联 %1跳 id=%2】《%3》\n%4")
                                 .arg(nm.value("hop").toInt()).arg(nm.value("id").toString(),
                                      nm.value("title").toString(), nm.value("snippet").toString());
        }
    } else if (!targetDocId.isEmpty() && lib.hasDoc(targetDocId)) {
        const auto *ds = lib.docSlice(targetDocId);
        if (ds) {
            // Prioritize fragments containing ?? doubts or substantive text.
            struct Item { int priority; QString pid; QString title; QString body; };
            QVector<Item> pool;
            for (const auto &pid : ds->doc.order) {
                const auto p = ds->parts.value(pid);
                if (p.reference || p.body.trimmed().size() < 20) continue;
                int prio = p.body.contains(QLatin1String("??")) ? 3 : 1;
                pool.append({prio, pid, p.title, p.body.left(450)});
            }
            std::sort(pool.begin(), pool.end(), [](const Item &a, const Item &b) { return a.priority > b.priority; });
            const int lim = std::min<int>(pool.size(), m == QLatin1String("exam") ? 14 : 8);
            for (int i = 0; i < lim; ++i) {
                contextBlocks << QStringLiteral("【碎片 id=%1%2】《%3》\n%4")
                                     .arg(pool[i].pid, pool[i].priority >= 3 ? QStringLiteral(" 含疑问??") : QString(),
                                          pool[i].title, pool[i].body);
            }
        }
    }
    if (contextBlocks.isEmpty()) {
        emit aiFailed(QStringLiteral("当前文档或碎片暂无足够笔记内容用于出题"));
        return;
    }

    const QString modeDesc = (m == QLatin1String("exam"))
        ? QStringLiteral("综合模拟小测：覆盖核心定义、跨概念辨析、公式推导关键步与工程排障陷阱")
        : (m == QLatin1String("interleave"))
              ? QStringLiteral("双链交错辨析题：专门将易混关联概念放在真实场景中让你抉择区分，优先针对含 ?? 疑问的薄弱点")
              : QStringLiteral("Sheet 槽位主动提取题：针对具体概念的某个关键维度精准提问");

    const QString fmt = formatPref.trimmed().toLower();
    const QString fmtDesc = (fmt == QLatin1String("objective"))
        ? QStringLiteral("题型分布：全部为客观题，由 true_false（判断题）与 mcq（四选一单选题）均匀组成，方便快速自测。")
        : (fmt == QLatin1String("deep"))
              ? QStringLiteral("题型分布：全部为深度主动提取题，由 fill_blank（填空/公式补全题）与 short_answer（简答/对比/推导题）组成。")
              : QStringLiteral("题型分布：必须均衡混合以下四种题型（至少涵盖判断、选择、填空/简答）：true_false（判断题）、mcq（四选一单选题）、fill_blank（核心术语/公式填空题）、short_answer（简答/辨析/推导题）。");

    const auto scopeLang = detectScopeLanguage(m_session, partId, targetDocId);
    QString quizLangRule;
    if (scopeLang.code == QLatin1String("en")) {
        quizLangRule = QStringLiteral(
            "【Language Policy / 语言自适应：全英文课程库】\n"
            "The current vault/document is predominantly in English. Write question stems (`prompt`), MCQ `options`, `blanks`, and `referenceAnswer` in clear, accurate academic English (keeping exact technical terms; you may append brief Chinese glosses in parentheses only for tough terms when helpful). `explanation` and `hint` may be concise bilingual (English + brief Chinese) so the learner reinforces exact English exam phrasing.");
    } else if (scopeLang.code == QLatin1String("bilingual")) {
        quizLangRule = QStringLiteral(
            "【语言自适应：双语混合库】当前文档为中英混排，请采用自然双语出题：核心术语保留英文原词，题干/选项/解析清晰易懂（可中英对照）。");
    } else {
        quizLangRule = QStringLiteral(
            "【语言自适应：中文库】当前文档以中文为主，请使用精炼中文出题，并保留标准英文专业术语/缩写。");
    }

    const QString sysPrompt = buildPersonalizationPrefix({}, {}) + quizLangRule + QStringLiteral("\n\n") + QStringLiteral(
        "你是认知科学复习出题教练。任务：基于用户自己的笔记生成 %1 道高质量考题。\n"
        "考点聚焦：%2\n"
        "%3\n"
        "严格要求：仅输出完整合法的 JSON 对象：\n"
        "{\n"
        "  \"title\": \"Quiz title\",\n"
        "  \"questions\": [\n"
        "    {\n"
        "      \"id\": \"q1\",\n"
        "      \"type\": \"true_false | mcq | fill_blank | short_answer\",\n"
        "      \"prompt\": \"Clear question stem (supports $...$ math; ____ for blanks)\",\n"
        "      \"options\": [\"Option 1 text\", \"Option 2 text\", \"Option 3 text\", \"Option 4 text\"],\n"
        "      \"correctIndex\": 0,\n"
        "      \"correctBool\": true,\n"
        "      \"blanks\": [\"exact answer\"],\n"
        "      \"keyPoints\": [\"key point 1\", \"key point 2\"],\n"
        "      \"explanation\": \"Concise explanation\",\n"
        "      \"referenceAnswer\": \"Full reference answer\",\n"
        "      \"hint\": \"Optional short hint\",\n"
        "      \"sourcePartId\": \"matching fragment id\",\n"
        "      \"sourceTitle\": \"fragment title\",\n"
        "      \"sourceSheet\": \"slot name or empty\",\n"
        "      \"relatedTitles\": [\"related fragment title\"]\n"
        "    }\n"
        "  ]\n"
        "}\n"
        "要求：mcq 的 options 字段必须为包含恰 4 个非空字符串的 JSON 数组且不带 \"A./B.\" 前缀；干扰项须有真实迷惑性（取自相近概念）。数学公式使用 $...$。")
        .arg(qCount).arg(modeDesc, fmtDesc);

    const QJsonArray msgs{
        QJsonObject{{"role", "system"}, {"content", sysPrompt}},
        QJsonObject{{"role", "user"}, {"content", contextBlocks.join(QStringLiteral("\n\n"))}}
    };
    const QString useModel = (m == QLatin1String("exam") && canUseDeepSeekReasoner())
        ? QStringLiteral("deepseek-reasoner")
        : m_model;
    const int curTier = m_injectionTier;
    sendChatCompletion(msgs, 0.35, 3000, true, QStringLiteral("quiz:%1:%2").arg(m, fmt),
        [this, m, fmt, curTier](bool ok, const QString &content, const QString &, const QString &err, int) {
            if (!ok) { emit aiFailed(err); return; }
    const auto obj = QJsonDocument::fromJson(ai::stripJsonFences(content).toUtf8()).object();
            const QJsonArray rawQs = obj.value("questions").toArray();
            QVariantList normQs;
            for (int i = 0; i < rawQs.size(); ++i) {
                const QJsonObject qo = rawQs[i].toObject();
                QString qType = qo.value("type").toString().trimmed().toLower();
                if (qType == QLatin1String("tf") || qType == QLatin1String("boolean") || qType == QLatin1String("judge"))
                    qType = QStringLiteral("true_false");
                else if (qType == QLatin1String("choice") || qType == QLatin1String("multiple_choice") || qType == QLatin1String("single_choice"))
                    qType = QStringLiteral("mcq");
                else if (qType == QLatin1String("fill") || qType == QLatin1String("blank") || qType == QLatin1String("cloze"))
                    qType = QStringLiteral("fill_blank");
                else if (qType != QLatin1String("true_false") && qType != QLatin1String("mcq") && qType != QLatin1String("fill_blank"))
                    qType = QStringLiteral("short_answer");

                const auto normOpt = ai::normalizeQuizOptions(qo, qo.value("prompt").toString());
                const QString prompt = normOpt.prompt;
                if (prompt.isEmpty()) continue;

                const QStringList options = normOpt.options;
                int correctIndex = qo.value("correctIndex").toInt(0);
                if (qType == QLatin1String("mcq")) {
                    if (options.size() < 2) {
                        qType = QStringLiteral("short_answer");
                    } else {
                        correctIndex = std::clamp(correctIndex, 0, static_cast<int>(options.size()) - 1);
                    }
                }

                bool correctBool = true;
                if (qo.value("correctBool").isBool()) {
                    correctBool = qo.value("correctBool").toBool(true);
                } else {
                    const QString bs = qo.value("correctBool").toString().trimmed().toLower();
                    correctBool = !(bs == QLatin1String("false") || bs == QLatin1String("0") || bs == QStringLiteral("错") || bs == QStringLiteral("错误"));
                }

                QStringList blanks;
                for (const auto &bv : qo.value("blanks").toArray()) {
                    const QString bs = bv.toString().trimmed();
                    if (!bs.isEmpty()) blanks.append(bs);
                }
                QString refAns = qo.value("referenceAnswer").toString().trimmed();
                if (qType == QLatin1String("true_false") && refAns.isEmpty()) {
                    refAns = correctBool ? QStringLiteral("正确") : QStringLiteral("错误");
                } else if (qType == QLatin1String("mcq") && refAns.isEmpty() && correctIndex < options.size()) {
                    refAns = options[correctIndex];
                } else if (qType == QLatin1String("fill_blank")) {
                    if (blanks.isEmpty() && !refAns.isEmpty()) blanks.append(refAns);
                    if (refAns.isEmpty() && !blanks.isEmpty()) refAns = blanks.join(QStringLiteral(" / "));
                }

                QStringList keyPoints;
                for (const auto &kv : qo.value("keyPoints").toArray()) {
                    const QString ks = kv.toString().trimmed();
                    if (!ks.isEmpty()) keyPoints.append(ks);
                }
                QStringList relatedTitles;
                for (const auto &rv : qo.value("relatedTitles").toArray()) {
                    const QString rs = rv.toString().trimmed();
                    if (!rs.isEmpty()) relatedTitles.append(rs);
                }

                // Store as QVariantList (not QStringList) so Qt 6 QML Array.isArray() is always true.
                auto toVarList = [](const QStringList &sl) {
                    QVariantList vl;
                    vl.reserve(sl.size());
                    for (const auto &s : sl) vl.append(s);
                    return vl;
                };

                normQs.append(QVariantMap{
                    {"id", qo.value("id").toString().isEmpty() ? QStringLiteral("q%1").arg(i + 1) : qo.value("id").toString()},
                    {"type", qType},
                    {"prompt", prompt},
                    {"options", toVarList(options)},
                    {"correctIndex", correctIndex},
                    {"correctBool", correctBool},
                    {"blanks", toVarList(blanks)},
                    {"keyPoints", toVarList(keyPoints)},
                    {"explanation", qo.value("explanation").toString().trimmed()},
                    {"referenceAnswer", refAns},
                    {"hint", qo.value("hint").toString().trimmed()},
                    {"sourcePartId", qo.value("sourcePartId").toString().trimmed()},
                    {"sourceTitle", qo.value("sourceTitle").toString().trimmed()},
                    {"sourceSheet", qo.value("sourceSheet").toString().trimmed()},
                    {"relatedTitles", toVarList(relatedTitles)}
                });
            }
            if (normQs.isEmpty()) {
                emit aiFailed(QStringLiteral("未能生成有效题目，请重试"));
                return;
            }
            emit quizReady({
                {"title", obj.value("title").toString().trimmed().isEmpty() ? QStringLiteral("AI 专题抽考") : obj.value("title").toString().trimmed()},
                {"mode", m},
                {"format", fmt},
                {"tier", curTier},
                {"questions", normQs}
            });
        }, useModel);
}

void AiService::syncGraphSemantics(QObject *graphCanvasObj, QString) {
    auto *gc = qobject_cast<GraphCanvas *>(graphCanvasObj);
    if (!gc) return;

    const auto &lib = m_session.library();

    // 1. Parse permanently dismissed missing-link ghost pairs ("sidA|sidB").
    QSet<QString> dismissedPairs;
    const QString disRaw = m_session.vaultState(QStringLiteral("graph-dismissed-ghosts-v1"), QStringLiteral("[]"));
    const QJsonArray disArr = QJsonDocument::fromJson(disRaw.toUtf8()).array();
    for (const auto &v : disArr) {
        const QString s = v.toString().trimmed();
        if (!s.isEmpty()) dismissedPairs.insert(s);
    }

    // 2. Build mastery/weakness map from quiz history & flashcard SRS state.
    QHash<QString, float> weaknessByPartId;
    const QString qmRaw = m_session.vaultState(QStringLiteral("quiz-mastery-v1"), QStringLiteral("{}"));
    const QJsonObject qmObj = QJsonDocument::fromJson(qmRaw.toUtf8()).object();
    for (auto it = qmObj.constBegin(); it != qmObj.constEnd(); ++it) {
        const QJsonObject rec = it.value().toObject();
        const int right = rec.value(QStringLiteral("right")).toInt(0);
        const int wrong = rec.value(QStringLiteral("wrong")).toInt(0);
        const double lastScore = rec.value(QStringLiteral("lastScore")).toDouble(-1.0);
        float w = 0.0f;
        if (lastScore >= 0.0 && lastScore < 60.0) w += 0.75f;
        else if (lastScore >= 80.0 && wrong == 0) w -= 0.5f;
        if (right + wrong > 0) {
            const float errRate = static_cast<float>(wrong) / static_cast<float>(right + wrong);
            w += (errRate - 0.3f) * 0.8f;
        }
        if (std::abs(w) > 0.01f) weaknessByPartId[it.key()] = std::clamp(w, -1.0f, 1.0f);
    }

    const QString fsRaw = m_session.vaultState(QStringLiteral("flashcard-sources-v1"), QStringLiteral("{}"));
    const QJsonObject fsObj = QJsonDocument::fromJson(fsRaw.toUtf8()).object();
    if (lib.study) {
        const QJsonObject cards = lib.study->flashcards;
        for (auto it = fsObj.constBegin(); it != fsObj.constEnd(); ++it) {
            const QString srcPid = it.value().toObject().value(QStringLiteral("partId")).toString();
            if (srcPid.isEmpty() || !cards.contains(it.key())) continue;
            const QJsonObject card = cards.value(it.key()).toObject();
            const int lapses = card.value(QStringLiteral("lapses")).toInt(0);
            const double ease = card.value(QStringLiteral("ease")).toDouble(2.5);
            const int interval = card.value(QStringLiteral("interval")).toInt(0);
            if (lapses > 0 || ease < 2.1) {
                weaknessByPartId[srcPid] = std::clamp(weaknessByPartId.value(srcPid, 0.0f) + 0.5f, -1.0f, 1.0f);
            } else if (interval >= 7 && lapses == 0) {
                weaknessByPartId[srcPid] = std::clamp(weaknessByPartId.value(srcPid, 0.0f) - 0.4f, -1.0f, 1.0f);
            }
        }
    }

    // 3. Load bulk L2-normalized vectors from ai.db (zero QVariant boxing).
    std::vector<folio::GraphVectorEntry> entries;
    auto *aiStore = m_session.aiStorePtr();
    if (aiStore && aiStore->isOpen()) {
        const QVector<folio::AiEmbedding> rawEmbs = aiStore->allEmbeddings(localEmbedModelId());
        entries.reserve(static_cast<size_t>(rawEmbs.size()));
        for (const auto &em : rawEmbs) {
            if (em.dims <= 0 || em.vectorBlob.size() != em.dims * static_cast<int>(sizeof(float))) continue;
            const QString ownerPid = lib.owners.value(em.segmentId);
            if (ownerPid.isEmpty() || !lib.hasPart(ownerPid)) continue;
            const QString dId = lib.documentOf(ownerPid);
            const auto p = lib.part(ownerPid);
            folio::GraphVectorEntry ve;
            ve.sid = em.segmentId;
            ve.docId = dId;
            ve.docTitle = lib.hasDoc(dId) ? lib.doc(dId).title : dId;
            ve.partId = ownerPid;
            ve.title = p.title.trimmed().isEmpty() ? QStringLiteral("未命名") : p.title.trimmed();
            ve.vec.resize(static_cast<size_t>(em.dims));
            std::memcpy(ve.vec.data(), em.vectorBlob.constData(), static_cast<size_t>(em.vectorBlob.size()));
            entries.push_back(std::move(ve));
        }
    }

    gc->setSemanticVectors(entries, dismissedPairs, weaknessByPartId);
}

void AiService::generateClusterQuiz(QString clusterLabel, QStringList partIds, int count, QString formatPref) {
    if (!isFeatureEnabled(QStringLiteral("recall_quiz"))) {
        emit aiFailed(QStringLiteral("AI 抽考出题未启用（需 Metis Lv.2+ 或在 AI 权限窗口手动开启）"));
        return;
    }
    if (!configured()) {
        emit aiFailed(QStringLiteral("请先在偏好设置 → AI 与接口中填写 DeepSeek API Key"));
        return;
    }
    const auto &lib = m_session.library();
    struct PoolItem { int prio; QString pid; QString title; QString body; };
    QVector<PoolItem> pool;
    QSet<QString> seen;
    QString firstPid, firstDocId;
    for (const QString &pid : partIds) {
        if (pid.isEmpty() || seen.contains(pid) || !lib.hasPart(pid)) continue;
        seen.insert(pid);
        const auto p = lib.part(pid);
        if (p.reference || p.body.trimmed().size() < 14) continue;
        if (firstPid.isEmpty()) {
            firstPid = pid;
            firstDocId = lib.documentOf(pid);
        }
        const int prio = p.body.contains(QLatin1String("??")) ? 3 : 1;
        pool.append({prio, pid, p.title, p.body.left(500)});
    }
    std::sort(pool.begin(), pool.end(), [](const PoolItem &a, const PoolItem &b) { return a.prio > b.prio; });
    if (pool.isEmpty()) {
        emit aiFailed(QStringLiteral("该板块暂无足够正文内容用于出题，请先补充空壳卡片"));
        return;
    }

    QStringList contextBlocks;
    const int lim = std::min<int>(pool.size(), 10);
    for (int i = 0; i < lim; ++i) {
        contextBlocks << QStringLiteral("【碎片 id=%1%2】《%3》\n%4")
                             .arg(pool[i].pid, pool[i].prio >= 3 ? QStringLiteral(" 含疑问??") : QString(),
                                  pool[i].title, pool[i].body);
    }

    const int qCount = std::clamp(count, 2, 8);
    const QString fmt = formatPref.trimmed().toLower();
    const QString fmtDesc = (fmt == QLatin1String("objective"))
        ? QStringLiteral("题型分布：全部为客观题，由 true_false（判断题）与 mcq（四选一单选题）均匀组成。")
        : (fmt == QLatin1String("deep"))
              ? QStringLiteral("题型分布：全部为深度主动提取题，由 fill_blank（填空/公式补全题）与 short_answer（简答/对比/推导题）组成。")
              : QStringLiteral("题型分布：均衡混合 true_false（判断）、mcq（四选一单选）、fill_blank（填空）、short_answer（简答/辨析）。");

    const auto scopeLang = detectScopeLanguage(m_session, firstPid, firstDocId);
    const QString quizLangRule = (scopeLang.code == QLatin1String("en"))
        ? QStringLiteral("【Language Policy】The notes are predominantly in English. Write question stems, options, blanks, and referenceAnswer in academic English; explanations/hints may be concise bilingual.")
        : (scopeLang.code == QLatin1String("bilingual"))
              ? QStringLiteral("【语言自适应：双语库】核心术语保留英文原词，题干/选项/解析可自然中英对照。")
              : QStringLiteral("【语言自适应：中文库】使用精炼中文出题，保留标准英文专业术语/缩写。");

    const QString label = clusterLabel.trimmed().isEmpty() ? QStringLiteral("语义板块") : clusterLabel.trimmed();
    const QString sysPrompt = buildPersonalizationPrefix({}, {}) + quizLangRule + QStringLiteral("\n\n") + QStringLiteral(
        "你是认知科学复习出题教练。任务：围绕主题板块《%1》中的这一簇关联笔记生成 %2 道突击测验题。\n"
        "优先考查容易混淆的概念边界、因果链条、公式关键步与含 ?? 疑问的薄弱点。\n"
        "%3\n"
        "严格要求：仅输出完整合法 JSON 对象：\n"
        "{\n"
        "  \"title\": \"《%1》板块突击测验\",\n"
        "  \"questions\": [\n"
        "    {\n"
        "      \"id\": \"q1\",\n"
        "      \"type\": \"true_false | mcq | fill_blank | short_answer\",\n"
        "      \"prompt\": \"Clear question stem (supports $...$ math; ____ for blanks)\",\n"
        "      \"options\": [\"Option 1\", \"Option 2\", \"Option 3\", \"Option 4\"],\n"
        "      \"correctIndex\": 0,\n"
        "      \"correctBool\": true,\n"
        "      \"blanks\": [\"exact answer\"],\n"
        "      \"keyPoints\": [\"key point 1\"],\n"
        "      \"explanation\": \"Concise explanation\",\n"
        "      \"referenceAnswer\": \"Full reference answer\",\n"
        "      \"hint\": \"Optional short hint\",\n"
        "      \"sourcePartId\": \"matching fragment id\",\n"
        "      \"sourceTitle\": \"fragment title\",\n"
        "      \"sourceSheet\": \"\",\n"
        "      \"relatedTitles\": []\n"
        "    }\n"
        "  ]\n"
        "}\n"
        "mcq 的 options 必须为 4 个不带 A./B. 前缀的非空字符串。")
        .arg(label).arg(qCount).arg(fmtDesc);

    const QJsonArray msgs{
        QJsonObject{{"role", "system"}, {"content", sysPrompt}},
        QJsonObject{{"role", "user"}, {"content", contextBlocks.join(QStringLiteral("\n\n"))}}
    };
    const int curTier = m_injectionTier;
    sendChatCompletion(msgs, 0.35, 3000, true, QStringLiteral("quiz:cluster:%1").arg(fmt),
        [this, label, fmt, curTier](bool ok, const QString &content, const QString &, const QString &err, int) {
            if (!ok) { emit aiFailed(err); return; }
            const auto obj = QJsonDocument::fromJson(ai::stripJsonFences(content).toUtf8()).object();
            const QJsonArray rawQs = obj.value("questions").toArray();
            QVariantList normQs;
            for (int i = 0; i < rawQs.size(); ++i) {
                const QJsonObject qo = rawQs[i].toObject();
                QString qType = qo.value("type").toString().trimmed().toLower();
                if (qType == QLatin1String("tf") || qType == QLatin1String("boolean") || qType == QLatin1String("judge"))
                    qType = QStringLiteral("true_false");
                else if (qType == QLatin1String("choice") || qType == QLatin1String("multiple_choice") || qType == QLatin1String("single_choice"))
                    qType = QStringLiteral("mcq");
                else if (qType == QLatin1String("fill") || qType == QLatin1String("blank") || qType == QLatin1String("cloze"))
                    qType = QStringLiteral("fill_blank");
                else if (qType != QLatin1String("true_false") && qType != QLatin1String("mcq") && qType != QLatin1String("fill_blank"))
                    qType = QStringLiteral("short_answer");

                const auto normOpt = ai::normalizeQuizOptions(qo, qo.value("prompt").toString());
                const QString prompt = normOpt.prompt;
                if (prompt.isEmpty()) continue;
                const QStringList options = normOpt.options;
                int correctIndex = qo.value("correctIndex").toInt(0);
                if (qType == QLatin1String("mcq")) {
                    if (options.size() < 2) qType = QStringLiteral("short_answer");
                    else correctIndex = std::clamp(correctIndex, 0, static_cast<int>(options.size()) - 1);
                }
                bool correctBool = true;
                if (qo.value("correctBool").isBool()) correctBool = qo.value("correctBool").toBool(true);
                else {
                    const QString bs = qo.value("correctBool").toString().trimmed().toLower();
                    correctBool = !(bs == QLatin1String("false") || bs == QLatin1String("0") || bs == QStringLiteral("错") || bs == QStringLiteral("错误"));
                }
                QStringList blanks, keyPoints, relatedTitles;
                for (const auto &bv : qo.value("blanks").toArray()) {
                    const QString bs = bv.toString().trimmed();
                    if (!bs.isEmpty()) blanks.append(bs);
                }
                QString refAns = qo.value("referenceAnswer").toString().trimmed();
                if (qType == QLatin1String("true_false") && refAns.isEmpty())
                    refAns = correctBool ? QStringLiteral("正确") : QStringLiteral("错误");
                else if (qType == QLatin1String("mcq") && refAns.isEmpty() && correctIndex < options.size())
                    refAns = options[correctIndex];
                else if (qType == QLatin1String("fill_blank")) {
                    if (blanks.isEmpty() && !refAns.isEmpty()) blanks.append(refAns);
                    if (refAns.isEmpty() && !blanks.isEmpty()) refAns = blanks.join(QStringLiteral(" / "));
                }
                for (const auto &kv : qo.value("keyPoints").toArray()) {
                    const QString ks = kv.toString().trimmed();
                    if (!ks.isEmpty()) keyPoints.append(ks);
                }
                for (const auto &rv : qo.value("relatedTitles").toArray()) {
                    const QString rs = rv.toString().trimmed();
                    if (!rs.isEmpty()) relatedTitles.append(rs);
                }
                auto toVarList = [](const QStringList &sl) {
                    QVariantList vl;
                    vl.reserve(sl.size());
                    for (const auto &s : sl) vl.append(s);
                    return vl;
                };
                normQs.append(QVariantMap{
                    {"id", qo.value("id").toString().isEmpty() ? QStringLiteral("q%1").arg(i + 1) : qo.value("id").toString()},
                    {"type", qType},
                    {"prompt", prompt},
                    {"options", toVarList(options)},
                    {"correctIndex", correctIndex},
                    {"correctBool", correctBool},
                    {"blanks", toVarList(blanks)},
                    {"keyPoints", toVarList(keyPoints)},
                    {"explanation", qo.value("explanation").toString().trimmed()},
                    {"referenceAnswer", refAns},
                    {"hint", qo.value("hint").toString().trimmed()},
                    {"sourcePartId", qo.value("sourcePartId").toString().trimmed()},
                    {"sourceTitle", qo.value("sourceTitle").toString().trimmed()},
                    {"sourceSheet", qo.value("sourceSheet").toString().trimmed()},
                    {"relatedTitles", toVarList(relatedTitles)}
                });
            }
            if (normQs.isEmpty()) {
                emit aiFailed(QStringLiteral("未能生成有效题目，请重试"));
                return;
            }
            const QString quizTitle = obj.value("title").toString().trimmed();
            emit quizReady({
                {"title", quizTitle.isEmpty() ? QStringLiteral("《%1》板块突击测验").arg(label) : quizTitle},
                {"mode", QStringLiteral("cluster")},
                {"format", fmt},
                {"tier", curTier},
                {"questions", normQs}
            });
        }, m_model);
}

void AiService::runDocumentAudit(QString docId) {
    if (!isFeatureEnabled(QStringLiteral("knowledge_organize"))) {
        emit aiFailed(QStringLiteral("知识梳理与文档体检未启用（需 Metis Lv.2+ 或在 AI 权限窗口手动开启）"));
        return;
    }
    if (!configured()) {
        emit aiFailed(QStringLiteral("请先在偏好设置 → AI 与接口中填写 DeepSeek API Key"));
        return;
    }
    const auto &lib = m_session.library();
    const QString targetDoc = docId.isEmpty() ? m_session.view().value("id").toString() : docId;
    if (targetDoc.isEmpty() || !lib.hasDoc(targetDoc)) return;
    const auto *ds = lib.docSlice(targetDoc);
    if (!ds) return;

    QStringList inventory;
    int emptySlotCount = 0;
    int doubtCount = 0;
    for (const auto &pid : ds->doc.order) {
        const auto p = ds->parts.value(pid);
        if (p.reference) continue;
        const auto secs = ai::parseSheetSections(p.body);
        QStringList emptySlots, filledSlots;
        for (const auto &sv : secs) {
            const auto m = sv.toMap();
            if (m.value("hasContent").toBool()) filledSlots << m.value("title").toString();
            else { emptySlots << m.value("title").toString(); ++emptySlotCount; }
        }
        const auto doubts = extractDoubtsList(p.body);
        doubtCount += doubts.size();
        inventory << QStringLiteral("- id=%1 | 《%2》 | 已填:[%3] | 空白:[%4] | 疑问??:%5")
                         .arg(pid, p.title, filledSlots.join(','), emptySlots.join(','), doubts.join(QStringLiteral("；")));
        if (inventory.size() >= 35) break;
    }
    if (inventory.isEmpty()) {
        emit aiFailed(QStringLiteral("当前文档没有可体检的碎片"));
        return;
    }

    const QString sysPrompt = buildPersonalizationPrefix({}, {}) + QStringLiteral(
        "你是高阶学习知识库审计代理 Nyx。请扫描用户当前文档的骨架完整性，找出最值得立刻补强的缺口。\n"
        "严格要求：仅输出 JSON 对象：\n"
        "{\"summary\":\"2-3句整体评估\","
        "\"weaknesses\":[\"薄弱点1\",\"薄弱点2\"],"
        "\"sheetProposals\":[{\"partId\":\"已有碎片id\",\"sheetTitle\":\"空白槽位名\",\"bullets\":\"- 要点1\\n- 要点2\",\"rationale\":\"原因\"}],"
        "\"newCards\":[{\"front\":\"原子闪卡问题\",\"hint\":\"\",\"back\":\"精准答案\",\"sourcePartId\":\"对应id\",\"sourceTitle\":\"标题\"}]}\n"
        "sheetProposals 最多 3 条，newCards 最多 3 条。不要编造不存在的 partId。");

    const QString userPrompt = QStringLiteral("文档《%1》（空白槽位共 %2 个，未解疑问 ?? 共 %3 处）：\n%4")
        .arg(ds->doc.title).arg(emptySlotCount).arg(doubtCount).arg(inventory.join(QLatin1Char('\n')));

    const QJsonArray msgs{
        QJsonObject{{"role", "system"}, {"content", sysPrompt}},
        QJsonObject{{"role", "user"}, {"content", userPrompt}}
    };
    const QString useModel = (m_injectionTier >= 4 && canUseDeepSeekReasoner()) ? QStringLiteral("deepseek-reasoner") : m_model;
    const QString docTitle = ds->doc.title;
    sendChatCompletion(msgs, 0.2, 2000, true, QStringLiteral("audit:%1").arg(targetDoc),
        [this, targetDoc, docTitle](bool ok, const QString &content, const QString &, const QString &err, int) {
            if (!ok) { emit aiFailed(err); return; }
            const auto obj = QJsonDocument::fromJson(ai::stripJsonFences(content).toUtf8()).object();
            QStringList stagedIds;
            const auto &libNow = m_session.library();

            // Stage up to 3 fill_sheet proposals safely in Layer 3.
            const auto spArr = obj.value("sheetProposals").toArray();
            for (int i = 0; i < std::min<int>(spArr.size(), 3); ++i) {
                const auto so = spArr[i].toObject();
                const QString pid = findPartIdByIdOrTitle(m_session, so.value("partId").toString());
                const QString sh = so.value("sheetTitle").toString().trimmed();
                const QString bullets = so.value("bullets").toString().trimmed();
                if (pid.isEmpty() || sh.isEmpty() || bullets.isEmpty() || !libNow.hasPart(pid)) continue;
                const auto part = libNow.part(pid);
                const QString merged = ai::mergeSheetContent(part.body, sh, bullets);
                const QString hash = CacheIndex::fragmentContentHash(part.title, part.body, part.tags());
                const QString patch = QString::fromUtf8(QJsonDocument(QJsonObject{
                    {"sheetTitle", sh}, {"addedBullets", bullets}, {"partTitle", part.title},
                    {"partId", pid}, {"operator", "Nyx"}
                }).toJson(QJsonDocument::Compact));
                const QString id = m_session.aiCreateProposal({
                    {"segmentId", part.segment},
                    {"docId", targetDoc},
                    {"proposalType", "fill_sheet"},
                    {"baseContentHash", hash},
                    {"proposedTitle", part.title},
                    {"proposedBody", merged},
                    {"proposedPatch", patch},
                    {"rationale", so.value("rationale").toString(QStringLiteral("Nyx 体检补强"))}
                });
                if (!id.isEmpty()) stagedIds.append(id);
            }

            // Stage up to 3 atomic flashcards as 1 batch proposal.
            const auto ncArr = obj.value("newCards").toArray();
            QJsonArray cards;
            QStringList prev;
            for (int i = 0; i < std::min<int>(ncArr.size(), 3); ++i) {
                const auto co = ncArr[i].toObject();
                const QString f = co.value("front").toString().trimmed();
                const QString b = co.value("back").toString().trimmed();
                if (f.isEmpty() || b.isEmpty()) continue;
                cards.append(QJsonObject{
                    {"front", f}, {"hint", co.value("hint").toString()}, {"back", b},
                    {"sourcePartId", co.value("sourcePartId").toString()},
                    {"sourceDocId", targetDoc},
                    {"sourceTitle", co.value("sourceTitle").toString(docTitle)}
                });
                prev << QStringLiteral("- **Q**：%1\n  - **A**：%2").arg(f, b);
            }
            if (!cards.isEmpty()) {
                const QString patch = QString::fromUtf8(QJsonDocument(QJsonObject{
                    {"deckTitle", docTitle + QStringLiteral(" · Nyx 巩固")},
                    {"cards", cards}, {"count", cards.size()}, {"operator", "Nyx"}
                }).toJson(QJsonDocument::Compact));
                const QString id = m_session.aiCreateProposal({
                    {"segmentId", QStringLiteral("audit:cards:") + targetDoc},
                    {"docId", targetDoc},
                    {"proposalType", "add_flashcards"},
                    {"baseContentHash", "new"},
                    {"proposedTitle", QStringLiteral("%1 · Nyx 巩固闪卡 (%2)").arg(docTitle).arg(cards.size())},
                    {"proposedBody", prev.join(QLatin1Char('\n'))},
                    {"proposedPatch", patch},
                    {"rationale", QStringLiteral("Nyx 文档体检发现的薄弱点闪卡")}
                });
                if (!id.isEmpty()) stagedIds.append(id);
            }

            emit documentAuditReady({
                {"docId", targetDoc},
                {"summary", obj.value("summary").toString()},
                {"weaknesses", obj.value("weaknesses").toArray().toVariantList()},
                {"proposalIds", stagedIds}
            });
        }, useModel);
}

// ============================================================================
// #5 Athena+ Knowledge Canvas Assist, Formula Derivation Assist & Template Grill
// ============================================================================

void AiService::recommendStagedNeighbors(QString docId,
                                         QVariantMap focusCard,
                                         QVariantList stagedCards,
                                         QVariantList edgeHints) {
    if (!isFeatureEnabled(QStringLiteral("knowledge_assist")) || !configured()) return;
    const QString focusId = focusCard.value("id").toString().trimmed();
    if (focusId.isEmpty() || stagedCards.isEmpty()) return;

    QStringList validIds;
    QJsonArray candArr;
    QStringList hashParts;
    hashParts << docId << focusId << focusCard.value("title").toString();
    const int lim = std::min<int>(stagedCards.size(), 50);
    for (int i = 0; i < lim; ++i) {
        const auto m = stagedCards[i].toMap();
        const QString id = m.value("id").toString().trimmed();
        if (id.isEmpty() || id == focusId) continue;
        validIds.append(id);
        hashParts.append(id);
        candArr.append(QJsonObject{
            {"id", id},
            {"title", m.value("title").toString()},
            {"linked", m.value("linked").toBool()},
            {"snippet", m.value("snippet").toString().left(110)}
        });
    }
    if (validIds.isEmpty()) return;
    hashParts.sort();
    const QString cacheKey = sha256Hex(hashParts.join(QLatin1Char('|')));
    const QString segKey = QStringLiteral("ktop2:%1:%2").arg(docId, focusId);
    const QString pVer = QStringLiteral("ktop2_v1");

    if (auto *aiStore = m_session.aiStorePtr(); aiStore && aiStore->isOpen()) {
        if (auto hit = aiStore->findArtifact(segKey, QStringLiteral("knowledge_top2"), cacheKey, m_model, pVer)) {
            const QVariantList recs = ai::validateKnowledgeTop2(hit->resultJson, validIds);
            emit stagedNeighborsReady(docId, focusId, recs, true);
            return;
        }
    }

    const QString sysPrompt = QStringLiteral(
        "你是知识梳理画布助手。用户刚在画布上选中/放下了一张焦点卡片。\n"
        "请从左侧待选框候选中选出最适合紧挨放在它周围的 2 张卡片（不限关系类型：从属细分、父概念、对比、前置基础、典型实例、双链关联均可；若存在双链关联优先考虑）。\n"
        "严格要求：仅输出 JSON 对象：{\"recommendations\":[{\"id\":\"候选id\",\"reason\":\"4-10字关系标签\"},{\"id\":\"候选id2\",\"reason\":\"4-10字关系标签\"}]}。最多 2 条，只能使用输入中的真实 id。");
    const QString userPrompt = QStringLiteral("焦点卡片：《%1》\n摘要：%2\n\n待选框候选：\n%3\n\n已知边：\n%4")
        .arg(focusCard.value("title").toString(),
             focusCard.value("snippet").toString().left(240),
             QString::fromUtf8(QJsonDocument(candArr).toJson(QJsonDocument::Compact)),
             QString::fromUtf8(QJsonDocument(QJsonArray::fromVariantList(edgeHints)).toJson(QJsonDocument::Compact)));

    const QJsonArray msgs{
        QJsonObject{{"role", "system"}, {"content", sysPrompt}},
        QJsonObject{{"role", "user"}, {"content", userPrompt}}
    };
    sendChatCompletion(msgs, 0.1, 320, true, QStringLiteral("ktop2:%1").arg(focusId),
        [this, docId, focusId, segKey, cacheKey, validIds, pVer](bool ok, const QString &content, const QString &usageJson, const QString &, int) {
            if (!ok) return;
            const QVariantList recs = ai::validateKnowledgeTop2(content, validIds);
            if (recs.isEmpty()) return;
            if (auto *aiStore = m_session.aiStorePtr(); aiStore && aiStore->isOpen()) {
                try {
                    AiArtifact art;
                    art.segmentId = segKey;
                    art.taskType = QStringLiteral("knowledge_top2");
                    art.contentHash = cacheKey;
                    art.modelId = m_model;
                    art.promptVersion = pVer;
                    art.resultJson = ai::stripJsonFences(content);
                    art.tokenUsageJson = usageJson;
                    aiStore->putArtifact(art);
                } catch (...) {}
            }
            emit stagedNeighborsReady(docId, focusId, recs, false);
        });
}

void AiService::suggestKnowledgePlacement(QString docId,
                                          QVariantMap draggedCard,
                                          QVariantList placedCards,
                                          QVariantList edgeHints) {
    if (!isFeatureEnabled(QStringLiteral("knowledge_assist")) || !configured()) return;
    const QString draggedId = draggedCard.value("id").toString().trimmed();
    if (draggedId.isEmpty() || placedCards.isEmpty()) return;

    QStringList validAnchors;
    QJsonArray placedArr;
    QStringList hashParts;
    hashParts << docId << draggedId << draggedCard.value("title").toString();
    const int lim = std::min<int>(placedCards.size(), 45);
    for (int i = 0; i < lim; ++i) {
        const auto m = placedCards[i].toMap();
        const QString id = m.value("id").toString().trimmed();
        if (id.isEmpty() || id == draggedId) continue;
        validAnchors.append(id);
        hashParts.append(id);
        placedArr.append(QJsonObject{
            {"id", id},
            {"title", m.value("title").toString()},
            {"snippet", m.value("snippet").toString().left(100)}
        });
    }
    if (validAnchors.isEmpty()) return;
    hashParts.sort();
    const QString cacheKey = sha256Hex(hashParts.join(QLatin1Char('|')));
    const QString segKey = QStringLiteral("kplace:%1:%2").arg(docId, draggedId);
    const QString pVer = QStringLiteral("kplace_v1");

    if (auto *aiStore = m_session.aiStorePtr(); aiStore && aiStore->isOpen()) {
        if (auto hit = aiStore->findArtifact(segKey, QStringLiteral("knowledge_place"), cacheKey, m_model, pVer)) {
            const QVariantMap res = ai::validateKnowledgePlacement(hit->resultJson, validAnchors);
            if (!res.isEmpty()) {
                emit knowledgePlacementReady(docId, draggedId,
                                             res.value("anchorId").toString(),
                                             res.value("side").toString(),
                                             res.value("reason").toString(),
                                             true);
                return;
            }
        }
    }

    const QString sysPrompt = QStringLiteral(
        "你是知识梳理画布落位顾问。用户正从待选框拖出一张卡片，准备放到画布上。\n"
        "请判断它最适合紧邻画布上哪一张已有卡片（双链优先，同级再看从属/对比/前置），并建议放置方位。\n"
        "方位规则：子概念/具体分类放 right 或 below，父概念/前置基础放 left 或 above，对比概念放 right。\n"
        "严格要求：仅输出 JSON 对象：{\"anchorId\":\"已有卡片id\",\"side\":\"right|below|left|above\",\"reason\":\"10字内简短理由\"}。");
    const QString userPrompt = QStringLiteral("拖出的卡片：《%1》\n摘要：%2\n\n画布已有卡片：\n%3\n\n双链提示：\n%4")
        .arg(draggedCard.value("title").toString(),
             draggedCard.value("snippet").toString().left(200),
             QString::fromUtf8(QJsonDocument(placedArr).toJson(QJsonDocument::Compact)),
             QString::fromUtf8(QJsonDocument(QJsonArray::fromVariantList(edgeHints)).toJson(QJsonDocument::Compact)));

    const QJsonArray msgs{
        QJsonObject{{"role", "system"}, {"content", sysPrompt}},
        QJsonObject{{"role", "user"}, {"content", userPrompt}}
    };
    sendChatCompletion(msgs, 0.1, 220, true, QStringLiteral("kplace:%1").arg(draggedId),
        [this, docId, draggedId, segKey, cacheKey, validAnchors, pVer](bool ok, const QString &content, const QString &usageJson, const QString &, int) {
            if (!ok) return;
            const QVariantMap res = ai::validateKnowledgePlacement(content, validAnchors);
            if (res.isEmpty()) return;
            if (auto *aiStore = m_session.aiStorePtr(); aiStore && aiStore->isOpen()) {
                try {
                    AiArtifact art;
                    art.segmentId = segKey;
                    art.taskType = QStringLiteral("knowledge_place");
                    art.contentHash = cacheKey;
                    art.modelId = m_model;
                    art.promptVersion = pVer;
                    art.resultJson = ai::stripJsonFences(content);
                    art.tokenUsageJson = usageJson;
                    aiStore->putArtifact(art);
                } catch (...) {}
            }
            emit knowledgePlacementReady(docId, draggedId,
                                         res.value("anchorId").toString(),
                                         res.value("side").toString(),
                                         res.value("reason").toString(),
                                         false);
        });
}

void AiService::assistFormulaDerivation(QString mode,
                                        QStringList stepsLatex,
                                        QStringList stepsNotes,
                                        int activeIndex,
                                        QString derivationMode,
                                        QString contextTitle,
                                        QString contextBody) {
    if (!isFeatureEnabled(QStringLiteral("formula_assist"))) {
        emit aiFailed(QStringLiteral("公式推导辅助未启用（需 Athena Lv.3+ 或在 AI 授权窗口开启）"));
        return;
    }
    if (!configured()) {
        emit aiFailed(QStringLiteral("请先在偏好设置 → AI 与接口中填写 DeepSeek API Key"));
        return;
    }
    if (stepsLatex.isEmpty()) return;
    const QString m = mode.trimmed().toLower() == QLatin1String("check") ? QStringLiteral("check") : QStringLiteral("next");
    QStringList stepLines;
    for (int i = 0; i < stepsLatex.size(); ++i) {
        const QString note = i < stepsNotes.size() ? stepsNotes[i].trimmed() : QString();
        stepLines << QStringLiteral("Step %1%2: %3%4")
                         .arg(i + 1)
                         .arg(i == activeIndex ? QStringLiteral(" (current)") : QString())
                         .arg(stepsLatex[i],
                              note.isEmpty() ? QString() : (QStringLiteral("  // ") + note));
    }
    const auto lang = ai::detectNoteLanguage(contextTitle, contextBody);
    const QString sysPrompt = lang.directive + QStringLiteral("\n\n") + (m == QLatin1String("check")
        ? QStringLiteral(
            "你是严谨的数学/工程公式推导审查助手。请逐行检查推导链条是否等价、是否有漏掉负号/系数/边界条件或不当跳步。\n"
            "推导模式：%1（one-sided=单边续推，two-sided=双边等式）。\n"
            "仅输出 JSON 对象：{\"mode\":\"check\",\"isEquivalent\":true,\"explanation\":\"总结判定（不超过40字）\",\"issues\":[\"具体问题1\"],\"nextLatex\":\"若需修正给出建议修正的 LaTeX，否则空串\",\"note\":\"简短修正理由\"}。")
        : QStringLiteral(
            "你是数学/工程自由推导教练。请结合当前推导步骤与笔记上下文，给出最合理的下一步 LaTeX 变换。\n"
            "推导模式：%1（one-sided=单边续推，two-sided=双边等式）。\n"
            "仅输出 JSON 对象：{\"mode\":\"next\",\"nextLatex\":\"纯净可编译 LaTeX（不要包 $ 或 $$）\",\"note\":\"这一步用到的定理或操作（12字内）\",\"explanation\":\"一句话说明（30字内）\",\"alternatives\":[{\"latex\":\"可选替代步\",\"note\":\"简短说明\"}]}。"))
        .arg(derivationMode);

    QString userPrompt = QStringLiteral("【当前推导步骤】\n%1").arg(stepLines.join(QLatin1Char('\n')));
    if (!contextTitle.isEmpty() || !contextBody.isEmpty()) {
        userPrompt += QStringLiteral("\n\n【所在碎片】《%1》\n%2").arg(contextTitle, contextBody.left(800));
    }

    const QJsonArray msgs{
        QJsonObject{{"role", "system"}, {"content", sysPrompt}},
        QJsonObject{{"role", "user"}, {"content", userPrompt}}
    };
    const QString useModel = (m_injectionTier >= 4 && canUseDeepSeekReasoner()) ? QStringLiteral("deepseek-reasoner") : m_model;
    sendChatCompletion(msgs, 0.15, 900, true, QStringLiteral("formula:%1").arg(m),
        [this, m](bool ok, const QString &content, const QString &, const QString &err, int) {
            if (!ok) { emit aiFailed(err); return; }
            const auto obj = QJsonDocument::fromJson(ai::stripJsonFences(content).toUtf8()).object();
            QString nextLatex = obj.value("nextLatex").toString().trimmed();
            // Strip accidental $ or $$ wrappers
            while (nextLatex.startsWith(QLatin1Char('$'))) nextLatex.remove(0, 1);
            while (nextLatex.endsWith(QLatin1Char('$'))) nextLatex.chop(1);
            nextLatex = nextLatex.trimmed();
            QVariantList issues;
            for (const auto &v : obj.value("issues").toArray()) {
                const QString s = v.toString().trimmed();
                if (!s.isEmpty()) issues.append(s);
            }
            emit formulaAssistReady({
                {"mode", m},
                {"nextLatex", nextLatex},
                {"note", obj.value("note").toString().trimmed()},
                {"explanation", obj.value("explanation").toString().trimmed()},
                {"isEquivalent", obj.value("isEquivalent").toBool(true)},
                {"issues", issues}
            });
        }, useModel);
}

void AiService::grillSheetTemplate(QVariantList history,
                                   QString currentTemplatesJson,
                                   QString vaultSample,
                                   QString targetTemplateJson,
                                   bool forceDoneFlag) {
    if (!isFeatureEnabled(QStringLiteral("template_wizard"))) {
        emit aiFailed(QStringLiteral("Sheet 模板对话共建未启用（需 Metis Lv.2+ 或在 AI 授权窗口开启）"));
        return;
    }
    if (!configured()) {
        emit aiFailed(QStringLiteral("请先在偏好设置 → AI 与接口中填写 DeepSeek API Key"));
        return;
    }
    const int userTurns = history.size();
    const bool forceDone = forceDoneFlag || userTurns >= 6;

    QJsonObject targetObj;
    const auto targetDoc = QJsonDocument::fromJson(targetTemplateJson.toUtf8());
    if (targetDoc.isObject()) targetObj = targetDoc.object();
    const bool isRefine = targetObj.contains(QStringLiteral("name")) || targetObj.contains(QStringLiteral("sheets"));

    QString sysPrompt;
    QString userPrompt;
    QStringList transcript;
    for (const auto &hv : history) {
        const auto m = hv.toMap();
        transcript << QStringLiteral("Q: %1\nA: %2").arg(m.value("q").toString(), m.value("a").toString());
    }

    if (isRefine) {
        const QString targetName = targetObj.value(QStringLiteral("name")).toString().trimmed();
        QStringList targetSheets;
        QHash<QString, QString> lowerToOrig;
        for (const auto &sv : targetObj.value(QStringLiteral("sheets")).toArray()) {
            const QString s = sv.toString().trimmed();
            if (!s.isEmpty() && !lowerToOrig.contains(s.toLower())) {
                targetSheets << s;
                lowerToOrig.insert(s.toLower(), s);
            }
        }
        struct SlotStat { int present = 0; int filled = 0; int empty = 0; qint64 chars = 0; };
        QHash<QString, SlotStat> slotStats;
        QHash<QString, int> extraSheetFreq;
        QHash<QString, QString> extraSheetOrig;
        int matchedCount = 0;
        QStringList sampleLines;

        const auto &lib = m_session.library();
        for (auto it = lib.owners.cbegin(); it != lib.owners.cend(); ++it) {
            const QString pid = it.value();
            if (!lib.hasPart(pid)) continue;
            const auto p = lib.part(pid);
            const auto secs = ai::parseSheetSections(p.body);
            if (secs.isEmpty()) continue;

            int overlap = 0;
            QList<QVariantMap> parsed;
            parsed.reserve(secs.size());
            for (const auto &sv : secs) {
                const auto m = sv.toMap();
                parsed.append(m);
                if (lowerToOrig.contains(m.value("title").toString().trimmed().toLower())) ++overlap;
            }
            if (overlap == 0) continue;
            ++matchedCount;

            QStringList fragSummary;
            for (const auto &m : parsed) {
                const QString rawT = m.value("title").toString().trimmed();
                const QString low = rawT.toLower();
                const bool has = m.value("hasContent").toBool();
                const QString body = m.value("body").toString().trimmed();
                if (lowerToOrig.contains(low)) {
                    auto &st = slotStats[low];
                    ++st.present;
                    if (has) {
                        ++st.filled;
                        st.chars += body.size();
                        if (sampleLines.size() < 4 && fragSummary.size() < 3) {
                            fragSummary << QStringLiteral("%1=%2").arg(lowerToOrig.value(low), ai::cleanSnippet(body, 40));
                        }
                    } else {
                        ++st.empty;
                    }
                } else if (!rawT.isEmpty()) {
                    extraSheetFreq[low] += 1;
                    if (!extraSheetOrig.contains(low)) extraSheetOrig.insert(low, rawT);
                }
            }
            if (sampleLines.size() < 4 && !fragSummary.isEmpty()) {
                sampleLines << QStringLiteral("- [[%1]]: %2").arg(p.title, fragSummary.join(QStringLiteral(" | ")));
            }
        }

        QStringList telemetryLines;
        telemetryLines << QStringLiteral("匹配到的真实碎片数：%1").arg(matchedCount);
        for (const auto &s : targetSheets) {
            const auto st = slotStats.value(s.toLower());
            const int avgChars = st.filled > 0 ? static_cast<int>(st.chars / st.filled) : 0;
            telemetryLines << QStringLiteral("  - 槽位「%1」：出现 %2 次，已填 %3 次，留空 %4 次，平均 %5 字")
                                  .arg(s).arg(st.present).arg(st.filled).arg(st.empty).arg(avgChars);
        }
        QList<QPair<int, QString>> extras;
        for (auto it = extraSheetFreq.cbegin(); it != extraSheetFreq.cend(); ++it) {
            extras.append({it.value(), extraSheetOrig.value(it.key())});
        }
        std::sort(extras.begin(), extras.end(), [](const auto &a, const auto &b) {
            return a.first != b.first ? a.first > b.first : a.second < b.second;
        });
        if (!extras.isEmpty()) {
            QStringList exStr;
            for (int i = 0; i < std::min<int>(6, extras.size()); ++i) {
                exStr << QStringLiteral("%1(%2次)").arg(extras[i].second).arg(extras[i].first);
            }
            telemetryLines << QStringLiteral("用户在这些碎片里额外手加的高频槽位：%1").arg(exStr.join(QStringLiteral("、")));
        }
        if (!sampleLines.isEmpty()) {
            telemetryLines << QStringLiteral("真实碎片样本：\n%1").arg(sampleLines.join(QLatin1Char('\n')));
        }

        sysPrompt = QStringLiteral(
            "你是笔记架构师，正在参照「Grill-Me」逐轮追问法**严格拷问并升级用户已创建的 Sheet 模板**。\n"
            "重点拷问维度（务必优先基于提供的真实使用统计数据指出具体痛点）：\n"
            "1. 长期留空/填充率低的冗余槽位该合并、改名还是删除？\n"
            "2. 用户在碎片里反复手加的高频额外槽位是否应该正式收编进模板？\n"
            "3. 现有槽位之间边界是否模糊/重叠、顺序是否符合记忆或解题路径？\n"
            "4. persona 与各槽位 slotPrompts 是否过于笼统或缺失，需要哪些更具体的约束与语言规范？\n"
            "方法论：\n"
            "- 每次只问 **1 个** 最直击痛点、能决定模板改版方向的高价值问题，附 3–4 个简短可点击选项（第 1 项标「（推荐）」）；\n"
            "- 通常 3–4 轮信息充分后（或用户请求立即生成 / 提出微调要求后），输出 done: true 的升级草案，并附简洁的 changes 改动清单；\n"
            "- 严格只输出 JSON：\n"
            "继续追问：{\"done\":false,\"round\":1,\"totalHint\":4,\"question\":\"你的问题\",\"why\":\"14字内说明为何拷问这点\",\"options\":[\"选项A（推荐）\",\"选项B\",\"选项C\"]}\n"
            "完成出稿：{\"done\":true,\"summary\":\"一句话说明核心升级思路\",\"changes\":[\"删除长期留空的 X 槽位\",\"新增高频手加的 Y 槽位\",\"收紧 Z 的 slotPrompt\"],\"migrations\":[{\"op\":\"merge\",\"source\":\"旧槽位名\",\"target\":\"目标槽位名\",\"reason\":\"简短说明\"}],\"template\":{\"name\":\"模板名\",\"sheets\":[\"槽位1\",\"槽位2\",...],\"persona\":\"精炼 AI 指令\",\"slotPrompts\":{\"槽位1\":\"对该槽位的填写要求\"}}}。");

        userPrompt = QStringLiteral(
            "【待拷问升级的目标模板】「%1」\n%2\n\n"
            "【真实笔记库使用统计】\n%3\n\n"
            "【库内其他模板（供避免重叠/对齐风格）】\n%4\n\n"
            "【已完成拷问（共 %5 轮）】\n%6%7")
            .arg(targetName,
                 QString::fromUtf8(QJsonDocument(targetObj).toJson(QJsonDocument::Compact)),
                 telemetryLines.join(QLatin1Char('\n')),
                 currentTemplatesJson.left(500),
                 QString::number(userTurns),
                 transcript.isEmpty() ? QStringLiteral("（尚无，请结合真实使用统计提出第 1 个直击痛点的拷问问题）") : transcript.join(QStringLiteral("\n\n")),
                 forceDone ? QStringLiteral("\n\n【指令】用户已提供足够信息或请求立即生成，本轮必须直接输出 done: true 的升级草案及 changes 清单！") : QString());
    } else {
        sysPrompt = QStringLiteral(
            "你是笔记架构师，正在参照「Grill-Me」逐轮追问法帮用户量身定制一套 Sheet 笔记模板。\n"
            "方法论：\n"
            "1. 每次只问 **1 个** 最能消除设计分歧的高价值问题，并给出 3–4 个简短可点击选项（第 1 项标注「（推荐）」）；\n"
            "2. 依次收敛：学科与资料类型 → 学习/考试/工程中最容易漏掉或混淆的维度 → 复习偏好 → 语言与精炼度；\n"
            "3. 通常 3–4 轮信息充分后（或用户选择直接生成 / 已达 6 轮），立即输出 done: true 的完整模板草案；\n"
            "4. 严格只输出 JSON：\n"
            "继续追问：{\"done\":false,\"round\":1,\"totalHint\":4,\"question\":\"你的问题\",\"why\":\"12字内说明为何问这个\",\"options\":[\"选项A（推荐）\",\"选项B\",\"选项C\"]}\n"
            "完成出稿：{\"done\":true,\"summary\":\"一句话说明结构设计思路\",\"changes\":[\"结构亮点1\",\"结构亮点2\"],\"template\":{\"name\":\"简洁模板名\",\"sheets\":[\"槽位1\",\"槽位2\",...],\"persona\":\"简短 AI 风格指令\",\"slotPrompts\":{\"槽位1\":\"对该槽位填写要求的简短提示\"}}}。");

        userPrompt = QStringLiteral("当前已有模板：%1\n笔记库碎片标题样本：%2\n\n已完成问答（共 %3 轮）：\n%4%5")
            .arg(currentTemplatesJson.left(600),
                 vaultSample.left(500),
                 QString::number(userTurns),
                 transcript.isEmpty() ? QStringLiteral("（尚无，请提出第 1 个开局问题）") : transcript.join(QStringLiteral("\n\n")),
                 forceDone ? QStringLiteral("\n\n【指令】用户已提供足够信息或请求立即生成，本轮必须直接输出 done: true 的最终模板草案！") : QString());
    }

    const QJsonArray msgs{
        QJsonObject{{"role", "system"}, {"content", sysPrompt}},
        QJsonObject{{"role", "user"}, {"content", userPrompt}}
    };
    sendChatCompletion(msgs, 0.3, 1200, true, QStringLiteral("tpl_grill"),
        [this](bool ok, const QString &content, const QString &, const QString &err, int) {
            if (!ok) { emit aiFailed(err); return; }
            const QVariantMap res = ai::validateTemplateGrill(content);
            if (!res.value("ok").toBool()) {
                emit aiFailed(QStringLiteral("未能解析模板向导回复，请重试"));
                return;
            }
            emit templateGrillReply(res);
        });
}

QVariantMap AiService::previewSheetRefactor(QVariantList operations, QString docId) {
    QVariantList cleanOps;
    for (const auto &ov : operations) {
        const auto m = ov.toMap();
        const QString op = m.value("op").toString().trimmed().toLower();
        const QString src = m.value("source").toString().trimmed();
        const QString tgt = m.value("target").toString().trimmed();
        if (src.isEmpty()) continue;
        if (op != QLatin1String("merge") && op != QLatin1String("rename") && op != QLatin1String("remove_if_empty")) continue;
        if ((op == QLatin1String("merge") || op == QLatin1String("rename")) && tgt.isEmpty()) continue;
        cleanOps.append(QVariantMap{
            {"op", op},
            {"source", src},
            {"target", tgt},
            {"reason", m.value("reason").toString().trimmed()}
        });
    }
    if (cleanOps.isEmpty()) return {{"ok", false}, {"matchedCount", 0}, {"operations", cleanOps}, {"items", QVariantList{}}};

    QVariantList items;
    const auto &lib = m_session.library();
    QSet<QString> seenOwners;
    for (auto it = lib.owners.cbegin(); it != lib.owners.cend(); ++it) {
        const QString owner = it.value();
        if (owner.isEmpty() || seenOwners.contains(owner) || !lib.hasPart(owner)) continue;
        seenOwners.insert(owner);
        const QString dId = lib.documentOf(owner);
        if (!docId.isEmpty() && dId != docId) continue;
        const auto part = lib.part(owner);
        QString cur = part.body;
        bool anyChanged = false;
        for (const auto &ov : cleanOps) {
            const auto om = ov.toMap();
            bool ch = false;
            cur = ai::applySheetRefactorToBody(cur, om.value("op").toString(), om.value("source").toString(), om.value("target").toString(), &ch);
            anyChanged = anyChanged || ch;
        }
        if (!anyChanged) continue;
        QStringList beforeSheets, afterSheets;
        for (const auto &sv : ai::parseSheetSections(part.body)) beforeSheets << sv.toMap().value("title").toString();
        for (const auto &sv : ai::parseSheetSections(cur)) afterSheets << sv.toMap().value("title").toString();
        const QString docTitle = lib.hasDoc(dId) ? lib.doc(dId).title : QString();
        items.append(QVariantMap{
            {"partId", owner},
            {"docId", dId},
            {"docTitle", docTitle},
            {"title", part.title},
            {"beforeSheets", beforeSheets},
            {"afterSheets", afterSheets}
        });
    }
    return QVariantMap{
        {"ok", true},
        {"docId", docId},
        {"matchedCount", items.size()},
        {"operations", cleanOps},
        {"items", items}
    };
}

QVariantMap AiService::applySheetRefactor(QVariantList operations, QString docId) {
    QVariantList cleanOps;
    for (const auto &ov : operations) {
        const auto m = ov.toMap();
        const QString op = m.value("op").toString().trimmed().toLower();
        const QString src = m.value("source").toString().trimmed();
        const QString tgt = m.value("target").toString().trimmed();
        if (src.isEmpty()) continue;
        if (op != QLatin1String("merge") && op != QLatin1String("rename") && op != QLatin1String("remove_if_empty")) continue;
        if ((op == QLatin1String("merge") || op == QLatin1String("rename")) && tgt.isEmpty()) continue;
        cleanOps.append(m);
    }
    if (cleanOps.isEmpty()) return {{"ok", false}, {"updatedCount", 0}, {"reason", "无有效迁移指令"}};

    QVariantList updates;
    const auto &lib = m_session.library();
    QSet<QString> seenOwners;
    for (auto it = lib.owners.cbegin(); it != lib.owners.cend(); ++it) {
        const QString owner = it.value();
        if (owner.isEmpty() || seenOwners.contains(owner) || !lib.hasPart(owner)) continue;
        seenOwners.insert(owner);
        const QString dId = lib.documentOf(owner);
        if (!docId.isEmpty() && dId != docId) continue;
        const auto part = lib.part(owner);
        QString cur = part.body;
        bool anyChanged = false;
        for (const auto &ov : cleanOps) {
            const auto om = ov.toMap();
            bool ch = false;
            cur = ai::applySheetRefactorToBody(cur, om.value("op").toString(), om.value("source").toString(), om.value("target").toString(), &ch);
            anyChanged = anyChanged || ch;
        }
        if (anyChanged && cur != part.body) {
            updates.append(QVariantMap{{"partId", owner}, {"body", cur}});
        }
    }
    if (updates.isEmpty()) return {{"ok", true}, {"updatedCount", 0}};
    return m_session.batchUpdateBodies(updates);
}

QVariantMap AiService::globalProfile() const {
    return ai::sanitizeAiProfile(m_globalProfile);
}

bool AiService::hasVaultProfileOverride() const {
    const QString raw = m_session.vaultState(QStringLiteral("ai-profile-override-v1")).trimmed();
    if (raw.isEmpty()) return false;
    return QJsonDocument::fromJson(raw.toUtf8()).isObject();
}

QVariantMap AiService::effectiveProfile() const {
    const QString raw = m_session.vaultState(QStringLiteral("ai-profile-override-v1")).trimmed();
    if (!raw.isEmpty()) {
        const auto doc = QJsonDocument::fromJson(raw.toUtf8());
        if (doc.isObject()) {
            return ai::sanitizeAiProfile(doc.object().toVariantMap(), ai::sanitizeAiProfile(m_globalProfile));
        }
    }
    return ai::sanitizeAiProfile(m_globalProfile);
}

QVariantList AiService::personalityPresets() const {
    return ai::builtInAiPersonalityPresets();
}

void AiService::applyProfilePatch(QVariantMap patch, QString scope) {
    const QString sc = scope.trimmed().toLower();
    const bool writeVault = (sc == QLatin1String("vault")) ||
                            (sc != QLatin1String("global") && hasVaultProfileOverride());
    if (writeVault) {
        const QVariantMap base = effectiveProfile();
        const QVariantMap next = ai::mergeAiProfilePatch(base, patch);
        m_session.setVaultState(QStringLiteral("ai-profile-override-v1"),
            QString::fromUtf8(QJsonDocument(QJsonObject::fromVariantMap(next)).toJson(QJsonDocument::Compact)));
    } else {
        m_globalProfile = ai::mergeAiProfilePatch(m_globalProfile, patch);
        QSettings().setValue("ai/profileGlobalJson",
            QString::fromUtf8(QJsonDocument(QJsonObject::fromVariantMap(m_globalProfile)).toJson(QJsonDocument::Compact)));
    }
    emit profileChanged();
}

void AiService::applyPersonalityPreset(QString presetId, QString scope) {
    if (ai::findAiPersonalityPreset(presetId).isEmpty()) return;
    applyProfilePatch(QVariantMap{{"presetId", presetId}}, scope);
}

void AiService::setVaultProfileOverrideEnabled(bool enabled) {
    if (enabled) {
        if (!hasVaultProfileOverride()) {
            const QVariantMap snap = ai::sanitizeAiProfile(m_globalProfile);
            m_session.setVaultState(QStringLiteral("ai-profile-override-v1"),
                QString::fromUtf8(QJsonDocument(QJsonObject::fromVariantMap(snap)).toJson(QJsonDocument::Compact)));
        }
    } else {
        m_session.setVaultState(QStringLiteral("ai-profile-override-v1"), QString());
    }
    emit profileChanged();
}

void AiService::resetAiProfile(QString scope) {
    const QString sc = scope.trimmed().toLower();
    const bool resetVault = (sc == QLatin1String("vault")) ||
                            (sc != QLatin1String("global") && hasVaultProfileOverride());
    if (resetVault) {
        m_session.setVaultState(QStringLiteral("ai-profile-override-v1"), QString());
    } else {
        m_globalProfile = ai::defaultAiProfile();
        QSettings().setValue("ai/profileGlobalJson",
            QString::fromUtf8(QJsonDocument(QJsonObject::fromVariantMap(m_globalProfile)).toJson(QJsonDocument::Compact)));
    }
    emit profileChanged();
}

void AiService::grillAiProfile(QVariantList history, bool forceDoneFlag) {
    if (!configured()) {
        emit aiFailed(QStringLiteral("请先在偏好设置 → AI 与接口中填写 DeepSeek API Key"));
        return;
    }
    const int userTurns = history.size();
    const bool forceDone = forceDoneFlag || userTurns >= 5;

    const QString sysPrompt = QStringLiteral(
        "你是 AI 学习助手个性化配置师，正在用「Grill-Me」逐轮追问法，帮用户把专属助手的调参底子打好。\n"
        "可选性格模板 presetId：concise_engineer（极简直球）/ deep_derivation（硬核推演）/ socratic_coach（苏格拉底导师）/ exam_sprint（考前冲刺）/ zero_noise（纯粹通识）。\n"
        "方法论：\n"
        "1. 每次只问 **1 个** 最能拉开体验差异的高价值问题，附 3–4 个简短可点击选项（第 1 项标「（推荐）」）；\n"
        "2. 依次收敛：平时拿它干什么（答疑/推导/刷题/通识）→ 厌恶的 AI 坏习惯（客套/硬扯笔记/跳步/满屏标号）→ 表达语言与篇幅 → 关联笔记库的积极程度；\n"
        "3. 3–4 轮信息充分后（或用户请求立即生成 / 已达 5 轮），输出 done: true 的完整配置 JSON；\n"
        "4. 严格只输出 JSON：\n"
        "继续追问：{\"done\":false,\"round\":1,\"totalHint\":4,\"question\":\"你的问题\",\"why\":\"14字内说明为何问这个\",\"options\":[\"选项A（推荐）\",\"选项B\",\"选项C\"]}\n"
        "完成出稿：{\"done\":true,\"summary\":\"一句话说明这套个性化底子的特点\",\"profile\":{\"presetId\":\"concise_engineer\",\"temperature\":0.25,\"ragCosineThreshold\":0.58,\"ragTopK\":3,\"wikiLinkPolicy\":\"restrained\",\"pdfCitePolicy\":\"core\",\"verbosity\":\"concise\",\"languagePolicy\":\"zh_en_terms\",\"customRules\":[\"准则1\",\"准则2\"]}}。");

    QStringList transcript;
    for (const auto &hv : history) {
        const auto m = hv.toMap();
        transcript << QStringLiteral("Q: %1\nA: %2").arg(m.value("q").toString(), m.value("a").toString());
    }
    const QString curJson = QString::fromUtf8(QJsonDocument(QJsonObject::fromVariantMap(effectiveProfile())).toJson(QJsonDocument::Compact));
    const QString userPrompt = QStringLiteral("当前配置：%1\n\n已完成问答（共 %2 轮）：\n%3%4")
        .arg(curJson,
             QString::number(userTurns),
             transcript.isEmpty() ? QStringLiteral("（尚无，请提出第 1 个开局问题）") : transcript.join(QStringLiteral("\n\n")),
             forceDone ? QStringLiteral("\n\n【指令】本轮必须直接输出 done: true 的完整个性化配置草案！") : QString());

    const QJsonArray msgs{
        QJsonObject{{"role", "system"}, {"content", sysPrompt}},
        QJsonObject{{"role", "user"}, {"content", userPrompt}}
    };
    sendChatCompletion(msgs, 0.3, 1000, true, QStringLiteral("profile_grill"),
        [this](bool ok, const QString &content, const QString &, const QString &err, int) {
            if (!ok) { emit aiFailed(err); return; }
            const QVariantMap res = ai::validateProfileGrill(content);
            if (!res.value("ok").toBool()) {
                emit aiFailed(QStringLiteral("未能解析个性化配置向导回复，请重试"));
                return;
            }
            emit profileGrillReply(res);
        });
}

void AiService::extractCardKeyLines(QString docId, QVariantList cards, bool forceRefresh) {
    if (!isFeatureEnabled(QStringLiteral("card_key_info")) || !configured()) return;
    if (cards.isEmpty()) return;

    const QString pVer = QStringLiteral("card_key_v1");
    QVariantMap cachedOut;
    QList<QVariantMap> misses;
    QHash<QString, QString> sidById;
    QHash<QString, QString> hashById;
    QHash<QString, QSet<int>> validById;

    auto *aiStore = m_session.aiStorePtr();
    for (const auto &cv : cards) {
        const auto m = cv.toMap();
        const QString id = m.value("id").toString().trimmed();
        if (id.isEmpty()) continue;
        const auto linesVar = m.value("lines").toList();
        if (linesVar.isEmpty()) continue;

        QSet<int> validSet;
        QStringList hashParts;
        hashParts << m.value("title").toString();
        for (const auto &lv : linesVar) {
            const auto lm = lv.toMap();
            bool ok = false;
            const int n = lm.value("n").toInt(&ok);
            if (!ok || n < 0) continue;
            validSet.insert(n);
            hashParts << QStringLiteral("%1:%2").arg(n).arg(lm.value("text").toString().left(160));
        }
        if (validSet.isEmpty()) continue;
        validById.insert(id, validSet);

        const QString sid = m.value("sid").toString().trimmed().isEmpty() ? id : m.value("sid").toString().trimmed();
        const QString cHash = sha256Hex(sid + QLatin1Char('|') + hashParts.join(QLatin1Char('\n')));
        sidById.insert(id, sid);
        hashById.insert(id, cHash);

        if (!forceRefresh && aiStore && aiStore->isOpen()) {
            if (auto hit = aiStore->findArtifact(sid, QStringLiteral("card_key_lines"), cHash, m_model, pVer)) {
                const auto arr = QJsonDocument::fromJson(hit->resultJson.toUtf8()).array();
                QVariantList picked;
                for (const auto &lv : arr) {
                    const int n = lv.toInt(-1);
                    if (validSet.contains(n)) picked.append(n);
                }
                if (!picked.isEmpty()) {
                    cachedOut.insert(id, picked);
                    continue;
                }
            }
        }
        misses.append(m);
    }

    if (!cachedOut.isEmpty()) {
        emit cardKeyLinesReady(docId, cachedOut, true);
    }
    if (misses.isEmpty()) return;

    const QString sysPrompt = QStringLiteral(
        "你是知识卡片信息提炼助手。用户将画布切换到了「AI 推荐要点」模式，希望每张卡片只保留最值得一眼看懂的关键信息。\n"
        "请从每张卡片的逻辑行列表中，挑选 **1–3 条信息密度最高的关键行号**（优先核心定义、关键公式、结论、核心对比表或关键图示；跳过 `- define` / `- describe` / `- explain` 等空壳标题行）。\n"
        "严格要求：仅输出 JSON 对象：{\"cards\":[{\"id\":\"卡片id\",\"lines\":[1,3]}]}。只允许使用输入中真实存在的 id 和行号 n。");

    constexpr int kBatchSize = 15;
    for (int off = 0; off < misses.size(); off += kBatchSize) {
        const int end = std::min<int>(misses.size(), off + kBatchSize);
        QJsonArray batchJson;
        QHash<QString, QSet<int>> batchValid;
        for (int i = off; i < end; ++i) {
            const auto &m = misses[i];
            const QString id = m.value("id").toString();
            batchValid.insert(id, validById.value(id));
            QJsonArray linesJson;
            for (const auto &lv : m.value("lines").toList()) {
                const auto lm = lv.toMap();
                linesJson.append(QJsonObject{
                    {"n", lm.value("n").toInt()},
                    {"text", lm.value("text").toString().left(140)}
                });
            }
            batchJson.append(QJsonObject{
                {"id", id},
                {"title", m.value("title").toString()},
                {"lines", linesJson}
            });
        }
        const QJsonArray msgs{
            QJsonObject{{"role", "system"}, {"content", sysPrompt}},
            QJsonObject{{"role", "user"}, {"content", QString::fromUtf8(QJsonDocument(batchJson).toJson(QJsonDocument::Compact))}}
        };
        const QString flightKey = QStringLiteral("cardkey:%1:%2").arg(docId).arg(off);
        sendChatCompletion(msgs, 0.1, 1000, true, flightKey,
            [this, docId, batchValid, sidById, hashById, pVer](bool ok, const QString &content, const QString &usageJson, const QString &, int) {
                if (!ok) return;
                const QVariantMap validated = ai::validateCardKeyLines(content, batchValid);
                if (validated.isEmpty()) return;
                if (auto *storePtr = m_session.aiStorePtr(); storePtr && storePtr->isOpen()) {
                    for (auto it = validated.cbegin(); it != validated.cend(); ++it) {
                        try {
                            AiArtifact art;
                            art.segmentId = sidById.value(it.key(), it.key());
                            art.taskType = QStringLiteral("card_key_lines");
                            art.contentHash = hashById.value(it.key());
                            art.modelId = m_model;
                            art.promptVersion = pVer;
                            QJsonArray arr;
                            for (const auto &nv : it.value().toList()) arr.append(nv.toInt());
                            art.resultJson = QString::fromUtf8(QJsonDocument(arr).toJson(QJsonDocument::Compact));
                            art.tokenUsageJson = usageJson;
                            storePtr->putArtifact(art);
                        } catch (...) {}
                    }
                }
                emit cardKeyLinesReady(docId, validated, false);
            });
    }
}
