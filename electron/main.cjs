const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, net, shell, session } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { Vault, replaceFile } = require('./vault.cjs');
const { writeExport } = require('./export.cjs');

const origin = 'chenxi://app';
const build = path.join(app.getAppPath(), 'dist');
const demoAssets = path.join(build, 'demo', 'assets');
let window;
let vault;
let readyToClose = false;
let closeRequested = false;
let pageReady = false;
const profile = () => path.join(app.getPath('userData'), 'workspace.json');
app.setName('拾序');
protocol.registerSchemesAsPrivileged([{ scheme: 'chenxi', privileges: {
  standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, codeCache: true,
} }]);

async function savedVault() {
  try {
    const { folder } = JSON.parse(await fs.readFile(profile(), 'utf8'));
    if (typeof folder === 'string' && path.isAbsolute(folder)) {
      await fs.access(folder);
      return folder;
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return path.join(app.getPath('documents'), '拾序笔记库');
}
function observe(active) {
  active.watch(() => {
    if (vault === active && window && !window.isDestroyed()) window.webContents.send('folio:vault-changed');
  }, error => { if (vault === active) dialog.showErrorBox('读取笔记库失败', error.message); });
}
function bind(name, handler) {
  ipcMain.handle(`folio:${name}`, (event, ...args) => {
    const sender = event.senderFrame;
    if (!window || event.sender !== window.webContents || !sender || sender !== event.sender.mainFrame ||
        sender.url !== `${origin}/index.html`) throw new Error('无效的桌面请求来源');
    return handler(...args);
  });
}
function registerActions() {
  bind('load', () => vault.load());
  bind('save', (files, revision) => vault.save(files, revision));
  bind('read-asset', key => vault.readAsset(key));
  bind('import-asset', (name, bytes) => vault.importAsset(name, bytes));
  bind('choose', async () => {
    const result = await dialog.showOpenDialog(window, { title: '打开本地笔记库', defaultPath: vault.path,
      properties: ['openDirectory', 'createDirectory'], buttonLabel: '打开笔记库' });
    if (result.canceled) return null;
    const next = await Vault.open(result.filePaths[0], demoAssets);
    const snapshot = await next.load();
    await replaceFile(profile(), JSON.stringify({ folder: next.path }));
    vault.stopWatching();
    vault = next;
    observe(next);
    return snapshot;
  });
  bind('reveal', async () => {
    const error = await shell.openPath(vault.path);
    if (error) throw new Error(error);
  });
  bind('export', async (title, markdown) => {
    const filename = String(title).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim().slice(0, 120) || '笔记';
    const result = await dialog.showSaveDialog(window, { title: '导出 Markdown',
      defaultPath: path.join(app.getPath('documents'), `${filename}.md`),
      filters: [{ name: 'Markdown', extensions: ['md'] }], buttonLabel: '导出' });
    if (result.canceled || !result.filePath) return false;
    await writeExport(vault, result.filePath, markdown);
    return true;
  });
  bind('finish-close', async (ok, message) => {
    if (!closeRequested) return;
    closeRequested = false;
    if (!ok) { dialog.showErrorBox('笔记尚未保存', String(message)); return; }
    await vault.tail;
    readyToClose = true;
    window.close();
  });
}
async function registerContent() {
  protocol.handle('chenxi', async request => {
    const url = new URL(request.url);
    if (url.host !== 'app' || request.method !== 'GET') return new Response(null, { status: 403 });
    let target;
    try { target = path.resolve(build, `.${decodeURIComponent(url.pathname)}`); }
    catch { return new Response(null, { status: 400 }); }
    if (!target.startsWith(build + path.sep)) return new Response(null, { status: 403 });
    try {
      const response = await net.fetch(pathToFileURL(target).href);
      if (target !== path.join(build, 'index.html')) return response;
      const headers = new Headers(response.headers);
      headers.set('Content-Security-Policy', [
        "default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'", "style-src 'self' 'unsafe-inline'",
        "img-src 'self' blob: data:", "font-src 'self' blob: data:", "worker-src 'self' blob:",
        "connect-src 'self' blob: data:", "object-src 'none'", "frame-src 'none'", "base-uri 'none'",
      ].join('; '));
      return new Response(response.body, { status: response.status, headers });
    } catch { return new Response(null, { status: 404 }); }
  });
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
}
async function start() {
  if (process.platform === 'win32') app.setAppUserModelId('cn.folio.notes');
  await registerContent();
  vault = await Vault.open(await savedVault(), demoAssets);
  observe(vault);
  registerActions();
  Menu.setApplicationMenu(null);
  window = new BrowserWindow({ width: 1480, height: 950, minWidth: 960, minHeight: 640,
    icon: path.join(__dirname, process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    backgroundColor: '#f5f6f7', show: false, title: '拾序 · Folio',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true,
      nodeIntegration: false, webSecurity: true, spellcheck: false },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.on('did-finish-load', () => { pageReady = true; });
  window.once('ready-to-show', () => window.show());
  window.on('close', event => {
    if (readyToClose || !pageReady || window.webContents.isCrashed()) return;
    event.preventDefault();
    if (!closeRequested) { closeRequested = true; window.webContents.send('folio:before-close'); }
  });
  await window.loadURL(`${origin}/index.html`);
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  app.whenReady().then(start).catch(error => { dialog.showErrorBox('打开拾序失败', error.message); app.quit(); });
  app.on('window-all-closed', () => { vault?.stopWatching(); app.quit(); });
}
