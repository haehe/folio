#pragma once
#include "core/capabilities.h"
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QObject>
#include <QPointer>
#include <QUrl>
#include <QVariantMap>
#include <memory>

class CapabilitiesHost final : public QObject {
    Q_OBJECT
    Q_PROPERTY(QString edition READ edition CONSTANT)
    Q_PROPERTY(bool proEnabled READ proEnabled CONSTANT)
    Q_PROPERTY(QVariantMap flags READ flags NOTIFY changed)
    Q_PROPERTY(bool busy READ busy NOTIFY changed)
    Q_PROPERTY(QString lastReply READ lastReply NOTIFY changed)
    Q_PROPERTY(QString lastError READ lastError NOTIFY changed)
    Q_PROPERTY(QVariantMap byokConfig READ byokConfig NOTIFY changed)

    std::unique_ptr<folio::Provider> commercial;
    QNetworkAccessManager net;
    QPointer<QNetworkReply> activeReply;
    bool ocrAvailable=false;
    bool proBusy=false;
    QString replyText;
    QString errorText;

    void runByok(const QString &operation, const QJsonObject &selection);

public:
    explicit CapabilitiesHost(bool hasOcr, QObject *parent=nullptr);
    ~CapabilitiesHost() override;

    QString edition() const;
    bool proEnabled() const { return static_cast<bool>(commercial); }
    QVariantMap flags() const;
    bool busy() const { return proBusy || !activeReply.isNull(); }
    QString lastReply() const { return replyText; }
    QString lastError() const { return errorText; }
    QVariantMap byokConfig() const;

    Q_INVOKABLE QUrl slotSource(const QString &slotName) const;
    Q_INVOKABLE bool saveByokConfig(const QString &baseUrl, const QString &apiKey, const QString &model);
    Q_INVOKABLE void run(const QString &operation, const QVariantMap &selection);
    Q_INVOKABLE void cancel();

signals:
    void changed();
    void completed(QVariantMap payload);
};
