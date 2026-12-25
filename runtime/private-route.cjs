'use strict';
// Two-hop private route: fixed single final exit (never fails over, never falls back to DIRECT)
// plus either a single reviewed transit node OR a reviewed transit pool (fallback / url-test,
// max 300 concrete members, transit layer only — user decision 2026-12-21).
const path = require('node:path');
const cfg = require('./config.cjs');
const policy = require('./node-policy.cjs');
const engine = () => require('./private-engine.cjs');

const MAX_POOL_MEMBERS = 300;
const POOL_STRATEGIES = ['fallback', 'url-test'];
const POOL_SELECTIONS = ['nodes', 'subscription'];
const POOL_CHECK_URL = 'https://www.gstatic.com/generate_204';
const POOL_DEFAULT_INTERVAL = 120;
const POOL_DEFAULT_TOLERANCE = 50;
const RESERVED_NAMES = /^(DIRECT|REJECT|PASS|GLOBAL|COMPATIBLE)$/i;
const CONCRETE_TYPES = /^(Vless|Vmess|Trojan|Shadowsocks|ShadowsocksR|AnyTLS|Hysteria2|Tuic|Http|Socks5|Ssh)$/i;
const MEMBER_KEYS = ['name', 'source', 'hash', 'label', 'client', 'mlkem', 'endpoint', 'verifyTLS'];
const POOL_KEYS = ['name', 'group', 'strategy', 'selection', 'source', 'hash', 'label', 'client', 'mlkem', 'verifyTLS', 'interval', 'tolerance', 'members'];
const CLIENT_KINDS = ['file', 'party', 'verge', 'subscription'];

const poolGroupName = env => `cac-${cfg.name(env)}-transit`;
const isPool = t => Boolean(t && typeof t === 'object' && !Array.isArray(t) && (Array.isArray(t.members) || t.selection === 'subscription'));
const dialerName = c => {
  const t = c?.engine?.transit;
  if (!t) return null;
  return isPool(t) ? t.group : t.name;
};

function validateMember(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m) || Object.keys(m).some(k => !MEMBER_KEYS.includes(k))
    || typeof m.name !== 'string' || !m.name || m.name.length > 256 || /[\0\r\n]/.test(m.name)
    || !path.isAbsolute(m.source || '') || !/^[a-f0-9]{64}$/.test(m.hash || '')
    || typeof m.label !== 'string' || m.label.length > 256 || /[\0\r\n]/.test(m.label)
    || !CLIENT_KINDS.includes(m.client) || typeof m.mlkem !== 'boolean') {
    throw Error('中转节点来源记录无效');
  }
  if (m.verifyTLS !== undefined && typeof m.verifyTLS !== 'boolean') throw Error('中转证书验证确认无效');
  if (m.endpoint) require('./node-endpoint.cjs').validate(m.endpoint);
  return m;
}

function validateTransit(t) {
  if (!t || typeof t !== 'object' || Array.isArray(t)) throw Error('中转节点来源记录无效');
  if (!Array.isArray(t.members)) return validateMember(t);
  if (Object.keys(t).some(k => !POOL_KEYS.includes(k))) throw Error('中转池配置字段无效');
  if (!POOL_STRATEGIES.includes(t.strategy)) throw Error('中转池模式只支持 fallback（断线顺延）或 url-test（最低延迟）');
  if (!POOL_SELECTIONS.includes(t.selection)) throw Error('中转池来源类型无效');
  if (typeof t.group !== 'string' || !/^cac-[a-zA-Z0-9_-]{1,64}-transit$/.test(t.group)) throw Error('中转池分组名称无效');
  if (typeof t.name !== 'string' || !t.name || t.name.length > 256 || /[\0\r\n]/.test(t.name)) throw Error('中转池显示名称无效');
  if (!path.isAbsolute(t.source || '') || !/^[a-f0-9]{64}$/.test(t.hash || '')
    || typeof t.label !== 'string' || t.label.length > 256 || /[\0\r\n]/.test(t.label)
    || !CLIENT_KINDS.includes(t.client) || typeof t.mlkem !== 'boolean') {
    throw Error('中转池来源记录无效');
  }
  if (t.verifyTLS !== undefined && typeof t.verifyTLS !== 'boolean') throw Error('中转池证书验证确认无效');
  if (t.interval !== undefined && (!Number.isInteger(t.interval) || t.interval < 30 || t.interval > 3600)) throw Error('中转池测速间隔需在 30–3600 秒之间');
  if (t.tolerance !== undefined && (!Number.isInteger(t.tolerance) || t.tolerance < 0 || t.tolerance > 1000)) throw Error('中转池延迟容差需在 0–1000ms 之间');
  if (!t.members.length || t.members.length > MAX_POOL_MEMBERS) throw Error(`中转池至少需要 1 个节点，最多支持 ${MAX_POOL_MEMBERS} 个节点`);
  const seen = new Set();
  for (const m of t.members) {
    validateMember(m);
    if (RESERVED_NAMES.test(m.name) || m.name === t.group) throw Error(`中转池成员名称「${m.name}」为保留名称`);
    if (seen.has(m.name)) throw Error(`中转池包含重复节点名称「${m.name}」`);
    seen.add(m.name);
  }
  return t;
}

