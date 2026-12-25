'use strict';
// Extended local proxy client discovery, Surge .conf and Quantumult X parsers,
// encrypted-format refusal notices, and SSH node builder.
//
// Client paths, encrypted-format detection, Surge #!include and parser logic are
// ported from Claude Cage's internal/proxyimport/{discover,surge}.go (MIT, commit
// 1e67196ade5c015f10bd75ecf5ded556dbeee9cd, see THIRD_PARTY_NOTICES.md).
// Never decrypts proprietary client formats, never fetches remote includes, and
// never modifies proxy-clients.cjs shared-Clash deployment.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const YAML = require('./dependencies.cjs')('yaml');
const policy = require('./node-policy.cjs');

const MAX_IMPORT_BYTES = 4 * 1024 * 1024;
const SURGE_INCLUDE_DEPTH = 4;

const FLEN_ERROR = 'FlClash for oixCloud 的配置以私有加密格式（FLEN）保存，CC Care 不会解密，无法直接导入。请从服务商用户中心或客户端导出兼容的 Clash/Mihomo YAML 或节点分享链接后再导入。';
const AGE_ERROR = '该配置文件使用 age 加密保存，CC Care 不会解密，无法直接导入。请从原客户端导出未加密的 Clash/Mihomo YAML 或订阅链接后再导入。';
const SAKURACAT_ERROR = 'SakuraCat / Vortex 的配置使用私有加密格式保存，CC Care 不会读取或解密，也不能把本机代理端口当作节点。请从服务商后台导出 Clash/Mihomo YAML 或分享链接后再导入。';

function detectEncryptedFormat(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input || ''), 'utf8');
  if (buf.length >= 4 && buf.subarray(0, 4).equals(Buffer.from('FLEN'))) {
    return { encrypted: true, format: 'flen', reason: FLEN_ERROR };
  }
  const head = buf.subarray(0, 64).toString('utf8').replace(/^\uFEFF/, '').trimStart();
  if (head.startsWith('age-encryption.org/v1\n') || head.startsWith('age-encryption.org/v1\r\n')) {
    return { encrypted: true, format: 'age', reason: AGE_ERROR };
  }
  return null;
}

function readWithin(root, relPath) {
  const base = fs.realpathSync(root);
  if (path.isAbsolute(relPath)) throw Error('包含路径必须是相对路径');
  const full = path.resolve(base, relPath);
  if (full !== base && !full.startsWith(base + path.sep)) throw Error('包含路径超出原目录范围');
  // Refuse any symlink along the relative path.
  let cur = base;
  for (const part of path.relative(base, full).split(path.sep).filter(Boolean)) {
    cur = path.join(cur, part);
    const st = fs.lstatSync(cur);
    if (st.isSymbolicLink()) throw Error('不支持通过符号链接读取外部配置文件');
  }
  const st = fs.lstatSync(full);
  if (!st.isFile() || st.size > MAX_IMPORT_BYTES) throw Error('配置文件无效或超过 4 MB');
  return fs.readFileSync(full);
}

// ---------- Surge .conf parser ----------
function surgeSettings(plistPath) {
  try {
    const st = fs.lstatSync(plistPath);
    if (!st.isFile() || st.isSymbolicLink() || st.size > 1024 * 1024) return { dir: '', selected: '' };
    const text = fs.readFileSync(plistPath, 'utf8');
    let dir = '', selected = '';
    const pairs = [...text.matchAll(/<key>\s*([^<]+?)\s*<\/key>\s*<string>\s*([^<]*?)\s*<\/string>/g)];
    for (const m of pairs) {
      const k = m[1].trim(), v = m[2].trim();
      if (k === 'ConfigDirectoryPath' && path.isAbsolute(v) && !v.includes('\0')) dir = v;
      if (k === 'SelectedConfigName' && v && path.basename(v) === v && !/[/\\]/.test(v)) selected = v + '.conf';
    }
    return { dir, selected };
  } catch {
    return { dir: '', selected: '' };
  }
}

