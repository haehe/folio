"""Exercise the original unpacked extension only against an ephemeral loopback page and test Folio."""
import base64,json,os,pathlib,re,sys,tempfile,time,threading
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from playwright.sync_api import sync_playwright
root=pathlib.Path(__file__).resolve().parents[1]
trial=pathlib.Path(sys.argv[1]).resolve()
assert trial.parent==root/"out" and re.fullmatch(r"launch-[a-f\d-]+",trial.name)
ext=(trial/sys.argv[2]/"folio-chrome-companion").resolve()
assert ext.is_relative_to(trial) and (ext/"manifest.json").exists()
folder=trial/"测试副本"
assert (folder/".chenxi/native-sample").exists()
port=int(sys.argv[3])
token=sys.stdin.readline().strip()
assert re.fullmatch(r"folio_ext_[0-9a-f]{64}",token) and 17369<=port<17389
os.environ["PLAYWRIGHT_BROWSERS_PATH"]=str(root/".tools/qa-browsers")
os.environ["TEMP"]=os.environ["TMP"]=str(trial)
class Local(BaseHTTPRequestHandler):
    def log_message(self,*a):pass
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type","text/html;charset=utf-8")
        self.end_headers()
        self.wfile.write("""<!doctype html><html><head><title>拾序离线试读</title>
<style>body{margin:90px;background:#fafaf7;color:#151715}p{font:26px Georgia}div.plot{margin-top:130px;background:#f1f1ec;color:#3569bf;padding:20px;width:420px;font:44px Georgia}</style></head>
<body><p>Isolated reading sample. No external links.</p><div class="plot">y = sin(x) + 2</div></body></html>""".encode())
server=ThreadingHTTPServer(("127.0.0.1",0),Local)
threading.Thread(target=server.serve_forever,daemon=True).start()
url=f"http://127.0.0.1:{server.server_port}/"
def eventually(test,ticks=80):
    for _ in range(ticks):
        try:
            if test():return
        except (OSError,ValueError,KeyError):pass
        time.sleep(.12)
    raise RuntimeError("The selected test item was not saved")
def text():return (folder/"documents/inbox.md").read_text(encoding="utf-8")
def index():return json.loads((folder/".chenxi/index.json").read_text(encoding="utf-8"))
def settled():
    rows=list(index().get("formulaAttachments",{}).values())
    return rows and all(a.get("ocrStatus") in ["failed","ready","confirmed"] for a in rows)
with sync_playwright() as pw,tempfile.TemporaryDirectory(dir=trial,prefix="browser-") as profile:
    ctx=pw.chromium.launch_persistent_context(profile,channel="chromium",headless=True,viewport={"width":1152,"height":800},
        args=[f"--disable-extensions-except={ext}",f"--load-extension={ext}","--disable-background-networking",
              "--no-first-run","--no-default-browser-check","--disable-sync","--proxy-server=127.0.0.1:1",
              "--proxy-bypass-list=127.0.0.1","--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1"])
    ctx.set_default_timeout(7000)
    page=None
    try:
        worker=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker")
        setup=ctx.pages[0]
        setup.goto(worker.url.rsplit("/",1)[0]+"/popup.html")
        setup.locator("#port").fill(str(port));setup.locator("#token").fill(token)
        setup.locator("#save").click();setup.wait_for_timeout(440)
        page=ctx.new_page();page.goto(url)
        orb=page.locator(".folio-orb-button")
        orb.click()
        page.locator("select.folio-orb-select option[value=inbox]").wait_for(state="attached")
        docs=page.locator("select.folio-orb-select")
        docs.select_option("inbox")
        page.wait_for_timeout(520)
        page.locator(".folio-orb-toggle input").check()
        eventually(lambda:index()["documents"]["inbox"]["pdfStreamSession"]["enabled"])
        page.screenshot(path=trial/"orb.png")
        print("PASS Chromium isolated popup, orb, note switching, stream toggle",flush=True)
        orb.click()
        page.locator("p").click(click_count=3)
        page.locator(".folio-selection-pill button").click()
        eventually(lambda:"Isolated reading sample." in text())
        print("PASS real DOM text selection and source into inbox",flush=True)
        page.mouse.click(800,460);page.wait_for_timeout(1400)
        fixture="data:image/png;base64,"+base64.b64encode(page.screenshot()).decode()
        for name,button in [("chart","框选图表（原彩）"),("formula","框选公式（自动适应 + OCR）")]:
            page.wait_for_timeout(1400)
            orb.click()
            page.get_by_text(button,exact=True).click()
            page.wait_for_timeout(950)
            if page.get_by_text("图表 · 原彩",exact=True).count()==0 and "activeTab" in page.locator(".folio-orb-menu").inner_text():
                page.screenshot(path=trial/"activeTab.png")
                # Try the unmodified manifest shortcut in this private test tab. A command may grant activeTab.
                page.keyboard.press("Alt+Shift+"+("g" if name=="chart" else "f"))
                page.wait_for_timeout(1050)
                if page.get_by_text("图表 · 原彩",exact=True).count():
                    print("PASS captureVisibleTab via extension command on localhost",flush=True)
            if page.get_by_text("图表 · 原彩",exact=True).count()==0 and "activeTab" in page.locator(".folio-orb-menu").inner_text():
                print("LIMIT captureVisibleTab requires an action grant in headless Chromium. Using only the generated localhost page PNG as input to the original overlay.",flush=True)
                # The test adapter supplies a fixed local input. No extra browser permissions, no change on disk.
                worker.evaluate("(png)=>{chrome.tabs.captureVisibleTab=async()=>png}",fixture)
                page.get_by_text(button,exact=True).click()
            page.get_by_text("图表 · 原彩",exact=True).wait_for()
            page.wait_for_timeout(400)
            page.mouse.move(100,260);page.mouse.down();page.mouse.move(465,330,steps=15)
            page.wait_for_timeout(130)
            page.screenshot(path=trial/(name+".png"))
            page.mouse.up()
            eventually(lambda:text().count("![](../assets/")>=(1 if name=="chart" else 2))
            print("PASS browser overlay",name,"and image in native sample",flush=True)
        eventually(settled,470)
        rows=list(index()["formulaAttachments"].values())
        assert any(a["source"]["page"]==1 and (folder/a["cropAsset"]).is_file() for a in rows)
        print("PASS formula attachment persisted",rows[-1]["ocrStatus"],flush=True)
    except Exception:
        if page:page.screenshot(path=trial/"browser-failure.png")
        raise
    finally:ctx.close()
server.shutdown()
