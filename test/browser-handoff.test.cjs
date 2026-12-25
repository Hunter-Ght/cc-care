'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const cp = require('node:child_process');
const { EventEmitter } = require('node:events');
const cfg = require('../runtime/config.cjs');
const handoff = require('../runtime/browser-handoff.cjs');
function fixture() {
  const calls = []; const inputs = []; let synced = 0;
  const commands = {};
  for (const method of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync']) commands[method] = (...args) => {
    calls.push({ method, args });
    const child = new EventEmitter(); child.stdin = new EventEmitter(); child.stdin.end = value => inputs.push(value); child.unref = () => {};
    return child;
  };
  const bunCalls = []; const Bun = {};
  for (const method of ['spawn', 'spawnSync']) Bun[method] = (...args) => { bunCalls.push({ method, args }); return { exitCode: 0 }; };
  const env = { CAC_BROWSER_HANDOFF_NODE: '/node', CAC_BROWSER_HANDOFF_NAME: 'fixture', CAC_BROWSER_HANDOFF_HASH: 'fixed', CAC_BROWSER_HANDOFF_HOME: '/private/test', NODE_OPTIONS: 'old', BUN_OPTIONS: 'old',CAC_BROWSER_BROKER_PORT:'12345',CAC_BROWSER_BROKER_TOKEN:'parent-fixture-token' };
  const context = { require: name => name === 'node:child_process' ? commands : name === 'node:module' ? { syncBuiltinESMExports: () => synced++ } : require(name), process: { env }, Bun, Buffer, URL, __dirname: path.join(__dirname, '../runtime') };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../runtime/browser-handoff-hook.cjs'), 'utf8'), context);
  return { commands, calls, inputs, bunCalls, Bun, synced };
}
test('selected Node URL openers pass exact OAuth bytes through stdin without default browser or URL argv', () => {
  const f = fixture(); const target = 'https://example.test/oauth?state=a%2Fb&code_challenge=x+y';
  f.commands.spawn('/usr/bin/open', ['--background', target], { env: { CAC_BROWSER_HANDOFF_NAME: 'foreign' }, shell: true, stdio: 'inherit' });
  const c = f.calls[0];
  assert.equal(c.args[0], '/node'); assert.equal(c.args[1].length, 1); assert.equal(c.args[1][0].endsWith('browser-handoff-client.cjs'), true);
  assert.equal(c.args[2].env.CAC_BROWSER_BROKER_PORT,'12345');assert.equal(c.args[2].env.CAC_BROWSER_BROKER_TOKEN,'parent-fixture-token');assert.equal(c.args[2].shell, false); assert.equal(c.args[2].env.CAC_BROWSER_HANDOFF_NAME, 'fixture'); assert.equal(c.args[2].env.NODE_OPTIONS, undefined);
  assert.deepEqual(f.inputs, [target]); assert.equal(f.synced, 1);
  f.commands.spawnSync('open', [target]); f.commands.execFileSync('open', [target]); f.commands.execFile('open', [target], () => {});
  for (const call of f.calls) assert.equal(JSON.stringify(call.args).includes(target) && !['spawnSync', 'execFileSync'].includes(call.method), false);
  assert.equal(f.calls[1].args[2].input, target); assert.equal(f.calls[2].args[2].input, target);
});
test('explicit application, non-HTTPS and shell fallback browser launches are rejected without invoking system opener', () => {
  const f = fixture();
  for (const args of [['-a', 'Safari', 'https://example.test/'], ['http://example.test/'], ['file:///tmp/local.html'], ['https://example.test/', 'https://second.test/']]) assert.throws(() => f.commands.spawn('open', args));
  assert.throws(() => f.commands.exec('open "https://example.test/" || open -a Safari "https://example.test/"'));
  assert.throws(() => f.commands.execSync('/usr/bin/open https://example.test/'));
  assert.throws(() => f.commands.spawn('/bin/sh', ['-c', 'open https://example.test/']));
  assert.equal(f.calls.length, 0);
  f.commands.spawn('open', ['/tmp/project']); assert.equal(f.calls[0].args[0], 'open');
  f.commands.spawn('/usr/bin/git', ['status']); assert.equal(f.calls[1].args[0], '/usr/bin/git');
});
test('selected Bun URL openers use stdin and preserve non-opener spawn calls', () => {
  const f = fixture(); const target = 'https://example.test/oauth?state=%2F%3D';
  f.Bun.spawn({ cmd: ['/usr/bin/open', target], env: { CAC_BROWSER_HANDOFF_NAME: 'foreign' } });
  f.Bun.spawnSync(['open', target]);
  for (const c of f.bunCalls) { assert.equal(c.args[0][0], '/node'); assert.equal(c.args[0].some(a => a.includes(target)), false); assert.equal(c.args[1].stdin.toString(), target); assert.equal(c.args[1].env.CAC_BROWSER_HANDOFF_NAME, 'fixture'); }
  f.Bun.spawn(['git', 'status']); assert.equal(f.bunCalls[2].args[0][0], 'git');
});
test('handoff injection replaces inherited preloads, composes owned privacy bridge, pins BROWSER and cleans up', () => {
  const c = { name: 'fixture', mode: 'isolated' }; const env = handoff.inject(c, { NODE_OPTIONS: '--require /foreign', BUN_OPTIONS: '--preload=/foreign', CAC_PRIVACY_BRIDGE_DIR: '/foreign' });
  try {
    assert.equal(env.NODE_OPTIONS.includes('/foreign'), false); assert.equal(env.BUN_OPTIONS.includes('/foreign'), false);
    assert.equal(fs.statSync(env.CAC_BROWSER_HANDOFF_DIR).mode & 0o777, 0o700);
    assert.equal(fs.readFileSync(path.join(env.CAC_BROWSER_HANDOFF_DIR, 'bootstrap.cjs'), 'utf8').includes('browser-handoff-hook'), true);
    assert.equal(fs.readFileSync(path.join(env.CAC_BROWSER_HANDOFF_DIR, 'bootstrap.cjs'), 'utf8').includes('/foreign'), false);
    assert.equal(fs.existsSync(env.BROWSER), true);
  } finally { handoff.cleanup(env); }
  assert.equal(fs.existsSync(env.CAC_BROWSER_HANDOFF_DIR), false);
});
test('browser helper fails closed without configured profile and never echoes an OAuth URL', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-browser-helper-test-'));
  try {
    const target = 'https://example.test/oauth?state=secret-test-only';
    const result = cp.spawnSync(process.execPath, [path.join(__dirname, '../runtime/browser-handoff-client.cjs')], { input: target, encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '', BUN_OPTIONS: '', CAC_BROWSER_HANDOFF_HOME: temp, CAC_BROWSER_HANDOFF_NAME: 'fixture', CAC_BROWSER_HANDOFF_HASH: 'wrong' } });
    assert.equal(result.status, 1); assert.equal((result.stdout + result.stderr).includes('secret-test-only'), false); assert.match(result.stderr, /专用浏览器/);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});
