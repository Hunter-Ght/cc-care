'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const { EventEmitter } = require('node:events');

const cfg = require('../runtime/config.cjs');
const strict = require('../runtime/strict-container.cjs');
const hb = require('../runtime/container-host-bridge.cjs');
const hostExec = require('../runtime/host-exec-files.cjs');
const dockerClient = require('../runtime/docker-engine-client.cjs');
const claudeCli = require('../runtime/container-cli.cjs');
const orca = require('../runtime/orca-integration.cjs');
const activeEnv = require('../runtime/active-environment.cjs');
const release = require('../runtime/release.cjs');
const storage = require('../runtime/storage.cjs');

const hasSqlite3 = (() => {
  try { cp.execFileSync('/usr/bin/sqlite3', ['--version'], { stdio: 'pipe' }); return true; } catch { return false; }
})();

const hasGit = (() => {
  try { cp.execFileSync('git', ['--version'], { stdio: 'pipe' }); return true; } catch { return false; }
})();

function stubContainerCli(version = claudeCli.recommended()) {
  const arch = 'linux-' + process.arch;
  const dir = path.join(cfg.home(), 'software', 'claude-code-linux', version, arch);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'claude');
  const bytes = Buffer.from('#!/bin/sh\necho "' + version + ' (Claude Code)"\n');
  fs.writeFileSync(file, bytes, { mode: 0o555 });
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  cfg.writeJSON(path.join(dir, 'receipt.json'), { schema: 1, version, arch, sha256, at: new Date().toISOString() });
  return {
    version,
    file,
    sha256,
    containerCli: { [version]: { [arch]: { sha256 } } }
  };
}

