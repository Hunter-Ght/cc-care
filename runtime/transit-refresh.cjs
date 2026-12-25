'use strict';
// Strictly-scoped two-hop first-hop (transit / transit pool) refresh & auto-follow policy.
// Final exit node (VPS), expected country, region, accounts and identity NEVER change.
// When a subscription removes some transit pool members, they are pruned cleanly;
// if ALL transit members disappear (or the final exit changes/disappears), the update
// is refused and the existing configuration is preserved intact.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const YAML = require('./dependencies.cjs')('yaml');
const cfg = require('./config.cjs');
const policy = require('./node-policy.cjs');
const endpoint = require('./node-endpoint.cjs');

const policyFile = env => path.join(cfg.envDir(cfg.name(env)), 'transit-policy.json');

function readPolicy(env) {
  const file = policyFile(env);
  if (!fs.existsSync(file)) return { schema: 1, environment: cfg.name(env), autoFollow: false };
  try {
    require('./local-data-fs.cjs').safe(file);
    const s = fs.lstatSync(file);
    if (s.isSymbolicLink() || !s.isFile() || (require('./platform/posix.cjs').mode(s) & 0o077) || s.size > 4096) {
      return { schema: 1, environment: cfg.name(env), autoFollow: false };
    }
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { schema: 1, environment: cfg.name(env), autoFollow: v?.schema === 1 && v.autoFollow === true };
  } catch {
    return { schema: 1, environment: cfg.name(env), autoFollow: false };
  }
}

function setPolicy(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !['env', 'autoFollow'].includes(k)) || typeof input.autoFollow !== 'boolean') {
    throw Error('中转自动跟进设置无效');
  }
  const env = cfg.name(input.env);
  return require('./environment-sessions.cjs').withLock(() => {
    const c = cfg.load(env);
    if (!c.engine?.transit) throw Error('仅已配置两跳中转的环境支持中转入口跟进设置');
    const next = { schema: 1, environment: env, autoFollow: input.autoFollow, updatedAt: Date.now() };
    const file = policyFile(env);
    require('./local-data-fs.cjs').safe(file);
    cfg.writeJSON(file, next);
    return { schema: 1, environment: env, autoFollow: next.autoFollow };
  });
}

// Security-downgrade guard: refreshing a transit entry may never weaken TLS verification
// or downgrade an encrypted node to plaintext.
function assertNoSecurityDowngrade(beforeNode, afterNode) {
  if (beforeNode['skip-cert-verify'] !== true && afterNode['skip-cert-verify'] === true) {
    throw Error('拒绝刷新中转：新来源关闭了服务器证书验证（安全降级），已保留原中转副本');
  }
  const beforePlain = policy.warnings(beforeNode).some(w => w.code === 'plaintext');
  const afterPlain = policy.warnings(afterNode).some(w => w.code === 'plaintext');
  if (!beforePlain && afterPlain) {
    throw Error('拒绝刷新中转：新来源降级为明文传输，已保留原中转副本');
  }
}

// Schema 2 previews carry a profile hash taken before the preview was built; schema 1 previews
// (written by older versions) are refused so they are regenerated.
const PLAN_SCHEMA = 2;

function assertUnchangedDuringPlan(profileFile, profileBeforeHash, sources) {
  if (cfg.hash(fs.readFileSync(profileFile)) !== profileBeforeHash) throw Error('生成中转刷新预览期间环境配置已改变，请重新预览');
  const pe = require('./private-engine.cjs');
  for (const snapRec of sources) {
    const fresh = pe.readSourceSnapshot(snapRec.file);
    if (fresh.hash !== snapRec.hash || JSON.stringify(fresh.identity) !== JSON.stringify(snapRec.identity)) {
      throw Error('生成中转刷新预览期间节点来源已改变，请重新预览');
    }
  }
}

