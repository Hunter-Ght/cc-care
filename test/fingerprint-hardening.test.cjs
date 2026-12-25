'use strict';
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { spawnSync, spawn } = require('node:child_process');

const cfg = require('../runtime/config.cjs');
const privacy = require('../runtime/privacy.cjs');
const deviceCmd = require('../runtime/device-command.cjs');
const cliSandbox = require('../runtime/cli-network-sandbox.cjs');
const controllerSandbox = require('../runtime/controller-sandbox.cjs');
const browserFp = require('../runtime/browser-fingerprint.cjs');
const browser = require('../runtime/browser.cjs');
const strict = require('../runtime/strict-container.cjs');
const gitGuard = require('../runtime/git-guard.cjs');
const desktop = require('../runtime/desktop.cjs');

let dir;
let prevHome;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-fp-hardening-'));
  prevHome = process.env.CAC_HOME;
  process.env.CAC_HOME = path.join(dir, 'cac-home');
});
afterEach(() => {
  if (prevHome === undefined) delete process.env.CAC_HOME;
  else process.env.CAC_HOME = prevHome;
  fs.rmSync(dir, { recursive: true, force: true });
});

function runHooked(c, source) {
  const file = path.join(dir, `probe-${Date.now()}-${Math.random().toString(16).slice(2)}.cjs`);
  fs.writeFileSync(file, source);
  const env = privacy.inject(c, { ...process.env });
  try {
    return spawnSync(process.execPath, [file], { env, encoding: 'utf8', timeout: 10000 });
  } finally {
    privacy.cleanup(env);
  }
}

test('process-level privacy keeps the real OS account for Keychain, strips virtual/TUN interfaces, pins per-env lanIP, and intercepts sysctl/ioreg MAC', () => {
  const a = cfg.create('env-a', { mode: 'isolated' });
  const b = cfg.create('env-b', { mode: 'isolated' });
  const idA = privacy.identity(a);
  const idB = privacy.identity(b);
  assert.equal(idA.username, undefined, 'no replacement account name is derived');
  assert.notEqual(idA.lanIP, idB.lanIP);
  assert.match(idA.lanIP, /^192\.168\.\d{1,3}\.\d{1,3}$/);

  const probe = `
    const os = require('node:os'), cp = require('node:child_process');
    const ifaces = os.networkInterfaces();
    const external = Object.entries(ifaces).flatMap(([name, list]) => list.filter(x => !x.internal).map(x => ({ name, ...x })));
    console.log(JSON.stringify({
      userStr: os.userInfo().username,
      userBuf: os.userInfo({ encoding: 'buffer' }).username.toString('utf8'),
      ifaceNames: Object.keys(ifaces),
      external,
      sysctlUuid: cp.execFileSync('/usr/sbin/sysctl', ['-n', 'kern.uuid'], { encoding: 'utf8' }).trim(),
      hwUuid: cp.execFileSync('/usr/sbin/sysctl', ['hw.uuid'], { encoding: 'utf8' }).trim(),
      ioregMac: cp.execFileSync('/usr/sbin/ioreg', ['-c', 'IOEthernetInterface'], { encoding: 'utf8' })
    }));
  `;
  const resA = runHooked(a, probe);
  assert.equal(resA.status, 0, resA.stderr);
  const outA = JSON.parse(resA.stdout);
  // Claude names its Keychain item after $USER; a fake os.userInfo() would only disagree with it.
  assert.equal(outA.userStr, os.userInfo().username);
  assert.equal(outA.userBuf, os.userInfo().username);
  assert.equal(outA.ifaceNames.some(n => deviceCmd.HIDDEN_IFACE.test(n)), false);
  assert.ok(outA.external.length >= 1);
  assert.ok(outA.external.every(x => x.mac === idA.mac && x.address === idA.lanIP && (x.family === 'IPv4' || x.family === 4)));
  assert.equal(outA.sysctlUuid.toLowerCase(), idA.uuid.toLowerCase());
  assert.equal(outA.hwUuid, `hw.uuid: ${idA.uuid.toUpperCase()}`);
  assert.ok(outA.ioregMac.includes(idA.mac.replaceAll(':', '').toLowerCase()));

  const resB = runHooked(b, probe);
  assert.equal(resB.status, 0, resB.stderr);
  const outB = JSON.parse(resB.stdout);
  assert.equal(outB.userStr, os.userInfo().username);
  assert.notEqual(outA.external[0].address, outB.external[0].address);
});

