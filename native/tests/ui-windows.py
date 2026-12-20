"""Exercise a private Folio.exe copy on a new, never switched-to Windows desktop."""
import ctypes as c
from ctypes import wintypes as w
from pathlib import Path
import os, sys, subprocess, time, uuid
lane=Path(__file__).resolve().parents[1]/"out"/"pair-ui"
exe=Path(sys.argv[1]).resolve()
assert exe.is_relative_to(lane) and exe.name=="Folio.exe" and (exe.parent/"seed").is_dir()
qa=lane/"qa"/("windows-"+uuid.uuid4().hex[:10])
qa.mkdir()
print(qa,flush=True)
os.chdir(qa)
capture="--capture" in sys.argv
fresh="--fresh" in sys.argv
seed=exe.parent/"seed"
if fresh:
    import shutil,hashlib
    assert not capture
    private=qa/"app"
    private.mkdir()
    for item in exe.parent.iterdir():
        if item.is_dir() and item.name in ("generic","iconengines","imageformats","networkinformation","platforms","qml","qmltooling","res","seed","tls","ocr"):
            shutil.copytree(item,private/item.name)
        elif item.is_file() and (item.suffix==".dll" or item.name in ("Folio.exe","FolioOCR.exe","qt.conf")):
            shutil.copy2(item,private/item.name)
    exe=private/"Folio.exe"
    (qa/"exe.sha256").write_text(hashlib.sha256(exe.read_bytes()).hexdigest())
if capture:
    import shutil,hashlib
    seed=seed if "--tour" in sys.argv else lane/"qa"/"r3-visual-seed"
    # A fresh binary directory owns the portable profile. Never launch a deliverable in place.
    private=qa/"app"
    private.mkdir()
    for item in exe.parent.iterdir():
        if item.is_dir() and item.name in ("generic","iconengines","imageformats","networkinformation","platforms","qml","res","seed","tls"):
            shutil.copytree(item,private/item.name)
        elif item.is_file() and (item.suffix==".dll" or item.name in ("Folio.exe","qt.conf")):
            shutil.copy2(item,private/item.name)
    exe=private/"Folio.exe"
    settings=private/"profile"/"Shixu"
    settings.mkdir(parents=True)
    preferences="[reading]\nwriterWidth=892\ndark="+("true" if "--dark" in sys.argv else "false")+"\n"
    if "--tour" in sys.argv:preferences="[reading]\ndark="+("true" if "--dark" in sys.argv else "false")+"\n"
    elif "--advanced" in sys.argv:
        profile=hashlib.sha256((qa/"sample").as_posix().encode("utf8")).hexdigest()
        preferences+="\n[vaults]\n"+profile+"\\views\\canvas-position-reading=scatter\n"+profile+"\\views\\position-reading=0\n"
    (settings/"FolioNative.ini").write_text(preferences,encoding="ascii")
    (qa/"exe.sha256").write_text(hashlib.sha256(exe.read_bytes()).hexdigest())

os.environ["QT_QUICK_BACKEND"]="software"
os.environ["QT_FORCE_STDERR_LOGGING"]="1"
os.environ["FOLIO_TEST_LIFECYCLE"]="1"
os.environ["TEMP"]=os.environ["TMP"]=str(lane/"tmp")
u,k=c.WinDLL("user32",use_last_error=True),c.WinDLL("kernel32",use_last_error=True)
u.SetThreadDpiAwarenessContext(c.c_void_p(-4))
def api(d,name,restype,*args):
    f=getattr(d,name);f.restype=restype;f.argtypes=args;return f
H,P,D,S=w.HANDLE,c.c_void_p,w.DWORD,w.LPWSTR
class Startup(c.Structure):
    _fields_=[("cb",D),("reserved",S),("desktop",S),("title",S),("fields",D*8),("show",w.WORD),("reserved2",w.WORD),("bytes",P),("stdin",H),("stdout",H),("stderr",H)]
class Process(c.Structure):
    _fields_=[("handle",H),("thread",H),("pid",D),("tid",D)]
class Monitor(c.Structure):
    _fields_=[("cb",D),("rect",w.RECT),("work",w.RECT),("flags",D)]