async function planPool(c, input, deps, profileBeforeHash) {
  const pe = require('./private-engine.cjs');
  const route = require('./private-route.cjs');
  const runtime = require('./transit-runtime.cjs');
  c = runtime.pin(c);
  const liveRevision = runtime.current(c);
  const env = c.name;
  const tRecord = route.transit(c);
  const stored = route.read(c);
  const beforePool = stored.transitPool;
  const beforeByName = new Map(beforePool.map(n => [n.name, n]));
  const finalNode = stored.proxies[0]; // Final exit VPS stays 100% unchanged byte-for-byte.

  // If the final exit itself came from one of the updated files, verify it wasn't deleted.
  if (c.engine.origin?.file && fs.existsSync(c.engine.origin.file)) {
    const finalSources = new Set([tRecord.source, ...tRecord.members.map(m => m.source)]);
    if (finalSources.has(c.engine.origin.file)) {
      const originSnap = pe.readSourceSnapshot(c.engine.origin.file);
      if (originSnap.values.filter(v => v?.name === c.expectedNode).length !== 1) {
        throw Error(`订阅更新已删除最终出口节点「${c.expectedNode}」，已拒绝更新并保留原配置`);
      }
    }
  }

  const snapCache = new Map();
  const readSnap = (file, client) => {
    let s = snapCache.get(file);
    if (!s) {
      s = pe.readSourceSnapshot(file);
      snapCache.set(file, s);
    }
    if (client === 'subscription') require('./subscriptions.cjs').source(env, file, { requireFresh: true });
    return s;
  };

  const candidates = [];
  const removedMembers = [];
  const addedMembers = [];
  const snapshotsByFile = new Map();

  if (tRecord.selection === 'subscription') {
    const snap = readSnap(tRecord.source, tRecord.client);
    snapshotsByFile.set(tRecord.source, { file: tRecord.source, hash: snap.hash, identity: snap.identity });
    const counts = new Map();
    for (const raw of snap.values) counts.set(raw?.name, (counts.get(raw?.name) || 0) + 1);
    const verifyTLS = tRecord.verifyTLS === true;
    const prevMemberByName = new Map(tRecord.members.map(m => [m.name, m]));
    const nextNames = new Set();

    for (const raw of snap.values) {
      if (candidates.length >= route.MAX_POOL_MEMBERS) break;
      if (!raw || typeof raw.name !== 'string' || !raw.name || counts.get(raw.name) !== 1) continue;
      if (policy.isInfoPlaceholder(raw)) continue;
      if (raw.name === finalNode.name || raw.name === c.routeRoot || raw.name === tRecord.group || /^(DIRECT|REJECT|PASS|GLOBAL|COMPATIBLE)$/i.test(raw.name)) continue;
      let imported;
      try { imported = policy.importNode(raw, { allowDomain: true, verifyTLS }); } catch { continue; }
      const prevRec = prevMemberByName.get(imported.name);
      const mlkem = Boolean(prevRec?.mlkem && imported['reality-opts']);
      if (mlkem) imported['reality-opts']['support-x25519mlkem768'] = true;
      candidates.push({
        record: { name: imported.name, source: tRecord.source, hash: snap.hash, label: tRecord.label, client: tRecord.client, mlkem, ...(verifyTLS ? { verifyTLS: true } : {}) },
        node: imported,
        snapshot: snap
      });
      nextNames.add(imported.name);
      if (!beforeByName.has(imported.name)) addedMembers.push(imported.name);
    }
    for (const old of tRecord.members) {
      if (!nextNames.has(old.name)) removedMembers.push(old.name);
    }
  } else {
    for (const m of c.engine.transit.members) {
      const snap = readSnap(m.source, m.client);
      snapshotsByFile.set(m.source, { file: m.source, hash: snap.hash, identity: snap.identity });
      const matches = snap.values.filter(v => v?.name === m.name);
      if (matches.length !== 1) {
        removedMembers.push(m.name);
        continue;
      }
      const imported = policy.importNode(matches[0], { allowDomain: true, verifyTLS: m.verifyTLS === true });
      if (m.mlkem) {
        if (!imported['reality-opts']) throw Error(`中转节点「${m.name}」已不再是 Reality 节点，请重新核对`);
        imported['reality-opts']['support-x25519mlkem768'] = true;
      }
      candidates.push({
        record: { name: m.name, source: m.source, hash: snap.hash, label: m.label, client: m.client, mlkem: m.mlkem, ...(m.verifyTLS === true ? { verifyTLS: true } : {}) },
        node: imported,
        snapshot: snap
      });
    }
  }

  if (!candidates.length) {
    throw Error('中转池中的所有中转节点均已失效或被删除，已拒绝更新并保留原配置');
  }

  const needsDNS = candidates.some(x => policy.domain(x.node.server));
  if (needsDNS && input.acknowledgeEndpointDNS !== true) {
    throw Error('中转池包含域名节点，请先确认允许从物理网卡查询最新入口地址。订阅指定的解析器可能使用明文 TCP 或 UDP DNS');
  }
  const epMap = needsDNS
    ? await route.resolvePoolEndpoints(candidates, c.engine.interfaceName, deps, tRecord.selection === 'subscription')
    : {};

  const afterPool = [];
  const nextMembers = [];
  for (const item of candidates) {
    let n = item.node;
    let ep = null;
    if (policy.domain(n.server)) {
      ep = epMap[item.record.name];
      if (!ep) {
        if (tRecord.selection === 'subscription') continue;
        throw Error(`无法解析中转节点「${item.record.name}」的服务器地址`);
      }
      n = endpoint.pinNode(n, ep);
    }
    if (n.server === finalNode.server && n.port === finalNode.port) {
      if (tRecord.selection === 'subscription') continue;
      throw Error(`中转节点「${item.record.name}」和最终出口不能指向同一服务器端口`);
    }
    const prevNode = beforeByName.get(item.record.name);
    if (prevNode) assertNoSecurityDowngrade(prevNode, n);
    const rec = { ...item.record };
    if (ep) rec.endpoint = ep;
    afterPool.push(n);
    nextMembers.push(rec);
  }

  if (!afterPool.length) {
    throw Error('中转池刷新后没有剩余可用的中转节点，已拒绝更新并保留原配置');
  }

  const firstSnap = snapshotsByFile.get(tRecord.source) || [...snapshotsByFile.values()][0];
  const nextTransit = {
    ...tRecord,
    name: tRecord.selection === 'subscription' && tRecord.label
      ? `中转池·${tRecord.label}（${nextMembers.length} 个，${tRecord.strategy === 'url-test' ? '最低延迟' : '断线顺延'}）`.slice(0, 256)
      : `中转池（${nextMembers.length} 个节点，${tRecord.strategy === 'url-test' ? '最低延迟' : '断线顺延'}）`,
    source: tRecord.selection === 'subscription' ? tRecord.source : nextMembers[0].source,
    hash: tRecord.selection === 'subscription' ? firstSnap.hash : nextMembers[0].hash,
    label: tRecord.selection === 'subscription' ? tRecord.label : nextMembers[0].label,
    client: tRecord.selection === 'subscription' ? tRecord.client : nextMembers[0].client,
    members: nextMembers
  };

  const nodeBytes = YAML.stringify({ proxies: [finalNode], transitPool: afterPool });
  const next = cfg.validate({
    ...c,
    engine: {
      ...c.engine,
      nodeHash: cfg.hash(nodeBytes),
      transit: nextTransit
    }
  });

  const profileFile = path.join(cfg.envDir(env), 'managed.json');
  const transitSources = [...snapshotsByFile.values()];
  assertUnchangedDuringPlan(profileFile, profileBeforeHash, transitSources);
  if (!runtime.unchanged(c, liveRevision)) throw Error('中转池已自动更新，请重新预览');
  if (deps.runtimeCandidate) {
    if (require('node:util').isDeepStrictEqual(beforePool, afterPool)) return null;
    return {
      revision: require('./transit-runtime.cjs').prepare(c, nextTransit, afterPool),
      check: () => {
        assertUnchangedDuringPlan(profileFile, profileBeforeHash, transitSources);
        if (nextMembers.some(m => m.endpoint && Date.now() - m.endpoint.resolvedAt > endpoint.MAX_AGE)) {
          throw Error('中转节点地址核对已过期');
        }
      }
    };
  }
  const id = Date.now() + '-' + crypto.randomBytes(4).toString('hex');
  const previewExpiresAt = Date.now() + 1800000;
  const record = {
    schema: PLAN_SCHEMA,
    kind: 'transit-refresh',
    id,
    environment: env,
    transitName: nextTransit.name,
    transitSource: transitSources[0],
    transitSources,
    transitRevision: liveRevision?.hash || null,
    profileBeforeHash,
    finalNodeHash: cfg.hash(JSON.stringify(finalNode)),
    nodeBytes,
    next,
    previewExpiresAt
  };
  cfg.writeJSON(path.join(cfg.envDir(env), 'engine-plans', id + '.json'), record);

  const addressChanged = JSON.stringify(beforePool.map(x => [x.name, x.server, x.port])) !== JSON.stringify(afterPool.map(x => [x.name, x.server, x.port]));
  const changed = JSON.stringify(beforePool) !== JSON.stringify(afterPool) || JSON.stringify(tRecord.members.map(m => m.hash)) !== JSON.stringify(nextMembers.map(m => m.hash));
  const allExpires = [previewExpiresAt, ...nextMembers.filter(m => m.endpoint).map(m => m.endpoint.resolvedAt + endpoint.MAX_AGE)];

  const changes = [];
  if (removedMembers.length) changes.push(`自动移除来源中已删除的中转节点 ${removedMembers.length} 个（剩余 ${nextMembers.length} 个）`);
  if (addedMembers.length) changes.push(`新增订阅中的可用中转节点 ${addedMembers.length} 个`);
  changes.push(`刷新中转池（共 ${nextMembers.length} 个候选，最终出口 ${c.expectedNode} 不变）`);
  changes.push('重启后台保护并重新验证最终出口 IP 与国家');

  return {
    schema: 1,
    id,
    environment: env,
    transitName: nextTransit.name,
    isPool: true,
    memberCount: nextMembers.length,
    removedMembers,
    addedMembers,
    finalNode: c.expectedNode,
    expectedCountry: c.expectedCountry,
    interfaceName: c.engine.interfaceName,
    changed,
    addressChanged,
    endpoint: null,
    expiresAt: Math.min(...allExpires),
    changes,
    finalExitUnchanged: true,
    accountChanged: false,
    systemNetworkModified: false,
    clashModified: false
  };
}

