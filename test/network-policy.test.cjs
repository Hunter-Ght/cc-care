'use strict';
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');
const cfg = require('../runtime/config.cjs');
const policy = require('../runtime/network-policy.cjs');
const deploy = require('../runtime/deploy.cjs');
const { routeSnapshot } = require('../runtime/guard.cjs');
let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-dns-policy-')); process.env.CAC_HOME = path.join(dir, 'home'); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); delete process.env.CAC_HOME; });
function p(mode = 'strict', extra = {}) { return { schema: 1, ipv6: 'disable', runtimeConfigFile: path.join(dir, 'generated.yaml'), dns: { mode, port: 1053, enhancedMode: 'fake-ip', primary: ['https://1.1.1.1/dns-query'], bootstrap: ['1.1.1.1'], nodeBootstrap: ['https://223.5.5.5/dns-query#DIRECT'], fallback: mode === 'fallback' ? ['https://223.5.5.5/dns-query#DIRECT'] : [], acknowledgeBootstrapExposure: true, acknowledgeFallbackExposure: mode === 'fallback', replacePolicies: false, ...extra } }; }
function profile() { return cfg.create('test_dns_'+process.pid, { expectedNode: 'US [One]', expectedCountry: 'US' }); }
test('strict policy pins DoH to the exact route and disables both core and DNS IPv6', () => {
  const c = profile(); c.networkPolicy = p(); cfg.validate(c);
  const input = { dns: { 'enhanced-mode': 'redir-host' }, rules: ['MATCH,DIRECT'], tun: { 'auto-route': true } };
  const result = policy.applyPolicy(input, c.networkPolicy, c.expectedNode);
  assert.equal(input.ipv6, undefined); assert.equal(result.ipv6, false); assert.equal(result.dns.ipv6, false);
  assert.deepEqual(result.dns.fallback, []); assert.deepEqual(result.dns.nameserver, ['https://1.1.1.1/dns-query#US%20%5BOne%5D']);
  assert.deepEqual(result.tun['dns-hijack'], ['any:53', 'tcp://any:53']); assert.equal(result.tun['auto-route'], true); assert.equal(policy.compareGenerated(c, result).violations.length, 0);
});
test('explicit fallback is lazy and disables implicit geographic/domain filters', () => {
  const d = policy.applyPolicy({}, p('fallback'), 'Node').dns;
  assert.equal(d['fallback-lazy-query'], true); assert.deepEqual(d['fallback-filter'], { geoip: false, geosite: [], ipcidr: [], domain: [] }); assert.equal(d.fallback.length, 1);
});
test('DNS listen port conflicts with ordinary or dedicated proxy listeners are rejected', () => {
  assert.throws(() => policy.applyPolicy({ 'mixed-port': 1053 }, p(), 'Node'), /conflicts/);
  assert.throws(() => policy.applyPolicy({ listeners: [{ port: 1053 }] }, p(), 'Node'), /conflicts/);
});
test('preserve DNS leaves existing DNS policy unchanged while IPv6 selection is separate', () => {
  const input = { ipv6: true, dns: { ipv6: true, nameserver: ['system'], 'nameserver-policy': { 'corp.example': 'system' } } };
  const result = policy.applyPolicy(input, { ipv6: 'disable', dns: { mode: 'preserve' } }, 'Node');
  assert.equal(result.ipv6, false); assert.deepEqual(result.dns.nameserver, ['system']); assert.deepEqual(result.dns['nameserver-policy'], input.dns['nameserver-policy']);
});
test('unreviewed DNS policies and fake-ip filters refuse replacement without mutating input', () => {
  for (const key of ['nameserver-policy', 'proxy-server-nameserver-policy', 'fake-ip-filter']) {
    const input = { dns: { [key]: ['*'] } }; const original = JSON.stringify(input);
    assert.throws(() => policy.applyPolicy(input, p(), 'Node'), /review/); assert.equal(JSON.stringify(input), original);
    assert.equal(policy.applyPolicy(input, p('strict', { replacePolicies: true }), 'Node').dns[key], undefined);
  }
});
test('unsafe bootstrap, implicit direct fallback and unacknowledged exposure are rejected', () => {
  for (const candidate of [p('strict', { fallback: ['https://1.1.1.1/dns-query#DIRECT'] }), p('strict', { acknowledgeBootstrapExposure: false }), p('fallback', { acknowledgeFallbackExposure: false }), p('strict', { primary: ['https://dns.example/dns-query'] }), p('strict', { primary: ['https://1.1.1.1/dns-query#DIRECT'] }), p('strict', { nodeBootstrap: ['https://223.5.5.5/dns-query#DIRECT&skip-cert-verify=true'] })]) assert.throws(() => policy.validatePolicy(candidate));
});
test('generated config drift detects TCP hijack loss, unwanted fallback and IPv6 reenable', () => {
  const c = profile(); c.networkPolicy = p(); const expected = policy.expectedPolicy(c);
  for (const mutate of [x => { x.tun['dns-hijack'] = ['any:53']; }, x => { x.ipv6 = true; }, x => { x.dns.fallback = ['system']; }, x => { x.dns['nameserver-policy'] = { '*': 'system' }; }]) {
    const result = JSON.parse(JSON.stringify(expected)); mutate(result); assert.ok(policy.compareGenerated(c, result).violations.length > 0);
  }
});
test('network policy deployment is transactional and rollback restores the old managed profile', () => {
  const c = profile(); const file = path.join(dir, 'policy.json'); const script = path.join(dir, 'script.js'); cfg.writeJSON(file, p());
  const plan = deploy.plan(c, { script, networkPolicy: file }); assert.equal(cfg.load(c.name).networkPolicy, undefined);
  const r = deploy.apply(plan); assert.equal(cfg.load(c.name).networkPolicy.dns.mode, 'strict');
  const context = vm.createContext({}); vm.runInContext(fs.readFileSync(script, 'utf8'), context);
  const result = vm.runInContext('main({})', context); assert.equal(result.ipv6, false); assert.equal(result.dns.fallback.length, 0);
  deploy.rollback(r.deployment); assert.equal(cfg.load(c.name).networkPolicy, undefined); assert.equal(fs.existsSync(script), false);
});
test('a second environment cannot silently replace the machine-global DNS owner', () => {
  const a = profile(); const file = path.join(dir, 'policy.json'); cfg.writeJSON(file, p()); deploy.apply(deploy.plan(a, { script: path.join(dir, 'script.js'), networkPolicy: file }));
  const b = cfg.create('other', { expectedNode: 'Other', expectedCountry: 'US', upstream: 'http://127.0.0.1:17898' });
  assert.throws(() => deploy.plan(b, { script: path.join(dir, 'script.js'), networkPolicy: file }), /global/);
});
test('runtime guard refuses IPv6 and file drift even if the selected proxy is unchanged', async () => {
  const c = profile(); c.networkPolicy = p(); let ipv6 = false;
  cfg.writeJSON(c.networkPolicy.runtimeConfigFile, policy.expectedPolicy(c));
  const server = http.createServer((q, r) => r.end(JSON.stringify(q.url === '/configs' ? { mode: 'rule', ipv6, tun: { enable: true, 'dns-hijack': ['any:53', 'tcp://any:53'] } } : { proxies: { [c.expectedNode]: { type: 'Http' } } })));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); c.controller = { url: `http://127.0.0.1:${server.address().port}` };
  try {
    assert.deepEqual(await routeSnapshot(c), [c.expectedNode]); ipv6 = true; await assert.rejects(routeSnapshot(c), /IPv6/); ipv6 = false;
    const altered = policy.expectedPolicy(c); altered.dns.fallback.push('system'); cfg.writeJSON(c.networkPolicy.runtimeConfigFile, altered); await assert.rejects(routeSnapshot(c), /policy/);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
