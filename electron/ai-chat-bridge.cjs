const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { createHash, timingSafeEqual, randomUUID, randomBytes } = require('node:crypto');
const { replaceFile } = require('./vault.cjs');

const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_ACK_BODY_BYTES = 256 * 1024;
const MAX_QUEUE_ITEMS = 10;
const DEFAULT_BRIDGE_PORT = 17369;
const LOOPBACK_HOST = '127.0.0.1';
const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function clampBridgePort(value) {
  const port = Number(value);
  if (!Number.isFinite(port)) return DEFAULT_BRIDGE_PORT;
  return Math.max(1024, Math.min(65535, Math.round(port)));
}

function sanitizeBridgeToken(value) {
  return typeof value === 'string' ? value.trim() : '';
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

function generateBridgeToken() {
  return `folio_ext_${randomBytes(12).toString('hex')}`;
}

function normalizePersistedBridgeConfig(raw) {
  const port = clampBridgePort(raw?.bridgePort ?? raw?.port);
  const token = sanitizeBridgeToken(raw?.bridgeToken ?? raw?.token) || generateBridgeToken();
  return { port, token };
}

function createBridgeConfigStore({ userDataDir }) {
  const configFile = path.join(String(userDataDir || ''), 'ai-chat-config.json');

  async function readConfigFile() {
    try {
      return JSON.parse(await fs.readFile(configFile, 'utf8'));
    } catch (error) {
      if (error && error.code === 'ENOENT') return {};
      throw error;
    }
  }

  async function writeConfigFile(config) {
    await fs.mkdir(path.dirname(configFile), { recursive: true });
    await replaceFile(configFile, JSON.stringify({ bridgePort: config.port, bridgeToken: config.token }, null, 2));
  }

  async function getBridgeConfig() {
    const raw = await readConfigFile();
    const config = normalizePersistedBridgeConfig(raw);
    if (raw?.bridgePort !== config.port || raw?.bridgeToken !== config.token || Object.keys(raw || {}).length !== 2) {
      await writeConfigFile(config);
    }
    return config;
  }

  async function regenerateBridgeToken() {
    const current = await getBridgeConfig();
    const next = { port: current.port, token: generateBridgeToken() };
    await writeConfigFile(next);
    return next;
  }

  return {
    configFile,
    getBridgeConfig,
    regenerateBridgeToken,
  };
}

function sha256(value) {
  return createHash('sha256').update(String(value || ''), 'utf8').digest();
}

function isLoopbackAddress(value) {
  return LOOPBACK_ADDRESSES.has(String(value || '').trim());
}

function writeJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Folio-Token');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.end(JSON.stringify(payload));
}

function sanitizeClipText(value) {
  return typeof value === 'string' ? value.replace(/\u0000/g, '').replace(/\r\n/g, '\n').trim() : '';
}

function normalizeContext(input) {
  return {
    docTitle: typeof input?.docTitle === 'string' ? input.docTitle.trim() : '',
    page: Number.isFinite(Number(input?.page)) && Number(input.page) > 0 ? Math.round(Number(input.page)) : null,
    pdfPath: typeof input?.pdfPath === 'string' ? input.pdfPath.trim() : '',
  };
}

function normalizeImageBytes(input) {
  if (!input) return null;
  if (input instanceof ArrayBuffer) {
    return input.byteLength ? Buffer.from(input) : null;
  }
  if (ArrayBuffer.isView(input)) {
    return input.byteLength ? Buffer.from(input.buffer, input.byteOffset, input.byteLength) : null;
  }
  if (Array.isArray(input)) {
    if (!input.length) return null;
    const bytes = [];
    for (const value of input) {
      const next = Number(value);
      if (!Number.isFinite(next) || next < 0 || next > 255) return null;
      bytes.push(next);
    }
    return Buffer.from(bytes);
  }
  return null;
}

function normalizeImageDataUrl(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i.exec(trimmed);
  if (!match) return '';
  const mime = match[1].toLowerCase();
  const base64 = match[2].replace(/\s+/g, '');
  if (!base64) return '';
  try {
    const buffer = Buffer.from(base64, 'base64');
    if (!buffer.length) return '';
    return `data:${mime};base64,${buffer.toString('base64')}`;
  } catch {
    return '';
  }
}

