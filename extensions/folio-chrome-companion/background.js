const DEFAULT_CONFIG = { port: 17369, token: '' };
const PORT_RANGE_START = 17369;
const PORT_RANGE_END = 17388;
const DEFAULT_ORB_STATE = { side: 'left', topRatio: 1, hidden: false };
const MENU_ID = 'folio-save-selection';
const captureSessions = new Map();
let lastFeedback = '';
let ensureContextMenuPromise = null;

async function saveCaptureSession(session) {
  if (!session?.id) return;
  captureSessions.set(session.id, session);
  try {
    if (chrome?.storage?.session) {
      await chrome.storage.session.set({ [`cap_${session.id}`]: session });
    }
  } catch { /* ignore */ }
}

async function loadCaptureSession(captureId) {
  const id = String(captureId || '');
  if (!id) return null;
  if (captureSessions.has(id)) return captureSessions.get(id);
  try {
    if (chrome?.storage?.session) {
      const stored = await chrome.storage.session.get(`cap_${id}`);
      const session = stored?.[`cap_${id}`] || null;
      if (session) captureSessions.set(id, session);
      return session;
    }
  } catch { /* ignore */ }
  return null;
}

async function removeCaptureSession(captureId) {
  const id = String(captureId || '');
  captureSessions.delete(id);
  try {
    if (chrome?.storage?.session) {
      await chrome.storage.session.remove(`cap_${id}`);
    }
  } catch { /* ignore */ }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function probeHealthPort(port, timeoutMs = 1500) {
  try {
    const res = await fetchWithTimeout(`http://127.0.0.1:${port}/v1/health`, { method: 'GET' }, timeoutMs);
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (data && (data.app === 'shixu-folio' || data.ok === true)) {
      return { port, health: data };
    }
  } catch { /* ignore unreachable port */ }
  return null;
}

async function discoverPort(preferredPort) {
  const pref = normalizePort(preferredPort, DEFAULT_CONFIG.port);
  const direct = await probeHealthPort(pref, 1200);
  if (direct) return direct;
  const ports = [];
  for (let p = PORT_RANGE_START; p <= PORT_RANGE_END; p++) {
    if (p !== pref) ports.push(p);
  }
  const results = await Promise.all(ports.map((p) => probeHealthPort(p, 1500)));
  const found = results.find(Boolean) || null;
  if (found) {
    await chrome.storage.local.set({ port: found.port });
  }
  return found;
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function normalizePort(value, fallback = DEFAULT_CONFIG.port) {
  const port = Number(value);
  return Number.isFinite(port) && port >= 1 && port <= 65535 ? Math.round(port) : fallback;
}

function parseBridgeConfigInput(value) {
  const text = typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim() : '';
  const tokenMatch = text.match(/folio_ext_[A-Za-z0-9_-]+/);
  const rest = tokenMatch ? text.replace(tokenMatch[0], ' ') : text;
  const hostPortMatch = rest.match(/(?:127\.0\.0\.1|localhost)\s*:\s*(\d{1,5})/i);
  const loosePortMatch = hostPortMatch ? null : rest.match(/(?:^|\s)(\d{1,5})(?=\s|$)/);
  return {
    port: normalizePort(hostPortMatch?.[1] || loosePortMatch?.[1], DEFAULT_CONFIG.port),
    token: tokenMatch ? tokenMatch[0] : '',
  };
}

async function getConfig() {
  const stored = await chrome.storage.local.get(DEFAULT_CONFIG);
  return {
    port: normalizePort(stored.port),
    token: typeof stored.token === 'string' ? stored.token.trim() : '',
  };
}

function sanitizeOrbState(value) {
  const side = value?.side === 'right' ? 'right' : 'left'
  const topRatio = Number(value?.topRatio)
  return {
    side,
    topRatio: Number.isFinite(topRatio) ? Math.max(0, Math.min(1, topRatio)) : DEFAULT_ORB_STATE.topRatio,
    hidden: Boolean(value?.hidden),
  }
}

async function broadcastOrbState(state) {
  const tabs = await chrome.tabs.query({})
  await Promise.all(
    tabs
      .filter((tab) => Number.isInteger(tab.id))
      .map((tab) =>
        chrome.tabs.sendMessage(tab.id, { type: 'folio:orb-state-updated', state }).catch(() => undefined),
      ),
  )
}

async function getOrbState() {
  const stored = await chrome.storage.local.get({ orbState: DEFAULT_ORB_STATE })
  return sanitizeOrbState(stored.orbState)
}

async function setOrbState(next) {
  const merged = sanitizeOrbState({ ...(await getOrbState()), ...(next || {}) })
  await chrome.storage.local.set({ orbState: merged })
  await broadcastOrbState(merged)
  return merged
}

async function setConfig(next) {
  const current = await getConfig();
  const parsedInput = `${typeof next?.port === 'string' ? next.port : ''}\n${typeof next?.token === 'string' ? next.token : ''}`;
  const parsed = parseBridgeConfigInput(parsedInput);
  const hasParsedPort = /(?:127\.0\.0\.1|localhost)\s*:\s*\d{1,5}|(?:^|\s)\d{1,5}(?=\s|$)/i.test(
    parsedInput.replace(/folio_ext_[A-Za-z0-9_-]+/, ' '),
  );
  const merged = {
    port: Number.isFinite(Number(next?.port)) ? normalizePort(next.port, current.port) : hasParsedPort ? parsed.port : current.port,
    token: typeof next?.token === 'string' && next.token.trim() ? (parsed.token || next.token.trim()) : parsed.token || current.token,
  };
  await chrome.storage.local.set(merged);
  return merged;
}

async function bridgeFetch(path, options = {}) {
  const config = await getConfig();
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  if (path !== '/v1/health' && config.token) headers['X-Folio-Token'] = config.token;

  const attempt = async (port) => {
    const response = await fetchWithTimeout(
      `http://127.0.0.1:${port}${path}`,
      {
        method: options.method || 'GET',
        headers,
        body: options.body ? JSON.stringify(options.body) : undefined,
      },
      6000,
    );
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { ok: false, error: text || 'Invalid JSON' };
    }
    if (!response.ok) throw new Error(data?.error || `HTTP ${response.status}`);
    return data;
  };

  try {
    return await attempt(config.port);
  } catch (err) {
    const msg = String(err?.message || '');
    const isNetwork = err?.name === 'AbortError' || err instanceof TypeError || /Failed to fetch|NetworkError|abort/i.test(msg);
    if (!isNetwork) throw err;
    const discovered = await discoverPort(config.port);
    if (!discovered) throw new Error('未检测到运行中的拾序/Tessera 桌面端（端口 17369–17388）');
    return await attempt(discovered.port);
  }
}

function consumeRuntimeLastError() {
  const lastError = chrome?.runtime?.lastError;
  if (!lastError) return '';
  const message = typeof lastError.message === 'string' ? lastError.message : String(lastError);
  void chrome.runtime.lastError;
  return message;
}

function updateContextMenu(id, properties) {
  return new Promise((resolve) => {
    chrome.contextMenus.update(id, properties, () => {
      resolve(!consumeRuntimeLastError());
    });
  });
}

function removeAllContextMenus() {
  return new Promise((resolve) => {
    chrome.contextMenus.removeAll(() => {
      consumeRuntimeLastError();
      resolve();
    });
  });
}

function createContextMenu(properties) {
  return new Promise((resolve, reject) => {
    chrome.contextMenus.create(properties, () => {
      const error = consumeRuntimeLastError();
      if (error) {
        reject(new Error(error));
        return;
      }
      resolve();
    });
  });
}

async function ensureContextMenuOnce() {
  const properties = {
    title: '存入拾序笔记',
    contexts: ['selection'],
  };
  if (await updateContextMenu(MENU_ID, properties)) return;
  await removeAllContextMenus();
  await createContextMenu({ id: MENU_ID, ...properties });
}

function ensureContextMenu() {
  if (ensureContextMenuPromise) return ensureContextMenuPromise;
  ensureContextMenuPromise = ensureContextMenuOnce().finally(() => {
    ensureContextMenuPromise = null;
  });
  return ensureContextMenuPromise;
}

async function activeTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0] || null;
}

