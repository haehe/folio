#pragma once
#include "session.h"
#include "localhttp.h"
#include <memory>

class Gateway : public QObject {
    Q_OBJECT
    Q_PROPERTY(int port READ port NOTIFY stateChanged)
    Q_PROPERTY(QString token READ token NOTIFY stateChanged)
    Q_PROPERTY(bool editing MEMBER editing)
    Session &session;
    std::unique_ptr<LocalHttp> http;
    QByteArray secret;
    QList<folio::Json> asks;
    int bound=0;
    bool editing=false;
    LocalResponse handle(const LocalRequest &request);
public:
    explicit Gateway(Session &s):session(s){}
    int port() const {return bound;}
    QString token() const {return QString::fromLatin1(secret);}
    // Only a local caller may enqueue a request. HTTP clients read and acknowledge.
    Q_INVOKABLE QVariantMap enqueueAsk(QVariantMap payload);
    Q_INVOKABLE bool start();
    Q_INVOKABLE void rotate();
    Q_INVOKABLE QUrl extension() const;
    Q_INVOKABLE void stop();
signals:
    void stateChanged();
};
