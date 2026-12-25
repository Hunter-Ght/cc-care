'use strict';
// Per-environment manually added static proxy nodes (SOCKS5 / HTTP, e.g. ISP proxies
// pasted as IP:port:username:password). Each entry is stored in its own private
// directory (0700) with a 0600 Mihomo YAML file so adding or removing another entry
// never alters an existing entry's source hash. Credentials never leave the private
// YAML file: meta.json, desktop responses, and error messages omit username/password.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const cfg = require('./config.cjs');
const YAML = require('./dependencies.cjs')('yaml');
const policy = require('./node-policy.cjs');

const LIMIT = 64 * 1024;
const MAX_ENTRIES = 64;
const RESERVED_NAMES = /^(DIRECT|REJECT|PASS|GLOBAL|COMPATIBLE)$/i;
const AIRPORT_SCHEMES = new Set(['vless', 'vmess', 'trojan', 'ss', 'ssr', 'hysteria2', 'hy2', 'tuic', 'anytls', 'ssh']);

const fail = message => Error(message);
const base = env => path.join(cfg.envDir(cfg.name(env)), 'manual-nodes');

function validId(value) {
  if (!/^[a-f0-9]{24}$/.test(value || '')) throw fail('请选择本环境已保存的静态代理');
  return value;
}

const directory = (env, value) => path.join(base(env), validId(value));

function safePath(file) {
  let current = path.parse(file).root;
  for (const part of file.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    let s;
    try { s = fs.lstatSync(current); }
    catch (e) { if (e.code === 'ENOENT') continue; throw e; }
    if (s.isSymbolicLink()) throw fail('静态代理目录不能包含链接');
  }
}

function ensure(env, value) {
  require('./environments.cjs').assertUsable(cfg.name(env));
  const dir = value ? directory(env, value) : base(env);
  safePath(dir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const posix = require('./platform/posix.cjs');
  for (const file of [cfg.envDir(env), base(env), ...(value ? [dir] : [])]) {
    const s = fs.lstatSync(file);
    if (!s.isDirectory() || s.isSymbolicLink() || (process.getuid && s.uid !== posix.uid()) || (posix.mode(s) & 0o022)) {
      throw fail('静态代理目录归属或权限异常');
    }
  }
  return dir;
}

function readPrivate(file) {
  safePath(file);
  const posix = require('./platform/posix.cjs');
  const before = fs.lstatSync(file);
  if (!before.isFile() || before.nlink !== 1 || before.size > LIMIT || (posix.mode(before) & 0o077) || (process.getuid && before.uid !== posix.uid())) {
    throw fail('静态代理文件归属或权限异常');
  }
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const s = fs.fstatSync(fd);
    if (s.dev !== before.dev || s.ino !== before.ino) throw fail('静态代理文件正在变化，请重试');
    const bytes = fs.readFileSync(fd);
    if (bytes.length > LIMIT) throw fail('静态代理文件过大');
    return bytes;
  } finally {
    fs.closeSync(fd);
  }
}

function parsePort(raw) {
  if (!/^\d{1,5}$/.test(String(raw || ''))) return 0;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : 0;
}

function isValidHost(host) {
  if (!host || typeof host !== 'string') return false;
  const lower = host.toLowerCase();
  return net.isIP(lower) === 4 || policy.domain(lower);
}

function decodeURIComponentSafe(value, label) {
  try { return decodeURIComponent(value); }
  catch { throw fail(`静态代理${label}编码无效，请检查后重试`); }
}

function normalizeNodeName(rawName, fallback) {
  const candidate = (typeof rawName === 'string' && rawName.trim()) ? rawName.trim() : fallback;
  if (typeof candidate !== 'string' || !candidate || candidate.length > 80 || /[\x00-\x1f\x7f]|:\/\//.test(candidate)) {
    throw fail('请给静态代理起一个 1 至 80 字的名称，不要包含协议链接或换行');
  }
  if (RESERVED_NAMES.test(candidate)) {
    throw fail('节点名称不能使用系统保留名（DIRECT、REJECT、GLOBAL 等）');
  }
  return candidate;
}

