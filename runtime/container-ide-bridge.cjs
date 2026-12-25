'use strict';
// Narrow, authenticated per-session IDE WebSocket bridge for dedicated VSCode + container backend.
// Only forwards verified WebSocket upgrades matching the dedicated VSCode lockfile's authToken
// to that single validated 127.0.0.1:<idePort> listener. Never exposes general host loopback ports.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const cfg = require('./config.cjs');
const io = require('./local-data-fs.cjs');

const HEADER_LIMIT = 16384;
const HEADER_TIMEOUT_MS = 5000;
const MAX_SOCKETS = 8;

function parsePort(value) {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  return Number.isInteger(n) && n >= 10000 && n <= 65535 ? n : null;
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function parentPid(pid, deps = {}) {
  if (deps.parentPid) return deps.parentPid(pid);
  if (process.platform === 'win32') return null;
  try {
    const out = cp.execFileSync('/bin/ps', ['-o', 'ppid=', '-p', String(pid)], {
      encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    const p = Number(out);
    return Number.isInteger(p) && p > 0 ? p : null;
  } catch { return null; }
}

function verifyOwnerPid(c, lockPid, deps = {}) {
  if (deps.verifyPid) return Boolean(deps.verifyPid(c, lockPid));
  if (!pidAlive(lockPid)) return false;
  const hostFile = path.join(cfg.envDir(c.name), 'vscode', 'host-status.json');
  try {
    io.safe(hostFile);
    const st = fs.lstatSync(hostFile);
    if (!st.isFile() || st.isSymbolicLink() || st.size > 65536) return false;
    const host = cfg.readJSON(hostFile);
    if (!host || host.stopped === true || !Number.isInteger(host.pid) || host.pid <= 1 || !pidAlive(host.pid)) return false;
    // VSCode extension writes process.ppid into the IDE lockfile; accept either the
    // dedicated extension host PID itself or an ancestor within 6 hops.
    let cur = host.pid;
    for (let depth = 0; depth <= 6 && cur && cur > 1; depth++) {
      if (cur === lockPid) return true;
      const next = parentPid(cur, deps);
      if (!next || next === cur) break;
      cur = next;
    }
    return false;
  } catch { return false; }
}

function workspaceMatches(realCwd, folders) {
  if (!Array.isArray(folders) || !folders.length) return false;
  for (const folder of folders) {
    if (typeof folder !== 'string' || !path.isAbsolute(folder) || folder.includes('\0')) continue;
    let realFolder;
    try { realFolder = fs.realpathSync(folder); } catch { continue; }
    if (realCwd === realFolder || realCwd.startsWith(realFolder.endsWith(path.sep) ? realFolder : realFolder + path.sep)) {
      return true;
    }
  }
  return false;
}

function readLockFile(file) {
  io.safe(file);
  const st = fs.lstatSync(file);
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size > 16384 || (require('./platform/posix.cjs').mode(st) & 0o077) !== 0) {
    return null;
  }
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let data;
  try { data = JSON.parse(fs.readFileSync(fd, 'utf8')); } finally { fs.closeSync(fd); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  if (data.transport !== 'ws' || data.runningInWindows !== false) return null;
  if (!Number.isInteger(data.pid) || data.pid <= 1) return null;
  if (typeof data.authToken !== 'string' || data.authToken.length < 16 || data.authToken.length > 256 || /[\r\n\0]/.test(data.authToken)) return null;
  if (!Array.isArray(data.workspaceFolders) || !data.workspaceFolders.length) return null;
  return data;
}

function discoverLock(c, cwd, deps = {}) {
  try {
    cfg.name(c.name);
    if (!c.configDir || c.configDir !== path.join(cfg.envDir(c.name), '.claude')) return null;
    const ideDir = path.join(c.configDir, 'ide');
    io.safe(ideDir);
    if (!fs.existsSync(ideDir)) return null;
    const dirStat = fs.lstatSync(ideDir);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return null;
    const realCwd = fs.realpathSync(cwd);
    const preferred = parsePort(deps.preferredPort);
    const entries = fs.readdirSync(ideDir);
    const matches = [];
    for (const name of entries) {
      const m = /^(\d{5})\.lock$/.exec(name);
      if (!m) continue;
      const port = parsePort(m[1]);
      if (!port) continue;
      if (preferred && port !== preferred) continue;
      const file = path.join(ideDir, name);
      let data;
      try { data = readLockFile(file); } catch { continue; }
      if (!data) continue;
      if (!workspaceMatches(realCwd, data.workspaceFolders)) continue;
      if (!verifyOwnerPid(c, data.pid, deps)) continue;
      matches.push({
        port,
        pid: data.pid,
        authToken: data.authToken,
        ideName: typeof data.ideName === 'string' ? data.ideName.slice(0, 64) : 'Visual Studio Code',
        lockFile: file
      });
    }
    if (matches.length !== 1) return null;
    return matches[0];
  } catch { return null; }
}

function timingSafeEquals(actual, expected) {
  if (typeof actual !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(actual, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function parseUpgradeHead(headBuf, expectedToken) {
  if (!Buffer.isBuffer(headBuf) || headBuf.length === 0 || headBuf.length > HEADER_LIMIT) {
    return { ok: false, reason: 'invalid-head-size' };
  }
  const text = headBuf.toString('latin1');
  const lines = text.split('\r\n');
  if (lines.length < 2) return { ok: false, reason: 'malformed-request' };
  // Strictly GET HTTP/1.1 only — refuses CONNECT, POST, arbitrary HTTP methods.
  if (!/^GET \/[^\r\n ]* HTTP\/1\.1$/.test(lines[0])) {
    return { ok: false, reason: 'method-refused' };
  }
  const headers = Object.create(null);
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) break;
    const sep = line.indexOf(':');
    if (sep <= 0) return { ok: false, reason: 'malformed-header' };
    const key = line.slice(0, sep).trim().toLowerCase();
    const val = line.slice(sep + 1).trim();
    if (key in headers) {
      if (key === 'x-claude-code-ide-authorization' || key === 'upgrade') {
        return { ok: false, reason: 'duplicate-security-header' };
      }
      headers[key] = headers[key] + ', ' + val;
    } else {
      headers[key] = val;
    }
  }
  if ((headers.upgrade || '').toLowerCase() !== 'websocket') {
    return { ok: false, reason: 'not-websocket' };
  }
  const connTokens = (headers.connection || '').toLowerCase().split(',').map(s => s.trim());
  if (!connTokens.includes('upgrade')) {
    return { ok: false, reason: 'missing-connection-upgrade' };
  }
  if (!timingSafeEquals(headers['x-claude-code-ide-authorization'], expectedToken)) {
    return { ok: false, reason: 'unauthorized' };
  }
  return { ok: true };
}

// ---- MCP message filter -------------------------------------------------------
// VSCode's IDE server offers more than the editor integration needs: executeCode runs
// Python in the Mac's Jupyter kernel, and file operations act on any Mac path. The
// container is untrusted, so after the upgrade every WebSocket frame is parsed and only
// allowlisted JSON-RPC methods/tools pass; file arguments must stay inside the session's
// writable project folders and never name Git internals or host auto-executed files.
const MAX_MESSAGE = 16 * 1024 * 1024;
const CLIENT_METHODS = new Set(['initialize', 'ping', 'tools/list', 'tools/call']);
const ALLOWED_TOOLS = Object.freeze({
  getCurrentSelection: { required: [], optional: [] },
  getLatestSelection: { required: [], optional: [] },
  getOpenEditors: { required: [], optional: [] },
  getWorkspaceFolders: { required: [], optional: [] },
  closeAllDiffTabs: { required: [], optional: [] },
  close_tab: { required: [], optional: [] },
  getDiagnostics: { required: [], optional: ['uri'] },
  openFile: { required: ['filePath'], optional: [] },
  openDiff: { required: ['old_file_path', 'new_file_path'], optional: [] },
  checkDocumentDirty: { required: ['filePath'], optional: [] },
  saveDocument: { required: ['filePath'], optional: [] }
});

function hostExecRules() {
  const h = require('./host-exec-files.cjs');
  return { vcs: [...h.VCS_ROOT_NAMES].map(x => x.toLowerCase()), files: Object.keys(h.DEFAULTS).map(x => x.toLowerCase()) };
}

function realish(p) {
  // Real path of p, or of its nearest existing ancestor plus the missing remainder.
  let cur = p; const rest = [];
  for (let i = 0; i < 64; i++) {
    try { return path.join(fs.realpathSync(cur), ...rest.reverse()); } catch {}
    const parent = path.dirname(cur); if (parent === cur) return null;
    rest.push(path.basename(cur)); cur = parent;
  }
  return null;
}

function allowedPath(value, roots) {
  if (typeof value !== 'string' || !value || value.length > 4096 || value.includes('\0')) return false;
  let p = value;
  if (/^file:/i.test(p)) { try { p = require('node:url').fileURLToPath(p); } catch { return false; } }
  if (!path.isAbsolute(p)) return false;
  const shown = path.resolve(p), real = realish(shown);
  if (!real) return false;
  const rules = hostExecRules();
  for (const root of roots || []) {
    if (typeof root !== 'string' || !path.isAbsolute(root)) continue;
    for (const candidate of [shown, real]) {
      const rel = path.relative(root, candidate);
      if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
      const lower = rel.split(path.sep).join('/').toLowerCase();
      if (lower.split('/').some(seg => rules.vcs.includes(seg))) return false;
      if (rules.files.some(f => lower === f || lower.startsWith(f + '/'))) return false;
      // Both the given and the resolved form must stay inside a root.
      const other = candidate === shown ? real : shown;
      if ((roots || []).some(r => { const x = path.relative(r, other); return !x.startsWith('..') && !path.isAbsolute(x); })) return true;
    }
  }
  return false;
}

function checkToolCall(params, roots) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return 'invalid';
  const rule = Object.hasOwn(ALLOWED_TOOLS, params.name) ? ALLOWED_TOOLS[params.name] : null;
  if (!rule) return 'tool';
  const args = params.arguments === undefined ? {} : params.arguments;
  if (!args || typeof args !== 'object' || Array.isArray(args)) return 'invalid';
  for (const key of rule.required) if (!allowedPath(args[key], roots)) return 'path';
  for (const key of rule.optional) if (args[key] !== undefined && !allowedPath(args[key], roots)) return 'path';
  return null;
}

// Decides one complete client message. Returns {forward} or {reply, drop}.
function filterClientMessage(text, roots) {
  let msg;
  try { msg = JSON.parse(text); } catch { return { drop: true }; }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return { drop: true };
  const id = msg.id;
  if (msg.method === undefined) return { forward: text };
  if (typeof msg.method !== 'string') return { drop: true };
  if (msg.method.startsWith('notifications/')) return { forward: text };
  const refuse = why => id === undefined ? { drop: true } : msg.method === 'tools/call'
    ? { reply: JSON.stringify({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: `CC Care isolated container: editor operation refused (${why})` }] } }) }
    : { reply: JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method refused by CC Care isolated container' } }) };
  if (!CLIENT_METHODS.has(msg.method)) return refuse('method');
  if (msg.method === 'tools/call') { const why = checkToolCall(msg.params, roots); if (why) return refuse(why); }
  return { forward: text };
}

// Server replies listing tools only advertise the allowlisted ones.
function filterServerMessage(text) {
  let msg;
  try { msg = JSON.parse(text); } catch { return text; }
  if (msg && typeof msg === 'object' && !Array.isArray(msg) && msg.result && Array.isArray(msg.result.tools)) {
    msg.result.tools = msg.result.tools.filter(t => t && Object.hasOwn(ALLOWED_TOOLS, t.name));
    return JSON.stringify(msg);
  }
  return text;
}

function encodeFrame(opcode, payload, mask) {
  const len = payload.length;
  const head = [0x80 | opcode];
  let ext = Buffer.alloc(0);
  if (len < 126) head.push((mask ? 0x80 : 0) | len);
  else if (len < 65536) { head.push((mask ? 0x80 : 0) | 126); ext = Buffer.alloc(2); ext.writeUInt16BE(len); }
  else { head.push((mask ? 0x80 : 0) | 127); ext = Buffer.alloc(8); ext.writeBigUInt64BE(BigInt(len)); }
  if (!mask) return Buffer.concat([Buffer.from(head), ext, payload]);
  const key = crypto.randomBytes(4), body = Buffer.from(payload);
  for (let i = 0; i < body.length; i++) body[i] ^= key[i & 3];
  return Buffer.concat([Buffer.from(head), ext, key, body]);
}

// Incremental RFC 6455 reader. onMessage(text) for complete text messages,
// onControl(opcode,payload) for ping/pong/close; any protocol violation -> onError.
function frameReader({ masked, onMessage, onControl, onError }) {
  let buf = Buffer.alloc(0), parts = [], partsLen = 0, inText = false, failed = false;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const fail = why => { if (!failed) { failed = true; onError(why); } };
  return chunk => {
    if (failed) return;
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    while (!failed) {
      if (buf.length < 2) return;
      const b0 = buf[0], b1 = buf[1], fin = (b0 & 0x80) !== 0, opcode = b0 & 0x0f;
      if (b0 & 0x70) return fail('rsv');
      if (((b1 & 0x80) !== 0) !== masked) return fail('mask');
      let len = b1 & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; const big = buf.readBigUInt64BE(2); if (big > BigInt(MAX_MESSAGE)) return fail('size'); len = Number(big); off = 10; }
      if (len > MAX_MESSAGE) return fail('size');
      const keyOff = off; if (masked) off += 4;
      if (buf.length < off + len) return;
      let payload = Buffer.from(buf.subarray(off, off + len));
      if (masked) { const key = buf.subarray(keyOff, keyOff + 4); for (let i = 0; i < payload.length; i++) payload[i] ^= key[i & 3]; }
      buf = buf.subarray(off + len);
      if (opcode >= 8) {
        if (!fin || len > 125 || ![8, 9, 10].includes(opcode)) return fail('control');
        onControl(opcode, payload); continue;
      }
      if (opcode === 2) return fail('binary');
      if (opcode === 1) { if (inText) return fail('sequence'); inText = true; parts = []; partsLen = 0; }
      else if (opcode !== 0 || !inText) return fail('sequence');
      partsLen += payload.length; if (partsLen > MAX_MESSAGE) return fail('size');
      parts.push(payload);
      if (fin) {
        inText = false;
        let text; try { text = decoder.decode(Buffer.concat(parts)); } catch { return fail('utf8'); }
        parts = []; partsLen = 0;
        onMessage(text);
      }
    }
  };
}

