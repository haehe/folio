"""Load every local gallery item in an isolated offline browser and reject blank trial captures."""
from pathlib import Path
from playwright.sync_api import sync_playwright
import os,tempfile
root=Path(__file__).resolve().parents[1]
import sys
gallery=root/("out/proof-r11.1/ui/index.html" if "--hardened" in sys.argv else "out/proof11/ui/index.html")
os.environ["PLAYWRIGHT_BROWSERS_PATH"]=str(root/".tools/qa-browsers")
with tempfile.TemporaryDirectory(dir=root/"out",prefix="gallery-") as tmp,sync_playwright() as pw:
    os.environ["TEMP"]=os.environ["TMP"]=tmp
    ctx=pw.chromium.launch_persistent_context(tmp+"/profile",channel="chromium",headless=True,offline=True,
        args=["--disable-background-networking","--disable-sync","--no-first-run","--disable-extensions","--proxy-server=127.0.0.1:1"])
    # Only serve read-only assets from this gallery, no external requests or file access flags.
    def asset(route):
        url=route.request.url
        base="https://gallery.invalid/"
        name=url.removeprefix(base)
        if url.startswith(base) and name==Path(name).name and (name=="index.html" or name.endswith(".png")):
            route.fulfill(path=gallery.parent/name)
        else:route.abort()
    ctx.route("**/*",asset)
    try:
        page=ctx.pages[0]
        page.set_default_timeout(4500)
        errors=[]
        page.on("pageerror",lambda err:errors.append(str(err)))
        page.goto("https://gallery.invalid/index.html")
        buttons=page.locator("nav button")
        total=buttons.count()
        assert total>=13
        names=set()
        for i in range(total):
            buttons.nth(i).click()
            width,height,colors,url=page.locator("article img").evaluate("""async img=>{
                await img.decode()
                const c=document.createElement('canvas')
                c.width=170;c.height=140
                const ctx=c.getContext('2d')
                ctx.drawImage(img,0,0,170,140)
                return [img.naturalWidth,img.naturalHeight,new Set(new Uint32Array(ctx.getImageData(0,0,170,140).data.buffer)).size,img.getAttribute('src')]
            }""")
            assert width>=236 and height>=80 and colors>=12 and url not in names,(i,width,height,colors,url)
            names.add(url)
            assert page.locator("aside span").count()==(2 if i<13 else 1)
            assert page.locator('button[aria-current="true"]').count()==1
            print(url,width,height,colors)
        assert not errors,errors
        print("PASS",total,"isolated images,",13,"paired,",total-13,"single, no duplicate links, blank frames or missing image paths")
    finally:ctx.close()
