"""Run smoke.exe in an individual test desktop. No desktop switch or foreground access."""
import ctypes as c
from ctypes import wintypes as w
from pathlib import Path
import os, sys, subprocess, time, uuid
lane=Path(__file__).resolve().parents[1]/"out"/"pair-ui"
import msvcrt
exe=Path(sys.argv[1]).resolve()
if exe.is_relative_to(lane.parent/"r12"):
    lane=lane.parent/"r12"
assert exe.is_relative_to(lane) and exe.name=="smoke.exe"
qa=Path.cwd().resolve()
assert qa.is_relative_to(lane/'qa') or (lane.name=="r12" and qa.parent==lane.parent/"proof-r12")
u,k=c.WinDLL("user32",use_last_error=True),c.WinDLL("kernel32",use_last_error=True)
u.SetThreadDpiAwarenessContext(c.c_void_p(-4))
def api(d,name,restype,*args):
    f=getattr(d,name);f.restype=restype;f.argtypes=args;return f
H,P,D,S=w.HANDLE,c.c_void_p,w.DWORD,w.LPWSTR
class Startup(c.Structure):
    _fields_=[("cb",D),("reserved",S),("desktop",S),("title",S),("fields",D*8),("show",w.WORD),("reserved2",w.WORD),("bytes",P),("stdin",H),("stdout",H),("stderr",H)]
class Process(c.Structure):
    _fields_=[("handle",H),("thread",H),("pid",D),("tid",D)]
desktop="FolioIsolated"+uuid.uuid4().hex
desk=api(u,"CreateDesktopW",H,S,P,P,D,D,P)(desktop,None,None,0,0x1ff,None)
if not desk:raise c.WinError(c.get_last_error())
proc=Process()
wait=api(k,"WaitForSingleObject",D,H,D)
try:
    start=Startup(c.sizeof(Startup));start.desktop=desktop
    with (qa/"result.log").open("ab") as diagnostic:
        handle=msvcrt.get_osfhandle(diagnostic.fileno())
        os.set_handle_inheritable(handle,True)
        start.fields[7]=0x100
        start.stderr=start.stdout=handle
        command=c.create_unicode_buffer(subprocess.list2cmdline([str(exe),*sys.argv[2:]]))
        if not api(k,"CreateProcessW",w.BOOL,S,S,P,P,w.BOOL,D,P,S,P,P)(str(exe),command,None,None,True,0,None,str(qa),c.byref(start),c.byref(proc)):
            raise c.WinError(c.get_last_error())
        os.set_handle_inheritable(handle,False)
        with (qa/"process.txt").open("a") as info:
            print("start",exe,proc.pid,desktop,time.time(),file=info,flush=True)
            assert wait(proc.handle,0xffffffff)==0
            rc=D()
            assert api(k,"GetExitCodeProcess",w.BOOL,H,P)(proc.handle,c.byref(rc))
            print("stop",proc.pid,time.time(),"rc",rc.value,file=info)
            raise SystemExit(rc.value if rc.value<256 else 1)
finally:
    for h in proc.handle,proc.thread:
        if h:api(k,"CloseHandle",w.BOOL,H)(h)
    api(u,"CloseDesktop",w.BOOL,H)(desk)