function finalTCP(n) {
  if (require('./udp-nodes.cjs').isUDP(n)) throw Error('使用两跳中转时，最终出口暂只支持 TCP 协议；Hysteria2／TUIC 出口请使用直连');
  return n;
}

function readSnapshotCached(cache, source, env, client) {
  const key = source;
  let snap = cache.get(key);
  if (!snap) {
    snap = engine().readSourceSnapshot(source);
    cache.set(key, snap);
  }
  if (client === 'subscription') require('./subscriptions.cjs').source(env, source, { requireFresh: true });
  return snap;
}

function selection(input) {
  const t = input.transit;
  validateMember(t);
  const snapshot = engine().readSourceSnapshot(t.source);
  if (snapshot.hash !== t.hash) throw Error('中转节点来源已更新，请重新读取并选择');
  if (t.client === 'subscription') require('./subscriptions.cjs').source(input.env, t.source, { requireFresh: true });
  const values = snapshot.values.filter(n => n?.name === t.name);
  if (values.length !== 1) throw Error('中转节点不存在或重名，请重新选择');
  return { snapshot, n: policy.importNode(values[0], { allowDomain: true, verifyTLS: t.verifyTLS === true }) };
}

function expandPoolSelection(input) {
  const t = input.transit;
  if (!t || typeof t !== 'object' || Array.isArray(t)) throw Error('中转池配置无效');
  const strategy = t.strategy || 'fallback';
  if (!POOL_STRATEGIES.includes(strategy)) throw Error('中转池模式只支持 fallback（断线顺延）或 url-test（最低延迟）');
  const mode = t.selection === 'subscription' ? 'subscription' : 'nodes';
  const interval = t.interval !== undefined ? t.interval : POOL_DEFAULT_INTERVAL;
  const tolerance = t.tolerance !== undefined ? t.tolerance : POOL_DEFAULT_TOLERANCE;
  if (!Number.isInteger(interval) || interval < 30 || interval > 3600) throw Error('中转池测速间隔需在 30–3600 秒之间');
  if (!Number.isInteger(tolerance) || tolerance < 0 || tolerance > 1000) throw Error('中转池延迟容差需在 0–1000ms 之间');

  const cache = new Map();
  const entries = [];
  const snapshotsByFile = new Map();

  if (mode === 'subscription') {
    if (!path.isAbsolute(t.source || '') || !/^[a-f0-9]{64}$/.test(t.hash || '') || typeof t.label !== 'string' || !t.label || t.label.length > 256 || /[\0\r\n]/.test(t.label)) {
      throw Error('整份订阅中转池缺少有效的来源信息');
    }
    const client = t.client || 'subscription';
    if (!CLIENT_KINDS.includes(client)) throw Error('中转池来源类型无效');
    const snap = readSnapshotCached(cache, t.source, input.env, client);
    if (snap.hash !== t.hash) throw Error('中转订阅来源已更新，请重新读取并选择');
    snapshotsByFile.set(t.source, { file: t.source, hash: snap.hash, identity: snap.identity });
    const counts = new Map();
    for (const raw of snap.values) counts.set(raw?.name, (counts.get(raw?.name) || 0) + 1);
    const verifyTLS = t.verifyTLS === true;
    const mlkem = t.mlkem === true;
    for (const raw of snap.values) {
      if (entries.length >= MAX_POOL_MEMBERS) break;
      if (!raw || typeof raw.name !== 'string' || !raw.name || counts.get(raw.name) !== 1) continue;
      if (policy.isInfoPlaceholder(raw)) continue;
      if (RESERVED_NAMES.test(raw.name)) continue;
      try {
        const imported = policy.importNode(raw, { allowDomain: true, verifyTLS });
        entries.push({
          record: { name: imported.name, source: t.source, hash: snap.hash, label: t.label, client, mlkem: Boolean(mlkem && imported['reality-opts']), ...(verifyTLS ? { verifyTLS: true } : {}) },
          node: imported,
          snapshot: snap
        });
      } catch {
        // Skip unsupported nodes when expanding an entire subscription into a transit pool.
      }
    }
    if (!entries.length) throw Error('这份订阅中没有可用于中转池的受支持节点');
    return { strategy, selection: mode, interval, tolerance, topSource: { source: t.source, hash: snap.hash, label: t.label, client, verifyTLS, mlkem }, entries, snapshots: [...snapshotsByFile.values()] };
  }

  // Explicit multi-node selection
  if (!Array.isArray(t.members) || !t.members.length || t.members.length > MAX_POOL_MEMBERS) {
    throw Error(`中转池至少需要选择 1 个节点，最多 ${MAX_POOL_MEMBERS} 个节点`);
  }
  const seen = new Set();
  for (const rawMember of t.members) {
    const m = {
      name: rawMember?.name,
      source: rawMember?.source || t.source,
      hash: rawMember?.hash || t.hash,
      label: rawMember?.label || t.label,
      client: rawMember?.client || t.client,
      mlkem: rawMember?.mlkem === true,
      ...(rawMember?.verifyTLS !== undefined ? { verifyTLS: rawMember.verifyTLS } : t.verifyTLS !== undefined ? { verifyTLS: t.verifyTLS } : {}),
      ...(rawMember?.endpoint ? { endpoint: rawMember.endpoint } : {})
    };
    validateMember(m);
    if (seen.has(m.name)) throw Error(`中转池包含重复节点「${m.name}」`);
    seen.add(m.name);
    const snap = readSnapshotCached(cache, m.source, input.env, m.client);
    if (snap.hash !== m.hash) throw Error(`中转节点「${m.name}」的来源已更新，请重新读取并选择`);
    snapshotsByFile.set(m.source, { file: m.source, hash: snap.hash, identity: snap.identity });
    const matches = snap.values.filter(v => v?.name === m.name);
    if (matches.length !== 1) throw Error(`中转节点「${m.name}」在来源中不存在或重名，请重新选择`);
    const imported = policy.importNode(matches[0], { allowDomain: true, verifyTLS: m.verifyTLS === true });
    entries.push({ record: m, node: imported, snapshot: snap });
  }
  const first = entries[0].record;
  return {
    strategy,
    selection: mode,
    interval,
    tolerance,
    topSource: { source: first.source, hash: first.hash, label: first.label, client: first.client, verifyTLS: t.verifyTLS === true, mlkem: false },
    entries,
    snapshots: [...snapshotsByFile.values()]
  };
}

