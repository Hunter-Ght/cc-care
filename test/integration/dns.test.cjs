'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dgram = require('node:dgram');
const net = require('node:net');
const { Resolver } = require('node:dns/promises');
const { spawn, execFileSync } = require('node:child_process');
const { applyPolicy } = require('../../runtime/network-policy.cjs');
async function udpResponder(backup, state) {
  const s = dgram.createSocket('udp4'); await new Promise(r => s.bind(0, '127.0.0.1', r));
  s.on('message', (query, remote) => {
    if (query.length < 17) return;
    if (backup) state.backup++; else state.primary++;
    let end = 12; while (end < query.length && query[end]) end += query[end] + 1; end += 5;
    if (end > query.length) return;
    const fail = state.fail && !backup; const head = Buffer.from(query.subarray(0, end));
    head.writeUInt16BE(fail ? 0x8182 : 0x8180, 2); head.writeUInt16BE(fail ? 0 : 1, 6); head.writeUInt16BE(0, 8); head.writeUInt16BE(0, 10);
    let response = head;
    if (!fail) {
      const record = Buffer.alloc(16); record.writeUInt16BE(0xc00c); record.writeUInt16BE(1, 2); record.writeUInt16BE(1, 4); record.writeUInt32BE(0, 6); record.writeUInt16BE(4, 10); record.set([203, 0, 113, 7], 12); response = Buffer.concat([head, record]);
    }
    s.send(response, remote.port, remote.address);
  }); return s;
}
async function freePort() { const s = net.createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise(r => s.close(r)); return p; }
test('Mihomo DNS: generated policy syntax, lazy fallback, strict failure and empty AAAA', { skip: !process.env.CAC_MIHOMO, timeout: 30000 }, async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-dns-integration-')); const state = { fail: false, primary: 0, backup: 0 };
  const primary = await udpResponder(false, state); const backup = await udpResponder(true, state); let core;
  try {
    for (const mode of ['fallback', 'strict']) {
      state.fail = false; state.backup = 0; state.primary = 0;
      const port = await freePort(); const dir = path.join(temp, mode); fs.mkdirSync(dir);
      const policy = { ipv6: 'disable', dns: { mode, port, enhancedMode: 'redir-host', primary: ['https://1.1.1.1/dns-query'], bootstrap: ['1.1.1.1'], nodeBootstrap: ['https://223.5.5.5/dns-query#DIRECT'], fallback: mode === 'fallback' ? ['https://223.5.5.5/dns-query#DIRECT'] : [], replacePolicies: false } };
      const config = applyPolicy({ mode: 'rule', tun: { enable: false }, 'log-level': 'silent', proxies: [{ name: 'Node [US]', type: 'http', server: '127.0.0.1', port: 9 }], rules: ['MATCH,DIRECT'] }, policy, 'Node [US]');
      const file = path.join(dir, 'config.yaml'); fs.writeFileSync(file, JSON.stringify(config));
      execFileSync(process.env.CAC_MIHOMO, ['-t', '-d', dir, '-f', file], { stdio: 'pipe', timeout: 8000 });
      // Replace only the DNS transport with local responders for deterministic fault injection.
      config.dns.nameserver = [`udp://127.0.0.1:${primary.address().port}`];
      config.dns.fallback = mode === 'fallback' ? [`udp://127.0.0.1:${backup.address().port}`] : [];
      fs.writeFileSync(file, JSON.stringify(config));
      core = spawn(process.env.CAC_MIHOMO, ['-d', dir, '-f', file], { stdio: 'ignore' });
      for (let i = 0; i < 80; i++) {
        try { await new Promise((r, j) => { const s = net.connect(port, '127.0.0.1'); s.on('connect', () => { s.destroy(); r(); }); s.on('error', j); }); break; } catch { await new Promise(r => setTimeout(r, 25)); }
      }
      const resolver = new Resolver({ timeout: 2000, tries: 1 }); resolver.setServers([`127.0.0.1:${port}`]);
      assert.deepEqual(await resolver.resolve4(`success-${Date.now()}.invalid`), ['203.0.113.7']); assert.equal(state.backup, 0);
      state.fail = true;
      if (mode === 'fallback') { assert.deepEqual(await resolver.resolve4(`failure-${Date.now()}.invalid`), ['203.0.113.7']); assert.ok(state.backup > 0); }
      else { await assert.rejects(resolver.resolve4(`strict-failure-${Date.now()}.invalid`)); assert.equal(state.backup, 0); }
      await assert.rejects(resolver.resolve6(`ipv6-${Date.now()}.invalid`), e => e.code === 'ENODATA');
      const before = state.backup; await new Promise(r => setTimeout(r, 100)); assert.equal(state.backup, before);
      core.kill('SIGTERM'); await new Promise(r => core.once('exit', r)); core = null;
    }
  } finally {
    if (core && core.exitCode === null && core.signalCode === null) { core.kill('SIGTERM'); await new Promise(r => core.once('exit', r)); }
    primary.close(); backup.close(); fs.rmSync(temp, { recursive: true, force: true });
  }
});
