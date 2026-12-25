'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const cfg = require('../runtime/config.cjs');
const strict = require('../runtime/strict-container.cjs');
const desktop = require('../runtime/desktop.cjs');
const region = require('../runtime/region.cjs');
const claude = require('./fixtures/container-cli.cjs');

async function fixture(fn) {
  const prev = process.env.CAC_HOME;
  const origRegionEnv = region.environment;
  region.environment = (_c, base) => ({ ...base, TZ: 'America/Los_Angeles', LANG: 'en_US.UTF-8', LANGUAGE: 'en_US:en', LC_ALL: 'en_US.UTF-8' });
  const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cac-extra-mounts-'));
  const home = path.join(base, 'cac-home');
  const work = path.join(base, 'workspace');
  const sibling = path.join(base, 'sibling-docs');
  const siblingRw = path.join(base, 'sibling-rw');
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(sibling, { recursive: true });
  fs.mkdirSync(siblingRw, { recursive: true });
  process.env.CAC_HOME = home;
  const c = cfg.create('mountenv', {
    expectedNode: 'us-node',
    expectedCountry: 'US',
    region: { mode: 'exit-ip', language: 'en-US' }
  });
  strict.setBackend(c.name, 'container', { withLock: f => f() });
  try {
    await fn({ base, home, work, sibling, siblingRw, c });
  } finally {
    region.environment = origRegionEnv;
    if (prev === undefined) delete process.env.CAC_HOME;
    else process.env.CAC_HOME = prev;
    fs.rmSync(base, { recursive: true, force: true });
  }
}

test('extraMounts persists read-only and read-write directories, rejects unsafe paths, and wires into execBinds + assertWorkload', () => fixture(async ({ base, home, work, sibling, siblingRw, c }) => {
  assert.deepEqual(strict.extraMounts(c.name).mounts, []);

  // Rejects home, system, credential, CAC_HOME, colon paths, and bare git repo as writable.
  assert.throws(() => strict.setExtraMounts(c.name, [{ path: os.homedir(), readOnly: true }], { withLock: f => f() }), /不能放进隔离容器/);
  assert.throws(() => strict.setExtraMounts(c.name, [{ path: '/etc', readOnly: true }], { withLock: f => f() }), /不能放进隔离容器/);
  assert.throws(() => strict.setExtraMounts(c.name, [{ path: home, readOnly: true }], { withLock: f => f() }), /不能放进隔离容器/);
  const colonDir = path.join(base, 'bad:dir');
  fs.mkdirSync(colonDir);
  assert.throws(() => strict.setExtraMounts(c.name, [{ path: colonDir, readOnly: true }], { withLock: f => f() }), /冒号/);

  const bareRepo = path.join(base, 'bare.git');
  fs.mkdirSync(path.join(bareRepo, 'objects'), { recursive: true });
  fs.mkdirSync(path.join(bareRepo, 'refs'), { recursive: true });
  fs.writeFileSync(path.join(bareRepo, 'HEAD'), 'ref: refs/heads/main\n');
  assert.throws(() => strict.setExtraMounts(c.name, [{ path: bareRepo, readOnly: false }], { withLock: f => f() }), /裸 Git 仓库/);

  // Create auto-exec file inside siblingRw to verify read-only overlay protection applies to extra rw mounts too.
  fs.writeFileSync(path.join(siblingRw, '.envrc'), 'echo host-exec\n');

  const saved = strict.setExtraMounts(c.name, [
    { path: sibling, readOnly: true },
    { path: siblingRw, readOnly: false },
    { path: sibling, readOnly: true } // duplicate deduped
  ], { withLock: f => f() });
  assert.equal(saved.mounts.length, 2);
  assert.deepEqual(strict.extraMounts(c.name).mounts, [
    { path: sibling, readOnly: true },
    { path: siblingRw, readOnly: false }
  ]);

  const id = strict.identity(c.name, { withLock: f => f() });
  const binds = strict.execBinds(c, work, [], { identity: id });
  assert.ok(binds.some(b => b.path === sibling && b.readOnly === true));
  assert.ok(binds.some(b => b.path === siblingRw && b.readOnly === false));
  assert.ok(binds.some(b => b.path === path.join(siblingRw, '.envrc') && b.readOnly === true));

  const env = strict.execEnv(c, {}, { identity: id });
  const mid = path.join(cfg.envDir(c.name), 'strict', 'machine-id');
  fs.mkdirSync(path.dirname(mid), { recursive: true });
  fs.writeFileSync(mid, id.machineId + '\n');
  const cliDeps = claude.install();
  const w = strict.workloadArgs(c, work, env, {
    cli: cliDeps,
    exec: { cwd: work, binds, identity: id, tty: false, machineIdFile: mid }
  });
  assert.doesNotThrow(() => strict.assertWorkload(w.args, c.name, w.mounts, { exec: true, cli: cliDeps }));

  // Deleted extra mount is gracefully skipped at launch without breaking session start.
  fs.rmSync(sibling, { recursive: true, force: true });
  const bindsAfterDelete = strict.execBinds(c, work, [], { identity: id });
  assert.equal(bindsAfterDelete.some(b => b.path === sibling), false);

  // If a previously allowed extra mount is swapped to a symlink pointing into a forbidden dir, fail closed.
  fs.symlinkSync('/etc', sibling);
  assert.throws(() => strict.execBinds(c, work, [], { identity: id }), /不能放进隔离容器/);
}));

