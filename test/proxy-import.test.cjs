'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const YAML = require('../runtime/dependencies.cjs')('yaml');
const policy = require('../runtime/node-policy.cjs');
const nodeHosts = require('../runtime/node-hosts.cjs');
const pi = require('../runtime/proxy-import.cjs');
const subs = require('../runtime/subscriptions.cjs');
const pe = require('../runtime/private-engine.cjs');
const ep = require('../runtime/node-endpoint.cjs');

test('isInfoPlaceholder detects notice placeholders without false-positiving real TLS CDN nodes', () => {
  assert.ok(policy.isInfoPlaceholder({ name: '剩余流量：98.5 GB', type: 'ss', server: '8.8.8.8', port: 8, cipher: 'aes-256-gcm', password: 'x' }));
  assert.ok(policy.isInfoPlaceholder({ name: '套餐到期: 2027-01-01', type: 'vless', server: '1.1.1.1', port: 443, tls: false, uuid: 'u' }));
  assert.ok(policy.isInfoPlaceholder({ name: '强烈推荐使用官方客户端', type: 'ss', server: '8.8.8.8', port: 8 }));
  // Real CDN node on 1.1.1.1:443 with TLS MUST NOT be treated as placeholder
  assert.equal(policy.isInfoPlaceholder({ name: '剩余流量：CDN', type: 'vless', server: '1.1.1.1', port: 443, tls: true, uuid: 'u' }), null);
  assert.equal(policy.isInfoPlaceholder({ name: 'US-01', type: 'vless', server: '1.1.1.1', port: 443, tls: false, uuid: 'u' }), null);
});

