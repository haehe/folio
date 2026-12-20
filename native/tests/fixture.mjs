// Node 24 is only used at build/test time. Load the original TypeScript codec unchanged.
import fs from 'node:fs'
import path from 'node:path'
import {registerHooks, stripTypeScriptTypes} from 'node:module'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
import {Vault} from '../../electron/vault.cjs'

const release=process.env.FOLIO_NATIVE_RELEASE||'r11.1'
assert.match(release,/^r[0-9]+(?:\.[0-9]+)*$/)
const nativeRoot=fileURLToPath(new URL('../',import.meta.url))
const base=process.env.FOLIO_PROOF_CASE?path.resolve(process.env.FOLIO_PROOF_CASE):nativeRoot
if(process.env.FOLIO_PROOF_CASE)assert.equal(path.dirname(base),path.resolve(nativeRoot,'out','proof-'+release))
const show = key => execFileSync('git', ['show', '5fc6920:'+key], {cwd:nativeRoot,maxBuffer:16*1024*1024})
registerHooks({resolve(id,ctx,next){
  return next(id.startsWith('.') && !path.extname(id) ? id+'.ts' : id,ctx)
}})
const {parseWorkspace,serializeWorkspace}=await import('../../src/core/markdown.ts')
const {createDemoWorkspace}=await import('../../src/core/demo.ts')
function sample(){
  const src=show('src/folio/readingDemo.ts').toString().replace(/^import .*$/m,'').replace('export function','function')
  const demo=Function('createDemoWorkspace',stripTypeScriptTypes(src)+'\nreturn createReadingDemo()')(createDemoWorkspace)
  const inbox=demo.documents.find(d=>d.id==='inbox')
  inbox.items.push({id:'p-cross',segmentId:'position-question',x:40,y:331,reference:true,context:'对照 [[自注意力]]'})
  return demo
}
const mode=process.argv[2] || 'make'
const root=path.join(base,'out',mode==='make'?'seed':mode==='ui'?'ui-test':'roundtrip')
if(mode==='make'){
  fs.mkdirSync(root,{recursive:true})
  for(const [key,content] of Object.entries(serializeWorkspace(sample()))){
    const dest=path.join(root,key)
    fs.mkdirSync(path.dirname(dest),{recursive:true})
    fs.writeFileSync(dest,content)
  }
  fs.mkdirSync(path.join(root,'assets'),{recursive:true})
  for(const name of ['position-guide.pdf','rotation-steps.svg','attention-reading.pdf','multi-head-attention.svg'])
    fs.writeFileSync(path.join(root,'assets',name),name.endsWith('.pdf') ? fs.readFileSync(path.join(nativeRoot,'demo',name)) : show('public/demo/assets/'+name))
  const symbols=show('src/folio/Icon.tsx').toString().split('export function Icon')[0]
  const icons=Function(stripTypeScriptTypes(symbols)+'\nreturn symbols')()
  fs.writeFileSync(path.join(base,'out/icons.json'),JSON.stringify(icons))
  console.log('Seed',root,Object.keys(icons))
 } else if(mode==='restored'){
  assert.ok(process.env.FOLIO_PROOF_CASE)
  const folder=path.join(base,'out/ui-test')
  const {files}=await (await Vault.open(folder)).load()
  const ws=parseWorkspace(files)
  const item=(title,i=0)=>ws.documents.find(d=>d.title===title).items[i]
  const seg=(title,i=0)=>ws.segments[item(title,i).segmentId]
  assert.equal(seg('离散卷积').body,'另一个编辑者已保存')
  assert.ok(seg('离散卷积',3).body.includes('草稿与来源冲突'))
  assert.equal(item('出处').sliceAnchor.line,0)
  assert.equal(item('出处').context,'只在这里保留')
  assert.equal(item('出处').segmentId,item('验收笔记').segmentId)
  assert.equal(seg('验收笔记').body,'[[离散卷积]] 后文\n[[离散卷积#多维]]')
  assert.ok(Object.values(ws.segments).some(s=>s.body==='$$x=373$$'))
  assert.ok(!fs.existsSync(path.join(folder,'.chenxi/native-draft.json')))
  console.log('v0.7.0 Vault and Markdown PASS restored sheet, source drift, reference ID and slice, formula, draft cleared')
} else if(mode==='ui'){
  const {files}=await (await Vault.open(root)).load()
  const ws=parseWorkspace(files)
  assert.equal(ws.segments['position-question'].body,'重开测试\n$$\\frac{x}{2}$$\n通过引用更新')
  const note=ws.documents.find(d=>d.title==='日常写作')
  assert.equal(note.items.length,2)
  assert.deepEqual(ws.segments[note.items[0].segmentId].tags,['实际标签','另一类'])
  assert.equal(note.items[1].context,'当前推导的说明')
  assert.equal(note.items[1].segmentId,'position-question')
  assert.ok(note.items[1].reference)
  assert.ok(ws.documents.some(d=>d.title==='实际标签'&&d.kind==='concept'))
  assert.ok(ws.documents.some(d=>d.title==='手动概念'&&d.kind==='concept'&&ws.segments[d.items[0].segmentId].title==='义项甲'))
  const doc=ws.documents.find(d=>d.id==='position-reading')
  const added=doc.items.map(p=>ws.segments[p.segmentId])
  const diagram=added.find(p=>p.kind==='image'&&p.title.startsWith('图表')&&p.source?.page===6)
  assert.ok(diagram?.source.rect&&fs.existsSync(path.join(root,diagram.body.match(/!\[\]\(([^)]+)\)/)[1])))
  assert.ok(added.some(p=>p.kind==='formula'&&p.body==='$$\\sqrt{x^2+1}$$'))
  const sentence='For any fixed offset k, a single linear transformation maps PE(p) to PE(p + k) for every position p.'
  assert.ok(added.some(p=>p.kind==='excerpt'&&p.source?.page===6&&p.source?.rect&&p.body.replace(/\s+/g,' ').includes(sentence)&&p.id!=='position-quote'))
  const sheet=ws.documents.find(d=>d.title==='弧度')
  assert.equal(ws.segments[sheet.items[1].segmentId].body,'示例\n\n补充')
  const clips=ws.documents.find(d=>d.id==='inbox').items.slice(-2)
  assert.ok(clips[0].groupId && clips[0].groupId===clips[1].groupId)
  assert.equal(ws.segments[clips[0].segmentId].source.type,'web')
  if(process.argv.includes('--ocr')){
    const attachment=Object.values(ws.formulaAttachments)[0]
    assert.equal(attachment.displayMode,'image')
    assert.ok(attachment.anchor?.line===0 && attachment.candidateLatex.includes('omega'))
    assert.ok(fs.existsSync(path.join(root,attachment.cropAsset)))
    assert.equal(attachment.source.page,6)
  }
  console.log('v0.7.0 readback PASS', Object.keys(ws.segments).length, 'segments,',Object.keys(ws.formulaAttachments||{}).length,'formula attachments')
} else if(['writer','chrome','bundle'].includes(mode)){
  const edition=process.argv[3]
  assert.ok(['full','lite'].includes(edition))
  const log=fs.readFileSync(path.join(base,'out',edition+'-'+mode+'-'+release+'.log'),'utf8')
  const trial=log.match(/^Test output (.+)$/m)?.[1]?.trim()
  assert.ok(trial&&path.dirname(trial)===path.resolve(base,'out')&&/^launch-[\da-f-]+$/.test(path.basename(trial)))
  const folder=path.join(trial,'测试副本')
  const {files}=await (await Vault.open(folder)).load()
  const ws=parseWorkspace(files)
  if(mode==='bundle'){
    const {parseWorkspaceBundle}=await import('../../src/core/bundle.ts')
    const input=parseWorkspaceBundle(fs.readFileSync(path.join(trial,'大附件.folio.json'),'utf8'))
    const {createHash}=await import('node:crypto')
    const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
    const expected=Buffer.from(input.bundle.assets['assets/big.pdf'],'base64')
    assert.equal(expected.length,26*1024*1024)
    const backups=fs.readdirSync(trial).filter(n=>/^测试副本-before-[a-f\d-]+$/.test(n)).map(n=>path.join(trial,n))
    assert.equal(backups.length,2)
    const merged=backups.find(v=>fs.existsSync(path.join(v,'assets/big.pdf')))
    const seed=backups.find(v=>v!==merged)
    const fixture=path.join(trial,'fixture')
    for(const f of fs.readdirSync(fixture,{recursive:true})){
      if(!fs.statSync(path.join(fixture,f)).isFile())continue
      assert.equal(sha(fs.readFileSync(path.join(fixture,f))),sha(fs.readFileSync(path.join(seed,f))),f)
    }
    const mergedWs=parseWorkspace((await (await Vault.open(merged)).load()).files)
    assert.ok(mergedWs.documents.some(d=>d.id==='position-reading'))
    assert.deepEqual(Object.keys(ws.segments).sort(),Object.keys(input.workspace.segments).sort())
    for(const [dir,view] of [[folder,ws],[merged,mergedWs]]){
      assert.equal(sha(fs.readFileSync(path.join(dir,'assets/big.pdf'))),sha(expected))
      assert.equal(sha(fs.readFileSync(path.join(dir,'assets/size-test.pdf'))),sha(fs.readFileSync(path.join(fixture,'assets/size-test.pdf'))))
      const graph=view.documents.find(d=>d.title==='导入笔记')
      assert.equal(graph.frames[0].memberIds.length,2)
      assert.equal(graph.items[2].sliceAnchor.line,2)
      assert.ok(view.links.some(l=>l.kind==='derive'&&l.rowRefs?.[0].sourceAnchor?.line===2))
    }
    console.log(edition,'PASS v0.7.0 full backup manifest and SHA-256, both PDF digests, native merge and replace, segment IDs, frames, row anchors',sha(expected))
  }else if(mode==='writer'){
    const note=Object.values(ws.segments).find(v=>v.title==='画面与概念')
    assert.equal(note.color,'blue')
    assert.ok(note.body.includes('先记录，再求证'))
    const asset=note.body.match(/assets\/[a-f0-9]{64}\.png/)?.[0]
    assert.ok(asset&&fs.existsSync(path.join(folder,asset)))
    const page=ws.documents.find(v=>v.kind==='concept'&&v.title==='离线中的概念')
    assert.deepEqual(page.items.map(p=>ws.segments[p.segmentId].body),['主定义正文','第一段定义','第二段定义'])
    console.log(edition,'PASS v0.7.0 original parser writer PNG, body, color, definition and two ordered sheets')
  }else{
    const notes=ws.documents.find(d=>d.id==='inbox').items.map(p=>ws.segments[p.segmentId])
    const block=notes.find(v=>v.body.includes('Isolated reading sample.'))
    assert.ok(block.body.startsWith('> 127.0.0.1 · http://127.0.0.1:'))
    assert.equal(block.source.type,'web')
    const images=notes.filter(v=>/^(图表|公式) · 拾序离线试读$/.test(v.title))
    assert.deepEqual(images.map(v=>v.title),["图表 · 拾序离线试读","公式 · 拾序离线试读"])
    assert.notEqual(images[0].body,images[1].body)
    assert.ok(!Object.values(ws.formulaAttachments).some(f=>f.cardId===images[0].id))
    for(const image of images){
      const asset=image.body.match(/assets\/[a-f0-9]{64}\.png/)?.[0]
      assert.ok(asset&&fs.existsSync(path.join(folder,asset)))
    }
    const a=Object.values(ws.formulaAttachments).find(f=>f.cardId===images[1].id)
    assert.equal(a.ocrStatus,edition==='lite'?'failed':'ready')
    console.log(edition,'PASS v0.7.0 original parser clip, web source, chart, formula, OCR state',a.ocrStatus)
  }
} else if(mode==='study'){
  const edition=process.argv[3]
  const log=fs.readFileSync(path.join(base,'out',edition+'-study-'+release+'.log'),'utf8')
  const trial=log.match(/^Test output (.+)$/m)?.[1]?.trim()
  assert.ok(trial&&path.dirname(trial)===path.resolve(base,'out')&&/^launch-[\da-f-]+$/.test(path.basename(trial)))
  const {files}=await (await Vault.open(path.join(trial,'测试副本'))).load()
  const ws=parseWorkspace(files)
  const [event]=Object.values(ws.schedules),[card]=Object.values(ws.flashcards)
  assert.equal(event.title,'复习图解')
  assert.ok(event.snoozedUntil)
  assert.equal(ws.flashcardDecks[card.deckId].title,'测试包')
  assert.equal(card.reps,1)
  assert.equal(card.back,'二')
  console.log(edition,'PASS v0.7.0 Vault.load, schedule, snooze, deck, rating and answer')
} else if(mode==='r52'){
  const edition=process.argv[3]
  assert.ok(['full','lite'].includes(edition))
  const inspect=async kind=>{
    const log=fs.readFileSync(path.join(base,'out',edition+'-'+kind+'-'+release+'.log'),'utf8')
    const trial=log.match(/^Test output (.+)$/m)?.[1]?.trim()
    assert.ok(trial&&path.dirname(trial)===path.resolve(base,'out')&&/^launch-[\da-f-]+$/.test(path.basename(trial)))
    const folder=path.join(trial,'测试副本')
    const {files}=await (await Vault.open(folder)).load()
    const ws=parseWorkspace(files)
    for(const name of ['position-guide.pdf','size-test.pdf']){
      assert.deepEqual(fs.readFileSync(path.join(folder,'assets',name)),fs.readFileSync(path.join(trial,'fixture','assets',name)))
    }
    return {folder,ws}
  }
  const {folder,ws}=await inspect('formula')
  const {locateFormulaLine}=await import('../../src/core/formulaAttachments.ts')
  const list=Object.values(ws.formulaAttachments)
  assert.equal(list.length,1)
  const a=list[0],segment=ws.segments[a.cardId]
  assert.equal(a.source.page,6)
  assert.equal(a.ocrStatus,'confirmed')
  assert.equal(a.displayMode,'image')
  assert.equal(a.candidateLatex,'x=52')
  assert.equal(locateFormulaLine(segment,a),0)
  assert.ok(segment.body.includes(a.cropAsset)&&fs.existsSync(path.join(folder,a.cropAsset)))
  const {ws:recovered}=await inspect('damage')
  const saved=Object.values(recovered.segments).filter(s=>s.title==='干扰测试中的草稿')
  assert.equal(saved.length,1)
  assert.equal(saved[0].body,'磁吸之前先记录。αβ = 123')
  assert.ok(!Object.values(recovered.segments).some(s=>s.title==='未提交的第二份'))
  for(const label of ['外部修改','恢复后的新文档'])assert.ok(recovered.documents.some(d=>d.title===label))
  console.log(edition,'PASS v0.7.0 parser after forced exit, external edits, 32 MiB PDF bytes, formula restore, source ID and line')
} else if(mode==='exported'){
  const edition=process.argv[3]
  assert.ok(['full','lite'].includes(edition))
  const log=fs.readFileSync(path.join(base,'out',edition+'-export-'+release+'.log'),'utf8')
  const trial=log.match(/^Test output (.+)$/m)?.[1]?.trim()
  assert.ok(trial&&path.dirname(trial)===path.resolve(base,'out')&&/^launch-[\da-f-]+$/.test(path.basename(trial)))
  const original=path.join(trial,'export-input'),copied=path.join(trial,'测试副本')
  for(const file of fs.readdirSync(original,{recursive:true})){
    if(!fs.statSync(path.join(original,file)).isFile()||path.basename(file)==='native-sample')continue
    assert.deepEqual(fs.readFileSync(path.join(copied,file)),fs.readFileSync(path.join(original,file)),file)
  }
  const {files}=await (await Vault.open(copied)).load()
  const ws=parseWorkspace(files)
  const {exportMarkdown}=await import('../../src/core/markdown.ts')
  const doc=ws.documents.find(d=>d.title==='第一篇笔记')
  const md=fs.readFileSync(path.join(trial,'导出验收',doc.title,doc.title+'.md'),'utf8')
  assert.ok(md.includes('尾段仍在')&&md.includes('assets/rotation-steps.svg')&&md.includes('仅此处使用')&&md.includes('$$x^2+y^2$$'))
  assert.equal(md,exportMarkdown(ws,doc.id))
  assert.deepEqual(fs.readFileSync(path.join(trial,'导出验收',doc.title,'assets/rotation-steps.svg')),
    fs.readFileSync(path.join(original,'assets/rotation-steps.svg')))
  console.log(edition,'EXE export PASS exact v0.7.0 Markdown, unchanged input, SVG bytes, context, formula and trailing paragraph')
} else if(mode==='portable'){
  const edition=process.argv[3]
  assert.ok(['full','lite'].includes(edition))
  const log=fs.readFileSync(path.join(base,'out',edition+'-audit-'+release+'.log'),'utf8')
  const trial=log.match(/^Test output (.+)$/m)?.[1]?.trim()
  assert.ok(trial&&path.dirname(trial)===path.resolve(base,'out')&&/^launch-[\da-f-]+$/.test(path.basename(trial)))
  const folder=path.join(trial,'测试副本')
  assert.equal(fs.readFileSync(path.join(folder,'.chenxi','native-sample'),'utf8').trim(),'FolioNative-1')
  const {files}=await (await Vault.open(folder)).load()
  const ws=parseWorkspace(files)
  const {anchorLine}=await import('../../src/core/slices.ts')
  const {conceptSheets,conceptSheetEntries}=await import('../../src/core/workspace.ts')
  const sheet=conceptSheets(ws,ws.documents.find(d=>d.title==='便携光学').id)
  assert.deepEqual(sheet.map(s=>[s.title,s.body]),[['几何光学','反射角等于入射角']])
  assert.deepEqual(conceptSheetEntries(ws,'便携光学','几何光学').map(s=>s.body),['[[便携光学#几何光学|反射]]'])
  const p=ws.documents.find(d=>d.id==='inbox').items.find(p=>ws.segments[p.segmentId]?.title==='便携版推导检查')
  const realNote=ws.documents.find(d=>d.id==='inbox')
  assert.ok(realNote.frames.some(f=>f.color==='lavender'&&!f.collapsed&&!f.memberIds.length))
  // The alias example is added only after the board audit.
  const moved=realNote.items.filter(p=>!['便携版概念检查','便携待选验证','几何光学'].includes(ws.segments[p.segmentId].title))
  const cited=realNote.items.find(p=>p.reference&&ws.segments[p.segmentId].title==='几何光学')
  assert.equal(ws.segments[cited.segmentId].body,'反射角等于入射角')
  assert.deepEqual(realNote.items.filter(p=>p.knowledgeStaged).map(p=>ws.segments[p.segmentId].title),['便携待选验证'])
  assert.equal(moved.length,4)
  assert.ok(moved.every(p=>Number.isFinite(p.scatterPos?.x)&&Number.isFinite(p.scatterPos?.y)))
  const segment=ws.segments[p.segmentId]
  assert.equal(anchorLine(segment,p.derivationBlocks[0].anchor),0)
  assert.equal(p.derivationBlocks[0].mode,'one-sided')
  assert.match(segment.body,/^\$\$x\+x\$\$\n  - \$\$=2x\$\$$/)
  console.log(edition,'PASS v0.7.0 readback of ZIP EXE frame, scatter, proof, anchor, named sheet, alias and source lookup')
} else if(mode==='r51'){
  const [folder,output]=fs.readFileSync(path.join(base,'out/r51-tested.txt'),'utf8').split('\n')
  assert.ok(path.basename(folder).startsWith("r51-compat-"))
  const {files}=await (await Vault.open(folder)).load()
  const ws=parseWorkspace(files)
  const {exportMarkdown}=await import('../../src/core/markdown.ts')
  const {placementTitle}=await import('../../src/core/slices.ts')
  const doc=ws.documents.find(d=>d.title==='第一篇笔记')
  const ref=doc.items.find(p=>p.reference&&p.sliceAnchor)
  assert.equal(placementTitle(ws.segments[ref.segmentId],ref),"相位差")
  assert.equal(doc.items.filter(p=>p.knowledgeStaged).length,1)
  const md=fs.readFileSync(output,'utf8')
  assert.ok(md.includes("尾段仍在")&&md.includes("仅此处使用")&&md.includes(" · L3"))
  assert.equal(md,exportMarkdown(ws,doc.id))
  console.log("v0.7.0 R5.1 PASS identical Markdown, line, reference title, source, staging and context")
} else if(mode==='r5'){
  const folder=fs.readFileSync(path.join(base,'out/r5-tested.txt'),'utf8')
  assert.ok(path.basename(folder).startsWith("r5-compat-"))
  const {files}=await (await Vault.open(folder)).load()
  const ws=parseWorkspace(files),doc=ws.documents.find(d=>d.title==='第一篇笔记')
  const {anchorLine}=await import('../../src/core/slices.ts')
  const [a,b,c,d]=doc.items
  assert.equal(doc.items.length,4)
  assert.equal(doc.description,"用三角函数说明相对位置。")
  const ref=ws.documents.find(d=>d.title==="引用验证").items[0]
  assert.equal(ref.context,"只在这篇笔记显示")
  assert.equal(anchorLine(ws.segments[ref.segmentId],ref.sliceAnchor),0)
  assert.ok(doc.frames[0].color==='lavender'&&doc.frames[0].title==='推导准备')
  assert.deepEqual(doc.frames[0].memberIds.sort(),[a.id,b.id].sort())
  assert.equal(b.collapsed,true)
  assert.ok(b.scatterPos&&c.scatterPos&&a.capture)
  const edge=ws.links.find(e=>e.a===a.segmentId&&e.b===b.segmentId)
  assert.equal(edge.kind,'hierarchy')
  assert.equal(edge.label,'平移后的相位')
  assert.equal(anchorLine(ws.segments[b.segmentId],edge.rowRefs[0].targetAnchor),1)
  assert.ok(ws.history.some(h=>h.order.includes(d.id)))
  console.log("v0.7.0 R5 PASS frame, color, positions, branch state, label, row anchor, history")
} else if(mode==='r4'){
  const folder=fs.readFileSync(path.join(base,'out/r4-tested.txt'),'utf8')
  assert.ok(path.basename(folder).startsWith("r4-compat-"))
  const vault=await Vault.open(folder)
  const {files}=await vault.load()
  const ws=parseWorkspace(files)
  const {anchorLine}=await import('../../src/core/slices.ts')
  const {conceptSheets,conceptSheetEntries}=await import('../../src/core/workspace.ts')
  const note=ws.documents.find(d=>d.title==='第一篇笔记')
  const sum=ws.segments[note.items[0].segmentId]
  assert.equal(sum.body,'$$x+x$$\n  - ∎ $$=2x$$ // 合并同类项')
  const block=note.items[0].derivationBlocks[0]
  assert.equal(block.mode,'two-sided')
  assert.equal(anchorLine(sum,block.anchor),0)
  const tensor=ws.documents.find(d=>d.title==='张量')
  assert.deepEqual(conceptSheets(ws,tensor.id).map(v=>v.body),['应力张量','多重线性映射'])
  assert.equal(conceptSheetEntries(ws,'张量','力学').length,2)
  assert.equal(conceptSheetEntries(ws,'张量','张量').length,1)
  assert.equal(ws.segments[note.items[2].segmentId].body,'[[张量#力学]]')
  assert.match(ws.segments[note.items[3].segmentId].body,/\\frac\{2x\}\{c\}/)
  console.log('v0.7.0 Vault.load, derivation anchors, conceptSheetEntries, sheet content and fraction PASS')
} else if(mode==='check'){
  const {parseWorkspaceBundle}=await import('../../src/core/bundle.ts')
  const location=path.join(base,'out/r3-backend')
  const {workspace:r3,bundle}=parseWorkspaceBundle(fs.readFileSync(path.join(location,fs.readFileSync(path.join(location,'latest.txt'),'utf8')),'utf8'))
  assert.equal(Buffer.from(bundle.assets['assets/big.pdf'],'base64').length,26*1024*1024)
  const graph=r3.documents.find(d=>d.title==='导入笔记')
  assert.equal(graph.frames[0].memberIds.length,2)
  assert.equal(graph.items[2].sliceAnchor.line,2)
  assert.equal(r3.links.find(l=>l.kind==='derive').rowRefs[0].sourceAnchor.line,2)
  console.log('v0.7.0 parseWorkspaceBundle PASS 26 MiB, anchors and frames')
  const vault=await Vault.open(root)
  const {files}=await vault.load()
  const ws=parseWorkspace(files)
  const original=sample()
  for(const key of Object.keys(original.segments)) assert.ok(ws.segments[key],key)
  const ref=ws.documents.find(d=>d.id==='inbox').items.find(p=>p.id==='p-cross')
  assert.equal(ref.segmentId,'position-question')
  assert.equal(ref.context,'对照 [[自注意力]]')
  assert.equal(ws.segments['position-question'].body,'$$\\frac{1}{2}$$\n<!-- chenxi:block literal example -->')
  assert.deepEqual(ws.links.slice(0,original.links.length),original.links)
  assert.ok(ws.links.some(l=>l.a==='position-vector'&&l.b==='position-rotation'))
  assert.deepEqual(ws.segments['position-quote'].source,original.segments['position-quote'].source)
  for(const file of fs.readdirSync(path.join(base,'out/seed/assets')))
    assert.ok(fs.readFileSync(path.join(base,'out/seed/assets',file)).equals(fs.readFileSync(path.join(root,'assets',file))))
  console.log('v0.7.0 Vault.load + parseWorkspace PASS',ws.documents.length,Object.keys(ws.segments).length)
} else throw Error(mode)
