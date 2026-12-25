'use strict';
// Runs only on real Windows with the built helper (CI: windows-latest, with
// CAC_WIN_HELPER pointing at it). Proves process identity, command lines,
// NTFS DACL protection and environment creation against the real OS. It is
// not a proxy, Claude, installer or physical-network acceptance test.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), cp = require('node:child_process');
const skip = process.platform !== 'win32' || !process.env.CAC_WIN_HELPER ? 'needs Windows and CAC_WIN_HELPER' : false;
const helper = process.env.CAC_WIN_HELPER;

function freshHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-win-')), old = process.env.CAC_HOME;
  process.env.CAC_HOME = path.join(dir, 'cac');
  require('../runtime/platform/posix.cjs').resetForTests();
  t.after(() => { if (old === undefined) delete process.env.CAC_HOME; else process.env.CAC_HOME = old; require('../runtime/platform/posix.cjs').resetForTests(); fs.rmSync(dir, { recursive: true, force: true }); });
  return process.env.CAC_HOME;
}

test('process identity: live PID has a stable start instant in the macOS format, ended PIDs have none', { skip }, async () => {
  const region = require('../runtime/region.cjs');
  const a = region.birth(process.pid), b = region.birth(process.pid);
  assert.match(a, /^proc-start:[1-9][0-9]*:(?:0|[1-9][0-9]{0,5})$/);
  assert.equal(a, b);
  const child = cp.spawn(process.execPath, ['-e', 'setTimeout(()=>{},200)']);
  await new Promise(r => child.once('spawn', r));
  assert.match(region.birth(child.pid), /^proc-start:/);
  await new Promise(r => child.once('exit', r));
  await new Promise(r => setTimeout(r, 200));
  assert.equal(region.birth(child.pid), null);
});

test('command line of another process splits back into its argument list', { skip }, async () => {
  const proc = require('../runtime/platform/process.cjs');
  const args = ['-e', 'setTimeout(()=>{},3000)', 'a b', 'q"uote', 'C:\\dir with space\\'];
  const child = cp.spawn(process.execPath, args);
  await new Promise(r => child.once('spawn', r));
  try { assert.equal(proc.processCommand(child.pid), [process.execPath, ...args].join(' ')); }
  finally { child.kill(); }
});

test('CC Care home gets a protected owner-only DACL; a file readable by Everyone is refused', { skip }, t => {
  const home = freshHome(t), posix = require('../runtime/platform/posix.cjs'), acl = require('../runtime/platform/fs-acl.cjs');
  posix.assertHomePrivate();
  assert.equal(acl.verifyPrivatePath(home, {}, { requireProtected: true }).ok, true);
  const file = path.join(home, 'probe.json');
  fs.writeFileSync(file, '{}');
  assert.equal(acl.verifyPrivatePath(file).ok, true, 'inherits the private DACL');
  cp.execFileSync('icacls', [file, '/grant', '*S-1-1-0:R'], { stdio: 'ignore' });
  assert.throws(() => acl.verifyPrivatePath(file), /ACL|access granted/);
  const link = path.join(home, 'link');
  fs.symlinkSync(home, link, 'junction');
  assert.throws(() => acl.verifyPrivatePath(link));
});

test('an environment can be created and inspected on Windows', { skip }, t => {
  freshHome(t);
  const created = require('../runtime/environments.cjs').create({ label: 'Windows 测试' });
  assert.match(created.environment, /^env-[a-f0-9]{16}$/);
  const inspected = require('../runtime/environment-sessions.cjs').inspect(created.environment);
  assert.equal(inspected.busy, false);
  assert.ok(require('../runtime/desktop.cjs').environmentRows().some(r => r.environment === created.environment));
});

test('helper interface list is an array of names and never includes Fake-IP adapters', { skip }, () => {
  const list = require('../runtime/platform/net.cjs').listPhysicalInterfaces();
  assert.ok(Array.isArray(list));
  const all = os.networkInterfaces();
  for (const name of list) assert.ok(!(all[name] || []).every(r => String(r.address).startsWith('198.18.')), name);
  assert.ok(fs.existsSync(helper));
});
