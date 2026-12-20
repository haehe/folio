#pragma once
#include <QObject>
#include <QVariant>
#include <memory>
class Author : public QObject {
    Q_OBJECT
    struct Runtime;
    std::unique_ptr<Runtime> runtime;
public:
    explicit Author(QObject *parent=nullptr);
    ~Author() override;
    Q_INVOKABLE QVariant run(const QString &name,const QVariantList &args);
    QByteArray check(const QByteArray &tests);
signals:
    void rejected(QString error);
};
