'use strict';
// Orca integration:
// 1. Read-only pre-flight audit of Orca's local profile-state.db (never touches
//    secrets/tokens/cookies; degrades gracefully if Orca's schema ever changes).
// 2. Fail-closed active-environment launcher (~/.cac/bin/claude-active ->
//    `cac run-active`) that follows the single running Guard and refuses to
//    launch when 0 or >1 Claude Guards are active (never falls back to system claude).
// 3. Safe offline one-click apply (ONLY when Orca & orcad are stopped): backs up
//    profile-state.db, verifies sha256 content_hash and revision CAS fence,
//    disables host-side `/api/oauth/usage` polling (`claudeOAuthUsageEnabled: false`),
//    binds `agentCmdOverrides.claude`, keeps Claude permission mode off full-access,
//    and clears any leaking `agentDefaultEnv.claude.CLAUDE_CONFIG_DIR`.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const cfg = require('./config.cjs');
const io = require('./local-data-fs.cjs');
const release = require('./release.cjs');

const MAX_INDEX_BYTES = 1024 * 1024;
const MAX_SETTINGS_BYTES = 4 * 1024 * 1024;
const PROFILE_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const SQLITE_BIN_DEFAULT = '/usr/bin/sqlite3';
const quoteSh = v => `'${String(v).replaceAll("'", "'\\''")}'`;