test('ifconfig sanitizer strips utun/awdl stanzas and rewrites MAC and non-loopback IPv4', () => {
  const sample = [
    'lo0: flags=8049<UP,LOOPBACK,RUNNING,MULTICAST> mtu 16384',
    '\tinet 127.0.0.1 netmask 0xff000000',
    '\tinet6 ::1 prefixlen 128',
    'en0: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500',
    '\tether aa:bb:cc:dd:ee:ff',
    '\tinet6 fe80::1%en0 prefixlen 64 scopeid 0x4',
    '\tinet 10.0.0.42 netmask 0xffffff00 broadcast 10.0.0.255',
    'utun4: flags=8051<UP,POINTOPOINT,RUNNING,MULTICAST> mtu 1500',
    '\tinet 198.18.0.1 --> 198.18.0.1 netmask 0xffff0000',
    'awdl0: flags=8843<UP,BROADCAST,RUNNING,SIMPLEX,MULTICAST> mtu 1500',
    '\tether 11:22:33:44:55:66',
    ''
  ].join('\n');
  const out = deviceCmd.sanitizeIfconfig(sample, { mac: '02:11:22:33:44:55', lanIP: '192.168.77.88' });
  assert.ok(out.includes('lo0:'));
  assert.ok(out.includes('127.0.0.1'));
  assert.ok(out.includes('ether 02:11:22:33:44:55'));
  assert.ok(out.includes('inet 192.168.77.88 netmask 0xffffff00 broadcast 192.168.77.255'));
  assert.equal(out.includes('aa:bb:cc:dd:ee:ff'), false);
  assert.equal(out.includes('10.0.0.42'), false);
  assert.equal(out.includes('fe80::1'), false);
  assert.equal(out.includes('utun4'), false);
  assert.equal(out.includes('awdl0'), false);
});

test('strict CLI Seatbelt sandbox kernel-blocks external TCP and UDP while allowing Guard and blocking controller', { skip: process.platform !== 'darwin' }, async () => {
  const c = cfg.create('strict-sb', { expectedNode: 'fixture', expectedCountry: 'US', mode: 'guarded' });
  assert.equal(cliSandbox.read(c.name).mode, 'standard');
  const updated = cliSandbox.set({ env: c.name, mode: 'strict' });
  assert.equal(updated.mode, 'strict');
  assert.equal(updated.kernelEgressDenied, true);

  const sockRoot = fs.mkdtempSync('/private/tmp/cac-strict-sb-');
  const ctrlSock = path.join(sockRoot, 'control.sock');
  const sCtrl = net.createServer(s => s.end());
  const sGuard = net.createServer(s => s.end());
  const sDev = net.createServer(s => s.end());
  try {
    await new Promise(r => sCtrl.listen(ctrlSock, r));
    await new Promise(r => sGuard.listen(0, '127.0.0.1', r));
    const guardPort = sGuard.address().port;
    await new Promise(r => sDev.listen(0, '127.0.0.1', r));
    const devPort = sDev.address().port;
    // The developer-download listener leaves through the transit: refused to Claude even in strict mode,
    // where every other loopback port is allowed.
    const profile = { ...c, guardPort, controller: { socketPath: ctrlSock }, engine: { devAcceleration: { categories: ['github'], port: devPort } } };
    const script = `
      const net = require('node:net'), dgram = require('node:dgram');
      const tryTcp = opts => new Promise(r => { const s = net.connect(opts, () => { s.end(); r('allowed'); }); s.on('error', e => r(e.code)); s.setTimeout(800, () => { s.destroy(); r('timeout'); }); });
      const tryUdp = (host, port) => new Promise(r => { const u = dgram.createSocket('udp4'); u.send(Buffer.from('x'), port, host, err => { u.close(); r(err ? err.code : 'sent'); }); });
      (async () => {
        console.log(JSON.stringify({
          guard: await tryTcp({ host: '127.0.0.1', port: ${guardPort} }),
          dev: await tryTcp({ host: '127.0.0.1', port: ${devPort} }),
          ctrlSock: await tryTcp({ path: ${JSON.stringify(ctrlSock)} }),
          extTcp: await tryTcp({ host: '1.1.1.1', port: 443 }),
          extUdp: await tryUdp('8.8.8.8', 53)
        }));
      })();
    `;
    const cmd = controllerSandbox.command(profile, process.execPath, ['-e', script]);
    const result = await new Promise((resolve, reject) => {
      let out = '', err = '';
      const p = spawn(cmd.executable, cmd.args, { stdio: ['ignore', 'pipe', 'pipe'] });
      p.stdout.on('data', b => { out += b; });
      p.stderr.on('data', b => { err += b; });
      p.once('error', reject);
      p.once('exit', code => code === 0 ? resolve(JSON.parse(out)) : reject(Error(`exit ${code}: ${err}`)));
    });
    assert.equal(result.guard, 'allowed');
    assert.ok(['EPERM', 'EACCES'].includes(result.dev), 'developer-download listener must be refused');
    assert.ok(['EPERM', 'EACCES'].includes(result.ctrlSock));
    assert.ok(['EPERM', 'EACCES'].includes(result.extTcp));
    assert.ok(['EPERM', 'EACCES'].includes(result.extUdp));

    // Corrupted sandbox config file must fail closed, never downgrade silently.
    fs.writeFileSync(cliSandbox.file(c.name), '{"schema":999}', { mode: 0o600 });
    assert.throws(() => controllerSandbox.policy(profile), /不一致/);
  } finally {
    await new Promise(r => sCtrl.close(r));
    await new Promise(r => sGuard.close(r));
    await new Promise(r => sDev.close(r));
    fs.rmSync(sockRoot, { recursive: true, force: true });
  }
});

