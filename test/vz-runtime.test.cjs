'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const cp = require('node:child_process');
const { Readable } = require('node:stream');

const cfg = require('../runtime/config.cjs');
const vz = require('../runtime/vz-runtime.cjs');
const strict = require('../runtime/strict-container.cjs');
const desktop = require('../runtime/desktop.cjs');
const support = require('../runtime/platform/support.cjs');

async function fixture(fn) {
  const prev = process.env.CAC_HOME;
  const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cac-vz-test-'));
  const home = path.join(base, 'cac-home');
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  process.env.CAC_HOME = home;
  try {
    await fn({ base, home });
  } finally {
    const sp = vz.socketPaths();
    if (sp.dir !== vz.vzDir()) fs.rmSync(sp.dir, { recursive: true, force: true });
    if (prev === undefined) delete process.env.CAC_HOME;
    else process.env.CAC_HOME = prev;
    fs.rmSync(base, { recursive: true, force: true });
  }
}

test('Debian download resumes saved bytes across retries and rejects a mismatched range or digest', () => fixture(async () => {
  const partial = path.join(vz.vzDir(), 'base-images', vz.DEBIAN_IMAGE.tarXzName + '.part');
  const response = (statusCode, headers, body) => Object.assign(Readable.from(body), { statusCode, headers });
  const ranges = [];
  const progress = [];
  const replies = [
    () => response(200, { 'content-length': '10' }, ['abc']),
    () => response(206, { 'content-range': 'bytes 1-4/10' }, ['nope']),
    () => response(206, { 'content-range': 'bytes 3-5/10' }, ['def']),
    () => response(206, { 'content-range': 'bytes 6-9/10' }, ['ghij'])
  ];
  const deps = {
    mirrors: [{ name: 'fixture', url: 'https://example.invalid/image' }],
    request: async (_url, _signal, headers) => {
      ranges.push(headers.Range);
      return replies.shift()();
    },
    onProgress: event => progress.push(event.received)
  };
  await assert.rejects(vz.downloadBaseImage(deps), /尚未下载完整/);
  assert.equal(fs.readFileSync(partial, 'utf8'), 'abc');
  assert.equal(fs.statSync(partial).mode & 0o077, 0);
  await assert.rejects(vz.downloadBaseImage(deps), /断点响应与已下载范围不一致/);
  assert.equal(fs.readFileSync(partial, 'utf8'), 'abc');
  await assert.rejects(vz.downloadBaseImage(deps), /尚未下载完整/);
  assert.equal(fs.readFileSync(partial, 'utf8'), 'abcdef');
  await assert.rejects(vz.downloadBaseImage(deps), /SHA-512 校验不匹配/);
  assert.deepEqual(ranges, [undefined, 'bytes=3-', 'bytes=3-', 'bytes=6-']);
  assert.ok(progress.includes(6));
  assert.equal(fs.existsSync(partial), false);
  assert.equal(fs.existsSync(partial.slice(0, -5)), false);
}));

test('Debian download replaces the partial file if the server only supplies the full image', () => fixture(async () => {
  const partial = path.join(vz.vzDir(), 'base-images', vz.DEBIAN_IMAGE.tarXzName + '.part');
  const ranges = [];
  const deps = {
    mirrors: [{ name: 'fixture', url: 'https://example.invalid/image' }],
    request: async (_url, _signal, headers) => {
      ranges.push(headers.Range);
      const first = ranges.length === 1;
      const rejectedRange = ranges.length === 2;
      return Object.assign(Readable.from(rejectedRange ? [] : [first ? 'old-prefix' : 'new']), {
        statusCode: rejectedRange ? 416 : 200,
        headers: rejectedRange ? { 'content-range': 'bytes */20' } : { 'content-length': '20' }
      });
    },
    onProgress: () => {}
  };
  await assert.rejects(vz.downloadBaseImage(deps), /尚未下载完整/);
  await assert.rejects(vz.downloadBaseImage(deps), /尚未下载完整/);
  assert.deepEqual(ranges, [undefined, 'bytes=10-', undefined]);
  assert.equal(fs.readFileSync(partial, 'utf8'), 'new');
}));

test('socketPaths stays under macOS UNIX_PATH_MAX even with a long CAC_HOME', () => fixture(async ({ base }) => {
  const longHome = path.join(base, 'a'.repeat(50), 'b'.repeat(50), 'cac');
  fs.mkdirSync(longHome, { recursive: true, mode: 0o700 });
  const prev = process.env.CAC_HOME;
  process.env.CAC_HOME = longHome;
  try {
    const sp = vz.socketPaths();
    assert.ok(Buffer.byteLength(sp.controlSocketPath) <= 96, `control socket too long: ${sp.controlSocketPath}`);
    assert.ok(Buffer.byteLength(sp.dockerSocketPath) <= 96, `docker socket too long: ${sp.dockerSocketPath}`);
  } finally {
    process.env.CAC_HOME = prev;
  }
}));

test('settings clamp safely, cloud-init embeds guest vsock agent, and importBaseImage fails closed', () => fixture(async ({ base }) => {
  const def = vz.readSettings();
  assert.equal(def.schema, 1);
  assert.ok(def.memoryGiB >= 1 && def.memoryGiB <= 8);
  assert.equal(def.idleTimeoutSeconds, 600);

  const updated = vz.writeSettings({ memoryGiB: 999, cpus: 0, diskGiB: 4, idleTimeoutSeconds: 10 });
  assert.ok(updated.memoryGiB <= 8);
  assert.equal(updated.cpus, 1);
  assert.equal(updated.diskGiB, 8);
  assert.equal(updated.idleTimeoutSeconds, 60);

  const neverIdle = vz.writeSettings({ idleTimeoutSeconds: 0 });
  assert.equal(neverIdle.idleTimeoutSeconds, 0);

  const seedDir = path.join(base, 'seed');
  vz.buildCloudInitFiles(seedDir);
  const meta = fs.readFileSync(path.join(seedDir, 'meta-data'), 'utf8');
  const user = fs.readFileSync(path.join(seedDir, 'user-data'), 'utf8');
  assert.match(meta, /instance-id: cccare-vz-/);
  assert.match(user, /cccare-vz-agent\.py/);
  assert.match(user, /VSOCK-LISTEN:2375/);
  assert.match(user, /cccare-virtiofs\.service/);
  assert.match(user, /cccare-static/);
  assert.match(user, /docker build .*cccare-strict:6/);
  assert.match(user, /systemctl poweroff/);
  assert.match(vz.GUEST_AGENT_PY, /def mount_slot/);
  assert.match(vz.GUEST_AGENT_PY, /def umount_slot/);

  // importBaseImage refuses symlinks and wrong bytes without creating any files
  const badFile = path.join(base, 'fake.tar.xz');
  fs.writeFileSync(badFile, 'not a debian image');
  assert.throws(() => vz.importBaseImage(badFile), /SHA-512/);
  const linkFile = path.join(base, 'link.tar.xz');
  fs.symlinkSync(badFile, linkFile);
  assert.throws(() => vz.importBaseImage(linkFile), /符号链接/);
  assert.equal(vz.status({ helperBinary: null }).baseImageReady, false);
}));

