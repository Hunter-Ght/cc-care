'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const cfg = require('../runtime/config.cjs');
const diag = require('../runtime/node-diagnose.cjs');

async function fixture(fn) {
  const prev = process.env.CAC_HOME;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-ndiag-'));
  process.env.CAC_HOME = home;
  try {
    const c = cfg.create('work', { expectedNode: 'vps-us', expectedCountry: 'US', mode: 'guarded' });
    await fn({ home, c });
  } finally {
    if (prev === undefined) delete process.env.CAC_HOME;
    else process.env.CAC_HOME = prev;
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test('classifyLine preserves exact Cage rule order including host-key containing ECH/EOF base64', () => {
  const twoHop = { hops: [['198.51.100.10:443'], ['203.0.113.20:8443']], hysteriaTCP: {}, directAnyTLS: '', groupName: 'cccare-exit' };

  // host-key base64 containing ECH and EOF MUST classify as host-key, NOT ech or closed
  const hk = diag.classifyLine(
    'time="..." level=warning msg="[TCP] dial cccare-exit 127.0.0.1:5000 --> 1.1.1.1:443 error: 203.0.113.20:8443 connect error: ssh: handshake failed: host key mismatch: got ssh-ed25519 AAAAECHfooEOFbar"',
    twoHop
  );
  assert.equal(hk.code, 'node.handshake.host-key');
  assert.equal(hk.hop, 'exit');

  // http-302
  const r302 = diag.classifyLine(
    '[TCP] dial cccare-exit 127.0.0.1:1 --> 1.1.1.1:443 error: 198.51.100.10:443 connect error: unexpected status: 302 Found',
    twoHop
  );
  assert.equal(r302.code, 'node.handshake.http-302');
  assert.equal(r302.hop, 'transit');

  // REALITY standalone line without [TCP] dial prefix
  const reality = diag.classifyLine('level=warning msg="REALITY authentication failed"', twoHop);
  assert.equal(reality.code, 'node.handshake.reality');

  // ECH
  const ech = diag.classifyLine(
    '[TCP] dial cccare-exit 127.0.0.1:1 --> 1.1.1.1:443 error: 198.51.100.10:443 connect error: tls: server rejected ECH',
    twoHop
  );
  assert.equal(ech.code, 'node.handshake.ech');
  assert.equal(ech.hop, 'transit');

  // Website DNS lookup through tunnel (endpoint is IP or empty) MUST NOT be misclassified as node resolve failure
  const webDns = diag.classifyLine(
    '[TCP] dial cccare-exit 127.0.0.1:1 --> example.com:443 error: 198.51.100.10:443 connect error: lookup example.com: no such host',
    twoHop
  );
  assert.equal(webDns, null);

  // Domain node endpoint DNS lookup MUST classify as node.resolve.not-found
  const domainRoute = { hops: [['transit.example.net:443']], hysteriaTCP: {}, directAnyTLS: '', groupName: 'cccare-exit' };
  const nodeDns = diag.classifyLine(
    '[TCP] dial cccare-exit 127.0.0.1:1 --> 1.1.1.1:443 error: transit.example.net:443 connect error: lookup transit.example.net: no such host',
    domainRoute
  );
  assert.equal(nodeDns.code, 'node.resolve.not-found');
  assert.equal(nodeDns.hop, 'single');
  assert.equal(nodeDns.domainServer, true);

  // Bind, connect, handshake stages
  assert.equal(diag.classifyLine('[TCP] dial g 127.0.0.1:1 --> 1.1.1.1:443 error: 198.51.100.10:443 connect error: bind: can\'t assign requested address', twoHop).code, 'node.bind.address-unavailable');
  assert.equal(diag.classifyLine('[TCP] dial g 127.0.0.1:1 --> 1.1.1.1:443 error: 198.51.100.10:443 connect error: dial tcp: no such network interface', twoHop).code, 'node.bind.interface-missing');
  assert.equal(diag.classifyLine('[TCP] dial g 127.0.0.1:1 --> 1.1.1.1:443 error: 198.51.100.10:443 connect error: dial tcp: connection refused', twoHop).code, 'node.connect.refused');
  assert.equal(diag.classifyLine('[TCP] dial g 127.0.0.1:1 --> 1.1.1.1:443 error: 198.51.100.10:443 connect error: dial tcp: i/o timeout', twoHop).code, 'node.connect.timeout');
  assert.equal(diag.classifyLine('[TCP] dial g 127.0.0.1:1 --> 1.1.1.1:443 error: 203.0.113.20:8443 connect error: x509: certificate signed by unknown authority', twoHop).code, 'node.handshake.certificate');
  assert.equal(diag.classifyLine('[TCP] dial g 127.0.0.1:1 --> 1.1.1.1:443 error: 203.0.113.20:8443 connect error: tls: first record does not look like a TLS handshake', twoHop).code, 'node.handshake.not-tls');
  assert.equal(diag.classifyLine('[TCP] dial g 127.0.0.1:1 --> 1.1.1.1:443 error: 203.0.113.20:8443 connect error: authentication failed', twoHop).code, 'node.handshake.rejected');
  assert.equal(diag.classifyLine('[TCP] dial g 127.0.0.1:1 --> 1.1.1.1:443 error: failed to create session: use of closed network connection', twoHop).code, 'node.handshake.session-closed');
  assert.equal(diag.classifyLine('[TCP] dial g 127.0.0.1:1 --> 1.1.1.1:443 error: 203.0.113.20:8443 connect error: EOF', twoHop).code, 'node.handshake.closed');
});

test('watcher persists sanitized 0600 record with zero raw logs/IPs/domains, enforces TTL and clears on success', () => fixture(async ({ c }) => {
  const route = { hops: [['198.51.100.10:443'], ['203.0.113.20:8443']], hysteriaTCP: {}, directAnyTLS: '', groupName: 'cccare-exit' };
  const w = diag.watcher(c, { route, pid: 12345 });
  const observed = w.observe('[TCP] dial cccare-exit 127.0.0.1:5000 --> 1.1.1.1:443 error: 198.51.100.10:443 connect error: 203.0.113.20:8443 connect error: tls: handshake failed: remote error: tls: handshake failure');
  assert.equal(observed.code, 'node.handshake.tls');
  assert.equal(observed.hop, 'exit');

  const rawPath = path.join(cfg.envDir(c.name), 'private-engine', 'last-dial-failure.json');
  const rawText = fs.readFileSync(rawPath, 'utf8');
  assert.equal(fs.statSync(rawPath).mode & 0o777, 0o600);
  assert.ok(!rawText.includes('198.51.100.10'));
  assert.ok(!rawText.includes('203.0.113.20'));
  assert.ok(!rawText.includes('cccare-exit'));
  assert.ok(!rawText.includes('remote error'));

  const loaded = diag.read(c);
  assert.equal(loaded.code, 'node.handshake.tls');
  assert.equal(loaded.hop, 'exit');
  assert.match(diag.formatFailure(loaded), /\[node\.handshake\.tls\] 出口节点/);

  // Expired beyond 10-minute TTL returns null
  assert.equal(diag.read(c, { now: Date.now() + diag.MAX_AGE_MS + 5000 }), null);

  // Clear removes the file
  diag.clear(c);
  assert.equal(diag.read(c), null);

  // Inferred forward-closed works when outer TCP is reachable
  diag.recordInferred(c, 'node.forward.closed', 'single');
  const inf = diag.read(c);
  assert.equal(inf.code, 'node.forward.closed');
  assert.equal(inf.stage, 'forward');
}));
