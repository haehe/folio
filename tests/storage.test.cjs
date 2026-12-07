const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { Vault } = require('../electron/vault.cjs');
const { writeExport } = require('../electron/export.cjs');

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'folio-vault-test-'));
  const root = path.join(dir, 'notes');
  const demoAssets = path.join(dir, 'demo');
  await fs.mkdir(demoAssets);
  const vault = await Vault.open(root, demoAssets);
  t.after(async () => { vault.stopWatching(); await fs.rm(dir, { recursive: true, force: true }); });
  return { dir, root, demoAssets, vault };
}

test('Markdown, concept pages and metadata survive closing and reopening a vault', async t => {
  const { vault, root } = await fixture(t);
  await fs.writeFile(path.join(root, 'reading-list.txt'), 'existing local file');
  const { revision } = await vault.load();
  const initial = { 'documents/paper.md': '# 精读\n- 摘录\n  - $x^2$\n',
    'concepts/attention.md': '# 注意力\n', '.chenxi/index.json': '{"positions":[]}' };
  const next = await vault.save(initial, revision);
  const reopened = await Vault.open(root);
  const snapshot = await reopened.load();
  assert.equal(snapshot.revision, next);
  assert.deepEqual(snapshot.files, initial);
  const edited = { ...initial, 'documents/paper.md': '# 精读\n- 新的解释\n' };
  delete edited['concepts/attention.md'];
  await reopened.save(edited, next);
  assert.deepEqual((await vault.load()).files, edited);
  assert.equal(await fs.readFile(path.join(root, 'reading-list.txt'), 'utf8'), 'existing local file');
});

test('external edits and concurrent stale saves preserve the first writer', async t => {
  const { vault, root } = await fixture(t);
  const initial = await vault.load();
  const next = await vault.save({ 'documents/a.md': 'old' }, initial.revision);
  await fs.writeFile(path.join(root, 'documents', 'a.md'), 'external text');
  await assert.rejects(vault.save({ 'documents/a.md': 'stale' }, next), /重新载入/);
  const { files, revision } = await vault.load();
  assert.equal(files['documents/a.md'], 'external text');
  const attempts = await Promise.allSettled([
    vault.save({ 'documents/a.md': 'first' }, revision), vault.save({ 'documents/a.md': 'second' }, revision),
  ]);
  assert.deepEqual(attempts.map(attempt => attempt.status), ['fulfilled', 'rejected']);
  assert.equal((await vault.load()).files['documents/a.md'], 'first');
});

