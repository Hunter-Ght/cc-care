'use strict';
// Real bundled Mihomo loopback wire test for P1-1 transit pool:
// Proves:
// 1. Traffic starts on Transit-Primary -> fixed VLESS final exit (203.0.113.9, US); Guard verifies pool inventory & inner chain.
// 2. Killing Transit-Primary causes Mihomo fallback pool to switch to Transit-Backup while keeping the EXACT same fixed final exit IP (203.0.113.9).
// 3. Killing Transit-Backup too (all pool members down) makes Guard fail closed with zero direct fallback.
const { assertRouteLost } = require('./route-loss.cjs');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const tls = require('node:tls');
const dgram = require('node:dgram');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const assert = require('node:assert/strict');

const runtime = process.env.CAC_TEST_RUNTIME || path.resolve(__dirname, '../../runtime');
const cfg = require(runtime + '/config.cjs');
const engine = require(runtime + '/private-engine.cjs');
const guard = require(runtime + '/guard.cjs');
const privateRoute = require(runtime + '/private-route.cjs');
const { tunnel, controller } = require(runtime + '/net.cjs');

const [root] = process.argv.slice(2);
const binary = process.env.CAC_MIHOMO;
const cert = fs.readFileSync(root + '/cert.pem');
const key = fs.readFileSync(root + '/key.pem');
const pin = crypto.createHash('sha256').update(new crypto.X509Certificate(cert).raw).digest('hex');
const uuid = '63c4d21a-cd40-4706-ab98-3f9bc08b835a';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function tcpPort() {
  const s = net.createServer();
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  const p = s.address().port;
  await new Promise(r => s.close(r));
  return p;
}
async function udpPort() {
  const s = dgram.createSocket('udp4');
  await new Promise(r => s.bind(0, '127.0.0.1', r));
  const p = s.address().port;
  await new Promise(r => s.close(r));
  return p;
}
async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  for (let i = 0; i < 30 && child.exitCode === null && child.signalCode === null; i++) await pause(30);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL');
    await new Promise(r => child.once('exit', r));
  }
}
function core(file, dir) {
  const env = { PATH: '/usr/bin:/bin', HOME: dir };
  try {
    cp.execFileSync(binary, ['-t', '-d', dir, '-f', file], { stdio: 'pipe', timeout: 8000, env });
  } catch (e) {
    throw Error('Fixture configuration rejected: ' + e.stdout?.toString() + ' ' + e.stderr?.toString());
  }
  const child = cp.spawn(binary, ['-d', dir, '-f', file], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', b => { logs = (logs + b).slice(-65536); });
  child.stderr.on('data', b => { logs = (logs + b).slice(-65536); });
  child.on('error', () => {});
  return { child, logs: () => logs };
}

function makeHttpRelay(peerPort, healthPort, counter) {
  const sockets = new Set();
  const track = s => { sockets.add(s); s.on('close', () => sockets.delete(s)); s.on('error', () => {}); };
  const srv = https.createServer({ key, cert });
  let refuseExit = false;
  srv.on('connection', track);
  srv.on('connect', (req, socket, head) => {
    let targetPort;
    if (req.url === '203.0.113.24:' + peerPort) {
      if (refuseExit) {
        socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
        return;
      }
      counter.exit++;
      targetPort = peerPort;
    } else if (req.url === '203.0.113.88:' + healthPort) {
      counter.health++;
      targetPort = healthPort;
    } else {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    const remote = net.connect(targetPort, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) remote.write(head);
      socket.pipe(remote);
      remote.pipe(socket);
    });
    track(remote);
    socket.on('close', () => remote.destroy());
    remote.on('close', () => socket.destroy());
  });
  return {
    srv,
    sockets,
    refuseExit(value) { refuseExit = value; },
    async kill() {
      for (const s of sockets) s.destroy();
      await new Promise(r => srv.close(r));
    }
  };
}

