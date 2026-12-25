'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { envDir, writeJSON, readJSON, atomic, load, hash } = require('./config.cjs');
const hook = path.join(__dirname, 'privacy-hook.cjs');
const pieces = ['program-catalog.cjs','oauth-diagnostics.cjs', 'privacy-hook.cjs', 'device-command.cjs', 'telemetry.cjs', 'privacy.cjs', 'launch.cjs', 'controller-sandbox.cjs','cli-network-sandbox.cjs','engine-access.cjs','engine-artifact.cjs', 'connection-safety.cjs', 'browser-handoff.cjs', 'browser-handoff-hook.cjs', 'browser-handoff-client.cjs','browser-broker.cjs','browser-fingerprint.cjs','region.cjs','region-hook.cjs','dependencies.cjs','native/process-identity.c','environments.cjs','environment-delete.cjs','environment-credentials.cjs','config.cjs','environment-sessions.cjs','auth-policy.cjs','accounts.cjs','protection-monitor.cjs','browser.cjs','browser-check.cjs','platform/posix.cjs','platform/process.cjs','platform/fs-acl.cjs'];
const hookHash = () => {
  const helper=path.join(__dirname,'native','process-identity');
  return hash(pieces.map(f => fs.readFileSync(path.join(__dirname, f), 'utf8')).join('\0')+'\0native-process-identity:'+(fs.existsSync(helper)?fileHash(helper):'source-only'));
};
function fileHash(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
// The OS account name is deliberately not replaced: Claude names its Keychain
// item after $USER, which launch pins to the real account, and the home path
// shows it anyway, so a different os.userInfo() would only add an inconsistency.
function derivedFields(uuid) {
  const lan = hash('lan:' + uuid);
  const oct3 = 10 + (parseInt(lan.slice(0, 2), 16) % 220);
  const oct4 = 10 + (parseInt(lan.slice(2, 4), 16) % 220);
  return { lanIP: `192.168.${oct3}.${oct4}` };
}
function identity(c) {
  const value = file => fs.readFileSync(path.join(envDir(c.name), file), 'utf8').trim();
  const uuid = value('uuid');
  return { uuid, hostname: value('hostname'), mac: value('mac_address'), machineId: value('machine_id'), serial: 'CAC' + hash(uuid).slice(0, 9).toUpperCase(), ...derivedFields(uuid) };
}
function containerHostIdentity(c) {
  const strictId = require('./strict-container.cjs').identity(c.name);
  const m = String(strictId.machineId || '').toLowerCase();
  const uuid = `${m.slice(0, 8)}-${m.slice(8, 12)}-4${m.slice(13, 16)}-a${m.slice(17, 20)}-${m.slice(20, 32)}`;
  return {
    uuid,
    hostname: strictId.hostname,
    mac: strictId.mac,
    machineId: strictId.machineId,
    serial: 'SN' + hash(uuid).slice(0, 10).toUpperCase(),
    ...derivedFields(uuid)
  };
}
function shims(dir, node, idFile, { containerHost = false } = {}) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') {
    const shimExe = path.join(__dirname, 'native', 'cccare-shim.exe');
    const deviceCmd = path.join(__dirname, 'device-command.cjs');
    for (const name of ['hostname', 'ipconfig', 'getmac', 'wmic', 'reg']) {
      if (fs.existsSync(shimExe)) {
        fs.copyFileSync(shimExe, path.join(dir, name + '.exe'));
      } else {
        atomic(path.join(dir, name + '.cmd'), `@echo off\r\nsetlocal\r\nset "CAC_PRIVACY_IDENTITY=${idFile}"\r\nset "NODE_OPTIONS="\r\nset "BUN_OPTIONS="\r\nset "CAC_PRIVACY_REPORT="\r\n"${node}" "${deviceCmd}" ${name} %*\r\n`, 0o700);
      }
    }
    return;
  }
  const quote = value => `'${String(value).replaceAll("'", "'\\''")}'`;
  const names = ['ioreg', 'hostname', 'ifconfig', 'scutil', 'sysctl', 'system_profiler','date','systemsetup','defaults','readlink','cat','CoreLocationCLI', ...(containerHost ? ['security'] : [])];
  for (const name of names) {
    atomic(path.join(dir, name), `#!/bin/sh\nexport CAC_PRIVACY_IDENTITY=${quote(idFile)}\n${containerHost ? 'export CAC_VSCODE_CONTAINER_HOST=1\n' : ''}export NODE_OPTIONS= BUN_OPTIONS= CAC_PRIVACY_REPORT=\nexec ${quote(node)} ${quote(path.join(__dirname, 'device-command.cjs'))} ${quote(name)} "$@"\n`, 0o700);
  }
}
function inject(c, base, options = {}) {
  const dir = options.directory || path.join(envDir(c.name), 'privacy');
  const containerHost = Boolean(options.containerHost);
  const id = options.identity || (containerHost ? containerHostIdentity(c) : identity(c)); const idFile = path.join(dir, 'identity.json'); const shimDir = path.join(dir, 'bin');
  const nodeBinary = options.nodeBinary || process.execPath;
  if (!path.isAbsolute(nodeBinary)) throw Error('Privacy helper requires an absolute Node executable');
  writeJSON(idFile, id); shims(shimDir, nodeBinary, idFile, { containerHost });
  // Bun's compiled option parser does not reliably quote paths containing spaces.
  // An owner-only ephemeral bridge uses a literal require() for the real path.
  const bridgeDir = fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/private/tmp' : os.tmpdir(), 'cac-privacy-preload-'));
  const bridge = path.join(bridgeDir, 'bootstrap.cjs');
  atomic(bridge, `'use strict';\nrequire(${JSON.stringify(hook)});\n`);
  // Conflicting inherited preload options are not carried into the protected application.
  const result = { ...base, CAC_PRIVACY_IDENTITY: idFile, CAC_NODE_BIN: nodeBinary,
    CAC_DEVICE_COMMAND_JS: path.join(__dirname, 'device-command.cjs'),
    CAC_PRIVACY_SHIM_DIR: shimDir, CAC_PRIVACY_REPORT: options.report ?? path.join(dir, 'last-startup.json'),
    CAC_PRIVACY_BRIDGE_DIR: bridgeDir,
    ...(containerHost ? { CAC_VSCODE_CONTAINER_HOST: '1', CAC_CONTAINER_CONFIG_DIR: c.configDir || path.join(envDir(c.name), '.claude') } : {}),
    NODE_OPTIONS: `--require ${JSON.stringify(bridge)}`, BUN_OPTIONS: `--preload=${bridge}`,
    PATH: `${shimDir}${path.delimiter}${base.PATH || process.env.PATH || ''}`,
    DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', OTEL_SDK_DISABLED: 'true',
    DO_NOT_TRACK: '1', CLAUDE_CODE_ENHANCED_TELEMETRY_BETA: '', CLAUDE_CODE_ENABLE_TELEMETRY: '',
    OTEL_TRACES_EXPORTER: 'none', OTEL_METRICS_EXPORTER: 'none', OTEL_LOGS_EXPORTER: 'none', SENTRY_DSN: '' };
  return require('./telemetry.cjs').applyNonessential(c, result);
}
function cleanup(env) {
  const dir = env?.CAC_PRIVACY_BRIDGE_DIR;
  const base = process.platform === 'darwin' ? '/private/tmp' : os.tmpdir();
  if (dir && path.dirname(dir) === base && path.basename(dir).startsWith('cac-privacy-preload-')) fs.rmSync(dir, { recursive: true, force: true });
}
function inspect(c, binary) {
  const data = readJSON(path.join(envDir(c.name), 'privacy-verification.json'));
  const fingerprint = fileHash(binary);
  const record = data.binaries?.[fingerprint];
  if(c.region&&(!record?.selfTests?.regionTimeZone||!record?.selfTests?.regionLocale||!record?.selfTests?.regionLocaltime||!record?.selfTests?.regionLocationDenied))throw Error('Region privacy verification is missing; reverify this exact Claude binary');
  if (data.schema !== 1 || !record || record.hookHash !== hookHash() || record.identityHash !== hash(JSON.stringify(identity(c))) || !record.passed) throw Error('Privacy verification is missing or stale for this exact Claude binary; run cac privacy verify again');
  return record;
}
function verify(c, binary) {
  if (process.platform !== 'darwin') throw Error('Native privacy verifier currently requires macOS sandbox-exec');
  if (!binary || !path.isAbsolute(binary)) throw Error('Select the absolute Claude executable to verify');
  fs.accessSync(binary, fs.constants.X_OK);
  const before = fileHash(binary); const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-privacy-'));
  let injected;
  try {
    const reportFile = path.join(tmp, 'report.json');
    // Minimal environment: no real HOME, credentials, sessions, project context or prompt.
    const sample=c.region?{TZ:'America/Los_Angeles',LANG:'en_US.UTF-8',LC_ALL:'en_US.UTF-8',LANGUAGE:'en-US:en',CAC_REGION_JSON:JSON.stringify({schema:1,timeZone:'America/Los_Angeles',locale:'en-US',languages:['en-US','en'],country:'US',source:'exit-ip',verifiedAt:new Date().toISOString()})}:{};
    const bound = {};
    const nativeProcessBinding = Boolean(c.region && fs.existsSync(path.join(__dirname, 'native', 'process-identity')));
    if (c.region) {
      // The real backend loads and validates its profile before registering a
      // region lease. A JSON-only API sample skipped that dependency graph.
      // Exercise it with synthetic evidence in a disposable home, never using
      // credentials, a real Guard, or the user's active region/session records.
      const config = require('./config.cjs'), fixtureHome = path.join(tmp, 'bound-fixture'), previous = process.env.CAC_HOME;
      let fixture;
      try {
        process.env.CAC_HOME = fixtureHome;
        fixture = config.create('native-bound-probe', { expectedNode: 'offline-fixture', expectedCountry: 'US', region: { mode: 'exit-ip', language: 'en-US' } });
        const createdAt = Date.now(), status = { schema: 1, name: fixture.name, configHash: config.fingerprint(fixture), state: 'ready', ip: '203.0.113.4', country: 'US', route: ['offline-fixture'], expiresAt: createdAt + 60000 };
        const record = { schema: 1, profileHash: config.fingerprint(fixture), node: fixture.expectedNode, ip: status.ip, country: 'US', timezone: 'America/Los_Angeles', language: 'en-US', locale: 'en-US', languages: ['en-US', 'en'], providers: ['ipwho.is', 'ipapi.co'], createdAt, checkedAt: new Date(createdAt).toISOString(), expiresAt: createdAt + 86400000 };
        writeJSON(path.join(config.envDir(fixture.name), 'guard-status.json'), status);
        writeJSON(require('./region.cjs').file(fixture), record);
        Object.assign(bound, { CAC_HOME: fixtureHome, CAC_ENV: fixture.name, CAC_ENV_DIR: config.envDir(fixture.name) });
        if (nativeProcessBinding) bound.CAC_REGION_BINDING = require('./region.cjs').bindingHash(record);
      } finally { if (previous === undefined) delete process.env.CAC_HOME; else process.env.CAC_HOME = previous; }
    }
    const env = injected = inject(c, { ...sample, ...bound, HOME: tmp, TMPDIR: tmp, PATH: process.env.PATH || '', CLAUDE_CONFIG_DIR: path.join(tmp, 'config'),
      HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', http_proxy: 'http://127.0.0.1:1', https_proxy: 'http://127.0.0.1:1' }, { directory: path.join(tmp, 'identity'), report: reportFile });
    if (c.region) {
      // Source checkouts without the built helper exercise dependencies only.
      // Distributed apps must also complete the real process lease under the
      // network-denial sandbox using their ordinary-permission native helper.
      atomic(path.join(env.CAC_PRIVACY_BRIDGE_DIR, 'bootstrap.cjs'), `'use strict';\nrequire(${JSON.stringify(path.join(__dirname, 'config.cjs'))}).load(${JSON.stringify(bound.CAC_ENV)});\nrequire(${JSON.stringify(hook)});\n`);
    }
    const result = spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1) (allow default) (deny network*)', binary, '--help'], { cwd: tmp, env, encoding: 'utf8', timeout: 15000, maxBuffer: 1024 * 1024 });
    if (result.status !== 0 || result.error || !fs.existsSync(reportFile)) throw Error('Native privacy preload probe failed or network sandbox is unavailable; nothing enabled');
    const report = readJSON(reportFile);
    if (!report.loaded || report.failed || !Object.keys(report.selfTests || {}).length || !Object.values(report.selfTests).every(x => x === true)) throw Error('Native privacy API verification failed');
    if (nativeProcessBinding && (report.region?.processLease !== true || report.regionProcessBindingStage !== 'ready')) throw Error('Native privacy production process binding probe failed');
    if (before !== fileHash(binary)) throw Error('Claude binary changed during privacy verification');
    const file = path.join(envDir(c.name), 'privacy-verification.json'); let stored = { schema: 1, binaries: {} };
    if (fs.existsSync(file)) stored = readJSON(file);
    const record = { passed: true, checkedAt: new Date().toISOString(), binaryHash: before, hookHash: hookHash(), identityHash: hash(JSON.stringify(identity(c))),
      runtime: report.runtime, selfTests: { ...report.selfTests, ...(c.region ? { regionProfileDependencies: true } : {}), ...(nativeProcessBinding ? { regionProductionBinding: true } : {}) }, applicationReads: report.applicationReads, probe: 'offline-native-help', productionProcessLeaseTested: nativeProcessBinding,
      rawNativeAPIsCovered: false, authenticatedRequestsTested: false, vscodeHostProtected: false, allTelemetryProvenBlocked: false };
    stored.binaries[before] = record; writeJSON(file, stored);
    return record;
  } finally { cleanup(injected); fs.rmSync(tmp, { recursive: true, force: true }); }
}
function update(c, next) {
  require('./vscode.cjs').ensureStopped(c); require('./browser.cjs').ensureStopped(c);
  const deploy = require('./deploy.cjs');
  const op = deploy.target(path.join(envDir(c.name),'managed.json'),JSON.stringify(next,null,2)+'\n','profile');
  return deploy.apply({schema:1,environment:c.name,operations:op.before===op.after?[]:[op]});
}
function enable(c, binary) {
  const record = inspect(c,binary);
  const next = { ...c, privacy:{ mode:'verified', previousTelemetry:c.privacy?.previousTelemetry || c.telemetry }, telemetry:'paranoid' };
  return {...update(c,next),enabled:true,binaryHash:record.binaryHash,restartGuardRequired:c.mode==='guarded',redeployRecommended:true,coverage:record.probe};
}
function disable(c) {
  const next = {...c,privacy:{mode:'off'},telemetry:c.privacy?.previousTelemetry || c.telemetry};
  return {...update(c,next),enabled:false,identityFilesRetained:true,restartGuardRequired:c.mode==='guarded'};
}
// Profile-only change: telemetry, error reporting and the blocked telemetry
// destinations are unaffected. Changes the profile fingerprint, so a running
// Guard must restart before the next launch.
function requests(c, policy) {
  const value = policy === 'allow' ? 'allowed' : policy === 'block' ? 'blocked' : null;
  if (!value) throw Error('Choose allow or block');
  const telemetry = require('./telemetry.cjs');
  const changed = telemetry.nonessentialAllowed(c) !== (value === 'allowed');
  const next = { ...c }; delete next.nonessentialTraffic;
  if (value === 'allowed') next.nonessentialTraffic = 'allowed';
  return { ...update(c, next), nonessentialTraffic: value, restartGuardRequired: changed && c.mode === 'guarded', reprepareRequired: changed && c.mode === 'guarded' };
}
function status(c) {
  const file = path.join(envDir(c.name), 'privacy-verification.json');
  let records = [];
  if (fs.existsSync(file)) { try { records = Object.values(readJSON(file).binaries || {}).map(x => ({ checkedAt: x.checkedAt, runtime: x.runtime, selfTests: x.selfTests, hookCurrent: x.hookHash === hookHash(), identityCurrent: x.identityHash === hash(JSON.stringify(identity(c))) })); } catch {} }
  return { mode: c.privacy?.mode || 'off', nonessentialTraffic: require('./telemetry.cjs').nonessentialAllowed(c) ? 'allowed' : 'blocked', records, scope: 'Claude-backend-JavaScript-and-selected-commands', vsCodeExtensionHost: 'not-covered', rawNativeAPIs: 'not-covered', authenticatedRequestAudit: 'not-run' };
}
module.exports = { identity, containerHostIdentity, derivedFields, hookHash, fileHash, inject, cleanup, inspect, verify, enable, disable, requests, status };
