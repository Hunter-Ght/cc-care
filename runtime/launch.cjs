'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { envDir } = require('./config.cjs');
const { status } = require('./guard.cjs');

function environment(c, base = process.env) {
  const env = { ...require('./auth-policy.cjs').environment(c,base), CAC_ENV: c.name, CAC_ENV_DIR: envDir(c.name) };
  const addr = c.mode === 'guarded' ? `http://127.0.0.1:${c.guardPort}` : c.mode === 'proxy' ? c.upstream : null;
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY']) { delete env[key]; delete env[key.toLowerCase()]; }
  if (addr) {
    if (c.mode === 'proxy' && !/^https?:/.test(addr)) throw Error('Claude does not accept SOCKS directly; use CAC relay or a Mihomo mixed listener');
    for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY']) env[key] = env[key.toLowerCase()] = addr;
    env.NO_PROXY = env.no_proxy = 'localhost,127.0.0.1,::1';
  }
  if (c.telemetry === 'stealth' || c.telemetry === 'paranoid') env.DISABLE_TELEMETRY = '1';
  if (c.telemetry === 'paranoid') require('./telemetry.cjs').applyNonessential(c, Object.assign(env, { DISABLE_ERROR_REPORTING: '1', OTEL_SDK_DISABLED: 'true' }));
  delete env.CLAUDECODE;
  // Dedicated program updates are paired and prepared by CC Care. Never let
  // the native background updater silently replace one half of that pair.
  if (c.mode === 'guarded') env.DISABLE_AUTOUPDATER = '1';
  return require('./region.cjs').environment(c,env);
}
function binary(c, args, vscode) {
  let bundled;
  const rest = [...args];
  if (vscode && rest[0] && path.isAbsolute(rest[0]) && /(?:^|\/)claude(?:\.exe)?$/.test(rest[0])) bundled = rest.shift();
  const executable = c.binaryPolicy === 'bundled' && bundled ? bundled : c.binary;
  if (!executable || !path.isAbsolute(executable)) throw Error('Configure an absolute Claude binary for terminal use or provide the extension bundled binary');
  fs.accessSync(executable, fs.constants.X_OK);
  return { executable, args: rest };
}
async function runUnderLease(c, args, vscode = false) {
  require('./connection-safety.cjs').managedEntry(c);
  const selected = binary(c, args, vscode);
  const authPolicy=require('./auth-policy.cjs');authPolicy.assertArguments(c,selected.args);authPolicy.assertSettings(c,process.cwd());
  if (c.mode === 'guarded') {
    if(!require('./region.cjs').enabled(c))throw Error('Enable exit-IP region protection and reprepare this profile before launching Claude');
    const s = await status(c);
    if (s.state !== 'ready' || Date.now() >= s.expiresAt) throw Error('Guard has no fresh validated route; refusing to launch Claude');
  }
  const region=require('./region.cjs');
  if(region.enabled(c)&&c.privacy?.mode!=='verified')throw Error('Exit-IP region protection requires verified process privacy; prepare this profile first');
  const regionRecord=await region.ensure(c);
  const restricted = require('./controller-sandbox.cjs').command(c, selected.executable, selected.args);
  let env = environment(c);
  if (c.privacy?.mode === 'verified') {
    const privacy = require('./privacy.cjs'); privacy.inspect(c, selected.executable); env = privacy.inject(c, env);
  }
  const handoff = require('./browser-handoff.cjs');let browserBroker;
  try {
    if (c.browser) handoff.inspect(selected.executable);
    if(c.mode==='guarded')await require('./accounts.cjs').assertLaunch(c,selected.args);
    if(c.browser&&c.mode==='guarded')browserBroker=await require('./browser-broker.cjs').create(c);
    env = handoff.inject(c, env, { broker:browserBroker,privacyBridge: c.privacy?.mode === 'verified' ? env.CAC_PRIVACY_BRIDGE_DIR : undefined });
  } catch (e) { browserBroker?.close();if (c.privacy?.mode === 'verified') require('./privacy.cjs').cleanup(env); throw e; }
  let releaseRegion;try{releaseRegion=region.acquire(c,regionRecord);}catch(e){browserBroker?.close();handoff.cleanup(env);if(c.privacy?.mode==='verified')require('./privacy.cjs').cleanup(env);throw e;}
  let child;try{child = spawn(restricted.executable, restricted.args, { env, stdio: 'inherit', detached: process.platform !== 'win32' });}catch(e){browserBroker?.close();releaseRegion();handoff.cleanup(env);if(c.privacy?.mode==='verified')require('./privacy.cjs').cleanup(env);throw e;}
  let releaseChild=()=>{},registrationError=null;
  let releaseEnvironmentChild=()=>{};
  const cleanupPrivacy = () => { browserBroker?.close();releaseEnvironmentChild();releaseChild();releaseRegion();handoff.cleanup(env); if (c.privacy?.mode === 'verified') require('./privacy.cjs').cleanup(env); };
  const signal = s => { try { if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, s); else child.kill(s); } catch {} };
  const handlers = Object.fromEntries(['SIGINT', 'SIGTERM', 'SIGHUP'].map(s => [s, () => signal(s)]));
  for (const [s, handler] of Object.entries(handlers)) process.on(s, handler);
  return new Promise((resolve, reject) => {
    child.once('spawn',()=>{try{releaseEnvironmentChild=require('./environment-sessions.cjs').acquire(c,{role:'cli-child',pid:child.pid});}catch(e){try{process.kill(child.pid,0);registrationError=e;signal('SIGTERM');}catch(dead){if(dead.code!=='ESRCH'){registrationError=e;signal('SIGTERM');}}return;}if(!regionRecord)return;try{releaseChild=region.acquire(c,regionRecord,{pid:child.pid,role:'claude-child'});releaseRegion();}catch(e){try{process.kill(child.pid,0);registrationError=e;signal('SIGTERM');}catch(dead){if(dead.code!=='ESRCH'){registrationError=e;signal('SIGTERM');}}}});
    child.on('error', e => { cleanupPrivacy(); for (const [s, handler] of Object.entries(handlers)) process.off(s, handler); reject(e); });
    child.on('exit', (code, sig) => { cleanupPrivacy(); for (const [s, handler] of Object.entries(handlers)) process.off(s, handler); if(registrationError)reject(registrationError);else resolve(code ?? (sig === 'SIGINT' ? 130 : 143)); });
  });
}
async function run(c,args,vscode=false,{requireContainer=false,hostBridge,signal}={}) {
  const release=require('./data-access.cjs').acquire(c,{shared:true});
  let releaseEnvironment,releaseKeepawake=()=>{};try {releaseEnvironment=require('./environment-sessions.cjs').acquire(c,{role:'cli'});
    // Container backend: every entry (terminal, local hosts such as Cindy, the
    // dedicated VSCode panel) runs the Linux Claude in this environment's
    // isolated container; the macOS binary is never started.
    const strict=require('./strict-container.cjs');
    const backend=strict.backend(c.name);
    if(requireContainer&&(backend!=='container'||c.mode!=='guarded'))throw Error('此启动入口只能启动有 Guard 保护的隔离容器环境');
    try{releaseKeepawake=require('./keepawake.cjs').acquireForTask();}catch{}
    if(backend==='container'){require('./connection-safety.cjs').managedEntry(c,{container:true});return await strict.exec(c,process.cwd(),args,{vscode,environmentHeld:true,hostBridge,signal});}
    return await runUnderLease(c,args,vscode);}finally{try{releaseKeepawake();}catch{}releaseEnvironment?.();release();}
}
module.exports = { environment, binary, run };
