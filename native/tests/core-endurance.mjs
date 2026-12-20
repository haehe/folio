// Read-only independent check. Do not open the sample with a repairing loader.
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {registerHooks} from 'node:module'
registerHooks({resolve(id,ctx,next){return next(id.startsWith('.')&&!path.extname(id)?id+'.ts':id,ctx)}})
const {parseWorkspace}=await import('../../src/core/markdown.ts')
const lane=fileURLToPath(new URL('../out/pair-core',import.meta.url))
for(const id of process.argv.slice(2)){
  assert.match(id,/^incident-[0-9a-f]{8}\/new-(ocr|lite)-[0-9a-f]{8}$/)
  const root=path.join(lane,id)
  const read=name=>{
    const file=path.join(root,name)
    assert.equal(fs.realpathSync.native(file),file)
    return fs.readFileSync(file,'utf8')
  }
  const log=read('driver.log'),events=read('events.log')
  assert.match(log,/PASS replay soak/)
  assert.match(log,/ exit=0\s*$/)
  for(const msg of ['aboutToQuit','main destroyed','session destroyed'])assert.ok(events.includes(msg),msg)
  assert.doesNotMatch(events,/ failed |renderer error|driver failed/)
  const expected=JSON.parse(read('expected.json'))
  assert.equal(Object.keys(expected).length,32)
  const meta='out/endurance/.chenxi/'
  assert.deepEqual(fs.readdirSync(path.join(root,meta)).sort(),['index.json','native-sample'])
  assert.equal(read(meta+'native-sample'),'FolioNative-1\n')
  const files={'.chenxi/index.json':read(meta+'index.json')}
  for(const dir of ['documents','concepts'])for(const f of fs.readdirSync(path.join(root,'out/endurance',dir))){
    assert.match(f,/\.md$/)
    files[dir+'/'+f]=read('out/endurance/'+dir+'/'+f)
  }
  const ws=parseWorkspace(files)
  assert.equal(ws.documents.length,1)
  assert.equal(ws.documents[0].items.length,32)
  const actual=Object.fromEntries(Object.values(ws.segments).map(s=>[s.title,s.body]))
  assert.deepEqual(actual,expected)
  const index=JSON.parse(files['.chenxi/index.json'])
  assert.deepEqual(Object.keys(index.segments).sort(),Object.keys(ws.segments).sort())
  const [header,...rows]=read('soak.csv').trim().split(/\r?\n/)
  const stats=rows.map(row=>Object.fromEntries(header.split(',').map((k,i)=>[k,Number(row.split(',')[i])])))
  const end=stats.at(-1)
  assert.ok(end.ms>=720000)
  assert.equal(end.reopens,Math.floor(end.commits/80))
  assert.equal(end.undoRedo,Math.floor(end.commits/31))
  assert.ok(events.includes('PASS workload commits='+end.commits))
  const high=key=>Math.max(...stats.map(s=>s[key]))
  console.log(JSON.stringify({id,exe:log.match(/SHA256=([A-F0-9]+)/)[1],readback:32,...end,
    maxHandles:high('handles'),maxPrivate:high('privateBytes'),maxWorking:high('workingSet')}))
}
