'use strict';
// Controlled developer download acceleration for audited public hosts.
// Default OFF. Supports:
// - via 'transit': two-hop private-engine only; forwards through the authenticated
//   cac-<env>-dev listener onto the first-hop transit node.
// - via 'host': single-hop direct VPS or two-hop private-engine; Guard dials
//   directly on the host's ordinary network (picked up by daily Clash TUN if on),
//   with strict exact-host allowlist, port 443 only, and SSRF IP filtering.
// Every Claude, Anthropic, OAuth, region and unknown host stays strictly locked
// on the final exit VPS.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const dns = require('node:dns');
const net = require('node:net');

const CATEGORIES = Object.freeze({
  github: Object.freeze({
    id: 'github',
    label: 'GitHub 代码与 Release 下载',
    detail: 'github.com、api.github.com、codeload.github.com、objects.githubusercontent.com 等',
    hosts: Object.freeze([
      'github.com',
      'api.github.com',
      'codeload.github.com',
      'objects.githubusercontent.com',
      'release-assets.githubusercontent.com',
      'raw.githubusercontent.com',
      'uploads.github.com'
    ])
  }),
  packages: Object.freeze({
    id: 'packages',
    label: 'npm / PyPI / Cargo / Go 包仓库',
    detail: 'registry.npmjs.org、pypi.org、files.pythonhosted.org、crates.io、proxy.golang.org 等',
    hosts: Object.freeze([
      'registry.npmjs.org',
      'pypi.org',
      'files.pythonhosted.org',
      'crates.io',
      'static.crates.io',
      'index.crates.io',
      'proxy.golang.org',
      'sum.golang.org'
    ])
  })
});

const VIAS = Object.freeze(['transit', 'host']);
const PROTECTED_DOMAINS = ['anthropic.com', 'claude.ai', 'claude.com', 'cloudflare.com', 'ipwho.is', 'ipapi.co', 'ip.sb', 'ipwhois.app', 'geojs.io', 'ipify.org', 'icanhazip.com', 'ifconfig.me', 'checkip.amazonaws.com'];

function isProtectedHost(host) {
  const h = String(host || '').toLowerCase();
  return PROTECTED_DOMAINS.some(d => h === d || h.endsWith('.' + d));
}

function viaOf(c) {
  const dev = c?.engine?.devAcceleration;
  if (!dev || typeof dev !== 'object') return null;
  if (dev.via !== undefined) return dev.via;
  return 'transit';
}

// The transit listener forwards any destination through the transit, so only
// Guard may use it. It always requires credentials the Claude sandbox cannot read:
// - with engine access authentication (accessPolicy private-v1, personal core)
//   it reuses that per-start inlet credential;
// - otherwise (the commercial upstream core) a separate per-start credential in
//   private-engine/dev-access.json, 0600, rotated on every engine start.
const accessEnabled = c => require('./engine-access.cjs').enabled(c);
const credentialFile = c => path.join(require('./config.cjs').envDir(c.name), 'private-engine', 'dev-access.json');

function safeCredentialDirectory(c) {
  const dir = path.dirname(credentialFile(c)), d = fs.lstatSync(dir);
  if (!d.isDirectory() || d.isSymbolicLink() || (require('./platform/posix.cjs').mode(d) & 0o077) || (process.getuid && d.uid !== require('./platform/posix.cjs').uid())) {
    throw Error('开发加速授权目录权限异常');
  }
}