function providerOfUrl(value) {
  try {
    return new URL(value).hostname || '';
  } catch {
    return '';
  }
}

function parsePageFromUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return null;
  try {
    const target = new URL(url);
    const values = [target.searchParams.get('page')];
    if (target.hash) {
      const hash = target.hash.replace(/^#/, '');
      const direct = /^page=(\d+)$/i.exec(hash);
      if (direct) values.unshift(direct[1]);
      else {
        const params = new URLSearchParams(hash.replace(/^.*?[?&]/, ''));
        values.push(params.get('page'));
      }
    }
    for (const value of values) {
      const page = Number(value);
      if (Number.isFinite(page) && page > 0) return Math.round(page);
    }
  } catch {
    return null;
  }
  return null;
}

function captureModeLabel(mode) {
  return mode === 'chart' ? '图表 · 原彩高清' : '公式 · 自动适应+OCR';
}

function deliveryMessage({ kind, cropMode, delivery, ocrAvailable }) {
  if (kind === 'image' && cropMode !== 'chart' && ocrAvailable === false) {
    return delivery === 'stream'
      ? '公式截图已磁吸到草稿柱（未安装本地 OCR 模型，已保留高清截图）'
      : '公式截图已复制到剪贴板（未安装本地 OCR 模型，已保留高清截图）';
  }
  if (delivery === 'stream') {
    return kind === 'image' && cropMode !== 'chart' ? '公式已磁吸到草稿柱 · 后台识别中' : '已磁吸到拾序草稿柱';
  }
  if (kind === 'image') {
    return cropMode === 'chart'
      ? '图表已复制到剪贴板（Ctrl+V 粘贴进笔记）'
      : '公式已复制到剪贴板 · 后台识别中（Ctrl+V 粘贴进笔记）';
  }
  return '已复制到剪贴板（Ctrl+V 粘贴进笔记）';
}

