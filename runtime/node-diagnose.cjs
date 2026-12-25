'use strict';
// Stepwise node connection failure error codes for the built-in private engine.
//
// Classification rules and rule ordering are ported from Claude Cage's
// internal/managedproxy/dial_failure.go (MIT, commit 1e67196ade5c015f10bd75ecf5ded556dbeee9cd,
// see THIRD_PARTY_NOTICES.md). Only fixed enum codes, stages, causes and hop
// roles are ever persisted: raw core log lines, node names, IPs, domains and
// secrets are never stored.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const cfg = require('./config.cjs');
const io = require('./local-data-fs.cjs');

const MAX_AGE_MS = 10 * 60 * 1000;
const diagnosisFile = c => path.join(cfg.envDir(c.name), 'private-engine', 'last-dial-failure.json');

const CODES = Object.freeze({
  'node.bind.interface-missing': {
    stage: 'bind', cause: 'interface-missing',
    title: '绑定的物理网卡不存在或已断开',
    suggestion: '请检查当前 Wi-Fi 或有线网卡是否已连接，或在节点配置中重新选择物理网卡。'
  },
  'node.bind.address-unavailable': {
    stage: 'bind', cause: 'address-unavailable',
    title: '绑定网卡的本机地址不可用',
    suggestion: '网卡 IP 可能刚切换或地址尚未就绪，稍等网络稳定后重新检查连接。'
  },
  'node.bind.refused': {
    stage: 'bind', cause: 'refused',
    title: '绑定物理网卡出站被系统拒绝',
    suggestion: '请检查防火墙、网络过滤软件或当前网卡路由状态后重试。'
  },
  'node.resolve.not-found': {
    stage: 'resolve', cause: 'not-found',
    title: '节点域名无法解析（无 DNS 记录）',
    suggestion: '节点域名可能已过期或变更，请刷新订阅或重新预览节点地址。'
  },
  'node.resolve.unavailable': {
    stage: 'resolve', cause: 'unavailable',
    title: '节点域名解析服务不可用',
    suggestion: '当前物理网络无法访问节点解析器，请检查本机网络或稍后重新预览节点。'
  },
  'node.connect.refused': {
    stage: 'connect', cause: 'refused',
    title: '节点端口主动拒绝连接',
    suggestion: '节点服务器可能未运行、端口已更改或该入口已停用，请核对节点端口或更换节点。'
  },
  'node.connect.unreachable': {
    stage: 'connect', cause: 'unreachable',
    title: '到节点的网络路由不可达',
    suggestion: '当前物理网络无法路由到该节点地址，请检查网络连通性或尝试重新预览入口地址。'
  },
  'node.connect.timeout': {
    stage: 'connect', cause: 'timeout',
    title: '连接节点端口超时',
    suggestion: '节点入口可能被阻断、掉线或响应过慢，请重新预览节点入口或更换节点/中转。'
  },
  'node.connect.reset': {
    stage: 'connect', cause: 'reset',
    title: '连接节点时被对端或中间网络重置',
    suggestion: '连接在建立阶段被重置（RST），请检查节点入口是否被干扰或更换节点/中转。'
  },
  'node.handshake.http-302': {
    stage: 'handshake', cause: 'http-302',
    title: '节点握手收到 HTTP 302 重定向',
    suggestion: '节点入口可能返回了跳转页、被局域网门户劫持或端口/路径配置有误。'
  },
  'node.handshake.host-key': {
    stage: 'handshake', cause: 'host-key',
    title: 'SSH 节点主机密钥校验失败',
    suggestion: '服务器 SSH host-key 与配置不匹配或缺少共同算法，请核对 SSH 节点公钥指纹。'
  },
  'node.handshake.reality': {
    stage: 'handshake', cause: 'reality',
    title: 'REALITY 握手认证失败',
    suggestion: '请检查节点的 public-key、short-id、servername(SNI) 和时钟偏差是否正确。'
  },
  'node.handshake.ech': {
    stage: 'handshake', cause: 'ech',
    title: 'TLS ECH 扩展握手失败',
    suggestion: '服务器拒绝了 Encrypted Client Hello 或 ECH 配置无效，请核对节点 TLS/ECH 参数。'
  },
  'node.handshake.certificate': {
    stage: 'handshake', cause: 'certificate',
    title: '节点服务器 TLS 证书校验失败',
    suggestion: '节点证书链不受信任、已过期或域名不匹配；若确认是自签节点，可在连接页核对后再决定是否信任。'
  },
  'node.handshake.not-tls': {
    stage: 'handshake', cause: 'not-tls',
    title: '节点端口返回的不是 TLS 握手数据',
    suggestion: '端口可能不是 TLS 服务、协议类型不匹配或被中间网络返回了非 TLS 内容。'
  },
  'node.handshake.rejected': {
    stage: 'handshake', cause: 'rejected',
    title: '节点身份认证被拒绝',
    suggestion: '请检查节点的密码、UUID、私钥或加密方式是否与服务端一致，或刷新订阅。'
  },
  'node.handshake.tls': {
    stage: 'handshake', cause: 'tls',
    title: '节点 TLS 握手失败',
    suggestion: '请检查节点的 SNI、ALPN、TLS 版本或端口是否与服务端配置一致。'
  },
  'node.handshake.timeout': {
    stage: 'handshake', cause: 'timeout',
    title: '节点协议握手超时',
    suggestion: '端口已连通但握手未在时限内完成，常见于上游链路拥塞、被限速或后端故障。'
  },
  'node.handshake.session-closed': {
    stage: 'handshake', cause: 'session-closed',
    title: '建立代理会话时连接被提前关闭',
    suggestion: '节点或中转在创建会话时断开连接，可能是认证不匹配或两跳链路后端不可达。'
  },
  'node.handshake.closed': {
    stage: 'handshake', cause: 'closed',
    title: '节点握手过程中对端断开连接（EOF）',
    suggestion: '对端在握手未完成时主动关闭连接，请检查协议参数、密钥或中转后段状态。'
  },
  'node.forward.closed': {
    stage: 'forward', cause: 'closed',
    title: '已连上节点外层端口，但经节点转发测试连接被关闭',
    suggestion: '外层节点 TCP 端口可达，但无法经由节点完成出口测试；请检查密码/协议配置、后段出口 VPS 或服务端日志。'
  }
});