async function resolvePoolEndpoints(entries, interfaceName, deps, allowSkipFailed = false) {
  const domainEntries = entries.filter(e => policy.domain(e.node.server));
  if (!domainEntries.length) return {};
  const ep = require('./node-endpoint.cjs');
  const results = {};
  const hostCache = new Map();
  const CONCURRENCY = 6;
  let cursor = 0;

  async function worker() {
    while (cursor < domainEntries.length) {
      const item = domainEntries[cursor++];
      const cacheKey = `${item.record.source}\0${item.node.server}\0${item.node.port}`;
      let promise = hostCache.get(cacheKey);
      if (!promise) {
        promise = ep.resolveEndpoint(
          item.node,
          interfaceName,
          { ...deps, sourceDNS: { policies: item.snapshot.dns || [], allowPlaintext: true }, sourceHosts: item.snapshot.hosts || {} },
          `中转节点「${item.record.name}」`
        );
        hostCache.set(cacheKey, promise);
      }
      try {
        results[item.record.name] = await promise;
      } catch (err) {
        if (!allowSkipFailed) throw err;
        results[item.record.name] = null;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, domainEntries.length) }, () => worker()));
  return results;
}

async function resolveTransit(input, deps) {
  if (!input.transit) return undefined;
  if (!isPool(input.transit)) {
    const { snapshot, n } = selection(input);
    if (!policy.domain(n.server)) return undefined;
    if (input.acknowledgeEndpointDNS !== true) throw Error('中转节点使用域名，请先允许查询服务器地址。订阅指定的解析器可能使用明文 TCP 或 UDP DNS');
    return require('./node-endpoint.cjs').resolveEndpoint(n, input.interfaceName, { ...deps, sourceDNS: { policies: snapshot.dns || [], allowPlaintext: true }, sourceHosts: snapshot.hosts || {} }, '中转节点');
  }
  const expanded = expandPoolSelection(input);
  const needsDNS = expanded.entries.some(e => policy.domain(e.node.server));
  if (!needsDNS) return {};
  if (input.acknowledgeEndpointDNS !== true) throw Error('中转池包含域名节点，请先允许查询服务器地址。订阅指定的解析器可能使用明文 TCP 或 UDP DNS');
  return resolvePoolEndpoints(expanded.entries, input.interfaceName, deps, expanded.selection === 'subscription');
}

