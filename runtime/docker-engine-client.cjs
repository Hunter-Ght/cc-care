'use strict';
// Zero-dependency Node.js Docker Engine API client over Unix domain socket.
// Used by CC Care's built-in Apple Virtualization backend (`embedded-vz`) so users
// never need the external `docker` CLI, OrbStack, or Docker Desktop installed.

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const crypto = require('node:crypto');
const { Readable, pipeline } = require('node:stream');

const API_PREFIX = '/v1.43';

function request(socketPath, method, urlPath, { body = null, headers = {}, timeoutMs = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { Host: 'localhost', ...headers };
    let payload = null;
    if (body !== null && body !== undefined) {
      if (body instanceof Readable) {
        payload = body;
      } else if (Buffer.isBuffer(body)) {
        payload = body;
      } else if (typeof body === 'string') {
        payload = Buffer.from(body, 'utf8');
      } else {
        payload = Buffer.from(JSON.stringify(body), 'utf8');
        if (!reqHeaders['Content-Type']) reqHeaders['Content-Type'] = 'application/json';
      }
      if (!(payload instanceof Readable)) reqHeaders['Content-Length'] = String(payload.length);
    }
    const req = http.request(
      { socketPath, method, path: API_PREFIX + urlPath, headers: reqHeaders, timeout: timeoutMs },
      res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          const text = buf.toString('utf8');
          let json = null;
          try { json = text ? JSON.parse(text) : null; } catch {}
          resolve({ statusCode: res.statusCode, headers: res.headers, body: text, buffer: buf, json });
        });
      }
    );
    req.on('timeout', () => { req.destroy(Error(`Docker Engine 请求超时: ${method} ${urlPath}`)); });
    req.on('error', reject);
    if (payload instanceof Readable) {
      pipeline(payload, req, err => { if (err) reject(err); });
    } else {
      req.end(payload);
    }
  });
}

function apiError(res, fallback) {
  const msg = res?.json?.message || res?.body?.trim() || fallback;
  const err = Error(msg);
  err.statusCode = res?.statusCode;
  err.stderr = msg;
  return err;
}

function tarHeader(name, mode, size, mtime) {
  const header = Buffer.alloc(512);
  if (Buffer.byteLength(name) > 100) throw Error('Tar entry name too long: ' + name);
  header.write(name, 0, 100, 'utf8');
  header.write(mode.toString(8).padStart(7, '0') + '\0', 100, 8, 'ascii');
  header.write('0000000\0', 108, 8, 'ascii');
  header.write('0000000\0', 116, 8, 'ascii');
  header.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
  header.write(mtime.toString(8).padStart(11, '0') + '\0', 136, 12, 'ascii');
  header.fill(0x20, 148, 156);
  header.write('0', 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  return header;
}

// Minimal POSIX ustar tar builder for build contexts (Dockerfile + start.sh).
function buildTarBuffer(dir) {
  const blocks = [];
  const walk = (base, relPrefix = '') => {
    const entries = fs.readdirSync(base, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(base, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
        continue;
      }
      if (!entry.isFile()) continue;
      const content = fs.readFileSync(full);
      const st = fs.statSync(full);
      const mode = (st.mode & 0o777) || 0o644;
      blocks.push(tarHeader(rel, mode, content.length, Math.floor(st.mtimeMs / 1000)));
      if (content.length > 0) {
        blocks.push(content);
        const rem = content.length % 512;
        if (rem !== 0) blocks.push(Buffer.alloc(512 - rem, 0));
      }
    }
  };
  walk(dir);
  blocks.push(Buffer.alloc(1024, 0)); // two 512-byte zero EOF blocks
  return Buffer.concat(blocks);
}

async function putExecutable(socketPath, id, destination, file, name, maxBytes) {
  const handle = await fs.promises.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > maxBytes) throw Error('容器程序文件大小无效');
    const trailer = Buffer.alloc((512 - stat.size % 512) % 512 + 1024);
    const chunks = async function* () {
      yield tarHeader(name, 0o555, stat.size, 0);
      let transferred = 0;
      for await (const chunk of handle.createReadStream({ autoClose: false, end: stat.size - 1 })) {
        transferred += chunk.length;
        yield chunk;
      }
      if (transferred !== stat.size) throw Error('容器程序文件在传输期间发生变化');
      yield trailer;
    };
    const res = await request(socketPath, 'PUT', '/containers/' + encodeURIComponent(id) + '/archive?path=' + encodeURIComponent(destination), {
      body: Readable.from(chunks()),
      headers: { 'Content-Type': 'application/x-tar', 'Content-Length': String(512 + stat.size + trailer.length) },
      timeoutMs: 90000
    });
    if (res.statusCode !== 200) throw apiError(res, '无法把 Claude 程序写入虚拟机');
  } finally {
    await handle.close();
  }
}