async function plan(input, deps = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !['env', 'acknowledgeEndpointDNS'].includes(k))) {
    throw Error('刷新中转入口只接受当前环境与域名解析确认');
  }
  const pe = require('./private-engine.cjs');
  const route = require('./private-route.cjs');
  const env = cfg.name(input.env);
  require('./environments.cjs').assertUsable(env);
  // Hash the profile BEFORE reading it: the preview is built from this exact content, and any
  // change made while DNS/probing runs must invalidate it instead of being overwritten later.
  const profileFile = path.join(cfg.envDir(env), 'managed.json');
  const profileBeforeHash = cfg.hash(fs.readFileSync(profileFile));
  const c = cfg.load(env);
  pe.validate(c);
  if (!pe.enabled(c) || !c.engine?.transit) throw Error('这个环境没有配置两跳中转，无需刷新中转入口');
  if (route.isPool(c.engine.transit)) return planPool(c, input, deps, profileBeforeHash);

  const tRecord = c.engine.transit;
  const stored = route.read(c);
  const beforeTransit = stored.transit;
  const finalNode = stored.proxies[0]; // Final exit VPS stays 100% unchanged byte-for-byte.
  const snap = pe.readSourceSnapshot(tRecord.source);
  if (tRecord.client === 'subscription') require('./subscriptions.cjs').source(env, tRecord.source, { requireFresh: true });
  const matches = snap.values.filter(n => n?.name === tRecord.name);
  if (matches.length !== 1) throw Error(`中转来源中找不到唯一的同名节点「${tRecord.name}」，不会自动更换为其他节点`);
  const rawAfter = policy.importNode(matches[0], { allowDomain: true, verifyTLS: tRecord.verifyTLS === true });
  let afterTransit = rawAfter, ep;
  if (policy.domain(rawAfter.server)) {
    if (input.acknowledgeEndpointDNS !== true) throw Error('中转节点使用域名，请先确认允许从物理网卡查询最新入口地址。订阅指定的解析器可能使用明文 TCP 或 UDP DNS');
    ep = await endpoint.resolveEndpoint(rawAfter, c.engine.interfaceName, { ...deps, sourceDNS: { policies: snap.dns || [], allowPlaintext: true }, sourceHosts: snap.hosts || {} }, '中转节点');
    afterTransit = endpoint.pinNode(rawAfter, ep);
  }
  if (tRecord.mlkem) {
    if (!afterTransit['reality-opts']) throw Error('中转节点已不再是 Reality 节点，请重新在节点页面核对');
    afterTransit['reality-opts']['support-x25519mlkem768'] = true;
  }
  assertNoSecurityDowngrade(beforeTransit, afterTransit);
  if (afterTransit.server === finalNode.server && afterTransit.port === finalNode.port) throw Error('中转和最终出口不能指向同一服务器端口');
  // A literal-IP entry was never probed (domain entries are probed while resolving): check it
  // from the bound interface now, before the user is asked to stop protection for it.
  if (!ep && !require('./udp-nodes.cjs').isUDP(afterTransit)) {
    const iface = c.engine.interfaceName;
    const local = deps.localAddress || endpoint.bindAddress(iface, deps);
    const measure = deps.probeQuality || endpoint.probeQuality;
    const quality = await measure(afterTransit.server, afterTransit.port, local);
    if (!quality.reachable) throw Error(`来源里的中转入口从 ${iface} 连不上，请更换中转节点或更新来源。后台保护尚未停止。`);
  }

  const nodeBytes = YAML.stringify({ proxies: [finalNode], transit: afterTransit });
  const nextTransit = { ...tRecord, hash: snap.hash };
  delete nextTransit.endpoint;
  if (ep) nextTransit.endpoint = ep;
  const next = cfg.validate({
    ...c,
    engine: {
      ...c.engine,
      nodeHash: cfg.hash(nodeBytes),
      transit: nextTransit
    }
  });
  assertUnchangedDuringPlan(profileFile, profileBeforeHash, [{ file: tRecord.source, hash: snap.hash, identity: snap.identity }]);
  const id = Date.now() + '-' + crypto.randomBytes(4).toString('hex');
  const record = {
    schema: PLAN_SCHEMA,
    kind: 'transit-refresh',
    id,
    environment: env,
    transitName: tRecord.name,
    transitSource: { file: tRecord.source, hash: snap.hash, identity: snap.identity },
    profileBeforeHash,
    finalNodeHash: cfg.hash(JSON.stringify(finalNode)),
    nodeBytes,
    next,
    previewExpiresAt: Date.now() + 1800000
  };
  cfg.writeJSON(path.join(cfg.envDir(env), 'engine-plans', id + '.json'), record);
  const addressChanged = beforeTransit.server !== afterTransit.server || beforeTransit.port !== afterTransit.port;
  const changed = JSON.stringify(beforeTransit) !== JSON.stringify(afterTransit) || snap.hash !== tRecord.hash;
  return {
    schema: 1,
    id,
    environment: env,
    transitName: tRecord.name,
    finalNode: c.expectedNode,
    expectedCountry: c.expectedCountry,
    interfaceName: c.engine.interfaceName,
    changed,
    addressChanged,
    endpoint: ep ? { ...ep } : null,
    expiresAt: ep ? Math.min(record.previewExpiresAt, ep.resolvedAt + endpoint.MAX_AGE) : record.previewExpiresAt,
    changes: [
      addressChanged ? `更新中转「${tRecord.name}」的入口地址（最终出口 ${c.expectedNode} 不变）` : `刷新中转「${tRecord.name}」的来源记录（最终出口 ${c.expectedNode} 不变）`,
      '重启后台保护并重新验证最终出口 IP 与国家'
    ],
    finalExitUnchanged: true,
    accountChanged: false,
    systemNetworkModified: false,
    clashModified: false
  };
}

