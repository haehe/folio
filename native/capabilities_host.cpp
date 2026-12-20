#include "capabilities_host.h"
#include "core/pro_registry.h"
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QNetworkRequest>
#include <QSettings>

namespace {
constexpr auto kByokBaseUrlKey = "byok/baseUrl";
constexpr auto kByokApiKeyKey = "byok/apiKey";
constexpr auto kByokModelKey = "byok/model";

bool isValidByokUrl(const QString &raw) {
    const QUrl url(raw.trimmed());
    if (!url.isValid() || url.host().isEmpty()) return false;
    if (url.scheme() == QLatin1String("https")) return true;
    const auto host = url.host().toLower();
    return url.scheme() == QLatin1String("http")
        && (host == QLatin1String("127.0.0.1") || host == QLatin1String("localhost"));
}
}

CapabilitiesHost::CapabilitiesHost(bool hasOcr, QObject *parent)
    : QObject(parent), commercial(folio::createCommercialProvider(this)), ocrAvailable(hasOcr) {}

CapabilitiesHost::~CapabilitiesHost() { cancel(); }

QString CapabilitiesHost::edition() const {
    return commercial ? commercial->edition() : QStringLiteral("community");
}

QVariantMap CapabilitiesHost::flags() const {
    folio::Capabilities caps = commercial ? commercial->capabilities() : folio::Capabilities{};
    caps.formulaOcr = caps.formulaOcr || ocrAvailable;
    caps.byok = true;
    caps.assistant = caps.assistant || !byokConfig().value(QStringLiteral("apiKey")).toString().trimmed().isEmpty();
    return {
        {QStringLiteral("formulaOcr"), caps.formulaOcr},
        {QStringLiteral("byok"), caps.byok},
        {QStringLiteral("assistant"), caps.assistant},
        {QStringLiteral("retrieval"), caps.retrieval},
        {QStringLiteral("writeSuggestions"), caps.writeSuggestions},
        {QStringLiteral("deepLinkage"), caps.deepLinkage},
        {QStringLiteral("cloudSync"), caps.cloudSync},
        {QStringLiteral("account"), caps.account},
    };
}

QVariantMap CapabilitiesHost::byokConfig() const {
    QSettings settings;
    return {
        {QStringLiteral("baseUrl"), settings.value(kByokBaseUrlKey, QStringLiteral("https://api.openai.com/v1")).toString()},
        {QStringLiteral("apiKey"), settings.value(kByokApiKeyKey, QString()).toString()},
        {QStringLiteral("model"), settings.value(kByokModelKey, QStringLiteral("gpt-4o-mini")).toString()},
    };
}

QUrl CapabilitiesHost::slotSource(const QString &slotName) const {
    if (!commercial) return {};
    const auto raw = commercial->slotUrl(slotName).trimmed();
    return raw.isEmpty() ? QUrl() : QUrl(raw);
}

bool CapabilitiesHost::saveByokConfig(const QString &baseUrl, const QString &apiKey, const QString &model) {
    const auto cleanUrl = baseUrl.trimmed();
    if (!cleanUrl.isEmpty() && !isValidByokUrl(cleanUrl)) {
        errorText = QStringLiteral("API 地址需使用 HTTPS（或本机 http://127.0.0.1）");
        emit changed();
        return false;
    }
    QSettings settings;
    settings.setValue(kByokBaseUrlKey, cleanUrl.isEmpty() ? QStringLiteral("https://api.openai.com/v1") : cleanUrl);
    settings.setValue(kByokApiKeyKey, apiKey.trimmed());
    settings.setValue(kByokModelKey, model.trimmed().isEmpty() ? QStringLiteral("gpt-4o-mini") : model.trimmed());
    errorText.clear();
    emit changed();
    return true;
}

void CapabilitiesHost::run(const QString &operation, const QVariantMap &selection) {
    cancel();
    replyText.clear();
    errorText.clear();
    const auto payload = QJsonObject::fromVariantMap(selection);

    const bool isProOp = operation.startsWith(QStringLiteral("pro."))
        || operation == QStringLiteral("retrieval")
        || operation == QStringLiteral("writeSuggestions");

    if (commercial && (isProOp || operation == QStringLiteral("assistant"))) {
        proBusy = true;
        emit changed();
        commercial->request(operation, payload, [this](QJsonObject result) {
            proBusy = false;
            if (result.value(QStringLiteral("ok")).toBool(true)) {
                replyText = result.value(QStringLiteral("text")).toString();
            } else {
                errorText = result.value(QStringLiteral("error")).toString(QStringLiteral("请求失败"));
            }
            emit changed();
            emit completed(result.toVariantMap());
        });
        return;
    }

    if (isProOp) {
        errorText = QStringLiteral("当前开源社区版未包含闭源深度联动模块，请使用 Folio Pro。");
        emit changed();
        emit completed({{QStringLiteral("ok"), false}, {QStringLiteral("error"), errorText}});
        return;
    }

    runByok(operation, payload);
}