function normalizeRoughBox(value) {
  if (value == null) return null;
  if (!Array.isArray(value) || value.length !== 4) return null;
  const box = value.map((item) => Number(item));
  if (box.some((item) => !Number.isFinite(item))) return null;
  return box;
}

function normalizeWorkspaceState(input) {
  const documentsInput = Array.isArray(input?.documents) ? input.documents : [];
  const documents = documentsInput
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({
      id: sanitizeClipText(item.id),
      title: sanitizeClipText(item.title),
    }))
    .filter((item) => item.id);
  const activeDocumentId = sanitizeClipText(input?.activeDocumentId);
  return {
    documents,
    activeDocumentId: documents.some((item) => item.id === activeDocumentId) ? activeDocumentId : '',
    streamEnabled: Boolean(input?.streamEnabled),
  };
}

function normalizeWorkspaceStateCommand(input) {
  const command = {};
  if (typeof input?.activeDocumentId === 'string') command.activeDocumentId = sanitizeClipText(input.activeDocumentId);
  if (typeof input?.streamEnabled === 'boolean') command.streamEnabled = input.streamEnabled;
  return command;
}

function buildClipItem(input) {
  const kind = input?.kind === 'image' ? 'image' : 'text';
  const cropMode = input?.cropMode === 'chart' ? 'chart' : 'formula';
  const imageDataUrl = normalizeImageDataUrl(input?.imageDataUrl);
  const roughBox = normalizeRoughBox(input?.roughBox);
  const page = Number.isFinite(Number(input?.page)) && Number(input.page) > 0 ? Math.round(Number(input.page)) : null;
  const markdown = sanitizeClipText(input?.markdown);
  const text = sanitizeClipText(input?.text);
  if (kind === 'image') {
    if (!imageDataUrl) return { error: 'Image clip requires imageDataUrl' };
    if (input?.roughBox !== undefined && input?.roughBox !== null && !roughBox) {
      return { error: 'Image clip roughBox must be a numeric 4-tuple' };
    }
  } else if (!markdown && !text) {
    return { error: 'Empty clip' };
  }
  return {
    id: `clip_${randomUUID()}`,
    kind,
    cropMode: kind === 'image' ? cropMode : undefined,
    imageDataUrl: kind === 'image' ? imageDataUrl : '',
    roughBox: kind === 'image' ? roughBox : null,
    page,
    markdown,
    text,
    title: sanitizeClipText(input?.title),
    sourceUrl: sanitizeClipText(input?.sourceUrl),
    provider: sanitizeClipText(input?.provider),
    mode: input?.mode === 'stream' ? 'stream' : 'card',
    createdAt: new Date().toISOString(),
  };
}

function buildQueueItem(input) {
  const prompt = sanitizeClipText(input?.prompt);
  const text = sanitizeClipText(input?.text);
  const docTitle = sanitizeClipText(input?.docTitle);
  const page = Number.isFinite(Number(input?.page)) && Number(input.page) > 0 ? Math.round(Number(input.page)) : null;
  const imageBuffer = normalizeImageBytes(input?.imageBytes);
  const imageDataUrl = normalizeImageDataUrl(input?.imageDataUrl)
    || (imageBuffer ? `data:image/png;base64,${imageBuffer.toString('base64')}` : '');
  if (!imageDataUrl && !prompt && !text) return null;
  return {
    id: `ask_${randomUUID()}`,
    kind: imageDataUrl ? 'image' : 'text',
    prompt,
    text,
    imageDataUrl,
    docTitle,
    page,
    createdAt: new Date().toISOString(),
  };
}