// Never interpolate raw input, username, or password into thrown errors.
function parseStaticProxy(raw, { protocol = 'socks5', name = '' } = {}) {
  if (typeof raw !== 'string') throw fail('请粘贴静态代理地址（例如 IP:端口:账号:密码）');
  const trimmed = raw.trim();
  if (!trimmed || Buffer.byteLength(trimmed) > 2048 || /[\x00-\x1f\x7f]/.test(trimmed)) {
    throw fail('请粘贴单行有效的静态代理（例如 IP:端口:账号:密码），不要包含换行或控制字符');
  }
  if (protocol !== undefined && !['socks5', 'http', 'auto', ''].includes(protocol)) {
    throw fail('静态代理协议仅支持 SOCKS5 或 HTTP');
  }

  let type = protocol === 'http' ? 'http' : 'socks5';
  let server = '';
  let port = 0;
  let username = '';
  let password = '';
  let fragmentName = '';

  const schemeMatch = /^([a-z][a-z0-9+.-]*):\/\//i.exec(trimmed);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (scheme === 'https') {
      throw fail('检测到 https:// 前缀：IPRoyal 等商业 ISP 代理标注的 HTTP|HTTPS 指通过 HTTP CONNECT 代理 HTTPS 网站，并非代理端口自身启用 TLS。请改用 socks5://、http:// 或直接粘贴 IP:端口:账号:密码');
    }
    if (AIRPORT_SCHEMES.has(scheme)) {
      throw fail('这是节点分享链接，请使用「添加订阅…」或导入节点文件；此处用于添加静态代理（IP:端口:账号:密码）');
    }
    if (scheme === 'socks5' || scheme === 'socks5h') {
      type = 'socks5';
    } else if (scheme === 'http') {
      type = 'http';
    } else {
      throw fail('不支持的静态代理协议；仅支持 SOCKS5 和 HTTP（如 IP:端口:账号:密码、socks5:// 或 http://）');
    }

    let u;
    try {
      const normalized = scheme === 'socks5h' ? 'socks5://' + trimmed.slice(schemeMatch[0].length) : trimmed;
      u = new URL(normalized);
    } catch {
      throw fail('代理链接格式无效；示例：socks5://账号:密码@IP:端口 或 http://账号:密码@IP:端口');
    }
    if (u.search || (u.pathname && u.pathname !== '/')) {
      throw fail('静态代理链接不应包含路径或额外查询参数，请只保留主机、端口与账号密码');
    }
    if (!u.port) {
      throw fail('静态代理链接必须明确写出端口号（例如 12324 或 12323）');
    }
    server = u.hostname.toLowerCase();
    port = parsePort(u.port);
    if (!port) throw fail('静态代理端口无效（需为 1 至 65535）');
    username = u.username ? decodeURIComponentSafe(u.username, '账号') : '';
    password = u.password ? decodeURIComponentSafe(u.password, '密码') : '';
    if (password && !username) throw fail('代理缺少账号，请核对格式');
    if (u.hash && u.hash.length > 1) {
      fragmentName = decodeURIComponentSafe(u.hash.slice(1), '名称').trim();
    }
  } else {
    if (/\s/.test(trimmed)) {
      throw fail('代理地址不能包含空格或换行，请只粘贴单条静态代理');
    }
    // 1. Prefer host:port:username:password (IPRoyal default; password may contain ':' or '@')
    const p1 = /^([^:@/]+):(\d{1,5}):([^:]+):(.+)$/.exec(trimmed);
    if (p1 && isValidHost(p1[1]) && parsePort(p1[2])) {
      server = p1[1].toLowerCase();
      port = parsePort(p1[2]);
      username = p1[3];
      password = p1[4];
    } else {
      // 2. username:password@host:port (password may contain ':' or '@')
      const at = trimmed.lastIndexOf('@');
      let matched = false;
      if (at > 0) {
        const right = trimmed.slice(at + 1);
        const left = trimmed.slice(0, at);
        const hp = /^([^:@/]+):(\d{1,5})$/.exec(right);
        const colon = left.indexOf(':');
        if (hp && isValidHost(hp[1]) && parsePort(hp[2]) && colon > 0 && colon < left.length - 1) {
          server = hp[1].toLowerCase();
          port = parsePort(hp[2]);
          username = left.slice(0, colon);
          password = left.slice(colon + 1);
          matched = true;
        }
      }
      // 3. host:port without credentials
      if (!matched) {
        const p3 = /^([^:@/]+):(\d{1,5})$/.exec(trimmed);
        if (p3 && isValidHost(p3[1]) && parsePort(p3[2])) {
          server = p3[1].toLowerCase();
          port = parsePort(p3[2]);
          matched = true;
        }
      }
      if (!matched) {
        throw fail('无法识别代理格式；支持「IP:端口:账号:密码」「账号:密码@IP:端口」「socks5://账号:密码@IP:端口」或「IP:端口」');
      }
    }
  }

  const defaultName = fragmentName || `${type === 'socks5' ? 'SOCKS5' : 'HTTP'}-${server}`;
  const finalName = normalizeNodeName(name, defaultName);

  const candidate = {
    name: finalName,
    type,
    server,
    port,
    ...(username ? { username } : {}),
    ...(password ? { password } : {})
  };
  const validated = policy.validate(candidate, { allowDomain: true });
  return {
    node: validated,
    summary: {
      name: validated.name,
      type: validated.type,
      server: validated.server,
      port: validated.port,
      hasAuth: Boolean(validated.username || validated.password)
    }
  };
}

