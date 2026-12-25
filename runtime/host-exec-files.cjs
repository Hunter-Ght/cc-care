'use strict';
// Protects host auto-executed project files when sharing a project directory
// with an isolated container.
//
// File list and VCS-root safety rules ported from Claude Cage (MIT, commit
// 1e67196, internal/guard/guard.go and internal/mounts/safety.go; see
// runtime/host-exec-files/LICENSE and THIRD_PARTY_NOTICES.md).
//
// Docker cannot intercept individual writes with a host prompt, so CC Care uses
// two layers:
//   1. Read-only overlay mounts for .git/hooks, .git/config, config.worktree,
//      custom core.hooksPath inside the project, and existing auto-exec files
//      (individually opt-outable per environment).
//   2. Pre/post-session snapshot comparison across the full list (catching new
//      files created inside the container) plus git-guard inspection, saving a
//      redacted report and warning the user when the session exits.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const cfg = require('./config.cjs');
const io = require('./local-data-fs.cjs');
const gitGuard = require('./git-guard.cjs');

// Paths whose contents are automatically executed or interpreted as commands
// by macOS developer tools when the user opens or commits in the project.
const DEFAULTS = Object.freeze({
  '.envrc': '进入目录时 direnv 会自动在 Mac 上执行它',

  '.vscode/tasks.json': '打开项目时 VS Code 可能在 Mac 上自动运行任务',
  '.vscode/settings.json': 'VS Code 会从中读取终端配置与本机命令',
  '.vscode/launch.json': '调试时 VS Code 会在 Mac 上按此启动命令',
  '.vscode/mcp.json': 'VS Code 会自动启动其中列出的本机 MCP 服务',

  '.devcontainer/devcontainer.json': '重新在容器中打开时 VS Code 会在 Mac 上运行 initializeCommand',
  '.devcontainer.json': '重新在容器中打开时 VS Code 会在 Mac 上运行 initializeCommand',

  '.idea/runConfigurations': 'JetBrains IDE 会在 Mac 上执行其中的运行配置',
  '.idea/watchers.xml': '保存文件时 JetBrains IDE 会在 Mac 上运行文件监听器',
  '.zed/settings.json': 'Zed 会自动启动其中指定的语言服务器命令',
  '.zed/tasks.json': 'Zed 会在 Mac 上运行其中定义的任务',
  '.dir-locals.el': '打开文件时 Emacs 可能在 Mac 上求值其中的配置代码',

  '.claude/settings.json': '本机 Claude Code 会在 Mac 上执行其中列出的 hooks',
  '.claude/settings.local.json': '本机 Claude Code 会在 Mac 上执行其中列出的 hooks',
  '.mcp.json': '本机 Claude Code 会自动启动其中列出的 MCP 服务',
  '.cursor/mcp.json': 'Cursor 会自动启动其中列出的 MCP 服务',
  '.cursor/hooks.json': 'Cursor 会在 Mac 上执行其中列出的 hooks',
  '.codex/config.toml': 'Codex 会自动启动其中列出的 MCP 服务与命令',
  '.gemini/settings.json': 'Gemini CLI 会启动其中列出的 MCP 服务与 hooks',

  '.pre-commit-config.yaml': '在本机执行 git commit 时 pre-commit 会运行其中的钩子',
  'lefthook.yml': '在本机执行 git 操作时 lefthook 会运行其中的钩子',
  '.lefthook.yml': '在本机执行 git 操作时 lefthook 会运行其中的钩子',
  'lefthook.yaml': '在本机执行 git 操作时 lefthook 会运行其中的钩子',
  '.lefthook.yaml': '在本机执行 git 操作时 lefthook 会运行其中的钩子',
  'lefthook-local.yml': '在本机执行 git 操作时 lefthook 会运行其中的钩子',
  '.lefthook-local.yml': '在本机执行 git 操作时 lefthook 会运行其中的钩子',
  '.husky': '在本机执行 git 操作时会运行其中的钩子脚本',
  '.githooks': '当 core.hooksPath 指向此处时 git 会在 Mac 上运行其中脚本',

  'mise.toml': '进入目录时 mise 会在 Mac 上运行其中的钩子与任务',
  '.mise.toml': '进入目录时 mise 会在 Mac 上运行其中的钩子与任务',
  'mise.local.toml': '进入目录时 mise 会在 Mac 上运行其中的钩子与任务',
  '.mise.local.toml': '进入目录时 mise 会在 Mac 上运行其中的钩子与任务',
  '.mise': '进入目录时 mise 会在 Mac 上读取并运行其中的配置与任务',
  '.config/mise.toml': '进入目录时 mise 会在 Mac 上运行其中的钩子与任务',
  '.config/mise': '进入目录时 mise 会在 Mac 上读取并运行其中的配置与任务',
  '.yarnrc.yml': '运行 yarn 时会执行其中指定的 yarnPath 或插件',
  '.yarn/releases': '运行 yarn 时会执行其中的发布脚本',
  '.yarn/plugins': '运行 yarn 时会加载并执行其中的插件',
  '.pnpmfile.cjs': '运行 pnpm 安装时会在 Mac 上执行此脚本',
  '.npmrc': '运行 npm 时可能执行其中 script-shell 或 git 指定的程序',
  '.cargo/config.toml': '运行 cargo 时可能执行其中 runner / wrapper 指定的程序',
  '.cargo/config': '运行 cargo 时可能执行其中 runner / wrapper 指定的程序',
  '.lfsconfig': 'git-lfs 会向其中指定的服务器发送文件与凭据'
});