function poolSummaryName(strategy, count, selectionMode, label) {
  const modeLabel = strategy === 'url-test' ? '最低延迟' : '断线顺延';
  if (selectionMode === 'subscription' && label) return `中转池·${label}（${count} 个，${modeLabel}）`.slice(0, 256);
  return `中转池（${count} 个节点，${modeLabel}）`;
}

function prepare(input, final, deps) {
  if (!input.transit) return null;
  finalTCP(final);
  const routeRoot = require('./provider-nodes.cjs').groupName({ name: input.env });

  if (!isPool(input.transit)) {
    const { snapshot, n: original } = selection(input);
    if (original.name === final.name || original.name === routeRoot || RESERVED_NAMES.test(original.name)) {
      throw Error('中转与最终节点必须名称不同，且不能使用保留名称');
    }
    let n = original, endpoint;
    if (policy.domain(n.server)) {
      const ep = require('./node-endpoint.cjs');
      endpoint = ep.validate(deps.transitEndpoint);
      if (Date.now() - endpoint.resolvedAt > ep.MAX_AGE) throw Error('中转地址预览已过期');
      n = ep.pinNode(n, endpoint);
    }
    if (input.transit.mlkem) {
      if (!n['reality-opts']) throw Error('中转节点不是 Reality 节点，无需 MLKEM 修正');
      n['reality-opts']['support-x25519mlkem768'] = true;
    }
    if (n.server === final.server && n.port === final.port) throw Error('中转和最终节点不能指向同一服务器端口');
    const record = { ...input.transit };
    delete record.endpoint;
    if (endpoint) record.endpoint = endpoint;
    return { node: n, record, snapshot: { file: record.source, hash: snapshot.hash, identity: snapshot.identity } };
  }

  // Pool transit preparation
  const expanded = expandPoolSelection(input);
  const group = poolGroupName(input.env);
  const ep = require('./node-endpoint.cjs');
  const epMap = deps.transitEndpoint && typeof deps.transitEndpoint === 'object' ? deps.transitEndpoint : {};
  const nodes = [];
  const members = [];

  for (const item of expanded.entries) {
    let n = item.node;
    const isSub = expanded.selection === 'subscription';
    if (n.name === final.name || n.name === routeRoot || n.name === group || RESERVED_NAMES.test(n.name)) {
      if (isSub) continue;
      throw Error(`中转节点「${n.name}」与最终节点或保留名称冲突`);
    }
    let pin;
    if (policy.domain(n.server)) {
      const rawPin = epMap[n.name] || item.record.endpoint;
      if (!rawPin) {
        if (isSub) continue;
        throw Error(`中转节点「${n.name}」缺少已核对的服务器地址`);
      }
      pin = ep.validate(rawPin);
      if (Date.now() - pin.resolvedAt > ep.MAX_AGE) throw Error('中转地址预览已过期');
      n = ep.pinNode(n, pin);
    }
    if (item.record.mlkem) {
      if (!n['reality-opts']) throw Error(`中转节点「${n.name}」不是 Reality 节点，无需 MLKEM 修正`);
      n['reality-opts']['support-x25519mlkem768'] = true;
    }
    if (n.server === final.server && n.port === final.port) {
      if (isSub) continue;
      throw Error(`中转节点「${n.name}」与最终节点不能指向同一服务器端口`);
    }
    const rec = { ...item.record };
    delete rec.endpoint;
    if (pin) rec.endpoint = pin;
    nodes.push(n);
    members.push(rec);
  }

  if (!nodes.length) throw Error('中转池没有可用的有效中转节点（已排除与最终出口冲突或无法解析的节点）');
  const record = {
    name: poolSummaryName(expanded.strategy, members.length, expanded.selection, expanded.topSource.label),
    group,
    strategy: expanded.strategy,
    selection: expanded.selection,
    source: expanded.topSource.source,
    hash: expanded.topSource.hash,
    label: expanded.topSource.label,
    client: expanded.topSource.client,
    mlkem: false,
    ...(expanded.topSource.verifyTLS ? { verifyTLS: true } : {}),
    interval: expanded.interval,
    tolerance: expanded.tolerance,
    members
  };
  validateTransit(record);
  return {
    pool: true,
    nodes,
    record,
    snapshot: expanded.snapshots[0],
    snapshots: expanded.snapshots
  };
}

