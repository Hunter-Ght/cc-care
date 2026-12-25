'use strict';
const net = require('node:net');
const tls = require('node:tls');
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const trust = require('./tls-trust.cjs');

const unixAgents = new Map();
function unixAgent(socketPath) {
  let agent = unixAgents.get(socketPath);
  if (!agent) {
    agent = new http.Agent({ keepAlive: true, keepAliveMsecs: 10000, maxSockets: 8, maxFreeSockets: 4 });
    unixAgents.set(socketPath, agent);
    if (unixAgents.size > 16) {
      const oldest = unixAgents.keys().next().value;
      try { unixAgents.get(oldest)?.destroy(); } catch {}
      unixAgents.delete(oldest);
    }
  }
  return agent;
}
function closeControllerPool(socketPath) {
  if (socketPath) {
    try { unixAgents.get(socketPath)?.destroy(); } catch {}
    unixAgents.delete(socketPath);
    return;
  }
  for (const agent of unixAgents.values()) { try { agent.destroy(); } catch {} }
  unixAgents.clear();
}

function controller(c, resource, timeoutMs = c.timeoutMs, opts = {}) {
  return new Promise((resolve, reject) => {
    let secret = '';
    try { c = { ...c, controller: opts.endpoint || require('./proxy-clients.cjs').endpoint(c) }; } catch (e) { return reject(e); }
    try { if (c.controller.secretFile) secret = fs.readFileSync(c.controller.secretFile, 'utf8').trim(); } catch { return reject(Error('Controller secret file unreadable')); }
    const endpoint = c.controller.socketPath ? { socketPath: c.controller.socketPath, agent: unixAgent(c.controller.socketPath) } : new URL(c.controller.url);
    const options = c.controller.socketPath ? { ...endpoint, path: resource } : { hostname: endpoint.hostname, port: endpoint.port, path: resource };
    const write = opts.method === 'PUT' || opts.method === 'DELETE';
    const req = http.request({ ...options, method: write ? opts.method : 'GET', headers: {
      Authorization: `Bearer ${secret}`, ...(opts.controlHeaders || require('./engine-access.cjs').controlHeaders(c)),
      ...(opts.body ? { 'Content-Type': 'application/json' } : {})
    } }, res => {
        const chunks = []; let size = 0;
        res.on('data', b => { size += b.length; if (size > 8 * 1024 * 1024) req.destroy(Error('Controller response too large')); else chunks.push(b); });
        res.on('end', () => {
          clearTimeout(deadline);
          if (write && res.statusCode === 204) return resolve(null);
        if (res.statusCode !== 200) return reject(Error(`Controller HTTP ${res.statusCode}`));
          try { resolve(JSON.parse(Buffer.concat(chunks))); } catch { reject(Error('Invalid controller JSON')); }
        });
        res.on('error', e => { clearTimeout(deadline); reject(e); });
      });
    const deadline = setTimeout(() => req.destroy(Object.assign(Error('Controller timeout'),{code:'CC_CONTROLLER_TIMEOUT'})), timeoutMs);
    req.on('error', error => { clearTimeout(deadline); reject(error?.code==='CC_CONTROLLER_TIMEOUT'?error:Error('Controller unavailable')); });
    req.end(opts.body ? JSON.stringify(opts.body) : undefined);
  });
}
class Reader {
  constructor(socket) {
    this.socket = socket; this.buffer = Buffer.alloc(0);
    this.onData = b => { this.buffer = Buffer.concat([this.buffer, b]); if (this.buffer.length > 65536) this.fail(Error('Proxy header too large')); else this.pump(); };
    this.onError = e => this.fail(e);
    socket.on('data', this.onData); socket.on('error', this.onError); socket.on('end', this.onError);
  }
  fail(e) { this.error = e || Error('Proxy closed'); if (this.pending) { this.pending.reject(this.error); this.pending = null; } }
  pump() {
    if (!this.pending) return;
    const p = this.pending; const count = p.until ? this.buffer.indexOf(p.until) + p.until.length : p.count;
    if ((p.until && count < p.until.length) || this.buffer.length < count) return;
    const data = this.buffer.subarray(0, count); this.buffer = this.buffer.subarray(count); this.pending = null; p.resolve(data);
  }
  read(count, until) { return new Promise((resolve, reject) => { if (this.error) return reject(this.error); this.pending = { count, until, resolve, reject }; this.pump(); }); }
  detach() {
    this.socket.pause(); this.socket.removeListener('data', this.onData); this.socket.removeListener('error', this.onError); this.socket.removeListener('end', this.onError);
    if (this.buffer.length) this.socket.unshift(this.buffer);
  }
}
async function tunnel(proxy, host, port, timeoutMs = 5000, credentials) {
  const u = new URL(proxy);if(credentials){if(u.username||u.password||u.protocol!=='http:'||!['127.0.0.1','localhost'].includes(u.hostname)||credentials.username!=='cccare-guard'||!/^([a-f0-9]{64})$/.test(credentials.password))throw Error('内核代理授权参数无效');u.username=credentials.username;u.password=credentials.password;} const secure = u.protocol === 'https:';
  if (!['http:', 'https:', 'socks5:'].includes(u.protocol)) throw Error('Unsupported proxy protocol');
  const hostname = u.hostname.replace(/^\[|\]$/g, '');
  const socket = secure ? tls.connect({ ...trust.options(), host: hostname, port: Number(u.port), servername: net.isIP(hostname) ? undefined : hostname }) : net.connect({ host: hostname, port: Number(u.port) });
  socket.on('error', () => {});
  const timer = setTimeout(() => socket.destroy(Object.assign(Error('Upstream handshake timeout'), { code: 'CC_UPSTREAM_TIMEOUT' })), timeoutMs);
  try {
    await new Promise((resolve, reject) => { socket.once(secure ? 'secureConnect' : 'connect', resolve); socket.once('error', reject); });
    const reader = new Reader(socket);
    if (u.protocol === 'socks5:') {
      const user = Buffer.from(decodeURIComponent(u.username)); const pass = Buffer.from(decodeURIComponent(u.password));
      socket.write(Buffer.from([5, 1, user.length ? 2 : 0]));
      const greeting = await reader.read(2);
      if (greeting[0] !== 5 || ![0, 2].includes(greeting[1])) throw Error('SOCKS authentication method rejected');
      if (greeting[1] === 2) {
        if (!user.length || user.length > 255 || pass.length > 255) throw Error('Invalid SOCKS credentials');
        socket.write(Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([pass.length]), pass]));
        const auth = await reader.read(2); if (auth[0] !== 1 || auth[1] !== 0) throw Error('SOCKS authentication failed');
      }
      const dest = Buffer.from(host); if (dest.length > 255) throw Error('Target name too long');
      const targetPort = Buffer.alloc(2); targetPort.writeUInt16BE(port);
      socket.write(Buffer.concat([Buffer.from([5, 1, 0, 3, dest.length]), dest, targetPort]));
      const reply = await reader.read(4);
      if (reply[0] !== 5 || reply[1] !== 0) throw Error('SOCKS CONNECT failed');
      if (reply[3] === 1) await reader.read(6);
      else if (reply[3] === 4) await reader.read(18);
      else if (reply[3] === 3) await reader.read((await reader.read(1))[0] + 2);
      else throw Error('Invalid SOCKS address type');
    } else {
      const dest = net.isIP(host) === 6 ? `[${host}]:${port}` : `${host}:${port}`;
      const auth = u.username ? `Proxy-Authorization: Basic ${Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString('base64')}\r\n` : '';
      socket.write(`CONNECT ${dest} HTTP/1.1\r\nHost: ${dest}\r\n${auth}\r\n`);
      const header = (await reader.read(0, Buffer.from('\r\n\r\n'))).toString('ascii');
      if (!/^HTTP\/1\.[01] 200\b/.test(header)) {
        const code = /^HTTP\/1\.[01] 50[234]\b/.test(header) ? 'CC_UPSTREAM_UNREACHABLE' : undefined;
        throw Object.assign(Error('Upstream CONNECT rejected'), { code });
      }
    }
    reader.detach(); clearTimeout(timer); return socket;
  } catch (error) { clearTimeout(timer); socket.destroy(); throw secure ? trust.failure(error,'upstream',hostname) : error; }
}
// The default exit probe has multi-service fallbacks across independent CAs and
// providers. Fallbacks are tried ONLY when the probe service itself failed
// (certificate, HTTP status, malformed answer, or timeout), never when an answer
// arrived contradicting the expected country or matching a disallowed region.
// Every attempt passes through the same chain inspection.
const DEFAULT_PROBE = 'https://www.cloudflare.com/cdn-cgi/trace';
const PROBE_SERVICES = Object.freeze([
  { id: 'cloudflare-www', url: 'https://www.cloudflare.com/cdn-cgi/trace', format: 'trace' },
  { id: 'cloudflare-1111', url: 'https://1.1.1.1/cdn-cgi/trace', format: 'trace' },
  { id: 'geojs', url: 'https://get.geojs.io/v1/ip/geo.json', format: 'json' },
  { id: 'ipwhois', url: 'https://ipwho.is/?fields=success,ip,country_code', format: 'json' },
  { id: 'ipsb', url: 'https://api.ip.sb/geoip', format: 'json' }
]);
const FALLBACK_PROBES = PROBE_SERVICES.slice(1).map(s => s.url);
const IP_ECHO_SERVICES = Object.freeze([
  'https://api.ipify.org',
  'https://icanhazip.com',
  'https://ifconfig.me/ip',
  'https://checkip.amazonaws.com'
]);
const PROBE_SERVICE_FAILURES = new Set(['CC_TLS_CERTIFICATE', 'CC_EXIT_PROBE_HTTP', 'CC_EXIT_PROBE_INVALID', 'CC_EXIT_PROBE_TIMEOUT']);

