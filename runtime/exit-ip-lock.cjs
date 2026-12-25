'use strict';
// Per-node optional static exit IP lock (P1-6, default OFF).
//
// Each final exit node (keyed by HMAC(key, 'node:' + expectedNode)) remembers its own
// static-IP lock setting and verified baseline IP HMAC tag (reusing exit-history/history.key).
// Full IPs are NEVER written to disk or returned to callers/UI; only masked IPs (a.b.*.*)
// are surfaced for display. When enabled, any verified exit IP that differs from the node's
// baseline triggers a fail-closed Guard block until the user explicitly confirms the new IP.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const cfg = require('./config.cjs');
const io = require('./local-data-fs.cjs');

const LIMIT_NODES = 128;
const baseDir = c => path.join(cfg.envDir(c.name), 'exit-history');
const keyFile = c => path.join(baseDir(c), 'history.key');
const lockFile = c => path.join(baseDir(c), 'ip-lock.json');
const eventsFile = c => path.join(baseDir(c), 'events.json');
const HEX64 = /^[a-f0-9]{64}$/;
const MASKED_IPV4 = /^\d+\.\d+\.\*\.\*$/;
const COUNTRY = /^[A-Z]{2}$/;

function maskIPv4(ip) {
  if (net.isIP(ip) !== 4) throw Error('静态 IP 锁仅支持 IPv4 出口地址');
  return ip.split('.').slice(0, 2).join('.') + '.*.*';
}

function readPrivate(file) {
  io.safe(file);
  const s = fs.lstatSync(file);
  if (!s.isFile() || s.nlink !== 1 || (require('./platform/posix.cjs').mode(s) & 0o077) || s.size > 65536) {
    throw Error('静态 IP 锁记录权限或格式异常');
  }
  return fs.readFileSync(file);
}

function readKey(c, { create = false } = {}) {
  const dir = baseDir(c);
  io.safe(dir);
  const f = keyFile(c);
  try {
    const key = readPrivate(f);
    if (key.length !== 32) throw Error('出口记录密钥无效');
    return key;
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    if (!create) return null;
    if (fs.existsSync(lockFile(c)) || fs.existsSync(eventsFile(c))) {
      throw Error('出口记录密钥缺失，未替换');
    }
    io.mkdir(dir);
    const key = crypto.randomBytes(32);
    fs.writeFileSync(f, key, { flag: 'wx', mode: 0o600 });
    return key;
  }
}

function hmacTag(key, value) {
  return crypto.createHmac('sha256', key).update(value).digest('hex');
}

function safeEqualHex(a, b) {
  if (!HEX64.test(a || '') || !HEX64.test(b || '')) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

function validatePoint(p, timeField) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw Error('静态 IP 锁记录无效');
  const allowed = ['ipTag', 'maskedIP', 'country', timeField];
  if (Object.keys(p).some(k => !allowed.includes(k))) throw Error('静态 IP 锁记录字段无效');
  if (!HEX64.test(p.ipTag || '') || !MASKED_IPV4.test(p.maskedIP || '') || !COUNTRY.test(p.country || '') || !Number.isSafeInteger(p[timeField])) {
    throw Error('静态 IP 锁记录内容无效');
  }
  return p;
}

function loadStore(c) {
  const f = lockFile(c);
  let raw;
  try {
    raw = readPrivate(f);
  } catch (e) {
    if (e.code === 'ENOENT') return { schema: 1, environment: c.name, nodes: {}, exists: false };
    throw Error('静态 IP 锁记录无法安全读取，已拒绝覆盖');
  }
  let v;
  try { v = JSON.parse(raw.toString('utf8')); } catch { throw Error('静态 IP 锁记录已损坏，未覆盖'); }
  if (!v || typeof v !== 'object' || Array.isArray(v) || v.schema !== 1 || v.environment !== c.name || !v.nodes || typeof v.nodes !== 'object' || Array.isArray(v.nodes)) {
    throw Error('静态 IP 锁记录格式异常');
  }
  const entries = Object.entries(v.nodes);
  if (entries.length > LIMIT_NODES) throw Error('静态 IP 锁节点记录过多');
  for (const [k, row] of entries) {
    if (!HEX64.test(k) || !row || typeof row !== 'object' || Array.isArray(row)) throw Error('静态 IP 锁节点项无效');
    if (Object.keys(row).some(fKey => !['enabled', 'baseline', 'pending', 'updatedAt'].includes(fKey))) throw Error('静态 IP 锁节点项字段无效');
    if (typeof row.enabled !== 'boolean' || !Number.isSafeInteger(row.updatedAt)) throw Error('静态 IP 锁节点项无效');
    if (row.baseline !== null && row.baseline !== undefined) validatePoint(row.baseline, 'lockedAt');
    if (row.pending !== null && row.pending !== undefined) validatePoint(row.pending, 'observedAt');
  }
  return { schema: 1, environment: c.name, nodes: v.nodes, exists: true };
}

