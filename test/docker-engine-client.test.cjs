'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const net = require('node:net');
const crypto = require('node:crypto');

const docker = require('../runtime/docker-engine-client.cjs');
const cli = require('../runtime/vz-docker-cli.cjs');

test('buildTarBuffer creates valid POSIX ustar archive preserving executable mode', () => {
  const strictDir = path.join(__dirname, '..', 'runtime', 'strict');
  const tar = docker.buildTarBuffer(strictDir);
  assert.ok(tar.length >= 2048);
  assert.equal(tar.length % 512, 0);
  // Find Dockerfile and start.sh headers
  const found = {};
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const hdr = tar.subarray(offset, offset + 512);
    if (hdr.every(b => b === 0)) break;
    const name = hdr.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const mode = Number.parseInt(hdr.subarray(100, 108).toString('ascii').replace(/\0.*$/, '').trim(), 8);
    const size = Number.parseInt(hdr.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim(), 8);
    const magic = hdr.subarray(257, 263).toString('ascii');
    assert.equal(magic, 'ustar\0');
    found[name] = { mode, size };
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  assert.ok(found.Dockerfile && found.Dockerfile.size > 0);
  assert.ok(found['start.sh'] && found['start.sh'].size > 0);
  assert.equal(found['start.sh'].mode & 0o111, 0o111, 'start.sh must stay executable');
});

test('createMuxDemuxer splits interleaved and chunked Docker 8-byte frames accurately', () => {
  const outChunks = [];
  const errChunks = [];
  const demux = docker.createMuxDemuxer(b => outChunks.push(b), b => errChunks.push(b));
  const frame = (type, str) => {
    const payload = Buffer.from(str, 'utf8');
    const hdr = Buffer.alloc(8, 0);
    hdr[0] = type;
    hdr.writeUInt32BE(payload.length, 4);
    return Buffer.concat([hdr, payload]);
  };
  const combined = Buffer.concat([
    frame(1, '{"type":"init"}\n'),
    frame(2, 'warn-line\n'),
    frame(1, '{"type":"result","ok":true}\n')
  ]);
  // Feed in odd 5-byte slices to stress partial header & payload reassembly
  for (let i = 0; i < combined.length; i += 5) {
    demux.push(combined.subarray(i, i + 5));
  }
  assert.equal(Buffer.concat(outChunks).toString('utf8'), '{"type":"init"}\n{"type":"result","ok":true}\n');
  assert.equal(Buffer.concat(errChunks).toString('utf8'), 'warn-line\n');
});

