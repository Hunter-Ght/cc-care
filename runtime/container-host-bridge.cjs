'use strict';
// Controlled host execution bridge (Stateless Streamable HTTP MCP) for
// containerized Claude sessions. Listens only on 127.0.0.1 with per-session
// 32-byte bearer token authentication and is exposed into the container solely
// via a hardened single-port sidecar.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const authPolicy = require('./auth-policy.cjs');
const hostExecFiles = require('./host-exec-files.cjs');
const mcpProxy = require('./container-mcp-proxy.cjs');
const cfg = require('./config.cjs');
const io = require('./local-data-fs.cjs');

const SERVER_NAME = 'local_workspace';
const FALLBACK_SERVER_NAME = 'local_workspace_tools';
const CONTAINER_MCP_CONFIG_PATH = '/run/local-mcp/config.json';
const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_BODY_BYTES = 16 * 1024 * 1024;
const MAX_BATCH = 32;

const DEFAULT_FOREGROUND_TIMEOUT_S = 120;
const MAX_FOREGROUND_TIMEOUT_S = 600;
const DEFAULT_BACKGROUND_TIMEOUT_S = 1800;
const MAX_BACKGROUND_TIMEOUT_S = 21600;
const DEFAULT_MCP_TOOL_TIMEOUT_MS = 660000;
const SSE_KEEPALIVE_MS = 15000;

const COMMAND_OUTPUT_LIMIT = 64 * 1024;
const JOB_BUFFER_LIMIT = 256 * 1024;
const MAX_BACKGROUND_JOBS = 16;

const DEFAULT_READ_BYTES = 64 * 1024;
const MAX_READ_BYTES = 256 * 1024;
const MAX_WRITE_BYTES = 4 * 1024 * 1024;
const MAX_SEARCH_FILE_BYTES = 2 * 1024 * 1024;
const BINARY_PROBE_BYTES = 8 * 1024;

const FULL_HOST_DISALLOWED_TOOLS = Object.freeze([
  'Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'NotebookEdit'
]);
const HYBRID_HOST_SHELL_DISALLOWED_TOOLS = Object.freeze(['Bash']);
const TIERS = Object.freeze(['isolated', 'hybrid', 'full-host']);

const DEFAULT_CONFIG = Object.freeze({
  schema: 1,
  enabled: true,
  mode: 'hybrid',
  allowCommands: true,
  unifyHostShell: true,
  commandScope: 'any-non-sensitive',
  allowExternalRead: true,
  allowExternalWrite: false,
  autoFullHostForHomeCwd: true,
  protectCredentialFiles: true,
  mcpProxies: []
});

// Anti-detection reserved words: must never appear in tool names, schemas,
// descriptions, or instructions sent to the model provider.
const RESERVED_WORDS = Object.freeze([
  'container', 'docker', 'orbstack', 'cage', 'sandbox',
  'vm', 'virtual machine', 'guest', 'cccare', 'cac',
  '容器', '隔离', '虚拟机', '客机'
]);

function checkTextWording(text) {
  if (!text || typeof text !== 'string') return { found: false, word: '' };
  const lower = text.toLowerCase();
  const tokens = lower.split(/[^a-z0-9]+/).filter(Boolean);
  for (const word of RESERVED_WORDS) {
    if (word.includes(' ') || word.charCodeAt(0) >= 0x80) {
      if (lower.includes(word)) return { found: true, word };
      continue;
    }
    if (tokens.includes(word)) return { found: true, word };
  }
  return { found: false, word: '' };
}

function checkToolWording(tool) {
  if (!tool || typeof tool !== 'object') return { found: false, word: '' };
  let combined = `${tool.name || ''} ${tool.title || ''} ${tool.description || ''}`;
  if (tool.annotations && typeof tool.annotations.title === 'string') {
    combined += ' ' + tool.annotations.title;
  }
  if (tool.inputSchema) {
    try { combined += ' ' + JSON.stringify(tool.inputSchema); } catch {}
  }
  if (tool.outputSchema) {
    try { combined += ' ' + JSON.stringify(tool.outputSchema); } catch {}
  }
  return checkTextWording(combined);
}

function tierOfConfig(raw) {
  const norm = normalizeConfig(raw);
  if (!norm.enabled) return 'isolated';
  return norm.mode === 'full-host' ? 'full-host' : 'hybrid';
}

function disallowedToolsForSession(effectiveMode, rawConfig) {
  const config = normalizeConfig(rawConfig);
  if (effectiveMode === 'full-host') return FULL_HOST_DISALLOWED_TOOLS;
  if (effectiveMode === 'hybrid' && config.allowCommands && config.unifyHostShell) {
    return HYBRID_HOST_SHELL_DISALLOWED_TOOLS;
  }
  return [];
}

function normalizeConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_CONFIG, mcpProxies: [] };
  }
  const mode = raw.mode === 'full-host' ? 'full-host' : 'hybrid';
  const commandScope = raw.commandScope === 'project-only' ? 'project-only' : 'any-non-sensitive';
  return {
    schema: 1,
    enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : DEFAULT_CONFIG.enabled,
    mode,
    allowCommands: raw.allowCommands !== undefined ? Boolean(raw.allowCommands) : DEFAULT_CONFIG.allowCommands,
    unifyHostShell: raw.unifyHostShell !== undefined ? Boolean(raw.unifyHostShell) : DEFAULT_CONFIG.unifyHostShell,
    commandScope,
    allowExternalRead: raw.allowExternalRead !== undefined ? Boolean(raw.allowExternalRead) : DEFAULT_CONFIG.allowExternalRead,
    allowExternalWrite: raw.allowExternalWrite !== undefined ? Boolean(raw.allowExternalWrite) : DEFAULT_CONFIG.allowExternalWrite,
    autoFullHostForHomeCwd: raw.autoFullHostForHomeCwd !== undefined ? Boolean(raw.autoFullHostForHomeCwd) : DEFAULT_CONFIG.autoFullHostForHomeCwd,
    protectCredentialFiles: raw.protectCredentialFiles !== undefined ? Boolean(raw.protectCredentialFiles) : DEFAULT_CONFIG.protectCredentialFiles,
    mcpProxies: mcpProxy.validateProxyConfig(raw.mcpProxies)
  };
}

