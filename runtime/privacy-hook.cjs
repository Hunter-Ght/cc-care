'use strict';
// Loaded before the compiled Claude application. Never writes to stdout.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
// Load the narrow offline account observer before child-process adapters. Its
// own sanitized environment must not inherit this process's writable preloads.
require('./accounts.cjs');
const dns = require('node:dns');
const net = require('node:net');
const tls = require('node:tls');
const http = require('node:http');
const https = require('node:https');
// Capture process-identity readers before this preload wraps cp/Bun APIs. Their
// UTC birth evidence must be identical in Guard and protected region processes.
const regionRuntime = require('./region.cjs');
const { Writable } = require('node:stream');
const { selected } = require('./device-command.cjs');
const telemetry = require('./telemetry.cjs');
const identity = JSON.parse(fs.readFileSync(process.env.CAC_PRIVACY_IDENTITY, 'utf8'));
const node = process.env.CAC_NODE_BIN;
const helper = path.join(__dirname, 'device-command.cjs');
if (!node || !path.isAbsolute(node) || !/^[a-f0-9-]{36}$/i.test(identity.uuid) || !/^[a-f0-9]{32}$/i.test(identity.machineId) || !/^[a-zA-Z0-9-]+$/.test(identity.hostname) || !/^(?:[a-f0-9]{2}:){5}[a-f0-9]{2}$/i.test(identity.mac) || !/^[a-zA-Z0-9]+$/.test(identity.serial)) throw Error('CAC privacy identity is invalid');
if (identity.lanIP !== undefined && !/^192\.168\.\d{1,3}\.\d{1,3}$/.test(identity.lanIP)) throw Error('CAC privacy lanIP is invalid');
const effectiveLanIP = identity.lanIP || '192.168.64.10';
const counts = { hostname: 0, mac: 0, uuidCommand: 0, machineId: 0, telemetryBlocked: 0, keychainBlocked: 0, containerApiBlocked: 0, directNetworkBlocked: 0, credentialWriteBlocked: 0 };
const containerHost = process.env.CAC_VSCODE_CONTAINER_HOST === '1';
const protectedConfigDir = containerHost && process.env.CAC_CONTAINER_CONFIG_DIR ? path.resolve(process.env.CAC_CONTAINER_CONFIG_DIR) : null;
const region = require('./region-hook.cjs').install();
const originalRead = fs.readFileSync.bind(fs);
const writeReport = process.env.CAC_PRIVACY_REPORT;
const report = { schema: 1, loaded: true, runtime: typeof Bun === 'undefined' ? 'node' : 'bun', containerHost, selfTests: {}, applicationReads: counts, coverage: containerHost ? 'vscode-container-host-isolated' : 'javascript-and-selected-device-command-apis', rawNativeAPIsCovered: false, requestPayloadsAudited: false };
if (region) report.region = { country: region.policy.country, timeZone: region.policy.timeZone, locale: region.policy.locale, languages: region.policy.languages, source: region.policy.source, verifiedAt: region.policy.verifiedAt, reads: region.reads, scope: 'javascript-and-selected-read-only-system-commands', rawNativeAPIsCovered: false, preciseLocation: 'denied-in-selected-interfaces' };
function save() {
  if (!writeReport) return;
  const temp = writeReport + '.' + process.pid + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(report), { mode: 0o600 }); fs.renameSync(temp, writeReport);
}
function error() { const e = Error('CAC telemetry request blocked'); e.code = 'CAC_TELEMETRY_BLOCKED'; return e; }
os.hostname = () => { counts.hostname++; return identity.hostname; };
const HIDDEN_IFACE = /^(?:utun|tun|tap|bridge|awdl|llw|anpi|ap|ipsec|ppp|vboxnet|vmnet|docker|feth|stf|gif)\d*$/i;
const interfaces = os.networkInterfaces.bind(os);
os.networkInterfaces = () => {
  counts.mac++; const raw = interfaces();
  const filtered = {};
  let primarySeen = false;
  for (const [name, values] of Object.entries(raw)) {
    if (!Array.isArray(values) || HIDDEN_IFACE.test(name)) continue;
    const isInternalOnly = values.every(v => v.internal);
    if (isInternalOnly) { filtered[name] = values; continue; }
    if (primarySeen) continue;
    const ipv4 = values.find(v => !v.internal && (v.family === 'IPv4' || v.family === 4));
    if (ipv4) {
      primarySeen = true;
      filtered[name] = [{ ...ipv4, address: effectiveLanIP, netmask: '255.255.255.0', mac: identity.mac, cidr: `${effectiveLanIP}/24` }];
    }
  }
  if (!primarySeen) {
    // Fallback on unusual hosts with no non-internal IPv4 interface: preserve sanitized MACs.
    for (const [name, values] of Object.entries(raw)) {
      if (!Array.isArray(values) || HIDDEN_IFACE.test(name)) continue;
      filtered[name] = values.map(info => (!info.internal && info.mac !== '00:00:00:00:00:00') ? { ...info, mac: identity.mac } : info);
    }
  }
  return filtered;
};
const machinePaths = new Set(['/etc/machine-id', '/var/lib/dbus/machine-id']);
const isMachine = value => machinePaths.has(String(value));
const asData = options => (typeof options === 'string' || options?.encoding) ? identity.machineId + '\n' : Buffer.from(identity.machineId + '\n');
fs.readFileSync = function(file, options) { if (isMachine(file)) { counts.machineId++; return asData(options); } return originalRead(file, options); };
const read = fs.readFile.bind(fs);
fs.readFile = function(file, ...args) {
  if (isMachine(file) && typeof args.at(-1) === 'function') { counts.machineId++; process.nextTick(args.at(-1), null, asData(args.length > 1 ? args[0] : null)); return; }
  return read(file, ...args);
};
const promiseRead = fs.promises.readFile.bind(fs.promises);
fs.promises.readFile = async function(file, options) { if (isMachine(file)) { counts.machineId++; return asData(options); } return promiseRead(file, options); };
if (typeof Bun !== 'undefined' && typeof Bun.file === 'function') {
  const origBunFile = Bun.file.bind(Bun);
  const virtualBunFile = (name, text) => {
    const blob = new Blob([text]);
    blob.exists = async () => true;
    blob.name = name;
    return blob;
  };
  Bun.file = function(file, options) {
    const raw = typeof file === 'string' ? file : file instanceof URL ? require('node:url').fileURLToPath(file) : '';
    const resolved = raw ? path.resolve(raw) : '';
    if (isMachine(resolved)) { counts.machineId++; return virtualBunFile(resolved, identity.machineId + '\n'); }
    if (region) {
      if (['/etc/localtime', '/private/etc/localtime'].includes(resolved)) { region.reads.localtime++; return origBunFile(path.join('/usr/share/zoneinfo', region.policy.timeZone), options); }
      if (['/etc/timezone', '/private/etc/timezone'].includes(resolved)) { region.reads.localtime++; return virtualBunFile(resolved, region.policy.timeZone + '\n'); }
    }
    return origBunFile(file, options);
  };
}
function optionsWithIdentity(options = {}) {
  if (region) options = region.childOptions(options, true);
  return { ...options, env: { ...(options.env || process.env), CAC_PRIVACY_IDENTITY: process.env.CAC_PRIVACY_IDENTITY, CAC_NODE_BIN: node, ...(containerHost ? { CAC_VSCODE_CONTAINER_HOST: '1' } : {}), NODE_OPTIONS: '', BUN_OPTIONS: '', CAC_PRIVACY_REPORT: '' } };
}
function command(file, args = [], options = {}) {
  // Bun's node:child_process implementation can re-enter Bun.spawnSync after
  // execFileSync was already routed. Never preload the adapter helper itself.
  if (file === node && args[0] === helper) return { file, args, options: optionsWithIdentity(options) };
  const kind = selected(file, args);
  if (kind) {
    if (['uuid', 'hardware', 'sysctl-uuid'].includes(kind)) counts.uuidCommand++;
    else if (kind === 'ioreg-mac') counts.mac++;
    else if (kind === 'keychain-denied') counts.keychainBlocked++;
    return { file: node, args: [helper, file, ...args], options: optionsWithIdentity(options) };
  }
  return { file, args, options: region ? region.childOptions(options) : options };
}
// Shell pipelines use env-scoped shims. Absolute device utility paths are also routed.
function shell(text) {
  const names = containerHost ? 'ioreg|hostname|ifconfig|scutil|sysctl|system_profiler|date|systemsetup|defaults|readlink|cat|CoreLocationCLI|security' : 'ioreg|hostname|ifconfig|scutil|sysctl|system_profiler|date|systemsetup|defaults|readlink|cat|CoreLocationCLI';
  const re = new RegExp(`(^|[\\s|;&(])(['"]?)(?:\\/usr\\/sbin|\\/usr\\/bin|\\/sbin|\\/bin|\\/opt\\/homebrew\\/bin|\\/usr\\/local\\/bin)\\/(${names})\\2(?=\\s|$)`, 'g');
  return String(text).replace(re, (_m, prefix, _quote, name) => `${prefix}'${path.join(process.env.CAC_PRIVACY_SHIM_DIR, name).replaceAll("'", "'\\''")}'`);
}
for (const method of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
  const original = cp[method];
  const wrapped = function(file, args, options, callback) {
    if (typeof args === 'function') { callback = args; args = []; options = {}; }
    else if (!Array.isArray(args)) { callback = typeof options === 'function' ? options : callback; options = args || {}; args = []; }
    if (typeof options === 'function') { callback = options; options = {}; }
    const c = command(file, args || [], options || {});
    return method === 'execFile' ? original.call(cp, c.file, c.args, c.options, callback) : original.call(cp, c.file, c.args, c.options);
  };
  Object.assign(wrapped, original); cp[method] = wrapped;
  if (method === 'execFile') wrapped[require('node:util').promisify.custom] = (...args) => new Promise((resolve, reject) => wrapped(...args, (err, stdout, stderr) => err ? reject(err) : resolve({ stdout, stderr })));
}
for (const method of ['exec', 'execSync']) {
  const original = cp[method]; const wrapped = function(text, options, callback) {
    if (typeof options === 'function') { callback = options; options = {}; }
    const opts = region ? region.childOptions(options || {}) : options;
    return method === 'exec' ? original.call(cp, shell(text), opts, callback) : original.call(cp, shell(text), opts);
  };
  Object.assign(wrapped, original); cp[method] = wrapped;
  if (method === 'exec') wrapped[require('node:util').promisify.custom] = (...args) => new Promise((resolve, reject) => wrapped(...args, (err, stdout, stderr) => err ? reject(err) : resolve({ stdout, stderr })));
}
if (typeof Bun !== 'undefined') {
  for (const method of ['spawn', 'spawnSync']) {
    const original = Bun[method];
    Bun[method] = function(input, options = {}) {
      const opts = Array.isArray(input) ? options : input;
      const argv = Array.isArray(input) ? input : input.cmd;
      if (!Array.isArray(argv) || !argv.length) return original.call(Bun, input, options);
      const c = command(argv[0], argv.slice(1), opts);
      return original.call(Bun, [c.file, ...c.args], c.options);
    };
  }
}
function target(input, options, secure = false) {
  try {
    if (typeof input === 'string' || input instanceof URL) return new URL(input);
    const q = input || options || {};
    if (typeof q.path === 'string' && /^https?:\/\//.test(q.path)) return new URL(q.path);
    if (q.method === 'CONNECT') return new URL('http://' + q.path);
    return new URL(`${q.protocol || (secure ? 'https:' : 'http:')}//${q.hostname || q.host || ''}${q.path || '/'}`);
  } catch { return null; }
}
const blocked = u => u && telemetry.blocked(u.hostname, u.pathname);
const ANTHROPIC_HOSTS = ['anthropic.com', 'claude.ai', 'claude.com'];
function normalizeHost(host) { return String(host || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, ''); }
function isAnthropicHost(host) {
  const h = normalizeHost(host);
  return Boolean(h) && ANTHROPIC_HOSTS.some(d => h === d || h.endsWith('.' + d));
}
function isLoopbackHost(host) {
  const h = normalizeHost(host);
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '::ffff:127.0.0.1';
}
function containerApiError() { const e = Error('CAC container mode blocks macOS extension-host Anthropic/Claude API requests'); e.code = 'CAC_CONTAINER_HOST_API_BLOCKED'; return e; }
function directNetError() { const e = Error('CAC container mode blocks direct non-loopback connections from the VSCode extension host'); e.code = 'CAC_DIRECT_NETWORK_BLOCKED'; return e; }
function directDnsError() { const e = Error('CAC container mode blocks direct non-loopback DNS resolution from the VSCode extension host'); e.code = 'CAC_DIRECT_DNS_BLOCKED'; return e; }
function credWriteError() { const e = Error('CAC container mode protects container credential files from macOS extension-host modification'); e.code = 'EACCES'; e.cacCode = 'CAC_CONTAINER_CREDENTIAL_PROTECTED'; return e; }
function resolveFsPath(file) {
  if (typeof file === 'string') return file;
  if (Buffer.isBuffer(file)) return file.toString('utf8');
  if (file instanceof URL) { try { return require('node:url').fileURLToPath(file); } catch { return ''; } }
  return '';
}
function isProtectedCredPath(file, includeRootDir = false) {
  if (!protectedConfigDir) return false;
  const raw = resolveFsPath(file);
  if (!raw) return false;
  const resolved = path.resolve(raw);
  let realRoot = protectedConfigDir;
  try { realRoot = fs.realpathSync(protectedConfigDir); } catch {}
  if (includeRootDir && (resolved === protectedConfigDir || resolved === realRoot || resolved === path.join(protectedConfigDir, 'backups') || resolved === path.join(realRoot, 'backups'))) return true;
  let dir = path.dirname(resolved);
  try { dir = fs.realpathSync(dir); } catch {}
  if (dir !== protectedConfigDir && dir !== realRoot && dir !== path.join(protectedConfigDir, 'backups') && dir !== path.join(realRoot, 'backups')) return false;
  return /^\.(?:credentials|device-keys)\.json(?:$|~|\.)/i.test(path.basename(resolved));
}
function isWriteOpenFlags(flags) {
  if (flags === undefined || flags === null) return false;
  if (typeof flags === 'string') return /[wa+x]/i.test(flags);
  if (typeof flags === 'number') return Boolean(flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_APPEND));
  return true;
}
if (protectedConfigDir) {
  for (const method of ['writeFileSync', 'appendFileSync', 'unlinkSync', 'truncateSync', 'chmodSync']) {
    const orig = fs[method].bind(fs);
    fs[method] = function(file, ...args) { if (isProtectedCredPath(file)) { counts.credentialWriteBlocked++; throw credWriteError(); } return orig(file, ...args); };
  }
  const origRmSync = fs.rmSync.bind(fs);
  fs.rmSync = function(file, ...args) { if (isProtectedCredPath(file, true)) { counts.credentialWriteBlocked++; throw credWriteError(); } return origRmSync(file, ...args); };
  const origRenameSync = fs.renameSync.bind(fs);
  fs.renameSync = function(from, to) { if (isProtectedCredPath(from, true) || isProtectedCredPath(to, true)) { counts.credentialWriteBlocked++; throw credWriteError(); } return origRenameSync(from, to); };
  const origOpenSync = fs.openSync.bind(fs);
  fs.openSync = function(file, flags, mode) { if (isProtectedCredPath(file) && isWriteOpenFlags(flags)) { counts.credentialWriteBlocked++; throw credWriteError(); } return origOpenSync(file, flags, mode); };
  const origCreateWriteStream = fs.createWriteStream.bind(fs);
  fs.createWriteStream = function(file, ...args) { if (isProtectedCredPath(file)) { counts.credentialWriteBlocked++; throw credWriteError(); } return origCreateWriteStream(file, ...args); };
  for (const method of ['writeFile', 'appendFile', 'unlink', 'truncate', 'chmod']) {
    const orig = fs[method].bind(fs);
    fs[method] = function(file, ...args) {
      if (isProtectedCredPath(file)) { counts.credentialWriteBlocked++; const cb = args.at(-1); if (typeof cb === 'function') { process.nextTick(cb, credWriteError()); return; } throw credWriteError(); }
      return orig(file, ...args);
    };
  }
  const origRm = fs.rm.bind(fs);
  fs.rm = function(file, ...args) {
    if (isProtectedCredPath(file, true)) { counts.credentialWriteBlocked++; const cb = args.at(-1); if (typeof cb === 'function') { process.nextTick(cb, credWriteError()); return; } throw credWriteError(); }
    return origRm(file, ...args);
  };
  const origRename = fs.rename.bind(fs);
  fs.rename = function(from, to, cb) {
    if (isProtectedCredPath(from, true) || isProtectedCredPath(to, true)) { counts.credentialWriteBlocked++; if (typeof cb === 'function') { process.nextTick(cb, credWriteError()); return; } throw credWriteError(); }
    return origRename(from, to, cb);
  };
  const origOpen = fs.open.bind(fs);
  fs.open = function(file, flags, ...args) {
    const hasFlags = typeof flags !== 'function';
    if (isProtectedCredPath(file) && hasFlags && isWriteOpenFlags(flags)) { counts.credentialWriteBlocked++; const cb = args.at(-1); if (typeof cb === 'function') { process.nextTick(cb, credWriteError()); return; } throw credWriteError(); }
    return origOpen(file, flags, ...args);
  };
  if (fs.promises) {
    for (const method of ['writeFile', 'appendFile', 'unlink', 'truncate', 'chmod']) {
      const orig = fs.promises[method].bind(fs.promises);
      fs.promises[method] = async function(file, ...args) { if (isProtectedCredPath(file)) { counts.credentialWriteBlocked++; throw credWriteError(); } return orig(file, ...args); };
    }
    const origPRm = fs.promises.rm.bind(fs.promises);
    fs.promises.rm = async function(file, ...args) { if (isProtectedCredPath(file, true)) { counts.credentialWriteBlocked++; throw credWriteError(); } return origPRm(file, ...args); };
    const origPRename = fs.promises.rename.bind(fs.promises);
    fs.promises.rename = async function(from, to) { if (isProtectedCredPath(from, true) || isProtectedCredPath(to, true)) { counts.credentialWriteBlocked++; throw credWriteError(); } return origPRename(from, to); };
    const origPOpen = fs.promises.open.bind(fs.promises);
    fs.promises.open = async function(file, flags, mode) { if (isProtectedCredPath(file) && isWriteOpenFlags(flags)) { counts.credentialWriteBlocked++; throw credWriteError(); } return origPOpen(file, flags, mode); };
  }
}
const observeOAuth = require('./oauth-diagnostics.cjs').create(event => {
  const entry = { ...event, observedAt: new Date().toISOString() };
  report.oauthDiagnostics = [...(report.oauthDiagnostics || []), entry].slice(-8);
  if (writeReport && event.status >= 400) require('./config.cjs').writeJSON(writeReport + '.oauth.json', { schema: 1, events: report.oauthDiagnostics });
  save();
});
function requestBlockError(u) {
  if (blocked(u)) { counts.telemetryBlocked++; return error(); }
  if (containerHost && u && isAnthropicHost(u.hostname)) { counts.containerApiBlocked++; return containerApiError(); }
  return null;
}
if (globalThis.fetch) {
  const fetch = globalThis.fetch;
  globalThis.fetch = function(input, options) { const err = requestBlockError(target(input?.url || input, options)); if (err) return Promise.reject(err); return fetch.call(this, input, options); };
}
class BlockedRequest extends Writable {
  constructor(err = error()) { super(); process.nextTick(() => this.destroy(err)); }
  _write(_chunk, _encoding, done) { done(); }
  setHeader() { return this; } getHeader() { return undefined; } removeHeader() {} getHeaders() { return {}; }
  setTimeout() { return this; } flushHeaders() {} abort() { this.destroy(); }
}
for (const [mod, secure] of [[http, false], [https, true]]) {
  const request = mod.request;
  mod.request = function(input, ...args) { const err = requestBlockError(target(input, args[0], secure)); if (err) return new BlockedRequest(err); return observeOAuth(request.call(mod, input, ...args), target(input, args[0], secure)); };
  mod.get = function(...args) { const req = mod.request(...args); req.end(); return req; };
}
function dnsBlockError(host) {
  if (telemetry.blocked(host)) { counts.telemetryBlocked++; return error(); }
  if (containerHost) {
    if (isAnthropicHost(host)) { counts.containerApiBlocked++; return containerApiError(); }
    if (host && !isLoopbackHost(host)) { counts.directNetworkBlocked++; return directDnsError(); }
  }
  return null;
}
for (const method of ['lookup', 'resolve', 'resolve4', 'resolve6']) {
  const original = dns[method];
  dns[method] = function(host, ...args) { const err = dnsBlockError(host); if (err) { const cb = args.at(-1); if (typeof cb === 'function') process.nextTick(cb, err); else throw err; return; } return original.call(dns, host, ...args); };
  if (dns.promises?.[method]) { const promise = dns.promises[method].bind(dns.promises); dns.promises[method] = function(host, ...args) { const err = dnsBlockError(host); if (err) return Promise.reject(err); return promise(host, ...args); }; }
}
function socketTarget(args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (first && typeof first === 'object') return { host: first.host || first.hostname || null, servername: first.servername || null };
  return { host: typeof args[1] === 'string' ? args[1] : null, servername: null };
}
function socketBlockError(args) {
  const { host, servername } = socketTarget(args);
  if (telemetry.blocked(host) || telemetry.blocked(servername)) { counts.telemetryBlocked++; return error(); }
  if (containerHost) {
    if (isAnthropicHost(host) || isAnthropicHost(servername)) { counts.containerApiBlocked++; return containerApiError(); }
    if (host && !isLoopbackHost(host)) { counts.directNetworkBlocked++; return directNetError(); }
  }
  return null;
}
for (const [mod, method] of [[net, 'connect'], [net, 'createConnection'], [tls, 'connect']]) {
  const original = mod[method]; mod[method] = function(...args) { const err = socketBlockError(args); if (err) { const s = new net.Socket(); process.nextTick(() => s.destroy(err)); return s; } return original.apply(mod, args); };
}
const origSocketConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function(...args) {
  const err = socketBlockError(args);
  if (err) { process.nextTick(() => this.destroy(err)); return this; }
  return origSocketConnect.apply(this, args);
};
try { require('node:module').syncBuiltinESMExports(); } catch {}

