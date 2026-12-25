'use strict';
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { spawn, execFileSync } = require('node:child_process');
const cfg = require('../runtime/config.cjs');
const launch = require('../runtime/launch.cjs');
const deploy = require('../runtime/deploy.cjs');
const cli = path.join(__dirname, '..', 'bin', 'cac.cjs');
let temp;
beforeEach(() => { temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-test-')); process.env.CAC_HOME = path.join(temp, 'home'); });
afterEach(() => { fs.rmSync(temp, { recursive: true, force: true }); delete process.env.CAC_HOME; });
const options = extra => ({ expectedNode: 'Test Node', expectedCountry: 'US', ...extra });
test('invalid protected profile fails before creating configuration', () => {
  assert.throws(() => cfg.create('work'), /concrete|country/); assert.equal(fs.existsSync(cfg.home()), false);
  for (const name of ['../outside', '', 'a/b']) assert.throws(() => cfg.envDir(name));
});
test('profiles have separate identities and cannot share listener ports', () => {
  const a = cfg.create('a', options());
  assert.throws(() => cfg.create('b', options()), /distinct/);
  const b = cfg.create('b', options({ upstream: 'http://127.0.0.1:17898' }));
  assert.notEqual(a.guardPort, b.guardPort);
  assert.notEqual(fs.readFileSync(path.join(cfg.envDir('a'), 'uuid'), 'utf8'), fs.readFileSync(path.join(cfg.envDir('b'), 'uuid'), 'utf8'));
});
test('legacy profile import preserves settings and identity', () => {
  const dir = cfg.envDir('work'); fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), '{"hooks":{"existing":[]}}'); fs.writeFileSync(path.join(dir, 'uuid'), 'existing');
  cfg.create('work', options());
  assert.equal(fs.readFileSync(path.join(dir, 'uuid'), 'utf8'), 'existing');
  assert.equal(fs.readFileSync(path.join(dir, '.claude', 'settings.json'), 'utf8'), '{"hooks":{"existing":[]}}');
});
test('protected controller and route configuration reject unsafe values', () => {
  for (const extra of [{ upstream: 'http://example.com:7890' }, { controller: { url: 'http://remote:9090' } }, { expectedNode: 'DIRECT' }, { guardPort: 80 }, { expectedCountry: 'ZZZ' }, { intervalMs: 60000, ttlMs: 1000 }]) assert.throws(() => cfg.create('work', options(extra)));
});
test('proxy environment overwrites both cases and bypasses only loopback', () => {
  const c = cfg.create('work', options());
  const env = launch.environment(c, { https_proxy: 'http://wrong:1', HTTPS_PROXY: 'http://wrong:2', NO_PROXY: '*', no_proxy: '*', KEEP: 'yes' });
  assert.equal(env.https_proxy, env.HTTPS_PROXY); assert.equal(env.HTTPS_PROXY, `http://127.0.0.1:${c.guardPort}`); assert.equal(env.NO_PROXY, env.no_proxy); assert.equal(env.NO_PROXY.includes('*'), false); assert.equal(env.KEEP, 'yes');
  assert.equal(env.CAC_ENV_DIR, cfg.envDir('work')); assert.equal(env.NODE_OPTIONS, undefined);
});
test('isolated mode is explicit and removes inherited proxies', () => {
  const c = cfg.create('work', { mode: 'isolated' }); const env = launch.environment(c, { HTTPS_PROXY: 'old', https_proxy: 'old' });
  assert.equal(env.HTTPS_PROXY, undefined); assert.equal(env.https_proxy, undefined);
});
test('VSCode binary argument is consumed and Claude protocol arguments survive', () => {
  const file = path.join(temp, 'claude'); fs.writeFileSync(file, '#!/bin/sh\nexit 0\n'); fs.chmodSync(file, 0o700);
  const c = cfg.create('work', { mode: 'isolated' }); const result = launch.binary(c, [file, '--input-format', 'stream-json', '--', 'x y'], true);
  assert.equal(result.executable, file); assert.deepEqual(result.args, ['--input-format', 'stream-json', '--', 'x y']);
  assert.throws(() => launch.binary(c, ['--input-format'], true), /absolute/);
});
test('all informational commands leave a fresh CAC_HOME absent', () => {
  for (const args of [['--version'], ['--help'], ['env', 'ls'], ['doctor']]) {
    const p = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' }); assert.equal(p.status, 0, p.stderr); assert.equal(fs.existsSync(cfg.home()), false);
  }
});
test('JSONC configuration retains comments, other extensions and environment variables', () => {
  const c = cfg.create('work', options()); const settings = path.join(temp, 'settings.json');
  fs.writeFileSync(settings, '{\n// keep me\n"editor.fontSize": 15,\n"claudeCode.environmentVariables": [{"name":"MY_VAR","value":"keep"}],\n}\n');
  const p = deploy.plan(c, { settings }); assert.equal(fs.readFileSync(settings, 'utf8').includes('claudeProcessWrapper'), false);
  deploy.apply(p); const text = fs.readFileSync(settings, 'utf8'); const data = deploy.json(text);
  assert.ok(text.includes('// keep me')); assert.equal(data['editor.fontSize'], 15); assert.ok(data['claudeCode.environmentVariables'].some(x => x.name === 'MY_VAR'));
  assert.equal(deploy.plan(c, { settings }).operations.length, 0);
});
test('existing foreign VSCode wrapper requires explicit replacement', () => {
  const c = cfg.create('work', options()); const file = path.join(temp, 'settings.json'); fs.writeFileSync(file, '{"claudeCode.claudeProcessWrapper":"/other/wrapper"}');
  assert.throws(() => deploy.plan(c, { settings: file }), /another wrapper/);
});
test('deployed CLI and VSCode wrappers pin the same profile despite a foreign GUI environment', () => {
  const binaryDir = path.join(temp, "binary's directory"); fs.mkdirSync(binaryDir);
  const binary = path.join(binaryDir, 'claude');
  fs.writeFileSync(binary, `#!/usr/bin/env node\nconsole.log(JSON.stringify({args:process.argv.slice(2),home:process.env.CAC_HOME,config:process.env.CLAUDE_CONFIG_DIR,profile:process.env.CAC_ENV,proxy:process.env.HTTPS_PROXY,lowerProxy:process.env.https_proxy,telemetry:process.env.DISABLE_TELEMETRY}));\nprocess.exitCode=17;\n`);
  fs.chmodSync(binary, 0o700);
  const c = cfg.create('work', { mode: 'proxy', upstream: 'http://127.0.0.1:17899', binary, telemetry: 'paranoid' });
  deploy.apply(deploy.plan(c));
  const reports = [];
  for (const name of ['claude', 'claude-vscode']) {
    const result = spawnSync(path.join(cfg.envDir(c.name), 'bin', name), [...(name === 'claude-vscode' ? [binary] : []), '--input-format', 'stream-json', 'x y'], {
      env: { ...process.env, CAC_HOME: path.join(temp, 'wrong-home'), CLAUDE_CONFIG_DIR: '/wrong-config', https_proxy: 'http://wrong:1', NO_PROXY: '*' }, encoding: 'utf8'
    });
    assert.equal(result.status, 17, result.stderr); reports.push(JSON.parse(result.stdout));
  }
  assert.deepEqual(reports[0], reports[1]);
  assert.equal(reports[0].home, cfg.home()); assert.equal(reports[0].config, c.configDir);
  assert.deepEqual(reports[0].args, ['--input-format', 'stream-json', 'x y']);
  assert.equal(reports[0].proxy, c.upstream); assert.equal(reports[0].lowerProxy, c.upstream); assert.equal(reports[0].telemetry, '1');
});
test('rollback restores owned keys and preserves new unrelated edits', () => {
  const c = cfg.create('work', options()); const settings = path.join(temp, 'settings.json'); fs.writeFileSync(settings, '{"editor.fontSize":15}');
  const r = deploy.apply(deploy.plan(c, { settings })); const data = deploy.json(fs.readFileSync(settings, 'utf8')); data['editor.fontSize'] = 20; fs.writeFileSync(settings, JSON.stringify(data));
  deploy.rollback(r.deployment); const after = deploy.json(fs.readFileSync(settings, 'utf8'));
  assert.equal(after['editor.fontSize'], 20); assert.equal(after['claudeCode.claudeProcessWrapper'], undefined);
});
test('rollback refuses changed owned keys before touching other files', () => {
  const c = cfg.create('work', options()); const settings = path.join(temp, 'settings.json'); const r = deploy.apply(deploy.plan(c, { settings }));
  const data = deploy.json(fs.readFileSync(settings, 'utf8')); data['claudeCode.claudeProcessWrapper'] = '/newer/work'; fs.writeFileSync(settings, JSON.stringify(data));
  assert.throws(() => deploy.rollback(r.deployment), /preserving newer/);
  assert.ok(fs.existsSync(path.join(cfg.envDir('work'), 'bin', 'claude')));
});
test('rollback keeps newly added unrelated VSCode environment entries', () => {
  const c = cfg.create('work', options()); const settings = path.join(temp, 'settings.json'); const r = deploy.apply(deploy.plan(c, { settings }));
  const data = deploy.json(fs.readFileSync(settings, 'utf8')); data['claudeCode.environmentVariables'].push({ name: 'LATER', value: 'keep' }); fs.writeFileSync(settings, JSON.stringify(data));
  deploy.rollback(r.deployment); const after = deploy.json(fs.readFileSync(settings, 'utf8'));
  assert.deepEqual(after['claudeCode.environmentVariables'], [{ name: 'LATER', value: 'keep' }]);
});
test('developer bypass cannot include Claude domains or an overly broad suffix', () => {
  for (const suffix of ['anthropic.com', 'api.anthropic.com', 'claude.ai', 'com', 'claude.com']) assert.throws(() => cfg.create('work', options({ rulesHostSuffixes: [suffix], rulesUpstream: 'http://127.0.0.1:7897' })));
});
test('Verge script composes with existing main and is idempotent on reload', () => {
  const c = cfg.create('work', options()); const script = path.join(temp, 'script.js');
  fs.writeFileSync(script, 'function main(config) { config.keep = true; return config; }\n');
  deploy.apply(deploy.plan(c, { script })); const context = vm.createContext({}); vm.runInContext(fs.readFileSync(script, 'utf8'), context);
  const result = vm.runInContext('main({listeners:[]})', context); assert.equal(result.keep, true); assert.equal(result.listeners[0].proxy, 'Test Node');
  context.config = result; assert.equal(vm.runInContext('main(config).listeners.length', context), 1);
  assert.equal(deploy.plan(c, { script }).operations.length, 0);
});
test('stale deployment plan cannot overwrite an intervening edit', () => {
  const c = cfg.create('work', options()); const settings = path.join(temp, 'settings.json'); const p = deploy.plan(c, { settings }); fs.writeFileSync(settings, '{"new":true}');
  assert.throws(() => deploy.apply(p), /changed since/); assert.equal(fs.existsSync(path.join(cfg.envDir('work'), 'bin', 'claude')), false);
});
test('installed adapter survives source location and preserves exit code/output', () => {
  const fake = path.join(temp, 'fake-claude'); fs.writeFileSync(fake, '#!/bin/sh\nprintf "protocol-only"\nexit 37\n'); fs.chmodSync(fake, 0o700);
  const c = cfg.create('work', { mode: 'isolated', binary: fake }); deploy.apply(deploy.plan(c));
  const result = spawnSync(path.join(cfg.envDir('work'), 'bin', 'claude'), ['--version'], { encoding: 'utf8' });
  assert.equal(result.status, 37, result.stderr); assert.equal(result.stdout, 'protocol-only');
});
test('installed VSCode adapter consumes bundled binary argument end to end', () => {
  const fake = path.join(temp, 'claude'); fs.writeFileSync(fake, '#!/bin/sh\nprintf "%s\\n" "$@"\n'); fs.chmodSync(fake, 0o700);
  const c = cfg.create('work', { mode: 'isolated' }); deploy.apply(deploy.plan(c));
  const result = spawnSync(path.join(cfg.envDir('work'), 'bin', 'claude-vscode'), [fake, '--input-format', 'stream-json'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr); assert.equal(result.stdout, '--input-format\nstream-json\n');
});
test('launcher forwards cancellation to the child process group', { timeout: 8000 }, async () => {
  const fake = path.join(temp, 'fake-claude'); const marker = path.join(temp, 'marker');
  fs.writeFileSync(fake, '#!/bin/sh\ntrap \'echo stopped >> "$MARKER"; exit 0\' TERM\necho ready > "$MARKER"\nwhile :; do sleep 1; done\n'); fs.chmodSync(fake, 0o700);
  const c = cfg.create('work', { mode: 'isolated', binary: fake }); deploy.apply(deploy.plan(c));
  const child = spawn(path.join(cfg.envDir('work'), 'bin', 'claude'), [], { env: { ...process.env, MARKER: marker }, stdio: 'ignore' });
  try {
    const deadline = Date.now() + 5000;
    while (!fs.existsSync(marker) && child.exitCode === null && child.signalCode === null && Date.now() < deadline) await new Promise(r => setTimeout(r, 20));
    assert.ok(fs.existsSync(marker), `Child did not become ready: exit=${child.exitCode}, signal=${child.signalCode}`); const closed = new Promise(r => child.once('exit', r)); child.kill('SIGTERM'); await closed;
    assert.ok(fs.readFileSync(marker, 'utf8').includes('stopped'));
  } finally { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }
});
test('generated launchd definition passes macOS plist validation without installing', { skip: process.platform !== 'darwin' }, () => {
  const c = cfg.create('work', options()); const p = deploy.plan(c, { service: true }); const service = p.operations.find(o => o.kind === 'service');
  assert.ok(service); execFileSync('/usr/bin/plutil', ['-lint', '-'], { input: service.after, stdio: ['pipe', 'pipe', 'pipe'] });
  const definition = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], { input: service.after, encoding: 'utf8' }));
  assert.equal(definition.ProcessType, 'Interactive');
  assert.equal(definition.Program, fs.realpathSync(process.execPath));
  assert.equal(definition.ProgramArguments[0], definition.Program);
});
test('invalid Verge script is rejected without executing or changing it', () => {
  const c = cfg.create('work', options()); const script = path.join(temp, 'script.js'); fs.writeFileSync(script, 'function main(config) { broken syntax; }');
  assert.throws(() => deploy.plan(c, { script })); assert.equal(fs.readFileSync(script, 'utf8'), 'function main(config) { broken syntax; }');
});