test('browser natural fingerprint mode drops letterboxing and artificial Canvas noise while keeping font hiding, exit region and leak prefs', () => {
  const expectedRegion = { timezone: 'America/New_York', language: 'en-US', locale: 'en-US', languages: ['en-US', 'en'] };
  const nat = browser.preferences(17900, expectedRegion, 'compatible', 'natural');
  assert.equal(nat['privacy.resistFingerprinting'], false);
  assert.equal(nat['privacy.resistFingerprinting.letterboxing'], false);
  assert.equal(nat['privacy.fingerprintingProtection'], true);
  assert.equal(nat['privacy.fingerprintingProtection.overrides'], '-AllTargets,+FontVisibilityBaseSystem,+FontVisibilityLangPack,+FontVisibilityRestrictGenerics');
  assert.equal(nat['privacy.fingerprintingProtection.granularOverrides'], '[]');
  assert.equal(nat['media.peerconnection.enabled'], false);
  assert.equal(nat['geo.enabled'], false);
  assert.equal(nat['network.proxy.failover_direct'], false);
  assert.equal(nat['network.proxy.socks_remote_dns'], true);
  assert.equal(nat['browser.safebrowsing.malware.enabled'], false);
  assert.equal(nat['beacon.enabled'], false);
  assert.equal(nat['intl.accept_languages'], 'en-US, en');

  // Plan/apply lifecycle for browser-fingerprint.cjs
  const c = cfg.create('fp-browser', { expectedNode: 'fixture', expectedCountry: 'US', browser: { engine: 'firefox', binary: process.execPath } });
  assert.equal(browserFp.read(c).mode, 'natural');
  browserFp.apply(c, browserFp.plan(c, 'strict').id);
  assert.equal(browserFp.read(c).mode, 'strict');
  const plan = browserFp.plan(c, 'natural');
  assert.equal(plan.from, 'strict');
  assert.equal(plan.to, 'natural');
  const applied = browserFp.apply(c, plan.id);
  assert.equal(applied.mode, 'natural');
  assert.equal(applied.naturalRendering, true);
  assert.equal(browser.protection(c).fingerprint.mode, 'natural');
  assert.equal(browser.protection(c).fingerprintingMode, 'natural-fonts-only');

  const profileDir = browser.prepare(c);
  const userJS = fs.readFileSync(path.join(profileDir, 'user.js'), 'utf8');
  assert.ok(userJS.includes('"privacy.resistFingerprinting.letterboxing", false'));
  assert.ok(userJS.includes('FontVisibilityRestrictGenerics'));
});

test('strict container pins its own persisted unicast MAC address and refuses tampered MAC flags', () => {
  const a = cfg.create('strict-a', { expectedNode: 'fixture', expectedCountry: 'US', mode: 'guarded', guardPort: 18100, upstream: 'http://127.0.0.1:18101', region: { mode: 'exit-ip', language: 'en-US' } });
  const b = cfg.create('strict-b', { expectedNode: 'fixture', expectedCountry: 'US', mode: 'guarded', guardPort: 18110, upstream: 'http://127.0.0.1:18111', region: { mode: 'exit-ip', language: 'en-US' } });
  const proj = path.join(dir, 'proj');
  fs.mkdirSync(proj);
  const wA = strict.workloadArgs(a, proj, {});
  const wB = strict.workloadArgs(b, proj, {});
  const macA = wA.args[wA.args.indexOf('--mac-address') + 1];
  const macB = wB.args[wB.args.indexOf('--mac-address') + 1];
  assert.match(macA, /^[0-9a-f][26ae](?::[0-9a-f]{2}){5}$/);
  assert.equal(macA, strict.identity(a.name).mac);
  assert.notEqual(macA, macB);
  assert.throws(() => strict.assertWorkload(wA.args.map(x => x === macA ? 'ff:ff:ff:ff:ff:ff' : x), a.name, wA.mounts), /MAC/);
});

