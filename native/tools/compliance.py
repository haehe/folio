"""Offline release gate. No harvesting a new allow list while building."""
from pathlib import Path
import hashlib, json, shutil, sys, zipfile
import pefile

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT/'.tools'
QT = TOOLS/'qt/6.8.3/mingw_64'
SHARED = ROOT.parent/'scripts/licenses'
NOTICES = ROOT/'licenses'
APP = {'Folio.exe','FolioOCR.exe'}
MODULES = ('qtbase','qtdeclarative','qtsvg')
BLOCK = ('qthttpserver','qt6httpserver','microtex','tinyxml2','webengine','electron.exe','node.dll','python3')
def check(cond, msg):
    if not cond:
        raise ValueError(msg)

def sha(path):
    with path.open('rb') as src:
        return hashlib.file_digest(src,'sha256').hexdigest()

def read(path):
    return json.loads(path.read_bytes())

def write(path, value):
    path.write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')

def files(folder):
    for f in sorted(folder.rglob('*')):
        check(not f.is_symlink(),'link '+str(f))
        if f.is_file():
            yield f.relative_to(folder).as_posix(),f

def dependencies(full):
    # These are compiled into the executable, not visible to a DLL-only scanner.
    paths=[*sorted((ROOT/'vendor').rglob('*')),ROOT/'tools/formula-fallback.js']
    paths.extend((TOOLS/'quickjs-0.11.0').glob('*.[ch]'))
    if full:paths.extend((TOOLS/'ort').glob('*.h'))
    k=TOOLS/'editor/node_modules/katex'
    paths.extend([k/'dist/katex.min.js',k/'src/fontMetricsData.js',*sorted((k/'dist/fonts').glob('*.ttf'))])
    return {p.relative_to(ROOT).as_posix():sha(p) for p in sorted(paths) if p.is_file()}

def js_inputs(meta):
    result={}
    for path in read(meta)['inputs']:
        if 'node_modules/' not in path:
            continue
        rel=path.split('node_modules/')[-1]
        check(rel.startswith(('katex/','@cortex-js/compute-engine/','@arnog/colors/','complex.js/')), 'unreviewed JS '+rel)
        result[rel]=sha(ROOT/path)
    check(result,'empty esbuild dependency graph')
    return result

def qt_index():
    table={}
    for module in MODULES:
        for item in read(QT/'sbom'/(module+'-6.8.3.spdx.json'))['files']:
            table[item['fileName'].removeprefix('./')]=(module,item)
    return table

def imports(path):
    b=path.read_bytes().lower()
    for name in BLOCK:
        check(name.encode() not in b and name.encode('utf-16le') not in b,'forbidden reference '+str(path)+' '+name)
    with pefile.PE(data=path.read_bytes(),fast_load=True) as pe:
        pe.parse_data_directories(directories=[pefile.DIRECTORY_ENTRY['IMAGE_DIRECTORY_ENTRY_'+s] for s in ('IMPORT','DELAY_IMPORT')])
        return {key:[ent.dll.decode('ascii') for ent in getattr(pe,field,[])] for key,field in
                [('imports','DIRECTORY_ENTRY_IMPORT'),('delayImports','DIRECTORY_ENTRY_DELAY_IMPORT')]}

def collect_notices(dest,full):
    dest.mkdir(exist_ok=True)
    shutil.copytree(NOTICES,dest,dirs_exist_ok=True)
    if not full:
        write(dest/'catalog.json',[c for c in read(NOTICES/'catalog.json') if not c['ocr']])
    for file in ('Folio-MIT.txt','KaTeX-Fonts.txt','npm/@arnog_colors-0.7.3-MIT.txt'):
        shutil.copy(SHARED/file,dest)
    for name in ('@cortex-js/compute-engine','complex.js','katex'):
        shutil.copyfile(TOOLS/'editor/node_modules'/name/'LICENSE',dest/(name.split('/')[-1]+'.txt'))
    for src,name in [(ROOT/'vendor/httplib','cpp-httplib'),(ROOT/'vendor/mathjax','MathJax'),(TOOLS/'quickjs-0.11.0','QuickJS-NG')]:
        shutil.copyfile(src/'LICENSE',dest/(name+'.txt'))
    site=TOOLS/'env/Lib/site-packages'
    shutil.copytree(site/'pypdfium2-5.15.2.dist-info/licenses',dest/'pdfium',dirs_exist_ok=True)
    for name in ('gcc','winpthreads','mingw-w64'):
        shutil.copytree(TOOLS/'qt/Tools/mingw1310_64/licenses'/name,dest/'mingw'/name,dirs_exist_ok=True)
    if full:
        for file in ('Microsoft-DirectML-1.15.4.txt','Pix2Text.txt','Pix2Text-MFR-1.5.md','model.json'):
            shutil.copy(SHARED/file,dest)
        for name in ('LICENSE','ThirdPartyNotices.txt'):
            shutil.copyfile(site/'onnxruntime'/name,dest/('onnxruntime-'+name))
            shutil.copyfile(TOOLS/'dml/onnxruntime'/name,dest/('onnxruntime-dml-'+name))

