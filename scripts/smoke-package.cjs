'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const root = path.join(__dirname, '..');
const archive = path.resolve(process.argv[2] || path.join(root, 'dist', `${require('../package.json').name}-${require('../package.json').version}.tgz`));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-packaged-'));
const env = { ...process.env, CAC_HOME: path.join(dir, 'state with spaces') };
try {
  execFileSync('npm', ['install', '--prefix', path.join(dir, 'install'), '--ignore-scripts', archive], { env, stdio: 'pipe' });
  const packageRoot = path.join(dir, 'install', 'node_modules', require('../package.json').name);
  const entry = path.join(packageRoot, 'bin', 'cac.cjs');
  const invoke = args => JSON.parse(execFileSync(process.execPath, [entry, ...args], { env, encoding: 'utf8' }));
  invoke(['doctor']); assert.equal(fs.existsSync(env.CAC_HOME), false);
  const binary = path.join(dir, 'claude'); fs.writeFileSync(binary, '#!/bin/sh\nprintf "package-ok"\n', { mode: 0o700 });
  invoke(['env', 'create', 'smoke', '--mode', 'isolated', '--binary', binary]);
  const deployed = invoke(['deploy', 'apply', '--env', 'smoke']);
  invoke(['env', 'create', 'login', '--node', 'test-node', '--country', 'US']);
  const browserDeployment = invoke(['browser', 'configure', '--env', 'login', '--binary', process.execPath, '--apply']);
  const native = process.env.CAC_NATIVE_CLAUDE;
  const extension = process.env.CAC_NATIVE_EXTENSION;
  if (extension && !native) throw Error('CAC_NATIVE_EXTENSION also requires CAC_NATIVE_CLAUDE');
  if (native) {
    invoke(['env', 'create', 'native', '--mode', 'isolated', '--binary', native]);
    invoke(['privacy', 'verify', '--env', 'native', '--binary', native]);
    invoke(['privacy', 'enable', '--env', 'native', '--binary', native]);
    invoke(['deploy', 'apply', '--env', 'native']);
    if (extension) invoke(['vscode', 'harden', '--env', 'native', '--extension', extension, '--apply']);
  }
  // Remove the installation tree to prove adapters run their private snapshots.
  fs.rmSync(path.join(dir, 'install'), { recursive: true, force: true });
  const result = spawnSync(path.join(env.CAC_HOME, 'envs', 'smoke', 'bin', 'claude'), [], { env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr); assert.equal(result.stdout, 'package-ok');
  if (native) {
    const launcher = path.join(env.CAC_HOME, 'envs', 'native', 'bin', 'claude');
    const result = spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1) (allow default) (deny network*)', launcher, '--help'], { env: { HOME: dir, TMPDIR: dir, PATH: process.env.PATH, CAC_HOME: env.CAC_HOME }, cwd: dir, encoding: 'utf8', timeout: 15000 });
    assert.equal(result.status, 0, result.stderr);
    const proof = JSON.parse(fs.readFileSync(path.join(env.CAC_HOME, 'envs', 'native', 'privacy', 'last-startup.json')));
    assert.equal(proof.loaded, true); assert.ok(Object.values(proof.selfTests).every(Boolean));
  }
  const releases = fs.readdirSync(path.join(env.CAC_HOME, 'releases'));
  const installedEntry = path.join(env.CAC_HOME, 'releases', releases[0], 'bin', 'cac.cjs');
  const browserPlan = JSON.parse(execFileSync(process.execPath, [installedEntry, 'browser', 'configure', '--env', 'login', '--binary', process.execPath], { env, encoding: 'utf8' }));
  assert.equal(browserPlan.defaultBrowserChanged, false);
  execFileSync(process.execPath, [installedEntry, 'rollback', browserDeployment.deployment], { env });
  process.stdout.write('Login browser configuration/rollback from removed-source snapshot: passed; real browser not launched.\n');
  if (extension) {
    const report = JSON.parse(execFileSync(process.execPath, [installedEntry, 'vscode', 'audit', '--env', 'native'], { env, encoding: 'utf8' }));
    assert.equal(report.integrityPassed, true); assert.equal(report.realPanelAccepted, false);
    process.stdout.write('Protected extension copy from packaged snapshot: passed-offline; GUI untested.\n');
  }
  execFileSync(process.execPath, [installedEntry, 'rollback', deployed.deployment], { env });
  assert.equal(fs.existsSync(path.join(env.CAC_HOME, 'envs', 'smoke', 'bin', 'claude')), false);
  process.stdout.write('Packaged install, read-only doctor, private runtime, removed-source launch and rollback passed.\n');
  process.stdout.write(`Native privacy from packaged snapshot: ${native ? 'passed-offline' : 'not-requested'}.\n`);
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