// Demultiplexes Docker's 8-byte attach/exec stream header:
// byte 0 = stream type (1=stdout, 2=stderr), bytes 4..7 = big-endian frame length.
function createMuxDemuxer(onStdout, onStderr) {
  let pending = Buffer.alloc(0);
  return {
    push(chunk) {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      while (pending.length >= 8) {
        const streamType = pending[0];
        const size = pending.readUInt32BE(4);
        if (pending.length < 8 + size) break;
        const payload = pending.subarray(8, 8 + size);
        pending = pending.subarray(8 + size);
        if (streamType === 2) onStderr(payload);
        else onStdout(payload);
      }
    }
  };
}

function buildImage(socketPath, contextDir, { tag, labels = {}, onLine = null, timeoutMs = 3600000 } = {}) {
  return new Promise((resolve, reject) => {
    const tar = buildTarBuffer(contextDir);
    const params = new URLSearchParams();
    if (tag) params.set('t', tag);
    params.set('pull', '0');
    if (Object.keys(labels).length) params.set('labels', JSON.stringify(labels));
    const req = http.request(
      {
        socketPath,
        method: 'POST',
        path: `${API_PREFIX}/build?${params.toString()}`,
        headers: {
          Host: 'localhost',
          'Content-Type': 'application/x-tar',
          'Content-Length': String(tar.length)
        },
        timeout: timeoutMs
      },
      res => {
        let lineBuf = '';
        let buildErr = null;
        res.on('data', chunk => {
          lineBuf += chunk.toString('utf8');
          let nl;
          while ((nl = lineBuf.indexOf('\n')) >= 0) {
            const line = lineBuf.slice(0, nl).trim();
            lineBuf = lineBuf.slice(nl + 1);
            if (!line) continue;
            try {
              const obj = JSON.parse(line);
              if (obj.error) buildErr = obj.error;
              if (obj.stream && onLine) onLine(obj.stream);
            } catch {
              if (onLine) onLine(line + '\n');
            }
          }
        });
        res.on('end', () => {
          if (res.statusCode >= 400 || buildErr) {
            reject(Error(buildErr || `Docker build failed (HTTP ${res.statusCode})`));
          } else {
            resolve({ ok: true });
          }
        });
      }
    );
    req.on('error', reject);
    req.write(tar);
    req.end();
  });
}

