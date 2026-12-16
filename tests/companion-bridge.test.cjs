const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { createHash } = require('node:crypto');
const {
  CompanionBridge,
  splitFrames,
  encodeFrame,
  parseWakeupArgs,
  vaultIdForPath,
  MAX_FRAME_BYTES,
  MAX_OFFLINE_BYTES,
} = require('../electron/companion-bridge.cjs');

async function fixture(t, opts = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'folio-companion-'));
  const userData = path.join(dir, 'userData');
  const companionDir = path.join(dir, 'companion');
  await fs.mkdir(userData, { recursive: true });
  await fs.mkdir(companionDir, { recursive: true });
  const messages = [];
  const bridge = new CompanionBridge({
    userDataDir: userData,
    companionDir,
    appVersion: '0.5.0',
    executablePath: 'C:\\Program Files\\Folio\\Folio.exe',
    emitToRenderer: (channel, payload) => messages.push({ channel, payload }),
  });
  await bridge.load();
  if (opts.enable) await bridge.enable(path.join(dir, 'vault'), { shareStudySnippets: true });
  t.after(async () => {
    await bridge.shutdown();
    await fs.rm(dir, { recursive: true, force: true });
  });
  return { dir, userData, companionDir, bridge, messages };
}

/** 建立一个已连接 socket 的测试客户端，自动缓冲 NDJSON 帧。 */
function connectClient(port) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    const client = { socket, buffer: Buffer.alloc(0), frames: [], waiters: [] };
    socket.on('data', (chunk) => {
      client.buffer = Buffer.concat([client.buffer, chunk]);
      let idx = client.buffer.indexOf(0x0a);
      while (idx >= 0) {
        const line = client.buffer.subarray(0, idx).toString('utf8').trim();
        client.buffer = client.buffer.subarray(idx + 1);
        if (line) {
          const parsed = JSON.parse(line);
          const waiter = client.waiters.shift();
          if (waiter) waiter(parsed);
          else client.frames.push(parsed);
        }
        idx = client.buffer.indexOf(0x0a);
      }
    });
    socket.on('error', reject);
    socket.on('connect', () => resolve(client));
    client.next = (timeoutMs = 3000) =>
      new Promise((res, rej) => {
        const entry = client.frames.shift();
        if (entry) return res(entry);
        const timer = setTimeout(() => rej(new Error('等待消息超时')), timeoutMs);
        client.waiters.push((msg) => {
          clearTimeout(timer);
          res(msg);
        });
      });
    client.send = (message) => socket.write(encodeFrame(message));
    client.closed = new Promise((res) => socket.on('close', () => res(true)));
  });
}

function hello(client, overrides = {}) {
  return client.send({
    id: 'req_hello',
    type: 'auth.hello',
    kind: 'request',
    ts: '2026-12-16T11:00:00.000+08:00',
    source: 'kaguya',
    payload: {
      clientId: 'kaguya-desktop',
      displayName: '辉夜桌宠',
      clientVersion: '1.0.0',
      capabilities: ['pomodoro.v1', 'schedule.v1', 'flashcard.v1'],
      ...overrides,
    },
  });
}

test('NDJSON 分帧：切出完整帧并保留残余，超限触发 overflow', () => {
  const { frames, remainder, overflow } = splitFrames(Buffer.from('{"a":1}\n{"b":2}\npartial'));
  assert.equal(frames.length, 2);
  assert.deepEqual(JSON.parse(frames[0]), { a: 1 });
  assert.equal(remainder.toString(), 'partial');
  assert.equal(overflow, false);
  const big = splitFrames(Buffer.concat([Buffer.from('{"pad":"'), Buffer.alloc(300 * 1024), Buffer.from('"}')]));
  assert.equal(big.overflow, true);
});

test('vaultId 规范化：路径分隔符与大小写折叠后稳定一致', () => {
  assert.equal(vaultIdForPath('C:\\Notes\\Vault'), vaultIdForPath('c:/notes/vault/'));
  assert.match(vaultIdForPath('C:\\Notes\\Vault'), /^vlt_[0-9a-f]{12}$/);
});

test('bridge.json：原子写入、status 切换、无 token、serverId 稳定持久', async (t) => {
  const { companionDir, userData, bridge } = await fixture(t, { enable: true });
  const bridgePath = path.join(companionDir, 'bridge.json');
  const first = JSON.parse(await fs.readFile(bridgePath, 'utf8'));
  assert.equal(first.status, 'online');
  assert.equal(first.host, '127.0.0.1');
  assert.equal(first.port, bridge.port);
  assert.equal(first.pid, process.pid);
  assert.equal(first.protocolVersion, '1.0');
  assert.doesNotMatch(JSON.stringify(first), /token/i);
  assert.ok(first.serverId.startsWith('folio-desktop-'));

  // 重启（重新加载配置）后 serverId 必须一致，但新实例要重新监听端口。
  const reopened = new CompanionBridge({
    userDataDir: userData,
    companionDir,
    appVersion: '0.5.0',
    executablePath: 'x',
    emitToRenderer: () => {},
  });
  await reopened.load();
  assert.equal(reopened.config.serverId, first.serverId);

  await bridge.disable();
  const offline = JSON.parse(await fs.readFile(bridgePath, 'utf8'));
  assert.equal(offline.status, 'offline');
  assert.equal(offline.port, 0);
  assert.equal(bridge.status().port, 0);
  assert.equal(reopened.config.serverId, offline.serverId);
});

