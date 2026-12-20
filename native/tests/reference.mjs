// Execute pure core/editor rules. Test writers use a fresh TEMP under native/out.
import {registerHooks} from 'node:module'
import {existsSync,mkdtempSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
const location=fileURLToPath(new URL('../out/legacy-',import.meta.url))
process.env.TEMP=process.env.TMP=mkdtempSync(location)
registerHooks({resolve(id,ctx,next){
  if(['@cortex-js/compute-engine','complex.js'].includes(id))
    return next(id,{...ctx,parentURL:new URL('../.tools/editor/check.mjs',import.meta.url).href})
  if(id==='katex')return next(new URL('../.tools/editor/node_modules/katex/dist/katex.mjs',import.meta.url).href,ctx)
  if(id.startsWith('.')&&!id.endsWith('.cjs')&&!id.endsWith('.ts')){
    for (const ext of ['.ts','/index.ts'])if(existsSync(new URL(id+ext,ctx.parentURL)))return next(id+ext,ctx)
  }
  return next(id,ctx)
}})
for(const name of ['study-tools','bundle','bundle-study-tools','bundle-and-delete','formula-attachments','updater'])
  await import('../../tests/'+name+'.test.ts')

if(process.argv.includes('--extended')){
  process.chdir(fileURLToPath(new URL('../../',import.meta.url)))
  for(const name of ['canvas-v020','canvas-zones-and-concept-sheets','changelog','concept-api',
    'concept-search-and-hover','core-slices','core','derivation-v030','derivation','editor',
    'latex-cleaner','outliner-group-drag'])
    await import('../../tests/'+name+'.test.ts')
}
