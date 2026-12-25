'use strict';
// Container login handoff: detects Claude OAuth login URLs printed by the
// Linux Claude CLI inside a container, opens them exclusively in this
// environment's dedicated Firefox (never the system default browser), and
// bridges single-use localhost OAuth callbacks (when redirect_uri targets
// localhost:<port>) into the container via host->container docker exec socat
// without opening any container outbound path or egress port. Falls back cleanly
// to manual auth-code paste when redirect_uri is non-local or the port is busy.
// Never logs OAuth query parameters, PKCE state, authorization codes or tokens.
const http = require('node:http');
const crypto = require('node:crypto');
const browser = require('./browser.cjs');

const ALLOWED_OAUTH_HOSTS = new Set([
  'claude.ai',
  'claude.com',
  'console.anthropic.com',
  'platform.claude.com',
  'accounts.anthropic.com'
]);
const OAUTH_PATH = /^\/(?:oauth|login)(?:\/|$)/i;
const CALLBACK_PATH = /^\/[a-zA-Z0-9._/-]{1,128}$/;
const ANSI_ESCAPE = /\x1B(?:\][^\x07\x1B]*(?:\x07|\x1B\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g;
const URL_PATTERN = /https:\/\/[^\s<>"'`)\]}]+/g;
const MAX_BUFFER = 4096;
const MAX_AUTO_OPENS = 3;
const MAX_CALLBACK_URL = 4096;
const MAX_CALLBACK_RESPONSE = 65536;
const DEFAULT_BRIDGE_TIMEOUT_MS = 300000;

function stripAnsi(text) {
  return String(text || '').replace(ANSI_ESCAPE, '');
}

function validateOAuthUrl(candidate) {
  const cleaned = String(candidate || '').trim().replace(/[.,;:!?]+$/, '');
  const validated = browser.url(cleaned);
  const parsed = new URL(validated);
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_OAUTH_HOSTS.has(host)) {
    throw Error('该链接不是 Claude / Anthropic 官方登录域名，已拒绝自动打开');
  }
  if (!OAUTH_PATH.test(parsed.pathname)) {
    throw Error('该链接不是 Claude 登录授权路径，已拒绝自动打开');
  }
  return { url: validated, host, path: parsed.pathname };
}

function parseLocalCallback(oauthUrl) {
  let parsed;
  try { parsed = new URL(oauthUrl); } catch { return null; }
  const redirectRaw = parsed.searchParams.get('redirect_uri');
  const state = parsed.searchParams.get('state') || '';
  if (!redirectRaw || !state || state.length > 512 || /[\0\r\n]/.test(state)) return null;
  let redirect;
  try { redirect = new URL(redirectRaw); } catch { return null; }
  if (redirect.protocol !== 'http:') return null;
  if (!['localhost', '127.0.0.1'].includes(redirect.hostname.toLowerCase())) return null;
  const port = Number(redirect.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return null;
  if (!CALLBACK_PATH.test(redirect.pathname) || redirect.pathname.includes('..') || redirect.username || redirect.password || redirect.search || redirect.hash) return null;
  return { port, pathname: redirect.pathname, state };
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  return ba.length === bb.length && ba.length > 0 && crypto.timingSafeEqual(ba, bb);
}

function parseContainerHttpResponse(raw) {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw || ''), 'utf8');
  const sep = buf.indexOf('\r\n\r\n');
  const altSep = sep === -1 ? buf.indexOf('\n\n') : -1;
  const splitAt = sep !== -1 ? sep : altSep;
  const step = sep !== -1 ? 4 : 2;
  if (splitAt === -1) return { statusCode: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body: Buffer.from('Login callback delivered. You may return to your terminal.') };
  const headText = buf.subarray(0, splitAt).toString('latin1');
  const body = buf.subarray(splitAt + step, splitAt + step + MAX_CALLBACK_RESPONSE);
  const lines = headText.split(/\r?\n/);
  const statusMatch = /^HTTP\/1\.[01]\s+(\d{3})\b/.exec(lines[0] || '');
  const statusCode = statusMatch ? Math.min(599, Math.max(200, Number(statusMatch[1]))) : 200;
  const headers = { 'Cache-Control': 'no-store', Connection: 'close' };
  for (const line of lines.slice(1, 32)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const val = line.slice(idx + 1).trim();
    if (!val || /[\0\r\n]/.test(val)) continue;
    if (key === 'content-type' && val.length <= 128) headers['Content-Type'] = val;
    if (key === 'location' && val.length <= 2048) {
      try {
        const loc = new URL(val);
        if (loc.protocol === 'https:' && ALLOWED_OAUTH_HOSTS.has(loc.hostname.toLowerCase())) headers.Location = val;
      } catch {}
    }
  }
  return { statusCode, headers, body };
}

