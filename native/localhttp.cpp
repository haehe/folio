#include "vendor/httplib/httplib.h"
#include "localhttp.h"
#include <QJsonDocument>
#include <future>

struct LocalHttp::Server {
    httplib::Server http;
    std::thread listener;
    std::atomic<bool> closing{false};
};

LocalHttp::LocalHttp(std::function<LocalResponse(const LocalRequest &)> handle)
    :server(std::make_unique<Server>()){
    auto &http=server->http;
    http.new_task_queue=[] {return new httplib::ThreadPool(3,3,16);};
    http.set_read_timeout(3,0).set_write_timeout(3,0).set_keep_alive_max_count(1);
    http.set_payload_max_length(16*1024*1024);
#ifdef _WIN32
    http.set_socket_options([](socket_t sock){
        BOOL yes=TRUE;
        setsockopt(sock,SOL_SOCKET,SO_EXCLUSIVEADDRUSE,reinterpret_cast<char*>(&yes),sizeof yes);
    });
#endif
    http.set_default_headers({{"Cache-Control","no-store"},
        {"Access-Control-Allow-Headers","Content-Type, Authorization, X-Folio-Token"},
        {"Access-Control-Allow-Methods","GET, POST, OPTIONS"},{"Access-Control-Allow-Origin","*"}});
    auto route=[this,handle](const httplib::Request &r,httplib::Response &out){
        using M=LocalRequest::Method;
        LocalRequest req{r.method=="GET"?M::Get:r.method=="POST"?M::Post:r.method=="OPTIONS"?M::Options:M::Other,
            r.remote_addr=="127.0.0.1",QUrl::fromEncoded(QByteArray::fromStdString(r.target)),
            QByteArray::fromStdString(r.get_header_value("X-Folio-Token")),
            QByteArray::fromStdString(r.get_header_value("Authorization")),QByteArray::fromStdString(r.body)};
        // Only the owner thread reads the vault. Destroying the receiver cancels
        // queued work. Workers must be able to quit even while the GUI joins them.
        auto result=std::make_shared<std::promise<LocalResponse>>();
        auto pending=result->get_future();
        QMetaObject::invokeMethod(this,[handle,req=std::move(req),result](){
            result->set_value(handle(req));
        },Qt::QueuedConnection);
        while(pending.wait_for(std::chrono::milliseconds(10))!=std::future_status::ready){
            if(server->closing){out.status=503;return;}
        }
        auto response=pending.get();
        out.status=response.status;
        if(out.status!=204)
            out.set_content(QJsonDocument(response.json).toJson(QJsonDocument::Compact).toStdString(),"application/json");
    };
    http.Get(".*",route).Post(".*",route).Options(".*",route)
        .Put(".*",route).Delete(".*",route).Patch(".*",route);
}

int LocalHttp::listen(){
    auto &http=server->http;
    for(int port=17369;port<17389;++port){
        if(!http.bind_to_port("127.0.0.1",port)){
            http.stop(); // reset the failed-bind flag before trying another port
            continue;
        }
        server->listener=std::thread([&http]{http.listen_after_bind();});
        http.wait_until_ready();
        return http.is_running()?port:0;
    }
    return 0;
}

LocalHttp::~LocalHttp(){
    server->closing=true;
    server->http.stop();
    if(server->listener.joinable())server->listener.join();
}