function readCredentialFile(c) {
  safeCredentialDirectory(c);
  let fd;
  try {
    fd = fs.openSync(credentialFile(c), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || (require('./platform/posix.cjs').mode(st) & 0o077) || st.size > 4096 || (process.getuid && st.uid !== require('./platform/posix.cjs').uid())) throw Error();
    return JSON.parse(fs.readFileSync(fd));
  } catch {
    throw Error('开发加速授权记录无法安全读取，请停止保护后重新启动');
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function enabled(c) {
  const dev = c?.engine?.devAcceleration;
  if (!c?.engine || (c.engine.kind && c.engine.kind !== 'private-mihomo') || !dev?.categories?.length) return false;
  const via = viaOf(c);
  if (via === 'transit') return Boolean(c.engine.transit);
  return via === 'host';
}

function usesTransit(c) {
  return enabled(c) && viaOf(c) === 'transit';
}

function beginCredentials(c) {
  if (!usesTransit(c) || accessEnabled(c)) return;
  const cfg = require('./config.cjs');
  safeCredentialDirectory(c);
  cfg.writeJSON(credentialFile(c), {
    schema: 1,
    environment: c.name,
    profileHash: cfg.fingerprint(c),
    password: crypto.randomBytes(32).toString('hex')
  });
  credentials(c);
}

function credentials(c) {
  if (!usesTransit(c)) return undefined;
  if (accessEnabled(c)) return require('./engine-access.cjs').proxyCredentials(c);
  const cfg = require('./config.cjs'), r = readCredentialFile(c);
  if (r?.schema !== 1 || r.environment !== c.name || r.profileHash !== cfg.fingerprint(c) || !/^[a-f0-9]{64}$/.test(r.password || '')) {
    throw Error('开发加速授权与当前环境不匹配，请停止保护后重新启动');
  }
  return { username: 'cccare-dev', password: r.password };
}

function validate(c) {
  const dev = c?.engine?.devAcceleration;
  if (dev === undefined) return null;
  if (c?.engine?.kind !== 'private-mihomo') throw Error('开发下载加速仅支持内置专用代理环境');
  if (!dev || typeof dev !== 'object' || Array.isArray(dev) || Object.keys(dev).some(k => !['categories', 'via', 'port'].includes(k))) {
    throw Error('开发下载加速配置格式无效');
  }
  const via = dev.via === undefined ? 'transit' : dev.via;
  if (!VIAS.includes(via)) throw Error('开发下载加速通道无效');
  // Windows has no sandbox that keeps Claude away from a local listener or its
  // credential file, so the transit listener would be a bypass of the final
  // exit for any program of the same user. Only Guard's own host dial is used.
  if (via === 'transit' && process.platform === 'win32') throw Error('Windows 版的开发下载加速只支持「本机网络」通道');
  if (!Array.isArray(dev.categories) || !dev.categories.length) {
    throw Error('开发下载加速需要至少启用一个受控域名类别');
  }
  const seen = new Set();
  for (const id of dev.categories) {
    if (typeof id !== 'string' || !Object.hasOwn(CATEGORIES, id) || seen.has(id)) {
      throw Error('开发下载加速包含无效或重复的类别');
    }
    seen.add(id);
  }
  if (via === 'transit') {
    if (!c.engine?.transit) throw Error('开发下载中转单跳加速仅支持两跳中转模式');
    if (!Number.isInteger(dev.port) || dev.port < 1024 || dev.port > 65535) throw Error('开发下载加速端口无效');
    const ownPorts = [c.guardPort, Number(new URL(c.upstream).port), c.engine.dnsPort];
    if (ownPorts.includes(dev.port)) throw Error('开发下载加速端口与当前环境端口冲突');
  } else if (dev.port !== undefined) {
    throw Error('系统网络加速模式无需本地加速端口');
  }
  return dev;
}

function allowedHosts(c) {
  if (!enabled(c)) return new Set();
  const set = new Set();
  for (const id of c.engine.devAcceleration.categories) {
    const cat = CATEGORIES[id];
    if (!cat) continue;
    for (const host of cat.hosts) if (!isProtectedHost(host)) set.add(host);
  }
  return set;
}

function match(c, host) {
  if (!enabled(c)) return null;
  const h = String(host || '').toLowerCase();
  if (!h || isProtectedHost(h)) return null;
  if (!allowedHosts(c).has(h)) return null;
  const via = viaOf(c);
  if (via === 'host') {
    return { mode: 'host', host: h };
  }
  const pr = require('./private-route.cjs');
  const target = pr.dialerName(c);
  return {
    mode: 'transit',
    upstream: 'http://127.0.0.1:' + c.engine.devAcceleration.port,
    inboundName: 'cac-' + c.name + '-dev',
    route: [target],
    isPool: pr.isPool(c.engine.transit)
  };
}

// SSRF / local-subnet guard for host-network pass-through:
// Refuses loopback, RFC1918 LAN, link-local/metadata, CGNAT, multicast and
// reserved ranges, while allowing normal public IPs AND 198.18.0.0/15 (the
// standard Clash/Mihomo TUN Fake-IP pool).
function isAllowedHostTargetIP(ip) {
  const family = net.isIP(ip);
  if (family === 4) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false;
    const [a, b, c] = parts;
    if (a === 198 && (b === 18 || b === 19)) return true; // Clash TUN Fake-IP pool (198.18.0.0/15)
    if (a === 0 || a === 10 || a === 127) return false;
    if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT / Tailscale
    if (a === 169 && b === 254) return false; // link-local / metadata
    if (a === 172 && b >= 16 && b <= 31) return false; // RFC 1918
    if (a === 192 && b === 168) return false; // RFC 1918
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
    if (a === 198 && b === 51 && c === 100) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    if (a >= 224) return false; // multicast / reserved / broadcast
    return true;
  }
  if (family === 6) {
    const lower = ip.toLowerCase();
    if (lower.includes('.')) return false; // reject IPv4-mapped IPv6
    // Allow only global unicast IPv6 (2000::/3).
    return /^[23][0-9a-f]{3}:/.test(lower);
  }
  return false;
}

async function dialHostDirect(host, port, timeoutMs = 5000, deps = {}) {
  const h = String(host || '').toLowerCase();
  if (port !== 443 || !h || net.isIP(h) || isProtectedHost(h)) {
    throw Object.assign(Error('Refused host-network target'), { code: 'CC_DEV_HOST_TARGET_REFUSED' });
  }
  const lookup = deps.lookup || ((name, opts) => dns.promises.lookup(name, opts));
  let records;
  let lookupTimer;
  try {
    records = await Promise.race([
      lookup(h, { all: true, verbatim: true }),
      new Promise((_, reject) => {
        lookupTimer = setTimeout(() => reject(Object.assign(Error('Host DNS lookup timeout'), { code: 'CC_DEV_HOST_TIMEOUT' })), timeoutMs);
      })
    ]);
  } finally {
    clearTimeout(lookupTimer);
  }
  if (!Array.isArray(records) || !records.length) {
    throw Object.assign(Error('Host DNS returned no address'), { code: 'CC_DEV_HOST_TARGET_REFUSED' });
  }
  if (records.some(r => !r?.address || !isAllowedHostTargetIP(r.address))) {
    throw Object.assign(Error('Host DNS resolved to a non-public or local address; refused'), { code: 'CC_DEV_HOST_TARGET_REFUSED' });
  }
  const chosen = records.find(r => r.family === 4) || records[0];
  const connect = deps.connect || net.connect;
  return await new Promise((resolve, reject) => {
    const socket = connect({ host: chosen.address, port, family: chosen.family });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(Object.assign(Error('Host-network connect timeout'), { code: 'CC_DEV_HOST_TIMEOUT' }));
    }, timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      socket.off('connect', onConnect);
      socket.off('error', onError);
    };
    const onConnect = () => {
      cleanup();
      socket.pause();
      resolve(socket);
    };
    const onError = err => {
      cleanup();
      socket.destroy();
      reject(err);
    };
    socket.once('connect', onConnect);
    socket.once('error', onError);
  });
}

