const fs = require('node:fs/promises');
const path = require('node:path');

let Arch = null;
try {
  ({ Arch } = require('electron-builder'));
} catch {
  Arch = null;
}

const DEFAULT_KEEP_LOCALES = Object.freeze(['zh-CN', 'en-US']);

async function pathExists(target) {
  try {
    await fs.access(target);
    return true;
  } catch (error) {
    if (error && error.code === 'ENOENT') return false;
    throw error;
  }
}

function normalizeOnnxPlatform(platform) {
  if (platform === 'win32' || platform === 'win' || platform === 'windows') return 'win32';
  if (platform === 'darwin' || platform === 'mac' || platform === 'macos' || platform === 'osx') return 'darwin';
  if (platform === 'linux') return 'linux';
  throw new Error(`不支持的 onnxruntime 平台：${platform}`);
}

function normalizeBuilderArch(arch) {
  if (typeof arch === 'string' && arch) return arch;
  if (typeof arch === 'number' && Arch && typeof Arch[arch] === 'string') return Arch[arch];
  throw new Error(`不支持的构建架构：${arch}`);
}

async function pruneOnnxRuntimeBinaries(rootDir, { platform, arch }) {
  const platformName = normalizeOnnxPlatform(platform);
  const archName = normalizeBuilderArch(arch);
  const binRoot = path.join(rootDir, 'node_modules', 'onnxruntime-node', 'bin');
  if (!(await pathExists(binRoot))) return [];
  const removed = [];
  for (const napiEntry of await fs.readdir(binRoot, { withFileTypes: true })) {
    if (!napiEntry.isDirectory()) continue;
    const napiDir = path.join(binRoot, napiEntry.name);
    for (const platformEntry of await fs.readdir(napiDir, { withFileTypes: true })) {
      if (!platformEntry.isDirectory()) continue;
      const platformDir = path.join(napiDir, platformEntry.name);
      if (platformEntry.name !== platformName) {
        await fs.rm(platformDir, { recursive: true, force: true });
        removed.push(platformDir);
        continue;
      }
      for (const archEntry of await fs.readdir(platformDir, { withFileTypes: true })) {
        if (!archEntry.isDirectory()) continue;
        if (archEntry.name === archName) continue;
        const archDir = path.join(platformDir, archEntry.name);
        await fs.rm(archDir, { recursive: true, force: true });
        removed.push(archDir);
      }
    }
  }
  return removed;
}

async function pruneElectronLocales(localesDir, keepLocales = DEFAULT_KEEP_LOCALES) {
  if (!(await pathExists(localesDir))) return [];
  const keep = new Set(keepLocales.map((locale) => `${locale}.pak`));
  const removed = [];
  for (const entry of await fs.readdir(localesDir, { withFileTypes: true })) {
    if (!entry.isFile() || path.extname(entry.name) !== '.pak' || keep.has(entry.name)) continue;
    const file = path.join(localesDir, entry.name);
    await fs.rm(file, { force: true });
    removed.push(file);
  }
  return removed;
}

async function afterPack(context) {
  const resources = path.join(context.appOutDir, 'resources');
  await require('./release-notices.cjs').install(resources);
  const appRoot = path.join(resources, 'app.asar.unpacked');
  await pruneOnnxRuntimeBinaries(appRoot, {
    platform: context.electronPlatformName,
    arch: context.arch,
  });
  await pruneElectronLocales(path.join(context.appOutDir, 'locales'), DEFAULT_KEEP_LOCALES);
}

module.exports = afterPack;
module.exports.DEFAULT_KEEP_LOCALES = DEFAULT_KEEP_LOCALES;
module.exports.normalizeBuilderArch = normalizeBuilderArch;
module.exports.pruneElectronLocales = pruneElectronLocales;
module.exports.pruneOnnxRuntimeBinaries = pruneOnnxRuntimeBinaries;
