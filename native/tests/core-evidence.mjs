// Read-only check of the original parser against dedicated, preserved trial directories.
import {readFileSync, readdirSync, existsSync, lstatSync} from 'node:fs'
import {createHash} from 'node:crypto'
import path from 'node:path'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {registerHooks} from 'node:module'
registerHooks({resolve(id,ctx,next){return next(id.startsWith('.')&&!path.extname(id)?id+'.ts':id,ctx)}})
const {parseWorkspace}=await import('../../src/core/markdown.ts')
const base=fileURLToPath(new URL('../out/pair-core',import.meta.url))
const [run,...ids]=process.argv.slice(2)
assert.match(run,/^incident-[0-9a-f]{8}$/)
const root=path.join(base,run)
function child(dir,name){
  assert.match(name,/^[\w.-]+$/)
  assert(!['.','..'].includes(name))
  const target=path.join(dir,name)
  assert(!lstatSync(target).isSymbolicLink())
  return target
}
function load(dir){
  const files={}
  const marker=child(child(dir,'.chenxi'),'native-sample')
  assert.equal(readFileSync(marker,'utf8').trim(),'FolioNative-1')
  for(const sub of ['documents','concepts','.chenxi']){
    const source=child(dir,sub)
    for(const name of readdirSync(source)){
      if(sub==='.chenxi'?name==='index.json':name.endsWith('.md')){
        files[sub+'/'+name]=readFileSync(child(source,name),'utf8')
      }
    }
  }
  return parseWorkspace(files)
}
const hash=file=>createHash('sha256').update(readFileSync(file)).digest('hex')
if(existsSync(path.join(root,'bench-after'))){
  const before=child(root,'bench-before'), after=child(root,'bench-after')
  assert.equal(hash(child(before,'fixture.folio.json')),hash(child(after,'fixture.folio.json')))
  const manifest=folder=>{
    const entries={}
    for(const name of readdirSync(folder,{recursive:true}).sort()){
      const file=path.join(folder,name)
      assert(!lstatSync(file).isSymbolicLink())
      if(lstatSync(file).isFile())entries[name]=hash(file)
    }
    return entries
  }
  const expected=manifest(child(before,'target'))
  assert.deepEqual(manifest(child(after,'target')),expected)
  const ws=load(child(after,'target'))
  assert.equal(ws.documents.length,3)
  assert.equal(ws.documents.flatMap(d=>d.items).length,5)
  console.log('PASS all imported files identical to baseline, 3 documents, 5 blocks',expected)
}
for(const id of ids){
  assert.match(id,/^(r11|new-(lite|ocr))-[a-f0-9]{8}$/)
  const trial=child(root,id)
  const scenario=readFileSync(child(trial,'driver.log'),'utf8').match(/scenario=([\w-]+)/)[1]
  const out=child(trial,'out')
  const work=child(out,scenario.startsWith('unwind-')?'before-unwind':readdirSync(out).find(a=>a.startsWith('interaction-')))
  const folder=path.join(work,'新库')
  assert(!lstatSync(folder).isSymbolicLink())
  const ws=load(folder),doc=ws.documents.find(d=>d.title==='第一篇笔记')
  const blocks=doc.items.map(p=>ws.segments[p.segmentId])
  assert.equal(blocks[0].title,'起点')
  assert.equal(blocks[0].body,'第一行\n第二行')
  const final='$$\\alpha$$\n结论'
  const partial=['writer-busy','outside'].includes(scenario)
  const blank=['unwind-absent','missing-late'].includes(scenario)&&id.startsWith('new-')
  const incomplete=!blank&&['title-focus','unwind-focus','unwind-absent','missing-concepts','missing-late'].includes(scenario)
  assert.equal(blocks.length,incomplete?1:2)
  if(!incomplete){
    assert.equal(blocks[1].title,'终点')
    assert.equal(blocks[1].body,blank?'':partial?'$$\\alp':final)
  }
  const dir=child(folder,'.chenxi')
  const drafts=readdirSync(dir).filter(n=>/^native-draft.*\.json$/.test(n))
    .map(n=>JSON.parse(readFileSync(child(dir,n),'utf8')))
  if(incomplete||partial||blank)assert(drafts.some(d=>d.body===final))
  else assert.equal(drafts.length,0)
  console.log('PASS',id,scenario,blocks.map(b=>[b.title,b.body]),'drafts',drafts.length)
}