test('port revocation attempts both endpoints and reports each failure',async()=>{
 const events=[];
 const result=await vz.revokePort(18443,{controlRequest:request=>{
  events.push(request.op);
  if(request.op==='guest_rpc')throw Error('guest socket unavailable');
  return {ok:true};
 }});
 assert.deepEqual(events,['guest_rpc','revoke_port']);
 assert.deepEqual(result,{revoked:false,hostPort:18443,guestRevoked:false,hostRevoked:true});
 const rejected=await vz.revokePort(18443,{controlRequest:request=>({ok:request.op==='guest_rpc'})});
 assert.deepEqual(rejected,{revoked:false,hostPort:18443,guestRevoked:true,hostRevoked:false});
 const malformed=await vz.revokePort(18443,{controlRequest:request=>request.op==='guest_rpc'?{ok:true,raw:''}:{ok:true}});
 assert.equal(malformed.guestRevoked,false);
 assert.equal(malformed.revoked,false);
});

test('controlRequest, allowPort, and revokePort work over a real Unix domain socket', () => fixture(async ({ base }) => {
  const sockPath = path.join(base, 'ctrl.sock');
  const seen = [];
  const srv = net.createServer(conn => {
    let buf = '';
    conn.on('data', chunk => {
      buf += chunk.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      const req = JSON.parse(buf.slice(0, nl));
      seen.push(req);
      if (req.op === 'allow_port') conn.end(JSON.stringify({ ok: true, vsockPort: req.hostPort }) + '\n');
      else if (req.op === 'guest_rpc') {
        if (req.payload.op === 'open' && req.payload.port === 18444 && seen.filter(x => x.op === 'guest_rpc' && x.payload.port === 18444).length === 1) {
          conn.end(JSON.stringify({ ok: false, error: '[Errno 98] Address already in use' }) + '\n');
        } else {
          conn.end(JSON.stringify({ ok: true, port: req.payload.port }) + '\n');
        }
      }
      else conn.end(JSON.stringify({ ok: true }) + '\n');
    });
  });
  await new Promise(r => srv.listen(sockPath, r));
  try {
    const sp = { dir: base, controlSocketPath: sockPath, dockerSocketPath: path.join(base, 'docker.sock') };
    const opened = await vz.allowPort(18443, { socketPaths: sp });
    assert.deepEqual(opened, { hostPort: 18443, vsockPort: 18443 });
    assert.deepEqual(seen.map(x => x.op), ['allow_port', 'guest_rpc']);
    assert.deepEqual(seen[1].payload, { op: 'open', port: 18443 });

    assert.deepEqual(await vz.revokePort(18443, { socketPaths: sp }), { revoked: true, hostPort: 18443, guestRevoked: true, hostRevoked: true });
    assert.deepEqual(seen.slice(2).map(x => x.op).sort(), ['guest_rpc', 'revoke_port']);
    assert.deepEqual(seen[2].payload, { op: 'close', port: 18443 });

    // bindSlot and releaseSlot round-trip cleanly over Unix control socket
    const mp = await vz.bindSlot(0, base, false, { socketPaths: sp });
    assert.equal(mp, '/mnt/cccare-slots/s0');
    assert.deepEqual(seen.slice(4).map(x => x.op), ['set_slot', 'guest_rpc']);
    assert.deepEqual(seen[5].payload, { op: 'mount_slot', slot: 0 });

    const rel = await vz.releaseSlot(0, { socketPaths: sp });
    assert.equal(rel.released, true);
    assert.deepEqual(seen.slice(6).map(x => x.op), ['guest_rpc', 'clear_slot']);
    assert.deepEqual(seen[6].payload, { op: 'umount_slot', slot: 0 });

    // Transient EADDRINUSE right after close_port retries cleanly and succeeds
    const reopened = await vz.allowPort(18444, { socketPaths: sp, retryDelayMs: 5 });
    assert.deepEqual(reopened, { hostPort: 18444, vsockPort: 18444 });
    assert.equal(seen.filter(x => x.op === 'guest_rpc' && x.payload.port === 18444).length, 2);
  } finally {
    await new Promise(r => srv.close(r));
  }
}));

