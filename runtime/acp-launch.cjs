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

const USAGE = 'Usage: cc-care-acp [--env NAME] | list | select NAME|--auto | version (managed macOS Claude)\n' +
  'Development only: cc-care-acp --agent /absolute/agent --workspace /absolute/directory [--mode transparent|restricted-v1] -- [agent arguments]\n' +
  '       cc-care-acp --adapter /absolute/adapter --claude-executable /absolute/claude --workspace /absolute/directory -- [adapter arguments]\n' +
  'Adapter mode passes the explicit executable via CLAUDE_CODE_EXECUTABLE and requires restricted-v1.\n' +
  'Starts a trusted external ACP executable with fresh temporary HOME and no inherited credentials.\n' +
  'Default restricted-v1 mediates a text-only baseline. Explicit transparent mode delegates all ACP policy to the trusted agent.\n' +
  'For development modes, workspace is the starting directory, not a filesystem sandbox.\n';

function parse(args) {
  const values = new Map();
  let childArgs = [];
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--') { childArgs = args.slice(i + 1); break; }
    if (!['--agent', '--adapter', '--claude-executable', '--workspace', '--mode'].includes(flag) || values.has(flag)) {
      throw Error('ACP options must be unique; place executable arguments after --');
    }
    if (!args[i + 1] || args[i + 1].startsWith('--')) throw Error('ACP option requires a value');
    values.set(flag, args[++i]);
  }
  const directAdapter = values.has('--adapter') || values.has('--claude-executable');
  if (!values.has('--workspace') ||
      (directAdapter && (!values.has('--adapter') || !values.has('--claude-executable') || values.has('--agent'))) ||
      (!directAdapter && !values.has('--agent'))) {
    throw Error('ACP requires --workspace and either --agent or both --adapter and --claude-executable');
  }
  const mode = values.get('--mode') || 'restricted-v1';
  if (!['transparent', 'restricted-v1'].includes(mode)) throw Error('ACP mode must be transparent or restricted-v1');
  if (directAdapter && mode !== 'restricted-v1') throw Error('ACP adapter mode requires restricted-v1');
  return {
    agent: values.get(directAdapter ? '--adapter' : '--agent'),
    claudeExecutable: directAdapter ? values.get('--claude-executable') : null,
    workspace: values.get('--workspace'), childArgs, mode,
  };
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
  const claudeExecutable = parsed.claudeExecutable ? validatedPath(parsed.claudeExecutable, 'agent') : null;
  // Use a platform-standard temp directory, not a caller-supplied profile.
  const home = fs.mkdtempSync(path.join('/tmp', 'cc-care-acp-'));
  let child;
  let forceTimer;
  let eofTimer;
  let onEof;
  let broker;
  let policyError;
  let onOutputError;
  let onInputError;
  let frontendEnded = false;
  let brokerDrained;
  let drainTimer;
  let groupStopped = false;
  const handlers = new Map();
  const groupSignal = sig => {
    if (!child?.pid) return;
    try { process.kill(-child.pid, sig); } catch (error) {
      if (error.code !== 'ESRCH') child.kill(sig);
    }
  };
  try {
    const env = makeEnvironment(agent, home);
    // Explicit, documented adapter-controlled CLI. This opts into nothing else:
    // no provider API key, account/profile discovery, or inherited config.
    if (claudeExecutable) env.CLAUDE_CODE_EXECUTABLE = claudeExecutable;
    // Transparent mode delegates protocol authorization to a trusted external
    // agent. Restricted mode intercepts both streams without logging payloads.
    if (parsed.mode === 'restricted-v1') broker = require('./acp-restricted.cjs').restrictedBroker(workspace);
    child = spawn(agent, parsed.childArgs, {
      cwd: workspace, env, stdio: ['pipe', broker ? 'pipe' : 'inherit', 'inherit'], shell: false, detached: true,
    });
    // Pipe stdin only to observe frontend EOF and ensure a backend that
    // neglects its own EOF handling cannot remain running forever.
    const inputTransportFailure = () => {
      if (policyError || frontendEnded) return;
      if (broker && onOutputError) return onOutputError();
      policyError = Error('ACP backend input transport closed');
      process.stdin.unpipe(child.stdin);
      process.stdin.destroy();
      child.stdin.destroy();
      groupSignal('SIGKILL');
    };
    onInputError = inputTransportFailure;
    process.stdin.on('error', onInputError);
    child.stdin.on('error', inputTransportFailure);
    onEof = () => {
      frontendEnded = true;
      broker?.markFrontendDisconnected();
      eofTimer = setTimeout(() => {
        groupSignal('SIGTERM');
        if (!forceTimer) forceTimer = setTimeout(() => groupSignal('SIGKILL'), 2000);
      }, 2000);
    };
    process.stdin.once('end', onEof);
    if (broker) {
      brokerDrained = new Promise(resolve => {
        broker.agent.once('end', resolve);
        broker.agent.once('close', resolve);
        broker.agent.once('error', resolve);
      });
      const violation = () => {
        if (policyError) return;
        policyError = Error('Restricted ACP protocol policy violation');
        process.stdin.unpipe(broker.client);
        child.stdout.unpipe(broker.agent);
        broker.client.unpipe(child.stdin);
        broker.agent.unpipe(process.stdout);
        // Closing both ends avoids waiting for unread stdout or a frontend
        // that leaves its input pipe open after a policy failure.
        process.stdin.destroy();
        process.stdout.destroy();
        child.stdin.destroy();
        child.stdout.destroy();
        broker.client.destroy();
        broker.agent.destroy();
        groupSignal('SIGKILL');
      };
      broker.client.on('error', violation);
      broker.agent.on('error', violation);
      // A closed frontend output must not orphan the backend.
      onOutputError = violation;
      process.stdout.on('error', onOutputError);
      process.stdout.on('close', onOutputError);
      child.stdout.on('error', violation);
      process.stdin.pipe(broker.client).pipe(child.stdin);
      child.stdout.pipe(broker.agent).pipe(process.stdout, { end: false });
    } else process.stdin.pipe(child.stdin);
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
      const handler = () => {
        groupSignal(sig);
        if (!forceTimer) forceTimer = setTimeout(() => groupSignal('SIGKILL'), 2000);
      };
      process.on(sig, handler);
      handlers.set(sig, handler);
    }
    // 'close' can be delayed by descendant processes holding inherited
    // pipes. On the direct child's exit, terminate its remaining process group.
    child.once('exit', () => {
      groupSignal('SIGKILL');
      groupStopped = true;
      if (broker && !policyError) drainTimer = setTimeout(() => onOutputError(), 2000);
    });
    const code = await new Promise((resolve, reject) => {
      child.once('error', () => reject(Error('ACP agent could not be started')));
      child.once('close', (code, signal) => resolve(code ?? (128 + (os.constants.signals[signal] ?? 1))));
    });
    // Do not destroy the transform while it still has valid buffered output.
    if (broker && !policyError) await brokerDrained;
    if (policyError) throw policyError;
    return code;
  } finally {
    if (onEof) process.stdin.off('end', onEof);
    if (onInputError) process.stdin.off('error', onInputError);
    if (onOutputError) {
      process.stdout.off('error', onOutputError);
      process.stdout.off('close', onOutputError);
    }
    if (broker) {
      process.stdin.unpipe(broker.client);
      child?.stdout?.unpipe(broker.agent);
      broker.agent.unpipe(process.stdout);
      broker.client.destroy();
      broker.agent.destroy();
    } else if (child?.stdin) process.stdin.unpipe(child.stdin);
    process.stdin.pause();
    if (eofTimer) clearTimeout(eofTimer);
    if (drainTimer) clearTimeout(drainTimer);
    if (forceTimer) clearTimeout(forceTimer);
    for (const [sig, handler] of handlers) process.off(sig, handler);
    // A trusted backend may have launched helper processes. Clean up its
    // detached group on termination, including on startup failure.
    if (!groupStopped) groupSignal('SIGKILL');
    fs.rmSync(home, { recursive: true, force: true });
  }
}

function entry(args) {
  if (['--agent', '--adapter', '--claude-executable', '--workspace', '--mode', '--help', '-h'].includes(args[0])) return run(args);
  return require('./acp-managed.cjs').run(args);
}

module.exports = { run, entry, parse, validatedPath, USAGE };