function surgeFields(str) {
  const fields = [];
  let cur = '', quoted = false;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === '"') quoted = !quoted;
    else if (ch === ',' && !quoted) { fields.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  fields.push(cur.trim());
  return fields;
}

function surgeLine(line) {
  const eq = line.indexOf('=');
  if (eq <= 0) return null;
  const name = line.slice(0, eq).trim();
  const rhs = line.slice(eq + 1).trim();
  if (!name || !rhs) return null;
  const parts = surgeFields(rhs);
  const positional = [];
  const params = {};
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx > 0 && positional.length >= 1) {
      const k = part.slice(0, idx).trim().toLowerCase();
      const v = part.slice(idx + 1).trim();
      params[k] = v;
    } else if (part) {
      positional.push(part);
    }
  }
  return { name, positional, params };
}

function parseBool(v) {
  const s = String(v || '').trim().toLowerCase();
  if (s === 'true' || s === '1' || s === 'yes') return true;
  if (s === 'false' || s === '0' || s === 'no') return false;
  return undefined;
}

function surgeProxyToMihomo(line) {
  const parsed = surgeLine(line);
  if (!parsed || parsed.positional.length < 3) return null;
  const { name, positional, params } = parsed;
  const rawType = positional[0].toLowerCase();
  const server = positional[1];
  const port = Number(positional[2]);
  if (!server || !Number.isInteger(port) || port < 1 || port > 65535) return null;

  const base = { name, server, port };
  const chain = params['underlying-proxy'] || null;
  const skipVerify = parseBool(params['skip-cert-verify']);
  const sni = params.sni || params['tls-name'] || '';

  let node = null;
  if (rawType === 'ss' || rawType === 'shadowsocks') {
    node = { ...base, type: 'ss', cipher: params['encrypt-method'] || params.method || '', password: params.password || '' };
    if (params.obfs && ['http', 'tls'].includes(params.obfs.toLowerCase())) {
      node.plugin = 'obfs';
      node['plugin-opts'] = { mode: params.obfs.toLowerCase(), ...(params['obfs-host'] ? { host: params['obfs-host'] } : {}) };
    }
  } else if (rawType === 'vmess') {
    node = { ...base, type: 'vmess', uuid: params.username || params.uuid || '', alterId: 0, cipher: params['encrypt-method'] || 'auto' };
    if (parseBool(params.tls) === true) node.tls = true;
    if (sni) node.servername = sni;
    if (skipVerify !== undefined) node['skip-cert-verify'] = skipVerify;
    if (parseBool(params.ws) === true) {
      node.network = 'ws';
      node['ws-opts'] = { path: params['ws-path'] || '/' };
      if (params['ws-headers']) {
        const hdr = {};
        for (const seg of params['ws-headers'].split('|')) {
          const i = seg.indexOf(':');
          if (i > 0) hdr[seg.slice(0, i).trim()] = seg.slice(i + 1).trim();
        }
        if (Object.keys(hdr).length) node['ws-opts'].headers = hdr;
      }
    }
  } else if (rawType === 'trojan') {
    node = { ...base, type: 'trojan', password: params.password || '' };
    if (sni) node.sni = sni;
    if (skipVerify !== undefined) node['skip-cert-verify'] = skipVerify;
    if (parseBool(params.ws) === true) {
      node.network = 'ws';
      node['ws-opts'] = { path: params['ws-path'] || '/' };
    }
  } else if (rawType === 'http' || rawType === 'https') {
    node = { ...base, type: 'http', ...(rawType === 'https' ? { tls: true } : {}) };
    const username = params.username || positional[3] || '';
    const password = params.password || positional[4] || '';
    if (username) node.username = username;
    if (password) node.password = password;
    if (sni) node.sni = sni;
    if (skipVerify !== undefined) node['skip-cert-verify'] = skipVerify;
  } else if (rawType === 'socks5' || rawType === 'socks5-tls') {
    node = { ...base, type: 'socks5', ...(rawType === 'socks5-tls' ? { tls: true } : {}) };
    const username = params.username || positional[3] || '';
    const password = params.password || positional[4] || '';
    if (username) node.username = username;
    if (password) node.password = password;
    if (skipVerify !== undefined) node['skip-cert-verify'] = skipVerify;
  } else if (rawType === 'hysteria2') {
    node = { ...base, type: 'hysteria2', password: params.password || '' };
    if (sni) node.sni = sni;
    if (skipVerify !== undefined) node['skip-cert-verify'] = skipVerify;
  } else if (rawType === 'tuic' || rawType === 'tuic-v5') {
    node = { ...base, type: 'tuic', ...(params.token ? { token: params.token } : { uuid: params.uuid || '', password: params.password || '' }) };
    if (sni) node.sni = sni;
    if (skipVerify !== undefined) node['skip-cert-verify'] = skipVerify;
  } else if (rawType === 'ssh') {
    node = { ...base, type: 'ssh', username: params.username || '', ...(params.password ? { password: params.password } : {}) };
    if (params['server-fingerprint']) node['host-key'] = [params['server-fingerprint']];
  } else {
    return { node: { name, type: rawType || 'unsupported', server, port }, chain };
  }
  return { node, chain };
}