function validateStored(c, v) {
  if (!c.engine.transit) {
    if (v.transit !== undefined || v.transitPool !== undefined) throw Error('节点副本包含未经确认的中转');
    return;
  }
  const t = validateTransit(c.engine.transit);
  if (v.proxies?.length !== 1) throw Error('两跳副本必须只有一个最终节点');
  const final = finalTCP(policy.validate(v.proxies[0]));

  if (!isPool(t)) {
    if (v.transitPool !== undefined) throw Error('单中转副本不能包含中转池');
    const n = policy.validate(v.transit);
    if (n.name !== t.name || n.name === final.name || n.name === c.routeRoot || (n.server === final.server && n.port === final.port) || (t.endpoint && n.server !== t.endpoint.address)) {
      throw Error('中转节点身份或地址与保存记录不符');
    }
    return;
  }

  if (v.transit !== undefined) throw Error('中转池副本格式异常');
  if (!Array.isArray(v.transitPool) || v.transitPool.length !== t.members.length) {
    throw Error('中转池节点数量与保存记录不符');
  }
  for (let i = 0; i < t.members.length; i++) {
    const m = t.members[i];
    const n = policy.validate(v.transitPool[i]);
    if (n.name !== m.name || n.name === final.name || n.name === c.routeRoot || n.name === t.group || (n.server === final.server && n.port === final.port) || (m.endpoint && n.server !== m.endpoint.address)) {
      throw Error(`中转池节点「${m.name}」的身份或地址与保存记录不符`);
    }
  }
}

function readSaved(c) {
  engine().assertSource(c);
  return structuredClone(engine().readPrivateVerified(c.engine.nodeFile, b => require('./dependencies.cjs')('yaml').parse(b.toString('utf8')), {
    expectedHash: c.engine.nodeHash,
    onHashMismatch: () => Object.assign(Error('专用节点副本已变化'), { code: 'CC_ENGINE_NODE_CHANGED' })
  }).value);
}

function transit(c) {
  if (!isPool(c.engine?.transit)) return c.engine?.transit;
  return require('./transit-runtime.cjs').current(c)?.snapshot.record || c.engine.transit;
}

