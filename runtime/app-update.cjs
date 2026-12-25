'use strict';
// Public App updater: public GitHub release metadata is accepted only after
// the detached Ed25519 manifest signature and the DMG SHA256 both verify.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const https = require('node:https');
const { execFileSync } = require('node:child_process');

const REPOSITORY = 'Hunter-Ght/cc-care';
const PUBLIC_KEY = '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAQvmxNEBQNzKy6gCk+LDf7zQ2wjBVIfPzkmU7nJIC6lY=\n-----END PUBLIC KEY-----\n';
const MAX = 700 * 1024 * 1024;
const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const TEMP_RE = /^\.download-(\d+)$/;
const PART_RE = /^\.download-[a-f0-9]{64}\.part$/;
const LOCK_RE = /^\.download-(\d+)\.lock$/;
const PART_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const RETRY_DELAYS = [300, 1000];

const root = () => path.join(os.homedir(), 'Library', 'Caches', 'CC Care', 'updates');
const legacyRoot = () => path.join(os.homedir(), 'Library', 'Application Support', 'CC Care', 'updates');

const version = v => {
  const m = String(v || '').match(VERSION_RE);
  if (!m) throw Error('版本号无效');
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] || ''];
};

function compareVersion(a, b) {
  const x = version(a);
  const y = version(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  if (x[3] === y[3]) return 0;
  if (!x[3]) return 1;
  if (!y[3]) return -1;
  return x[3] < y[3] ? -1 : 1;
}

const newer = (a, b) => compareVersion(a, b) > 0;

function safeRealpath(target) {
  try { return fs.realpathSync(target); } catch { return null; }
}

function normalizePathSet(values) {
  const set = new Set();
  for (const raw of values || []) {
    if (typeof raw !== 'string' || !raw) continue;
    const resolved = path.resolve(raw);
    set.add(resolved);
    const real = safeRealpath(resolved);
    if (real) set.add(real);
  }
  return set;
}

function decodeXml(text) {
  return String(text)
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function parseHdiutilPlist(xml) {
  const paths = [];
  const re = /<key>image-path<\/key>\s*<string>([^<]*)<\/string>/g;
  let match;
  while ((match = re.exec(String(xml || '')))) {
    const value = decodeXml(match[1]);
    if (value) paths.push(value);
  }
  return paths;
}

function readMountedImages(deps = {}) {
  if (typeof deps.mountedImages === 'function') {
    const value = deps.mountedImages();
    if (value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Set)) {
      return { ok: value.ok !== false, paths: normalizePathSet(value.paths) };
    }
    return { ok: true, paths: normalizePathSet(value) };
  }
  if (process.platform !== 'darwin') return { ok: true, paths: new Set() };
  try {
    const xml = execFileSync('/usr/bin/hdiutil', ['info', '-plist'], { encoding: 'utf8', timeout: 5000 });
    return { ok: true, paths: normalizePathSet(parseHdiutilPlist(xml)) };
  } catch {
    // Fail-closed: if mount inspection fails, do not delete DMGs that might be mounted.
    return { ok: false, paths: new Set() };
  }
}

function isMounted(filePath, mountedState) {
  if (!mountedState.ok) return true;
  const resolved = path.resolve(filePath);
  if (mountedState.paths.has(resolved)) return true;
  const real = safeRealpath(resolved);
  return Boolean(real && mountedState.paths.has(real));
}

function defaultIsPidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return Boolean(e && e.code === 'EPERM');
  }
}

function isExistingDir(target) {
  try { return fs.lstatSync(target).isDirectory(); } catch { return false; }
}