test('translateMountsForVZSlots keeps named volumes, reuses slots for nested files, and stages standalone files under immutable cccare-static', () => {
  const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cac-vz-mounts-'));
  try {
    const project = path.join(base, 'proj');
    const privateStrictDir = path.join(base, 'env-strict');
    const sessionFiles = path.join(base, 'session-files');
    fs.mkdirSync(path.join(project, '.git'), { recursive: true });
    fs.mkdirSync(privateStrictDir, { recursive: true });
    fs.writeFileSync(path.join(project, '.git', 'config'), '[core]\n');
    fs.writeFileSync(path.join(privateStrictDir, 'passwd'), 'u:x:1000:1000::/home/u:/bin/bash\n');
    fs.writeFileSync(path.join(privateStrictDir, 'identity.json'), '{"secret":"must-not-be-shared"}');

    const res = docker.translateMountsForVZSlots({
      binds: [
        'cccare-abc-home:/home/u',
        `${project}:${project}`,
        `${path.join(project, '.git', 'config')}:${path.join(project, '.git', 'config')}:ro`,
        `${path.join(privateStrictDir, 'passwd')}:/etc/passwd:ro`
      ],
      mounts: [],
      sessionFilesDir: sessionFiles,
      existingSlots: {},
      maxSlots: 4
    });

    assert.equal(res.binds[0], 'cccare-abc-home:/home/u');
    assert.equal(res.binds[1], `/mnt/cccare-slots/s0:${project}`);
    // Nested .git/config reuses slot 0 without allocating another slot
    assert.equal(res.binds[2], `/mnt/cccare-slots/s0/.git/config:${path.join(project, '.git', 'config')}:ro`);
    assert.deepEqual(res.usedSlots, [0]);
    // Standalone passwd is staged into immutable cccare-static/session-files; privateStrictDir itself is NEVER in slots!
    assert.match(res.binds[3], /^\/mnt\/cccare-static\/session-files\/[a-f0-9]{12}\/0-passwd:\/etc\/passwd:ro$/);
    const sharedPaths = Object.values(res.slots).map(s => s.path);
    assert.equal(sharedPaths.includes(privateStrictDir), false, 'host strict dir with identity.json must never be shared');

    // Exceeding maxSlots fails closed instead of evicting an active slot
    assert.throws(() => docker.translateMountsForVZSlots({
      binds: [`${project}:${project}`],
      mounts: [],
      sessionFilesDir: sessionFiles,
      existingSlots: { '0': { path: path.join(base, 'other'), readOnly: false } },
      maxSlots: 1
    }), /可写项目文件夹已达上限/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('translateMountsForVZSlots stages small read-only directories with zero slots and keeps symlinks verbatim', () => {
  const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cac-vz-stage-'));
  try {
    const sessionFiles = path.join(base, 'session-files');
    const secret = path.join(base, 'secret.txt');
    fs.writeFileSync(secret, 'host-secret');
    const project = path.join(base, 'proj');
    fs.mkdirSync(project);
    // Simulates many tasks, each with its own fresh temp skills folder.
    const binds = [`${project}:${project}`];
    for (let i = 0; i < 40; i++) {
      const skills = path.join(base, `cindy-claude-skills-${i}`, 'cindy');
      fs.mkdirSync(path.join(skills, 'skills', 'a'), { recursive: true });
      fs.writeFileSync(path.join(skills, 'skills', 'a', 'SKILL.md'), `skill ${i}`);
      fs.writeFileSync(path.join(skills, 'run.sh'), '#!/bin/sh\n', { mode: 0o755 });
      fs.symlinkSync(secret, path.join(skills, 'link'));
      binds.push(`${skills}:${skills}:ro`);
    }
    const res = docker.translateMountsForVZSlots({ binds, mounts: [], sessionFilesDir: sessionFiles, existingSlots: {}, maxSlots: 2 });
    assert.deepEqual(res.usedSlots, [0], 'only the writable project folder takes a slot');
    assert.equal(res.binds[0], `/mnt/cccare-slots/s0:${project}`);
    const m = /^\/mnt\/cccare-static\/session-files\/([a-f0-9]{12})\/(1-cindy):(.+):ro$/.exec(res.binds[2]);
    assert.ok(m, res.binds[2]);
    const staged = path.join(sessionFiles, m[1], m[2]);
    assert.equal(fs.readFileSync(path.join(staged, 'skills', 'a', 'SKILL.md'), 'utf8'), 'skill 1');
    // Symlink copied as a link (resolved inside the container, never dereferenced on the host).
    assert.equal(fs.lstatSync(path.join(staged, 'link')).isSymbolicLink(), true);
    assert.equal(fs.readlinkSync(path.join(staged, 'link')), secret);
    assert.equal(fs.statSync(path.join(staged, 'run.sh')).mode & 0o777, 0o555);
    assert.equal(fs.statSync(path.join(staged, 'skills', 'a', 'SKILL.md')).mode & 0o777, 0o444);
    assert.equal(res.stageDir, path.join(sessionFiles, m[1]));
    // Owner cleanup removes everything despite read-only files.
    fs.rmSync(res.stageDir, { recursive: true, force: true });
    assert.equal(fs.existsSync(res.stageDir), false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('translateMountsForVZSlots falls back to a slot for read-only directories over the staging caps', () => {
  const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cac-vz-stage-big-'));
  try {
    const big = path.join(base, 'big');
    fs.mkdirSync(big);
    for (let i = 0; i < 5; i++) fs.writeFileSync(path.join(big, `f${i}`), 'x'.repeat(100));
    const sessionFiles = path.join(base, 'session-files');
    const res = docker.translateMountsForVZSlots({
      binds: [`${big}:/data:ro`], mounts: [], sessionFilesDir: sessionFiles, existingSlots: {}, maxSlots: 2,
      stageLimits: { maxEntries: 3 }
    });
    assert.equal(res.binds[0], '/mnt/cccare-slots/s0:/data:ro');
    assert.deepEqual(res.newSlots, [{ slot: 0, path: big, readOnly: true }]);
    const res2 = docker.translateMountsForVZSlots({
      binds: [`${big}:/data:ro`], mounts: [], sessionFilesDir: sessionFiles, existingSlots: {}, maxSlots: 2,
      stageLimits: { maxBytes: 300 }
    });
    assert.equal(res2.binds[0], '/mnt/cccare-slots/s0:/data:ro');
    // A read-only folder inside a live writable slot reuses it instead of copying.
    const res3 = docker.translateMountsForVZSlots({
      binds: [`${big}:/data:ro`], mounts: [], sessionFilesDir: sessionFiles,
      existingSlots: { '1': { path: base, readOnly: false } }, maxSlots: 2
    });
    assert.equal(res3.binds[0], '/mnt/cccare-slots/s1/big:/data:ro');
    assert.equal(res3.stageDir, null);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('vz-docker-cli talks to a real Unix-socket Docker Engine, auto-registers sidecar ports, and hijacks attach streams', async () => {
  const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cac-vz-docker-'));
  const prevHome = process.env.CAC_HOME;
  process.env.CAC_HOME = path.join(base, 'cac-home');
  fs.mkdirSync(process.env.CAC_HOME, { recursive: true, mode: 0o700 });

  const dockerSock = path.join(base, 'd.sock');
  const ctrlSock = path.join(base, 'c.sock');
  const sp = { dir: base, controlSocketPath: ctrlSock, dockerSocketPath: dockerSock };

  const ctrlOps = [];
  const createdContainers = new Map();
  let programVolume;
  let volumeCreates = 0;
  let checkExitCode = 0;
  let seq = 1;
  let forceBusySlot = null;

  const ctrlSrv = net.createServer(conn => {
    let buf = '';
    conn.on('data', c => {
      buf += c.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      const req = JSON.parse(buf.slice(0, nl));
      ctrlOps.push(req);
      if (req.op === 'guest_rpc' && req.payload?.op === 'umount_slot' && req.payload.slot === forceBusySlot) {
        return conn.end(JSON.stringify({ ok: false, busy: true, error: 'target is busy' }) + '\n');
      }
      if (req.op === 'guest_rpc' && req.payload?.op === 'mount_slot') {
        return conn.end(JSON.stringify({ ok: true, slot: req.payload.slot, mountpoint: `/mnt/cccare-slots/s${req.payload.slot}` }) + '\n');
      }
      conn.end(JSON.stringify({ ok: true, vsockPort: req.hostPort || 0 }) + '\n');
    });
  });

  const dockerSrv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      const body = bodyStr ? (() => { try { return JSON.parse(bodyStr); } catch { return null; } })() : null;
      const url = req.url.replace(/^\/v\d+\.\d+/, '');

      if (req.method === 'GET' && url.startsWith('/volumes/cccare-claude-')) {
        res.writeHead(programVolume ? 200 : 404);
        return res.end(JSON.stringify(programVolume || {}));
      }
      if (req.method === 'POST' && url === '/volumes/create') {
        volumeCreates++;
        const { Name, Driver, Labels } = body;
        programVolume ||= { Name, Driver, Labels, Mountpoint: '/var/lib/docker/volumes/' + Name + '/_data' };
        res.writeHead(201);
        return res.end(JSON.stringify({ ...programVolume, Labels: null }));
      }

      if (req.method === 'GET' && url === '/version') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ Version: '27.5.1' }));
      }
      if (req.method === 'GET' && url.startsWith('/containers/json')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify([...createdContainers.values()].map(c => ({ Id: c.Id, State: c.FakeState || (c.State.Running ? 'running' : 'created') }))));
      }
      if (req.method === 'POST' && url.startsWith('/containers/create')) {
        const id = (seq++).toString(16).padStart(64, '0');
        const name = new URL('http://x' + url).searchParams.get('name') || ('c' + seq);
        createdContainers.set(id, {
          Id: id,
          Name: '/' + name,
          Config: { Entrypoint: body.Entrypoint, Tty: Boolean(body.Tty), Labels: body.Labels || {} },
          Args: body.Cmd || [],
          HostConfig: body.HostConfig || {},
          State: { Running: false, ExitCode: 0 }
        });
        res.writeHead(201, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ Id: id }));
      }
      const mJson = /^\/containers\/([^/]+)\/json$/.exec(url);
      if (req.method === 'GET' && mJson) {
        const obj = createdContainers.get(mJson[1]);
        if (!obj) { res.writeHead(404); return res.end('No such container'); }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(obj));
      }
      const mStart = /^\/containers\/([^/]+)\/start$/.exec(url);
      if (req.method === 'POST' && mStart) {
        const obj = createdContainers.get(mStart[1]);
        if (obj) obj.State.Running = true;
        res.writeHead(204);
        return res.end();
      }
      const mWait = /^\/containers\/([^/]+)\/wait$/.exec(url);
      if (req.method === 'POST' && mWait) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        const obj = createdContainers.get(mWait[1]);
        return res.end(JSON.stringify({ StatusCode: obj?.Args[1] === 'cccare-claude-cache' ? checkExitCode : 0 }));
      }
      const mDel = /^\/containers\/([^/?]+)/.exec(url);
      if (req.method === 'DELETE' && mDel) {
        createdContainers.delete(mDel[1]);
        res.writeHead(204);
        return res.end();
      }
      res.writeHead(404);
      res.end('not found');
    });
  });

  dockerSrv.on('upgrade', (_req, socket) => {
    const payload = Buffer.from('hello-from-vz\n', 'utf8');
    const hdr = Buffer.alloc(8, 0);
    hdr[0] = 1;
    hdr.writeUInt32BE(payload.length, 4);
    socket.write('HTTP/1.1 101 UPGRADED\r\nContent-Type: application/vnd.docker.raw-stream\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n');
    socket.end(Buffer.concat([hdr, payload]));
  });

  await new Promise(r => ctrlSrv.listen(ctrlSock, r));
  await new Promise(r => dockerSrv.listen(dockerSock, r));

  try {
    const cliProgram = require('../runtime/container-cli.cjs');
    const binary = Buffer.from('reviewed fixture');
    const sha256 = crypto.createHash('sha256').update(binary).digest('hex');
    const deps = { socketPaths: sp, dockerSocketPath: dockerSock, stdout: { write() {} },
      arch: 'arm64', containerCli: { '2.1.354': { 'linux-arm64': { sha256 } } } };
    const program = cliProgram.paths('2.1.354', deps);
    fs.mkdirSync(program.root, { recursive: true, mode: 0o700 });
    fs.writeFileSync(program.binary, binary, { mode: 0o555 });
    fs.writeFileSync(program.receipt, JSON.stringify({ schema: 1, version: '2.1.354', arch: 'linux-arm64', sha256 }), { mode: 0o600 });
    const createWithProgram = () => cli.runCommand([
      '--context', 'embedded-vz', 'create', '--mount', cliProgram.mountSpec('2.1.354', deps),
      'sha256:' + '1'.repeat(64), 'claude', '--version'
    ], deps);

    // The inspected volume carries the persisted labels, even when create omits them.
    await createWithProgram();
    await createWithProgram();
    assert.equal(volumeCreates, 1);
    const workload = [...createdContainers.values()].at(-1);
    assert.deepEqual(workload.HostConfig.Mounts, [{
      Type: 'bind', Source: programVolume.Mountpoint + '/claude', Target: cliProgram.TARGET, ReadOnly: true
    }]);
    checkExitCode = 21;
    await assert.rejects(createWithProgram(), /Claude 程序校验失败/);
    checkExitCode = 0;
    programVolume.Labels = {};
    await assert.rejects(createWithProgram(), /Claude 程序卷无法核对/);

    // 1. Sidecar run -d registers hostPort on vsock AND adds host.docker.internal:172.17.0.1 ONLY to sidecar
    const sidecarId = await (async () => {
      let out = '';
      await cli.runCommand([
        '--context', 'embedded-vz', 'run', '-d', '--name', 'egress-test',
        '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--read-only',
        '--user', '1000:1000', '--network', 'bridge', '--entrypoint', 'socat',
        'cccare-strict:6', 'TCP-LISTEN:3128,fork,reuseaddr', 'TCP:host.docker.internal:18999'
      ], { socketPaths: sp, dockerSocketPath: dockerSock, stdout: { write: chunk => { out += String(chunk); return true; } } });
      return out.trim();
    })();
    assert.match(sidecarId, /^[a-f0-9]{64}$/);
    const sidecarObj = createdContainers.get(sidecarId);
    assert.deepEqual(sidecarObj.HostConfig.ExtraHosts, ['host.docker.internal:172.17.0.1']);
    assert.ok(ctrlOps.some(o => o.op === 'allow_port' && o.hostPort === 18999));

    // 2. Workload container gets ZERO ExtraHosts and ZERO allow_port
    const workId = await (async () => {
      let out = '';
      await cli.runCommand([
        '--context', 'embedded-vz', 'create', '--name', 'work-test',
        '--network', 'cccare-env-internal', '--cap-drop', 'ALL',
        '--security-opt', 'no-new-privileges', '--user', '1000:1000',
        'cccare-strict:6', 'claude', '--version'
      ], { socketPaths: sp, dockerSocketPath: dockerSock, stdout: { write: chunk => { out += String(chunk); return true; } } });
      return out.trim();
    })();
    assert.equal(createdContainers.get(workId).HostConfig.ExtraHosts, undefined);

    // 3. start --attach hijacks 101 stream and demuxes stdout frame
    const attachedOut = [];
    const exitCode = await docker.startAndAttach(dockerSock, workId, {
      interactive: false,
      tty: false,
      stdout: { write: b => attachedOut.push(Buffer.from(b)) },
      stderr: { write: () => {} }
    });
    assert.equal(exitCode, 0);
    assert.equal(Buffer.concat(attachedOut).toString('utf8'), 'hello-from-vz\n');

    // 4. rm -f on sidecar revokes port automatically
    await cli.runCommand(['--context', 'embedded-vz', 'rm', '-f', sidecarId], { socketPaths: sp, dockerSocketPath: dockerSock });
    assert.ok(ctrlOps.some(o => o.op === 'revoke_port' && o.hostPort === 18999));

    // 5. Concurrent multi-project slot isolation:
    //    - Container A (projA rw + standalone ro) allocates slot 0 and uses immutable /mnt/cccare-static/session-files
    //    - Container B (same projA rw + standalone ro) reuses slot 0 with ZERO set_slot/sync_shares calls!
    //    - Container C (different projB rw) allocates slot 1 without EVER touching slot 0!
    //    - Removing B deletes B's session-files without unmounting slot 0 (still owned by A)!
    //    - Removing C unmounts & clears slot 1 without touching slot 0!
    //    - Busy umount_slot refuses clear_slot!
    const projA = path.join(base, 'proj-a');
    const projB = path.join(base, 'proj-b');
    const standalone = path.join(base, 'standalone-secret.json');
    fs.mkdirSync(projA, { recursive: true });
    fs.mkdirSync(projB, { recursive: true });
    fs.writeFileSync(standalone, '{"token":"ephemeral"}');

    let outA = '';
    await cli.runCommand([
      '--context', 'embedded-vz', 'create', '--name', 'work-a',
      '-v', `${projA}:${projA}`,
      '-v', `${standalone}:/tmp/mcp.json:ro`,
      'cccare-strict:6', 'claude', '--version'
    ], { socketPaths: sp, dockerSocketPath: dockerSock, stdout: { write: chunk => { outA += String(chunk); return true; } } });
    const idA = outA.trim();
    const bindsA = createdContainers.get(idA).HostConfig.Binds;
    assert.ok(bindsA.some(b => b.startsWith('/mnt/cccare-slots/s0:')));
    assert.ok(bindsA.some(b => b.startsWith('/mnt/cccare-static/session-files/')));
    assert.equal(ctrlOps.some(o => o.op === 'sync_shares'), false, 'slotted runtime must never call sync_shares');

    const opsAfterA = ctrlOps.length;
    let outB = '';
    await cli.runCommand([
      '--context', 'embedded-vz', 'create', '--name', 'work-b',
      '-v', `${projA}:${projA}`,
      '-v', `${standalone}:/tmp/mcp.json:ro`,
      'cccare-strict:6', 'claude', '--version'
    ], { socketPaths: sp, dockerSocketPath: dockerSock, stdout: { write: chunk => { outB += String(chunk); return true; } } });
    const idB = outB.trim();
    assert.equal(ctrlOps.length, opsAfterA, 'second container on same project must perform ZERO VirtioFS control calls');

    let outC = '';
    await cli.runCommand([
      '--context', 'embedded-vz', 'create', '--name', 'work-c',
      '-v', `${projB}:${projB}`,
      'cccare-strict:6', 'claude', '--version'
    ], { socketPaths: sp, dockerSocketPath: dockerSock, stdout: { write: chunk => { outC += String(chunk); return true; } } });
    const idC = outC.trim();
    const bindsC = createdContainers.get(idC).HostConfig.Binds;
    assert.ok(bindsC.some(b => b.startsWith('/mnt/cccare-slots/s1:')));
    const opsForC = ctrlOps.slice(opsAfterA);
    assert.ok(opsForC.some(o => o.op === 'set_slot' && o.slot === 1));
    assert.equal(opsForC.some(o => o.slot === 0), false, 'opening projB must NEVER touch slot 0');

    const sessionRoot = path.join(process.env.CAC_HOME, 'vz', 'session-files');
    assert.equal(fs.readdirSync(sessionRoot).length, 2);

    // Removing B removes B's staged files but MUST keep slot 0 mounted for A
    const opsBeforeRmB = ctrlOps.length;
    await cli.runCommand(['--context', 'embedded-vz', 'rm', '-f', idB], { socketPaths: sp, dockerSocketPath: dockerSock });
    assert.equal(fs.readdirSync(sessionRoot).length, 1);
    assert.equal(ctrlOps.slice(opsBeforeRmB).some(o => o.op === 'clear_slot'), false, 'slot 0 still owned by A');

    // Removing C unmounts & clears ONLY slot 1 (never touches slot 0)
    const opsBeforeRmC = ctrlOps.length;
    await cli.runCommand(['--context', 'embedded-vz', 'rm', '-f', idC], { socketPaths: sp, dockerSocketPath: dockerSock });
    const opsRmC = ctrlOps.slice(opsBeforeRmC);
    assert.ok(opsRmC.some(o => o.op === 'guest_rpc' && o.payload?.op === 'umount_slot' && o.payload.slot === 1));
    assert.ok(opsRmC.some(o => o.op === 'clear_slot' && o.slot === 1));
    assert.equal(opsRmC.some(o => o.slot === 0), false);

    // If umount_slot reports busy when removing A, clear_slot MUST NOT be called!
    forceBusySlot = 0;
    const opsBeforeRmA = ctrlOps.length;
    await cli.runCommand(['--context', 'embedded-vz', 'rm', '-f', idA], { socketPaths: sp, dockerSocketPath: dockerSock });
    assert.equal(fs.readdirSync(sessionRoot).length, 0);
    assert.equal(ctrlOps.slice(opsBeforeRmA).some(o => o.op === 'clear_slot' && o.slot === 0), false, 'busy umount must refuse clear_slot');
    forceBusySlot = null;

    // translateMountsForVZSlots never mutates an active ro slot when a rw mount arrives on the same dir
    // (projA is made larger than the staging cap so the ro request really takes a slot).
    fs.writeFileSync(path.join(projA, 'a.txt'), 'a');
    fs.writeFileSync(path.join(projA, 'b.txt'), 'b');
    const roFirst = docker.translateMountsForVZSlots({
      binds: [`${projA}:${projA}:ro`],
      mounts: [],
      sessionFilesDir: sessionRoot,
      existingSlots: {},
      maxSlots: 4,
      stageLimits: { maxEntries: 1 }
    });
    assert.deepEqual(roFirst.usedSlots, [0]);
    const rwSecond = docker.translateMountsForVZSlots({
      binds: [`${projA}:${projA}`],
      mounts: [],
      sessionFilesDir: sessionRoot,
      existingSlots: roFirst.slots,
      maxSlots: 4
    });
    assert.deepEqual(rwSecond.usedSlots, [1], 'ro->rw must allocate a fresh slot instead of mutating slot 0');
    assert.equal(rwSecond.slots['0'].readOnly, true);
    assert.equal(rwSecond.slots['1'].readOnly, false);

    // 6. Many tasks with fresh per-task skill folders: read-only folders are copied into the
    //    session staging dir and never take a VirtioFS slot; crash leftovers are reclaimed.
    const skillBinds = [];
    for (let i = 0; i < 6; i++) {
      const sk = path.join(base, `cindy-claude-skills-${i}`, 'cindy');
      fs.mkdirSync(sk, { recursive: true });
      fs.writeFileSync(path.join(sk, 'SKILL.md'), 'x');
      skillBinds.push('-v', `${sk}:${sk}:ro`);
    }
    const opsBeforeD = ctrlOps.length;
    let outD = '';
    await cli.runCommand([
      '--context', 'embedded-vz', 'create', '--name', 'work-d',
      '-v', `${projA}:${projA}`, ...skillBinds,
      'cccare-strict:6', 'claude', '--version'
    ], { socketPaths: sp, dockerSocketPath: dockerSock, stdout: { write: chunk => { outD += String(chunk); return true; } } });
    const idD = outD.trim();
    const setD = ctrlOps.slice(opsBeforeD).filter(o => o.op === 'set_slot');
    assert.equal(setD.length <= 1, true, 'only the writable project may need a slot');
    assert.equal(setD.every(o => !String(o.path || '').includes('cindy-claude-skills')), true);
    const bindsD = createdContainers.get(idD).HostConfig.Binds;
    assert.equal(bindsD.filter(b => b.startsWith('/mnt/cccare-static/session-files/')).length, 6);
    const stateD = JSON.parse(fs.readFileSync(path.join(process.env.CAC_HOME, 'vz', 'shares-state.json'), 'utf8'));
    assert.equal(Object.keys(stateD.slots).length, 1, 'idle slots from earlier containers were reclaimed');
    const stageD = stateD.owners[idD].stageDir;
    assert.ok(fs.existsSync(stageD));

    // D crashes: its CLI never removed it. A just-exited container is left alone...
    const objD = createdContainers.get(idD);
    objD.FakeState = 'exited';
    objD.State.FinishedAt = new Date().toISOString();
    await cli.runCommand(['--context', 'embedded-vz', 'create', '--name', 'work-e', '-v', `${projB}:${projB}`, 'cccare-strict:6', 'claude', '--version'],
      { socketPaths: sp, dockerSocketPath: dockerSock, stdout: { write: () => true } });
    assert.ok(createdContainers.has(idD), 'recently exited container belongs to its own session cleanup');
    // ...but a long-dead leftover is removed and its slot and staged copies released.
    objD.State.FinishedAt = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    await cli.runCommand(['--context', 'embedded-vz', 'create', '--name', 'work-f', '-v', `${projB}:${projB}`, 'cccare-strict:6', 'claude', '--version'],
      { socketPaths: sp, dockerSocketPath: dockerSock, stdout: { write: () => true } });
    assert.equal(createdContainers.has(idD), false);
    assert.equal(fs.existsSync(stageD), false);
    const stateF = JSON.parse(fs.readFileSync(path.join(process.env.CAC_HOME, 'vz', 'shares-state.json'), 'utf8'));
    assert.equal(stateF.owners[idD], undefined);
    assert.equal(Object.values(stateF.slots).some(s => s.path === projA), false, 'crashed owner slot released');
  } finally {
    await new Promise(r => dockerSrv.close(r));
    await new Promise(r => ctrlSrv.close(r));
    if (prevHome === undefined) delete process.env.CAC_HOME;
    else process.env.CAC_HOME = prevHome;
    fs.rmSync(base, { recursive: true, force: true });
  }
});