const DIAL_FAILURE_LINE = /\[(TCP|UDP)\] dial (\S+).*? error: (.*)$/;
const DIAL_FAILURE_ENDPOINT = /^(\S+) connect error:\s*/;
const PEER_LOOKUP = /^resolve endpoint domain(?: for peer [0-9]+)?:/i;
const REALITY_FAILURE = /\breality\b[\s:]*(?:authentication|auth|verification)\s+failed/i;

// Exact rule ordering from Claude Cage dial_failure.go:
// host-key MUST precede ech and closed (base64 host keys can contain ECH/EOF).
const RULES = [
  { pattern: /^(?:can not connect remote err code|unexpected status): 302\b/i, stage: 'handshake', cause: 'http-302' },
  { pattern: /\b(?:host key mismatch|host key verification failed|no common algorithm for host key)\b/i, stage: 'handshake', cause: 'host-key' },
  { pattern: REALITY_FAILURE, stage: 'handshake', cause: 'reality' },
  { pattern: /EncryptedClientHello|\bECH\b/, stage: 'handshake', cause: 'ech' },

  { pattern: /couldn't find ip|no such host/i, stage: 'resolve', cause: 'not-found' },
  { pattern: /dns resolve failed|all DNS requests failed/i, stage: 'resolve', cause: 'unavailable' },
  { pattern: PEER_LOOKUP, stage: 'resolve', cause: 'unavailable' },

  { pattern: /no such device|interface not found|no such network interface|addr not found/i, stage: 'bind', cause: 'interface-missing' },
  { pattern: /can(?:no|')t assign requested address/i, stage: 'bind', cause: 'address-unavailable' },
  { pattern: /\bbind: /, stage: 'bind', cause: 'refused' },

  { pattern: /connection refused|actively refused|积极拒绝/i, stage: 'connect', cause: 'refused' },
  { pattern: /network is unreachable|no route to host|unreachable network|unreachable host|无法连接的网络|无法连接的主机/i, stage: 'connect', cause: 'unreachable' },
  { pattern: /i\/o timeout|operation timed out|did not properly respond|没有正确答复/i, stage: 'connect', cause: 'timeout' },
  { pattern: /connection reset|forcibly closed|强迫关闭/i, stage: 'connect', cause: 'reset' },

  { pattern: /x509: |failed to verify certificate|bad certificate/i, stage: 'handshake', cause: 'certificate' },
  { pattern: /first record does not look like a TLS handshake/i, stage: 'handshake', cause: 'not-tls' },
  { pattern: /authentication failed|auth failed|unauthorized/i, stage: 'handshake', cause: 'rejected' },
  { pattern: /\btls: |remote error: /i, stage: 'handshake', cause: 'tls' },
  { pattern: /context deadline exceeded/i, stage: 'handshake', cause: 'timeout' },
  { pattern: /failed to create session: (?:use of closed network connection|EOF|write tcp .*: broken pipe)\b/i, stage: 'handshake', cause: 'session-closed' },
  { pattern: /\bEOF\b/, stage: 'handshake', cause: 'closed' }
];

function splitHostPort(endpoint) {
  if (typeof endpoint !== 'string' || !endpoint) return null;
  if (endpoint.startsWith('[')) {
    const end = endpoint.indexOf(']:');
    if (end < 0) return null;
    return { host: endpoint.slice(1, end), port: endpoint.slice(end + 2) };
  }
  const idx = endpoint.lastIndexOf(':');
  if (idx <= 0 || endpoint.indexOf(':') !== idx) return null;
  return { host: endpoint.slice(0, idx), port: endpoint.slice(idx + 1) };
}

function isDomainEndpoint(endpoint) {
  const sp = splitHostPort(endpoint);
  if (!sp || !sp.host) return false;
  return net.isIP(sp.host) === 0;
}

function formatEndpoint(host, port) {
  const h = String(host || '').trim().replace(/^\[|\]$/g, '');
  if (!h || !port) return '';
  return h.includes(':') ? `[${h}]:${port}` : `${h}:${port}`;
}

function hopEndpoints(node, origin) {
  const out = [];
  const push = (h, p) => { const e = formatEndpoint(h, p); if (e && !out.includes(e)) out.push(e); };
  if (node?.server && node?.port) push(node.server, node.port);
  if (origin?.endpoint?.host && node?.port) push(origin.endpoint.host, node.port);
  if (origin?.endpoint?.ip && node?.port) push(origin.endpoint.ip, node.port);
  return out;
}

function routeInfo(c) {
  if (!c?.engine) return { hops: [], hysteriaTCP: {}, directAnyTLS: '', groupName: c?.routeRoot || '' };
  try {
    const pe = require('./private-engine.cjs');
    const pr = require('./private-route.cjs');
    const finalNode = pe.assertSource(c);
    const outerNode = pr.outer(c);
    const groupName = c.routeRoot || '';
    const hysteriaTCP = {};
    let directAnyTLS = '';
    const hops = [];
    if (c.engine.transit) {
      const transitHops = pr.outerHops(c);
      const transitEps = [];
      for (const h of transitHops) {
        const eps = hopEndpoints(h, c.engine.transit.members?.find(m => m.name === h.name) || c.engine.transit);
        for (const e of eps) if (!transitEps.includes(e)) transitEps.push(e);
        if (h?.type === 'hysteria2' && eps.length) hysteriaTCP[h.name] = eps[0];
      }
      const exitEp = hopEndpoints(finalNode, c.engine.origin);
      hops.push(transitEps, exitEp);
    } else {
      const singleEp = hopEndpoints(finalNode, c.engine.origin);
      hops.push(singleEp);
      if (finalNode?.type === 'hysteria2' && singleEp.length) {
        hysteriaTCP[finalNode.name] = singleEp[0];
        if (groupName) hysteriaTCP[groupName] = singleEp[0];
      }
      if (finalNode?.type === 'anytls' && singleEp.length) directAnyTLS = singleEp[0];
    }
    return { hops, hysteriaTCP, directAnyTLS, groupName };
  } catch {
    return { hops: [], hysteriaTCP: {}, directAnyTLS: '', groupName: c?.routeRoot || '' };
  }
}

function attributeHop(route, endpoint) {
  if (!endpoint || !Array.isArray(route?.hops) || !route.hops.length) return 'unknown';
  const target = endpoint.toLowerCase();
  let matchedIndex = -1;
  let matches = 0;
  for (let i = 0; i < route.hops.length; i++) {
    if ((route.hops[i] || []).some(e => e.toLowerCase() === target)) {
      matchedIndex = i;
      matches++;
    }
  }
  if (matches !== 1) return 'unknown';
  if (route.hops.length === 1) return 'single';
  return matchedIndex === route.hops.length - 1 ? 'exit' : 'transit';
}

function classifyLine(line, route = {}) {
  const text = String(line || '');
  let cause = text;
  let endpoint = '';
  let tcpPeer = '';
  let readingSession = false;
  const m = DIAL_FAILURE_LINE.exec(text);
  if (m) {
    cause = m[3];
    for (;;) {
      const w = DIAL_FAILURE_ENDPOINT.exec(cause);
      if (!w) break;
      endpoint = w[1];
      cause = cause.slice(w[0].length);
    }
    if (m[1] === 'TCP') {
      tcpPeer = (route.hysteriaTCP && route.hysteriaTCP[m[2]]) || '';
      readingSession = endpoint === '' && Boolean(route.groupName) && m[2] === route.groupName && cause.startsWith('failed to create session: read tcp ');
    }
  } else if (!REALITY_FAILURE.test(text)) {
    return null;
  }

  for (const rule of RULES) {
    if (!rule.pattern.test(cause)) continue;
    if (rule.stage === 'resolve' && !endpoint) endpoint = tcpPeer;
    if (readingSession && rule.stage === 'connect' && rule.cause === 'reset') endpoint = route.directAnyTLS || '';
    const domainServer = isDomainEndpoint(endpoint);
    if (rule.stage === 'resolve' && PEER_LOOKUP.test(cause)) {
      const code = `node.${rule.stage}.${rule.cause}`;
      return { code, stage: rule.stage, cause: rule.cause, hop: 'unknown', domainServer: true };
    }
    if (rule.stage === 'resolve' && !domainServer) {
      // Do not misclassify a website DNS lookup through the tunnel as a node failure.
      return null;
    }
    const code = `node.${rule.stage}.${rule.cause}`;
    const hop = attributeHop(route, endpoint);
    return { code, stage: rule.stage, cause: rule.cause, hop, domainServer };
  }
  return null;
}

function writeDiagnosis(c, entry) {
  const file = diagnosisFile(c);
  io.mkdir(path.dirname(file));
  io.safe(file);
  const payload = {
    schema: 1,
    profileHash: cfg.fingerprint(c),
    enginePid: Number.isSafeInteger(entry.enginePid) ? entry.enginePid : null,
    code: entry.code,
    stage: entry.stage,
    cause: entry.cause,
    hop: ['transit', 'exit', 'single', 'unknown'].includes(entry.hop) ? entry.hop : 'unknown',
    domainServer: Boolean(entry.domainServer),
    observedAt: entry.observedAt || new Date().toISOString()
  };
  io.write(file, payload);
  return payload;
}

function recordInferred(c, code, hop = 'unknown', opts = {}) {
  const meta = CODES[code];
  if (!meta) throw Error('Unknown node diagnosis code: ' + code);
  return writeDiagnosis(c, {
    code,
    stage: meta.stage,
    cause: meta.cause,
    hop,
    domainServer: false,
    enginePid: opts.enginePid ?? null,
    observedAt: opts.observedAt || new Date().toISOString()
  });
}

function clear(c) {
  const file = diagnosisFile(c);
  try {
    if (fs.existsSync(file)) {
      io.safe(file);
      fs.unlinkSync(file);
    }
  } catch {}
}

function read(c, opts = {}) {
  const file = diagnosisFile(c);
  if (!fs.existsSync(file)) return null;
  try {
    io.safe(file);
    const st = fs.lstatSync(file);
    if (!st.isFile() || (require('./platform/posix.cjs').mode(st) & 0o077) || st.size > 4096) return null;
    const r = cfg.readJSON(file);
    if (!r || r.schema !== 1 || r.profileHash !== cfg.fingerprint(c)) return null;
    const meta = CODES[r.code];
    if (!meta) return null;
    const ts = Date.parse(r.observedAt);
    const now = opts.now ?? Date.now();
    const maxAgeMs = opts.maxAgeMs ?? MAX_AGE_MS;
    if (!Number.isFinite(ts) || now - ts > maxAgeMs || ts - now > 60000) return null;
    return {
      code: r.code,
      stage: meta.stage,
      cause: meta.cause,
      hop: ['transit', 'exit', 'single', 'unknown'].includes(r.hop) ? r.hop : 'unknown',
      domainServer: Boolean(r.domainServer),
      observedAt: r.observedAt,
      title: meta.title,
      suggestion: meta.suggestion
    };
  } catch {
    return null;
  }
}

function hopLabel(hop) {
  if (hop === 'transit') return '中转节点';
  if (hop === 'exit') return '出口节点';
  if (hop === 'single') return '节点';
  return '节点链路';
}

function formatFailure(diag) {
  if (!diag || !CODES[diag.code]) return '';
  const meta = CODES[diag.code];
  const prefix = hopLabel(diag.hop);
  return `[${diag.code}] ${prefix}${meta.title}。${meta.suggestion}`;
}

function watcher(c, opts = {}) {
  const route = opts.route || routeInfo(c);
  let closed = false;
  let lastKey = '';
  let lastAt = 0;
  return {
    close() { closed = true; },
    observe(line) {
      if (closed) return null;
      const classified = classifyLine(line, route);
      if (!classified) return null;
      const now = Date.now();
      const key = `${classified.code}|${classified.hop}`;
      if (key === lastKey && now - lastAt < 1000) return classified;
      lastKey = key;
      lastAt = now;
      const enginePid = typeof opts.getPid === 'function' ? opts.getPid() : opts.pid;
      try {
        writeDiagnosis(c, { ...classified, enginePid, observedAt: new Date(now).toISOString() });
      } catch {}
      return classified;
    }
  };
}

module.exports = {
  CODES,
  MAX_AGE_MS,
  routeInfo,
  classifyLine,
  recordInferred,
  clear,
  read,
  formatFailure,
  watcher
};
