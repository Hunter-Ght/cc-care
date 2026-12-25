'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const cp = require('node:child_process');

const cfg = require('../runtime/config.cjs');
const manual = require('../runtime/manual-nodes.cjs');
const engine = require('../runtime/private-engine.cjs');
const desktop = require('../runtime/desktop.cjs');
const YAML = require('yaml');

function fixture(t) {
  const prev = process.env.CAC_HOME;
  // The nested controller socket must also fit under macOS CI's long TMPDIR.
  const tempRoot = process.platform === 'darwin' ? '/private/tmp' : os.tmpdir();
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(tempRoot, 'ccmanual-')));
  process.env.CAC_HOME = dir;
  t.after(() => {
    if (prev === undefined) delete process.env.CAC_HOME;
    else process.env.CAC_HOME = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir };
}

test('parseStaticProxy handles IPRoyal IP:port:user:pass, user:pass@IP:port, URLs, colons/@ in passwords and domains', () => {
  // 1. IPRoyal default IP:port:username:password (with ':' and '@' inside password)
  const r1 = manual.parseStaticProxy('191.116.125.248:12324:ispuser:p@ss:word:99', { protocol: 'socks5', name: 'IPRoyal-US-ISP' });
  assert.deepEqual(r1.node, {
    type: 'socks5',
    name: 'IPRoyal-US-ISP',
    server: '191.116.125.248',
    port: 12324,
    username: 'ispuser',
    password: 'p@ss:word:99'
  });
  assert.equal(r1.summary.hasAuth, true);

  // 2. HTTP protocol selection
  const r2 = manual.parseStaticProxy('191.116.125.248:12323:ispuser:secret123', { protocol: 'http', name: '' });
  assert.equal(r2.node.type, 'http');
  assert.equal(r2.node.name, 'HTTP-191.116.125.248');
  assert.equal(r2.node.port, 12323);
  assert.equal(r2.node.tls, undefined);

  // 3. username:password@host:port (including email-style user or @ in password)
  const r3 = manual.parseStaticProxy('user@mail.com:p@ss:12@203.0.113.55:12324', { protocol: 'socks5', name: 'ISP-Alt' });
  assert.equal(r3.node.server, '203.0.113.55');
  assert.equal(r3.node.port, 12324);
  assert.equal(r3.node.username, 'user@mail.com');
  assert.equal(r3.node.password, 'p@ss:12');

  // 4. socks5:// and http:// URLs with URL-encoded credentials & fragment name
  const r4 = manual.parseStaticProxy('socks5://u%3A1:p%40ss%3A2@Geo.IPRoyal.com:12324#IPRoyal-JP', { protocol: 'http' });
  assert.equal(r4.node.type, 'socks5', 'explicit socks5:// scheme wins');
  assert.equal(r4.node.server, 'geo.iproyal.com');
  assert.equal(r4.node.port, 12324);
  assert.equal(r4.node.username, 'u:1');
  assert.equal(r4.node.password, 'p@ss:2');
  assert.equal(r4.node.name, 'IPRoyal-JP');

  const r5 = manual.parseStaticProxy('http://alice:bob@198.51.100.9:12323');
  assert.equal(r5.node.type, 'http');
  assert.equal(r5.node.server, '198.51.100.9');
  assert.equal(r5.node.port, 12323);

  // 5. host:port without credentials
  const r6 = manual.parseStaticProxy('198.51.100.10:12324', { protocol: 'socks5' });
  assert.equal(r6.node.username, undefined);
  assert.equal(r6.node.password, undefined);
  assert.equal(r6.summary.hasAuth, false);
});

test('parseStaticProxy rejects https://, airport links, loopback/fake-IP, bad ports and never leaks credentials in errors', () => {
  const secretPass = 'SUPER_SECRET_PASSWORD_9988';
  const cases = [
    [`https://ispuser:${secretPass}@191.116.125.248:12323`, /HTTP CONNECT/],
    [`vless://uuid@191.116.125.248:443#test`, /节点分享链接/],
    [`127.0.0.1:12324:ispuser:${secretPass}`, /IPv4|回环/],
    [`198.18.0.1:12324:ispuser:${secretPass}`, /IPv4|回环|fake-IP/],
    [`191.116.125.248:0:ispuser:${secretPass}`, /无法识别|端口/],
    [`191.116.125.248:70000:ispuser:${secretPass}`, /无法识别|端口/],
    [`socks5://ispuser:${secretPass}@191.116.125.248`, /端口号/],
    [`socks5://ispuser:${secretPass}@191.116.125.248:12324/path?a=1`, /路径或额外查询参数/],
    [`191.116.125.248:12324:ispuser:${secretPass}\n191.116.125.249:12324:u:p`, /单行/],
    [`not-valid:${secretPass}`, /无法识别/]
  ];
  for (const [raw, pattern] of cases) {
    assert.throws(() => manual.parseStaticProxy(raw, { protocol: 'socks5' }), err => {
      assert.match(err.message, pattern);
      assert.equal(err.message.includes(secretPass), false, 'error must never echo password');
      assert.equal(err.message.includes('ispuser'), false, 'error must never echo username');
      return true;
    });
  }
  assert.throws(() => manual.parseStaticProxy('191.116.125.248:12324:u:p', { name: 'DIRECT' }), /保留名/);
  assert.equal(desktop.redact(`failed socks5://alice:${secretPass}@191.116.125.248:12324`), 'failed socks5://191.116.125.248:12324');
});