function readMeta(env, value) {
  ensure(env);
  const dir = directory(env, value);
  let r;
  try {
    r = JSON.parse(readPrivate(path.join(dir, 'meta.json')).toString('utf8'));
  } catch {
    throw fail('静态代理记录无法安全读取，请删除后重新添加');
  }
  if (
    r.schema !== 1
    || r.id !== value
    || r.environment !== env
    || typeof r.name !== 'string' || !r.name
    || !['socks5', 'http'].includes(r.type)
    || typeof r.server !== 'string' || !r.server
    || !Number.isInteger(r.port) || r.port < 1 || r.port > 65535
    || typeof r.hasAuth !== 'boolean'
    || !Number.isSafeInteger(r.createdAt)
    || !/^[a-f0-9]{64}$/.test(r.hash || '')
  ) {
    throw fail('静态代理记录格式异常，请删除后重新添加');
  }
  return r;
}

function view(env, r) {
  const file = path.join(directory(env, r.id), 'nodes.yaml');
  readPrivate(file);
  const inventory = require('./private-engine.cjs').sourceInventory(file);
  if (inventory.hash !== r.hash) {
    throw fail('静态代理文件校验不匹配，请删除后重新添加');
  }
  return {
    id: r.id,
    environment: env,
    name: r.name,
    type: r.type,
    server: r.server,
    port: r.port,
    hasAuth: r.hasAuth,
    createdAt: r.createdAt,
    file,
    hash: r.hash,
    nodes: inventory.nodes,
    clashModified: false,
    systemNetworkModified: false,
    activeConnectionChanged: false
  };
}

function list(env) {
  cfg.name(env);
  require('./environments.cjs').assertUsable(env);
  const dir = base(env);
  if (!fs.existsSync(dir)) return { environment: env, nodes: [] };
  ensure(env);
  const rows = fs.readdirSync(dir)
    .filter(v => /^[a-f0-9]{24}$/.test(v))
    .map(value => {
      try {
        return view(env, readMeta(env, value));
      } catch {
        return { id: value, environment: env, name: '需要重新添加的静态代理', unavailable: true };
      }
    })
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0) || a.id.localeCompare(b.id));
  return { environment: env, nodes: rows };
}

