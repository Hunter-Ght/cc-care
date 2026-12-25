'use strict';
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const cfg = require('../runtime/config.cjs');
const privacy = require('../runtime/privacy.cjs');
let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-privacy-test-')); process.env.CAC_HOME = path.join(dir, 'home with spaces'); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); delete process.env.CAC_HOME; });
const profile = name => cfg.create(name, { mode: 'isolated' });
function run(c, source) {
  const file = path.join(dir, 'fixture.cjs'); fs.writeFileSync(file, source);
  const env = privacy.inject(c, { ...process.env, NODE_OPTIONS: '--bad-inherited-option', BUN_OPTIONS: '--bad-inherited-option' });
  try { return spawnSync(process.execPath, [file], { env, encoding: 'utf8', timeout: 8000 }); } finally { privacy.cleanup(env); }
}
test('preload replaces hostname, MAC and machine-id in a real Node process with space paths', () => {
  const c = profile('a'); const expected = privacy.identity(c);
  const result = run(c, `const os=require('os'),fs=require('fs'); console.log(JSON.stringify({host:os.hostname(),macs:Object.values(os.networkInterfaces()).flat().filter(x=>!x.internal&&x.mac!=='00:00:00:00:00:00').map(x=>x.mac),machine:fs.readFileSync('/etc/machine-id','utf8').trim()}));`);
  assert.equal(result.status, 0, result.stderr); const report = JSON.parse(result.stdout);
  assert.equal(report.host, expected.hostname); assert.ok(report.macs.every(x => x === expected.mac)); assert.equal(report.machine, expected.machineId);
});
test('absolute child_process command APIs and shell pipelines see the environment UUID', () => {
  const c = profile('a'); const expected = privacy.identity(c);
  const result = run(c, `const cp=require('child_process'),{promisify}=require('util'); (async()=>{
    const sync=cp.execFileSync('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{encoding:'utf8'});
    const spawned=cp.spawnSync('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{encoding:'utf8'});
    const callback=await promisify(cp.execFile)('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{encoding:'utf8'});
    const pipe=cp.execSync('/usr/sbin/ioreg -rd1 -c IOPlatformExpertDevice | grep IOPlatformUUID',{encoding:'utf8'});
    console.log(JSON.stringify({sync,spawned:spawned.stdout,callback:callback.stdout,pipe}));
  })().catch(e=>{console.error(e);process.exitCode=1});`);
  assert.equal(result.status, 0, result.stderr); for (const value of Object.values(JSON.parse(result.stdout))) assert.ok(value.includes(expected.uuid));
});
test('two environments have stable separate identifiers and ignore global current', () => {
  const a = profile('a'), b = profile('b'); cfg.atomic(path.join(cfg.home(), 'current'), 'b');
  const source = `console.log(require('os').hostname())`;
  assert.equal(run(a, source).stdout.trim(), privacy.identity(a).hostname); assert.equal(run(b, source).stdout.trim(), privacy.identity(b).hostname);
  assert.notEqual(privacy.identity(a).uuid, privacy.identity(b).uuid);
});
test('OAuth usage is functional traffic and is never classified as telemetry', () => {
  const telemetry=require('../runtime/telemetry.cjs');
  for(const host of ['api.anthropic.com','claude.ai'])assert.equal(telemetry.blocked(host,'/api/oauth/usage'),false);
});
test('telemetry fetch, HTTPS, DNS and socket paths fail without performing a network request', () => {
  const c = profile('a');
  const result = run(c, `const https=require('https'),dns=require('dns'),net=require('net'); (async()=>{
    const fetchResult=await fetch('https://statsig.anthropic.com/test').then(()=>false,e=>e.code==='CAC_TELEMETRY_BLOCKED');
    const request=await new Promise(r=>{const q=https.request('https://api.anthropic.com/api/event_logging/batch');q.on('error',e=>r(e.code==='CAC_TELEMETRY_BLOCKED'));q.end()});
    const proxyRequest=await new Promise(r=>{const q=require('http').request({hostname:'127.0.0.1',port:1,path:'https://api.anthropic.com/api/event_logging/v2/batch'});q.on('error',e=>r(e.code==='CAC_TELEMETRY_BLOCKED'));q.end()});
    const staging=await fetch('https://api-staging.anthropic.com/api/event_logging/v2/batch').then(()=>false,e=>e.code==='CAC_TELEMETRY_BLOCKED');
    const lookup=await dns.promises.lookup('o123.ingest.sentry.io').then(()=>false,e=>e.code==='CAC_TELEMETRY_BLOCKED');
    const socket=await new Promise(r=>net.connect(443,'statsig.anthropic.com').on('error',e=>r(e.code==='CAC_TELEMETRY_BLOCKED')));
    console.log(JSON.stringify({fetchResult,request,proxyRequest,staging,lookup,socket}));
  })().catch(e=>{console.error(e);process.exitCode=1});`);
  assert.equal(result.status, 0, result.stderr); assert.ok(Object.values(JSON.parse(result.stdout)).every(x => x === true));
});
test('a manual legacy hooksVerified flag does not bypass attestation', () => {
  const c = profile('a'); assert.throws(() => cfg.validate({ ...c, hooksVerified: true }), /legacy/);
  assert.throws(() => privacy.inspect(c, process.execPath));
});
test('attestation binds executable bytes, identity and the exact current hook implementation', () => {
  const c = profile('a'); const executable = path.join(dir, 'claude'); fs.writeFileSync(executable, '#!/bin/sh\nexit 0');
  const key = privacy.fileHash(executable); const file = path.join(cfg.envDir(c.name), 'privacy-verification.json');
  const record = { passed: true, hookHash: privacy.hookHash(), identityHash: cfg.hash(JSON.stringify(privacy.identity(c))) };
  cfg.writeJSON(file, { schema: 1, binaries: { [key]: record } }); assert.equal(privacy.inspect(c, executable).passed, true);
  fs.appendFileSync(executable, '\n#changed'); assert.throws(() => privacy.inspect(c, executable), /stale/);
  fs.writeFileSync(executable, '#!/bin/sh\nexit 0'); cfg.atomic(path.join(cfg.envDir(c.name), 'hostname'), 'changed-host'); assert.throws(() => privacy.inspect(c, executable), /stale/);
});
test('allowing non-essential requests drops only Claude\'s switch on every launch path; telemetry stays off and blocked', t => {
  // 2026-11-01: the switch made /usage unavailable before the first message.
  const telemetry = require('../runtime/telemetry.cjs'), { environment } = require('../runtime/launch.cjs'), { facade } = require('../runtime/vscode-facade.cjs');
  const backend = c => Object.fromEntries(facade({ env: { machineId: 'fixture' }, workspace: { getConfiguration: () => ({ get: (key, fallback) => key === 'environmentVariables' ? [{name:'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',value:'1'},{name:'KEEP',value:'yes'}] : fallback, has: () => false, inspect: () => ({}), update: async () => {} }) }, window: {} }, c, { machineId: 'managed-fixture' })
    .workspace.getConfiguration('claudeCode').get('environmentVariables').map(x => [x.name, x.value]));
  const injected=[];t.after(()=>injected.forEach(env=>privacy.cleanup(env)));
  const paths = c => { const v = { ...c, telemetry: 'paranoid' }, env=privacy.inject(v, { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }, { directory: path.join(dir, 'identity') });injected.push(env);return [environment(v, { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }),env,backend(v)]; };
  const c = profile('a'),other=profile('b'),identity=privacy.identity(c);
  for (const env of paths(c)) assert.equal(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, '1');
  assert.equal(privacy.requests(c, 'allow').nonessentialTraffic, 'allowed');
  const allowed = cfg.load(c.name); assert.equal(allowed.nonessentialTraffic, 'allowed'); assert.equal(privacy.status(allowed).nonessentialTraffic, 'allowed');
  assert.deepEqual(privacy.identity(allowed),identity);assert.equal(telemetry.nonessentialAllowed(cfg.load(other.name)),false);assert.equal(backend(allowed).KEEP,'yes');
  for (const env of paths(allowed)) {
    assert.equal(Object.hasOwn(env, 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'), false);
    assert.equal(env.DISABLE_TELEMETRY, '1'); assert.equal(env.DISABLE_ERROR_REPORTING, '1'); assert.equal(env.OTEL_SDK_DISABLED, 'true');
  }
  assert.equal(telemetry.blocked('api.anthropic.com', '/api/event_logging/v2/batch'), true); assert.equal(telemetry.blocked('statsig.anthropic.com'), true);
  privacy.requests(allowed, 'block'); const blocked = cfg.load(c.name); assert.equal(Object.hasOwn(blocked, 'nonessentialTraffic'), false);
  for (const env of paths(blocked)) assert.equal(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, '1');
  assert.throws(() => privacy.requests(blocked, 'maybe'), /allow or block/);
  assert.throws(() => privacy.requests(blocked, 'toString'), /allow or block/);
  assert.throws(() => cfg.validate({ ...blocked, nonessentialTraffic: 'on' }), /nonessential/);
});
test('privacy enable/disable retains identity and restores legacy telemetry without replacing unrelated config', () => {
  const c = cfg.create('a', { mode: 'isolated', telemetry: 'stealth' }); const executable = path.join(dir, 'claude'); fs.writeFileSync(executable, '#!/bin/sh\nexit 0');
  const key = privacy.fileHash(executable); cfg.writeJSON(path.join(cfg.envDir(c.name), 'privacy-verification.json'), { schema: 1, binaries: { [key]: { passed: true, binaryHash: key, hookHash: privacy.hookHash(), identityHash: cfg.hash(JSON.stringify(privacy.identity(c))) } } });
  const original = privacy.identity(c); privacy.enable(c, executable); const enabled = cfg.load(c.name); assert.equal(enabled.telemetry, 'paranoid');
  enabled.binary = '/different/preserved/path'; privacy.disable(enabled); const restored = cfg.load(c.name);
  assert.equal(restored.telemetry, 'stealth'); assert.equal(restored.binary, enabled.binary); assert.deepEqual(privacy.identity(c), original);
});
test('verified privacy is required identically for terminal and VSCode launch paths', async () => {
  const c = profile('a'); c.telemetry = 'paranoid'; c.privacy = { mode: 'verified' };
  const { run } = require('../runtime/launch.cjs'); c.binary = process.execPath;
  await assert.rejects(run(c, ['--version'], false)); await assert.rejects(run(c, [process.execPath, '--version'], true));
});
test('containerHost VSCode preload uses strict identity, blocks keychain/credentials writes, Anthropic APIs, and direct non-loopback network/DNS', () => {
  const strict = require('../runtime/strict-container.cjs');
  const c = profile('container_vs');
  strict.setBackend(c.name, 'container');
  const strictId = strict.identity(c.name);
  const expected = privacy.containerHostIdentity(c);
  assert.equal(expected.hostname, strictId.hostname);
  assert.equal(expected.mac, strictId.mac);
  assert.equal(expected.machineId, strictId.machineId);
  assert.notEqual(expected.hostname, privacy.identity(c).hostname);
  const credsPath = path.join(c.configDir, '.credentials.json');
  const devKeysPath = path.join(c.configDir, '.device-keys.json');
  fs.mkdirSync(path.join(c.configDir, 'backups'), { recursive: true });
  fs.writeFileSync(credsPath, '{"claudeAiOauth":{"accessToken":"fixture-only"}}', { mode: 0o600 });
  fs.writeFileSync(devKeysPath, '{"key":"fixture-only"}', { mode: 0o600 });
  const reportFile = path.join(dir, 'container-host-report.json');
  const fixture = path.join(dir, 'container-host-fixture.cjs');
  fs.writeFileSync(fixture, `
    const os = require('node:os'), fs = require('node:fs'), path = require('node:path');
    const cp = require('node:child_process'), http = require('node:http'), https = require('node:https');
    const net = require('node:net'), tls = require('node:tls'), dns = require('node:dns');
    const creds = ${JSON.stringify(credsPath)}, devKeys = ${JSON.stringify(devKeysPath)};
    const tmpCred = path.join(path.dirname(creds), '.credentials.json.tmp');
    (async () => {
      const host = os.hostname();
      const macs = Object.values(os.networkInterfaces()).flat().filter(x => !x.internal && x.mac !== '00:00:00:00:00:00').map(x => x.mac);
      const machineId = fs.readFileSync('/etc/machine-id', 'utf8').trim();
      const secAbs = cp.spawnSync('/usr/bin/security', ['find-generic-password', '-a', 'u', '-s', 's']).status;
      const secBare = cp.spawnSync('security', ['add-generic-password', '-a', 'u', '-s', 's', '-w', 'x']).status;
      const secShell = cp.execSync('security find-generic-password -a u -s s >/dev/null 2>&1; echo $?').toString().trim();
      const readCredOk = JSON.parse(fs.readFileSync(creds, 'utf8')).claudeAiOauth.accessToken === 'fixture-only';
      const tryCode = fn => { try { fn(); return 'UNEXPECTED_OK'; } catch (e) { return e.cacCode || e.code || String(e); } };
      const tryAsyncCode = async fn => { try { await fn(); return 'UNEXPECTED_OK'; } catch (e) { return e.cacCode || e.code || String(e); } };
      const writeBlocked = tryCode(() => fs.writeFileSync(creds, '{}'));
      const unlinkBlocked = tryCode(() => fs.unlinkSync(creds));
      const renameBlocked = tryCode(() => fs.renameSync(creds, tmpCred));
      const openWriteBlocked = tryCode(() => fs.openSync(creds, 'w'));
      const devKeyBlocked = tryCode(() => fs.rmSync(devKeys));
      const promiseUnlinkBlocked = await tryAsyncCode(() => fs.promises.unlink(creds));
      const fetchAnthropic = await tryAsyncCode(() => fetch('https://api.anthropic.com/api/oauth/profile'));
      const fetchPlatform = await tryAsyncCode(() => fetch('https://platform.claude.com/v1/oauth/token'));
      const httpsAnthropic = await new Promise(r => { const q = https.request('https://api.anthropic.com/v1/code/sessions'); q.on('error', e => r(e.code)); q.end(); });
      const connectAnthropic = await new Promise(r => { const q = http.request({ host: '127.0.0.1', port: 17903, method: 'CONNECT', path: 'platform.claude.com:443' }); q.on('error', e => r(e.code)); q.end(); });
      const netDirect = await new Promise(r => { const s = net.connect({ host: '1.1.1.1', port: 443 }); s.on('error', e => r(e.code)); });
      const sockDirect = await new Promise(r => { const s = new net.Socket(); s.on('error', e => r(e.code)); s.connect(443, 'example.com'); });
      const tlsServername = await new Promise(r => { const s = tls.connect({ host: '127.0.0.1', port: 1, servername: 'api.anthropic.com' }); s.on('error', e => r(e.code)); });
      const dnsAnthropic = await tryAsyncCode(() => dns.promises.lookup('api.anthropic.com'));
      const dnsExternal = await tryAsyncCode(() => dns.promises.lookup('example.com'));
      const dnsLoopback = (await dns.promises.lookup('127.0.0.1')).address;
      const srv = net.createServer(sock => sock.end('ok'));
      await new Promise(r => srv.listen(0, '127.0.0.1', r));
      const loopbackOk = await new Promise((resolve, reject) => {
        let data = '';
        const s = net.connect({ host: '127.0.0.1', port: srv.address().port });
        s.on('data', d => { data += d.toString(); });
        s.on('end', () => resolve(data === 'ok'));
        s.on('error', reject);
      });
      srv.close();
      console.log(JSON.stringify({ host, macs, machineId, secAbs, secBare, secShell, readCredOk, writeBlocked, unlinkBlocked, renameBlocked, openWriteBlocked, devKeyBlocked, promiseUnlinkBlocked, fetchAnthropic, fetchPlatform, httpsAnthropic, connectAnthropic, netDirect, sockDirect, tlsServername, dnsAnthropic, dnsExternal, dnsLoopback, loopbackOk }));
    })().catch(e => { console.error(e); process.exitCode = 1; });
  `);
  const env = privacy.inject(c, { ...process.env }, { containerHost: true, report: reportFile });
  let res;
  try { res = spawnSync(process.execPath, [fixture], { env, encoding: 'utf8', timeout: 10000 }); }
  finally { privacy.cleanup(env); }
  assert.equal(res.status, 0, res.stderr);
  const out = JSON.parse(res.stdout);
  assert.equal(out.host, strictId.hostname);
  assert.ok(out.macs.every(m => m === strictId.mac));
  assert.equal(out.machineId, strictId.machineId);
  assert.equal(out.secAbs, 44);
  assert.equal(out.secBare, 44);
  assert.equal(out.secShell, '44');
  assert.equal(out.readCredOk, true);
  for (const k of ['writeBlocked', 'unlinkBlocked', 'renameBlocked', 'openWriteBlocked', 'devKeyBlocked', 'promiseUnlinkBlocked']) {
    assert.equal(out[k], 'CAC_CONTAINER_CREDENTIAL_PROTECTED', k);
  }
  for (const k of ['fetchAnthropic', 'fetchPlatform', 'httpsAnthropic', 'connectAnthropic', 'tlsServername', 'dnsAnthropic']) {
    assert.equal(out[k], 'CAC_CONTAINER_HOST_API_BLOCKED', k);
  }
  assert.equal(out.netDirect, 'CAC_DIRECT_NETWORK_BLOCKED');
  assert.equal(out.sockDirect, 'CAC_DIRECT_NETWORK_BLOCKED');
  assert.equal(out.dnsExternal, 'CAC_DIRECT_DNS_BLOCKED');
  assert.equal(out.dnsLoopback, '127.0.0.1');
  assert.equal(out.loopbackOk, true);
  // Credentials remain untouched on disk
  assert.equal(fs.readFileSync(credsPath, 'utf8'), '{"claudeAiOauth":{"accessToken":"fixture-only"}}');
  assert.equal(fs.existsSync(devKeysPath), true);
  const report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
  assert.equal(report.containerHost, true);
  assert.equal(report.selfTests.containerKeychainBlocked, true);
  assert.equal(report.selfTests.containerAnthropicBlocked, true);
  assert.equal(report.selfTests.containerDirectNetworkBlocked, true);
  assert.equal(report.selfTests.containerCredentialWriteBlocked, true);
});
