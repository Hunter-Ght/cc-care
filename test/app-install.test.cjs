'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const update = require('../runtime/app-update.cjs');
const install = require('../runtime/app-install.cjs');

const SWAP = path.join(__dirname, '..', 'runtime', 'app-swap.sh');
const POSIX = process.platform !== 'win32';

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-app-install-'));
  t.after(() => { try { fs.chmodSync(dir, 0o700); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });
  return dir;
}

// A stand-in for the installed App, the mounted DMG and the plist reader.
function world(t, over = {}) {
  const dir = temp(t);
  const apps = path.join(dir, 'Applications');
  const app = path.join(apps, 'CC Care.app');
  const mount = path.join(dir, 'mnt');
  fs.mkdirSync(path.join(app, 'Contents', 'MacOS'), { recursive: true });
  fs.mkdirSync(path.join(mount, 'CC Care.app', 'Contents', 'MacOS'), { recursive: true });
  fs.writeFileSync(path.join(mount, 'CC Care.app', 'Contents', 'MacOS', 'CCCare'), 'new');
  const dmg = path.join(dir, 'CC-Care-0.36.31-macOS-arm64.dmg');
  fs.writeFileSync(dmg, 'dmg');
  const plists = {
    [path.join(app, 'Contents', 'Info.plist')]: { CFBundleIdentifier: 'local.cac.desktop', CCCareEdition: 'open', CFBundleShortVersionString: '0.36.30' },
    [path.join(mount, 'CC Care.app', 'Contents', 'Info.plist')]: { CFBundleIdentifier: 'local.cac.desktop', CCCareEdition: 'open', CFBundleShortVersionString: '0.36.31', LSMinimumSystemVersion: '15.0', CFBundleExecutable: 'CCCare', ...over.newPlist },
  };
  plists[path.join(apps, '.stage')] = {};
  const calls = { attach: 0, detach: 0, sig: [] };
  const deps = {
    anyPlatform: true,
    readPlist: (file, key) => {
      // The staged copy has the same Info.plist as the mounted one.
      const mapped = file.startsWith(mount) || !plists[file] ? plists[path.join(mount, 'CC Care.app', 'Contents', 'Info.plist')] : plists[file];
      return (plists[file] || mapped)[key] || '';
    },
    macVersion: () => over.mac || '15.2',
    attach: () => { calls.attach++; return { mountPoint: mount }; },
    detach: () => { calls.detach++; },
    copyApp: (src, dst) => fs.cpSync(src, dst, { recursive: true }),
    verifySignature: app => { calls.sig.push(app); if (over.badSignature) throw Error('bad'); },
    now: () => 1790000000000,
  };
  const original = update.check;
  update.check = async () => over.check || { version: '0.36.31', available: true, downloaded: true, path: dmg, asset: path.basename(dmg), sha256: 'x', size: 3 };
  t.after(() => { update.check = original; });
  return { dir, apps, app, mount, deps, calls, plists };
}

test('stage copies the verified App next to the installed one and checks it', async t => {
  const w = world(t);
  const r = await install.stage('0.36.30', w.app, w.deps);
  assert.equal(r.staged, true);
  assert.equal(r.version, '0.36.31');
  assert.equal(path.dirname(r.stagedPath), w.apps);
  assert.equal(path.dirname(r.backupPath), w.apps);
  assert.match(path.basename(r.stagedPath), install.STAGED_RE);
  assert.match(path.basename(r.backupPath), install.STAGED_RE);
  assert.equal(fs.readFileSync(path.join(r.stagedPath, 'Contents', 'MacOS', 'CCCare'), 'utf8'), 'new');
  assert.equal(w.calls.detach, 1);
  assert.equal(w.calls.sig.length, 2, 'signature is checked on the image and on the copy');
  assert.ok(fs.existsSync(w.app), 'the installed App is untouched');
});

test('stage does nothing when there is no newer release, and needs a downloaded DMG', async t => {
  const none = world(t, { check: { version: '0.36.30', available: false } });
  assert.equal((await install.stage('0.36.30', none.app, none.deps)).staged, false);
  assert.equal(none.calls.attach, 0);
  const notDownloaded = world(t, { check: { version: '0.36.31', available: true } });
  await assert.rejects(install.stage('0.36.30', notDownloaded.app, notDownloaded.deps), /先下载/);
});

