#!/usr/bin/env node
'use strict';
// Standalone real-machine smoke regression for an already-prepared embedded-vz Debian VM.
// Intentionally kept outside test/*.test.cjs so `npm test` stays fast and offline.
//
// Coverage on a real prepared Debian VM:
//   1. First launch (`claude --version`) + VM-local Claude program volume verification
//   2. Program volume reuse on a subsequent launch (regresses Docker create-omits-labels)
//   3. Resumed local Cindy session (`--resume=<uuid>` + live Cindy SDK env + stream-json)
//   4. Live read-only tool calls on `local_workspace` (`initialize`, `tools/list`,
//      `list_local_dir`, `read_local_file`, `run_command` with `shell: 'sh'` verifying
//      `~/.local/bin` in PATH) executed FROM INSIDE the running workload container via
//      start.sh socat -> internal network -> host-bridge sidecar -> Virtio vsock -> host MCP,
//      plus negative isolation verification (`host.docker.internal` & external dir blocked).
//
// Usage:
//   node scripts/smoke-vz-cindy-resume.cjs
//   node scripts/smoke-vz-cindy-resume.cjs --reset-program-volume   # only when 0 VM containers are running

const assert = require('node:assert/strict');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { PassThrough, Writable } = require('node:stream');

const cfg = require('../runtime/config.cjs');
const strict = require('../runtime/strict-container.cjs');
const vz = require('../runtime/vz-runtime.cjs');
const docker = require('../runtime/docker-engine-client.cjs');
const claudeCli = require('../runtime/container-cli.cjs');
const hb = require('../runtime/container-host-bridge.cjs');
const region = require('../runtime/region.cjs');

const VM_CLAUDE_LABEL = 'local.cac.vz.claude-sha256';

function parseArgs(argv) {
  const out = { resetProgramVolume: false, cacHome: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--reset-program-volume') out.resetProgramVolume = true;
    else if (a === '--cac-home' && argv[i + 1]) out.cacHome = path.resolve(argv[++i]);
    else if (a === '--help' || a === '-h') {
      process.stdout.write(
        'Usage: node scripts/smoke-vz-cindy-resume.cjs [--reset-program-volume] [--cac-home <dir>]\n'
      );
      process.exit(0);
    } else {
      throw Error(`Unknown option: ${a}`);
    }
  }
  return out;
}

function bufferSink() {
  const chunks = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      cb();
    }
  });
  return {
    stream,
    text: () => Buffer.concat(chunks).toString('utf8')
  };
}

async function execInContainer(dockerSock, containerId, cmd, stdinText = '') {
  const out = bufferSink();
  const err = bufferSink();
  const input = new PassThrough();
  const runPromise = docker.execInteractive(dockerSock, containerId, cmd, {
    stdin: input,
    stdout: out.stream,
    stderr: err.stream
  });
  if (stdinText) input.end(Buffer.from(stdinText, 'utf8'));
  else input.end();
  const code = await runPromise;
  return { code, stdout: out.text(), stderr: err.text() };
}

function parseHttpJsonBody(rawResponse) {
  const sep = rawResponse.indexOf('\r\n\r\n');
  assert.ok(sep > 0, `Malformed HTTP response from host bridge: ${rawResponse.slice(0, 200)}`);
  const head = rawResponse.slice(0, sep);
  let body = rawResponse.slice(sep + 4);
  const statusMatch = /^HTTP\/1\.[01]\s+(\d+)/.exec(head);
  const status = statusMatch ? Number(statusMatch[1]) : 0;
  if (/transfer-encoding:\s*chunked/i.test(head)) {
    const parts = [];
    let rest = body;
    while (rest.length) {
      const lineEnd = rest.indexOf('\r\n');
      if (lineEnd < 0) break;
      const len = Number.parseInt(rest.slice(0, lineEnd).trim(), 16);
      if (!Number.isFinite(len) || len === 0) break;
      parts.push(rest.slice(lineEnd + 2, lineEnd + 2 + len));
      rest = rest.slice(lineEnd + 2 + len + 2);
    }
    body = parts.join('');
  }
  return { status, head, body, json: body.trim() ? JSON.parse(body) : null };
}

