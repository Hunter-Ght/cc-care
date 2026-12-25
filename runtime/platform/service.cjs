'use strict';
// Cross-platform Guard background service lifecycle & login autostart.
// - macOS: delegates to existing launchd/plist implementation in deploy.cjs.
// - Windows: runs Guard detached inside cccare-win-helper.exe job-run (Kill-On-Close Job Object)
//   and tracks PID + FILETIME birth identity in <envDir>/guard-service.json (owner-only NTFS ACL).
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const cfg = require('../config.cjs');
const { helperBinary, protectPrivatePath } = require('./fs-acl.cjs');
const { processBirth, isPidAlive, terminatePid } = require('./process.cjs');

const stateFile = envName => path.join(cfg.envDir(cfg.name(envName)), 'guard-service.json');

function readWinServiceState(envName, deps = {}) {
  const file = stateFile(envName);
  if (!fs.existsSync(file)) return { loaded: false, running: false, pid: null, birth: null, runtimeEntry: null };
  try {
    const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!rec || rec.schema !== 1 || rec.environment !== envName || !Number.isSafeInteger(rec.pid) || rec.pid <= 0) {
      return { loaded: false, running: false, pid: null, birth: null, runtimeEntry: null };
    }
    const alive = (deps.isPidAlive || isPidAlive)(rec.pid);
    if (!alive) return { loaded: false, running: false, pid: null, birth: null, runtimeEntry: rec.runtimeEntry || null };
    const actualBirth = (deps.processBirth || processBirth)(rec.pid, deps);
    // Unreadable identity while the PID is alive: report it loaded so callers
    // stop and refuse rather than assume it is gone.
    if (!actualBirth || !rec.birth) return { loaded: true, running: false, unknown: true, pid: rec.pid, birth: null, runtimeEntry: rec.runtimeEntry || null };
    if (rec.birth !== actualBirth) {
      // PID was reused by an unrelated process.
      return { loaded: false, running: false, pid: null, birth: null, runtimeEntry: rec.runtimeEntry || null };
    }
    return {
      loaded: true,
      running: true,
      pid: rec.pid,
      birth: actualBirth || rec.birth || null,
      runtimeEntry: rec.runtimeEntry || null,
      startedAt: rec.startedAt || null
    };
  } catch {
    return { loaded: false, running: false, pid: null, birth: null, runtimeEntry: null };
  }
}

function startWinGuardService(envName, { nodeBinary = process.execPath, runtimeEntry } = {}, deps = {}) {
  const existing = readWinServiceState(envName, deps);
  if (existing.running) return existing;

  const entry = runtimeEntry || require('../release.cjs').runtimeEntry();
  const helper = deps.helper ?? helperBinary('win32');
  const logFile = path.join(cfg.envDir(envName), 'guard.log');
  fs.mkdirSync(cfg.envDir(envName), { recursive: true });
  const outFd = fs.openSync(logFile, 'a');

  // The job helper keeps Guard and its engine in one kill-on-close job; without
  // it a forced stop could leave the engine running, so refuse.
  if (!helper) throw Error('缺少 Windows 后台组件 cccare-win-helper.exe，无法启动后台保护；请重新安装 CC Care');
  const spawn = deps.spawn || cp.spawn;
  const cmd = helper;
  const args = helper
    ? ['job-run', nodeBinary, entry, 'guard', 'serve', '--env', envName]
    : [entry, 'guard', 'serve', '--env', envName];

  let child;
  try {
    child = spawn(cmd, args, {
      detached: true,
      windowsHide: true,
      stdio: ['ignore', outFd, outFd],
      // Only what Guard needs: no inherited proxy, Node or Claude variables.
      env: {
        SystemRoot: process.env.SystemRoot || 'C:\\Windows',
        PATH: (process.env.SystemRoot || 'C:\\Windows') + '\\System32',
        USERPROFILE: process.env.USERPROFILE,
        LOCALAPPDATA: process.env.LOCALAPPDATA,
        APPDATA: process.env.APPDATA,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        CAC_HOME: cfg.home()
      }
    });
    child.unref();
  } finally {
    fs.closeSync(outFd);
  }

  const birth = (deps.processBirth || processBirth)(child.pid, deps);
  // Without the start instant a later stop could not tell this process from a
  // reused PID; do not leave an unverifiable service behind.
  if (!birth) { try { (deps.terminatePid || terminatePid)(child.pid, 'win32'); } catch {} throw Error('无法核验后台保护进程的启动身份，已停止'); }
  const record = {
    schema: 1,
    environment: envName,
    pid: child.pid,
    birth,
    nodeBinary,
    runtimeEntry: entry,
    viaJobHelper: Boolean(helper),
    startedAt: new Date().toISOString()
  };
  cfg.writeJSON(stateFile(envName), record);
  try { protectPrivatePath(stateFile(envName), deps); } catch {}
  return { loaded: true, running: true, pid: child.pid, birth, runtimeEntry: entry };
}

// Asks Guard to close itself (engine, leases, active-environment record), then
// waits for the job helper to exit; only a Guard that does not answer is
// terminated, which ends its whole job including the engine.
async function stopWinGuardService(envName, deps = {}) {
  const state = readWinServiceState(envName, deps);
  if (state.running && state.pid) {
    const alive = deps.isPidAlive || isPidAlive;
    let asked = false;
    try { await (deps.requestStop || (n => require('../guard.cjs').requestStop(cfg.load(n))))(envName); asked = true; } catch {}
    const wait = deps.waitMs ?? 8000;
    for (let t = 0; asked && t < wait && alive(state.pid); t += 100) await new Promise(r => setTimeout(r, deps.pollMs ?? 100));
    if (alive(state.pid)) (deps.terminatePid || terminatePid)(state.pid, 'win32');
    for (let t = 0; t < 3000 && alive(state.pid); t += 100) await new Promise(r => setTimeout(r, deps.pollMs ?? 100));
    if (alive(state.pid)) throw Error('后台保护进程没有退出，请稍后再试');
  }
  try { fs.rmSync(stateFile(envName), { force: true }); } catch {}
  return { stopped: true, previousPid: state.pid };
}

function setWinLoginAutoStart(enabled, appExePath, deps = {}) {
  const run = deps.execFileSync || cp.execFileSync;
  const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
  const valueName = 'CCCare';
  if (enabled) {
    if (!appExePath || !path.isAbsolute(appExePath)) throw Error('开机自启需要绝对路径');
    run('reg.exe', ['add', key, '/v', valueName, '/t', 'REG_SZ', '/d', `"${appExePath}"`, '/f'], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    return { enabled: true, executable: appExePath };
  }
  try {
    run('reg.exe', ['delete', key, '/v', valueName, '/f'], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
  } catch {}
  return { enabled: false };
}

module.exports = {
  stateFile,
  readWinServiceState,
  startWinGuardService,
  stopWinGuardService,
  setWinLoginAutoStart
};
