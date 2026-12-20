// Local Apple Silicon build. Never publish, notarize or select a developer certificate.
const fs = require('node:fs/promises')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { build, Platform, Arch } = require('electron-builder')
const { version } = require('../package.json')
const { DEFAULT_KEEP_LOCALES, pruneElectronLocales, pruneOnnxRuntimeBinaries } = require('./after-pack.cjs')

const root = path.resolve(__dirname, '..')
const run = (tool, args) => execFileSync(tool, args, { stdio: 'inherit' })

async function packageMac() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') {
    throw new Error('此命令需要在 Apple 芯片 Mac 上使用 arm64 Node.js。')
  }
  await fs.access(path.join(root, 'dist', 'index.html'))
  const release = path.join(root, 'release')
  await fs.mkdir(release, { recursive: true })
  const output = await fs.mkdtemp(path.join(release, 'mac-arm64-'))
  const productName = '拾序'
  process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false'
  await build({
    projectDir: root,
    targets: Platform.MAC.createTarget('dir', Arch.arm64),
    publish: 'never',
    config: {
      extends: null,
      afterPack: async ({ appOutDir }) => {
        await require('./release-notices.cjs').install(path.join(appOutDir, productName+'.app', 'Contents', 'Resources'))
      },
      productName,
      appId: 'cn.folio.notes.local-test',
      extraMetadata: { folioChannel: 'local-test' },
      electronDist: path.join(root, 'node_modules/electron/dist'),
      electronLanguages: DEFAULT_KEEP_LOCALES,
      npmRebuild: false,
      directories: { output },
      files: [
        'dist/**/*', 'electron/**/*', '!electron/**/*.d.ts', 'scripts/licenses/model.json', 'LICENSE',
        '!node_modules/onnxruntime-node/bin/*/{linux,win32}/**/*',
        '!node_modules/onnxruntime-node/bin/*/darwin/x64/**/*',
      ],
      asarUnpack: ['**/node_modules/onnxruntime-node/**', 'electron/ocr-*.cjs'],
      mac: {
        category: 'public.app-category.education',
        icon: 'electron/icon.png',
        identity: '-',
        hardenedRuntime: false,
        notarize: false,
      },
      publish: null,
    },
  })
  const folder = path.join(output, 'mac-arm64')
  const app = path.join(folder, productName + '.app')
  await pruneOnnxRuntimeBinaries(path.join(app, 'Contents', 'Resources', 'app.asar.unpacked'), { platform: 'darwin', arch: Arch.arm64 })
  await pruneElectronLocales(path.join(app, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A', 'Resources', 'locales'), DEFAULT_KEEP_LOCALES)
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
  await fs.symlink('/Applications', path.join(folder, 'Applications'))
  const dmg = path.join(output, 'Folio-' + version + '-mac-arm64-local.dmg')
  run('/usr/bin/hdiutil', ['create', '-volname', '拾序 Folio', '-srcfolder', folder, '-format', 'UDZO', '-fs', 'HFS+', dmg])
  run('/usr/bin/hdiutil', ['verify', dmg])
  console.log('本地测试包', dmg)
}

packageMac().catch(error => {
  console.error(error)
  process.exitCode = 1
})