def coords(r):return (r.left,r.top,r.right,r.bottom)
screens=[]
callback=c.WINFUNCTYPE(w.BOOL,H,H,P,P)
@callback
def monitor(m,*args):
    info=Monitor(c.sizeof(Monitor))
    assert api(u,"GetMonitorInfoW",w.BOOL,H,P)(m,c.byref(info))
    screens.append((coords(info.rect),coords(info.work)))
    return True
u.EnumDisplayMonitors(None,None,monitor,None)
log=(qa/"geometry.txt").open("w",encoding="utf8")
def record(*args):print(*args,file=log,flush=True);print(*args,flush=True)
record("Physical monitor bounds and work areas",screens)
desktop="FolioIsolated"+uuid.uuid4().hex
desk=api(u,"CreateDesktopW",H,S,P,P,D,D,P)(desktop,None,None,0,0x1ff,None)
if not desk:raise c.WinError(c.get_last_error())
proc=Process()
wait=api(k,"WaitForSingleObject",D,H,D)
def hwnd(pdf=False):
    found=[]
    @c.WINFUNCTYPE(w.BOOL,H,P)
    def check(h,_):
        pid=D()
        api(u,"GetWindowThreadProcessId",D,H,P)(h,c.byref(pid))
        if pid.value==proc.pid:
            text=c.create_unicode_buffer(500)
            api(u,"GetWindowTextW",c.c_int,H,S,c.c_int)(h,text,500)
            if pdf and text.value.startswith("原文") and api(u,"IsWindowVisible",w.BOOL,H)(h):found.append(h)
            if not pdf and text.value.startswith("拾序 Folio") and " — " in text.value:found.append(h)
        return True
    api(u,"EnumDesktopWindows",w.BOOL,H,P,P)(desk,check,None)
    return found[0] if found else None
post=api(u,"PostMessageW",w.BOOL,H,D,w.WPARAM,w.LPARAM)
def client(label,expected=None):
    # One action per transition. Never send a second key to get the desired state.
    start=time.monotonic()
    time.sleep(.81)
    while True:
        r=w.RECT()
        assert api(u,"GetClientRect",w.BOOL,H,P)(win,c.byref(r))
        api(u,"MapWindowPoints",c.c_int,H,H,P,D)(win,None,c.byref(r),2)
        if not expected or expected(coords(r)) or time.monotonic()-start>4:
            break
        time.sleep(.05)
    if time.monotonic()-start>1.0:record("delayed transition",label,round(time.monotonic()-start,3))
    if expected and not expected(coords(r)):record("geometry not reached",label,coords(r));raise AssertionError(label)
    frame=w.RECT()
    api(u,"GetWindowRect",w.BOOL,H,P)(win,c.byref(frame))
    record(label,coords(r),"frame",coords(frame),"max",api(u,"IsZoomed",w.BOOL,H)(win))
    return coords(r)
def key():
    assert post(win,256,0x7a,0x00570001)
    assert post(win,257,0x7a,0xc0570001)