function hijackStream(socketPath, rawRequestLineAndHeaders, { body = null, tty = false, stdin = null, stdout = process.stdout, stderr = process.stderr, onUpgraded = null } = {}) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(socketPath);
    let upgraded = false;
    let headBuf = Buffer.alloc(0);
    const demux = tty ? null : createMuxDemuxer(
      b => { try { stdout.write(b); } catch {} },
      b => { try { stderr.write(b); } catch {} }
    );

    const onStdinData = chunk => { try { sock.write(chunk); } catch {} };
    const onStdinEnd = () => { try { sock.end(); } catch {} };

    const detachStdin = () => {
      if (!stdin) return;
      stdin.off('data', onStdinData);
      stdin.off('end', onStdinEnd);
      try { stdin.pause(); } catch {}
    };

    const handlePayload = buf => {
      if (!buf.length) return;
      if (tty) {
        try { stdout.write(buf); } catch {}
      } else {
        demux.push(buf);
      }
    };

    sock.on('connect', () => {
      sock.write(rawRequestLineAndHeaders);
      if (body) sock.write(body);
    });

    sock.on('data', chunk => {
      if (!upgraded) {
        headBuf = Buffer.concat([headBuf, chunk]);
        const idx = headBuf.indexOf('\r\n\r\n');
        if (idx < 0) return;
        const headText = headBuf.subarray(0, idx).toString('utf8');
        const rest = headBuf.subarray(idx + 4);
        const statusLine = headText.split('\r\n')[0] || '';
        const match = /^HTTP\/1\.[01]\s+(\d+)/.exec(statusLine);
        const status = match ? Number(match[1]) : 500;
        if (status !== 101 && status !== 200) {
          sock.destroy();
          return reject(Error(`Docker hijack failed (${statusLine}): ${rest.toString('utf8').trim()}`));
        }
        upgraded = true;
        const attachStdin = () => {
          if (!stdin || sock.destroyed) return;
          stdin.on('data', onStdinData);
          stdin.on('end', onStdinEnd);
          stdin.resume();
        };
        if (onUpgraded) {
          Promise.resolve(onUpgraded()).then(attachStdin, err => {
            detachStdin();
            sock.destroy();
            reject(err);
          });
        } else {
          attachStdin();
        }
        handlePayload(rest);
        return;
      }
      handlePayload(chunk);
    });

    sock.on('error', err => {
      detachStdin();
      reject(err);
    });

    sock.on('close', () => {
      detachStdin();
      resolve();
    });
  });
}

async function startAndAttach(socketPath, id, { interactive = true, tty = false, stdin = process.stdin, stdout = process.stdout, stderr = process.stderr } = {}) {
  // Inspect container first to know if Tty was configured on the container
  const infoRes = await request(socketPath, 'GET', `/containers/${encodeURIComponent(id)}/json`);
  if (infoRes.statusCode !== 200) throw apiError(infoRes, 'No such container');
  const isTty = Boolean(tty || infoRes.json?.Config?.Tty);

  const resize = () => {
    if (!isTty || !stdout?.isTTY) return;
    const cols = stdout.columns || 80;
    const rows = stdout.rows || 24;
    request(socketPath, 'POST', `/containers/${encodeURIComponent(id)}/resize?h=${rows}&w=${cols}`).catch(() => {});
  };

  let rawPrev = null;
  if (isTty && interactive && stdin?.isTTY && typeof stdin.setRawMode === 'function') {
    rawPrev = stdin.isRaw;
    try { stdin.setRawMode(true); } catch {}
  }
  if (isTty && stdout?.isTTY) process.on('SIGWINCH', resize);

  const qs = `stream=1&stdout=1&stderr=1&stdin=${interactive ? 1 : 0}`;
  const reqHead = [
    `POST ${API_PREFIX}/containers/${encodeURIComponent(id)}/attach?${qs} HTTP/1.1`,
    'Host: localhost',
    'Connection: Upgrade',
    'Upgrade: tcp',
    '',
    ''
  ].join('\r\n');

  try {
    await hijackStream(socketPath, reqHead, {
      tty: isTty,
      stdin: interactive ? stdin : null,
      stdout,
      stderr,
      onUpgraded: async () => {
        const startRes = await request(socketPath, 'POST', `/containers/${encodeURIComponent(id)}/start`);
        if (startRes.statusCode !== 204 && startRes.statusCode !== 304) {
          throw apiError(startRes, 'Failed to start container');
        }
        resize();
      }
    });
  } finally {
    if (isTty && stdout?.isTTY) process.off('SIGWINCH', resize);
    if (rawPrev !== null && stdin?.isTTY && typeof stdin.setRawMode === 'function') {
      try { stdin.setRawMode(rawPrev); } catch {}
    }
  }

  const waitRes = await request(socketPath, 'POST', `/containers/${encodeURIComponent(id)}/wait`, { timeoutMs: 30000 });
  if (waitRes.statusCode === 200 && typeof waitRes.json?.StatusCode === 'number') {
    return waitRes.json.StatusCode;
  }
  const postInfo = await request(socketPath, 'GET', `/containers/${encodeURIComponent(id)}/json`);
  return typeof postInfo.json?.State?.ExitCode === 'number' ? postInfo.json.State.ExitCode : 1;
}