function readSurgeSections(text, opts = {}) {
  const root = opts.root || null;
  const seen = opts.seen || new Set();
  const depth = opts.depth || 0;
  const state = opts.state || { remoteIncludes: 0, warnings: [] };
  const sections = { Proxy: [], 'Proxy Group': [] };
  let section = '';

  for (const raw of String(text || '').split('\n')) {
    const line = raw.replace(/\r$/, '').trim();
    if (!line) continue;
    if (line.startsWith('#!include')) {
      if (section !== 'Proxy' && section !== 'Proxy Group') continue;
      const rest = line.slice('#!include'.length).trim();
      for (const item of rest.split(',').map(x => x.trim()).filter(Boolean)) {
        if (item.includes('://')) {
          state.remoteIncludes++;
          continue;
        }
        if (!root || depth >= SURGE_INCLUDE_DEPTH || seen.has(item)) continue;
        seen.add(item);
        try {
          const buf = readWithin(root, item);
          const child = readSurgeSections(buf.toString('utf8'), { root, seen, depth: depth + 1, state });
          sections.Proxy.push(...child.sections.Proxy);
          sections['Proxy Group'].push(...child.sections['Proxy Group']);
        } catch (err) {
          state.warnings.push(`跳过 Surge 本地包含文件 ${item}：${err.message}`);
        }
      }
      continue;
    }
    if (line.startsWith('#') || line.startsWith(';') || line.startsWith('//')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      section = line.slice(1, -1).trim();
      continue;
    }
    if (section === 'Proxy' || section === 'Proxy Group') {
      sections[section].push(line);
    }
  }
  return { sections, state };
}

function parseSurge(text, opts = {}) {
  const { sections, state } = readSurgeSections(text, opts);
  if (!sections.Proxy.length) return null;
  const proxies = [];
  const chains = {};
  for (const line of sections.Proxy) {
    const conv = surgeProxyToMihomo(line);
    if (!conv) continue;
    proxies.push(conv.node);
    if (conv.chain) chains[conv.node.name] = conv.chain;
  }
  if (!proxies.length) return null;
  const warnings = [...state.warnings];
  if (state.remoteIncludes > 0) {
    warnings.push(`Surge 配置含 ${state.remoteIncludes} 条远程 #!include，不会自动联网拉取；请手动导出或导入对应订阅链接`);
  }
  return { format: 'surge', proxies, chains, warnings };
}