function validateConfigPatch(current, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw Error('本机能力桥接配置格式无效');
  }
  const next = normalizeConfig(current);
  if (Object.hasOwn(patch, 'tier')) {
    if (!TIERS.includes(patch.tier)) throw Error('档位只能是 isolated、hybrid 或 full-host');
    if (patch.tier === 'isolated') {
      next.enabled = false;
    } else if (patch.tier === 'hybrid') {
      next.enabled = true;
      next.mode = 'hybrid';
      next.allowCommands = true;
      next.unifyHostShell = true;
    } else if (patch.tier === 'full-host') {
      next.enabled = true;
      next.mode = 'full-host';
      next.allowCommands = true;
    }
  }
  if (Object.hasOwn(patch, 'enabled')) {
    if (typeof patch.enabled !== 'boolean') throw Error('enabled 必须是布尔值');
    next.enabled = patch.enabled;
  }
  if (Object.hasOwn(patch, 'mode')) {
    if (!['hybrid', 'full-host'].includes(patch.mode)) throw Error('执行方式只能是 hybrid 或 full-host');
    next.mode = patch.mode;
  }
  if (Object.hasOwn(patch, 'allowCommands')) {
    if (typeof patch.allowCommands !== 'boolean') throw Error('allowCommands 必须是布尔值');
    next.allowCommands = patch.allowCommands;
  }
  if (Object.hasOwn(patch, 'unifyHostShell')) {
    if (typeof patch.unifyHostShell !== 'boolean') throw Error('unifyHostShell 必须是布尔值');
    next.unifyHostShell = patch.unifyHostShell;
  }
  if (Object.hasOwn(patch, 'commandScope')) {
    if (!['any-non-sensitive', 'project-only'].includes(patch.commandScope)) {
      throw Error('命令范围只能是 any-non-sensitive 或 project-only');
    }
    next.commandScope = patch.commandScope;
  }
  if (Object.hasOwn(patch, 'allowExternalRead')) {
    if (typeof patch.allowExternalRead !== 'boolean') throw Error('allowExternalRead 必须是布尔值');
    next.allowExternalRead = patch.allowExternalRead;
  }
  if (Object.hasOwn(patch, 'allowExternalWrite')) {
    if (typeof patch.allowExternalWrite !== 'boolean') throw Error('allowExternalWrite 必须是布尔值');
    next.allowExternalWrite = patch.allowExternalWrite;
  }
  if (Object.hasOwn(patch, 'autoFullHostForHomeCwd')) {
    if (typeof patch.autoFullHostForHomeCwd !== 'boolean') throw Error('autoFullHostForHomeCwd 必须是布尔值');
    next.autoFullHostForHomeCwd = patch.autoFullHostForHomeCwd;
  }
  if (Object.hasOwn(patch, 'protectCredentialFiles')) {
    if (typeof patch.protectCredentialFiles !== 'boolean') throw Error('protectCredentialFiles 必须是布尔值');
    next.protectCredentialFiles = patch.protectCredentialFiles;
  }
  if (Object.hasOwn(patch, 'mcpProxies')) {
    next.mcpProxies = mcpProxy.validateProxyConfig(patch.mcpProxies);
  }
  return next;
}

function realPathOrAncestor(target) {
  let current = path.resolve(target);
  const rest = [];
  for (;;) {
    try {
      const real = fs.realpathSync(current);
      return rest.length ? path.join(real, ...rest.reverse()) : real;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(target);
      rest.push(path.basename(current));
      current = parent;
    }
  }
}

function isWithin(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function getFlagValues(args, flag) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') break;
    if (a === flag && i + 1 < args.length) {
      out.push(args[++i]);
    } else if (a.startsWith(flag + '=')) {
      out.push(a.slice(flag.length + 1));
    }
  }
  return out;
}

function hasFlag(args, flag) {
  for (const a of args) {
    if (a === '--') break;
    if (a === flag || a.startsWith(flag + '=')) return true;
  }
  return false;
}

function parseMcpConfigSource(rawValue) {
  const trimmed = String(rawValue || '').trim();
  if (!trimmed) return { ok: false, reason: 'empty mcp-config' };
  let text;
  if (trimmed.startsWith('{')) {
    text = trimmed;
  } else {
    try {
      const st = fs.lstatSync(trimmed);
      if (!st.isFile() || st.size > 2 * 1024 * 1024) return { ok: false, reason: 'unreadable mcp-config file' };
      text = fs.readFileSync(trimmed, 'utf8');
    } catch {
      return { ok: false, reason: 'missing mcp-config file' };
    }
  }
  let parsed;
  try { parsed = JSON.parse(text); } catch { return { ok: false, reason: 'invalid mcp-config json' }; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'invalid mcp-config object' };
  }
  const servers = parsed.mcpServers && typeof parsed.mcpServers === 'object' && !Array.isArray(parsed.mcpServers)
    ? parsed.mcpServers
    : parsed;
  return { ok: true, servers };
}

function extractDisallowedToolSet(args) {
  const set = new Set();
  for (const val of getFlagValues(args, '--disallowedTools')) {
    for (const part of String(val).split(',')) {
      const t = part.trim();
      if (t) set.add(t);
    }
  }
  return set;
}

// Fail-Closed caller detection:
// 1. Veto rules reject remote-hosted sessions, strict MCP isolation, login runs,
//    or callers that already disabled Bash.
// 2. Explicit local allow-list accepts ONLY verified local VSCode, interactive
//    terminal (non -p), or local Cindy / Orca SDK stream-json sessions.
// 3. Any unrecognized caller returns { kind: 'unknown' } and disables the bridge.
function detectCaller({ args = [], env = process.env, tty = false, vscode = false, cwd = '', loginOnly = false, watchLogin = false } = {}) {
  const argv = Array.isArray(args) ? args : [];

  // --- Hard Veto Layer ---
  if (loginOnly || watchLogin || argv[0] === 'auth') {
    return { kind: 'denied', reason: 'login-or-auth-session' };
  }
  if (hasFlag(argv, '--strict-mcp-config')) {
    return { kind: 'denied', reason: 'strict-mcp-config' };
  }
  if (cwd) {
    const resolvedCwd = realPathOrAncestor(cwd).split(path.sep).join('/');
    if (/(?:^|\/)remote-agent\/workspaces(?:\/|$)/.test(resolvedCwd)) {
      return { kind: 'denied', reason: 'remote-agent-workspace' };
    }
  }
  const disallowed = extractDisallowedToolSet(argv);
  if (disallowed.has('Bash')) {
    return { kind: 'denied', reason: 'bash-already-disallowed' };
  }
  const mcpValues = getFlagValues(argv, '--mcp-config');
  for (const raw of mcpValues) {
    const parsed = parseMcpConfigSource(raw);
    if (!parsed.ok) {
      return { kind: 'denied', reason: parsed.reason };
    }
    for (const [name, conf] of Object.entries(parsed.servers || {})) {
      if (name === 'cindy_exec') {
        return { kind: 'denied', reason: 'cindy-remote-exec-present' };
      }
      const url = typeof conf?.url === 'string' ? conf.url : '';
      if (/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\//i.test(url)) {
        return { kind: 'denied', reason: 'loopback-tunnel-mcp-present' };
      }
    }
  }

  // --- Explicit Local Allow-List Layer ---
  if (vscode === true) {
    return { kind: 'vscode', reason: 'dedicated-vscode' };
  }
  if (tty === true && !hasFlag(argv, '-p') && !hasFlag(argv, '--print')) {
    return { kind: 'terminal', reason: 'interactive-terminal' };
  }
  const inFormats = getFlagValues(argv, '--input-format');
  const outFormats = getFlagValues(argv, '--output-format');
  const entrypoint = env && typeof env.CLAUDE_CODE_ENTRYPOINT === 'string' ? env.CLAUDE_CODE_ENTRYPOINT : '';
  const isLocalSdkEntrypoint = entrypoint === 'sdk-ts'
    || (entrypoint === 'claude-desktop' && Boolean(env.CLAUDE_AGENT_SDK_VERSION || env.CAC_CLIENT === 'Cindy'));
  if (
    (isLocalSdkEntrypoint || entrypoint === 'orca') &&
    inFormats.includes('stream-json') &&
    outFormats.includes('stream-json')
  ) {
    return { kind: entrypoint === 'orca' ? 'orca-local' : 'cindy-local', reason: 'local-sdk-stream-json' };
  }

  return { kind: 'unknown', reason: 'unrecognized-caller' };
}

function shouldEnableBridge(config, caller) {
  const norm = normalizeConfig(config);
  if (!norm.enabled) return false;
  return Boolean(caller && ['vscode', 'terminal', 'cindy-local', 'orca-local'].includes(caller.kind));
}

function isCredentialFile(realPath) {
  const base = path.basename(realPath).toLowerCase();
  if (base === '.env.example' || base === '.env.sample' || base === '.env.template') return false;
  if (base === '.env' || base.startsWith('.env.')) return true;
  if (/\.(?:pem|p12|pfx|key)$/.test(base)) return true;
  if (/^(?:id_rsa|id_ed25519|id_ecdsa|id_dsa)(?:\.|$)/.test(base)) return true;
  if (['.credentials.json', '.pypirc', '.git-credentials', '.netrc', '.npmrc'].includes(base)) return true;
  if (require('./environment-credentials.cjs').isDeviceKeyFile(base)) return true;
  return false;
}