test('two desktop profiles can save the same physical folder without overwriting each other', async t => {
  const { root, vault } = await fixture(t);
  const second = await Vault.open(root);
  const { revision } = await vault.load();
  const results = await Promise.allSettled([
    vault.save({ 'documents/a.md': 'profile one' }, revision),
    second.save({ 'documents/a.md': 'profile two' }, revision),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter(result => result.status === 'rejected').length, 1);
  assert.equal((await vault.load()).files['documents/a.md'], results[0].status === 'fulfilled' ? 'profile one' : 'profile two');
});

test('interrupted batches resume and replay already committed blocks safely', async t => {
  const { root, vault } = await fixture(t);
  const changes = [
    { key: 'documents/a.md', before: null, after: 'first block' },
    { key: 'concepts/b.md', before: null, after: 'second block' },
  ];
  await fs.writeFile(path.join(root, '.chenxi', '.pending.json'), JSON.stringify(changes));
  await fs.writeFile(path.join(root, 'documents', 'a.md'), 'first block');
  const reopened = await Vault.open(root);
  assert.deepEqual((await reopened.load()).files, { 'documents/a.md': 'first block', 'concepts/b.md': 'second block' });
  assert.equal((await vault.load()).files['concepts/b.md'], 'second block');
});

test('recovery of a conflicted partial save restores completed writes and preserves the external edit', async t => {
  const { root, vault } = await fixture(t);
  const { createHash } = require('node:crypto');
  const before = createHash('sha256').update('before').digest('hex');
  const changes = ['a', 'b'].map(name => ({ key: `documents/${name}.md`, before, previous: 'before', after: 'proposed' }));
  await fs.writeFile(path.join(root, '.chenxi', '.pending.json'), JSON.stringify(changes));
  await fs.writeFile(path.join(root, 'documents', 'a.md'), 'proposed');
  await fs.writeFile(path.join(root, 'documents', 'b.md'), 'outside edit');
  await assert.rejects(vault.load(), /本次变更已保存/);
  assert.deepEqual((await vault.load()).files, { 'documents/a.md': 'before', 'documents/b.md': 'outside edit' });
});

test('resource archive, exported Markdown and linked files round-trip', async t => {
  const { dir, vault, demoAssets } = await fixture(t);
  const buffer = new Uint8Array([23, 54, 31]);
  const resource = await vault.importAsset('图.png', buffer);
  assert.deepEqual(await vault.readAsset(resource), buffer);
  assert.equal(resource, await vault.importAsset('副本.png', buffer));
  const pdf = 'assets/attention-reading.pdf';
  await fs.writeFile(path.join(demoAssets, 'attention-reading.pdf'), 'demo');
  const note = `# 论文\n![图](../${resource})\n[论文](${pdf})`;
  await vault.save({ 'documents/paper.md': note }, (await vault.load()).revision);
  assert.equal(Buffer.from(await vault.readAsset(pdf)).toString(), 'demo');
  const target = path.join(dir, 'export.md');
  await writeExport(vault, target, note);
  assert.equal(await fs.readFile(target, 'utf8'), note.replace('../assets/', 'assets/'));
  assert.deepEqual(await fs.readFile(path.join(dir, resource)), Buffer.from(buffer));
  await assert.rejects(writeExport(vault, path.join(vault.path, 'documents', 'paper.md'), 'overwritten'), /源文件/);
});

test('resource export preserves Markdown paths, escaped spaces and PDF page numbers', async t => {
  const { root, dir, vault } = await fixture(t);
  const key = 'assets/实验 图(二).pdf';
  await fs.writeFile(path.join(root, key), 'source');
  const article = '[论文](<../assets/实验 图(二).pdf#page=3>)\n[来源]: ../assets/实验%20图(二).pdf#page=7\n`[例](assets/missing.png)`';
  const out = path.join(dir, 'citation.md');
  await writeExport(vault, out, article);
  assert.equal(await fs.readFile(path.join(dir, key), 'utf8'), 'source');
  assert.equal(await fs.readFile(out, 'utf8'), article.replaceAll('../assets/', 'assets/'));
});

test('managed paths reject traversal and case-insensitive collisions', async t => {
  const { vault } = await fixture(t);
  const { revision } = await vault.load();
  for (const key of ['documents/../foo.md', 'documents/con.md', '/note.md', 'assets/x.png']) {
    await assert.rejects(vault.save({ [key]: 'unmanaged' }, revision), /无效/);
  }
  await assert.rejects(vault.save({ 'documents/A.md': '', 'documents/a.md': '' }, revision), /重名/);
  await assert.rejects(vault.readAsset('assets/../../private.png'), /路径/);
});

test('file watching reports external edits and suppresses the app’s own saves', async t => {
  const { vault, root } = await fixture(t);
  const { revision } = await vault.load();
  let events = 0;
  let observed;
  const wake = new Promise(resolve => { observed = resolve; });
  vault.watch(() => { events++; observed(); }, err => { throw err; });
  await vault.save({ 'documents/a.md': 'application edit' }, revision);
  await new Promise(resolve => setTimeout(resolve, 450));
  assert.equal(events, 0);
  await fs.writeFile(path.join(root, 'documents', 'a.md'), 'outside edit');
  let timeout;
  try {
    await Promise.race([wake, new Promise((_, reject) => { timeout = setTimeout(() => reject(Error('no file change event')), 3000); })]);
  } finally { clearTimeout(timeout); }
  assert.equal(events, 1);
});