test('a copy that is not the released version, edition or signature is thrown away', async t => {
  for (const [over, message] of [
    [{ newPlist: { CFBundleShortVersionString: '0.36.99' } }, /版本与签名清单不一致/],
    [{ newPlist: { CCCareEdition: 'custom' } }, /不是公开发行版/],
    [{ newPlist: { CFBundleIdentifier: 'evil.app' } }, /标识不符/],
    [{ newPlist: { CFBundleExecutable: '../x' } }, /缺少可执行文件/],
    [{ mac: '14.6' }, /需要 macOS 15\.0/],
    [{ badSignature: true }, /代码签名/],
  ]) {
    const w = world(t, over);
    await assert.rejects(install.stage('0.36.30', w.app, w.deps), message);
    assert.deepEqual(fs.readdirSync(w.apps), ['CC Care.app'], 'nothing is left next to the installed App');
    assert.equal(w.calls.detach, 1, 'the image is always detached');
  }
});

test('only a replaceable public App in a writable folder is updated in place', async t => {
  const w = world(t);
  for (const bad of ['relative/CC Care.app', '/Volumes/CC Care/CC Care.app', '/private/var/x/AppTranslocation/y/d/CC Care.app', w.app + '\nx', path.join(w.apps, 'missing.app')]) {
    assert.throws(() => install.assertInstallable(bad, w.deps), /CC_UPDATE|位置|App/);
  }
  w.plists[path.join(w.app, 'Contents', 'Info.plist')].CCCareEdition = 'custom';
  const custom = { ...w.deps, readPlist: (f, k) => (f === path.join(w.app, 'Contents', 'Info.plist') ? { CFBundleIdentifier: 'local.cac.desktop', CCCareEdition: 'custom' }[k] : '') };
  assert.throws(() => install.assertInstallable(w.app, custom), /公开发行版/);
  if (POSIX && process.getuid && process.getuid() !== 0) {
    const ok = world(t);
    fs.chmodSync(ok.apps, 0o500);
    try { assert.throws(() => install.assertInstallable(ok.app, ok.deps), /没有权限替换/); } finally { fs.chmodSync(ok.apps, 0o700); }
  }
  const link = path.join(w.dir, 'Link.app');
  fs.symlinkSync(w.app, link);
  assert.throws(() => install.assertInstallable(link, w.deps), /普通的 App 包/);
});

test('sweep removes only old hidden update folders it created', t => {
  const w = world(t);
  const now = 1790000000000;
  const old = `.CC Care.update-${now - 3600000}-aabbccdd.app`;
  const recent = `.CC Care.previous-${now - 1000}-aabbccdd.app`;
  const restored = `.CC Care.previous-${now - 3600000}-aabbccdd.app`;
  const abandoned = `.CC Care.previous-${now - 3600000}-11223344.app`;
  const stray = '.CC Care.update-notes.app';
  for (const name of [old, recent, restored, abandoned, stray]) fs.mkdirSync(path.join(w.apps, name));
  const oldTime = new Date(now - 3600000), justRestored = new Date(now - 1000);
  fs.utimesSync(path.join(w.apps, abandoned), oldTime, oldTime);
  fs.utimesSync(path.join(w.apps, restored), justRestored, justRestored);
  fs.symlinkSync(w.app, path.join(w.apps, `.CC Care.update-${now - 3600000}-11223344.app`));
  const r = install.sweep(w.app, { now: () => now });
  assert.deepEqual(r.removed.sort(), [abandoned, old].sort());
  const left = fs.readdirSync(w.apps).sort();
  assert.ok(left.includes(recent) && left.includes(stray) && left.includes('CC Care.app'));
  assert.ok(left.includes(restored), 'keep the backup from a just-rolled-back update, even if staging was old');
});

// ---- the swap helper -------------------------------------------------------