test('legacy aliases normalize uid -> uuid and ws-path/ws-headers -> ws-opts while refusing conflicts', () => {
  const r1 = policy.inspect({
    name: 'vless-legacy',
    type: 'vless',
    server: '1.2.3.4',
    port: 443,
    uid: '11111111-1111-1111-1111-111111111111',
    tls: true,
    network: 'ws',
    'ws-path': '/ray',
    'ws-headers': { Host: 'cdn.example.com' }
  });
  assert.equal(r1.node.uuid, '11111111-1111-1111-1111-111111111111');
  assert.equal(r1.node['ws-opts'].path, '/ray');
  assert.equal(r1.node['ws-opts'].headers.Host, 'cdn.example.com');
  assert.equal(r1.node.uid, undefined);
  assert.equal(r1.node['ws-path'], undefined);

  // Existing uuid takes precedence over uid
  const r2 = policy.inspect({
    name: 'vmess-both',
    type: 'vmess',
    server: '1.2.3.4',
    port: 443,
    uuid: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    uid: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
  });
  assert.equal(r2.node.uuid, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');

  // Conflicting ws-path vs ws-opts.path MUST throw
  assert.throws(() => policy.inspect({
    name: 'ws-conflict',
    type: 'vless',
    server: '1.2.3.4',
    port: 443,
    uuid: 'u',
    network: 'ws',
    'ws-path': '/a',
    'ws-opts': { path: '/b' }
  }), /冲突/);

  // Conflicting ws-headers vs ws-opts.headers MUST throw
  assert.throws(() => policy.inspect({
    name: 'ws-hdr-conflict',
    type: 'vless',
    server: '1.2.3.4',
    port: 443,
    uuid: 'u',
    network: 'ws',
    'ws-headers': { Host: 'a.example.com' },
    'ws-opts': { path: '/', headers: { Host: 'b.example.com' } }
  }), /冲突/);
});

test('node-hosts extracts only scoped public IPv4 server entries, resolves aliases safely and drops unrelated/private hosts', async () => {
  const rawHosts = {
    'edge.example.com': 'cname.example.com',
    'cname.example.com': ['45.33.32.156', '45.33.32.157'],
    'private.example.com': '127.0.0.1',
    'claude.ai': '1.2.3.4',
    'loop-a.example.com': 'loop-b.example.com',
    'loop-b.example.com': 'loop-a.example.com'
  };
  const proxies = [
    { name: 'ok', type: 'trojan', server: 'edge.example.com', port: 443, password: 'pw' },
    { name: 'bad', type: 'trojan', server: 'private.example.com', port: 443, password: 'pw' },
    { name: 'cyc', type: 'trojan', server: 'loop-a.example.com', port: 443, password: 'pw' }
  ];
  const scoped = nodeHosts.extract(rawHosts, proxies);
  assert.deepEqual(scoped, { 'edge.example.com': ['45.33.32.156', '45.33.32.157'] });
  assert.equal(scoped['claude.ai'], undefined);
  assert.equal(scoped['private.example.com'], undefined);

  // Subscription parse preserves scoped hosts alongside proxies, never unrelated claude.ai
  const yamlText = YAML.stringify({ hosts: rawHosts, proxies });
  const saved = YAML.parse(subs.parse(yamlText));
  assert.deepEqual(saved.hosts, { 'edge.example.com': ['45.33.32.156', '45.33.32.157'] });

  // node-endpoint resolves via sourceHosts first and pins with resolver: 'source-hosts'
  const pin = await ep.resolveEndpoint(
    { name: 'ok', type: 'trojan', server: 'edge.example.com', port: 443, password: 'pw' },
    'en0',
    {
      localAddress: '192.0.2.10',
      sourceHosts: scoped,
      reach: async ip => ip === '45.33.32.157',
      lookup: async () => { throw Error('DoH must not be called when sourceHosts answers'); }
    }
  );
  assert.equal(pin.address, '45.33.32.157');
  assert.equal(pin.resolver, ep.SOURCE_HOSTS_PIN);
  assert.doesNotThrow(() => ep.validate(pin, { finalHop: true }));
});

test('SSH nodes require inline PEM or password, refuse file paths, warn on missing host-key, and non-SSH still refuses private-key', () => {
  const pem = '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAA=\n-----END OPENSSH PRIVATE KEY-----';
  const ssh = pi.buildSSHNode({
    name: 'vps-ssh',
    server: '45.33.32.156',
    port: 22,
    username: 'ops',
    privateKey: pem
  });
  assert.equal(ssh.type, 'ssh');
  assert.equal(ssh['private-key'], pem);
  assert.ok(policy.warnings(ssh).some(w => w.code === 'host-key'));

  const withHostKey = pi.buildSSHNode({
    name: 'vps-ssh-pinned',
    server: '45.33.32.156',
    port: 22,
    username: 'ops',
    privateKey: pem,
    hostKey: ['ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestKey']
  });
  assert.ok(!policy.warnings(withHostKey).some(w => w.code === 'host-key'));

  // File path in SSH private-key MUST be refused
  assert.throws(() => pi.buildSSHNode({
    name: 'ssh-file',
    server: '45.33.32.156',
    port: 22,
    username: 'ops',
    privateKey: '/Users/someone/.ssh/id_ed25519'
  }), /不能引用本机文件/);

  // Non-SSH protocol with private-key MUST still be refused
  assert.throws(() => policy.validate({
    name: 'trojan-key',
    type: 'trojan',
    server: '45.33.32.156',
    port: 443,
    password: 'pw',
    'private-key': pem
  }), /本机证书文件/);
});

test('Surge .conf parser handles [Proxy], local #!include, symlink refusal, remote include notice and underlying-proxy chains', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-surge-'));
  try {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-surge-out-'));
    try {
      fs.writeFileSync(path.join(dir, 'extra.conf'), '[Proxy]\nHK-Relay = trojan, 45.33.32.10, 443, password=secret, sni=hk.example.com\n');
      fs.writeFileSync(path.join(outside, 'leak.conf'), '[Proxy]\nLeak = trojan, 45.33.32.99, 443, password=bad\n');
      fs.symlinkSync(path.join(outside, 'leak.conf'), path.join(dir, 'sym.conf'));

      const mainConf = [
        '[General]',
        'loglevel = notify',
        '[Proxy]',
        'US-Exit = ss, 45.33.32.20, 8388, encrypt-method=aes-256-gcm, password=pw, underlying-proxy=HK-Relay',
        'JP-TLS = https, 45.33.32.21, 443, user1, pass1, sni=jp.example.com',
        '#!include extra.conf, sym.conf, https://remote.example.com/list.conf'
      ].join('\n');
      const res = pi.parseSurge(mainConf, { root: dir });
      assert.equal(res.format, 'surge');
      assert.deepEqual(res.proxies.map(p => p.name), ['US-Exit', 'JP-TLS', 'HK-Relay']);
      assert.equal(res.chains['US-Exit'], 'HK-Relay');
      assert.equal(res.proxies[1].type, 'http');
      assert.equal(res.proxies[1].tls, true);
      assert.ok(res.warnings.some(w => w.includes('远程 #!include')));
      assert.ok(res.warnings.some(w => w.includes('sym.conf')));
      // Every parsed node passes node-policy validation
      for (const n of res.proxies) policy.validate(n, { allowDomain: true });
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Quantumult X parser converts VLESS WSS and Shadowsocks lines into valid Mihomo nodes', () => {
  const qxText = [
    '[server_local]',
    'vless=45.33.32.30:443, method=none, password=11111111-1111-1111-1111-111111111111, obfs=wss, obfs-host=ws.example.com, obfs-uri=/vless, tls-verification=false, tag=QX-VLESS',
    'shadowsocks=45.33.32.31:8388, method=aes-256-gcm, password=mysecret, obfs=tls, obfs-host=obfs.example.com, tag=QX-SS'
  ].join('\n');
  const res = pi.parseQuantumultX(qxText);
  assert.equal(res.format, 'quantumultx');
  assert.equal(res.proxies.length, 2);
  const v = policy.validate(res.proxies[0], { allowDomain: true });
  assert.equal(v.type, 'vless');
  assert.equal(v.tls, true);
  assert.equal(v.network, 'ws');
  assert.equal(v['ws-opts'].path, '/vless');
  assert.equal(v['ws-opts'].headers.Host, 'ws.example.com');
  assert.equal(v['skip-cert-verify'], true);
  const s = policy.validate(res.proxies[1], { allowDomain: true });
  assert.equal(s.type, 'ss');
  assert.equal(s.plugin, 'obfs');
});

test('discoverLocalSources finds macOS clients, Surge KDDefaults.plist and flags FLEN/age/SakuraCat without decrypting', () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cac-disc-')));
  try {
    const appSupport = path.join(home, 'Library', 'Application Support');
    // 1. Clash Neo YAML
    const neoDir = path.join(appSupport, 'io.github.clash-neo');
    fs.mkdirSync(neoDir, { recursive: true });
    fs.writeFileSync(path.join(neoDir, 'clash-verge.yaml'), YAML.stringify({ proxies: [{ name: 'Neo-US', type: 'trojan', server: '45.33.32.40', port: 443, password: 'pw' }] }));
    // 2. FlClash for oixCloud with FLEN header
    const oixDir = path.join(appSupport, 'com.oixcloud.clash');
    fs.mkdirSync(path.join(oixDir, 'profiles'), { recursive: true });
    fs.writeFileSync(path.join(oixDir, 'profiles', 'sub.yaml'), Buffer.from('FLEN\x00\x01encrypted'));
    // 3. FlClash with age encrypted profile
    const flDir = path.join(appSupport, 'com.follow.clash');
    fs.mkdirSync(path.join(flDir, 'profiles'), { recursive: true });
    fs.writeFileSync(path.join(flDir, 'profiles', 'enc.yaml'), 'age-encryption.org/v1\n-> X25519 abc\n');
    // 4. SakuraCat private directory
    const sakDir = path.join(home, '.config', 'com.vortex.helper');
    fs.mkdirSync(sakDir, { recursive: true });
    fs.writeFileSync(path.join(sakDir, 'config.json'), '{}');
    // 5. Surge custom directory via KDDefaults.plist
    const surgeDir = path.join(home, 'MySurgeProfiles');
    fs.mkdirSync(surgeDir, { recursive: true });
    fs.writeFileSync(path.join(surgeDir, 'Main.conf'), '[Proxy]\nSG-1 = trojan, 45.33.32.50, 443, password=pw\n');
    const surgePrefDir = path.join(appSupport, 'com.nssurge.surge-mac');
    fs.mkdirSync(surgePrefDir, { recursive: true });
    fs.writeFileSync(path.join(surgePrefDir, 'KDDefaults.plist'), `<?xml version="1.0"?><plist version="1.0"><dict><key>ConfigDirectoryPath</key><string>${surgeDir}</string><key>SelectedConfigName</key><string>Main</string></dict></plist>`);

    const found = pi.discoverLocalSources({ home, platform: 'darwin' }).sources;
    assert.ok(found.some(s => s.client === 'Clash Neo' && s.importable && s.nodeCount === 1));
    assert.ok(found.some(s => s.client === 'FlClash for oixCloud' && s.encrypted && s.format === 'flen' && /FLEN/.test(s.error)));
    assert.ok(found.some(s => s.client === 'FlClash' && s.encrypted && s.format === 'age' && /age/.test(s.error)));
    assert.ok(found.some(s => s.client === 'Vortex / SakuraCat' && s.encrypted && /SakuraCat/.test(s.error)));
    assert.ok(found.some(s => s.client === 'Surge' && s.importable && s.selected && s.name === 'Main'));

    // sourceInventory flags placeholder nodes clearly
    const tmpYaml = path.join(home, 'inv.yaml');
    fs.writeFileSync(tmpYaml, YAML.stringify({
      proxies: [
        { name: '剩余流量：12 GB', type: 'ss', server: '8.8.8.8', port: 8, cipher: 'aes-256-gcm', password: 'x' },
        { name: 'Real-US', type: 'trojan', server: '45.33.32.60', port: 443, password: 'pw' }
      ]
    }));
    const inv = pe.sourceInventory(tmpYaml);
    assert.equal(inv.nodes[0].placeholder, true);
    assert.equal(inv.nodes[0].supported, false);
    assert.match(inv.nodes[0].reason, /占位节点/);
    assert.equal(inv.nodes[1].placeholder, false);
    assert.equal(inv.nodes[1].supported, true);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
