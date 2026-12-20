// Run the v0.7.0 extension's actual message listener. Only Chrome's hosting
// APIs are substituted. The HTTP requests hit the native test process.
import vm from 'node:vm'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const {port,token}=JSON.parse(fs.readFileSync(0,'utf8'))
const config={}
let listener
const noop={addListener(){}}
const chrome={
  storage:{local:{async get(def){return {...def,...config}},async set(obj){Object.assign(config,obj)}}},
  runtime:{onStartup:noop,onInstalled:noop,onMessage:{addListener(fn){listener=fn}}},
  contextMenus:{onClicked:noop}
}
const source=fs.readFileSync(new URL('../../extensions/folio-chrome-companion/background.js',import.meta.url),'utf8')
vm.runInNewContext(source,{chrome,fetch:(url,opts)=>{
  if(new URL(url).origin!=='http://127.0.0.1:'+port)throw Error('Unexpected bridge address')
  return fetch(url,{...opts,redirect:'error',signal:AbortSignal.timeout(2500)})
}})
const request=msg=>new Promise((ok,no)=>listener(msg,{},r=>r.ok?ok(r.data):no(Error(r.error))))
const invoke=(path,body)=>request({type:'folio:bridge-request',path:'/v1/'+path,options:body?{method:'POST',body}:{}})
await request({type:'folio:set-config',payload:{token:'127.0.0.1:'+port+' '+token}})
assert.ok(config.token===token&&config.port===port)
assert.equal((await invoke('health')).app,'shixu-folio')
assert.equal((await invoke('state')).streamEnabled,true)
let result=await invoke('clips',{kind:'image',cropMode:'chart',title:'伴读截图',sourceUrl:'https://example.org/paper',imageDataUrl:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='})
assert.equal(result.delivery,'stream')
assert.ok((await invoke('search?q='+encodeURIComponent('伴读截图'))).segments.length)
await assert.rejects(invoke('clips',{kind:'image',imageDataUrl:'data:image/png;base64,AA=='}))