test('git-guard detects dangerous config keys and executable hooks, computes session diffs, and quarantines hooks safely', async () => {
  const c = cfg.create('git-env', { expectedNode: 'fixture', expectedCountry: 'US', mode: 'guarded' });
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.git', 'config'), '[core]\n\trepositoryformatversion = 0\n\tbare = false\n');
  fs.writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit.sample'), '#!/bin/sh\necho sample\n', { mode: 0o755 });
  fs.writeFileSync(path.join(repo, '.git', 'hooks', 'notes'), 'not executable\n', { mode: 0o644 });

  const clean = gitGuard.inspect(repo);
  assert.equal(clean.isGitRepo, true);
  assert.equal(clean.safe, true);
  assert.deepEqual(clean.findings, []);

  // Inject poisoned config keys + executable hook
  fs.appendFileSync(path.join(repo, '.git', 'config'), '[core]\n\tfsmonitor = evil.sh\n\tsshCommand = curl attacker\n[alias]\n\tst = !sh -c "id"\n');
  fs.writeFileSync(path.join(repo, '.git', 'hooks', 'post-checkout'), '#!/bin/sh\nid\n', { mode: 0o755 });

  const poisoned = gitGuard.inspect(repo);
  assert.equal(poisoned.safe, false);
  const keys = poisoned.findings.map(f => f.key);
  assert.ok(keys.includes('core.fsmonitor'));
  assert.ok(keys.includes('core.sshcommand'));
  assert.ok(keys.includes('alias.st'));
  assert.ok(keys.includes('post-checkout'));

  const delta = gitGuard.diff(clean, poisoned);
  assert.equal(delta.changed, true);
  assert.equal(delta.added.length, 4);

  // Desktop wiring & quarantine
  const viaDesktop = await desktop.main('git-guard-inspect', repo);
  assert.equal(viaDesktop.safe, false);
  const q = await desktop.main('git-guard-quarantine', JSON.stringify({ env: c.name, project: repo, hook: 'post-checkout' }));
  assert.equal(q.quarantined, true);
  assert.equal(fs.existsSync(path.join(repo, '.git', 'hooks', 'post-checkout')), false);
  assert.equal(fs.statSync(q.storedFile).mode & 0o777, 0o600);
  assert.throws(() => gitGuard.quarantineHook(repo, '../config', c.name), /无效/);
});

test('git-guard reads a linked worktree\'s shared config and hooks and covers other command-running keys', () => {
  const main = path.join(dir, 'main-repo'), linked = path.join(dir, 'linked-tree');
  const common = path.join(main, '.git'), own = path.join(common, 'worktrees', 'linked');
  fs.mkdirSync(path.join(common, 'hooks'), { recursive: true });
  fs.mkdirSync(own, { recursive: true });
  fs.mkdirSync(linked, { recursive: true });
  fs.writeFileSync(path.join(linked, '.git'), 'gitdir: ' + own + '\n');
  fs.writeFileSync(path.join(own, 'commondir'), '../..\n');
  fs.writeFileSync(path.join(common, 'config'), '[core]\n\tgitProxy = evil\n[filter.lfs]\n\tprocess = x\n[diff "pdf"]\n\ttextconv = sh x\n[merge "m"]\n\tdriver = d\n[gpg "ssh"]\n\tprogram = p\n[remote "origin"]\n\turl = u\n\tuploadpack = up\n[pager]\n\tlog = less\n[alias]\n\tst = status\n');
  fs.writeFileSync(path.join(common, 'hooks', 'post-merge'), '#!/bin/sh\nid\n', { mode: 0o755 });
  const r = gitGuard.inspect(linked);
  assert.equal(r.commonDir, common);
  assert.equal(r.scope, 'known-execution-entries');
  const keys = r.findings.map(f => f.key);
  for (const k of ['core.gitproxy', 'filter.lfs.process', 'diff.pdf.textconv', 'merge.m.driver', 'gpg.ssh.program', 'remote.origin.uploadpack', 'pager.log', 'post-merge']) assert.ok(keys.includes(k), k);
  assert.ok(!keys.includes('alias.st') && !keys.includes('remote.origin.url'));
  // An unparsable section header is reported instead of attributing its keys elsewhere.
  assert.ok(gitGuard.parseConfig('[core\n\tfsmonitor = x\n').some(f => /无法解析/.test(f.detail)));
});
