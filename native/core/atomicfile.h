#pragma once
#include <QSaveFile>
#ifdef Q_OS_WIN
#include <io.h>
#else
#include <unistd.h>
#endif
#ifdef FOLIO_MEDIA_TEST
#include "../tests/core-fault.h"
#endif
namespace folio::detail {
#ifdef FOLIO_MEDIA_TEST
using AtomicFile=media_test::LimitedFile;
#else
using AtomicFile=QSaveFile;
#endif
// Surface delayed write errors before the temporary file is published.
// Keep direct-write fallback disabled so an aborted write leaves the old file.
inline bool publish(AtomicFile &file){
    if(!file.flush())return false;
    const int descriptor=file.handle();
    if(descriptor<0)return false;
#ifdef Q_OS_WIN
    if(::_commit(descriptor)!=0)return false;
#else
    if(::fsync(descriptor)!=0)return false;
#endif
    return file.commit();
}
}
