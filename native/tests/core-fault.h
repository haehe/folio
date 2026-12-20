#pragma once
#include <QSaveFile>
#include <QFileInfo>
#include <windows.h>

// Only corefault.exe is compiled with FOLIO_MEDIA_TEST. Failure selection
// is process-local and armed by the driver after the sample has been built.
namespace folio::media_test {
inline QString selected,phase,mode;
inline int hits=0;
inline bool intercept(const QString &path,const QString &stage){
    if(stage!=phase||mode.isEmpty())return false;
    const auto file=QFileInfo(path).fileName();
    const QString type=path.contains("/.lease-")?"owner":file==".pending.json"?"journal":
        file.startsWith(".folio-export-")?"bundle":file=="index.json"?"index":file.startsWith("native-draft")?"draft":
        file.endsWith(".md")?"markdown":file.endsWith(".pdf")?"pdf":file.endsWith(".png")?"image":"other";
    if(type!=selected)return false;
    ++hits;
    if(mode=="cut"){
        fprintf(stderr,"CUT %s %s\n",qPrintable(type),qPrintable(stage));fflush(stderr);
        TerminateProcess(GetCurrentProcess(),86);
        std::abort();
    }
    SetLastError(ERROR_DISK_FULL);
    return true;
}
class LimitedFile:public QSaveFile {
    QString target;
    void full(){
        cancelWriting();
        setErrorString(QStringLiteral("Injected ERROR_DISK_FULL (112)"));
    }
public:
    explicit LimitedFile(const QString &name):QSaveFile(name),target(name){}
    qint64 write(const QByteArray &bytes){
        if(intercept(target,"before")){full();return -1;}
        if(phase=="partial"){
            auto half=bytes.size()/2;
            if(QSaveFile::write(bytes.constData(),half)!=half||!flush())return -1;
            if(intercept(target,"partial")){full();return half;}
            auto n=QSaveFile::write(bytes.constData()+half,bytes.size()-half);
            return n<0?n:half+n;
        }
        return QSaveFile::write(bytes);
    }
    bool flush(){
        if(intercept(target,"flush")){full();return false;}
        return QSaveFile::flush();
    }
    bool commit(){
        if(intercept(target,"commit")){full();return false;}
        if(!QSaveFile::commit())return false;
        intercept(target,target.contains("/.ingest-")?"staged":"published");
        return true;
    }
};
}
