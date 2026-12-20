#pragma once
#include "session.h"
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QPointer>
#include <QTemporaryDir>
class Services:public QObject{
    Q_OBJECT
    Session &session;
    Author &rules;
    QNetworkAccessManager defaultNetwork;
    QNetworkAccessManager &net;
    QString outputDir,chosenAtStart;
    std::unique_ptr<QTemporaryDir> staging;
    QPointer<QNetworkReply> transfer;
    QString progress,release,checkedAt;
    QVariantMap info;
    bool mirror=false;
    void download(int index);
    Q_PROPERTY(bool busy READ busy NOTIFY changed)
    Q_PROPERTY(QString progress MEMBER progress NOTIFY changed)
    Q_PROPERTY(QString release MEMBER release NOTIFY changed)
    Q_PROPERTY(QString checkedAt MEMBER checkedAt NOTIFY changed)
    Q_PROPERTY(QVariantMap info MEMBER info NOTIFY changed)
    Q_PROPERTY(QString changelog READ changelog CONSTANT)
    Q_PROPERTY(bool worker READ worker CONSTANT)
public:
    Services(Session &s,Author &a,QNetworkAccessManager *network=nullptr,QString destination={})
        :session(s),rules(a),net(network?*network:defaultNetwork),outputDir(destination){}
    ~Services()override;
    bool busy()const{return !transfer.isNull();}
    bool worker()const;
    Q_INVOKABLE QUrl noticeFile(QString name)const;
    QString changelog()const;
    Q_INVOKABLE void check(bool preview,QString proxy);
    Q_INVOKABLE bool evaluate(QVariantList list,bool preview);
    Q_INVOKABLE QVariantMap inspectUpdate(QUrl localFile) const;
    Q_INVOKABLE void fetch(bool useMirror);
    Q_INVOKABLE void cancel(){if(transfer)transfer->abort();}
signals:
    void changed();
};
