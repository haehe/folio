#pragma once
#include <QCache>
#include <QDeadlineTimer>
#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QFontMetrics>
#include <QPainter>
#include <QPainterPath>
#include <QRawFont>
#include <QScopeGuard>
#include <QSvgRenderer>
#include <quickjs.h>

// Resource-only JS engine. No filesystem, network, DOM, or evaluation of note
// text. Raw strings are passed as values to KaTeX's parser with trust disabled.
class MathLayout final {
    JSRuntime *rt=nullptr;
    JSContext *ctx=nullptr;
    JSValue render=JS_UNDEFINED;
    JSValue svgRender=JS_UNDEFINED;
    QCache<QString,QByteArray> svgCache{4096};
    bool triedSvg=false;
    QDeadlineTimer deadline;
    QCache<QString,QJsonArray> cache{24000};
    QHash<QString,QRawFont> fonts;
    static QByteArray resource(const QString &name){
        QFile file(name);
        return file.open(QIODevice::ReadOnly)?file.readAll():QByteArray();
    }
    bool eval(const QByteArray &src){
        if(src.isEmpty())return false;
        auto result=JS_Eval(ctx,src.constData(),src.size(),"math.js",JS_EVAL_TYPE_GLOBAL);
        if(JS_IsException(result)){JS_FreeValue(ctx,JS_GetException(ctx));return false;}
        JS_FreeValue(ctx,result);
        return true;
    }
    QJsonArray layout(const QString &s,bool display){
        if(!ctx||!JS_IsFunction(ctx,render))return {};
        const auto key=(display?QString("d"):QString("i"))+s;
        if(auto saved=cache.object(key))return *saved;
        deadline=QDeadlineTimer(120);
        const auto bytes=s.toUtf8();
        JSValue args[]={JS_NewStringLen(ctx,bytes.constData(),bytes.size()),JS_NewBool(ctx,display)};
        auto value=JS_Call(ctx,render,JS_UNDEFINED,2,args);
        JS_FreeValue(ctx,args[0]);
        JS_FreeValue(ctx,args[1]);
        QJsonArray parsed;
        if(JS_IsException(value))JS_FreeValue(ctx,JS_GetException(ctx));
        else{
            size_t len=0;
            if(auto data=JS_ToCStringLen(ctx,&len,value)){
                if(len<800000)parsed=QJsonDocument::fromJson(QByteArray::fromRawData(data,qsizetype(len))).array();
                JS_FreeCString(ctx,data);
            }
            JS_FreeValue(ctx,value);
        }
        cache.insert(key,new QJsonArray(parsed),qMax(1,parsed.size()==4?int(parsed.at(3).toArray().size()):1)+int(s.size()/10));
        return parsed;
    }
    // Invalid expressions keep the fixed 420x54 slot but paint the raw source
    // in red (#cc0000), mirroring KaTeX's .katex-error in the web editor.
public:
    static QImage errorImage(const QString &source){
        QImage image(420,54,QImage::Format_ARGB32_Premultiplied);
        image.fill(Qt::transparent);
        QPainter painter(&image);
        painter.setRenderHint(QPainter::TextAntialiasing);
        QFont font("Cambria");
        font.setPixelSize(26);
        painter.setFont(font);
        painter.setPen(QColor("#cc0000"));
        QString text=source.simplified();
        if(text.isEmpty()||text.size()>2000)text=QStringLiteral("请检查 LaTeX 表达式");
        const QFontMetrics metrics(font);
        painter.drawText(image.rect(),Qt::AlignCenter,metrics.elidedText(text,Qt::ElideRight,404));
        painter.end();
        return image;
    }
    // Parse failure reported by KaTeX itself: paint the raw source in red.
    QImage drawError(const QString &s,bool display){
        const auto data=layout(s,display);
        if(data.size()!=1||data.at(0).toString()!="error")return {};
        return errorImage(s);
    }
    MathLayout(){
        rt=JS_NewRuntime();
        if(!rt)return;
        JS_SetMemoryLimit(rt,48*1024*1024);
        JS_SetMaxStackSize(rt,2*1024*1024);
        ctx=JS_NewContext(rt);
        if(!ctx)return;
        JS_SetInterruptHandler(rt,[](JSRuntime*,void *opaque)->int{
            return static_cast<MathLayout*>(opaque)->deadline.hasExpired();
        },this);
        deadline=QDeadlineTimer(2500);
        if(!eval(resource(":/tex/dist/katex.min.js"))||
           !eval(resource(":/tex/src/fontMetricsData.js").replace("export default","globalThis.folioMetrics="))||
           !eval(resource(":/qml/MathLayout.js")))return;
        auto global=JS_GetGlobalObject(ctx);
        render=JS_GetPropertyStr(ctx,global,"typeset");
        JS_FreeValue(ctx,global);
    }
    ~MathLayout(){
        if(ctx){JS_FreeValue(ctx,svgRender);JS_FreeValue(ctx,render);JS_FreeContext(ctx);}
        if(rt)JS_FreeRuntime(rt);
    }
    Q_DISABLE_COPY_MOVE(MathLayout)
    // Only load the secondary typesetter for a structure the fast path
    // cannot paint. Cache vector output across light/dark themes.
    QImage drawComplex(const QString &s,const QColor &color,bool display){
        if(!ctx)return {};
        if(!triedSvg){
            triedSvg=true;
            deadline=QDeadlineTimer(2500);
            if(!eval(resource(":/vendor/mathjax/svg.js")))return {};
            auto global=JS_GetGlobalObject(ctx);
            svgRender=JS_GetPropertyStr(ctx,global,"folioSvg");
            JS_FreeValue(ctx,global);
        }
        if(!JS_IsFunction(ctx,svgRender))return {};
        auto key=(display?QString("d"):QString("i"))+s;
        QByteArray svg;
        if(auto saved=svgCache.object(key))svg=*saved;
        else{
            deadline=QDeadlineTimer(300);
            const auto bytes=s.toUtf8();
            JSValue args[]={JS_NewStringLen(ctx,bytes.constData(),bytes.size()),JS_NewBool(ctx,display)};
            auto result=JS_Call(ctx,svgRender,JS_UNDEFINED,2,args);
            JS_FreeValue(ctx,args[0]);JS_FreeValue(ctx,args[1]);
            if(JS_IsException(result))JS_FreeValue(ctx,JS_GetException(ctx));
            else{
                size_t length=0;
                if(auto data=JS_ToCStringLen(ctx,&length,result)){
                    if(length<=1200000)svg=QByteArray(data,qsizetype(length));
                    JS_FreeCString(ctx,data);
                }
                JS_FreeValue(ctx,result);
            }
            svgCache.insert(key,new QByteArray(svg),1+int((svg.size()+key.size()*2)/1024));
        }
        if(svg.isEmpty())return {};
        QSvgRenderer renderer;
        if(!renderer.load(svg.replace("currentColor",color.name().toLatin1())))return {};
        const auto box=renderer.viewBoxF();
        const auto w=box.width()*.04,h=box.height()*.04;
        if(!(w>0&&h>0&&w<8192&&h<2500&&w*h<3600000))return {};
        QImage image(qCeil(w)+6,qCeil(h)+6,QImage::Format_ARGB32_Premultiplied);
        image.fill(Qt::transparent);
        QPainter painter(&image);
        renderer.render(&painter,QRectF(3,3,w,h));
        painter.end();
        return image;
    }
    QImage draw(const QString &s,const QColor &color,bool display){
        const auto data=layout(s,display);
        if(data.size()!=4)return {};
        constexpr qreal em=40.0;
        const auto width=data[0].toDouble()*em,rise=data[1].toDouble()*em,depth=data[2].toDouble()*em;
        if(!(width>0&&width<8192&&rise>0&&rise+depth>0&&rise+depth<2500&&width*(rise+depth)<3600000))return {};
        const auto ops=data[3].toArray();
        if(ops.isEmpty())return {};
        QImage image(qCeil(width)+4,qCeil(rise+depth)+4,QImage::Format_ARGB32_Premultiplied);
        image.fill(Qt::transparent);
        QPainter painter(&image);
        painter.setRenderHint(QPainter::Antialiasing);
        painter.translate(2,rise+2);
        painter.scale(em,em);
        for(const auto &op:ops){
            const auto command=op.toArray();
            if(command.size()<5)return {};
            const double x=command[0].toDouble(),y=command[1].toDouble(),weight=command[2].toDouble();
            const auto face=command[3].toString();
            if(face=="line"){
                painter.fillRect(QRectF(x,y-weight,command[4].toDouble(),weight),color);
            }else if(face=="box"){
                const auto height=command.at(5).toDouble();
                painter.setPen(QPen(color,weight,Qt::SolidLine,Qt::SquareCap,Qt::MiterJoin));
                painter.drawRect(QRectF(x+weight/2,y-height+weight/2,command[4].toDouble()-weight,height-weight));
            }else{
                if(!fonts.contains(face)){
                    const auto blob=resource(":/tex/dist/fonts/KaTeX_"+face+".ttf");
                    if(blob.isEmpty())return {};
                    fonts.insert(face,QRawFont(blob,1000,QFont::PreferNoHinting));
                }
                const auto &font=fonts[face];
                if(!font.isValid())return {};
                const auto ids=font.glyphIndexesForString(command[4].toString());
                if(ids.isEmpty()||!ids[0])return {};
                painter.save();
                painter.translate(x,y);
                painter.scale(weight/1000,weight/1000);
                painter.fillPath(font.pathForGlyph(ids[0]),color);
                painter.restore();
            }
        }
        painter.end();
        return image;
    }
};