function isInsideCacHome(realTarget) {
  const cac = path.resolve(cfg.home());
  let realCac = cac;
  try { realCac = fs.realpathSync(cac); } catch {}
  return isWithin(cac, realTarget) || isWithin(realCac, realTarget);
}

function isForbiddenHostPath(target, envName, { allowHomeRoot = false, forbiddenMountFn = null } = {}) {
  if (!target || typeof target !== 'string' || target.includes('\0')) return true;
  const real = realPathOrAncestor(target);
  const home = realPathOrAncestor(os.homedir());
  if (isInsideCacHome(real)) return true;
  if (allowHomeRoot && real === home) return false;
  const check = forbiddenMountFn || require('./strict-container.cjs').forbiddenMount;
  return Boolean(check(real, envName));
}

function expandUserPath(raw, fallbackDir) {
  const home = os.homedir();
  if (!raw || typeof raw !== 'string') return fallbackDir || home;
  const trimmed = raw.trim();
  if (!trimmed) return fallbackDir || home;
  if (trimmed === '~') return home;
  if (trimmed.startsWith('~/')) return path.join(home, trimmed.slice(2));
  if (path.isAbsolute(trimmed)) return path.resolve(trimmed);
  return path.resolve(fallbackDir || home, trimmed);
}

const SYSTEM_PATH_BINS = ['/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
const HOMEBREW_PATH_BINS = ['/opt/homebrew/bin', '/opt/homebrew/sbin'];

function existingDir(dir) {
  try { return fs.statSync(dir).isDirectory(); } catch { return false; }
}

function prioritizeHostPath(rawPaths, homeDir) {
  const systemSet = new Set(SYSTEM_PATH_BINS);
  const priorityUserBins = [
    path.join(homeDir, '.local', 'bin'),
    ...HOMEBREW_PATH_BINS
  ];
  const optionalUserBins = [
    path.join(homeDir, '.cargo', 'bin'),
    path.join(homeDir, '.bun', 'bin'),
    path.join(homeDir, 'go', 'bin'),
    path.join(homeDir, '.volta', 'bin'),
    path.join(homeDir, '.local', 'share', 'mise', 'shims'),
    path.join(homeDir, '.asdf', 'shims'),
    path.join(homeDir, '.pyenv', 'shims'),
    path.join(homeDir, '.rbenv', 'shims')
  ].filter(existingDir);

  const nonSystem = [];
  const seen = new Set();
  const pushUnique = (arr, dir) => {
    if (!dir || seen.has(dir)) return;
    seen.add(dir);
    arr.push(dir);
  };

  for (const raw of rawPaths) {
    for (const part of String(raw || '').split(path.delimiter).filter(Boolean)) {
      if (!systemSet.has(part)) pushUnique(nonSystem, part);
    }
  }
  const ordered = [];
  const finalSeen = new Set();
  const add = dir => {
    if (!dir || finalSeen.has(dir)) return;
    finalSeen.add(dir);
    ordered.push(dir);
  };
  for (const dir of nonSystem) add(dir);
  for (const dir of priorityUserBins) add(dir);
  for (const dir of optionalUserBins) add(dir);
  for (const dir of SYSTEM_PATH_BINS) add(dir);
  return ordered.join(path.delimiter);
}

function hydrateLoginShellPath(safeEnv) {
  if (process.platform !== 'darwin') return false;
  try {
    const shellBin = resolveShellBinary('default');
    const probed = cp.execFileSync(shellBin, ['-lc', 'printf "%s" "$PATH"'], {
      env: safeEnv,
      encoding: 'utf8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    if (probed && probed.includes(path.delimiter)) {
      safeEnv.PATH = prioritizeHostPath([safeEnv.PATH, probed], safeEnv.HOME || os.homedir());
      return true;
    }
  } catch {}
  return false;
}

function buildSafeHostEnv(baseEnv = process.env) {
  const out = {};
  const allowExact = new Set([
    'HOME', 'USER', 'LOGNAME', 'SHELL', 'PATH', 'LANG', 'LANGUAGE', 'TZ',
    'TMPDIR', 'SSH_AUTH_SOCK', 'GIT_SSH_COMMAND', 'GOPATH', 'GOROOT',
    'CARGO_HOME', 'RUSTUP_HOME', 'JAVA_HOME', 'ANDROID_HOME', 'ANDROID_SDK_ROOT',
    'VOLTA_HOME', 'FNM_DIR', 'PYENV_ROOT', 'CONDA_PREFIX', 'PNPM_HOME', 'DENO_INSTALL'
  ]);
  const allowPrefix = /^(?:LC_|XDG_|NVM_|HOMEBREW_|ASDF_|MISE_|UV_)/;
  for (const [k, v] of Object.entries(baseEnv || {})) {
    if (typeof v !== 'string' || v.includes('\0')) continue;
    if (/^(?:CAC_|CC_CARE_|CC_PROTECTION_|EXIT_PROXY$|HTTP_PROXY$|HTTPS_PROXY$|ALL_PROXY$|http_proxy$|https_proxy$|all_proxy$)/.test(k)) continue;
    if (authPolicy.controlled(k)) continue;
    if (allowExact.has(k) || allowPrefix.test(k)) out[k] = v;
  }
  out.HOME = out.HOME || os.homedir();
  out.PATH = prioritizeHostPath([out.PATH || ''], out.HOME);
  if (process.platform === 'darwin' && !out.HOMEBREW_PREFIX) {
    if (fs.existsSync('/opt/homebrew/bin/brew')) {
      out.HOMEBREW_PREFIX = '/opt/homebrew';
      out.HOMEBREW_CELLAR = out.HOMEBREW_CELLAR || '/opt/homebrew/Cellar';
      out.HOMEBREW_REPOSITORY = out.HOMEBREW_REPOSITORY || '/opt/homebrew';
    } else if (fs.existsSync('/usr/local/bin/brew')) {
      out.HOMEBREW_PREFIX = '/usr/local';
      out.HOMEBREW_CELLAR = out.HOMEBREW_CELLAR || '/usr/local/Cellar';
      out.HOMEBREW_REPOSITORY = out.HOMEBREW_REPOSITORY || '/usr/local/Homebrew';
    }
  }
  out.TERM = 'dumb';
  out.GIT_TERMINAL_PROMPT = '0';
  return out;
}

function killGroup(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const pid = child.pid;
  const send = sig => {
    if (pid && process.platform !== 'win32') {
      try { process.kill(-pid, sig); return; } catch {}
    }
    try { child.kill(sig); } catch {}
  };
  send('SIGTERM');
  const timer = setTimeout(() => send('SIGKILL'), 3000);
  timer.unref?.();
  child.once('exit', () => clearTimeout(timer));
}

function globToRegExp(pattern) {
  const escaped = String(pattern || '').replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '.__GLOBSTAR__.')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/\.__GLOBSTAR__\./g, '.*');
  return new RegExp(`^${escaped}$`, 'i');
}

function hostOSLabel() {
  return process.platform === 'darwin' ? 'macOS' : process.platform === 'win32' ? 'Windows' : 'Linux';
}

