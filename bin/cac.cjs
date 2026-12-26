#!/usr/bin/env node
'use strict';
if (Number(process.versions.node.split('.')[0]) < 22) { process.stderr.write('CC Care runtime requires Node.js 22+\n'); process.exit(1); }
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const help = `CC Care — macOS / Clash Verge / Clash Party / VSCode

Read-only:
  cac doctor [--live] [--system-network]
  cac env ls
  cac env show NAME
  cac env active
  cac guard status --env NAME
  cac guard check --env NAME
  cac deploy recover DEPLOYMENT_ID [--apply]
  cac deploy plan --env NAME [--settings PATH] [--script PATH] [--service]
      [--network-policy FILE]
  cac network audit --env NAME [--live]
  cac network system
  cac dns check --env NAME [--system-dns IP]
  cac region check|status --env NAME
  cac privacy status --env NAME
  cac vscode audit --env NAME

Configuration and deployment:
  cac browser configure --env NAME --binary /absolute/Firefox.app/Contents/MacOS/firefox [--apply]
  cac browser firefox-updates default|status|disable|enable --env NAME
  cac apps status | plan [--codex ENV|none] [--antigravity ENV|none] | apply PLAN_ID
  cac t3 status|sync [--file /absolute/settings.json]
      Add one Claude instance per environment to T3 Code (ccCare-NAME); other settings untouched
  cac orca status|apply|active-launcher [--env NAME] [--mode pinned|active] [--keep-permissions]
      Inspect or safely configure local Orca (offline-only, backs up profile-state.db, disables usage polling)
  cac browser open --env NAME    Read HTTPS URL from stdin; do not put OAuth URLs in shell history
  cac env create NAME --node NODE --country US --controller-socket PATH
      [--upstream http://127.0.0.1:17899] [--guard-port 17900]
      [--controller http://127.0.0.1:9090] [--secret-file PATH]
      [--binary /absolute/path/to/claude] [--route-root SELECTOR] [--provider PROVIDER]
  cac env import NAME --file profile.json
  cac secret import --from PATH --to PATH
  cac deploy apply --env NAME [--settings PATH] [--script PATH] [--service]
  cac vscode configure --env NAME --settings PATH [--apply]
  cac vscode harden --env NAME --extension /absolute/extension/directory [--apply]
  cac vscode open --env NAME --code /absolute/path/to/code -- /absolute/project
  cac guard serve --env NAME
  cac guard start|stop --env NAME
  cac rollback DEPLOYMENT_ID
  cac run --env NAME -- [Claude arguments]
  cac acp [--env NAME]         Run the managed ACP Agent on stdin/stdout
  cac acp list | select NAME|--auto | version
  cac acp --agent /absolute/agent --workspace /absolute/directory [--mode transparent|restricted-v1] -- [agent arguments]
  cac acp --adapter /absolute/adapter --claude-executable /absolute/claude --workspace /absolute/directory -- [adapter arguments]
  cac relay --upstream URL --port PORT
  cac privacy verify --env NAME --binary /absolute/path/to/claude
  cac privacy enable --env NAME --binary /absolute/path/to/claude
  cac privacy disable --env NAME
  cac privacy requests allow|block --env NAME    Claude non-essential requests (/usage etc.)
  cac strict backend [native|container] --env NAME   Where this environment runs Claude (container = isolated Linux)
  cac strict identity [--rotate] [--reset-volume] --env NAME  Container hostname/MAC/machine-id/username (rotate needs all containers stopped)
  cac strict login --env NAME                Sign in to Claude inside this environment's isolated container via dedicated Firefox
  cac strict open-login-url --env NAME [URL] Open a Claude OAuth URL in this environment's dedicated Firefox (reads stdin if URL omitted)
  cac strict host-exec-report --env NAME     Show host auto-executed project files modified during the last container session
  cac strict mounts [add|rm] [PATH] [--rw] --env NAME  Manage extra shared directories for container mode
  cac strict host-bridge [on|off|hybrid|full-host] --env NAME  Configure controlled host execution bridge for container mode
  cac strict vz [status|prepare|import PATH|start|stop|cleanup|migrate] [--env NAME]  Manage built-in Apple Virtualization VM
  cac claude install latest|VERSION
  cac claude ls
  cac claude pin VERSION --env NAME
  cac claude uninstall VERSION
  cac legacy ...    Explicit upstream 1.5.7 commands (may modify legacy config)

Protected profiles do not fall back to direct connections.
Deploying writes files; reload the selected proxy client profile and start the Guard service,
then verify cac doctor --live. It does not sign in or send a Claude prompt.
`;
function parse(args) {
  const flags = {}; const positional = []; let rest = [];
  const bools = new Set(['live', 'apply', 'service', 'replace-wrapper', 'system-network', 'rotate', 'rw', 'reset-volume', 'remove-base-image', 'keep-permissions']);
  const allowed = new Set(['env', 'node', 'provider', 'country', 'controller', 'controller-socket', 'upstream', 'guard-port', 'secret-file', 'binary', 'route-root', 'file', 'from', 'to', 'settings', 'script', 'port', 'mode', 'network-policy', 'system-dns', 'extension', 'code', 'memory', 'cpus', 'idle', ...bools]);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--') { rest = args.slice(i + 1); break; }
    if (!args[i].startsWith('--')) positional.push(args[i]);
    else {
      const key = args[i].slice(2);
      if (!allowed.has(key)) throw Error(`Unknown option --${key}`);
      if (bools.has(key)) flags[key] = true;
      else { if (!args[i + 1] || args[i + 1].startsWith('--')) throw Error(`--${key} needs a value`); flags[key] = args[++i]; }
    }
  }
  return { flags, positional, rest };
}
const print = v => process.stdout.write(JSON.stringify(v, null, 2) + '\n');
async function main(args) {
  if (!args.length || ['help', '--help', '-h'].includes(args[0])) { process.stdout.write(help); return 0; }
  if (['--version', '-v'].includes(args[0])) { process.stdout.write(require('../package.json').version + '\n'); return 0; }
  // Explicit developer options and the managed entry share one CLI without fallback.
  if (args[0] === 'acp') return require('../runtime/acp-launch.cjs').entry(args.slice(1));
  const cfg = require('../runtime/config.cjs');
  const guard = require('../runtime/guard.cjs');
  const deploy = require('../runtime/deploy.cjs');
  const discover = require('../runtime/discover.cjs');
  if (args[0] === 'legacy') {
    process.stderr.write('CAC: invoking upstream legacy management; this does not configure Managed Guard.\n');
    return spawnSync('bash', [path.join(__dirname, '..', 'legacy', 'cac-legacy'), ...args.slice(1)], { stdio: 'inherit' }).status ?? 1;
  }
  const { flags: f, positional: p, rest } = parse(args); const [cmd, action, value] = p;
  const profile = () => cfg.load(f.env || value || '');
  if (cmd === 'vscode' && ['harden', 'audit', 'open'].includes(action)) {
    const vscode = require('../runtime/vscode.cjs'); const c = profile();
    if (action === 'harden') { print(vscode.harden(c, f.extension, Boolean(f.apply))); return 0; }
    if (action === 'audit') { const { state } = vscode.inspect(c); const file = path.join(vscode.base(c), 'host-status.json'); print({ integrityPassed: true, version: state.version, build: state.id, host: fs.existsSync(file) ? cfg.readJSON(file) : 'not-started', realPanelAccepted: false }); return 0; }
    return vscode.open(c, f.code, rest);
  }
  if (cmd === 'apps') {
    const routing = require('../runtime/app-routing.cjs');
    if (action === 'status' && !value) { print(routing.status(f.client ? { client: f.client } : {})); return 0; }
    if (action === 'plan' && !value) { const apps = {}; for (const a of routing.APPS) if (f[a.id] !== undefined) apps[a.id] = f[a.id] === 'none' ? '' : f[a.id]; print(routing.plan({ apps, ...(f.client ? { client: f.client } : {}) })); return 0; }
    if (action === 'apply' && value) { print(routing.apply(value)); return 0; }
    throw Error('Use: cac apps status | plan [--codex ENV|none] [--antigravity ENV|none] [--client verge|party] | apply PLAN_ID');
  }
  if (cmd === 't3') {
    const t3 = require('../runtime/t3-instances.cjs');
    if (!['status', 'sync'].includes(action) || value) throw Error('Use: cac t3 status|sync [--file /absolute/settings.json]');
    print(t3[action](f.file ? { file: f.file } : {})); return 0;
  }
  if (cmd === 'orca') {
    const orca = require('../runtime/orca-integration.cjs');
    const envTarget = f.env || value || null;
    if (action === 'status') { print(orca.status(envTarget)); return 0; }
    if (action === 'active-launcher') { print(orca.ensureActiveLauncher()); return 0; }
    if (action === 'apply') {
      const mode = f.mode === 'active' ? 'active' : 'pinned';
      print(orca.apply(envTarget, { mode, safePermissions: !f['keep-permissions'] }));
      return 0;
    }
    throw Error('Use: cac orca status|apply|active-launcher [--env NAME] [--mode pinned|active] [--keep-permissions]');
  }
  if (cmd === 'browser') {
    const browser = require('../runtime/browser.cjs');
    const c = profile();
    // The dedicated profile's Firefox auto-update switches (profile preferences on macOS).
    if (action === 'firefox-updates') {
      const updates = require('../runtime/firefox-updates.cjs');
      if (!['default', 'status', 'disable', 'enable'].includes(value)) throw Error('Use: cac browser firefox-updates default|status|disable|enable --env NAME');
      print(value === 'default' ? updates.applyDefault(c) : updates[value](c)); return 0;
    }
    if (action === 'configure') { print(browser.configure(c, f.binary, Boolean(f.apply))); return 0; }
    if (action === 'open') {
      let input = '';
      for await (const chunk of process.stdin) { input += chunk; if (input.length > 16385) throw Error('Login browser URL input too long'); }
      print(await browser.open(c, input.replace(/\r?\n$/, ''))); return 0;
    }
  }
  if(cmd==='region'){const c=profile(),region=require('../runtime/region.cjs');if(action==='check'){await region.ensure(c);print(region.report(c));return 0;}if(action==='status'){print(region.report(c));return 0;}}
  if (cmd === 'doctor') { const result = await discover.doctor(Boolean(f.live)); if (f['system-network']) result.systemNetwork = require('../runtime/system-network.cjs').inspect(); print(result); return 0; }
  if (cmd === 'strict') {
    const strict = require('../runtime/strict-container.cjs');
    if (action === 'vz') {
      const vz = require('../runtime/vz-runtime.cjs');
      if (!value || value === 'status') { print({ ...vz.status(), storage: vz.storageStats() }); return 0; }
      if (value === 'prepare') { const r = await vz.prepare(); print({ ...r, storage: vz.storageStats() }); return 0; }
      if (value === 'rollback') { const r = await vz.rollbackPreparedDisk(); print({ ...r, storage: vz.storageStats() }); return 0; }
      if (value === 'import') { const target = p[3]; if (!target) throw Error('Use: cac strict vz import <PATH>'); print(vz.importBaseImage(path.resolve(target))); return 0; }
      if (value === 'start') { print(await vz.ensureRunning()); return 0; }
      if (value === 'stop') { print(await vz.stop()); return 0; }
      if (value === 'cleanup') { print(await vz.cleanup({ removeBaseImage: Boolean(f['remove-base-image']) })); return 0; }
      if (value === 'settings') {
        const patch = {};
        if (f.memory) patch.memoryGiB = Number.parseInt(f.memory, 10);
        if (f.cpus) patch.cpus = Number.parseInt(f.cpus, 10);
        if (f.idle !== undefined) patch.idleTimeoutSeconds = Number.parseInt(f.idle, 10);
        print(Object.keys(patch).length ? vz.writeSettings(patch) : vz.readSettings());
        return 0;
      }
      if (value === 'migrate') { if (!f.env) throw Error('--env is required'); print(vz.migrateEnvironmentToEmbeddedVZ(cfg.name(f.env))); return 0; }
      throw Error('Use: cac strict vz [status|prepare|rollback|import PATH|start|stop|cleanup|settings|migrate] [--env NAME]');
    }
    // Container backend switch and the container's own device identity.
    if (!f.env) throw Error('--env is required'); const n = cfg.name(f.env);
    if (action === 'backend') { if (value) { if (require('../runtime/tool-exits.cjs').is(n)) throw Error('专用出口不能运行 Claude'); const s = require('../runtime/environment-sessions.cjs').inspect(n); if (!s.busy && !s.serviceLoaded) await strict.wakeEmbeddedVzForEnv(n); print(require('../runtime/backend-migration.cjs').setBackend(n, value)); } else print({ environment: n, backend: strict.backend(n) }); return 0; }
    if (action === 'identity') { if (f.rotate) { if (f['reset-volume']) await strict.wakeEmbeddedVzForEnv(n, { evenWithoutState: true }); print(strict.rotateIdentity(n, { resetVolume: Boolean(f['reset-volume']) })); } else { const id = strict.identity(n); print({ environment: n, hostname: id.hostname, username: id.username, createdAt: id.createdAt }); } return 0; }
    if (action === 'login') { const c = cfg.load(n); return await strict.login(c, null); }
    if (action === 'open-login-url') {
      const c = cfg.load(n);
      let raw = value || '';
      if (!raw) { for await (const chunk of process.stdin) { raw += chunk; if (raw.length > 16385) throw Error('Login browser URL input too long'); } raw = raw.replace(/\r?\n$/, ''); }
      print(await strict.openLoginUrl(c, raw));
      return 0;
    }
    if (action === 'host-exec-report') { print(require('../runtime/host-exec-files.cjs').readReport(n) || { environment: n, changed: false, files: [], gitChanges: [] }); return 0; }
    if (action === 'mounts') {
      const current = strict.extraMounts(n).mounts;
      if (!value || value === 'list') { print(strict.extraMounts(n)); return 0; }
      if (value === 'add') {
        const target = p[3]; if (!target) throw Error('Use: cac strict mounts add <DIR> [--rw] --env NAME');
        const next = [...current, { path: path.resolve(target), readOnly: !Boolean(f.rw) }];
        print(strict.setExtraMounts(n, next)); return 0;
      }
      if (value === 'rm' || value === 'remove') {
        const target = p[3]; if (!target) throw Error('Use: cac strict mounts rm <DIR> --env NAME');
        const resolved = path.resolve(target);
        const next = current.filter(m => path.resolve(m.path) !== resolved);
        print(strict.setExtraMounts(n, next)); return 0;
      }
      throw Error('Use: cac strict mounts [list|add|rm] [DIR] [--rw] --env NAME');
    }
    if (action === 'host-bridge') {
      if (!value || value === 'status') { print(strict.hostBridgeConfig(n)); return 0; }
      if (value === 'on' || value === 'enable') { print(strict.setHostBridgeConfig(n, { enabled: true })); return 0; }
      if (value === 'off' || value === 'disable') { print(strict.setHostBridgeConfig(n, { enabled: false })); return 0; }
      if (value === 'hybrid' || value === 'full-host') { print(strict.setHostBridgeConfig(n, { enabled: true, mode: value })); return 0; }
      throw Error('Use: cac strict host-bridge [status|on|off|hybrid|full-host] --env NAME');
    }
  }
  if (cmd === 'privacy') {
    const privacy = require('../runtime/privacy.cjs'); const c = profile();
    if (action === 'status') { print(privacy.status(c)); return 0; }
    if (action === 'verify') { print(privacy.verify(c, f.binary)); return 0; }
    if (action === 'enable') { print(privacy.enable(c, f.binary)); return 0; }
    if (action === 'disable') { print(privacy.disable(c)); return 0; }
    if (action === 'requests') { if (!f.env) throw Error('--env is required'); print(privacy.requests(c, value)); return 0; }
  }
  if (cmd === 'network') {
    if (action === 'system') { print(require('../runtime/system-network.cjs').inspect()); return 0; }
    if (action === 'audit') {
      const c = profile(); const report = require('../runtime/network-policy.cjs').evidence(c);
      if (f.live) {
        try { await guard.routeSnapshot(c); report.liveCorePolicy = 'passed'; } catch (e) { report.liveCorePolicy = 'failed'; report.liveError = e.message; }
      }
      print(report); return report.checked && !report.violations.length && (!f.live || report.liveCorePolicy === 'passed') ? 0 : 2;
    }
  }
  if (cmd === 'dns' && action === 'check') { const report = await require('../runtime/dns-check.cjs').check(profile(), f['system-dns']); print(report); return report.passed ? 0 : 2; }
  if (cmd === 'claude') {
    const versions = require('../runtime/versions.cjs');
    if (action === 'ls') { print(versions.list()); return 0; }
    if (action === 'install') { print(await versions.install(value || 'latest')); return 0; }
    if (action === 'pin') { print(versions.pin(f.env, value)); return 0; }
    if (action === 'uninstall') { print(versions.uninstall(value)); return 0; }
  }
  if (cmd === 'secret' && action === 'import') { print(discover.secretFromConfig(f.from, f.to)); return 0; }
  if (cmd === 'env') {
    if (['ls', 'list'].includes(action)) { print(cfg.profiles().map(c => ({ name: c.name, mode: c.mode, binaryPolicy: c.binaryPolicy }))); return 0; }
    if (action === 'active') { print(require('../runtime/active-environment.cjs').status()); return 0; }
    if (action === 'show') { const c = cfg.load(value); const safe = { ...c }; if (safe.upstream) { const u = new URL(safe.upstream); if (u.username) u.username = 'REDACTED'; if (u.password) u.password = 'REDACTED'; safe.upstream = u.toString(); } print(safe); return 0; }
    if (action === 'import') { const input = cfg.readJSON(f.file); if (input.name !== value) throw Error('Imported profile name must match'); print({ created: cfg.create(value, input).name }); return 0; }
    if (action === 'create') {
      const options = {region:{mode:'exit-ip',language:'en-US'}};
      for (const [flag, key] of Object.entries({ node: 'expectedNode', provider:'nodeProvider', country: 'expectedCountry', upstream: 'upstream', binary: 'binary', 'route-root': 'routeRoot', mode: 'mode' })) if (f[flag]) options[key] = f[flag];
      if(options.mode&&options.mode!=='guarded')delete options.region;
      if (f['guard-port']) options.guardPort = Number(f['guard-port']);
      options.controller = { ...(f['controller-socket'] ? { socketPath: path.resolve(f['controller-socket']) } : { url: f.controller || 'http://127.0.0.1:9090' }), ...(f['secret-file'] ? { secretFile: path.resolve(f['secret-file']) } : {}) };
      print({ created: cfg.create(value, options).name, deploymentRequired: true }); return 0;
    }
  }
  if (cmd === 'guard') {
    const c = profile();
    if (action === 'serve') {
      const releaseEnvironment=require('../runtime/environment-sessions.cjs').acquire(c,{role:'guard'});
      const activeEnvironment=require('../runtime/active-environment.cjs');
      const releaseActive=()=>{try{activeEnvironment.release(c);}catch{}};
      process.once('exit',releaseEnvironment);
      process.once('exit',releaseActive);
      let engine,instance,starting,closing=false,closeTask;
      const close=()=>{if(closeTask)return closeTask;closing=true;closeTask=(async()=>{try{if(starting)await starting.catch(()=>{});if(instance)await instance.close();}finally{try{if(engine)await engine.close();}finally{releaseActive();releaseEnvironment();}}})().catch(error=>{releaseEnvironment();throw error;});return closeTask;};
      for(const signal of ['SIGINT','SIGTERM','SIGHUP'])process.once(signal,async()=>{await close();process.exit(0);});
      try {
        let watching;
        const watchEngine=()=>{
          if(!engine||watching===engine)return;
          const watched=watching=engine;
          watched.onExit(async()=>{if(engine===watched&&!closing){await close();process.exit(1);}});
        };
        const replaceEngine=async profile=>{
          const previous=engine;
          engine=null;
          if(previous)await previous.close();
          if(closing)throw Error('Guard is stopping');
          engine=await require('../runtime/private-engine.cjs').start(profile);
        };
        if(c.engine){starting=replaceEngine(c);await starting;}
        if(closing){if(engine)await engine.close();return 0;}
        const options=process.platform==='win32'?{onStopRequest:async()=>{await close();process.exit(0);}}:
          c.engine?{replaceEngine,watchEngine}:{};
        instance=await guard.startGuard(c,options);
        // Followers (e.g. Cindy) pick this environment's launcher; launches still
        // go through admission and route validation.
        // Tool exits are not Claude environments: never become the one Cindy follows.
        if(!require('../runtime/tool-exits.cjs').is(c.name))activeEnvironment.claim(c);
        watchEngine();
      }catch(e){await close();throw e;}
      process.stderr.write(`CAC Guard ${c.name}: ${instance.state.state}\n`);
      return null;
    }
    if (action === 'status') { const s = await guard.status(c),service=deploy.serviceInfo(c.name); print({...s,service,serviceLoaded:service.loaded,region:require('../runtime/region.cjs').report(c)}); return s.state === 'ready' && Date.now() < s.expiresAt ? 0 : 2; }
    if (action === 'check') {
      // If the background service is already loaded, refresh that Guard's
      // state instead of running a detached one-off probe.  The detached path
      // remains available for a manual check before the service is deployed.
      try {
        await guard.status(c);
        await guard.requestCheck(c);
        let latest;
        for (let i = 0; i < 60; i++) {
          await new Promise(resolve => setTimeout(resolve, 500));
          latest = await guard.status(c);
          if (latest.state === 'ready' && Date.now() < latest.expiresAt) {
            print({ state: 'validated', country: latest.country, checkedAt: latest.checkedAt, coverage: 'background-guard' }); return 0;
          }
          if (latest.recovery?.phase === 'blocked' || latest.recovery?.phase === 'stopped') break;
        }
        print({ state: latest?.state || 'blocked', reason: latest?.reason || 'no fresh evidence', recovery: latest?.recovery || null, coverage: 'background-guard' }); return 2;
      } catch {
        // No live Guard is available.  Keep the original probe-only command
        // for setup and diagnostics without pretending it updates a service.
      }
      const route = await guard.routeSnapshot(c); const { probe } = require('../runtime/net.cjs');
      const exit = await probe(c, socket => guard.inspectConnection(c, socket, route));
      print({ state: 'validated', route, country: exit.country, checkedAt: new Date().toISOString(), coverage: 'probe-only', targetMacAccepted: false }); return 0;
    }
    if (['start', 'stop'].includes(action)) { print(await deploy.service(c, action)); return 0; }
  }
  if (cmd === 'deploy' && action === 'recover') { print(deploy.recover(value,Boolean(f.apply))); return 0; }
  if (cmd === 'deploy' || (cmd === 'vscode' && action === 'configure')) {
    const c = profile();
    if (cmd === 'deploy' && !['plan', 'apply'].includes(action)) throw Error('Use deploy plan or deploy apply');
    if (cmd === 'vscode' && !f.settings) throw Error('Choose the exact VSCode profile settings.json with --settings');
    const plan = deploy.plan(c, { settings: f.settings, script: f.script, service: f.service, replaceWrapper: f['replace-wrapper'], networkPolicy: f['network-policy'] });
    if (action === 'apply' || f.apply) print(deploy.apply(plan)); else print(deploy.summary(plan));
    return 0;
  }
  if (cmd === 'rollback') { print(deploy.rollback(action)); return 0; }
  if (cmd === 'run' || cmd === 'vscode-run') { const c = profile(); if (require('../runtime/tool-exits.cjs').is(c.name)) throw Error('这是给其他工具用的专用出口，不能用来打开 Claude'); return require('../runtime/launch.cjs').run(c, rest, cmd === 'vscode-run'); }
  if (cmd === 'acp-worker' && p.length === 1 && f.env && Object.keys(f).length === 1) {
    const c = profile();
    if (require('../runtime/tool-exits.cjs').is(c.name)) throw Error('此环境不支持 Claude');
    const controller = new AbortController();
    const stop = () => controller.abort();
    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, stop);
    try {
      return await require('../runtime/launch.cjs').run(c, rest, false, { requireContainer: true, hostBridge: false, signal: controller.signal });
    } finally {
      for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.off(signal, stop);
    }
  }
  if (cmd === 'run-active') { return require('../runtime/orca-integration.cjs').runActive(rest); }
  if (cmd === 'relay') {
    const { startRelay } = require('../runtime/relay.cjs');
    const r = await startRelay(f.upstream, Number(f.port));
    for (const s of ['SIGINT', 'SIGTERM']) process.on(s, async () => { await r.close(); process.exit(0); });
    return null;
  }
  throw Error('Unknown command. Run cac --help');
}
main(process.argv.slice(2)).then(code => { if (code !== null) process.exitCode = code; }).catch(error => {
  const rawMessage = String(error?.message || 'Command failed');
  const rawStderr = error?.stderr ? (Buffer.isBuffer(error.stderr) ? error.stderr.toString('utf8') : String(error.stderr)) : '';
  const firstStderr = rawStderr.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/).map(s => s.trim()).find(s => s && !/^at\s+/.test(s)) || '';
  const chosen = /^Command failed:/i.test(rawMessage) ? (firstStderr || '命令执行失败') : (rawMessage.split(/\r?\n/).map(s => s.trim()).find(Boolean) || 'Command failed');
  const message = chosen.replace(/(https?:\/\/)[^/@\s]+:[^/@\s]+@/g, '$1REDACTED@').replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer REDACTED');
  process.stderr.write(`CAC: ${message}\n`);
  process.exitCode = 1;
});
