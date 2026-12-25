'use strict';
// The managed profile and its fixed exit remain the authority for launchers,
// privacy seals and the Guard port. A pool revision can only replace the first hop.
const fs = require('node:fs');
const { timingSafeEqual } = require('node:crypto');
const path = require('node:path');
const cfg = require('./config.cjs');
const io = require('./local-data-fs.cjs');
const pins = new WeakMap();

const file = c => path.join(cfg.envDir(c.name), 'private-engine', 'transit-active.json');
const route = () => require('./private-route.cjs');
const engine = () => require('./private-engine.cjs');
const properties = ['group', 'selection', 'strategy', 'interval', 'tolerance', 'verifyTLS'];

function validate(c, snapshot) {
  const { record, nodes } = snapshot;
  const original = c.engine.transit;
  const members = original.members;
  const approved = original.selection === 'subscription' ? null : new Map(members.map(m => [m.name, m]));
  if (!route().isPool(record) || properties.some(k => record[k] !== original[k]) ||
      (!approved && (record.source !== original.source || record.client !== original.client)) ||
      record.members.some(m => approved ? (!approved.has(m.name) || ['source','client','verifyTLS','mlkem'].some(k => approved.get(m.name)[k] !== m[k])) :
        m.source !== original.source || m.client !== original.client || m.verifyTLS !== original.verifyTLS)) {
    throw Error('中转运行记录超出了已确认的中转池范围');
  }
  const final = engine().assertSource(c);
  const originalNodes = route().readSaved(c).transitPool;
  const previous = new Map(originalNodes.map(n => [n.name, n]));
  route().validateStored({ ...c, engine: { ...c.engine, transit: record } }, { proxies: [final], transitPool: nodes });
  for (const node of nodes) {
    if (previous.has(node.name)) require('./transit-refresh.cjs').assertNoSecurityDowngrade(previous.get(node.name), node);
  }
}

function read(c) {
  if (!route().isPool(c.engine?.transit)) return null;
  const target = file(c);
  io.safe(target);
  try {
    const s = fs.lstatSync(target);
    if (s.size > 4 * 1024 * 1024 || s.nlink !== 1) throw Error('中转运行记录异常');
    const entry = engine().readPrivateVerified(target, bytes => JSON.parse(bytes.toString('utf8')));
    const snapshot = entry.value;
    if (snapshot?.baseHash !== cfg.fingerprint(c)) {
      if (snapshot?.schema === 1 && /^[a-f0-9]{64}$/.test(snapshot.baseHash || '')) return null;
      throw Error('中转运行记录无效');
    }
    if (snapshot.schema !== 1) throw Error('中转运行记录版本无效');
    if (!validated.has(entry)) {
      const { tag, ...payload } = snapshot;
      let expected;
      try { expected = require('./exit-history.cjs').transitTag(c, JSON.stringify(payload)); }
      catch { throw Error('中转运行记录认证资料不可用'); }
      if (!/^[a-f0-9]{64}$/.test(tag || '') || !timingSafeEqual(Buffer.from(tag,'hex'),Buffer.from(expected,'hex'))) {
        throw Error('中转运行记录认证失败');
      }
      validate(c, snapshot);
      validated.add(entry);
    }
    return { snapshot, hash: entry.hash };
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

const validated = new WeakSet();
function current(c) {
  return pins.has(c) ? pins.get(c) : read(c);
}
function pin(c, value = current(c)) {
  const profile = { ...c };
  pins.set(profile, value);
  return profile;
}
function prepare(c, record, nodes) {
  const snapshot = { schema: 1, baseHash: cfg.fingerprint(c), record, nodes };
  validate(c, snapshot);
  snapshot.tag = require('./exit-history.cjs').transitTag(c, JSON.stringify(snapshot));
  const bytes = JSON.stringify(snapshot, null, 2) + '\n';
  if (Buffer.byteLength(bytes) > 4 * 1024 * 1024) throw Error('中转运行记录过大');
  return { snapshot, hash: cfg.hash(bytes) };
}
function unchanged(c, expected = current(c)) {
  return (read(c)?.hash ?? null) === (expected?.hash ?? null);
}
function commit(c, expected, next, check) {
  require('./environment-sessions.cjs').withLock(() => {
    if (cfg.fingerprint(cfg.load(c.name)) !== cfg.fingerprint(c) || !unchanged(c, expected)) {
      throw Error('中转验证期间环境已改变');
    }
    check();
    io.write(file(c), next.snapshot);
  });
}
module.exports = { current, pin, prepare, unchanged, commit };