void CapabilitiesHost::runByok(const QString &operation, const QJsonObject &selection) {
    const auto cfg = byokConfig();
    const auto baseUrl = cfg.value(QStringLiteral("baseUrl")).toString().trimmed();
    const auto apiKey = cfg.value(QStringLiteral("apiKey")).toString().trimmed();
    const auto model = cfg.value(QStringLiteral("model")).toString().trimmed();
    if (!isValidByokUrl(baseUrl) || apiKey.isEmpty()) {
        errorText = QStringLiteral("请先在设置中配置有效的 BYOK API 地址与 Key");
        emit changed();
        emit completed({{QStringLiteral("ok"), false}, {QStringLiteral("error"), errorText}});
        return;
    }

    QString endpoint = baseUrl;
    if (endpoint.endsWith(QLatin1Char('/'))) endpoint.chop(1);
    if (!endpoint.endsWith(QStringLiteral("/chat/completions"))) endpoint += QStringLiteral("/chat/completions");

    // Open-source BYOK strictly uses explicit read-only document/snippet selection passed by the caller.
    const auto prompt = selection.value(QStringLiteral("prompt")).toString().trimmed();
    const auto documentTitle = selection.value(QStringLiteral("documentTitle")).toString().trimmed();
    const auto contextText = selection.value(QStringLiteral("content")).toString().left(24000);

    QString userMessage;
    if (!documentTitle.isEmpty()) userMessage += QStringLiteral("【当前笔记】") + documentTitle + QStringLiteral("\n\n");
    if (!contextText.isEmpty()) userMessage += QStringLiteral("【节选内容】\n") + contextText + QStringLiteral("\n\n");
    userMessage += prompt.isEmpty() ? QStringLiteral("请总结以上笔记要点。") : prompt;

    QJsonArray messages{
        QJsonObject{{QStringLiteral("role"), QStringLiteral("system")},
                    {QStringLiteral("content"), QStringLiteral("你是拾序 Folio 开源版基础阅读助手，仅基于用户显式提供的笔记节选回答问题。")}},
        QJsonObject{{QStringLiteral("role"), QStringLiteral("user")},
                    {QStringLiteral("content"), userMessage}},
    };
    QJsonObject body{
        {QStringLiteral("model"), model},
        {QStringLiteral("messages"), messages},
        {QStringLiteral("stream"), false},
    };

    QNetworkRequest request{QUrl(endpoint)};
    request.setHeader(QNetworkRequest::ContentTypeHeader, QStringLiteral("application/json"));
    request.setRawHeader("Authorization", QByteArray("Bearer ") + apiKey.toUtf8());
    request.setRawHeader("User-Agent", "FolioNative/0.8.0");
    request.setTransferTimeout(60000);

    auto *reply = net.post(request, QJsonDocument(body).toJson(QJsonDocument::Compact));
    activeReply = reply;
    emit changed();

    connect(reply, &QNetworkReply::finished, this, [this, reply, operation] {
        reply->deleteLater();
        if (activeReply != reply) return;
        activeReply.clear();

        const auto raw = reply->readAll();
        if (reply->error() != QNetworkReply::NoError) {
            errorText = QStringLiteral("BYOK 请求失败：") + reply->errorString();
            emit changed();
            emit completed({{QStringLiteral("ok"), false}, {QStringLiteral("operation"), operation}, {QStringLiteral("error"), errorText}});
            return;
        }
        const auto doc = QJsonDocument::fromJson(raw).object();
        const auto choices = doc.value(QStringLiteral("choices")).toArray();
        const auto content = choices.isEmpty()
            ? QString()
            : choices.first().toObject().value(QStringLiteral("message")).toObject().value(QStringLiteral("content")).toString();
        if (content.isEmpty()) {
            errorText = QStringLiteral("模型返回为空或格式不兼容");
            emit changed();
            emit completed({{QStringLiteral("ok"), false}, {QStringLiteral("operation"), operation}, {QStringLiteral("error"), errorText}});
            return;
        }
        replyText = content;
        emit changed();
        emit completed({{QStringLiteral("ok"), true}, {QStringLiteral("operation"), operation}, {QStringLiteral("text"), content}});
    });
}

void CapabilitiesHost::cancel() {
    if (commercial && proBusy) {
        commercial->cancel();
        proBusy = false;
    }
    if (activeReply) {
        auto *reply = activeReply.data();
        activeReply.clear();
        reply->disconnect(this);
        reply->abort();
        reply->deleteLater();
    }
    emit changed();
}
