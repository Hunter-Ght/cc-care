'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const jsonc = require('./dependencies.cjs')('jsonc-parser');
const { home, envDir, atomic, writeJSON, readJSON, hash, validate, profiles } = require('./config.cjs');
const release = require('./release.cjs');
const quote = v => `'${String(v).replaceAll("'", "'\\''")}'`;
const xml = v => String(v).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
function json(text) {
  const errors = []; const data = jsonc.parse(text || '{}', errors, { allowTrailingComma: true });
  if (errors.length || !data || typeof data !== 'object' || Array.isArray(data)) throw Error('Invalid VSCode JSONC settings');
  return data;
}
function set(text, key, value) { return jsonc.applyEdits(text, jsonc.modify(text, [key], value, { formattingOptions: { insertSpaces: true, tabSize: 2 } })); }
function managedBlock(c) {
  const id = `__cac_${c.name.replaceAll('-', '_')}`;
  const providerGroup = require('./provider-nodes.cjs').group(c);
  const listener = { name: `cac-${c.name}`, type: 'mixed', listen: '127.0.0.1', port: Number(new URL(c.upstream).port), udp: false, proxy: c.routeRoot || c.expectedNode };
  const boundary = `  const clientBoundary = ${require('./connection-safety.cjs').clientBoundary.toString()};\n  const boundaryArgs = [${JSON.stringify(listener.name)}, ${JSON.stringify(providerGroup?.name || null)}, ${require('./connection-safety.cjs').modifiesClientNetwork(c.networkPolicy)}];\n  const originalClientNetwork = clientBoundary(config, ...boundaryArgs);\n`;
  const policy = require('./connection-safety.cjs').modifiesClientNetwork(c.networkPolicy) ? `\n  config = (${require('./network-policy.cjs').applyPolicy.toString()})(config, ${JSON.stringify(c.networkPolicy)}, ${JSON.stringify(c.routeRoot || c.expectedNode)});` : '';
  return `// BEGIN CAC ${c.name}\nconst ${id} = main;\nmain = function(config, profileName) {\n  config = JSON.parse(JSON.stringify(${id}(config, profileName)));\n${boundary}  const providerGroup = ${JSON.stringify(providerGroup)};\n  if (providerGroup) {\n    if (!Object.prototype.hasOwnProperty.call(config['proxy-providers'] || {}, ${JSON.stringify(c.nodeProvider||'')})) throw new Error('CAC selected provider is missing');\n    config['proxy-groups'] = config['proxy-groups'] || [];\n    const matching = config['proxy-groups'].filter(x => x.name === providerGroup.name);\n    const equal = (a,b) => { if (Array.isArray(a) || Array.isArray(b)) return JSON.stringify(a) === JSON.stringify(b); if (a && b && typeof a === 'object' && typeof b === 'object') { const keys = Object.keys(a).sort(); return JSON.stringify(keys) === JSON.stringify(Object.keys(b).sort()) && keys.every(k => equal(a[k],b[k])); } return a === b; };\n    if (matching.length > 1 || matching.some(x => !equal(x, providerGroup))) throw new Error('CAC provider group name conflict');\n    if (config.proxies && config.proxies.some(x => x.name === ${JSON.stringify(c.expectedNode)})) throw new Error('CAC provider node name conflicts with ordinary proxy');\n    if (!matching.length) config['proxy-groups'].push(providerGroup);\n  }\n  const listener = ${JSON.stringify(listener)};\n  config.listeners = config.listeners || [];\n  const existing = config.listeners.find(x => x.name === listener.name);\n  if (existing && JSON.stringify(existing) !== JSON.stringify(listener)) throw new Error('CAC listener name conflict');\n  if (config.listeners.some(x => x.name !== listener.name && Number(x.port) === listener.port)) throw new Error('CAC listener port conflict');\n  if (['mixed-port','port','socks-port','redir-port','tproxy-port'].some(k => Number(config[k]) === listener.port)) throw new Error('CAC listener conflicts with ordinary inbound');\n  if (!existing) config.listeners.push(listener);${policy}\n  if (clientBoundary(config, ...boundaryArgs) !== originalClientNetwork) throw new Error('CC Care refused an unexpected change to daily Clash settings');\n  return config;\n};\n// END CAC ${c.name}\n`;
}
function removeBlock(text, n) {
  const begin = `// BEGIN CAC ${n}\n`; const end = `// END CAC ${n}\n`;
  const start = text.indexOf(begin);
  if (start < 0) return text;
  const stop = text.indexOf(end, start);
  if (stop < 0 || text.indexOf(begin, start + begin.length) >= 0) throw Error('Ambiguous CAC managed block');
  return text.slice(0, start) + text.slice(stop + end.length);
}
function target(file, after, kind = 'file', extra = {}) {
  const absolute = path.resolve(file);
  if (fs.existsSync(absolute) && fs.lstatSync(absolute).isSymbolicLink()) throw Error('Refusing to overwrite a symlink target');
  const before = fs.existsSync(absolute) ? fs.readFileSync(absolute, 'utf8') : null;
  return { path: absolute, before, after, beforeHash: before === null ? null : hash(before), afterHash: hash(after), kind, ...extra };
}
function plan(c, options = {}) {
  if(c.engine&&options.script)throw Error('专用代理无需写入 Clash 脚本；请只部署后台服务');
  if(options.script && require('./connection-safety.cjs').modifiesClientNetwork(c.networkPolicy) && !options.networkPolicy)throw Error('已有全局网络策略需要单独复核；普通重新部署不会隐式重写 DNS / IPv6，请显式指定经过审阅的 --network-policy，或迁移到专用连接');
  const entry = release.runtimeEntry();
  const operations = [];
  if (options.networkPolicy) {
    if (!options.script) throw Error('Network policy changes need the actual persistent Verge script path');
    c = validate({ ...c, networkPolicy: readJSON(options.networkPolicy) });
    operations.push(target(path.join(envDir(c.name), 'managed.json'), JSON.stringify(c, null, 2) + '\n', 'profile'));
  }
  if (c.networkPolicy?.dns.mode && c.networkPolicy.dns.mode !== 'preserve') {
    for (const other of profiles()) {
      if (other.name !== c.name && other.networkPolicy?.dns.mode && other.networkPolicy.dns.mode !== 'preserve') throw Error('Mihomo DNS is global: another CAC environment already owns the DNS policy');
      if (other.name !== c.name && [other.guardPort, Number(new URL(other.upstream).port)].includes(c.networkPolicy.dns.port)) throw Error('DNS port overlaps another environment proxy port');
    }
  }
  const adapter = path.join(envDir(c.name), 'bin', process.platform === 'win32' ? 'claude-vscode.cmd' : 'claude-vscode');
  const launcher = path.join(envDir(c.name), 'bin', process.platform === 'win32' ? 'claude.cmd' : 'claude');
  if (process.platform === 'win32') {
    const qWin = v => `"${String(v).replaceAll('"', '""')}"`;
    for (const [file, command] of [[adapter, 'vscode-run'], [launcher, 'run']]) {
      operations.push(target(file, `@echo off\r\nsetlocal\r\nset "CAC_HOME=${home()}"\r\n${qWin(process.execPath)} ${qWin(entry)} ${command} --env ${qWin(c.name)} -- %*\r\n`, 'file', { mode: 0o700 }));
    }
  } else {
    for (const [file, command] of [[adapter, 'vscode-run'], [launcher, 'run']]) {
      operations.push(target(file, `#!/bin/sh\nexport CAC_HOME=${quote(home())}\nexec ${quote(process.execPath)} ${quote(entry)} ${command} --env ${quote(c.name)} -- "$@"\n`, 'file', { mode: 0o700 }));
    }
  }
  if (options.settings) {
    const text = fs.existsSync(options.settings) ? fs.readFileSync(options.settings, 'utf8') : '{}\n';
    const data = json(text);
    const oldEnv = data['claudeCode.environmentVariables'] || [];
    if (!Array.isArray(oldEnv)) throw Error('VSCode environmentVariables must be an array');
    const nextEnv = oldEnv.filter(x => !['CLAUDE_CONFIG_DIR', 'CAC_ENV'].includes(x.name));
    nextEnv.push({ name: 'CLAUDE_CONFIG_DIR', value: c.configDir }, { name: 'CAC_ENV', value: c.name });
    const keys = { 'claudeCode.claudeProcessWrapper': adapter, 'claudeCode.environmentVariables': nextEnv };
    if (data['claudeCode.claudeProcessWrapper'] && data['claudeCode.claudeProcessWrapper'] !== adapter && !options.replaceWrapper) throw Error('VSCode already has another wrapper; inspect it, then use --replace-wrapper explicitly');
    let after = text;
    for (const [key, value] of Object.entries(keys)) after = set(after, key, value);
    operations.push(target(options.settings, after, 'settings', { keys, oldKeys: Object.fromEntries(Object.keys(keys).map(k => [k, data[k] ?? null])) }));
  }
  if (options.script) {
    if(c.proxyClientBinding){const binding=require('./proxy-clients.cjs').bindingState(c);if(path.resolve(options.script)!==c.proxyClientBinding.scriptPath)throw Error('Deployment script differs from the selected client binding');if(c.networkPolicy&&c.networkPolicy.runtimeConfigFile!==binding.runtimeConfigFile)throw Error('Network policy belongs to a different client runtime file');}
    if(c.proxyClientBinding){
      const pc=require('./proxy-clients.cjs'),audit=require('./legacy-guard-audit.cjs');
      for(const linked of pc.associations(c.proxyClient,[c.proxyClientBinding.directory])) {
        if(path.resolve(linked.path)!==path.resolve(options.script)&&audit.inspectFile(linked.path).requiresManualMigration)throw Error('当前订阅的其他关联覆写仍包含旧 Claude Guard，请先备份并迁移旧入口及 DNS 引用；不会自动删除其他脚本。');
      }
    }
    if (c.mode !== 'guarded') throw Error('Verge script integration requires a guarded profile');
    let before = fs.existsSync(options.script) ? fs.readFileSync(options.script, 'utf8') : '';
    if(require('./legacy-guard-audit.cjs').inspectText(before).requiresManualMigration)throw Error('检测到旧 Claude Guard 配置，请先备份并迁移旧专用入口及 DNS 引用，再部署 CC Care；不会自动删除旧配置。');
    const without = removeBlock(before, c.name);
    const base = without.trim() ? without : 'function main(config) { return config; }\n';
    if (!/\bfunction\s+main\s*\(/.test(base)) throw Error('Verge script must declare function main(config)');
    const block = managedBlock(c);
    const after = base.replace(/\n?$/, '\n') + block;
    new vm.Script(after); // Compile only; never execute the user's script in the installer.
    operations.push(target(options.script, after, 'script', { block, name: c.name, previousBlock: before.includes(`// BEGIN CAC ${c.name}\n`) ? before.slice(before.indexOf(`// BEGIN CAC ${c.name}\n`), before.indexOf(`// END CAC ${c.name}\n`) + `// END CAC ${c.name}\n`.length) : null }));
  }
  if (options.service) {
    if (c.mode !== 'guarded') throw Error('Guard service requires a guarded profile');
    if (process.platform === 'win32') {
      const def = JSON.stringify({ schema: 1, environment: c.name, nodeBinary: process.execPath, runtimeEntry: entry, cacHome: home() }, null, 2) + '\n';
      operations.push(target(path.join(envDir(c.name), 'guard-service-def.json'), def, 'service'));
    } else if (process.platform === 'darwin') {
      const label = `local.cac.guard.${c.name}`;
      const plist = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>${label}</string><key>ProcessType</key><string>Interactive</string><key>Program</key><string>${xml(fs.realpathSync(process.execPath))}</string><key>ProgramArguments</key><array>${[fs.realpathSync(process.execPath), entry, 'guard', 'serve', '--env', c.name].map(v => `<string>${xml(v)}</string>`).join('')}</array><key>EnvironmentVariables</key><dict><key>CAC_HOME</key><string>${xml(home())}</string></dict><key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>10</integer><key>StandardOutPath</key><string>${xml(path.join(envDir(c.name), 'guard.log'))}</string><key>StandardErrorPath</key><string>${xml(path.join(envDir(c.name), 'guard-error.log'))}</string></dict></plist>\n`;
      operations.push(target(path.join(os.homedir(), 'Library', 'LaunchAgents', label + '.plist'), plist, 'service'));
    } else {
      throw Error('launchd installation is macOS-only');
    }
  }
  return { schema: 1, environment: c.name, operations: operations.filter(x => x.before !== x.after) };
}
function summary(p) { return { schema: p.schema, environment: p.environment, changes: p.operations.map(o => ({ path: o.path, action: o.before === null ? 'create' : 'update', kind: o.kind })), requiresVergeReload: p.operations.some(o => o.kind === 'script'), systemDNSModified: false, systemIPv6Modified: false }; }
function lock(fn) {
  fs.mkdirSync(home(), { recursive: true, mode: 0o700 });
  const file = path.join(home(), 'deployment.lock');
  const fd = fs.openSync(file, 'wx', 0o600);
  try { fs.writeFileSync(fd, String(process.pid)); return fn(); } finally { fs.closeSync(fd); fs.rmSync(file, { force: true }); }
}
function applyUnderLease(p) {
  return lock(() => {
    if (p.operations.some(o => ['service', 'profile'].includes(o.kind)) && serviceLoaded(p.environment)) throw Error('Stop the Guard service before changing its definition or network policy');
    if (p.operations.some(o => o.kind === 'script')) {
      const current = require('./config.cjs').load(p.environment);
      if (current.proxyClientBinding) {
        require('./proxy-clients.cjs').bindingState(current);
        if (p.operations.some(o => o.kind === 'script' && path.resolve(o.path) !== current.proxyClientBinding.scriptPath)) throw Error('Deployment script differs from the current client binding');
      }
    }
    for (const op of p.operations) {
      const current = fs.existsSync(op.path) ? hash(fs.readFileSync(op.path)) : null;
      if (current !== op.beforeHash) throw Error('Configuration changed since planning; generate a new plan');
    }
    if (!p.operations.length) return { changed: false };
    release.materialize();
    const journalDir=path.join(home(),'deployments');
    const latest=fs.existsSync(journalDir)?Math.max(0,...fs.readdirSync(journalDir).filter(n=>/^\d+-[a-f0-9]{8}\.json$/.test(n)).map(n=>Number(n.split('-')[0]))):0;
    const id = `${Math.max(Date.now(),latest+1)}-${crypto.randomBytes(4).toString('hex')}`;
    const manifest = path.join(home(), 'deployments', id + '.json');
    const state = { ...p, id, ownerPid: process.pid, state: 'applying', applied: [] };
    writeJSON(manifest, state);
    try {
      for (const op of p.operations) {
        atomic(op.path, op.after, op.mode || 0o600);
        state.applied.push(op.path); writeJSON(manifest, state);
      }
      state.state = 'applied'; writeJSON(manifest, state);
      return { changed: true, deployment: id, requiresVergeReload: p.operations.some(o => o.kind === 'script'), serviceLoaded: false };
    } catch (e) {
      for (const op of [...p.operations].reverse().filter(o => state.applied.includes(o.path))) { if (op.before === null) fs.rmSync(op.path, { force: true }); else atomic(op.path, op.before, op.mode || 0o600); }
      state.state = 'failed-restored'; writeJSON(manifest, state); throw e;
    }
  });
}
function rollbackUpdates(p, reader = file => fs.existsSync(file) ? fs.readFileSync(file,'utf8') : null) {
    const updates = [];
    for (const op of [...p.operations].reverse()) {
      const current = reader(op.path);
      if (current !== null && hash(current) === op.afterHash) { updates.push({ op, text: op.before }); continue; }
      if (op.kind === 'settings' && current !== null) {
        const data = json(current); let text = current;
        for (const [key, expected] of Object.entries(op.keys)) {
          if (key === 'claudeCode.environmentVariables' && Array.isArray(data[key])) {
            const owned = ['CLAUDE_CONFIG_DIR', 'CAC_ENV'];
            if (JSON.stringify(data[key].filter(x => owned.includes(x.name))) !== JSON.stringify(expected.filter(x => owned.includes(x.name)))) throw Error(`Managed setting changed; preserving newer work: ${key}`);
            const restored = [...data[key].filter(x => !owned.includes(x.name)), ...(op.oldKeys[key] || []).filter(x => owned.includes(x.name))];
            text = set(text, key, restored.length || op.oldKeys[key] !== null ? restored : undefined);
            continue;
          }
          if (JSON.stringify(data[key]) !== JSON.stringify(expected)) throw Error(`Managed setting changed; preserving newer work: ${key}`);
          text = set(text, key, op.oldKeys[key] === null ? undefined : op.oldKeys[key]);
        }
        updates.push({ op, text });
      } else if (op.kind === 'script' && current?.includes(op.block)) updates.push({ op, text: removeBlock(current, op.name) + (op.previousBlock || '') });
      else throw Error('Managed file changed; rollback stopped before modifying any files');
    }
    return updates;
}
function rollbackUnderLease(id, retiredRemoval = false) {
  if (!/^[0-9]+-[a-f0-9]{8}$/.test(id)) throw Error('Invalid deployment ID');
  return lock(() => {
    const file = path.join(home(), 'deployments', id + '.json'); const p = readJSON(file);
    if(p.storageRetired===true&&!retiredRemoval)throw Error('这条旧部署回退已在稳定精简中放弃；当前配置保留，请重新准备需要的程序。');
    if (p.state !== 'applied') throw Error('Deployment is not applied');
    if (p.operations.some(o => o.kind === 'vscode-state')) require('./vscode.cjs').ensureStopped(require('./config.cjs').load(p.environment));
    if (p.operations.some(o => o.kind === 'profile')) {
      const current = require('./config.cjs').load(p.environment);
      require('./browser.cjs').ensureStopped(current);
      require('./vscode.cjs').ensureStopped(current);
    }
    if (p.operations.some(o => ['service', 'profile'].includes(o.kind)) && serviceLoaded(p.environment)) throw Error('Stop the Guard service before rollback');
    require('./clash-setup.cjs').assertRegistrationClientsClosed(p.operations);
    const updates = rollbackUpdates(p);
    p.state = 'rollback-applying'; p.ownerPid = process.pid; writeJSON(file, p);
    for (const { op, text } of updates) { if (text === null) fs.rmSync(op.path, { force: true }); else atomic(op.path, text, op.mode || 0o600); }
    p.state = 'rolled-back'; writeJSON(file, p); return { deployment: id, state: p.state, requiresServiceUnload: p.operations.some(o => o.kind === 'service') };
  });
}
function service(c, action) {
  if(action!=='start')return serviceUnderEnvironmentLease(c,action);
  const release=require('./environment-sessions.cjs').acquire(c,{role:'service-start'});
  try{return serviceUnderEnvironmentLease(c,action);}finally{release();}
}
function serviceUnderEnvironmentLease(c, action) {
  if (!['start', 'stop'].includes(action)) throw Error('Unsupported service action');
  if (process.platform === 'win32') {
    const winSvc = require('./platform/service.cjs');
    if (action === 'stop') {
      // Asynchronous on Windows: Guard is asked to close itself first.
      const before = winSvc.readWinServiceState(c.name);
      return winSvc.stopWinGuardService(c.name).then(() => ({ loaded: false, changed: before.running }));
    }
    if (c.engine) require('./private-engine.cjs').assertSource(c);
    const before = winSvc.readWinServiceState(c.name);
    if (before.running) return { loaded: true, changed: false };
    winSvc.startWinGuardService(c.name, { nodeBinary: process.execPath, runtimeEntry: release.runtimeEntry() });
    return { loaded: true, changed: true };
  }
  if (process.platform !== 'darwin') throw Error('Unsupported service action');
  const label = `local.cac.guard.${c.name}`; const domain = `gui/${require('./platform/posix.cjs').uid()}`;
  if (action === 'stop') {
    // Stop is also a safe action before first deployment and after a previous
    // stop. Unlike the read-only UI snapshot, this write gate must distinguish
    // an explicitly absent job from a failed/timed-out launchctl observation.
    const observed = serviceStopProbe(label, domain);
    if (observed === null) return { loaded: false, changed: false };
    // Remember Guard and its private engine before unloading: the launchd entry
    // can disappear while both are still closing (the engine gets up to two
    // seconds). A write started in that window would see them as live sessions.
    const exiting = stoppingProcesses(c, observed);
    try { execFileSync('/bin/launchctl', ['bootout', `${domain}/${label}`], { stdio: 'pipe', timeout: 3000 }); }
    catch (error) {
      // Another caller may have unloaded the same job after our first check.
      if (!servicePresentForStop(label, domain)) return { loaded: false, changed: false };
      throw error;
    }
    // launchctl can acknowledge bootout before its registry stops showing the
    // job. Finish the stop before reporting success or allowing a rollback.
    const deadline = Date.now() + 3000;
    while (servicePresentForStop(label, domain) && Date.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    if (servicePresentForStop(label, domain)) throw Error('Guard service is still unloading; wait and check its state before rollback');
    const exitDeadline = Date.now() + 10000;
    while (exiting.some(processExists) && Date.now() < exitDeadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    if (exiting.some(processExists)) throw Error('后台保护已卸载，但 Guard 或专用代理还在退出。请稍等几秒再重试，没有继续写入。');
    return { loaded: false, changed: true };
  } else {
    if(c.engine)require('./private-engine.cjs').assertSource(c);
    const plist = path.join(os.homedir(), 'Library', 'LaunchAgents', `${label}.plist`);
    const argv = JSON.parse(execFileSync('/usr/bin/plutil', ['-extract', 'ProgramArguments', 'json', '-o', '-', plist], { encoding: 'utf8' }));
    const releases = fs.realpathSync(path.join(home(), 'releases')) + path.sep;
    if (argv.length !== 6 || !fs.realpathSync(argv[1]).startsWith(releases) || JSON.stringify(argv.slice(2)) !== JSON.stringify(['guard', 'serve', '--env', c.name])) throw Error('Service is not a CAC managed release');
    try { execFileSync('/bin/launchctl', ['print', `${domain}/${label}`], { stdio: 'pipe' }); return { loaded: true, changed: false }; } catch {}
    try { execFileSync('/bin/launchctl', ['bootstrap', domain, plist], { stdio: 'pipe' }); }
    catch { throw Error('Guard service could not be loaded by launchd; startup failed before route validation. Inspect the background service diagnostics; do not disable network protection'); }
  }
  return { loaded: action === 'start' };
}
// PIDs of this environment's Guard and private engine that a stop must outlast.
// Read failures only mean there is nothing to wait for; admission checks later
// still inspect every session record.
function stoppingProcesses(c, printed) {
  // Only an engine record owned by the running Guard counts: an old record left
  // by a crash may name a PID that now belongs to something else.
  let guardPid = null;
  // The PID comes from the launchctl print that confirmed the job; no second call.
  const pid = Number(String(printed || '').match(/^\s*pid = ([0-9]+)\s*$/m)?.[1]);
  if (Number.isSafeInteger(pid) && pid > 1 && pid !== process.pid) guardPid = pid;
  if (!guardPid) return [];
  const pids = [guardPid];
  try {
    const record = JSON.parse(fs.readFileSync(path.join(envDir(c.name), 'private-engine', 'process.json'), 'utf8'));
    if (record?.owner === guardPid && Number.isSafeInteger(record.pid) && record.pid > 1 && record.pid !== process.pid) pids.push(record.pid);
  } catch {}
  return pids;
}
// EPERM means the PID now belongs to another user's (system) process, never to
// this user's Guard or engine, so it counts as exited.
function processExists(pid) { try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH' && error.code !== 'EPERM'; } }
function servicePresentForStop(label, domain) { return serviceStopProbe(label, domain) !== null; }
// launchctl print output when the job is present, null when it is positively absent.
function serviceStopProbe(label, domain) {
  try {
    return String(execFileSync('/bin/launchctl', ['print', `${domain}/${label}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 3000 }) ?? '');
  } catch (error) {
    const stderr = Buffer.isBuffer(error.stderr) ? error.stderr.toString('utf8') : String(error.stderr || '');
    // Do not classify timeouts, permission failures, absent GUI domains or
    // arbitrary errors as a successful stop. Require launchctl's exact service
    // name and current GUI-domain absence diagnostic.
    if (Number.isInteger(error.status) && error.status > 0 && !error.signal && !error.killed &&
        stderr.includes(`Could not find service "${label}" in domain for user gui: ${require('./platform/posix.cjs').uid()}`)) return null;
    throw Error('Cannot verify whether the Guard service is stopped; inspect background service diagnostics and retry');
  }
}
function serviceLoaded(n) {
  return serviceInfo(n).loaded;
}
function serviceInfo(n) {
  if (process.platform === 'win32') {
    const st = require('./platform/service.cjs').readWinServiceState(n);
    return { loaded: st.loaded, running: st.running, pid: st.pid, state: st.running ? 'running' : 'not-loaded' };
  }
  if (process.platform !== 'darwin') return {loaded:false,running:false,pid:null,state:'unavailable'};
  try {
    const output=execFileSync('/bin/launchctl', ['print', `gui/${require('./platform/posix.cjs').uid()}/local.cac.guard.${n}`], { encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:3000 });
    const pid=Number(output.match(/^\s*pid = ([0-9]+)\s*$/m)?.[1])||null;
    const state=output.match(/^\s*state = ([^\r\n]+)$/m)?.[1]?.trim()||'unknown';
    return {loaded:true,running:state==='running'&&Number.isInteger(pid)&&pid>0,pid,state};
  } catch { return {loaded:false,running:false,pid:null,state:'not-loaded'}; }
}
function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) throw Error('Invalid recovery owner PID');
  try { process.kill(pid, 0); return true; } catch (e) { if (e.code === 'ESRCH') return false; throw e; }
}
function recoveryPlan(id) {
  if (!/^[0-9]+-[a-f0-9]{8}$/.test(id)) throw Error('Invalid deployment ID');
  const p = readJSON(path.join(home(), 'deployments', id + '.json'));
  if (!['applying', 'rollback-applying'].includes(p.state)) throw Error('No interrupted deployment to recover');
  if (p.ownerPid && alive(p.ownerPid)) throw Error('Deployment process is still running; recovery refused');
  const updates = [];
  for (const op of [...p.operations].reverse()) {
    if (fs.existsSync(op.path) && fs.lstatSync(op.path).isSymbolicLink()) throw Error('Recovery refuses symlink targets');
    const current = fs.existsSync(op.path) ? hash(fs.readFileSync(op.path)) : null;
    if (current === op.beforeHash) continue;
    if (current !== op.afterHash) throw Error('File changed outside interrupted deployment; recovery refuses to overwrite it');
    updates.push(op);
  }
  return {p, updates};
}
function recoverUnderLease(id, apply = false) {
  const initial = recoveryPlan(id);
  if (!apply) return {deployment:id,environment:initial.p.environment,changes:initial.updates.map(o=>({path:o.path,action:o.before===null?'remove-created-file':'restore'})),preservesAccounts:true};
  const stale = path.join(home(), 'deployment.lock');
  if (fs.existsSync(stale)) {
    if (fs.lstatSync(stale).isSymbolicLink()) throw Error('Invalid deployment lock');
    const content = fs.readFileSync(stale, 'utf8'); const pid = Number(content);
    if (alive(pid)) throw Error('Another deployment is still running');
    // Only discard the same dead owner's lock we inspected.
    if (fs.readFileSync(stale, 'utf8') !== content) throw Error('Deployment lock changed');
    fs.unlinkSync(stale);
  }
  return lock(() => {
    const {p, updates} = recoveryPlan(id);
    if (serviceLoaded(p.environment)) throw Error('Stop the Guard service before recovering interrupted deployment');
    require('./clash-setup.cjs').assertRegistrationClientsClosed(p.operations);
    if(fs.existsSync(path.join(envDir(p.environment),'managed.json'))){const config = require('./config.cjs').load(p.environment);
    require('./vscode.cjs').ensureStopped(config); require('./browser.cjs').ensureStopped(config);}
    for (const op of updates) { if (op.before === null) fs.rmSync(op.path, {force:true}); else atomic(op.path,op.before,op.mode||0o600); }
    p.state='recovered'; writeJSON(path.join(home(),'deployments',id+'.json'),p);
    return {deployment:id,state:p.state,preservesAccounts:true,requiresVergeReload:p.operations.some(o=>o.kind==='script')};
  });
}
// Deployment can write the dedicated VSCode settings tree even without going
// through vscode.harden. Hold the same shared lease for its entire transaction,
// including rollback/failure restoration. Nested shared leases are intentional.
function withDataAccess(p,fn) {
  const release=require('./data-access.cjs').acquire({name:p.environment},{shared:true});
  try{return fn();}finally{release();}
}
// T3 Code instances follow launcher changes (runtime/t3-instances.cjs, best effort).
const t3=fn=>require('./t3-instances.cjs').after(fn);
function apply(p){return t3(()=>require('./environment-sessions.cjs').withLock(()=>withDataAccess(p,()=>applyUnderLease(p))));}
function rollback(id,{retiredRemoval=false}={}){
  if(!/^[0-9]+-[a-f0-9]{8}$/.test(id))throw Error('Invalid deployment ID');
  const p=readJSON(path.join(home(),'deployments',id+'.json'));
  return t3(()=>require('./environment-sessions.cjs').withLock(()=>withDataAccess(p,()=>rollbackUnderLease(id,retiredRemoval))));
}
function recover(id,apply=false){
  if(!apply)return recoverUnderLease(id,false);
  const {p}=recoveryPlan(id);
  return t3(()=>require('./environment-sessions.cjs').withLock(()=>withDataAccess(p,()=>recoverUnderLease(id,true))));
}
module.exports = { plan, summary, apply, rollback, rollbackUpdates, recover, recoveryPlan, service, serviceLoaded, serviceInfo, managedBlock, json, target };
