#include "render.h"
#include <QCoreApplication>
#include <QJsonDocument>
#include <QPainter>
#include <QRegularExpression>
#include <QSvgRenderer>
#include <QUrl>
#include <QScopeGuard>
#include <algorithm>
#include "mathlayout.h"
#include <cmath>

static QString local(QString name){return QCoreApplication::applicationDirPath()+"/"+name;}
Pdf::Pdf():QQuickImageProvider(Image),dll(local("pdfium")){
    // Resolve only the PDFium C ABI. Notes continue to work without the optional DLL.
#define API(member,name) member=reinterpret_cast<decltype(member)>(dll.resolve("FPDF" name)); if(!member)return
    API(destroy,"_DestroyLibrary");
    API(openDoc,"_LoadMemDocument64");
    API(closeDoc,"_CloseDocument");
    API(pages,"_GetPageCount");
    API(loadPage,"_LoadPage");
    API(closePage,"_ClosePage");
    API(widthOf,"_GetPageWidthF");
    API(heightOf,"_GetPageHeightF");
    API(bitmap,"Bitmap_CreateEx");
    API(freeBitmap,"Bitmap_Destroy");
    API(render,"_RenderPageBitmap");
    API(textPage,"Text_LoadPage");
    API(freeText,"Text_ClosePage");
    API(bounded,"Text_GetBoundedText");
    API(countChars,"Text_CountChars");
    API(hitIndex,"Text_GetCharIndexAtPos");
    API(readRange,"Text_GetText");
    API(unicodeAt,"Text_GetUnicode");
    API(charBox,"Text_GetCharBox");
    API(charOrigin,"Text_GetCharOrigin");
    API(charAngle,"Text_GetCharAngle");
    API(fontSize,"Text_GetFontSize");
    API(findStart,"Text_FindStart");
    API(findNext,"Text_FindNext");
    API(resultIndex,"Text_GetSchResultIndex");
    API(matchLength,"Text_GetSchCount");
    API(findClose,"Text_FindClose");
    API(countRects,"Text_CountRects");
    API(getRect,"Text_GetRect");
    bmFirstChild=reinterpret_cast<decltype(bmFirstChild)>(dll.resolve("FPDFBookmark_GetFirstChild"));
    bmNextSibling=reinterpret_cast<decltype(bmNextSibling)>(dll.resolve("FPDFBookmark_GetNextSibling"));
    bmTitle=reinterpret_cast<decltype(bmTitle)>(dll.resolve("FPDFBookmark_GetTitle"));
    bmDest=reinterpret_cast<decltype(bmDest)>(dll.resolve("FPDFBookmark_GetDest"));
    destPageIndex=reinterpret_cast<decltype(destPageIndex)>(dll.resolve("FPDFDest_GetDestPageIndex"));
    API(init,"_InitLibrary");
#undef API
    init();
}
void Pdf::clear(){
    if(page) closePage(page);
    if(document) closeDoc(document);
    if(data) file.unmap(data);
    file.close();
    data=nullptr;page=nullptr;document=nullptr;count=number=0;ratio=1;
}
Pdf::~Pdf(){clear(); if(init)destroy();}
bool Pdf::readable(const QString &path) const {
    QFile source(path);
    if(!init||!source.open(QFile::ReadOnly)||!source.size())return false;
    auto bytes=source.map(0,source.size());
    if(!bytes)return false;
    auto doc=openDoc(bytes,source.size(),nullptr);
    bool ok=false;
    if(doc){
        if(auto first=pages(doc)>0?loadPage(doc,0):nullptr){
            ok=widthOf(first)>0&&heightOf(first)>0;
            closePage(first);
        }
        closeDoc(doc);
    }
    source.unmap(bytes);
    return ok;
}
bool Pdf::open(QString path,int index){
    if(!init)return false;
    if(!document || path!=file.fileName()){
        clear();
        file.setFileName(path);
        if(path.isEmpty() || !file.open(QFile::ReadOnly)) return false;
        data=file.map(0,file.size());
        if(!data || !(document=openDoc(data,file.size(),nullptr)))return false;
        count=pages(document);
    }
    if(count<=0)return false;
    index=qBound(1,index,count);
    if(page && number==index)return true;
    if(page)closePage(page);
    page=loadPage(document,index-1);
    number=page?index:0;
    if(!page || widthOf(page)<=0 || heightOf(page)<=0)return false;
    ratio=heightOf(page)/widthOf(page);
    return true;
}
double Pdf::pageRatio(int n){
    if(!document||n<1||n>count||n==number)return ratio;
    auto p=loadPage(document,n-1);
    if(!p)return ratio;
    double r=widthOf(p)>0?heightOf(p)/widthOf(p):1;
    closePage(p);
    return qIsFinite(r)&&r>0&&r<100?r:1;
}
QImage Pdf::requestImage(const QString &key, QSize *size,const QSize &requested){
    if(!page)return {};
    auto n=key.section('/',1,1).toInt();
    bool extra=n>0&&n!=number;
    if(n>count)return {};
    auto p=extra?loadPage(document,n-1):page;
    if(!p)return {};
    auto done=qScopeGuard([&]{if(extra)closePage(p);});
    double r=widthOf(p)>0?heightOf(p)/widthOf(p):0;
    int w=qBound(128,requested.width(),4096);
    if(!qIsFinite(r)||r<=0||r>100)return {};
    w=qMin(w,int(6000/r));
    const int h=qRound(w*r);
    QImage img(w,h,QImage::Format_RGB32);
    if(img.isNull())return {};
    img.fill(Qt::white);
    auto target=bitmap(w,h,3,img.bits(),int(img.bytesPerLine()));
    if(!target)return {};
    render(target,p,0,0,w,h,0,1);
    freeBitmap(target);
    *size=img.size();
    return img;
}
// Some PDFs paint inline math after the paragraph. Only reorder when the boxes
// account for the exact same characters as PDFium's bounded selection.
QString Pdf::orderSelection(Handle layer, const QRectF &box, const QString &original) const {
    const int count=countChars(layer);
    if(count<=0 || count>50000 || original.size()>8192 || !original.contains('\n')) return original;
    struct Glyph { double x, y, left, right, em; QChar value; };
    QVector<Glyph> glyphs;
    QString plain;
    for(int i=0;i<count;i++){
        const auto code=unicodeAt(layer,i);
        if(!code || QChar::isSpace(code))continue;
        double l,r,b,t;
        if(!charBox(layer,i,&l,&r,&b,&t) || l>=box.right() || r<=box.left()
            || b>=box.bottom() || t<=box.top())continue;
        // Rotated, bidirectional and combining text need the native layout order.
        if(code>0xffff || qAbs(charAngle(layer,i))>.001f || QChar::combiningClass(code)
            || QChar::direction(code)==QChar::DirR || QChar::direction(code)==QChar::DirAL)return original;
        double x,y,em=fontSize(layer,i);
        if(!charOrigin(layer,i,&x,&y) || !qIsFinite(x) || !qIsFinite(y)
            || !qIsFinite(l) || !qIsFinite(r) || !qIsFinite(em) || em<=0)return original;
        glyphs.append({x,y,l,r,em,QChar(ushort(code))});
        plain+=glyphs.last().value;
    }
    if(glyphs.isEmpty() || plain!=original.simplified().remove(' '))return original;
    std::stable_sort(glyphs.begin(),glyphs.end(),[](auto a,auto b){return a.y>b.y;});
    QString result;
    for(auto row=glyphs.begin();row!=glyphs.end();){
        auto end=row+1;
        while(end!=glyphs.end() && row->y-end->y<.17*row->em)++end;
        if(end!=glyphs.end() && row->y-end->y<.55*row->em)return original;
        std::stable_sort(row,end,[](auto a,auto b){return a.x<b.x;});
        if(!result.isEmpty())result+='\n';
        for(auto i=row;i!=end;++i){
            if(i!=row){
                const double gap=(i->left-(i-1)->right)/qMin(i->em,(i-1)->em);
                if(gap>1.6 || gap<-.45)return original; // columns or overlaid text
                if(gap>.19)result+=' ';
            }
            result+=i->value;
        }
        row=end;
    }
    return result.simplified().remove(' ')==plain ? original : result;
}
QString Pdf::selected(QRectF r){
    if(!page)return {};
    r=r.normalized().intersected({0,0,1,1});
    auto layer=textPage(page);
    if(!layer)return {};
    auto get=[&](unsigned short *out,int len){
        return bounded(layer,r.left()*widthOf(page),(1-r.top())*heightOf(page),
                       r.right()*widthOf(page),(1-r.bottom())*heightOf(page),out,len);
    };
    int n=get(nullptr,0);
    QString text;
    if(n>0 && n<2000000){
        QVector<unsigned short> buf(n+1);
        get(buf.data(),n+1);
        text=QString::fromUtf16(reinterpret_cast<const char16_t*>(buf.data()),n).trimmed();
        text=orderSelection(layer,{r.left()*widthOf(page),(1-r.bottom())*heightOf(page),
                                  r.width()*widthOf(page),r.height()*heightOf(page)},text);
    }
    freeText(layer);
    return text;
}
QVariantList Pdf::extractOutline(int maxItems) const {
    QVariantList out;
    if (!document || !bmFirstChild || !bmNextSibling || !bmTitle || !bmDest || !destPageIndex || maxItems <= 0) {
        return out;
    }
    auto readTitle = [&](Handle bm) -> QString {
        const unsigned long bytes = bmTitle(bm, nullptr, 0);
        if (bytes < 4) return {};
        QVector<ushort> buf(static_cast<int>(bytes / 2 + 1), 0);
        bmTitle(bm, buf.data(), bytes);
        return QString::fromUtf16(reinterpret_cast<const char16_t *>(buf.data())).trimmed();
    };
    std::function<void(Handle, int)> walk = [&](Handle node, int level) {
        int guard = 0;
        while (node && out.size() < maxItems && ++guard < 500) {
            const QString title = readTitle(node);
            int pageIdx = -1;
            if (Handle dest = bmDest(document, node)) {
                pageIdx = destPageIndex(document, dest);
            }
            if (!title.isEmpty()) {
                out.append(QVariantMap{
                    {"level", level},
                    {"title", title},
                    {"page", pageIdx >= 0 ? pageIdx + 1 : 0}
                });
            }
            if (level < 4 && out.size() < maxItems) {
                if (Handle child = bmFirstChild(document, node)) walk(child, level + 1);
            }
            node = bmNextSibling(document, node);
        }
    };
    if (Handle root = bmFirstChild(document, nullptr)) walk(root, 0);
    return out;
}