// ---------- Quantumult X parser ----------
function parseQuantumultXLine(line) {
  const m = /^(shadowsocks|vmess|vless|trojan|http|socks5)\s*=\s*(.+)$/i.exec(line);
  if (!m) return null;
  const rawType = m[1].toLowerCase();
  const fields = surgeFields(m[2]);
  if (!fields.length) return null;
  const hostPort = fields[0];
  const sep = hostPort.lastIndexOf(':');
  if (sep <= 0) return null;
  const server = hostPort.slice(0, sep).trim().replace(/^\[|\]$/g, '');
  const port = Number(hostPort.slice(sep + 1).trim());
  if (!server || !Number.isInteger(port) || port < 1 || port > 65535) return null;

  const params = {};
  for (const f of fields.slice(1)) {
    const eq = f.indexOf('=');
    if (eq > 0) params[f.slice(0, eq).trim().toLowerCase()] = f.slice(eq + 1).trim();
  }
  const name = params.tag || `${server}:${port}`;
  const skipVerify = params['tls-verification'] !== undefined ? parseBool(params['tls-verification']) === false : undefined;
  const sni = params['tls-host'] || params['obfs-host'] || '';

  if (rawType === 'shadowsocks') {
    const n = { name, type: 'ss', server, port, cipher: params.method || '', password: params.password || '' };
    if (params.obfs && ['http', 'tls'].includes(params.obfs.toLowerCase())) {
      n.plugin = 'obfs';
      n['plugin-opts'] = { mode: params.obfs.toLowerCase(), ...(params['obfs-host'] ? { host: params['obfs-host'] } : {}) };
    }
    return n;
  }
  if (rawType === 'vmess' || rawType === 'vless') {
    const obfs = (params.obfs || '').toLowerCase();
    const isWss = obfs === 'wss';
    const isWs = obfs === 'ws' || isWss;
    const tls = isWss || obfs === 'over-tls' || parseBool(params['over-tls']) === true;
    const n = {
      name,
      type: rawType,
      server,
      port,
      uuid: params.password || params.uuid || '',
      ...(rawType === 'vmess' ? { alterId: 0, cipher: params.method || 'auto' } : {}),
      ...(tls ? { tls: true } : {})
    };
    if (sni && tls) n.servername = sni;
    if (skipVerify !== undefined && tls) n['skip-cert-verify'] = skipVerify;
    if (isWs) {
      n.network = 'ws';
      n['ws-opts'] = {
        path: params['obfs-uri'] || '/',
        ...(params['obfs-host'] ? { headers: { Host: params['obfs-host'] } } : {})
      };
    }
    return n;
  }
  if (rawType === 'trojan') {
    const n = { name, type: 'trojan', server, port, password: params.password || '' };
    if (sni) n.sni = sni;
    if (skipVerify !== undefined) n['skip-cert-verify'] = skipVerify;
    if ((params.obfs || '').toLowerCase() === 'wss' || (params.obfs || '').toLowerCase() === 'ws') {
      n.network = 'ws';
      n['ws-opts'] = { path: params['obfs-uri'] || '/', ...(params['obfs-host'] ? { headers: { Host: params['obfs-host'] } } : {}) };
    }
    return n;
  }
  if (rawType === 'http' || rawType === 'socks5') {
    const tls = parseBool(params['over-tls']) === true;
    const n = { name, type: rawType, server, port, ...(tls ? { tls: true } : {}) };
    if (params.username) n.username = params.username;
    if (params.password) n.password = params.password;
    if (sni && tls) n.sni = sni;
    if (skipVerify !== undefined && tls) n['skip-cert-verify'] = skipVerify;
    return n;
  }
  return null;
}

function parseQuantumultX(text) {
  const lines = String(text || '').split(/\r?\n/);
  let inSection = false;
  let sawSectionHeader = false;
  const proxies = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      sawSectionHeader = true;
      inSection = line.slice(1, -1).trim().toLowerCase() === 'server_local';
      continue;
    }
    if (sawSectionHeader && !inSection) continue;
    const parsed = parseQuantumultXLine(line);
    if (parsed) proxies.push(parsed);
  }
  if (!proxies.length) return null;
  return { format: 'quantumultx', proxies, warnings: [] };
}

