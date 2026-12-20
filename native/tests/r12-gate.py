"""Negative release checks, only in a temporary copy of the lite package."""
import sys, tempfile, shutil
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools'))
from compliance import ROOT, audit, read, imports

lane=ROOT/'out/r12'
policy=read(ROOT/'tools/approved.json')
def reject(label, fn, reason):
    try:fn()
    except ValueError as exc:
        if reason not in str(exc):raise
        print('PASS rejected',label)
    else:raise AssertionError(label)

with tempfile.TemporaryDirectory(dir=lane) as tmp:
    folder=Path(tmp)/'copy'
    shutil.copytree(lane/'Folio-x64-r12-lite',folder)
    run=lambda:audit(folder,False,policy,lane/'out/editor-meta.json')
    for name in ('Qt6HttpServer.dll','res/fonts/old.ttf','qml/unknown.dll','ocr/unreviewed.onnx','unused.js'):
        file=folder/name
        file.parent.mkdir(exist_ok=True,parents=True)
        file.write_bytes(b'unreviewed')
        reject(name,run,'unexpected or changed')
        file.unlink()
    for name in ('licenses/Qt/LGPL-3.0-only.txt','licenses/KaTeX-Fonts.txt','folio-chrome-companion/LICENSE'):
        f=folder/name
        data=f.read_bytes()
        f.unlink()
        reject(name,run,'missing')
        f.write_bytes(data)
    exe=folder/'Folio.exe'
    with exe.open('ab') as fd:fd.write('Qt6HttpServer.dll'.encode('utf-16le'))
    reject('retired DLL reference',lambda:imports(exe),'forbidden reference')
