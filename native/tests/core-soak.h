#include <psapi.h>
#include <QStorageInfo>
#include <algorithm>
// Drive the real Session inside a private Folio.exe copy with no desktop input.
static void exerciseLibrary(StoreAdapter &s,QQuickWindow *w){
    const auto base=QDir("out").canonicalPath();
    require(base.contains("/out/pair-core/incident-")&&base.endsWith("/out"),"private test directory");
    require(s.manage("new",{},QUrl::fromLocalFile(base),"endurance"),"create workload");
    require(QDir(s.folder()).canonicalPath()==base+"/endurance","wrong sample");
    w->setProperty("mode",0);
    const auto doc=s.view()["id"].toString();
    QVariantMap expected;
    for(int i=0;i<32;i++){
        auto name="trial-"+QString::number(i);
        require(s.apply("create",{{"title",name},{"body","seed"},{"expectedDoc",doc}}),"seed");
        expected[name]="seed";
    }
    QTest::qWait(200);
    auto entries=s.view()["items"].toList();
    require(entries.size()==32,"seed count");
    const auto seconds=qBound(5,qEnvironmentVariableIntValue("FOLIO_SOAK_SECONDS"),7200);
    QElapsedTimer clock;clock.start();
    int n=0,reopens=0,undos=0,high=0;
    QList<qint64> latency;
    QFile log("soak.csv");
    require(log.open(QFile::WriteOnly|QFile::NewOnly),"log");
    log.write("ms,commits,reopens,undoRedo,privateBytes,workingSet,handles,p50us,p95us,p99us,maxus\n");
    auto measure=[&]{
        auto q=latency;std::sort(q.begin(),q.end());
        auto at=[&](int percent){return q[(q.size()-1)*percent/100];};
        PROCESS_MEMORY_COUNTERS_EX perf{};DWORD handles=0;
        require(GetProcessMemoryInfo(GetCurrentProcess(),(PROCESS_MEMORY_COUNTERS*)&perf,sizeof(perf))&&
            GetProcessHandleCount(GetCurrentProcess(),&handles),"metrics");
        auto line=QString("%1,%2,%3,%4,%5,%6,%7,%8,%9,%10,%11\n").arg(clock.elapsed()).arg(n).arg(reopens)
          .arg(undos).arg(perf.PrivateUsage).arg(perf.WorkingSetSize).arg(handles).arg(at(50)).arg(at(95)).arg(at(99)).arg(q.last());
        log.write(line.toUtf8());log.flush();
        require(QStorageInfo(base).bytesAvailable()>qint64(4)*1024*1024*1024,"space guard");
        require(perf.PrivateUsage<qint64(1500)*1024*1024,"memory guard");
    };
    while(clock.elapsed()<1000LL*seconds){
        const auto entry=entries[(n*13)%32].toMap();
        const auto id=entry["id"].toString(),name=entry["title"].toString();
        const auto body=QString("并发笔记 %1\n$$\\alpha_{%2}$$\n%3").arg(n).arg(n%67).arg(QString(128+(n%16)*35,'z'));
        QElapsedTimer operation;operation.start();
        require(s.apply("edit",{{"id",id},{"title",name},{"body",body},{"expectedDoc",doc},{"expectedFolder",base+"/endurance"}}),"edit refused");
        latency.append(operation.nsecsElapsed()/1000);
        expected[name]=body;++n;
        if(n%31==0){
            require(QMetaObject::invokeMethod(s.p,"undo",false)&&QMetaObject::invokeMethod(s.p,"undo",true),"undo/redo");
            ++undos;
        }
        if(n%80==0){
            require(s.manage("reload",{},{},{}),"reload");++reopens;
            auto check=s.view()["items"].toList();require(check.size()==entries.size(),"card count changed");
            for(auto item:check){
                auto p=item.toMap();
                require(expected.value(p["title"].toString())==p["body"],"diverged workload");
            }
        }
        if(n==1||clock.elapsed()>=high+10000){measure();high=int(clock.elapsed());}
        QTest::qWait(35);
    }
    measure();
    QFile result("expected.json");require(result.open(QFile::WriteOnly|QFile::NewOnly),"manifest");
    auto bytes=QJsonDocument::fromVariant(expected).toJson();require(result.write(bytes)==bytes.size()&&result.flush(),"manifest write");
    trace("PASS workload commits="+QString::number(n));
}
