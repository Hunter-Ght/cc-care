'use strict';
// Lightweight .git config & hook poisoning auditor (read-only by default;
// never invokes git or executes repo-controlled hooks). Inspired by cm-gitguard.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const cfg = require('./config.cjs');
const io = require('./local-data-fs.cjs');

const MAX_CONFIG_BYTES = 512 * 1024;
const MAX_HOOK_ENTRIES = 128;
const MAX_HOOK_BYTES = 2 * 1024 * 1024;
// Keys whose value Git runs as a command (or that pull in other configuration).
// Section names and keys are case-insensitive; subsections keep their own name.
const DANGEROUS_EXACT = new Set([
  'core.fsmonitor',
  'core.sshcommand',
  'core.gitproxy',
  'core.hookspath',
  'core.pager',
  'core.editor',
  'core.askpass',
  'core.alternaterefscommand',
  'credential.helper',
  'diff.external',
  'sequence.editor',
  'gpg.program',
  'uploadpack.packobjectshook',
  'receive.procreceiverefs'
]);

function isDangerousKey(section, subsection, key, value) {
  const full = `${section}.${key}`.toLowerCase();
  if (DANGEROUS_EXACT.has(full)) return true;
  if (section === 'credential' && key === 'helper') return true;
  if (section === 'filter' && ['clean', 'smudge', 'process'].includes(key)) return true;
  if (section === 'diff' && subsection && ['textconv', 'command'].includes(key)) return true;
  if (section === 'merge' && subsection && key === 'driver') return true;
  if (section === 'gpg' && subsection && key === 'program') return true;
  if (section === 'remote' && subsection && ['uploadpack', 'receivepack'].includes(key)) return true;
  if (section === 'pager') return true;
  if (section === 'alias' && /^\s*["']?!/.test(value)) return true;
  if (section === 'include' || section === 'includeif') return true;
  return false;
}

function resolveGitDir(projectDir) {
  if (!projectDir || !path.isAbsolute(projectDir) || /[\0\r\n]/.test(projectDir)) {
    throw Error('请选择有效的项目绝对路径');
  }
  const root = path.resolve(projectDir);
  const dotGit = path.join(root, '.git');
  if (!fs.existsSync(dotGit)) return null;
  const st = fs.lstatSync(dotGit);
  if (st.isSymbolicLink()) return { suspicious: true, reason: '.git 是符号链接，可能指向仓库外目录', gitDir: dotGit };
  if (st.isDirectory()) return withCommonDir({ suspicious: false, gitDir: dotGit });
  if (st.isFile() && st.size <= 4096) {
    const line = fs.readFileSync(dotGit, 'utf8').trim();
    const match = /^gitdir:\s*(.+)$/.exec(line);
    if (!match) return { suspicious: true, reason: '.git 指针文件格式异常', gitDir: dotGit };
    const resolved = path.resolve(root, match[1].trim());
    if (!fs.existsSync(resolved) || fs.lstatSync(resolved).isSymbolicLink() || !fs.lstatSync(resolved).isDirectory()) {
      return { suspicious: true, reason: '.git 指向的目录不存在或为符号链接', gitDir: resolved };
    }
    return withCommonDir({ suspicious: false, gitDir: resolved });
  }
  return { suspicious: true, reason: '.git 文件类型异常', gitDir: dotGit };
}

// A linked worktree's git directory holds only its own state: hooks and the
// shared config live in the directory named by its commondir file.
function withCommonDir(result) {
  const pointer = path.join(result.gitDir, 'commondir');
  if (!fs.existsSync(pointer)) return result;
  const st = fs.lstatSync(pointer);
  if (st.isSymbolicLink() || !st.isFile() || st.size > 4096) return { suspicious: true, reason: 'commondir 文件异常', gitDir: result.gitDir };
  const common = path.resolve(result.gitDir, fs.readFileSync(pointer, 'utf8').trim());
  if (!fs.existsSync(common) || fs.lstatSync(common).isSymbolicLink() || !fs.lstatSync(common).isDirectory()) {
    return { suspicious: true, reason: '共享 Git 目录不存在或为符号链接', gitDir: result.gitDir };
  }
  return { ...result, commonDir: common };
}

function parseConfig(text) {
  const findings = [];
  let section = '';
  let subsection = '';
  const lines = String(text || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    let raw = lines[i].trim();
    if (!raw || raw.startsWith('#') || raw.startsWith(';')) continue;
    if (raw.startsWith('[')) {
      // [section], [section "sub"] or the older [section.sub]; Git also allows a
      // key/value on the same line after the header.
      const secMatch = /^\[([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\]\s*(.*)$/.exec(raw);
      if (!secMatch) {
        section = '';
        subsection = '';
        findings.push({ id: `config:unparsed:${i + 1}`, kind: 'config', key: `第 ${i + 1} 行`, line: i + 1, hash: cfg.hash(`unparsed:${raw}`), detail: `无法解析的 Git 配置段（第 ${i + 1} 行），请手动检查` });
        continue;
      }
      const name = secMatch[1].toLowerCase();
      const dot = name.indexOf('.');
      section = dot === -1 ? name : name.slice(0, dot);
      subsection = secMatch[2] !== undefined ? secMatch[2] : dot === -1 ? '' : secMatch[1].slice(dot + 1);
      raw = secMatch[3].trim();
      if (!raw || raw.startsWith('#') || raw.startsWith(';')) continue;
    }
    const kv = /^([A-Za-z0-9-]+)\s*=\s*(.*)$/.exec(raw);
    if (!kv || !section) continue;
    const key = kv[1].toLowerCase();
    const value = kv[2].trim();
    if (!isDangerousKey(section, subsection, key, value)) continue;
    const displayKey = subsection ? `${section}.${subsection}.${key}` : `${section}.${key}`;
    findings.push({
      id: `config:${displayKey}:${i + 1}`,
      kind: 'config',
      key: displayKey,
      line: i + 1,
      hash: cfg.hash(`${displayKey}=${value}`),
      detail: `发现可在宿主机触发执行的 Git 配置键：${displayKey}`
    });
  }
  return findings;
}

function scanHooks(gitDir) {
  const hooksDir = path.join(gitDir, 'hooks');
  if (!fs.existsSync(hooksDir)) return [];
  const dirStat = fs.lstatSync(hooksDir);
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    return [{
      id: 'hook-dir:symlink',
      kind: 'hook',
      key: '.git/hooks',
      hash: cfg.hash('hooks-dir-symlink'),
      detail: '.git/hooks 不是普通目录（可能被替换为符号链接）'
    }];
  }
  const names = fs.readdirSync(hooksDir).sort();
  if (names.length > MAX_HOOK_ENTRIES) {
    return [{
      id: 'hook-dir:overflow',
      kind: 'hook',
      key: '.git/hooks',
      hash: cfg.hash(`overflow:${names.length}`),
      detail: `.git/hooks 包含过多文件（${names.length} 个），请手动核查`
    }];
  }
  const findings = [];
  for (const name of names) {
    if (name.endsWith('.sample')) continue;
    const full = path.join(hooksDir, name);
    const st = fs.lstatSync(full);
    if (st.isSymbolicLink()) {
      findings.push({
        id: `hook:${name}`,
        kind: 'hook',
        key: name,
        symlink: true,
        hash: cfg.hash(`symlink:${name}:${fs.readlinkSync(full)}`),
        detail: `发现符号链接形式的 Git Hook：${name}`
      });
      continue;
    }
    if (!st.isFile()) continue;
    if ((require('./platform/posix.cjs').mode(st) & 0o111) === 0) continue;
    const digest = st.size <= MAX_HOOK_BYTES
      ? crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex')
      : cfg.hash(`large:${name}:${st.size}:${st.mtimeMs}`);
    findings.push({
      id: `hook:${name}`,
      kind: 'hook',
      key: name,
      size: st.size,
      hash: digest,
      detail: `发现可执行 Git Hook 脚本：${name}`
    });
  }
  return findings;
}

function inspect(projectDir) {
  const resolved = resolveGitDir(projectDir);
  const checkedAt = new Date().toISOString();
  if (!resolved) {
    return { isGitRepo: false, gitDir: null, safe: true, findings: [], snapshotHash: cfg.hash('no-git'), checkedAt };
  }
  if (resolved.suspicious) {
    const findings = [{ id: 'git:structure', kind: 'structure', key: '.git', hash: cfg.hash(resolved.reason), detail: resolved.reason }];
    return { isGitRepo: true, gitDir: resolved.gitDir, safe: false, findings, snapshotHash: cfg.hash(JSON.stringify(findings)), checkedAt };
  }
  const findings = [];
  const shared = resolved.commonDir || resolved.gitDir;
  const configs = [[path.join(shared, 'config'), '.git/config']];
  if (resolved.commonDir) configs.push([path.join(resolved.gitDir, 'config.worktree'), 'config.worktree']);
  else configs.push([path.join(shared, 'config.worktree'), 'config.worktree']);
  for (const [configFile, label] of configs) {
    if (!fs.existsSync(configFile)) continue;
    const st = fs.lstatSync(configFile);
    if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_CONFIG_BYTES) {
      findings.push({ id: `config:unsafe:${label}`, kind: 'config', key: label, hash: cfg.hash('unsafe-config:' + label), detail: `${label} 为符号链接或体积异常` });
    } else {
      findings.push(...parseConfig(fs.readFileSync(configFile, 'utf8')).map(f => label === '.git/config' ? f : { ...f, id: `${label}:${f.id}`, key: `${label}: ${f.key}` }));
    }
  }
  findings.push(...scanHooks(shared));
  return {
    isGitRepo: true,
    gitDir: resolved.gitDir,
    ...(resolved.commonDir ? { commonDir: resolved.commonDir } : {}),
    // Only the known execution entries are checked; "safe" means none of those were found.
    scope: 'known-execution-entries',
    safe: findings.length === 0,
    findings,
    snapshotHash: cfg.hash(JSON.stringify(findings.map(f => ({ kind: f.kind, key: f.key, hash: f.hash })))),
    checkedAt
  };
}

function diff(before, after) {
  const prev = new Map((before?.findings || []).map(f => [`${f.kind}:${f.key}`, f.hash]));
  const added = [];
  const modified = [];
  for (const item of after?.findings || []) {
    const k = `${item.kind}:${item.key}`;
    if (!prev.has(k)) added.push(item);
    else if (prev.get(k) !== item.hash) modified.push(item);
  }
  return {
    changed: added.length > 0 || modified.length > 0,
    added,
    modified
  };
}

function quarantineHook(projectDir, hookName, envName) {
  cfg.name(envName);
  if (typeof hookName !== 'string' || !/^[A-Za-z0-9._-]+$/.test(hookName) || hookName === '.' || hookName === '..' || hookName.endsWith('.sample')) {
    throw Error('无效的 Hook 文件名');
  }
  const resolved = resolveGitDir(projectDir);
  if (!resolved || resolved.suspicious) throw Error('当前项目不是安全的 Git 仓库');
  const hooksDir = path.join(resolved.commonDir || resolved.gitDir, 'hooks');
  if (!fs.existsSync(hooksDir) || fs.lstatSync(hooksDir).isSymbolicLink()) throw Error('.git/hooks 目录异常，拒绝移动');
  const source = path.join(hooksDir, hookName);
  if (!fs.existsSync(source)) throw Error('找不到指定的 Hook 文件');
  const st = fs.lstatSync(source);
  if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_HOOK_BYTES) throw Error('仅支持隔离常规大小的普通 Hook 文件');
  const bytes = fs.readFileSync(source);
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const qDir = path.join(cfg.envDir(envName), 'git-quarantine');
  io.mkdir(qDir);
  const stamp = Date.now() + '-' + crypto.randomBytes(4).toString('hex');
  const dest = path.join(qDir, `${stamp}-${hookName}`);
  fs.writeFileSync(dest, bytes, { mode: 0o600, flag: 'wx' });
  fs.unlinkSync(source);
  const receipt = { schema: 1, environment: envName, project: path.resolve(projectDir), hook: hookName, sha256, quarantinedAt: new Date().toISOString(), storedFile: dest };
  io.write(dest + '.json', receipt);
  return { quarantined: true, hook: hookName, sha256, storedFile: dest };
}

module.exports = { inspect, diff, quarantineHook, parseConfig, resolveGitDir };
