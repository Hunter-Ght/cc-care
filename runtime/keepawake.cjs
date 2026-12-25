'use strict';
// Optional macOS keepawake (caffeinate -i -w <pid>) during active tasks.
//
// Default OFF. Opt-in via global keepawake.json. Automatically pauses on battery
// below 20% (checked via /usr/bin/pmset -g batt). Unsupported on Windows.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const cfg = require('./config.cjs');
const io = require('./local-data-fs.cjs');

const LOW_BATTERY_THRESHOLD = 20;
const policyFile = () => path.join(cfg.home(), 'keepawake.json');

function readPolicy() {
  const file = policyFile();
  if (!fs.existsSync(file)) return { schema: 1, enabled: false };
  try {
    io.safe(file);
    const st = fs.lstatSync(file);
    if (!st.isFile() || (require('./platform/posix.cjs').mode(st) & 0o077) || st.size > 4096) {
      return { schema: 1, enabled: false };
    }
    const r = cfg.readJSON(file);
    return { schema: 1, enabled: r?.schema === 1 && r.enabled === true };
  } catch {
    return { schema: 1, enabled: false };
  }
}

function setPolicy(enabled) {
  if (typeof enabled !== 'boolean') throw Error('防休眠开关必须为布尔值');
  const next = { schema: 1, enabled, updatedAt: new Date().toISOString() };
  io.mkdir(path.dirname(policyFile()));
  io.write(policyFile(), next);
  return { ...next, supported: process.platform === 'darwin' };
}

function parseBattery(output) {
  const text = String(output || '');
  const onBattery = /'Battery Power'/i.test(text);
  const onAC = /'AC Power'/i.test(text);
  const m = /(\d{1,3})%/.exec(text);
  const percent = m ? Math.min(100, Math.max(0, Number(m[1]))) : null;
  const lowBattery = onBattery && percent !== null && percent < LOW_BATTERY_THRESHOLD;
  return { onBattery, onAC, percent, lowBattery, threshold: LOW_BATTERY_THRESHOLD };
}

function batteryStatus(deps = {}) {
  const platform = deps.platform || process.platform;
  if (platform !== 'darwin') {
    return { onBattery: false, onAC: true, percent: null, lowBattery: false, threshold: LOW_BATTERY_THRESHOLD };
  }
  try {
    const out = (deps.execFileSync || cp.execFileSync)('/usr/bin/pmset', ['-g', 'batt'], {
      encoding: 'utf8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    return parseBattery(out);
  } catch {
    // Unknown battery (e.g. desktop Mac without battery or restricted sandbox): treat as not low-battery.
    return { onBattery: false, onAC: true, percent: null, lowBattery: false, threshold: LOW_BATTERY_THRESHOLD };
  }
}

function status(deps = {}) {
  const platform = deps.platform || process.platform;
  const policy = readPolicy();
  return {
    schema: 1,
    enabled: policy.enabled,
    defaultOff: true,
    supported: platform === 'darwin',
    battery: batteryStatus(deps)
  };
}

function createController(deps = {}) {
  const platform = deps.platform || process.platform;
  const spawn = deps.spawn || cp.spawn;
  const watchPid = deps.pid || process.pid;
  const pollMs = deps.pollMs === undefined ? 60_000 : deps.pollMs;
  let activeCount = 0;
  let child = null;
  let timer = null;
  let closed = false;

  function stopChild() {
    if (!child) return;
    const proc = child;
    child = null;
    try { proc.kill('SIGTERM'); } catch {}
  }

  function stopTimer() {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
  }

  function ensureTimer() {
    if (timer || !(pollMs > 0) || closed) return;
    timer = setInterval(() => { try { sync(); } catch {} }, pollMs);
    timer.unref?.();
  }

  function sync() {
    if (closed || platform !== 'darwin') {
      stopTimer();
      stopChild();
      return { holding: false, reason: closed ? 'closed' : 'unsupported-platform' };
    }
    const policy = deps.readPolicy ? deps.readPolicy() : readPolicy();
    if (!policy.enabled) {
      stopTimer();
      stopChild();
      return { holding: false, reason: 'disabled' };
    }
    if (activeCount <= 0) {
      stopTimer();
      stopChild();
      return { holding: false, reason: 'idle' };
    }
    ensureTimer();
    const batt = deps.batteryStatus ? deps.batteryStatus() : batteryStatus(deps);
    if (batt.lowBattery) {
      stopChild();
      return { holding: false, reason: 'low-battery' };
    }
    if (!child) {
      try {
        const proc = spawn('/usr/bin/caffeinate', ['-i', '-w', String(watchPid)], {
          stdio: 'ignore',
          windowsHide: true
        });
        proc.on?.('error', () => { if (child === proc) child = null; });
        proc.on?.('exit', () => { if (child === proc) child = null; });
        child = proc;
      } catch {
        child = null;
        return { holding: false, reason: 'spawn-failed' };
      }
    }
    return { holding: Boolean(child), reason: child ? 'active' : 'spawn-failed' };
  }

  function acquire() {
    if (closed) return () => {};
    activeCount++;
    sync();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      activeCount = Math.max(0, activeCount - 1);
      sync();
    };
  }

  function close() {
    closed = true;
    activeCount = 0;
    stopTimer();
    stopChild();
  }

  return {
    acquire,
    sync,
    close,
    activeCount: () => activeCount,
    holding: () => Boolean(child)
  };
}

function acquireForTask(deps = {}) {
  const platform = deps.platform || process.platform;
  if (platform !== 'darwin') return () => {};
  const policy = deps.readPolicy ? deps.readPolicy() : readPolicy();
  if (!policy.enabled) return () => {};
  const ctrl = createController(deps);
  const release = ctrl.acquire();
  let done = false;
  return () => {
    if (done) return;
    done = true;
    try { release(); } finally { ctrl.close(); }
  };
}

module.exports = {
  LOW_BATTERY_THRESHOLD,
  readPolicy,
  setPolicy,
  parseBattery,
  batteryStatus,
  status,
  createController,
  acquireForTask
};