function add(input, deps = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).some(k => !['env', 'raw', 'protocol', 'name'].includes(k))) {
    throw fail('静态代理输入参数无效');
  }
  const env = cfg.name(input.env);
  const parsed = parseStaticProxy(input.raw, { protocol: input.protocol, name: input.name });
  let bytes;
  try {
    bytes = YAML.stringify({ proxies: [parsed.node] });
  } catch {
    throw fail('静态代理无法序列化为本地节点文件');
  }
  if (Buffer.byteLength(bytes) > LIMIT) throw fail('静态代理内容超过上限');
  const hash = cfg.hash(bytes);

  return require('./environment-sessions.cjs').withLock(() => {
    const root = ensure(env);
    const existingIds = fs.readdirSync(root).filter(v => /^[a-f0-9]{24}$/.test(v));
    if (existingIds.length >= MAX_ENTRIES) {
      throw fail(`单个环境最多保存 ${MAX_ENTRIES} 个静态代理，请先删除不再使用的记录`);
    }
    for (const existingId of existingIds) {
      try {
        const meta = readMeta(env, existingId);
        if (meta.name === parsed.summary.name) {
          throw fail(`已存在同名静态代理「${parsed.summary.name}」，请换一个名称或先删除旧记录`);
        }
      } catch (e) {
        if (e.message.startsWith('已存在同名静态代理')) throw e;
      }
    }
    const id = (deps.id ? validId(deps.id()) : crypto.randomBytes(12).toString('hex'));
    const dir = ensure(env, id);
    const meta = {
      schema: 1,
      id,
      environment: env,
      name: parsed.summary.name,
      type: parsed.summary.type,
      server: parsed.summary.server,
      port: parsed.summary.port,
      hasAuth: parsed.summary.hasAuth,
      createdAt: (deps.now || Date.now)(),
      hash
    };
    cfg.atomic(path.join(dir, 'nodes.yaml'), bytes, 0o600);
    cfg.writeJSON(path.join(dir, 'meta.json'), meta);
    return view(env, meta);
  });
}

function isReferencedByProfile(env, file) {
  const managed = path.join(cfg.envDir(env), 'managed.json');
  if (!fs.existsSync(managed)) return false;
  let c;
  try {
    c = cfg.load(env);
  } catch {
    throw fail('无法确认当前环境是否正在使用该静态代理，已拒绝删除');
  }
  if (c.engine?.origin?.file === file) return true;
  const t = c.engine?.transit;
  if (t?.source === file) return true;
  if (Array.isArray(t?.members) && t.members.some(m => m?.source === file)) return true;
  return false;
}

function remove(env, value) {
  const name = cfg.name(env);
  const id = validId(value);
  return require('./environment-sessions.cjs').withLock(() => {
    require('./environments.cjs').assertUsable(name);
    const dir = directory(name, id);
    safePath(dir);
    if (!fs.existsSync(dir)) throw fail('找不到这个静态代理记录');
    const posix = require('./platform/posix.cjs');
    const st = fs.lstatSync(dir);
    if (!st.isDirectory() || st.isSymbolicLink() || (process.getuid && st.uid !== posix.uid()) || (posix.mode(st) & 0o022)) {
      throw fail('静态代理目录归属或权限异常');
    }
    const file = path.join(dir, 'nodes.yaml');
    if (isReferencedByProfile(name, file)) {
      throw fail('这个静态代理正被当前环境使用，请先切换并保存其他节点后再删除');
    }
    for (const entry of fs.readdirSync(dir)) {
      const child = path.join(dir, entry);
      const cst = fs.lstatSync(child);
      if (cst.isSymbolicLink() || !cst.isFile()) {
        throw fail('静态代理目录包含意外文件，已拒绝删除');
      }
    }
    fs.rmSync(dir, { recursive: true, force: false });
    return { id, environment: name, removed: true, file };
  });
}

module.exports = {
  parseStaticProxy,
  list,
  add,
  remove,
  MAX_ENTRIES
};