async function withEnvFixture(fn) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cac-orca-e2e-')));
  const oldHome = process.env.CAC_HOME;
  process.env.CAC_HOME = path.join(tmp, 'cac');
  const work = path.join(tmp, 'work');
  fs.mkdirSync(work, { recursive: true });
  const c = cfg.create('orca-env', {
    mode: 'guarded',
    expectedNode: 'us-exit',
    expectedCountry: 'US',
    region: { mode: 'exit-ip', language: 'en-US' }
  });
  strict.setBackend(c.name, 'container', { withLock: f => f() });
  const cli = stubContainerCli();
  try {
    await fn({ tmp, work, c, cli });
  } finally {
    if (oldHome === undefined) delete process.env.CAC_HOME;
    else process.env.CAC_HOME = oldHome;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function makeFakeDocker(c, cliDeps) {
  const imageId = 'sha256:' + 'e'.repeat(64);
  const calls = [];
  const containers = new Map();
  const networks = new Map();
  const volumes = new Map();
  const imgFile = path.join(cfg.home(), 'strict-images', 'orbstack.json');
  fs.mkdirSync(path.dirname(imgFile), { recursive: true, mode: 0o700 });
  cfg.writeJSON(imgFile, {
    schema: 1,
    context: 'orbstack',
    image: strict.IMAGE,
    imageId,
    recipeHash: strict.recipeHash(),
    preparedAt: new Date().toISOString()
  });
  const execFileSync = (_bin, args) => {
    calls.push(args);
    if (args[0] === 'context') return 'orbstack\n';
    const sub = args.slice(2);
    if (sub[0] === 'info') return JSON.stringify({ ServerVersion: '27.0.0' });
    if (sub[0] === 'image' && sub[1] === 'inspect') {
      return JSON.stringify([{ Id: imageId, Config: { Labels: { 'local.cac.strict.env.image': String(strict.IMAGE_VERSION) } } }]);
    }
    if (sub[0] === 'network' && sub[1] === 'inspect') {
      const n = networks.get(sub[2]);
      if (!n) { const e = Error('No such network'); e.stderr = 'Error: No such network'; throw e; }
      return JSON.stringify([n]);
    }
    if (sub[0] === 'network' && sub[1] === 'create') {
      const name = sub[sub.length - 1];
      networks.set(name, { Id: 'net-' + name, Driver: 'bridge', Internal: true, Labels: { 'local.cac.strict.env': c.name, 'local.cac.strict.home': cfg.hash(path.resolve(cfg.home())) } });
      return 'net-' + name + '\n';
    }
    if (sub[0] === 'network' && sub[1] === 'connect') {
      let alias = null;
      let net = sub[2];
      let cname = sub[3];
      if (sub[2] === '--alias') { alias = sub[3]; net = sub[4]; cname = sub[5]; }
      const obj = containers.get(cname);
      if (obj) obj.NetworkSettings.Networks[net] = { Aliases: alias ? [alias] : [] };
      return '';
    }
    if (sub[0] === 'volume' && sub[1] === 'inspect') {
      const v = volumes.get(sub[2]);
      if (!v) { const e = Error('No such volume'); e.stderr = 'Error: No such volume'; throw e; }
      return JSON.stringify([v]);
    }
    if (sub[0] === 'volume' && sub[1] === 'create') {
      const name = sub[sub.length - 1];
      volumes.set(name, { Name: name, Labels: { 'local.cac.strict.env': c.name, 'local.cac.strict.home': cfg.hash(path.resolve(cfg.home())) } });
      return name + '\n';
    }
    if (sub[0] === 'inspect') {
      const target = sub[1];
      const found = containers.get(target) || [...containers.values()].find(x => x.Id === target);
      if (!found) { const e = Error('No such object'); e.stderr = 'Error: No such object'; throw e; }
      return JSON.stringify([found]);
    }
    if (sub[0] === 'ps') return [...containers.values()].map(x => x.Id).join('\n') + '\n';
    if (sub[0] === 'rm') {
      const target = sub[sub.length - 1];
      for (const [k, v] of containers.entries()) if (k === target || v.Id === target) containers.delete(k);
      return target + '\n';
    }
    if (sub[0] === 'run' && sub.includes('-d')) {
      const name = sub[sub.indexOf('--name') + 1];
      const ep = sub[sub.indexOf('--entrypoint') + 1];
      const imgIdx = sub.indexOf(imageId);
      const id = crypto.createHash('sha256').update(name + calls.length).digest('hex');
      containers.set(name, {
        Id: id, Name: '/' + name, Image: imageId,
        Config: { Entrypoint: [ep], User: '1000:1000', Labels: { 'local.cac.strict.env': c.name, 'local.cac.strict.home': cfg.hash(path.resolve(cfg.home())) } },
        Args: sub.slice(imgIdx + 1),
        HostConfig: { ReadonlyRootfs: true, Privileged: false, CapDrop: ['ALL'], CapAdd: [], SecurityOpt: ['no-new-privileges'] },
        Mounts: [], State: { Running: true, Status: 'running' }, NetworkSettings: { Networks: { bridge: {} } }
      });
      return id + '\n';
    }
    if (sub[0] === 'run') return '';
    if (sub[0] === 'create') {
      const name = sub[sub.indexOf('--name') + 1];
      const id = crypto.createHash('sha256').update(name + calls.length).digest('hex');
      containers.set(name, {
        Id: id, Name: '/' + name, Image: imageId,
        Config: { User: '1000:1000', Labels: { 'local.cac.strict.env': c.name, 'local.cac.strict.home': cfg.hash(path.resolve(cfg.home())) } },
        State: { Running: true, Status: 'running' }, NetworkSettings: { Networks: {} }
      });
      return id + '\n';
    }
    return '';
  };
  const spawn = () => {
    const em = new EventEmitter();
    setImmediate(() => em.emit('exit', 0));
    return em;
  };
  return {
    calls,
    containers,
    imageId,
    deps: {
      candidates: [process.execPath],
      execFileSync,
      spawn,
      containerCli: cliDeps.containerCli,
      withLock: f => f(),
      guardStatus: async () => ({ state: 'ready', expiresAt: Date.now() + 60000 }),
      regionEnsure: async () => ({ ip: '203.0.113.1' }),
      acquireRegion: () => () => {},
      acquireEnvironment: () => () => {},
      acquireKeepawake: () => () => {}
    }
  };
}

function mcpPost(port, token, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: '/mcp',
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${token}`,
        'content-length': Buffer.byteLength(data)
      }
    }, res => {
      const chunks = [];
      res.on('data', d => chunks.push(d));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, json: text ? JSON.parse(text) : null });
      });
    });
    req.on('error', reject);
    req.end(data);
  });
}

function createSyntheticOrcaDb(dbPath, settingsObj, { revision = 36, profileId = 'local-default', splitSettings = false, corruptHash = false } = {}) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
  const payload = JSON.stringify(settingsObj);
  const hash = corruptHash ? '0'.repeat(64) : crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
  const hex = Buffer.from(payload, 'utf8').toString('hex');
  const sql = `
CREATE TABLE profile_state_meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
CREATE TABLE profile_state_documents (
  domain TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL,
  domain_version INTEGER NOT NULL, revision INTEGER NOT NULL,
  updated_at INTEGER NOT NULL, content_hash TEXT NOT NULL
);
CREATE TABLE profile_state_document_parts_meta (
  domain TEXT PRIMARY KEY NOT NULL, domain_version INTEGER NOT NULL,
  revision INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  content_hash TEXT NOT NULL, legacy_revision INTEGER
);
INSERT INTO profile_state_meta (key, value) VALUES ('profile_id', '${profileId}'), ('revision', '${revision}');
INSERT INTO profile_state_documents (domain, payload, domain_version, revision, updated_at, content_hash)
VALUES ('settings', CAST(X'${hex}' AS TEXT), 1, ${revision}, 1798000000000, '${hash}');
${splitSettings ? `INSERT INTO profile_state_document_parts_meta (domain, domain_version, revision, updated_at, content_hash, legacy_revision) VALUES ('settings', 1, ${revision}, 1798000000000, '${hash}', ${revision});` : ''}
`;
  cp.execFileSync('/usr/bin/sqlite3', [dbPath], { input: sql, stdio: ['pipe', 'pipe', 'pipe'] });
  fs.chmodSync(dbPath, 0o600);
}

test('fast --version / -v probe returns verified Linux Claude version in <200ms without Guard or Docker and fails closed if tampered', () => withEnvFixture(async ({ c, work, cli }) => {
  let out = '';
  const fakeStdout = { write(chunk) { out += String(chunk); } };
  let guardCalled = false;
  let dockerCalled = false;
  const start = Date.now();
  const code = await strict.exec(c, work, ['--version'], {
    stdout: fakeStdout,
    containerCli: cli.containerCli,
    guardStatus: async () => { guardCalled = true; throw Error('must not be called'); },
    execFileSync: () => { dockerCalled = true; throw Error('must not be called'); }
  });
  const elapsed = Date.now() - start;
  assert.equal(code, 0);
  assert.equal(guardCalled, false);
  assert.equal(dockerCalled, false);
  assert.match(out, new RegExp(`^${cli.version.replaceAll('.', '\\.')} \\(Claude Code\\)\\n$`));
  assert.ok(elapsed < 500, `expected fast probe, got ${elapsed}ms`);

  // -v works identically
  out = '';
  assert.equal(await strict.exec(c, work, ['-v'], { stdout: fakeStdout, containerCli: cli.containerCli }), 0);
  assert.equal(out.trim(), `${cli.version} (Claude Code)`);

  // Tampered binary must fail closed even on --version
  fs.chmodSync(cli.file, 0o644);
  fs.writeFileSync(cli.file, 'tampered');
  fs.chmodSync(cli.file, 0o555);
  await assert.rejects(
    strict.exec(c, work, ['--version'], { stdout: fakeStdout, containerCli: cli.containerCli }),
    /校验 Claude 程序/
  );
}));

test('full realistic Orca Native Chat args: visuals RO plugin-dir, spaced --add-dir, Orca env vars, scoped git safe.directory, VZ staging, and strict security vetoes', () => withEnvFixture(async ({ tmp, work, c, cli }) => {
  const orcaSupport = path.join(tmp, 'Library', 'Application Support', 'Orca');
  const attachments = path.join(orcaSupport, 'agent-session-attachments');
  const scratch = path.join(orcaSupport, 'chat-scratch', 'a'.repeat(32));
  fs.mkdirSync(attachments, { recursive: true });
  fs.mkdirSync(scratch, { recursive: true });

  // Use real installed Orca visuals plugin if present on this Mac; also test rejection of non-plugin /Applications paths.
  const realOrcaVisuals = '/Applications/Orca.app/Contents/Resources/native-chat-visuals';
  const hasRealVisuals = fs.existsSync(path.join(realOrcaVisuals, '.claude-plugin', 'plugin.json'));

  // Writable --add-dir under /Applications must ALWAYS be refused
  if (hasRealVisuals) {
    assert.throws(
      () => strict.execBinds(c, work, ['--add-dir', realOrcaVisuals]),
      /不能放进隔离容器/
    );
  }
  // Arbitrary /Applications dirs without .claude-plugin/plugin.json must ALWAYS be refused even for --plugin-dir
  if (fs.existsSync('/Applications/Orca.app/Contents/MacOS')) {
    assert.throws(
      () => strict.execBinds(c, work, ['--plugin-dir', '/Applications/Orca.app/Contents/MacOS']),
      /不能放进隔离容器/
    );
  }

  const orcaArgs = [
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    '--replay-user-messages',
    '--include-partial-messages',
    '--setting-sources', 'user,project,local',
    '--permission-mode', 'default',
    '--session-id', '11111111-2222-4333-8444-555555555555',
    '--thinking-display', 'summarized',
    '--await-initialize',
    '--permission-prompt-tool', 'stdio',
    '--settings', '{"fastMode":false}',
    '--add-dir', attachments,
    '--add-dir', scratch,
    ...(hasRealVisuals ? ['--plugin-dir', realOrcaVisuals] : [])
  ];
  const orcaEnv = {
    CLAUDE_CODE_ENTRYPOINT: 'orca',
    CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1',
    CLAUDE_CODE_ENABLE_BG_SHELL_PRESSURE_REAP: '1',
    ORCA_CHAT_SCRATCH_DIR: scratch
  };

  // Run full execBackend with fake Docker
  const region = require('../runtime/region.cjs');
  const origRegionEnv = region.environment;
  region.environment = (_c, base) => ({ ...base, TZ: 'America/Los_Angeles', LANG: 'en_US.UTF-8', LANGUAGE: 'en_US:en', LC_ALL: 'en_US.UTF-8' });
  try {
    const fake = makeFakeDocker(c, cli);
    const code = await strict.exec(c, work, orcaArgs, { ...fake.deps, tty: false, env: orcaEnv });
    assert.equal(code, 0);

    const createCall = fake.calls.find(a => a[2] === 'create');
    assert.ok(createCall, 'must create workload container');
    const envArgs = createCall.filter((_, i) => createCall[i - 1] === '-e');
    assert.ok(envArgs.includes('CLAUDE_CODE_ENTRYPOINT=orca'));
    assert.ok(envArgs.includes('CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1'));
    assert.ok(envArgs.includes('CLAUDE_CODE_ENABLE_BG_SHELL_PRESSURE_REAP=1'));
    assert.ok(envArgs.includes(`ORCA_CHAT_SCRATCH_DIR=${scratch}`));
    assert.ok(envArgs.some(e => /^GIT_CONFIG_COUNT=[1-9]\d*$/.test(e)), 'scoped git safe.directory count must be set');
    assert.ok(envArgs.includes('GIT_CONFIG_KEY_0=safe.directory'));
    assert.ok(envArgs.includes(`GIT_CONFIG_VALUE_0=${work}`));
    assert.ok(envArgs.some(e => /^CAC_HOST_BRIDGE_HOST=host-bridge-[a-f0-9]{8}$/.test(e)), 'local_workspace bridge must be enabled for Orca Native Chat');

    const mountArgs = createCall.filter((_, i) => createCall[i - 1] === '-v');
    assert.ok(mountArgs.includes(`${attachments}:${attachments}`), 'attachments dir mounted rw at exact host path');
    assert.ok(mountArgs.includes(`${scratch}:${scratch}`), 'chat-scratch dir mounted rw at exact host path');
    if (hasRealVisuals) {
      assert.ok(mountArgs.includes(`${realOrcaVisuals}:${realOrcaVisuals}:ro`), 'Orca native-chat-visuals mounted read-only');
      // Verify VZ slot translation stages read-only visuals dir into session-files (0 VirtioFS slots consumed for it!)
      // (Note: strict.exec already cleaned up the ephemeral host-bridge *-mcp.json on exit, so exclude it here.)
      const sessionFilesDir = path.join(tmp, 'vz-session-files');
      fs.mkdirSync(sessionFilesDir, { recursive: true });
      const durableMounts = mountArgs.filter(b => !b.includes(`:${hb.CONTAINER_MCP_CONFIG_PATH}:ro`));
      const translated = dockerClient.translateMountsForVZSlots({
        binds: durableMounts,
        sessionFilesDir,
        existingSlots: {},
        maxSlots: 16
      });
      const visualsBind = translated.binds.find(b => b.endsWith(`:${realOrcaVisuals}:ro`));
      assert.ok(visualsBind && visualsBind.startsWith('/mnt/cccare-static/session-files/'), 'RO native-chat-visuals should be copy-staged into static session-files, not occupy a VirtioFS slot');
      assert.equal(translated.newSlots.some(s => s.path === realOrcaVisuals), false, '/Applications path must not be shared via VirtioFS slot');
    }

    // Unmounted ORCA_CHAT_SCRATCH_DIR must NEVER leak into container env
    const id = strict.identity(c.name);
    const binds = strict.execBinds(c, work, [], { identity: id });
    const envStripped = strict.execEnv(c, {
      CLAUDE_CODE_ENTRYPOINT: 'orca',
      CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: 'invalid',
      ORCA_CHAT_SCRATCH_DIR: '/etc/passwd'
    }, { identity: id, binds });
    assert.equal(envStripped.ORCA_CHAT_SCRATCH_DIR, undefined);
    assert.equal(envStripped.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS, undefined);

    // Wildcard safe.directory '*' must be rejected by assertWorkload
    const fakeArgs = strict.workloadArgs(c, work, strict.execEnv(c, {}, { identity: id, binds }), {
      exec: { cwd: work, binds, identity: id, tty: false },
      cli: cli.containerCli
    });
    const tampered = [...fakeArgs.args];
    const idx = tampered.findIndex(x => x.startsWith('GIT_CONFIG_VALUE_0='));
    assert.ok(idx >= 0);
    tampered[idx] = 'GIT_CONFIG_VALUE_0=*';
    assert.throws(() => strict.assertWorkload(tampered, c.name, fakeArgs.mounts, { exec: true, cli: cli.containerCli }), /environment refused/);
  } finally {
    region.environment = origRegionEnv;
  }
}));

test('real end-to-end Git repo + linked Git worktree + files + brew/PATH via local_workspace host bridge', { skip: !hasGit }, () => withEnvFixture(async ({ tmp, c }) => {
  // Create a real Git repo + a real linked Git worktree (like Orca's ~/orca/workspaces/<repo>/<branch>)
  const mainRepo = path.join(tmp, 'repos', 'demo-app');
  const orcaWorkspaces = path.join(tmp, 'orca', 'workspaces', 'demo-app');
  const wtDir = path.join(orcaWorkspaces, 'feat-orca');
  const attachments = path.join(tmp, 'Library', 'Application Support', 'Orca', 'agent-session-attachments');
  fs.mkdirSync(mainRepo, { recursive: true });
  fs.mkdirSync(orcaWorkspaces, { recursive: true });
  fs.mkdirSync(attachments, { recursive: true });

  const git = (cwd, args) => cp.execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test User',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test User',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
  });
  git(mainRepo, ['init', '-b', 'main']);
  fs.writeFileSync(path.join(mainRepo, 'README.md'), 'hello world\n');
  fs.writeFileSync(path.join(mainRepo, '.envrc'), 'export SAFE=1\n');
  fs.writeFileSync(path.join(mainRepo, '.env'), 'SECRET_TOKEN=topsecret\n');
  git(mainRepo, ['add', 'README.md']);
  git(mainRepo, ['commit', '-m', 'initial commit']);
  git(mainRepo, ['worktree', 'add', '-b', 'feat/orca-test', wtDir]);

  // Verify container binds for linked worktree protect .git pointer, external hooks & config :ro
  const wtBinds = hostExec.worktreeGitBinds(wtDir);
  assert.equal(wtBinds.mounts.length, 1, 'linked worktree mounts external .git commonDir');
  assert.equal(fs.realpathSync(wtBinds.mounts[0].source), fs.realpathSync(path.join(mainRepo, '.git')));
  assert.ok(wtBinds.overlays.some(o => o.rule === '.git/hooks' && o.readOnly));
  assert.ok(wtBinds.overlays.some(o => o.rule === '.git/config' && o.readOnly));

  const execBinds = strict.execBinds(c, wtDir, ['--add-dir', attachments]);
  const bindByPath = new Map(execBinds.map(b => [b.path, b]));
  assert.equal(bindByPath.get(path.join(wtDir, '.git'))?.readOnly, true, 'worktree .git pointer must be :ro');
  assert.equal(bindByPath.get(path.join(mainRepo, '.git', 'hooks'))?.readOnly, true, 'external .git/hooks must be :ro');
  assert.equal(bindByPath.get(path.join(mainRepo, '.git', 'config'))?.readOnly, true, 'external .git/config must be :ro');

  // Verify VZ slot translation handles linked worktree + overlays + spaced attachments cleanly
  const vzStage = path.join(tmp, 'vz-stage');
  fs.mkdirSync(vzStage, { recursive: true });
  const rawBinds = execBinds.map(b => `${b.source || b.path}:${b.path}${b.readOnly ? ':ro' : ''}`);
  const vzTranslated = dockerClient.translateMountsForVZSlots({
    binds: rawBinds,
    sessionFilesDir: vzStage,
    existingSlots: {},
    maxSlots: 16
  });
  assert.ok(vzTranslated.binds.some(b => b.endsWith(`:${path.join(mainRepo, '.git', 'hooks')}:ro`)));
  assert.ok(vzTranslated.binds.some(b => b.endsWith(`:${attachments}`)));

  // Start REAL host-bridge MCP server using Finder-like minimal PATH (as Electron/Orca does!)
  const finderMinimalEnv = {
    HOME: process.env.HOME,
    USER: process.env.USER,
    LOGNAME: process.env.LOGNAME,
    SHELL: '/bin/zsh',
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin'
  };
  const projectRoots = [...new Set(execBinds.filter(b => !b.path.endsWith('/.claude')).map(b => b.source || b.path))];
  const writableRoots = [...new Set(execBinds.filter(b => !b.readOnly && !b.path.endsWith('/.claude')).map(b => b.source || b.path))];
  const bridge = await hb.createHostBridge({
    envName: c.name,
    config: { enabled: true, mode: 'full-host', allowCommands: true, allowExternalRead: true, allowExternalWrite: false, protectCredentialFiles: true },
    effectiveMode: 'full-host',
    defaultDir: wtDir,
    projectRoots,
    writableRoots,
    forbiddenMountFn: strict.forbiddenMount,
    baseEnv: finderMinimalEnv
  });
  try {
    const callTool = async (name, args) => {
      const r = await mcpPost(bridge.gatePort, bridge.token, {
        jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args }
      });
      assert.equal(r.status, 200);
      return r.json.result;
    };

    // 1. Homebrew & PATH ordering from Finder-minimal env
    const pathRes = await callTool('run_command', { command: 'echo "$PATH"' });
    assert.equal(pathRes.isError, undefined);
    const pathData = JSON.parse(pathRes.content[0].text);
    assert.equal(pathData.exit_code, 0);
    const parts = pathData.output.trim().split(':');
    const hbIdx = parts.indexOf('/opt/homebrew/bin');
    const usrIdx = parts.indexOf('/usr/bin');
    assert.ok(hbIdx >= 0 && usrIdx >= 0 && hbIdx < usrIdx, `/opt/homebrew/bin (${hbIdx}) must precede /usr/bin (${usrIdx}) in PATH`);
    if (process.platform === 'darwin' && fs.existsSync('/opt/homebrew/bin/brew')) {
      const brewRes = await callTool('run_command', { command: 'which brew && echo "PREFIX=$HOMEBREW_PREFIX" && brew --version' });
      const brewData = JSON.parse(brewRes.content[0].text);
      assert.equal(brewData.exit_code, 0, brewData.output);
      assert.match(brewData.output, /\/opt\/homebrew\/bin\/brew/);
      assert.match(brewData.output, /PREFIX=\/opt\/homebrew/);
      assert.match(brewData.output, /Homebrew /);
    }

    // 2. Full Git workflow inside real linked worktree
    const writeRes = await callTool('write_local_file', { path: 'hello.txt', content: 'line1\nline2\n' });
    assert.equal(writeRes.isError, undefined);
    const editRes = await callTool('edit_local_file', { path: 'hello.txt', old_text: 'line2', new_text: 'line2-edited' });
    assert.equal(editRes.isError, undefined);
    const readRes = await callTool('read_local_file', { path: 'hello.txt' });
    assert.match(readRes.content[0].text, /line2-edited/);

    const gitRes = await callTool('run_command', {
      command: 'git branch --show-current && git status --short && git add hello.txt && git -c user.name=Test -c user.email=test@example.com commit -m "worktree edit" && git log -1 --oneline'
    });
    const gitData = JSON.parse(gitRes.content[0].text);
    assert.equal(gitData.exit_code, 0, gitData.output);
    assert.match(gitData.output, /feat\/orca-test/);
    assert.match(gitData.output, /worktree edit/);

    // 3. Attachments dir (with spaces in path) is readable & writable
    const attFile = path.join(attachments, 'note.txt');
    const attWrite = await callTool('write_local_file', { path: attFile, content: 'attachment-ok' });
    assert.equal(attWrite.isError, undefined);
    const attRead = await callTool('read_local_file', { path: attFile });
    assert.match(attRead.content[0].text, /attachment-ok/);

    // 4. Security boundaries: auto-exec files, .git hooks/config, and credentials MUST stay blocked!
    const hookWrite = await callTool('write_local_file', { path: path.join(mainRepo, '.git', 'hooks', 'pre-commit'), content: '#!/bin/sh\necho pwn\n' });
    assert.equal(hookWrite.isError, true, '.git/hooks write must be blocked');
    const gitCfgWrite = await callTool('write_local_file', { path: path.join(mainRepo, '.git', 'config'), content: '[core]\nhooksPath=/tmp\n' });
    assert.equal(gitCfgWrite.isError, true, '.git/config write must be blocked');
    const envrcWrite = await callTool('write_local_file', { path: path.join(wtDir, '.envrc'), content: 'echo pwn' });
    assert.equal(envrcWrite.isError, true, '.envrc auto-exec write must be blocked');
    const secretRead = await callTool('read_local_file', { path: path.join(mainRepo, '.env') });
    assert.equal(secretRead.isError, true, '.env credential read must be blocked');
  } finally {
    await bridge.close();
  }
}));

test('orca-integration status/apply: read-only audit, running refusal, schema/hash safety, atomic offline apply with backup, and fail-closed runActive', { skip: !hasSqlite3 }, () => withEnvFixture(async ({ tmp, c, cli }) => {
  // Create pinned launcher for env
  const pinned = orca.pinnedLauncherPath(c.name);
  fs.mkdirSync(path.dirname(pinned), { recursive: true, mode: 0o700 });
  fs.writeFileSync(pinned, '#!/bin/sh\nexit 0\n', { mode: 0o700 });

  // Create synthetic Orca data directory with spaces in path
  const orcaDir = path.join(tmp, 'Application Support', 'Orca');
  const dbPath = path.join(orcaDir, 'profiles', 'local-default', 'profile-state.db');
  fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(orcaDir, 'orca-profile-index.json'), JSON.stringify({
    schemaVersion: 1,
    activeProfileId: 'local-default',
    profiles: [{ id: 'local-default', name: 'Personal' }]
  }));

  const initialSettings = {
    claudeOAuthUsageEnabled: true,
    agentCmdOverrides: { codex: '/usr/local/bin/codex' },
    agentDefaultArgs: { claude: '--dangerously-skip-permissions --model sonnet --settings "/tmp/My  Project/settings.json"' },
    agentPermissionDefault: 'full-access',
    agentPermissionOverrides: {},
    nativeChatPermissionMode: 'full-access',
    agentDefaultEnv: { claude: { CLAUDE_CONFIG_DIR: c.configDir, KEEP_ME: '1' } },
    nativeChatInlineVisuals: true,
    customSecretLikeField: 'DO_NOT_LEAK_ME',
    unrelatedPref: { nested: [1, 2, 3] }
  };
  createSyntheticOrcaDb(dbPath, initialSettings, { revision: 36 });

  const deps = { dataDir: orcaDir, appInstalled: true, isRunning: () => ({ running: true, pids: [4242] }) };

  // 1. Read-only status detects all 4 issues and NEVER leaks unrelated/secret fields
  const st1 = orca.status(c.name, deps);
  assert.equal(st1.installed, true);
  assert.equal(st1.running, true);
  assert.equal(st1.schemaSupported, true);
  assert.equal(st1.hashValid, true);
  assert.equal(st1.canAutoApply, true);
  assert.equal(st1.ready, false);
  assert.equal(st1.usagePollingDisabled, false);
  assert.equal(st1.permissionsSafe, false);
  assert.equal(st1.configDirClean, false);
  assert.equal(st1.binding, 'empty');
  assert.equal(JSON.stringify(st1).includes('DO_NOT_LEAK_ME'), false, 'status must never leak unrelated settings');
  assert.deepEqual(st1.issues.map(i => i.code).sort(), ['command-not-bound', 'config-dir-leaked', 'full-access-enabled', 'usage-polling-enabled']);

  // 2. apply() MUST refuse while Orca is running (zero DB modification, zero backups)
  assert.throws(() => orca.apply(c.name, { mode: 'pinned' }, deps), /Orca 正在运行/);
  assert.equal(fs.readdirSync(path.dirname(dbPath)).filter(n => n.includes('.cc-care-backup-')).length, 0);

  // 3. apply() when offline succeeds cleanly (pinned mode, auto-quotes path with spaces!)
  const offlineDeps = { ...deps, isRunning: () => ({ running: false, pids: [] }) };
  const resPinned = orca.apply(c.name, { mode: 'pinned', safePermissions: true }, offlineDeps);
  assert.equal(resPinned.applied, true);
  assert.ok(resPinned.backupPath && fs.existsSync(resPinned.backupPath), 'must create 0600 backup before write');
  assert.equal(fs.statSync(resPinned.backupPath).mode & 0o077, 0, 'backup file must be 0600');
  assert.equal(resPinned.status.ready, true);
  assert.equal(resPinned.status.binding, 'pinned-current');
  assert.equal(resPinned.status.usagePollingDisabled, true);
  assert.equal(resPinned.status.permissionsSafe, true);
  assert.equal(resPinned.status.configDirClean, true);
  assert.equal(resPinned.status.hashValid, true);

  // Verify raw DB contents: revision incremented to 37, unrelated keys untouched, other agent overrides untouched, sha256 valid
  const afterDb = orca.readSettingsFromDb(dbPath);
  assert.equal(afterDb.ok, true);
  assert.equal(afterDb.hashValid, true);
  assert.equal(afterDb.metaRevision, 37);
  assert.equal(afterDb.rowRevision, 37);
  assert.equal(afterDb.settings.claudeOAuthUsageEnabled, false);
  assert.equal(afterDb.settings.agentCmdOverrides.codex, '/usr/local/bin/codex');
  assert.equal(afterDb.settings.agentCmdOverrides.claude, orca.shellQuoteCommand(pinned));
  assert.equal(afterDb.settings.agentDefaultArgs.claude, '--model sonnet --settings "/tmp/My  Project/settings.json"');
  assert.equal(afterDb.settings.agentPermissionOverrides.claude, 'ask');
  assert.equal(afterDb.settings.agentDefaultEnv.claude.CLAUDE_CONFIG_DIR, undefined);
  assert.equal(afterDb.settings.agentDefaultEnv.claude.KEEP_ME, '1');
  assert.deepEqual(afterDb.settings.unrelatedPref, { nested: [1, 2, 3] });

  // 4. Re-applying same config is a safe no-op
  const resNoop = orca.apply(c.name, { mode: 'pinned', safePermissions: true }, offlineDeps);
  assert.equal(resNoop.applied, false);
  assert.equal(resNoop.alreadyConfigured, true);

  // 5. Switching to active-follow mode generates ~/.cac/bin/claude-active (0700) and binds Orca to it
  const resActive = orca.apply(c.name, { mode: 'active', safePermissions: true }, offlineDeps);
  assert.equal(resActive.applied, true);
  assert.equal(resActive.status.ready, true);
  assert.equal(resActive.status.binding, 'active-follow');
  assert.equal(resActive.status.activeLauncherReady, true);
  const activeScript = fs.readFileSync(orca.activeLauncherPath(), 'utf8');
  assert.match(activeScript, /run-active -- "\$@"/);

  const start = cp.spawnSync(resActive.status.activeLauncher, [], { encoding: 'utf8' });
  assert.equal(start.status, 1);
  assert.match(start.stderr, /没有运行中的 CC Care Guard/);
  const unusedId = 'old-' + 'a'.repeat(16);
  const unused = path.join(cfg.home(), 'releases', unusedId);
  fs.mkdirSync(unused, { mode: 0o700 });
  fs.writeFileSync(path.join(unused, '.complete'), unusedId);
  const storageDeps = { processes: () => '', homedir: () => tmp };
  const scan = storage.scan(storageDeps);
  assert.deepEqual(scan.warnings, []);
  assert.deepEqual(scan.items.find(item => item.relative === path.join('releases', release.identity())).references,
    ['Orca 活跃环境启动器']);
  assert.equal(storage.autoPrune(storageDeps).completed, 1);
  assert.equal(fs.existsSync(unused), false);
  assert.equal(fs.existsSync(release.runtimeEntry()), true);

  // A previously generated launcher could point to the release directory instead of the CLI.
  fs.writeFileSync(resActive.status.activeLauncher, activeScript.replace(release.runtimeEntry(), path.dirname(path.dirname(release.runtimeEntry()))));
  const broken = orca.status(c.name, offlineDeps);
  assert.equal(broken.ready, false);
  assert.ok(broken.issues.some(issue => issue.code === 'launcher-not-ready'));
  const repaired = orca.apply(c.name, { mode: 'active' }, offlineDeps);
  assert.equal(repaired.applied, true);
  assert.equal(repaired.status.ready, true);
  assert.equal(repaired.backupPath, null);

  // 6. Corrupted hash or split settings domain MUST fail closed without touching DB
  const corruptDb = path.join(tmp, 'corrupt', 'profiles', 'local-default', 'profile-state.db');
  createSyntheticOrcaDb(corruptDb, initialSettings, { corruptHash: true });
  const corruptStatus = orca.status(c.name, { dataDir: path.join(tmp, 'corrupt'), appInstalled: true, isRunning: () => false });
  assert.equal(corruptStatus.hashValid, false);
  assert.equal(corruptStatus.canAutoApply, false);
  assert.throws(() => orca.apply(c.name, { mode: 'pinned' }, { dataDir: path.join(tmp, 'corrupt'), isRunning: () => false }), /哈希不一致|未通过核对/);

  const splitDb = path.join(tmp, 'split', 'profiles', 'local-default', 'profile-state.db');
  createSyntheticOrcaDb(splitDb, initialSettings, { splitSettings: true });
  assert.throws(() => orca.apply(c.name, { mode: 'pinned' }, { dataDir: path.join(tmp, 'split'), isRunning: () => false }), /分片存储/);

  // 7. Fail-closed runActive: 0 active Guards -> refuse chat, allow fast --version; 2 active Guards -> refuse; 1 active Guard -> delegate
  let versionOut = '';
  const codeVer = await orca.runActive(['--version'], {
    activeEnvironment: { list: () => [] },
    containerCli: cli.containerCli,
    stdout: { write(s) { versionOut += String(s); } }
  });
  assert.equal(codeVer, 0);
  assert.equal(versionOut.trim(), `${cli.version} (Claude Code)`);

  await assert.rejects(
    orca.runActive(['--input-format', 'stream-json', '--output-format', 'stream-json'], {
      activeEnvironment: { list: () => [] }
    }),
    /没有运行中的 CC Care Guard/
  );
  await assert.rejects(
    orca.runActive(['--model', 'sonnet'], {
      activeEnvironment: {
        list: () => [
          { environment: c.name, state: 'active', pid: process.pid },
          { environment: 'second-env', state: 'active', pid: process.pid }
        ]
      }
    }),
    /同时有 2 个环境/
  );

  strict.setBackend(c.name, 'native', { withLock: f => f() });
  activeEnv.claim(c, { pid: process.pid });
  try {
    await assert.rejects(orca.runActive([]), /只能启动有 Guard 保护的隔离容器环境/);
  } finally {
    activeEnv.release(c, { pid: process.pid });
    strict.setBackend(c.name, 'container', { withLock: f => f() });
  }

  let delegated = null;
  activeEnv.claim(c, { pid: process.pid });
  const runCode = await orca.runActive(['--input-format', 'stream-json', '--output-format', 'stream-json'], {
    launch: {
      run: async (loaded, args, vscode, options) => {
        delegated = { env: loaded.name, args, vscode, options };
        return 0;
      }
    }
  });
  assert.equal(runCode, 0);
  assert.deepEqual(delegated, {
    env: c.name,
    args: ['--input-format', 'stream-json', '--output-format', 'stream-json'],
    vscode: false,
    options: { requireContainer: true }
  });
}));


test('Orca permission cleanup preserves quoted values, escaped spaces and positional arguments', () => {
  const preserved = '--settings "/tmp/My  Project/settings.json" --append-system-prompt "mention --dangerously-skip-permissions here"';
  assert.equal(orca.stripSkipPermissionsArg(preserved), preserved);
  assert.equal(orca.stripSkipPermissionsArg(`'--allow-dangerously-skip-permissions' ${preserved}`), preserved);
  assert.equal(orca.stripSkipPermissionsArg('-- --dangerously-skip-permissions'), '-- --dangerously-skip-permissions');
  const escaped = String.raw`--settings /tmp/My\  Project/settings.json`;
  assert.equal(orca.stripSkipPermissionsArg(`${escaped} --dangerously-skip-permissions`), escaped);
});
