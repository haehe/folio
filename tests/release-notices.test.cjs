const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {verify, install} = require('../scripts/release-notices.cjs')
const service = require('../electron/ocr-service.cjs')
const lock = require('../package-lock.json')
const manifest = require('../scripts/licenses/model.json')
async function temporary(t) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'folio-release-test-'))
  t.after(()=>fs.rm(folder, {recursive:true,force:true}))
  return folder
}
test('release gate rejects unreviewed license and changed bundle', async () => {
  for (const license of ['AGPL-3.0-only','GPL-3.0-only','LicenseRef-NonCommercial','unknown']) {
    const bad = structuredClone(lock)
    bad.packages['node_modules/onnxruntime-node'].license=license
    await assert.rejects(verify(JSON.stringify(bad)), /Unreviewed license/)
  }
  const bad = structuredClone(lock)
  bad.packages['node_modules/katex'].version='99'
  await assert.rejects(verify(JSON.stringify(bad)),/changed component/)
})
test('notice installation preserves files and detects missing licenses',async t=>{
  const dir=await install(await temporary(t))
  const text=await fs.readFile(path.join(__dirname,'../package-lock.json'),'utf8')
  const data=await verify(text,dir)
  assert.ok(Object.keys(data.packages).length>=43)
  await fs.unlink(path.join(dir,'KaTeX-Fonts.txt'))
  await assert.rejects(verify(text,dir),/ENOENT/)
})
test('OCR download rejects corrupt mirror content and keeps existing files',async t=>{
  const dir=await temporary(t)
  const modelDir=path.join(dir,'model')
  const original=global.fetch
  t.after(()=>{global.fetch=original})
  let hits=0
  global.fetch=async url=>{
    hits++
    assert.ok(url.includes('/resolve/'+manifest.revision+'/'))
    return new Response('invalid model')
  }
  await assert.rejects(service.downloadModel(dir,{modelDir}),/模型校验失败/)
  assert.deepEqual(await fs.readdir(modelDir),[])
  const target=path.join(modelDir,'encoder_model.onnx')
  await fs.writeFile(target,'custom model')
  await assert.rejects(service.downloadModel(dir,{modelDir}),/模型校验失败/)
  assert.equal(await fs.readFile(target,'utf8'),'custom model')
  assert.equal(hits,1)
})