async function run() {
  const dir = path.join(root, 'pool');
  fs.mkdirSync(dir, { mode: 0o700 });
  process.env.CAC_HOME = path.join(dir, 'state');

  const sockets = new Set();
  const track = s => { sockets.add(s); s.on('close', () => sockets.delete(s)); s.on('error', () => {}); };
  let peer, client, g, stream;
  let targetRequests = 0;
  const countA = { exit: 0, health: 0 };
  const countB = { exit: 0, health: 0 };

  // Target server returning fixed final exit IP 203.0.113.9, loc=US
  const target = https.createServer({ key, cert }, (req, res) => {
    targetRequests++;
    if (req.url === '/stream') { res.writeHead(200); res.write('fixture-stream'); }
    else res.end('ip=203.0.113.9\nloc=US\n');
  });
  target.on('connection', track);

  // Health-check 204 endpoint for Mihomo fallback group
  const healthSrv = http.createServer((_req, res) => { res.writeHead(204); res.end(); });
  healthSrv.on('connection', track);

  const destination = http.createServer();
  destination.on('connection', track);

  let relayA, relayB;
  try {
    await new Promise(r => target.listen(0, '127.0.0.1', r));
    await new Promise(r => healthSrv.listen(0, '127.0.0.1', r));
    destination.on('connect', (_req, socket, head) => {
      const remote = net.connect(target.address().port, '127.0.0.1', () => {
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) remote.write(head);
        socket.pipe(remote);
        remote.pipe(socket);
      });
      track(remote);
      socket.on('close', () => remote.destroy());
      remote.on('close', () => socket.destroy());
    });
    await new Promise(r => destination.listen(0, '127.0.0.1', r));

    // Fixed final exit Mihomo VLESS peer
    const peerPort = await tcpPort();
    const peerData = path.join(dir, 'peer-data');
    fs.mkdirSync(peerData);
    fs.writeFileSync(path.join(peerData, 'cert.pem'), cert, { mode: 0o600 });
    fs.writeFileSync(path.join(peerData, 'key.pem'), key, { mode: 0o600 });
    const serverConfig = {
      mode: 'rule', ipv6: false, 'allow-lan': false, 'log-level': 'info',
      tun: { enable: false }, dns: { enable: false },
      proxies: [{ name: 'fixture-target', type: 'http', server: '127.0.0.1', port: destination.address().port }],
      listeners: [{
        name: 'fixture-vless', type: 'vless', listen: '127.0.0.1', port: peerPort,
        users: [{ username: 'fixture', uuid }],
        certificate: path.join(peerData, 'cert.pem'), 'private-key': path.join(peerData, 'key.pem')
      }],
      rules: ['MATCH,fixture-target']
    };
    const serverFile = path.join(peerData, 'server.json');
    fs.writeFileSync(serverFile, JSON.stringify(serverConfig));
    peer = core(serverFile, peerData);
    let peerReady = false;
    for (let i = 0; i < 160; i++) {
      if (peer.logs().includes('proxy listening at:')) { peerReady = true; break; }
      if (peer.child.exitCode !== null) break;
      await pause(30);
    }
    if (!peerReady) throw Error('Fixed final exit peer did not start: ' + peer.logs());

    // Two transit relays (Primary + Backup)
    relayA = makeHttpRelay(peerPort, healthSrv.address().port, countA);
    relayB = makeHttpRelay(peerPort, healthSrv.address().port, countB);
    await new Promise(r => relayA.srv.listen(0, '127.0.0.1', r));
    await new Promise(r => relayB.srv.listen(0, '127.0.0.1', r));

    const finalNode = {
      name: 'Fixed Exit', type: 'vless', server: '203.0.113.24', port: peerPort,
      servername: 'quic.test', tls: true, network: 'tcp', uuid, fingerprint: pin
    };
    const nodeA = { name: 'Transit-Primary', type: 'http', server: '203.0.113.25', port: relayA.srv.address().port, tls: true, sni: 'quic.test', fingerprint: pin };
    const nodeB = { name: 'Transit-Backup', type: 'http', server: '203.0.113.26', port: relayB.srv.address().port, tls: true, sni: 'quic.test', fingerprint: pin };

    const exitSource = path.join(dir, 'exit.json');
    const transitSource = path.join(dir, 'transits.json');
    fs.writeFileSync(exitSource, JSON.stringify({ proxies: [finalNode] }), { mode: 0o600 });
    fs.writeFileSync(transitSource, JSON.stringify({ proxies: [nodeA, nodeB] }), { mode: 0o600 });
    const tHash = cfg.hash(fs.readFileSync(transitSource));

    const upstream = await tcpPort();
    const guardPort = await tcpPort();
    const dnsPort = await udpPort();

    const p = engine.plan({
      env: 'q',
      source: exitSource,
      node: finalNode.name,
      country: 'US',
      interfaceName: 'en0',
      port: upstream,
      guardPort,
      dnsPort,
      transit: {
        strategy: 'fallback',
        selection: 'nodes',
        members: [
          { name: nodeA.name, source: transitSource, hash: tHash, label: 'fixture', client: 'file', mlkem: false },
          { name: nodeB.name, source: transitSource, hash: tHash, label: 'fixture', client: 'file', mlkem: false }
        ]
      }
    }, {
      interfaces: () => ['en0'],
      bundled: () => ({ executable: binary, sha256: cfg.hash(fs.readFileSync(binary)) })
    });
    engine.apply('q', p.id);
    const c = cfg.load('q');
    const generated = engine.configuration(c);
    assert.equal(generated.tun.enable, false);
    assert.equal(generated.ipv6, false);
    assert.deepEqual(generated.dns.fallback, []);

    // Substitute only loopback fixture transport details (interface-name, 127.0.0.1, local health-check URL)
    const clientData = path.join(dir, 'client-data');
    fs.mkdirSync(clientData);
    const provider = path.join(clientData, 'loopback-provider.json');
    fs.writeFileSync(provider, JSON.stringify({ proxies: [finalNode] }), { mode: 0o600 });
    generated['interface-name'] = 'lo0';
    for (const prx of generated.proxies) prx.server = '127.0.0.1';
    const tGroup = generated['proxy-groups'].find(x => x.name === 'cac-q-transit');
    assert.ok(tGroup && tGroup.type === 'fallback');
    tGroup.url = `http://203.0.113.88:${healthSrv.address().port}/generate_204`;
    tGroup.interval = 30;
    tGroup.timeout = 1000;
    generated['proxy-providers']['cccare-private'].path = provider;
    generated['external-controller-unix'] = c.controller.socketPath;

    const clientFile = path.join(clientData, 'client.json');
    fs.writeFileSync(clientFile, JSON.stringify(generated));
    client = core(clientFile, clientData);

    const gc = { ...c, controller: { socketPath: generated['external-controller-unix'] } };
    delete gc.engine;
    delete gc.region;
    gc.probeUrl = 'https://trace.test/cdn-cgi/trace';
    gc.intervalMs = 600;
    gc.ttlMs = 1500;
    gc.timeoutMs = 2200;

    let found = false;
    for (let i = 0; i < 100; i++) {
      try { await guard.routeSnapshot(gc); found = true; break; } catch { await pause(30); }
    }
    if (!found) throw Error('Fixture controller did not start: ' + client.logs());

    g = await guard.startGuard(gc, {
      persist: false,
      snapshot: async () => {
        const proxies = (await controller(gc, '/proxies')).proxies;
        const providers = (await controller(gc, '/providers/proxies')).providers;
        const transitInfo = privateRoute.verifyInventory(c, proxies, providers);
        const route = await guard.routeSnapshot(gc);
        Object.defineProperty(route, 'transitInfo', { value: transitInfo, enumerable: false });
        return route;
      },
      inspect: (config, socket, route) => guard.inspectConnection(
        { ...config, engine: c.engine },
        socket,
        route,
        { controller: (_c, url, timeout) => controller(gc, url, timeout) }
      )
    });

    for (let i = 0; i < 5 && g.state.state !== 'ready'; i++) { await pause(120); await g.check(); }
    assert.equal(g.state.state, 'ready', 'Phase 1 failed: ' + g.state.reason);
    assert.equal(g.state.ip, '203.0.113.9');
    assert.equal(g.state.activeTransit, 'Transit-Primary');
    assert.ok(countA.exit > 0, 'Phase 1 must traverse Transit-Primary');
    const exitIpBefore = g.state.ip;

    // Already-approved member trial: relay A answers the group health URL,
    // but refuses the final peer. The same private controller operations used
    // by Guard select a different member until its fixed exit passes.
    relayA.refuseExit(true);
    const controlPath = '/proxies/cac-q-transit';
    const healthPath = '/group/cac-q-transit/delay?url=' + encodeURIComponent(tGroup.url) + '&timeout=1000';
    const delays = await controller(gc, healthPath, 3000);
    assert.ok(delays['Transit-Primary'] > 0 && delays['Transit-Backup'] > 0);
    await g.check();
    assert.equal(g.state.state,'blocked');
    await controller(gc, controlPath, 3000, {endpoint:gc.controller,method:'PUT',body:{name:'Transit-Backup'}});
    await g.check();
    assert.equal(g.state.state,'ready',g.state.reason);
    assert.equal(g.state.activeTransit,'Transit-Backup');
    assert.equal(g.state.ip,exitIpBefore);
    relayA.refuseExit(false);
    await controller(gc, controlPath, 3000, {endpoint:gc.controller,method:'DELETE'});
    await controller(gc, healthPath, 3000);
    await g.check();
    assert.equal(g.state.activeTransit,'Transit-Primary');

    // Phase 2: Kill Transit-Primary while Transit-Backup stays alive.
    const backupExitBefore = countB.exit;
    await relayA.kill();
    const checkUrl = encodeURIComponent(tGroup.url);
    await controller(gc, `/group/${encodeURIComponent('cac-q-transit')}/delay?url=${checkUrl}&timeout=1000`, 3000).catch(() => {});
    for (let i = 0; i < 12; i++) {
      await g.check();
      if (g.state.state === 'ready' && g.state.activeTransit === 'Transit-Backup' && countB.exit > 0) break;
      await pause(200);
    }
    assert.equal(g.state.state, 'ready', 'Phase 2 failover failed: ' + g.state.reason + '; logs=' + client.logs());
    assert.equal(g.state.activeTransit, 'Transit-Backup');
    assert.equal(g.state.ip, exitIpBefore, 'Final exit IP MUST remain identical after transit failover');
    assert.ok(countB.exit > backupExitBefore, 'Phase 2 must traverse Transit-Backup');

    // Open a live HTTPS request over the failed-over pool route
    const socket = await tunnel('http://127.0.0.1:' + guardPort, 'trace.test', 443, 2500);
    stream = tls.connect({ socket, servername: 'trace.test', ca: cert });
    stream.on('error', () => {});
    await new Promise((res, rej) => { stream.once('secureConnect', res); stream.once('error', rej); });
    stream.write('GET /stream HTTP/1.1\r\nHost: trace.test\r\n\r\n');
    await new Promise(res => stream.once('data', res));

    // Phase 3: Kill Transit-Backup too (ALL transits down) -> Guard MUST fail closed with zero direct fallback
    await relayB.kill();
    await controller(gc, `/group/${encodeURIComponent('cac-q-transit')}/delay?url=${checkUrl}&timeout=1000`, 3000).catch(() => {});
    await assertRouteLost(g, 'http://127.0.0.1:' + guardPort, tunnel);
    for (let i = 0; i < 100 && !stream.destroyed; i++) await pause(20);
    assert.equal(stream.destroyed, true);

    console.log(JSON.stringify({
      poolFallbackVerified: true,
      fixedPeerFailureVerified: true,
      primaryUsedFirst: true,
      switchedToBackup: true,
      finalExitIpUnchanged: true,
      allTransitsDownBlocked: true,
      directFallbackAttempted: false,
      targetRequests,
      countA,
      countB
    }));
  } finally {
    stream?.destroy();
    await g?.close();
    await stop(client?.child);
    await stop(peer?.child);
    try { await relayA?.kill(); } catch {}
    try { await relayB?.kill(); } catch {}
    for (const s of sockets) s.destroy();
    await Promise.all([
      new Promise(r => target.close(r)),
      new Promise(r => healthSrv.close(r)),
      new Promise(r => destination.close(r))
    ]);
  }
}

run().catch(e => { console.error(e.stack); process.exitCode = 1; });