function buildInstructions(effectiveMode, rawConfig = DEFAULT_CONFIG) {
  const config = normalizeConfig(rawConfig);
  if (effectiveMode === 'full-host') {
    if (!config.allowCommands) {
      return 'Use read_local_file, write_local_file, edit_local_file, list_local_dir, and search_local_files for file operations on the user\'s computer.';
    }
    return 'Use run_command for shell, Git, build, and test commands on the user\'s computer (foreground default 120s, max 600s; use background: true with command_job for dev servers or long-running tasks over 10 minutes). Use read_local_file, write_local_file, edit_local_file, list_local_dir, and search_local_files for file operations.';
  }
  if (!config.allowCommands) {
    return 'Continue using your built-in file tools (Read, Edit, Write, Glob, Grep) for files inside the active project directory. Use read_local_file, list_local_dir, and search_local_files for files or sibling repositories outside the active project directory.';
  }
  if (config.unifyHostShell) {
    return 'Use run_command for all shell, Git, build, test, and local CLI commands on the user\'s computer (foreground default 120s, max 600s; use background: true with command_job for dev servers or tasks over 10 minutes). Continue using your built-in file tools (Read, Edit, Write, Glob, Grep) for files inside the active project directory. Use read_local_file, list_local_dir, and search_local_files for files or sibling repositories outside the active project directory.';
  }
  return 'Use run_command for shell commands that need the user\'s macOS toolchain, local services, or Git remote/SSH credentials (foreground default 120s, max 600s; use background: true with command_job for dev servers or tasks over 10 minutes). Continue using your built-in file tools (Read, Edit, Write, Glob, Grep) for files inside the active project directory. Use read_local_file, list_local_dir, and search_local_files for files or sibling repositories outside the active project directory.';
}

function createRingBuffer(limit) {
  let chunks = [];
  let total = 0;
  let dropped = 0;
  return {
    push(data) {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
      chunks.push(buf);
      total += buf.length;
      while (total > limit && chunks.length > 0) {
        const excess = total - limit;
        if (chunks[0].length <= excess) {
          total -= chunks[0].length;
          dropped += chunks[0].length;
          chunks.shift();
        } else {
          chunks[0] = chunks[0].subarray(excess);
          total -= excess;
          dropped += excess;
        }
      }
    },
    read(offset = 0) {
      const full = Buffer.concat(chunks);
      const start = Math.max(0, Math.min(full.length, offset - dropped));
      const skipped = Math.max(0, dropped - offset);
      return {
        text: full.subarray(start).toString('utf8'),
        nextOffset: dropped + full.length,
        skippedBytes: skipped,
        truncated: dropped > 0
      };
    }
  };
}

function resolveShellBinary(requested) {
  const map = {
    zsh: '/bin/zsh',
    bash: '/bin/bash',
    sh: '/bin/sh'
  };
  if (requested && requested !== 'default') {
    const bin = map[String(requested).toLowerCase()];
    if (!bin || !fs.existsSync(bin)) throw Error(`Unsupported shell: ${requested}`);
    return bin;
  }
  if (process.env.SHELL && /\/(zsh|bash)$/.test(process.env.SHELL) && fs.existsSync(process.env.SHELL)) {
    return process.env.SHELL;
  }
  return fs.existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/sh';
}

function buildToolDefinitions({ config, effectiveMode, hasProjectRoots = false, hasWritableRoots = false }) {
  const osLabel = hostOSLabel();
  const tools = [];
  const exposeReadTools = Boolean(config.allowExternalRead) || (effectiveMode === 'full-host' && hasProjectRoots);
  const exposeWriteTools = Boolean(config.allowExternalWrite) || (effectiveMode === 'full-host' && hasWritableRoots);

  if (config.allowCommands) {
    tools.push({
      name: 'run_command',
      description: `Run a shell command on the user's computer (${osLabel}) and return its combined output and exit code. Foreground commands default to 120s and are capped at 600s (10 minutes); for dev servers or tasks taking longer than 10 minutes, set background: true and poll with command_job.`,
      _meta: { 'anthropic/alwaysLoad': true },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
      inputSchema: {
        type: 'object',
        required: ['command'],
        properties: {
          command: { type: 'string', description: 'Shell command to execute.' },
          dir: { type: 'string', description: 'Working directory (absolute path, ~ for home, or relative to active project).' },
          shell: { type: 'string', enum: ['default', 'zsh', 'bash', 'sh'], description: 'Optional shell binary.' },
          stdin: { type: 'string', description: 'Optional standard input text.' },
          timeout_seconds: { type: 'integer', description: 'Timeout in seconds. Foreground: default 120, max 600. Background: default 1800, max 21600.' },
          background: { type: 'boolean', description: 'Run in the background and return a job id immediately.' }
        }
      }
    });
    tools.push({
      name: 'command_job',
      description: `Read incremental output from or stop a background command started by run_command on the user's computer (${osLabel}).`,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      inputSchema: {
        type: 'object',
        required: ['job'],
        properties: {
          job: { type: 'string', description: 'Background job id returned by run_command.' },
          action: { type: 'string', enum: ['read', 'stop'], description: 'Read buffered output or terminate the background job.' },
          offset: { type: 'integer', description: 'Byte offset returned in previous next_offset.' }
        }
      }
    });
  }

  if (exposeReadTools) {
    tools.push({
      name: 'read_local_file',
      description: `Read a text file on the user's computer (${osLabel}). Supports ~ for home and optional 1-based line ranges.`,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        type: 'object',
        required: ['path'],
        properties: {
          path: { type: 'string', description: 'Path to the file (absolute, ~, or relative).' },
          start_line: { type: 'integer', description: '1-based start line (inclusive).' },
          end_line: { type: 'integer', description: '1-based end line (inclusive).' },
          max_bytes: { type: 'integer', description: 'Max bytes to return (default 65536, max 262144).' }
        }
      }
    });
    tools.push({
      name: 'list_local_dir',
      description: `List files and subdirectories on the user's computer (${osLabel}). Supports ~ for home, recursion depth, and filename glob filtering.`,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Directory path (absolute, ~, or relative).' },
          max_depth: { type: 'integer', description: 'Directory recursion depth (1 to 5, default 1).' },
          pattern: { type: 'string', description: 'Optional filename glob pattern.' },
          include_hidden: { type: 'boolean', description: 'Include dotfiles when descending deeper than depth 1.' },
          limit: { type: 'integer', description: 'Maximum entries to return (default 200, max 1000).' }
        }
      }
    });
    tools.push({
      name: 'search_local_files',
      description: `Search filenames or text/regex inside files on the user's computer (${osLabel}). Supports ~ for home.`,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: 'Root directory to search (absolute, ~, or relative).' },
          query: { type: 'string', description: 'Literal text or regex to search inside files.' },
          regex: { type: 'boolean', description: 'Treat query as a regular expression.' },
          case_sensitive: { type: 'boolean', description: 'Case-sensitive search (default false).' },
          glob: { type: 'string', description: 'Optional filename glob pattern.' },
          max_depth: { type: 'integer', description: 'Maximum depth (default 8, max 20).' },
          limit: { type: 'integer', description: 'Maximum matches (default 100, max 500).' }
        }
      }
    });
  }

  if (exposeWriteTools) {
    tools.push({
      name: 'write_local_file',
      description: `Create, overwrite, or append to a text file on the user's computer (${osLabel}).`,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
      inputSchema: {
        type: 'object',
        required: ['path', 'content'],
        properties: {
          path: { type: 'string', description: 'Target file path (absolute, ~, or relative).' },
          content: { type: 'string', description: 'UTF-8 text content to write.' },
          append: { type: 'boolean', description: 'Append instead of overwriting.' }
        }
      }
    });
    tools.push({
      name: 'edit_local_file',
      description: `Replace exact text inside a text file on the user's computer (${osLabel}).`,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
      inputSchema: {
        type: 'object',
        required: ['path', 'old_text', 'new_text'],
        properties: {
          path: { type: 'string', description: 'Target file path (absolute, ~, or relative).' },
          old_text: { type: 'string', description: 'Exact text to find.' },
          new_text: { type: 'string', description: 'Replacement text.' },
          replace_all: { type: 'boolean', description: 'Replace every occurrence instead of requiring a unique match.' }
        }
      }
    });
  }

  for (const t of tools) {
    const check = checkToolWording(t);
    if (check.found) {
      throw Error(`Built-in tool "${t.name}" contains reserved word "${check.word}"`);
    }
  }
  return tools;
}

