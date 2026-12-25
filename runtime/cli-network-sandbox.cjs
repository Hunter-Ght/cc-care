'use strict';
// Per-environment CLI kernel network sandbox mode (macOS Seatbelt).
// Independent of managed.json so toggling takes effect on the next CLI launch
// without invalidating VSCode hardening or restarting Guard.
const fs = require('node:fs');
const path = require('node:path');
const cfg = require('./config.cjs');
const io = require('./local-data-fs.cjs');

const MODES = ['standard', 'strict'];
const file = name => path.join(cfg.envDir(cfg.name(name)), 'cli-network-sandbox.json');

function validateMode(value) {
  if (!MODES.includes(value)) throw Error('请选择标准沙箱或严控防旁路网络沙箱');
  return value;
}

function readFile(target) {
  io.safe(target);
  if (!fs.existsSync(target)) return null;
  const st = fs.lstatSync(target);
  if (!st.isFile() || (require('./platform/posix.cjs').mode(st) & 0o077) || st.size > 4096) throw Error('CLI 网络沙箱设置权限或格式异常');
  return JSON.parse(fs.readFileSync(target, 'utf8'));
}

function read(nameOrProfile) {
  const envName = typeof nameOrProfile === 'string' ? nameOrProfile : nameOrProfile?.name;
  if (!envName) return { mode: 'standard', source: 'default', kernelEgressDenied: false };
  const target = file(envName);
  const raw = readFile(target);
  if (!raw) return { mode: 'standard', source: 'default', kernelEgressDenied: false };
  if (raw.schema !== 1 || raw.environment !== envName || Object.keys(raw).some(k => !['schema', 'environment', 'mode', 'updatedAt'].includes(k))) {
    throw Error('CLI 网络沙箱设置与当前环境不一致');
  }
  const mode = validateMode(raw.mode);
  return {
    mode,
    source: 'saved',
    kernelEgressDenied: mode === 'strict',
    ...(typeof raw.updatedAt === 'string' ? { updatedAt: raw.updatedAt } : {})
  };
}

function set(input) {
  if (!input || typeof input !== 'object' || Object.keys(input).some(k => !['env', 'mode'].includes(k))) {
    throw Error('CLI 网络沙箱输入无效');
  }
  const envName = cfg.name(input.env);
  const mode = validateMode(input.mode);
  const c = cfg.load(envName);
  if (c.mode !== 'guarded') throw Error('内核防旁路网络沙箱仅支持受保护环境');
  require('./environments.cjs').assertUsable(envName);
  const record = { schema: 1, environment: envName, mode, updatedAt: new Date().toISOString() };
  io.write(file(envName), record);
  return { environment: envName, ...read(envName), applied: true, nextLaunchApplies: true };
}

module.exports = { MODES, file, validateMode, read, set };