// ---------- Local client discovery ----------
function clientLocations(opts = {}) {
  const home = opts.home || os.homedir();
  const platform = opts.platform || process.platform;
  const dataHome = platform === 'darwin'
    ? path.join(home, 'Library', 'Application Support')
    : path.join(home, '.config');
  const configHome = path.join(home, '.config');

  const out = [
    { client: 'FlClash', directory: path.join(dataHome, 'com.follow.clash'), layout: 'flclash' },
    { client: 'FlClash for oixCloud', directory: path.join(dataHome, 'com.oixcloud.clash'), layout: 'oixcloud' },
    { client: 'Clash Verge Rev', directory: path.join(dataHome, 'io.github.clash-verge-rev.clash-verge-rev'), layout: 'verge' },
    { client: 'Clash Neo', directory: path.join(dataHome, 'io.github.clash-neo'), layout: 'verge' },
    { client: 'Clash Party', directory: path.join(dataHome, 'mihomo-party'), layout: 'party' },
    { client: 'Clash Nyanpasu', directory: path.join(dataHome, 'Clash Nyanpasu', 'config'), layout: 'nyanpasu' },
    { client: 'Clash Nyanpasu', directory: path.join(configHome, 'clash-nyanpasu'), layout: 'nyanpasu' },
    { client: 'Clash Verge', directory: path.join(configHome, 'clash-verge'), layout: 'verge' },
    { client: 'Clash / ClashX', directory: path.join(configHome, 'clash'), layout: 'plain' }
  ];
  if (platform === 'darwin') {
    out.push(
      { client: 'ClashX Meta', directory: path.join(home, '.config', 'clash.meta'), layout: 'plain' },
      { client: 'FlClash', directory: path.join(dataHome, 'com.follow', 'FlClash'), layout: 'flclash' },
      { client: 'FlClash', directory: path.join(dataHome, 'com.follow', 'clash'), layout: 'flclash' },
      { client: 'FlClash for oixCloud', directory: path.join(dataHome, 'com.oixcloud', 'FlClash'), layout: 'oixcloud' },
      { client: 'FlClash for oixCloud', directory: path.join(dataHome, 'com.follow', 'FlClash for oixCloud'), layout: 'oixcloud' },
      { client: 'Vortex / SakuraCat', directory: path.join(home, '.config', 'com.vortex.helper'), layout: 'sakuracat' },
      { client: 'SakuraCat', directory: path.join(dataHome, 'SakuraCat', 'SakuraCat'), layout: 'sakuracat' }
    );
    const surgePref = surgeSettings(path.join(dataHome, 'com.nssurge.surge-mac', 'KDDefaults.plist'));
    if (surgePref.dir) out.push({ client: 'Surge', directory: surgePref.dir, layout: 'surge', selected: surgePref.selected });
    out.push(
      { client: 'Surge', directory: path.join(dataHome, 'Surge', 'Profiles'), layout: 'surge' },
      { client: 'Surge', directory: path.join(home, 'Library', 'Mobile Documents', 'iCloud~com~nssurge~inc', 'Documents'), layout: 'surge' }
    );
  }
  return out;
}

