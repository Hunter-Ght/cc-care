'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const cfg = require('../runtime/config.cjs');
const ipLock = require('../runtime/exit-ip-lock.cjs');
const guard = require('../runtime/guard.cjs');
const desktop = require('../runtime/desktop.cjs');

async function freePort() {
  const s = net.createServer();
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  const p = s.address().port;
  await new Promise(r => s.close(r));
  return p;
}

async function fixture(fn) {
  const prev = process.env.CAC_HOME;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-iplock-'));
  process.env.CAC_HOME = home;
  try {
    const guardPort = await freePort();
    const upstreamPort = await freePort();
    const c = cfg.create('work', {
      expectedNode: 'US-VPS-1',
      expectedCountry: 'US',
      mode: 'guarded',
      guardPort,
      upstream: 'http://127.0.0.1:' + upstreamPort,
      intervalMs: 1000,
      ttlMs: 4000,
      timeoutMs: 1000
    });
    await fn({ home, c });
  } finally {
    if (prev === undefined) delete process.env.CAC_HOME;
    else process.env.CAC_HOME = prev;
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test('static IP lock defaults to OFF with zero disk writes and stores HMAC-only tags when enabled', () => fixture(async ({ c }) => {
  const dir = path.join(cfg.envDir(c.name), 'exit-history');
  const s0 = ipLock.status(c);
  assert.equal(s0.enabled, false);
  assert.equal(s0.defaultOff, true);
  assert.equal(s0.hasBaseline, false);
  assert.equal(s0.drift.detected, false);
  assert.equal(fs.existsSync(dir), false, 'reading default-off status must create nothing');

  // Default-off evaluate is a no-op with zero writes
  const ev0 = ipLock.evaluate(c, { ip: '203.0.113.42', country: 'US' }, { now: 1000 });
  assert.equal(ev0.enforced, false);
  assert.equal(ev0.allowed, true);
  assert.equal(fs.existsSync(dir), false);

  // Enable static IP lock for US-VPS-1
  const s1 = ipLock.setEnabled(c, true, { now: 2000 });
  assert.equal(s1.enabled, true);
  assert.equal(s1.hasBaseline, false);

  // First verified exit establishes baseline automatically
  const ev1 = ipLock.evaluate(c, { ip: '203.0.113.42', country: 'US' }, { now: 3000 });
  assert.equal(ev1.enforced, true);
  assert.equal(ev1.allowed, true);
  assert.equal(ev1.baselineCreated, true);
  assert.equal(ev1.status.baselineMaskedIP, '203.0.*.*');

  // Never store full IP on disk and never return HMAC tags to caller
  const rawDisk = fs.readFileSync(path.join(dir, 'ip-lock.json'), 'utf8');
  assert.equal(rawDisk.includes('203.0.113.42'), false);
  assert.equal(rawDisk.includes('113.42'), false);
  assert.equal(JSON.stringify(ev1.status).includes('ipTag'), false);
  assert.equal(JSON.stringify(ev1.status).includes('nodeTag'), false);

  // Same IP continues to pass
  const ev2 = ipLock.evaluate(c, { ip: '203.0.113.42', country: 'US' }, { now: 4000 });
  assert.equal(ev2.allowed, true);
  assert.equal(ev2.baselineCreated, false);

  // Per-node isolation: switching expectedNode to US-VPS-2 restores US-VPS-2's own default-off rule
  const node2 = { ...c, expectedNode: 'US-VPS-2' };
  assert.equal(ipLock.status(node2).enabled, false);
  assert.equal(ipLock.evaluate(node2, { ip: '198.51.100.99', country: 'US' }, { now: 5000 }).enforced, false);

  // Switching back to US-VPS-1 automatically restores US-VPS-1's locked baseline
  const back = ipLock.status(c);
  assert.equal(back.enabled, true);
  assert.equal(back.baselineMaskedIP, '203.0.*.*');
}));

test('Guard hard-blocks on exit IP drift when static IP lock is enabled and resumes after explicit confirmation', () => fixture(async ({ c }) => {
  // Enable via desktop API
  const setRes = await desktop.main('exit-ip-lock-set', JSON.stringify({ env: c.name, enabled: true }));
  assert.equal(setRes.enabled, true);

  let currentIP = '203.0.113.10';
  let g;
  try {
    g = await guard.startGuard(c, {
      snapshot: async () => [c.expectedNode],
      probe: async () => ({ country: 'US', ip: currentIP }),
      recheckBackoffMs: [50, 100]
    });
    assert.equal(g.state.state, 'ready');
    assert.equal(g.state.exitIpLock.enabled, true);
    assert.equal(g.state.exitIpLock.baselineMaskedIP, '203.0.*.*');
    assert.equal(g.state.exitIpLock.drift.detected, false);

    // Same country US, but exit IP drifts -> Guard MUST hard-block (no auto-retry)
    currentIP = '198.51.100.77';
    await g.check();
    assert.equal(g.state.state, 'blocked');
    assert.equal(g.state.recovery.phase, 'blocked');
    assert.equal(g.state.recovery.reasonCode, 'exit-ip-drift');
    assert.equal(g.state.nextRecheckAt, null, 'hard block on IP drift must not auto-retry');
    assert.equal(g.state.exitIpLock.drift.detected, true);
    assert.equal(g.state.exitIpLock.drift.maskedIP, '198.51.*.*');
    assert.ok(!JSON.stringify(g.state.exitIpLock).includes('198.51.100.77'));

    // Explicit user confirmation promotes new baseline via desktop API
    const confirmed = await desktop.main('exit-ip-lock-confirm', c.name);
    assert.equal(confirmed.baselineMaskedIP, '198.51.*.*');
    assert.equal(confirmed.drift.detected, false);

    // Next Guard check succeeds with the confirmed new baseline
    await g.check();
    assert.equal(g.state.state, 'ready');
    assert.equal(g.state.exitIpLock.baselineMaskedIP, '198.51.*.*');
    assert.equal(g.state.exitIpLock.drift.detected, false);
  } finally {
    await g?.close();
  }
}));

test('static IP lock fails closed on damaged record or unsafe/missing HMAC key without overwriting', () => fixture(async ({ c }) => {
  ipLock.setEnabled(c, true, { now: 1000 });
  ipLock.evaluate(c, { ip: '203.0.113.10', country: 'US' }, { now: 1001 });
  const dir = path.join(cfg.envDir(c.name), 'exit-history');
  const lockPath = path.join(dir, 'ip-lock.json');
  const keyPath = path.join(dir, 'history.key');
  const original = fs.readFileSync(lockPath, 'utf8');

  // World-readable key must fail closed
  fs.chmodSync(keyPath, 0o644);
  assert.throws(() => ipLock.evaluate(c, { ip: '203.0.113.10', country: 'US' }, { now: 1002 }), /Exit IP lock key/);
  assert.equal(ipLock.status(c).state, 'unavailable');
  assert.equal(fs.readFileSync(lockPath, 'utf8'), original);

  // Restore key mode and corrupt lock file -> fail closed without overwriting
  fs.chmodSync(keyPath, 0o600);
  fs.writeFileSync(lockPath, '{bad json', { mode: 0o600 });
  assert.throws(() => ipLock.evaluate(c, { ip: '203.0.113.10', country: 'US' }, { now: 1003 }), /unreadable or damaged/);
  assert.equal(ipLock.status(c).state, 'unavailable');
  assert.equal(fs.readFileSync(lockPath, 'utf8'), '{bad json');
}));