// Publish our claim before inspecting the others. At most one live process
// can pass the scan, including a cleanup racing a new download.
function claimDownload(dir, isPidAlive = defaultIsPidAlive) {
  const file = path.join(dir, `.download-${process.pid}.lock`);
  const busy = () => Object.assign(Error('这个版本的安装包正在下载或清理'), { code: 'CC_UPDATE_BUSY' });
  try { fs.closeSync(fs.openSync(file, 'wx', 0o600)); }
  catch (e) { if (e.code === 'EEXIST') throw busy(); throw e; }
  const release = () => fs.unlinkSync(file);
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const match = LOCK_RE.exec(entry.name);
      if (!match || entry.name === path.basename(file)) continue;
      if (!entry.isFile() || isPidAlive(Number(match[1]))) throw busy();
      try { fs.unlinkSync(path.join(dir, entry.name)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
    return release;
  } catch (e) {
    release();
    throw e;
  }
}

function fileMatchesManifest(filePath, expectedSize, expectedSha256) {
  return new Promise(resolve => {
    let st;
    try { st = fs.lstatSync(filePath); } catch { return resolve(false); }
    if (!st.isFile() || st.size !== expectedSize) return resolve(false);
    const h = crypto.createHash('sha256');
    const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;
    const stream = fs.createReadStream(filePath, { flags });
    stream.on('data', chunk => h.update(chunk));
    stream.on('error', () => resolve(false));
    stream.on('end', () => resolve(h.digest('hex') === expectedSha256));
  });
}

async function findVerifiedLocal(v) {
  for (const base of [root(), legacyRoot()]) {
    const candidate = path.join(base, v.version, v.asset);
    if (await fileMatchesManifest(candidate, v.size, v.sha256)) return candidate;
  }
  return null;
}

function cacheStatus(current, deps = {}) {
  const hasCurrent = typeof current === 'string' && current.length > 0;
  if (hasCurrent) version(current);
  const mountedState = readMountedImages(deps);
  const entries = [];
  for (const { base, legacy } of [{ base: root(), legacy: false }, { base: legacyRoot(), legacy: true }]) {
    if (!isExistingDir(base)) continue;
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory() || !VERSION_RE.test(entry.name)) continue;
      const verDir = path.join(base, entry.name);
      let children;
      try { children = fs.readdirSync(verDir, { withFileTypes: true }); } catch { continue; }
      for (const file of children) {
        if (!file.isFile() || !file.name.endsWith('.dmg')) continue;
        const filePath = path.join(verDir, file.name);
        let st;
        try { st = fs.lstatSync(filePath); } catch { continue; }
        if (!st.isFile()) continue;
        entries.push({
          version: entry.name,
          path: filePath,
          asset: file.name,
          size: st.size,
          legacy,
          mounted: isMounted(filePath, mountedState),
          installedOrOlder: hasCurrent ? compareVersion(entry.name, current) <= 0 : false,
        });
      }
    }
  }
  entries.sort((a, b) => compareVersion(b.version, a.version) || Number(a.legacy) - Number(b.legacy) || a.asset.localeCompare(b.asset));
  let totalBytes = 0;
  let mountedCount = 0;
  let removableBytes = 0;
  let obsoleteCount = 0;
  for (const item of entries) {
    totalBytes += item.size;
    if (item.mounted) mountedCount += 1;
    else removableBytes += item.size;
    if (item.installedOrOlder) obsoleteCount += 1;
  }
  return {
    root: root(),
    legacyRoot: legacyRoot(),
    entries,
    totalBytes,
    mountedCount,
    removableBytes,
    obsoleteCount,
    mountedCheckFailed: !mountedState.ok,
  };
}