// Removes extension negotiation so frames stay uncompressed and readable.
function stripExtensions(head) {
  return Buffer.from(head.toString('latin1').split('\r\n').filter(l => !/^sec-websocket-extensions\s*:/i.test(l)).join('\r\n'), 'latin1');
}

function createGate(target, deps = {}) {
  const idePort = parsePort(target?.port);
  if (!idePort || typeof target?.authToken !== 'string' || target.authToken.length < 16) {
    return Promise.reject(Error('Invalid IDE bridge target'));
  }
  const authToken = target.authToken;
  const sockets = new Set();
  const maxSockets = deps.maxSockets || MAX_SOCKETS;
  const headerTimeoutMs = deps.headerTimeoutMs || HEADER_TIMEOUT_MS;
  let closed = false;

  const rejectSocket = (sock, status = '403 Forbidden') => {
    try { sock.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); } catch {}
    setImmediate(() => { try { sock.destroy(); } catch {} });
  };

  const server = net.createServer(client => {
    if (closed || sockets.size >= maxSockets) {
      rejectSocket(client, '503 Service Unavailable');
      return;
    }
    sockets.add(client);
    let upstream = null;
    let decided = false;
    let buffered = Buffer.alloc(0);
    const cleanup = () => {
      clearTimeout(timer);
      sockets.delete(client);
      if (upstream) sockets.delete(upstream);
      try { client.destroy(); } catch {}
      try { upstream?.destroy(); } catch {}
    };
    const timer = setTimeout(() => {
      if (!decided) {
        decided = true;
        rejectSocket(client, '408 Request Timeout');
      }
    }, headerTimeoutMs);
    timer.unref?.();

    client.on('error', cleanup);
    client.on('close', cleanup);
    client.on('data', chunk => {
      if (decided) return;
      buffered = Buffer.concat([buffered, chunk]);
      const endIdx = buffered.indexOf('\r\n\r\n');
      if (endIdx < 0) {
        if (buffered.length > HEADER_LIMIT) {
          decided = true;
          clearTimeout(timer);
          rejectSocket(client, '431 Request Header Fields Too Large');
        }
        return;
      }
      decided = true;
      clearTimeout(timer);
      const head = buffered.subarray(0, endIdx);
      const verdict = parseUpgradeHead(head, authToken);
      if (!verdict.ok) {
        rejectSocket(client, '403 Forbidden');
        return;
      }
      client.pause();
      upstream = net.connect({ host: '127.0.0.1', port: idePort });
      sockets.add(upstream);
      upstream.on('error', cleanup);
      upstream.on('close', cleanup);
      upstream.once('connect', () => {
        if (closed || client.destroyed) { cleanup(); return; }
        const rest = buffered.subarray(endIdx + 4);
        upstream.write(Buffer.concat([stripExtensions(head), Buffer.from('\r\n\r\n')]));
        buffered = Buffer.alloc(0);
        const roots = Array.isArray(target.roots) ? target.roots : [];
        const abort = () => cleanup();
        // Client (container) -> VSCode: masked frames, every message filtered.
        const fromClient = frameReader({
          masked: true,
          onError: abort,
          onControl: (op, payload) => upstream.write(encodeFrame(op, payload, true)),
          onMessage: text => {
            const verdict = filterClientMessage(text, roots);
            if (verdict.forward !== undefined) upstream.write(encodeFrame(1, Buffer.from(verdict.forward, 'utf8'), true));
            else if (verdict.reply) client.write(encodeFrame(1, Buffer.from(verdict.reply, 'utf8'), false));
          }
        });
        // VSCode -> client: the HTTP 101 head passes as is, then frames are re-encoded.
        let serverHead = Buffer.alloc(0), upgraded = false, fromServer = null;
        upstream.on('data', chunk => {
          if (!upgraded) {
            serverHead = Buffer.concat([serverHead, chunk]);
            const i = serverHead.indexOf('\r\n\r\n');
            if (i < 0) { if (serverHead.length > HEADER_LIMIT) abort(); return; }
            const headText = serverHead.subarray(0, i).toString('latin1');
            if (!/^HTTP\/1\.1 101 /.test(headText) || /\r\nsec-websocket-extensions\s*:/i.test(headText)) { abort(); return; }
            upgraded = true;
            client.write(serverHead.subarray(0, i + 4));
            fromServer = frameReader({
              masked: false,
              onError: abort,
              onControl: (op, payload) => client.write(encodeFrame(op, payload, false)),
              onMessage: text => client.write(encodeFrame(1, Buffer.from(filterServerMessage(text), 'utf8'), false))
            });
            const tail = serverHead.subarray(i + 4); serverHead = null;
            if (tail.length) fromServer(tail);
            return;
          }
          fromServer(chunk);
        });
        client.on('data', chunk => fromClient(chunk));
        if (rest.length) fromClient(rest);
        client.resume();
      });
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      const addr = server.address();
      const gatePort = addr && typeof addr === 'object' ? addr.port : 0;
      const close = () => {
        if (closed) return Promise.resolve();
        closed = true;
        for (const s of [...sockets]) { try { s.destroy(); } catch {} }
        sockets.clear();
        return new Promise(done => {
          try { server.close(() => done()); } catch { done(); }
        });
      };
      resolve({ gatePort, idePort, close });
    });
  });
}

module.exports = { discoverLock, verifyOwnerPid, parseUpgradeHead, createGate, parsePort, ALLOWED_TOOLS, allowedPath, filterClientMessage, filterServerMessage, encodeFrame, frameReader };
