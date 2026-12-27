#pragma once
#include <QJsonArray>
#include <QJsonObject>
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QObject>
#include <QPointer>
#include <QSet>
#include <QString>
#include <QStringList>
#include <QTimer>
#include <QVariantList>
#include <QVariantMap>
#include <atomic>
#include <cstdint>
#include <functional>
#include <memory>

class Session;
namespace folio { class OnnxEmbedder; }
namespace folio::ai { struct AutoLinkTermIndex; }

// Unified DeepSeek / OpenAI-compatible AI service layer.
// - API keys stay strictly in device-local QSettings (FolioNative.ini), never in vault Layer 1 or ai.db.
// - Results are cached in Layer 3 ai.db (ai_artifacts) keyed by content_hash so unchanged content costs $0.
// - Never overwrites Layer 1 .md files directly.
class AiService : public QObject {
    Q_OBJECT
    Q_PROPERTY(QString baseUrl READ baseUrl WRITE setBaseUrl NOTIFY configChanged)
    Q_PROPERTY(QString model READ model WRITE setModel NOTIFY configChanged)
    Q_PROPERTY(QString apiKey READ apiKey WRITE setApiKey NOTIFY configChanged)
    Q_PROPERTY(bool configured READ configured NOTIFY configChanged)
    Q_PROPERTY(bool busy READ busy NOTIFY busyChanged)
    Q_PROPERTY(int activeRequests READ activeRequests NOTIFY busyChanged)
    Q_PROPERTY(QString lastError READ lastError NOTIFY errorChanged)
    Q_PROPERTY(int injectionTier READ injectionTier WRITE setInjectionTier NOTIFY tierChanged)
    Q_PROPERTY(QString tierCode READ tierCode NOTIFY tierChanged)
    Q_PROPERTY(QString tierName READ tierName NOTIFY tierChanged)
    Q_PROPERTY(QString tierSubtitle READ tierSubtitle NOTIFY tierChanged)
    Q_PROPERTY(bool useReasonerAtHighTier READ useReasonerAtHighTier WRITE setUseReasonerAtHighTier NOTIFY configChanged)
    Q_PROPERTY(int todayPromptTokens READ todayPromptTokens NOTIFY tokenUsageChanged)
    Q_PROPERTY(int todayCompletionTokens READ todayCompletionTokens NOTIFY tokenUsageChanged)
    Q_PROPERTY(int todayTotalTokens READ todayTotalTokens NOTIFY tokenUsageChanged)
    Q_PROPERTY(int todayRequests READ todayRequests NOTIFY tokenUsageChanged)
    Q_PROPERTY(QVariantList featureCatalog READ featureCatalog NOTIFY featurePermissionsChanged)
    Q_PROPERTY(int enabledFeatureCount READ enabledFeatureCount NOTIFY featurePermissionsChanged)
    Q_PROPERTY(bool localEmbedAvailable READ localEmbedAvailable NOTIFY embedStatusChanged)
    Q_PROPERTY(bool localEmbedIndexing READ localEmbedIndexing NOTIFY embedStatusChanged)
    Q_PROPERTY(int localEmbedIndexedCount READ localEmbedIndexedCount NOTIFY embedStatusChanged)
    Q_PROPERTY(int localEmbedTotalCount READ localEmbedTotalCount NOTIFY embedStatusChanged)
    Q_PROPERTY(QString localEmbedStatus READ localEmbedStatus NOTIFY embedStatusChanged)
    Q_PROPERTY(QString localEmbedModelId READ localEmbedModelId CONSTANT)
    Q_PROPERTY(QVariantMap effectiveProfile READ effectiveProfile NOTIFY profileChanged)
    Q_PROPERTY(QVariantMap globalProfile READ globalProfile NOTIFY profileChanged)
    Q_PROPERTY(bool hasVaultProfileOverride READ hasVaultProfileOverride NOTIFY profileChanged)
    Q_PROPERTY(QVariantList personalityPresets READ personalityPresets CONSTANT)
    Q_PROPERTY(QVariantList providerCatalog READ providerCatalog CONSTANT)
    Q_PROPERTY(QString activeProviderId READ activeProviderId NOTIFY configChanged)