function read(c) {
  const value = readSaved(c);
  if (isPool(c.engine.transit)) {
    const snapshot = require('./transit-runtime.cjs').current(c)?.snapshot;
    if (snapshot) value.transitPool = structuredClone(snapshot.nodes);
  }
  return value;
}

function outerHops(c) {
  if (!c.engine?.transit) return [engine().assertSource(c)];
  const v = read(c);
  if (isPool(c.engine.transit)) return v.transitPool;
  return [v.transit];
}

function outer(c) {
  return outerHops(c)[0];
}

function configure(c, config) {
  if (!c.engine.transit) return config;
  const v = read(c);
  const t = transit(c);
  if (!isPool(t)) {
    config.proxies = [v.transit];
    config['proxy-providers']['cccare-private'].override = { 'dialer-proxy': v.transit.name };
    return config;
  }
  config.proxies = v.transitPool;
  const transitGroup = {
    name: t.group,
    type: t.strategy,
    proxies: v.transitPool.map(x => x.name),
    url: POOL_CHECK_URL,
    interval: t.interval || POOL_DEFAULT_INTERVAL,
    timeout: 5000,
    lazy: false,
    ...(t.strategy === 'url-test' ? { tolerance: t.tolerance ?? POOL_DEFAULT_TOLERANCE } : {})
  };
  config['proxy-groups'] = [transitGroup, ...(config['proxy-groups'] || [])];
  config['proxy-providers']['cccare-private'].override = { 'dialer-proxy': t.group };
  return config;
}

function checkPreview(p) {
  const t = p.next.engine.transit;
  if (t && !p.transitSource && !(Array.isArray(p.transitSources) && p.transitSources.length)) throw Error('缺少中转来源预览');
  if (!t && (p.transitSource || p.transitSources)) throw Error('中转预览与配置不一致');
  if (!t) return;

  const epMod = require('./node-endpoint.cjs');
  if (!isPool(t)) {
    const s = engine().readSourceSnapshot(p.transitSource.file);
    if (s.hash !== p.transitSource.hash || JSON.stringify(s.identity) !== JSON.stringify(p.transitSource.identity)) throw Error('中转节点来源已改变，请重新预览');
    if (p.transitSource.file !== t.source || s.hash !== t.hash) throw Error('中转来源不匹配');
    const ep = t.endpoint;
    if (ep && Date.now() - ep.resolvedAt > epMod.MAX_AGE) throw Error('中转地址预览已过期');
    return;
  }

  const snaps = Array.isArray(p.transitSources) && p.transitSources.length ? p.transitSources : [p.transitSource];
  const byFile = new Map(snaps.map(x => [x.file, x]));
  const neededFiles = new Set([t.source, ...t.members.map(m => m.source)]);
  for (const file of neededFiles) {
    const saved = byFile.get(file);
    if (!saved) throw Error('中转池来源预览不完整，请重新预览');
    const fresh = engine().readSourceSnapshot(file);
    if (fresh.hash !== saved.hash || JSON.stringify(fresh.identity) !== JSON.stringify(saved.identity)) {
      throw Error('中转池来源在预览后发生变化，请重新预览');
    }
  }
  for (const m of t.members) {
    if (byFile.get(m.source)?.hash !== m.hash) throw Error('中转池成员来源哈希不匹配');
    if (m.endpoint && Date.now() - m.endpoint.resolvedAt > epMod.MAX_AGE) throw Error('中转地址预览已过期');
  }
}