test('配对握手：PAIRING_PENDING → 允许 → auth.paired 显式携带 settings.shareStudySnippets', async (t) => {
  const { bridge, messages } = await fixture(t, { enable: true });
  const client = await connectClient(bridge.port);
  hello(client);
  const pending = await client.next();
  assert.equal(pending.type, 'auth.hello');
  assert.equal(pending.payload.ok, false);
  assert.equal(pending.payload.error.code, 'PAIRING_PENDING');
  const pairingEvent = messages.find((m) => m.channel === 'folio:companion-pairing');
  assert.ok(pairingEvent);
  const socketId = pairingEvent.payload.socketId;
  await bridge.respondPairing(socketId, true);
  const paired = await client.next();
  assert.equal(paired.type, 'auth.paired');
  assert.equal(paired.kind, 'event');
  assert.equal(typeof paired.payload.token, 'string');
  assert.match(paired.payload.token, /^[0-9a-f]{64}$/); // 256-bit hex
  assert.deepEqual(paired.payload.settings, { shareStudySnippets: true });
  assert.equal(paired.payload.protocolVersion, '1.0');
  client.socket.destroy();
});

test('重连：有效 token 静默通过并携带 settings；无效 token 返回 UNAUTHORIZED 并断开', async (t) => {
  const { bridge } = await fixture(t, { enable: true });
  const client = await connectClient(bridge.port);
  hello(client);
  await client.next(); // PAIRING_PENDING
  await bridge.respondPairing([...bridge.pending.keys()][0], true);
  const paired = await client.next();
  const token = paired.payload.token;
  client.socket.destroy();

  const good = await connectClient(bridge.port);
  hello(good, { token });
  const ok = await good.next();
  assert.equal(ok.payload.ok, true);
  assert.deepEqual(ok.payload.data.settings, { shareStudySnippets: true });
  good.socket.destroy();

  const bad = await connectClient(bridge.port);
  hello(bad, { token: 'deadbeef'.repeat(8) });
  const denied = await bad.next();
  assert.equal(denied.payload.error.code, 'UNAUTHORIZED');
  await bad.closed;
});

test('配对被拒绝：回复 auth.rejected 事件并断开连接（不生成凭据）', async (t) => {
  const { bridge } = await fixture(t, { enable: true });
  const client = await connectClient(bridge.port);
  hello(client);
  await client.next();
  const socketId = [...bridge.pending.keys()][0];
  await bridge.respondPairing(socketId, false);
  const rejected = await client.next();
  assert.equal(rejected.type, 'auth.rejected');
  assert.equal(rejected.kind, 'event');
  await client.closed;
  assert.equal(Object.keys(bridge.config.clients).length, 0);
});

test('关闭 shareStudySnippets：广播 capabilitiesChanged 移除 flashcard.quiz.v1，且 quiz.request 返回 UNSUPPORTED_CAPABILITY', async (t) => {
  const { bridge } = await fixture(t, { enable: true });
  const client = await connectClient(bridge.port);
  hello(client);
  await client.next();
  await bridge.respondPairing([...bridge.pending.keys()][0], true);
  await client.next(); // auth.paired
  await bridge.setPermissions({ shareStudySnippets: false });
  const changed = await client.next();
  assert.equal(changed.type, 'session.capabilitiesChanged');
  assert.equal(changed.payload.settings.shareStudySnippets, false);
  assert.doesNotMatch(JSON.stringify(changed.payload.capabilities), /flashcard\.quiz\.v1/);
  // 请求 flashcard.quiz.request 应被拒绝。
  client.send({
    id: 'req_quiz',
    type: 'flashcard.quiz.request',
    kind: 'request',
    ts: '2026-12-16T11:00:00.000+08:00',
    source: 'kaguya',
    payload: {},
  });
  const denied = await client.next();
  assert.equal(denied.payload.error.code, 'UNSUPPORTED_CAPABILITY');
  client.socket.destroy();
});

test('未知 event 静默转发；未知 request 返回 UNSUPPORTED_CAPABILITY 且不抛异常', async (t) => {
  const { bridge, messages } = await fixture(t, { enable: true });
  const client = await connectClient(bridge.port);
  hello(client);
  await client.next();
  await bridge.respondPairing([...bridge.pending.keys()][0], true);
  await client.next();
  client.send({ id: 'e1', type: 'totally.unknown.event', kind: 'event', ts: 'x', source: 'kaguya', payload: {} });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(messages.some((m) => m.channel === 'folio:companion-message'), true);
  client.send({ id: 'r1', type: 'totally.unknown.request', kind: 'request', ts: 'x', source: 'kaguya', payload: {} });
  const denied = await client.next();
  assert.equal(denied.payload.error.code, 'UNSUPPORTED_CAPABILITY');
  client.socket.destroy();
});