function saveStore(c, store) {
  const dir = baseDir(c);
  io.mkdir(dir);
  const entries = Object.entries(store.nodes);
  let nodes = store.nodes;
  if (entries.length > LIMIT_NODES) {
    entries.sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
    nodes = Object.fromEntries(entries.slice(0, LIMIT_NODES));
  }
  io.write(lockFile(c), { schema: 1, environment: c.name, nodes });
}

function currentNodeTag(c, key) {
  if (!c?.expectedNode || typeof c.expectedNode !== 'string') throw Error('当前环境尚未选定最终出口节点');
  return hmacTag(key, 'node:' + c.expectedNode);
}

function formatStatus(c, row, extra = {}) {
  const enabled = Boolean(row?.enabled);
  const baseline = row?.baseline || null;
  const pending = row?.pending || null;
  return {
    schema: 1,
    environment: c.name,
    node: c.expectedNode || '',
    defaultOff: true,
    state: extra.state || 'ok',
    enabled,
    hasBaseline: Boolean(baseline),
    baselineMaskedIP: baseline?.maskedIP || null,
    baselineCountry: baseline?.country || null,
    lockedAt: baseline?.lockedAt || null,
    drift: pending ? {
      detected: true,
      maskedIP: pending.maskedIP,
      country: pending.country,
      observedAt: pending.observedAt
    } : { detected: false, maskedIP: null, country: null, observedAt: null },
    ...(extra.reason ? { reason: extra.reason } : {})
  };
}

function status(c) {
  try {
    const store = loadStore(c);
    if (!store.exists || !c?.expectedNode) return formatStatus(c, null);
    const key = readKey(c, { create: false });
    if (!key) return formatStatus(c, null, { state: 'unavailable', reason: '出口记录密钥缺失，无法读取静态 IP 锁规则。' });
    const nTag = currentNodeTag(c, key);
    return formatStatus(c, store.nodes[nTag] || null);
  } catch (e) {
    return formatStatus(c, null, { state: 'unavailable', reason: e.message || '无法安全读取静态 IP 锁记录。' });
  }
}

function setEnabled(c, enabled, { now = Date.now() } = {}) {
  if (typeof enabled !== 'boolean') throw Error('静态 IP 锁开关必须为布尔值');
  if (!c?.expectedNode) throw Error('请先选择最终出口节点，再设置静态 IP 锁');
  if (!Number.isSafeInteger(now)) throw Error('时间戳无效');
  const store = loadStore(c);
  const key = readKey(c, { create: true });
  const nTag = currentNodeTag(c, key);
  const prev = store.nodes[nTag] || { enabled: false, baseline: null, pending: null, updatedAt: now };
  store.nodes[nTag] = {
    enabled,
    baseline: prev.baseline || null,
    pending: null,
    updatedAt: now
  };
  saveStore(c, store);
  return formatStatus(c, store.nodes[nTag]);
}

function resetBaseline(c, { now = Date.now() } = {}) {
  if (!c?.expectedNode) throw Error('当前环境尚未选定最终出口节点');
  const store = loadStore(c);
  if (!store.exists) return formatStatus(c, null);
  const key = readKey(c, { create: false });
  if (!key) throw Error('出口记录密钥缺失，未重置基准');
  const nTag = currentNodeTag(c, key);
  const prev = store.nodes[nTag];
  if (!prev) return formatStatus(c, null);
  store.nodes[nTag] = { enabled: prev.enabled, baseline: null, pending: null, updatedAt: now };
  saveStore(c, store);
  return formatStatus(c, store.nodes[nTag]);
}

