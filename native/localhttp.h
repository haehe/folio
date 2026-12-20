#pragma once
#include <QJsonObject>
#include <QUrl>
#include <functional>
#include <memory>

struct LocalRequest {
    enum class Method { Get, Post, Options, Other };
    Method method;
    bool loopback;
    QUrl url;
    QByteArray token, authorization, body;
};

struct LocalResponse {
    QJsonObject json;
    int status;
    LocalResponse(QJsonObject value, int code=200):json(std::move(value)),status(code){}
    explicit LocalResponse(int code):status(code){}
};

class LocalHttp final : public QObject {
    struct Server;
    std::unique_ptr<Server> server;
public:
    explicit LocalHttp(std::function<LocalResponse(const LocalRequest &)> handle);
    ~LocalHttp() override;
    int listen();
};