function configure(c, config) {
  if (!usesTransit(c)) return config;
  const user = credentials(c);
  const listener = {
    name: 'cac-' + c.name + '-dev',
    type: 'http',
    listen: '127.0.0.1',
    port: c.engine.devAcceleration.port,
    proxy: require('./private-route.cjs').dialerName(c),
    users: [{ username: user.username, password: user.password }]
  };
  return { ...config, listeners: [...(config.listeners || []), listener] };
}

function status(c) {
  const isPrivate = c?.engine?.kind === 'private-mihomo';
  const hasTransit = Boolean(isPrivate && c.engine?.transit);
  const active = enabled(c) ? [...c.engine.devAcceleration.categories] : [];
  const currentVia = active.length ? viaOf(c) : (hasTransit ? 'transit' : 'host');
  return {
    schema: 1,
    environment: c.name,
    supported: isPrivate,
    hasTransit,
    availableVias: isPrivate ? (hasTransit ? ['transit', 'host'] : ['host']) : [],
    via: currentVia,
    enabled: active.length > 0,
    categories: active,
    port: usesTransit(c) ? c.engine.devAcceleration.port : null,
    catalog: Object.values(CATEGORIES).map(x => ({ id: x.id, label: x.label, detail: x.detail, hosts: [...x.hosts] }))
  };
}