function apply(env, id, deps = {}) {
  return require('./environment-sessions.cjs').withLock(() => {
    const release = require('./data-access.cjs').acquire({ name: cfg.name(env) }, { shared: true });
    try { return applyLocked(env, id, deps); } finally { release(); }
  });
}

function applyLocked(env, id, deps = {}) {
  const pe = require('./private-engine.cjs');
  const route = require('./private-route.cjs');
  cfg.name(env);
  require('./environments.cjs').assertUsable(env);
  if (!/^\d+-[a-f0-9]{8}$/.test(id || '')) throw Error('请先生成中转刷新预览');
  const file = path.join(cfg.envDir(env), 'engine-plans', id + '.json');
  const s = fs.lstatSync(file);
  if (s.isSymbolicLink() || !s.isFile() || (require('./platform/posix.cjs').mode(s) & 0o077)) throw Error('中转刷新预览文件权限异常');
  const p = cfg.readJSON(file);
  if (p.kind !== 'transit-refresh' || p.environment !== env) throw Error('预览记录不是当前环境的中转刷新');
  if (p.schema !== PLAN_SCHEMA) throw Error('中转刷新预览需要重新核对，请重新预览');
  if (!Number.isSafeInteger(p.previewExpiresAt) || Date.now() >= p.previewExpiresAt) throw Error('中转刷新预览已过期，请重新预览');

  const snaps = Array.isArray(p.transitSources) && p.transitSources.length ? p.transitSources : [p.transitSource];
  for (const snapRec of snaps) {
    const fresh = pe.readSourceSnapshot(snapRec.file);
    if (fresh.hash !== snapRec.hash || JSON.stringify(fresh.identity) !== JSON.stringify(snapRec.identity)) {
      throw Error('中转来源在预览后发生变化，请重新预览');
    }
  }
  if (route.isPool(p.next.engine?.transit)) {
    for (const m of p.next.engine.transit.members) {
      if (m.endpoint && Date.now() - m.endpoint.resolvedAt > endpoint.MAX_AGE) throw Error('中转地址解析已超过 10 分钟，请重新预览');
    }
  } else {
    const ep = p.next.engine?.transit?.endpoint;
    if (ep && Date.now() - ep.resolvedAt > endpoint.MAX_AGE) throw Error('中转地址解析已超过 10 分钟，请重新预览');
  }

  const target = path.join(cfg.envDir(env), 'managed.json');
  if (cfg.hash(fs.readFileSync(target)) !== p.profileBeforeHash) throw Error('环境配置在预览后发生变化，请重新预览');
  const c = cfg.load(env);
  if (route.isPool(c.engine.transit) &&
      !require('./transit-runtime.cjs').unchanged(c, p.transitRevision ? {hash:p.transitRevision} : null)) {
    throw Error('中转池已自动更新，请重新预览');
  }
  const currentStored = route.read(c);
  const proposed = YAML.parse(p.nodeBytes);
  if (cfg.hash(p.nodeBytes) !== p.next.engine.nodeHash) throw Error('中转预览内容校验失败');
  if (cfg.hash(JSON.stringify(proposed?.proxies?.[0])) !== p.finalNodeHash || JSON.stringify(proposed.proxies[0]) !== JSON.stringify(currentStored.proxies[0])) {
    throw Error('中转刷新拒绝修改最终出口节点');
  }
  // The refresh may only change the transit record and node hash; everything else in the
  // profile must be exactly what is on disk now.
  const expected = cfg.validate({ ...c, engine: { ...c.engine, nodeHash: p.next.engine.nodeHash, transit: p.next.engine.transit } });
  if (!require('node:util').isDeepStrictEqual(JSON.parse(JSON.stringify(expected)), JSON.parse(JSON.stringify(p.next)))) {
    throw Error('中转刷新拒绝修改环境的其他设置，请重新预览');
  }
  route.validateStored(p.next, proposed);
  if (route.isPool(p.next.engine.transit)) {
    const beforeMap = new Map((currentStored.transitPool || []).map(x => [x.name, x]));
    for (const n of proposed.transitPool) {
      const prev = beforeMap.get(n.name);
      if (prev) assertNoSecurityDowngrade(prev, n);
    }
  } else {
    assertNoSecurityDowngrade(currentStored.transit, proposed.transit);
  }
  cfg.validate(p.next);
  require('./vscode.cjs').ensureStopped(c);
  require('./browser.cjs').ensureStopped(c);
  if (require('./deploy.cjs').serviceLoaded(env)) throw Error('请先停止原后台保护');
  const envSessions = require('./environment-sessions.cjs');
  const observed = (deps.sessions || envSessions.inspect)(env);
  if (envSessions.hasNonCliBlocker(observed, { allowContainerSessions: true })) {
    throw Error('请先停止后台保护，并退出仍在运行的专用窗口（仍在运行：' + envSessions.nonCliBlockerReasons(observed, { allowContainerSessions: true }) + '）');
  }
  const deploy = require('./deploy.cjs');
  const profileWrite = deploy.target(target, JSON.stringify(p.next, null, 2) + '\n', 'profile');
  if (profileWrite.beforeHash !== p.profileBeforeHash) throw Error('环境配置在预览后发生变化，请重新预览');
  const res = deploy.apply({
    schema: 1,
    environment: env,
    operations: [
      deploy.target(p.next.engine.nodeFile, p.nodeBytes, 'file'),
      profileWrite
    ]
  });
  return { ...res, environment: env, transitName: p.transitName, finalExitUnchanged: true, requiresRestart: true, systemNetworkModified: false, clashModified: false };
}

async function recoveryCandidate(c, deps = {}) {
  if (!require('./private-route.cjs').isPool(c.engine?.transit)) return null;
  const profileFile = path.join(cfg.envDir(c.name), 'managed.json');
  const before = cfg.hash(fs.readFileSync(profileFile));
  if (cfg.fingerprint(cfg.load(c.name)) !== cfg.fingerprint(c)) throw Error('当前环境配置已改变');
  return planPool(c, { acknowledgeEndpointDNS: true }, { ...deps, runtimeCandidate: true }, before);
}

module.exports = { readPolicy, setPolicy, plan, apply, recoveryCandidate, assertNoSecurityDowngrade };