    Session &m_session;
    QNetworkAccessManager m_net;
    std::shared_ptr<folio::OnnxEmbedder> m_embedder;
    std::atomic<bool> m_embedCancel{false};
    std::atomic<bool> m_embedRunning{false};
    bool m_embedAvailable = false;
    bool m_embedIndexing = false;
    int m_embedIndexedCount = 0;
    int m_embedTotalCount = 0;
    QString m_embedStatus = QStringLiteral("正在探测离线向量模型…");
    QTimer m_embedSyncTimer;
    QString m_baseUrl;
    QString m_model;
    QString m_apiKey;
    QString m_lastError;
    int m_injectionTier = 1; // 0=Off, 1=Hebe, 2=Metis, 3=Athena, 4=Nyx
    bool m_useReasonerAtHighTier = true;
    QVariantMap m_featureOverrides; // key -> "on" | "off" (missing means follow tier default)
    QVariantMap m_globalProfile;
    QString m_lastVaultFolder;
    int m_todayPromptTokens = 0;
    int m_todayCompletionTokens = 0;
    int m_todayTotalTokens = 0;
    int m_todayRequests = 0;
    QString m_tokenDayKey;
    int m_activeRequests = 0;
    QSet<QString> m_inFlightKeys;
    QList<QPointer<QNetworkReply>> m_replies;
    std::shared_ptr<const folio::ai::AutoLinkTermIndex> m_termIndex;
    bool m_termIndexDirty = true;
    uint64_t m_termIndexGen = 0;
    uint64_t m_scanSeq = 0;
    QHash<QString, QPair<bool, QString>> m_autoLinkDecisionCache;

    QString endpointUrl() const;
    void setLastError(const QString &err);
    void loadTokenCounters();
    void loadFeatureOverrides();
    void saveFeatureOverrides() const;
    int defaultMinTierForFeature(const QString &key) const;
    void recordTokenUsage(const QJsonObject &usageObj);
    bool canUseDeepSeekReasoner() const;
    QString buildPersonalizationPrefix(const QString &templateNameHint, const QStringList &partSheets) const;
    QString collectFewShotExamples(const QString &excludePid, const QStringList &targetSheets, int maxCount = 2) const;
    void sendRawChatCompletion(const QJsonArray &messages,
                               const QJsonArray &tools,
                               double temperature,
                               int maxTokens,
                               bool jsonMode,
                               const QString &modelOverride,
                               const QString &inFlightKey,
                               std::function<void(bool ok, const QJsonObject &assistantMessage, const QString &usageJson, const QString &err, int latencyMs)> done);
    void sendChatCompletion(const QJsonArray &messages,
                            double temperature,
                            int maxTokens,
                            bool jsonMode,
                            const QString &inFlightKey,
                            std::function<void(bool ok, const QString &content, const QString &usageJson, const QString &err, int latencyMs)> done,
                            const QString &modelOverride = {});
    void sendStreamChatCompletion(const QJsonArray &messages,
                                  double temperature,
                                  int maxTokens,
                                  const QString &modelOverride,
                                  const QString &inFlightKey,
                                  std::function<void(bool ok, const QString &cleanText, const QVariantList &pdfHighlights, const QString &usageJson, const QString &err, int latencyMs)> done);
    void runAgentLoop(QJsonArray messages,
                      const QJsonArray &tools,
                      QVariantList traceSteps,
                      int remainingRounds,
                      int tier,
                      std::function<void(bool ok, const QString &content, const QJsonObject &totalUsage, const QVariantList &steps, const QString &err)> done,
                      QJsonObject accumUsage = {});
    QString executeAgentTool(const QString &toolName,
                             const QJsonObject &args,
                             QVariantList &traceSteps,
                             bool &stagedAnyProposal);
    QString dailyContentHash(const QString &dateStr, const QVariantList &items) const;

public:
    explicit AiService(Session &session, QObject *parent = nullptr);
    ~AiService() override;