function parseProbeAnswer(url, text) {
  const trimmed = String(text || '').trim();
  const isJSON = !url.pathname.endsWith('/cdn-cgi/trace') && trimmed.startsWith('{');
  let ipValue = '';
  let countryValue = '';
  if (isJSON) {
    let parsed;
    try { parsed = JSON.parse(trimmed); } catch { throw Object.assign(Error('Exit probe answer is invalid'), { code: 'CC_EXIT_PROBE_INVALID' }); }
    if (!parsed || typeof parsed !== 'object' || parsed.success === false || parsed.error) {
      throw Object.assign(Error('Exit probe answer is invalid'), { code: 'CC_EXIT_PROBE_INVALID' });
    }
    ipValue = typeof parsed.ip === 'string' ? parsed.ip.trim() : '';
    const cc = typeof parsed.country_code === 'string' ? parsed.country_code : (typeof parsed.country === 'string' ? parsed.country : '');
    countryValue = cc.trim().toUpperCase();
  } else {
    const fields = Object.fromEntries(trimmed.split('\n').filter(l => l.includes('=')).map(l => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).trim()]; }));
    ipValue = fields.ip || '';
    countryValue = fields.loc || '';
  }
  if (!net.isIP(ipValue) || !/^[A-Z]{2}$/.test(countryValue)) {
    throw Object.assign(Error('Exit probe answer is invalid'), { code: 'CC_EXIT_PROBE_INVALID' });
  }
  return { ip: ipValue, country: countryValue };
}

