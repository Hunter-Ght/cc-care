'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');

test('two-hop transit pool (real bundled Mihomo): switches transit on primary death keeping fixed final exit IP, and blocks fail-closed when all transits die', { skip: !process.env.CAC_MIHOMO, timeout: 90000 }, async () => {
  const dir = fs.mkdtempSync('/private/tmp/cc-pool-');
  try {
    cp.execFileSync('/usr/bin/openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-keyout', path.join(dir, 'key.pem'),
      '-out', path.join(dir, 'cert.pem'),
      '-days', '1',
      '-subj', '/CN=trace.test',
      '-addext', 'subjectAltName=DNS:trace.test,DNS:quic.test'
    ], { stdio: 'ignore' });
    const result = await new Promise((resolve, reject) => {
      const p = cp.spawn(process.execPath, [path.join(__dirname, 'two-hop-pool-scenario.cjs'), dir], {
        env: { ...process.env, NODE_EXTRA_CA_CERTS: path.join(dir, 'cert.pem') },
        stdio: ['ignore', 'pipe', 'pipe']
      });
      let out = '', err = '';
      p.stdout.on('data', b => { out += b; });
      p.stderr.on('data', b => { err += b; });
      p.on('error', reject);
      p.on('exit', code => code === 0 ? resolve(JSON.parse(out)) : reject(Error(err + out)));
    });
    assert.equal(result.poolFallbackVerified, true);
    assert.equal(result.fixedPeerFailureVerified, true);
    assert.equal(result.primaryUsedFirst, true);
    assert.equal(result.switchedToBackup, true);
    assert.equal(result.finalExitIpUnchanged, true);
    assert.equal(result.allTransitsDownBlocked, true);
    assert.equal(result.directFallbackAttempted, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