    QString baseUrl() const { return m_baseUrl; }
    void setBaseUrl(const QString &url);
    QString model() const { return m_model; }
    void setModel(const QString &m);
    QString apiKey() const { return m_apiKey; }
    void setApiKey(const QString &key);
    bool configured() const;
    bool busy() const { return m_activeRequests > 0; }
    int activeRequests() const { return m_activeRequests; }
    QString lastError() const { return m_lastError; }
    int injectionTier() const { return m_injectionTier; }
    void setInjectionTier(int tier);
    QString tierCode() const;
    QString tierName() const;
    QString tierSubtitle() const;
    bool useReasonerAtHighTier() const { return m_useReasonerAtHighTier; }
    void setUseReasonerAtHighTier(bool enabled);
    int todayPromptTokens() const { return m_todayPromptTokens; }
    int todayCompletionTokens() const { return m_todayCompletionTokens; }
    int todayTotalTokens() const { return m_todayTotalTokens; }
    int todayRequests() const { return m_todayRequests; }
    QVariantList featureCatalog() const;
    int enabledFeatureCount() const;
    bool localEmbedAvailable() const { return m_embedAvailable; }
    bool localEmbedIndexing() const { return m_embedIndexing; }
    int localEmbedIndexedCount() const { return m_embedIndexedCount; }
    int localEmbedTotalCount() const { return m_embedTotalCount; }
    QString localEmbedStatus() const { return m_embedStatus; }
    QString localEmbedModelId() const;

    Q_INVOKABLE void syncLocalEmbeddings(bool forceAll = false);
    Q_INVOKABLE QVariantList semanticSearch(QString query, int topK = 10) const;
    Q_INVOKABLE void syncGraphSemantics(QObject *graphCanvasObj, QString docId = {});

    Q_INVOKABLE bool isFeatureEnabled(const QString &key) const;
    Q_INVOKABLE void setFeatureOverride(const QString &key, const QString &state);
    Q_INVOKABLE void enableAllFeatures();
    Q_INVOKABLE void resetFeatureOverrides();

    Q_INVOKABLE void applyPreset(QString preset);
    QVariantList providerCatalog() const;
    QString activeProviderId() const;
    Q_INVOKABLE void applyProvider(QString providerId, QString modelName = {});
    Q_INVOKABLE QStringList detectLocalUiControls(QString question) const;
    Q_INVOKABLE void testConnection();
    Q_INVOKABLE void cancelAll();

    // #1 Background Direct-Match Scanner + AI False-Positive Filter
    Q_INVOKABLE void scanAutoLinks(QString partId,
                                   QString liveBody = {},
                                   QStringList dismissed = {},
                                   bool runAiFilter = true,
                                   bool forceRefresh = false,
                                   bool silentIfUnconfigured = true);
    Q_INVOKABLE void cancelAutoLinkScan();
    Q_INVOKABLE void suggestAutoLinks(QString partId, bool forceRefresh = false, bool silentIfUnconfigured = false);

    // #2 Strip AI Smart Sort
    Q_INVOKABLE void smartSortSection(QString docId,
                                      QString sectionKey,
                                      QVariantList cards,
                                      QVariantList edgeHints,
                                      bool forceRefresh = false);

    // #3 Daily Summary & Quick Q&A (for AiOrb floating mini-window)
    Q_INVOKABLE QVariantList dailyFragments(QString dateStr = {}) const;
    Q_INVOKABLE QVariantMap cachedDailySummary(QString dateStr = {}) const;
    Q_INVOKABLE void requestDailySummary(QString dateStr = {}, bool forceRefresh = false);
    Q_INVOKABLE void askDaily(QString question,
                              QString dateStr = {},
                              QString currentPartId = {},
                              QVariantList history = {},
                              bool includePdf = true,
                              QString pdfSelection = {});

