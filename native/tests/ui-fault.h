#pragma once
// Smoke processes only. The same module-relative frame format as core-observer.cpp.
#ifdef Q_OS_WIN
#include <windows.h>
#endif
namespace ui_diagnostics {
#ifdef Q_OS_WIN
static HANDLE fault=INVALID_HANDLE_VALUE;
static void frame(DWORD64 addr){
    MEMORY_BASIC_INFORMATION m{};
    if(!VirtualQuery((void*)addr,&m,sizeof(m)))return;
    char name[1024]={},line[1250];
    GetModuleFileNameA((HMODULE)m.AllocationBase,name,sizeof(name));
    const char *base=strrchr(name,'\\');
    int n=snprintf(line,sizeof(line),"%s+0x%llx\n",base?base+1:name,(unsigned long long)(addr-(DWORD64)m.AllocationBase));
    DWORD written;WriteFile(fault,line,n,&written,nullptr);
}
static LONG WINAPI unhandled(EXCEPTION_POINTERS *p){
    CONTEXT c=*p->ContextRecord;
    char msg[128];
    auto n=snprintf(msg,sizeof(msg),"%s 0x%lx thread=%lu\n","UNHANDLED",
                    p->ExceptionRecord->ExceptionCode,GetCurrentThreadId());
    DWORD written;WriteFile(fault,msg,n,&written,nullptr);
    for(int i=0;c.Rip&&i<48;i++){
        frame(c.Rip);DWORD64 image=0;
        auto info=RtlLookupFunctionEntry(c.Rip,&image,nullptr);
        if(!info){if(!ReadProcessMemory(GetCurrentProcess(),(void*)c.Rsp,&c.Rip,sizeof(c.Rip),nullptr))break;c.Rsp+=8;continue;}
        PVOID data=nullptr;DWORD64 estab=0;
        RtlVirtualUnwind(UNW_FLAG_NHANDLER,image,c.Rip,info,&c,&data,&estab,nullptr);
    }
    FlushFileBuffers(fault);return EXCEPTION_CONTINUE_SEARCH;
}
#endif
inline void watch(){
#ifdef Q_OS_WIN
    if(!qEnvironmentVariableIsSet("FOLIO_TEST_LIFECYCLE"))return;
    fault=CreateFileW(L"fault.log",GENERIC_WRITE,FILE_SHARE_READ,nullptr,CREATE_NEW,FILE_ATTRIBUTE_NORMAL,nullptr);
    if(fault!=INVALID_HANDLE_VALUE)SetUnhandledExceptionFilter(unhandled);
#endif
}
}