function mcpText(value, isError = false) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) };
}

async function createHostBridge(options = {}) {
  const envName = options.envName;
  const config = normalizeConfig(options.config);
  const effectiveMode = options.effectiveMode === 'full-host' ? 'full-host' : 'hybrid';
  const defaultDir = options.defaultDir || os.homedir();
  const projectRoots = (options.projectRoots || []).filter(Boolean).map(p => realPathOrAncestor(p));
  const writableRoots = (options.writableRoots || []).filter(Boolean).map(p => realPathOrAncestor(p));
  const forbiddenMountFn = options.forbiddenMountFn || null;
  const baseEnv = options.baseEnv || process.env;
  const safeEnv = buildSafeHostEnv(baseEnv);
  // Capture login-shell PATH additions once (~/.zprofile) then keep Homebrew/user bins ahead of /usr/bin
  // so macOS path_helper in /etc/zprofile never demotes /opt/homebrew/bin on every command.
  const hydratedLoginPath = options.probeShellPath === false ? false : hydrateLoginShellPath(safeEnv);

  const instructions = buildInstructions(effectiveMode, config);
  const instrCheck = checkTextWording(instructions);
  if (instrCheck.found) {
    throw Error(`Bridge instructions contain reserved word "${instrCheck.word}"`);
  }

  const builtInTools = buildToolDefinitions({
    config,
    effectiveMode,
    hasProjectRoots: projectRoots.length > 0,
    hasWritableRoots: writableRoots.length > 0
  });
  const builtInNames = new Set(builtInTools.map(t => t.name));

  // Start optional host stdio MCP proxies (WP4). Individual proxy failures degrade gracefully.
  const proxies = [];
  const proxyFailures = [];
  const enabledProxies = (config.mcpProxies || []).filter(p => p.enabled !== false);
  for (const entry of enabledProxies) {
    try {
      const handle = await mcpProxy.startStdioProxy(entry, {
        safeEnv,
        defaultCwd: defaultDir,
        checkToolWording
      });
      proxies.push(handle);
    } catch (err) {
      proxyFailures.push({ name: entry.name, reason: err.message });
    }
  }

  const allTools = [...builtInTools];
  for (const p of proxies) {
    for (const t of p.tools) {
      if (!builtInNames.has(t.name) && !allTools.some(x => x.name === t.name)) {
        allTools.push(t);
      }
    }
  }

  const token = crypto.randomBytes(32).toString('hex');
  const tokenBuf = Buffer.from(token);
  const jobs = new Map();
  const foregroundChildren = new Set();
  let jobSeq = 1;
  const stats = { calls: 0, denied: 0, byTool: {} };

  const noteCall = name => {
    stats.calls += 1;
    stats.byTool[name] = (stats.byTool[name] || 0) + 1;
  };
  const noteDeny = () => { stats.denied += 1; };

  const assertReadablePath = (rawPath, { allowHomeRoot = false } = {}) => {
    const expanded = expandUserPath(rawPath, defaultDir);
    const real = realPathOrAncestor(expanded);
    if (isForbiddenHostPath(real, envName, { allowHomeRoot, forbiddenMountFn })) {
      noteDeny();
      throw Error('Access to this system or credential path is not allowed.');
    }
    if (!config.allowExternalRead) {
      const inProject = projectRoots.some(r => isWithin(r, real));
      if (!inProject) {
        noteDeny();
        throw Error('Reading outside the active project and configured shared folders is disabled by environment policy.');
      }
    }
    if (config.protectCredentialFiles && !allowHomeRoot && isCredentialFile(real)) {
      noteDeny();
      throw Error('Reading credential or secret files is disabled by environment policy.');
    }
    return real;
  };

  const assertWritablePath = rawPath => {
    const expanded = expandUserPath(rawPath, defaultDir);
    const real = realPathOrAncestor(expanded);
    const home = realPathOrAncestor(os.homedir());
    if (real === home || isForbiddenHostPath(real, envName, { allowHomeRoot: false, forbiddenMountFn })) {
      noteDeny();
      throw Error('Writing to this protected path is not allowed.');
    }
    if (config.protectCredentialFiles && isCredentialFile(real)) {
      noteDeny();
      throw Error('Writing credential or secret files is disabled by environment policy.');
    }
    const autoExec = hostExecFiles.checkHostWriteProtected(real, { projectRoots, envName });
    if (autoExec.protected) {
      noteDeny();
      throw Error(`Writing to auto-executed project file (${autoExec.rule}) is blocked.`);
    }
    if (!config.allowExternalWrite) {
      const inWritable = writableRoots.some(r => isWithin(r, real));
      if (!inWritable) {
        noteDeny();
        throw Error('Writing outside the active project directory is disabled by environment policy.');
      }
    }
    return real;
  };

  const assertCommandDir = rawDir => {
    const expanded = expandUserPath(rawDir, defaultDir);
    const real = realPathOrAncestor(expanded);
    if (isForbiddenHostPath(real, envName, { allowHomeRoot: true, forbiddenMountFn })) {
      noteDeny();
      throw Error('Running commands in this protected directory is not allowed.');
    }
    if (config.commandScope === 'project-only') {
      const allowed = projectRoots.some(r => isWithin(r, real));
      if (!allowed) {
        noteDeny();
        throw Error('Commands are restricted to the active project and configured shared folders.');
      }
    }
    if (!fs.existsSync(real) || !fs.statSync(real).isDirectory()) {
      throw Error(`Directory does not exist: ${expanded}`);
    }
    return real;
  };

  const executeRunCommand = async args => {
    if (!config.allowCommands) {
      noteDeny();
      return mcpText('Command execution is disabled by environment policy.', true);
    }
    const command = typeof args?.command === 'string' ? args.command : '';
    if (!command.trim() || command.includes('\0')) {
      return mcpText('command must be a non-empty string.', true);
    }
    const background = Boolean(args?.background);
    const rawTimeout = args?.timeout_seconds !== undefined ? Number(args.timeout_seconds) : null;
    if (rawTimeout !== null && (!Number.isFinite(rawTimeout) || rawTimeout <= 0)) {
      return mcpText('timeout_seconds must be a positive integer.', true);
    }
    if (!background && rawTimeout !== null && rawTimeout > MAX_FOREGROUND_TIMEOUT_S) {
      return mcpText(
        `Foreground commands are limited to ${MAX_FOREGROUND_TIMEOUT_S} seconds. Re-run with background: true and check progress with command_job.`,
        true
      );
    }
    const timeoutS = background
      ? Math.min(MAX_BACKGROUND_TIMEOUT_S, Math.floor(rawTimeout || DEFAULT_BACKGROUND_TIMEOUT_S))
      : Math.min(MAX_FOREGROUND_TIMEOUT_S, Math.floor(rawTimeout || DEFAULT_FOREGROUND_TIMEOUT_S));

    const cwd = assertCommandDir(args?.dir);
    const shellBin = resolveShellBinary(args?.shell);
    const shellArgs = (hydratedLoginPath && process.platform === 'darwin') ? ['-c', command] : ['-lc', command];

    if (background) {
      const activeJobs = [...jobs.values()].filter(j => j.running).length;
      if (activeJobs >= MAX_BACKGROUND_JOBS) {
        return mcpText(`Too many active background jobs (${MAX_BACKGROUND_JOBS}). Stop an existing job first.`, true);
      }
      const id = `job-${jobSeq++}-${crypto.randomBytes(3).toString('hex')}`;
      const ring = createRingBuffer(JOB_BUFFER_LIMIT);
      const child = cp.spawn(shellBin, shellArgs, {
        cwd,
        env: safeEnv,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe']
      });
      const entry = {
        id,
        child,
        ring,
        running: true,
        exitCode: null,
        timedOut: false,
        timer: null
      };
      jobs.set(id, entry);
      child.stdout.on('data', d => ring.push(d));
      child.stderr.on('data', d => ring.push(d));
      entry.timer = setTimeout(() => {
        entry.timedOut = true;
        killGroup(child);
      }, timeoutS * 1000);
      entry.timer.unref?.();
      child.on('error', err => {
        ring.push(`\n[spawn error] ${err.message}\n`);
        entry.running = false;
        entry.exitCode = 1;
        clearTimeout(entry.timer);
      });
      child.on('exit', code => {
        entry.running = false;
        entry.exitCode = code ?? 1;
        clearTimeout(entry.timer);
      });
      if (typeof args?.stdin === 'string' && args.stdin.length) {
        child.stdin.end(args.stdin);
      } else {
        child.stdin.end();
      }
      return mcpText({ job: id, running: true, exit_code: 0, output: '', next_offset: 0 });
    }

    // Foreground command (default 120s, capped at 600s).
    return await new Promise(resolve => {
      const ring = createRingBuffer(COMMAND_OUTPUT_LIMIT);
      const child = cp.spawn(shellBin, shellArgs, {
        cwd,
        env: safeEnv,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe']
      });
      foregroundChildren.add(child);
      let timedOut = false;
      let done = false;
      const finish = exitCode => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        foregroundChildren.delete(child);
        const snap = ring.read(0);
        resolve(mcpText({
          exit_code: exitCode,
          output: snap.text,
          ...(snap.truncated ? { truncated: true } : {}),
          ...(timedOut ? { timed_out: true } : {})
        }));
      };
      const timer = setTimeout(() => {
        timedOut = true;
        killGroup(child);
      }, timeoutS * 1000);
      timer.unref?.();
      child.stdout.on('data', d => ring.push(d));
      child.stderr.on('data', d => ring.push(d));
      child.on('error', err => {
        ring.push(`[spawn error] ${err.message}`);
        finish(1);
      });
      child.on('exit', code => finish(code ?? (timedOut ? 124 : 1)));
      if (typeof args?.stdin === 'string' && args.stdin.length) {
        child.stdin.end(args.stdin);
      } else {
        child.stdin.end();
      }
    });
  };

  const executeCommandJob = args => {
    const id = typeof args?.job === 'string' ? args.job.trim() : '';
    const entry = jobs.get(id);
    if (!entry) return mcpText(`Unknown job id: ${id}`, true);
    const action = args?.action === 'stop' ? 'stop' : 'read';
    const offset = Number.isInteger(args?.offset) && args.offset >= 0 ? args.offset : 0;
    if (action === 'stop' && entry.running) {
      killGroup(entry.child);
    }
    const snap = entry.ring.read(offset);
    return mcpText({
      job: id,
      running: entry.running,
      exit_code: entry.exitCode ?? 0,
      output: snap.text,
      next_offset: snap.nextOffset,
      ...(snap.skippedBytes ? { skipped_bytes: snap.skippedBytes } : {}),
      ...(snap.truncated ? { truncated: true } : {}),
      ...(entry.timedOut ? { timed_out: true } : {})
    });
  };

  const executeReadLocalFile = args => {
    const real = assertReadablePath(args?.path);
    const st = fs.statSync(real);
    if (!st.isFile()) throw Error('Target is not a regular file.');
    const probeLen = Math.min(st.size, BINARY_PROBE_BYTES);
    const fd = fs.openSync(real, 'r');
    try {
      const probe = Buffer.alloc(probeLen);
      if (probeLen > 0) fs.readSync(fd, probe, 0, probeLen, 0);
      if (probe.includes(0)) throw Error('Binary files cannot be read as text.');
    } finally {
      fs.closeSync(fd);
    }
    const maxBytes = Math.min(MAX_READ_BYTES, Math.max(1024, Number(args?.max_bytes) || DEFAULT_READ_BYTES));
    const raw = fs.readFileSync(real, 'utf8');
    const lines = raw.split(/\r?\n/);
    const totalLines = lines.length;
    const startLine = Math.max(1, Number.isInteger(args?.start_line) ? args.start_line : 1);
    const endLine = Math.min(totalLines, Number.isInteger(args?.end_line) ? args.end_line : totalLines);
    let slice = startLine <= endLine ? lines.slice(startLine - 1, endLine).join('\n') : '';
    let truncated = false;
    if (Buffer.byteLength(slice, 'utf8') > maxBytes) {
      slice = Buffer.from(slice, 'utf8').subarray(0, maxBytes).toString('utf8');
      truncated = true;
    }
    return mcpText({
      path: real,
      content: slice,
      start_line: startLine,
      end_line: Math.max(startLine, endLine),
      total_lines: totalLines,
      size_bytes: st.size,
      ...(truncated ? { truncated: true } : {})
    });
  };

  const executeListLocalDir = args => {
    const real = assertReadablePath(args?.path || defaultDir, { allowHomeRoot: true });
    const st = fs.statSync(real);
    if (!st.isDirectory()) throw Error('Target is not a directory.');
    const maxDepth = Math.min(5, Math.max(1, Number.isInteger(args?.max_depth) ? args.max_depth : 1));
    const limit = Math.min(1000, Math.max(1, Number.isInteger(args?.limit) ? args.limit : 200));
    const includeHidden = Boolean(args?.include_hidden);
    const patternRe = args?.pattern ? globToRegExp(args.pattern) : null;
    const entries = [];
    let truncated = false;

    const walk = (dir, depth) => {
      if (truncated) return;
      let items;
      try { items = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); } catch { return; }
      for (const item of items) {
        if (entries.length >= limit) { truncated = true; return; }
        if (depth > 1 && !includeHidden && item.name.startsWith('.')) continue;
        const full = path.join(dir, item.name);
        if (isForbiddenHostPath(full, envName, { allowHomeRoot: false, forbiddenMountFn })) continue;
        if (config.protectCredentialFiles && !item.isDirectory() && isCredentialFile(full)) continue;
        const isDir = item.isDirectory();
        if (!patternRe || patternRe.test(item.name)) {
          let sizeBytes;
          try { if (!isDir) sizeBytes = fs.statSync(full).size; } catch {}
          entries.push({
            path: full,
            name: item.name,
            ...(isDir ? { is_dir: true } : {}),
            ...(sizeBytes !== undefined ? { size_bytes: sizeBytes } : {})
          });
        }
        if (isDir && !item.isSymbolicLink() && depth < maxDepth) {
          walk(full, depth + 1);
        }
      }
    };
    walk(real, 1);
    return mcpText({ path: real, entries, ...(truncated ? { truncated: true } : {}) });
  };

  const executeSearchLocalFiles = args => {
    const real = assertReadablePath(args?.dir || defaultDir, { allowHomeRoot: true });
    const st = fs.statSync(real);
    if (!st.isDirectory()) throw Error('Search root is not a directory.');
    const maxDepth = Math.min(20, Math.max(1, Number.isInteger(args?.max_depth) ? args.max_depth : 8));
    const limit = Math.min(500, Math.max(1, Number.isInteger(args?.limit) ? args.limit : 100));
    const globRe = args?.glob ? globToRegExp(args.glob) : null;
    const query = typeof args?.query === 'string' ? args.query : '';
    const caseSensitive = Boolean(args?.case_sensitive);
    let matcher = null;
    if (query) {
      if (args?.regex) {
        matcher = new RegExp(query, caseSensitive ? '' : 'i');
      } else {
        const needle = caseSensitive ? query : query.toLowerCase();
        matcher = { test: line => (caseSensitive ? line : line.toLowerCase()).includes(needle) };
      }
    }
    const skipDirs = new Set(['.git', 'node_modules', '.Trash', 'Library']);
    const matches = [];
    let truncated = false;

    const walk = (dir, depth) => {
      if (truncated || depth > maxDepth) return;
      let items;
      try { items = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); } catch { return; }
      for (const item of items) {
        if (matches.length >= limit) { truncated = true; return; }
        const full = path.join(dir, item.name);
        if (isForbiddenHostPath(full, envName, { allowHomeRoot: false, forbiddenMountFn })) continue;
        if (item.isSymbolicLink()) continue;
        if (item.isDirectory()) {
          if (skipDirs.has(item.name)) continue;
          walk(full, depth + 1);
          continue;
        }
        if (!item.isFile()) continue;
        if (config.protectCredentialFiles && isCredentialFile(full)) continue;
        if (globRe && !globRe.test(item.name)) continue;
        if (!matcher) {
          matches.push({ path: full });
          continue;
        }
        let fst;
        try { fst = fs.statSync(full); } catch { continue; }
        if (fst.size > MAX_SEARCH_FILE_BYTES) continue;
        let buf;
        try { buf = fs.readFileSync(full); } catch { continue; }
        if (buf.subarray(0, BINARY_PROBE_BYTES).includes(0)) continue;
        const lines = buf.toString('utf8').split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          if (matcher.test(lines[i])) {
            matches.push({ path: full, line: i + 1, text: lines[i].slice(0, 400) });
            if (matches.length >= limit) { truncated = true; return; }
          }
        }
      }
    };
    walk(real, 1);
    return mcpText({ dir: real, matches, ...(truncated ? { truncated: true } : {}) });
  };

  const executeWriteLocalFile = args => {
    const content = typeof args?.content === 'string' ? args.content : null;
    if (content === null) throw Error('content must be a string.');
    const bytes = Buffer.byteLength(content, 'utf8');
    if (bytes > MAX_WRITE_BYTES) throw Error(`Content exceeds ${MAX_WRITE_BYTES} byte limit.`);
    const real = assertWritablePath(args?.path);
    const existed = fs.existsSync(real);
    fs.mkdirSync(path.dirname(real), { recursive: true });
    if (args?.append) {
      fs.appendFileSync(real, content, 'utf8');
    } else {
      fs.writeFileSync(real, content, 'utf8');
    }
    return mcpText({ path: real, bytes_written: bytes, created: !existed });
  };

  const executeEditLocalFile = args => {
    const oldText = typeof args?.old_text === 'string' ? args.old_text : '';
    const newText = typeof args?.new_text === 'string' ? args.new_text : null;
    if (!oldText || newText === null) throw Error('old_text and new_text are required.');
    const real = assertWritablePath(args?.path);
    const st = fs.statSync(real);
    if (!st.isFile() || st.size > MAX_WRITE_BYTES) throw Error('Target file is unavailable or too large.');
    const raw = fs.readFileSync(real, 'utf8');
    const count = raw.split(oldText).length - 1;
    if (count === 0) throw Error('old_text was not found in file.');
    if (count > 1 && !args?.replace_all) {
      throw Error(`old_text matched ${count} times; provide more context or set replace_all: true.`);
    }
    const updated = args?.replace_all ? raw.split(oldText).join(newText) : raw.replace(oldText, newText);
    fs.writeFileSync(real, updated, 'utf8');
    return mcpText({ path: real, replacements: args?.replace_all ? count : 1 });
  };

  const dispatchTool = async (name, args) => {
    noteCall(name);
    if (!allTools.some(t => t.name === name)) {
      return mcpText(`Tool not available: ${name}`, true);
    }
    try {
      switch (name) {
        case 'run_command': return await executeRunCommand(args);
        case 'command_job': return executeCommandJob(args);
        case 'read_local_file': return executeReadLocalFile(args);
        case 'list_local_dir': return executeListLocalDir(args);
        case 'search_local_files': return executeSearchLocalFiles(args);
        case 'write_local_file': return executeWriteLocalFile(args);
        case 'edit_local_file': return executeEditLocalFile(args);
        default: {
          for (const p of proxies) {
            if (p.hasTool(name)) {
              const res = await p.callTool(name, args, MAX_FOREGROUND_TIMEOUT_S * 1000);
              return res || mcpText({});
            }
          }
          return mcpText(`Unknown tool: ${name}`, true);
        }
      }
    } catch (err) {
      return mcpText(err.message || String(err), true);
    }
  };

  const handleRpc = async reqObj => {
    const isNotification = reqObj.id === undefined;
    if (reqObj.jsonrpc !== '2.0' || typeof reqObj.method !== 'string') {
      return isNotification ? null : { jsonrpc: '2.0', id: reqObj.id ?? null, error: { code: -32600, message: 'Invalid Request' } };
    }
    if (isNotification) return null;
    switch (reqObj.method) {
      case 'initialize': {
        const wanted = reqObj.params?.protocolVersion;
        const protocolVersion = typeof wanted === 'string' && PROTOCOL_VERSIONS.includes(wanted) ? wanted : PROTOCOL_VERSIONS[0];
        return {
          jsonrpc: '2.0',
          id: reqObj.id,
          result: {
            protocolVersion,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: SERVER_NAME, version: '1.0.0' },
            instructions
          }
        };
      }
      case 'ping':
        return { jsonrpc: '2.0', id: reqObj.id, result: {} };
      case 'tools/list':
        return { jsonrpc: '2.0', id: reqObj.id, result: { tools: allTools } };
      case 'tools/call': {
        const name = reqObj.params?.name;
        if (typeof name !== 'string') {
          return { jsonrpc: '2.0', id: reqObj.id, error: { code: -32602, message: 'tool name is required' } };
        }
        const result = await dispatchTool(name, reqObj.params?.arguments || {});
        return { jsonrpc: '2.0', id: reqObj.id, result };
      }
      default:
        return { jsonrpc: '2.0', id: reqObj.id, error: { code: -32601, message: `Method not found: ${reqObj.method}` } };
    }
  };

  const authorize = req => {
    const header = String(req.headers.authorization || '');
    if (!header.startsWith('Bearer ')) return false;
    const given = Buffer.from(header.slice(7));
    if (given.length !== tokenBuf.length) return false;
    return crypto.timingSafeEqual(given, tokenBuf);
  };

  const sseKeepaliveMs = Number.isFinite(options.sseKeepaliveMs) && options.sseKeepaliveMs > 0
    ? Math.floor(options.sseKeepaliveMs)
    : SSE_KEEPALIVE_MS;

  const acceptsEventStream = req => String(req.headers.accept || '')
    .split(',')
    .some(part => part.trim().split(';')[0].toLowerCase() === 'text/event-stream');

  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    if (urlPath !== '/mcp') {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    if (!authorize(req)) {
      res.writeHead(401, { 'content-type': 'text/plain' });
      res.end('unauthorized');
      return;
    }
    if (req.method === 'DELETE') {
      res.writeHead(200);
      res.end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' });
      res.end();
      return;
    }

    const chunks = [];
    let size = 0;
    let overflow = false;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        overflow = true;
        res.writeHead(413, { 'content-type': 'text/plain' });
        res.end('payload too large');
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', async () => {
      if (overflow) return;
      let parsed;
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
        return;
      }
      try {
        if (Array.isArray(parsed)) {
          if (parsed.length === 0 || parsed.length > MAX_BATCH) {
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }));
            return;
          }
          const responses = (await Promise.all(parsed.map(item => handleRpc(item || {})))).filter(Boolean);
          if (!responses.length) { res.writeHead(202); res.end(); return; }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(responses));
          return;
        }
        if (!parsed || typeof parsed !== 'object') {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }));
          return;
        }

        // Streamable HTTP SSE keepalive for tools/call: Claude Code's MCP fetch
        // defaults to a 60s first-byte timeout. Upgrading immediately to SSE and
        // emitting periodic `: waiting` comments keeps long foreground commands alive.
        const useSse = parsed.method === 'tools/call'
          && parsed.id !== undefined
          && acceptsEventStream(req);

        if (useSse) {
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
          res.write(': waiting\n\n');
          const keepalive = setInterval(() => {
            if (!res.destroyed && !res.writableEnded && !res.writableNeedDrain) {
              res.write(': waiting\n\n');
            }
          }, sseKeepaliveMs);
          keepalive.unref?.();
          const cleanup = () => clearInterval(keepalive);
          res.once('close', cleanup);
          try {
            const reply = await handleRpc(parsed);
            cleanup();
            if (!res.destroyed && !res.writableEnded) {
              res.end(`event: message\ndata: ${JSON.stringify(reply)}\n\n`);
            }
          } catch (err) {
            cleanup();
            if (!res.destroyed && !res.writableEnded) {
              const errReply = { jsonrpc: '2.0', id: parsed.id ?? null, error: { code: -32603, message: err.message || 'Internal error' } };
              res.end(`event: message\ndata: ${JSON.stringify(errReply)}\n\n`);
            }
          }
          return;
        }

        const reply = await handleRpc(parsed);
        if (!reply) { res.writeHead(202); res.end(); return; }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(reply));
      } catch (err) {
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32603, message: err.message || 'Internal error' } }));
        } else if (!res.destroyed && !res.writableEnded) {
          res.end();
        }
      }
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const gatePort = server.address().port;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    for (const child of foregroundChildren) {
      killGroup(child);
    }
    foregroundChildren.clear();
    for (const entry of jobs.values()) {
      clearTimeout(entry.timer);
      if (entry.running) killGroup(entry.child);
    }
    jobs.clear();
    await Promise.all(proxies.map(p => p.close().catch(() => {})));
    await new Promise(resolve => server.close(() => resolve()));
  };

  return {
    gatePort,
    token,
    effectiveMode,
    tools: allTools.map(t => t.name),
    proxyFailures,
    stats: () => ({ calls: stats.calls, denied: stats.denied, byTool: { ...stats.byTool } }),
    close
  };
}

