'use strict';

// Experimental ACP stdio launcher. The explicitly selected agent owns ACP
// protocol, authentication and tool permissions. This is not CC Care's managed
// Claude launcher and does not grant access to managed profiles/host bridges.
//
// Managed integration is intentionally disabled. A future managed transport
// must validate explicit profile ownership, acquire existing environment
// leases and Guard readiness through the approved runtime entry, verify
// adapter/CLI versions and guest/host cwd/session mapping, and enforce ACP
// client callback/MCP/tool permissions without expanding managed host bridge
// caller policy. It needs real authorized test fixtures for those boundaries;
// this launcher must not guess a profile, inject identity or credentials,
// pick a different model, or silently fall back to an unmanaged executable.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const USAGE = 'Usage: cc-care-acp --agent /absolute/agent --workspace /absolute/directory -- [agent arguments]\n' +
  'Starts a trusted external ACP executable with fresh temporary HOME and no inherited credentials.\n' +
  'Workspace is the starting directory, not a filesystem sandbox. Managed CC Care sessions are not supported.\n';

function parse(args) {
  const values = new Map();
  let childArgs = [];
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--') { childArgs = args.slice(i + 1); break; }
    if (!['--agent', '--workspace'].includes(flag) || values.has(flag)) {
      throw Error('ACP requires exactly one --agent and --workspace; place agent arguments after --');
    }
    if (!args[i + 1] || args[i + 1].startsWith('--')) throw Error('ACP option requires a value');
    values.set(flag, args[++i]);
  }
  if (!values.has('--agent') || !values.has('--workspace')) throw Error('ACP requires --agent and --workspace');
  return { agent: values.get('--agent'), workspace: values.get('--workspace'), childArgs };
}

function validatedPath(value, kind) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw Error('ACP ' + kind + ' must be an absolute path');
  let real;
  try {
    real = fs.realpathSync(value);
    const s = fs.statSync(real);
    if (kind === 'agent') {
      if (!s.isFile()) throw Error('not a file');
      fs.accessSync(real, fs.constants.X_OK);
    } else if (!s.isDirectory() || real === path.parse(real).root) {
      throw Error('not a non-root directory');
    }
  } catch {
    throw Error('ACP ' + kind + ' must name an accessible ' + (kind === 'agent' ? 'executable file' : 'non-root directory'));
  }
  return real;
}

function makeEnvironment(agent, home) {
  // Never copy process.env: provider tokens, proxy settings, CAC_HOME, SDK
  // config and user login state must not cross the experimental boundary.
  const dirs = ['tmp', 'config', 'cache', 'data', 'state'];
  for (const dir of dirs) fs.mkdirSync(path.join(home, dir), { mode: 0o700 });
  const env = {
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, 'config'),
    XDG_CACHE_HOME: path.join(home, 'cache'),
    XDG_DATA_HOME: path.join(home, 'data'),
    XDG_STATE_HOME: path.join(home, 'state'),
    TMPDIR: path.join(home, 'tmp'),
    PATH: [...new Set([path.dirname(agent), path.dirname(process.execPath), '/usr/bin', '/bin'])].join(path.delimiter),
    LANG: 'C.UTF-8',
  };
  return env;
}

async function run(args) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (process.platform === 'win32') throw Error('Experimental ACP launcher currently supports POSIX hosts only');
  const parsed = parse(args);
  const agent = validatedPath(parsed.agent, 'agent');
  const workspace = validatedPath(parsed.workspace, 'workspace');
  // Use a platform-standard temp directory, not a caller-supplied profile.
  const home = fs.mkdtempSync(path.join('/tmp', 'cc-care-acp-'));
  let child;
  let forceTimer;
  let eofTimer;
  let onEof;
  const handlers = new Map();
  const groupSignal = sig => {
    if (!child?.pid) return;
    try { process.kill(-child.pid, sig); } catch (error) {
      if (error.code !== 'ESRCH') child.kill(sig);
    }
  };
  try {
    const env = makeEnvironment(agent, home);
    // The agent and client exchange ACP JSON-RPC directly over stdio; never
    // log, parse or decorate the payloads (which may contain private content).
    child = spawn(agent, parsed.childArgs, {
      cwd: workspace, env, stdio: ['pipe', 'inherit', 'inherit'], shell: false, detached: true,
    });
    // Pipe stdin only to observe frontend EOF and ensure a backend that
    // neglects its own EOF handling cannot remain running forever.
    child.stdin.on('error', () => process.stdin.unpipe(child.stdin));
    onEof = () => {
      eofTimer = setTimeout(() => {
        groupSignal('SIGTERM');
        if (!forceTimer) forceTimer = setTimeout(() => groupSignal('SIGKILL'), 2000);
      }, 2000);
    };
    process.stdin.once('end', onEof);
    process.stdin.pipe(child.stdin);
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
      const handler = () => {
        groupSignal(sig);
        if (!forceTimer) forceTimer = setTimeout(() => groupSignal('SIGKILL'), 2000);
      };
      process.on(sig, handler);
      handlers.set(sig, handler);
    }
    return await new Promise((resolve, reject) => {
      child.once('error', () => reject(Error('ACP agent could not be started')));
      child.once('close', (code, signal) => resolve(code ?? (128 + (os.constants.signals[signal] ?? 1))));
    });
  } finally {
    if (onEof) process.stdin.off('end', onEof);
    if (child?.stdin) process.stdin.unpipe(child.stdin);
    process.stdin.pause();
    if (eofTimer) clearTimeout(eofTimer);
    if (forceTimer) clearTimeout(forceTimer);
    for (const [sig, handler] of handlers) process.off(sig, handler);
    // A trusted backend may have launched helper processes. Clean up its
    // detached group on termination, including on startup failure.
    groupSignal('SIGKILL');
    fs.rmSync(home, { recursive: true, force: true });
  }
}

module.exports = { run, parse, validatedPath, USAGE };