function safeReaddir(dir) {
  try {
    const st = fs.lstatSync(dir);
    if (!st.isDirectory() || st.isSymbolicLink()) return [];
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

function discoverLocalSources(opts = {}) {
  const seenDirs = new Set();
  const sources = [];
  for (const loc of clientLocations(opts)) {
    let realDir;
    try {
      const st = fs.lstatSync(loc.directory);
      if (!st.isDirectory() || st.isSymbolicLink()) continue;
      realDir = fs.realpathSync(loc.directory);
    } catch {
      continue;
    }
    if (seenDirs.has(realDir)) continue;
    seenDirs.add(realDir);

    if (loc.layout === 'sakuracat') {
      if (safeReaddir(realDir).length) {
        sources.push({ client: loc.client, name: '私有加密配置', file: realDir, format: 'encrypted', importable: false, encrypted: true, error: SAKURACAT_ERROR });
      }
      continue;
    }

    if (loc.layout === 'surge') {
      const files = safeReaddir(realDir).filter(f => /\.conf$/i.test(f)).sort();
      for (const f of files.slice(0, 64)) {
        const full = path.join(realDir, f);
        try {
          const buf = readWithin(realDir, f);
          const enc = detectEncryptedFormat(buf);
          if (enc) {
            sources.push({ client: loc.client, name: f, file: full, format: enc.format, importable: false, encrypted: true, error: enc.reason });
            continue;
          }
          const parsed = parseSurge(buf.toString('utf8'), { root: realDir });
          if (parsed?.proxies?.length) {
            sources.push({ client: loc.client, name: path.basename(f, '.conf'), file: full, format: 'surge', importable: true, selected: loc.selected === f, nodeCount: parsed.proxies.length, warnings: parsed.warnings });
          }
        } catch {}
      }
      continue;
    }

    // YAML-based clients (verge / party / nyanpasu / flclash / oixcloud / plain)
    const candidateFiles = [];
    const pushIfExists = (rel, label) => {
      try {
        const full = path.join(realDir, rel);
        const st = fs.lstatSync(full);
        if (st.isFile() && !st.isSymbolicLink() && st.size <= MAX_IMPORT_BYTES) candidateFiles.push({ rel, full, label });
      } catch {}
    };
    if (loc.layout === 'verge') {
      pushIfExists('clash-verge.yaml', '当前配置');
      pushIfExists('config.yaml', '当前配置');
    } else if (loc.layout === 'nyanpasu') {
      pushIfExists(path.join('runtime', 'clash-config.yaml'), '当前配置');
      pushIfExists('clash-config.yaml', '当前配置');
      pushIfExists('clash-verge.yaml', '当前配置');
    } else if (loc.layout === 'party') {
      pushIfExists(path.join('work', 'config.yaml'), '当前配置');
    } else if (loc.layout === 'flclash' || loc.layout === 'oixcloud') {
      pushIfExists('config.yaml', '当前配置');
      for (const f of safeReaddir(path.join(realDir, 'profiles')).filter(x => /\.ya?ml$/i.test(x)).slice(0, 64)) {
        pushIfExists(path.join('profiles', f), path.basename(f, path.extname(f)));
      }
    } else {
      for (const f of safeReaddir(realDir).filter(x => /\.ya?ml$/i.test(x)).slice(0, 64)) {
        pushIfExists(f, path.basename(f, path.extname(f)));
      }
    }
    for (const sub of ['profiles', 'proxy_providers']) {
      for (const f of safeReaddir(path.join(realDir, sub)).filter(x => /\.ya?ml$/i.test(x)).slice(0, 64)) {
        if (!candidateFiles.some(c => c.rel === path.join(sub, f))) {
          pushIfExists(path.join(sub, f), path.basename(f, path.extname(f)));
        }
      }
    }

    let sawEncrypted = false;
    for (const item of candidateFiles) {
      try {
        const buf = readWithin(realDir, item.rel);
        const enc = detectEncryptedFormat(buf);
        if (enc) {
          sawEncrypted = true;
          sources.push({ client: loc.client, name: item.label, file: item.full, format: enc.format, importable: false, encrypted: true, error: enc.reason });
          continue;
        }
        const doc = YAML.parseDocument(buf.toString('utf8'));
        if (doc.errors.length) continue;
        const val = doc.toJS({ maxAliasCount: 20 });
        const proxies = Array.isArray(val) ? val : val?.proxies;
        if (Array.isArray(proxies) && proxies.length) {
          sources.push({ client: loc.client, name: item.label, file: item.full, format: 'yaml', importable: true, nodeCount: proxies.length });
        }
      } catch {}
    }
    if (loc.layout === 'oixcloud' && !sawEncrypted && !sources.some(s => s.file.startsWith(realDir))) {
      for (const f of safeReaddir(realDir).slice(0, 32)) {
        try {
          const buf = readWithin(realDir, f);
          const enc = detectEncryptedFormat(buf);
          if (enc) {
            sources.push({ client: loc.client, name: '私有格式配置', file: path.join(realDir, f), format: enc.format, importable: false, encrypted: true, error: enc.reason });
            break;
          }
        } catch {}
      }
    }
  }
  return { sources };
}

function importFileContent(content, opts = {}) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content || ''), 'utf8');
  if (!buf.length || buf.length > MAX_IMPORT_BYTES) throw Error('导入文件为空或超过 4 MB');
  const enc = detectEncryptedFormat(buf);
  if (enc) throw Error(enc.reason);
  const text = buf.toString('utf8').replace(/^\uFEFF/, '').trim();
  const nodeHosts = require('./node-hosts.cjs');

  // 1. Try Surge .conf first when it has [Proxy] header
  if (/^\[Proxy\]/im.test(text)) {
    const surge = parseSurge(text, opts);
    if (surge) return { ...surge, hosts: {} };
  }
  // 2. Try Quantumult X [server_local] or bare QX lines
  if (/^\[server_local\]/im.test(text) || /^(?:shadowsocks|vmess|vless|trojan|http|socks5)\s*=\s*[^:\s]+:\d+/im.test(text)) {
    const qx = parseQuantumultX(text);
    if (qx) return { ...qx, hosts: {} };
  }
  // 3. Try Clash / Mihomo YAML
  try {
    const doc = YAML.parseDocument(text);
    if (!doc.errors.length && !doc.warnings.length) {
      const val = doc.toJS({ maxAliasCount: 20 });
      const proxies = Array.isArray(val) ? val : (Array.isArray(val?.proxies) ? val.proxies : null);
      if (proxies && proxies.length) {
        const hosts = val && !Array.isArray(val) ? nodeHosts.extract(val.hosts, proxies) : {};
        return { format: 'yaml', proxies, hosts, warnings: [] };
      }
    }
  } catch {}
  throw Error('无法识别的节点文件格式；支持 Clash/Mihomo YAML、Surge .conf 与 Quantumult X 节点列表');
}