test('migrateEnvironmentToEmbeddedVZ requires target VM & image ready, preserves identity/.credentials.json, and refuses active sessions', () => fixture(async () => {
  const c = cfg.create('vzenv', {
    expectedNode: 'us-node',
    expectedCountry: 'US',
    region: { mode: 'exit-ip', language: 'en-US' }
  });
  // Native env is refused
  assert.throws(() => vz.migrateEnvironmentToEmbeddedVZ(c.name, { withLock: f => f() }), /隔离容器模式/);

  strict.setBackend(c.name, 'container', { withLock: f => f() });
  const idBefore = strict.identity(c.name, { withLock: f => f() });
  const credsPath = path.join(c.configDir, '.credentials.json');
  fs.mkdirSync(c.configDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(credsPath, JSON.stringify({ claudeAiOauth: { accessToken: 'tok-keep' } }), { mode: 0o600 });

  // Simulate previous OrbStack binding
  const statePath = path.join(cfg.envDir(c.name), 'strict', 'state.json');
  cfg.writeJSON(statePath, { schema: 1, environment: c.name, contexts: ['orbstack'], sessions: [] });

  // Target VM NOT prepared -> fail closed, leave OrbStack binding untouched
  assert.throws(() => vz.migrateEnvironmentToEmbeddedVZ(c.name, {
    candidates: [],
    vzStatus: () => ({ supported: true, available: true, prepared: false, running: false })
  }), /尚未准备/);
  assert.deepEqual(strict.state(c.name).contexts, ['orbstack']);

  // Target VM prepared, but image receipt missing -> fail closed, leave OrbStack binding untouched
  const preparedIdleVz = () => ({ supported: true, available: true, prepared: true, running: false, uname: '6.12.22-arm64' });
  assert.throws(() => vz.migrateEnvironmentToEmbeddedVZ(c.name, {
    candidates: [],
    vzStatus: preparedIdleVz
  }), /容器镜像尚未核对/);
  assert.deepEqual(strict.state(c.name).contexts, ['orbstack']);

  // Now target VM & image receipt are both verified ready -> migration succeeds losslessly
  strict.writeEmbeddedVzImageReceipt('sha256:' + 'e'.repeat(64));
  const migrated = vz.migrateEnvironmentToEmbeddedVZ(c.name, {
    candidates: [],
    vzStatus: preparedIdleVz
  });
  assert.equal(migrated.context, 'embedded-vz');
  assert.deepEqual(migrated.previousContexts, ['orbstack']);
  assert.equal(migrated.identityPreserved, true);
  assert.equal(migrated.loginPreserved, true);

  // Verify identity.json & .credentials.json are completely untouched
  const idAfter = strict.identity(c.name, { withLock: f => f() });
  assert.deepEqual(idAfter, idBefore);
  assert.equal(JSON.parse(fs.readFileSync(credsPath, 'utf8')).claudeAiOauth.accessToken, 'tok-keep');
  assert.deepEqual(strict.state(c.name).contexts, ['embedded-vz']);
}));

test('idle hibernated embedded-vz never breaks sessionStatus/stop for self or OrbStack envs, and fails closed on stale records', () => fixture(async () => {
  const cOrb = cfg.create('orbenv', {
    expectedNode: 'us-node',
    expectedCountry: 'US',
    region: { mode: 'exit-ip', language: 'en-US' }
  });
  const cVz = cfg.create('vzidle', {
    expectedNode: 'us-node',
    expectedCountry: 'US',
    guardPort: 18082,
    upstream: 'http://127.0.0.1:18083',
    region: { mode: 'exit-ip', language: 'en-US' }
  });
  strict.setBackend(cOrb.name, 'container', { withLock: f => f() });
  strict.setBackend(cVz.name, 'container', { withLock: f => f() });

  cfg.writeJSON(path.join(cfg.envDir(cOrb.name), 'strict', 'state.json'), {
    schema: 1, environment: cOrb.name, contexts: ['orbstack'], sessions: []
  });
  cfg.writeJSON(path.join(cfg.envDir(cVz.name), 'strict', 'state.json'), {
    schema: 1, environment: cVz.name, contexts: ['embedded-vz'], sessions: []
  });

  const idleDeps = {
    candidates: [],
    vzStatus: () => ({ supported: true, available: true, prepared: true, running: false, uname: '6.12.22-arm64' }),
    execFileSync: () => { throw Error('should never invoke docker on idle embedded-vz'); }
  };

  // Neither OrbStack env nor idle embedded-vz env crashes or invokes docker when VM is hibernated
  assert.deepEqual(strict.sessionStatus(cOrb.name, idleDeps), []);
  assert.deepEqual(strict.sessionStatus(cVz.name, idleDeps), []);
  assert.equal(strict.stop(cOrb.name, { ...idleDeps, withLock: f => f() }).stopped, true);

  // If an embedded-vz session record was left behind while VM is hibernated -> fail-closed unknown blocker (no crash!)
  const wName = strict.names(cVz.name).workPrefix + 'deadbeef';
  cfg.writeJSON(path.join(cfg.envDir(cVz.name), 'strict', 'state.json'), {
    schema: 1, environment: cVz.name, contexts: ['embedded-vz'],
    sessions: [{ context: 'embedded-vz', name: wName }]
  });
  const blockers = strict.sessionStatus(cVz.name, idleDeps);
  assert.equal(blockers.length, 1);
  assert.equal(blockers[0].kind, 'unknown');
  assert.equal(blockers[0].action, 'strict-stop');
  assert.match(blockers[0].reason, /已休眠/);
  const inspected = require('../runtime/environment-sessions.cjs').inspect(cVz.name, {
    leases: [],
    processes: [],
    serviceInfo: () => ({ loaded: false, running: false, pid: null }),
    strictSessions: () => blockers
  });
  assert.equal(inspected.sessions[0].kind, 'unknown');
  assert.equal(inspected.sessions[0].action, 'strict-stop');
  assert.throws(() => strict.stop(cVz.name, { ...idleDeps, withLock: f => f() }), /已休眠/);
  assert.throws(() => strict.deletionPlan(cVz.name, idleDeps), /已休眠/);
}));

test('prepare() stages onto a new disk, preserves existing disk on failure, refuses active sessions, and backs up old disk on success', () => fixture(async ({ base }) => {
  const helper = path.join(base, 'fake-vz-helper');
  fs.writeFileSync(helper, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const vzRoot = vz.vzDir();
  fs.mkdirSync(vzRoot, { recursive: true, mode: 0o700 });

  // Seed an existing working disk + EFI + vm.json + strict-images/embedded-vz.json
  const liveDisk = path.join(vzRoot, 'disk.raw');
  const liveEfi = path.join(vzRoot, 'efi-vars.fd');
  const liveReceipt = path.join(vzRoot, 'vm.json');
  const oldImgId = 'sha256:' + 'a'.repeat(64);
  fs.writeFileSync(liveDisk, 'EXISTING-LIVE-DISK-WITH-VOLUMES', { mode: 0o600 });
  fs.writeFileSync(liveEfi, 'EXISTING-EFI', { mode: 0o600 });
  cfg.atomic(liveReceipt, JSON.stringify({ schema: 1, imageRelease: vz.DEBIAN_IMAGE.release, recipeHash: vz.bootstrapRecipeHash(), uname: '6.12.0-old', imageId: oldImgId }), 0o600);
  strict.writeEmbeddedVzImageReceipt(oldImgId);

  const stubHelper = {
    helperBinary: helper,
    execFileSync: (bin, args) => {
      if (args[0] === 'check') return JSON.stringify({ available: true, maxCPU: 8, maxMemory: 16 * 1024 ** 3 });
      return '';
    },
    downloadBaseImage: async () => ({ ready: true, format: 'raw', path: path.join(base, 'base.raw') }),
    extractBaseDisk: (_b, targetRaw) => { fs.writeFileSync(targetRaw, 'NEW-STAGED-DISK-BYTES', { mode: 0o600 }); },
    createSeedIso: (_dir, outIso) => { fs.writeFileSync(outIso, 'ISO', { mode: 0o600 }); }
  };

  // 1. Refuse immediately if active containers exist
  await assert.rejects(
    () => vz.prepare({
      ...stubHelper,
      checkActiveContainers: async () => ({ active: true, count: 1, reason: '内置虚拟机当前仍有运行中的隔离容器' })
    }),
    /仍有运行中的隔离容器/
  );
  assert.equal(fs.readFileSync(liveDisk, 'utf8'), 'EXISTING-LIVE-DISK-WITH-VOLUMES');

  // 2. If staging air-gap verification fails, existing disk.raw / efi-vars.fd / vm.json / image receipt stay 100% intact!
  const fakeChild = (code = 0) => {
    const ee = new (require('node:events'))();
    ee.stderr = new (require('node:events'))();
    ee.unref = () => {};
    ee.kill = () => {};
    setImmediate(() => ee.emit('exit', code));
    return ee;
  };
  await assert.rejects(
    () => vz.prepare({
      ...stubHelper,
      checkActiveContainers: async () => ({ active: false, count: 0, reason: '' }),
      spawn: () => fakeChild(0),
      waitForGuestReady: async () => ({ ok: true, dockerReady: true, uname: '6.12.22-arm64' }),
      verifyStagedImage: async () => { throw Error('新系统盘缺少隔离基础镜像 cccare-strict:6'); }
    }),
    /缺少隔离基础镜像/
  );
  assert.equal(fs.readFileSync(liveDisk, 'utf8'), 'EXISTING-LIVE-DISK-WITH-VOLUMES');
  assert.equal(fs.readFileSync(liveEfi, 'utf8'), 'EXISTING-EFI');
  assert.equal(cfg.readJSON(liveReceipt).uname, '6.12.0-old');
  assert.equal(strict.embeddedVzReady({ ...stubHelper, probeLive: false }).imageId, oldImgId);

  // 3. If post-swap ensureRunning fails, auto-rollback restores disk + EFI + vm.json + image receipt together!
  const badImgId = 'sha256:' + 'b'.repeat(64);
  await assert.rejects(
    () => vz.prepare({
      ...stubHelper,
      checkActiveContainers: async () => ({ active: false, count: 0, reason: '' }),
      spawn: () => fakeChild(0),
      waitForGuestReady: async () => ({ ok: true, dockerReady: true, uname: '6.12.22-arm64' }),
      verifyStagedImage: async () => badImgId,
      ensureRunning: async () => { throw Error('post-swap start failed'); }
    }),
    /post-swap start failed/
  );
  assert.equal(fs.readFileSync(liveDisk, 'utf8'), 'EXISTING-LIVE-DISK-WITH-VOLUMES');
  assert.equal(cfg.readJSON(liveReceipt).uname, '6.12.0-old');
  assert.equal(strict.embeddedVzReady({ ...stubHelper, probeLive: false }).imageId, oldImgId);

  // 4. When staging bootstrap + air-gap verify succeed, old disk & image receipt are backed up and manual rollback restores BOTH!
  const newImgId = 'sha256:' + 'f'.repeat(64);
  const progress = [];
  await vz.prepare({
    ...stubHelper,
    checkActiveContainers: async () => ({ active: false, count: 0, reason: '' }),
    spawn: (_bin, args) => {
      if (args.includes('--allow-bootstrap-nat')) {
        const config = cfg.readJSON(args[2]);
        fs.writeFileSync(config.consoleLogPath, 'CCCARE_VZ_BOOTSTRAP_IMAGE\nStep 2/9 : RUN apt-get install -y git\n');
      }
      return fakeChild(0);
    },
    onProgress: event => progress.push(event),
    waitForGuestReady: async () => ({ ok: true, dockerReady: true, uname: '6.12.22-arm64' }),
    verifyStagedImage: async () => newImgId,
    skipFinalStart: true
  });
  assert.equal(fs.readFileSync(liveDisk, 'utf8'), 'NEW-STAGED-DISK-BYTES');
  assert.ok(progress.some(event => event.stage === 'bootstrap' && event.detail.includes('2/9')));
  assert.match(fs.readFileSync(path.join(vzRoot, 'bootstrap-console.log'), 'utf8'), /Step 2\/9/);
  assert.equal(fs.readFileSync(path.join(vzRoot, 'disk.prev.raw'), 'utf8'), 'EXISTING-LIVE-DISK-WITH-VOLUMES');
  assert.equal(vz.status({ ...stubHelper, probeLive: false }).hasPreviousBackup, true);
  assert.equal(strict.embeddedVzReady({ ...stubHelper, probeLive: false }).imageId, newImgId);

  await vz.rollbackPreparedDisk({ ...stubHelper, checkActiveContainers: async () => ({ active: false, count: 0, reason: '' }) });
  assert.equal(fs.readFileSync(liveDisk, 'utf8'), 'EXISTING-LIVE-DISK-WITH-VOLUMES');
  assert.equal(cfg.readJSON(liveReceipt).uname, '6.12.0-old');
  assert.equal(strict.embeddedVzReady({ ...stubHelper, probeLive: false }).imageId, oldImgId);
}));

test('hasActiveContainers fails closed when running VM Docker returns 503, and concurrent ensureRunning spawns helper only once', () => fixture(async ({ base }) => {
  const vzRoot = vz.vzDir();
  fs.mkdirSync(vzRoot, { recursive: true, mode: 0o700 });
  const sockDir = fs.mkdtempSync(path.join('/tmp', 'cac-vz-503-'));
  const ctrlSock = path.join(sockDir, 'c.sock');
  const dockerSock = path.join(sockDir, 'd.sock');
  const sp = { dir: sockDir, controlSocketPath: ctrlSock, dockerSocketPath: dockerSock };

  const http = require('node:http');
  const srv503 = http.createServer((_req, res) => { res.writeHead(503); res.end('daemon busy'); });
  await new Promise(r => srv503.listen(dockerSock, r));
  try {
    // Live PID + Docker 503 must fail closed (never treated as 0 active containers!)
    fs.writeFileSync(path.join(vzRoot, 'vz.pid'), `${process.pid}\n`, { mode: 0o600 });
    const check = await vz.hasActiveContainers({ socketPaths: sp });
    assert.equal(check.active, true);
    assert.equal(check.unknown, true);
    assert.match(check.reason, /HTTP 503/);
  } finally {
    await new Promise(r => srv503.close(r));
    try { fs.unlinkSync(path.join(vzRoot, 'vz.pid')); } catch {}
    try { fs.unlinkSync(dockerSock); } catch {}
  }

  // Concurrent ensureRunning() wakeups must serialize via start.lock and spawn VZHelper exactly once
  const helper = path.join(base, 'fake-vz-helper2');
  fs.writeFileSync(helper, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(vzRoot, 'disk.raw'), 'DISK', { mode: 0o600 });
  cfg.atomic(path.join(vzRoot, 'vm.json'), JSON.stringify({ schema: 1, imageRelease: vz.DEBIAN_IMAGE.release, recipeHash: vz.bootstrapRecipeHash(), uname: '6.12.95-arm64' }), 0o600);

  let spawns = 0;
  let ctrlSrv = null;
  const startMockControl = () => new Promise(resolve => {
    ctrlSrv = net.createServer(conn => {
      let buf = '';
      conn.on('data', chunk => {
        buf += chunk.toString('utf8');
        if (!buf.includes('\n')) return;
        const req = JSON.parse(buf.slice(0, buf.indexOf('\n')));
        if (req.op === 'status') conn.end(JSON.stringify({ ok: true, state: 'running', bootstrapNat: false }) + '\n');
        else conn.end(JSON.stringify({ ok: true, dockerReady: true, uname: '6.12.95-arm64' }) + '\n');
      });
    });
    ctrlSrv.listen(ctrlSock, resolve);
  });

  try {
    const sharedDeps = {
      helperBinary: helper,
      socketPaths: sp,
      execFileSync: (_b, args) => args[0] === 'check' ? JSON.stringify({ available: true, maxCPU: 8, maxMemory: 16 * 1024 ** 3 }) : '',
      spawn: () => {
        spawns++;
        const ee = new (require('node:events'))();
        ee.pid = process.pid;
        ee.unref = () => {};
        setTimeout(async () => {
          fs.writeFileSync(path.join(vzRoot, 'vz.pid'), `${process.pid}\n`, { mode: 0o600 });
          fs.writeFileSync(dockerSock, '');
          await startMockControl();
        }, 120);
        return ee;
      }
    };

    const [r1, r2] = await Promise.all([vz.ensureRunning(sharedDeps), vz.ensureRunning(sharedDeps)]);
    assert.equal(spawns, 1, 'concurrent wakeups must spawn VZHelper only once');
    assert.equal(r1.pid, process.pid);
    assert.equal(r2.pid, process.pid);
  } finally {
    if (ctrlSrv) await new Promise(r => ctrlSrv.close(r));
    fs.rmSync(sockDir, { recursive: true, force: true });
  }
}));

test('strict-container status recognizes idle prepared embedded-vz without waking VM and routes platform/desktop/CLI actions', () => fixture(async () => {
  const imageId = 'sha256:' + 'd'.repeat(64);
  cfg.writeJSON(path.join(cfg.home(), 'strict-images', 'embedded-vz.json'), {
    schema: 1,
    context: 'embedded-vz',
    imageId,
    recipeHash: strict.recipeHash()
  });

  const st = strict.status({
    candidates: [],
    vzStatus: () => ({
      supported: true,
      available: true,
      prepared: true,
      running: false,
      uname: '6.12.22-arm64'
    })
  });
  assert.equal(st.available, true);
  assert.equal(st.context, 'embedded-vz');
  assert.equal(st.idle, true);
  assert.equal(st.verified, true);
  assert.equal(st.imageReady, true);
  assert.equal(st.imageId, imageId);
  assert.match(st.runtimeVersion, /6\.12\.22-arm64/);

  // Platform table & desktop actions
  assert.equal(support.featureOf('vz-status'), 'strictContainer');
  assert.equal(support.featureOf('vz-prepare'), 'strictContainer');
  assert.equal(support.featureOf('vz-migrate-env'), 'strictContainer');

  const dStatus = await desktop.main('vz-status');
  assert.equal(typeof dStatus.supported, 'boolean');
  assert.equal(dStatus.imageRelease, vz.DEBIAN_IMAGE.release);

  const dSettings = await desktop.main('vz-settings-set', JSON.stringify({ memoryGiB: 4, idleTimeoutSeconds: 1800 }));
  assert.equal(dSettings.memoryGiB, 4);
  assert.equal(dSettings.idleTimeoutSeconds, 1800);

  // CLI end-to-end
  const cli = path.join(__dirname, '..', 'bin', 'cac.cjs');
  const out = JSON.parse(cp.execFileSync(process.execPath, [cli, 'strict', 'vz', 'settings', '--memory', '2', '--idle', '600'], {
    encoding: 'utf8',
    env: { ...process.env, CAC_HOME: cfg.home() }
  }));
  assert.equal(out.memoryGiB, 2);
  assert.equal(out.idleTimeoutSeconds, 600);

  const strictSt = await desktop.main('strict-status');
  assert.equal(typeof strictSt.vzStorage, 'object');
  assert.equal(Number.isInteger(strictSt.vzStorage.diskBytes) && strictSt.vzStorage.diskBytes >= 0, true);
  assert.equal(Number.isInteger(strictSt.vzStorage.baseImageBytes) && strictSt.vzStorage.baseImageBytes >= 0, true);
  assert.equal(Number.isInteger(strictSt.vzStorage.totalBytes) && strictSt.vzStorage.totalBytes >= 0, true);
}));

test('outdated-recipe VM with leftover sessions can still be woken and cleared by stop without unblocking normal launch', () => fixture(async ({ base }) => {
  const vzRoot = vz.vzDir();
  fs.mkdirSync(vzRoot, { recursive: true, mode: 0o700 });
  const helper = path.join(base, 'fake-helper-outdated');
  fs.writeFileSync(helper, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(vzRoot, 'disk.raw'), 'OLD-DISK', { mode: 0o600 });
  cfg.atomic(path.join(vzRoot, 'vm.json'), JSON.stringify({
    schema: 1,
    imageRelease: vz.DEBIAN_IMAGE.release,
    recipeHash: '0'.repeat(64),
    uname: '6.12.0-old'
  }), 0o600);

  const c = cfg.create('vzoutdated', { expectedNode: 'us-node', expectedCountry: 'US' });
  strict.setBackend(c.name, 'container', { withLock: f => f() });
  const wName = strict.names(c.name).workPrefix + '12345678';
  cfg.writeJSON(path.join(cfg.envDir(c.name), 'strict', 'state.json'), {
    schema: 1, environment: c.name, contexts: ['embedded-vz'],
    sessions: [{ context: 'embedded-vz', name: wName }]
  });

  const outdatedSleeping = {
    candidates: [],
    vzStatus: () => ({ supported: true, available: true, prepared: false, needsRebuild: true, running: false, uname: '6.12.0-old' })
  };

  // Normal status() MUST still treat outdated VM as unavailable (never used for launches)
  assert.equal(strict.status(outdatedSleeping).available, false);
  await assert.rejects(() => vz.ensureRunning({
    helperBinary: helper,
    execFileSync: (_b, args) => args[0] === 'check' ? JSON.stringify({ available: true, maxCPU: 8, maxMemory: 16 * 1024 ** 3 }) : ''
  }), /需要更新/);

  // Maintenance inspection still recognizes the hibernated outdated VM and exposes action: 'strict-stop'
  const blockers = strict.sessionStatus(c.name, outdatedSleeping);
  assert.equal(blockers.length, 1);
  assert.equal(blockers[0].kind, 'unknown');
  assert.equal(blockers[0].action, 'strict-stop');

  // wakeEmbeddedVzForEnv wakes the outdated VM explicitly with allowOutdatedRecipe: true
  let wokeArgs = null;
  const wakeRes = await strict.wakeEmbeddedVzForEnv(c.name, {
    ...outdatedSleeping,
    vzEnsureRunning: async d => { wokeArgs = d; }
  });
  assert.equal(wakeRes.woke, true);
  assert.equal(wokeArgs?.allowOutdatedRecipe, true);

  // Once awake, strict.stop() clears leftover sessions cleanly even while needsRebuild === true
  const stopRes = strict.stop(c.name, {
    candidates: [],
    withLock: f => f(),
    vzStatus: () => ({ supported: true, available: true, prepared: false, needsRebuild: true, running: true, uname: '6.12.0-old' }),
    execFileSync: (_bin, args) => {
      if (args.includes('inspect')) {
        const err = Error('No such container');
        err.status = 1;
        err.stderr = 'Error: No such container';
        throw err;
      }
      return '';
    }
  });
  assert.equal(stopRes.stopped, true);
  assert.deepEqual(strict.state(c.name).sessions, []);
}));

test('SIGTERM during prepare() verify stage terminates the verify helper and cleans staging directories', () => fixture(async ({ base }) => {
  const vzRoot = vz.vzDir();
  fs.mkdirSync(vzRoot, { recursive: true, mode: 0o700 });
  const helper = path.join(base, 'fake-verify-helper');
  const pidMarker = path.join(base, 'verify-child.pid');
  // Bootstrap exits immediately (0); verify writes its PID and sleeps long enough to receive SIGTERM.
  fs.writeFileSync(helper, `#!/bin/sh
for a in "$@"; do
  if [ "$a" = "--allow-bootstrap-nat" ]; then exit 0; fi
done
echo $$ > "${pidMarker}"
exec "${process.execPath}" -e "setTimeout(()=>{}, 60000)"
`, { mode: 0o755 });

  let verifyStageSeen = false;
  let stageSockDirSeen = null;
  const prepPromise = vz.prepare({
    helperBinary: helper,
    execFileSync: (_b, args) => args[0] === 'check' ? JSON.stringify({ available: true, maxCPU: 8, maxMemory: 16 * 1024 ** 3 }) : '',
    checkActiveContainers: async () => ({ active: false, count: 0, reason: '' }),
    downloadBaseImage: async () => ({ ready: true, format: 'raw', path: path.join(base, 'base.raw') }),
    extractBaseDisk: (_b, targetRaw) => { fs.writeFileSync(targetRaw, 'STAGED', { mode: 0o600 }); },
    createSeedIso: (_dir, outIso) => { fs.writeFileSync(outIso, 'ISO', { mode: 0o600 }); },
    onProgress: ev => { if (ev.stage === 'verify') verifyStageSeen = true; },
    waitForGuestReady: async d => {
      stageSockDirSeen = d.socketPaths?.dir || null;
      // Wait for real verify helper child to write its PID, then simulate SIGTERM from UI cancel
      for (let i = 0; i < 60 && !fs.existsSync(pidMarker); i++) await new Promise(r => setTimeout(r, 50));
      process.emit('SIGTERM');
      return new Promise((_, reject) => {
        if (d.signal?.aborted) return reject(Error('内置虚拟机准备已取消'));
        d.signal?.addEventListener('abort', () => reject(Error('内置虚拟机准备已取消')), { once: true });
      });
    }
  });

  await assert.rejects(prepPromise, /已取消/);
  assert.equal(verifyStageSeen, true);
  assert.equal(fs.existsSync(pidMarker), true);
  const childPid = Number(fs.readFileSync(pidMarker, 'utf8').trim());
  assert.ok(Number.isInteger(childPid) && childPid > 0);
  // Wait briefly for OS to reap terminated helper
  let alive = true;
  for (let i = 0; i < 30; i++) {
    try { process.kill(childPid, 0); await new Promise(r => setTimeout(r, 50)); }
    catch { alive = false; break; }
  }
  assert.equal(alive, false, 'verify helper process must be terminated on SIGTERM');
  assert.equal(fs.readdirSync(vzRoot).some(n => n.startsWith('.prepare-')), false, 'staging dir must be removed');
  assert.equal(fs.existsSync(path.join(vzRoot, 'prepare.lock')), false, 'prepare lock must be removed');
  if (stageSockDirSeen) assert.equal(fs.existsSync(stageSockDirSeen), false, 'staging socket dir must be removed');
}));

test('SIGTERM during final pre-swap check aborts without replacing disk, while completed prepare emits commit stage', () => fixture(async ({ base }) => {
  const { EventEmitter } = require('node:events');
  const vzRoot = vz.vzDir();
  fs.mkdirSync(vzRoot, { recursive: true, mode: 0o700 });
  const disk = path.join(vzRoot, 'disk.raw');
  const prevDisk = path.join(vzRoot, 'disk.prev.raw');
  const efi = path.join(vzRoot, 'efi-vars.fd');
  const receiptFile = path.join(vzRoot, 'vm.json');
  fs.writeFileSync(disk, 'OLD_DISK', { mode: 0o600 });
  fs.writeFileSync(efi, 'OLD_EFI', { mode: 0o600 });
  fs.writeFileSync(receiptFile, JSON.stringify({
    schema: 1,
    imageRelease: vz.DEBIAN_IMAGE.release,
    recipeHash: vz.bootstrapRecipeHash(),
    diskGiB: 16
  }), { mode: 0o600 });
  const helper = path.join(base, 'fake-helper');
  fs.writeFileSync(helper, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

  const makeFakeSpawn = () => () => {
    const ch = new EventEmitter();
    ch.stderr = new EventEmitter();
    ch.kill = () => {};
    setImmediate(() => ch.emit('exit', 0));
    return ch;
  };

  let activeCalls = 0;
  const cancelledEvents = [];
  await assert.rejects(vz.prepare({
    helperBinary: helper,
    spawn: makeFakeSpawn(),
    execFileSync: (_b, args) => args[0] === 'check' ? JSON.stringify({ available: true, maxCPU: 8, maxMemory: 16 * 1024 ** 3 }) : '',
    checkActiveContainers: async () => {
      activeCalls++;
      if (activeCalls === 2) process.emit('SIGTERM');
      return { active: false, count: 0, reason: '' };
    },
    downloadBaseImage: async () => ({ ready: true, format: 'raw', path: path.join(base, 'base.raw') }),
    extractBaseDisk: (_b, targetRaw) => { fs.writeFileSync(targetRaw, 'NEW_DISK', { mode: 0o600 }); },
    createSeedIso: (_dir, outIso) => { fs.writeFileSync(outIso, 'ISO', { mode: 0o600 }); },
    waitForGuestReady: async () => ({ uname: 'Linux 6.12', slotMountSupported: true, staticReady: true }),
    verifyStagedImage: async () => 'sha256:' + 'b'.repeat(64),
    onProgress: ev => cancelledEvents.push(ev),
    skipFinalStart: true
  }), /已取消/);

  assert.equal(activeCalls, 2);
  assert.equal(fs.readFileSync(disk, 'utf8'), 'OLD_DISK', 'pre-swap cancel must keep original disk intact');
  assert.equal(fs.existsSync(prevDisk), false, 'pre-swap cancel must not rotate disk backup');
  assert.equal(cancelledEvents.some(e => e.stage === 'commit'), false, 'cancelled prepare must not enter commit stage');
  assert.equal(fs.readdirSync(vzRoot).some(n => n.startsWith('.prepare-')), false);
  assert.equal(fs.existsSync(path.join(vzRoot, 'prepare.lock')), false);

  const completedEvents = [];
  await vz.prepare({
    helperBinary: helper,
    spawn: makeFakeSpawn(),
    execFileSync: (_b, args) => args[0] === 'check' ? JSON.stringify({ available: true, maxCPU: 8, maxMemory: 16 * 1024 ** 3 }) : '',
    checkActiveContainers: async () => ({ active: false, count: 0, reason: '' }),
    downloadBaseImage: async () => ({ ready: true, format: 'raw', path: path.join(base, 'base.raw') }),
    extractBaseDisk: (_b, targetRaw) => { fs.writeFileSync(targetRaw, 'NEW_DISK', { mode: 0o600 }); },
    createSeedIso: (_dir, outIso) => { fs.writeFileSync(outIso, 'ISO', { mode: 0o600 }); },
    waitForGuestReady: async () => ({ uname: 'Linux 6.12', slotMountSupported: true, staticReady: true }),
    verifyStagedImage: async () => 'sha256:' + 'b'.repeat(64),
    onProgress: ev => completedEvents.push(ev),
    skipFinalStart: true
  });
  const commitEvent = completedEvents.find(e => e.stage === 'commit');
  assert.ok(commitEvent && String(commitEvent.detail || '').includes('不可中断'), 'normal prepare emits non-interruptible commit stage');
  assert.equal(fs.readFileSync(disk, 'utf8'), 'NEW_DISK');
}));

test('real child node process escalates SIGKILL and cleans staging dirs when verify helper ignores SIGTERM', () => fixture(async ({ base, home }) => {
  const cp = require('node:child_process');
  const vzRoot = vz.vzDir();
  fs.mkdirSync(vzRoot, { recursive: true, mode: 0o700 });
  const pidMarker = path.join(base, 'stubborn-helper.pid');
  const sockMarker = path.join(base, 'stage-sock.txt');
  const helper = path.join(base, 'stubborn-verify-helper');
  fs.writeFileSync(helper, [
    '#!/bin/sh',
    'for a in "$@"; do',
    '  if [ "$a" = "--allow-bootstrap-nat" ]; then exit 0; fi',
    'done',
    `exec ${JSON.stringify(process.execPath)} -e 'const fs=require("fs");process.on("SIGTERM",()=>{});fs.writeFileSync(process.argv[1],String(process.pid));setTimeout(()=>{},60000);' ${JSON.stringify(pidMarker)}`
  ].join('\n') + '\n', { mode: 0o755 });

  const runner = path.join(base, 'run-prepare.cjs');
  const vzMod = path.resolve(__dirname, '..', 'runtime', 'vz-runtime.cjs');
  fs.writeFileSync(runner, `
const fs = require('node:fs');
const path = require('node:path');
const vz = require(${JSON.stringify(vzMod)});
(async () => {
  await vz.prepare({
    helperBinary: ${JSON.stringify(helper)},
    verifyKillTimeoutMs: 300,
    execFileSync: (_b, args) => args[0] === 'check' ? JSON.stringify({ available: true, maxCPU: 8, maxMemory: 16 * 1024 ** 3 }) : '',
    checkActiveContainers: async () => ({ active: false, count: 0, reason: '' }),
    downloadBaseImage: async () => ({ ready: true, format: 'raw', path: ${JSON.stringify(path.join(base, 'base.raw'))} }),
    extractBaseDisk: (_b, targetRaw) => { fs.writeFileSync(targetRaw, 'STAGED', { mode: 0o600 }); },
    createSeedIso: (_dir, outIso) => { fs.writeFileSync(outIso, 'ISO', { mode: 0o600 }); },
    waitForGuestReady: async d => {
      if (d.socketPaths?.dir) fs.writeFileSync(${JSON.stringify(sockMarker)}, d.socketPaths.dir);
      return new Promise((_, reject) => {
        if (d.signal?.aborted) return reject(Error('内置虚拟机准备已取消'));
        d.signal?.addEventListener('abort', () => reject(Error('内置虚拟机准备已取消')), { once: true });
      });
    }
  });
})().catch(err => {
  console.error(err.message);
  process.exitCode = 1;
});
`, { mode: 0o600 });

  const parent = cp.spawn(process.execPath, [runner], {
    env: { ...process.env, CAC_HOME: home },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stderr = '';
  parent.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); });
  let helperPid = 0;
  try {
    for (let i = 0; i < 100 && !fs.existsSync(pidMarker); i++) await new Promise(r => setTimeout(r, 50));
    assert.equal(fs.existsSync(pidMarker), true, 'stubborn verify helper must start and record PID');
    helperPid = Number(fs.readFileSync(pidMarker, 'utf8').trim());
    assert.ok(Number.isInteger(helperPid) && helperPid > 0);
    // Ensure stageSockDir was recorded before sending SIGTERM
    for (let i = 0; i < 40 && !fs.existsSync(sockMarker); i++) await new Promise(r => setTimeout(r, 25));

    const parentExit = new Promise(resolve => parent.once('exit', (code, signal) => resolve({ code, signal })));
    parent.kill('SIGTERM');
    const exitResult = await parentExit;
    assert.notEqual(exitResult.code, 0, 'prepare CLI must NOT exit 0 when verify helper ignores SIGTERM');
    assert.match(stderr, /已取消/);

    let helperAlive = true;
    for (let i = 0; i < 30; i++) {
      try { process.kill(helperPid, 0); await new Promise(r => setTimeout(r, 50)); }
      catch { helperAlive = false; break; }
    }
    assert.equal(helperAlive, false, 'SIGTERM-ignoring verify helper must be terminated via SIGKILL');
    assert.equal(fs.readdirSync(vzRoot).some(n => n.startsWith('.prepare-')), false, 'staging dir must be removed');
    assert.equal(fs.existsSync(path.join(vzRoot, 'prepare.lock')), false, 'prepare lock must be removed');
    if (fs.existsSync(sockMarker)) {
      const stageSockDir = fs.readFileSync(sockMarker, 'utf8').trim();
      assert.equal(fs.existsSync(stageSockDir), false, 'staging socket dir must be removed');
    }
  } finally {
    if (helperPid > 0) try { process.kill(helperPid, 'SIGKILL'); } catch {}
    try { parent.kill('SIGKILL'); } catch {}
  }
}));

test('desktop strict-status reports vz.migrationReady from core embeddedVzReady check', () => fixture(async ({ base }) => {
  const desktop = require('../runtime/desktop.cjs');
  const c = cfg.create('work', { expectedNode: 'us-node', expectedCountry: 'US' });
  strict.setBackend(c.name, 'container', { withLock: f => f() });
  const vzRoot = vz.vzDir();
  fs.mkdirSync(vzRoot, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(vzRoot, 'disk.raw'), 'DISK', { mode: 0o600 });
  fs.writeFileSync(path.join(vzRoot, 'vm.json'), JSON.stringify({
    schema: 1,
    imageRelease: vz.DEBIAN_IMAGE.release,
    recipeHash: vz.bootstrapRecipeHash(),
    diskGiB: 16
  }), { mode: 0o600 });

  const helper = path.join(base, 'check-helper');
  fs.writeFileSync(helper, '#!/bin/sh\nif [ "$1" = "check" ]; then echo \'{"available":true,"maxCPU":8,"maxMemory":17179869184}\'; exit 0; fi\nexit 1\n', { mode: 0o755 });
  const prevHelper = process.env.CAC_VZ_HELPER;
  process.env.CAC_VZ_HELPER = helper;
  try {
    const missingReceipt = await desktop.main('strict-status', c.name);
    assert.equal(missingReceipt.vz.prepared, true);
    assert.equal(missingReceipt.vz.needsRebuild, false);
    assert.equal(missingReceipt.vz.migrationReady, false);
    assert.match(missingReceipt.vz.migrationReason, /镜像/);

    strict.writeEmbeddedVzImageReceipt('sha256:' + 'a'.repeat(64));
    const readyReceipt = await desktop.main('strict-status', c.name);
    assert.equal(readyReceipt.vz.prepared, true);
    assert.equal(readyReceipt.vz.migrationReady, true);
    assert.equal(readyReceipt.vz.migrationReason, '');
  } finally {
    if (prevHelper === undefined) delete process.env.CAC_VZ_HELPER;
    else process.env.CAC_VZ_HELPER = prevHelper;
  }
}));