async function execInteractive(socketPath, id, cmd, { stdin = process.stdin, stdout = process.stdout, stderr = process.stderr } = {}) {
  const createRes = await request(socketPath, 'POST', `/containers/${encodeURIComponent(id)}/exec`, {
    body: {
      AttachStdin: true,
      AttachStdout: true,
      AttachStderr: true,
      Tty: false,
      Cmd: cmd
    }
  });
  if (createRes.statusCode !== 201 || !createRes.json?.Id) {
    throw apiError(createRes, 'Failed to create exec instance');
  }
  const execId = createRes.json.Id;
  const bodyBuf = Buffer.from(JSON.stringify({ Detach: false, Tty: false }), 'utf8');
  const reqHead = [
    `POST ${API_PREFIX}/exec/${encodeURIComponent(execId)}/start HTTP/1.1`,
    'Host: localhost',
    'Content-Type: application/json',
    `Content-Length: ${bodyBuf.length}`,
    'Connection: Upgrade',
    'Upgrade: tcp',
    '',
    ''
  ].join('\r\n');

  await hijackStream(socketPath, reqHead, { body: bodyBuf, tty: false, stdin, stdout, stderr });
  const inspectRes = await request(socketPath, 'GET', `/exec/${encodeURIComponent(execId)}/json`);
  return typeof inspectRes.json?.ExitCode === 'number' ? inspectRes.json.ExitCode : 0;
}

