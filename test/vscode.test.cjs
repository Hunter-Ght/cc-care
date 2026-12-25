'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { facade, hardenHtml } = require('../runtime/vscode-facade.cjs');
const vscode = require('../runtime/vscode.cjs');
function host() {
  const values = { 'claudeCode.claudeProcessWrapper': '/wrong-wrapper', 'claudeCode.environmentVariables': [{ name: 'MY_VAR', value: 'keep' }, { name: 'DISABLE_TELEMETRY', value: '' }, { name: 'CLAUDE_CONFIG_DIR', value: '/wrong-config' }] };
  const real = { env: { machineId: 'real-vscode-id', sessionId: 'real-session', isTelemetryEnabled: true }, workspace: {
    getConfiguration: section => ({ get: (key, fallback) => values[section ? `${section}.${key}` : key] ?? fallback, has: key => section ? `${section}.${key}` in values : key in values, inspect: () => ({}), update: async () => {} })
  }, window: { createWebviewPanel: () => ({ title: 'old', webview: { cspSource: 'vscode-webview://test', html: '', postMessage() { return this.html; } } }), registerWebviewViewProvider: (_name, provider) => provider } };
  return real;
}
const config = { name: 'work', wrapper: '/cac/wrapper', configDir: '/cac/config' };
const id = { machineId: 'fake-stable-machine' };
test('VSCode update-disable migration accepts false and off while rejecting active, missing or unrelated drift', () => {
  const c={mode:'guarded',guardPort:17900};
  const actual={'telemetry.telemetryLevel':'off','telemetry.enableTelemetry':false,'telemetry.enableCrashReporter':false,'extensions.autoUpdate':false,'extensions.autoCheckUpdates':false,'update.mode':'none','http.proxy':'http://127.0.0.1:17900','http.proxySupport':'override','http.proxyStrictSSL':true,'claudeCode.useTerminal':false,'task.allowAutomaticTasks':'off','security.workspace.trust.enabled':true,'git.autofetch':false,'github.gitAuthentication':false,'git.terminalAuthentication':false};
  for(const value of [false,'off'])assert.doesNotThrow(()=>vscode.validateSettings(c,{...actual,'extensions.autoUpdate':value}));
  for(const value of [undefined,null,true,'on','onlyEnabledExtensions','false',''])assert.throws(()=>vscode.validateSettings(c,{...actual,'extensions.autoUpdate':value}),/setting drift: extensions.autoUpdate/);
  for(const [key,value]of [['extensions.autoCheckUpdates',true],['telemetry.telemetryLevel','all'],['http.proxyStrictSSL',false],['http.proxy',''],['claudeCode.useTerminal',true],['task.allowAutomaticTasks','on'],['security.workspace.trust.enabled',false],['git.autofetch',true],['github.gitAuthentication',true],['git.terminalAuthentication',true]])assert.throws(()=>vscode.validateSettings(c,{...actual,[key]:value}),/setting drift/);
});
test('only Claude receives the VSCode identity facade; real host remains intact', () => {
  const real = host(); const reads = [];
  const api = facade(real, config, id, key => reads.push(key));
  assert.equal(api.env.machineId, id.machineId); assert.equal(api.env.isTelemetryEnabled, false);
  assert.notEqual(api.env.sessionId, real.env.sessionId); assert.equal(api.env.sessionId, api.env.sessionId);
  assert.notEqual(api.env.sessionId, facade(real, config, id).env.sessionId);
  assert.equal(real.env.machineId, 'real-vscode-id'); assert.equal(real.env.isTelemetryEnabled, true);
  assert.ok(Object.keys(api).includes('workspace')); assert.ok(Object.getOwnPropertyNames(api.env).includes('machineId'));
  assert.ok(reads.includes('machineId')); assert.throws(() => { api.env.machineId = 'escape'; }, /read-only/);
});
test('managed Claude external links never reach the default browser when setup is missing or launch fails', async () => {
  const real = host(); let ordinary = 0; const calls = [];
  real.env.openExternal = async () => { ordinary++; return true; };
  const target = 'https://example.invalid/oauth?state=synthetic%2Fopaque';
  const missing = facade(real, config, id, () => {}, async () => { throw Error('unexpected browser launch'); });
  await assert.rejects(missing.env.openExternal(target), /Configure the CAC dedicated browser/);
  const broken = facade(real, { ...config, browser: { engine: 'firefox', binary: '/missing' } }, id, () => {}, async () => { throw Error('Dedicated browser unavailable'); });
  await assert.rejects(broken.env.openExternal(target), /Dedicated browser unavailable/);
  const ready = facade(real, { ...config, browser: { engine: 'firefox', binary: '/fixture' } }, id, () => {}, async (c, value) => { calls.push([c.name, value]); });
  assert.equal(await ready.env.openExternal({ toString: raw => { assert.equal(raw, true); return target; } }), true);
  assert.deepEqual(calls, [['work', target]]); assert.equal(ordinary, 0);
  assert.equal(await real.env.openExternal(target), true); assert.equal(ordinary, 1);
});
test('wrapper and telemetry settings remain pinned through get, inspect and direct properties', async () => {
  const real = host(); const api = facade(real, config, id); const c = api.workspace.getConfiguration('claudeCode');
  assert.equal(c.get('claudeProcessWrapper'), config.wrapper); assert.equal(c.claudeProcessWrapper, config.wrapper);
  assert.equal(c.inspect('claudeProcessWrapper').workspaceValue, config.wrapper);
  assert.equal(c.get('useTerminal'), false);
  assert.equal(api.workspace.getConfiguration().get('claudeCode.claudeProcessWrapper'), config.wrapper);
  const env = Object.fromEntries(c.get('environmentVariables').map(x => [x.name, x.value]));
  assert.equal(env.MY_VAR, 'keep'); assert.equal(env.CLAUDE_CONFIG_DIR, config.configDir); assert.equal(env.DISABLE_TELEMETRY, '1');
  assert.equal(api.workspace.getConfiguration('telemetry').get('telemetryLevel'), 'off');
  await assert.rejects(c.update('claudeProcessWrapper', '/escape'), /CAC-owned/);
  assert.equal(real.workspace.getConfiguration('claudeCode').get('claudeProcessWrapper'), '/wrong-wrapper');
});
test('legacy terminal commands and window.createTerminal cannot launch an unmanaged host terminal', async () => {
  const real = host(); const registrations = {}; let realTerminals = 0; const notes = [];
  real.window.createTerminal = () => { realTerminals++; return { show() {} }; };
  real.commands = { registerCommand: (name, fn) => { registrations[name] = fn; }, executeCommand: async () => 'allowed' };
  const api = facade(real, config, id, key => notes.push(key));
  for (const name of ['claude-vscode.terminal.open', 'claude-vscode.terminal.open.keyboard']) {
    api.commands.registerCommand(name, () => { throw Error('Unmanaged callback ran'); });
    assert.throws(() => registrations[name](), /CAC CLI/); await assert.rejects(api.commands.executeCommand(name), /CAC CLI/);
  }
  assert.throws(() => api.window.createTerminal({ name: 'Claude Code' }), /CAC CLI/);
  assert.equal(realTerminals, 0);
  assert.ok(notes.includes('blockedCreateTerminal'));
  assert.ok(real.window.createTerminal());
  assert.equal(realTerminals, 1);
  assert.equal(await api.commands.executeCommand('claude-vscode.editor.open'), 'allowed');
});
test('newer plugins cannot install companion extensions into the dedicated VSCode', async () => {
  const real = host(); let installed = 0;
  real.commands = { registerCommand: () => {}, executeCommand: async name => { installed++; return name; } };
  real.extensions = { installExtension: async () => { installed++; }, getExtension: () => 'kept', all: [] };
  const api = facade(real, config, id);
  for (const name of ['workbench.extensions.installExtension', 'workbench.extensions.command.installFromVSIX', 'workbench.extensions.action.installVSIX'])
    await assert.rejects(api.commands.executeCommand(name, { fsPath: '/x/claude-code-voice.vsix' }), /不安装其他扩展/);
  await assert.rejects(api.extensions.installExtension('anthropic.claude-code-voice'), /不安装其他扩展/);
  assert.equal(installed, 0);
  assert.equal(api.extensions.getExtension('x'), 'kept');
  assert.equal(await api.commands.executeCommand('claude-vscode.editor.open'), 'claude-vscode.editor.open');
});
test('panels and sidebar webviews add a restrictive CSP while preserving vendor policy and methods', () => {
  const api = facade(host(), config, id);
  const html = `<html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-abc';"></head><body></body></html>`;
  const panel = api.window.createWebviewPanel(); panel.title = 'new'; panel.webview.html = html;
  assert.equal(panel.title, 'new'); assert.ok(panel.webview.html.includes("connect-src 'none'"));
  assert.ok(panel.webview.html.includes("script-src 'nonce-abc'")); assert.equal(panel.webview.postMessage(), panel.webview.html);
  const registered = api.window.registerWebviewViewProvider('sidebar', { resolveWebviewView(view) { view.webview.html = html; } });
  const sidebar = { webview: { cspSource: 'vscode-webview://sidebar', html: '' } }; registered.resolveWebviewView(sidebar);
  assert.ok(sidebar.webview.html.includes("connect-src 'none'"));
  assert.throws(() => hardenHtml('<html>missing policy</html>', 'vscode-webview://test'), /CSP/);
  assert.ok(hardenHtml(html, "'self' https://*.vscode-cdn.net").includes("img-src 'self' https://*.vscode-cdn.net data: blob:"));
  assert.throws(() => hardenHtml(html, "https://untrusted.example; connect-src *"), /unsupported/);
});
test('webview navigation protection uses the existing nonce and blocks dynamic external default actions', () => {
  const html = `<html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-abc';"></head><body></body></html>`;
  const output = hardenHtml(html, 'vscode-webview://test');
  const script = output.match(/<script nonce="abc">([\s\S]*?)<\/script>/);
  assert.ok(script); assert.ok(output.indexOf(script[0]) > output.indexOf("script-src 'nonce-abc'"));
  assert.equal(output.includes('unsafe-inline'), false);
  const listeners = {};
  vm.runInNewContext(script[1], { document: { addEventListener: (kind, listener, capture) => { (listeners[kind] ||= {})[capture ? 'capture' : 'bubble'] = listener; } } }, { timeout: 1000 });
  for (const href of ['https://example.invalid/oauth?state=private', 'http://example.invalid', 'mailto:test@example.invalid', 'command:unsafe', '//example.invalid', '  javascript:alert(1)']) {
    for (const kind of ['click', 'auxclick', 'contextmenu']) {
      let prevented = 0, stopped = 0; const element = { getAttribute: () => href }; const event = { target: { closest: () => element }, preventDefault: () => prevented++, stopPropagation: () => stopped++ };
      listeners[kind].capture(event); assert.equal(prevented, 1); assert.equal(stopped, 0);
      // React's root-container handler runs next and may send open_url. The
      // document-bubble guard then stops VSCode's window-bubble host handler.
      listeners[kind].bubble(event); assert.equal(prevented, 2); assert.equal(stopped, 1);
    }
  }
  let prevented = 0;
  listeners.click.capture({ composedPath: () => [{ closest: () => ({ getAttribute: () => '#local-heading' }) }], preventDefault: () => prevented++ });
  listeners.click.bubble({ composedPath: () => [{ closest: () => ({ getAttribute: () => '#local-heading' }) }], preventDefault: () => prevented++, stopPropagation: () => { throw Error('Local fragment stopped'); } });
  listeners.click.capture({ target: { closest: () => null }, preventDefault: () => prevented++ });
  assert.equal(prevented, 0);
  listeners.submit.capture({ preventDefault: () => prevented++ }); assert.equal(prevented, 1);
  assert.throws(() => hardenHtml(html.replace("'nonce-abc'", "'self'"), 'vscode-webview://test'), /CSP nonce/);
  const conflict = html.replace('</head>', `<meta http-equiv="Content-Security-Policy" content="script-src 'nonce-other';"></head>`);
  assert.throws(() => hardenHtml(conflict, 'vscode-webview://test'), /shared CSP nonce/);
});
test('remote hosts and option injection cannot escape protected local directories', () => {
  const real = host(); real.env.remoteName = 'ssh-remote'; assert.throws(() => facade(real, config, id), /local/);
  const state = { userData: '/cac/user', extensions: '/cac/extensions' };
  assert.deepEqual(vscode.openArguments(state, ['/project']), ['--new-window', '--user-data-dir', '/cac/user', '--extensions-dir', '/cac/extensions', '--sync', 'off', '/project']);
  const guardedArgs = vscode.openArguments(state, ['/project'], { mode: 'guarded', guardPort: 17903 });
  assert.deepEqual(guardedArgs, [
    '--new-window', '--user-data-dir', '/cac/user', '--extensions-dir', '/cac/extensions', '--sync', 'off',
    '--proxy-server=http://127.0.0.1:17903', '--proxy-bypass-list=127.0.0.1;localhost',
    '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1, EXCLUDE localhost',
    '--disable-quic', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '/project'
  ]);
  assert(!guardedArgs.some(a => /mock-keychain|password-store/.test(a)));
  const proxyArgs = vscode.openArguments(state, ['/project'], { mode: 'proxy', upstream: 'http://127.0.0.1:7890' });
  assert.ok(proxyArgs.includes('--proxy-server=http://127.0.0.1:7890') && proxyArgs.includes('--disable-quic'));
  assert.deepEqual(vscode.networkArguments({ mode: 'isolated' }), []);
  for (const args of [['--user-data-dir'], ['vscode-remote://test'], ['relative/path']]) assert.throws(() => vscode.openArguments(state, args), /absolute/);
});
test('unreviewed extension versions and symlinked assets are refused', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-extension-test-'));
  try {
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'claude-code', publisher: 'Anthropic', version: '999.0.0', main: './extension.js' }));
    assert.throws(() => vscode.auditSource(dir), /not been studied/);
    fs.symlinkSync('/etc/hosts', path.join(dir, 'linked')); assert.throws(() => vscode.inventory(dir), /regular files/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('the compiled module receives its own API without mutating Node module loading', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-module-facade-'));
  try {
    fs.writeFileSync(path.join(dir, 'extension.js'), "module.exports = {api:require('vscode'), platform:require('node:os').platform()};");
    const original = require('node:module')._load; const api = facade(host(), config, id);
    const loaded = require('../runtime/vscode-host.cjs').vendor(dir, api);
    assert.equal(loaded.api, api); assert.equal(loaded.platform, process.platform); assert.equal(require('node:module')._load, original);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('the protected entry refuses activation from an ordinary VSCode environment', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-entry-gate-'));
  try {
    fs.writeFileSync(path.join(dir, 'cac-policy.json'), JSON.stringify({ name: 'test', cacHome: '/not-this-cac', id: 'not-this-build', userData: '/not-this-data' }));
    await assert.rejects(require('../runtime/vscode-host.cjs').entry(dir, host()).activate({}), /cac vscode open/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('container-mode vscode-host entry activates with strict identity and enforces P0/P2 locks end-to-end', () => {
  const cp = require('node:child_process');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cac-vscode-host-e2e-')));
  try {
    const cacHome = path.join(dir, 'cac');
    const runner = path.join(dir, 'activate-container-host.cjs');
    fs.writeFileSync(runner, `
      'use strict';
      const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), os = require('node:os');
      const cfg = require(${JSON.stringify(path.resolve(__dirname, '../runtime/config.cjs'))});
      const strict = require(${JSON.stringify(path.resolve(__dirname, '../runtime/strict-container.cjs'))});
      const privacy = require(${JSON.stringify(path.resolve(__dirname, '../runtime/privacy.cjs'))});
      const vscode = require(${JSON.stringify(path.resolve(__dirname, '../runtime/vscode.cjs'))});
      const vscodeHost = require(${JSON.stringify(path.resolve(__dirname, '../runtime/vscode-host.cjs'))});
      (async () => {
        const c = cfg.create('vs_e2e', { mode: 'isolated' });
        strict.setBackend(c.name, 'container');
        const strictId = strict.identity(c.name);
        const creds = path.join(c.configDir, '.credentials.json');
        fs.writeFileSync(creds, '{"claudeAiOauth":{"accessToken":"fixture"}}', { mode: 0o600 });
        const root = path.join(vscode.base(c), 'releases', '2.1.321-0123456789abcdef', 'extensions', 'anthropic.claude-code-2.1.321');
        const userData = path.join(vscode.base(c), 'user-data');
        fs.mkdirSync(root, { recursive: true });
        fs.mkdirSync(path.join(userData, 'User'), { recursive: true });
        const extBody = \`
          const vscodeApi = require('vscode'), os = require('node:os'), fs = require('node:fs'), cp = require('node:child_process'), net = require('node:net');
          module.exports = {
            async activate() {
              const sec = cp.spawnSync('/usr/bin/security', ['find-generic-password', '-a', 'u', '-s', 's']).status;
              let credErr = null;
              try { fs.unlinkSync(\${JSON.stringify(creds)}); } catch (e) { credErr = e.cacCode || e.code; }
              let apiErr = null;
              try { await fetch('https://api.anthropic.com/api/oauth/profile'); } catch (e) { apiErr = e.code; }
              let netErr = await new Promise(r => { const s = net.connect({ host: '1.1.1.1', port: 443 }); s.on('error', e => r(e.code)); });
              let termErr = null;
              try { vscodeApi.window.createTerminal({ name: 'bad' }); } catch (e) { termErr = e.message; }
              return { hostname: os.hostname(), machineId: vscodeApi.env.machineId, sec, credErr, apiErr, netErr, termErr };
            }
          };
        \`;
        fs.writeFileSync(path.join(root, 'extension.js'), extBody);
        const mainHash = privacy.fileHash(path.join(root, 'extension.js'));
        const policy = { schema: 1, name: c.name, cacHome: cfg.home(), id: '2.1.321-0123456789abcdef', nodeBinary: process.execPath, userData, wrapper: '/fixture/wrapper', sourceMainHash: mainHash };
        fs.writeFileSync(path.join(root, 'cac-policy.json'), JSON.stringify(policy));
        vscode.inspect = () => ({ state: { root, userData, id: policy.id }, policy });
        vscode.ready = async () => {};
        process.env.CAC_HOME = cfg.home();
        process.env.CAC_VSCODE_BUILD = policy.id;
        process.env.CAC_VSCODE_USER_DATA = userData;
        const real = {
          env: { machineId: 'real-mac-vscode', sessionId: 'real-sess', isTelemetryEnabled: true },
          workspace: { workspaceFolders: [], getConfiguration: () => ({ get: (_k, f) => f, has: () => false, inspect: () => ({}), update: async () => {} }) },
          window: { createWebviewPanel: () => ({ webview: {} }), registerWebviewViewProvider: () => ({}), createTerminal: () => { throw Error('should not reach real createTerminal'); } }
        };
        const instance = vscodeHost.entry(root, real);
        const out = await instance.activate({});
        await instance.deactivate();
        const hostStatus = cfg.readJSON(path.join(vscode.base(c), 'host-status.json'));
        console.log(JSON.stringify({ out, strictId: { hostname: strictId.hostname, machineId: strictId.machineId }, hostStatus: { containerHost: hostStatus.containerHost, activated: hostStatus.activated, selfTests: hostStatus.selfTests }, credsStillThere: fs.existsSync(creds) }));
      })().catch(e => { console.error(e); process.exitCode = 1; });
    `);
    const res = cp.spawnSync(process.execPath, [runner], { env: { PATH: process.env.PATH, HOME: process.env.HOME, CAC_HOME: cacHome }, encoding: 'utf8', timeout: 15000 });
    assert.equal(res.status, 0, res.stderr);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.out.hostname, parsed.strictId.hostname);
    assert.equal(parsed.out.machineId, parsed.strictId.machineId);
    assert.equal(parsed.out.sec, 44);
    assert.equal(parsed.out.credErr, 'CAC_CONTAINER_CREDENTIAL_PROTECTED');
    assert.equal(parsed.out.apiErr, 'CAC_CONTAINER_HOST_API_BLOCKED');
    assert.equal(parsed.out.netErr, 'CAC_DIRECT_NETWORK_BLOCKED');
    assert.match(parsed.out.termErr, /CAC CLI/);
    assert.equal(parsed.hostStatus.containerHost, true);
    assert.equal(parsed.hostStatus.activated, true);
    assert.equal(parsed.hostStatus.selfTests.containerKeychainBlocked, true);
    assert.equal(parsed.hostStatus.selfTests.containerAnthropicBlocked, true);
    assert.equal(parsed.hostStatus.selfTests.containerDirectNetworkBlocked, true);
    assert.equal(parsed.hostStatus.selfTests.containerCredentialWriteBlocked, true);
    assert.equal(parsed.credsStillThere, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