async function openSidePanel(tabId) {
  const targetTabId = Number(tabId) || (await activeTab())?.id;
  if (!targetTabId) return false;
  await chrome.sidePanel.open({ tabId: targetTabId });
  return true;
}

async function setOrbCaptureHidden(tabId, hidden) {
  if (!Number.isInteger(tabId)) return
  await chrome.tabs.sendMessage(tabId, { type: 'folio:set-orb-capture-hidden', hidden: Boolean(hidden) }).catch(() => undefined)
}

async function startCapture(mode, tabId) {
  const tab = tabId ? await chrome.tabs.get(tabId) : await activeTab();
  if (!tab?.id || !tab.windowId) throw new Error('当前页面不可截取');
  await setOrbCaptureHidden(tab.id, true)
  await wait(40)
  let dataUrl = ''
  try {
    dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' })
  } finally {
    await setOrbCaptureHidden(tab.id, false)
  }
  const captureId = crypto.randomUUID();
  const session = {
    id: captureId,
    dataUrl,
    mode: mode === 'chart' ? 'chart' : 'formula',
    tabId: tab.id,
    tabIndex: tab.index,
    sourceUrl: tab.url || '',
    title: tab.title || '',
    page: parsePageFromUrl(tab.url || ''),
  };
  await saveCaptureSession(session);
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['capture-utils.js', 'capture-overlay.js'],
    });
    await chrome.tabs.sendMessage(tab.id, { type: 'folio:start-overlay-capture', captureId });
    lastFeedback = `已在当前页开启${captureModeLabel(session.mode)}框选`;
    return { captureId, fallback: false, message: lastFeedback };
  } catch {
    const captureTab = await chrome.tabs.create({
      url: chrome.runtime.getURL(`capture.html?id=${encodeURIComponent(captureId)}`),
      index: (tab.index || 0) + 1,
      active: true,
    });
    await saveCaptureSession({ ...session, captureTabId: captureTab.id || null });
    lastFeedback = `当前页不支持页内注入，已打开${captureModeLabel(session.mode)}框选页`;
    return { captureId, fallback: true, message: lastFeedback };
  }
}

async function submitCapture(payload) {
  const session = await loadCaptureSession(payload?.captureId);
  if (!session) throw new Error('截图会话已失效，请重新框选');
  const state = await bridgeFetch('/v1/state').catch(() => ({ streamEnabled: false }));
  const result = await bridgeFetch('/v1/clips', {
    method: 'POST',
    body: {
      kind: 'image',
      cropMode: session.mode,
      imageDataUrl: payload.imageDataUrl,
      roughBox: payload.roughBox ?? null,
      page: session.page,
      title: session.title,
      sourceUrl: session.sourceUrl,
      provider: providerOfUrl(session.sourceUrl),
      mode: state?.streamEnabled ? 'stream' : 'card',
    },
  });
  lastFeedback = deliveryMessage({
    kind: 'image',
    cropMode: session.mode,
    delivery: result?.delivery,
    ocrAvailable: result?.ocrAvailable,
  });
  if (session.tabId) await chrome.tabs.update(session.tabId, { active: true });
  const tabToClose = session.captureTabId;
  if (tabToClose) await chrome.tabs.remove(tabToClose).catch(() => undefined);
  await removeCaptureSession(session.id);
  return { ok: true, message: lastFeedback, delivery: result?.delivery || 'clipboard', ocrAvailable: result?.ocrAvailable };
}

