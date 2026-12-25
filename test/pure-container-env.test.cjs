'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const cfg = require('../runtime/config.cjs');
const environments = require('../runtime/environments.cjs');
const strict = require('../runtime/strict-container.cjs');
const workflow = require('../runtime/desktop-workflow.cjs');
const profile = require('../runtime/desktop-profile.cjs');
const launch = require('../runtime/desktop-launch.cjs');
const terminal = require('../runtime/desktop-terminal.cjs');
const monitor = require('../runtime/protection-monitor.cjs');
const desktop = require('../runtime/desktop.cjs');
const settings = require('../runtime/desktop-settings.cjs');
const browser = require('../runtime/browser.cjs');
const region = require('../runtime/region.cjs');

async function fixture(fn) {
  const prev = process.env.CAC_HOME;
  const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cac-pure-container-'));
  process.env.CAC_HOME = home;
  const firefox = path.join(home, 'Firefox.app', 'Contents', 'MacOS', 'firefox');
  fs.mkdirSync(path.dirname(firefox), { recursive: true });
  fs.writeFileSync(firefox, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const script = path.join(home, 'script.js');
  fs.writeFileSync(script, 'function main(config) { return config; }\n');
  const project = path.join(home, 'project');
  fs.mkdirSync(project, { recursive: true });
  try {
    await fn({ home, firefox, script, project });
  } finally {
    if (prev === undefined) delete process.env.CAC_HOME;
    else process.env.CAC_HOME = prev;
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test('fresh container-default environment exposes claudeBackend in draft and supports pure-container setup workflow without Mac binary or extension', () => fixture(async ({ firefox, script }) => {
  const created = environments.create({ label: '纯容器测试' });
  const env = created.environment;
  if (process.platform === 'darwin') {
    assert.equal(strict.backend(env), 'container');
  } else {
    strict.setBackend(env, 'container');
  }

  const d = settings.draft(env);
  assert.equal(d.claudeBackend, 'container');

  // Shared-mode pure-container workflow: only script + firefox required; no binary or extension.
  const started = workflow.start({
    env,
    backend: 'shared',
    node: 'us-node',
    country: 'US',
    controllerURL: 'http://127.0.0.1:9090',
    upstream: d.upstream,
    port: d.port,
    script,
    firefox,
    binary: '',
    extension: ''
  });
  const labels = started.steps.map(s => s.label);
  assert.ok(labels.includes('保存这套配置'));
  assert.ok(labels.includes('设置登录用 Firefox'));
  assert.ok(labels.includes('预览 Clash 配置'));
  assert.equal(labels.some(l => l.includes('检查 Claude 程序') || l.includes('启用设备信息保护') || l.includes('准备专用 Claude 插件')), false);

  // ensure-environment option building omits binary so managed.json stays clean.
  const opts = profile.options({
    env,
    backend: 'shared',
    node: 'us-node',
    country: 'US',
    controllerURL: 'http://127.0.0.1:9090',
    upstream: d.upstream,
    port: d.port,
    binary: ''
  });
  assert.equal(Object.prototype.hasOwnProperty.call(opts, 'binary'), false);

  // Native environments still strictly require binary and extension.
  const nativeEnv = environments.create({ label: '原生环境' }).environment;
  strict.setBackend(nativeEnv, 'native');
  assert.throws(() => workflow.input({
    env: nativeEnv,
    backend: 'shared',
    node: 'us-node',
    country: 'US',
    controllerURL: 'http://127.0.0.1:9090',
    upstream: 'http://127.0.0.1:17920',
    port: '17921',
    script,
    firefox,
    binary: '',
    extension: ''
  }), /Setup requires installed software/);
}));

test('pure-container desktop-launch.prepare waives Mac privacy/VSCode while still requiring region and dedicated Firefox', () => fixture(async ({ firefox }) => {
  const created = environments.create({ label: '纯容器启动' });
  const env = created.environment;
  strict.setBackend(env, 'container');
  const c = cfg.create(env, {
    expectedNode: 'us-node',
    expectedCountry: 'US',
    region: { mode: 'exit-ip', language: 'en-US' },
    browser: { engine: 'firefox', binary: firefox }
  });
  // No c.binary, no c.privacy, no vscode/hardened.json.
  const prepared = launch.prepare(c.name);
  assert.equal(prepared.c.name, c.name);
  assert.equal(prepared.container, true);
  assert.equal(prepared.state, null);

  // Missing Firefox still refuses fail-closed.
  const noBrowser = { ...c };
  delete noBrowser.browser;
  cfg.writeJSON(path.join(cfg.envDir(c.name), 'managed.json'), noBrowser);
  assert.throws(() => launch.prepare(c.name), /Firefox/);

  // Switching back to native refuses without privacy/VSCode.
  cfg.writeJSON(path.join(cfg.envDir(c.name), 'managed.json'), c);
  strict.setBackend(env, 'native');
  assert.throws(() => launch.prepare(c.name), /设备信息保护|ENOENT/);
}));

test('container-backend project terminal validates via container runtime/image and Firefox instead of Mac binary', () => fixture(async ({ firefox, project }) => {
  const created = environments.create({ label: '纯容器终端' });
  const env = created.environment;
  strict.setBackend(env, 'container');
  const c = cfg.create(env, {
    expectedNode: 'us-node',
    expectedCountry: 'US',
    region: { mode: 'exit-ip', language: 'en-US' },
    browser: { engine: 'firefox', binary: firefox }
  });

  // Fails cleanly when container image is not prepared.
  await assert.rejects(
    terminal.prepare({ env: c.name, project }, {
      strictStatus: () => ({ available: true, imageReady: false, reason: '' }),
      ready: async () => {}
    }),
    /Strict mode image is not prepared/
  );

  // Succeeds without Mac binary when container runtime & image are ready.
  let calledMacValidator = false;
  const result = await terminal.prepare({ env: c.name, project }, {
    validate: () => { calledMacValidator = true; throw Error('must not call native validator'); },
    strictStatus: () => ({ available: true, imageReady: true, reason: '' }),
    ready: async () => {},
    regionEnsure: async () => ({ timezone: 'America/Los_Angeles', locale: 'en-US' })
  });
  assert.equal(calledMacValidator, false);
  assert.equal(result.purpose, 'work');

  const reqFile = result.commandFile.replace(/\.command$/, '.json');
  const hash = require('node:crypto').createHash('sha256').update(fs.readFileSync(reqFile)).digest('hex');
  let launched = false;
  const execResult = await terminal.execute(reqFile, hash, {
    validate: () => { calledMacValidator = true; throw Error('must not call native validator'); },
    strictStatus: () => ({ available: true, imageReady: true, reason: '' }),
    ready: async () => {},
    regionEnsure: async () => ({ timezone: 'America/Los_Angeles', locale: 'en-US' }),
    run: async (actual, folder, args) => {
      launched = true;
      assert.equal(actual.name, c.name);
      assert.equal(folder, fs.realpathSync(project));
      assert.deepEqual(args, []);
      return 0;
    }
  });
  assert.equal(calledMacValidator, false);
  assert.equal(launched, true);
  assert.equal(execResult.exitCode, 0);
}));

test('pure-container protection-monitor verifies without Mac binary and latches on backend or Firefox tampering', () => fixture(async ({ firefox }) => {
  const created = environments.create({ label: '纯容器监控' });
  const env = created.environment;
  strict.setBackend(env, 'container');
  const c = cfg.create(env, {
    expectedNode: 'us-node',
    expectedCountry: 'US',
    region: { mode: 'exit-ip', language: 'en-US' },
    browser: { engine: 'firefox', binary: firefox }
  });

  // Set up a running Firefox profile to confirm browser monitoring stays active.
  const dir = path.join(cfg.envDir(c.name), 'login-browser');
  fs.mkdirSync(path.join(dir, 'profile'), { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  cfg.writeJSON(path.join(dir, 'process.json'), { pid: process.pid, startedAt: new Date().toISOString() });
  const r = { ip: '203.0.113.9', country: 'US', timezone: 'America/Los_Angeles', language: 'en-US', locale: 'en-US', languages: ['en-US', 'en'] };
  const fpMode = require('../runtime/browser-fingerprint.cjs').read(c).mode;
  const userJs = path.join(dir, 'profile', 'user.js');
  fs.writeFileSync(userJs, browser.userJS(c.guardPort, r, 'compatible', fpMode));

  const oldStatus = browser.status;
  const oldCurrent = region.current;
  browser.status = () => ({ state: 'running', canClose: true });
  region.current = () => r;
  try {
    let now = 10000;
    const m = monitor.create(c, { now: () => now });
    assert.equal(m.sample().state, 'verified');

    // Tampering with backend.json latches protection failure.
    now += 100;
    strict.setBackend(env, 'native');
    const failed = m.sample();
    assert.equal(failed.state, 'blocked');
    assert.equal(failed.reasonCode, 'CC_PROTECTION_CONTAINER_BACKEND');

    // Fresh monitor latches on Firefox user.js WebRTC tampering too.
    strict.setBackend(env, 'container');
    const m2 = monitor.create(c, { now: () => now });
    assert.equal(m2.sample().state, 'verified');
    now += 100;
    fs.writeFileSync(userJs, browser.userJS(c.guardPort, r, 'compatible', fpMode).replace('"media.peerconnection.enabled", false', '"media.peerconnection.enabled", true'));
    const failed2 = m2.sample();
    assert.equal(failed2.state, 'blocked');
    assert.equal(failed2.reasonCode, 'CC_PROTECTION_FIREFOX');
  } finally {
    browser.status = oldStatus;
    region.current = oldCurrent;
  }
}));

test('desktop.dashboard and protection-report accurately describe pure-container environments and prepared image receipts', () => fixture(async ({ firefox }) => {
  const created = environments.create({ label: '纯容器面板' });
  const env = created.environment;
  strict.setBackend(env, 'container');

  // Unconfigured dashboard reports claudeBackend and image receipt status without invoking Docker.
  const pre = await desktop.dashboard(env);
  assert.equal(pre.configured, false);
  assert.equal(pre.claudeBackend, 'container');
  assert.equal(pre.containerImagePrepared, false);

  // Write a valid image receipt -> zero-fork hasPreparedImageReceipt flips true.
  const imgFile = path.join(cfg.home(), 'strict-images', 'orbstack.json');
  cfg.writeJSON(imgFile, {
    schema: 1,
    context: 'orbstack',
    imageId: 'sha256:' + 'a'.repeat(64),
    recipeHash: strict.recipeHash()
  });

  const c = cfg.create(env, {
    expectedNode: 'us-node',
    expectedCountry: 'US',
    region: { mode: 'exit-ip', language: 'en-US' },
    browser: { engine: 'firefox', binary: firefox }
  });
  const dash = await desktop.dashboard(c.name);
  assert.equal(dash.configured, true);
  assert.equal(dash.claudeBackend, 'container');
  assert.equal(dash.pureContainer, true);
  assert.equal(dash.containerImagePrepared, true);
  assert.equal(dash.privacyReady, true);
  assert.equal(dash.browserReady, true);
  assert.equal(dash.vscodeReady, false);
  assert.equal(dash.vscodeOptional, true);
  assert.equal(dash.connectionSafety.claudeBackend, 'container');
  assert.equal(dash.connectionSafety.identityConfigured, true);
  assert.equal(dash.protectionReport.claudeBackend, 'container');
  assert.equal(dash.protectionReport.paths[0].state, 'prepared');
  assert.match(dash.protectionReport.paths[0].title, /隔离容器/);
  assert.equal(dash.protectionReport.paths[1].state, 'needs-setup');
}));

test('container backend prepares the dedicated VSCode panel from the reviewed extension without a Mac binary or native privacy', () => fixture(async ({ firefox, script, home }) => {
  const env = environments.create({ label: '容器 VSCode 面板' }).environment;
  strict.setBackend(env, 'container');
  const extension = path.join(home, 'anthropic.claude-code-2.1.321');
  fs.mkdirSync(extension, { recursive: true });
  const base = { env, backend: 'shared', node: 'us-node', country: 'US', controllerURL: 'http://127.0.0.1:9090', upstream: 'http://127.0.0.1:17920', port: '17921', script, firefox, binary: '' };

  // Extension given, no Mac binary: accepted; the panel is hardened, native privacy steps are skipped.
  const accepted = workflow.input({ ...base, extension });
  assert.equal(accepted.binary, '');
  const labels = workflow.build(accepted).map(o => o.label);
  assert.ok(labels.some(l => l.startsWith('准备专用 VSCode 面板')));
  assert.equal(labels.some(l => l.includes('检查 Claude 程序') || l.includes('启用设备信息保护')), false);
  const hardenStep = workflow.build(accepted).find(o => o.args[0] === 'vscode');
  assert.deepEqual(hardenStep.args, ['vscode', 'harden', '--env', env, '--extension', extension, '--apply']);

  // A missing extension path still refuses.
  assert.throws(() => workflow.input({ ...base, extension: path.join(home, 'missing') }), /Setup requires installed software/);

  // The same input for a native environment still requires the Mac binary.
  const nativeEnv = environments.create({ label: '原生 VSCode' }).environment;
  strict.setBackend(nativeEnv, 'native');
  assert.throws(() => workflow.input({ ...base, env: nativeEnv, extension }), /Setup requires installed software/);
}));

test('VSCode native attestation is waived only for the container backend and required again after switching back', () => fixture(async ({ firefox }) => {
  const vscode = require('../runtime/vscode.cjs');
  const env = environments.create({ label: '容器插件校验' }).environment;
  strict.setBackend(env, 'container');
  const c = cfg.create(env, { expectedNode: 'us-node', expectedCountry: 'US', region: { mode: 'exit-ip', language: 'en-US' }, browser: { engine: 'firefox', binary: firefox } });
  const fakeBinary = path.join(cfg.envDir(env), 'claude');
  assert.equal(vscode.containerBackend(c), true);
  assert.equal(vscode.nativeChecks(c, fakeBinary), false);
  // prepare passes the privacy gate and fails only on the (absent) extension source.
  assert.throws(() => vscode.prepare(c, path.join(cfg.envDir(env), 'no-extension')), e => !/privacy/i.test(e.message));

  strict.setBackend(env, 'native');
  assert.equal(vscode.containerBackend(c), false);
  assert.throws(() => vscode.nativeChecks(c, fakeBinary));
  assert.throws(() => vscode.prepare(c, path.join(cfg.envDir(env), 'no-extension')), /privacy/i);

  // An unreadable backend record counts as native (stricter).
  fs.writeFileSync(path.join(cfg.envDir(env), 'strict', 'backend.json'), '{"schema":1,"backend":"bogus"}', { mode: 0o600 });
  assert.equal(vscode.containerBackend(c), false);
}));

test('container backend Guard monitor ignores a stale Mac privacy record left by an earlier native setup', () => fixture(async ({ firefox, home }) => {
  // Regression (0.36.33): an environment that was native (privacy verified, Mac
  // binary saved) and was switched to the container no longer re-verifies the
  // Mac binary during setup, so its old record went stale and Guard latched
  // CC_PROTECTION_PRIVACY at the final start-and-check step.
  const env = environments.create({ label: '原生转容器' }).environment;
  strict.setBackend(env, 'container');
  const binary = path.join(home, 'claude');
  fs.writeFileSync(binary, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const c = cfg.create(env, {
    expectedNode: 'us-node',
    expectedCountry: 'US',
    region: { mode: 'exit-ip', language: 'en-US' },
    browser: { engine: 'firefox', binary: firefox },
    binary
  });
  c.privacy = { mode: 'verified', binaryHash: 'a'.repeat(64) };
  c.telemetry = 'paranoid';
  cfg.writeJSON(path.join(cfg.envDir(env), 'managed.json'), c);
  cfg.writeJSON(path.join(cfg.envDir(env), 'privacy-verification.json'), { schema: 1, binaries: {} });
  const saved = cfg.load(env);
  assert.equal(saved.privacy?.mode, 'verified');
  assert.equal(saved.binary, binary);

  let now = 10000;
  const m = monitor.create(saved, { now: () => now });
  const first = m.sample();
  assert.equal(first.state, 'verified', first.reasonCode);

  // The same profile on the native backend still checks the Mac binary and refuses.
  strict.setBackend(env, 'native');
  const native = monitor.create(saved, { now: () => now });
  const refused = native.sample();
  assert.equal(refused.state, 'blocked');
  assert.equal(refused.reasonCode, 'CC_PROTECTION_PRIVACY');
}));

// Real vendor file, supplied by path only (never stored in the repository).
test('real 2.1.354 plugin: container panel hardens and inspects without running its Mac program; native refuses it', { skip: !process.env.CAC_TEST_VSIX_2_1_354 && 'set CAC_TEST_VSIX_2_1_354 to the official file' }, () => fixture(async ({ firefox }) => {
  const vscode = require('../runtime/vscode.cjs');
  const imported = await require('../runtime/extension-installer.cjs').importLocal(process.env.CAC_TEST_VSIX_2_1_354, { onProgress: () => {} });
  assert.equal(imported.containerOnly, true);
  const env = environments.create({ label: '容器 2.1.354 面板' }).environment;
  strict.setBackend(env, 'container');
  const created = cfg.create(env, { expectedNode: 'us-node', expectedCountry: 'US', region: { mode: 'exit-ip', language: 'en-US' }, browser: { engine: 'firefox', binary: firefox } });
  created.telemetry = 'paranoid';
  cfg.writeJSON(path.join(cfg.envDir(env), 'managed.json'), created);
  const c = cfg.load(env);
  const audit = vscode.auditSource(imported.extension);
  assert.equal(audit.containerOnly, true); assert.equal(audit.version, '2.1.354');
  const plan = vscode.harden(c, imported.extension, false);
  assert.equal(plan.version, '2.1.354'); assert.equal(plan.backendVerified, false);
  vscode.harden(c, imported.extension, true);
  const state = cfg.readJSON(vscode.stateFile(c));
  assert.equal(state.containerOnly, true);
  const manifest = cfg.readJSON(path.join(state.root, 'package.json'));
  assert.equal(manifest.main, './cac-entry.cjs');
  assert.equal(cfg.readJSON(path.join(state.root, 'cac-policy.json')).containerOnly, true);
  vscode.inspect(cfg.load(env));
  // The sealed copy has no V8 cache file: start.js never runs.
  assert.equal(fs.readdirSync(state.root).some(n => n.endsWith('.compiled')), false);

  strict.setBackend(env, 'native');
  assert.throws(() => vscode.inspect(cfg.load(env)), /只用于隔离容器环境/);
  const native = cfg.load(env); native.privacy = { mode: 'verified' };
  assert.throws(() => vscode.prepare(native, imported.extension), /只用于隔离容器环境/);
}));
