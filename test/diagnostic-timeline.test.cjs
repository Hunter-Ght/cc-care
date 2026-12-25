'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const cfg = require('../runtime/config.cjs');
const tl = require('../runtime/diagnostic-timeline.cjs');

async function fixture(fn) {
  const prev = process.env.CAC_HOME;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-diagtl-'));
  process.env.CAC_HOME = home;
  try {
    const c = cfg.create('work', { expectedNode: 'fixture', expectedCountry: 'US', mode: 'guarded' });
    await fn({ home, c });
  } finally {
    if (prev === undefined) delete process.env.CAC_HOME;
    else process.env.CAC_HOME = prev;
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test('diagnostic-timeline enforces 64-entry ring bound, 0600 permissions, and enum-only sanitization', () => fixture(async ({ c }) => {
  // Invalid stage or free-form secret text in code/serviceId is rejected or mapped to unknown/null
  assert.equal(tl.record(c.name, { stage: 'arbitrary-stage', serviceId: 'guard', durationMs: 10, ok: true }), null);

  const sanitized = tl.record(c.name, {
    stage: 'exit-probe',
    serviceId: 'https://secret.example.com/?token=LEAK',
    durationMs: 42.7,
    ok: false,
    code: 'error with spaces and IP 203.0.113.9'
  });
  assert.equal(sanitized.serviceId, 'unknown');
  assert.equal(sanitized.durationMs, 43);
  assert.equal(sanitized.code, null);

  // Known host maps to fixed serviceId without keeping URL or IP
  const known = tl.record(c.name, {
    stage: 'exit-probe',
    serviceId: 'www.cloudflare.com',
    durationMs: 120,
    ok: true,
    code: 'fallback-pass'
  });
  assert.equal(known.serviceId, 'cloudflare-www');
  assert.equal(known.code, 'fallback-pass');

  // Ring buffer caps at 64 entries
  for (let i = 0; i < 80; i++) {
    tl.record(c.name, { stage: 'lease-renew', serviceId: 'guard', durationMs: i, ok: true });
  }
  const loaded = tl.read(c.name);
  assert.equal(loaded.entries.length, tl.MAX_ENTRIES);
  assert.equal(loaded.entries.at(-1).durationMs, 79);

  const file = path.join(cfg.envDir(c.name), 'diagnostics', 'timeline.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const raw = fs.readFileSync(file, 'utf8');
  assert.ok(!raw.includes('LEAK'));
  assert.ok(!raw.includes('203.0.113.9'));

  const bundle = tl.exportBundle(c.name, { schema: 1, at: '2026-12-21T00:00:00.000Z' });
  assert.equal(bundle.manifest.redactionPolicy, 'enum-codes-and-timings-only');
  assert.ok(bundle.manifest.included.includes('timing-timeline'));
  assert.ok(bundle.manifest.excluded.includes('credentials'));
  assert.ok(bundle.manifest.excluded.includes('raw-exit-ips'));
  assert.equal(bundle.timeline.length, 64);
}));