// Translates host bind paths (-v / --mount) into VirtioFS guest paths under /mnt/cccare/.
// Named Docker volumes are preserved verbatim.
// Single-file mounts inside an already-shared directory reuse that directory share;
// standalone single files (e.g., passwd/group/machine-id/host-bridge-mcp.json) are staged
// read-only inside sessionFilesRoot/<sessionId>/ so their host parent folder is never shared.
function translateMountsForVZ({ binds = [], mounts = [], sessionFilesDir, existingShares = {} }) {
  const shares = { ...existingShares };
  const dirKeyMap = new Map(); // realDir -> shareKey
  const usedShareKeys = new Set();

  // Index existing shares so we reuse stable keys
  for (const [key, spec] of Object.entries(shares)) {
    if (spec && spec.path) {
      let real = spec.path;
      try { real = fs.realpathSync(real); } catch {}
      dirKeyMap.set(real, key);
    }
  }

  const ensureDirShare = (dirPath, readOnly) => {
    let real = dirPath;
    try { real = fs.realpathSync(dirPath); } catch {}
    let key = dirKeyMap.get(real);
    if (!key) {
      key = 'd_' + crypto.createHash('sha256').update(real).digest('hex').slice(0, 12);
      dirKeyMap.set(real, key);
      shares[key] = { path: real, readOnly: Boolean(readOnly) };
    } else if (!readOnly && shares[key]?.readOnly) {
      // Upgrade share to writable if any container bind needs rw; ro binds remain :ro in Docker.
      shares[key] = { ...shares[key], readOnly: false };
    }
    usedShareKeys.add(key);
    return `/mnt/cccare/${key}`;
  };

  // First pass: register all directory mounts so file mounts inside them can reuse the same share.
  const parsedBinds = binds.map(raw => {
    const parts = raw.split(':');
    const src = parts[0];
    const dst = parts[1];
    const mode = parts[2] || '';
    const readOnly = mode.split(',').includes('ro');
    const isAbs = path.isAbsolute(src);
    let isDir = false;
    if (isAbs) {
      try { isDir = fs.statSync(src).isDirectory(); } catch {}
    }
    return { raw, src, dst, mode, readOnly, isAbs, isDir };
  });

  const parsedMounts = mounts.map(spec => {
    const kv = {};
    for (const tok of spec.split(',')) {
      const eq = tok.indexOf('=');
      if (eq >= 0) kv[tok.slice(0, eq)] = tok.slice(eq + 1);
      else kv[tok] = true;
    }
    const src = kv.src || kv.source || '';
    const dst = kv.dst || kv.target || '';
    const readOnly = Boolean(kv.readonly || kv.ro);
    let isDir = false;
    if (path.isAbsolute(src)) {
      try { isDir = fs.statSync(src).isDirectory(); } catch {}
    }
    return { kv, src, dst, readOnly, isDir };
  });

  for (const b of parsedBinds) {
    if (b.isAbs && b.isDir) ensureDirShare(b.src, b.readOnly);
  }
  for (const m of parsedMounts) {
    if (path.isAbsolute(m.src) && m.isDir) ensureDirShare(m.src, m.readOnly);
  }

  let stagedIdx = 0;
  let stageDir = null;
  let stageKey = null;

  const mapFilePath = (filePath, readOnly) => {
    let real = filePath;
    try { real = fs.realpathSync(filePath); } catch {}
    // Check if inside any already-registered shared directory (longest prefix first)
    let bestDir = null;
    let bestKey = null;
    for (const [sharedReal, key] of dirKeyMap.entries()) {
      if (real === sharedReal || real.startsWith(sharedReal + path.sep)) {
        if (!bestDir || sharedReal.length > bestDir.length) {
          bestDir = sharedReal;
          bestKey = key;
        }
      }
    }
    if (bestDir) {
      usedShareKeys.add(bestKey);
      const rel = path.relative(bestDir, real).split(path.sep).join('/');
      return `/mnt/cccare/${bestKey}/${rel}`;
    }
    // Standalone file (e.g., passwd, group, machine-id, host-bridge-mcp.json) -> stage into session dir
    if (!readOnly) {
      // Fallback: share parent directory if writable standalone file is requested
      const parent = path.dirname(real);
      const guestParent = ensureDirShare(parent, false);
      return `${guestParent}/${path.basename(real)}`;
    }
    if (!stageDir) {
      const sid = crypto.randomBytes(6).toString('hex');
      stageDir = path.join(sessionFilesDir, sid);
      fs.mkdirSync(stageDir, { recursive: true, mode: 0o700 });
      stageKey = 'f_' + sid;
      shares[stageKey] = { path: stageDir, readOnly: true };
    }
    usedShareKeys.add(stageKey);
    const stagedName = `${stagedIdx++}-${path.basename(real)}`;
    const stagedPath = path.join(stageDir, stagedName);
    fs.copyFileSync(real, stagedPath);
    fs.chmodSync(stagedPath, 0o444);
    return `/mnt/cccare/${stageKey}/${stagedName}`;
  };

  const outBinds = parsedBinds.map(b => {
    if (!b.isAbs) return b.raw; // named Docker volume
    const guestSrc = b.isDir ? ensureDirShare(b.src, b.readOnly) : mapFilePath(b.src, b.readOnly);
    return b.mode ? `${guestSrc}:${b.dst}:${b.mode}` : `${guestSrc}:${b.dst}`;
  });

  const outMounts = parsedMounts.map(m => {
    const guestSrc = m.isDir ? ensureDirShare(m.src, m.readOnly) : mapFilePath(m.src, m.readOnly);
    return {
      Type: m.kv.type || 'bind',
      Source: guestSrc,
      Target: m.dst,
      ReadOnly: m.readOnly
    };
  });

  return { binds: outBinds, mounts: outMounts, shares, stageDir, stageKey, usedShareKeys: [...usedShareKeys] };
}