async function cancelCapture(captureId) {
  const session = await loadCaptureSession(captureId);
  if (!session) return { ok: true };
  if (session.tabId) await chrome.tabs.update(session.tabId, { active: true }).catch(() => undefined);
  const tabToClose = session.captureTabId;
  if (tabToClose) await chrome.tabs.remove(tabToClose).catch(() => undefined);
  await removeCaptureSession(captureId);
  return { ok: true };
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onInstalled && chrome.contextMenus?.onClicked) {
  chrome.runtime.onInstalled.addListener(ensureContextMenu);
  chrome.runtime.onStartup.addListener(ensureContextMenu);

  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== MENU_ID || !info.selectionText) return;
    void (async () => {
      let markdown = info.selectionText;
      if (Number.isInteger(tab?.id)) {
        const resp = await chrome.tabs.sendMessage(tab.id, { type: 'folio:get-selection-markdown' }).catch(() => null);
        if (resp?.markdown && resp.markdown.trim()) markdown = resp.markdown;
      }
      const result = await bridgeFetch('/v1/clips', {
        method: 'POST',
        body: {
          kind: 'text',
          text: info.selectionText,
          markdown,
          sourceUrl: tab?.url || '',
          title: tab?.title || '',
          provider: providerOfUrl(tab?.url || ''),
          mode: 'card',
        },
      });
      lastFeedback = deliveryMessage({ kind: 'text', delivery: result?.delivery });
    })().catch(() => undefined);
  });

  chrome.commands?.onCommand.addListener((command) => {
    if (command === 'capture-formula') void startCapture('formula').catch(() => undefined);
    if (command === 'capture-chart') void startCapture('chart').catch(() => undefined);
  });

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    void (async () => {
      try {
        if (message?.type === 'folio:get-config') {
          sendResponse({ ok: true, data: await getConfig() });
          return;
        }
        if (message?.type === 'folio:set-config') {
          sendResponse({ ok: true, data: await setConfig(message.payload || {}) });
          return;
        }
        if (message?.type === 'folio:bridge-request') {
          sendResponse({ ok: true, data: await bridgeFetch(message.path, message.options || {}) });
          return;
        }
        if (message?.type === 'folio:get-orb-state') {
          sendResponse({ ok: true, data: await getOrbState() })
          return
        }
        if (message?.type === 'folio:set-orb-state') {
          sendResponse({ ok: true, data: await setOrbState(message.payload || {}) })
          return
        }
        if (message?.type === 'folio:open-sidepanel') {
          sendResponse({ ok: true, data: await openSidePanel(message.tabId) });
          return;
        }
        if (message?.type === 'folio:start-capture') {
          sendResponse({ ok: true, data: await startCapture(message.mode, message.tabId || sender?.tab?.id) });
          return;
        }
        if (message?.type === 'folio:get-capture-session') {
          sendResponse({ ok: true, data: await loadCaptureSession(String(message.captureId || '')) });
          return;
        }
        if (message?.type === 'folio:discover-port') {
          const cfg = await getConfig();
          const found = await discoverPort(cfg.port);
          sendResponse({ ok: true, data: found });
          return;
        }
        if (message?.type === 'folio:submit-capture') {
          sendResponse({ ok: true, data: await submitCapture(message.payload || {}) });
          return;
        }
        if (message?.type === 'folio:cancel-capture') {
          sendResponse({ ok: true, data: await cancelCapture(String(message.captureId || '')) });
          return;
        }
        if (message?.type === 'folio:get-feedback') {
          sendResponse({ ok: true, data: { message: lastFeedback } });
          return;
        }
        sendResponse({ ok: false, error: 'Unsupported message' });
      } catch (error) {
        sendResponse({ ok: false, error: error?.message || 'Request failed' });
      }
    })();
    return true;
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    DEFAULT_CONFIG,
    deliveryMessage,
    ensureContextMenu,
    getOrbState,
    parseBridgeConfigInput,
    sanitizeOrbState,
    setConfig,
    setOrbState,
    startCapture,
  };
}
