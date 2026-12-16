const fs = require('node:fs/promises');
const { watch } = require('node:fs');
const { createHash, randomUUID } = require('node:crypto');
const path = require('node:path');
const { withVaultLock } = require('./lock.cjs');

const directories = ['documents', 'concepts', '.chenxi', 'assets'];
const indexKey = '.chenxi/index.json';
const demoNames = ['position-guide.pdf', 'rotation-steps.svg', 'multi-head-attention.svg', 'attention-reading.pdf'];
const pendingKey = '.chenxi/.pending.json';
const assetExtensions = /\.(?:pdf|png|jpe?g|webp|gif|avif|bmp|svg)$/i;
const conflictMessage = '笔记库已被其他程序修改。请重新载入笔记库后再保存。';

function validBasename(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 220 &&
    !/[<>:"/\\|?*\x00-\x1f]/.test(name) && !/[. ]$/.test(name) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) && !name.startsWith('.');
}
function validKey(key) {
  if (key === indexKey) return true;
  const parts = key.split('/');
  return parts.length === 2 && ['documents', 'concepts'].includes(parts[0]) &&
    validBasename(parts[1]) && /\.md$/i.test(parts[1]);
}
function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}
function revisionOf(root, files) {
  const hash = createHash('sha256').update(root).update('\0');
  for (const key of Object.keys(files).sort()) hash.update(key).update('\0').update(digest(files[key]));
  return hash.digest('hex');
}
async function inspect(target) {
  try { return await fs.lstat(target); }
  catch (err) { if (err.code !== 'ENOENT') throw err; return null; }
}
async function directory(target) {
  const stat = await inspect(target);
  if (!stat) { await fs.mkdir(target, { recursive: true }); return; }
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`笔记库目录不是普通文件夹：${path.basename(target)}`);
}
async function bytesAt(target) {
  const stat = await inspect(target);
  if (!stat) return null;
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`笔记库包含非普通文件：${path.basename(target)}`);
  return fs.readFile(target);
}
async function replaceFile(target, value) {
  const temporary = path.join(path.dirname(target), `.folio-${randomUUID()}.tmp`);
  try {
    const handle = await fs.open(temporary, 'wx');
    try { await handle.writeFile(value); await handle.sync(); }
    finally { await handle.close(); }
    await fs.rename(temporary, target);
  } finally { await fs.rm(temporary, { force: true }); }
}
function validateFiles(files) {
  if (!files || typeof files !== 'object' || Array.isArray(files)) throw new Error('无效的 Markdown 文件集合');
  const names = new Set();
  for (const [key, value] of Object.entries(files)) {
    const folded = key.normalize('NFC').toLowerCase();
    if (!validKey(key) || typeof value !== 'string' || names.has(folded)) throw new Error(`无效或重名的笔记文件：${key}`);
    names.add(folded);
  }
}