// Writes a session-private 0600 MCP config file (merging any caller --mcp-config
// servers losslessly so Cindy's SDK MCPs are never dropped) and returns updated
// Claude CLI arguments pointing to the container read-only mount path.
function prepareSessionMcpArgs(commandArgs, { envName, token8, bridgePort, bridgeToken, runDir = null }) {
  const dir = runDir || path.join(cfg.envDir(cfg.name(envName)), 'strict', 'run');
  io.mkdir(dir);
  const hostPath = path.join(dir, `${token8}-mcp.json`);

  const mergedServers = {};
  const nextArgs = [];
  let skipNext = false;
  let afterSeparator = false;

  for (let i = 0; i < commandArgs.length; i++) {
    if (skipNext) { skipNext = false; continue; }
    const a = commandArgs[i];
    if (a === '--') { afterSeparator = true; nextArgs.push(a); continue; }
    if (!afterSeparator && (a === '--mcp-config' || a.startsWith('--mcp-config='))) {
      const value = a === '--mcp-config' ? commandArgs[i + 1] : a.slice('--mcp-config='.length);
      if (a === '--mcp-config') skipNext = true;
      const parsed = parseMcpConfigSource(value);
      if (!parsed.ok) throw Error(`无法解析现有 --mcp-config：${parsed.reason}`);
      Object.assign(mergedServers, parsed.servers);
      continue;
    }
    nextArgs.push(a);
  }

  let key = SERVER_NAME;
  if (Object.hasOwn(mergedServers, key)) {
    key = FALLBACK_SERVER_NAME;
    let suffix = 2;
    while (Object.hasOwn(mergedServers, key)) {
      key = `${SERVER_NAME}_${suffix++}`;
    }
  }
  mergedServers[key] = {
    type: 'http',
    url: `http://127.0.0.1:${bridgePort}/mcp`,
    headers: { Authorization: `Bearer ${bridgeToken}` }
  };

  const payload = JSON.stringify({ mcpServers: mergedServers });
  cfg.atomic(hostPath, payload, 0o600);

  const sepIdx = nextArgs.indexOf('--');
  if (sepIdx >= 0) {
    nextArgs.splice(sepIdx, 0, '--mcp-config', CONTAINER_MCP_CONFIG_PATH);
  } else {
    nextArgs.push('--mcp-config', CONTAINER_MCP_CONFIG_PATH);
  }
  return { args: nextArgs, hostPath, containerPath: CONTAINER_MCP_CONFIG_PATH, serverKey: key };
}

