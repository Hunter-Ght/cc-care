'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync, spawn } = require('node:child_process');
test('isolated Mihomo: actual chain verification, TLS exit probe, relay death and no direct fallback', { skip: !process.env.CAC_MIHOMO, timeout: 30000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-mihomo-'));
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-days', '1', '-subj', '/CN=trace.test', '-addext', 'subjectAltName=DNS:trace.test'], { stdio: 'ignore' });
    const child = spawn(process.execPath, [path.join(__dirname, 'scenario.cjs'), dir], { env: { ...process.env, NODE_EXTRA_CA_CERTS: path.join(dir, 'cert.pem') }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = ''; child.stdout.on('data', b => { out += b; }); child.stderr.on('data', b => { err += b; });
    const code = await new Promise(r => child.once('exit', r)); assert.equal(code, 0, err + out);
    const evidence = JSON.parse(out); assert.equal(evidence.ready, true); assert.equal(evidence.actualChainVerified, true); assert.equal(evidence.blockedAfterProxyFailure, true); assert.equal(evidence.tunTested, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
