const { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, protocol, net, shell, session } = require('electron');
const fsSync = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { Vault, replaceFile } = require('./vault.cjs');
const { writeExport } = require('./export.cjs');
const { captureDisplay } = require('./screen-capture.cjs');
const { createBinder, isWorkspaceReload } = require('./ipc-guard.cjs');
const {
  createElectronUpdaterController,
  GITHUB_RELEASES_URL,
  resolveDesktopChannel,
  channelMetadata,
} = require('./updater.cjs');
const ocr = require('./ocr-service.cjs');
const { CompanionBridge, parseWakeupArgs, vaultIdForPath } = require('./companion-bridge.cjs');

const origin = 'chenxi://app';
const build = path.join(app.getAppPath(), 'dist');
const demoAssets = path.join(build, 'demo', 'assets');
let window;
let vault;
let pdfWindow;
let captureWindow;
let pendingCapture = null;
let pendingPdfState = null;
let docking = false;
let readyToClose = false;
let closeRequested = false;
let pageReady = false;
let rendererWakeupReady = false;
let companion;
let updater;
let installUpdateOnClose = false;
let closeWaiter = null;
const pendingWakeups = [];

function readDesktopPackageJson() {
  try {
    return JSON.parse(fsSync.readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8'));
  } catch {
    return null;
  }
}

const channelMeta = channelMetadata(resolveDesktopChannel({ packageJson: readDesktopPackageJson(), env: process.env }));

const bindAllowed = createBinder(ipcMain, () => ({ app: window, pdf: pdfWindow, capture: captureWindow }));
const profile = () => path.join(app.getPath('userData'), 'workspace.json');
app.setName(channelMeta.appName);
const macPreview = process.platform === 'darwin' && channelMeta.channel === 'local-test';
if (channelMeta.channel === 'local-test') {
  const profileDir = macPreview && app.commandLine.getSwitchValue('user-data-dir');
  app.setPath('userData', profileDir && path.isAbsolute(profileDir) ? profileDir : path.join(app.getPath('appData'), channelMeta.appName));
}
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
  if (macPreview) return path.join(app.getPath('userData'), '拾序笔记库');
  return path.join(app.getPath('documents'), '拾序笔记库');
}
function observe(active) {
  active.watch(() => {
    if (vault === active && window && !window.isDestroyed()) window.webContents.send('folio:vault-changed');
  }, error => { if (vault === active) dialog.showErrorBox('读取笔记库失败', error.message); });
}
/** 把唤醒动作入队，等渲染进程就绪后再通过 IPC 触发导航（冷启动 / second-instance 共用）。 */
function flushQueuedWakeups() {
  if (!window || window.isDestroyed() || !pageReady || !rendererWakeupReady) return;
  for (const action of pendingWakeups.splice(0, pendingWakeups.length)) {
    window.webContents.send('folio:companion-wakeup', action);
  }
}
function queueWakeup(action) {
  if (!action || !action.action) return;
  pendingWakeups.push(action);
  flushQueuedWakeups();
}
async function switchVaultFromFolder(folder) {
  const next = await Vault.open(folder, demoAssets);
  const snapshot = await next.load();
  await replaceFile(profile(), JSON.stringify({ folder: next.path }));
  vault.stopWatching();
  vault = next;
  observe(next);
  if (companion) await companion.setActiveVault(next.path);
  if (window && !window.isDestroyed()) window.webContents.send('folio:vault-changed');
  return snapshot;
}
/**
 * 解析 `--companion-action --vault --id/--deck/--doc` 参数：若 `--vault` 指向已登记的不同本地
 * 笔记库则自动切库，然后把唤醒动作入队，由渲染进程就绪后导航。
 */
