'use strict';
// Per-environment dedicated Firefox fingerprint strategy, independent of
// managed.json (account/identity/node stay untouched; applies on next browser launch).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const cfg = require('./config.cjs');
const io = require('./local-data-fs.cjs');

const MODES = ['strict', 'natural'];
const file = c => path.join(cfg.envDir(c.name), 'login-browser', 'fingerprint.json');

// Only new environments get a saved choice. Absence remains the legacy
// enhanced policy, even when an old profile has never launched Firefox.
function initialPolicy(environment) {
  return {schema: 1, environment, mode: 'natural'};
}

function mode(value) {
  if (!MODES.includes(value)) throw Error('请选择增强隐私或标准隐私模式');
  return value;
}

function readFile(target) {
  io.safe(target);
  if (!fs.existsSync(target)) return null;
  const s = fs.lstatSync(target);
  if (!s.isFile() || (require('./platform/posix.cjs').mode(s) & 0o077) || s.size > 8192) throw Error('浏览器指纹策略文件无法安全读取');
  return JSON.parse(fs.readFileSync(target, 'utf8'));
}

function read(c) {
  const r = readFile(file(c));
  if (r && (r.schema !== 1 || r.environment !== c.name || Object.keys(r).some(k => !['schema', 'environment', 'mode'].includes(k)))) {
    throw Error('浏览器指纹策略与环境不一致');
  }
  const value = r ? mode(r.mode) : 'strict';
  return {
    mode: value,
    source: r ? 'saved' : 'default',
    naturalRendering: value === 'natural',
    letterboxing: value === 'strict',
    canvasRandomization: value === 'strict'
  };
}

function digest(c) {
  return fs.existsSync(file(c)) ? io.hashFile(file(c)) : null;
}

function plan(c, value) {
  mode(value);
  require('./environments.cjs').assertUsable(c.name);
  require('./browser.cjs').validate(c.browser);
  const current = read(c);
  const id = Date.now() + '-' + crypto.randomBytes(4).toString('hex');
  const r = { schema: 1, id, environment: c.name, profileHash: cfg.fingerprint(c), beforeHash: digest(c), from: current.mode, to: value, createdAt: Date.now() };
  io.write(path.join(cfg.envDir(c.name), 'browser-fingerprint-plans', id + '.json'), r);
  return {
    id,
    from: r.from,
    to: r.to,
    requiresBrowserExit: true,
    requiresGuardStop: false,
    requiresVSCodeExit: false,
    nextBrowserLaunchApplies: true,
    accountDataChanged: false,
    nodeChanged: false
  };
}

function apply(c, id) {
  if (!/^\d+-[a-f0-9]{8}$/.test(id || '')) throw Error('请先预览浏览器指纹模式');
  const release = require('./data-access.cjs').acquire(c, { shared: true });
  try {
    return require('./environment-sessions.cjs').withLock(() => {
      require('./environments.cjs').assertUsable(c.name);
      const r = readFile(path.join(cfg.envDir(c.name), 'browser-fingerprint-plans', id + '.json'));
      if (!r || r.schema !== 1 || !Number.isFinite(r.createdAt) || Object.keys(r).some(k => !['schema', 'id', 'environment', 'profileHash', 'beforeHash', 'from', 'to', 'createdAt'].includes(k)) || r.id !== id || r.environment !== c.name || r.profileHash !== cfg.fingerprint(c) || cfg.fingerprint(cfg.load(c.name)) !== r.profileHash || Date.now() < r.createdAt || Date.now() - r.createdAt > 1800000 || digest(c) !== r.beforeHash || read(c).mode !== r.from) {
        throw Error('浏览器指纹预览已过期或设置已改变，请重新预览');
      }
      mode(r.to);
      const launchLock = path.join(cfg.envDir(c.name), 'login-browser', 'launch.lock');
      io.safe(launchLock);
      if (fs.existsSync(launchLock)) throw Error('专用浏览器正在打开，请稍后再切换指纹模式');
      require('./browser.cjs').ensureStopped(c);
      io.write(file(c), { schema: 1, environment: c.name, mode: r.to });
      return { ...read(c), applied: true, nextBrowserLaunchApplies: true, requiresGuardStop: false, accountDataChanged: false, nodeChanged: false };
    });
  } finally {
    release();
  }
}

module.exports = { MODES, initialPolicy, mode, read, plan, apply, file };