function verifyInventory(c, proxies, providers) {
  const t = transit(c);
  if (!isPool(t)) {
    const entry = proxies[t.name];
    if (!entry || entry.all || !CONCRETE_TYPES.test(entry.type || '')) throw Error('中转节点在运行内核中缺失或不是固定节点');
    for (const p of Object.values(providers || {})) {
      if (String(p.vehicleType).toLowerCase() !== 'compatible' && p.proxies?.some(n => n.name === t.name)) {
        throw Error('中转节点与来源中的名称冲突');
      }
    }
    return { activeTransit: t.name, transitPool: null };
  }

  const groupEntry = proxies[t.group];
  const expectedType = t.strategy === 'url-test' ? 'URLTest' : 'Fallback';
  if (!groupEntry || !Array.isArray(groupEntry.all) || groupEntry.type !== expectedType) {
    throw Error('中转池分组在运行内核中缺失或类型不匹配');
  }
  const expectedNames = t.members.map(m => m.name);
  const memberSet = new Set(expectedNames);
  if (groupEntry.all.length !== expectedNames.length || groupEntry.all.some(name => !memberSet.has(name) || RESERVED_NAMES.test(name))) {
    throw Error('中转池分组包含未经审核的成员或缺失成员');
  }
  const active = typeof groupEntry.now === 'string' && groupEntry.now ? groupEntry.now : null;
  if (active && !memberSet.has(active)) throw Error('中转池当前生效节点不在已审核列表内');
  for (const m of t.members) {
    const entry = proxies[m.name];
    if (!entry || entry.all || !CONCRETE_TYPES.test(entry.type || '')) {
      throw Error(`中转池节点「${m.name}」在运行内核中缺失或不是具体节点`);
    }
    for (const p of Object.values(providers || {})) {
      if (String(p.vehicleType).toLowerCase() !== 'compatible' && p.proxies?.some(n => n.name === m.name)) {
        throw Error(`中转池节点「${m.name}」与来源中的名称冲突`);
      }
    }
  }
  return {
    activeTransit: active,
    transitPool: { group: t.group, strategy: t.strategy, selection: t.selection, total: t.members.length, active }
  };
}

function matchesPoolChain(c, chains) {
  const t = c && transit(c);
  if (!t || !Array.isArray(chains) || !chains.length) return null;
  if (!isPool(t)) {
    return JSON.stringify(chains) === JSON.stringify([t.name]) ? t.name : null;
  }
  const memberSet = new Set(t.members.map(m => m.name));
  if (chains.some(ch => RESERVED_NAMES.test(String(ch || '')))) return null;
  if (chains.length === 1 && memberSet.has(chains[0])) return chains[0];
  if (chains.length === 2 && chains.includes(t.group)) {
    const leaf = chains.find(ch => ch !== t.group);
    if (leaf && memberSet.has(leaf)) return leaf;
  }
  return null;
}

function verifyConnection(c, connections, preferred) {
  const v = read(c);
  const final = v.proxies[0];
  const t = transit(c);
  if (!isPool(t)) {
    const tr = v.transit;
    if (!connections?.some(x => String(x.metadata?.type).toLowerCase() === 'inner' && x.metadata?.destinationIP === final.server && Number(x.metadata?.destinationPort) === final.port && JSON.stringify(x.chains) === JSON.stringify([tr.name]))) {
      throw Object.assign(Error('无法核验中转到最终节点的实际连接；拒绝旁路'), { code: 'CC_ROUTE_CHAIN_MISMATCH' });
    }
    return { activeTransit: tr.name };
  }
  let observed;
  for (const x of connections || []) {
    if (String(x.metadata?.type).toLowerCase() !== 'inner') continue;
    if (x.metadata?.destinationIP !== final.server || Number(x.metadata?.destinationPort) !== final.port) continue;
    const matched = matchesPoolChain(c, x.chains);
    if (matched) {
      if (!preferred || preferred === matched) return { activeTransit: matched };
      observed ??= matched;
    }
  }
  if (observed) return { activeTransit: observed };
  throw Object.assign(Error('无法核验中转池到固定最终节点的实际连接；拒绝旁路'), { code: 'CC_ROUTE_CHAIN_MISMATCH' });
}

module.exports = {
  MAX_POOL_MEMBERS,
  POOL_STRATEGIES,
  POOL_SELECTIONS,
  POOL_CHECK_URL,
  POOL_DEFAULT_INTERVAL,
  POOL_DEFAULT_TOLERANCE,
  poolGroupName,
  isPool,
  dialerName,
  validateMember,
  validateTransit,
  resolveTransit,
  resolvePoolEndpoints,
  prepare,
  validateStored,
  read,
  readSaved,
  transit,
  outer,
  outerHops,
  configure,
  checkPreview,
  verifyInventory,
  matchesPoolChain,
  verifyConnection
};
