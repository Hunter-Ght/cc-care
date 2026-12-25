'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const YAML = require('../runtime/dependencies.cjs')('yaml');
const cfg = require('../runtime/config.cjs');
const engine = require('../runtime/private-engine.cjs');
const route = require('../runtime/private-route.cjs');
const refresh = require('../runtime/transit-refresh.cjs');
const ep = require('../runtime/node-endpoint.cjs');
const devAccel = require('../runtime/dev-acceleration.cjs');
const probe = require('../runtime/node-probe.cjs');

function makeVless(name, server, port = 443) {
  return {
    name,
    type: 'vless',
    server,
    port,
    uuid: 'f0ccf431-0922-4ae2-9119-ae051d2d2da4',
    tls: true,
    network: 'tcp',
    servername: 'fixture.invalid',
    'reality-opts': { 'public-key': 'fixture-pub', 'short-id': '01' },
    encryption: 'none'
  };
}

async function fixture(fn) {
  const prev = process.env.CAC_HOME;
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/private/tmp' : os.tmpdir(), 'cac-tpool-')));
  const home = path.join(dir, 'home');
  process.env.CAC_HOME = home;
  try {
    const finalNode = makeVless('Fixed-US-VPS', '203.0.113.10', 443);
    const exitFile = path.join(dir, 'exit.yaml');
    fs.writeFileSync(exitFile, YAML.stringify({ proxies: [finalNode] }), { mode: 0o600 });

    const transitNodes = [
      makeVless('HK-Transit-1', '198.51.100.11', 8443),
      makeVless('SG-Transit-2', '198.51.100.12', 8443),
      makeVless('JP-Transit-3', '198.51.100.13', 8443)
    ];
    const transitFile = path.join(dir, 'transit.yaml');
    fs.writeFileSync(transitFile, YAML.stringify({ proxies: transitNodes }), { mode: 0o600 });

    const deps = {
      interfaces: () => ['en0'],
      bundled: () => ({ executable: process.execPath, sha256: cfg.hash(fs.readFileSync(process.execPath)) }),
      sessions: () => ({ busy: false, serviceLoaded: false, sessions: [] })
    };
    await fn({ dir, home, finalNode, exitFile, transitNodes, transitFile, deps });
  } finally {
    if (prev === undefined) delete process.env.CAC_HOME;
    else process.env.CAC_HOME = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('multi-node transit pool generates Mihomo fallback/url-test group for transit only while locking fixed final exit', () => fixture(async ({ exitFile, transitFile, finalNode, transitNodes, deps }) => {
  const tHash = cfg.hash(fs.readFileSync(transitFile));
  const transitInput = {
    strategy: 'fallback',
    selection: 'nodes',
    members: transitNodes.map(n => ({ name: n.name, source: transitFile, hash: tHash, label: 'Airport', client: 'file', mlkem: false }))
  };

  const p = engine.plan({
    env: 'work',
    source: exitFile,
    node: finalNode.name,
    country: 'US',
    interfaceName: 'en0',
    port: 17899,
    guardPort: 17900,
    dnsPort: 17901,
    transit: transitInput
  }, deps);

  assert.equal(p.transitPool.strategy, 'fallback');
  assert.equal(p.transitPool.total, 3);
  assert.deepEqual(p.transitPool.members.map(m => m.name), ['HK-Transit-1', 'SG-Transit-2', 'JP-Transit-3']);
  assert.ok(!JSON.stringify(p).includes('fixture-pub'), 'preview must never leak credentials');

  engine.apply('work', p.id, deps);
  const c = cfg.load('work');
  const gen = engine.configuration(c);

  // Transit group is fallback with exact 3 audited members; zero DIRECT anywhere
  const tGroup = gen['proxy-groups'].find(g => g.name === 'cac-work-transit');
  assert.ok(tGroup);
  assert.equal(tGroup.type, 'fallback');
  assert.deepEqual(tGroup.proxies, ['HK-Transit-1', 'SG-Transit-2', 'JP-Transit-3']);
  assert.equal(gen['proxy-providers']['cccare-private'].override['dialer-proxy'], 'cac-work-transit');

  // Final exit group remains single fixed Selector
  const finalGroup = gen['proxy-groups'].find(g => g.name === c.routeRoot);
  assert.equal(finalGroup.type, 'select');
  assert.deepEqual(finalGroup.proxies, undefined); // uses proxy-providers: ['cccare-private']
  assert.deepEqual(gen.dns.fallback, []);
  assert.equal(gen.tun.enable, false);
  assert.equal(gen.ipv6, false);

  // verifyInventory checks exact group type, member set and returns activeTransit
  const fakeProxies = {
    'cac-work-transit': { type: 'Fallback', all: ['HK-Transit-1', 'SG-Transit-2', 'JP-Transit-3'], now: 'SG-Transit-2' },
    'HK-Transit-1': { type: 'Vless' },
    'SG-Transit-2': { type: 'Vless' },
    'JP-Transit-3': { type: 'Vless' }
  };
  const inv = route.verifyInventory(c, fakeProxies, {});
  assert.equal(inv.activeTransit, 'SG-Transit-2');
  assert.equal(inv.transitPool.total, 3);

  // Tampered group (extra DIRECT or foreign member or wrong type) must refuse fail-closed
  assert.throws(() => route.verifyInventory(c, { ...fakeProxies, 'cac-work-transit': { type: 'Fallback', all: ['HK-Transit-1', 'DIRECT'], now: 'HK-Transit-1' } }, {}), /未经审核/);
  assert.throws(() => route.verifyInventory(c, { ...fakeProxies, 'cac-work-transit': { type: 'Selector', all: ['HK-Transit-1', 'SG-Transit-2', 'JP-Transit-3'], now: 'HK-Transit-1' } }, {}), /类型不匹配/);
  assert.throws(() => route.verifyInventory(c, { ...fakeProxies, 'cac-work-transit': { type: 'Fallback', all: ['HK-Transit-1', 'SG-Transit-2', 'JP-Transit-3'], now: 'DIRECT' } }, {}), /不在已审核/);

  // verifyConnection accepts any audited pool member + group, refuses DIRECT / unknown proxy / wrong port
  const goodConn = { metadata: { type: 'Inner', destinationIP: finalNode.server, destinationPort: String(finalNode.port) }, chains: ['SG-Transit-2', 'cac-work-transit'] };
  assert.equal(route.verifyConnection(c, [goodConn]).activeTransit, 'SG-Transit-2');
  for (const badChains of [['DIRECT'], ['Evil-Node', 'cac-work-transit'], ['DIRECT', 'cac-work-transit'], []]) {
    assert.throws(() => route.verifyConnection(c, [{ ...goodConn, chains: badChains }]), /无法核验/);
  }

  // Dev acceleration via transit binds listener to the pool group
  const devCfg = { ...c, engine: { ...c.engine, devAcceleration: { via: 'transit', categories: ['github'], port: 17905 } } };
  assert.equal(devAccel.match(devCfg, 'github.com').isPool, true);
  assert.deepEqual(devAccel.match(devCfg, 'github.com').route, ['cac-work-transit']);
}));

test('whole-subscription transit pool supports url-test, skips placeholders/final collisions, and enforces 300-node cap', () => fixture(async ({ dir, exitFile, finalNode, deps }) => {
  const subFile = path.join(dir, 'sub.yaml');
  const proxies = [
    { name: '剩余流量：88 GB', type: 'vless', server: '8.8.8.8', port: 8, uuid: 'f0ccf431-0922-4ae2-9119-ae051d2d2da4', tls: true },
    finalNode, // collides with final exit -> skipped automatically in subscription mode
    makeVless('Pool-A', '198.51.100.21', 443),
    makeVless('Pool-B', '198.51.100.22', 443)
  ];
  fs.writeFileSync(subFile, YAML.stringify({ proxies }), { mode: 0o600 });
  const subHash = cfg.hash(fs.readFileSync(subFile));

  const p = engine.plan({
    env: 'subenv',
    source: exitFile,
    node: finalNode.name,
    country: 'US',
    interfaceName: 'en0',
    port: 17899,
    guardPort: 17900,
    dnsPort: 17901,
    transit: { strategy: 'url-test', selection: 'subscription', source: subFile, hash: subHash, label: 'MySub', client: 'file', mlkem: false }
  }, deps);
  assert.equal(p.transitPool.strategy, 'url-test');
  assert.deepEqual(p.transitPool.members.map(m => m.name), ['Pool-A', 'Pool-B']);
  engine.apply('subenv', p.id, deps);
  const c = cfg.load('subenv');
  const tGroup = engine.configuration(c)['proxy-groups'].find(g => g.name === 'cac-subenv-transit');
  assert.equal(tGroup.type, 'url-test');
  assert.equal(tGroup.tolerance, 50);

  // Over-300 explicit pool is refused
  const tooMany = Array.from({ length: 301 }, (_, i) => ({ name: 'N' + i, source: subFile, hash: subHash, label: 'S', client: 'file', mlkem: false }));
  assert.throws(() => engine.plan({
    env: 'capenv',
    source: exitFile,
    node: finalNode.name,
    country: 'US',
    interfaceName: 'en0',
    port: 17910,
    guardPort: 17911,
    dnsPort: 17912,
    transit: { strategy: 'fallback', selection: 'nodes', members: tooMany }
  }, deps), /最多 300/);
}));

test('domain-based transit pool resolves & pins all members via resolvePlan with explicit DNS consent', () => fixture(async ({ dir, exitFile, finalNode, deps }) => {
  const domFile = path.join(dir, 'dom-transit.yaml');
  fs.writeFileSync(domFile, YAML.stringify({
    proxies: [
      makeVless('Dom-1', 't1.example.com', 8443),
      makeVless('Dom-2', 't2.example.com', 8443)
    ]
  }), { mode: 0o600 });
  const domHash = cfg.hash(fs.readFileSync(domFile));
  const input = {
    env: 'domenv',
    source: exitFile,
    node: finalNode.name,
    country: 'US',
    interfaceName: 'en0',
    port: 17899,
    guardPort: 17900,
    dnsPort: 17901,
    transit: {
      strategy: 'fallback',
      selection: 'nodes',
      members: [
        { name: 'Dom-1', source: domFile, hash: domHash, label: 'Dom', client: 'file', mlkem: false },
        { name: 'Dom-2', source: domFile, hash: domHash, label: 'Dom', client: 'file', mlkem: false }
      ]
    }
  };
  const queried = [];
  const resDeps = {
    ...deps,
    lookup: async host => { queried.push(host); return [host === 't1.example.com' ? '1.1.1.1' : '8.8.8.8']; },
    reach: async () => true,
    bindAddress: () => '192.0.2.5',
    probeQuality: async () => ({ reachable: true, lossRate: 0, medianMs: 12 })
  };

  await assert.rejects(ep.resolvePlan(input, resDeps), /中转池包含域名节点/);
  const p = await ep.resolvePlan({ ...input, acknowledgeEndpointDNS: true }, resDeps);
  engine.apply('domenv', p.id, deps);
  const c = cfg.load('domenv');
  const hops = route.outerHops(c);
  assert.deepEqual(hops.map(h => h.server), ['1.1.1.1', '8.8.8.8']);
  assert.equal(c.engine.transit.members[0].endpoint.domain, 't1.example.com');
  assert.equal(c.engine.transit.members[1].endpoint.domain, 't2.example.com');
  assert.ok(queried.includes('t1.example.com') && queried.includes('t2.example.com'));
}));

test('transit-refresh prunes deleted pool members cleanly, refuses when all members vanish or final exit vanishes, and blocks security downgrade', () => fixture(async ({ dir, exitFile, transitFile, finalNode, transitNodes, deps }) => {
  const tHash = cfg.hash(fs.readFileSync(transitFile));
  const p = engine.plan({
    env: 'refenv',
    source: exitFile,
    node: finalNode.name,
    country: 'US',
    interfaceName: 'en0',
    port: 17899,
    guardPort: 17900,
    dnsPort: 17901,
    transit: {
      strategy: 'fallback',
      selection: 'nodes',
      members: transitNodes.map(n => ({ name: n.name, source: transitFile, hash: tHash, label: 'Airport', client: 'file', mlkem: false }))
    }
  }, deps);
  engine.apply('refenv', p.id, deps);

  // 1. Delete one transit member from source -> refresh auto-prunes it and preserves final exit byte-for-byte
  fs.writeFileSync(transitFile, YAML.stringify({ proxies: [transitNodes[0], transitNodes[2]] }), { mode: 0o600 });
  const rp = await refresh.plan({ env: 'refenv' }, deps);
  assert.equal(rp.isPool, true);
  assert.equal(rp.memberCount, 2);
  assert.deepEqual(rp.removedMembers, ['SG-Transit-2']);
  assert.equal(rp.finalExitUnchanged, true);
  refresh.apply('refenv', rp.id, deps);
  const updated = cfg.load('refenv');
  assert.deepEqual(updated.engine.transit.members.map(m => m.name), ['HK-Transit-1', 'JP-Transit-3']);
  assert.deepEqual(route.read(updated).proxies[0], finalNode);

  // 2. Security downgrade (skip-cert-verify: true) must be refused
  const downgraded = [{ ...transitNodes[0], 'skip-cert-verify': true }, transitNodes[2]];
  fs.writeFileSync(transitFile, YAML.stringify({ proxies: downgraded }), { mode: 0o600 });
  await assert.rejects(refresh.plan({ env: 'refenv' }, deps), /安全降级/);

  // 3. Delete ALL remaining transit members -> refused, existing 2-member pool preserved untouched
  fs.writeFileSync(transitFile, YAML.stringify({ proxies: [makeVless('Unrelated-Only', '198.51.100.99', 8443)] }), { mode: 0o600 });
  await assert.rejects(refresh.plan({ env: 'refenv' }, deps), /所有中转节点均已失效或被删除/);
  assert.deepEqual(cfg.load('refenv').engine.transit.members.map(m => m.name), ['HK-Transit-1', 'JP-Transit-3']);

  // 3b. Pool previews are bound to the profile they were built from.
  fs.writeFileSync(transitFile, YAML.stringify({ proxies: [transitNodes[0], transitNodes[2]] }), { mode: 0o600 });
  const planFile = id => path.join(cfg.envDir('refenv'), 'engine-plans', id + '.json');
  const tampered = await refresh.plan({ env: 'refenv' }, deps);
  const rec = cfg.readJSON(planFile(tampered.id));
  assert.equal(rec.schema, 2);
  cfg.writeJSON(planFile(tampered.id), { ...rec, next: { ...rec.next, expectedCountry: 'CA' } });
  assert.throws(() => refresh.apply('refenv', tampered.id, deps), /拒绝修改环境的其他设置/);
  cfg.writeJSON(planFile(tampered.id), { ...rec, schema: 1 });
  assert.throws(() => refresh.apply('refenv', tampered.id, deps), /需要重新核对/);
  const stale = await refresh.plan({ env: 'refenv' }, deps);
  const managed = path.join(cfg.envDir('refenv'), 'managed.json');
  cfg.writeJSON(managed, { ...cfg.load('refenv'), expectedCountry: 'CA' });
  assert.throws(() => refresh.apply('refenv', stale.id, deps), /预览后发生变化/);
  assert.equal(cfg.load('refenv').expectedCountry, 'CA', 'the newer setting is never overwritten');
  cfg.writeJSON(managed, { ...cfg.load('refenv'), expectedCountry: 'US' });

  // 4. transitHealth handles pool cleanly
  const health = await probe.transitHealth(cfg.load('refenv'), {
    localAddress: '192.0.2.5',
    probeQuality: async ip => ({ reachable: ip === '198.51.100.13', lossRate: 0, medianMs: 25 })
  });
  assert.equal(health.isPool, true);
  assert.equal(health.poolCount, 2);
  assert.equal(health.currentReachable, true);
  assert.equal(health.currentMs, 25);
}));

for (const outcome of ['verified', 'restored', 'stopped', 'switched']) {
  test(`Guard pool replacement: ${outcome}, with no profile or final-node rewrite`, () => fixture(async ({ exitFile, transitFile, finalNode, transitNodes, deps }) => {
    const net = require('node:net');
    const guard = require('../runtime/guard.cjs');
    const runtime = require('../runtime/transit-runtime.cjs');
    const listener = net.createServer();
    await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
    const guardPort = listener.address().port;
    await new Promise(resolve => listener.close(resolve));
    const tHash = cfg.hash(fs.readFileSync(transitFile));
    const plan = engine.plan({
      env: 'livepool', source: exitFile, node: finalNode.name, country: 'US',
      interfaceName: 'en0', port: 17899, guardPort, dnsPort: 17901,
      transit: { strategy: 'fallback', selection: 'nodes', members: transitNodes.map(n => ({
        name: n.name, source: transitFile, hash: tHash, label: 'Airport', client: 'file', mlkem: false
      })) }
    }, deps);
    engine.apply('livepool', plan.id, deps);
    const c = cfg.load('livepool');
    const profileFile = path.join(cfg.envDir(c.name), 'managed.json');
    const saved = fs.readFileSync(profileFile);
    const replacements = [];
    let permit = true, failed = false, delayChecks = 0, dials = 0, releaseTrial;
    const trialWaiting = new Promise(resolve => { releaseTrial = resolve; });
    let activeMember = transitNodes[0].name;
    const instance = await guard.startGuard(c, {
      monitor: { sample: () => ({ state: 'verified' }) },
      networkBinding: () => ({signature: cfg.hash('fixed-interface'), interfaceName:'en0', scopedRouteChecked:true}),
      snapshot: async () => ['fixed-exit'],
      probe: async (profile, inspect) => {
        if (outcome==='switched' && activeMember===transitNodes[1].name) {
          await inspect({});
          return {country:'US',ip:'203.0.113.10'};
        }
        if (runtime.current(profile)) {
          // Guard must remain closed even when the new inner route has
          // already started and its exit observation is in flight.
          assert.equal(instance.state.state, 'blocked');
          await assert.rejects(require('../runtime/net.cjs').tunnel('http://127.0.0.1:'+guardPort, 'example.com',443,1000));
          releaseTrial();
          if (outcome === 'stopped') await new Promise(() => {});
          activeMember = transitNodes[1].name;
          return {country:'US',ip:outcome==='restored'?'203.0.113.55':'203.0.113.10'};
        }
        if (failed) throw Object.assign(Error('Upstream CONNECT rejected'), {code:'CC_UPSTREAM_UNREACHABLE'});
        return {country:'US',ip:'203.0.113.10'};
      },
      inspect: async (_profile,_socket,_route,opts) => {opts.onTransit?.(activeMember);},
      tunnel: async () => { dials++;throw Error('unexpected dial'); },
      replaceEngine: async profile => { replacements.push(runtime.current(profile)?.snapshot.record.members.length ?? 0); },
      transitPolicy: () => ({autoFollow:permit&&outcome!=='switched'}),
      poolHealth: async () => {
        delayChecks++;
        if (outcome==='switched') return {[transitNodes[1].name]:60};
      },
      selectTransit: async (_profile,_path,_timeout,opts) => {
        assert.equal(instance.state.state,'blocked');
        assert.equal(opts.method,'PUT');
        activeMember=opts.body.name;
      },
      transitCandidate: profile => refresh.recoveryCandidate(profile,deps),
      recheckBackoffMs:[25,25,250]
    });
    try {
      assert.equal(instance.state.state,'ready');
      fs.writeFileSync(transitFile,YAML.stringify({proxies:transitNodes.slice(1)}),{mode:0o600});
      failed=true;
      await instance.check();
      if (outcome==='stopped') {
        await Promise.race([trialWaiting,new Promise((_,reject)=>setTimeout(()=>reject(Error('trial not reached')),2000))]);
        permit=false;
        await instance.close();
        assert.equal(instance.state.recovery.phase,'stopped');
      } else {
        const deadline=Date.now()+2000;
        while(instance.state.transitRecovery?.phase!==outcome && Date.now()<deadline) {
          await new Promise(resolve=>setTimeout(resolve,15));
        }
        assert.equal(instance.state.transitRecovery?.phase,outcome);
      }
      assert.equal(delayChecks,1);
      assert.equal(dials,0);
      assert.deepEqual(fs.readFileSync(profileFile),saved);
      assert.deepEqual(route.read(c).proxies[0],finalNode);
      if (outcome==='verified') {
        assert.deepEqual(replacements,[2]);
        assert.equal(instance.state.state,'ready');
        assert.equal(route.transit(c).members[0].name,activeMember);
        assert.equal(route.transit(c).members.length,2);
        const manifest=path.join(cfg.envDir(c.name),'private-engine','transit-active.json');
        const tampered=cfg.readJSON(manifest);
        tampered.nodes[0].port++;
        cfg.writeJSON(manifest,tampered);
        assert.throws(()=>runtime.current(c),/认证失败/);
      } else if (outcome==='switched') {
        assert.deepEqual(replacements,[]);
        assert.equal(instance.state.state,'ready');
        assert.equal(instance.state.activeTransit,transitNodes[1].name);
        assert.equal(runtime.current(c),null);
      } else {
        assert.deepEqual(replacements,outcome==='restored'?[2,0]:[2]);
        assert.equal(runtime.current(c),null);
        assert.equal(route.transit(c).members.length,3);
      }
    } finally {
      if(outcome!=='stopped' || instance.state.recovery.phase!=='stopped')await instance.close();
    }
  }));
}

test('failed TCP samples do not declare the entire pool or its remaining members down', () => fixture(async ({exitFile, transitFile, finalNode, transitNodes, deps}) => {
  const nodes = [...transitNodes, ...Array.from({length:4},(_,i)=>makeVless('More-'+i,'198.51.100.'+(20+i)))];
  fs.writeFileSync(transitFile,YAML.stringify({proxies:nodes}),{mode:0o600});
  const hash=cfg.hash(fs.readFileSync(transitFile));
  const p=engine.plan({
    env:'partialpool',source:exitFile,node:finalNode.name,country:'US',interfaceName:'en0',
    port:17899,guardPort:17900,dnsPort:17901,
    transit:{strategy:'fallback',selection:'nodes',members:nodes.map(n=>({
      name:n.name,source:transitFile,hash,client:'file',label:'Airport',mlkem:false
    }))}
  },deps);
  engine.apply('partialpool',p.id,deps);
  const c=cfg.load('partialpool');
  const result=await probe.transitHealth(c,{localAddress:'192.0.2.5',probeQuality:async()=>({reachable:false,lossRate:1})});
  assert.equal(result.currentReachable,null);
  assert.equal(result.recommendRefresh,false);
  assert.match(result.reason,/6\/7/);
}));