async function probe(c, inspect, deps = {}) {
  const urls = deps.probeUrls || (c.probeUrl === DEFAULT_PROBE ? [DEFAULT_PROBE, ...FALLBACK_PROBES] : [c.probeUrl]);
  let first;
  const attempts = [];
  for (const [index, probeUrl] of urls.entries()) {
    const host = new URL(probeUrl).hostname;
    const startedAt = Date.now();
    try {
      const result = await probeOnce({ ...c, probeUrl }, inspect, deps);
      attempts.push({ service: host, ok: true, latencyMs: Math.max(0, Date.now() - startedAt), failureCode: null });
      if (index) return { ...result, probe: host, fallbackFrom: first.code, attempts };
      return Object.defineProperty({ ...result }, 'attempts', { value: attempts, enumerable: false });
    } catch (error) {
      attempts.push({ service: host, ok: false, latencyMs: Math.max(0, Date.now() - startedAt), failureCode: error?.code || 'CC_EXIT_PROBE_FAILED' });
      first ??= error;
      if (!PROBE_SERVICE_FAILURES.has(error?.code)) throw error;
    }
  }
  // Every probe service failed: report the primary failure, which names the
  // service and says this is not evidence about the node.
  if (first && typeof first === 'object') first.attempts = attempts;
  throw first;
}
async function probeOnce(c, inspect, deps = {}) {
  const url = new URL(c.probeUrl);
  const verification=(deps.tlsOptions||trust.options)();
  const socket = await tunnel(c.upstream, url.hostname, Number(url.port) || 443, c.timeoutMs, require('./engine-access.cjs').proxyCredentials(c));
  try {
    if (inspect) await inspect(socket);
    return await new Promise((resolve, reject) => {
      const agent = new https.Agent({ keepAlive: false });
      let probeTLS;
      agent.createConnection = () => {
        probeTLS = tls.connect({ ...verification, socket, servername: net.isIP(url.hostname) ? undefined : url.hostname });
        // A CONNECT can succeed while the HTTPS handshake to the checking
        // service never completes.  Node's request timeout does not reliably
        // cover that phase, so close the TLS socket explicitly.
        probeTLS.setTimeout(c.timeoutMs, () => probeTLS.destroy(Object.assign(Error('Exit probe TLS timeout'), { code: 'CC_EXIT_PROBE_TIMEOUT' })));
        return probeTLS;
      };
      const req = https.get(url, { agent, headers: { 'Accept-Encoding': 'identity', Accept: 'application/json, text/plain;q=0.9, */*;q=0.5' } }, res => {
        let text = ''; res.setEncoding('utf8');
        res.on('data', s => { text += s; if (text.length > 65536) req.destroy(Error('Exit probe too large')); });
        res.on('error', reject);
        res.on('end', () => {
          clearTimeout(deadline);
          probeTLS?.setTimeout(0);
          agent.destroy();
          if (res.statusCode !== 200) return reject(Object.assign(Error('Exit probe HTTP failure'), { code: 'CC_EXIT_PROBE_HTTP' }));
          let parsed;
          try { parsed = parseProbeAnswer(url, text); } catch (err) { return reject(err); }
          try { require('./exit-policy.cjs').assertNotMainlandExit(parsed.ip); } catch (err) { return reject(err); }
          if (parsed.country !== c.expectedCountry) return reject(Object.assign(Error('Exit country mismatch'), { code: 'CC_EXIT_COUNTRY_MISMATCH', country: parsed.country }));
          resolve({ country: parsed.country, ip: parsed.ip });
        });
      });
      const deadline = setTimeout(() => req.destroy(Object.assign(Error('Exit probe timeout'),{code:'CC_EXIT_PROBE_TIMEOUT'})), c.timeoutMs);
      req.on('error', e => { clearTimeout(deadline); probeTLS?.destroy(); agent.destroy(); reject(e); });
    });
  } catch(error) { throw trust.failure(error,'exit',url.hostname); }
  finally { socket.destroy(); }
}