async function mcpPostFromContainer(dockerSock, containerId, bridgePort, authHeader, payload) {
  const bodyBuf = Buffer.from(JSON.stringify(payload), 'utf8');
  const rawReq = [
    'POST /mcp HTTP/1.1',
    `Host: 127.0.0.1:${bridgePort}`,
    `Authorization: ${authHeader}`,
    'Content-Type: application/json',
    'Accept: application/json',
    'Connection: close',
    `Content-Length: ${bodyBuf.length}`,
    '',
    ''
  ].join('\r\n') + bodyBuf.toString('utf8');
  const res = await execInContainer(
    dockerSock,
    containerId,
    ['bash', '-c', 'exec 3<>/dev/tcp/127.0.0.1/"$1"; printf "%s" "$2" >&3; cat <&3', '_', String(bridgePort), rawReq]
  );
  assert.equal(res.code, 0, `in-container MCP request failed (exit ${res.code}): ${res.stderr}`);
  const parsed = parseHttpJsonBody(res.stdout);
  assert.equal(parsed.status, 200, `expected HTTP 200 from local_workspace, got ${parsed.status}: ${parsed.body}`);
  return parsed.json;
}

async function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function startDummyGuard() {
  const server = http.createServer((_req, res) => {
    res.writeHead(403, { 'content-type': 'text/plain' });
    res.end('smoke dummy guard');
  });
  server.on('connect', (_req, socket) => {
    try {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.end();
    } catch {}
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  return {
    port,
    close: () => new Promise(resolve => server.close(() => resolve()))
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.cacHome) process.env.CAC_HOME = opts.cacHome;

  const vzStatusBefore = vz.status({ probeLive: true });
  assert.equal(vzStatusBefore.supported, true, 'embedded-vz requires Apple Silicon macOS 15+');
  assert.equal(vzStatusBefore.prepared, true, 'embedded-vz Debian VM must already be prepared before running smoke');

  if (!vzStatusBefore.running) {
    await vz.ensureRunning();
  }
  const vzLive = vz.status({ probeLive: true });
  assert.equal(vzLive.running, true, 'embedded-vz VM is not running');
  const dockerSock = vzLive.dockerSocketPath;
  assert.ok(dockerSock && fs.existsSync(dockerSock), 'embedded-vz docker.sock missing');

  const st = strict.status({ embeddedVz: true });
  assert.equal(st.available, true, st.reason || 'strict runtime unavailable');
  assert.equal(st.context, 'embedded-vz', `expected embedded-vz context, got ${st.context}`);
  assert.equal(st.imageReady, true, 'cccare-strict:6 image is not ready in embedded-vz');

  const claudeVersionWanted = claudeCli.selected(null);
  const pin = claudeCli.verify(claudeVersionWanted);
  const programVolumeName = 'cccare-claude-' + pin.sha256;
  const programVolumeUrl = '/volumes/' + encodeURIComponent(programVolumeName);

  let programVolumeColdCreated = false;
  if (opts.resetProgramVolume) {
    const running = await docker.request(dockerSock, 'GET', '/containers/json');
    assert.equal(running.statusCode, 200, 'failed to list running VM containers');
    const active = Array.isArray(running.json) ? running.json : [];
    assert.equal(
      active.length,
      0,
      `Refusing --reset-program-volume while ${active.length} container(s) are running in the VM`
    );
    const del = await docker.request(dockerSock, 'DELETE', programVolumeUrl);
    assert.ok(del.statusCode === 204 || del.statusCode === 404, `failed to remove ${programVolumeName}: HTTP ${del.statusCode}`);
    programVolumeColdCreated = true;
  } else {
    const preVol = await docker.request(dockerSock, 'GET', programVolumeUrl);
    programVolumeColdCreated = preVol.statusCode === 404;
  }

  const runToken = crypto.randomBytes(4).toString('hex');
  const smokeEnv = `smoke-vz-${runToken}`;
  const tmpRoot = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cac-vz-smoke-'));
  const projectDir = path.join(tmpRoot, 'project');
  const externalDir = path.join(tmpRoot, 'external-sibling');
  const markerToken = `vz-smoke-${crypto.randomBytes(8).toString('hex')}`;
  const markerFile = path.join(externalDir, 'marker.txt');
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(externalDir, { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'README.md'), '# smoke project\n', 'utf8');
  fs.writeFileSync(markerFile, `${markerToken}\n`, 'utf8');

  const dummyGuard = await startDummyGuard();
  const baseDeps = {
    guardStatus: async () => ({ state: 'ready', expiresAt: Date.now() + 120000 }),
    regionEnsure: async () => ({ timezone: 'America/Los_Angeles', language: 'en-US' }),
    acquireRegion: () => () => {},
    acquireEnvironment: () => () => {}
  };

  const origRegionEnv = region.environment;
  region.environment = (profile, env) => {
    if (profile?.name === smokeEnv) return { ...env, TZ: 'America/Los_Angeles', LANG: 'en_US.UTF-8' };
    return origRegionEnv(profile, env);
  };

  let createdProfile = false;
  try {
    const c = cfg.create(smokeEnv, {
      expectedNode: 'smoke-dummy',
      expectedCountry: 'US',
      mode: 'guarded',
      guardPort: dummyGuard.port,
      upstream: `http://127.0.0.1:${dummyGuard.port === 65535 ? dummyGuard.port - 1 : dummyGuard.port + 1}`,
      region: { mode: 'exit-ip', language: 'en-US' },
      browser: { engine: 'firefox', binary: process.execPath }
    });
    createdProfile = true;
    strict.setBackend(smokeEnv, 'container');
    strict.setHostBridgeConfig(smokeEnv, {
      enabled: true,
      mode: 'hybrid',
      allowCommands: true,
      allowExternalRead: true,
      allowExternalWrite: false
    });

    // Helper: run `claude --version` through real strict.exec + vz-docker-cli and capture stdout.
    const runVersionCheck = async () => {
      let stdout = '';
      let stderr = '';
      let closed = Promise.resolve();
      const code = await strict.exec(c, projectDir, ['--version'], {
        ...baseDeps,
        tty: false,
        hostBridge: false,
        spawn: (cmd, argv, spawnOpts) => {
          const child = cp.spawn(cmd, argv, { ...spawnOpts, stdio: ['pipe', 'pipe', 'pipe'] });
          child.stdout.on('data', b => { stdout += b.toString('utf8'); });
          child.stderr.on('data', b => { stderr += b.toString('utf8'); });
          closed = new Promise(resolve => child.once('close', resolve));
          return child;
        }
      });
      await closed;
      assert.equal(code, 0, `claude --version exited ${code}: ${stderr || stdout}`);
      return stdout.trim();
    };

    // Phase 1: First launch
    const v1 = await runVersionCheck();
    assert.ok(v1.includes(claudeVersionWanted), `expected Claude ${claudeVersionWanted}, got "${v1}"`);
    const vol1 = await docker.request(dockerSock, 'GET', programVolumeUrl);
    assert.equal(vol1.statusCode, 200, 'program volume missing after first launch');
    assert.equal(vol1.json?.Labels?.[VM_CLAUDE_LABEL], pin.sha256, 'program volume SHA-256 label mismatch');
    const createdAt1 = vol1.json.CreatedAt;

    // Phase 2: Reuse existing program volume
    const v2 = await runVersionCheck();
    assert.equal(v2, v1, 'second launch version mismatch');
    const vol2 = await docker.request(dockerSock, 'GET', programVolumeUrl);
    assert.equal(vol2.statusCode, 200, 'program volume missing after second launch');
    assert.equal(vol2.json?.Labels?.[VM_CLAUDE_LABEL], pin.sha256, 'program volume label lost after reuse');
    assert.equal(vol2.json.CreatedAt, createdAt1, 'program volume should be reused rather than recreated');

    // Phase 3 & 4: Resumed old conversation (--resume) + live local_workspace read-only tool call
    const resumeId = crypto.randomUUID();
    const msg1Id = crypto.randomUUID();
    const msg2Id = crypto.randomUUID();
    const isoNow = new Date().toISOString();
    const projectSlug = projectDir.replace(/[^a-zA-Z0-9]/g, '-');
    const sessionDir = path.join(c.configDir, 'projects', projectSlug);
    fs.mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
    const transcriptLines = [
      JSON.stringify({
        parentUuid: null,
        isSidechain: false,
        userType: 'external',
        cwd: projectDir,
        sessionId: resumeId,
        version: claudeVersionWanted,
        type: 'user',
        message: { role: 'user', content: 'smoke ping' },
        uuid: msg1Id,
        timestamp: isoNow
      }),
      JSON.stringify({
        parentUuid: msg1Id,
        isSidechain: false,
        userType: 'external',
        cwd: projectDir,
        sessionId: resumeId,
        version: claudeVersionWanted,
        type: 'assistant',
        message: {
          id: 'msg_smoke_01',
          type: 'message',
          role: 'assistant',
          model: 'claude-sonnet-4-6',
          content: [{ type: 'text', text: 'smoke pong' }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 1, output_tokens: 1 }
        },
        uuid: msg2Id,
        timestamp: isoNow
      })
    ].join('\n') + '\n';
    fs.writeFileSync(path.join(sessionDir, `${resumeId}.jsonl`), transcriptLines, { mode: 0o600 });

    const resumeArgs = [
      '--output-format', 'stream-json',
      '--verbose',
      '--input-format', 'stream-json',
      '--resume', resumeId,
      '--disallowedTools=SendUserFile,Artifact'
    ];
    const cindyEnv = {
      ...process.env,
      CLAUDE_CODE_ENTRYPOINT: 'claude-desktop',
      CLAUDE_AGENT_SDK_VERSION: '0.3.321',
      CAC_CLIENT: 'Cindy'
    };

    let observedGate = null;
    let workloadChild = null;
    let workloadContainerId = null;
    let claudeStdout = '';
    let claudeStderr = '';
    let workloadExited = false;
    let workloadExitCode = null;

    const resumePromise = strict.exec(c, projectDir, resumeArgs, {
      ...baseDeps,
      tty: false,
      env: cindyEnv,
      createHostBridge: async bridgeOpts => {
        observedGate = await hb.createHostBridge(bridgeOpts);
        return observedGate;
      },
      spawn: (cmd, argv, spawnOpts) => {
        workloadContainerId = argv[argv.length - 1];
        workloadChild = cp.spawn(cmd, argv, { ...spawnOpts, stdio: ['pipe', 'pipe', 'pipe'] });
        workloadChild.stdout.on('data', b => { claudeStdout += b.toString('utf8'); });
        workloadChild.stderr.on('data', b => { claudeStderr += b.toString('utf8'); });
        workloadChild.once('exit', code => {
          workloadExited = true;
          workloadExitCode = code;
        });
        return workloadChild;
      }
    });

    // Wait for container to start and remain running while stdin is open.
    const startDeadline = Date.now() + 20000;
    let inspected = null;
    while (Date.now() < startDeadline) {
      if (workloadExited) {
        throw Error(
          `Resumed workload exited before probe (code=${workloadExitCode}): stdout=${claudeStdout.slice(0, 400)} stderr=${claudeStderr.slice(0, 400)}`
        );
      }
      if (workloadContainerId) {
        const res = await docker.request(dockerSock, 'GET', `/containers/${encodeURIComponent(workloadContainerId)}/json`);
        if (res.statusCode === 200 && res.json?.State?.Running) {
          inspected = res.json;
          break;
        }
      }
      await sleep(150);
    }
    assert.ok(inspected, 'Timed out waiting for resumed workload container to reach Running state');
    assert.ok(observedGate, 'Host bridge was not created for resumed local Cindy session');

    // Verify container args, VM-local Claude mount, unified host shell, and zero ExtraHosts on workload.
    const cArgs = inspected.Args || [];
    assert.ok(cArgs.includes('--resume') && cArgs.includes(resumeId), 'container args missing --resume <id>');
    assert.ok(
      cArgs.includes('--mcp-config') && cArgs.includes(hb.CONTAINER_MCP_CONFIG_PATH),
      'container args missing /run/local-mcp/config.json'
    );
    const disIdx = cArgs.indexOf('--disallowedTools');
    assert.ok(disIdx >= 0, 'hybrid default with unifyHostShell must pass merged --disallowedTools');
    const disallowedList = String(cArgs[disIdx + 1] || '').split(',');
    assert.ok(
      disallowedList.includes('SendUserFile') && disallowedList.includes('Artifact') && disallowedList.includes('Bash'),
      `expected SendUserFile,Artifact,Bash in --disallowedTools, got ${cArgs[disIdx + 1]}`
    );
    assert.equal(
      disallowedList.includes('Read') || disallowedList.includes('Edit') || disallowedList.includes('Write'),
      false,
      `hybrid mode must preserve native file tools, got ${cArgs[disIdx + 1]}`
    );
    const claudeMount = (inspected.HostConfig?.Mounts || []).find(m => m.Target === claudeCli.TARGET);
    assert.ok(
      claudeMount && claudeMount.ReadOnly === true && claudeMount.Source === `/var/lib/docker/volumes/${programVolumeName}/_data/claude`,
      'workload missing read-only VM-local Claude program volume mount'
    );
    assert.equal(inspected.HostConfig?.ExtraHosts || null, null, 'workload must never receive host.docker.internal ExtraHosts');

    // Read /run/local-mcp/config.json from inside the running workload container.
    const cfgRead = await execInContainer(dockerSock, workloadContainerId, ['cat', hb.CONTAINER_MCP_CONFIG_PATH]);
    assert.equal(cfgRead.code, 0, `failed to read container MCP config: ${cfgRead.stderr}`);
    const containerMcp = JSON.parse(cfgRead.stdout);
    const lw = containerMcp?.mcpServers?.[hb.SERVER_NAME];
    assert.ok(lw && typeof lw.url === 'string', 'local_workspace missing from container MCP config');
    const urlMatch = /^http:\/\/127\.0\.0\.1:(\d+)\/mcp$/.exec(lw.url);
    assert.ok(urlMatch, `unexpected local_workspace URL: ${lw.url}`);
    const bridgePort = Number(urlMatch[1]);
    const authHeader = lw.headers?.Authorization;
    assert.ok(authHeader && authHeader.startsWith('Bearer '), 'local_workspace Authorization header missing');

    // Wait briefly for start.sh background socat to bind 127.0.0.1:<bridgePort> inside the container.
    let initResp = null;
    const bridgeDeadline = Date.now() + 8000;
    let lastErr = null;
    while (Date.now() < bridgeDeadline) {
      if (workloadExited) {
        throw Error(
          `Resumed workload exited before MCP probe (code=${workloadExitCode}): stdout=${claudeStdout.slice(0, 500)} stderr=${claudeStderr.slice(0, 500)}`
        );
      }
      try {
        initResp = await mcpPostFromContainer(dockerSock, workloadContainerId, bridgePort, authHeader, {
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2025-06-18', clientInfo: { name: 'smoke', version: '1.0' } }
        });
        break;
      } catch (e) {
        lastErr = e;
        await sleep(200);
      }
    }
    assert.ok(initResp, `local_workspace MCP unreachable from inside container: ${lastErr?.message || 'timeout'}`);
    assert.equal(initResp.result?.serverInfo?.name, hb.SERVER_NAME);

    // tools/list
    const listToolsResp = await mcpPostFromContainer(dockerSock, workloadContainerId, bridgePort, authHeader, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
      params: {}
    });
    const toolNames = (listToolsResp.result?.tools || []).map(t => t.name);
    for (const needed of ['list_local_dir', 'read_local_file', 'run_command']) {
      assert.ok(toolNames.includes(needed), `local_workspace missing expected tool ${needed}`);
    }

    // tools/call: list_local_dir on host directory outside the container
    const listDirResp = await mcpPostFromContainer(dockerSock, workloadContainerId, bridgePort, authHeader, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'list_local_dir', arguments: { path: externalDir } }
    });
    assert.equal(Boolean(listDirResp.result?.isError), false, `list_local_dir error: ${JSON.stringify(listDirResp)}`);
    const listPayload = JSON.parse(listDirResp.result.content[0].text);
    assert.ok(
      (listPayload.entries || []).some(e => e.name === 'marker.txt'),
      'list_local_dir did not return external marker.txt'
    );

    // tools/call: read_local_file on host file outside the container
    const readFileResp = await mcpPostFromContainer(dockerSock, workloadContainerId, bridgePort, authHeader, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'read_local_file', arguments: { path: markerFile } }
    });
    assert.equal(Boolean(readFileResp.result?.isError), false, `read_local_file error: ${JSON.stringify(readFileResp)}`);
    const readPayload = JSON.parse(readFileResp.result.content[0].text);
    assert.ok(readPayload.content.includes(markerToken), 'read_local_file content mismatch');

    // tools/call: run_command with shell='sh' verifying ~/.local/bin is in PATH
    const pathResp = await mcpPostFromContainer(dockerSock, workloadContainerId, bridgePort, authHeader, {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'run_command', arguments: { command: 'printf "%s" "$PATH"', shell: 'sh', dir: projectDir } }
    });
    assert.equal(Boolean(pathResp.result?.isError), false, `run_command error: ${JSON.stringify(pathResp)}`);
    const pathPayload = JSON.parse(pathResp.result.content[0].text);
    const expectedLocalBin = path.join(os.homedir(), '.local', 'bin');
    assert.equal(pathPayload.exit_code, 0);
    assert.ok(
      String(pathPayload.output || '').split(':').includes(expectedLocalBin),
      `expected ${expectedLocalBin} in sh PATH, got: ${pathPayload.output}`
    );

    // Negative isolation verification inside the exact same running workload container
    const isoCheck = await execInContainer(dockerSock, workloadContainerId, [
      'bash', '-c',
      'test ! -e "$1" && ! getent hosts host.docker.internal >/dev/null 2>&1',
      '_', externalDir
    ]);
    assert.equal(isoCheck.code, 0, `isolation check failed inside workload: ${isoCheck.stderr}`);

    // Send Cindy SDK initialize control_request on stdin, wait briefly to observe output, then close cleanly
    let claudeStreamOutputReceived = false;
    try {
      workloadChild.stdin.write(
        JSON.stringify({ type: 'control_request', request_id: 'smoke-init', request: { subtype: 'initialize' } }) + '\n'
      );
      await sleep(600);
      claudeStreamOutputReceived = claudeStdout.trim().length > 0;
      workloadChild.stdin.end();
    } catch {}

    const killTimer = setTimeout(() => {
      try { workloadChild?.kill('SIGTERM'); } catch {}
    }, 3000);
    killTimer.unref?.();
    await resumePromise;
    clearTimeout(killTimer);

    const bridgeStats = observedGate.stats();
    assert.ok(bridgeStats.calls >= 3, `expected >=3 host bridge tool calls, got ${bridgeStats.calls}`);

    // Clean up smoke environment containers/network/volume and confirm zero leakage.
    strict.cleanup(smokeEnv);
    const nm = strict.names(smokeEnv);
    const leftoverContainers = await docker.request(
      dockerSock,
      'GET',
      `/containers/json?all=1&filters=${encodeURIComponent(JSON.stringify({ label: [nm.label] }))}`
    );
    assert.equal(leftoverContainers.statusCode, 200);
    assert.equal((leftoverContainers.json || []).length, 0, 'leftover smoke containers remain in VM');
    const leftoverNet = await docker.request(dockerSock, 'GET', `/networks/${encodeURIComponent(nm.network)}`);
    assert.equal(leftoverNet.statusCode, 404, 'leftover smoke network remains in VM');
    const leftoverVol = await docker.request(dockerSock, 'GET', `/volumes/${encodeURIComponent(nm.volume)}`);
    assert.equal(leftoverVol.statusCode, 404, 'leftover smoke home volume remains in VM');

    process.stdout.write(JSON.stringify({
      passed: true,
      context: 'embedded-vz',
      uname: vzLive.uname,
      claudeVersion: v1,
      programVolume: programVolumeName,
      programVolumeColdCreated,
      volumeReuseVerified: true,
      resumeArgsVerified: true,
      claudeStreamOutputReceived,
      localWorkspaceCalls: bridgeStats.byTool,
      localBinInShPath: true,
      isolationVerified: true,
      cleanupVerified: true
    }, null, 2) + '\n');
  } finally {
    region.environment = origRegionEnv;
    if (createdProfile) {
      try { strict.stop(smokeEnv); } catch {}
      try { strict.cleanup(smokeEnv); } catch {}
      try { fs.rmSync(cfg.envDir(smokeEnv), { recursive: true, force: true }); } catch {}
    }
    try { await dummyGuard.close(); } catch {}
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
  }
}

main().catch(err => {
  process.stderr.write(`SMOKE FAILED: ${err?.stack || err?.message || String(err)}\n`);
  process.exit(1);
});