const VCS_ROOT_NAMES = new Set(['.git', '.hg', '.sl', '.jj']);
const MAX_WALK_DEPTH = 4;
const MAX_WALK_FILES = 256;
const MAX_HASH_BYTES = 2 * 1024 * 1024;
const MAX_PREVIEW_BYTES = 32 * 1024;
const MAX_DIFF_LINES = 40;

const policyFile = n => path.join(cfg.envDir(cfg.name(n)), 'strict', 'host-exec-policy.json');
const reportFile = n => path.join(cfg.envDir(cfg.name(n)), 'strict', 'last-host-exec-report.json');

function isWithin(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function isFileSafe(p) {
  try {
    const st = fs.lstatSync(p);
    return !st.isSymbolicLink() && st.isFile();
  } catch { return false; }
}

function isDirSafe(p) {
  try {
    const st = fs.lstatSync(p);
    return !st.isSymbolicLink() && st.isDirectory();
  } catch { return false; }
}

// Refuses mounting VCS internal metadata (.git, .hg, .sl, .jj) or a bare git
// repository directly as a writable shared project root.
function isUnsafeProjectRoot(projectDir) {
  let real;
  try { real = fs.realpathSync(projectDir); } catch { return { unsafe: true, reason: '项目目录不存在' }; }
  const parsed = path.parse(real);
  const segments = real.slice(parsed.root.length).split(path.sep).filter(Boolean);
  for (const seg of segments) {
    if (VCS_ROOT_NAMES.has(seg.toLowerCase())) {
      return { unsafe: true, reason: `不能直接共享版本库内部目录（${seg}）作为可写项目根目录` };
    }
  }
  // Walk up to detect bare repositories (HEAD file + objects/ + refs/).
  let cur = real;
  while (cur && cur !== parsed.root) {
    if (isFileSafe(path.join(cur, 'HEAD')) && isDirSafe(path.join(cur, 'objects')) && isDirSafe(path.join(cur, 'refs'))) {
      return { unsafe: true, reason: '不能将裸 Git 仓库或其子目录直接作为可写项目根目录共享给容器' };
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return { unsafe: false, reason: '' };
}

function extractHooksPaths(configFile) {
  const out = [];
  if (!isFileSafe(configFile)) return out;
  let text = '';
  try {
    const st = fs.lstatSync(configFile);
    if (st.size > 512 * 1024) return out;
    text = fs.readFileSync(configFile, 'utf8');
  } catch { return out; }
  let inCore = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    if (line.startsWith('[')) {
      const m = /^\[([A-Za-z0-9.-]+)(?:\s+"(?:[^"\\]|\\.)*")?\]\s*(.*)$/.exec(line);
      inCore = !!m && m[1].toLowerCase() === 'core';
      if (inCore && m[2]) {
        const kv = /^hooksPath\s*=\s*(.+)$/i.exec(m[2].trim());
        if (kv) out.push(kv[1].trim().replace(/^["']|["']$/g, ''));
      }
      continue;
    }
    if (inCore) {
      const kv = /^hooksPath\s*=\s*(.+)$/i.exec(line);
      if (kv) out.push(kv[1].trim().replace(/^["']|["']$/g, ''));
    }
  }
  return out;
}

// Read-only overlay binds protecting .git/hooks, .git/config, config.worktree,
// and in-project core.hooksPath while leaving the rest of .git writable so
// normal `git commit` continues to work inside the container.
function gitOverlayMounts(projectDir, containerRoot) {
  const realProject = fs.realpathSync(projectDir);
  const resolved = gitGuard.resolveGitDir(realProject);
  if (!resolved) return [];
  if (resolved.suspicious) {
    throw Error('项目 Git 目录结构异常，已拒绝挂载到隔离容器：' + resolved.reason);
  }
  const binds = new Map();
  const addOverlay = (hostTarget, rule) => {
    if (!fs.existsSync(hostTarget)) return;
    const st = fs.lstatSync(hostTarget);
    if (st.isSymbolicLink()) {
      throw Error(`项目 ${rule} 是符号链接，已拒绝挂载到隔离容器`);
    }
    const realTarget = fs.realpathSync(hostTarget);
    if (!isWithin(realProject, realTarget)) return;
    const rel = path.relative(realProject, realTarget);
    if (!rel) return;
    const targetPath = path.posix.join(containerRoot, rel.split(path.sep).join('/'));
    binds.set(targetPath, { source: realTarget, path: targetPath, readOnly: true, rule });
  };

  const dotGit = path.join(realProject, '.git');
  const dotGitStat = fs.lstatSync(dotGit);
  if (dotGitStat.isFile()) {
    // Linked worktree pointer file: lock .git pointer read-only so the container
    // cannot retarget gitdir: to a different directory.
    addOverlay(dotGit, '.git');
  }

  const shared = resolved.commonDir || resolved.gitDir;
  addOverlay(path.join(shared, 'hooks'), '.git/hooks');
  addOverlay(path.join(shared, 'config'), '.git/config');
  addOverlay(path.join(resolved.gitDir, 'config.worktree'), '.git/config.worktree');
  if (resolved.commonDir) {
    addOverlay(path.join(resolved.commonDir, 'config.worktree'), '.git/config.worktree');
  }

  // Also protect any existing core.hooksPath directory that lives inside the project.
  const configFiles = [
    path.join(shared, 'config'),
    path.join(resolved.gitDir, 'config.worktree'),
    ...(resolved.commonDir ? [path.join(resolved.commonDir, 'config.worktree')] : [])
  ];
  for (const cf of configFiles) {
    for (const rawPath of extractHooksPaths(cf)) {
      if (!rawPath || /[\0\r\n]/.test(rawPath)) continue;
      const abs = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(realProject, rawPath);
      if (isWithin(realProject, abs) && fs.existsSync(abs)) {
        addOverlay(abs, 'core.hooksPath');
      }
    }
  }
  return [...binds.values()];
}

// For a linked git worktree whose gitdir/commondir live outside the worktree folder,
// return the external git directories needed for git operations plus mandatory read-only
// overlays protecting hooks, config, config.worktree, and in-dir core.hooksPath.
function worktreeGitBinds(projectDir) {
  const realProject = fs.realpathSync(projectDir);
  const resolved = gitGuard.resolveGitDir(realProject);
  if (!resolved) return { mounts: [], overlays: [] };
  if (resolved.suspicious) {
    throw Error('项目 Git 目录结构异常，已拒绝挂载到隔离容器：' + resolved.reason);
  }
  const shownGitDir = path.resolve(resolved.gitDir);
  const realGitDir = fs.realpathSync(shownGitDir);
  const shownCommon = resolved.commonDir ? path.resolve(resolved.commonDir) : null;
  const realCommon = shownCommon ? fs.realpathSync(shownCommon) : null;
  const externalRoots = [];
  if (realCommon && !isWithin(realProject, realCommon)) {
    externalRoots.push({ source: realCommon, path: shownCommon });
  }
  if (!isWithin(realProject, realGitDir) && (!realCommon || !isWithin(realCommon, realGitDir))) {
    externalRoots.push({ source: realGitDir, path: shownGitDir });
  }
  if (!externalRoots.length) return { mounts: [], overlays: [] };

  const mapToShown = realTarget => {
    for (const r of externalRoots) {
      if (isWithin(r.source, realTarget)) {
        const rel = path.relative(r.source, realTarget);
        return rel ? path.join(r.path, rel) : r.path;
      }
    }
    return null;
  };

  const overlays = new Map();
  const addOverlay = (hostTarget, rule) => {
    if (!fs.existsSync(hostTarget)) return;
    const st = fs.lstatSync(hostTarget);
    if (st.isSymbolicLink()) {
      throw Error(`项目 ${rule} 是符号链接，已拒绝挂载到隔离容器`);
    }
    const realTarget = fs.realpathSync(hostTarget);
    const shownTarget = mapToShown(realTarget);
    if (!shownTarget) return;
    overlays.set(shownTarget, { source: realTarget, path: shownTarget, readOnly: true, rule });
  };

  const dirsToProtect = [...new Set([realGitDir, ...(realCommon ? [realCommon] : [])])];
  for (const dir of dirsToProtect) {
    addOverlay(path.join(dir, 'hooks'), '.git/hooks');
    addOverlay(path.join(dir, 'config'), '.git/config');
    addOverlay(path.join(dir, 'config.worktree'), '.git/config.worktree');
    for (const cf of [path.join(dir, 'config'), path.join(dir, 'config.worktree')]) {
      for (const rawPath of extractHooksPaths(cf)) {
        if (!rawPath || /[\0\r\n]/.test(rawPath)) continue;
        const abs = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(realProject, rawPath);
        let realAbs = abs;
        try { realAbs = fs.realpathSync(abs); } catch {}
        if (externalRoots.some(r => isWithin(r.source, realAbs)) && fs.existsSync(abs)) {
          addOverlay(abs, 'core.hooksPath');
        }
      }
    }
  }

  return {
    mounts: externalRoots.map(r => ({ source: r.source, path: r.path, readOnly: false })),
    overlays: [...overlays.values()]
  };
}

// Checks whether writing to `realTarget` would modify a host auto-executed file
// (DEFAULTS list or .git/hooks / .git/config / config.worktree), honoring per-env opt-out.
function checkHostWriteProtected(realTarget, { projectRoots = [], envName = null } = {}) {
  const norm = realTarget.split(path.sep).join('/');
  if (/(?:^|\/)\.git\/(?:hooks(?:\/|$)|config$|config\.worktree$)/.test(norm)) {
    return { protected: true, rule: '.git', reason: '禁止通过宿主机文件工具修改 .git/hooks 或 .git/config' };
  }
  const optOut = new Set(envName ? readPolicy(envName).disabled : []);
  for (const root of projectRoots) {
    if (!root) continue;
    let realRoot;
    try { realRoot = fs.realpathSync(root); } catch { continue; }
    if (!isWithin(realRoot, realTarget)) continue;
    const rel = path.relative(realRoot, realTarget).split(path.sep).join('/');
    if (!rel) continue;
    for (const [rule, reason] of Object.entries(DEFAULTS)) {
      if (optOut.has(rule)) continue;
      if (rel === rule || rel.startsWith(rule + '/')) {
        return { protected: true, rule, reason };
      }
    }
  }
  return { protected: false, rule: null, reason: '' };
}

function readPolicy(envName) {
  const file = policyFile(envName);
  if (!fs.existsSync(file)) return { schema: 1, environment: envName, disabled: [] };
  io.safe(file);
  const st = fs.lstatSync(file);
  if (!st.isFile() || (require('./platform/posix.cjs').mode(st) & 0o077) || st.size > 65536) {
    throw Error('本机自动执行文件保护策略权限或格式异常');
  }
  const r = cfg.readJSON(file);
  if (r.schema !== 1 || r.environment !== envName || !Array.isArray(r.disabled) || r.disabled.some(k => !Object.hasOwn(DEFAULTS, k))) {
    throw Error('本机自动执行文件保护策略无效');
  }
  return { schema: 1, environment: envName, disabled: [...new Set(r.disabled)].sort() };
}

function setPolicy(envName, disabled = []) {
  cfg.name(envName);
  if (!Array.isArray(disabled) || disabled.some(k => typeof k !== 'string' || !Object.hasOwn(DEFAULTS, k))) {
    throw Error('只能按内置清单名称关闭单条只读保护');
  }
  const unique = [...new Set(disabled)].sort();
  const record = { schema: 1, environment: envName, disabled: unique, updatedAt: new Date().toISOString() };
  io.mkdir(path.dirname(policyFile(envName)));
  io.write(policyFile(envName), record);
  return record;
}

function existingOverlayMounts(projectDir, containerRoot, { disabled = [] } = {}) {
  const realProject = fs.realpathSync(projectDir);
  const skip = new Set(disabled);
  const binds = new Map();
  for (const rel of Object.keys(DEFAULTS)) {
    if (skip.has(rel)) continue;
    const hostPath = path.join(realProject, ...rel.split('/'));
    if (!fs.existsSync(hostPath)) continue;
    let st;
    try { st = fs.lstatSync(hostPath); } catch { continue; }
    if (st.isSymbolicLink()) continue; // Don't follow symlinks on mount; snapshot will report them.
    let realTarget;
    try { realTarget = fs.realpathSync(hostPath); } catch { continue; }
    if (!isWithin(realProject, realTarget)) continue;
    const targetPath = path.posix.join(containerRoot, rel);
    binds.set(targetPath, { source: realTarget, path: targetPath, readOnly: true, rule: rel });
  }
  return [...binds.values()];
}

function projectOverlayMounts(projectDir, containerRoot, { envName = null, disabled = null } = {}) {
  const safety = isUnsafeProjectRoot(projectDir);
  if (safety.unsafe) throw Error(safety.reason);
  const optOut = Array.isArray(disabled) ? disabled : (envName ? readPolicy(envName).disabled : []);
  const combined = new Map();
  for (const b of [
    ...gitOverlayMounts(projectDir, containerRoot),
    ...existingOverlayMounts(projectDir, containerRoot, { disabled: optOut })
  ]) {
    combined.set(b.path, b);
  }
  return [...combined.values()];
}

function hashAndPreview(filePath, st) {
  if (st.isSymbolicLink()) {
    let target = '';
    try { target = fs.readlinkSync(filePath); } catch {}
    return { type: 'symlink', size: st.size, hash: cfg.hash('symlink:' + target), preview: null };
  }
  if (!st.isFile()) return { type: 'other', size: st.size, hash: cfg.hash('other:' + st.mode), preview: null };
  if (st.size > MAX_HASH_BYTES) {
    return { type: 'file', size: st.size, hash: cfg.hash(`large:${st.size}:${st.mtimeMs}`), preview: null };
  }
  const bytes = fs.readFileSync(filePath);
  const hash = crypto.createHash('sha256').update(bytes).digest('hex');
  let preview = null;
  if (bytes.length <= MAX_PREVIEW_BYTES && !bytes.includes(0)) {
    preview = bytes.toString('utf8');
  }
  return { type: 'file', size: st.size, hash, preview };
}

function walkRule(realProject, relRule, entries) {
  const root = path.join(realProject, ...relRule.split('/'));
  if (!fs.existsSync(root)) return;
  let st;
  try { st = fs.lstatSync(root); } catch { return; }
  if (!st.isDirectory() || st.isSymbolicLink()) {
    entries.set(relRule, { rule: relRule, ...hashAndPreview(root, st) });
    return;
  }
  let count = 0;
  const walk = (dir, relBase, depth) => {
    let list;
    try { list = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); } catch { return; }
    for (const item of list) {
      if (count >= MAX_WALK_FILES) {
        entries.set(relRule + '/__truncated__', { rule: relRule, type: 'truncated', size: 0, hash: 'truncated', preview: null });
        return;
      }
      const full = path.join(dir, item.name);
      const rel = relBase + '/' + item.name;
      let fst;
      try { fst = fs.lstatSync(full); } catch { continue; }
      if (fst.isDirectory() && !fst.isSymbolicLink()) {
        if (depth < MAX_WALK_DEPTH) walk(full, rel, depth + 1);
      } else {
        count++;
        entries.set(rel, { rule: relRule, ...hashAndPreview(full, fst) });
      }
    }
  };
  walk(root, relRule, 1);
}

function snapshot(projectDir) {
  const realProject = fs.realpathSync(projectDir);
  const entries = new Map();
  for (const rel of Object.keys(DEFAULTS)) {
    walkRule(realProject, rel, entries);
  }
  let git = null;
  try { git = gitGuard.inspect(realProject); } catch (e) { git = { error: e.message, findings: [] }; }
  return { project: realProject, capturedAt: new Date().toISOString(), entries, git };
}

function simpleDiffLines(beforeText, afterText) {
  const a = beforeText === null || beforeText === undefined ? [] : String(beforeText).split(/\r?\n/);
  const b = afterText === null || afterText === undefined ? [] : String(afterText).split(/\r?\n/);
  const lines = [];
  const max = Math.max(a.length, b.length);
  for (let i = 0; i < max && lines.length < MAX_DIFF_LINES; i++) {
    if (a[i] === b[i]) continue;
    if (a[i] !== undefined) lines.push('- ' + a[i].slice(0, 200));
    if (lines.length < MAX_DIFF_LINES && b[i] !== undefined) lines.push('+ ' + b[i].slice(0, 200));
  }
  if (lines.length >= MAX_DIFF_LINES) lines.push('…（差异已截断）');
  return lines;
}

function diff(before, after) {
  const changed = [];
  const beforeEntries = before?.entries || new Map();
  const afterEntries = after?.entries || new Map();
  const allPaths = new Set([...beforeEntries.keys(), ...afterEntries.keys()]);
  for (const rel of [...allPaths].sort()) {
    const prev = beforeEntries.get(rel);
    const next = afterEntries.get(rel);
    if (!prev && next) {
      changed.push({
        path: rel,
        rule: next.rule,
        reason: DEFAULTS[next.rule] || '可能被 Mac 本机程序自动执行',
        status: 'added',
        beforeHash: null,
        afterHash: next.hash,
        diffLines: next.preview !== null ? simpleDiffLines(null, next.preview) : []
      });
    } else if (prev && !next) {
      changed.push({
        path: rel,
        rule: prev.rule,
        reason: DEFAULTS[prev.rule] || '可能被 Mac 本机程序自动执行',
        status: 'removed',
        beforeHash: prev.hash,
        afterHash: null,
        diffLines: []
      });
    } else if (prev && next && prev.hash !== next.hash) {
      changed.push({
        path: rel,
        rule: next.rule,
        reason: DEFAULTS[next.rule] || '可能被 Mac 本机程序自动执行',
        status: 'modified',
        beforeHash: prev.hash,
        afterHash: next.hash,
        diffLines: (prev.preview !== null || next.preview !== null) ? simpleDiffLines(prev.preview, next.preview) : []
      });
    }
  }
  const gitDiff = before?.git && after?.git && !before.git.error && !after.git.error
    ? gitGuard.diff(before.git, after.git)
    : { changed: false, added: [], modified: [] };
  const gitChanges = [
    ...gitDiff.added.map(f => ({ kind: f.kind, key: f.key, status: 'added', detail: f.detail })),
    ...gitDiff.modified.map(f => ({ kind: f.kind, key: f.key, status: 'modified', detail: f.detail }))
  ];
  return {
    changed: changed.length > 0 || gitChanges.length > 0,
    files: changed,
    gitChanges,
    checkedAt: new Date().toISOString()
  };
}

function saveReport(envName, projectDir, diffResult) {
  cfg.name(envName);
  const record = {
    schema: 1,
    environment: envName,
    project: path.resolve(projectDir),
    checkedAt: diffResult.checkedAt || new Date().toISOString(),
    changed: Boolean(diffResult.changed),
    files: (diffResult.files || []).slice(0, 64),
    gitChanges: (diffResult.gitChanges || []).slice(0, 64)
  };
  io.mkdir(path.dirname(reportFile(envName)));
  io.write(reportFile(envName), record);
  return record;
}

function readReport(envName) {
  const file = reportFile(envName);
  if (!fs.existsSync(file)) return null;
  io.safe(file);
  const st = fs.lstatSync(file);
  if (!st.isFile() || (require('./platform/posix.cjs').mode(st) & 0o077) || st.size > 512 * 1024) {
    throw Error('本机自动执行文件变更记录权限或格式异常');
  }
  const r = cfg.readJSON(file);
  if (r.schema !== 1 || r.environment !== envName) return null;
  return r;
}

function formatWarning(report) {
  if (!report || !report.changed) return '';
  const lines = [
    '⚠️  警告：隔离容器修改了会在 Mac 上自动运行的文件，请先核对差异再在 Mac 上打开编辑器或运行 git：'
  ];
  for (const item of report.files || []) {
    const tag = item.status === 'added' ? '新增' : item.status === 'removed' ? '删除' : '修改';
    lines.push(`  - [${tag}] ${item.path}（${item.reason}）`);
  }
  for (const g of report.gitChanges || []) {
    const tag = g.status === 'added' ? '新增' : '修改';
    lines.push(`  - [${tag}] Git ${g.key}（${g.detail}）`);
  }
  lines.push(`查看完整差异：cac strict host-exec-report --env ${report.environment}`);
  return lines.join('\n') + '\n';
}

module.exports = {
  DEFAULTS,
  VCS_ROOT_NAMES,
  isUnsafeProjectRoot,
  gitOverlayMounts,
  worktreeGitBinds,
  checkHostWriteProtected,
  existingOverlayMounts,
  projectOverlayMounts,
  readPolicy,
  setPolicy,
  snapshot,
  diff,
  saveReport,
  readReport,
  formatWarning,
  policyFile,
  reportFile
};
