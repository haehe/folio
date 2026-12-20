// Offline gate for both electron-builder and the two portable packagers.
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const root = path.resolve(__dirname, '..')
const source = path.join(__dirname, 'licenses')
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const accepted = new Set(['MIT', 'ISC', 'Apache-2.0', 'BSD-3-Clause', 'BlueOak-1.0.0', 'Python-2.0', '(MIT OR CC0-1.0)'])
async function verify(lockText, folder = source) {
  const manifest = JSON.parse(await fs.readFile(path.join(folder, 'components.json')))
  const lock = JSON.parse(lockText)
  for (const [name, pkg] of Object.entries(lock.packages)) {
    if (!name || (pkg.dev && !manifest.packages[name])) continue
    if (!accepted.has(pkg.license)) throw Error('Unreviewed license for '+name+' '+pkg.license)
    if (!manifest.packages[name]) throw Error('Missing notice for '+name)
  }
  for (const [name, pkg] of Object.entries(manifest.packages)) {
    const dep = lock.packages[name]
    if (!dep || ['version','integrity','resolved','license'].some(key=>pkg[key]!==dep[key]))
      throw Error('Review changed component '+name)
    if (!pkg.notices.length || pkg.notices.some(file=>!manifest.notices[file]))
      throw Error('Missing license mapping for '+name)
  }
  if (sha256(lockText.replace(/\r\n/g,'\n')) !== manifest.lockSha256) throw Error('Review changed dependency tree')
  for (const [file, hash] of Object.entries(manifest.notices)) {
    if (sha256(await fs.readFile(path.join(folder,file))) !== hash) throw Error('Changed license '+file)
  }
  if (sha256(await fs.readFile(path.join(root,'extensions','folio-chrome-companion','LICENSE'))) !== manifest.notices['Folio-MIT.txt'])
    throw Error('Chrome companion license mismatch')
  return manifest
}
async function install(resources) {
  const lockText = await fs.readFile(path.join(root,'package-lock.json'),'utf8')
  const manifest = await verify(lockText)
  const dest = path.join(resources,'licenses')
  for (const name of ['components.json',...Object.keys(manifest.notices)]) {
    const to = path.join(dest,name)
    await fs.mkdir(path.dirname(to),{recursive:true})
    await fs.copyFile(path.join(source,name),to)
  }
  await verify(lockText,dest)
  return dest
}
module.exports = { verify, install }
if (require.main === module) {
  const run = process.argv[2] ? install(process.argv[2]) :
    fs.readFile(path.join(root,'package-lock.json'),'utf8').then(text=>verify(text))
  run.then(()=>console.log('PASS Electron package inventory and notices'))
    .catch(error=>{console.error(error);process.exitCode=1})
}