// Translates host bind paths (-v / --mount) onto independent per-slot VirtioFS devices
// (/mnt/cccare-slots/s<N>) plus the immutable static session-files share
// (/mnt/cccare-static/session-files/<sid>/...).
// Security & concurrency invariant: NEVER mutates an existing slot in-place (even for ro->rw
// requests), so concurrent containers never invalidate another container's FUSE session.
// Small read-only directories (per-task skill/plugin folders) are copied into the session's
// static staging dir instead of occupying a VirtioFS slot, so slots are only consumed by
// writable project/config directories that are shared across tasks of the same project.
const STAGE_DIR_MAX_ENTRIES = 4000;
const STAGE_DIR_MAX_BYTES = 64 * 1024 * 1024;
const STAGE_DIR_MAX_DEPTH = 24;

// Measures a directory without following symlinks; returns null when it exceeds the caps or
// contains anything other than regular files, directories and symlinks.
function measureStageableDir(root, limits = {}) {
  const maxEntries = limits.maxEntries ?? STAGE_DIR_MAX_ENTRIES;
  const maxBytes = limits.maxBytes ?? STAGE_DIR_MAX_BYTES;
  let entries = 0;
  let bytes = 0;
  const walk = (dir, depth) => {
    if (depth > STAGE_DIR_MAX_DEPTH) return false;
    let names;
    try { names = fs.readdirSync(dir); } catch { return false; }
    for (const name of names) {
      if (++entries > maxEntries) return false;
      let st;
      try { st = fs.lstatSync(path.join(dir, name)); } catch { return false; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        if (!walk(path.join(dir, name), depth + 1)) return false;
      } else if (st.isFile()) {
        bytes += st.size;
        if (bytes > maxBytes) return false;
      } else {
        return false;
      }
    }
    return true;
  };
  return walk(root, 0) ? { entries, bytes } : null;
}

// Copies with bind-mount semantics: symlinks are recreated verbatim (never dereferenced on the
// host, so they resolve inside the container exactly as they would through a bind mount).
// Opens with O_NOFOLLOW and re-checks the opened inode, so a file swapped for a symlink after
// listing can never make the host copy something outside the authorized directory.
function copyRegularNoFollow(from, to, mode, budget) {
  const fd = fs.openSync(from, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let out = null;
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw Error('stage-budget');
    budget.bytes -= st.size;
    if (budget.bytes < 0) throw Error('stage-budget');
    out = fs.openSync(to, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
    const buf = Buffer.allocUnsafe(Math.min(1 << 20, Math.max(1, st.size)));
    let total = 0;
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      total += n;
      if (total > st.size) throw Error('stage-budget');
      fs.writeSync(out, buf, 0, n);
    }
    fs.fchmodSync(out, mode);
  } finally {
    if (out !== null) fs.closeSync(out);
    fs.closeSync(fd);
  }
}

// The budget is re-enforced while copying so a directory that grows after measuring cannot
// blow past the caps (the caller then falls back to a slot).
function copyStagedDir(src, dst, budget, depth = 0) {
  if (depth > STAGE_DIR_MAX_DEPTH) throw Error('stage-budget');
  const st = fs.lstatSync(src);
  fs.mkdirSync(dst, { mode: 0o700 });
  for (const name of fs.readdirSync(src)) {
    if (--budget.entries < 0) throw Error('stage-budget');
    const from = path.join(src, name);
    const to = path.join(dst, name);
    const est = fs.lstatSync(from);
    if (est.isSymbolicLink()) {
      fs.symlinkSync(fs.readlinkSync(from), to);
    } else if (est.isDirectory()) {
      copyStagedDir(from, to, budget, depth + 1);
    } else if (est.isFile()) {
      copyRegularNoFollow(from, to, (est.mode & 0o111) ? 0o555 : 0o444, budget);
    } else {
      throw Error('stage-budget');
    }
  }
  fs.chmodSync(dst, (st.mode & 0o055) | 0o700);
}