function buildSSHNode(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('SSH 节点参数无效');
  const n = {
    name: String(input.name || '').trim(),
    type: 'ssh',
    server: String(input.server || '').trim(),
    port: Number(input.port || 22),
    username: String(input.username || '').trim()
  };
  if (input.password) n.password = String(input.password);
  if (input['private-key'] || input.privateKey) n['private-key'] = String(input['private-key'] || input.privateKey);
  if (input['private-key-passphrase'] || input.passphrase) n['private-key-passphrase'] = String(input['private-key-passphrase'] || input.passphrase);
  const hostKeys = input['host-key'] || input.hostKey;
  if (Array.isArray(hostKeys) && hostKeys.length) n['host-key'] = hostKeys.map(x => String(x).trim()).filter(Boolean);
  else if (typeof hostKeys === 'string' && hostKeys.trim()) n['host-key'] = [hostKeys.trim()];
  const algs = input['host-key-algorithms'] || input.hostKeyAlgorithms;
  if (Array.isArray(algs) && algs.length) n['host-key-algorithms'] = algs.map(x => String(x).trim()).filter(Boolean);
  return policy.validate(n, { allowDomain: true });
}

module.exports = {
  FLEN_ERROR,
  AGE_ERROR,
  SAKURACAT_ERROR,
  detectEncryptedFormat,
  readWithin,
  surgeSettings,
  parseSurge,
  parseQuantumultX,
  clientLocations,
  discoverLocalSources,
  importFileContent,
  buildSSHNode
};