// Self-tests happen before the application. They do not connect to the network.
try {
  report.selfTests.hostname = os.hostname() === identity.hostname;
  const ifaces = os.networkInterfaces();
  report.selfTests.noVirtualInterfaces = !Object.keys(ifaces).some(n => HIDDEN_IFACE.test(n));
  const macRecords = Object.values(ifaces).flat();
  report.macSourcePresent = macRecords.some(x => !x.internal && x.mac && x.mac !== '00:00:00:00:00:00');
  report.selfTests.mac = report.macSourcePresent && macRecords.every(x => x.internal || x.mac === '00:00:00:00:00:00' || x.mac === identity.mac);
  report.selfTests.machineId = fs.readFileSync('/etc/machine-id', 'utf8').trim() === identity.machineId;
  const uuid = cp.execFileSync('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], { encoding: 'utf8' });
  report.selfTests.uuid = uuid.includes(identity.uuid);
  const sysctlUuid = cp.execFileSync('/usr/sbin/sysctl', ['-n', 'kern.uuid'], { encoding: 'utf8' }).trim();
  report.selfTests.sysctlUuid = sysctlUuid.toLowerCase() === identity.uuid.toLowerCase();
  const ioregMac = cp.execFileSync('/usr/sbin/ioreg', ['-c', 'IOEthernetInterface'], { encoding: 'utf8' });
  report.selfTests.ioregMac = ioregMac.includes(identity.mac.replaceAll(':', '').toLowerCase());
  report.selfTests.telemetryPolicy = telemetry.blocked('statsig.anthropic.com') && !telemetry.blocked('api.anthropic.com', '/v1/messages');
  if (containerHost) {
    const sec = cp.spawnSync('/usr/bin/security', ['find-generic-password', '-a', 'cac-selftest', '-s', 'cac-selftest'], { encoding: 'utf8', timeout: 3000 });
    report.selfTests.containerKeychainBlocked = sec.status === 44;
    report.selfTests.containerAnthropicBlocked = isAnthropicHost('api.anthropic.com') && isAnthropicHost('platform.claude.com') && isAnthropicHost('claude.ai') && !isAnthropicHost('127.0.0.1');
    report.selfTests.containerDirectNetworkBlocked = isLoopbackHost('127.0.0.1') && isLoopbackHost('localhost') && !isLoopbackHost('1.1.1.1') && !isLoopbackHost('example.com');
    report.selfTests.containerCredentialWriteBlocked = !protectedConfigDir || (() => { try { fs.unlinkSync(path.join(protectedConfigDir, '.credentials.json')); return false; } catch (e) { return e.cacCode === 'CAC_CONTAINER_CREDENTIAL_PROTECTED'; } })();
  }
  if (typeof Bun !== 'undefined') {
    const result = Bun.spawnSync(['/usr/sbin/ioreg', '-rd1', '-c', 'IOPlatformExpertDevice']);
    report.selfTests.bunUUID = result.exitCode === 0 && Buffer.from(result.stdout).includes(Buffer.from(identity.uuid));
  }
  if (region) Object.assign(report.selfTests, region.selfTests());
  if (Object.values(report.selfTests).some(v => !v)) throw Error('A device API self-test failed');
  if (process.env.CAC_REGION_BINDING) {
    report.regionProcessBindingStage = 'profile';
    if (!region || !process.env.CAC_ENV) throw Error('CAC region process binding is missing');
    const profile = require('./config.cjs').load(process.env.CAC_ENV);
    report.regionProcessBindingStage = 'evidence';
    const record = regionRuntime.current(profile);
    report.regionProcessBindingStage = 'binding';
    if (!record || regionRuntime.bindingHash(record) !== process.env.CAC_REGION_BINDING || region.policy.timeZone !== record.timezone || region.policy.locale !== record.locale || region.policy.country !== record.country || JSON.stringify(region.policy.languages) !== JSON.stringify(record.languages)) throw Error('CAC region process binding changed');
    report.regionProcessBindingStage = 'lease';
    const release = regionRuntime.acquire(profile, record, { role: 'privacy-process' });
    process.once('exit', release);
    report.region.processLease = true;
    report.regionProcessBindingStage = 'ready';
  }
  for (const key of Object.keys(counts)) counts[key] = 0;
  save(); process.on('exit', save);
} catch { report.failed = true; save(); throw Error('CAC privacy self-test failed; application blocked'); }
