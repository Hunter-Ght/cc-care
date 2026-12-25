'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { startGuard, requestCheck, RECHECK_BACKOFF_MS } = require('../runtime/guard.cjs');

async function freePort() {
  const s = net.createServer();
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  const p = s.address().port;
  await new Promise(r => s.close(r));
  return p;
}

test('RECHECK_BACKOFF_MS defines quick initial retries with capped backoff', () => {
  assert.deepEqual([...RECHECK_BACKOFF_MS], [2000, 5000, 10000, 30000, 60000, 120000, 240000, 300000]);
});

test('repeated failed checks step through backoff cadence, publish nextRecheckAt/waitReason, and reset on ready or manual check', async t => {
  const port = await freePort();
  let now = 1_700_000_000_000;
  let failing = true;
  let probes = 0;
  const c = {
    name: 'backoff-fixture',
    mode: 'guarded',
    expectedNode: 'Node',
    expectedCountry: 'US',
    guardPort: port,
    upstream: 'http://127.0.0.1:1',
    intervalMs: 1000,
    ttlMs: 60000,
    timeoutMs: 200
  };
  const g = await startGuard(c, {
    persist: false,
    now: () => now,
    recheckBackoffMs: [5000, 10000, 20000],
    snapshot: async () => ['Node'],
    probe: async () => {
      probes++;
      if (failing) throw Object.assign(Error('upstream timeout'), { code: 'CC_EXIT_PROBE_TIMEOUT' });
      return { country: 'US', ip: '203.0.113.10' };
    },
    inspect: async () => {}
  });
  t.after(async () => { await g.close(); });

  // Attempt 1 (initial failure): 5000ms backoff
  assert.equal(g.state.state, 'blocked');
  assert.equal(g.state.recovery.phase, 'retrying');
  assert.equal(g.state.recovery.attempt, 1);
  assert.equal(g.state.nextRecheckAt, now + 5000);
  assert.equal(g.state.recovery.nextRecheckAt, now + 5000);
  assert.equal(g.state.waitReason, 'probe-timeout');

  // Attempt 2: 10000ms backoff
  now += 5000;
  await g.check();
  assert.equal(g.state.recovery.attempt, 2);
  assert.equal(g.state.nextRecheckAt, now + 10000);

  // Attempt 3: 20000ms backoff (capped)
  now += 10000;
  await g.check();
  assert.equal(g.state.recovery.attempt, 3);
  assert.equal(g.state.nextRecheckAt, now + 20000);

  // Attempt 4: still capped at 20000ms
  now += 20000;
  await g.check();
  assert.equal(g.state.recovery.attempt, 4);
  assert.equal(g.state.nextRecheckAt, now + 20000);

  // Manual POST /_cac/check resets backoff immediately and succeeds when recovered
  failing = false;
  const beforeManual = probes;
  await requestCheck(c);
  const deadline = Date.now() + 2000;
  while (g.state.state !== 'ready' && Date.now() < deadline) await new Promise(r => setTimeout(r, 20));
  assert.equal(g.state.state, 'ready');
  assert.ok(probes > beforeManual);
  assert.equal(g.state.recovery.attempt, 0);
  assert.equal(g.state.nextRecheckAt, null);
  assert.equal(g.state.waitReason, null);
});

test('hard-blocked wrong-country state never schedules automatic recheck backoff', async t => {
  const port = await freePort();
  let probes = 0;
  const c = {
    name: 'hard-block-fixture',
    mode: 'guarded',
    expectedNode: 'Node',
    expectedCountry: 'US',
    guardPort: port,
    upstream: 'http://127.0.0.1:1',
    intervalMs: 250,
    ttlMs: 60000,
    timeoutMs: 200
  };
  const g = await startGuard(c, {
    persist: false,
    recheckBackoffMs: [50, 100],
    snapshot: async () => ['Node'],
    probe: async () => { probes++; return { country: 'HK', ip: '203.0.113.11' }; },
    inspect: async () => {}
  });
  t.after(async () => { await g.close(); });

  assert.equal(g.state.state, 'blocked');
  assert.equal(g.state.recovery.phase, 'blocked');
  assert.equal(g.state.recovery.reasonCode, 'wrong-country');
  assert.equal(g.state.nextRecheckAt, null);
  const countAtBlock = probes;
  await new Promise(r => setTimeout(r, 400));
  assert.equal(probes, countAtBlock, 'hard-blocked wrong-country must not auto-retry');
});