function translateMountsForVZSlots({ binds = [], mounts = [], sessionFilesDir, existingSlots = {}, maxSlots = 16, stageLimits = {} }) {
  const slots = {};
  for (const [k, spec] of Object.entries(existingSlots || {})) {
    if (spec && spec.path) {
      let real = spec.path;
      try { real = fs.realpathSync(real); } catch {}
      slots[String(k)] = { path: real, readOnly: Boolean(spec.readOnly) };
    }
  }

  const newSlots = [];
  const usedSlots = new Set();

  let stagedIdx = 0;
  let stageDir = null;
  let stageSid = null;
  const stagedDirs = new Map();
  const ensureStageDir = () => {
    if (!stageDir) {
      stageSid = crypto.randomBytes(6).toString('hex');
      stageDir = path.join(sessionFilesDir, stageSid);
      fs.mkdirSync(stageDir, { recursive: true, mode: 0o700 });
    }
    return stageDir;
  };
  const tryStageDir = real => {
    if (stagedDirs.has(real)) return stagedDirs.get(real);
    if (!sessionFilesDir || !measureStageableDir(real, stageLimits)) return null;
    const name = `${stagedIdx++}-${path.basename(real) || 'dir'}`;
    const target = path.join(ensureStageDir(), name);
    try {
      copyStagedDir(real, target, {
        entries: stageLimits.maxEntries ?? STAGE_DIR_MAX_ENTRIES,
        bytes: stageLimits.maxBytes ?? STAGE_DIR_MAX_BYTES
      });
    } catch {
      try { fs.rmSync(target, { recursive: true, force: true }); } catch {}
      return null;
    }
    const guest = `/mnt/cccare-static/session-files/${stageSid}/${name}`;
    stagedDirs.set(real, guest);
    return guest;
  };

  const findCompatibleSlot = (realTarget, needReadOnly) => {
    let best = null;
    for (const [k, spec] of Object.entries(slots)) {
      if (!needReadOnly && spec.readOnly) continue;
      if (realTarget === spec.path || realTarget.startsWith(spec.path + path.sep)) {
        if (!best || spec.path.length > best.basePath.length) {
          best = { slot: Number(k), basePath: spec.path };
        }
      }
    }
    return best;
  };

  const ensureDirSlot = (dirPath, readOnly) => {
    let real = dirPath;
    try { real = fs.realpathSync(dirPath); } catch {}
    const existing = findCompatibleSlot(real, readOnly);
    if (existing) {
      usedSlots.add(existing.slot);
      const rel = path.relative(existing.basePath, real);
      const suffix = rel ? '/' + rel.split(path.sep).join('/') : '';
      return `/mnt/cccare-slots/s${existing.slot}${suffix}`;
    }
    if (readOnly) {
      const staged = tryStageDir(real);
      if (staged) return staged;
    }
    let free = -1;
    for (let i = 0; i < maxSlots; i++) {
      if (!slots[String(i)]) {
        free = i;
        break;
      }
    }
    if (free < 0) {
      const busy = Object.values(slots).filter(s => !s.readOnly).length;
      throw Error(`内置虚拟机同时打开的可写项目文件夹已达上限（${maxSlots} 个，其中可写 ${busy} 个）。同一项目的多个任务共用一个位置；请先结束其他项目文件夹里正在运行的任务后重试`);
    }
    const spec = { path: real, readOnly: Boolean(readOnly) };
    slots[String(free)] = spec;
    newSlots.push({ slot: free, path: real, readOnly: spec.readOnly });
    usedSlots.add(free);
    return `/mnt/cccare-slots/s${free}`;
  };

  const parsedBinds = binds.map(raw => {
    const parts = raw.split(':');
    const src = parts[0];
    const dst = parts[1];
    const mode = parts[2] || '';
    const readOnly = mode.split(',').includes('ro');
    const isAbs = path.isAbsolute(src);
    let isDir = false;
    if (isAbs) {
      try { isDir = fs.statSync(src).isDirectory(); } catch {}
    }
    return { raw, src, dst, mode, readOnly, isAbs, isDir };
  });

  const parsedMounts = mounts.map(spec => {
    const kv = {};
    for (const tok of spec.split(',')) {
      const eq = tok.indexOf('=');
      if (eq >= 0) kv[tok.slice(0, eq)] = tok.slice(eq + 1);
      else kv[tok] = true;
    }
    const src = kv.src || kv.source || '';
    const dst = kv.dst || kv.target || '';
    const readOnly = Boolean(kv.readonly || kv.ro);
    let isDir = false;
    if (path.isAbsolute(src)) {
      try { isDir = fs.statSync(src).isDirectory(); } catch {}
    }
    return { kv, src, dst, readOnly, isDir };
  });

  // Pass 1a: register writable directories first so nested :ro overlays reuse the rw slot
  // (Docker still enforces :ro on the container bind mount).
  for (const b of parsedBinds) {
    if (b.isAbs && b.isDir && !b.readOnly) ensureDirSlot(b.src, false);
  }
  for (const m of parsedMounts) {
    if (path.isAbsolute(m.src) && m.isDir && !m.readOnly) ensureDirSlot(m.src, false);
  }
  // Pass 1b: register read-only directories.
  for (const b of parsedBinds) {
    if (b.isAbs && b.isDir && b.readOnly) ensureDirSlot(b.src, true);
  }
  for (const m of parsedMounts) {
    if (path.isAbsolute(m.src) && m.isDir && m.readOnly) ensureDirSlot(m.src, true);
  }

  const mapFilePath = (filePath, readOnly) => {
    let real = filePath;
    try { real = fs.realpathSync(filePath); } catch {}
    const match = findCompatibleSlot(real, readOnly);
    if (match) {
      usedSlots.add(match.slot);
      const rel = path.relative(match.basePath, real).split(path.sep).join('/');
      return `/mnt/cccare-slots/s${match.slot}/${rel}`;
    }
    if (!readOnly) {
      const guestParent = ensureDirSlot(path.dirname(real), false);
      return `${guestParent}/${path.basename(real)}`;
    }
    // Standalone read-only files (passwd, group, machine-id, host-bridge-mcp.json) live under
    // the immutable boot-time cccare-static/session-files share — zero VirtioFS mutation!
    const stagedName = `${stagedIdx++}-${path.basename(real)}`;
    const stagedPath = path.join(ensureStageDir(), stagedName);
    fs.copyFileSync(real, stagedPath);
    fs.chmodSync(stagedPath, 0o444);
    return `/mnt/cccare-static/session-files/${stageSid}/${stagedName}`;
  };

  const outBinds = parsedBinds.map(b => {
    if (!b.isAbs) return b.raw;
    const guestSrc = b.isDir ? ensureDirSlot(b.src, b.readOnly) : mapFilePath(b.src, b.readOnly);
    return b.mode ? `${guestSrc}:${b.dst}:${b.mode}` : `${guestSrc}:${b.dst}`;
  });

  const outMounts = parsedMounts.map(m => {
    const guestSrc = m.isDir ? ensureDirSlot(m.src, m.readOnly) : mapFilePath(m.src, m.readOnly);
    return {
      Type: m.kv.type || 'bind',
      Source: guestSrc,
      Target: m.dst,
      ReadOnly: m.readOnly
    };
  });

  return {
    binds: outBinds,
    mounts: outMounts,
    slots,
    newSlots,
    usedSlots: [...usedSlots].sort((a, b) => a - b),
    stageDir
  };
}

module.exports = {
  API_PREFIX,
  request,
  putExecutable,
  apiError,
  buildTarBuffer,
  createMuxDemuxer,
  buildImage,
  hijackStream,
  startAndAttach,
  execInteractive,
  translateMountsForVZ,
  translateMountsForVZSlots
};
