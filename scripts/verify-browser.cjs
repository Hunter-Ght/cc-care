'use strict';
// Local fixture only. No Anthropic account or third-party fingerprinting site.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const browser = require('../runtime/browser.cjs');
const binary = process.argv[2];
if (!binary || !path.isAbsolute(binary)) throw Error('Pass an absolute Firefox executable');
const dir = fs.mkdtempSync('/private/tmp/cac-browser-');
const servers = []; const sockets = new Set(); let child;
const listen = async (server, host = '127.0.0.1') => { servers.push(server); server.on('connection', s => { sockets.add(s); s.once('close', () => sockets.delete(s)); }); await new Promise((r, j) => { server.once('error', j); server.listen(0, host, r); }); return server.address().port; };
async function main() {
  let directHits = 0, proxiedCanary = 0, connectSeen = 0;
  // Bind one local interface, serve no files, accept only a synthetic canary path.
  const local = Object.values(os.networkInterfaces()).flat().find(x => !x.internal && x.family === 'IPv4');
  if (!local) throw Error('No local IPv4 interface for a meaningful direct-fallback canary');
  const canary = http.createServer((_req, res) => { directHits++; res.end('DIRECT'); });
  const canaryPort = await listen(canary, local.address);
  const canaryURL = `http://${local.address}:${canaryPort}/cac-canary`;
  const proxy = http.createServer(); const proxyPort = await listen(proxy);
  proxy.on('connect', (req, socket) => { if (req.url === 'cac-browser-test.invalid:443') connectSeen++; socket.end('HTTP/1.1 503 Test refuses upstream\r\nConnection: close\r\n\r\n'); });
  let done; const completed = new Promise(r => { done = r; });
  const callback = http.createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', 'http://cac-browser-test.invalid');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS'); res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
    let data = ''; for await (const chunk of req) { data += chunk; if (data.length > 4096) { res.destroy(); return; } }
    if (req.url === '/stop') { proxy.closeAllConnections(); await new Promise(r => proxy.close(r)); res.end('stopped'); }
    else if (req.url === '/result') { res.end('ok'); done(JSON.parse(data)); }
    else { res.writeHead(404); res.end(); }
  });
  const callbackPort = await listen(callback);
  const callbackURL = `http://127.0.0.1:${callbackPort}`;
  const html = `<!doctype html><title>CAC local browser verification</title><script>
(async()=>{
 const result={webRTCDisabled:typeof RTCPeerConnection==='undefined',utcOffset:new Date().getTimezoneOffset(),timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,hardwareConcurrency:navigator.hardwareConcurrency,emptyCookie:document.cookie===''};
 try {
  const first=await fetch(${JSON.stringify(canaryURL)});result.canaryViaProxy=(await first.text())==='PROXY';
  try{await fetch('https://cac-browser-test.invalid/probe',{signal:AbortSignal.timeout(5000)})}catch{}
  await fetch(${JSON.stringify(callbackURL + '/stop')},{method:'POST',body:'stop'});
  try{await fetch(${JSON.stringify(canaryURL)}+'?after=stop',{signal:AbortSignal.timeout(5000)});result.blockedAfterProxyStop=false}catch{result.blockedAfterProxyStop=true}
 }catch(e){result.error=e.name}
 await fetch(${JSON.stringify(callbackURL + '/result')},{method:'POST',body:JSON.stringify(result)});
})();</script>`;
  proxy.on('request', (req, res) => {
    res.setHeader('Connection', 'close'); res.setHeader('Cache-Control', 'no-store');
    if (req.url === 'http://cac-browser-test.invalid/') { res.setHeader('Content-Type', 'text/html'); res.end(html); }
    else if (req.url === canaryURL) { proxiedCanary++; res.setHeader('Access-Control-Allow-Origin', '*'); res.end('PROXY'); }
    else { res.writeHead(503); res.end(); }
  });
  const profile = path.join(dir, 'profile'); fs.mkdirSync(profile, { mode: 0o700 }); fs.writeFileSync(path.join(profile, 'user.js'), browser.userJS(proxyPort), { mode: 0o600 });
  child = spawn(binary, ['--headless', '--no-remote', '--profile', profile, 'http://cac-browser-test.invalid/'], { env: { HOME: dir, TMPDIR: dir, PATH: process.env.PATH }, stdio: 'ignore', detached: true });
  let timer; const result = await Promise.race([completed, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Firefox fixture timed out')), 40000); child.once('error', reject); })]).finally(() => clearTimeout(timer));
  assert.equal(result.error, undefined); assert.equal(result.canaryViaProxy, true); assert.equal(result.blockedAfterProxyStop, true);
  assert.equal(result.webRTCDisabled, true); assert.equal(result.utcOffset, 0); assert.equal(result.emptyCookie, true);
  assert.equal(directHits, 0); assert.ok(connectSeen > 0); assert.ok(proxiedCanary > 0);
  const ini = fs.readFileSync(path.join(path.dirname(binary), '..', 'Resources', 'application.ini'), 'utf8');
  const browserVersion = ini.match(/^Version=(.+)$/m)?.[1];
  const report = { passed: true, browserVersion, testedAt: new Date().toISOString(), browser: 'Firefox', preferencesHash: require('../runtime/config.cjs').hash(browser.userJS(17900)), pageChecks: result, httpsConnectObserved: true, directCanaryHits: directHits, localCallbackWorked: true, usedRealAccount: false, authenticatedOAuthTested: false, allBrowserTrafficAudited: false, wholeSystemFirewall: false, browserFingerprintAnonymityProven: false };
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
}
main().catch(e => { process.stdout.write(JSON.stringify({ passed: false, error: String(e.message), authenticatedOAuthTested: false }) + '\n'); process.exitCode = 1; }).finally(async () => {
  if (child?.pid) { try { process.kill(-child.pid, 'SIGTERM'); } catch {} }
  for (const socket of sockets) socket.destroy();
  for (const server of servers) { server.closeAllConnections(); if (server.listening) await new Promise(r => server.close(r)); }
  fs.rmSync(dir, { recursive: true, force: true });
});
