// Two builds, four processes, one pre-edit snapshot. Keep every trial.
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {registerHooks} from 'node:module'
import {spawn,spawnSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
registerHooks({resolve(id,ctx,next){return next(id.startsWith('.')&&!path.extname(id)?id+'.ts':id,ctx)}})
const {parseWorkspace}=await import('../../src/core/markdown.ts')
const lane=fileURLToPath(new URL('../out/pair-core',import.meta.url))
const root=path.join(lane,'qa','fault-'+randomUUID().slice(0,8))
const exe=(ocr,name)=>path.join(lane,'stable31',ocr?'build-ocr':'build',name+'.exe')
fs.mkdirSync(root)
console.log(root)
const log=s=>fs.appendFileSync(path.join(root,'writers.log'),s+'\n')
const owners=['liteA','ocrB','liteC','ocrD']
const wins=Object.fromEntries(owners.map(x=>[x,0]))
const config=cwd=>({cwd,windowsHide:true,timeout:30000,env:{...process.env,TMP:cwd,TEMP:cwd,FOLIO_TEST_LIFECYCLE:'1',QT_FORCE_STDERR_LOGGING:'1'}})
for(let i=1;i<=64;++i){
 const cwd=path.join(root,'trial-'+i)
 fs.mkdirSync(cwd)
 fs.writeFileSync(path.join(cwd,'test-only'),'private',{flag:'wx'})
 const build=spawnSync(exe(false,'corefault'),['setup'],config(cwd))
 assert.equal(build.status,0)
 const sample=path.join(cwd,'sample')
 const group=owners.map(writer=>{
    const loc=path.join(cwd,writer)
    fs.mkdirSync(loc)
    const child=spawn(exe(writer.startsWith('ocr'),'corecheck'),['submit',sample.replaceAll('\\','/'),writer],config(loc))
    child.stderr.pipe(fs.createWriteStream(path.join(loc,'stderr.log')))
    child.stdout.resume()
    const done=new Promise(resolve=>{child.on('error',e=>resolve(String(e)));child.on('close',resolve)})
    return {writer,child,done}
 })
 const allReady=()=>owners.every(name=>fs.existsSync(path.join(sample,name+'.ready')))
 try{
   const deadline=Date.now()+9500
   while(!allReady()&&Date.now()<deadline&&group.every(g=>g.child.exitCode===null))await wait(5)
   assert(allReady(),'writers failed to load snapshot')
   fs.writeFileSync(path.join(sample,'go'),'1',{flag:'wx'})
   const codes=await Promise.all(group.map(g=>g.done))
   assert.deepEqual(codes,[0,0,0,0])
 }finally{
   for(const {child} of group)if(child.exitCode===null&&child.signalCode===null)child.kill()
 }
 const read=name=>fs.readFileSync(path.join(sample,name),'utf8')
 const winners=owners.filter(n=>read(n+'.result')==='ok')
 assert.equal(winners.length,1)
 const winner=winners[0]
 wins[winner]++
 const md=fs.readdirSync(path.join(sample,'documents')).find(f=>f.endsWith('.md'))
 const ws=parseWorkspace({['documents/'+md]:read('documents/'+md),'.chenxi/index.json':read('.chenxi/index.json')})
 assert.equal(Object.keys(ws.segments).length,1)
 assert.equal(Object.values(ws.segments)[0].body,winner)
 const meta=fs.readdirSync(path.join(sample,'.chenxi'))
 assert(!meta.some(n=>['.write-lock','.pending.json'].includes(n)||n.endsWith('.owner')))
 const drafts=meta.filter(n=>/^native-draft-.*\.json$/.test(n)).map(n=>JSON.parse(read('.chenxi/'+n)))
 assert(drafts.every(d=>d.conflict===true))
 assert.deepEqual(drafts.map(d=>d.body).sort(),owners.filter(n=>n!==winner).sort())
 log('PASS '+i+' pid='+group.map(g=>g.child.pid).join(',')+' winner='+winner+' drafts='+drafts.map(d=>d.body).join(','))
}
const result=JSON.stringify({rounds:64,writers:256,committed:64,preserved:192,wins})
log(result)
console.log(result)