test('linked git worktree mounts external commondir/gitdir and locks hooks/config/config.worktree read-only', () => fixture(async ({ base, c }) => {
  const mainRepo = path.join(base, 'main-repo');
  const mainGit = path.join(mainRepo, '.git');
  const wtGitDir = path.join(mainGit, 'worktrees', 'feat-branch');
  const worktreeDir = path.join(base, 'worktree-checkout');
  fs.mkdirSync(path.join(mainGit, 'hooks'), { recursive: true });
  fs.mkdirSync(wtGitDir, { recursive: true });
  fs.mkdirSync(worktreeDir, { recursive: true });
  fs.writeFileSync(path.join(mainGit, 'config'), '[core]\n\trepositoryformatversion = 0\n');
  fs.writeFileSync(path.join(mainGit, 'hooks', 'post-checkout'), '#!/bin/sh\necho hi\n');
  fs.writeFileSync(path.join(wtGitDir, 'commondir'), '../..\n');
  fs.writeFileSync(path.join(wtGitDir, 'config.worktree'), '[core]\n\tbare = false\n');
  fs.writeFileSync(path.join(worktreeDir, '.git'), `gitdir: ${wtGitDir}\n`);

  const id = strict.identity(c.name, { withLock: f => f() });
  const binds = strict.execBinds(c, worktreeDir, [], { identity: id });

  // External main .git commondir is mounted writable so git status/commit work inside the container.
  assert.ok(binds.some(b => b.path === mainGit && b.readOnly === false));
  // Worktree pointer file, shared hooks, shared config, and config.worktree are all locked read-only.
  assert.ok(binds.some(b => b.path === path.join(worktreeDir, '.git') && b.readOnly === true));
  assert.ok(binds.some(b => b.path === path.join(mainGit, 'hooks') && b.readOnly === true));
  assert.ok(binds.some(b => b.path === path.join(mainGit, 'config') && b.readOnly === true));
  assert.ok(binds.some(b => b.path === path.join(wtGitDir, 'config.worktree') && b.readOnly === true));

  const env = strict.execEnv(c, {}, { identity: id });
  const mid = path.join(cfg.envDir(c.name), 'strict', 'machine-id');
  fs.mkdirSync(path.dirname(mid), { recursive: true });
  fs.writeFileSync(mid, id.machineId + '\n');
  const cliDeps = claude.install();
  const w = strict.workloadArgs(c, worktreeDir, env, {
    cli: cliDeps,
    exec: { cwd: worktreeDir, binds, identity: id, tty: false, machineIdFile: mid }
  });
  assert.doesNotThrow(() => strict.assertWorkload(w.args, c.name, w.mounts, { exec: true, cli: cliDeps }));
}));

test('desktop strict-mounts-set and strict-host-bridge-set persist and show up in strict-status', () => fixture(async ({ sibling, c }) => {
  const mRes = await desktop.main('strict-mounts-set', JSON.stringify({
    env: c.name,
    mounts: [{ path: sibling, readOnly: true }]
  }));
  assert.equal(mRes.mounts.length, 1);
  assert.equal(mRes.mounts[0].path, sibling);

  const hbRes = await desktop.main('strict-host-bridge-set', JSON.stringify({
    env: c.name,
    mode: 'full-host',
    allowExternalWrite: true
  }));
  assert.equal(hbRes.mode, 'full-host');
  assert.equal(hbRes.allowExternalWrite, true);
  assert.equal(hbRes.enabled, true);

  const st = await desktop.main('strict-status', c.name);
  assert.equal(st.hostBridge.mode, 'full-host');
  assert.equal(st.hostBridge.allowExternalWrite, true);
  assert.equal(st.extraMounts.length, 1);
  assert.equal(st.extraMounts[0].path, sibling);
}));

test('CLI cac strict mounts add --rw and rm work end-to-end', () => fixture(async ({ siblingRw, c }) => {
  const { execFileSync } = require('node:child_process');
  const cli = path.join(__dirname, '..', 'bin', 'cac.cjs');
  const addOut = JSON.parse(execFileSync(process.execPath, [cli, 'strict', 'mounts', 'add', siblingRw, '--rw', '--env', c.name], {
    encoding: 'utf8',
    env: { ...process.env, CAC_HOME: cfg.home() }
  }));
  assert.equal(addOut.mounts.length, 1);
  assert.equal(addOut.mounts[0].path, siblingRw);
  assert.equal(addOut.mounts[0].readOnly, false);

  const rmOut = JSON.parse(execFileSync(process.execPath, [cli, 'strict', 'mounts', 'rm', siblingRw, '--env', c.name], {
    encoding: 'utf8',
    env: { ...process.env, CAC_HOME: cfg.home() }
  }));
  assert.deepEqual(rmOut.mounts, []);
}));
