"""Verify final ZIPs and Qt DLL replacement on isolated Windows desktops."""
import ctypes as c
from ctypes import wintypes as w
from pathlib import Path
import os, subprocess, time, uuid, hashlib, json, shutil, zipfile
import psutil

root=Path(__file__).resolve().parents[1]/"out"/"r12"
case=root/("zip-check-"+uuid.uuid4().hex[:8])
case.mkdir()
print(case,flush=True)
os.environ["PATH"]=os.environ["SYSTEMROOT"]+r"\System32"
for name in list(os.environ):
    if name.startswith(("QML","QT_","FOLIO_")):del os.environ[name]
os.environ["QT_QUICK_BACKEND"]="software"
os.environ["FOLIO_TEST_LIFECYCLE"]="1"

def sha(path):
    with path.open("rb") as f:return hashlib.file_digest(f,"sha256").hexdigest()

u,k=c.WinDLL("user32",use_last_error=True),c.WinDLL("kernel32",use_last_error=True)
u.SetThreadDpiAwarenessContext(c.c_void_p(-4))
def api(d,name,restype,*args):
    f=getattr(d,name);f.restype=restype;f.argtypes=args;return f
H,P,D,S=w.HANDLE,c.c_void_p,w.DWORD,w.LPWSTR
class Startup(c.Structure):
    _fields_=[("cb",D),("reserved",S),("desktop",S),("title",S),("fields",D*8),("show",w.WORD),("reserved2",w.WORD),("bytes",P),("stdin",H),("stdout",H),("stderr",H)]
class Process(c.Structure):
    _fields_=[("handle",H),("thread",H),("pid",D),("tid",D)]

def run(folder,tag):
    desktop="FolioZip"+uuid.uuid4().hex
    desk=api(u,"CreateDesktopW",H,S,P,P,D,D,P)(desktop,None,None,0,0x1ff,None)
    if not desk:raise c.WinError(c.get_last_error())
    proc=Process()
    wait=api(k,"WaitForSingleObject",D,H,D)
    sample=case/("人工样本-"+tag)
    exe=folder/"Folio.exe"
    try:
        start=Startup(c.sizeof(Startup));start.desktop=desktop
        command=c.create_unicode_buffer(subprocess.list2cmdline([str(exe),"--copy",str(folder/"seed"),str(sample)]))
        if not api(k,"CreateProcessW",w.BOOL,S,S,P,P,w.BOOL,D,P,S,P,P)(str(exe),command,None,None,False,0,None,str(case),c.byref(start),c.byref(proc)):
            raise c.WinError(c.get_last_error())
        windows=[]
        enum_type=c.WINFUNCTYPE(w.BOOL,H,w.LPARAM)
        @enum_type
        def found(hwnd,_):
            owner=D()
            api(u,"GetWindowThreadProcessId",D,H,c.POINTER(D))(hwnd,c.byref(owner))
            rect=w.RECT()
            if owner.value==proc.pid and api(u,"IsWindowVisible",w.BOOL,H)(hwnd):
                api(u,"GetWindowRect",w.BOOL,H,c.POINTER(w.RECT))(hwnd,c.byref(rect))
                if rect.right-rect.left>600 and rect.bottom-rect.top>350:windows.append(hwnd)
            return True
        for _ in range(100):
            if wait(proc.handle,150)==0:raise RuntimeError("unexpected exit")
            api(u,"EnumDesktopWindows",w.BOOL,H,enum_type,w.LPARAM)(desk,found,0)
            if windows:break
        assert windows and (sample/".chenxi/native-sample").is_file()
        time.sleep(2)
        dlls=[Path(m.path) for m in psutil.Process(proc.pid).memory_maps() if m.path.lower().endswith('.dll')]
        assert folder/"Qt6Svg.dll" in dlls and not any("httpserver" in f.name.lower() for f in dlls)
        assert all(f.is_relative_to(folder) for f in dlls if f.name.lower().startswith("qt6"))
        api(u,"PostMessageW",w.BOOL,H,w.UINT,w.WPARAM,w.LPARAM)(windows[0],0x10,0,0)
        assert wait(proc.handle,10000)==0
        code=D()
        api(k,"GetExitCodeProcess",w.BOOL,H,c.POINTER(D))(proc.handle,c.byref(code))
        assert code.value==0
        print("PASS",tag,"loaded local Qt6Svg",sha(folder/"Qt6Svg.dll"),"close",code.value,flush=True)
    finally:
        if proc.handle and wait(proc.handle,0)!=0:
            api(k,"TerminateProcess",w.BOOL,H,D)(proc.handle,1)
        for h in proc.handle,proc.thread:
            if h:api(k,"CloseHandle",w.BOOL,H)(h)
        api(u,"CloseDesktop",w.BOOL,H)(desk)

for name in ("Folio-x64-r12-lite","Folio-x64-r12"):
    folder=case/name
    with zipfile.ZipFile(root/(name+".zip")) as z:
        assert z.testzip() is None
        z.extractall(case)
    manifest=json.loads((folder/"licenses/components.json").read_bytes())
    assert sha(root/manifest["qtSourceArchive"])==manifest["qtSourceSha256"]
    for file,row in manifest["files"].items():assert sha(folder/file)==row["sha256"],file
    assert ("lite" in name)==(not (folder/"ocr").exists())
    print("PASS ZIP hashes",name,len(manifest["files"]),flush=True)
    run(folder,name)
    rebuilt=root/"qt-svg-build/bin/Qt6Svg.dll"
    assert sha(rebuilt)!=sha(folder/"Qt6Svg.dll")
    shutil.copyfile(rebuilt,folder/"Qt6Svg.dll")
    run(folder,name+"-rebuilt")
