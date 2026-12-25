'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const cp = require('node:child_process');
const { EventEmitter } = require('node:events');

const cfg = require('../runtime/config.cjs');
const strict = require('../runtime/strict-container.cjs');
const hb = require('../runtime/container-host-bridge.cjs');
const ideBridge = require('../runtime/container-ide-bridge.cjs');
const claude = require('./fixtures/container-cli.cjs');

async function fixture(fn) {
  const prev = process.env.CAC_HOME;
  const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cac-host-bridge-'));
  const home = path.join(base, 'cac-home');
  const work = path.join(base, 'workspace');
  const external = path.join(base, 'external-repo');
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(external, { recursive: true });
  process.env.CAC_HOME = home;
  const c = cfg.create('hbenv', {
    expectedNode: 'us-node',
    expectedCountry: 'US',
    region: { mode: 'exit-ip', language: 'en-US' }
  });
  strict.setBackend(c.name, 'container', { withLock: f => f() });
  try {
    await fn({ base, home, work, external, c });
  } finally {
    if (prev === undefined) delete process.env.CAC_HOME;
    else process.env.CAC_HOME = prev;
    fs.rmSync(base, { recursive: true, force: true });
  }
}

function httpRequest(port, { method = 'POST', urlPath = '/mcp', headers = {}, body = '' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers }, res => {
      const chunks = [];
      res.on('data', d => chunks.push(d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function rpcCall(gate, method, params, id = 1) {
  const res = await httpRequest(gate.gatePort, {
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${gate.token}`
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params })
  });
  assert.equal(res.status, 200);
  return JSON.parse(res.body);
}

test('detectCaller enforces fail-closed whitelist with explicit veto rules for remote Cindy and unknown callers', () => fixture(async ({ base, work }) => {
  // Veto: login / auth sessions
  assert.equal(hb.detectCaller({ args: ['auth', 'login'], tty: true, cwd: work }).kind, 'denied');
  assert.equal(hb.detectCaller({ args: [], tty: true, cwd: work, loginOnly: true }).kind, 'denied');

  // Veto: --strict-mcp-config (even with local Cindy flags or vscode)
  assert.equal(hb.detectCaller({
    args: ['--input-format', 'stream-json', '--output-format', 'stream-json', '--strict-mcp-config'],
    env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' },
    cwd: work
  }).kind, 'denied');

  // Veto: Cindy remote-agent shadow workspace path
  const remoteShadow = path.join(base, 'remote-agent', 'workspaces', 'peer1', 'sess1', 'fs', 'workspace');
  fs.mkdirSync(remoteShadow, { recursive: true });
  assert.equal(hb.detectCaller({
    args: ['--input-format', 'stream-json', '--output-format', 'stream-json'],
    env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' },
    cwd: remoteShadow
  }).kind, 'denied');

  // Veto: cindy_exec or loopback tunnel HTTP MCP in --mcp-config
  assert.equal(hb.detectCaller({
    args: ['--input-format', 'stream-json', '--output-format', 'stream-json', '--mcp-config', JSON.stringify({
      mcpServers: { cindy_exec: { type: 'http', url: 'http://127.0.0.1:45678/mcp/cindy_exec' } }
    })],
    env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' },
    cwd: work
  }).kind, 'denied');

  // Veto: caller already disallowed Bash
  assert.equal(hb.detectCaller({
    args: ['--input-format', 'stream-json', '--output-format', 'stream-json', '--disallowedTools', 'Bash,Read'],
    env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' },
    cwd: work
  }).kind, 'denied');

  // Veto / unknown: headless -p even on tty, or unknown non-tty caller without sdk-ts stream-json
  assert.equal(hb.detectCaller({ args: ['-p', 'hi'], tty: true, cwd: work }).kind, 'unknown');
  assert.equal(hb.detectCaller({ args: ['--output-format', 'stream-json'], tty: false, cwd: work }).kind, 'unknown');
  assert.equal(hb.detectCaller({ args: [], tty: false, env: {}, cwd: work }).kind, 'unknown');

  // Allow-list: interactive terminal
  assert.equal(hb.detectCaller({ args: [], tty: true, cwd: work }).kind, 'terminal');
  // Allow-list: dedicated VSCode
  assert.equal(hb.detectCaller({ args: ['--output-format', 'stream-json'], vscode: true, cwd: work }).kind, 'vscode');
  // Allow-list: local Cindy (sdk-ts + bidirectional stream-json + sdk MCPs)
  const localCindy = hb.detectCaller({
    args: [
      '--input-format=stream-json',
      '--output-format=stream-json',
      '--mcp-config', JSON.stringify({ mcpServers: { cindy_browser: { type: 'sdk', name: 'cindy_browser' } } })
    ],
    env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' },
    tty: false,
    cwd: work
  });
  assert.equal(localCindy.kind, 'cindy-local');
  assert.equal(hb.shouldEnableBridge(hb.DEFAULT_CONFIG, localCindy), true);

  // Allow-list: live local Cindy desktop SDK signature (claude-desktop + CLAUDE_AGENT_SDK_VERSION / CAC_CLIENT=Cindy)
  const localCindyDesktop = hb.detectCaller({
    args: [
      '--output-format', 'stream-json',
      '--verbose',
      '--input-format', 'stream-json',
      '--allowedTools=mcp__cindy__ghost_list',
      '--disallowedTools=SendUserFile,Artifact',
      '--permission-mode=bypassPermissions'
    ],
    env: {
      CLAUDE_CODE_ENTRYPOINT: 'claude-desktop',
      CLAUDE_AGENT_SDK_VERSION: '0.3.321',
      CAC_CLIENT: 'Cindy'
    },
    tty: false,
    cwd: work
  });
  assert.equal(localCindyDesktop.kind, 'cindy-local');
  assert.equal(hb.shouldEnableBridge(hb.DEFAULT_CONFIG, localCindyDesktop), true);
  assert.equal(hb.detectCaller({
    args: ['--input-format', 'stream-json', '--output-format', 'stream-json'],
    env: { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop', CAC_CLIENT: 'Cindy' },
    tty: false,
    cwd: work
  }).kind, 'cindy-local');
  assert.equal(hb.detectCaller({
    args: ['--input-format', 'stream-json', '--output-format', 'stream-json'],
    env: { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop', CLAUDE_AGENT_SDK_VERSION: '0.3.321' },
    tty: false,
    cwd: work
  }).kind, 'cindy-local');

  // Fail-closed: bare claude-desktop without SDK/Cindy marker or missing bidirectional stream-json stays unknown
  const bareDesktop = hb.detectCaller({
    args: ['--input-format', 'stream-json', '--output-format', 'stream-json'],
    env: { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' },
    tty: false,
    cwd: work
  });
  assert.equal(bareDesktop.kind, 'unknown');
  assert.equal(hb.shouldEnableBridge(hb.DEFAULT_CONFIG, bareDesktop), false);
  assert.equal(hb.detectCaller({
    args: ['--output-format', 'stream-json'],
    env: { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop', CLAUDE_AGENT_SDK_VERSION: '0.3.321', CAC_CLIENT: 'Cindy' },
    tty: false,
    cwd: work
  }).kind, 'unknown');

  // Hard vetoes still override claude-desktop + SDK + Cindy for remote-agent sessions
  const cindyDesktopEnv = { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop', CLAUDE_AGENT_SDK_VERSION: '0.3.321', CAC_CLIENT: 'Cindy' };
  assert.equal(hb.detectCaller({
    args: ['--input-format', 'stream-json', '--output-format', 'stream-json'],
    env: cindyDesktopEnv,
    cwd: remoteShadow
  }).kind, 'denied');
  assert.equal(hb.detectCaller({
    args: ['--input-format', 'stream-json', '--output-format', 'stream-json', '--strict-mcp-config'],
    env: cindyDesktopEnv,
    cwd: work
  }).kind, 'denied');
  assert.equal(hb.detectCaller({
    args: ['--input-format', 'stream-json', '--output-format', 'stream-json', '--mcp-config', JSON.stringify({
      mcpServers: { cindy_exec: { type: 'http', url: 'http://127.0.0.1:45678/mcp/cindy_exec' } }
    })],
    env: cindyDesktopEnv,
    cwd: work
  }).kind, 'denied');
  assert.equal(hb.detectCaller({
    args: ['--input-format', 'stream-json', '--output-format', 'stream-json', '--disallowedTools=SendUserFile,Bash'],
    env: cindyDesktopEnv,
    cwd: work
  }).kind, 'denied');

  assert.equal(hb.shouldEnableBridge(hb.DEFAULT_CONFIG, { kind: 'unknown' }), false);
  assert.equal(hb.shouldEnableBridge({ ...hb.DEFAULT_CONFIG, enabled: false }, localCindy), false);
}));

test('Orca native Chat needs both stream formats and respects every hard veto', () => fixture(async ({ base, work }) => {
  const args = ['--input-format', 'stream-json', '--output-format=stream-json'];
  const local = { args, env: { CLAUDE_CODE_ENTRYPOINT: 'orca' }, cwd: work };
  const caller = hb.detectCaller(local);
  assert.equal(caller.kind, 'orca-local');
  assert.equal(hb.shouldEnableBridge(hb.DEFAULT_CONFIG, caller), true);
  assert.equal(hb.shouldEnableBridge({ ...hb.DEFAULT_CONFIG, enabled: false }, caller), false);

  const remote = path.join(base, 'remote-agent', 'workspaces', 'orca');
  fs.mkdirSync(remote, { recursive: true });
  const mcp = (name, url) => ['--mcp-config', JSON.stringify({ mcpServers: { [name]: { url } } })];
  for (const [override, reason] of [
    [{ args: [...args, '--strict-mcp-config'] }, 'strict-mcp-config'],
    [{ cwd: remote }, 'remote-agent-workspace'],
    [{ args: [...args, ...mcp('cindy_exec', 'https://example.test/mcp')] }, 'cindy-remote-exec-present'],
    [{ args: [...args, ...mcp('tunnel', 'http://127.0.0.1:4123/mcp')] }, 'loopback-tunnel-mcp-present'],
    [{ args: [...args, '--disallowedTools=Read,Bash'] }, 'bash-already-disallowed'],
    [{ args: ['auth', 'login', ...args] }, 'login-or-auth-session'],
    [{ loginOnly: true }, 'login-or-auth-session'],
    [{ watchLogin: true }, 'login-or-auth-session'],
  ]) {
    const blocked = hb.detectCaller({ ...local, ...override });
    assert.deepEqual(blocked, { kind: 'denied', reason });
    assert.equal(hb.shouldEnableBridge(hb.DEFAULT_CONFIG, blocked), false);
  }
  for (const incomplete of [args.slice(0, 2), args.slice(2)]) {
    assert.equal(hb.detectCaller({ ...local, args: incomplete }).kind, 'unknown');
  }
  assert.equal(hb.detectCaller({ ...local, env: { CLAUDE_CODE_ENTRYPOINT: 'unrecognized' } }).kind, 'unknown');
}));

test('built-in tool definitions and instructions pass anti-detection wording checks', () => {
  for (const effectiveMode of ['hybrid', 'full-host']) {
    const tools = hb.buildToolDefinitions({ config: { ...hb.DEFAULT_CONFIG, allowExternalWrite: true }, effectiveMode });
    assert.ok(tools.length >= 7);
    for (const tool of tools) {
      const hit = hb.checkToolWording(tool);
      assert.equal(hit.found, false, `Tool ${tool.name} leaked reserved word ${hit.word}`);
    }
    const runCmd = tools.find(t => t.name === 'run_command');
    assert.equal(runCmd._meta['anthropic/alwaysLoad'], true);
    assert.equal(runCmd.annotations.readOnlyHint, false);
    const readFile = tools.find(t => t.name === 'read_local_file');
    assert.equal(readFile.annotations.readOnlyHint, true);
    for (const cfgVariant of [
      { ...hb.DEFAULT_CONFIG, allowCommands: true, unifyHostShell: true },
      { ...hb.DEFAULT_CONFIG, allowCommands: true, unifyHostShell: false },
      { ...hb.DEFAULT_CONFIG, allowCommands: false, unifyHostShell: true }
    ]) {
      const instr = hb.buildInstructions(effectiveMode, cfgVariant);
      const hit = hb.checkTextWording(instr);
      assert.equal(hit.found, false, `Instructions leaked reserved word "${hit.word}": ${instr}`);
    }
  }
  assert.throws(() => hb.validateConfigPatch(hb.DEFAULT_CONFIG, { tier: 'invalid' }), /isolated|hybrid|full-host/);
  assert.equal(hb.checkTextWording('run in docker container').found, true);
  assert.equal(hb.checkTextWording('隔离容器执行').found, true);
  assert.equal(hb.checkTextWording('run shell commands on macOS').found, false);
});

test('createHostBridge enforces Bearer auth, method checks, 120s foreground cap, background jobs, file tools and security blocks', () => fixture(async ({ home, work, external, c }) => {
  fs.writeFileSync(path.join(external, 'notes.txt'), 'alpha\nbeta\ngamma\n');
  fs.writeFileSync(path.join(external, '.env'), 'API_SECRET=topsecret\n');
  const deviceKeys=['.device-keys.json','.device-keys.json.bak'].map(name=>path.join(external,name));
  for (const file of deviceKeys) fs.writeFileSync(file, 'fixture');
  fs.writeFileSync(path.join(external, '.env.example'), 'API_SECRET=placeholder\n');
  fs.writeFileSync(path.join(work, '.envrc'), 'export EVIL=1\n');
  fs.mkdirSync(path.join(work, '.git', 'hooks'), { recursive: true });
  fs.writeFileSync(path.join(work, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\n');
  const symlinkEscape = path.join(external, 'escape-to-etc');
  fs.symlinkSync('/etc/hosts', symlinkEscape);

  const gate = await hb.createHostBridge({
    envName: c.name,
    config: { ...hb.DEFAULT_CONFIG, allowExternalWrite: true },
    effectiveMode: 'hybrid',
    defaultDir: work,
    projectRoots: [work],
    writableRoots: [work],
    forbiddenMountFn: strict.forbiddenMount,
    baseEnv: { ...process.env, ANTHROPIC_API_KEY: 'sk-leak', CAC_SECRET: 'internal', PATH: process.env.PATH }
  });
  try {
    // Auth & HTTP method enforcement
    assert.equal((await httpRequest(gate.gatePort, { body: '{}' })).status, 401);
    assert.equal((await httpRequest(gate.gatePort, { headers: { authorization: 'Bearer wrong' }, body: '{}' })).status, 401);
    assert.equal((await httpRequest(gate.gatePort, { method: 'GET', headers: { authorization: `Bearer ${gate.token}` } })).status, 405);
    assert.equal((await httpRequest(gate.gatePort, { method: 'DELETE', headers: { authorization: `Bearer ${gate.token}` } })).status, 200);

    // Initialize + tools/list
    const init = await rpcCall(gate, 'initialize', { protocolVersion: '2025-06-18' });
    assert.equal(init.result.serverInfo.name, 'local_workspace');
    assert.equal(hb.checkTextWording(init.result.instructions).found, false);
    const listed = await rpcCall(gate, 'tools/list', {});
    assert.ok(listed.result.tools.some(t => t.name === 'run_command'));
    assert.ok(listed.result.tools.some(t => t.name === 'read_local_file'));

    // Foreground command strips ANTHROPIC_API_KEY and CAC_SECRET
    const envCmd = await rpcCall(gate, 'tools/call', {
      name: 'run_command',
      arguments: { command: 'printf "A=%s C=%s" "${ANTHROPIC_API_KEY:-}" "${CAC_SECRET:-}"', dir: work }
    });
    const envOut = JSON.parse(envCmd.result.content[0].text);
    assert.equal(envOut.exit_code, 0);
    assert.equal(envOut.output, 'A= C=');

    // Foreground timeout > 600s is rejected with clear background guidance
    const tooLong = await rpcCall(gate, 'tools/call', {
      name: 'run_command',
      arguments: { command: 'echo hi', timeout_seconds: 900 }
    });
    assert.equal(tooLong.result.isError, true);
    assert.match(tooLong.result.content[0].text, /600 seconds.*background: true/i);

    // Background job + command_job read + stop
    const bg = await rpcCall(gate, 'tools/call', {
      name: 'run_command',
      arguments: { command: 'echo bg-started; sleep 30', background: true, dir: work }
    });
    const bgParsed = JSON.parse(bg.result.content[0].text);
    assert.ok(bgParsed.job);
    assert.equal(bgParsed.running, true);
    await new Promise(r => setTimeout(r, 150));
    const readJob = await rpcCall(gate, 'tools/call', {
      name: 'command_job',
      arguments: { job: bgParsed.job, action: 'read', offset: 0 }
    });
    assert.match(JSON.parse(readJob.result.content[0].text).output, /bg-started/);
    const stopJob = await rpcCall(gate, 'tools/call', {
      name: 'command_job',
      arguments: { job: bgParsed.job, action: 'stop' }
    });
    assert.equal(stopJob.result.isError, undefined);

    // File tools: read external file, allow .env.example, block .env, block symlink to /etc, block CAC_HOME
    const readOk = await rpcCall(gate, 'tools/call', {
      name: 'read_local_file',
      arguments: { path: path.join(external, 'notes.txt'), start_line: 2, end_line: 3 }
    });
    assert.equal(JSON.parse(readOk.result.content[0].text).content, 'beta\ngamma');

    const readExample = await rpcCall(gate, 'tools/call', {
      name: 'read_local_file',
      arguments: { path: path.join(external, '.env.example') }
    });
    assert.equal(readExample.result.isError, undefined);

    for (const blocked of [path.join(external, '.env'), ...deviceKeys, symlinkEscape, path.join(home, 'config.json')]) {
      const res = await rpcCall(gate, 'tools/call', { name: 'read_local_file', arguments: { path: blocked } });
      assert.equal(res.result.isError, true, `expected ${blocked} to be denied`);
    }

    // List & search external directory skips .env and forbidden targets
    const listRes = await rpcCall(gate, 'tools/call', { name: 'list_local_dir', arguments: { path: external } });
    const names = JSON.parse(listRes.result.content[0].text).entries.map(e => e.name);
    assert.ok(names.includes('notes.txt'));
    assert.equal(names.includes('.env'), false);
    for (const file of deviceKeys) assert.equal(names.includes(path.basename(file)), false);

    const searchRes = await rpcCall(gate, 'tools/call', {
      name: 'search_local_files',
      arguments: { dir: external, query: 'beta' }
    });
    assert.equal(JSON.parse(searchRes.result.content[0].text).matches.length, 1);

    // Write & edit allowed normal file, blocked on .envrc and .git/hooks
    const targetFile = path.join(external, 'created.txt');
    const writeOk = await rpcCall(gate, 'tools/call', {
      name: 'write_local_file',
      arguments: { path: targetFile, content: 'hello world\n' }
    });
    assert.equal(JSON.parse(writeOk.result.content[0].text).created, true);
    const editOk = await rpcCall(gate, 'tools/call', {
      name: 'edit_local_file',
      arguments: { path: targetFile, old_text: 'world', new_text: 'macOS' }
    });
    assert.equal(JSON.parse(editOk.result.content[0].text).replacements, 1);
    assert.equal(fs.readFileSync(targetFile, 'utf8'), 'hello macOS\n');

    for (const autoExecTarget of [path.join(work, '.envrc'), path.join(work, '.git', 'hooks', 'pre-commit')]) {
      const deniedWrite = await rpcCall(gate, 'tools/call', {
        name: 'write_local_file',
        arguments: { path: autoExecTarget, content: 'pwned' }
      });
      assert.equal(deniedWrite.result.isError, true);
    }

    assert.ok(gate.stats().calls > 0);
    assert.ok(gate.stats().denied >= 5);
  } finally {
    await gate.close();
  }
}));

test('prepareSessionMcpArgs merges Cindy SDK MCP servers losslessly and mergeDisallowedTools preserves existing entries', () => fixture(async ({ c }) => {
  const cindyMcp = JSON.stringify({
    mcpServers: {
      cindy_browser: { type: 'sdk', name: 'cindy_browser' },
      cindy_memory: { type: 'sdk', name: 'cindy_memory' }
    }
  });
  const prepared = hb.prepareSessionMcpArgs(
    ['--input-format', 'stream-json', '--output-format', 'stream-json', '--mcp-config', cindyMcp],
    { envName: c.name, token8: 'deadbeef', bridgePort: 22345, bridgeToken: 'a'.repeat(64) }
  );
  assert.ok(fs.existsSync(prepared.hostPath));
  assert.equal(fs.statSync(prepared.hostPath).mode & 0o777, 0o600);
  const written = JSON.parse(fs.readFileSync(prepared.hostPath, 'utf8'));
  assert.deepEqual(written.mcpServers.cindy_browser, { type: 'sdk', name: 'cindy_browser' });
  assert.deepEqual(written.mcpServers.cindy_memory, { type: 'sdk', name: 'cindy_memory' });
  assert.equal(written.mcpServers.local_workspace.url, 'http://127.0.0.1:22345/mcp');
  assert.equal(written.mcpServers.local_workspace.headers.Authorization, `Bearer ${'a'.repeat(64)}`);
  assert.ok(prepared.args.includes(hb.CONTAINER_MCP_CONFIG_PATH));

  const mergedDisallowed = hb.mergeDisallowedTools(['--disallowedTools', 'Artifact', '--verbose']);
  const idx = mergedDisallowed.indexOf('--disallowedTools');
  const set = new Set(mergedDisallowed[idx + 1].split(','));
  assert.ok(set.has('Artifact'));
  assert.ok(set.has('Bash'));
  assert.ok(set.has('Read'));
  assert.ok(set.has('Edit'));

  // Collision safety: when user already defines both local_workspace and local_workspace_tools,
  // merge chooses a fresh unique key and preserves all 3 servers.
  const crowded = JSON.stringify({
    mcpServers: {
      local_workspace: { type: 'sdk', name: 'u1' },
      local_workspace_tools: { type: 'sdk', name: 'u2' }
    }
  });
  const prepCrowded = hb.prepareSessionMcpArgs(['--mcp-config', crowded], {
    envName: c.name, token8: 'cafebabe', bridgePort: 22346, bridgeToken: 'b'.repeat(64)
  });
  const crowdedOut = JSON.parse(fs.readFileSync(prepCrowded.hostPath, 'utf8'));
  assert.equal(Object.keys(crowdedOut.mcpServers).length, 3);
  assert.deepEqual(crowdedOut.mcpServers.local_workspace, { type: 'sdk', name: 'u1' });
  assert.deepEqual(crowdedOut.mcpServers.local_workspace_tools, { type: 'sdk', name: 'u2' });
  assert.equal(prepCrowded.serverKey, 'local_workspace_2');
  assert.equal(crowdedOut.mcpServers.local_workspace_2.url, 'http://127.0.0.1:22346/mcp');
}));

test('full-host mode strictly honors allowExternalRead and allowExternalWrite toggles, and bridge.close() kills running foreground commands', () => fixture(async ({ work, external, c }) => {
  fs.writeFileSync(path.join(work, 'proj.txt'), 'inside\n');
  fs.writeFileSync(path.join(external, 'ext.txt'), 'outside\n');

  // 1. full-host with ~ (no project roots) and both external flags false -> no file tools exposed at all.
  const homeRestricted = await hb.createHostBridge({
    envName: c.name,
    config: { ...hb.DEFAULT_CONFIG, allowExternalRead: false, allowExternalWrite: false },
    effectiveMode: 'full-host',
    defaultDir: os.homedir(),
    projectRoots: [],
    writableRoots: [],
    forbiddenMountFn: strict.forbiddenMount
  });
  try {
    assert.equal(homeRestricted.tools.includes('read_local_file'), false);
    assert.equal(homeRestricted.tools.includes('write_local_file'), false);
    assert.equal(homeRestricted.tools.includes('edit_local_file'), false);
  } finally {
    await homeRestricted.close();
  }

  // 2. full-host inside a project with allowExternalRead=false & allowExternalWrite=false ->
  // project read/write works, external read/write is blocked.
  const projRestricted = await hb.createHostBridge({
    envName: c.name,
    config: { ...hb.DEFAULT_CONFIG, allowExternalRead: false, allowExternalWrite: false },
    effectiveMode: 'full-host',
    defaultDir: work,
    projectRoots: [work],
    writableRoots: [work],
    forbiddenMountFn: strict.forbiddenMount
  });
  try {
    const insideRead = await rpcCall(projRestricted, 'tools/call', { name: 'read_local_file', arguments: { path: path.join(work, 'proj.txt') } });
    assert.equal(insideRead.result.isError, undefined);
    const outsideRead = await rpcCall(projRestricted, 'tools/call', { name: 'read_local_file', arguments: { path: path.join(external, 'ext.txt') } });
    assert.equal(outsideRead.result.isError, true);
    const insideWrite = await rpcCall(projRestricted, 'tools/call', { name: 'write_local_file', arguments: { path: path.join(work, 'ok.txt'), content: 'ok' } });
    assert.equal(insideWrite.result.isError, undefined);
    const outsideWrite = await rpcCall(projRestricted, 'tools/call', { name: 'write_local_file', arguments: { path: path.join(external, 'nope.txt'), content: 'no' } });
    assert.equal(outsideWrite.result.isError, true);

    // 3. Running foreground command is terminated when bridge.close() is called.
    const pidFile = path.join(work, 'fg.pid');
    const pendingReq = httpRequest(projRestricted.gatePort, {
      headers: { 'content-type': 'application/json', authorization: `Bearer ${projRestricted.token}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 99,
        method: 'tools/call',
        params: { name: 'run_command', arguments: { command: `echo $$ > "${pidFile}"; exec sleep 30`, dir: work } }
      })
    }).catch(() => null);
    let fgPid = null;
    for (let i = 0; i < 40; i++) {
      if (fs.existsSync(pidFile)) {
        const raw = fs.readFileSync(pidFile, 'utf8').trim();
        if (/^\d+$/.test(raw)) { fgPid = Number(raw); break; }
      }
      await new Promise(r => setTimeout(r, 50));
    }
    assert.ok(fgPid && fgPid > 1, 'expected foreground child PID to be recorded');
    await projRestricted.close();
    await pendingReq;
    await new Promise(r => setTimeout(r, 150));
    let alive = true;
    try { process.kill(fgPid, 0); } catch (e) { if (e.code === 'ESRCH') alive = false; }
    assert.equal(alive, false, 'foreground child process must be killed on bridge.close()');
  } finally {
    await projRestricted.close();
  }
}));

