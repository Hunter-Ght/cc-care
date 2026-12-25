'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const tls = require('node:tls');
const cp = require('node:child_process');
const exitPolicy = require('../runtime/exit-policy.cjs');
const trust = require('../runtime/tls-trust.cjs');
const { probe } = require('../runtime/net.cjs');
const { startGuard } = require('../runtime/guard.cjs');

test('mainland-ipv4 dataset passes SHA-256 and prefix-count verification and refuses tampered files', () => {
  const meta = exitPolicy.metadata();
  assert.equal(meta.sha256, '1b7c2c74c475fd5732bb4eda9c5d82e2e99d7d62872f3ff7938550d752fb4849');
  assert.equal(meta.ipv4Prefixes, 6204);
  assert.equal(meta.license, 'MIT');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-exitpol-'));
  try {
    const src = path.join(tmp, 'source.json');
    const data = path.join(tmp, 'mainland-ipv4.txt');
    fs.copyFileSync(path.join(__dirname, '../runtime/exit-policy/source.json'), src);
    fs.writeFileSync(data, '114.114.114.0/24\n');
    assert.throws(() => exitPolicy.loadDataset({ sourceFile: src, dataFile: data }), /SHA-256/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('isMainlandIPv4 classifies mainland China IPs and non-mainland IPs accurately', () => {
  for (const ip of ['114.114.114.114', '223.5.5.5', '119.29.29.29', '180.76.76.76', '::ffff:223.5.5.5']) {
    assert.equal(exitPolicy.isMainlandIPv4(ip), true, ip);
    assert.throws(() => exitPolicy.assertNotMainlandExit(ip), e => e.code === 'CC_EXIT_MAINLAND_IP');
  }
  for (const ip of ['1.1.1.1', '8.8.8.8', '203.0.113.9', '45.33.32.156', '2606:4700:4700::1111']) {
    assert.equal(exitPolicy.isMainlandIPv4(ip), false, ip);
    assert.doesNotThrow(() => exitPolicy.assertNotMainlandExit(ip));
  }
});

test('lying geo service reporting loc=US with a mainland China IP is refused immediately with NO fallback', async t => {
  const root = fs.mkdtempSync('/private/tmp/cccare-exitpol-probe-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const run = args => cp.execFileSync('/usr/bin/openssl', args, { stdio: 'ignore' });
  const p = f => path.join(root, f);
  run(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', p('ca.key'), '-out', p('ca.pem'), '-days', '1', '-subj', '/CN=ExitPol Root']);
  const leaves = {};
  for (const host of ['primary.test', 'backup.test']) {
    run(['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', p(host + '.key'), '-out', p(host + '.csr'), '-subj', '/CN=' + host]);
    fs.writeFileSync(p(host + '.ext'), 'basicConstraints=CA:FALSE\nsubjectAltName=DNS:' + host + '\nextendedKeyUsage=serverAuth\n');
    run(['x509', '-req', '-in', p(host + '.csr'), '-CA', p('ca.pem'), '-CAkey', p('ca.key'), '-CAcreateserial', '-out', p(host + '.pem'), '-days', '1', '-extfile', p(host + '.ext')]);
    leaves[host] = { key: fs.readFileSync(p(host + '.key')), cert: fs.readFileSync(p(host + '.pem')) };
  }
  const ca = fs.readFileSync(p('ca.pem'), 'utf8');
  const peers = new Set(), servers = [], ports = {}, visited = [];
  const listen = s => new Promise(res => { s.on('connection', sock => { peers.add(sock); sock.on('close', () => peers.delete(sock)); }); s.listen(0, '127.0.0.1', () => res(s.address().port)); servers.push(s); });
  // Primary lies: says loc=US, but ip is 223.5.5.5 (Alibaba mainland China)!
  ports['primary.test'] = await listen(https.createServer(leaves['primary.test'], (_req, res) => { res.end('ip=223.5.5.5\nloc=US\n'); }));
  ports['backup.test'] = await listen(https.createServer(leaves['backup.test'], (_req, res) => { res.end('ip=203.0.113.9\nloc=US\n'); }));
  const proxy = http.createServer();
  proxy.on('connect', (req, client) => {
    const host = req.url.split(':')[0];
    visited.push(host);
    const remote = net.connect(ports[host], '127.0.0.1', () => { client.write('HTTP/1.1 200 Connection Established\r\n\r\n'); remote.pipe(client); client.pipe(remote); });
    remote.on('error', () => client.destroy());
    client.on('error', () => remote.destroy());
  });
  const proxyPort = await listen(proxy);
  t.after(async () => { for (const s of peers) s.destroy(); await Promise.all(servers.map(s => new Promise(r => s.close(r)))); });
  const tlsOptions = () => trust.options({ platform: 'darwin', getCACertificates: type => type === 'system' ? [ca] : [...tls.rootCertificates] });
  await assert.rejects(
    probe({ probeUrl: 'https://primary.test/cdn-cgi/trace', expectedCountry: 'US', upstream: 'http://127.0.0.1:' + proxyPort, timeoutMs: 3000 }, null, {
      tlsOptions,
      probeUrls: ['https://primary.test/cdn-cgi/trace', 'https://backup.test/cdn-cgi/trace']
    }),
    e => e.code === 'CC_EXIT_MAINLAND_IP'
  );
  assert.deepEqual(visited, ['primary.test'], 'mainland exit IP must never fall back to another probe service');
});

test('Guard hard-blocks mainland China exit IP with reasonCode mainland-exit', async t => {
  const s = net.createServer();
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  const port = s.address().port;
  await new Promise(r => s.close(r));
  const c = { name: 'mainland-guard', mode: 'guarded', expectedNode: 'Node', expectedCountry: 'US', guardPort: port, upstream: 'http://127.0.0.1:1', intervalMs: 30000, ttlMs: 60000, timeoutMs: 200 };
  const g = await startGuard(c, {
    persist: false,
    snapshot: async () => ['Node'],
    probe: async () => ({ country: 'US', ip: '114.114.114.114' }),
    inspect: async () => {}
  });
  t.after(async () => { await g.close(); });
  assert.equal(g.state.state, 'blocked');
  assert.equal(g.state.recovery.phase, 'blocked');
  assert.equal(g.state.recovery.reasonCode, 'mainland-exit');
  assert.equal(g.state.nextRecheckAt, null);
});