QString Pdf::extractPageText(int pageNumber) const {
    if (!document || count <= 0) return {};
    const int targetNum = pageNumber <= 0 ? number : pageNumber;
    if (targetNum < 1 || targetNum > count) return {};
    const bool temporary = (targetNum != number || !page);
    Handle target = temporary ? loadPage(document, targetNum - 1) : page;
    if (!target) return {};
    auto done = qScopeGuard([&] { if (temporary) closePage(target); });
    auto layer = textPage(target);
    if (!layer) return {};
    auto freeLayer = qScopeGuard([&] { freeText(layer); });
    const int chars = countChars(layer);
    if (chars <= 0) return {};
    const int len = qMin(chars, 60000);
    QVector<unsigned short> buf(len * 2 + 2);
    const int n = readRange(layer, 0, len, buf.data());
    if (n <= 1 || n > buf.size()) return {};
    return QString::fromUtf16(reinterpret_cast<const char16_t *>(buf.data()), n - 1)
        .replace(QStringLiteral("\r\n"), QStringLiteral("\n"))
        .trimmed();
}
QVariantMap Pdf::selectRange(double x1,double y1,double x2,double y2){
    if(!page)return {};
    auto layer=textPage(page);
    if(!layer)return {};
    auto clean=qScopeGuard([&]{freeText(layer);});
    double w=widthOf(page),h=heightOf(page);
    auto hitAt=[&](double px,double py){
        int idx=hitIndex(layer,px,py,4,5);
        if(idx<0)idx=hitIndex(layer,px,py,18,10);
        if(idx<0)idx=hitIndex(layer,px,py,80,14);
        return idx;
    };
    auto a=hitAt(x1*w,(1-y1)*h),b=hitAt(x2*w,(1-y2)*h);
    if(a<0||b<0)return {};
    if(a>b)std::swap(a,b);
    const int length=b-a+1;
    if(length>2000000)return {};
    QVector<unsigned short> chars(length*2+2);
    int n=readRange(layer,a,length,chars.data());
    if(n<=1||n>chars.size())return {};
    auto text=QString::fromUtf16(reinterpret_cast<const char16_t*>(chars.data()),n-1).replace("\r\n","\n").trimmed();
    int boxes=countRects(layer,a,length);
    QVariantList lines;
    QRectF bounds;
    for(int i=0;i<boxes;i++){
        double l,t,r,base;
        if(!getRect(layer,i,&l,&t,&r,&base))continue;
        auto rect=QRectF(l/w,1-t/h,(r-l)/w,(t-base)/h).normalized().intersected({0,0,1,1});
        if(rect.isEmpty())continue;
        lines.append(QVariant(QVariantList{rect.x(),rect.y(),rect.width(),rect.height()}));bounds|=rect;
    }
    if(text.isEmpty()||bounds.isEmpty())return {};
    return {{"text",text},{"lines",lines},{"rect",QVariantList{bounds.x(),bounds.y(),bounds.width(),bounds.height()}}};
}
QVariantList Pdf::matches(int n,const QString &query){
    QVariantList hits;
    if(!document||n<1||n>count||query.isEmpty()||query.size()>300)return hits;
    auto other=loadPage(document,n-1);
    if(!other)return hits;
    auto layer=textPage(other);
    double w=widthOf(other),h=heightOf(other);
    if(layer&&w>0&&h>0){
        auto search=findStart(layer,query.utf16(),0,0);
        while(search&&hits.size()<1000&&findNext(search)){
            int boxes=countRects(layer,resultIndex(search),matchLength(search));
            QVariantList lines;
            for(int i=0;i<boxes;i++){
                double x1,y1,x2,y2;
                if(getRect(layer,i,&x1,&y1,&x2,&y2))
                    lines.append(QVariant(QVariantList{x1/w,1-y1/h,(x2-x1)/w,(y1-y2)/h}));
            }
            if(!lines.isEmpty())hits.append(QVariant(lines));
        }
        if(search)findClose(search);
    }
    if(layer)freeText(layer);
    closePage(other);
    return hits;
}
QVariantMap Pdf::locateQuote(int pageNumber, const QString &quote) {
    QVariantMap miss{{"found", false}, {"page", pageNumber}};
    if (!document || pageNumber < 1 || pageNumber > count || !findStart || !findNext || !resultIndex || !matchLength || !findClose)
        return miss;
    QString raw = quote.trimmed();
    if (raw.size() < 3) return miss;

    auto other = loadPage(document, pageNumber - 1);
    if (!other) return miss;
    auto layer = textPage(other);
    double w = widthOf(other), h = heightOf(other);
    auto cleanup = qScopeGuard([&] {
        if (layer) freeText(layer);
        closePage(other);
    });
    if (!layer || w <= 0 || h <= 0) return miss;

    auto searchFirst = [&](const QString &needle) -> QPair<QVariantList, QRectF> {
        const QString s = needle.trimmed();
        if (s.size() < 3 || s.size() > 300) return {};
        auto search = findStart(layer, s.utf16(), 0, 0);
        if (!search) return {};
        auto doneS = qScopeGuard([&] { findClose(search); });
        if (!findNext(search)) return {};
        const int idx = resultIndex(search);
        const int len = matchLength(search);
        const int boxes = countRects(layer, idx, len);
        QVariantList lines;
        QRectF bounds;
        for (int i = 0; i < boxes; ++i) {
            double x1 = 0, y1 = 0, x2 = 0, y2 = 0;
            if (!getRect(layer, i, &x1, &y1, &x2, &y2)) continue;
            const QRectF r = QRectF(x1 / w, 1.0 - y1 / h, (x2 - x1) / w, (y1 - y2) / h).normalized().intersected({0, 0, 1, 1});
            if (r.isEmpty()) continue;
            lines.append(QVariant(QVariantList{r.x(), r.y(), r.width(), r.height()}));
            bounds |= r;
        }
        return {lines, bounds};
    };

    auto finishHit = [&](const QVariantList &lines, const QRectF &bounds) -> QVariantMap {
        return {
            {"found", true},
            {"page", pageNumber},
            {"boxes", lines},
            {"rect", QVariantList{bounds.x(), bounds.y(), bounds.width(), bounds.height()}}
        };
    };

    // Stage 1: Exact quote match.
    {
        auto h1 = searchFirst(raw);
        if (!h1.first.isEmpty()) return finishHit(h1.first, h1.second);
    }

    // Stage 2: Normalize whitespace, curly quotes, surrounding brackets / leading bullets.
    QString norm = raw;
    norm.replace(QChar(0x201C), QLatin1Char('"')).replace(QChar(0x201D), QLatin1Char('"'));
    norm.replace(QChar(0x2018), QLatin1Char('\'')).replace(QChar(0x2019), QLatin1Char('\''));
    norm.replace(QRegularExpression(R"(^\s*(?:[-*+•]\s*)+)"), QString());
    norm.replace(QRegularExpression(R"(^[\s"'`“”‘’\[\(]+|[\s"'`“”‘’\]\)]+$)"), QString());
    norm = norm.simplified();
    if (norm.size() >= 3 && norm != raw) {
        auto h2 = searchFirst(norm);
        if (!h2.first.isEmpty()) return finishHit(h2.first, h2.second);
    }

    // Stage 3: Sliding word-window (Latin) and char-window (CJK) anchor fallback.
    const QStringList words = norm.split(QLatin1Char(' '), Qt::SkipEmptyParts);
    if (words.size() >= 3) {
        QPair<QVariantList, QRectF> bestStart;
        QPair<QVariantList, QRectF> bestEnd;
        for (int winLen : {6, 4, 3}) {
            if (words.size() < winLen) continue;
            if (bestStart.first.isEmpty()) {
                for (int start = 0; start <= std::min<int>(2, words.size() - winLen); ++start) {
                    const QString chunk = words.mid(start, winLen).join(QLatin1Char(' '));
                    auto hit = searchFirst(chunk);
                    if (!hit.first.isEmpty()) { bestStart = hit; break; }
                }
            }
            if (bestEnd.first.isEmpty() && words.size() > winLen + 1) {
                const QString tailChunk = words.mid(words.size() - winLen, winLen).join(QLatin1Char(' '));
                auto hit = searchFirst(tailChunk);
                if (!hit.first.isEmpty()) bestEnd = hit;
            }
            if (!bestStart.first.isEmpty()) break;
        }
        if (!bestStart.first.isEmpty()) {
            QVariantList combined = bestStart.first;
            QRectF bounds = bestStart.second;
            if (!bestEnd.first.isEmpty()) {
                const double dy = std::abs(bestEnd.second.center().y() - bestStart.second.center().y());
                if (dy < 0.22 && !bestStart.second.contains(bestEnd.second)) {
                    for (const auto &v : bestEnd.first) combined.append(v);
                    bounds |= bestEnd.second;
                }
            }
            return finishHit(combined, bounds);
        }
        // Middle fallback
        const int midWin = std::min<int>(3, words.size());
        const int midPos = std::max(0, (static_cast<int>(words.size()) - midWin) / 2);
        auto hMid = searchFirst(words.mid(midPos, midWin).join(QLatin1Char(' ')));
        if (!hMid.first.isEmpty()) return finishHit(hMid.first, hMid.second);
    }

    // CJK / compact string char-window fallback.
    QString compact = norm;
    compact.remove(QRegularExpression(R"([\s,.;:!?，。；：！？、\-—]+)") );
    for (int clen : {12, 8, 6, 4}) {
        if (compact.size() < clen) continue;
        for (int pos = 0; pos <= std::min<int>(compact.size() - clen, 16); pos += 2) {
            auto hit = searchFirst(compact.mid(pos, clen));
            if (!hit.first.isEmpty()) return finishHit(hit.first, hit.second);
        }
    }
    return miss;
}
Graphics::Graphics():QQuickImageProvider(Image),typesetter(std::make_unique<MathLayout>()){
    QFile f(":/out/icons.json"); f.open(QFile::ReadOnly);
    icons=QJsonDocument::fromJson(f.readAll()).object();
    auto icon=[&](QString key,QString xml){
        icons[key]=QJsonObject{{"xml",xml},{"weight",1.65}};
    };
    icon("close",R"(<path d="M5 5l14 14M19 5L5 19"/>)");
    icon("align",R"(<path d="M3 6h18M3 12h12M3 18h15"/>)");
    icon("addImage",R"(<path d="M11 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-8M18 2v6M15 5h6M6 21l9-10 6 6"/><circle cx="8" cy="8" r="1.8"/>)");
    icon("undo",R"(<path d="M9 4 4 9l5 5M5 9h10a5 5 0 0 1 0 10H9"/>)");
    icon("book",R"(<path d="M12 6Q7 2 2 5v14q5-3 10 1 5-4 10-1V5q-5-3-10 1v14"/>)");
    icon("open",R"(<path d="M14 3h7v7M21 3 11 13M10 5H5q-2 0-2 2v12q0 2 2 2h12q2 0 2-2v-5"/>)");
    icon("check",R"(<path d="M5 12l5 5L20 6"/>)");
    icon("panels",R"(<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M10 4v16m0-9h11"/>)");
    icon("filledStar",R"(<path d="M12 3 15 9l6.5 1-4.7 4.5 1.1 6.4L12 18l-5.9 2.9 1.1-6.4L2.5 10 9 9Z" fill="#c88736" stroke="#c88736"/>)");
    icon("link",R"(<path d="M10 13a5 5 0 0 0 7.5.6l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.6l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>)");
    icon("trash",R"(<path d="M3 6h18M9 6V3h6v3M5.5 6l1 13a2 2 0 0 0 2 2h7a2 2 0 0 0 2-2l1-13M10 10v7m4-7v7"/>)");
    icon("keyboard",R"(<rect x="2.5" y="5" width="19" height="14" rx="2"/><path d="M6 9h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M6 12h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M8 15.5h8"/>)");
    icon("moon",R"(<path d="M20.8 14.1A9 9 0 1 1 9.9 3.2a7 7 0 0 0 10.9 10.9Z"/>)");
    icon("sun",R"(<circle cx="12" cy="12" r="4.2"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>)");
    icon("expand",R"(<path d="M4 9V5a1 1 0 0 1 1-1h4m6 0h4a1 1 0 0 1 1 1v4M4 15v4a1 1 0 0 0 1 1h4m6 0h4a1 1 0 0 0 1-1v-4"/>)");
    icon("collapse",R"(<path d="M9 4v5H4m11-5v5h5M4 15h5v5m6 0v-5h5"/>)");
    icon("history",R"(<path d="M3 5v5h5m-5 0a9 9 0 1 1 1 7m8-10v5l3 2"/>)");
    icon("redo",R"(<path d="M15 4l5 5-5 5m4-5H9a5 5 0 0 0 0 10h9"/>)");
    icon("motion",R"(<circle cx="16" cy="12" r="5"/><path d="M4 8h4m-6 4h6m-4 4h4"/>)");
    icon("scatter",R"(<rect x="3" y="3" width="8" height="7" rx="1.5"/><rect x="14" y="8" width="7" height="12" rx="1.5"/><rect x="5" y="14" width="5" height="6" rx="1"/>)");
    // 七巧板 45° 几何风底部工具栏图标（契合 Tessera Logo D 视觉语言）。
    icon("t-select",R"(<path d="M5 3l14 6-5 2-2 5-2-6z"/>)");
    icon("t-hand",R"(<path d="M12 2l-2.5 4h5zM12 22l-2.5-4h5zM2 12l4-2.5v5zM22 12l-4-2.5v5z"/>)");
    icon("t-edit",R"(<path d="M4 20l4-1 11-11-3-3L5 16zM13.5 6.5l3 3"/>)");
    icon("t-formula",R"(<path d="M5 5h12M6 5l3 7-3 7M6 19h11"/>)");
    icon("t-magnet",R"(<path d="M7 4v6a5 5 0 0 0 10 0V4M8 4v5a4 4 0 0 0 8 0V4M11 4v3M13 4v3"/>)");
    icon("t-full",R"(<path d="M6 3h12v18H6zM9 8h6M9 12h6M9 16h3"/>)");
    icon("t-titles",R"(<path d="M4 5h16M12 5v6M4 15h10M4 19h7"/>)");
    icon("t-checked",R"(<path d="M4 4h16v16H4zM7 12l3.5 3.5L17 9"/>)");
    icon("t-spotlight",R"(<path d="M12 4l9 10h-3l-6 8-6-8H3z"/>)");
    icon("t-link",R"(<path d="M10 4H6a2 2 0 0 0-2 2v4M14 20h4a2 2 0 0 0 2-2v-4M20 10l-6 6M10 14L4 8"/>)");
    icon("t-cluster",R"(<path d="M4 6h4v4H4zM16 6h4v4h-4zM4 14h4v4H4zM16 14h4v4h-4zM8 8h8M8 16h8M12 8v8"/>)");
    icon("t-layout",R"(<path d="M4 4h16v16H4zM12 4v16M4 12h16"/>)");
    icon("t-box",R"(<path d="M4 8V4h4M20 4h-4M4 16v4h4M20 16v4h-4M4 4h16v16H4z"/>)");
    icon("t-zone",R"(<path d="M4 4h16v16H4zM4 4v5h16"/>)");
    icon("t-empty-zone",R"(<path d="M4 5h16v14H4zM12 9v6M9 12h6"/>)");
    icon("t-fit",R"(<path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M9 9h6v6H9z"/>)");
    icon("t-pick-lines",R"(<path d="M4 5h16M4 12h16M4 19h16M6 3h2v2H6zM6 10h2v2H6zM6 17h2v2H6z"/>)");
    icon("table",R"(<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9.5h18M3 15h18M9 4v16M15 4v16"/>)");
    icon("pin",R"(<path d="M9 3h6l-1 5 3 3v2H7v-2l3-3zM12 13v8"/>)");
    icon("sheets",R"(<path d="M4 8h16v12H4zM4 8V5h10v3M8 12h8M8 16h5"/>)");
    icon("window",R"(<rect x="3" y="5" width="13" height="11" rx="2"/><path d="M8 19h11a2 2 0 0 0 2-2V9"/>)");
    icon("tray",R"(<path d="M4 5h16v9h-5l-2 3h-2l-2-3H4zM8 9h8"/>)");
    icon("segment",R"(<path d="M4 7h16M4 12h16M4 17h10"/>)");
    icon("compact",R"(<path d="M4 6h16M4 10h16M4 14h16M4 18h16"/>)");
    icon("preview",R"(<path d="M4 5h16v9H4zM4 18h10M18 18h2"/>)");
    icon("drag",R"(<circle cx="9" cy="6" r="1.4"/><circle cx="15" cy="6" r="1.4"/><circle cx="9" cy="12" r="1.4"/><circle cx="15" cy="12" r="1.4"/><circle cx="9" cy="18" r="1.4"/><circle cx="15" cy="18" r="1.4"/>)");
    icon("t-depth",R"(<circle cx="12" cy="12" r="2.2"/><circle cx="12" cy="12" r="6" stroke-dasharray="3 2"/><circle cx="12" cy="12" r="9.5"/>)");
    icon("doubt",R"(<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.6 2.6 0 1 1 4.2 2.1c-.9.7-1.7 1.2-1.7 2.4"/><circle cx="12" cy="17.2" r="0.8"/>)");;
}
Graphics::~Graphics()=default;
bool Graphics::originalMath(QString latex){
    return latex.size()<=4096&&!typesetter->draw(latex,Qt::black,true).isNull();
}
QSize Graphics::measure(QString latex){
    {
        QMutexLocker lock(&cacheMutex);
        if(auto value=metrics.object(latex))return *value;
    }
    QSize size;
    requestImage("inline/000000/"+QUrl::toPercentEncoding(latex),&size,{});
    if(latex.size()<=4096){
        QMutexLocker lock(&cacheMutex);
        metrics.insert(latex,new QSize(size));
    }
    return size;
}
QImage Graphics::requestImage(const QString &key,QSize *size,const QSize &){
    {
        QMutexLocker lock(&cacheMutex);
        if(auto *cached=imageCache.object(key)){*size=cached->size();return *cached;}
    }
    auto name=key.section('/',0,0);
    if(name=="shadow"){
        const int blur=qBound(1,key.section('/',1,1).toInt(),48);
        const int radius=qBound(0,key.section('/',2,2).toInt(),22);
        const int edge=qCeil(blur*1.5)+1,side=2*(edge+radius+1)+4;
        QImage image(side,side,QImage::Format_ARGB32_Premultiplied);
        image.fill(0);
        {
            QPainter painter(&image);
            painter.setRenderHint(QPainter::Antialiasing);
            painter.setPen(Qt::NoPen);
            painter.setBrush(Qt::black);
            painter.drawRoundedRect(QRectF(edge,edge,side-2*edge,side-2*edge),radius,radius);
        }
        QList<double> kernel;
        double sum=0;
        for(int d=-edge;d<=edge;++d){
            const auto weight=std::exp(-2.*d*d/(blur*blur));
            kernel.append(weight);sum+=weight;
        }
        // Transpose on each pass. The Qt pixmap cache shares the resulting
        // 9-slice mask across all cards, also on the software renderer.
        for(int pass=0;pass<2;++pass){
            auto mask=image.copy();
            for(int y=0;y<side;y++){
                auto row=reinterpret_cast<const QRgb*>(mask.constScanLine(y));
                for(int x=0;x<side;x++){
                    double alpha=0;
                    for(int d=qMax(-x,-edge);d<=qMin(side-x-1,edge);d++)
                        alpha+=kernel[d+edge]*qAlpha(row[x+d]);
                    image.setPixel(y,x,qRgba(0,0,0,qRound(alpha/sum)));
                }
            }
        }
        *size=image.size();
        {
            QMutexLocker lock(&cacheMutex);
            imageCache.insert(key,new QImage(image),1);
        }
        return image;
    }
    auto color=QColor("#"+key.section('/',1,1));
    if(name!="math"&&name!="inline"){
        auto sym=icons[name].toObject();
        auto xml=QString("<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%1' stroke-width='%2' stroke-linecap='round' stroke-linejoin='round'>%3</svg>")
            .arg(color.name()).arg(sym["weight"].toDouble()).arg(sym["xml"].toString()).toUtf8();
        if(name=="brand"){
            QFile logo(":/brand.svg"); logo.open(QFile::ReadOnly);
            auto tint=color.name().toUtf8();
            xml=logo.readAll().replace("#2f3a36",tint).replace("#1D221F",tint).replace("#1d221f",tint);
        }
        QSvgRenderer renderer(xml);
        QImage image(64,64,QImage::Format_ARGB32_Premultiplied);
        image.fill(Qt::transparent);
        QPainter p(&image); renderer.render(&p); *size=image.size();
        {
            QMutexLocker lock(&cacheMutex);
            imageCache.insert(key,new QImage(image),1);
        }
        return image;
    }
    QString input=QUrl::fromPercentEncoding(key.section('/',2).toUtf8()).trimmed();
    try {
        int depth=0;
        bool invalid=input.isEmpty() || input.size()>4096 ||
            input.contains(QRegularExpression(R"(\\(?:def|newcommand|renewcommand|input|include|loop|csname))"));
        for(qsizetype i=0;i<input.size();++i){
            if(input[i]=='\\'){++i;continue;}
            depth+=(input[i]=='{')-(input[i]=='}');
            if(depth<0||depth>40)invalid=true;
        }
        QImage result;
        if(!invalid && !depth){
            result=typesetter->draw(input,color,name=="math");
            if(result.isNull()){
                // KaTeX parse errors surface as red source text (like .katex-error);
                // only structurally valid expressions fall back to MathJax SVG.
                result=typesetter->drawError(input,name=="math");
                if(result.isNull())result=typesetter->drawComplex(input,color,name=="math");
            }
        }
        if(result.isNull())result=MathLayout::errorImage(input);
        *size=result.size();
        QMutexLocker lock(&cacheMutex);
        imageCache.insert(key,new QImage(result),1);
        return result;
    }catch(...){}
    QImage fallback=MathLayout::errorImage(input);
    *size=fallback.size();
    return fallback;
}