function apply(input, deps = {}) {
  const cfg = require('./config.cjs'), pe = require('./private-engine.cjs');
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !['env', 'categories', 'via'].includes(k))) {
    throw Error('开发下载加速输入无效');
  }
  const env = cfg.name(input.env);
  if (!Array.isArray(input.categories)) throw Error('请提供有效的加速类别列表');
  const unique = [...new Set(input.categories.map(String))];
  for (const id of unique) if (!Object.hasOwn(CATEGORIES, id)) throw Error('不支持的加速类别：' + id);
  if (input.via !== undefined && !VIAS.includes(input.via)) throw Error('不支持的加速通道：' + input.via);

  return require('./environment-sessions.cjs').withLock(() => {
    const release = require('./data-access.cjs').acquire({ name: env }, { shared: true });
    try {
      require('./environments.cjs').assertUsable(env);
      const c = cfg.load(env);
      if (!pe.enabled(c)) throw Error('开发下载加速仅适用于内置专用代理环境');
      const via = input.via !== undefined ? input.via : (c.engine.transit ? 'transit' : 'host');
      if (unique.length && via === 'transit' && !c.engine.transit) {
        throw Error('当前为直连出口（无中转节点），请选择「系统网络／日常 Clash TUN」通道');
      }
      require('./vscode.cjs').ensureStopped(c);
      require('./browser.cjs').ensureStopped(c);
      if (require('./deploy.cjs').serviceLoaded(env)) throw Error('请先停止后台保护后再修改开发下载加速设置');
      const envSessions = require('./environment-sessions.cjs'), observed = (deps.sessions || envSessions.inspect)(env);
      if (envSessions.hasNonCliBlocker(observed, { allowContainerSessions: true })) throw Error('请先停止后台保护，并退出仍在运行的专用窗口（仍在运行：'+envSessions.nonCliBlockerReasons(observed, { allowContainerSessions: true })+'）');

      const nextEngine = { ...c.engine };
      if (unique.length) {
        if (via === 'transit') {
          const existingPort = c.engine.devAcceleration?.port;
          let port = existingPort;
          if (!port) {
            const used = new Set(cfg.profiles().flatMap(p => {
              let up = null;
              try { up = Number(new URL(p.upstream).port); } catch {}
              return [p.guardPort, up, p.engine?.dnsPort, p.engine?.devAcceleration?.port].filter(Number.isInteger);
            }));
            port = 19100;
            while (port < 65530 && used.has(port)) port++;
            if (port >= 65530) throw Error('没有可用的本地开发加速端口');
          }
          nextEngine.devAcceleration = { categories: unique, via: 'transit', port };
        } else {
          nextEngine.devAcceleration = { categories: unique, via: 'host' };
        }
      } else {
        delete nextEngine.devAcceleration;
      }

      const next = cfg.validate({ ...c, engine: nextEngine });
      const target = path.join(cfg.envDir(env), 'managed.json');
      const deploy = require('./deploy.cjs');
      const op = deploy.target(target, JSON.stringify(next, null, 2) + '\n', 'profile');
      const res = deploy.apply({ schema: 1, environment: env, operations: op.before === op.after ? [] : [op] });
      return {
        ...res,
        environment: env,
        devAcceleration: status(next),
        requiresRestart: true,
        systemNetworkModified: false,
        clashModified: false
      };
    } finally {
      release();
    }
  });
}

module.exports = {
  CATEGORIES,
  VIAS,
  isProtectedHost,
  isAllowedHostTargetIP,
  viaOf,
  validate,
  enabled,
  usesTransit,
  allowedHosts,
  match,
  dialHostDirect,
  configure,
  credentials,
  beginCredentials,
  credentialFile,
  status,
  apply
};