function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        req.removeAllListeners('data');
        req.removeAllListeners('end');
        req.resume();
        reject(Object.assign(new Error('Payload too large'), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(Object.assign(new Error('Malformed JSON'), { statusCode: 400 }));
      }
    });
    req.on('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}

function createAiChatBridge({
  preferredPort = 17369,
  token = '',
  version = '0.0.0',
  channel = 'release',
  extensionDir = '',
  onClip = async () => undefined,
  onStateCommand = async () => undefined,
  onConceptRequest = async () => ({ statusCode: 503, body: { ok: false, error: 'Concept API unavailable' } }),
} = {}) {
  const state = {
    server: null,
    port: null,
    token: String(token || ''),
    queue: [],
    context: normalizeContext(null),
    workspaceState: normalizeWorkspaceState(null),
  };

  function authorized(req) {
    const authHeader = String(req.headers.authorization || '').trim();
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const headerToken = String(req.headers['x-folio-token'] || '').trim();
    const received = bearer || headerToken;
    if (!received || !state.token) return false;
    return timingSafeEqual(sha256(received), sha256(state.token));
  }

  async function handleRequest(req, res) {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      writeJson(res, 403, { ok: false, error: 'Forbidden' });
      return;
    }
    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Folio-Token');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
      res.end();
      return;
    }

    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/v1/health') {
      writeJson(res, 200, {
        ok: true,
        app: 'shixu-folio',
        version,
        channel,
        port: state.port,
        pendingCount: state.queue.length,
      });
      return;
    }

    if (!authorized(req)) {
      writeJson(res, 401, { ok: false, error: 'Unauthorized' });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/v1/context') {
      writeJson(res, 200, {
        docTitle: state.context.docTitle,
        page: state.context.page,
        pdfPath: state.context.pdfPath,
        hasActivePdf: Boolean(state.context.pdfPath),
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/v1/state') {
      writeJson(res, 200, state.workspaceState);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/v1/queue/next') {
      const after = sanitizeClipText(url.searchParams.get('after') || '');
      const item = state.queue[state.queue.length - 1] || null;
      writeJson(res, 200, { item: item && item.id !== after ? item : null });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/v1/queue/ack') {
      try {
        const body = await readJsonBody(req, MAX_ACK_BODY_BYTES);
        const id = sanitizeClipText(body?.id);
        state.queue = state.queue.filter((item) => item.id !== id);
        writeJson(res, 200, { ok: true });
      } catch (error) {
        writeJson(res, error.statusCode || 500, { ok: false, error: error.message || 'Request failed' });
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/v1/clips') {
      try {
        const body = await readJsonBody(req);
        const clip = buildClipItem(body);
        if (clip.error) {
          writeJson(res, 400, { ok: false, error: clip.error });
          return;
        }
        await onClip(clip);
        writeJson(res, 200, {
          ok: true,
          id: clip.id,
          delivery: state.workspaceState.streamEnabled ? 'stream' : 'clipboard',
        });
      } catch (error) {
        writeJson(res, error.statusCode || 500, { ok: false, error: error.message || 'Request failed' });
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/v1/state') {
      try {
        const body = await readJsonBody(req, MAX_ACK_BODY_BYTES);
        const command = normalizeWorkspaceStateCommand(body);
        if (!Object.keys(command).length) {
          writeJson(res, 400, { ok: false, error: 'Empty state command' });
          return;
        }
        if (command.activeDocumentId !== undefined) {
          state.workspaceState.activeDocumentId = command.activeDocumentId;
        }
        if (command.streamEnabled !== undefined) {
          state.workspaceState.streamEnabled = command.streamEnabled;
        }
        await onStateCommand(command);
        writeJson(res, 200, { ok: true, state: state.workspaceState });
      } catch (error) {
        writeJson(res, error.statusCode || 500, { ok: false, error: error.message || 'Request failed' });
      }
      return;
    }

    if (req.method === 'GET' && url.pathname === '/v1/concepts') {
      try {
        const result = await onConceptRequest({ action: 'list', query: url.searchParams.get('q') || '' });
        writeJson(res, result?.statusCode || 200, result?.body || { ok: false, error: 'Empty response' });
      } catch (error) {
        writeJson(res, error.statusCode || 500, { ok: false, error: error.message || 'Request failed' });
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/v1/concepts') {
      try {
        const body = await readJsonBody(req, MAX_ACK_BODY_BYTES);
        const result = await onConceptRequest({
          action: 'create',
          title: body?.title,
          description: body?.description,
          initialSheetTitle: body?.initialSheetTitle,
          body: body?.body,
        });
        writeJson(res, result?.statusCode || 200, result?.body || { ok: false, error: 'Empty response' });
      } catch (error) {
        writeJson(res, error.statusCode || 500, { ok: false, error: error.message || 'Request failed' });
      }
      return;
    }

    const conceptSheetMatch = /^\/v1\/concepts\/([^/]+)\/sheets$/.exec(url.pathname);
    if (req.method === 'POST' && conceptSheetMatch) {
      try {
        const id = decodeURIComponent(conceptSheetMatch[1]);
        const body = await readJsonBody(req, MAX_ACK_BODY_BYTES);
        const result = await onConceptRequest({
          action: 'upsertSheet',
          id,
          title: body?.title,
          body: body?.body,
          mode: body?.mode,
        });
        writeJson(res, result?.statusCode || 200, result?.body || { ok: false, error: 'Empty response' });
      } catch (error) {
        writeJson(res, error instanceof URIError ? 400 : error.statusCode || 500, {
          ok: false,
          error: error.message || 'Request failed',
        });
      }
      return;
    }

    const conceptGetMatch = /^\/v1\/concepts\/([^/]+)$/.exec(url.pathname);
    if (req.method === 'GET' && conceptGetMatch) {
      try {
        const id = decodeURIComponent(conceptGetMatch[1]);
        const result = await onConceptRequest({ action: 'get', id });
        writeJson(res, result?.statusCode || 200, result?.body || { ok: false, error: 'Empty response' });
      } catch (error) {
        writeJson(res, error instanceof URIError ? 400 : error.statusCode || 500, {
          ok: false,
          error: error.message || 'Request failed',
        });
      }
      return;
    }

    if (req.method === 'GET' && url.pathname === '/v1/search') {
      try {
        const limitRaw = url.searchParams.get('limit');
        const result = await onConceptRequest({
          action: 'search',
          query: url.searchParams.get('q') || '',
          limit: limitRaw === null ? 20 : Number(limitRaw),
        });
        writeJson(res, result?.statusCode || 200, result?.body || { ok: false, error: 'Empty response' });
      } catch (error) {
        writeJson(res, error.statusCode || 500, { ok: false, error: error.message || 'Request failed' });
      }
      return;
    }

    writeJson(res, 404, { ok: false, error: 'Not found' });
  }

  function tryListen(port) {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        void handleRequest(req, res).catch((error) => {
          writeJson(res, 500, { ok: false, error: error?.message || 'Internal error' });
        });
      });
      server.once('error', reject);
      server.listen(port, LOOPBACK_HOST, () => {
        server.off('error', reject);
        resolve(server);
      });
    });
  }

  async function start() {
    if (state.server) return getStatus();
    const candidates = [];
    const base = Number.isFinite(Number(preferredPort)) ? Math.max(0, Math.round(Number(preferredPort))) : DEFAULT_BRIDGE_PORT;
    for (let port = base; port <= base + 10; port += 1) candidates.push(port);
    candidates.push(0);
    for (const port of candidates) {
      try {
        const server = await tryListen(port);
        state.server = server;
        const address = server.address();
        state.port = address && typeof address === 'object' ? address.port : port;
        return getStatus();
      } catch (error) {
        if (error?.code !== 'EADDRINUSE') throw error;
      }
    }
    throw new Error('无法启动 AI 本地网关');
  }

  async function stop() {
    if (!state.server) return;
    const server = state.server;
    state.server = null;
    state.port = null;
    await new Promise((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }

  function getStatus() {
    return {
      running: Boolean(state.server),
      host: LOOPBACK_HOST,
      port: state.port,
      token: state.token,
      extensionDir,
      pendingCount: state.queue.length,
    };
  }

  function setToken(nextToken) {
    state.token = String(nextToken || '').trim();
  }

  function setContext(input) {
    state.context = normalizeContext(input);
  }

  function getState() {
    return { ...state.workspaceState, documents: state.workspaceState.documents.map((item) => ({ ...item })) };
  }

  function setWorkspaceState(input) {
    state.workspaceState = normalizeWorkspaceState(input);
    return getState();
  }

  function enqueueAsk(input) {
    const item = buildQueueItem(input);
    if (!item) return null;
    state.queue.push(item);
    if (state.queue.length > MAX_QUEUE_ITEMS) state.queue.splice(0, state.queue.length - MAX_QUEUE_ITEMS);
    return item;
  }

  return {
    start,
    stop,
    getStatus,
    getState,
    setToken,
    setContext,
    setWorkspaceState,
    enqueueAsk,
  };
}

module.exports = {
  MAX_BODY_BYTES,
  MAX_ACK_BODY_BYTES,
  MAX_QUEUE_ITEMS,
  DEFAULT_BRIDGE_PORT,
  buildQueueItem,
  buildClipItem,
  generateBridgeToken,
  normalizeImageBytes,
  normalizeImageDataUrl,
  normalizeRoughBox,
  normalizeWorkspaceState,
  normalizePersistedBridgeConfig,
  resolveSafeVaultAssetPath,
  createBridgeConfigStore,
  createAiChatBridge,
};
