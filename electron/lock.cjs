const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');

// A prepared nonempty directory can be claimed in one rename on Windows and POSIX.
// A unique owner filename also prevents stale-lock cleanup from removing a new owner's file.
async function withVaultLock(root, work) {
  const meta = path.join(root, '.chenxi');
  const lock = path.join(meta, '.write-lock');
  const id = randomUUID();
  const preparing = path.join(meta, `.lease-${id}`);
  const owner = `${id}.json`;
  let acquired = false;
  await fs.mkdir(preparing);
  try {
    await fs.writeFile(path.join(preparing, owner), JSON.stringify({ host: os.hostname(), pid: process.pid }));
    const deadline = Date.now() + 10000;
    while (!acquired) {
      try { await fs.rename(preparing, lock); acquired = true; }
      catch (error) {
        if (!['ENOTEMPTY', 'EEXIST', 'EPERM', 'EACCES'].includes(error.code)) throw error;
        await reclaimAbandoned(lock);
        if (Date.now() >= deadline) throw new Error('笔记库正在由另一进程保存。请稍后重试。');
        await wait(50);
      }
    }
    return await work();
  } finally {
    if (acquired) {
      await fs.rm(path.join(lock, owner), { force: true });
      await removeEmpty(lock);
    } else await fs.rm(preparing, { recursive: true, force: true });
  }
}
async function removeEmpty(dir) {
  try { await fs.rmdir(dir); }
  catch (err) { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(err.code)) throw err; }
}
async function reclaimAbandoned(lock) {
  try {
    if (!(await fs.lstat(lock)).isDirectory()) throw new Error('笔记库写入锁不是普通目录');
    const entries = await fs.readdir(lock);
    if (!entries.length) { await removeEmpty(lock); return; }
    const owner = entries[0];
    if (entries.length !== 1 || !/^[\da-f-]{36}\.json$/.test(owner)) return;
    if (!(await fs.lstat(path.join(lock, owner))).isFile()) throw new Error('笔记库写入锁不是普通文件');
    const record = JSON.parse(await fs.readFile(path.join(lock, owner), 'utf8'));
    if (record.host !== os.hostname() || !Number.isInteger(record.pid) || record.pid < 1) return;
    try { process.kill(record.pid, 0); return; }
    catch (err) { if (err.code !== 'ESRCH') return; }
    await fs.unlink(path.join(lock, owner));
    await removeEmpty(lock);
  } catch (err) { if (err.code !== 'ENOENT') throw err; }
}
module.exports = { withVaultLock };
