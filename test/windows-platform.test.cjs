'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const platform = require('../runtime/platform/index.cjs');
const browser = require('../runtime/browser.cjs');
const deviceCommand = require('../runtime/device-command.cjs');
const catalog = require('../runtime/program-catalog.cjs');
const cfg = require('../runtime/config.cjs');

test('platform/ipc generates and validates Windows Named Pipe control endpoints', () => {
  const ep = platform.ipc.controlEndpoint('work', 'C:\\Users\\demo\\.cac\\envs\\work\\private-engine', 'win32');
  assert.equal(ep.kind, 'named-pipe');
  assert.equal(ep.socketPath, '\\\\.\\pipe\\cccare-work-ctl');
  assert.equal(ep.configKey, 'external-controller-pipe');
  assert.equal(ep.cliFlag, '-ext-ctl-pipe');

  platform.ipc.validateControlEndpoint('work', 'C:\\Users\\demo\\.cac\\envs\\work\\private-engine', { socketPath: ep.socketPath }, 'win32');
  assert.throws(() => platform.ipc.validateControlEndpoint('work', 'C:\\Users\\demo\\.cac\\envs\\work\\private-engine', { socketPath: '\\\\.\\pipe\\wrong' }, 'win32'), /Named Pipe/);

  const applied = platform.ipc.applyControlConfig({ 'external-controller-unix': '/tmp/old.sock' }, { controller: { socketPath: ep.socketPath } }, 'win32');
  assert.equal(applied['external-controller-unix'], undefined);
  assert.equal(applied['external-controller-pipe'], '\\\\.\\pipe\\cccare-work-ctl');
  assert.deepEqual(
    platform.ipc.engineArgs({ controller: { socketPath: ep.socketPath } }, 'C:\\dir', 'C:\\dir\\config.yaml', 'win32'),
    ['-d', 'C:\\dir', '-f', 'C:\\dir\\config.yaml', '-ext-ctl-pipe', '\\\\.\\pipe\\cccare-work-ctl']
  );
});

test('platform/net filters Windows virtual/TUN/Fake-IP adapters and checks scoped routes via helper', () => {
  assert.equal(platform.net.isValidOuterInterfaceName('Ethernet', 'win32'), true);
  assert.equal(platform.net.isValidOuterInterfaceName('Wi-Fi', 'win32'), true);
  for (const virt of ['Wintun Userspace Tunnel', 'Clash', 'WireGuard Tunnel', 'vEthernet (WSL)', 'Tailscale', 'TAP-Windows Adapter V9']) {
    assert.equal(platform.net.isValidOuterInterfaceName(virt, 'win32'), false, `${virt} must be rejected`);
  }

  // Without the helper nothing is offered: a name guess could pick a VPN adapter.
  assert.deepEqual(platform.net.listPhysicalInterfaces({ platform: 'win32', helper: null, networkInterfaces: () => ({ Ethernet: [{ family: 'IPv4', internal: false, address: '192.168.1.50' }] }) }), []);
  const list = platform.net.listPhysicalInterfaces({
    platform: 'win32',
    helper: 'C:\\CC Care\\cccare-win-helper.exe',
    execFileSync: () => JSON.stringify({ interfaces: [
      { name: 'Ethernet', virtual: false }, { name: 'Wi-Fi', virtual: false },
      { name: 'Clash', virtual: true }, { name: 'Wintun Userspace Tunnel', virtual: false }, { name: 'vEthernet (Default Switch)', virtual: false }
    ] }),
    networkInterfaces: () => ({
      'Ethernet': [{ family: 'IPv4', internal: false, address: '192.168.1.50' }],
      'Wi-Fi': [{ family: 'IPv4', internal: false, address: '10.0.0.12' }],
      'Clash': [{ family: 'IPv4', internal: false, address: '198.18.0.1' }],
      'Wintun': [{ family: 'IPv4', internal: false, address: '172.19.0.1' }],
      'vEthernet (Default Switch)': [{ family: 'IPv4', internal: false, address: '172.20.0.1' }],
      'Broken NIC': [{ family: 'IPv4', internal: false, address: '169.254.10.20' }]
    })
  });
  assert.deepEqual(list, ['Ethernet', 'Wi-Fi']);

  const ok = platform.net.checkScopedRoute('Ethernet', '198.51.100.10', {
    platform: 'win32',
    helper: 'C:\\CC Care\\cccare-win-helper.exe',
    execFileSync: (_bin, args) => {
      assert.deepEqual(args, ['route-check', 'Ethernet', '198.51.100.10']);
      return JSON.stringify({ ok: true, interfaceName: 'Ethernet', sourceIP: '192.168.1.50', targetIP: '198.51.100.10' });
    }
  });
  assert.equal(ok.scopedRouteChecked, true);
  assert.equal(ok.sourceIP, '192.168.1.50');

  assert.throws(() => platform.net.checkScopedRoute('Ethernet', '198.51.100.10', {
    platform: 'win32',
    helper: 'C:\\CC Care\\cccare-win-helper.exe',
    execFileSync: () => { const e = Error('fail'); e.stderr = 'route mismatch'; throw e; }
  }), /未指向选定物理网卡/);
});