test('add/list/remove store per-entry 0600 YAML without leaking secrets, integrate with two-hop private-engine, and refuse deleting active entry', async t => {
  const { dir } = fixture(t);
  const env = 'work';
  const secretUser = 'ipr_user_77';
  const secretPass = 'ipr_pass_secret_XYZ';

  // Read-only list on fresh draft env creates nothing
  const empty = manual.list(env);
  assert.deepEqual(empty, { environment: env, nodes: [] });
  assert.equal(fs.existsSync(path.join(cfg.envDir(env), 'manual-nodes')), false);

  // Add first static proxy via desktop stdin subprocess (matches macOS Swift client)
  const sub = await new Promise(resolve => {
    const p = cp.spawn(process.execPath, ['bin/desktop.cjs', 'private-manual-node-add', env], {
      cwd: path.resolve(__dirname, '..'),
      env: process.env
    });
    let stdout = '', stderr = '';
    p.stdout.on('data', b => { stdout += b; });
    p.stderr.on('data', b => { stderr += b; });
    p.on('exit', code => resolve({ code, stdout, stderr }));
    p.stdin.end(JSON.stringify({
      env,
      raw: `191.116.125.248:12324:${secretUser}:${secretPass}`,
      protocol: 'socks5',
      name: 'IPRoyal-US-ISP'
    }));
  });
  assert.equal(sub.code, 0, sub.stderr);
  assert.equal(sub.stdout.includes(secretUser), false, 'stdout must never leak username');
  assert.equal(sub.stdout.includes(secretPass), false, 'stdout must never leak password');
  const first = JSON.parse(sub.stdout);
  assert.equal(first.name, 'IPRoyal-US-ISP');
  assert.equal(first.type, 'socks5');
  assert.equal(first.server, '191.116.125.248');
  assert.equal(first.port, 12324);
  assert.equal(first.hasAuth, true);
  assert.equal(first.nodes.length, 1);
  assert.equal(first.nodes[0].supported, true);
  assert.match(first.nodes[0].transportNotice, /未加密/);

  // Verify permissions and secret separation on disk
  const entryDir = path.dirname(first.file);
  assert.equal(fs.statSync(entryDir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(first.file).mode & 0o777, 0o600);
  const metaText = fs.readFileSync(path.join(entryDir, 'meta.json'), 'utf8');
  assert.equal(metaText.includes(secretUser), false, 'meta.json must not contain username');
  assert.equal(metaText.includes(secretPass), false, 'meta.json must not contain password');
  const yamlDoc = YAML.parse(fs.readFileSync(first.file, 'utf8'));
  assert.equal(yamlDoc.proxies[0].username, secretUser);
  assert.equal(yamlDoc.proxies[0].password, secretPass);

  // Duplicate name refused
  assert.throws(() => manual.add({
    env,
    raw: '198.51.100.2:12324:u2:p2',
    protocol: 'socks5',
    name: 'IPRoyal-US-ISP'
  }), /同名静态代理/);

  // Add second static proxy: first entry's hash remains untouched
  const second = manual.add({
    env,
    raw: '198.51.100.2:12323:u2:p2',
    protocol: 'http',
    name: 'IPRoyal-JP-HTTP'
  });
  const listed = manual.list(env);
  assert.equal(listed.nodes.length, 2);
  assert.equal(listed.nodes[0].hash, first.hash, 'adding second entry must not change first entry hash');

  // Plan & apply two-hop private connection: transit (VLESS) -> final exit (IPRoyal SOCKS5)
  const transitFile = path.join(dir, 'transit.yaml');
  const transitYaml = YAML.stringify({
    proxies: [{
      name: 'Airport-Relay',
      type: 'vless',
      server: '198.51.100.99',
      port: 443,
      uuid: '11111111-2222-3333-4444-555555555555',
      tls: true,
      servername: 'relay.example.com'
    }]
  });
  fs.writeFileSync(transitFile, transitYaml, { mode: 0o600 });
  const fakeBin = path.join(dir, 'fake-claude');
  fs.writeFileSync(fakeBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const fakeMihomo = path.join(dir, 'fake-mihomo');
  fs.writeFileSync(fakeMihomo, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const deps = {
    interfaces: () => ['en0'],
    bundled: () => ({ executable: fakeMihomo, sha256: cfg.hash(fs.readFileSync(fakeMihomo)), version: 'v1.19.32' })
  };

  const plan = engine.plan({
    env,
    source: first.file,
    sourceHash: first.hash,
    sourceLabel: first.name,
    sourceClient: 'file',
    node: first.name,
    country: 'US',
    interfaceName: 'en0',
    binary: fakeBin,
    transit: {
      name: 'Airport-Relay',
      source: transitFile,
      hash: cfg.hash(transitYaml),
      label: 'transit.yaml',
      client: 'file',
      mlkem: false
    }
  }, deps);
  engine.apply(env, plan.id, deps);

  // Removing active entry is refused; removing unused second entry succeeds
  assert.throws(() => manual.remove(env, first.id), /正被当前环境使用/);
  const removed = manual.remove(env, second.id);
  assert.equal(removed.removed, true);
  assert.equal(manual.list(env).nodes.length, 1);

  // Verify active connection's generated config preserves dialer-proxy -> Airport-Relay and IPRoyal exit
  const loaded = cfg.load(env);
  assert.equal(loaded.expectedNode, 'IPRoyal-US-ISP');
  assert.equal(loaded.engine.transit.name, 'Airport-Relay');
  const review = engine.review(loaded, deps);
  assert.equal(review.source.state, 'unchanged');
});
