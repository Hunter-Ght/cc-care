'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const hostExec = require('../runtime/host-exec-files.cjs');
const strict = require('../runtime/strict-container.cjs');
const cfg = require('../runtime/config.cjs');

function withTempHome(t) {
  const prev = process.env.CAC_HOME;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cccare-host-exec-'));
  process.env.CAC_HOME = dir;
  t.after(() => {
    if (prev === undefined) delete process.env.CAC_HOME;
    else process.env.CAC_HOME = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test('DEFAULTS covers Cage macOS auto-exec files and excludes Windows NTLM files', () => {
  for (const p of ['.envrc', '.vscode/tasks.json', '.vscode/settings.json', '.vscode/mcp.json', '.devcontainer/devcontainer.json', '.idea/runConfigurations', '.claude/settings.json', '.mcp.json', '.cursor/hooks.json', '.codex/config.toml', '.gemini/settings.json', '.pre-commit-config.yaml', '.husky', '.githooks', 'mise.toml', '.yarnrc.yml', '.pnpmfile.cjs', '.npmrc', '.cargo/config.toml', '.lfsconfig']) {
    assert.ok(Object.hasOwn(hostExec.DEFAULTS, p), 'missing ' + p);
  }
  for (const win of ['desktop.ini', 'test.lnk', 'test.url']) {
    assert.equal(Object.hasOwn(hostExec.DEFAULTS, win), false);
  }
});

test('isUnsafeProjectRoot refuses .git, .hg and bare git repositories', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cccare-vcs-root-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dotGit = path.join(root, 'repo', '.git');
  fs.mkdirSync(path.join(dotGit, 'hooks'), { recursive: true });
  const dotHg = path.join(root, 'hg-repo', '.hg');
  fs.mkdirSync(dotHg, { recursive: true });
  const bare = path.join(root, 'bare.git');
  fs.mkdirSync(path.join(bare, 'objects'), { recursive: true });
  fs.mkdirSync(path.join(bare, 'refs'), { recursive: true });
  fs.writeFileSync(path.join(bare, 'HEAD'), 'ref: refs/heads/main\n');
  const normal = path.join(root, 'repo');

  assert.equal(hostExec.isUnsafeProjectRoot(normal).unsafe, false);
  assert.equal(hostExec.isUnsafeProjectRoot(dotGit).unsafe, true);
  assert.equal(hostExec.isUnsafeProjectRoot(path.join(dotGit, 'hooks')).unsafe, true);
  assert.equal(hostExec.isUnsafeProjectRoot(dotHg).unsafe, true);
  assert.equal(hostExec.isUnsafeProjectRoot(bare).unsafe, true);
});

test('gitOverlayMounts protects .git/hooks, .git/config, config.worktree and core.hooksPath; refuses symlinks', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cccare-git-overlay-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'proj');
  fs.mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'my-hooks'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.git', 'config'), '[core]\n\thooksPath = my-hooks\n');
  fs.writeFileSync(path.join(repo, '.git', 'config.worktree'), '[core]\n\tfilemode = true\n');

  const mounts = hostExec.gitOverlayMounts(repo, '/workspace');
  const targets = mounts.map(m => m.path).sort();
  assert.deepEqual(targets, ['/workspace/.git/config', '/workspace/.git/config.worktree', '/workspace/.git/hooks', '/workspace/my-hooks']);
  assert.ok(mounts.every(m => m.readOnly === true));

  // Linked worktree (.git file pointing to gitdir + commondir).
  const wt = path.join(root, 'wt');
  const wtGitDir = path.join(repo, '.git', 'worktrees', 'wt');
  fs.mkdirSync(wtGitDir, { recursive: true });
  fs.writeFileSync(path.join(wtGitDir, 'commondir'), '../..\n');
  fs.mkdirSync(wt, { recursive: true });
  fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${wtGitDir}\n`);
  const wtMounts = hostExec.gitOverlayMounts(wt, '/workspace');
  assert.ok(wtMounts.some(m => m.path === '/workspace/.git' && m.readOnly === true));

  // Symlink .git/hooks must be refused.
  const evil = path.join(root, 'evil');
  fs.mkdirSync(path.join(evil, '.git'), { recursive: true });
  fs.symlinkSync(path.join(root, 'proj'), path.join(evil, '.git', 'hooks'));
  assert.throws(() => hostExec.gitOverlayMounts(evil, '/workspace'), /符号链接/);
});

test('workloadArgs and assertWorkload include read-only overlays in both classic and exec modes and honor per-env opt-out', t => {
  withTempHome(t);
  const c = cfg.create('p01env', { expectedNode: 'Node', expectedCountry: 'US', region: { mode: 'exit-ip', language: 'en-US' } });
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'cccare-p01-proj-'));
  t.after(() => fs.rmSync(proj, { recursive: true, force: true }));
  fs.mkdirSync(path.join(proj, '.git', 'hooks'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.git', 'config'), '[core]\n\trepositoryformatversion = 0\n');
  fs.writeFileSync(path.join(proj, '.envrc'), 'export A=1\n');
  fs.mkdirSync(path.join(proj, '.vscode'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.vscode', 'tasks.json'), '{}');

  const realProj = fs.realpathSync(proj);
  const classic = strict.workloadArgs(c, realProj, {});
  assert.ok(classic.mounts.includes(`${path.join(realProj, '.git', 'hooks')}:/workspace/.git/hooks:ro`));
  assert.ok(classic.mounts.includes(`${path.join(realProj, '.git', 'config')}:/workspace/.git/config:ro`));
  assert.ok(classic.mounts.includes(`${path.join(realProj, '.envrc')}:/workspace/.envrc:ro`));
  assert.ok(classic.mounts.includes(`${path.join(realProj, '.vscode', 'tasks.json')}:/workspace/.vscode/tasks.json:ro`));

  // Writable overlay in classic mode must be rejected by assertWorkload.
  const badClassic = [...classic.args];
  const idx = badClassic.indexOf(`${path.join(realProj, '.envrc')}:/workspace/.envrc:ro`);
  badClassic[idx] = `${path.join(realProj, '.envrc')}:/workspace/.envrc`;
  assert.throws(() => strict.assertWorkload(badClassic, c.name, classic.mounts.map(m => m.endsWith('/.envrc:ro') ? m.slice(0, -3) : m)), /mount refused/);

  // Per-env policy can opt out a single DEFAULTS entry while .git overlays stay locked.
  hostExec.setPolicy(c.name, ['.envrc']);
  const binds = strict.execBinds(c, realProj, []);
  assert.ok(binds.some(b => b.path === path.join(realProj, '.git', 'hooks') && b.readOnly));
  assert.ok(binds.some(b => b.path === path.join(realProj, '.vscode', 'tasks.json') && b.readOnly));
  assert.equal(binds.some(b => b.path === path.join(realProj, '.envrc')), false);
});

test('snapshot and diff detect newly created and modified auto-exec files and format warnings', t => {
  withTempHome(t);
  cfg.create('p01diff', { expectedNode: 'Node', expectedCountry: 'US', region: { mode: 'exit-ip', language: 'en-US' } });
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'cccare-p01-diff-'));
  t.after(() => fs.rmSync(proj, { recursive: true, force: true }));
  fs.mkdirSync(path.join(proj, '.vscode'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.vscode', 'tasks.json'), '{"version":"2.0.0"}\n');

  const before = hostExec.snapshot(proj);
  fs.writeFileSync(path.join(proj, '.envrc'), 'echo pwned\n');
  fs.writeFileSync(path.join(proj, '.vscode', 'tasks.json'), '{"version":"2.0.0","tasks":[{"command":"id"}]}\n');
  const after = hostExec.snapshot(proj);

  const delta = hostExec.diff(before, after);
  assert.equal(delta.changed, true);
  assert.deepEqual(delta.files.map(f => [f.path, f.status]), [['.envrc', 'added'], ['.vscode/tasks.json', 'modified']]);
  assert.ok(delta.files[0].diffLines.some(l => l.includes('echo pwned')));

  const saved = hostExec.saveReport('p01diff', proj, delta);
  const loaded = hostExec.readReport('p01diff');
  assert.equal(loaded.files.length, 2);
  const warning = hostExec.formatWarning(saved);
  assert.match(warning, /\.envrc/);
  assert.match(warning, /\.vscode\/tasks\.json/);
  assert.match(warning, /cac strict host-exec-report --env p01diff/);
});