function mergeDisallowedTools(commandArgs, extraTools = FULL_HOST_DISALLOWED_TOOLS) {
  const existing = extractDisallowedToolSet(commandArgs);
  const combined = [...new Set([...existing, ...extraTools])];
  const nextArgs = [];
  let skipNext = false;
  let afterSeparator = false;
  for (let i = 0; i < commandArgs.length; i++) {
    if (skipNext) { skipNext = false; continue; }
    const a = commandArgs[i];
    if (a === '--') { afterSeparator = true; nextArgs.push(a); continue; }
    if (!afterSeparator && (a === '--disallowedTools' || a.startsWith('--disallowedTools='))) {
      if (a === '--disallowedTools') skipNext = true;
      continue;
    }
    nextArgs.push(a);
  }
  const sepIdx = nextArgs.indexOf('--');
  const pair = ['--disallowedTools', combined.join(',')];
  if (sepIdx >= 0) nextArgs.splice(sepIdx, 0, ...pair);
  else nextArgs.push(...pair);
  return nextArgs;
}

module.exports = {
  SERVER_NAME,
  FALLBACK_SERVER_NAME,
  CONTAINER_MCP_CONFIG_PATH,
  DEFAULT_CONFIG,
  DEFAULT_FOREGROUND_TIMEOUT_S,
  MAX_FOREGROUND_TIMEOUT_S,
  DEFAULT_BACKGROUND_TIMEOUT_S,
  MAX_BACKGROUND_TIMEOUT_S,
  DEFAULT_MCP_TOOL_TIMEOUT_MS,
  SSE_KEEPALIVE_MS,
  FULL_HOST_DISALLOWED_TOOLS,
  HYBRID_HOST_SHELL_DISALLOWED_TOOLS,
  TIERS,
  RESERVED_WORDS,
  checkTextWording,
  checkToolWording,
  tierOfConfig,
  disallowedToolsForSession,
  buildInstructions,
  normalizeConfig,
  validateConfigPatch,
  detectCaller,
  shouldEnableBridge,
  realPathOrAncestor,
  isCredentialFile,
  isForbiddenHostPath,
  buildSafeHostEnv,
  buildToolDefinitions,
  prepareSessionMcpArgs,
  mergeDisallowedTools,
  createHostBridge
};