test('unrecognized browser-enabled Claude binary cannot be treated as verified handoff', () => { assert.throws(() => handoff.inspect(process.execPath), /no verified/); });
test('managed CLI wrapper intercepts an opener with no browser configured, leaves real default untouched and preserves exit code', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-managed-opener-test-')); const before = process.env.CAC_HOME;
  try {
    process.env.CAC_HOME = path.join(temp, 'cac');
    const marker = path.join(temp, 'default-was-called');
    const opener = path.join(temp, 'open');
    fs.writeFileSync(opener, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o700 });
    const fake = path.join(temp, 'claude');
    fs.writeFileSync(fake, '#!/usr/bin/env node\nconst cp=require("node:child_process");const result=cp.spawnSync("open",["https://example.test/oauth?state=fake-private-only"]);process.stdout.write(JSON.stringify({status:result.status,browser:process.env.BROWSER.includes("cac-browser-handoff-")}));process.exitCode=17;\n', { mode: 0o700 });
    cfg.create('fixture', { mode: 'isolated', binary: fake });
    const result = cp.spawnSync(process.execPath, [path.join(__dirname, '../bin/cac.cjs'), 'run', '--env', 'fixture'], { encoding: 'utf8', env: { HOME: temp, CAC_HOME: process.env.CAC_HOME, PATH: temp + path.delimiter + process.env.PATH, BROWSER: '/foreign-browser' } });
    assert.equal(result.status, 17, result.stderr); assert.deepEqual(JSON.parse(result.stdout), { status: 1, browser: true }); assert.equal(fs.existsSync(marker), false);
    assert.equal((result.stdout + result.stderr).includes('fake-private-only'), false);
  } finally { if (before === undefined) delete process.env.CAC_HOME; else process.env.CAC_HOME = before; fs.rmSync(temp, { recursive: true, force: true }); }
});
