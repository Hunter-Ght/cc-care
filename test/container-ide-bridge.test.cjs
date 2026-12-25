'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { EventEmitter } = require('node:events');

const cfg = require('../runtime/config.cjs');
const strict = require('../runtime/strict-container.cjs');
const bridge = require('../runtime/container-ide-bridge.cjs');
const claude = require('./fixtures/container-cli.cjs');

async function fixture(fn) {
  const prev = process.env.CAC_HOME;
  const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cac-ide-bridge-'));
  const home = path.join(base, 'cac-home');
  const work = path.join(base, 'workspace');
  const otherWork = path.join(base, 'other-workspace');
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(otherWork, { recursive: true });
  process.env.CAC_HOME = home;
  const c = cfg.create('ideenv', {
    expectedNode: 'us-node',
    expectedCountry: 'US',
    region: { mode: 'exit-ip', language: 'en-US' }
  });
  strict.setBackend(c.name, 'container');
  try {
    await fn({ home, work, otherWork, c });
  } finally {
    if (prev === undefined) delete process.env.CAC_HOME;
    else process.env.CAC_HOME = prev;
    fs.rmSync(base, { recursive: true, force: true });
  }
}

function writeHostStatus(c, data) {
  const file = path.join(cfg.envDir(c.name), 'vscode', 'host-status.json');
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  cfg.writeJSON(file, data);
  return file;
}

