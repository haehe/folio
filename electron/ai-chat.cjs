const fs = require('node:fs/promises');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { replaceFile } = require('./vault.cjs');
const { openChromeAppWindow } = require('./ai-chat-chrome.cjs');

const AI_CHAT_PROVIDERS = Object.freeze([
  Object.freeze({ id: 'gemini', label: 'Gemini', url: 'https://gemini.google.com/app', mode: 'chrome-app', titleHint: 'Gemini' }),
  Object.freeze({ id: 'deepseek', label: 'DeepSeek', url: 'https://chat.deepseek.com', mode: 'embedded' }),
  Object.freeze({ id: 'chatgpt', label: 'ChatGPT', url: 'https://chatgpt.com', mode: 'embedded' }),
]);

const PROVIDER_IDS = new Set(AI_CHAT_PROVIDERS.map((provider) => provider.id));
const DEFAULT_BRIDGE_PORT = 17369;
const DEFAULT_AI_CHAT_CONFIG = Object.freeze({
  providerId: 'gemini',
  promptTemplate: '请结合上下文解释以下来自《{doc}》第 {page} 页的内容，给出关键推导与直观理解：\n\n{text}',
  panelWidth: 440,
  bridgePort: DEFAULT_BRIDGE_PORT,
  bridgeToken: '',
});
const AI_CHAT_PARTITION = 'persist:ai-chat';

function clampPanelWidth(value) {
  const width = Number(value);
  if (!Number.isFinite(width)) return DEFAULT_AI_CHAT_CONFIG.panelWidth;
  return Math.max(320, Math.min(760, Math.round(width)));
}

function clampBridgePort(value) {
  const port = Number(value);
  if (!Number.isFinite(port)) return DEFAULT_BRIDGE_PORT;
  return Math.max(1024, Math.min(65535, Math.round(port)));
}

