#include "author.h"
#include <QCoreApplication>
#include <QFile>
#include <QJsonDocument>
#include <QJsonObject>
#include <QElapsedTimer>
#include <QDebug>
int main(int argc,char **argv){
    QCoreApplication app(argc,argv);
    try{
        QElapsedTimer timer;timer.start();
        Author author;
        QObject::connect(&author,&Author::rejected,[](QString msg){qWarning()<<msg;});
        qInfo()<<"load ms"<<timer.restart()<<"IME candidates"<<author.run("count",{}).toInt();
        qInfo()<<"equivalence"<<author.run("checkDerivationEquivalence",{"x+x","2x","one-sided"})<<"ms"<<timer.restart();
        const QString inlineText="设 $x_1 = x$，其中 $x$ 是实数 // 假设";
        QVariantMap root{{"text",inlineText}};
        auto step=author.run("readStep",{root}).toMap();
        if(step["data"].toMap()["latex"]!="x_1 = x"||author.run("writeStep",{step}).toString()!=inlineText)return 3;
        const QString original="第一段\n\n\t+ 示例\n  - $$x+y$$ // 说明\n  - ∎ $$=z$$\n保留后文";
        auto rows=author.run("parseBody",{original,QVariantList{}});
        if(rows.toList().size()!=6||author.run("serialize",{rows}).toMap()["body"]!=original)return 4;
        if(author.run("count",{}).toInt()!=167)return 5;
        qInfo()<<"PASS inline prose, notes, multiple formulas, whitespace, markers and candidate count";
        auto pdf=author.run("clipSource",{"pdf",QVariantMap{{"page",6}},QVariantMap{{"text","节选"}}}).toMap();
        if(pdf["kind"]!="excerpt"||pdf["body"]!="节选"||pdf["source"].toMap()["page"]!=6)return 9;
        auto config=author.run("install",{true}).toMap();
        for(auto s:{"toolbar","contextMenu","command","panels","themes","snippets"})if(config[s].toList().size()!=1)return 6;
        auto custom=author.run("pluginRender",{"> 摘录"}).toMap();
        auto expansion=author.run("snippet",{"avg"}).toMap();
        if(custom["text"]!="摘录"||expansion["text"]!="\\bar{}"){qWarning()<<custom<<expansion;return 7;}
        auto after=author.run("install",{false}).toMap();
        if(!after["snippets"].toList().isEmpty()||!after["panels"].toList().isEmpty())return 8;
        qInfo()<<"PASS bundled plugin registration, renderer, snippet and disposal";
        QFile tests("out/editor-cases.js");
        if(!tests.open(QIODevice::ReadOnly))return 2;
        auto result=QJsonDocument::fromJson(author.check(tests.readAll())).object();
        qInfo().noquote()<<QJsonDocument(result).toJson();
        return result["passed"].toInt()>=167&&result["failed"].toVariant().toList().isEmpty()?0:1;
    }catch(std::exception &e){qCritical()<<e.what();return 1;}
}
