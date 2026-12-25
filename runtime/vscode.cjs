'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const jsonc = require('./dependencies.cjs')('jsonc-parser');
const { spawn } = require('node:child_process');
const cfg = require('./config.cjs');
const privacy = require('./privacy.cjs');
const deploy = require('./deploy.cjs');
const release = require('./release.cjs');
// Exact locally studied macOS arm64 bundles, not a generic version-string approval.
const {supported,marketplaceManifests,containerPanel}=require('./program-catalog.cjs');
const base = c => path.join(cfg.envDir(c.name), 'vscode');
const stateFile = c => path.join(base(c), 'hardened.json');
const implementationHash = () => cfg.hash(require('../package.json').version + ['vscode.cjs', 'vscode-host.cjs', 'vscode-facade.cjs', 'browser.cjs', 'browser-check.cjs', 'browser-handoff.cjs', 'browser-handoff-hook.cjs', 'browser-handoff-client.cjs'].map(f => fs.readFileSync(path.join(__dirname, f))).join('\0') + privacy.hookHash());
const entrySource = runtimeEntry => `'use strict';\nmodule.exports = require(${JSON.stringify(path.join(path.dirname(path.dirname(runtimeEntry)), 'runtime', 'vscode-host.cjs'))}).entry(__dirname, require('vscode'));\n`;
const copyID = (version, sourceHash, c, runtimeEntry, nodeBinary = process.execPath, container = containerBackend(c)) => `${version}-${cfg.hash(JSON.stringify([sourceHash, implementationHash(), cfg.fingerprint(c), nodeBinary, runtimeEntry, ...(container ? ['container'] : [])])).slice(0, 16)}`;
function inventory(dir) {
  const records = [];
  function visit(folder) {
    for (const e of fs.readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(folder, e.name); const st = fs.lstatSync(file);
      if (st.isSymbolicLink() || (!st.isDirectory() && !st.isFile())) throw Error('Extension tree must contain only regular files and directories');
      if (st.isDirectory()) visit(file);
      else records.push([path.relative(dir, file), privacy.fileHash(file), require('./platform/posix.cjs').mode(st) & 0o111]);
    }
  }
  visit(dir); return cfg.hash(JSON.stringify(records));
}
// Container-only interfaces (program-catalog containerPanel): their manifest main
// is the vendor's start.js loader, which compiles extension.js through V8's code
// cache and writes a cache file into the extension directory. The sealed copy
// never runs it: cac-entry.cjs replaces main and vscode-host loads the pinned
// extension.js directly, so the copy stays unchanged (no cache, slower start).
function auditContainerPanel(source, manifest) {
  const pin = containerPanel[manifest.version];
  if (manifest.main !== './start.js' || manifest.browser || manifest.extensionDependencies?.length || manifest.extensionPack?.length) throw Error('Unsupported Claude extension manifest');
  const files = ['extension.js', 'package.json', 'webview/index.js', 'webview/index.css', 'start.js'];
  for (let i = 0; i < files.length; i++) if (privacy.fileHash(path.join(source, files[i])) !== pin.files[i]) throw Error(`Unrecognized extension content: ${files[i]}; hardening refused`);
  const treeHash = inventory(source);
  const binary = path.join(source, 'resources', 'native-binary', 'claude'); fs.accessSync(binary, fs.constants.X_OK);
  return { version: manifest.version, treeHash, binary, mainHash: pin.files[0], containerOnly: true };
}
function auditSource(source) {
  if (!source || !path.isAbsolute(source) || fs.lstatSync(source).isSymbolicLink()) throw Error('Choose an absolute, non-symlink extension directory');
  const manifest = cfg.readJSON(path.join(source, 'package.json'));
  if (manifest.name !== 'claude-code' || manifest.publisher?.toLowerCase() !== 'anthropic') throw Error('Unsupported Claude extension manifest');
  if (Object.hasOwn(containerPanel, manifest.version)) return auditContainerPanel(source, manifest);
  if (manifest.main !== './extension.js' || manifest.browser || manifest.extensionDependencies?.length || manifest.extensionPack?.length) throw Error('Unsupported Claude extension manifest');
  const expected = supported[manifest.version];
  if (!expected) throw Error('This exact extension version has not been studied; hardening refused');
  const files = ['extension.js', 'package.json', 'webview/index.js', 'webview/index.css'];
  for (let i = 0; i < files.length; i++) {
    const actual=privacy.fileHash(path.join(source, files[i]));
    if(actual!==expected[i] && !(files[i]==='package.json' && actual===marketplaceManifests[manifest.version])) throw Error(`Unrecognized extension content: ${files[i]}; hardening refused`);
  }
  const treeHash = inventory(source);
  const binary = path.join(source, 'resources', 'native-binary', 'claude'); fs.accessSync(binary, fs.constants.X_OK);
  return { version: manifest.version, treeHash, binary, mainHash: expected[0] };
}
function ensureStopped(c) {
  const file = path.join(base(c), 'host-status.json');
  if (!fs.existsSync(file)) return;
  const old = cfg.readJSON(file);
  if (old.pid && !old.stopped) {
    let alive = false; try { process.kill(old.pid, 0); alive = true; } catch (e) { if (e.code !== 'ESRCH') alive = true; }
    if (alive) throw Error('Close the CAC VSCode window before replacing or rolling back its protected extension');
  }
}
function settings(c) {
  return {
    'telemetry.telemetryLevel': 'off', 'telemetry.enableTelemetry': false, 'telemetry.enableCrashReporter': false,
    'extensions.autoUpdate': false, 'extensions.autoCheckUpdates': false, 'update.mode': 'none',
    'http.proxy': c.mode === 'guarded' ? `http://127.0.0.1:${c.guardPort}` : c.mode === 'proxy' ? c.upstream : '',
    'http.proxySupport': 'override', 'http.proxyStrictSSL': true, 'claudeCode.useTerminal': false,
    'task.allowAutomaticTasks': 'off', 'security.workspace.trust.enabled': true,
    'git.autofetch': false, 'github.gitAuthentication': false, 'git.terminalAuthentication': false
  };
}
function validateSettings(c, actual) {
  for (const [key, value] of Object.entries(settings(c))) {
    // New VSCode migrates the legacy false value to the explicit enum "off".
    // Both disable updates; true/on/onlyEnabledExtensions remain forbidden.
    if (key === 'extensions.autoUpdate' && (actual[key] === false || actual[key] === 'off')) continue;
    if (actual[key] !== value) throw Error(`CAC VSCode setting drift: ${key}`);
  }
}
// Container backend: the panel's backend wrapper runs Claude inside this
// environment's isolated container (launch.run), so neither the extension's
// bundled macOS binary nor a configured Mac binary is ever started and their
// native privacy attestation is not required. An unreadable backend record
// counts as native (stricter). Switching back to native makes inspect require
// the attestation again, so a copy prepared here cannot open a native panel.
function containerBackend(c) {
  try { return require('./strict-container.cjs').backend(c.name) === 'container'; } catch { return false; }
}
function nativeChecks(c, extensionBinary) {
  if (containerBackend(c)) return false;
  privacy.inspect(c, extensionBinary);
  if (c.binary) {privacy.inspect(c, c.binary);if(c.browser)require('./browser-handoff.cjs').inspect(c.binary);}
  return true;
}
const CONTAINER_ONLY = '这个插件版本只用于隔离容器环境：它自带的 Mac 版程序不再加载设备信息保护。请把这个环境切到隔离容器，或使用 2.1.321。';
function prepare(c, source) {
  const container = containerBackend(c);
  if (!container && c.privacy?.mode !== 'verified') throw Error('Verify and enable backend privacy before hardening the extension');
  const audit = auditSource(source);
  if (audit.containerOnly && !container) throw Error(CONTAINER_ONLY);
  nativeChecks(c, audit.binary);
  const runtimeEntry = release.runtimeEntry();
  const id = copyID(audit.version, audit.treeHash, c, runtimeEntry);
  const root = path.join(base(c), 'releases', id, 'extensions', `anthropic.claude-code-${audit.version}`);
  return { audit, id, root, runtimeEntry, userData: path.join(base(c), 'user-data'), settings: path.join(base(c), 'user-data', 'User', 'settings.json') };
}
function hardenUnderLease(c, source, apply = false) {
  const p = prepare(c, source);
  if (!apply) return { action: 'plan', version: p.audit.version, sourceHash: p.audit.treeHash, extensionCopy: p.root, userData: p.userData, originalExtensionModified: false, backendVerified: !containerBackend(c), backend: containerBackend(c) ? 'container' : 'native', realPanelAccepted: false };
  ensureStopped(c);
  const deployment = deploy.plan(c, { settings: p.settings });
  const wrapper = path.join(cfg.envDir(c.name), 'bin', 'claude-vscode');
  const wrapperHash = cfg.hash(deployment.operations.find(o => o.path === wrapper)?.after ?? fs.readFileSync(wrapper));
  const settingOp = deployment.operations.find(o => o.kind === 'settings');
  const before = fs.existsSync(p.settings) ? fs.readFileSync(p.settings, 'utf8') : '{}\n';
  let after = settingOp?.after || before;
  for (const [key, value] of Object.entries(settings(c))) after = jsonc.applyEdits(after, jsonc.modify(after, [key], value, { formattingOptions: { insertSpaces: true, tabSize: 2 } }));
  // Dedicated CAC data only. Keep unrelated user settings; journal owns selected keys.
  const keys = { ...(settingOp?.keys || {}), ...settings(c) };
  const previous = deploy.json(before);
  const op = deploy.target(p.settings, after, 'settings', { keys, oldKeys: Object.fromEntries(Object.keys(keys).map(k => [k, previous[k] ?? null])) });
  deployment.operations = deployment.operations.filter(o => o.path !== p.settings); if (op.before !== op.after) deployment.operations.push(op);
  if (fs.existsSync(p.root)) {
    // A completed private copy must be immutable; never repair changed code silently.
    const old = cfg.readJSON(path.join(p.root, 'cac-policy.json'));
    const seal = cfg.readJSON(p.root + '.seal.json');
    if (seal.policyHash !== privacy.fileHash(path.join(p.root, 'cac-policy.json')) || seal.treeHash !== inventory(p.root) || old.configHash !== cfg.fingerprint(c) || old.wrapperHash !== wrapperHash || old.runtimeEntry !== p.runtimeEntry || fs.readFileSync(path.join(p.root, 'cac-entry.cjs'), 'utf8') !== entrySource(p.runtimeEntry)) throw Error('Existing private extension changed; inspect it before preparing a new copy');
  } else {
    const stage = p.root + '.stage-' + crypto.randomBytes(6).toString('hex');
    fs.mkdirSync(path.dirname(stage), { recursive: true, mode: 0o700 });
    try {
      // APFS clone of the reviewed download: each sealed copy differs only in
      // its policy files, so copies after the first cost almost no disk space.
      require('./clone-copy.cjs').tree(source, stage);
      if (inventory(stage) !== p.audit.treeHash || inventory(source) !== p.audit.treeHash) throw Error('Extension source changed during copy');
      const manifest = cfg.readJSON(path.join(stage, 'package.json')); manifest.main = './cac-entry.cjs'; manifest.extensionKind = ['ui'];
      // The modified local copy is neither published nor marked Marketplace-verified.
      delete manifest.__metadata;
      cfg.writeJSON(path.join(stage, 'package.json'), manifest);
      const containerSealed = containerBackend(c);
      if (containerSealed) {
        const stagedNative = path.join(stage, 'resources', 'native-binary', 'claude');
        if (fs.existsSync(stagedNative)) fs.chmodSync(stagedNative, 0o600);
      }
      cfg.atomic(path.join(stage, 'cac-entry.cjs'), entrySource(p.runtimeEntry));
      cfg.writeJSON(path.join(stage, 'cac-policy.json'), { schema: 1, name: c.name, cacHome: cfg.home(), id: p.id, configHash: cfg.fingerprint(c), implementationHash: implementationHash(), runtimeEntry: p.runtimeEntry, nodeBinary: process.execPath, userData: p.userData, wrapper, wrapperHash, sourceMainHash: p.audit.mainHash, ...(p.audit.containerOnly ? { containerOnly: true } : {}), ...(containerSealed ? { containerSealed: true } : {}) });
      fs.renameSync(stage, p.root);
      cfg.writeJSON(p.root + '.seal.json', { treeHash: inventory(p.root), policyHash: privacy.fileHash(path.join(p.root, 'cac-policy.json')) });
    } finally { fs.rmSync(stage, { recursive: true, force: true }); }
  }
  const containerSealed = containerBackend(c);
  const state = { schema: 1, name: c.name, id: p.id, root: p.root, userData: p.userData, extensions: path.dirname(p.root), version: p.audit.version, treeHash: inventory(p.root), policyHash: privacy.fileHash(path.join(p.root, 'cac-policy.json')), configHash: cfg.fingerprint(c), implementationHash: implementationHash(), runtimeEntry: p.runtimeEntry, sourceHash: p.audit.treeHash, ...(p.audit.containerOnly ? { containerOnly: true } : {}), ...(containerSealed ? { containerSealed: true } : {}) };
  const stateOp = deploy.target(stateFile(c), JSON.stringify(state, null, 2) + '\n', 'vscode-state'); if (stateOp.before !== stateOp.after) deployment.operations.push(stateOp);
  const result = deploy.apply(deployment);
  return { ...result, id: p.id, version: p.audit.version, userData: p.userData, originalExtensionModified: false, realPanelAccepted: false };
}
function harden(c,source,apply=false) {
 if(!apply)return hardenUnderLease(c,source,apply);
 return require('./environment-sessions.cjs').withLock(()=>{
  const release=require('./data-access.cjs').acquire(c,{shared:true});
  try{return hardenUnderLease(c,source,apply);}finally{release();}
 });
}
function inspect(c) {
  const state = cfg.readJSON(stateFile(c));
  if (state.schema !== 1 || state.name !== c.name || state.configHash !== cfg.fingerprint(c) || state.implementationHash !== implementationHash()) throw Error('Protected VSCode configuration/implementation changed; harden again');
  if (!/^\d+\.\d+\.\d+-[a-f0-9]{16}$/.test(state.id) || state.root !== path.join(base(c), 'releases', state.id, 'extensions', `anthropic.claude-code-${state.version}`) || state.extensions !== path.dirname(state.root) || state.userData !== path.join(base(c), 'user-data')) throw Error('Protected extension paths do not match this environment');
  if (state.treeHash !== inventory(state.root) || state.policyHash !== privacy.fileHash(path.join(state.root, 'cac-policy.json'))) throw Error('Protected extension integrity check failed');
  const others = fs.readdirSync(state.extensions).filter(n => n !== path.basename(state.root) && n !== path.basename(state.root) + '.seal.json' && n !== '.obsolete' && n !== 'extensions.json');
  if (others.length) throw Error('Dedicated extension directory contains additional extensions; inspect them first');
  const policy = cfg.readJSON(path.join(state.root, 'cac-policy.json'));
  if (policy.id !== state.id || policy.cacHome !== cfg.home() || policy.configHash !== state.configHash || policy.implementationHash !== state.implementationHash) throw Error('Protected extension policy mismatch');
  const currentRuntime = release.runtimeEntry();
  // Legacy records have no runtimeEntry field. They retain all existing seals
  // and must still contain the exact current entry source; missing metadata is
  // never permission to use an older runtime or rewrite an immutable copy.
  if ((state.runtimeEntry !== undefined && state.runtimeEntry !== currentRuntime) || (policy.runtimeEntry !== undefined && policy.runtimeEntry !== currentRuntime) ||
      (state.runtimeEntry !== undefined && state.id !== copyID(state.version, state.sourceHash, c, currentRuntime, policy.nodeBinary)) ||
      fs.readFileSync(path.join(state.root, 'cac-entry.cjs'), 'utf8') !== entrySource(currentRuntime)) throw Error('Protected VSCode runtime binding changed; harden again');
  if (policy.wrapper !== path.join(cfg.envDir(c.name), 'bin', 'claude-vscode') || policy.wrapperHash !== privacy.fileHash(policy.wrapper)) throw Error('Protected VSCode backend wrapper changed; redeploy and harden again');
  // A container-only copy is recognised from its pinned version, not only from
  // the recorded flag, so a removed flag cannot turn it into a native panel.
  if ((policy.containerOnly || state.containerOnly || Object.hasOwn(containerPanel, state.version)) && !containerBackend(c)) throw Error(CONTAINER_ONLY);
  if ((policy.containerSealed || state.containerSealed) && !containerBackend(c)) throw Error('Protected VSCode copy was sealed for container backend; harden again for native backend');
  const sealedNative = path.join(state.root, 'resources', 'native-binary', 'claude');
  if (containerBackend(c) && (policy.containerSealed || state.containerSealed) && fs.existsSync(sealedNative) && (require('./platform/posix.cjs').mode(fs.lstatSync(sealedNative)) & 0o111) !== 0) {
    throw Error('Container-sealed VSCode copy contains an executable macOS native binary; harden again');
  }
  nativeChecks(c, sealedNative);
  const actual = deploy.json(fs.readFileSync(path.join(state.userData, 'User', 'settings.json'), 'utf8'));
  validateSettings(c, actual);
  if (actual['claudeCode.claudeProcessWrapper'] !== policy.wrapper) throw Error('CAC VSCode wrapper drift');
  return { state, policy };
}
async function ready(c) {
  if (c.mode === 'guarded') { const s = await require('./guard.cjs').status(c); if (s.state !== 'ready' || Date.now() >= s.expiresAt) throw Error('Guard has no fresh validated route; refusing to open protected VSCode'); }
}
function networkArguments(c) {
  if (!c || (c.mode !== 'guarded' && c.mode !== 'proxy')) return [];
  const proxy = c.mode === 'guarded' ? `http://127.0.0.1:${c.guardPort}` : c.upstream;
  if (!proxy) return [];
  return [
    `--proxy-server=${proxy}`,
    '--proxy-bypass-list=127.0.0.1;localhost',
    '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1, EXCLUDE localhost',
    '--disable-quic',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'
  ];
}
function openArguments(state, paths, c = null) {
  // Only local paths; do not let extra CLI options bypass the dedicated directories.
  if (paths.some(p => !path.isAbsolute(p) || p.startsWith('--') || p.includes('\0'))) throw Error('Pass only absolute local workspace/file paths after --');
  if (process.platform === 'darwin' && Buffer.byteLength(path.join(state.userData, '1.999-main.sock')) > 103) throw Error('CAC_HOME is too long for the macOS VSCode IPC socket; choose a shorter absolute directory and redeploy');
  return ['--new-window', '--user-data-dir', state.userData, '--extensions-dir', state.extensions, '--sync', 'off', ...networkArguments(c), ...paths];
}
async function openUnderLease(c, code, paths = []) {
  require('./connection-safety.cjs').managedEntry(c);
  if (!code || !path.isAbsolute(code)) throw Error('Select an absolute local VSCode CLI with --code');
  fs.accessSync(code, fs.constants.X_OK);
  // Portable mode overrides --user-data-dir/--extensions-dir, so it cannot be used here.
  if (process.env.VSCODE_PORTABLE) throw Error('Portable VSCode is not supported by the protected launcher');
  const { state } = inspect(c); await ready(c);
  if(c.mode==='guarded'){
    for(const project of paths)require('./auth-policy.cjs').assertSettings(c,fs.statSync(project).isDirectory()?project:path.dirname(project));
    await require('./accounts.cjs').assertLaunch(c);
  }
  if(c.mode==='guarded'&&!require('./region.cjs').enabled(c))throw Error('Enable exit-IP region protection and reprepare this profile');
  await require('./region.cjs').ensure(c);
  const env = require('./launch.cjs').environment(c);
  // An existing ordinary VSCode window's IPC must not capture this launch.
  for (const key of ['VSCODE_IPC_HOOK_CLI', 'VSCODE_PORTABLE', 'NODE_OPTIONS', 'BUN_OPTIONS', 'ELECTRON_RUN_AS_NODE']) delete env[key];
  Object.assign(env, { CAC_HOME: cfg.home(), CAC_VSCODE_BUILD: state.id, CAC_VSCODE_USER_DATA: state.userData, DO_NOT_TRACK: '1' });
  const child = spawn(code, [...(c.region?['--locale',require('./region.cjs').current(c).locale,'--deny-permission-prompts']:[]),...openArguments(state, paths, c)], { env, stdio: 'inherit' });
  return new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', code => resolve(code ?? 1)); });
}
async function open(c,code,paths=[]) {
  const release=require('./data-access.cjs').acquire(c,{shared:true});
  let releaseEnvironment;try{releaseEnvironment=require('./environment-sessions.cjs').acquire(c,{role:'vscode-launch'});return await openUnderLease(c,code,paths);}finally{releaseEnvironment?.();release();}
}
module.exports = { auditSource, harden, inspect, containerBackend, nativeChecks, prepare, ready, open, networkArguments, openArguments, inventory, implementationHash, ensureStopped, stateFile, base, validateSettings };
