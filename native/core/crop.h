#pragma once
#include <QImage>
#include <QRect>
#include <algorithm>
// Pixel projections from pdfFormulaAutoFit.ts. Extend the rough box before
// projecting so a clipped fraction bar or exponent can still be recovered.
inline QRect fitInk(const QImage &image,QRect rough,bool inset,bool screen=false){
    const auto bounds=screen?image.rect():rough.adjusted(-44,-44,44,44).intersected(image.rect());
    const auto img=image.copy(bounds).convertToFormat(QImage::Format_RGB32);
    const int gap=inset?qMin(10,qRound(rough.height()*.04)):0;
    int y0=rough.top()+gap-bounds.y(),y1=rough.bottom()-gap-bounds.y();
    const auto ink=[&](int x,int y){
        auto v=reinterpret_cast<const QRgb*>(img.constScanLine(y))[x];
        return 299*qRed(v)+587*qGreen(v)+114*qBlue(v)<215000;
    };
    auto occupied=[&](int y){for(int x=0;x<img.width();x++)if(ink(x,y))return true;return false;};
    int top=img.height(),bottom=-1,left=img.width(),right=-1;
    for(int y=0;y<img.height();){
        if(!occupied(y)){++y;continue;}
        int start=y++;
        while(y<img.height()&&occupied(y))++y;
        if(start<=y1&&y>y0){top=qMin(top,start);bottom=y-1;}
    }
    if(bottom<top)return rough;
    for(int x=0;x<img.width();++x)for(int y=top;y<=bottom;++y)if(ink(x,y)){
        left=qMin(left,x);right=x;break;
    }
    auto box=QRect(QPoint(left,top),QPoint(right,bottom)).adjusted(-11,-11,11,11);
    if(inset){
        for(int y=top-1;y>=qMax(box.top(),0);--y)if(occupied(y)){box.setTop(y+1);break;}
        for(int y=bottom+1;y<qMin(box.bottom()+1,img.height());++y)if(occupied(y)){box.setBottom(y-1);break;}
    }
    return box.translated(bounds.topLeft()).intersected(bounds);
}

// Screen captures can have a dark, tinted or textured background. Use the
// border median and foreground contrast from autoFitScreenFormulaRgba.
inline QImage screenFormula(QImage input,QRect box,bool inset){
    auto image=input.convertToFormat(QImage::Format_RGB32);
    if(image.isNull()||!image.rect().contains(box)||!box.isValid())return {};
    const int ring=qBound(2,qMin(box.width(),box.height())/6,6);
    auto lum=[](QRgb v){return qRound(.299*qRed(v)+.587*qGreen(v)+.114*qBlue(v));};
    QList<int> samples;
    for(int y=box.top();y<=box.bottom();++y){
        auto line=reinterpret_cast<const QRgb*>(image.constScanLine(y));
        for(int x=box.left();x<=box.right();++x)
            if(x<box.left()+ring||y<box.top()+ring||x>box.right()-ring||y>box.bottom()-ring)samples.append(lum(line[x]));
    }
    std::sort(samples.begin(),samples.end());
    const auto bg=(samples[samples.size()/2]+samples[(samples.size()-1)/2])*.5;
    const int limit=qMax(1,int(image.width()*.85));
    for(int y=0;y<image.height();++y){
        auto line=reinterpret_cast<QRgb*>(image.scanLine(y));int solid=0;
        for(int x=0;x<image.width();++x){
            auto v=lum(line[x]);
            double contrast=bg<128?(v-bg-36)/(255-bg-36):(bg-36-v)/(bg-36);
            int a=qRound(255*(1-qBound(0.,contrast,1.)));
            solid+=a<48;line[x]=qRgb(a,a,a);
        }
        if(solid>=limit)std::fill(line,line+image.width(),qRgb(255,255,255));
    }
    return image.copy(fitInk(image,box,inset,true));
}
