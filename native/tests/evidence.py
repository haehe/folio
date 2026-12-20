"""Make one portable evidence folder and verify every entry. Exclude all profiles and samples."""
import hashlib, json, re, zipfile
from pathlib import Path
from urllib.parse import unquote
root=Path(__file__).resolve().parents[1]
proof=root/"out/proof11"
files={}
def add(path, raw=None):
    src=(root/path).resolve()
    assert src.is_relative_to(root)
    data=src.read_bytes() if raw is None else raw
    if src.suffix==".log":
        # Never collect terminal dumps of connection fields.
        assert not re.search(rb"folio_ext_[a-f0-9]{64}",data)
    files[src.relative_to(root).as_posix()]=data
for ed in ("full","lite"):
    for case in ("audit","bundle","chrome","damage","export","formula","repeat","study","verify","writer"):
        add(f"out/{ed}-{case}-r11.log")
    add(f"out/{ed}-r11.log")
    for case in ("clock","prefs","pairing","portable"):
        add(f"out/proof11/{ed}-{case}.log")
    add(f"out/proof11/{ed}-results.txt")
    result=(proof/(ed+"-results.txt")).read_text(encoding="utf-8")
    for case in ("audit","export","damage","formula","study","writer","bundle","chrome","repeat"):
        assert re.findall(" (PASS|FAILED) "+case+r"\b",result)[-1]=="PASS",case
    assert "PASS EXE remote reflection" in (proof/(ed+"-pairing.log")).read_text(encoding="utf-8")
    assert "PASS actual expiration" in (proof/(ed+"-clock.log")).read_text(encoding="utf-8")
for name in ("original-readback.log","SHA256SUMS.txt","reference.log","original-extended.log","worker.log","gallery.log",
             "narrow-final.log","save-loop-lite.log","save-loop-full.log","failure-marquee.log","marquee.log","full-repaint.log","lite-remote-before.log","remote-after.log",
             "r6-ui.log","r7-ui.log","r9c-ui.log","r10.log","failure-save.log","trace-unmounted.log"):
    add('out/proof11/'+name)
index=(proof/"ui/index.html").read_text(encoding="utf-8-sig")
rows=json.loads(re.search(r"let rows=(.+)",index).group(1))
assert "PASS "+str(len(rows))+" isolated images" in (proof/"gallery.log").read_text(encoding="utf-8")
add("out/proof11/ui/index.html")
for item in rows:
    name=item["url"]
    assert re.fullmatch(r"[\w-]+\.png",name)
    add("out/proof11/ui/"+name)
for name in ("R11验收.md","README.md","续跑.md","v0.7.0功能对照.md"):
    source=(root/name).read_text(encoding="utf-8")
    for link in re.findall(r"\]\(([^)]+)\)",source):
        if link.startswith(('https://','http://','#')):continue
        target=root/unquote(link.split('#')[0])
        if not target.exists() and name=="R11验收.md":raise ValueError(link)
    def local(m):
        label,url=m.groups()
        return m[0] if url in files else label
    # The evidence is standalone. Keep only links to files actually included.
    content=re.sub(r'\[([^\]]+)\]\(([^)]+)\)',local,source)
    add(name,content.encode())
manifest="".join(hashlib.sha256(data).hexdigest()+"  "+name+"\n" for name,data in sorted(files.items()))
add("校验清单.txt",manifest.encode("utf-8"))
add("打开说明.txt","先读 R11验收.md。用浏览器打开 out/proof11/ui/index.html 逐张核对。原版回读在 out/proof11/original-readback.log。本压缩包不含应用、个人笔记或配置文件。部分日志的中文输出受控制台编码影响。".encode())
archive=root/"out/Folio-R11-验收证据.zip"
if archive.exists():raise FileExistsError(archive)
with zipfile.ZipFile(archive,"x",zipfile.ZIP_DEFLATED,compresslevel=5) as z:
    for name,data in sorted(files.items()):z.writestr(name,data)
with zipfile.ZipFile(archive) as z:
    assert z.testzip() is None and len(z.namelist())==len(files)
    for name,data in files.items():assert z.read(name)==data
print("PASS",len(files),"evidence files verified,",len(rows),"images,",archive.stat().st_size,"bytes",hashlib.sha256(archive.read_bytes()).hexdigest())