function isObj(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function shellQuoteCommand(filePath) {
  const s = String(filePath || '');
  if (!s) return '';
  if (!/[\s"'\\]/.test(s)) return s;
  return '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

function unquoteCommandToken(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s[0] === '"') {
    let out = '';
    for (let i = 1; i < s.length; i++) {
      if (s[i] === '\\' && i + 1 < s.length) { out += s[++i]; continue; }
      if (s[i] === '"') return out;
      out += s[i];
    }
    return out;
  }
  if (s[0] === "'") {
    const end = s.indexOf("'", 1);
    return end >= 0 ? s.slice(1, end) : s.slice(1);
  }
  const ws = s.search(/\s/);
  return ws >= 0 ? s.slice(0, ws) : s;
}

function orcaDataDir(deps = {}) {
  if (deps.dataDir) return path.resolve(deps.dataDir);
  return path.join(deps.home || os.homedir(), 'Library', 'Application Support', 'Orca');
}

function orcaAppInstalled(deps = {}) {
  if (typeof deps.appInstalled === 'boolean') return deps.appInstalled;
  const home = deps.home || os.homedir();
  const candidates = ['/Applications/Orca.app', path.join(home, 'Applications', 'Orca.app')];
  for (const p of candidates) {
    try { if (fs.statSync(p).isDirectory()) return true; } catch {}
  }
  return false;
}

function pinnedLauncherPath(envName) {
  cfg.name(envName);
  return path.join(cfg.envDir(envName), 'bin', process.platform === 'win32' ? 'claude.cmd' : 'claude');
}

function activeLauncherPath() {
  return path.join(cfg.home(), 'bin', process.platform === 'win32' ? 'claude-active.cmd' : 'claude-active');
}

function isExecutableRegularFile(filePath) {
  try {
    const st = fs.lstatSync(filePath);
    if (!st.isFile() || st.isSymbolicLink()) return false;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function activeLauncherContent(entry, nodeBin) {
  return process.platform === 'win32'
    ? `@echo off\r\nsetlocal\r\nset "CAC_HOME=${cfg.home()}"\r\n"${nodeBin}" "${entry}" run-active -- %*\r\n`
    : `#!/bin/sh\nexport CAC_HOME=${quoteSh(cfg.home())}\nexec ${quoteSh(nodeBin)} ${quoteSh(entry)} run-active -- "$@"\n`;
}

function activeLauncherReady(launcher) {
  if (!isExecutableRegularFile(launcher)) return false;
  try {
    io.safe(launcher);
    if (fs.lstatSync(launcher).size > 65536) return false;
    const script = fs.readFileSync(launcher, 'utf8');
    const command = process.platform === 'win32'
      ? /^"([^"\r\n]+)" "([^"\r\n]+)" run-active -- %\*\r?$/m
      : /^exec '((?:[^'\n]|'\\'')+)' '((?:[^'\n]|'\\'')+)' run-active -- "\$@"$/m;
    const match = command.exec(script);
    if (!match) return false;
    const [nodeBin, entry] = match.slice(1).map(value => value.replaceAll("'\\''", "'"));
    if (script !== activeLauncherContent(entry, nodeBin) || !isExecutableRegularFile(nodeBin)) return false;
    if (!path.isAbsolute(entry) || !entry.endsWith(path.sep + path.join('bin', 'cac.cjs'))) return false;
    return fs.lstatSync(entry).isFile();
  } catch {
    return false;
  }
}

function ensureActiveLauncher(deps = {}) {
  const launcher = activeLauncherPath();
  io.safe(launcher);
  // Keep the snapshot protected until the launcher that references it is published.
  const releaseStorage = require('./storage.cjs').acquire();
  try {
    const entry = deps.entry || path.join(release.materialize(), 'bin', 'cac.cjs');
    const content = activeLauncherContent(entry, deps.nodeBin || process.execPath);
    io.mkdir(path.dirname(launcher));
    const before = fs.existsSync(launcher) ? fs.readFileSync(launcher, 'utf8') : null;
    if (before !== content) cfg.atomic(launcher, content, 0o700);
    else fs.chmodSync(launcher, 0o700);
    return {
      launcher,
      command: shellQuoteCommand(launcher),
      updated: before !== content
    };
  } finally {
    releaseStorage();
  }
}

function pidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function detectOrcaRunning(dataDir, deps = {}) {
  if (typeof deps.isRunning === 'function') {
    const r = deps.isRunning(dataDir);
    if (typeof r === 'boolean') return { running: r, pids: r ? [1] : [] };
    return { running: Boolean(r?.running), pids: Array.isArray(r?.pids) ? r.pids : [] };
  }
  const alive = deps.pidAlive || pidAlive;
  const pids = new Set();
  // 1. Electron SingletonLock symlink -> "<hostname>-<pid>"
  try {
    const target = fs.readlinkSync(path.join(dataDir, 'SingletonLock'));
    const m = /-(\d+)$/.exec(target);
    if (m) {
      const pid = Number(m[1]);
      if (alive(pid)) pids.add(pid);
    }
  } catch {}
  // 2. orcad.lock (JSON or plain PID)
  try {
    const lockFile = path.join(dataDir, 'orcad.lock');
    const st = fs.lstatSync(lockFile);
    if (st.isFile() && !st.isSymbolicLink() && st.size <= 16384) {
      const text = fs.readFileSync(lockFile, 'utf8').trim();
      let pid = null;
      if (/^\d+$/.test(text)) pid = Number(text);
      else {
        try { const parsed = JSON.parse(text); if (Number.isSafeInteger(parsed?.pid)) pid = parsed.pid; } catch {}
      }
      if (pid && alive(pid)) pids.add(pid);
    }
  } catch {}
  // 3. Live daemon sockets o-<pid>-*.sock
  try {
    for (const name of fs.readdirSync(dataDir)) {
      const m = /^o-(\d+)-[a-f0-9]+\.sock$/i.exec(name);
      if (m) {
        const pid = Number(m[1]);
        if (alive(pid)) pids.add(pid);
      }
    }
  } catch {}
  return { running: pids.size > 0, pids: [...pids].sort((a, b) => a - b) };
}

function resolveActiveProfileDb(dataDir) {
  if (!fs.existsSync(dataDir)) {
    return { exists: false, profileId: null, dbPath: null, reason: '未检测到 Orca 本地资料目录，请先至少打开一次 Orca。' };
  }
  let profileId = null;
  const indexFile = path.join(dataDir, 'orca-profile-index.json');
  if (fs.existsSync(indexFile)) {
    const st = fs.lstatSync(indexFile);
    if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_INDEX_BYTES) {
      return { exists: false, profileId: null, dbPath: null, reason: 'Orca 资料索引文件格式异常，已停止自动读取。' };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
      if (typeof parsed?.activeProfileId === 'string' && PROFILE_ID_RE.test(parsed.activeProfileId)) {
        profileId = parsed.activeProfileId;
      }
    } catch {
      return { exists: false, profileId: null, dbPath: null, reason: 'Orca 资料索引无法解析。' };
    }
  }
  if (!profileId) profileId = 'local-default';
  const profilesDir = path.join(dataDir, 'profiles');
  const dbPath = path.join(profilesDir, profileId, 'profile-state.db');
  const rel = path.relative(profilesDir, dbPath);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return { exists: false, profileId: null, dbPath: null, reason: 'Orca 资料路径越界，已停止读取。' };
  }
  if (!fs.existsSync(dbPath)) {
    return { exists: false, profileId, dbPath, reason: '未找到 Orca 配置文件（profile-state.db），请先打开一次 Orca。' };
  }
  const dbStat = fs.lstatSync(dbPath);
  if (!dbStat.isFile() || dbStat.isSymbolicLink()) {
    return { exists: false, profileId, dbPath, reason: 'Orca 配置文件不是普通文件，已拒绝访问。' };
  }
  return { exists: true, profileId, dbPath, reason: '' };
}

function sqliteUri(dbPath, mode) {
  const encoded = path.resolve(dbPath)
    .replace(/%/g, '%25')
    .replace(/\?/g, '%3F')
    .replace(/#/g, '%23');
  return `file:${encoded}?mode=${mode}`;
}

function runSqlite(dbTarget, sql, deps = {}) {
  const bin = deps.sqlite3 || SQLITE_BIN_DEFAULT;
  return (deps.execFileSync || cp.execFileSync)(bin, ['-noheader', '-batch', dbTarget], {
    input: sql,
    encoding: 'utf8',
    timeout: 10000,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe']
  });
}

function readSettingsFromDb(dbPath, deps = {}) {
  const uri = sqliteUri(dbPath, 'ro');
  let raw;
  try {
    raw = runSqlite(uri, [
      '.separator "\t"',
      "SELECT 'META', key, value FROM profile_state_meta WHERE key IN ('profile_id','revision');",
      "SELECT 'SPLIT', COUNT(*) FROM profile_state_document_parts_meta WHERE domain = 'settings';",
      "SELECT 'ROW', domain_version, revision, content_hash, length(payload), hex(payload) FROM profile_state_documents WHERE domain = 'settings';"
    ].join('\n') + '\n', deps);
  } catch (e) {
    return { ok: false, schemaSupported: false, reason: '无法以只读方式读取 Orca 配置库（可能是新版本格式变化）：' + String(e?.stderr || e?.message || e).split('\n')[0] };
  }

  let profileId = null;
  let metaRevision = null;
  let splitCount = 0;
  let row = null;
  for (const line of String(raw || '').split(/\r?\n/)) {
    if (!line) continue;
    const cols = line.split('\t');
    if (cols[0] === 'META') {
      if (cols[1] === 'profile_id') profileId = cols[2];
      else if (cols[1] === 'revision') metaRevision = Number(cols[2]);
    } else if (cols[0] === 'SPLIT') {
      splitCount = Number(cols[1] || 0);
    } else if (cols[0] === 'ROW') {
      row = {
        domainVersion: Number(cols[1]),
        revision: Number(cols[2]),
        contentHash: String(cols[3] || '').trim(),
        payloadLength: Number(cols[4] || 0),
        payloadHex: String(cols[5] || '').trim()
      };
    }
  }

  if (!row || !Number.isSafeInteger(metaRevision) || metaRevision < 0) {
    return { ok: false, schemaSupported: false, reason: 'Orca 配置库缺少 settings 记录或版本元数据，不支持自动写入。' };
  }
  if (splitCount > 0) {
    return { ok: false, schemaSupported: false, reason: 'Orca 的 settings 域采用分片存储，暂不支持自动写入，请使用手动步骤。' };
  }
  if (!SHA256_HEX_RE.test(row.contentHash)) {
    return { ok: false, schemaSupported: false, reason: 'Orca 配置库校验摘要格式不匹配，不支持自动写入。' };
  }
  if (row.payloadLength > MAX_SETTINGS_BYTES || row.payloadHex.length > MAX_SETTINGS_BYTES * 2) {
    return { ok: false, schemaSupported: false, reason: 'Orca settings 内容超过安全大小上限，已停止读取。' };
  }
  const payload = Buffer.from(row.payloadHex, 'hex').toString('utf8');
  const computedHash = crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
  const hashValid = computedHash === row.contentHash;
  let settings;
  try {
    settings = JSON.parse(payload);
  } catch {
    return { ok: false, schemaSupported: false, reason: 'Orca settings JSON 无法解析，不会改动它。' };
  }
  if (!isObj(settings)) {
    return { ok: false, schemaSupported: false, reason: 'Orca settings 顶层结构无法识别，不会改动它。' };
  }
  return {
    ok: true,
    schemaSupported: hashValid,
    hashValid,
    profileId,
    metaRevision,
    rowRevision: row.revision,
    domainVersion: row.domainVersion,
    contentHash: row.contentHash,
    payload,
    settings,
    reason: hashValid ? '' : 'Orca settings 内容校验哈希不一致，为防止损坏不会自动写入。'
  };
}

function stripSkipPermissionsArg(rawArgs) {
  const raw = String(rawArgs || '');
  const word = /\s*((?:[^\\'"\s]|\\[\s\S]|'[^']*'|"(?:[^"\\]|\\[\s\S])*")+)(?=\s|$)/gy;
  let kept = '', cursor = 0;
  for (const match of raw.matchAll(word)) {
    const token = match[1].replace(/'([^']*)'|"((?:[^"\\]|\\[\s\S])*)"|\\([\s\S])/g,
      (_, single, double, escaped) => single ?? double?.replace(/\\(["\\$`])/g, '$1') ?? escaped);
    if (token === '--') break;
    if (!/^--(?:allow-)?dangerously-skip-permissions$/.test(token)) continue;
    // Keep the original spelling and spacing of every unrelated argument.
    kept += raw.slice(cursor, match.index);
    cursor = match.index + match[0].length;
  }
  return cursor === 0 ? raw : (kept + raw.slice(cursor)).trim();
}

function isInsideCacHomePath(p) {
  if (!p || typeof p !== 'string' || !path.isAbsolute(p)) return false;
  const cac = path.resolve(cfg.home());
  let realCac = cac;
  try { realCac = fs.realpathSync(cac); } catch {}
  const resolved = path.resolve(p);
  let realTarget = resolved;
  try { realTarget = fs.realpathSync(resolved); } catch {}
  const within = (root, target) => target === root || target.startsWith(root + path.sep);
  return within(cac, resolved) || within(realCac, resolved) || within(cac, realTarget) || within(realCac, realTarget);
}

function classifyClaudeCommand(rawCommand, envName) {
  const trimmed = String(rawCommand || '').trim();
  if (!trimmed) return { binding: 'empty', boundEnvironment: null, executable: '' };
  const token = unquoteCommandToken(trimmed);
  if (!token) return { binding: 'empty', boundEnvironment: null, executable: '' };
  const resolved = path.resolve(token);
  const activePath = path.resolve(activeLauncherPath());
  if (resolved === activePath) {
    return { binding: 'active-follow', boundEnvironment: null, executable: resolved };
  }
  if (envName) {
    const pinned = path.resolve(pinnedLauncherPath(envName));
    if (resolved === pinned) {
      return { binding: 'pinned-current', boundEnvironment: envName, executable: resolved };
    }
  }
  const envsPrefix = path.join(path.resolve(cfg.home()), 'envs') + path.sep;
  if (resolved.startsWith(envsPrefix)) {
    const rest = resolved.slice(envsPrefix.length).split(path.sep);
    if (rest.length === 3 && rest[1] === 'bin' && (rest[2] === 'claude' || rest[2] === 'claude.cmd')) {
      return { binding: 'pinned-other', boundEnvironment: rest[0], executable: resolved };
    }
  }
  return { binding: 'custom', boundEnvironment: null, executable: resolved };
}

function inspectSafeSettings(settings, envName) {
  const claudeOAuthUsageEnabled = settings.claudeOAuthUsageEnabled !== false;
  const claudeCommand = isObj(settings.agentCmdOverrides) && typeof settings.agentCmdOverrides.claude === 'string'
    ? settings.agentCmdOverrides.claude
    : '';
  const claudeDefaultArgs = isObj(settings.agentDefaultArgs) && typeof settings.agentDefaultArgs.claude === 'string'
    ? settings.agentDefaultArgs.claude
    : '';
  const claudePermissionOverride = isObj(settings.agentPermissionOverrides) && typeof settings.agentPermissionOverrides.claude === 'string'
    ? settings.agentPermissionOverrides.claude
    : '';
  const agentPermissionDefault = typeof settings.agentPermissionDefault === 'string' ? settings.agentPermissionDefault : '';
  const nativeChatPermissionMode = typeof settings.nativeChatPermissionMode === 'string' ? settings.nativeChatPermissionMode : '';
  const effectiveClaudePermission = claudePermissionOverride || agentPermissionDefault || nativeChatPermissionMode || 'ask';
  const hasSkipPermissionsArg = stripSkipPermissionsArg(claudeDefaultArgs) !== claudeDefaultArgs;
  const claudeConfigDirOverride = isObj(settings.agentDefaultEnv) && isObj(settings.agentDefaultEnv.claude) && typeof settings.agentDefaultEnv.claude.CLAUDE_CONFIG_DIR === 'string'
    ? settings.agentDefaultEnv.claude.CLAUDE_CONFIG_DIR.trim()
    : '';
  const configDirPointsIntoCac = isInsideCacHomePath(claudeConfigDirOverride);
  const nativeChatInlineVisuals = settings.nativeChatInlineVisuals !== false;
  const claudeManagedAccountCount = Array.isArray(settings.claudeManagedAccounts) ? settings.claudeManagedAccounts.length : 0;
  const classified = classifyClaudeCommand(claudeCommand, envName);

  const usagePollingDisabled = !claudeOAuthUsageEnabled;
  const permissionsSafe = effectiveClaudePermission !== 'full-access' && !hasSkipPermissionsArg;
  const configDirClean = !configDirPointsIntoCac;
  const commandBound = classified.binding === 'pinned-current' || classified.binding === 'active-follow';

  const issues = [];
  if (!usagePollingDisabled) {
    issues.push({
      code: 'usage-polling-enabled',
      severity: 'blocker',
      title: 'Orca 仍在从 Mac 本机轮询 Claude 用量',
      detail: 'claudeOAuthUsageEnabled 当前为开启，会绕过 Guard 固定出口并增加 429 / 掉登录风险；接入时必须关闭。'
    });
  }
  if (!commandBound) {
    issues.push({
      code: classified.binding === 'pinned-other' ? 'bound-other-env' : 'command-not-bound',
      severity: 'blocker',
      title: classified.binding === 'pinned-other'
        ? `Orca 当前绑定的是其他环境（${classified.boundEnvironment}）`
        : classified.binding === 'custom'
          ? 'Orca 当前指向其他自定义 Claude 命令'
          : 'Orca 尚未绑定 CC Care 专用启动器',
      detail: '需将 Orca 的 Claude Command 指向当前环境固定启动器或「跟随当前活跃环境」启动器。'
    });
  }
  if (!permissionsSafe) {
    issues.push({
      code: 'full-access-enabled',
      severity: 'warn',
      title: 'Orca 的 Claude 权限处于全自动免确认（Full access）',
      detail: '当前会自动传入 --dangerously-skip-permissions，建议改为 Ask / Accept edits / Auto。'
    });
  }
  if (!configDirClean) {
    issues.push({
      code: 'config-dir-leaked',
      severity: 'blocker',
      title: 'Orca 的 Claude 环境变量指向了 CC Care 内部目录',
      detail: '不应把 CC Care 的 .claude 凭据目录交给 Orca 管理，否则 Orca 的本机 hooks 和账号扫描会直接修改或读取它。'
    });
  }

  return {
    binding: classified.binding,
    boundEnvironment: classified.boundEnvironment,
    claudeCommand,
    usagePollingDisabled,
    permissionsSafe,
    effectiveClaudePermission,
    hasSkipPermissionsArg,
    configDirClean,
    nativeChatInlineVisuals,
    claudeManagedAccountCount,
    ready: commandBound && usagePollingDisabled && permissionsSafe && configDirClean,
    issues
  };
}

function status(envName = null, deps = {}) {
  const env = envName ? cfg.name(envName) : null;
  const dataDir = orcaDataDir(deps);
  const installed = orcaAppInstalled(deps);
  const proc = detectOrcaRunning(dataDir, deps);
  const pinnedPath = env ? pinnedLauncherPath(env) : null;
  const pinnedReady = pinnedPath ? isExecutableRegularFile(pinnedPath) : false;
  const activePath = activeLauncherPath();
  const activeReady = activeLauncherReady(activePath);
  const base = {
    environment: env,
    installed,
    dataDir,
    running: proc.running,
    runningPids: proc.pids,
    pinnedLauncher: pinnedPath,
    pinnedCommand: pinnedPath ? shellQuoteCommand(pinnedPath) : '',
    pinnedLauncherReady: pinnedReady,
    activeLauncher: activePath,
    activeCommand: shellQuoteCommand(activePath),
    activeLauncherReady: activeReady
  };

  const resolved = resolveActiveProfileDb(dataDir);
  if (!resolved.exists) {
    return {
      ...base,
      profileId: resolved.profileId,
      dbPath: resolved.dbPath,
      schemaSupported: false,
      hashValid: false,
      canAutoApply: false,
      reason: resolved.reason,
      binding: 'unknown',
      boundEnvironment: null,
      claudeCommand: '',
      usagePollingDisabled: false,
      permissionsSafe: false,
      effectiveClaudePermission: 'unknown',
      hasSkipPermissionsArg: false,
      configDirClean: true,
      nativeChatInlineVisuals: true,
      claudeManagedAccountCount: 0,
      ready: false,
      issues: []
    };
  }

  const db = readSettingsFromDb(resolved.dbPath, deps);
  if (!db.ok) {
    return {
      ...base,
      profileId: resolved.profileId,
      dbPath: resolved.dbPath,
      schemaSupported: false,
      hashValid: false,
      canAutoApply: false,
      reason: db.reason,
      binding: 'unknown',
      boundEnvironment: null,
      claudeCommand: '',
      usagePollingDisabled: false,
      permissionsSafe: false,
      effectiveClaudePermission: 'unknown',
      hasSkipPermissionsArg: false,
      configDirClean: true,
      nativeChatInlineVisuals: true,
      claudeManagedAccountCount: 0,
      ready: false,
      issues: []
    };
  }

  const inspected = inspectSafeSettings(db.settings, env);
  const launcherMissing = (inspected.binding === 'active-follow' && !activeReady) ||
    (inspected.binding === 'pinned-current' && !pinnedReady);
  if (launcherMissing) inspected.issues.push({
    code: 'launcher-not-ready',
    severity: 'blocker',
    title: 'Orca 绑定的启动器需要重新准备',
    detail: '请重新一键接入，或先完成当前环境设置。'
  });
  return {
    ...base,
    profileId: db.profileId || resolved.profileId,
    dbPath: resolved.dbPath,
    schemaSupported: db.schemaSupported,
    hashValid: db.hashValid,
    canAutoApply: db.schemaSupported && db.hashValid,
    reason: db.reason,
    ...inspected,
    ready: db.hashValid && inspected.ready && !launcherMissing
  };
}

function apply(envName = null, opts = {}, deps = {}) {
  const mode = opts.mode === 'active' ? 'active' : 'pinned';
  const safePermissions = opts.safePermissions !== false;
  const env = envName ? cfg.name(envName) : null;
  let targetCommand;
  if (mode === 'pinned') {
    if (!env) throw Error('固定绑定模式需要指定环境名称');
    const strict = require('./strict-container.cjs');
    if (strict.backend(env) !== 'container') throw Error('只有隔离容器环境支持一键接入 Orca');
    if (require('./tool-exits.cjs').is(env)) throw Error('工具专用出口不能接入 Orca 的 Claude');
    const launcher = pinnedLauncherPath(env);
    if (!isExecutableRegularFile(launcher)) throw Error('当前环境的专用启动器尚未生成，请先完成环境设置');
    targetCommand = shellQuoteCommand(launcher);
  }

  const dataDir = orcaDataDir(deps);
  const proc = detectOrcaRunning(dataDir, deps);
  if (proc.running) {
    throw Error(`Orca 正在运行（PID ${proc.pids.join(', ')}）。请先完全退出 Orca（Cmd+Q），再点一键写入配置，避免与运行中的数据库冲突。`);
  }

  const resolved = resolveActiveProfileDb(dataDir);
  if (!resolved.exists) throw Error(resolved.reason);

  const before = readSettingsFromDb(resolved.dbPath, deps);
  if (!before.ok || !before.schemaSupported || !before.hashValid) {
    throw Error(before.reason || 'Orca 配置库格式未通过核对，不会自动写入；请使用手动配置步骤。');
  }

  const activeLauncher = mode === 'active' ? ensureActiveLauncher(deps) : null;
  if (activeLauncher) targetCommand = activeLauncher.command;
  const next = JSON.parse(JSON.stringify(before.settings));
  const changes = [];

  if (next.claudeOAuthUsageEnabled !== false) {
    next.claudeOAuthUsageEnabled = false;
    changes.push('关闭 Orca 本机 Claude 用量轮询（claudeOAuthUsageEnabled = false）');
  }

  const overrides = isObj(next.agentCmdOverrides) ? { ...next.agentCmdOverrides } : {};
  if (overrides.claude !== targetCommand) {
    overrides.claude = targetCommand;
    next.agentCmdOverrides = overrides;
    changes.push(mode === 'active'
      ? '将 Orca 的 Claude 启动命令设为自动跟随当前活跃环境'
      : `将 Orca 的 Claude 启动命令绑定到环境 ${env}`);
  }

  if (safePermissions) {
    const permOverrides = isObj(next.agentPermissionOverrides) ? { ...next.agentPermissionOverrides } : {};
    const curPerm = typeof permOverrides.claude === 'string' && permOverrides.claude ? permOverrides.claude : '';
    const defaultPerm = typeof next.agentPermissionDefault === 'string' ? next.agentPermissionDefault : '';
    const chatPerm = typeof next.nativeChatPermissionMode === 'string' ? next.nativeChatPermissionMode : '';
    if (curPerm === 'full-access' || (!curPerm && (defaultPerm === 'full-access' || chatPerm === 'full-access'))) {
      permOverrides.claude = 'ask';
      next.agentPermissionOverrides = permOverrides;
      changes.push('将 Orca 的 Claude 权限覆盖设为 Ask（关闭自动 --dangerously-skip-permissions）');
    }
    if (isObj(next.agentDefaultArgs) && typeof next.agentDefaultArgs.claude === 'string') {
      const cleanedArgs = stripSkipPermissionsArg(next.agentDefaultArgs.claude);
      if (cleanedArgs !== next.agentDefaultArgs.claude) {
        next.agentDefaultArgs = { ...next.agentDefaultArgs, claude: cleanedArgs };
        changes.push('移除了 Orca 的 Claude 预填参数中的 --dangerously-skip-permissions');
      }
    }
  }

  if (isObj(next.agentDefaultEnv) && isObj(next.agentDefaultEnv.claude) && typeof next.agentDefaultEnv.claude.CLAUDE_CONFIG_DIR === 'string') {
    if (isInsideCacHomePath(next.agentDefaultEnv.claude.CLAUDE_CONFIG_DIR)) {
      const nextClaudeEnv = { ...next.agentDefaultEnv.claude };
      delete nextClaudeEnv.CLAUDE_CONFIG_DIR;
      next.agentDefaultEnv = { ...next.agentDefaultEnv, claude: nextClaudeEnv };
      changes.push('清除了指向 CC Care 内部目录的 CLAUDE_CONFIG_DIR 覆盖');
    }
  }

  if (!changes.length) {
    return {
      applied: activeLauncher?.updated === true,
      alreadyConfigured: !activeLauncher?.updated,
      mode,
      backupPath: null,
      changes: activeLauncher?.updated ? ['已重新准备跟随当前活跃环境的启动器'] : [],
      status: status(env, deps)
    };
  }

  // Backup profile-state.db (0600) before any write.
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = `${resolved.dbPath}.cc-care-backup-${stamp}`;
  fs.copyFileSync(resolved.dbPath, backupPath);
  fs.chmodSync(backupPath, 0o600);
  for (const suffix of ['-wal', '-shm']) {
    if (fs.existsSync(resolved.dbPath + suffix)) {
      try {
        fs.copyFileSync(resolved.dbPath + suffix, backupPath + suffix);
        fs.chmodSync(backupPath + suffix, 0o600);
      } catch {}
    }
  }

  const nextPayload = JSON.stringify(next);
  const nextHash = crypto.createHash('sha256').update(nextPayload, 'utf8').digest('hex');
  const nextHex = Buffer.from(nextPayload, 'utf8').toString('hex');
  const nextRevision = before.metaRevision + 1;
  const nowMs = Date.now();

  const sql = [
    'PRAGMA busy_timeout = 3000;',
    'BEGIN IMMEDIATE;',
    `UPDATE profile_state_documents`,
    `   SET payload = CAST(X'${nextHex}' AS TEXT),`,
    `       revision = ${nextRevision},`,
    `       updated_at = ${nowMs},`,
    `       content_hash = '${nextHash}'`,
    ` WHERE domain = 'settings' AND content_hash = '${before.contentHash}'`,
    `   AND EXISTS (SELECT 1 FROM profile_state_meta WHERE key = 'revision' AND value = '${before.metaRevision}');`,
    "SELECT 'DOC_CHANGES', changes();",
    `UPDATE profile_state_meta SET value = '${nextRevision}' WHERE key = 'revision' AND value = '${before.metaRevision}'`,
    `   AND EXISTS (SELECT 1 FROM profile_state_documents WHERE domain = 'settings' AND content_hash = '${nextHash}');`,
    "SELECT 'META_CHANGES', changes();",
    'COMMIT;',
    'PRAGMA wal_checkpoint(TRUNCATE);',
    'PRAGMA integrity_check;'
  ].join('\n') + '\n';

  let out;
  try {
    out = runSqlite(resolved.dbPath, sql, deps);
  } catch (e) {
    throw Error('写入 Orca 配置库失败（原始备份已保留在 ' + path.basename(backupPath) + '）：' + String(e?.stderr || e?.message || e).split('\n')[0]);
  }

  const docChanged = /DOC_CHANGES\|1\b/.test(out);
  const metaChanged = /META_CHANGES\|1\b/.test(out);
  const integrityOk = /\bok\b/i.test(out);
  if (!docChanged || !metaChanged || !integrityOk) {
    throw Error('Orca 配置库在写入期间发生了并发变更或校验未通过，未确认写入成功；原始备份已保留在 ' + path.basename(backupPath));
  }

  const after = status(env, deps);
  if (!after.hashValid) {
    throw Error('写入后校验未通过，请用备份恢复：' + backupPath);
  }
  return {
    applied: true,
    alreadyConfigured: false,
    mode,
    backupPath,
    changes,
    status: after
  };
}

// Fail-closed launcher target for `~/.cac/bin/claude-active` (`cac run-active -- [args...]`).
// Follows the single active Claude Guard environment and refuses when 0 or >1 are running.
async function runActive(args = [], deps = {}) {
  const activeEnv = deps.activeEnvironment || require('./active-environment.cjs');
  const toolExits = deps.toolExits || require('./tool-exits.cjs');
  const strict = deps.strict || require('./strict-container.cjs');
  const claudeCli = deps.claudeCli || require('./container-cli.cjs');
  const launch = deps.launch || require('./launch.cjs');

  const records = activeEnv.list(deps);
  if (records.some(r => r.state === 'invalid')) {
    throw Error('CC Care 活跃环境记录异常，已拒绝启动 Claude，请先在 CC Care 检查。');
  }
  const live = records.filter(r => r.state === 'active' && !toolExits.is(r.environment));

  // Fast, fail-closed version probe (zero network/credentials/container wake).
  if (args.length === 1 && (args[0] === '--version' || args[0] === '-v')) {
    let pin = null;
    const candidateEnvs = live.length === 1
      ? [live[0].environment]
      : (deps.profiles ? deps.profiles() : cfg.profiles()).map(p => p.name).filter(n => !toolExits.is(n));
    for (const envName of candidateEnvs) {
      try {
        if (strict.backend(envName) !== 'container') continue;
        pin = claudeCli.verify(claudeCli.selected(envName, deps), deps);
        break;
      } catch {}
    }
    if (!pin) {
      try { pin = claudeCli.verify(claudeCli.recommended(deps), deps); } catch {}
    }
    if (!pin) {
      throw Error('未找到已核对的隔离容器 Linux Claude 程序，请先在 CC Care 中下载并准备。');
    }
    (deps.stdout || process.stdout).write(`${pin.version} (Claude Code)\n`);
    return 0;
  }

  if (live.length === 0) {
    throw Error('当前没有运行中的 CC Care Guard 保护，已拒绝启动 Claude。请先在 CC Care 启动一个环境后再试。');
  }
  if (live.length > 1) {
    const names = live.map(r => r.environment).join('、');
    throw Error(`当前同时有 ${live.length} 个环境在运行 Guard（${names}），无法自动决定使用哪一个；请只保留一个运行中的环境，或改用单环境固定启动器。`);
  }
  const envName = live[0].environment;
  const c = (deps.load || cfg.load)(envName);
  return await launch.run(c, args, false, { requireContainer: true });
}

module.exports = {
  shellQuoteCommand,
  unquoteCommandToken,
  orcaDataDir,
  orcaAppInstalled,
  pinnedLauncherPath,
  activeLauncherPath,
  ensureActiveLauncher,
  detectOrcaRunning,
  resolveActiveProfileDb,
  readSettingsFromDb,
  stripSkipPermissionsArg,
  classifyClaudeCommand,
  status,
  apply,
  runActive
};