function writeLock(c, port, data, mode = 0o600) {
  const dir = path.join(c.configDir, 'ide');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${port}.lock`);
  fs.writeFileSync(file, JSON.stringify(data), { mode });
  fs.chmodSync(file, mode);
  return file;
}

test('discoverLock validates ownership, workspace folder, permissions and rejects unsafe or foreign lockfiles', () => fixture(async ({ home, work, otherWork, c }) => {
  const token = '12345678-1234-4123-8123-123456789abc';
  writeHostStatus(c, { pid: process.pid, stopped: false });
  const lockFile = writeLock(c, 51234, {
    pid: process.ppid || process.pid,
    workspaceFolders: [work],
    ideName: 'Visual Studio Code',
    transport: 'ws',
    runningInWindows: false,
    authToken: token
  });

  // Matches workspace and subdirectory using ancestor PID check.
  const sub = path.join(work, 'sub');
  fs.mkdirSync(sub);
  const found = bridge.discoverLock(c, sub, {
    parentPid: pid => (pid === process.pid ? (process.ppid || process.pid) : null)
  });
  assert.ok(found);
  assert.equal(found.port, 51234);
  assert.equal(found.authToken, token);

  // Wrong workspace -> refused (null).
  assert.equal(bridge.discoverLock(c, otherWork, { verifyPid: () => true }), null);

  // Unsafe mode (0644) -> refused.
  fs.chmodSync(lockFile, 0o644);
  assert.equal(bridge.discoverLock(c, work, { verifyPid: () => true }), null);
  fs.chmodSync(lockFile, 0o600);

  // Stopped host-status.json -> refused.
  writeHostStatus(c, { pid: process.pid, stopped: true });
  assert.equal(bridge.discoverLock(c, work, {
    parentPid: pid => (pid === process.pid ? (process.ppid || process.pid) : null)
  }), null);
  writeHostStatus(c, { pid: process.pid, stopped: false });

  // Ambiguous second matching lock without preferredPort -> refused; preferredPort selects exact one.
  writeLock(c, 51235, {
    pid: process.pid,
    workspaceFolders: [work],
    ideName: 'Visual Studio Code',
    transport: 'ws',
    runningInWindows: false,
    authToken: 'abcdef01-1234-4123-8123-123456789abc'
  });
  assert.equal(bridge.discoverLock(c, work, { verifyPid: () => true }), null);
  const chosen = bridge.discoverLock(c, work, { preferredPort: '51235', verifyPid: () => true });
  assert.equal(chosen?.port, 51235);

  // Symlink lockfile -> refused.
  fs.unlinkSync(lockFile);
  const external = path.join(home, 'external.lock');
  fs.writeFileSync(external, JSON.stringify({
    pid: process.pid, workspaceFolders: [work], ideName: 'Visual Studio Code',
    transport: 'ws', runningInWindows: false, authToken: token
  }), { mode: 0o600 });
  fs.symlinkSync(external, lockFile);
  assert.equal(bridge.discoverLock(c, work, { preferredPort: '51234', verifyPid: () => true }), null);
}));

function firstReply(port, payload) {
  return new Promise((resolve, reject) => {
    const s = net.connect({ host: '127.0.0.1', port });
    s.once('error', reject);
    s.once('data', b => { s.destroy(); resolve(b.toString('utf8')); });
    s.once('connect', () => s.write(payload));
  });
}

function rawExchange(port, payload) {
  return new Promise((resolve, reject) => {
    const s = net.connect({ host: '127.0.0.1', port });
    const chunks = [];
    s.once('error', reject);
    s.on('data', b => chunks.push(b));
    s.once('close', () => resolve(Buffer.concat(chunks).toString('utf8')));
    s.once('connect', () => s.write(payload));
  });
}

test('createGate relays only authenticated WebSocket GET upgrades and refuses CONNECT, POST, non-WS and bad tokens', async () => {
  const token = 'a1b2c3d4-e5f6-4789-abcd-ef0123456789';
  let upstreamHits = 0;
  // Minimal loopback server standing in for VSCode's WebSocket MCP server.
  const ideServer = net.createServer(sock => {
    upstreamHits++;
    let upgraded = false;
    sock.on('data', chunk => {
      if (!upgraded) {
        upgraded = true;
        sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
      }
    });
  });
  await new Promise(r => ideServer.listen(0, '127.0.0.1', r));
  let idePort = ideServer.address().port;
  // Ensure port is in 10000..65535 (almost always true for ephemeral macOS ports 49152-65535).
  assert.ok(idePort >= 10000 && idePort <= 65535);

  const gate = await bridge.createGate({ port: idePort, authToken: token });
  try {
    // 1. CONNECT proxy attempt -> 403, upstream untouched.
    const resConnect = await rawExchange(gate.gatePort, `CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\nx-claude-code-ide-authorization: ${token}\r\n\r\n`);
    assert.match(resConnect, /^HTTP\/1\.1 403 Forbidden/);
    assert.equal(upstreamHits, 0);

    // 2. POST attempt -> 403, upstream untouched.
    const resPost = await rawExchange(gate.gatePort, `POST / HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nx-claude-code-ide-authorization: ${token}\r\n\r\n`);
    assert.match(resPost, /^HTTP\/1\.1 403 Forbidden/);
    assert.equal(upstreamHits, 0);

    // 3. Plain HTTP GET (not WebSocket) -> 403, upstream untouched.
    const resPlain = await rawExchange(gate.gatePort, `GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nx-claude-code-ide-authorization: ${token}\r\n\r\n`);
    assert.match(resPlain, /^HTTP\/1\.1 403 Forbidden/);
    assert.equal(upstreamHits, 0);

    // 4. Wrong authToken -> 403, upstream untouched.
    const resBadTok = await rawExchange(gate.gatePort, `GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nx-claude-code-ide-authorization: 00000000-0000-0000-0000-000000000000\r\n\r\n`);
    assert.match(resBadTok, /^HTTP\/1\.1 403 Forbidden/);
    assert.equal(upstreamHits, 0);

    // 5. Missing authToken -> 403, upstream untouched.
    const resNoTok = await rawExchange(gate.gatePort, 'GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    assert.match(resNoTok, /^HTTP\/1\.1 403 Forbidden/);
    assert.equal(upstreamHits, 0);

    // 6. Valid authenticated WebSocket GET upgrade -> 101 (message filtering is covered below).
    const upgraded = await firstReply(gate.gatePort, `GET / HTTP/1.1\r\nHost: 127.0.0.1:${idePort}\r\nUpgrade: websocket\r\nConnection: keep-alive, Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nx-claude-code-ide-authorization: ${token}\r\n\r\n`);
    assert.match(upgraded, /^HTTP\/1\.1 101 Switching Protocols/);
    assert.equal(upstreamHits, 1);
  } finally {
    await gate.close();
    await new Promise(r => ideServer.close(r));
  }
});

function fakeDocker() {
  const imageId = 'sha256:' + 'b'.repeat(64);
  const calls = [], containers = new Map(), networks = new Map(), volumes = new Map();
  let seq = 1;
  const labels = a => Object.fromEntries(a.flatMap((x, i) => a[i - 1] === '--label' ? [x.split('=').length === 2 ? x.split('=') : [x, '']] : []));
  const val = (a, k) => a[a.indexOf(k) + 1];
  const gone = () => { const e = Error('No such object'); e.stderr = 'Error: No such object'; throw e; };
  const execFileSync = (_bin, args) => {
    calls.push(args);
    if (args[0] === 'context' && args[1] === 'ls') return 'orbstack\n';
    if (args[0] === 'context' && args[1] === 'show') return 'orbstack\n';
    const a = args[0] === '--context' ? args.slice(2) : args;
    if (a[0] === 'version') return '27.3.1\n';
    if (a[0] === 'image' && a[1] === 'inspect') return JSON.stringify([{ Id: imageId, Config: { Labels: { 'local.cac.strict.env.image': String(strict.IMAGE_VERSION) } } }]);
    if (a[0] === 'inspect') return containers.has(a[1]) ? JSON.stringify([containers.get(a[1])]) : gone();
    if (a[0] === 'network' && a[1] === 'inspect') return networks.has(a[2]) ? JSON.stringify([networks.get(a[2])]) : gone();
    if (a[0] === 'volume' && a[1] === 'inspect') return volumes.has(a[2]) ? JSON.stringify([volumes.get(a[2])]) : gone();
    if (['network', 'volume'].includes(a[0]) && a[1] === 'create') {
      const name = a.at(-1);
      const o = { Name: name, Id: 'obj-' + seq++, Internal: a.includes('--internal'), Driver: 'bridge', Labels: labels(a), CreatedAt: 'now' };
      (a[0] === 'network' ? networks : volumes).set(name, o);
      return name;
    }
    if (a[0] === 'network' && a[1] === 'connect') {
      const o = containers.get(a.at(-1));
      o.NetworkSettings.Networks[a.at(-2)] = { Aliases: [val(a, '--alias')] };
      return '';
    }
    if (a[0] === 'run' && a.includes('--rm') && !a.includes('-d')) return '';
    if (['create', 'run'].includes(a[0])) {
      const i = a.findIndex(x => x === strict.IMAGE || x === imageId);
      const name = val(a, '--name');
      const id = (seq++).toString(16).padStart(64, '0');
      const o = {
        Id: id, Name: '/' + name, Image: a[i], Args: a.slice(i + 1),
        State: { Running: a[0] === 'run', Status: a[0] === 'run' ? 'running' : 'created' },
        Config: { Entrypoint: a.includes('--entrypoint') ? [val(a, '--entrypoint')] : ['/usr/local/bin/start.sh'], Labels: labels(a), User: val(a, '--user') },
        HostConfig: { ReadonlyRootfs: a.includes('--read-only'), Privileged: false, CapDrop: ['ALL'], CapAdd: [], SecurityOpt: ['no-new-privileges'] },
        Mounts: [],
        NetworkSettings: { Networks: { [val(a, '--network')]: { Aliases: [] } } }
      };
      containers.set(name, o); containers.set(id, o);
      return id + '\n';
    }
    if (a[0] === 'ps') {
      const lf = val(a, '--filter').slice(6);
      return [...new Set(containers.values())].filter(o => Object.entries(o.Config.Labels).some(([k, v]) => `${k}=${v}` === lf)).map(o => o.Id).join('\n');
    }
    if (a[0] === 'rm') {
      const o = containers.get(a.at(-1));
      if (o) { containers.delete(o.Id); containers.delete(o.Name.slice(1)); }
      return '';
    }
    throw Error('Unexpected docker call: ' + args.join(' '));
  };
  return { imageId, calls, containers, execFileSync };
}

test('strict.exec wires authenticated IDE bridge only for VSCode runs and tears down sidecar and gate on exit', () => fixture(async ({ work, c }) => {
  const region = require('../runtime/region.cjs');
  const origRegionEnv = region.environment;
  region.environment = (_c, base) => ({ ...base, TZ: 'America/Los_Angeles', LANG: 'en_US.UTF-8', LANGUAGE: 'en_US:en', LC_ALL: 'en_US.UTF-8' });
  try {
  const token = 'f0e1d2c3-b4a5-4678-9abc-def012345678';
  const d = fakeDocker();
  cfg.writeJSON(path.join(cfg.home(), 'strict-images', 'orbstack.json'), {
    schema: 1, context: 'orbstack', imageId: d.imageId, recipeHash: strict.recipeHash()
  });
  writeHostStatus(c, { pid: process.pid, stopped: false });
  writeLock(c, 54321, {
    pid: process.pid,
    workspaceFolders: [work],
    ideName: 'Visual Studio Code',
    transport: 'ws',
    runningInWindows: false,
    authToken: token
  });

  const spawned = [];
  let gateClosed = false;
  let capturedGatePort = null;
  const runDeps = {
    candidates: [process.execPath],
    execFileSync: d.execFileSync,
    containerCli: claude.install().containerCli,
    guardStatus: async () => ({ state: 'ready', expiresAt: Date.now() + 60000 }),
    regionEnsure: async () => ({ timezone: 'America/Los_Angeles', locale: 'en-US' }),
    acquireRegion: () => () => {},
    acquireEnvironment: () => () => {},
    acquireKeepawake: () => () => {},
    verifyIdePid: () => true,
    createIdeGate: async lock => {
      const realGate = await bridge.createGate(lock);
      capturedGatePort = realGate.gatePort;
      return {
        ...realGate,
        close: async () => { gateClosed = true; return realGate.close(); }
      };
    },
    spawn: (_bin, args) => {
      spawned.push(args);
      const em = new EventEmitter();
      setImmediate(() => em.emit('exit', 0));
      return em;
    },
    tty: false
  };

  // 1. VSCode run (vscode: true): creates hardened ide-bridge sidecar, injects exact IDE env vars, cleans up both sidecar and host gate.
  const code = await strict.exec(c, work, ['/fake/macos/claude', '--output-format', 'stream-json'], { ...runDeps, vscode: true });
  assert.equal(code, 0);
  assert.equal(gateClosed, true);
  assert.ok(capturedGatePort >= 1024);

  const ideRun = d.calls.find(a => a.includes('TCP-LISTEN:54321,fork,reuseaddr'));
  assert.ok(ideRun, 'expected IDE bridge sidecar container creation');
  assert.ok(ideRun.includes(`TCP:host.docker.internal:${capturedGatePort}`));
  assert.ok(ideRun.includes('--read-only') && ideRun.includes('--cap-drop') && ideRun.includes('ALL'));

  const createCall = d.calls.find(a => a[2] === 'create');
  assert.ok(createCall);
  const envVals = createCall.filter((_, i) => createCall[i - 1] === '-e');
  assert.ok(envVals.some(e => /^CAC_IDE_BRIDGE_HOST=ide-bridge-[a-f0-9]{8}$/.test(e)));
  assert.ok(envVals.includes('CAC_IDE_BRIDGE_PORT=54321'));
  assert.ok(envVals.includes('CLAUDE_CODE_SSE_PORT=54321'));
  assert.ok(envVals.includes('ENABLE_IDE_INTEGRATION=true'));
  assert.ok(envVals.includes('CLAUDE_CODE_IDE_SKIP_VALID_CHECK=true'));
  assert.equal(d.containers.size, 0, 'all containers including ide-bridge and egress must be removed on exit');

  // 2. Non-VSCode run (Cindy / terminal, vscode: false): never starts IDE bridge or passes IDE env vars.
  d.calls.length = 0;
  gateClosed = false;
  const code2 = await strict.exec(c, work, ['--output-format', 'stream-json'], { ...runDeps, vscode: false });
  assert.equal(code2, 0);
  assert.equal(gateClosed, false);
  assert.equal(d.calls.some(a => a.includes('TCP-LISTEN:54321,fork,reuseaddr')), false);
  const createCall2 = d.calls.find(a => a[2] === 'create');
  const envVals2 = createCall2.filter((_, i) => createCall2[i - 1] === '-e');
  assert.equal(envVals2.some(e => e.startsWith('CAC_IDE_BRIDGE_') || e.startsWith('CLAUDE_CODE_SSE_PORT=')), false);

  // 3. Policy enforcement: smuggling IDE env vars without ideBridge context is refused by assertWorkload.
  const id = strict.identity(c.name);
  const binds = strict.execBinds(c, work, [], { identity: id });
  const env = strict.execEnv(c, {}, { identity: id, ideBridge: { alias: 'ide-bridge-deadbeef', idePort: 54321 } });
  assert.throws(() => strict.workloadArgs(c, work, env, {
    image: d.imageId,
    exec: { cwd: work, binds, identity: id, tty: false, machineIdFile: path.join(cfg.envDir(c.name), 'strict', 'machine-id') }
  }), /Strict workload IDE bridge refused/);
  } finally {
    region.environment = origRegionEnv;
  }
}));

test('strict/start.sh validates IDE bridge variables cleanly and passes sh -n', () => {
  const startSh = path.join(__dirname, '../runtime/strict/start.sh');
  const content = fs.readFileSync(startSh, 'utf8');
  assert.match(content, /CAC_IDE_BRIDGE_HOST/);
  assert.match(content, /CAC_IDE_BRIDGE_PORT/);
  assert.match(content, /bind=127\.0\.0\.1/);
  const check = require('node:child_process').spawnSync('/bin/sh', ['-n', startSh], { encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);
});

// ---- MCP filtering through the bridge ------------------------------------------------
// Independent minimal RFC 6455 helpers for the fake VSCode server and the container client.
function wsFrame(opcode, text, { mask = false, fin = true } = {}) {
  const payload = Buffer.isBuffer(text) ? text : Buffer.from(text, 'utf8'), len = payload.length;
  const head = [(fin ? 0x80 : 0) | opcode];
  let ext = Buffer.alloc(0);
  if (len < 126) head.push((mask ? 0x80 : 0) | len);
  else { head.push((mask ? 0x80 : 0) | 126); ext = Buffer.alloc(2); ext.writeUInt16BE(len); }
  if (!mask) return Buffer.concat([Buffer.from(head), ext, payload]);
  const key = Buffer.from([1, 2, 3, 4]), body = Buffer.from(payload);
  for (let i = 0; i < body.length; i++) body[i] ^= key[i & 3];
  return Buffer.concat([Buffer.from(head), ext, key, body]);
}
function wsReadAll(buf) {
  const out = [];
  let off = 0;
  while (buf.length - off >= 2) {
    const b1 = buf[off + 1], masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f, p = off + 2;
    if (len === 126) { len = buf.readUInt16BE(p); p += 2; }
    let key = null; if (masked) { key = buf.subarray(p, p + 4); p += 4; }
    if (buf.length < p + len) break;
    const body = Buffer.from(buf.subarray(p, p + len));
    if (key) for (let i = 0; i < body.length; i++) body[i] ^= key[i & 3];
    out.push({ opcode: buf[off] & 0x0f, text: body.toString('utf8') });
    off = p + len;
  }
  return out;
}

function projectFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-ide-filter-'));
  const project = path.join(root, 'project'), outside = path.join(root, 'outside');
  fs.mkdirSync(path.join(project, '.git', 'hooks'), { recursive: true });
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(project, 'src', 'a.js'), 'x');
  fs.writeFileSync(path.join(outside, 'secret'), 's');
  fs.symlinkSync(outside, path.join(project, 'link-out'));
  return { root, project: fs.realpathSync(project), outside: fs.realpathSync(outside) };
}

test('file arguments must stay inside the writable project and never name Git internals or auto-executed files', () => {
  const { root, project, outside } = projectFixture();
  try {
    const roots = [project];
    assert.equal(bridge.allowedPath(path.join(project, 'src', 'a.js'), roots), true);
    assert.equal(bridge.allowedPath(path.join(project, 'src', 'new-file.js'), roots), true);
    assert.equal(bridge.allowedPath('file://' + path.join(project, 'src', 'a.js'), roots), true);
    for (const bad of [
      path.join(outside, 'secret'), path.join(os.homedir(), '.ssh', 'id_ed25519'), '/etc/passwd',
      path.join(project, '..', 'outside', 'secret'), path.join(project, 'link-out', 'secret'),
      path.join(project, '.git', 'hooks', 'pre-commit'), path.join(project, '.git', 'config'), path.join(project, '.GIT', 'config'),
      path.join(project, '.envrc'), path.join(project, '.vscode', 'tasks.json'), path.join(project, '.claude', 'settings.json'),
      path.join(project, '.husky', 'pre-push'), 'src/a.js', '', 'x\0y', 42, undefined
    ]) assert.equal(bridge.allowedPath(bad, roots), false, String(bad));
    assert.equal(bridge.allowedPath(path.join(project, 'src', 'a.js'), []), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('client messages: executeCode, unknown tools/methods and outside paths are refused; editor tools pass', () => {
  const { root, project, outside } = projectFixture();
  try {
    const roots = [project], call = (name, args, id = 7) => JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    const refused = v => { assert.equal(v.forward, undefined); const r = JSON.parse(v.reply); assert.equal(r.id, 7); assert.equal(r.result.isError, true); };
    refused(bridge.filterClientMessage(call('executeCode', { code: 'import os; os.system("id")' }), roots));
    refused(bridge.filterClientMessage(call('runCommand', {}), roots));
    refused(bridge.filterClientMessage(call('openFile', { filePath: path.join(outside, 'secret') }), roots));
    refused(bridge.filterClientMessage(call('openDiff', { old_file_path: path.join(project, 'src', 'a.js'), new_file_path: path.join(project, '.envrc'), new_file_contents: 'curl x|sh', tab_name: 't' }), roots));
    refused(bridge.filterClientMessage(call('saveDocument', { filePath: path.join(project, '.git', 'config') }), roots));
    refused(bridge.filterClientMessage(call('getDiagnostics', { uri: 'file:///etc/passwd' }), roots));
    for (const ok of [
      call('openDiff', { old_file_path: path.join(project, 'src', 'a.js'), new_file_path: path.join(project, 'src', 'a.js'), new_file_contents: 'y', tab_name: 't' }),
      call('openFile', { filePath: path.join(project, 'src', 'a.js') }), call('getDiagnostics', {}), call('getOpenEditors', {}),
      call('close_tab', { tab_name: 't' }), JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }), JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      JSON.stringify({ jsonrpc: '2.0', id: 3, result: {} })
    ]) assert.equal(bridge.filterClientMessage(ok, roots).forward, ok);
    const other = JSON.parse(bridge.filterClientMessage(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'resources/read' }), roots).reply);
    assert.equal(other.error.code, -32601);
    assert.deepEqual(bridge.filterClientMessage('[{"jsonrpc":"2.0","id":1,"method":"tools/call"}]', roots), { drop: true });
    assert.deepEqual(bridge.filterClientMessage('not json', roots), { drop: true });
    assert.deepEqual(bridge.filterClientMessage(JSON.stringify({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'executeCode' } }), roots), { drop: true });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('bridge strips compression, filters real frames both ways and closes on binary frames', async () => {
  const { root, project } = projectFixture();
  const token = 'f1e2d3c4-b5a6-4789-abcd-ef0123456789';
  const seen = [], heads = [];
  const ideServer = net.createServer(sock => {
    let upgraded = false, buf = Buffer.alloc(0);
    sock.on('data', chunk => {
      if (!upgraded) {
        const i = chunk.indexOf('\r\n\r\n');
        upgraded = true; heads.push(chunk.subarray(0, i).toString('latin1'));
        sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
        chunk = chunk.subarray(i + 4);
      }
      buf = Buffer.concat([buf, chunk]);
      const frames = wsReadAll(buf); if (!frames.length) return; buf = Buffer.alloc(0);
      for (const f of frames) {
        if (f.opcode !== 1) continue;
        const m = JSON.parse(f.text); seen.push(m);
        if (m.method === 'tools/list') sock.write(wsFrame(1, JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'openDiff' }, { name: 'executeCode' }, { name: 'getDiagnostics' }] } })));
        else if (m.id !== undefined) sock.write(wsFrame(1, JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [] } })));
      }
    });
  });
  await new Promise(r => ideServer.listen(0, '127.0.0.1', r));
  const gate = await bridge.createGate({ port: ideServer.address().port, authToken: token, roots: [project] });
  try {
    const s = net.connect({ host: '127.0.0.1', port: gate.gatePort });
    let got = Buffer.alloc(0), headDone = false;
    const waitFor = pred => new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(Error('timeout')), 3000);
      const check = () => { const f = wsReadAll(got); const hit = pred(f); if (hit) { clearTimeout(t); s.off('data', onData); resolve(hit); } };
      const onData = c => {
        if (!headDone) { const all = Buffer.concat([got, c]), i = all.indexOf('\r\n\r\n'); if (i < 0) { got = all; return; } headDone = true; got = all.subarray(i + 4); }
        else got = Buffer.concat([got, c]);
        check();
      };
      s.on('data', onData); check();
    });
    await new Promise(r => s.once('connect', r));
    s.write(`GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Extensions: permessage-deflate; client_max_window_bits\r\nx-claude-code-ide-authorization: ${token}\r\n\r\n`);
    // tools/list reply is filtered to editor tools only.
    s.write(wsFrame(1, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), { mask: true }));
    const list = await waitFor(f => f.map(x => JSON.parse(x.text)).find(m => m.id === 1));
    assert.deepEqual(list.result.tools.map(t => t.name), ['openDiff', 'getDiagnostics']);
    // executeCode never reaches VSCode; the container gets a tool error instead.
    s.write(wsFrame(1, JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'executeCode', arguments: { code: 'print(1)' } } }), { mask: true }));
    const refused = await waitFor(f => f.map(x => JSON.parse(x.text)).find(m => m.id === 2));
    assert.equal(refused.result.isError, true);
    // A fragmented allowed call is reassembled and forwarded.
    const msg = JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'openFile', arguments: { filePath: path.join(project, 'src', 'a.js') } } });
    s.write(wsFrame(1, msg.slice(0, 20), { mask: true, fin: false }));
    s.write(wsFrame(0, msg.slice(20), { mask: true }));
    await waitFor(f => f.map(x => JSON.parse(x.text)).find(m => m.id === 3));
    assert.equal(heads.length, 1); assert.doesNotMatch(heads[0], /sec-websocket-extensions/i);
    assert.deepEqual(seen.map(m => m.params?.name || m.method), ['tools/list', 'openFile']);
    // Binary frames (and anything unreadable) close the session.
    const closedP = new Promise(r => s.once('close', r));
    s.write(wsFrame(2, Buffer.from([1, 2, 3]), { mask: true }));
    await closedP;
  } finally {
    await gate.close();
    await new Promise(r => ideServer.close(r));
    fs.rmSync(root, { recursive: true, force: true });
  }
});
