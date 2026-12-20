// Restore only disposable copies of this investigation's synthetic faults.
import fs from 'node:fs'
import path from 'node:path'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {registerHooks} from 'node:module'
import {createHash,randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
registerHooks({resolve(id,ctx,next){return next(id.startsWith('.')&&!path.extname(id)?id+'.ts':id,ctx)}})
const {parseWorkspace}=await import('../../src/core/markdown.ts')
const base=fileURLToPath(new URL('../out/pair-core',import.meta.url))
const [stage,variant,incident,...ids]=process.argv.slice(2)
assert(['merged','merged-r3','stable31','native'].includes(stage))
assert(['build','build-ocr'].includes(variant))
assert.match(incident,/^incident-[0-9a-f]{8}$/)
assert(ids.length)
const run=path.join(base,'qa','recovery-'+randomUUID().slice(0,8))
fs.mkdirSync(run)
console.log(run)
function record(...parts){
  fs.appendFileSync(path.join(run,'restore.log'),parts.join(' ')+'\n')
  console.log(...parts)
}
function inventory(dir){
  const list={}
  const visit=(p,key)=>{
    const stat=fs.lstatSync(p)
    assert(!stat.isSymbolicLink())
    if(stat.isDirectory())for(const name of fs.readdirSync(p))visit(path.join(p,name),key?key+'/'+name:name)
    else{
      assert(stat.isFile())
      list[key]=createHash('sha256').update(fs.readFileSync(p)).digest('hex')
    }
  }
  visit(dir,'')
  return list
}
for(const id of ids){
  assert.match(id,/^(r11|new-(lite|ocr))-[0-9a-f]{8}$/)
  const trial=path.join(base,incident,id)
  const mode=fs.readFileSync(path.join(trial,'driver.log'),'utf8').match(/scenario=([\w-]+)/)[1]
  assert(['title-focus','unwind-focus','unwind-absent','missing-late','missing-concepts','outside','writer-busy'].includes(mode))
  const out=path.join(trial,'out')
  const src=path.join(out,mode.startsWith('unwind-')?'before-unwind':fs.readdirSync(out).find(x=>x.startsWith('interaction-')),'新库')
  const before=inventory(src)
  assert.equal(fs.readFileSync(path.join(src,'.chenxi/native-sample'),'utf8').trim(),'FolioNative-1')
  const cwd=path.join(run,id)
  const sample=path.join(cwd,'sample')
  fs.mkdirSync(cwd)
  fs.cpSync(src,sample,{recursive:true,force:false,errorOnExist:true})
  assert.deepEqual(before,inventory(sample))
  const result=spawnSync(path.join(base,stage,variant,'corecheck.exe'),['recover'],{cwd,windowsHide:true,encoding:'utf8',
    timeout:40000,env:{...process.env,TEMP:cwd,TMP:cwd,FOLIO_TEST_LIFECYCLE:'1',QT_FORCE_STDERR_LOGGING:'1'}})
  record(id,mode,result.status,result.stderr.trim())
  assert.deepEqual(inventory(src),before)
  assert.equal(result.status,0)
  const after=inventory(sample)
  const files=Object.fromEntries(Object.keys(after).filter(k=>k.endsWith('.md')||k==='.chenxi/index.json')
    .map(k=>[k,fs.readFileSync(path.join(sample,k),'utf8')]))
  const ws=parseWorkspace(files)
  const blocks=ws.documents.find(d=>d.title==='第一篇笔记').items.map(p=>ws.segments[p.segmentId])
  assert.equal(blocks[0].body,'第一行\n第二行')
  if(mode==='title-focus'||mode==='unwind-focus'){
    assert.equal(blocks.length,1)
    assert.deepEqual(after,before)
  }else{
    assert.equal(blocks.length,2)
    assert.equal(blocks[1].title,'终点')
    assert.equal(blocks[1].body,'$$\\alpha$$\n结论')
    assert(!Object.keys(after).some(k=>k.includes('native-draft')))
    if(mode==='outside')assert.equal(after['documents/other.md'],before['documents/other.md'])
  }
  record('PASS original parseWorkspace and unchanged evidence',id,JSON.stringify(blocks.map(b=>[b.title,b.body])))
}
