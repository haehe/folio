"""Check the packaged CPU, DirectML, and missing-accelerator paths with the same crop."""
from pathlib import Path
import json, os, re, shutil, subprocess, tempfile, time, sys
root=Path(__file__).resolve().parents[1]
out=root/"out"
if len(sys.argv)==3:
    package=Path(sys.argv[1]).resolve()
    trial=Path(sys.argv[2]).resolve()
    assert trial.parent==out/"proof-r12" and package.is_relative_to(out/"r12")
    sample=trial/"out/ui-test"
else:
    log=(out/"full-formula-r11.log").read_text(encoding="utf-8-sig")
    trial=Path([v[12:] for v in log.splitlines() if v.startswith("Test output ")][-1]).resolve()
    assert trial.parent==out and re.fullmatch("launch-[a-f0-9-]+",trial.name)
    package=trial/"Folio-x64-r11"
    sample=trial/"测试副本"
assert (sample/".chenxi/native-sample").exists()
index=json.loads((sample/".chenxi/index.json").read_bytes())
row=next(iter(index["formulaAttachments"].values()))
crop=(sample/row["cropAsset"]).resolve()
assert crop.is_relative_to(sample) and crop.suffix==".png"
image=crop.read_bytes()
def run(folder,mode,label):
    start=time.monotonic()
    env={**os.environ,"PATH":os.pathsep.join([str(package),os.path.join(os.environ["SystemRoot"],"System32")])}
    proc=subprocess.run([str(folder/"FolioOCR.exe"),str(package/"ocr"),mode],input=image,capture_output=True,cwd=folder,env=env,timeout=90)
    diag=proc.stderr.decode("utf-8","replace").strip()
    print(label,proc.returncode,round(time.monotonic()-start,3),diag,len(proc.stdout),"bytes")
    assert proc.returncode==0 and b"omega" in proc.stdout
    return diag,proc.stdout
cpu,expected=run(package,"cpu","cpu")
assert "backend=cpu" in cpu
dml,result=run(package,"directml","hardware")
assert "backend=directml" in dml or ("DML unavailable" in dml and "backend=cpu" in dml)
print("Matching output from both backends",result==expected)
with tempfile.TemporaryDirectory(prefix="no-dml-",dir=trial) as tmp:
    folder=Path(tmp)
    (folder/"ocr").mkdir()
    shutil.copyfile(package/"FolioOCR.exe",folder/"FolioOCR.exe")
    for dll in (package/"ocr").glob("*.dll"):
        shutil.copyfile(dll,folder/"ocr"/dll.name)
    diag,actual=run(folder,"directml","missing accelerator")
    assert "DML unavailable" in diag and "backend=cpu" in diag and actual==expected
print("PASS packaged OCR worker and CPU fallback on missing DirectML")
