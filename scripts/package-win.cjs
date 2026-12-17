const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash, randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { DEFAULT_KEEP_LOCALES, pruneElectronLocales, pruneOnnxRuntimeBinaries } = require('./after-pack.cjs');

const root = path.resolve(__dirname, '..');
const { version } = require('electron/package.json');
const checksums = require('electron/checksums.json');
const project = require('../package.json');
const archive = `electron-v${version}-win32-x64.zip`;
const cacheRoot = process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Caches') :
  (process.env.LOCALAPPDATA || process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'));
const cache = path.join(cacheRoot, 'chenxi-packager');
const release = path.join(root, 'release');
async function checksum(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
async function existsFile(target) {
  try { return (await fs.stat(target)).isFile(); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
/** 递归收集一组运行时模块及其全部生产依赖（不含 devDependencies）。 */
async function collectRuntimeModules(entryNames) {
  const collected = new Map();
  const queue = [...entryNames];
  while (queue.length) {
    const name = queue.shift();
    if (collected.has(name)) continue;
    const source = path.join(root, 'node_modules', name);
    let pkg;
    try {
      pkg = JSON.parse(await fs.readFile(path.join(source, 'package.json'), 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error(`打包缺少运行时依赖：${name}`);
      throw error;
    }
    collected.set(name, source);
    for (const dep of Object.keys(pkg.dependencies || {})) queue.push(dep);
  }
  return collected;
}
async function runtime() {
  await fs.mkdir(cache, { recursive: true });
  const file = path.join(cache, archive);
  try { if (await checksum(file) === checksums[archive]) return file; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const staging = `${file}.${randomUUID()}.part`;
  try {
    execFileSync('curl', ['--fail', '--location', '--retry', '3', '--silent', '--show-error', '-o', staging,
      `https://github.com/electron/electron/releases/download/v${version}/${archive}`], { stdio: 'inherit' });
    if (await checksum(staging) !== checksums[archive]) throw new Error('Electron 运行时校验失败');
    await fs.rename(staging, file);
  } finally { await fs.rm(staging, { force: true }); }
  return file;
}
async function packageWindows() {
  await fs.access(path.join(root, 'dist', 'index.html'));
  const zip = await runtime();
  await fs.mkdir(release, { recursive: true });
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'folio-pack-'));
  const stagedZip = path.join(release, `.folio-${randomUUID()}.zip`);
  const output = path.join(release, 'Folio-Windows-x64.zip');
  try {
    const folder = path.join(directory, 'Folio');
    await fs.mkdir(folder);
    if (process.platform === 'win32') execFileSync('tar.exe', ['-xf', zip, '-C', folder]);
    else execFileSync('unzip', ['-q', zip, '-d', folder]);
    await fs.rename(path.join(folder, 'electron.exe'), path.join(folder, 'Folio.exe'));
    await fs.rm(path.join(folder, 'resources', 'default_app.asar'), { force: true });
    const app = path.join(folder, 'resources', 'app');
    await fs.mkdir(app, { recursive: true });
    await fs.cp(path.join(root, 'dist'), path.join(app, 'dist'), { recursive: true });
    await fs.cp(path.join(root, 'electron'), path.join(app, 'electron'), { recursive: true,
      filter: source => !source.endsWith('.d.ts') });
    const extensionSource = path.join(root, 'extensions', 'folio-chrome-companion');
    if (await existsFile(path.join(extensionSource, 'manifest.json'))) {
      await fs.cp(extensionSource, path.join(folder, 'resources', 'extensions', 'folio-chrome-companion'), { recursive: true });
    }
    await fs.writeFile(path.join(app, 'package.json'), JSON.stringify({ name: project.name, productName: '拾序',
      version: project.version, description: project.description, main: project.main }, null, 2));
    for (const [name, source] of await collectRuntimeModules(['onnxruntime-node'])) {
      await fs.cp(source, path.join(app, 'node_modules', name), { recursive: true });
    }
    await pruneOnnxRuntimeBinaries(app, { platform: 'win32', arch: 'x64' });
    await pruneElectronLocales(path.join(folder, 'locales'), DEFAULT_KEEP_LOCALES);
    const notices = path.join(folder, 'resources', 'licenses');
    await fs.mkdir(notices);
    for (const module of ['react', 'react-dom', 'scheduler', 'lucide-react', 'katex', 'pdfjs-dist']) {
      await fs.copyFile(path.join(root, 'node_modules', module, 'LICENSE'), path.join(notices, `${module}.txt`));
    }
    const ortLicense = path.join(root, 'node_modules', 'onnxruntime-node', 'LICENSE');
    if (await existsFile(ortLicense)) await fs.copyFile(ortLicense, path.join(notices, 'onnxruntime-node.txt'));
    await fs.copyFile(path.join(__dirname, 'licenses', 'KaTeX-Fonts.txt'), path.join(notices, 'KaTeX-Fonts.txt'));
    if (process.platform === 'win32') execFileSync('tar.exe', ['-a', '-cf', stagedZip, 'Folio'], { cwd: directory });
    else execFileSync('zip', ['-q', '-r', '-6', stagedZip, 'Folio'], { cwd: directory });
    await fs.rename(stagedZip, output);
    console.log(`Windows x64 便携版已生成：${output}\nSHA-256 ${await checksum(output)}`);
  } finally {
    await fs.rm(stagedZip, { force: true });
    await fs.rm(directory, { recursive: true, force: true });
  }
}
packageWindows().catch(error => { console.error(error.message); process.exitCode = 1; });
