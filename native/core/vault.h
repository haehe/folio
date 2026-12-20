#pragma once
#include <QDir>
#include <QJsonArray>
#include <QJsonObject>
#include <QMap>
#include <QStringList>

namespace folio {
using Json = QJsonObject;
using Files = QMap<QString,QByteArray>;

struct Part {
    QString id, segment, raw, title, body, tail;
    bool reference = false;
    void edit(QString newTitle, QString newBody);
    QStringList tags() const;
    QStringList names() const;
    void setTags(const QStringList &values);
    QString context() const;
    void setContext(QString text);
};
struct Document {
    QString key, title, header;
    QStringList order;
    bool conceptPage() const { return key.startsWith("concepts/"); }
};
struct Library {
    Json index;
    QMap<QString,Document> docs;
    QMap<QString,Part> parts;
    QMap<QString,QString> owners;
    QStringList order;
    static Library decode(const Files &files);
    Files encode() const;
    Json meta(QString category, QString id) const;
    void setMeta(QString category, QString id, Json value);
    QStringList stack(QString doc, QString id) const;
    void join(QString doc, QString moving, QString target, int slot);
    void split(QString doc, QString id);
    void move(QString doc, QString id, double x, double y, bool scatter);
    QString createDocument(QString title, bool isConcept);
    void rename(QString doc, QString title);
    void removeDocument(QString doc);
    void touchConcepts(QString pid);
    QString ensureSheet(QString name,QString sheet={});
    void setDerivations(QString pid,const QJsonArray &entries);
    void remove(QString doc, QString pid);
    QString reference(QString doc, QString sid);
    QString referenceConcept(QString doc,QString conceptId);
    QString documentOf(QString pid) const;
    void link(QString from, QString to);
    void connectCards(QString doc,QString from,QString to,QString kind,int line=-1,int sourceLine=-1);
    void disconnectCards(QString doc,QString a,QString b);
    void reviseLink(QString doc,QString a,QString b,QString kind,QString label,QString rowId={});
    void setFrame(QString doc,QString frame,QString title,QStringList members,QString command,double x=0,double y=0,QString color={});
    void layout(QString doc,bool scatter,double width,Json heights);
    QStringList readingOrder(QString doc,QSet<QString>* extras=nullptr) const;
    void setSlice(QString doc,QString pid,int line);
    void reanchor(QString segment,const QString &previous);
    QString importText(QString title,QString markdown);
    QString create(QString doc, QString title, QString body, QString kind, Json source = {});
    void update(QString doc, QString id, QString title, QString body);
    void formula(QString pid,QString asset,Json source);
    void changeFormula(QString doc,QString pid,QString attachment,QString latex);
    void stream(QString doc,bool enabled);
    void appendClip(QString doc,QString pid);
    void record(QString doc, QString id, QString action, QString target = {});
};
class Vault {
    QDir root;
    Files revision;
    Files readFiles(bool recovering=false) const;
    void recover();
public:
    QString recoveryInfo;
    explicit Vault(QString path): root(path) {}
    static void copy(const QString &from, const QString &to);
    static QString create(const QString &parent,QString name,QString bundle={},QString expected={},bool preview=false);
    QString exportBundle(QString parent) const;
    bool external() const;
    Library load();
    void save(const Library &before, const Library &after);
    QString asset(QString path) const;
    QString putPng(QByteArray data);
    QString importPdf(QString path);
    QString folder() const {return root.absolutePath();}
    QString exportNote(const Library &lib, QString doc, const QString &parent,const QJsonArray &chapters={}) const;
};
QString uid(QString prefix);
QString now();
Json lineAnchor(const QString &body,int line);
int formulaLine(const QString &body,const Json &attachment);
int resolveLine(const QString &body,const Json &anchor);
QString lineLabel(const QString &body,int line);
void require(bool condition, const QString &message);
}