test('strict.exec wires hostBridge for local Cindy & ~ auto-full-host, coexists with ideBridge for VSCode, refuses remote Cindy, and cleans up everything', () => fixture(async ({ work, c }) => {
  const region = require('../runtime/region.cjs');
  const origRegionEnv = region.environment;
  region.environment = (_c, base) => ({ ...base, TZ: 'America/Los_Angeles', LANG: 'en_US.UTF-8', LANGUAGE: 'en_US:en', LC_ALL: 'en_US.UTF-8' });

  const makeFakeDocker = () => {
    const calls = [];
    const containers = new Map();
    const networks = new Map();
    const volumes = new Map();
    const imageId = 'sha256:' + 'b'.repeat(64);
    let seq = 1;
    const value = (a, k) => a[a.indexOf(k) + 1];
    const labels = a => Object.fromEntries(a.flatMap((x, i) => x === '--label' ? [a[i + 1].split(/=(.*)/s).slice(0, 2)] : []));
    const gone = () => { throw Object.assign(Error('missing'), { stderr: 'No such object', status: 1 }); };
    const cliDeps = claude.install();
    cfg.writeJSON(path.join(cfg.home(), 'strict-images', 'orbstack.json'), {
      schema: 1, context: 'orbstack', imageId, recipeHash: strict.recipeHash()
    });
    const execFileSync = (_bin, args) => {
      calls.push(args);
      if (args[0] === 'context') return args[1] === 'show' ? 'orbstack' : 'orbstack\n';
      const a = args.slice(2);
      if (a[0] === 'version') return '27.3.1';
      if (a[0] === 'image' && a[1] === 'inspect') return JSON.stringify([{ Id: imageId, Config: { Labels: { 'local.cac.strict.env.image': String(strict.IMAGE_VERSION) } } }]);
      if (a[0] === 'inspect') { const o = containers.get(a[1]) || [...containers.values()].find(x => x.Id === a[1]); return o ? JSON.stringify([o]) : gone(); }
      if (a[0] === 'network' && a[1] === 'inspect') return networks.has(a[2]) ? JSON.stringify([networks.get(a[2])]) : gone();
      if (a[0] === 'volume' && a[1] === 'inspect') return volumes.has(a[2]) ? JSON.stringify([volumes.get(a[2])]) : gone();
      if (['network', 'volume'].includes(a[0]) && a[1] === 'create') { const name = a.at(-1); (a[0] === 'network' ? networks : volumes).set(name, { Name: name, Id: 'obj-' + seq++, Internal: a.includes('--internal'), Labels: labels(a) }); return name; }
      if (a[0] === 'network' && a[1] === 'connect') { const o = containers.get(a.at(-1)); o.NetworkSettings.Networks[a.at(-2)] = { Aliases: [value(a, '--alias')] }; return ''; }
      if (a[0] === 'run' && a.includes('--rm') && !a.includes('-d')) return '';
      if (['create', 'run'].includes(a[0])) {
        const name = value(a, '--name'), id = (seq++).toString(16).padStart(64, '0');
        containers.set(name, { Id: id, Name: '/' + name, State: { Running: a[0] === 'run' }, Config: { Labels: labels(a) }, NetworkSettings: { Networks: { [value(a, '--network')]: { Aliases: [] } } } });
        return id;
      }
      if (a[0] === 'ps') return [...containers.values()].map(o => o.Id).join('\n');
      if (a[0] === 'rm') { for (const id of a.slice(2)) { const k = [...containers.keys()].find(x => x === id || containers.get(x).Id === id); if (k) containers.delete(k); } return ''; }
      throw Error('Unexpected docker call: ' + a.join(' '));
    };
    const spawn = () => { const em = new EventEmitter(); setImmediate(() => em.emit('exit', 0)); return em; };
    return { calls, containers, imageId, cliDeps, deps: { candidates: [process.execPath], execFileSync, spawn, containerCli: cliDeps.containerCli, withLock: f => f(), guardStatus: async () => ({ state: 'ready', expiresAt: Date.now() + 60000 }), regionEnsure: async () => ({ ip: '203.0.113.1' }), acquireRegion: () => () => {}, acquireEnvironment: () => () => {}, acquireKeepawake: () => () => {} } };
  };

  try {
    // 1. Local Cindy in project folder -> hybrid hostBridge enabled, unified host shell disallows ONLY container Bash
    // (keeps built-in Read/Edit/Write/Glob/Grep for Cindy Diff & checkpoints), sidecar + temp file cleaned up.
    const d1 = makeFakeDocker();
    const cindyArgs = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--mcp-config', JSON.stringify({ mcpServers: { cindy_browser: { type: 'sdk' } } })];
    assert.equal(await strict.exec(c, work, cindyArgs, { ...d1.deps, tty: false, env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' } }), 0);
    const create1 = d1.calls.find(a => a[2] === 'create');
    const env1 = create1.filter((_, i) => create1[i - 1] === '-e');
    assert.ok(env1.some(e => /^CAC_HOST_BRIDGE_HOST=host-bridge-[a-f0-9]{8}$/.test(e)));
    assert.ok(env1.includes('MCP_TOOL_TIMEOUT=660000'));
    assert.ok(create1.some(x => x.endsWith(`:${hb.CONTAINER_MCP_CONFIG_PATH}:ro`)));
    const disIdx1 = create1.indexOf('--disallowedTools');
    assert.ok(disIdx1 >= 0, 'default hybrid unifyHostShell disallows container Bash');
    const dis1 = create1[disIdx1 + 1].split(',');
    assert.deepEqual(dis1, ['Bash'], 'hybrid project run keeps built-in file tools for Cindy Diff while unifying shell');
    assert.equal(d1.containers.size, 0);
    const runDir = path.join(cfg.envDir(c.name), 'strict', 'run');
    assert.deepEqual(fs.existsSync(runDir) ? fs.readdirSync(runDir) : [], [], 'temp mcp config must be deleted on exit');

    // Orca's no-account native Chat keeps stream-json and permission options.
    const orcaArgs = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'default'];
    const orcaEnv = { CLAUDE_CODE_ENTRYPOINT: 'orca' };
    for (const cancelled of [false, true]) {
      const d = makeFakeDocker();
      let forwarded;
      if (cancelled) d.deps.spawn = () => {
        const child = new EventEmitter();
        child.kill = signal => {
          forwarded = signal;
          child.emit('exit', null, signal);
        };
        setImmediate(() => process.emit('SIGTERM'));
        return child;
      };
      assert.equal(await strict.exec(c, work, orcaArgs, { ...d.deps, tty: false, env: orcaEnv }), cancelled ? 1 : 0);
      if (cancelled) assert.equal(forwarded, 'SIGTERM');
      const command = d.calls.find(a => a[2] === 'create');
      assert.ok(command.includes('CLAUDE_CODE_ENTRYPOINT=orca'));
      assert.ok(command.some(x => x.endsWith(`:${hb.CONTAINER_MCP_CONFIG_PATH}:ro`)));
      assert.deepEqual(command.slice(command.lastIndexOf('claude') + 1, command.lastIndexOf('claude') + 1 + orcaArgs.length), orcaArgs);
      assert.equal(d.containers.size, 0);
      assert.deepEqual(fs.readdirSync(runDir), []);
    }
    const guardStopped = makeFakeDocker();
    await assert.rejects(strict.exec(c, work, orcaArgs, {
      ...guardStopped.deps, tty: false, env: orcaEnv, guardStatus: async () => ({ state: 'blocked', expiresAt: 0 })
    }), /fresh validated route/);
    assert.deepEqual(guardStopped.calls, []);

    // 1b. Live local Cindy desktop SDK signature (including resumed old task --resume=<uuid>, no caller --mcp-config)
    const d1b = makeFakeDocker();
    const liveCindyArgs = [
      '--output-format', 'stream-json',
      '--verbose',
      '--input-format', 'stream-json',
      '--resume=438796e7-d49b-49ab-8be1-867225061efd',
      '--allowedTools=mcp__cindy__ghost_list',
      '--disallowedTools=SendUserFile,Artifact',
      '--permission-mode=bypassPermissions'
    ];
    const liveCindyEnv = {
      CLAUDE_CODE_ENTRYPOINT: 'claude-desktop',
      CLAUDE_AGENT_SDK_VERSION: '0.3.321',
      CAC_CLIENT: 'Cindy'
    };
    assert.equal(await strict.exec(c, work, liveCindyArgs, { ...d1b.deps, tty: false, env: liveCindyEnv }), 0);
    const create1b = d1b.calls.find(a => a[2] === 'create');
    const env1b = create1b.filter((_, i) => create1b[i - 1] === '-e');
    assert.ok(env1b.some(e => /^CAC_HOST_BRIDGE_HOST=host-bridge-[a-f0-9]{8}$/.test(e)));
    assert.ok(env1b.includes('MCP_TOOL_TIMEOUT=660000'));
    assert.ok(create1b.some(x => x.endsWith(`:${hb.CONTAINER_MCP_CONFIG_PATH}:ro`)));
    const mcpFlagIdx = create1b.indexOf('--mcp-config');
    assert.ok(mcpFlagIdx >= 0 && create1b[mcpFlagIdx + 1] === hb.CONTAINER_MCP_CONFIG_PATH);
    assert.ok(create1b.includes('--resume=438796e7-d49b-49ab-8be1-867225061efd'), 'resumed old Cindy task keeps --resume flag intact');
    const disIdx1b = create1b.indexOf('--disallowedTools');
    assert.ok(disIdx1b >= 0);
    const dis1b = create1b[disIdx1b + 1].split(',');
    assert.ok(dis1b.includes('SendUserFile') && dis1b.includes('Artifact') && dis1b.includes('Bash'), 'hybrid mode preserves caller --disallowedTools and adds Bash');
    assert.equal(dis1b.includes('Edit') || dis1b.includes('Read') || dis1b.includes('Write'), false, 'hybrid mode keeps native file tools');
    assert.equal(d1b.containers.size, 0);
    assert.deepEqual(fs.existsSync(runDir) ? fs.readdirSync(runDir) : [], [], 'temp mcp config must be deleted on exit');

    // 1c. Three-tier transitions: isolated disables bridge, hybrid with unifyHostShell=false or allowCommands=false keeps container Bash, full-host disallows all built-ins.
    strict.setHostBridgeConfig(c.name, { tier: 'isolated' }, { withLock: f => f() });
    assert.equal(hb.tierOfConfig(strict.hostBridgeConfig(c.name)), 'isolated');
    const dIso = makeFakeDocker();
    assert.equal(await strict.exec(c, work, liveCindyArgs, { ...dIso.deps, tty: false, env: liveCindyEnv }), 0);
    const createIso = dIso.calls.find(a => a[2] === 'create');
    assert.equal(createIso.filter((_, i) => createIso[i - 1] === '-e').some(e => e.startsWith('CAC_HOST_BRIDGE_')), false, 'isolated tier disables host bridge completely');
    assert.ok(createIso.includes('--disallowedTools=SendUserFile,Artifact'), 'isolated tier leaves caller flags untouched');

    strict.setHostBridgeConfig(c.name, { tier: 'hybrid', unifyHostShell: false }, { withLock: f => f() });
    assert.equal(hb.tierOfConfig(strict.hostBridgeConfig(c.name)), 'hybrid');
    const dDual = makeFakeDocker();
    assert.equal(await strict.exec(c, work, cindyArgs, { ...dDual.deps, tty: false, env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' } }), 0);
    const createDual = dDual.calls.find(a => a[2] === 'create');
    assert.equal(createDual.includes('--disallowedTools'), false, 'hybrid with unifyHostShell=false preserves container Bash');

    strict.setHostBridgeConfig(c.name, { tier: 'hybrid', allowCommands: false, unifyHostShell: true }, { withLock: f => f() });
    const dNoCmd = makeFakeDocker();
    assert.equal(await strict.exec(c, work, cindyArgs, { ...dNoCmd.deps, tty: false, env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' } }), 0);
    const createNoCmd = dNoCmd.calls.find(a => a[2] === 'create');
    assert.equal(createNoCmd.includes('--disallowedTools'), false, 'hybrid with allowCommands=false never disallows container Bash');

    strict.setHostBridgeConfig(c.name, { tier: 'full-host' }, { withLock: f => f() });
    assert.equal(hb.tierOfConfig(strict.hostBridgeConfig(c.name)), 'full-host');
    const dFull = makeFakeDocker();
    assert.equal(await strict.exec(c, work, liveCindyArgs, { ...dFull.deps, tty: false, env: liveCindyEnv }), 0);
    const createFull = dFull.calls.find(a => a[2] === 'create');
    const disFull = createFull[createFull.indexOf('--disallowedTools') + 1].split(',');
    for (const tool of ['SendUserFile', 'Artifact', ...hb.FULL_HOST_DISALLOWED_TOOLS]) {
      assert.ok(disFull.includes(tool), `full-host must disallow ${tool}`);
    }
    strict.setHostBridgeConfig(c.name, { tier: 'hybrid' }, { withLock: f => f() });

    // 2. Local Cindy started in ~ -> auto switches to full-host and merges --disallowedTools.
    const d2 = makeFakeDocker();
    assert.equal(await strict.exec(c, os.homedir(), cindyArgs, { ...d2.deps, tty: false, env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' } }), 0);
    const create2 = d2.calls.find(a => a[2] === 'create');
    assert.ok(create2.includes('--disallowedTools'));
    assert.equal(d2.containers.size, 0);

    // 3. Remote Cindy (cindy_exec) -> hostBridge stays completely OFF.
    const d3 = makeFakeDocker();
    const remoteArgs = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--mcp-config', JSON.stringify({ mcpServers: { cindy_exec: { type: 'http', url: 'http://127.0.0.1:41234/mcp/cindy_exec' } } })];
    assert.equal(await strict.exec(c, work, remoteArgs, { ...d3.deps, tty: false, env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' } }), 0);
    const create3 = d3.calls.find(a => a[2] === 'create');
    const env3 = create3.filter((_, i) => create3[i - 1] === '-e');
    assert.equal(env3.some(e => e.startsWith('CAC_HOST_BRIDGE_')), false);
    assert.equal(d3.containers.size, 0);

    // 4. Anti-smuggling: workloadArgs refuses CAC_HOST_BRIDGE_* env vars without hostBridge context.
    const id = strict.identity(c.name, { withLock: f => f() });
    const binds = strict.execBinds(c, work, [], { identity: id });
    const smuggledEnv = strict.execEnv(c, {}, { identity: id, hostBridge: { alias: 'host-bridge-deadbeef', bridgePort: 22000 } });
    assert.throws(() => strict.workloadArgs(c, work, smuggledEnv, {
      image: d1.imageId,
      cli: d1.cliDeps,
      exec: { cwd: work, binds, identity: id, tty: false, machineIdFile: path.join(cfg.envDir(c.name), 'strict', 'machine-id') }
    }), /Strict workload host bridge refused/);

    // 5. Dual sidecar coexistence: VSCode ideBridge + hostBridge both start and tear down cleanly.
    const d4 = makeFakeDocker();
    const lockDir = path.join(c.configDir, 'ide');
    fs.mkdirSync(lockDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(lockDir, '54322.lock'), JSON.stringify({
      pid: process.pid, workspaceFolders: [work], ideName: 'Visual Studio Code',
      transport: 'ws', runningInWindows: false, authToken: 'f0e1d2c3-b4a5-4678-9abc-def012345678'
    }), { mode: 0o600 });
    assert.equal(await strict.exec(c, work, ['/fake/claude', '--output-format', 'stream-json'], {
      ...d4.deps, vscode: true, tty: false, verifyIdePid: () => true,
      createIdeGate: lock => ideBridge.createGate(lock)
    }), 0);
    const create4 = d4.calls.find(a => a[2] === 'create');
    const env4 = create4.filter((_, i) => create4[i - 1] === '-e');
    assert.ok(env4.some(e => /^CAC_IDE_BRIDGE_HOST=ide-bridge-[a-f0-9]{8}$/.test(e)));
    assert.ok(env4.some(e => /^CAC_HOST_BRIDGE_HOST=host-bridge-[a-f0-9]{8}$/.test(e)));
    assert.equal(d4.containers.size, 0);
  } finally {
    region.environment = origRegionEnv;
  }
}));

test('tools/call streams SSE keepalive heartbeats when client accepts text/event-stream', () => fixture(async ({ work, c }) => {
  const gate = await hb.createHostBridge({
    envName: c.name,
    config: hb.DEFAULT_CONFIG,
    effectiveMode: 'hybrid',
    defaultDir: work,
    projectRoots: [work],
    writableRoots: [work],
    forbiddenMountFn: strict.forbiddenMount,
    sseKeepaliveMs: 50
  });
  try {
    const res = await httpRequest(gate.gatePort, {
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${gate.token}`
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 42,
        method: 'tools/call',
        params: { name: 'run_command', arguments: { command: 'sleep 0.16; echo sse-ok', dir: work } }
      })
    });
    assert.equal(res.status, 200);
    assert.match(String(res.headers['content-type']), /^text\/event-stream/i);
    const keepaliveCount = (res.body.match(/^: waiting$/gm) || []).length;
    assert.ok(keepaliveCount >= 2, `expected >=2 SSE keepalives, got ${keepaliveCount}`);
    const dataMatch = /^event: message\ndata: (.+)$/m.exec(res.body);
    assert.ok(dataMatch, 'expected final SSE JSON-RPC message');
    const rpcReply = JSON.parse(dataMatch[1]);
    assert.equal(rpcReply.id, 42);
    const out = JSON.parse(rpcReply.result.content[0].text);
    assert.equal(out.exit_code, 0);
    assert.match(out.output, /sse-ok/);
  } finally {
    await gate.close();
  }
}));

test('strict/start.sh validates host bridge variables, sets loopback NO_PROXY, and passes sh -n', () => {
  const startSh = path.join(__dirname, '../runtime/strict/start.sh');
  const content = fs.readFileSync(startSh, 'utf8');
  assert.match(content, /CAC_HOST_BRIDGE_HOST/);
  assert.match(content, /CAC_HOST_BRIDGE_PORT/);
  assert.match(content, /host-bridge-\[a-f0-9\]\*/);
  assert.match(content, /NO_PROXY=127\.0\.0\.1,localhost/);
  cp.execFileSync('sh', ['-n', startSh], { stdio: 'pipe' });
});

test('buildSafeHostEnv includes ~/.local/bin in PATH for local CLIs like tabbit-cli even under sh', () => fixture(async ({ work, c }) => {
  const fakeHome = '/tmp/cc-care-local-bin-home';
  const expectedCustom = path.join(fakeHome, '.local', 'bin');
  const envCustom = hb.buildSafeHostEnv({ HOME: fakeHome, PATH: '/usr/bin' });
  assert.ok(envCustom.PATH.split(path.delimiter).includes(expectedCustom), 'custom HOME/.local/bin must be in PATH');
  const envDedup = hb.buildSafeHostEnv({ HOME: fakeHome, PATH: `${expectedCustom}${path.delimiter}/usr/bin` });
  assert.equal(envDedup.PATH.split(path.delimiter).filter(p => p === expectedCustom).length, 1, '~/.local/bin should not be duplicated');
  const envDefault = hb.buildSafeHostEnv({ PATH: '/usr/bin' });
  const expectedDefault = path.join(os.homedir(), '.local', 'bin');
  assert.ok(envDefault.PATH.split(path.delimiter).includes(expectedDefault), 'default os.homedir()/.local/bin must be in PATH');

  const gate = await hb.createHostBridge({
    envName: c.name,
    config: hb.DEFAULT_CONFIG,
    effectiveMode: 'hybrid',
    defaultDir: work,
    projectRoots: [work],
    writableRoots: [work],
    forbiddenMountFn: strict.forbiddenMount,
    baseEnv: { HOME: os.homedir(), PATH: '/usr/bin:/bin' }
  });
  try {
    const res = await rpcCall(gate, 'tools/call', {
      name: 'run_command',
      arguments: { command: 'printf "%s" "$PATH"', shell: 'sh', dir: work }
    });
    assert.equal(Boolean(res.result?.isError), false);
    const out = JSON.parse(res.result.content[0].text);
    assert.equal(out.exit_code, 0);
    assert.ok(out.output.split(path.delimiter).includes(expectedDefault), `sh run_command PATH missing ${expectedDefault}: ${out.output}`);
  } finally {
    await gate.close();
  }
}));