async function probeIP(c, inspect, deps = {}) {
  const urls = deps.echoUrls || IP_ECHO_SERVICES;
  const verification = (deps.tlsOptions || trust.options)();
  let first;
  const attempts = [];
  for (const targetUrl of urls) {
    const url = new URL(targetUrl);
    const startedAt = Date.now();
    let socket;
    try {
      socket = await tunnel(c.upstream, url.hostname, Number(url.port) || 443, c.timeoutMs, require('./engine-access.cjs').proxyCredentials(c));
      if (inspect) await inspect(socket);
      const ip = await new Promise((resolve, reject) => {
        const agent = new https.Agent({ keepAlive: false });
        let sockTLS;
        agent.createConnection = () => {
          sockTLS = tls.connect({ ...verification, socket, servername: net.isIP(url.hostname) ? undefined : url.hostname });
          sockTLS.setTimeout(c.timeoutMs, () => sockTLS.destroy(Object.assign(Error('Exit IP echo timeout'), { code: 'CC_EXIT_PROBE_TIMEOUT' })));
          return sockTLS;
        };
        const req = https.get(url, { agent, headers: { 'Accept-Encoding': 'identity', Accept: 'text/plain' } }, res => {
          let text = ''; res.setEncoding('utf8');
          res.on('data', s => { text += s; if (text.length > 4096) req.destroy(Error('Exit IP echo too large')); });
          res.on('error', reject);
          res.on('end', () => {
            clearTimeout(deadline); sockTLS?.setTimeout(0); agent.destroy();
            if (res.statusCode !== 200) return reject(Object.assign(Error('Exit IP echo HTTP failure'), { code: 'CC_EXIT_PROBE_HTTP' }));
            const candidate = text.trim();
            if (!net.isIP(candidate)) return reject(Object.assign(Error('Exit IP echo answer is invalid'), { code: 'CC_EXIT_PROBE_INVALID' }));
            resolve(candidate);
          });
        });
        const deadline = setTimeout(() => req.destroy(Object.assign(Error('Exit IP echo timeout'), { code: 'CC_EXIT_PROBE_TIMEOUT' })), c.timeoutMs);
        req.on('error', e => { clearTimeout(deadline); sockTLS?.destroy(); agent.destroy(); reject(e); });
      });
      attempts.push({ service: url.hostname, ok: true, latencyMs: Math.max(0, Date.now() - startedAt), failureCode: null });
      return { ip, service: url.hostname, attempts };
    } catch (error) {
      const wrapped = trust.failure(error, 'exit', url.hostname);
      attempts.push({ service: url.hostname, ok: false, latencyMs: Math.max(0, Date.now() - startedAt), failureCode: wrapped?.code || 'CC_EXIT_PROBE_FAILED' });
      first ??= wrapped;
    } finally {
      socket?.destroy();
    }
  }
  if (first && typeof first === 'object') first.attempts = attempts;
  throw first || Error('Exit IP echo failed');
}

module.exports = { controller, closeControllerPool, tunnel, probe, probeOnce, probeIP, parseProbeAnswer, DEFAULT_PROBE, PROBE_SERVICES, FALLBACK_PROBES, IP_ECHO_SERVICES, PROBE_SERVICE_FAILURES };
