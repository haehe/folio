#pragma once
#include "session.h"
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QPointer>
#include <QTemporaryDir>
class Services:public QObject{
    Q_OBJECT
    static constexpr const char *kAppVersion = "1.0.0";
    Session &session;
    Author &rules;
    QNetworkAccessManager defaultNetwork;
    QNetworkAccessManager &net;
    QString outputDir,chosenAtStart;
    std::unique_ptr<QTemporaryDir> staging;
    QPointer<QNetworkReply> transfer;
    QString progress,release,checkedAt;
    QString m_lastProxy;
    QString m_updateState = "idle";
    double m_updatePercent = 0.0;
    QString m_updateStatus;
    QString m_downloadedFile;
    QString m_downloadedVersion;
    bool m_downloadingUpdate = false;
    QPointer<QNetworkReply> m_feedbackReply;
    QString m_feedbackState = "idle";
    QString m_feedbackStatus;
    QVariantMap info;
    bool mirror=false;
    void download(int index);
    QVariantMap pickUpdateAsset() const;
    Q_PROPERTY(bool busy READ busy NOTIFY changed)
    Q_PROPERTY(QString progress MEMBER progress NOTIFY changed)
    Q_PROPERTY(QString release MEMBER release NOTIFY changed)
    Q_PROPERTY(QString checkedAt MEMBER checkedAt NOTIFY changed)
    Q_PROPERTY(QVariantMap info MEMBER info NOTIFY changed)
    Q_PROPERTY(QString changelog READ changelog CONSTANT)
    Q_PROPERTY(bool worker READ worker CONSTANT)
    Q_PROPERTY(QString appVersion READ appVersion CONSTANT)
    Q_PROPERTY(bool installed READ installed CONSTANT)
    Q_PROPERTY(bool localTest READ localTest CONSTANT)
    Q_PROPERTY(QString updateState READ updateState NOTIFY changed)
    Q_PROPERTY(double updatePercent READ updatePercent NOTIFY changed)
    Q_PROPERTY(QString updateStatus READ updateStatus NOTIFY changed)
    Q_PROPERTY(QString downloadedFile READ downloadedFile NOTIFY changed)
    Q_PROPERTY(bool canAutoUpdate READ canAutoUpdate NOTIFY changed)
    Q_PROPERTY(QString updateAssetName READ updateAssetName NOTIFY changed)
    Q_PROPERTY(QString feedbackEndpoint READ feedbackEndpoint WRITE setFeedbackEndpoint NOTIFY changed)
    Q_PROPERTY(bool feedbackBusy READ feedbackBusy NOTIFY changed)
    Q_PROPERTY(QString feedbackState READ feedbackState NOTIFY changed)
    Q_PROPERTY(QString feedbackStatus READ feedbackStatus NOTIFY changed)
public:
    Services(Session &s,Author &a,QNetworkAccessManager *network=nullptr,QString destination={})
        :session(s),rules(a),net(network?*network:defaultNetwork),outputDir(destination){}
    ~Services()override;
    bool busy()const{return !transfer.isNull();}
    bool worker()const;
    QString appVersion()const{return QString::fromLatin1(kAppVersion);}
    bool installed()const;
    bool localTest()const;
    QString updateState()const{return m_updateState;}
    double updatePercent()const{return m_updatePercent;}
    QString updateStatus()const{return m_updateStatus;}
    QString downloadedFile()const{return m_downloadedFile;}
    bool canAutoUpdate()const{return !pickUpdateAsset().isEmpty();}
    QString updateAssetName()const{return pickUpdateAsset().value("name").toString();}
    QString feedbackEndpoint()const;
    void setFeedbackEndpoint(const QString &url);
    bool feedbackBusy()const{return !m_feedbackReply.isNull();}
    QString feedbackState()const{return m_feedbackState;}
    QString feedbackStatus()const{return m_feedbackStatus;}
    Q_INVOKABLE QVariantMap systemInfo()const;
    Q_INVOKABLE void copyImageToClipboard(QString filePath)const;
    Q_INVOKABLE void copyTextToClipboard(QString text)const;
    Q_INVOKABLE QUrl buildGitHubIssueUrl(QString category, QString message, QString contact, QVariantMap context, bool hasScreenshot)const;
    Q_INVOKABLE QString exportFeedbackReport(QString category, QString message, QString contact, QVariantMap context, QString screenshotPath)const;
    Q_INVOKABLE void submitFeedback(QString category, QString message, QString contact, QVariantMap context, QString screenshotPath);
    Q_INVOKABLE void resetFeedbackState();
    Q_INVOKABLE QUrl noticeFile(QString name)const;
    QString changelog()const;
    Q_INVOKABLE void check(bool preview,QString proxy);
    Q_INVOKABLE bool evaluate(QVariantList list,bool preview);
    Q_INVOKABLE QVariantMap inspectUpdate(QUrl localFile) const;
    Q_INVOKABLE void downloadUpdate(QString proxy = {});
    Q_INVOKABLE bool installDownloadedUpdate();
    Q_INVOKABLE void fetch(bool useMirror);
    Q_INVOKABLE void cancel();
signals:
    void changed();
    void updateAvailable(QString version);
};
