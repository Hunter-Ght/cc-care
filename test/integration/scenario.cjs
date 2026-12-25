'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');
const { startGuard, routeSnapshot, inspectConnection } = require('../../runtime/guard.cjs');
const { tunnel, probe } = require('../../runtime/net.cjs');
const dir = process.argv[2];
const peers = new Set();
function track(s) { peers.add(s); s.on('close', () => peers.delete(s)); s.on('error', () => {}); }
async function listen(s) { s.on('connection', track); await new Promise(r => s.listen(0, '127.0.0.1', r)); return s.address().port; }
async function port() { const s = net.createServer(); const p = await listen(s); await new Promise(r => s.close(r)); return p; }
async function main() {
  const target = https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) }, (_q, r) => r.end('ip=203.0.113.9\nloc=US\n'));
  const targetPort = await listen(target);
  const proxy = http.createServer();
  proxy.on('connect', (_req, client, head) => {
    const remote = net.connect(targetPort, '127.0.0.1', () => { client.write('HTTP/1.1 200 Connection Established\r\n\r\n'); if (head.length) remote.write(head); client.pipe(remote); remote.pipe(client); }); track(remote); client.on('close', () => remote.destroy()); remote.on('close', () => client.destroy());
  });
  const proxyPort = await listen(proxy); const control = await port(); const upstream = await port(); const guardPort = await port();
  const config = path.join(dir, 'mihomo.yaml');
  fs.writeFileSync(config, JSON.stringify({ mode: 'rule', ipv6: false, 'external-controller': `127.0.0.1:${control}`, 'log-level': 'error', proxies: [{ name: 'Test Node', type: 'http', server: '127.0.0.1', port: proxyPort }], listeners: [{ name: 'cac-test', type: 'mixed', listen: '127.0.0.1', port: upstream, proxy: 'Test Node', udp: false }], rules: ['MATCH,Test Node'] }));
  execFileSync(process.env.CAC_MIHOMO, ['-t', '-d', dir, '-f', config], { stdio: 'pipe' });
  const core = spawn(process.env.CAC_MIHOMO, ['-d', dir, '-f', config], { stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = ''; core.stdout.on('data', b => { logs += b; }); core.stderr.on('data', b => { logs += b; });
  let g; let client;
  const c = { schema: 1, name: 'test', mode: 'guarded', controller: { url: `http://127.0.0.1:${control}` }, upstream: `http://127.0.0.1:${upstream}`, guardPort, expectedNode: 'Test Node', expectedCountry: 'US', requireTun: false, probeUrl: 'https://trace.test/cdn-cgi/trace', intervalMs: 1000, ttlMs: 2000, timeoutMs: 2000 };
  try {
    for (let i = 0; i < 100; i++) { try { await routeSnapshot(c); break; } catch { await new Promise(r => setTimeout(r, 50)); } }
    g = await startGuard(c, { persist: false });
    if (g.state.state !== 'ready') throw Error('Mihomo validation did not become ready: ' + logs);
    client = await tunnel(`http://127.0.0.1:${guardPort}`, 'trace.test', 443);
    client.destroy();
    // Probe separately verifies the live controller connection chain and trusted TLS response.
    const route = await routeSnapshot(c); await probe(c, socket => inspectConnection(c, socket, route));
    core.kill('SIGTERM'); await new Promise(r => core.once('exit', r)); await g.check();
    let refused = false; try { await tunnel(`http://127.0.0.1:${guardPort}`, 'trace.test', 443, 500); } catch { refused = true; }
    if (!refused || g.state.state !== 'blocked') throw Error('Failed to block after core death');
    process.stdout.write(JSON.stringify({ ready: true, actualChainVerified: true, blockedAfterProxyFailure: true, tunTested: false, network: 'loopback-fixtures-only' }));
  } finally {
    client?.destroy(); await g?.close(); if (core.exitCode === null && core.signalCode === null) { core.kill('SIGTERM'); await new Promise(r => core.once('exit', r)); }
    for (const s of peers) s.destroy(); await Promise.all([new Promise(r => target.close(r)), new Promise(r => proxy.close(r))]);
  }
}
main().catch(e => { process.stderr.write(e.stack + '\n'); process.exitCode = 1; });
