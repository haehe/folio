const fs = require('node:fs/promises');
const fssync = require('node:fs');
const nodePath = require('node:path');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const net = require('node:net');
const os = require('node:os');

/**
 * 拾序 Folio × KaguyaDesktop 本地联动网关（桌面主进程侧）。
 *
 * 仅监听 `127.0.0.1` 随机空闲端口，采用 UTF-8 NDJSON（`\n` 分帧）。
 * 发现文件 `%LOCALAPPDATA%\Folio\companion\bridge.json`（原子写入，严禁含 token），
 * 凭据与开关配置持久化于 `userData/companion-config.json`（绝不写入任何 Vault）。
 * 所有新增 IPC 通道仍需经 `ipc-guard.cjs` 的 `bindAllowed(..., ['app'], ...)` 来源校验。
 */

const PROTOCOL_VERSION = '1.0';
const MAX_FRAME_BYTES = 256 * 1024; // 单帧上限 256 KiB
const MAX_OFFLINE_BYTES = 4 * 1024 * 1024; // 离线快照上限 4 MiB
const OFFLINE_DEBOUNCE_MS = 2000;
const KNOWN_CAPABILITIES = [
  'pomodoro.v1',
  'schedule.v1',
  'flashcard.v1',
  'flashcard.quiz.v1',
  'context.v1',
  'kaguya.feed.v1',
  'app.wakeup.v1',
];
// 需要渲染进程业务处理的 Kaguya → Folio 请求及其所需能力。
const REQUEST_CAPABILITY = {
  'schedule.complete': 'schedule.v1',
  'schedule.snooze': 'schedule.v1',
  'schedule.open': 'app.wakeup.v1',
  'flashcard.quiz.request': 'flashcard.quiz.v1',
  'flashcard.quiz.rate': 'flashcard.v1',
  'flashcard.openReview': 'app.wakeup.v1',
  'kaguya.feed.refresh': 'kaguya.feed.v1',
};

/** 计算规范化的笔记库路径（Windows 折叠大小写与分隔符，保证跨重启稳定）。 */
function normalizeVaultPath(folderPath) {
  const input = String(folderPath);
  // A Windows drive or UNC path may also be read on a non-Windows host.
  const windows = process.platform === 'win32' || /^(?:[a-z]:[\\/]|\\\\)/i.test(input);
  const resolved = (windows ? nodePath.win32 : nodePath).resolve(input).replace(/\\/g, '/').replace(/\/+$/, '');
  return windows ? resolved.toLowerCase() : resolved;
}

/** 由笔记库路径得到稳定 `vaultId`：`vlt_` + 规范化路径 SHA-256 前 12 位 hex。 */
function vaultIdForPath(folderPath) {
  const digest = createHash('sha256').update(normalizeVaultPath(folderPath)).digest('hex');
  return `vlt_${digest.slice(0, 12)}`;
}

/** 稳定 `serverId`：`folio-desktop-` + 8 位 hex，持久化于 companion-config.json。 */
function createServerId() {
  return `folio-desktop-${randomBytes(4).toString('hex')}`;
}

/** 单条信封编码为 UTF-8 NDJSON 帧。 */
function encodeFrame(message) {
  return Buffer.from(JSON.stringify(message) + '\n', 'utf8');
}

/**
 * 从缓冲区切出完整 NDJSON 帧。
 * 返回 `{ frames, remainder, overflow }`；一旦累计未分帧字节超过上限则置 `overflow` 以便断开。
 */
function splitFrames(buffer, maxBytes = MAX_FRAME_BYTES) {
  const frames = [];
  let rest = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer ?? []);
  if (rest.length > maxBytes) {
    return { frames, remainder: Buffer.alloc(0), overflow: true };
  }
  let newline = rest.indexOf(0x0a);
  while (newline >= 0) {
    const line = rest.subarray(0, newline).toString('utf8').trim();
    rest = rest.subarray(newline + 1);
    if (line) frames.push(line);
    if (rest.length > maxBytes) {
      return { frames, remainder: Buffer.alloc(0), overflow: true };
    }
    newline = rest.indexOf(0x0a);
  }
  return { frames, remainder: rest, overflow: false };
}