def near(a,b):return max(abs(x-y) for x,y in zip(a,b))<5
try:
    start=Startup(c.sizeof(Startup));start.desktop=desktop
    import msvcrt
    diagnostics=(qa/"stderr.log").open("wb")
    handle=msvcrt.get_osfhandle(diagnostics.fileno())
    os.set_handle_inheritable(handle,True)
    start.fields[7]=0x100
    start.stderr=start.stdout=handle
    command=c.create_unicode_buffer(subprocess.list2cmdline([str(exe)] if fresh else [str(exe),"--copy",str(seed),str(qa/"sample")]))
    if not api(k,"CreateProcessW",w.BOOL,S,S,P,P,w.BOOL,D,P,S,P,P)(str(exe),command,None,None,True,0,None,str(qa),c.byref(start),c.byref(proc)):
        raise c.WinError(c.get_last_error())
    os.set_handle_inheritable(handle,False)
    diagnostics.close()
    for _ in range(100):
        win=hwnd()
        if win:break
        if wait(proc.handle,100)==0:break
    assert win and ((exe.parent/"Sample" if fresh else qa/"sample")/".chenxi/native-sample").exists(),"window not created"
    record("Isolated process",proc.pid)
    initial=client("initial")
    if api(u,"IsZoomed",w.BOOL,H)(win):
        post(win,0x112,0xf120,0)
        client("start restored")
    if capture:
        from PIL import Image
        g=c.WinDLL("gdi32")
        scale=api(u,"GetDpiForWindow",w.UINT,H)(win)/96
        def setSize(width,height):
            r,frame=w.RECT(),w.RECT()
            assert api(u,"GetClientRect",w.BOOL,H,P)(win,c.byref(r))
            assert api(u,"GetWindowRect",w.BOOL,H,P)(win,c.byref(frame))
            W,B=round(width*scale),round(height*scale)
            assert api(u,"SetWindowPos",w.BOOL,H,H,c.c_int,c.c_int,c.c_int,c.c_int,D)(win,None,70,60,W+frame.right-frame.left-r.right,B+frame.bottom-frame.top-r.bottom,0x14)
            time.sleep(.48)
            assert api(u,"GetClientRect",w.BOOL,H,P)(win,c.byref(r)) and (r.right,r.bottom)==(W,B)
            record("viewport",width,height,scale,W,B)
            return W,B
        def snap(name):
            time.sleep(.36)
            dc=api(u,"GetDC",H,H)(win)
            copy=api(g,"CreateCompatibleDC",H,H)(dc)
            bmp=api(g,"CreateCompatibleBitmap",H,H,c.c_int,c.c_int)(dc,W,B)
            old=api(g,"SelectObject",H,H,H)(copy,bmp)
            assert api(u,"PrintWindow",w.BOOL,H,H,D)(win,copy,3)
            buf=c.create_string_buffer(W*B*4)
            assert api(g,"GetBitmapBits",D,H,D,P)(bmp,len(buf),buf)
            im=Image.frombytes("RGB",(W,B),buf.raw,"raw","BGRX")
            assert im.getextrema()[0][1]>100
            im.save(qa/(name+".png"))
            api(g,"SelectObject",H,H,H)(copy,old)
            api(g,"DeleteObject",w.BOOL,H)(bmp)
            api(g,"DeleteDC",w.BOOL,H)(copy)
            api(u,"ReleaseDC",D,H,H)(win,dc)
        def click(x,y,twice=False,hover=False):
            at=round(x*scale)+(round(y*scale)<<16)
            for msg in ([512] if hover else [512,513,514,515,514] if twice else [512,513,514]):
                assert post(win,msg,int(msg in (513,515)),at)
                time.sleep(.041)
            time.sleep(.22)
        def esc():
            post(win,256,27,1)
            post(win,257,27,0xc0000001)
            time.sleep(.25)
        W,B=setSize(1600,1000)
        snap("desktop")
        click(1566,28)
        snap("main-menu")
        click(1425,126,hover=True)
        snap("main-menu-hover")
        for i in range(3):
            post(win,256,40,1)
            post(win,257,40,0xc0000001)
            time.sleep(.09)
        snap("main-menu-key")
        esc()
        if "--previous" in sys.argv:
            click(1045,28);snap("reader")
            click(1566,28);click(1420,197);snap("study");esc()
            click(1566,28);click(1420,163);snap("search");esc()
            click(207,968);snap("settings");esc()
            click(76,241);snap("concepts");click(70,170)
            click(1106,28);snap("history")
            click(1045,28);click(1410,28);snap("writer");esc()
        elif "--tour" in sys.argv:
            # Win32 mouse input goes exclusively to this copy, with its own test desktop.
            click(1413,28);snap("notes-off");click(1413,28)
            click(157,171);snap("concepts");click(85,135)
            click(87,242);snap("study")
            for name,x in [("schedule",1372),("cards",1411),("pet-options",1450)]:
                click(x,124);snap(name)
            click(86,242)
            click(1566,28);click(1426,164);snap("search");esc()
            click(207,967);snap("settings")
            click(486,301);snap("layout-settings");esc()
            click(1350,27);snap("writer");esc()
            click(86,206);snap("reader");click(877,28);snap("pdf-menu");esc()
            click(85,206)
            click(846,28);snap("knowledge");click(362,77);snap("scatter")
            click(993,28);snap("history");click(933,28)
            W,B=setSize(1024,768);snap("tablet")
            W,B=setSize(390,844);snap("mobile")
            click(364,28);snap("narrow-menu");esc()
        elif "--advanced" in sys.argv:
            if "--r2" not in sys.argv:
                click(1566,28)
                click(1432,237)
                snap("view-submenu")
                esc();esc()
            W,B=setSize(390,844)
            click(364,28)
            snap("narrow-menu")
            esc()
            W,B=setSize(360,440)
            click(335,28)
            snap("small-menu")
            esc()
        else:
            if "--r4" in sys.argv:
                click(85,206)
            click(876,28)
            snap("pdf-menu")
            esc()
            click(207,967)
            snap("settings")
            esc()
            click(1018,28)
            snap("article")
            click(95,441)
            snap("document")
            click(956,28)
            snap("board")
            click(1120,139,twice=True)
            snap("writer")
            click(951,265,hover=True)
            spot=round(951*scale)+(round(265*scale)<<16)
            for message in [516,517]:
                post(win,message,2 if message==516 else 0,spot)
                time.sleep(.04)
            snap("compare")
        record("PASS captured",exe)
    screen,work=screens[0]
    for screen,work in ([] if capture or "--quick" in sys.argv else screens):
        left,top,right,bottom=work
        assert api(u,"SetWindowPos",w.BOOL,H,H,c.c_int,c.c_int,c.c_int,c.c_int,D)(win,None,left+55,top+50,min(1090,right-left-100),min(770,bottom-top-100),0x14)
        normal=client("normal")
        post(win,0x112,0xf030,0)
        maximum=client("maximized",lambda rect:near((rect[0],work[1],rect[2],rect[3]),work) and bool(api(u,"IsZoomed",w.BOOL,H)(win)))
        key();full=client("F11 from maximized",lambda rect:near(rect,screen))
        key();back=client("F11 return to maximized",lambda rect:near(rect,maximum))
        post(win,0x112,0xf120,0)
        restored=client("system restore",lambda rect:near(rect,normal))
        key();second=client("F11 from restored",lambda rect:near(rect,screen))
        key();last=client("F11 return to normal",lambda rect:near(rect,normal))
        assert work[1]<=maximum[1]<=work[1]+90 and near((maximum[0],work[1],maximum[2],maximum[3]),work) and near(back,maximum),"maximize work area"
        assert near(full,screen) and near(second,screen),"fullscreen"
        assert near(restored,normal) and near(last,normal),"normal geometry"
    if "--pdf" in sys.argv:
        main=win
        # Fresh sample, no saved custom split. Click the reader menu in the test window.
        post(main,0x112,0xf030,0)
        maximum=client("main before detach",lambda rect:near((rect[0],work[1],rect[2],rect[3]),work) and bool(api(u,"IsZoomed",w.BOOL,H)(win)))
        ratio=api(u,"GetDpiForWindow",w.UINT,H)(main)/96
        width=(maximum[2]-maximum[0])/ratio
        assert width>1250
        rail=max(218,min(262,width*.148))
        at=round((rail+round((width-rail-1)*.491)-27)*ratio)+(round(27*ratio)<<16)
        def inspect(name):
            if "--inspect" not in sys.argv:return
            # Capture only our synthetic client area on this isolated desktop.
            from PIL import Image
            g=c.WinDLL("gdi32")
            W,B=maximum[2]-maximum[0],maximum[3]-maximum[1]
            dc=api(u,"GetDC",H,H)(main)
            copy=api(g,"CreateCompatibleDC",H,H)(dc)
            bmp=api(g,"CreateCompatibleBitmap",H,H,c.c_int,c.c_int)(dc,W,B)
            old=api(g,"SelectObject",H,H,H)(copy,bmp)
            assert api(u,"PrintWindow",w.BOOL,H,H,D)(main,copy,3)
            data=c.create_string_buffer(W*B*4)
            assert api(g,"GetBitmapBits",D,H,D,P)(bmp,len(data),data)
            pic=Image.frombytes("RGB",(W,B),data.raw,"raw","BGRX")
            pic.crop((at%65536-550,0,at%65536+170,900)).save(qa/name)
            pic.resize((1536,822)).save(qa/("overview-"+name))
            api(g,"SelectObject",H,H,H)(copy,old)
            api(g,"DeleteObject",w.BOOL,H)(bmp)
            api(g,"DeleteDC",w.BOOL,H)(copy)
            api(u,"ReleaseDC",D,H,H)(main,dc)
        if "--r4" in sys.argv:
            # Start at the default manuscript, then explicitly open PDF.
            time.sleep(.35)
            launch=round(86*ratio)+(round(207*ratio)<<16)
            for msg in (512,513,514):
                assert post(main,msg,int(msg==513),launch)
                time.sleep(.12)
            time.sleep(.4)
        # A maximized frame precedes the final animated split position.
        if "--settle" in sys.argv:time.sleep(1.1)
        if "--layout" in sys.argv:inspect("layout.png")
        for msg in (512,513,514):
            assert post(main,msg,int(msg==513),at)
            time.sleep(.13)
        record("reader menu",at % 65536,at >> 16,ratio)
        time.sleep(.32)
        inspect("menu.png")
        item=round((rail+round((width-rail-1)*.491)-116)*ratio)+(round((267 if "--r2" in sys.argv else 239)*ratio)<<16)
        for msg in (512,513,514):
            assert post(main,msg,int(msg==513),item)
            time.sleep(.12)
        time.sleep(.75)
        inspect("clicked.png")
        until=time.monotonic()+4
        win=hwnd(True)
        while not win and time.monotonic()<until and wait(proc.handle,0)==258:
            time.sleep(.08)
            win=hwnd(True)
        assert win,"independent PDF not opened"
        if api(u,"IsZoomed",w.BOOL,H)(win):
            post(win,0x112,0xf120,0)
        pdf=client("PDF normal")
        assert max(pdf[2]-pdf[0],pdf[3]-pdf[1])>200
        key();assert near(client("PDF fullscreen",lambda rect:near(rect,screen)),screen)
        key();assert near(client("PDF restored",lambda rect:near(rect,pdf)),pdf)
        post(win,0x112,0xf030,0)
        pdfmax=client("PDF maximized",lambda rect:near((rect[0],work[1],rect[2],rect[3]),work) and bool(api(u,"IsZoomed",w.BOOL,H)(win)))
        assert near((pdfmax[0],work[1],pdfmax[2],pdfmax[3]),work)
        key();assert near(client("PDF fullscreen from maximized",lambda rect:near(rect,screen)),screen)
        key();assert near(client("PDF back to maximized",lambda rect:near(rect,pdfmax)),pdfmax)
        if "--both" not in sys.argv:
            post(win,0x10,0,0)
            win=main
            assert near(client("main after redock"),maximum) and not hwnd(True)
        else:
            win=main
            assert hwnd(True)
        record("PASS independent PDF normal, full screen, maximized, full screen",("close together" if "--both" in sys.argv else "redock"))
    if not capture and "--quick" not in sys.argv:record("PASS system maximize, F11, F11, restore, F11, F11",len(screens),"screen(s)")
finally:
    killed=False
    if proc.handle:
        if (h:=hwnd()):post(h,0x10,0,0)
        started=time.monotonic()
        result=wait(proc.handle,4500)
        record("wait",result,"seconds",round(time.monotonic()-started,3))
        if result!=0:
            killed=True
            api(k,"TerminateProcess",w.BOOL,H,D)(proc.handle,1)
            wait(proc.handle,2500)
        status=D()
        assert api(k,"GetExitCodeProcess",w.BOOL,H,P)(proc.handle,c.byref(status))
        record("exit",status.value,"forced",killed)
        for h in proc.handle,proc.thread:api(k,"CloseHandle",w.BOOL,H)(h)
    api(u,"CloseDesktop",w.BOOL,H)(desk)
    log.close()
assert not killed and status.value==0,"abnormal exit"
if (qa/"stderr.log").exists():
    errors=(qa/"stderr.log").read_text(encoding="utf8",errors="replace")
    assert not any(marker in errors for marker in ("qrc:/qml/", "ReferenceError", "TypeError", "Session error")),errors