function confirmDrift(c, { now = Date.now() } = {}) {
  if (!c?.expectedNode) throw Error('当前环境尚未选定最终出口节点');
  if (!Number.isSafeInteger(now)) throw Error('时间戳无效');
  const store = loadStore(c);
  if (!store.exists) throw Error('当前节点未启用静态 IP 锁');
  const key = readKey(c, { create: false });
  if (!key) throw Error('出口记录密钥缺失，无法确认新基准 IP');
  const nTag = currentNodeTag(c, key);
  const row = store.nodes[nTag];
  if (!row || !row.enabled) throw Error('当前节点未启用静态 IP 锁');
  if (!row.pending) throw Error('当前节点没有待确认的出口 IP 变化');
  store.nodes[nTag] = {
    enabled: true,
    baseline: {
      ipTag: row.pending.ipTag,
      maskedIP: row.pending.maskedIP,
      country: row.pending.country,
      lockedAt: now
    },
    pending: null,
    updatedAt: now
  };
  saveStore(c, store);
  return formatStatus(c, store.nodes[nTag]);
}

// Guard hot-path check: runs after expected-country and mainland-CIDR checks pass.
// Default OFF: if ip-lock.json is absent or disabled for this node, does zero disk writes.
function evaluate(c, exit, { now = Date.now() } = {}) {
  if (!c?.expectedNode || !exit?.ip) return { enforced: false, allowed: true };
  if (net.isIP(exit.ip) !== 4 || !COUNTRY.test(exit.country || '') || !Number.isSafeInteger(now)) {
    throw Object.assign(Error('静态 IP 锁收到无效的出口观测值'), { code: 'CC_EXIT_IP_LOCK_ERROR' });
  }
  let store;
  try {
    store = loadStore(c);
  } catch (e) {
    throw Object.assign(Error('Exit IP lock record is unreadable or damaged; refusing connection'), { code: 'CC_EXIT_IP_LOCK_ERROR', cause: e });
  }
  if (!store.exists) return { enforced: false, allowed: true };
  let key;
  try {
    key = readKey(c, { create: false });
  } catch (e) {
    throw Object.assign(Error('Exit IP lock key is unreadable or damaged; refusing connection'), { code: 'CC_EXIT_IP_LOCK_ERROR', cause: e });
  }
  if (!key) throw Object.assign(Error('Exit IP lock key is missing; refusing connection'), { code: 'CC_EXIT_IP_LOCK_ERROR' });

  const nTag = currentNodeTag(c, key);
  const row = store.nodes[nTag];
  if (!row || !row.enabled) return { enforced: false, allowed: true };

  const ipTag = hmacTag(key, 'ip:' + exit.ip);
  const maskedIP = maskIPv4(exit.ip);

  // First verified exit for this node establishes the baseline automatically.
  if (!row.baseline) {
    store.nodes[nTag] = {
      enabled: true,
      baseline: { ipTag, maskedIP, country: exit.country, lockedAt: now },
      pending: null,
      updatedAt: now
    };
    saveStore(c, store);
    return { enforced: true, allowed: true, baselineCreated: true, status: formatStatus(c, store.nodes[nTag]) };
  }

  if (safeEqualHex(row.baseline.ipTag, ipTag)) {
    if (row.pending) {
      store.nodes[nTag] = { ...row, pending: null, updatedAt: now };
      saveStore(c, store);
    }
    return { enforced: true, allowed: true, baselineCreated: false, status: formatStatus(c, store.nodes[nTag]) };
  }

  // Exit IP drifted from this node's locked baseline -> record masked pending drift and hard-block!
  store.nodes[nTag] = {
    ...row,
    pending: { ipTag, maskedIP, country: exit.country, observedAt: now },
    updatedAt: now
  };
  saveStore(c, store);
  const err = Error(`Exit IP changed (${row.baseline.maskedIP} -> ${maskedIP}) while static IP lock is enabled; confirm the new exit IP before resuming`);
  err.code = 'CC_EXIT_IP_DRIFT';
  err.exitIpLock = formatStatus(c, store.nodes[nTag]);
  throw err;
}

module.exports = {
  LIMIT_NODES,
  maskIPv4,
  status,
  setEnabled,
  resetBaseline,
  confirmDrift,
  evaluate
};
