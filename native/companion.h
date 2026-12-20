#pragma once
#include "session.h"
#include <QTcpServer>
#include <QTcpSocket>
#include <QPointer>

class Companion:public QObject {
    Q_OBJECT
    Q_PROPERTY(int port READ port NOTIFY changed)
    Q_PROPERTY(bool online READ online NOTIFY changed)
    Q_PROPERTY(QString request READ request NOTIFY changed)
    Q_PROPERTY(bool share READ share WRITE sharing NOTIFY changed)
    Q_PROPERTY(QString directory MEMBER dir CONSTANT)
    Q_PROPERTY(QStringList clients READ clients NOTIFY changed)
    using Json=folio::Json;
    Session &session;
    QTcpServer listener;
    struct Peer{
        QString client,name,timerId,timerType;
        bool auth=false;
    };
    QList<QTcpSocket*> pairing;
    QMap<QTcpSocket*,Peer> peers;
    QMap<QString,QString> recent;
    QMap<QString,QList<QByteArray>> completed; // Per authenticated client across reconnects, only within this library session.
    QString dir,serverId;
    bool sharingEnabled=false,quiet=false;
    QTimer debounce,pulse;
    qint64 started=0,touch=0,sent=0;
    bool idle=false;
    bool eventFilter(QObject *,QEvent *)override;
    void readFrame(QTcpSocket*,Json);
    void send(QTcpSocket*,QString type,Json data,QString kind="event",QString reply={});
    void discover();
    Json permissions() const;
    void save(QString name,Json data);
public:
    explicit Companion(Session&,QString directory={});
    ~Companion() override;
    QString vaultId()const;
    static QString wakeup(const QStringList &args,QVariantMap &request);
    int port()const{return listener.isListening()?listener.serverPort():0;}
    bool online()const;
    QString request()const;
    bool share()const{return sharingEnabled;}
    QStringList clients()const;
    void sharing(bool);
    Q_INVOKABLE void revoke(QString id);
    Q_INVOKABLE void enable(bool on);
    Q_INVOKABLE void pair(bool yes);
    Q_INVOKABLE void push();
    Q_INVOKABLE void event(QString type,QVariantMap data);
signals:
    void changed();
    void incoming(QString type,QVariantMap data);
};