/** 原子写入：先写同目录临时文件再 `rename`，避免读到半截 JSON。 */
async function atomicWrite(target, value) {
  const temporary = nodePath.join(nodePath.dirname(target), `.companion-${randomUUID()}.tmp`);
  try {
    const handle = await fs.open(temporary, 'wx');
    try {
      await handle.writeFile(value);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

/** 带本地时区偏移的 ISO8601 时间戳（如 `+08:00`）。 */
function localIso(date = new Date()) {
  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const pad = (n) => String(Math.abs(Math.floor(n))).padStart(2, '0');
  const stamp =
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.` +
    `${String(Math.abs(date.getMilliseconds())).padStart(3, '0')}`;
  return `${stamp}${sign}${pad(offsetMin / 60)}:${pad(offsetMin % 60)}`;
}

/** 计算离线快照协调目录 `%LOCALAPPDATA%\Folio\companion`。 */
function companionDir() {
  const base =
    process.env.LOCALAPPDATA ||
    nodePath.join(os.homedir(), 'AppData', 'Local');
  return nodePath.join(base, 'Folio', 'companion');
}

/**
 * 解析唤醒命令行参数（`second-instance` / 冷启动 `process.argv`）。
 * 返回 `{ action, vaultId, id, deck, doc }`；无 `--companion-action` 时返回 `null`。
 */
function parseWakeupArgs(argv) {
  if (!Array.isArray(argv)) return null;
  let action = null;
  const out = { action: null, vaultId: null, id: null, deck: null, doc: null };
  for (const raw of argv) {
    if (typeof raw !== 'string') continue;
    const dashboard = /^(?:--)?companion-action=(.*)$/.exec(raw);
    if (dashboard) action = dashboard[1];
    let m = /^--vault=(.*)$/.exec(raw);
    if (m) out.vaultId = m[1];
    m = /^--id=(.*)$/.exec(raw);
    if (m) out.id = m[1];
    m = /^--deck=(.*)$/.exec(raw);
    if (m) out.deck = m[1];
    m = /^--doc=(.*)$/.exec(raw);
    if (m) out.doc = m[1];
  }
  if (!action) return null;
  out.action = action;
  return out;
}

function makeErrorMessage(type, replyTo, code, message, retryable = false) {
  return {
    id: `res_${randomUUID()}`,
    type,
    kind: 'response',
    ts: localIso(),
    source: 'folio',
    replyTo,
    payload: { ok: false, error: { code, message, retryable } },
  };
}

function makeOkMessage(type, replyTo, data) {
  return {
    id: `res_${randomUUID()}`,
    type,
    kind: 'response',
    ts: localIso(),
    source: 'folio',
    replyTo,
    payload: { ok: true, data: data ?? {} },
  };
}

class CompanionBridge {
  /**
   * @param {object} opts
   * @param {string} opts.userDataDir  Electron `app.getPath('userData')`
   * @param {string} [opts.companionDir]  协调目录（默认 `%LOCALAPPDATA%\Folio\companion`，测试可覆盖）
   * @param {string} opts.appVersion
   * @param {string} opts.executablePath
   * @param {(channel: string, payload: unknown) => void} opts.emitToRenderer
   * @param {() => (string|null)} [opts.resolveVaultFolder]  由 vaultId 解析本地路径
   */
  constructor(opts) {
    this.userDataDir = opts.userDataDir;
    this.dir = opts.companionDir || companionDir();
    this.appVersion = opts.appVersion || '0.0.0';
    this.executablePath = opts.executablePath || '';
    this.emitToRenderer = opts.emitToRenderer || (() => {});
    this.configPath = nodePath.join(opts.userDataDir, 'companion-config.json');
    this.bridgePath = nodePath.join(this.dir, 'bridge.json');
    this.offlinePath = nodePath.join(this.dir, 'offline-snapshot.json');
    this.server = null;
    this.port = null;
    this.sockets = new Map(); // socketId -> { socket, clientId, authenticated, buffer }
    this.pending = new Map(); // socketId -> hello info awaiting user decision
    this.inflight = new Map(); // request msg id -> { resolve, timer }
    this.config = { serverId: createServerId(), enabled: false, shareStudySnippets: true, clients: {}, vaults: {} };
    this.activeVaultId = null;
    this.offlineCache = null;
    this.offlineTimer = null;
  }

  async load() {
    try {
      const raw = JSON.parse(await fs.readFile(this.configPath, 'utf8'));
      this.config = {
        serverId: typeof raw.serverId === 'string' && raw.serverId ? raw.serverId : createServerId(),
        enabled: Boolean(raw.enabled),
        shareStudySnippets: raw.shareStudySnippets !== false,
        clients: raw.clients && typeof raw.clients === 'object' ? raw.clients : {},
        vaults: raw.vaults && typeof raw.vaults === 'object' ? raw.vaults : {},
      };
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    return this.config;
  }

  async saveConfig() {
    await fs.mkdir(this.userDataDir, { recursive: true });
    await atomicWrite(this.configPath, JSON.stringify(this.config, null, 2));
  }

  get enabled() {
    return Boolean(this.config.enabled);
  }
  get shareStudySnippets() {
    return this.config.shareStudySnippets !== false;
  }
  get online() {
    return Boolean(this.server);
  }

  /** 当前会话协商能力；关闭 `shareStudySnippets` 时移除 `flashcard.quiz.v1`。 */
  capabilities() {
    return KNOWN_CAPABILITIES.filter((cap) => cap !== 'flashcard.quiz.v1' || this.shareStudySnippets);
  }

  /** 记录某笔记库路径 → vaultId 映射，支持冷启动切库。 */
  registerVault(folder) {
    if (!folder) return null;
    const id = vaultIdForPath(folder);
    if (this.config.vaults[id] !== nodePath.resolve(folder)) {
      this.config.vaults[id] = nodePath.resolve(folder);
    }
    return id;
  }

  async writeBridge(status) {
    await fs.mkdir(this.dir, { recursive: true });
    const payload = {
      schemaVersion: 1,
      status,
      serverId: this.config.serverId,
      protocolVersion: PROTOCOL_VERSION,
      host: '127.0.0.1',
      port: this.port ?? 0,
      pid: process.pid,
      executablePath: this.executablePath,
      appVersion: this.appVersion,
      updatedAt: localIso(),
    };
    await atomicWrite(this.bridgePath, JSON.stringify(payload, null, 2));
    return payload;
  }

  /** 启动监听（幂等）。仅当用户开启联动时才应由调用方触发。 */
  async start(folder) {
    if (this.config.vaults === undefined) this.config.vaults = {};
    if (folder) this.activeVaultId = this.registerVault(folder);
    if (this.server) return this.port;
    this.port = await new Promise((resolve, reject) => {
      const server = net.createServer((socket) => this.onConnection(socket));
      server.on('error', reject);
      server.listen(0, '127.0.0.1', () => resolve(server.address().port));
      this.server = server;
    });
    await this.saveConfig();
    await this.writeBridge('online');
    return this.port;
  }

  /** 关闭联动：断开所有连接、停止监听并原子写回 `status: offline`。 */
  async disable({ persistDisabled = true } = {}) {
    if (persistDisabled) this.config.enabled = false;
    await this.flushOffline();
    for (const entry of this.sockets.values()) entry.socket.destroy();
    this.sockets.clear();
    this.pending.clear();
    if (this.server) {
      await new Promise((resolve) => this.server.close(() => resolve()));
      this.server = null;
    }
    this.port = null;
    await this.writeBridge('offline');
    await this.saveConfig();
  }

  /** 用户开启联动。 */
  async enable(folder, permissions = {}) {
    this.config.enabled = true;
    if (typeof permissions.shareStudySnippets === 'boolean') {
      this.config.shareStudySnippets = permissions.shareStudySnippets;
    }
    await this.start(folder);
    this.config.enabled = true;
    await this.saveConfig();
  }

  onConnection(socket) {
    const socketId = `sock_${randomUUID()}`;
    const entry = { socket, clientId: null, authenticated: false, buffer: Buffer.alloc(0) };
    this.sockets.set(socketId, entry);
    socket.setNoDelay(true);
    socket.on('data', (chunk) => this.onData(socketId, chunk));
    socket.on('error', () => this.dropSocket(socketId));
    socket.on('close', () => this.sockets.delete(socketId));
    socket.on('end', () => this.sockets.delete(socketId));
  }

  dropSocket(socketId) {
    const entry = this.sockets.get(socketId);
    if (!entry) return;
    try { entry.socket.destroy(); } catch { /* already closed */ }
    this.sockets.delete(socketId);
  }

  onData(socketId, chunk) {
    const entry = this.sockets.get(socketId);
    if (!entry) return;
    entry.buffer = Buffer.concat([entry.buffer, chunk]);
    const { frames, remainder, overflow } = splitFrames(entry.buffer);
    entry.buffer = remainder;
    if (overflow) {
      this.sendRaw(socketId, makeErrorMessage('sys.error', null, 'INVALID_PAYLOAD', '消息帧超过 256 KiB 上限'));
      this.dropSocket(socketId);
      return;
    }
    for (const line of frames) {
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      if (!message || typeof message !== 'object') continue;
      this.handleMessage(socketId, message);
    }
  }

  sendRaw(socketId, message) {
    const entry = this.sockets.get(socketId);
    if (!entry) return false;
    try { entry.socket.write(encodeFrame(message)); return true; }
    catch { return false; }
  }

  /** 向所有已认证在线连接广播一条消息。 */
  broadcast(message) {
    let sent = 0;
    for (const [socketId, entry] of this.sockets) {
      if (!entry.authenticated) continue;
      if (this.sendRaw(socketId, message)) sent += 1;
    }
    return sent;
  }

  handleMessage(socketId, message) {
    const entry = this.sockets.get(socketId);
    if (!entry) return;
    const type = message.type;
    const kind = message.kind;
    if (kind === 'response') {
      const pending = this.inflight.get(message.replyTo);
      if (pending) {
        clearTimeout(pending.timer);
        this.inflight.delete(message.replyTo);
        pending.resolve(message);
      }
      return;
    }
    if (type === 'sys.ping' && kind === 'request') {
      this.sendRaw(socketId, makeOkMessage('sys.pong', message.id, {}));
      return;
    }
    if (type === 'auth.hello' && kind === 'request') {
      this.handleHello(socketId, message);
      return;
    }
    if (!entry.authenticated) {
      this.sendRaw(socketId, makeErrorMessage(type, message.id, 'UNAUTHORIZED', '尚未通过配对或令牌校验'));
      return;
    }
    if (kind === 'event') {
      // 已知 / 未知事件一律转发渲染进程；渲染进程静默忽略未知类型。
      this.emitToRenderer('folio:companion-message', {
        socketId,
        clientId: entry.clientId,
        message: this.redactInbound(message),
      });
      return;
    }
    if (kind === 'request') {
      const capability = REQUEST_CAPABILITY[type];
      if (!capability) {
        this.sendRaw(socketId, makeErrorMessage(type, message.id, 'UNSUPPORTED_CAPABILITY', `暂不支持的消息类型：${type}`));
        return;
      }
      if (capability === 'flashcard.quiz.v1' && !this.shareStudySnippets) {
        this.sendRaw(socketId, makeErrorMessage(type, message.id, 'UNSUPPORTED_CAPABILITY', '当前已关闭学习片段共享'));
        return;
      }
      this.emitToRenderer('folio:companion-message', {
        socketId,
        clientId: entry.clientId,
        message: this.redactInbound(message),
      });
    }
  }

  /** 保留信封与 payload，剥离多余顶层字段（未知字段本应忽略，转发前仅做最小规整）。 */
  redactInbound(message) {
    return { id: message.id, type: message.type, kind: message.kind, payload: message.payload ?? {} };
  }

  handleHello(socketId, message) {
    const entry = this.sockets.get(socketId);
    const payload = message.payload ?? {};
    const clientId = typeof payload.clientId === 'string' ? payload.clientId : null;
    if (!clientId) {
      this.sendRaw(socketId, makeErrorMessage('auth.hello', message.id, 'INVALID_PAYLOAD', 'auth.hello 缺少 clientId'));
      return;
    }
    entry.clientId = clientId;
    const token = typeof payload.token === 'string' ? payload.token : null;
    const client = this.config.clients[clientId];
    if (token && client && client.tokenHash === createHash('sha256').update(token).digest('hex')) {
      entry.authenticated = true;
      this.sendRaw(
        socketId,
        makeOkMessage('auth.hello', message.id, {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: this.capabilities(),
          settings: { shareStudySnippets: this.shareStudySnippets },
        }),
      );
      this.notifyOnline(socketId, clientId);
      return;
    }
    if (token && (!client || client.tokenHash !== createHash('sha256').update(token).digest('hex'))) {
      this.sendRaw(socketId, makeErrorMessage('auth.hello', message.id, 'UNAUTHORIZED', '令牌无效或已撤权'));
      this.dropSocket(socketId);
      return;
    }
    // 无有效 token → 等待用户在 Folio 中确认。
    this.pending.set(socketId, {
      clientId,
      displayName: typeof payload.displayName === 'string' ? payload.displayName : clientId,
      clientVersion: typeof payload.clientVersion === 'string' ? payload.clientVersion : '',
      capabilities: Array.isArray(payload.capabilities) ? payload.capabilities : [],
      helloId: message.id,
    });
    this.sendRaw(
      socketId,
      makeErrorMessage('auth.hello', message.id, 'PAIRING_PENDING', '等待用户在 Folio 中确认关联'),
    );
    this.emitToRenderer('folio:companion-pairing', {
      socketId,
      clientId,
      displayName: this.pending.get(socketId).displayName,
      clientVersion: this.pending.get(socketId).clientVersion,
      capabilities: this.pending.get(socketId).capabilities,
    });
  }

  notifyOnline(socketId, clientId) {
    const entry = this.sockets.get(socketId);
    this.emitToRenderer('folio:companion-online', {
      socketId,
      clientId,
      displayName: this.config.clients[clientId]?.displayName ?? clientId,
      vaultId: this.activeVaultId,
    });
  }

  /** 用户在配对请求条上点击「允许」/「拒绝」。 */
  async respondPairing(socketId, allow) {
    const pending = this.pending.get(socketId);
    const entry = this.sockets.get(socketId);
    if (!pending || !entry) return false;
    this.pending.delete(socketId);
    if (!allow) {
      this.sendRaw(socketId, {
        id: `evt_${randomUUID()}`,
        type: 'auth.rejected',
        kind: 'event',
        ts: localIso(),
        source: 'folio',
        vaultId: this.activeVaultId ?? undefined,
        payload: { reason: '用户在 Folio 中拒绝了关联请求' },
      });
      this.dropSocket(socketId);
      return true;
    }
    const token = randomBytes(32).toString('hex'); // 256-bit
    const time = localIso();
    this.config.clients[pending.clientId] = {
      clientId: pending.clientId,
      displayName: pending.displayName,
      clientVersion: pending.clientVersion,
      tokenHash: createHash('sha256').update(token).digest('hex'),
      pairedAt: time,
      capabilities: pending.capabilities,
      settings: { shareStudySnippets: this.shareStudySnippets },
    };
    entry.authenticated = true;
    await this.saveConfig();
    this.sendRaw(socketId, {
      id: `evt_${randomUUID()}`,
      type: 'auth.paired',
      kind: 'event',
      ts: time,
      source: 'folio',
      vaultId: this.activeVaultId ?? undefined,
      payload: {
        token,
        protocolVersion: PROTOCOL_VERSION,
        capabilities: this.capabilities(),
        settings: { shareStudySnippets: this.shareStudySnippets },
      },
    });
    this.notifyOnline(socketId, pending.clientId);
    return true;
  }

  listClients() {
    return Object.values(this.config.clients).map((client) => ({
      clientId: client.clientId,
      displayName: client.displayName,
      clientVersion: client.clientVersion,
      pairedAt: client.pairedAt,
      capabilities: client.capabilities ?? [],
      online: [...this.sockets.values()].some((entry) => entry.clientId === client.clientId && entry.authenticated),
    }));
  }

  /** 撤销授权：移除凭据、断开其活跃连接并刷新离线快照。 */
  async revokeClient(clientId) {
    delete this.config.clients[clientId];
    for (const [socketId, entry] of this.sockets) {
      if (entry.clientId === clientId) {
        try {
          this.sendRaw(socketId, {
            id: `evt_${randomUUID()}`,
            type: 'auth.revoked',
            kind: 'event',
            ts: localIso(),
            source: 'folio',
            payload: { reason: '用户已撤销此设备的关联' },
          });
        } catch { /* socket may be gone */ }
        this.dropSocket(socketId);
      }
    }
    await this.saveConfig();
    this.broadcastCapabilities();
    return true;
  }

  /** 热更新权限（如 `shareStudySnippets`），并广播 `session.capabilitiesChanged`。 */
  async setPermissions(patch = {}) {
    let changed = false;
    if (typeof patch.shareStudySnippets === 'boolean' && patch.shareStudySnippets !== this.config.shareStudySnippets) {
      this.config.shareStudySnippets = patch.shareStudySnippets;
      changed = true;
    }
    await this.saveConfig();
    if (changed) this.broadcastCapabilities();
    return this.capabilities();
  }

  broadcastCapabilities() {
    this.broadcast({
      id: `evt_${randomUUID()}`,
      type: 'session.capabilitiesChanged',
      kind: 'event',
      ts: localIso(),
      source: 'folio',
      vaultId: this.activeVaultId ?? undefined,
      payload: {
        capabilities: this.capabilities(),
        settings: { shareStudySnippets: this.shareStudySnippets },
      },
    });
    if (!this.shareStudySnippets) {
      const entry = [...this.sockets.values()].find((e) => e.authenticated);
      if (entry) this.emitToRenderer('folio:companion-permissions', { shareStudySnippets: false });
    }
  }

  status() {
    return {
      enabled: this.enabled,
      online: this.online,
      serverId: this.config.serverId,
      protocolVersion: PROTOCOL_VERSION,
      port: this.port ?? 0,
      activeVaultId: this.activeVaultId,
      shareStudySnippets: this.shareStudySnippets,
      capabilities: this.capabilities(),
      clients: this.listClients(),
      companionDir: this.dir,
    };
  }

  /** 由渲染进程推送一条业务事件给所有已认证在线连接。 */
  sendEvent(message) {
    if (!this.online) return 0;
    const envelope = {
      id: message.id ?? `evt_${randomUUID()}`,
      type: message.type,
      kind: 'event',
      ts: localIso(),
      source: 'folio',
      ...(message.vaultId ? { vaultId: message.vaultId } : {}),
      payload: message.payload ?? {},
      ...(message.extensions ? { extensions: message.extensions } : {}),
    };
    return this.broadcast(envelope);
  }

  /** 由渲染进程发起一条请求并等待 Kaguya 响应（用于主动刷新等）。 */
  sendRequest(message, timeoutMs = 12000) {
    const id = message.id ?? `req_${randomUUID()}`;
    const envelope = {
      id,
      type: message.type,
      kind: 'request',
      ts: localIso(),
      source: 'folio',
      ...(message.vaultId ? { vaultId: message.vaultId } : {}),
      payload: message.payload ?? {},
    };
    this.broadcast(envelope);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.inflight.delete(id);
        resolve(makeErrorMessage(message.type, id, 'RATE_LIMITED', '请求超时，未收到响应'));
      }, timeoutMs);
      this.inflight.set(id, { resolve, timer });
    });
  }

  /** 渲染进程对某条 Kaguya 请求的响应结果。 */
  respondToClient(socketId, replyTo, type, payload) {
    const message = payload && payload.ok === false
      ? { id: `res_${randomUUID()}`, type, kind: 'response', ts: localIso(), source: 'folio', replyTo, vaultId: this.activeVaultId ?? undefined, payload }
      : { id: `res_${randomUUID()}`, type, kind: 'response', ts: localIso(), source: 'folio', replyTo, vaultId: this.activeVaultId ?? undefined, payload: { ok: true, data: payload?.data ?? payload ?? {} } };
    if (socketId) return this.sendRaw(socketId, message);
    return this.broadcast(message);
  }

  /** 记录当前活跃笔记库（渲染进程切库时调用）。 */
  async setActiveVault(folder) {
    this.activeVaultId = this.registerVault(folder);
    await this.saveConfig();
    return this.activeVaultId;
  }

  /**
   * 渲染进程推送离线快照数据（多笔记库日程 / 闪卡摘要），节流 2 秒原子写入。
   * `payload` 为 `{ activeVaultId, vaults }`，超出 4 MiB 会被拒绝写盘。
   */
  pushOffline(payload) {
    this.offlineCache = {
      schemaVersion: 1,
      updatedAt: localIso(),
      executablePath: this.executablePath,
      shareStudySnippets: this.shareStudySnippets,
      activeVaultId: payload.activeVaultId ?? this.activeVaultId ?? null,
      vaults: payload.vaults ?? {},
    };
    if (this.offlineTimer) clearTimeout(this.offlineTimer);
    this.offlineTimer = setTimeout(() => { void this.flushOffline(); }, OFFLINE_DEBOUNCE_MS);
    if (this.offlineTimer.unref) this.offlineTimer.unref();
  }

  /** 立即落盘离线快照（关闭前调用）。 */
  async flushOffline() {
    if (this.offlineTimer) {
      clearTimeout(this.offlineTimer);
      this.offlineTimer = null;
    }
    if (!this.offlineCache) return;
    const serialized = JSON.stringify(this.offlineCache, null, 2);
    if (Buffer.byteLength(serialized, 'utf8') > MAX_OFFLINE_BYTES) return;
    await fs.mkdir(this.dir, { recursive: true });
    await atomicWrite(this.offlinePath, serialized);
  }

  /** 读取离线快照（测试与调试用）。 */
  async readOffline() {
    try { return JSON.parse(await fs.readFile(this.offlinePath, 'utf8')); }
    catch { return null; }
  }

  /** 优雅退出：写回离线发现文件并停止监听。 */
  async shutdown() {
    await this.flushOffline();
    for (const entry of this.sockets.values()) entry.socket.destroy();
    this.sockets.clear();
    if (this.server) {
      await new Promise((resolve) => this.server.close(() => resolve()));
      this.server = null;
    }
    this.port = null;
    if (fssync.existsSync(this.dir)) await this.writeBridge('offline');
  }
}

module.exports = {
  CompanionBridge,
  PROTOCOL_VERSION,
  MAX_FRAME_BYTES,
  MAX_OFFLINE_BYTES,
  KNOWN_CAPABILITIES,
  normalizeVaultPath,
  vaultIdForPath,
  createServerId,
  encodeFrame,
  splitFrames,
  atomicWrite,
  localIso,
  companionDir,
  parseWakeupArgs,
};
