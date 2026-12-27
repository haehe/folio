#pragma once
#include <QQuickImageProvider>
#include <QLibrary>
#include <QFile>
#include <QJsonObject>
#include <QMutex>
#include <QMutexLocker>

class Pdf final : public QQuickImageProvider {
    using Handle=void*;
    QLibrary dll;
    QFile file;
    uchar *data=nullptr;
    Handle document=nullptr, page=nullptr;
    void (*init)()=nullptr;
    void (*destroy)()=nullptr;
    Handle (*openDoc)(const void*,size_t,const char*)=nullptr;
    void (*closeDoc)(Handle)=nullptr;
    int (*pages)(Handle)=nullptr;
    Handle (*loadPage)(Handle,int)=nullptr;
    void (*closePage)(Handle)=nullptr;
    float (*widthOf)(Handle)=nullptr;
    float (*heightOf)(Handle)=nullptr;
    Handle (*bitmap)(int,int,int,void*,int)=nullptr;
    void (*freeBitmap)(Handle)=nullptr;
    void (*render)(Handle,Handle,int,int,int,int,int,int)=nullptr;
    Handle (*textPage)(Handle)=nullptr;
    void (*freeText)(Handle)=nullptr;
    int (*bounded)(Handle,double,double,double,double,unsigned short*,int)=nullptr;
    int (*countChars)(Handle)=nullptr;
    int (*hitIndex)(Handle,double,double,double,double)=nullptr;
    int (*readRange)(Handle,int,int,unsigned short*)=nullptr;
    unsigned (*unicodeAt)(Handle,int)=nullptr;
    int (*charBox)(Handle,int,double*,double*,double*,double*)=nullptr;
    int (*charOrigin)(Handle,int,double*,double*)=nullptr;
    float (*charAngle)(Handle,int)=nullptr;
    double (*fontSize)(Handle,int)=nullptr;
    QString orderSelection(Handle layer, const QRectF &box, const QString &original) const;
    Handle (*findStart)(Handle,const unsigned short*,unsigned long,int)=nullptr;
    int (*findNext)(Handle)=nullptr;
    int (*resultIndex)(Handle)=nullptr;
    int (*matchLength)(Handle)=nullptr;
    void (*findClose)(Handle)=nullptr;
    int (*countRects)(Handle,int,int)=nullptr;
    int (*getRect)(Handle,int,double*,double*,double*,double*)=nullptr;
    Handle (*bmFirstChild)(Handle,Handle)=nullptr;
    Handle (*bmNextSibling)(Handle,Handle)=nullptr;
    unsigned long (*bmTitle)(Handle,void*,unsigned long)=nullptr;
    Handle (*bmDest)(Handle,Handle)=nullptr;
    int (*destPageIndex)(Handle,Handle)=nullptr;
    void clear();
public:
    int count=0, number=0;
    double ratio=1;
    Pdf();
    ~Pdf() override;
    bool open(QString path, int index);
    bool readable(const QString &path) const;
    double pageRatio(int n);
    QString selected(QRectF rect);
    QString extractPageText(int pageNumber = 0) const;
    QVariantList extractOutline(int maxItems = 80) const;
    QVariantMap selectRange(double x1,double y1,double x2,double y2);
    QVariantList matches(int n,const QString &query);
    QVariantMap locateQuote(int pageNumber, const QString &quote);
    QImage requestImage(const QString &, QSize *,const QSize &) override;
};

#include <QCache>
class MathLayout;
class Graphics final : public QQuickImageProvider {
    Q_OBJECT
    QJsonObject icons;
    QCache<QString,QSize> metrics{512};
    QCache<QString,QImage> imageCache{640};
    mutable QMutex cacheMutex;
    std::unique_ptr<MathLayout> typesetter;
public:
    Graphics();
    ~Graphics() override;
    Q_INVOKABLE QSize measure(QString latex);
    Q_INVOKABLE bool originalMath(QString latex);
    QImage requestImage(const QString &, QSize *,const QSize &) override;
};