    // #4 Tiered Personalization, Proposal & Active-Recall Engine
    Q_INVOKABLE void proposeFlashcards(QString partId,
                                       QString focusText = {},
                                       QString deckId = {},
                                       QString deckTitle = {});
    Q_INVOKABLE void proposeSheetFill(QString partId,
                                      QString sheetTitle,
                                      QString userHint = {},
                                      bool includePdf = true);
    Q_INVOKABLE void proposeFragmentFromPdf(QString templateName,
                                            QString selectedText = {},
                                            int pageNumber = 0);
    Q_INVOKABLE void gradeRecallAnswer(QString question,
                                       QString referenceAnswer,
                                       QString userAnswer,
                                       QString sourcePartId = {},
                                       QString sourceSheet = {});
    Q_INVOKABLE void askSocraticFollowUp(QString question,
                                         QString userAnswer,
                                         QString referenceAnswer,
                                         QString sourcePartId = {});
    Q_INVOKABLE void generateStudyQuiz(QString mode,
                                       QString partId = {},
                                       QString docId = {},
                                       int count = 4,
                                       QString formatPref = QStringLiteral("mixed"));
    Q_INVOKABLE void generateClusterQuiz(QString clusterLabel,
                                         QStringList partIds,
                                         int count = 4,
                                         QString formatPref = QStringLiteral("mixed"));
    Q_INVOKABLE void runDocumentAudit(QString docId = {});
    Q_INVOKABLE void recommendStagedNeighbors(QString docId,
                                              QVariantMap focusCard,
                                              QVariantList stagedCards,
                                              QVariantList edgeHints = {});
    Q_INVOKABLE void suggestKnowledgePlacement(QString docId,
                                               QVariantMap draggedCard,
                                               QVariantList placedCards,
                                               QVariantList edgeHints = {});
    Q_INVOKABLE void assistFormulaDerivation(QString mode,
                                             QStringList stepsLatex,
                                             QStringList stepsNotes,
                                             int activeIndex,
                                             QString derivationMode = QStringLiteral("one-sided"),
                                             QString contextTitle = {},
                                             QString contextBody = {});
    Q_INVOKABLE void grillSheetTemplate(QVariantList history,
                                        QString currentTemplatesJson = {},
                                        QString vaultSample = {},
                                        QString targetTemplateJson = {},
                                        bool forceDone = false);
    Q_INVOKABLE QVariantMap previewSheetRefactor(QVariantList operations,
                                                 QString docId = {});
    Q_INVOKABLE QVariantMap applySheetRefactor(QVariantList operations,
                                               QString docId = {});
    QVariantMap effectiveProfile() const;
    QVariantMap globalProfile() const;
    bool hasVaultProfileOverride() const;
    QVariantList personalityPresets() const;
    Q_INVOKABLE void applyProfilePatch(QVariantMap patch, QString scope = QStringLiteral("auto"));
    Q_INVOKABLE void applyPersonalityPreset(QString presetId, QString scope = QStringLiteral("auto"));
    Q_INVOKABLE void setVaultProfileOverrideEnabled(bool enabled);
    Q_INVOKABLE void resetAiProfile(QString scope = QStringLiteral("auto"));
    Q_INVOKABLE void grillAiProfile(QVariantList history, bool forceDone = false);
    Q_INVOKABLE void extractCardKeyLines(QString docId,
                                         QVariantList cards,
                                         bool forceRefresh = false);

signals:
    void configChanged();
    void tierChanged(int tier, int previousTier);
    void featurePermissionsChanged();
    void embedStatusChanged();
    void tokenUsageChanged();
    void busyChanged();
    void errorChanged();
    void testFinished(bool ok, QString message, int latencyMs);
    void aiFailed(QString message);
    void localAutoLinksReady(QString partId, QVariantList hits);
    void autoLinksReady(QString partId, QVariantList hits, bool fromCache, int rejectedCount = 0);
    void smartSortReady(QString docId, QString sectionKey, QStringList orderedIds, QString rationale, bool fromCache);
    void dailySummaryReady(QString dateStr, QString summary, bool fromCache, bool emptyDay);
    void chatStreamStarted();
    void chatStreamDelta(QString displayText);
    void chatStreamHighlight(QVariantMap highlight);
    void chatReplyReady(QString reply, QVariantMap usage);
    void agentUiAction(QString action, QVariantMap payload);
    void agentTraceUpdated(QVariantList steps);
    void sheetFillProposalReady(QString partId, QString sheetTitle, QString proposalId, QVariantMap proposal);
    void pdfBreakdownProposalReady(QString proposalId, QVariantMap proposal);
    void flashcardProposalReady(QString proposalId, QVariantMap proposal);
    void recallGraded(QVariantMap result);
    void socraticReady(QString prompt, QString sourcePartId);
    void quizReady(QVariantMap quiz);
    void documentAuditReady(QVariantMap report);
    void stagedNeighborsReady(QString docId, QString focusId, QVariantList recommendations, bool fromCache);
    void knowledgePlacementReady(QString docId, QString draggedId, QString anchorId, QString side, QString reason, bool fromCache);
    void formulaAssistReady(QVariantMap result);
    void templateGrillReply(QVariantMap reply);
    void sheetRefactorProposed(QVariantMap plan);
    void profileChanged();
    void profileGrillReply(QVariantMap reply);
    void aiProfileUpdateProposed(QVariantMap proposal);
    void aiUiControlsSuggested(QVariantMap payload);
    void cardKeyLinesReady(QString docId, QVariantMap lineIndicesByPartId, bool fromCache);
};
