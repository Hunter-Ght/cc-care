'use strict';
// Cross-platform process identity (anti-PID-reuse birth time) and command-line inspection.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const { helperBinary } = require('./fs-acl.cjs');

function macIdentityHelper() {
  const p = path.join(__dirname, '..', 'native', 'process-identity');
  return fs.existsSync(p) ? p : null;
}

function processBirth(pid, deps = {}) {
  const platform = deps.platform || process.platform;
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  if (platform === 'win32') {
    const bin = deps.helper ?? helperBinary('win32');
    if (!bin) return null;
    try {
      const out = (deps.execFileSync || cp.execFileSync)(bin, ['process-identity', String(pid)], {
        encoding: 'utf8',
        timeout: 2000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      }).trim();
      return /^proc-start:[1-9][0-9]*:(?:0|[1-9][0-9]{0,5})$/.test(out) ? out : null;
    } catch {
      return null;
    }
  }
  const helper = deps.helper ?? macIdentityHelper();
  if (!helper) return null;
  try {
    const out = (deps.execFileSync || cp.execFileSync)(helper, [String(pid)], {
      encoding: 'utf8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim();
    return out || null;
  } catch {
    return null;
  }
}

// Splits a Windows command line the way CommandLineToArgvW / the MSVC runtime
// do, so a quoted path compares equal to the argument list it was started with.
function splitWindowsCommandLine(line) {
  const args = [];
  let i = 0;
  const n = line.length;
  while (i < n) {
    while (i < n && (line[i] === ' ' || line[i] === '\t')) i++;
    if (i >= n) break;
    let arg = '', quoted = false;
    while (i < n && (quoted || (line[i] !== ' ' && line[i] !== '\t'))) {
      if (line[i] === '\\') {
        let slashes = 0;
        while (i < n && line[i] === '\\') { slashes++; i++; }
        if (line[i] === '"') { arg += '\\'.repeat(slashes >> 1); if (slashes % 2) { arg += '"'; i++; } }
        else arg += '\\'.repeat(slashes);
      } else if (line[i] === '"') {
        if (quoted && line[i + 1] === '"') { arg += '"'; i += 2; } else { quoted = !quoted; i++; }
      } else { arg += line[i]; i++; }
    }
    args.push(arg);
  }
  return args;
}

function processCommand(pid, deps = {}) {
  const platform = deps.platform || process.platform;
  if (platform === 'win32') {
    const bin = deps.helper ?? helperBinary('win32');
    if (!bin) throw Error('缺少 Windows 进程核验组件 cccare-win-helper.exe');
    const raw = (deps.execFileSync || cp.execFileSync)(bin, ['process-cmdline', String(pid)], {
      encoding: 'utf8',
      timeout: 2000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim();
    return splitWindowsCommandLine(raw).join(' ');
  }
  return (deps.execFileSync || cp.execFileSync)('/bin/ps', ['-p', String(pid), '-o', 'command='], {
    encoding: 'utf8',
    timeout: 2000
  }).trim();
}

function processCommandAsync(pid, deps = {}) {
  const platform = deps.platform || process.platform;
  if (platform === 'win32') {
    const bin = deps.helper ?? helperBinary('win32');
    if (!bin) return Promise.reject(Error('缺少 Windows 进程核验组件 cccare-win-helper.exe'));
    return new Promise((resolve, reject) => {
      cp.execFile(bin, ['process-cmdline', String(pid)], {
        encoding: 'utf8',
        timeout: 2000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      }, (err, stdout) => err ? reject(err) : resolve(splitWindowsCommandLine(stdout.trim()).join(' ')));
    });
  }
  return new Promise((resolve, reject) => {
    cp.execFile('/bin/ps', ['-p', String(pid), '-o', 'command='], {
      encoding: 'utf8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'pipe']
    }, (err, stdout) => err ? reject(err) : resolve(stdout.trim()));
  });
}

function isPidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === 'EPERM';
  }
}

function terminatePid(pid, platform = process.platform) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return;
  try {
    if (platform === 'win32') {
      process.kill(pid);
    } else {
      process.kill(pid, 'SIGTERM');
    }
  } catch {}
}

module.exports = {
  splitWindowsCommandLine,
  processBirth,
  processCommand,
  processCommandAsync,
  isPidAlive,
  terminatePid
};