function cleanup(current, opts = {}) {
  const mode = opts.mode === 'all' ? 'all' : 'obsolete';
  const deps = opts.deps || opts;
  const hasCurrent = typeof current === 'string' && current.length > 0;
  if (mode === 'obsolete') {
    if (!hasCurrent) throw Error('当前版本无效');
    version(current);
  } else if (hasCurrent) {
    version(current);
  }

  const mountedState = readMountedImages(deps);
  const isPidAlive = typeof deps.isPidAlive === 'function' ? deps.isPidAlive : defaultIsPidAlive;
  const removed = [];
  const skippedMounted = [];
  let removedBytes = 0;
  let removedTempCount = 0;

  for (const { base, legacy } of [{ base: root(), legacy: false }, { base: legacyRoot(), legacy: true }]) {
    if (!isExistingDir(base)) continue;
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory() || !VERSION_RE.test(entry.name)) continue;
      const verDir = path.join(base, entry.name);
      let release;
      try { release = claimDownload(verDir, isPidAlive); } catch { continue; }
      try {
        let children;
        try { children = fs.readdirSync(verDir, { withFileTypes: true }); } catch { continue; }
        const targeted = mode === 'all' || compareVersion(entry.name, current) <= 0;

        let hasActiveDownload = false;
        for (const file of children) {
          const tempMatch = file.isFile() ? file.name.match(TEMP_RE) : null;
          if (!tempMatch) continue;
          const pid = Number(tempMatch[1]);
          if (isPidAlive(pid)) {
            hasActiveDownload = true;
          } else {
            try { fs.rmSync(path.join(verDir, file.name), { force: true }); removedTempCount += 1; } catch {}
          }
        }

        if (!hasActiveDownload) {
          for (const file of children) {
            if (!file.isFile() || !PART_RE.test(file.name)) continue;
            const part = path.join(verDir, file.name);
            try {
              const st = fs.lstatSync(part);
              if (st.isFile() && st.nlink === 1 && (targeted || Date.now() - st.mtimeMs >= PART_MAX_AGE)) {
                fs.unlinkSync(part);
                removedTempCount += 1;
                removedBytes += st.size;
              }
            } catch {}
          }
        }

        let remaining;
        try { remaining = fs.readdirSync(verDir, { withFileTypes: true }); } catch { continue; }
        if (!targeted || hasActiveDownload) continue;

        const dmgs = [];
        let anyMounted = false;
        for (const file of remaining) {
          if (!file.isFile() || !file.name.endsWith('.dmg')) continue;
          const filePath = path.join(verDir, file.name);
          let st;
          try { st = fs.lstatSync(filePath); } catch { continue; }
          if (!st.isFile()) continue;
          const mounted = isMounted(filePath, mountedState);
          if (mounted) anyMounted = true;
          dmgs.push({ version: entry.name, path: filePath, asset: file.name, size: st.size, legacy, mounted });
        }

        if (anyMounted) {
          for (const item of dmgs) {
            if (item.mounted) skippedMounted.push({ version: item.version, path: item.path, asset: item.asset, size: item.size, legacy: item.legacy });
          }
          continue;
        }

        for (const item of dmgs) {
          try {
            fs.rmSync(item.path, { force: true });
            removed.push({ version: item.version, path: item.path, asset: item.asset, size: item.size, legacy: item.legacy });
            removedBytes += item.size;
          } catch {}
        }
      } finally {
        release();
        try { fs.rmdirSync(verDir); } catch {}
      }
    }

    if (legacy) {
      try {
        if (fs.readdirSync(base).length === 0) fs.rmdirSync(base);
      } catch {}
    }
  }

  return {
    mode,
    removed,
    removedBytes,
    removedTempCount,
    skippedMounted,
    mountedCheckFailed: !mountedState.ok,
    cache: cacheStatus(hasCurrent ? current : '', deps),
  };
}

function get(url, headers = {}, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) return reject(Error('更新服务器跳转次数过多'));
    let u;
    try { u = new URL(url); } catch { return reject(Error('更新地址无效')); }
    if (u.protocol !== 'https:') return reject(Error('更新地址必须使用 HTTPS'));
    let trust;
    try {
      trust = require('./tls-trust.cjs').options({}, {
        scope: 'download',
        message: '无法读取更新下载所需的系统信任证书；没有跳过 HTTPS 校验',
        code: 'CC_UPDATE_CA_UNAVAILABLE',
      });
    } catch (e) {
      return reject(e);
    }
    const req = https.get(u, { ...trust, headers: { 'User-Agent': 'CC-Care', Accept: 'application/vnd.github+json', ...headers } }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
        res.resume();
        try {
          if (!res.headers.location) throw Error();
          return get(new URL(res.headers.location, u).href, headers, redirects + 1).then(resolve, reject);
        } catch { return reject(Error('更新服务器跳转地址无效')); }
      }
      if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        return reject(Object.assign(Error('更新服务器返回 HTTP ' + res.statusCode), { statusCode: res.statusCode }));
      }
      resolve(res);
    });
    req.setTimeout(30000, () => req.destroy(Object.assign(Error('更新服务器响应超时'), { code: 'ETIMEDOUT' })));
    req.once('error', reject);
  });
}