test('platform/fs-acl protects and verifies Windows NTFS ACLs and rejects reparse points', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-win-acl-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'secret.json');
  fs.writeFileSync(file, '{}');

  const prot = platform.fsAcl.protectPrivatePath(file, {
    platform: 'win32',
    helper: 'C:\\helper.exe',
    execFileSync: (_bin, args) => {
      assert.deepEqual(args, ['protect-acl', file]);
      return JSON.stringify({ ok: true, path: file, ownerSid: 'S-1-5-21-1001' });
    }
  });
  assert.equal(prot.mechanism, 'ntfs-dacl');

  const ver = platform.fsAcl.verifyPrivatePath(file, {
    platform: 'win32',
    helper: 'C:\\helper.exe',
    execFileSync: () => JSON.stringify({ ok: true, ownerSid: 'S-1-5-21-1001', reparse: false })
  });
  assert.equal(ver.ok, true);

  assert.throws(() => platform.fsAcl.verifyPrivatePath(file + '.other', {
    platform: 'win32',
    helper: 'C:\\helper.exe',
    execFileSync: () => JSON.stringify({ ok: true, reparse: true })
  }));
});

test('platform/service tracks Windows Guard PID + FILETIME birth and detects PID reuse', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-win-svc-'));
  const oldHome = process.env.CAC_HOME;
  process.env.CAC_HOME = path.join(dir, 'state');
  t.after(() => {
    if (oldHome === undefined) delete process.env.CAC_HOME;
    else process.env.CAC_HOME = oldHome;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const spawned = [];
  const started = platform.service.startWinGuardService('winenv', {
    nodeBinary: 'C:\\Program Files\\nodejs\\node.exe',
    runtimeEntry: 'C:\\CC Care\\core\\bin\\cac.cjs'
  }, {
    helper: 'C:\\CC Care\\cccare-win-helper.exe',
    spawn: (cmd, args) => {
      spawned.push({ cmd, args });
      return { pid: 4242, unref() {} };
    },
    processBirth: () => 'proc-start:1764000000:123456',
    isPidAlive: () => false,
    execFileSync: () => JSON.stringify({ ok: true, ownerSid: 'S-1-5-21-1001' })
  });
  assert.equal(started.running, true);
  assert.equal(started.pid, 4242);
  assert.equal(spawned[0].cmd, 'C:\\CC Care\\cccare-win-helper.exe');
  assert.equal(spawned[0].args[0], 'job-run');
  assert.deepEqual(spawned[0].args.slice(3), ['guard', 'serve', '--env', 'winenv']);

  // Same PID + same birth -> running
  const live = platform.service.readWinServiceState('winenv', {
    isPidAlive: pid => pid === 4242,
    processBirth: () => 'proc-start:1764000000:123456'
  });
  assert.equal(live.running, true);
  assert.equal(live.pid, 4242);

  // Same PID + DIFFERENT birth -> PID reuse detected, reported not running
  const reused = platform.service.readWinServiceState('winenv', {
    isPidAlive: pid => pid === 4242,
    processBirth: () => 'proc-start:1764000999:1'
  });
  assert.equal(reused.running, false);

  // Unreadable identity of a live PID is reported loaded (blocks), never gone.
  const unknown = platform.service.readWinServiceState('winenv', { isPidAlive: () => true, processBirth: () => null });
  assert.equal(unknown.loaded, true);
  assert.equal(unknown.unknown, true);

  // Stop asks Guard to close itself first; no forced termination when it exits.
  let alive = true;const killed = [], asked = [];
  await platform.service.stopWinGuardService('winenv', {
    isPidAlive: pid => pid === 4242 && alive,
    processBirth: () => 'proc-start:1764000000:123456',
    requestStop: async n => { asked.push(n); alive = false; },
    terminatePid: pid => killed.push(pid), pollMs: 1
  });
  assert.deepEqual(asked, ['winenv']);
  assert.deepEqual(killed, []);
  assert.equal(fs.existsSync(platform.service.stateFile('winenv')), false);
});

test('platform/sandbox builds Windows WFP bind arguments denying internal engine & dev ports', () => {
  const c = {
    name: 'winenv',
    guardPort: 17900,
    upstream: 'http://127.0.0.1:17899',
    engine: { devAcceleration: { categories: ['github'], via: 'transit', port: 17905 } }
  };
  const args = platform.sandbox.buildWfpBindArgs(c, ['C:\\claude\\claude.exe', 'C:\\Firefox\\firefox.exe']);
  assert.deepEqual(args, [
    'bind-env', '--env', 'winenv', '--guard-port', '17900',
    '--deny-port', '17899', '--deny-port', '17905',
    '--exe', 'C:\\claude\\claude.exe', '--exe', 'C:\\Firefox\\firefox.exe'
  ]);

  const status = platform.sandbox.wfpStatus({
    platform: 'win32',
    binary: 'C:\\cccare-wfp-service.exe',
    execFileSync: () => JSON.stringify({ ok: true, installed: true, running: true, environments: 2 })
  });
  assert.equal(status.installed, true);
  assert.equal(status.running, true);
  assert.equal(status.mechanism, 'windows-wfp');
});

test('browser.preferences layers Windows SSPI/NTLM/Win32-geo/OS-locale hardening on win32 only', () => {
  const macPrefs = browser.preferences(17900, null, 'compatible', 'strict', 'darwin');
  assert.equal(macPrefs['network.auth.use-sspi'], undefined);

  const winPrefs = browser.preferences(17900, null, 'compatible', 'natural', 'win32');
  assert.equal(winPrefs['network.auth.use-sspi'], false);
  assert.equal(winPrefs['network.automatic-ntlm-auth.allow-proxies'], false);
  assert.equal(winPrefs['network.negotiate-auth.allow-proxies'], false);
  assert.equal(winPrefs['geo.provider.use_win32'], false);
  assert.equal(winPrefs['intl.regional_prefs.use_os_locales'], false);
  assert.equal(winPrefs['network.proxy.autoconfig_url'], '');
  assert.equal(winPrefs['network.trr.mode'], 5);
  assert.equal(winPrefs['network.dns.disableIPv6'], true);
  assert.equal(winPrefs['network.http.http3.enable'], false);
  assert.equal(winPrefs['media.peerconnection.enabled'], false);
});

test('device-command spoofs Windows ipconfig, getmac, wmic and reg MachineGuid cleanly', () => {
  const id = {
    uuid: '11111111-2222-3333-4444-555555555555',
    hostname: 'host-abc123',
    mac: '02:aa:bb:cc:dd:ee',
    machineId: '11111111222233334444555555555555',
    serial: 'CAC123456789',
    lanIP: '192.168.77.42'
  };
  const ipconfig = deviceCommand.response(id, 'ipconfig.exe', ['/all'], '', null);
  assert.match(ipconfig, /host-abc123/);
  assert.match(ipconfig, /02-AA-BB-CC-DD-EE/);
  assert.match(ipconfig, /192\.168\.77\.42/);

  const getmac = deviceCommand.response(id, 'getmac.exe', [], '', null);
  assert.match(getmac, /02-AA-BB-CC-DD-EE/);

  const wmicUuid = deviceCommand.response(id, 'wmic.exe', ['csproduct', 'get', 'uuid'], '', null);
  assert.match(wmicUuid, /11111111-2222-3333-4444-555555555555/);

  const regGuid = deviceCommand.response(id, 'reg.exe', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], '', null);
  assert.match(regGuid, /MachineGuid\s+REG_SZ\s+11111111-2222-3333-4444-555555555555/);
});