function sanitizeBridgeToken(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function generateBridgeToken() {
  return `folio_ext_${randomBytes(12).toString('hex')}`;
}

function sanitizeAiChatConfig(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const providerId = PROVIDER_IDS.has(input.providerId) ? input.providerId : DEFAULT_AI_CHAT_CONFIG.providerId;
  const promptTemplate =
    typeof input.promptTemplate === 'string' && input.promptTemplate.trim()
      ? input.promptTemplate.replace(/\r\n/g, '\n')
      : DEFAULT_AI_CHAT_CONFIG.promptTemplate;
  return {
    providerId,
    promptTemplate,
    panelWidth: clampPanelWidth(input.panelWidth),
    bridgePort: clampBridgePort(input.bridgePort),
    bridgeToken: sanitizeBridgeToken(input.bridgeToken),
  };
}

function normalizePersistedConfig(raw) {
  const config = sanitizeAiChatConfig(raw);
  if (config.bridgeToken) return { config, changed: false };
  return {
    config: { ...config, bridgeToken: generateBridgeToken() },
    changed: true,
  };
}

function buildChromeUserAgent(chromeVersion) {
  const version = typeof chromeVersion === 'string' && /^\d+(?:\.\d+){2,}$/.test(chromeVersion)
    ? chromeVersion
    : '138.0.0.0';
  const platformToken =
    process.platform === 'darwin'
      ? 'Macintosh; Intel Mac OS X 10_15_7'
      : process.platform === 'linux'
        ? 'X11; Linux x86_64'
        : 'Windows NT 10.0; Win64; x64';
  return `Mozilla/5.0 (${platformToken}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version} Safari/537.36`;
}

function isHttpsUrl(value) {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

function hostMatches(hostname, rule) {
  return hostname === rule || hostname.endsWith(`.${rule}`);
}

function isAllowedAuthPopupUrl(value) {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:') return false;
    const hostname = parsed.hostname.toLowerCase();
    if (hostMatches(hostname, 'google.com')) return true;
    if (hostMatches(hostname, 'openai.com')) return true;
    return [
      'chat.deepseek.com',
      'chatgpt.com',
      'login.microsoftonline.com',
      'appleid.apple.com',
      'github.com',
    ].includes(hostname);
  } catch {
    return false;
  }
}

function resolveSafeVaultAssetPath(vaultRoot, relativePath) {
  if (typeof vaultRoot !== 'string' || !vaultRoot) return null;
  if (typeof relativePath !== 'string' || !relativePath.trim() || relativePath.includes('\0')) return null;
  if (path.isAbsolute(relativePath)) return null;
  const normalizedRoot = path.resolve(vaultRoot);
  const fullPath = path.resolve(normalizedRoot, relativePath);
  const rel = path.relative(normalizedRoot, fullPath);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return fullPath;
}

function normalizeBounds(bounds) {
  const x = Math.max(0, Math.round(Number(bounds?.x) || 0));
  const y = Math.max(0, Math.round(Number(bounds?.y) || 0));
  const width = Math.max(1, Math.round(Number(bounds?.width) || 0));
  const height = Math.max(1, Math.round(Number(bounds?.height) || 0));
  return { x, y, width, height };
}

function normalizeScreenBounds(bounds) {
  const x = Math.round(Number(bounds?.x) || 0);
  const y = Math.round(Number(bounds?.y) || 0);
  const width = Math.max(1, Math.round(Number(bounds?.width) || 0));
  const height = Math.max(1, Math.round(Number(bounds?.height) || 0));
  return { x, y, width, height };
}

function targetLabel(target) {
  return target === 'pdf' ? '独立 PDF 窗口' : '主窗口';
}

function isIgnorableLoadUrlError(error) {
  return Boolean(error && (error.code === 'ERR_ABORTED' || error.errno === -3));
}

function createAiChatManager(options) {
  const BrowserWindow = options.BrowserWindow;
  const WebContentsView = options.WebContentsView;
  const shell = options.shell;
  const openChromeApp = options.openChromeApp || openChromeAppWindow;
  const userAgent = options.userAgent || buildChromeUserAgent(options.chromeVersion);
  const targets = new Map();
  let config = normalizePersistedConfig(options.initialConfig).config;
  let loaded = false;

  async function persistConfig() {
    if (typeof options.writeConfig === 'function') await options.writeConfig(config);
  }

  async function ensureLoaded() {
    if (loaded) return;
    loaded = true;
    if (typeof options.readConfig !== 'function') return;
    try {
      const normalized = normalizePersistedConfig(await options.readConfig());
      config = normalized.config;
      if (normalized.changed) await persistConfig();
    } catch {
      config = normalizePersistedConfig({}).config;
      await persistConfig().catch(() => undefined);
    }
  }

  function getProvider(providerId) {
    return AI_CHAT_PROVIDERS.find((provider) => provider.id === providerId) || AI_CHAT_PROVIDERS[0];
  }

  function requireTarget(target) {
    if (target !== 'app' && target !== 'pdf') throw new Error('无效的 AI 侧栏目标');
    return target;
  }

  function getHostWindow(target) {
    const hostWindow = options.getHostWindow(target);
    if (!hostWindow || hostWindow.isDestroyed()) throw new Error(`${targetLabel(target)}尚未就绪`);
    return hostWindow;
  }

  function allowNavigation(url) {
    if (!isHttpsUrl(url)) return false;
    return true;
  }

  function bindPopupRouting(entry, hostWindow, webContents) {
    webContents.setWindowOpenHandler(({ url }) => {
      if (isAllowedAuthPopupUrl(url)) {
        openAuthPopup(entry, hostWindow, url);
        return { action: 'deny' };
      }
      if (isHttpsUrl(url)) void shell.openExternal(url);
      return { action: 'deny' };
    });
    webContents.on('will-navigate', (event, url) => {
      if (allowNavigation(url)) return;
      event.preventDefault();
    });
  }

  function openAuthPopup(entry, parentWindow, url) {
    const popup = new BrowserWindow({
      parent: parentWindow,
      width: 540,
      height: 760,
      minWidth: 420,
      minHeight: 520,
      show: false,
      autoHideMenuBar: true,
      webPreferences: {
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        partition: AI_CHAT_PARTITION,
      },
    });
    popup.webContents.setUserAgent(userAgent);
    popup.once('ready-to-show', () => popup.show());
    popup.on('closed', () => entry.popups.delete(popup));
    bindPopupRouting(entry, popup, popup.webContents);
    entry.popups.add(popup);
    void popup.loadURL(url, { userAgent }).catch(() => {
      if (!popup.isDestroyed()) popup.close();
    });
  }

  function detachEntry(entry) {
    if (entry.hostWindow && !entry.hostWindow.isDestroyed()) {
      try {
        entry.hostWindow.contentView.removeChildView(entry.view);
      } catch {
        /* ignore stale view detach */
      }
    }
  }

  function destroyEntry(entry) {
    detachEntry(entry);
    for (const popup of entry.popups) {
      if (!popup.isDestroyed()) popup.close();
    }
    entry.popups.clear();
    try {
      entry.view.webContents.close();
    } catch {
      /* ignore view teardown races */
    }
  }

  function attachEntry(entry, hostWindow) {
    if (entry.hostWindow === hostWindow) return;
    detachEntry(entry);
    hostWindow.contentView.addChildView(entry.view);
    entry.hostWindow = hostWindow;
  }

  function loadEntryUrl(entry, providerId) {
    void entry.view.webContents.loadURL(getProvider(providerId).url, { userAgent }).catch((error) => {
      if (isIgnorableLoadUrlError(error)) return;
      console.warn('[ai-chat] Failed to load provider URL', error);
    });
  }

  async function ensureEntry(target, providerId, bounds) {
    await ensureLoaded();
    const hostWindow = getHostWindow(target);
    const requestedProviderId = PROVIDER_IDS.has(providerId) ? providerId : config.providerId;
    const nextBounds = bounds ? normalizeBounds(bounds) : null;
    let entry = targets.get(target);
    if (!entry || entry.providerId !== requestedProviderId || entry.view.webContents.isDestroyed()) {
      if (entry) destroyEntry(entry);
      const view = new WebContentsView({
        webPreferences: {
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
          webSecurity: true,
          partition: AI_CHAT_PARTITION,
        },
      });
      view.webContents.setUserAgent(userAgent);
      entry = {
        target,
        providerId: requestedProviderId,
        hostWindow: null,
        view,
        visible: true,
        bounds: nextBounds,
        popups: new Set(),
      };
      bindPopupRouting(entry, hostWindow, view.webContents);
      targets.set(target, entry);
      attachEntry(entry, hostWindow);
      if (entry.bounds) entry.view.setBounds(entry.bounds);
      entry.view.setVisible(true);
      loadEntryUrl(entry, requestedProviderId);
    } else {
      attachEntry(entry, hostWindow);
      if (nextBounds) entry.bounds = nextBounds;
    }
    return entry;
  }

  async function getConfig() {
    await ensureLoaded();
    return { ...config };
  }

  async function configure(patch) {
    await ensureLoaded();
    config = sanitizeAiChatConfig({ ...config, ...(patch && typeof patch === 'object' ? patch : {}) });
    if (!config.bridgeToken) config.bridgeToken = generateBridgeToken();
    await persistConfig();
    return { ...config };
  }

  async function getBridgeConfig() {
    await ensureLoaded();
    return { port: config.bridgePort, token: config.bridgeToken };
  }

  async function regenerateBridgeToken() {
    await ensureLoaded();
    config = { ...config, bridgeToken: generateBridgeToken() };
    await persistConfig();
    return { port: config.bridgePort, token: config.bridgeToken };
  }

  async function open(input) {
    const target = requireTarget(input?.target);
    await ensureLoaded();
    const providerId = PROVIDER_IDS.has(input?.providerId) ? input.providerId : config.providerId;
    const provider = getProvider(providerId);
    if (provider.mode === 'chrome-app') {
      const existingEntry = targets.get(target);
      if (existingEntry) {
        destroyEntry(existingEntry);
        targets.delete(target);
      }
      await openChromeApp({ url: provider.url, shell });
      return true;
    }
    const entry = await ensureEntry(target, provider.id, input?.bounds);
    attachEntry(entry, getHostWindow(target));
    if (input?.bounds) {
      entry.bounds = normalizeBounds(input.bounds);
      entry.view.setBounds(entry.bounds);
    } else if (entry.bounds) {
      entry.view.setBounds(entry.bounds);
    }
    entry.visible = true;
    entry.view.setVisible(true);
    entry.view.webContents.focus();
    return true;
  }

  async function setBounds(input) {
    const target = requireTarget(input?.target);
    const entry = targets.get(target);
    if (!entry) return false;
    attachEntry(entry, getHostWindow(target));
    entry.bounds = normalizeBounds(input?.bounds);
    entry.view.setBounds(entry.bounds);
    return true;
  }

  async function setVisible(input) {
    const target = requireTarget(input?.target);
    const entry = targets.get(target);
    if (!entry) return false;
    attachEntry(entry, getHostWindow(target));
    entry.visible = Boolean(input?.visible);
    entry.view.setVisible(entry.visible);
    return true;
  }

  async function close(input) {
    const target = requireTarget(input?.target);
    const entry = targets.get(target);
    if (entry) {
      destroyEntry(entry);
      targets.delete(target);
      return true;
    }
    if (getProvider(config.providerId).mode === 'chrome-app') return true;
    return false;
  }

  async function action(input) {
    const target = requireTarget(input?.target);
    await ensureLoaded();
    const actionName = input?.action;
    const provider = getProvider(config.providerId);
    if (provider.mode === 'chrome-app') {
      if (actionName === 'focus' || actionName === 'realign') {
        await openChromeApp({ url: provider.url, shell });
        return true;
      }
      if (actionName === 'open-external') {
        await shell.openExternal(provider.url);
        return true;
      }
      if (actionName === 'reload' || actionName === 'back') return false;
      throw new Error('无效的 AI 侧栏操作');
    }
    const entry = targets.get(target);
    if (!entry) return false;
    if (actionName === 'reload') {
      entry.view.webContents.reload();
      return true;
    }
    if (actionName === 'back') {
      if (entry.view.webContents.canGoBack()) entry.view.webContents.goBack();
      return true;
    }
    if (actionName === 'focus') {
      entry.view.webContents.focus();
      return true;
    }
    if (actionName === 'open-external') {
      const currentUrl = entry.view.webContents.getURL();
      if (!isHttpsUrl(currentUrl)) return false;
      await shell.openExternal(currentUrl);
      return true;
    }
    if (actionName === 'realign') return false;
    throw new Error('无效的 AI 侧栏操作');
  }

  function destroyTarget(target) {
    const cleanTarget = requireTarget(target);
    const entry = targets.get(cleanTarget);
    if (!entry) return false;
    destroyEntry(entry);
    targets.delete(cleanTarget);
    return true;
  }

  function destroyAll() {
    for (const target of new Set(targets.keys())) destroyTarget(target);
    return Promise.resolve();
  }

  return {
    getConfig,
    configure,
    getBridgeConfig,
    regenerateBridgeToken,
    open,
    setBounds,
    setVisible,
    close,
    action,
    destroyTarget,
    destroyAll,
  };
}

async function createElectronAiChatManager({ app, BrowserWindow, WebContentsView, screen, shell, getHostWindow, openChromeApp }) {
  const configFile = path.join(app.getPath('userData'), 'ai-chat-config.json');
  return createAiChatManager({
    BrowserWindow,
    WebContentsView,
    shell,
    screen,
    openChromeApp,
    chromeVersion: process.versions.chrome,
    getHostWindow,
    readConfig: async () => {
      try {
        return JSON.parse(await fs.readFile(configFile, 'utf8'));
      } catch (error) {
        if (error && error.code === 'ENOENT') return {};
        throw error;
      }
    },
    writeConfig: async (nextConfig) => {
      await fs.mkdir(path.dirname(configFile), { recursive: true });
      await replaceFile(configFile, JSON.stringify(nextConfig, null, 2));
    },
  });
}

module.exports = {
  AI_CHAT_PARTITION,
  AI_CHAT_PROVIDERS,
  DEFAULT_AI_CHAT_CONFIG,
  DEFAULT_BRIDGE_PORT,
  generateBridgeToken,
  sanitizeAiChatConfig,
  buildChromeUserAgent,
  isAllowedAuthPopupUrl,
  resolveSafeVaultAssetPath,
  normalizeScreenBounds,
  createAiChatManager,
  createElectronAiChatManager,
};
