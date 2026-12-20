// Execute unchanged 80210d1 rules. Test writers use a fresh TEMP under native/out.
import {execFileSync} from 'node:child_process'
import {registerHooks} from 'node:module'
import {existsSync,mkdtempSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
const location=fileURLToPath(new URL('../out/legacy-',import.meta.url))
process.env.TEMP=process.env.TMP=mkdtempSync(location)
registerHooks({resolve(id,ctx,next){
  if(id==='react' && ctx.parentURL?.includes('node_modules/react/'))return next(id,ctx)
  if(id.startsWith('react/')||['react','@cortex-js/compute-engine','complex.js'].includes(id))
    return next(id,{...ctx,parentURL:new URL('../.tools/editor/check.mjs',import.meta.url).href})
  if(id==='katex')return next(new URL('../.tools/editor/node_modules/katex/dist/katex.mjs',import.meta.url).href,ctx)
  if(id.startsWith('.')&&!id.endsWith('.cjs')&&!id.endsWith('.ts')){
    for (const ext of ['.ts','/index.ts','.tsx'])if(existsSync(new URL(id+ext,ctx.parentURL)))return next(id+ext,ctx)
  }
  return next(id,ctx)
},load(url,ctx,next){
  if(!url.endsWith('.tsx'))return next(url,ctx)
  const tool=fileURLToPath(new URL('../.tools/editor/node_modules/@esbuild/win32-x64/esbuild.exe',import.meta.url))
  return {format:'module',shortCircuit:true,source:execFileSync(tool,[fileURLToPath(url),'--format=esm','--jsx=transform'])}
}})
for(const name of ['study-tools','bundle','bundle-study-tools','bundle-and-delete','formula-attachments','pdf-formula-autofit','updater'])
  await import('../../tests/'+name+'.test.ts')
await import('../../tests/companion-bridge.test.cjs')

if(process.argv.includes('--extended')){
  process.chdir(fileURLToPath(new URL('../../',import.meta.url))) // original tests also read UI source relative to the repo root
  for(const name of ['canvas-v020','canvas-zones-and-concept-sheets','canvasZoom','changelog','companion-service',
    'concept-search-and-hover','core-assets','core-slices','core','derivation-v030','derivation','editor','fontSize',
    'latex-cleaner','outliner-group-drag','reading-integration'])
    await import('../../tests/'+name+'.test.ts')
}