test('program-catalog builds official Marketplace VSIX URLs for win32-x64 and darwin-arm64', () => {
  const winUrls = catalog.officialURLsFor('2.1.321', 'win32-x64');
  assert.equal(winUrls.length, 2);
  assert.ok(winUrls.every(u => u.includes('targetPlatform=win32-x64')));
  const macUrls = catalog.officialURLsFor('2.1.321', 'darwin-arm64');
  assert.ok(macUrls.every(u => u.includes('targetPlatform=darwin-arm64')));
});

test('config.validate accepts Windows Named Pipe socketPath for guarded profiles', () => {
  const sample = {
    schema: 1,
    name: 'winpipe',
    mode: 'guarded',
    binaryPolicy: 'bundled',
    telemetry: 'paranoid',
    configDir: '/tmp/winpipe/.claude',
    upstream: 'http://127.0.0.1:17899',
    guardPort: 17900,
    expectedNode: 'US VPS',
    expectedCountry: 'US',
    controller: { socketPath: '\\\\.\\pipe\\cccare-winpipe-ctl' },
    intervalMs: 5000,
    ttlMs: 15000,
    timeoutMs: 5000,
    probeUrl: 'https://www.cloudflare.com/cdn-cgi/trace'
  };
  assert.doesNotThrow(() => cfg.validate(sample));
});