def source_pack(folder):
    source=folder/'Qt-6.8.3-sources'
    source.mkdir(exist_ok=True)
    data=read(NOTICES/'Qt/sources.json')
    for name,spec in data.items():
        check((source/name).is_file() and sha(source/name)==spec['sha256'],'missing/changed Qt source '+name)
    for name in ['BUILD.txt','sources.json']:
        shutil.copy(NOTICES/'Qt'/name,source)
    for name in ['qconfig.pri','qmodule.pri']:
        shutil.copy(QT/'mkspecs'/name,source)
    for module in MODULES:
        shutil.copy(QT/'sbom'/(module+'-6.8.3.spdx.json'),source)
    archive=folder/'Qt-6.8.3-sources.zip'
    with zipfile.ZipFile(archive,'w',compression=zipfile.ZIP_DEFLATED,compresslevel=1) as z:
        for name,p in files(source):
            if name in data or name.endswith(('.pri','.spdx.json')) or name in ('BUILD.txt','sources.json'):
                info=zipfile.ZipInfo(source.name+'/'+name,(2025,3,17,0,0,0))
                info.compress_type=zipfile.ZIP_STORED if name in data else zipfile.ZIP_DEFLATED
                z.writestr(info,p.read_bytes())
    return sha(archive)

def audit(folder,full,policy,meta):
    check(dependencies(full)=={k:v for k,v in policy['embedded'].items() if full or not k.startswith('.tools/ort/')},'embedded fonts, library or vendor source changed')
    check(sha(meta.parent/'editor.js')==policy['editor'],'changed editor bundle, review embedded inputs')
    check(sha(ROOT/'out/icons.json')==policy['icons'],'changed icons')
    check(js_inputs(meta)==policy['js'],'editor input changed')
    check(hashlib.sha256((ROOT.parent/'package-lock.json').read_bytes().replace(b'\r\n',b'\n')).hexdigest()==policy['lock'],'new npm dependency review required')
    check(sha(ROOT/'CMakeLists.txt')==policy['cmake'],'review build dependencies')
    qt=qt_index()
    variant='full' if full else 'lite'
    expected=policy[variant]
    actual={n:sha(f) for n,f in files(folder) if n not in APP and n!='licenses/components.json' and
            (not n.startswith('seed/') or n.startswith('seed/assets/'))}
    for n in actual:
        check(n in expected and expected[n]==actual[n],'unexpected or changed '+n)
    check(expected.keys()==actual.keys(),'missing '+str(expected.keys()-actual.keys()))
    check((folder/'Folio.exe').is_file() and (folder/'FolioOCR.exe').is_file()==full,'edition')
    check(sha(folder/'folio-chrome-companion/LICENSE')==sha(ROOT.parent/'LICENSE'),'extension license')
    rows={}
    for name,f in files(folder):
        if name=='licenses/components.json':continue
        check(not name.lower().startswith(('sample/','res/')) and not any(x in name.lower() for x in BLOCK),'forbidden '+name)
        if name.startswith('seed/') and not name.startswith('seed/assets/'):
            check(name in policy['seed'] and sha(f)==policy['seed'][name],'unreviewed sample '+name)
        item={'sha256':sha(f)}
        if f.suffix.lower() in ('.exe','.dll'):
            item.update(imports(f))
            if name not in APP and name not in policy['runtimes']:
                sdk='bin/'+name if '/' not in name else name if name.startswith('qml/') else 'plugins/'+name
                check(sdk in qt,'unknown native library '+name)
                module,record=qt[sdk]
                check('LGPL-3.0-only' in record['licenseConcluded'] and sha(QT/sdk)==item['sha256'],'Qt license or SDK mismatch '+name)
                item.update(module=module,spdx=record['SPDXID'],license='LGPL-3.0-only')
            elif name in policy['runtimes']:
                item['component']=policy['runtimes'][name]
        rows[name]=item
    check(all(x in rows for x in policy['seed']),'missing seed files')
    check(not any(n.endswith(('.exe','.dll','.js','.onnx')) for n in policy['seed']),'seed executable')
    if full:
        for name,h in read(SHARED/'model.json')['sha256'].items():
            check(rows['ocr/'+name]['sha256']==h,'OCR digest '+name)
    return rows

def package(folder,full,meta):
    policy=read(ROOT/'tools/approved.json')
    collect_notices(folder/'licenses',full)
    rows=audit(folder,full,policy,meta)
    src=source_pack(folder.parent)
    components=read(NOTICES/'catalog.json')
    components=[c for c in components if full or not c.get('ocr')]
    write(folder/'licenses/components.json',dict(product=folder.name,components=components,
        qtSourceArchive='Qt-6.8.3-sources.zip',qtSourceSha256=src,embedded=dependencies(full),js=policy['js'],files=rows))
    target=folder.with_suffix('.zip') if '.' not in folder.name else folder.parent/(folder.name+'.zip')
    with zipfile.ZipFile(target,'w',compression=zipfile.ZIP_DEFLATED,compresslevel=6) as z:
        for name,p in files(folder):z.write(p,folder.name+'/'+name)
    with zipfile.ZipFile(target) as z:
        check(z.testzip() is None,'zip CRC')
        for name,row in rows.items():
            check(hashlib.sha256(z.read(folder.name+'/'+name)).hexdigest()==row['sha256'],'zip payload changed '+name)
    print(target.name,len(rows)+1,'files',sum('imports' in v for v in rows.values()),'PEs',sha(target))

if __name__=='__main__':
    check(len(sys.argv)==4 and sys.argv[2] in ('full','lite'),'compliance.py folder full|lite esbuild-meta')
    package(Path(sys.argv[1]).resolve(),sys.argv[2]=='full',Path(sys.argv[3]).resolve())