test('sys.ping → sys.pong 心跳', async (t) => {
  const { bridge } = await fixture(t, { enable: true });
  const client = await connectClient(bridge.port);
  client.send({ id: 'p1', type: 'sys.ping', kind: 'request', ts: 'x', source: 'kaguya', payload: {} });
  const pong = await client.next();
  assert.equal(pong.type, 'sys.pong');
  assert.equal(pong.payload.ok, true);
  client.socket.destroy();
});

test('撤销授权：移除凭据并断开活跃连接', async (t) => {
  const { bridge } = await fixture(t, { enable: true });
  const client = await connectClient(bridge.port);
  hello(client);
  await client.next();
  await bridge.respondPairing([...bridge.pending.keys()][0], true);
  await client.next();
  const clientId = Object.keys(bridge.config.clients)[0];
  await bridge.revokeClient(clientId);
  await client.closed;
  assert.equal(Object.keys(bridge.config.clients).length, 0);
});

test('离线快照：原子写入、≤4 MiB 上限、含 executablePath 与 launchArgs', async (t) => {
  const { bridge, companionDir } = await fixture(t, { enable: true });
  const vaultId = bridge.activeVaultId;
  bridge.pushOffline({
    activeVaultId: vaultId,
    vaults: {
      [vaultId]: {
        vaultName: '考研数学与物理',
        schedules: [{ id: 'sch_1', title: '线代', startAt: '2026-12-16T19:30:00+08:00', launchArgs: ['--companion-action=schedule.open', `--vault=${vaultId}`, '--id=sch_1'] }],
        flashcards: { totalDue: 5, launchArgs: ['--companion-action=flashcard.openReview', `--vault=${vaultId}`, '--deck=deck_1'] },
      },
    },
  });
  await bridge.flushOffline();
  const snapshot = JSON.parse(await fs.readFile(path.join(companionDir, 'offline-snapshot.json'), 'utf8'));
  assert.equal(snapshot.executablePath, 'C:\\Program Files\\Folio\\Folio.exe');
  assert.equal(snapshot.shareStudySnippets, true);
  assert.equal(snapshot.activeVaultId, vaultId);
  assert.deepEqual(snapshot.vaults[vaultId].schedules[0].launchArgs[0], '--companion-action=schedule.open');

  // 超大快照拒绝落盘。
  const huge = { activeVaultId: vaultId, vaults: { [vaultId]: { vaultName: 'x', big: 'a'.repeat(MAX_OFFLINE_BYTES + 1024) } } };
  bridge.pushOffline(huge);
  await bridge.flushOffline();
  const still = await bridge.readOffline();
  assert.equal(still.activeVaultId, vaultId);
  assert.equal(still.vaults[vaultId].schedules.length, 1);
});

test('冷启动参数解析：schedule.open / flashcard.openReview / document.open 三种动作', () => {
  assert.deepEqual(parseWakeupArgs(['--companion-action=schedule.open', '--vault=vlt_x', '--id=sch_1']), {
    action: 'schedule.open', vaultId: 'vlt_x', id: 'sch_1', deck: null, doc: null,
  });
  assert.deepEqual(parseWakeupArgs(['--companion-action=flashcard.openReview', '--vault=vlt_x', '--deck=deck_1']).deck, 'deck_1');
  assert.deepEqual(parseWakeupArgs(['--companion-action=document.open', '--vault=vlt_x', '--doc=doc_1']).doc, 'doc_1');
  assert.equal(parseWakeupArgs(['/path/Folio.exe', '--foo']), null);
});

test('凭据 token 仅存 SHA-256 哈希，绝不落明文', async (t) => {
  const { bridge, userData } = await fixture(t, { enable: true });
  const client = await connectClient(bridge.port);
  hello(client);
  await client.next();
  await bridge.respondPairing([...bridge.pending.keys()][0], true);
  const paired = await client.next();
  await new Promise((r) => setTimeout(r, 80));
  const configPath = path.join(userData, 'companion-config.json');
  const raw = await fs.readFile(configPath, 'utf8');
  assert.doesNotMatch(raw, new RegExp(paired.payload.token));
  const stored = JSON.parse(raw).clients['kaguya-desktop'];
  assert.equal(stored.tokenHash, createHash('sha256').update(paired.payload.token).digest('hex'));
  assert.equal(fsSync.existsSync(configPath), true);
  client.socket.destroy();
});

test('帧超限：单个未分帧缓冲超过 256 KiB 时安全截断并断开 socket', async (t) => {
  const { bridge } = await fixture(t, { enable: true });
  const client = await connectClient(bridge.port);
  // 发一大段不含换行的数据。
  client.socket.write(Buffer.alloc(MAX_FRAME_BYTES + 4096, 0x61));
  await client.closed;
});