async function bytes(url, max = 8 * 1024 * 1024, getter = get) {
  const r = await getter(url, url.includes('/releases/download/') ? { Accept: 'application/octet-stream' } : {});
  const chunks = [];
  let total = 0;
  for await (const chunk of r) {
    total += chunk.length;
    if (total > max) {
      r.destroy();
      throw Error('更新清单过大');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function asset(release, name) {
  const a = (release.assets || []).find(x => x.name === name && typeof x.browser_download_url === 'string');
  if (!a) throw Error('公开发行仓库缺少更新文件：' + name);
  if (!Number.isSafeInteger(a.size) || a.size < 1 || a.size > MAX) throw Error('更新文件大小不受支持');
  return a;
}

async function manifest(release, deps = {}) {
  const m = asset(release, 'update.json');
  const s = asset(release, 'update.json.sig');
  const raw = await bytes(m.browser_download_url, 8 * 1024 * 1024, deps.get || get);
  const sig = Buffer.from((await bytes(s.browser_download_url, 4096, deps.get || get)).toString('utf8').trim(), 'base64');
  if (sig.length !== 64 || !crypto.verify(null, raw, crypto.createPublicKey(deps.publicKey || PUBLIC_KEY), sig)) {
    throw Error('更新清单签名校验失败');
  }
  let v;
  try { v = JSON.parse(raw); } catch { throw Error('更新清单格式无效'); }
  if (
    v.schema !== 1 ||
    v.edition !== 'open' ||
    v.channel !== 'stable' ||
    typeof v.version !== 'string' ||
    !VERSION_RE.test(v.version) ||
    typeof v.asset !== 'string' ||
    v.asset !== `CC-Care-${v.version}-macOS-arm64.dmg` ||
    !/^([a-f0-9]{64})$/.test(v.sha256) ||
    !Number.isSafeInteger(v.size) ||
    v.size < 1 ||
    v.size > MAX
  ) {
    throw Error('更新清单内容无效');
  }
  const file = asset(release, v.asset);
  if (file.size !== v.size) throw Error('更新清单与 GitHub 文件大小不一致');
  return {
    ...v,
    downloadURL: file.browser_download_url,
    releaseURL: `https://github.com/${REPOSITORY}/releases/tag/${release.tag_name}`,
  };
}

async function check(current, deps = {}) {
  if (typeof current !== 'string') throw Error('当前版本无效');
  version(current);
  let release;
  try {
    release = JSON.parse((await bytes(`https://api.github.com/repos/${REPOSITORY}/releases/latest`, 4 * 1024 * 1024, deps.get || get)).toString('utf8'));
  } catch (e) {
    if (/^更新|HTTP|证书|超时|跳转/.test(e.message)) throw e;
    throw Error('公开发行仓库返回的发行信息无法读取');
  }
  if (release.draft || release.prerelease) throw Error('最新公开版本不是稳定发行版');
  const v = await manifest(release, deps);
  const available = newer(v.version, current);
  const verifiedPath = available ? await findVerifiedLocal(v) : null;
  const cache = cacheStatus(current, deps);
  return {
    ...v,
    currentVersion: current,
    available,
    ...(verifiedPath ? { path: verifiedPath, downloaded: true, reused: true } : {}),
    cache,
  };
}

const retryable = e => e?.statusCode === 429 || e?.statusCode >= 500 ||
  ['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'EAI_AGAIN', 'ERR_STREAM_PREMATURE_CLOSE', 'CC_UPDATE_INCOMPLETE'].includes(e?.code);
const incomplete = () => Object.assign(Error('更新下载中断或实际大小不足'), { code: 'CC_UPDATE_INCOMPLETE' });

function responseLength(response, offset, size) {
  const status = response.statusCode;
  if (status === 206 && offset > 0) {
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers?.['content-range'] || '');
    if (!range || Number(range[1]) !== offset || Number(range[2]) !== size - 1 || Number(range[3]) !== size) {
      throw Error('更新服务器返回无效的 Content-Range');
    }
  } else if (status !== 200 || response.headers?.['content-range'] !== undefined) {
    throw Error('更新服务器返回无效的下载状态');
  }
  const length = size - (status === 206 ? offset : 0);
  const declared = response.headers?.['content-length'];
  if (declared !== undefined && (!/^\d+$/.test(declared) || Number(declared) !== length)) {
    throw Error('更新服务器返回的文件大小与清单不一致');
  }
  return length;
}

async function appendDownload(fd, v, deps) {
  const offset = fs.fstatSync(fd).size;
  const response = await (deps.get || get)(v.downloadURL, {
    Accept: 'application/octet-stream',
    'Accept-Encoding': 'identity',
    ...(offset ? { Range: `bytes=${offset}-` } : {}),
  });
  try {
    const length = responseLength(response, offset, v.size);
    if (response.headers?.['content-encoding'] && response.headers['content-encoding'] !== 'identity') {
      throw Error('更新服务器返回不支持的文件编码');
    }
    let position = offset;
    if (response.statusCode === 200 && offset) {
      fs.ftruncateSync(fd, 0);
      position = 0;
    }
    let total = 0;
    for await (const chunk of response) {
      if (total + chunk.length > length) throw Error('更新文件超出清单大小');
      let written = 0;
      while (written < chunk.length) {
        const n = fs.writeSync(fd, chunk, written, chunk.length - written, position + written);
        if (n === 0) throw Error('无法写入安装包分片');
        written += n;
      }
      position += written;
      total += written;
    }
    if (total !== length) throw incomplete();
  } finally {
    response.destroy();
  }
}

async function download(current, deps = {}) {
  const v = await check(current, deps);
  if (!v.available) return v;
  if (v.path && v.downloaded) return { ...v, reused: true };

  const base = root();
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  if (!isExistingDir(base) || !isExistingDir(path.dirname(base))) throw Error('更新缓存目录不安全');
  const dir = path.join(base, v.version);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!isExistingDir(dir)) throw Error('更新版本目录不安全');
  const release = claimDownload(dir);
  const target = path.join(dir, v.asset);
  const partial = path.join(dir, `.download-${v.sha256}.part`);
  let fd, owned = false;
  try {
    if (await fileMatchesManifest(target, v.size, v.sha256)) {
      return { ...v, path: target, downloaded: true, reused: true, cache: cacheStatus(current, deps) };
    }
    if (fs.existsSync(target) && isMounted(target, readMountedImages(deps))) {
      throw Error('目标安装包正在访达中挂载，请先推出磁盘映像后再重新下载');
    }
    fd = fs.openSync(partial, fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK, 0o600);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || (process.getuid && stat.uid !== process.getuid()) || (stat.mode & 0o077)) {
      throw Error('更新下载分片权限或类型异常');
    }
    owned = true;
    if (stat.size > v.size) throw Error('更新分片超出清单大小');
    for (let attempt = 0; fs.fstatSync(fd).size < v.size; attempt++) {
      try { await appendDownload(fd, v, deps); break; }
      catch (e) {
        if (!retryable(e) || attempt >= RETRY_DELAYS.length) throw e;
        await (deps.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms))))(RETRY_DELAYS[attempt]);
      }
    }
    fs.fsyncSync(fd);
    if (!await fileMatchesManifest(partial, v.size, v.sha256)) throw Error('安装包 SHA256 校验失败');
    fs.renameSync(partial, target);
    return { ...v, path: target, downloaded: true, reused: false, cache: cacheStatus(current, deps) };
  } catch (e) {
    if (owned && !retryable(e)) fs.rmSync(partial, { force: true });
    throw e;
  } finally {
    try { if (fd !== undefined) fs.closeSync(fd); }
    finally { release(); }
  }
}

module.exports = {
  check,
  download,
  cacheStatus,
  cleanup,
  root,
  legacyRoot,
  parseHdiutilPlist,
  repository: REPOSITORY,
  publicKey: PUBLIC_KEY,
};
