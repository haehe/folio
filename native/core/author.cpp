#include "author.h"
#include <QFile>
#include <QJsonDocument>
#include <QJsonArray>
#include <QDeadlineTimer>
#include <QScopeGuard>
#include <stdexcept>
#include <quickjs.h>

struct Author::Runtime {
    JSRuntime *rt=JS_NewRuntime();
    JSContext *ctx=nullptr;
    QDeadlineTimer deadline;
    Runtime(){
        if(!rt)throw std::bad_alloc();
        JS_SetMemoryLimit(rt,256*1024*1024);
        JS_SetMaxStackSize(rt,4*1024*1024);
        ctx=JS_NewContext(rt);
        if(!ctx){JS_FreeRuntime(rt);throw std::bad_alloc();}
        JS_SetInterruptHandler(rt,[](JSRuntime *,void *opaque)->int{
            return static_cast<Runtime*>(opaque)->deadline.hasExpired();
        },this);
    }
    ~Runtime(){JS_FreeContext(ctx);JS_FreeRuntime(rt);}
    QByteArray take(JSValue value){
        bool error=JS_IsException(value);
        if(error)value=JS_GetException(ctx);
        size_t size=0;
        auto chars=JS_ToCStringLen(ctx,&size,value);
        QByteArray data(chars,qsizetype(size));
        if(chars)JS_FreeCString(ctx,chars);
        JS_FreeValue(ctx,value);
        if(error)throw std::runtime_error(data.constData());
        return data;
    }
    void eval(const QByteArray &bytes,const char *name){
        deadline=QDeadlineTimer(30000);
        take(JS_Eval(ctx,bytes.constData(),size_t(bytes.size()),name,JS_EVAL_TYPE_GLOBAL));
    }
    JSValue get(const char *key){
        auto global=JS_GetGlobalObject(ctx);
        auto value=JS_GetPropertyStr(ctx,global,key);
        JS_FreeValue(ctx,global);
        return value;
    }
    QVariant call(const QByteArray &request){
        deadline=QDeadlineTimer(1800);
        auto f=get("folioDispatch");
        auto arg=JS_NewStringLen(ctx,request.constData(),size_t(request.size()));
        auto done=qScopeGuard([&]{JS_FreeValue(ctx,arg);JS_FreeValue(ctx,f);});
        auto data=take(JS_Call(ctx,f,JS_UNDEFINED,1,&arg));
        auto result=QJsonDocument::fromJson(data).array();
        if(result.size()!=1)throw std::runtime_error("Invalid operation result");
        return result.first().toVariant();
    }
};
Author::Author(QObject *parent):QObject(parent),runtime(std::make_unique<Runtime>()){
    QFile f(":/out/editor.js");
    if(!f.open(QIODevice::ReadOnly))throw std::runtime_error("缺少编辑器规则");
    runtime->eval(f.readAll(),"folio-0.7.js");
}
Author::~Author()=default;
QVariant Author::run(const QString &name,const QVariantList &args){
    try{
        auto request=QJsonDocument(QJsonArray{name,QJsonArray::fromVariantList(args)}).toJson(QJsonDocument::Compact);
        return runtime->call(request);
    }catch(std::exception &e){
        emit rejected("本次运算未完成，已保留原式。"+QString::fromUtf8(e.what()).left(100));
        return {};
    }
}
QByteArray Author::check(const QByteArray &tests){
    runtime->eval(tests,"0.7-cases.js");
    return runtime->take(runtime->get("caseResults"));
}
