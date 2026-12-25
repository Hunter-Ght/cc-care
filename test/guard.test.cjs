'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { startGuard, resolveRoute, authority, inspectConnection } = require('../runtime/guard.cjs');
const { tunnel, controller } = require('../runtime/net.cjs');
async function port() { const s = net.createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise(r => s.close(r)); return p; }
function profile(p) { return { schema: 1, name: 'test', mode: 'guarded', expectedNode: 'Node', expectedCountry: 'US', guardPort: p, upstream: 'http://127.0.0.1:12345', intervalMs: 1000, ttlMs: 1100, timeoutMs: 300 }; }
test('route resolver rejects changed nodes, automatic groups, cycles and missing leaves', () => {
  const c = { routeRoot: 'Root', expectedNode: 'Node' };
  assert.deepEqual(resolveRoute(c, { Root: { type: 'Selector', all: ['Node'], now: 'Node' }, Node: { type: 'Http' } }), ['Root', 'Node']);
  for (const proxies of [{ Root: { type: 'Selector', all: ['Wrong'], now: 'Wrong' }, Wrong: {} }, { Root: { type: 'URLTest', all: ['Node'], now: 'Node' }, Node: {} }, { Root: { type: 'Selector', all: ['Root'], now: 'Root' } }, {}]) assert.throws(() => resolveRoute(c, proxies));
});
test('CONNECT authority handles IPv6 syntax and rejects userinfo', () => {
  assert.deepEqual(authority('example.com:443'), { host: 'example.com', port: 443 }); assert.deepEqual(authority('[::1]:443'), { host: '::1', port: 443 }); assert.throws(() => authority('a:b@example.com:443'));
});
test('guard starts blocked and exposes accurate status when validation fails', async () => {
  const c = profile(await port()); const g = await startGuard(c, { persist: false, snapshot: async () => { throw Error('offline'); } });
  try { const s = await (await fetch(`http://127.0.0.1:${c.guardPort}/_cac/status`)).json(); assert.equal(s.state, 'blocked'); await assert.rejects(tunnel(`http://127.0.0.1:${c.guardPort}`, 'example.com', 443, 300)); } finally { await g.close(); }
});
test('guard blocks new traffic and destroys existing tunnels after route failure', async () => {
  const echoSockets = new Set(); const echo = net.createServer(s => { echoSockets.add(s); s.on('close', () => echoSockets.delete(s)); s.pipe(s); }); await new Promise(r => echo.listen(0, '127.0.0.1', r));
  const c = profile(await port()); let valid = true;
  const g = await startGuard(c, { persist: false, snapshot: async () => { if (!valid) throw Error(); return ['Node']; }, probe: async () => ({ country: 'US' }), inspect: async () => {}, tunnel: async () => { const s = net.connect(echo.address().port, '127.0.0.1'); await new Promise(r => s.once('connect', r)); return s; } });
  let client;
  try {
    client = await tunnel(`http://127.0.0.1:${c.guardPort}`, 'example.com', 443, 500);
    const data = new Promise(r => client.once('data', r)); client.resume(); client.write('hello'); assert.equal((await data).toString(), 'hello');
    const closed = new Promise(r => client.once('close', r)); valid = false; await g.check(); await closed;
    assert.equal(g.state.state, 'blocked'); await assert.rejects(tunnel(`http://127.0.0.1:${c.guardPort}`, 'example.com', 443, 500));
  } finally { client?.destroy(); await g.close(); for (const s of echoSockets) s.destroy(); await new Promise(r => echo.close(r)); }
});
test('validation expiry closes a stream even if a subsequent probe hangs', async () => {
  const c = profile(await port()); let calls = 0;
  const g = await startGuard(c, { persist: false, snapshot: async () => ['Node'], probe: async () => { if (++calls > 1) return new Promise(() => {}); return { country: 'US' }; } });
  try { await new Promise(r => setTimeout(r, 1300)); assert.equal(g.state.state, 'blocked'); assert.equal(g.state.expiresAt, 0); } finally { await g.close(); }
});
test('loopback CONNECT is rejected', async () => {
  const c = profile(await port()); const g = await startGuard(c, { persist: false, snapshot: async () => ['Node'], probe: async () => ({ country: 'US' }) });
  try { await assert.rejects(tunnel(`http://127.0.0.1:${c.guardPort}`, '127.0.0.1', 443, 300)); assert.equal(g.state.state, 'ready'); } finally { await g.close(); }
});
test('unsupported IP-check targets cannot invalidate a verified route or disconnect another tunnel', async () => {
  const connections=new Set(),echo=net.createServer(s=>{connections.add(s);s.on('close',()=>connections.delete(s));s.pipe(s);});
  await new Promise(r=>echo.listen(0,'127.0.0.1',r));
  const c={...profile(await port()),intervalMs:30000,ttlMs:60000};let dials=0;
  const g=await startGuard(c,{persist:false,snapshot:async()=>['Node'],probe:async()=>({country:'US'}),inspect:async()=>{},tunnel:async()=>{dials++;const s=net.connect(echo.address().port,'127.0.0.1');await new Promise(r=>s.once('connect',r));return s;}});
  let client;
  try {
    client=await tunnel(`http://127.0.0.1:${c.guardPort}`,'example.com',443,500);client.resume();
    const expires=g.state.expiresAt;
    for(const [host,p] of [['1.1.1.1',443],['127.0.0.1',443],['[::1]',443],['example.com',8443],['a:b@example.com',443]]) {
      await assert.rejects(tunnel(`http://127.0.0.1:${c.guardPort}`,host,p,500));
      assert.equal(g.state.state,'ready',host);assert.equal(g.state.expiresAt,expires,'request refusal cannot extend or erase route evidence');
      assert.equal(dials,1,'unsupported targets must never reach upstream');
      const received=new Promise(r=>client.once('data',r));client.write('still-protected');assert.equal((await received).toString(),'still-protected');
    }
  } finally {client?.destroy();await g.close();for(const s of connections)s.destroy();await new Promise(r=>echo.close(r));}
});
test('wrong exit country does not grant a ready state', async () => {
  const c = profile(await port()); const g = await startGuard(c, { persist: false, snapshot: async () => ['Node'], probe: async () => ({ country: 'DE' }) });
  try { assert.equal(g.state.state, 'blocked'); assert.ok(g.state.reason.includes('country')); } finally { await g.close(); }
});
test('one upstream target failure preserves a verified route and unrelated tunnel without extending freshness', async () => {
  const streams=new Set(),echo=net.createServer(s=>{streams.add(s);s.on('close',()=>streams.delete(s));s.pipe(s);});
  await new Promise(r=>echo.listen(0,'127.0.0.1',r));
  const c={...profile(await port()),intervalMs:30000,ttlMs:60000};let healthy=true,dials=0;
  const g=await startGuard(c,{persist:false,snapshot:async()=>{if(!healthy)throw Error('wrong route');return ['Node'];},probe:async()=>({country:'US'}),inspect:async()=>{},tunnel:async(_proxy,host)=>{dials++;if(host==='assets-proxy.anthropic.com')throw Error('remote failure with secret URL and token');const s=net.connect(echo.address().port,'127.0.0.1');await new Promise(r=>s.once('connect',r));return s;}});
  let client;
  try{
    client=await tunnel(`http://127.0.0.1:${c.guardPort}`,'example.com',443,500);client.resume();const expires=g.state.expiresAt;
    await assert.rejects(tunnel(`http://127.0.0.1:${c.guardPort}`,'assets-proxy.anthropic.com',443,500));
    assert.equal(g.state.state,'ready');assert.equal(g.state.expiresAt,expires);assert.equal(dials,2);
    assert.deepEqual({...g.state.lastConnectionFailure,at:null},{at:null,stage:'upstream',reasonCode:'request-failed',target:'claude-assets',scope:'single-request'});
    assert.ok(!JSON.stringify(g.state).includes('secret URL'));
    const reply=new Promise(r=>client.once('data',r));client.write('existing stream remains protected');assert.equal((await reply).toString(),'existing stream remains protected');
    const closed=new Promise(r=>client.once('close',r));healthy=false;await g.check();await closed;
    assert.equal(g.state.state,'blocked');await assert.rejects(tunnel(`http://127.0.0.1:${c.guardPort}`,'example.com',443,500));assert.equal(dials,2);
  }finally{client?.destroy();await g.close();for(const s of streams)s.destroy();await new Promise(r=>echo.close(r));}
});
test('failed actual connection-chain verification still closes unrelated streams', async () => {
  const streams=new Set(),echo=net.createServer(s=>{streams.add(s);s.on('close',()=>streams.delete(s));s.pipe(s);});await new Promise(r=>echo.listen(0,'127.0.0.1',r));
  const c={...profile(await port()),intervalMs:30000,ttlMs:60000};let valid=true,client;
  const g=await startGuard(c,{persist:false,snapshot:async()=>['Node'],probe:async()=>({country:'US'}),inspect:async()=>{if(!valid)throw Error('wrong chain');},tunnel:async()=>{const s=net.connect(echo.address().port,'127.0.0.1');await new Promise(r=>s.once('connect',r));return s;}});
  try{client=await tunnel(`http://127.0.0.1:${c.guardPort}`,'example.com',443,500);client.resume();const closed=new Promise(r=>client.once('close',r));valid=false;await assert.rejects(tunnel(`http://127.0.0.1:${c.guardPort}`,'assets-proxy.anthropic.com',443,500));await closed;assert.equal(g.state.state,'blocked');assert.equal(g.state.lastConnectionFailure.stage,'connection-chain');assert.equal(g.state.lastConnectionFailure.scope,'protected-route');}
  finally{client?.destroy();await g.close();for(const s of streams)s.destroy();await new Promise(r=>echo.close(r));}
});
test('Guard blocks all known telemetry hosts in stealth and paranoid independently of usage settings', async () => {
  const telemetry=require('../runtime/telemetry.cjs');
  for(const mode of ['stealth','paranoid'])for(const nonessentialTraffic of ['blocked','allowed']){
    const c={...profile(await port()),telemetry:mode,nonessentialTraffic};const dialed=[];
    const g=await startGuard(c,{persist:false,snapshot:async()=>['Node'],probe:async()=>({country:'US'}),tunnel:async(_proxy,host)=>{dialed.push(host);throw Error('fixture upstream unavailable');}});
    try{
      for(const host of telemetry.domains)await assert.rejects(tunnel(`http://127.0.0.1:${c.guardPort}`,host,443,500));
      assert.deepEqual(dialed,[]);
      await assert.rejects(tunnel(`http://127.0.0.1:${c.guardPort}`,'api.anthropic.com',443,500));
      assert.deepEqual(dialed,['api.anthropic.com']);
      assert.equal(g.state.state,'ready');
    }finally{await g.close();}
  }
});
test('explicit developer domains remain available during protected-route failure', async () => {
  const connections = new Set(); const echo = net.createServer(s => { connections.add(s); s.on('close', () => connections.delete(s)); s.pipe(s); }); await new Promise(r => echo.listen(0, '127.0.0.1', r));
  const c = { ...profile(await port()), rulesHostSuffixes: ['corp.example.com'], rulesUpstream: 'http://127.0.0.1:54321' }; let used;
  const g = await startGuard(c, { persist: false, snapshot: async () => { throw Error('offline'); }, tunnel: async address => { used = address; const s = net.connect(echo.address().port, '127.0.0.1'); await new Promise(r => s.once('connect', r)); return s; } }); let client;
  try {
    client = await tunnel(`http://127.0.0.1:${c.guardPort}`, 'git.corp.example.com', 443, 500); assert.equal(used, c.rulesUpstream);
    const data = new Promise(r => client.once('data', r)); client.resume(); client.write('developer'); assert.equal((await data).toString(), 'developer');
    await assert.rejects(tunnel(`http://127.0.0.1:${c.guardPort}`, 'evilcorp.example.com', 443, 500)); assert.equal(g.state.state, 'blocked');
  } finally { client?.destroy(); await g.close(); for (const s of connections) s.destroy(); await new Promise(r => echo.close(r)); }
});
test('controller Unix socket uses API and honours malformed JSON errors', async () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path'); const http = require('node:http');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-sock-')); const socket = path.join(dir, 'controller.sock');
  const server = http.createServer((q, r) => r.end(q.url === '/good' ? '{"ok":true}' : 'bad'));
  await new Promise(r => server.listen(socket, r));
  try { const c = { controller: { socketPath: socket }, timeoutMs: 200 }; assert.deepEqual(await controller(c, '/good'), { ok: true }); await assert.rejects(controller(c, '/bad'), /JSON/); } finally { await new Promise(r => server.close(r)); fs.rmSync(dir, { recursive: true, force: true }); }
});