function swapWorld(t) {
  const dir = temp(t);
  const apps = path.join(dir, 'Applications');
  fs.mkdirSync(apps);
  const app = path.join(apps, 'CC Care.app');
  const staged = path.join(apps, '.CC Care.update-1790000000000-aabbccdd.app');
  const backup = path.join(apps, '.CC Care.previous-1790000000000-aabbccdd.app');
  for (const [p, v] of [[app, 'old'], [staged, 'new']]) { fs.mkdirSync(path.join(p,'Contents','MacOS'),{recursive:true}); fs.writeFileSync(path.join(p, 'v'), v); }
  const opened = path.join(dir, 'opened');
  const open = path.join(dir, 'open.sh');
  fs.writeFileSync(open, `#!/bin/sh\necho "$1" >> '${opened}'\n`, { mode: 0o755 });
  const pgrepOk = path.join(dir, 'pgrep-ok.sh');
  fs.writeFileSync(pgrepOk, '#!/bin/sh\necho 12345\n', { mode: 0o755 });
  const pgrepNo = path.join(dir, 'pgrep-no.sh');
  fs.writeFileSync(pgrepNo, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const identity = path.join(dir, 'identity.sh');
  const executable = path.join(fs.realpathSync(app), 'Contents', 'MacOS', 'CCCare');
  fs.writeFileSync(identity, `#!/bin/sh\nprintf '%s\\n' "${executable}"\n`, {mode:0o755});
  // A process that is already gone.
  const gone = cp.spawnSync(process.execPath, ['-e', '0']).pid;
  const run = (args, env = {}) => cp.spawnSync('/bin/sh', [SWAP, ...args], { env: { PATH: '/usr/bin:/bin', CC_CARE_OPEN: open, CC_CARE_PGREP: pgrepOk, CC_CARE_PROCESS_IDENTITY: identity, CC_CARE_SWAP_POLLS: '2', ...env }, encoding: 'utf8', timeout: 30000 });
  const read = p => fs.readFileSync(path.join(p, 'v'), 'utf8');
  return { dir, apps, app, staged, backup, opened, pgrepOk, pgrepNo, gone, run, read };
}

test('swap replaces the App once it has quit, removes the old one and starts the new one', { skip: !POSIX }, t => {
  const w = swapWorld(t);
  const r = w.run([String(w.gone), w.app, w.staged, w.backup]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(w.read(w.app), 'new');
  assert.ok(!fs.existsSync(w.staged) && !fs.existsSync(w.backup));
  assert.equal(fs.readFileSync(w.opened, 'utf8').trim(), w.app);
});

test('swap puts the old App back when the new one does not start', { skip: !POSIX }, t => {
  const w = swapWorld(t);
  const r = w.run([String(w.gone), w.app, w.staged, w.backup], { CC_CARE_PGREP: w.pgrepNo });
  assert.equal(r.status, 7);
  assert.equal(w.read(w.app), 'old');
  if (process.platform === 'darwin') assert.equal(w.read(w.backup), 'old');
  assert.equal(fs.readFileSync(w.opened, 'utf8').trim().split('\n').length, 2, 'new App tried, then the old one reopened');
});

test('swap refuses odd arguments and waits for the App to quit', { skip: !POSIX }, t => {
  const w = swapWorld(t);
  const other = path.join(w.dir, 'elsewhere');
  fs.mkdirSync(other);
  assert.equal(w.run([]).status, 2);
  assert.equal(w.run(['abc', w.app, w.staged, w.backup]).status, 2);
  assert.equal(w.run([String(w.gone), w.app, path.join(other, path.basename(w.staged)), w.backup]).status, 2);
  assert.equal(w.run([String(w.gone), w.app, path.join(w.apps, 'Other.app'), w.backup]).status, 2);
  assert.equal(w.run([String(w.gone), 'relative.app', w.staged, w.backup]).status, 2);
  assert.equal(w.read(w.app), 'old', 'nothing was moved');
  const alive = cp.spawn('/bin/sleep', ['30']);
  t.after(() => alive.kill());
  const started = Date.now();
  const r = cp.spawnSync('/bin/sh', [SWAP, String(alive.pid), w.app, w.staged, w.backup], { env: { PATH: '/usr/bin:/bin', CC_CARE_OPEN: w.pgrepOk, CC_CARE_PGREP: w.pgrepOk, CC_CARE_SWAP_WAITS: '5' }, encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 3);
  assert.ok(Date.now() - started >= 400, 'waited for the App to quit');
  assert.equal(w.read(w.app), 'old');
});

test('swap does nothing when the staged copy or the backup name is already there', { skip: !POSIX }, t => {
  const w = swapWorld(t);
  fs.mkdirSync(w.backup);
  assert.equal(w.run([String(w.gone), w.app, w.staged, w.backup]).status, 4);
  assert.equal(w.read(w.app), 'old');
  fs.rmSync(w.backup, { recursive: true });
  fs.rmSync(w.staged, { recursive: true });
  assert.equal(w.run([String(w.gone), w.app, w.staged, w.backup]).status, 4);
});

test('swap that cannot move the App reopens the old one and leaves the reason', { skip: !POSIX || process.getuid() === 0 }, t => {
  const w = swapWorld(t);
  const result = path.join(w.dir, 'app-update-result.json');
  // No write permission in the folder: the first rename is refused, as App Management would.
  fs.chmodSync(w.apps, 0o500);
  try {
    const r = w.run([String(w.gone), w.app, w.staged, w.backup, result]);
    assert.equal(r.status, 5);
    assert.equal(w.read(w.app), 'old');
    assert.equal(fs.readFileSync(w.opened, 'utf8').trim(), w.app, 'the App the user quit comes back');
  } finally { fs.chmodSync(w.apps, 0o700); }
  const note = JSON.parse(fs.readFileSync(result, 'utf8'));
  assert.equal(note.code, 5);
  assert.equal(fs.statSync(result).mode & 0o777, 0o600);
});

test('swap reports nothing for success or for an App that did not quit, and checks the result path', { skip: !POSIX }, t => {
  const w = swapWorld(t);
  const result = path.join(w.dir, 'app-update-result.json');
  assert.equal(w.run([String(w.gone), w.app, w.staged, w.backup, path.join(w.dir, 'other.json')]).status, 2);
  assert.equal(w.run([String(w.gone), w.app, w.staged, w.backup, 'relative/app-update-result.json']).status, 2);
  assert.equal(w.run([String(w.gone), w.app, w.staged, w.backup, result]).status, 0);
  assert.ok(!fs.existsSync(result));
  const alive = cp.spawn('/bin/sleep', ['30']);
  t.after(() => alive.kill());
  const w2 = swapWorld(t);
  const r = cp.spawnSync('/bin/sh', [SWAP, String(alive.pid), w2.app, w2.staged, w2.backup, path.join(w2.dir, 'app-update-result.json')], { env: { PATH: '/usr/bin:/bin', CC_CARE_OPEN: w2.pgrepOk, CC_CARE_PGREP: w2.pgrepOk, CC_CARE_SWAP_WAITS: '3' }, encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 3);
  assert.ok(!fs.existsSync(path.join(w2.dir, 'app-update-result.json')));
});

test('swap with a missing staged copy reopens the old App and reports it', { skip: !POSIX }, t => {
  const w = swapWorld(t);
  const result = path.join(w.dir, 'app-update-result.json');
  fs.rmSync(w.staged, { recursive: true });
  assert.equal(w.run([String(w.gone), w.app, w.staged, w.backup, result]).status, 4);
  assert.equal(fs.readFileSync(w.opened, 'utf8').trim(), w.app);
  assert.equal(JSON.parse(fs.readFileSync(result, 'utf8')).code, 4);
});

test('failed open and an unrelated same-name process cannot discard the old App', {skip: !POSIX}, t => {
  const w = swapWorld(t);
  const open = path.join(w.dir, 'reject-new.sh');
  const wrong = path.join(w.dir, 'wrong-app.sh');
  fs.writeFileSync(open, '#!/bin/sh\n[ "$(cat "$1/v")" = old ]\n', {mode:0o755});
  fs.writeFileSync(wrong, '#!/bin/sh\necho /Applications/Another.app/Contents/MacOS/CCCare\n', {mode:0o755});
  const result = path.join(w.dir, 'app-update-result.json');
  const args = [String(w.gone),w.app,w.staged,w.backup,result];
  assert.equal(w.run(args,{CC_CARE_OPEN:open,CC_CARE_PROCESS_IDENTITY:wrong}).status,7);
  assert.equal(w.read(w.app),'old');
  if (process.platform === 'darwin') assert.equal(w.read(w.backup),'old');
  assert.equal(JSON.parse(fs.readFileSync(result,'utf8')).code,7);
});

test('a successful open still requires the exact executable path', {skip: !POSIX}, t => {
  const w = swapWorld(t);
  const wrong = path.join(w.dir, 'wrong-app.sh');
  fs.writeFileSync(wrong, '#!/bin/sh\necho /Applications/Another.app/Contents/MacOS/CCCare\n', {mode:0o755});
  assert.equal(w.run([String(w.gone),w.app,w.staged,w.backup],{CC_CARE_PROCESS_IDENTITY:wrong}).status,7);
  assert.equal(w.read(w.app),'old');
  if (process.platform === 'darwin') assert.equal(w.read(w.backup),'old');
});

test('the previous PID cannot confirm the new App, even at the target path', { skip: !POSIX }, t => {
  const w = swapWorld(t);
  const oldPid = path.join(w.dir, 'pgrep-old.sh');
  fs.writeFileSync(oldPid, `#!/bin/sh\necho ${w.gone}\n`, { mode: 0o755 });
  assert.equal(w.run([String(w.gone), w.app, w.staged, w.backup], { CC_CARE_PGREP: oldPid }).status, 7);
  assert.equal(w.read(w.app), 'old');
});