async function startCallbackBridge({ port, pathname, state, forward, timeoutMs = DEFAULT_BRIDGE_TIMEOUT_MS, bindPort }) {
  if (typeof forward !== 'function') throw Error('缺少容器回调转发通道');
  let closed = false;
  let handled = false;
  const sockets = new Set();

  const server = http.createServer(async (req, res) => {
    const reply = (code, text) => {
      if (res.destroyed) return;
      res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'close' });
      res.end(text);
    };
    if (closed || handled) { req.resume(); reply(410, 'Callback bridge closed'); return; }
    if (req.method !== 'GET' || req.headers.origin) { req.resume(); reply(403, 'Callback refused'); return; }
    const rawUrl = String(req.url || '');
    if (!rawUrl || rawUrl.length > MAX_CALLBACK_URL || /[\0\r\n\s]/.test(rawUrl)) { req.resume(); reply(400, 'Invalid callback'); return; }
    let parsed;
    try { parsed = new URL(rawUrl, `http://127.0.0.1:${port}`); } catch { req.resume(); reply(400, 'Invalid callback'); return; }
    if (parsed.pathname !== pathname) { req.resume(); reply(404, 'Not found'); return; }
    const reqState = parsed.searchParams.get('state') || '';
    const hasPayload = parsed.searchParams.has('code') || parsed.searchParams.has('error');
    if (!hasPayload || !safeEqual(reqState, state)) { req.resume(); reply(403, 'State mismatch'); return; }

    handled = true;
    req.resume();
    const requestTarget = parsed.pathname + parsed.search;
    const rawHttp = `GET ${requestTarget} HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: close\r\n\r\n`;
    try {
      const containerResp = await forward(rawHttp, port);
      const out = parseContainerHttpResponse(containerResp);
      if (!res.destroyed) {
        res.writeHead(out.statusCode, out.headers);
        res.end(out.body);
      }
    } catch {
      reply(502, 'Could not deliver OAuth callback to container; paste the code into your terminal instead.');
    } finally {
      close();
    }
  });

  server.maxConnections = 4;
  server.headersTimeout = 5000;
  server.requestTimeout = 10000;
  server.on('connection', s => { sockets.add(s); s.on('error', () => {}); s.on('close', () => sockets.delete(s)); });
  server.on('clientError', (_e, s) => s.destroy());

  const listenPort = bindPort !== undefined ? bindPort : port;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(listenPort, '127.0.0.1', resolve);
  });
  const boundPort = server.address().port;

  let timer = setTimeout(() => close(), timeoutMs);
  timer.unref?.();

  function close() {
    if (closed) return;
    closed = true;
    if (timer) { clearTimeout(timer); timer = null; }
    try { server.close(); } catch {}
    try { server.closeIdleConnections?.(); } catch {}
    for (const s of sockets) { try { s.destroy(); } catch {} }
  }

  return {
    port: boundPort,
    targetPort: port,
    close,
    closed: () => closed,
    handled: () => handled
  };
}

function extractOAuthUrls(text) {
  const clean = stripAnsi(text);
  const found = [];
  const seen = new Set();
  for (const match of clean.matchAll(URL_PATTERN)) {
    const raw = match[0];
    try {
      const checked = validateOAuthUrl(raw);
      if (!seen.has(checked.url)) {
        seen.add(checked.url);
        found.push(checked.url);
      }
    } catch {
      // Ignore non-OAuth URLs printed by the CLI.
    }
  }
  return found;
}