async function handleWakeup(argv) {
  const parsed = parseWakeupArgs(argv);
  if (!parsed) return;
  if (parsed.vaultId && parsed.vaultId !== companion?.activeVaultId) {
    const folder = companion?.config?.vaults?.[parsed.vaultId];
    if (folder && path.isAbsolute(folder)) {
      try { await fs.access(folder); await switchVaultFromFolder(folder); }
      catch { /* 已登记目录不可用则保持当前库 */ }
    }
  }
  queueWakeup(parsed);
}
function makePdfWindow() {
  if (pdfWindow && !pdfWindow.isDestroyed()) return pdfWindow;
  pdfWindow = new BrowserWindow({
    width: 760, height: 940, minWidth: 420, minHeight: 480,
    icon: path.join(__dirname, process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    backgroundColor: '#f5f6f7', show: false, title: channelMeta.pdfWindowTitle,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true,
      nodeIntegration: false, webSecurity: true, spellcheck: false },
  });
  pdfWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  pdfWindow.webContents.on('will-navigate', event => event.preventDefault());
  pdfWindow.once('ready-to-show', () => pdfWindow?.show());
  pdfWindow.on('closed', () => {
    pdfWindow = null;
    if (!docking && window && !window.isDestroyed()) window.webContents.send('folio:pdf-window-closed');
  });
  return pdfWindow;
}
async function openPdfWindow(state) {
  const w = makePdfWindow();
  pendingPdfState = state ?? null;
  if (w.webContents.getURL() !== `${origin}/index.html?view=pdf`) {
    await w.loadURL(`${origin}/index.html?view=pdf`);
  } else {
    w.webContents.send('folio:pdf-window-open', pendingPdfState);
  }
  if (w.isMinimized()) w.restore();
  w.focus();
  return true;
}
function sendToMain(channel, payload) {
  if (window && !window.isDestroyed()) window.webContents.send(channel, payload);
}
function resolveCloseWaiter(ok) {
  if (!closeWaiter) return;
  const waiter = closeWaiter;
  closeWaiter = null;
  waiter(ok);
}
async function flushRendererBeforeClose() {
  if (!window || window.isDestroyed() || !pageReady || window.webContents.isCrashed()) return false;
  if (!closeRequested) {
    closeRequested = true;
    window.webContents.send('folio:before-close');
  }
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      closeWaiter = null;
      resolve(false);
    }, 6000);
    closeWaiter = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
  });
}
async function shutdownForInstall() {
  if (pdfWindow && !pdfWindow.isDestroyed()) pdfWindow.close();
  if (captureWindow && !captureWindow.isDestroyed()) captureWindow.close();
  vault?.stopWatching();
  ocr.shutdown();
  await companion?.shutdown();
}
async function installDownloadedUpdate() {
  installUpdateOnClose = true;
  const flushed = await flushRendererBeforeClose();
  if (flushed === true) readyToClose = true;
  await shutdownForInstall();
  return Boolean(updater?.quitAndInstall());
}
function makeCaptureWindow(bounds) {
  if (captureWindow && !captureWindow.isDestroyed()) return captureWindow;
  captureWindow = new BrowserWindow({
    x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
    frame: false, movable: false, resizable: false, skipTaskbar: true, alwaysOnTop: true,
    fullscreenable: false, show: false, backgroundColor: '#000000',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true,
      nodeIntegration: false, webSecurity: true, spellcheck: false },
  });
  captureWindow.setAlwaysOnTop(true, 'screen-saver');
  captureWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  captureWindow.webContents.on('will-navigate', event => event.preventDefault());
  captureWindow.once('ready-to-show', () => captureWindow?.show());
  captureWindow.on('closed', () => { captureWindow = null; pendingCapture = null; });
  return captureWindow;
}
function registerActions() {
  bindAllowed('load', ['app'], () => vault.load());
  bindAllowed('save', ['app'], (files, revision) => vault.save(files, revision));
  bindAllowed('read-asset', ['app', 'pdf'], key => vault.readAsset(key));
  bindAllowed('import-asset', ['app', 'pdf'], (name, bytes) => vault.importAsset(name, bytes));
  bindAllowed('choose', ['app'], async () => {
    const result = await dialog.showOpenDialog(window, { title: '打开本地笔记库', defaultPath: vault.path,
      properties: ['openDirectory', 'createDirectory'], buttonLabel: '打开笔记库' });
    if (result.canceled) return null;
    const next = await Vault.open(result.filePaths[0], demoAssets);
    const snapshot = await next.load();
    await replaceFile(profile(), JSON.stringify({ folder: next.path }));
    vault.stopWatching();
    vault = next;
    observe(next);
    // 切库后更新伴侣当前活跃库（用于冷启动切库与离线快照分区）。
    if (companion) await companion.setActiveVault(next.path);
    return snapshot;
  });
  bindAllowed('reveal', ['app'], async () => {
    const error = await shell.openPath(vault.path);
    if (error) throw new Error(error);
  });
  bindAllowed('export', ['app'], async (title, markdown) => {
    const filename = String(title).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim().slice(0, 120) || '笔记';
    const result = await dialog.showSaveDialog(window, { title: '导出 Markdown',
      defaultPath: path.join(app.getPath('documents'), `${filename}.md`),
      filters: [{ name: 'Markdown', extensions: ['md'] }], buttonLabel: '导出' });
    if (result.canceled || !result.filePath) return false;
    await writeExport(vault, result.filePath, markdown);
    return true;
  });
  let lastCopy = '';
  bindAllowed('copy-text', ['app', 'pdf'], (text) => {
    lastCopy = String(text ?? '');
    clipboard.writeText(lastCopy);
    return true;
  });
  bindAllowed('replace-copied-text', ['app'], (expected, replacement) => {
    if (!lastCopy || expected !== lastCopy || clipboard.readText() !== lastCopy) return false;
    lastCopy = '';
    clipboard.writeText(String(replacement));
    return true;
  });
  bindAllowed('finish-close', ['app'], async (ok, message) => {
    if (!closeRequested) return;
    closeRequested = false;
    if (!ok) {
      installUpdateOnClose = false;
      resolveCloseWaiter(false);
      dialog.showErrorBox('笔记尚未保存', String(message));
      return;
    }
    await vault.tail;
    readyToClose = true;
    resolveCloseWaiter(true);
    if (installUpdateOnClose) return;
    window.close();
  });
  bindAllowed('ocr-status', ['app'], () => ocr.status(app.getPath('userData')));
  bindAllowed('ocr-recognize', ['app'], (assetPath) => ocr.recognize(app.getPath('userData'), String(assetPath), (key) => vault.readAsset(key)));
  bindAllowed('ocr-configure', ['app'], (patch) => ocr.configure(app.getPath('userData'), patch ?? {}));
  bindAllowed('ocr-choose-model-dir', ['app'], () => ocr.chooseModelDir(app.getPath('userData'), (options) => dialog.showOpenDialog(window, options)));
  bindAllowed('ocr-download-model', ['app'], (opts) => ocr.downloadModel(app.getPath('userData'), opts ?? {}, (progress) => {
    if (window && !window.isDestroyed()) window.webContents.send('folio:ocr-download-progress', progress);
  }));
  bindAllowed('ocr-cancel-download', ['app'], () => ocr.cancelDownload());
  bindAllowed('updater-status', ['app'], () => updater.getState());
  bindAllowed('updater-configure', ['app'], (patch) => updater.configure(patch ?? {}));
  bindAllowed('updater-check', ['app'], () => updater.checkForUpdates());
  bindAllowed('updater-download', ['app'], () => updater.downloadUpdate());
  bindAllowed('updater-install', ['app'], () => installDownloadedUpdate());
  bindAllowed('updater-open-releases', ['app'], async (url) => {
    const target = typeof url === 'string' && url.startsWith(GITHUB_RELEASES_URL) ? url : updater.getState().releaseUrl;
    if (!target.startsWith(GITHUB_RELEASES_URL)) throw new Error('无效的版本下载地址');
    await shell.openExternal(target);
    return true;
  });

  // —— 桌宠联动（学习伴侣网关）——
  bindAllowed('companion-status', ['app'], () => companion.status());
  bindAllowed('companion-enable', ['app'], async (permissions) => {
    await companion.enable(vault.path, permissions ?? {});
    return companion.status();
  });
  bindAllowed('companion-disable', ['app'], async () => {
    await companion.disable();
    return companion.status();
  });
  bindAllowed('companion-set-permissions', ['app'], async (patch) => {
    await companion.setPermissions(patch ?? {});
    return companion.status();
  });
  bindAllowed('companion-list-clients', ['app'], () => companion.listClients());
  bindAllowed('companion-revoke-client', ['app'], async (clientId) => {
    await companion.revokeClient(String(clientId));
    return companion.listClients();
  });
  bindAllowed('companion-respond-pairing', ['app'], (socketId, allow) => companion.respondPairing(String(socketId), Boolean(allow)));
  bindAllowed('companion-send-event', ['app'], (message) => {
    companion.sendEvent(message ?? {});
    return true;
  });
  bindAllowed('companion-request', ['app'], (message) => companion.sendRequest(message ?? {}));
  bindAllowed('companion-respond', ['app'], (reply) => {
    companion.respondToClient(reply?.socketId, reply?.replyTo, reply?.type, reply?.payload);
    return true;
  });
  bindAllowed('companion-set-active-vault', ['app'], (folder) => companion.setActiveVault(String(folder)));
  bindAllowed('companion-push-offline', ['app'], (payload) => {
    companion.pushOffline(payload ?? {});
    return true;
  });
  bindAllowed('companion-wakeup-consume', ['app'], () => {
    const queued = pendingWakeups.splice(0, pendingWakeups.length);
    return queued;
  });
  bindAllowed('companion-wakeup-ready', ['app'], () => {
    rendererWakeupReady = true;
    flushQueuedWakeups();
    return true;
  });

  // —— 独立 PDF 窗口 ——
  bindAllowed('pdf-window-open', ['app'], (state) => openPdfWindow(state));
  bindAllowed('pdf-window-ready', ['pdf'], () => {
    if (pdfWindow && !pdfWindow.isDestroyed()) pdfWindow.webContents.send('folio:pdf-window-open', pendingPdfState);
  });
  bindAllowed('pdf-window-sync', ['app'], (patch) => {
    if (pdfWindow && !pdfWindow.isDestroyed()) pdfWindow.webContents.send('folio:pdf-window-sync', patch);
  });
  bindAllowed('pdf-window-dock', ['pdf'], (state) => {
    docking = true;
    if (pdfWindow && !pdfWindow.isDestroyed()) pdfWindow.close();
    docking = false;
    sendToMain('folio:pdf-window-dock', state ?? pendingPdfState ?? {});
  });
  bindAllowed('pdf-window-clip', ['pdf'], (payload) => sendToMain('folio:pdf-window-clip', payload));
  bindAllowed('pdf-window-state', ['pdf'], (patch) => {
    if (patch && typeof patch === 'object') pendingPdfState = { ...(pendingPdfState ?? {}), ...patch };
    sendToMain('folio:pdf-window-state', patch);
  });

  // —— 屏幕任意位置截取 ——
  bindAllowed('screen-capture-start', ['app'], async () => {
    const captured = await captureDisplay();
    pendingCapture = captured.png;
    const w = makeCaptureWindow(captured.bounds);
    if (w.webContents.getURL() !== `${origin}/index.html?view=capture`) {
      await w.loadURL(`${origin}/index.html?view=capture`);
    } else {
      w.webContents.send('folio:screen-capture-image', pendingCapture);
    }
    return true;
  });
  bindAllowed('screen-capture-image', ['capture'], () => pendingCapture);
  bindAllowed('screen-capture-commit', ['capture'], async (payload) => {
    const png = payload?.png;
    if (!png || !ArrayBuffer.isView(png) || !png.byteLength) throw new Error('无效的截取结果');
    const mode = payload.mode === 'chart' ? 'chart' : 'formula';
    const assetPath = await vault.importAsset(
      mode === 'chart' ? '屏幕截取图表.png' : '屏幕截取公式.png',
      png,
    );
    if (captureWindow && !captureWindow.isDestroyed()) captureWindow.close();
    if (window && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore();
      window.focus();
    }
    sendToMain('folio:screen-capture-clip', { assetPath, mode, estimatedHeight: payload?.estimatedHeight });
    return true;
  });
  bindAllowed('screen-capture-cancel', ['app', 'capture'], () => {
    if (captureWindow && !captureWindow.isDestroyed()) captureWindow.close();
    pendingCapture = null;
    return true;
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
  if (process.platform === 'win32') app.setAppUserModelId(channelMeta.appUserModelId);
  await registerContent();
  vault = await Vault.open(await savedVault(), demoAssets);
  observe(vault);
  updater = await createElectronUpdaterController({
    app,
    channel: channelMeta.channel,
    onState: (state) => sendToMain('folio:updater-state', state),
  });
  registerActions();
  companion = new CompanionBridge({
    userDataDir: app.getPath('userData'),
    ...(process.platform === 'darwin' ? { companionDir: path.join(app.getPath('userData'), 'companion') } : {}),
    appVersion: app.getVersion(),
    executablePath: process.execPath,
    emitToRenderer: (channel, payload) => sendToMain(channel, payload),
  });
  await companion.load();
  companion.registerVault(vault.path);
  companion.activeVaultId = vaultIdForPath(vault.path);
  if (companion.enabled) await companion.start(vault.path);
  // macOS dispatches native text editing shortcuts through the Edit menu.
  Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([
    { role: 'appMenu' },
    { role: 'editMenu' },
    { role: 'windowMenu' },
  ]) : null);
  window = new BrowserWindow({ width: 1480, height: 950, minWidth: 960, minHeight: 640,
    icon: path.join(__dirname, process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    backgroundColor: '#f5f6f7', show: false, title: channelMeta.windowTitle,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true,
      nodeIntegration: false, webSecurity: true, spellcheck: false },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (!isWorkspaceReload(window.webContents.getURL(), url)) event.preventDefault();
  });
  window.webContents.on('did-finish-load', () => {
    pageReady = true;
    flushQueuedWakeups();
    sendToMain('folio:updater-state', updater.getState());
    if (updater.getState().checkOnStartup) setTimeout(() => { void updater.checkForUpdates(); }, 8000);
  });
  window.once('ready-to-show', () => window.show());
  window.on('close', event => {
    if (readyToClose || !pageReady || window.webContents.isCrashed()) {
      if (pdfWindow && !pdfWindow.isDestroyed()) pdfWindow.close();
      if (captureWindow && !captureWindow.isDestroyed()) captureWindow.close();
      if (installUpdateOnClose) {
        event.preventDefault();
        installUpdateOnClose = false;
        void shutdownForInstall().finally(() => { updater?.quitAndInstall(); });
      }
      return;
    }
    event.preventDefault();
    if (!closeRequested) { closeRequested = true; window.webContents.send('folio:before-close'); }
  });
  await window.loadURL(`${origin}/index.html`);
  await handleWakeup(process.argv);
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_event, argv) => {
    if (window) {
      if (window.isMinimized()) window.restore();
      window.focus();
    }
    void handleWakeup(argv).catch(() => {});
  });
  app.whenReady().then(start).catch(error => { dialog.showErrorBox('打开拾序失败', error.message); app.quit(); });
  app.on('window-all-closed', () => { if (!installUpdateOnClose) { vault?.stopWatching(); ocr.shutdown(); void companion?.shutdown(); app.quit(); } });
  app.on('before-quit', () => { ocr.shutdown(); void companion?.flushOffline(); });
}
