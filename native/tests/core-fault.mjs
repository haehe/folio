// Private-process crash matrix. Never accept a caller-provided library path.
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {registerHooks} from 'node:module'
import {randomUUID} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {Vault} from '../../electron/vault.cjs'
registerHooks({resolve(id,ctx,next){return next(id.startsWith('.')&&!path.extname(id)?id+'.ts':id,ctx)}})
const {parseWorkspace}=await import('../../src/core/markdown.ts')
const lane=fileURLToPath(new URL('../out/pair-core',import.meta.url))
const exe=path.join(lane,'stable31',process.argv.includes('--lite')?'build':'build-ocr','corefault.exe')
const root=path.join(lane,'qa','fault-'+randomUUID().slice(0,8))
fs.mkdirSync(root)
console.log(root)
const write=(file,bytes)=>fs.writeFileSync(file,bytes,{flag:'wx'})
const bytes=file=>fs.readFileSync(file,'utf8')
function log(...parts){fs.appendFileSync(path.join(root,'summary.log'),parts.join(' ')+'\n')}
let passed=0,failed=0,cuts=0,full=0
async function run(id,fn){
 const cwd=path.join(root,id)
 fs.mkdirSync(cwd)
 write(path.join(cwd,'test-only'),'private')
 const invoke=(expect,...args)=>{
    const r=spawnSync(exe,args,{cwd,windowsHide:true,timeout:15000,encoding:'utf8',env:{...process.env,TEMP:cwd,TMP:cwd}})
    fs.appendFileSync(path.join(cwd,'result.log'),args.join(' ')+' code='+r.status+' '+r.stderr?.trim()+'\n')
    if(r.status!==expect)throw new Error(args.join(' ')+': expected '+expect+' got '+r.status+' '+(r.stderr||r.error||''))
    if(expect===86){assert.match(r.stderr,/CUT /);++cuts}
    if(expect===87){assert.match(r.stderr,/FULL /);++full}
 }
 const dir=path.join(cwd,'sample'),journal=path.join(dir,'.chenxi/.pending.json')
 const verify=(body,draft)=>{
    invoke(0,'verify',body,...draft?[draft]:[])
    const note=fs.readdirSync(path.join(dir,'documents')).find(x=>x.endsWith('.md'))
    const index=bytes(path.join(dir,'.chenxi/index.json'))
    const ws=parseWorkspace({['documents/'+note]:bytes(path.join(dir,'documents',note)),'.chenxi/index.json':index})
    assert.equal(Object.values(ws.segments)[0].body,body)
    assert.equal(Object.values(JSON.parse(index).documents)[0].trialRevision,body==='after-write'?2:undefined)
    assert(!fs.existsSync(journal))
 }
 try{
   invoke(0,'setup')
   await fn({invoke,cwd,dir,journal,verify})
   log('PASS',id);passed++
 }catch(error){log('FAIL',id,error.message);console.error('FAIL',id,error.message);failed++}
}
for(const kind of ['payload','missing-step','truncation']){
 await run('corrupt-'+kind,({invoke,dir,journal})=>{
    invoke(86,'write','cut','journal','published')
    const before=bytes(path.join(dir,'.chenxi/index.json'))
    const contents=bytes(journal)
    const corrupted=kind==='payload'?contents.replace('after-write','wrong-write'):
      kind==='truncation'?contents.slice(0,-3):JSON.stringify(JSON.parse(contents).slice(0,1))
    assert.notEqual(contents,corrupted)
    fs.writeFileSync(journal,corrupted)
    invoke(1,'verify','wrong-write')
    assert.equal(bytes(journal),corrupted)
    assert.equal(bytes(path.join(dir,'.chenxi/index.json')),before)
 })
}
if(!process.argv.includes('--probe')){
 for(const mode of ['cut','full'])for(const target of ['owner','journal','index','markdown','draft','image','pdf','bundle']){
   for(const phase of ['before','partial','flush','commit',...(mode==='cut'?['published',...(['image','pdf'].includes(target)?['staged']:[])]:[])]){
     await run([mode,target,phase].join('-'),({cwd,dir,invoke,verify})=>{
       const op=['draft','image','pdf','bundle'].includes(target)?target:'write'
       if(op==='pdf')write(path.join(cwd,'artificial.pdf'),Buffer.concat([Buffer.from('%PDF-1.4\n'),Buffer.alloc(1_300_000,32)]))
       invoke(mode==='cut'?86:87,op,mode,target,phase)
       const durable=phase==='published'
       const saved=['index','markdown'].includes(target)||(target==='journal'&&durable)
       verify(saved?'after-write':'before-write',target==='draft'?(durable?'after-draft':'before-draft'):undefined)
       if(op==='bundle'){
         assert(!fs.existsSync(path.join(cwd,'sample.folio.json')))
         invoke(0,'export')
         assert.equal(JSON.parse(bytes(path.join(cwd,'sample.folio.json'))).format,'folio-workspace-bundle')
       }
       if(op==='image'||op==='pdf'){
         invoke(0,'export')
         const files=fs.readdirSync(path.join(dir,'assets'))
         assert.equal(files.length,durable?1:0)
         if(durable)assert.deepEqual(fs.readFileSync(path.join(dir,'assets',files[0])),op==='image'?Buffer.alloc(65536,105):fs.readFileSync(path.join(cwd,'artificial.pdf')))
       }
     })
   }
 }
 for(const mode of ['full','cut'])for(const target of ['index','markdown']){
    await run('replay-'+mode+'-'+target,({invoke,verify})=>{
       invoke(86,'write','cut','journal','published')
       invoke(mode==='full'?87:86,'recover',mode,target,'partial')
       verify('after-write')
    })
 }
 await run('conflict',({invoke,dir,verify})=>{
   invoke(86,'write','cut','index','published')
   const file=path.join(dir,'documents',fs.readdirSync(path.join(dir,'documents')).find(n=>n.endsWith('.md')))
   fs.writeFileSync(file,bytes(file).replace('before-write','external'))
   verify('external')
   assert(fs.readdirSync(path.join(dir,'.chenxi')).some(x=>x.startsWith('.conflict-')))
 })
 // Model a volatile write cache where both directory entries survive,
 // but either file may independently land before power is lost. Never
 // guess an absent journal: all these states have a durable intent record.
 for(const mask of [0,1,2,3])await run('power-order-'+mask,({invoke,dir,journal,verify})=>{
   invoke(86,'write','cut','journal','published')
   const steps=JSON.parse(bytes(journal))
   assert.equal(steps.length,2)
   for(const step of steps){
     const bit=step.key==='.chenxi/index.json'?1:2
     assert.equal(bytes(path.join(dir,step.key)),step.previous)
     if(mask&bit)fs.writeFileSync(path.join(dir,step.key),step.after)
   }
   verify('after-write')
 })
 // Leave an interrupted transaction with an external third version.
 // Fail during rollback itself, then check both copies and the next boot.
 for(const mode of ['full','cut'])for(const phase of ['partial','flush','commit'])await run('rollback-'+mode+'-'+phase,({invoke,dir,journal,verify})=>{
   invoke(86,'write','cut','index','published')
   const intent=bytes(journal)
   const note=path.join(dir,'documents',fs.readdirSync(path.join(dir,'documents')).find(n=>n.endsWith('.md')))
   const external=bytes(note).replace('before-write','external')
   fs.writeFileSync(note,external)
   invoke(mode==='full'?87:86,'recover',mode,'index',phase)
   assert.equal(bytes(note),external)
   assert.equal(bytes(journal),intent)
   verify('external')
   const copy=fs.readdirSync(path.join(dir,'.chenxi')).find(x=>x.startsWith('.conflict-'))
   assert.equal(bytes(path.join(dir,'.chenxi',copy)),intent)
   assert.equal(bytes(note),external)
 })
 await run('electron-recovery',async({invoke,dir,verify})=>{
   invoke(86,'write','cut','index','published')
   const opened=await Vault.open(dir)
   const ws=parseWorkspace((await opened.load()).files)
   assert.equal(Object.values(ws.segments)[0].body,'after-write')
   verify('after-write')
 })
 await run('legacy-journal',({invoke,journal,verify})=>{
    invoke(86,'write','cut','journal','published')
    const changes=JSON.parse(bytes(journal)).map(({key,before,previous,after})=>({key,before,previous,after}))
    fs.writeFileSync(journal,JSON.stringify(changes))
    verify('after-write')
 })
}
log('SUMMARY',JSON.stringify({passed,failed,cuts,full}))
console.log({passed,failed,cuts,full})
if(failed)process.exitCode=1