async function openInDedicatedBrowser(c, targetUrl, deps = {}) {
  const checked = validateOAuthUrl(targetUrl);
  if (!c?.browser) {
    throw Error('这个环境尚未配置专用 Firefox，请先在 CC Care 准备专用浏览器；不会回退到系统默认浏览器。');
  }
  const openFn = deps.openBrowser || browser.open;
  await openFn(c, checked.url);
  return {
    opened: true,
    host: checked.host,
    path: checked.path,
    dedicatedBrowser: true,
    defaultBrowserChanged: false
  };
}

function createWatcher(c, deps = {}) {
  let partial = '';
  const seen = new Set();
  const pending = [];
  const bridges = [];
  const stderr = deps.stderr || process.stderr;

  function writeNotice(text) {
    try { stderr.write(text); } catch {}
  }

  function scanText(text) {
    if (!text || seen.size >= MAX_AUTO_OPENS) return;
    const urls = extractOAuthUrls(text);
    for (const u of urls) {
      if (seen.has(u) || seen.size >= MAX_AUTO_OPENS) continue;
      seen.add(u);
      const task = (async () => {
        let bridged = false;
        const cb = parseLocalCallback(u);
        if (cb && typeof deps.forwardCallback === 'function') {
          try {
            const bridge = await startCallbackBridge({
              ...cb,
              forward: deps.forwardCallback,
              timeoutMs: deps.bridgeTimeoutMs || DEFAULT_BRIDGE_TIMEOUT_MS,
              bindPort: deps.bridgeBindPort
            });
            bridges.push(bridge);
            bridged = true;
          } catch {
            bridged = false;
          }
        }
        try {
          await openInDedicatedBrowser(c, u, deps);
          if (bridged) {
            writeNotice('\n[CC Care] 已在本环境的专用 Firefox 打开 Claude 登录页，并启动单次本地回调桥接（仅宿主机向容器转发授权回调，不增加容器出口）。完成授权后将自动回传容器；若页面提示粘贴验证码，也可直接粘贴回当前终端。\n');
          } else {
            writeNotice('\n[CC Care] 已在本环境的专用 Firefox 打开 Claude 登录页。完成授权后，请复制页面上的验证码并粘贴回当前终端继续。\n');
          }
        } catch (err) {
          const reason = err?.message || '专用 Firefox 未能启动';
          writeNotice(`\n[CC Care] 未能自动打开本环境的专用 Firefox（不会改用系统默认浏览器）：${reason}\n[CC Care] 请手动复制上方登录链接到本环境的专用 Firefox 打开，完成授权后${bridged ? '自动回传容器，或' : ''}将验证码粘贴回终端。\n`);
        }
      })();
      pending.push(task);
    }
  }

  function feed(chunk) {
    const clean = stripAnsi(Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk || ''));
    if (!clean) return;
    partial = (partial + clean).slice(-MAX_BUFFER);
    const lastBreak = Math.max(partial.lastIndexOf('\n'), partial.lastIndexOf('\r'));
    if (lastBreak === -1) return;
    const complete = partial.slice(0, lastBreak + 1);
    partial = partial.slice(lastBreak + 1);
    scanText(complete);
  }

  async function flush() {
    if (partial) {
      const rest = partial;
      partial = '';
      scanText(rest);
    }
    await Promise.allSettled(pending);
  }

  function close() {
    for (const b of bridges) { try { b.close(); } catch {} }
    bridges.length = 0;
  }

  return {
    feed,
    flush,
    close,
    seenCount: () => seen.size,
    activeBridges: () => bridges.filter(b => !b.closed())
  };
}

module.exports = {
  ALLOWED_OAUTH_HOSTS,
  stripAnsi,
  validateOAuthUrl,
  parseLocalCallback,
  parseContainerHttpResponse,
  startCallbackBridge,
  extractOAuthUrls,
  openInDedicatedBrowser,
  createWatcher
};