class Vault {
  constructor(root, demoAssets) {
    this.path = root;
    this.demoAssets = demoAssets;
    this.tail = Promise.resolve();
    this.watchers = [];
    this.lastRevision = null;
  }
  static async open(folder, demoAssets) {
    await fs.mkdir(folder, { recursive: true });
    const vault = new Vault(await fs.realpath(folder), demoAssets);
    await vault.ensureDirectories();
    await vault.run(() => vault.recover());
    return vault;
  }
  async ensureDirectories() {
    for (const dir of directories) await directory(path.join(this.path, dir));
  }
  run(operation) {
    const next = this.tail.then(async () => {
      await directory(path.join(this.path, '.chenxi'));
      return withVaultLock(this.path, operation);
    });
    this.tail = next.catch(() => {});
    return next;
  }
  async readFiles() {
    await this.ensureDirectories();
    const pairs = [];
    for (const dir of ['documents', 'concepts']) {
      for (const entry of await fs.readdir(path.join(this.path, dir), { withFileTypes: true })) {
        const key = `${dir}/${entry.name}`;
        if (!validKey(key)) continue;
        if (!entry.isFile()) throw new Error(`无法读取笔记文件：${key}`);
        const bytes = await bytesAt(path.join(this.path, key));
        if (bytes !== null) pairs.push([key, bytes.toString('utf8')]);
      }
    }
    const index = await bytesAt(path.join(this.path, indexKey));
    if (index !== null) pairs.push([indexKey, index.toString('utf8')]);
    const files = Object.fromEntries(pairs);
    validateFiles(files);
    return files;
  }
  load() {
    return this.run(async () => {
      await this.recover();
      const files = await this.readFiles();
      this.lastRevision = revisionOf(this.path, files);
      return { path: this.path, files, revision: this.lastRevision };
    });
  }
  async installDemoAssets(files) {
    if (!this.demoAssets) return;
    for (const name of demoNames) {
      if (!Object.values(files).some(text => text.includes(`assets/${name}`))) continue;
      const target = path.join(this.path, 'assets', name);
      if (await inspect(target)) continue;
      const asset = await bytesAt(path.join(this.demoAssets, name));
      if (asset) await replaceFile(target, asset);
    }
  }
  save(files, revision) {
    return this.run(async () => {
      validateFiles(files);
      await this.recover();
      const existing = await this.readFiles();
      if (revisionOf(this.path, existing) !== revision) throw new Error(conflictMessage);
      const keys = new Set([...Object.keys(existing), ...Object.keys(files)]);
      const changes = [];
      for (const key of keys) {
        if (existing[key] === files[key]) continue;
        const previous = existing[key] ?? null;
        changes.push({ key, before: previous === null ? null : digest(previous), previous, after: files[key] ?? null });
      }
      if (changes.length) {
        await this.installDemoAssets(files);
        await replaceFile(path.join(this.path, pendingKey), JSON.stringify(changes));
        await this.applyJournal(changes);
      }
      this.lastRevision = revisionOf(this.path, files);
      return this.lastRevision;
    });
  }
  async recover() {
    await directory(path.join(this.path, '.chenxi'));
    const bytes = await bytesAt(path.join(this.path, pendingKey));
    if (bytes !== null) await this.applyJournal(JSON.parse(bytes.toString('utf8')));
  }
  async applyJournal(changes) {
    if (!Array.isArray(changes)) throw new Error('保存事务已损坏');
    // Validate every entry before touching a managed file. Replaying completed steps is a no-op.
    await this.ensureDirectories();
    for (const change of changes) {
      if (!change || typeof change.key !== 'string' || !validKey(change.key) ||
        !(change.before === null || /^[0-9a-f]{64}$/.test(change.before)) ||
        !(change.after === null || typeof change.after === 'string')) throw new Error('无效的保存事务');
      if (change.before !== null && (typeof change.previous !== 'string' || digest(change.previous) !== change.before)) {
        throw new Error('保存事务的原始版本信息不完整');
      }
    }
    for (const { key, before, after } of changes) {
      const target = path.join(this.path, key);
      const current = await bytesAt(target);
      const actual = current === null ? null : digest(current);
      if (actual === (after === null ? null : digest(after))) continue;
      if (actual !== before) {
        // Restore our own completed writes, leaving independent changes made by an external editor intact.
        for (const step of [...changes].reverse()) {
          const targetPath = path.join(this.path, step.key);
          const currentBytes = await bytesAt(targetPath);
          const hash = currentBytes === null ? null : digest(currentBytes);
          if (hash !== (step.after === null ? null : digest(step.after))) continue;
          if (step.before === null) await fs.rm(targetPath, { force: true });
          else await replaceFile(targetPath, step.previous);
        }
        const conflictFile = `.conflict-${randomUUID()}.json`;
        await fs.rename(path.join(this.path, pendingKey), path.join(this.path, '.chenxi', conflictFile));
        throw new Error(`${conflictMessage} 本次变更已保存在 .chenxi/${conflictFile}`);
      }
      if (after === null) await fs.unlink(target);
      else await replaceFile(target, after);
    }
    await fs.unlink(path.join(this.path, pendingKey));
  }
  async assetPath(key) {
    const parts = typeof key === 'string' ? key.split('/') : [];
    if (parts.length !== 2 || parts[0] !== 'assets' || !validBasename(parts[1]) || !assetExtensions.test(parts[1])) throw new Error('无效的资源路径');
    await directory(path.join(this.path, 'assets'));
    return path.join(this.path, key);
  }
  async importAsset(name, bytes) {
    if (typeof name !== 'string' || !assetExtensions.test(name) || !ArrayBuffer.isView(bytes) || !bytes.byteLength) throw new Error('请选择 PDF 或图片文件');
    const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const key = `assets/${digest(data).slice(0, 32)}${path.extname(name).toLowerCase()}`;
    const target = await this.assetPath(key);
    const existing = await bytesAt(target);
    if (existing === null) await replaceFile(target, data);
    else if (!existing.equals(data)) throw new Error('资源文件内容已在库外修改');
    return key;
  }
  async readAsset(key) {
    const target = await this.assetPath(key);
    let bytes = await bytesAt(target);
    if (!bytes && this.demoAssets && demoNames.includes(path.basename(key))) {
      bytes = await bytesAt(path.join(this.demoAssets, path.basename(key)));
      if (bytes) await replaceFile(target, bytes);
    }
    if (bytes === null) throw new Error('笔记库中找不到此资源');
    return new Uint8Array(bytes);
  }
  watch(onChange, onError) {
    this.stopWatching();
    const changed = () => {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        this.run(async () => {
          const next = revisionOf(this.path, await this.readFiles());
          if (this.lastRevision !== next) { this.lastRevision = next; onChange(); }
        }).catch(onError);
      }, 250);
    };
    for (const dir of ['documents', 'concepts', '.chenxi']) {
      const watcher = watch(path.join(this.path, dir), (_event, name) => {
        if (!name || (dir === '.chenxi' ? name === 'index.json' : /\.md$/i.test(name))) changed();
      });
      watcher.on('error', onError);
      this.watchers.push(watcher);
    }
  }
  stopWatching() {
    clearTimeout(this.timer);
    this.watchers.forEach(watcher => watcher.close());
    this.watchers = [];
  }
}

module.exports = { Vault, validKey, validBasename, replaceFile, bytesAt, directory };
