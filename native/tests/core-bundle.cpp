#include "vault.h"
#include <QCoreApplication>
#include <QElapsedTimer>
#include <QFile>
#include <QDebug>
#include <windows.h>
#include <psapi.h>
int main(int argc,char** argv){
    QCoreApplication app(argc,argv);
    auto cwd=QDir::currentPath();
    if(!cwd.contains("/native/out/pair-core/incident-")||!QFile::exists("fixture.folio.json"))return 2;
    try{
        QElapsedTimer watch;watch.start();
        auto dir=folio::Vault::create(cwd,"target",cwd+"/fixture.folio.json");
        auto w=folio::Vault(dir).load();
        PROCESS_MEMORY_COUNTERS stats{};
        if(!GetProcessMemoryInfo(GetCurrentProcess(),&stats,sizeof(stats)))return 3;
        qInfo()<<"PASS files"<<w.docs.size()<<"blocks"<<w.parts.size()<<"ms"<<watch.elapsed()<<"peakBytes"<<quint64(stats.PeakWorkingSetSize);
        return 0;
    }catch(const std::exception &e){qWarning()<<e.what();return 1;}
}
