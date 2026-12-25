'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const home = () => path.resolve(process.env.CAC_HOME || path.join(os.homedir(), '.cac'));
function name(value) {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(value || '')) throw Error('Invalid environment name');
  return value;
}
const envDir = n => path.join(home(), 'envs', name(n));
const hash = s => crypto.createHash('sha256').update(s).digest('hex');
const fingerprint = c => hash(JSON.stringify(c));
function syncDir(dir) {
  if (process.platform === 'win32') return;
  let fd;
  try {
    fd = fs.openSync(dir, fs.constants.O_RDONLY);
    fs.fsyncSync(fd);
  } catch (e) {
    if (!['EINVAL', 'EPERM', 'EBADF', 'EISDIR', 'ENOSYS'].includes(e?.code)) throw e;
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
  }
}
function atomic(file, value, mode = 0o600) {
  const relative=path.relative(path.join(home(),'envs'),path.resolve(file)),parts=relative.split(path.sep);
  if(parts.length>1&&/^[a-zA-Z0-9_-]{1,64}$/.test(parts[0]))require('./environment-delete.cjs').assertAvailable(parts[0]);
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    const fd = fs.openSync(tmp, 'wx', mode);
    try {
      fs.writeFileSync(fd, value);
      try { fs.fsyncSync(fd); } catch (e) { if (!['EINVAL', 'EPERM', 'EBADF', 'ENOSYS'].includes(e?.code)) throw e; }
    } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
    syncDir(dir);
  } finally { fs.rmSync(tmp, { force: true }); }
}
const writeJSON = (file, value) => atomic(file, JSON.stringify(value, null, 2) + '\n');
const readJSON = file => JSON.parse(fs.readFileSync(file, 'utf8'));
function loopback(host) { return ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host); }
function validate(c) {
  if (c.schema !== 1) throw Error('Unsupported profile schema; explicit migration required');
  name(c.name);
  require('./provider-nodes.cjs').validate(c);
  require('./proxy-clients.cjs').validateBinding(c);
  if (!['guarded', 'proxy', 'isolated'].includes(c.mode)) throw Error('Unknown network mode');
  if (!['bundled', 'managed'].includes(c.binaryPolicy)) throw Error('Invalid binary policy');
  if (c.binary && !path.isAbsolute(c.binary)) throw Error('Claude binary must use an absolute path');
  if (!['stealth', 'paranoid', 'transparent'].includes(c.telemetry)) throw Error('Invalid telemetry mode');
  if (c.hooksVerified === true) throw Error('The legacy hooksVerified flag is unsafe; use cac privacy verify/enable');
  if (c.privacy && !['off', 'verified'].includes(c.privacy.mode)) throw Error('Invalid privacy mode');
  if (c.privacy?.mode === 'verified' && c.telemetry !== 'paranoid') throw Error('Verified privacy requires paranoid telemetry policy');
  require('./telemetry.cjs').validateNonessential(c.nonessentialTraffic);
  if (!path.isAbsolute(c.configDir)) throw Error('Config directory must be absolute');
  if (c.controller?.secretFile && !path.isAbsolute(c.controller.secretFile)) throw Error('Secret file must use an absolute path');
  if (c.rulesHostSuffixes?.length) {
    if (!Array.isArray(c.rulesHostSuffixes)) throw Error('Developer domain suffixes must be an array');
    for (const suffix of c.rulesHostSuffixes) {
      if (typeof suffix !== 'string' || !/^[a-z0-9]+(?:[.-][a-z0-9]+)*\.[a-z]{2,}$/.test(suffix) || ['anthropic.com', 'claude.ai', 'claude.com'].some(p => p === suffix || p.endsWith('.' + suffix) || suffix.endsWith('.' + p))) throw Error('Invalid or protected developer domain suffix');
    }
    const rules = new URL(c.rulesUpstream);
    if (rules.protocol !== 'http:' || !loopback(rules.hostname) || !rules.port || Number(rules.port) === c.guardPort) throw Error('Developer domains require a separate loopback rules proxy');
  }
  if (c.region) {require('./region.cjs').validatePolicy(c.region);if(c.mode!=='guarded')throw Error('Exit-IP region protection requires guarded mode');}
  if (c.region && (c.rulesHostSuffixes||[]).some(s=>require('./region.cjs').HOSTS.some(h=>h===s||h.endsWith('.'+s))))throw Error('Region providers must use the protected fixed route');
  if (c.browser) { require('./browser.cjs').validate(c.browser); if (c.mode !== 'guarded') throw Error('Login browser requires guarded mode'); }
  if (c.processFirewall && c.processFirewall !== 'disabled') throw Error('Strict process firewall is not supported in this release');
  if (c.networkPolicy) {
    if (c.mode !== 'guarded') throw Error('Network policy requires a guarded profile');
    require('./network-policy.cjs').validatePolicy(c.networkPolicy);
    if (c.networkPolicy.dns.mode !== 'preserve' && [c.guardPort, Number(new URL(c.upstream).port)].includes(c.networkPolicy.dns.port)) throw Error('DNS port overlaps a proxy port');
  }
  if (c.mode !== 'isolated') {
    const u = new URL(c.upstream);
    if (!['http:', 'https:', 'socks5:'].includes(u.protocol)) throw Error('Unsupported upstream protocol');
    if (!u.port || !Number(u.port)) throw Error('Upstream needs an explicit port');
  }
  if (c.mode === 'guarded') {
    const u = new URL(c.upstream);
    if (!loopback(u.hostname) || u.protocol !== 'http:') throw Error('Guarded mode requires a local Mihomo HTTP/mixed listener');
    if (!c.expectedNode || ['DIRECT', 'REJECT', 'PASS', 'GLOBAL', 'COMPATIBLE'].includes(c.expectedNode.toUpperCase())) throw Error('Choose one concrete proxy node');
    if (!/^[A-Z]{2}$/.test(c.expectedCountry || '')) throw Error('Guarded mode requires a two-letter expected country');
    if (!c.controller) throw Error('Guarded mode requires a controller');
    if (!c.controller.socketPath) {
      const controller = new URL(c.controller.url);
      if (controller.protocol !== 'http:' || !loopback(controller.hostname) || controller.username || controller.password || controller.pathname !== '/' || controller.search || controller.hash) throw Error('Controller must use a loopback HTTP URL or Unix socket');
    } else if (!path.isAbsolute(c.controller.socketPath) && !String(c.controller.socketPath).startsWith('\\\\.\\pipe\\')) throw Error('Controller socket must be absolute');
    for (const [k, min, max] of [['guardPort', 1024, 65535], ['intervalMs', 250, 60000], ['ttlMs', 1000, 120000], ['timeoutMs', 250, 15000]]) {
      if (!Number.isInteger(c[k]) || c[k] < min || c[k] > max) throw Error(`Invalid ${k}`);
    }
    if (c.ttlMs < c.intervalMs || Number(u.port) === c.guardPort) throw Error('Invalid guard timing or overlapping ports');
    if (new URL(c.probeUrl).protocol !== 'https:') throw Error('Exit probe must use HTTPS');
    if (c.routeRoot && !c.routeRoot.trim()) throw Error('Invalid route root');
  }
  require('./private-engine.cjs').validate(c);
  return c;
}
function load(n) { require('./environment-delete.cjs').assertAvailable(n); return validate(readJSON(path.join(envDir(n), 'managed.json'))); }
function profiles() {
  const base = path.join(home(), 'envs');
  return fs.existsSync(base) ? fs.readdirSync(base).filter(n => /^[\w-]+$/.test(n) && fs.existsSync(path.join(base, n, 'managed.json')) && !require('./environment-delete.cjs').state(n)).map(load) : [];
}
function create(n, options = {}) {
  name(n);require('./environment-delete.cjs').assertAvailable(n);
  const dir = envDir(n);
  const file = path.join(dir, 'managed.json');
  if (fs.existsSync(file)) throw Error('Profile already exists');
  if(options.nodeProvider && options.routeRoot === undefined) options={...options,routeRoot:require('./provider-nodes.cjs').groupName({name:n})};
  const c = validate({ schema: 1, name: n, mode: 'guarded', binaryPolicy: 'bundled', telemetry: 'paranoid',
    configDir: path.join(dir, '.claude'), guardPort: 17900 + profiles().length,
    upstream: 'http://127.0.0.1:17899', controller: { url: 'http://127.0.0.1:9090' },
    routeRoot: null, expectedNode: '', expectedCountry: '', intervalMs: 5000, ttlMs: 15000, timeoutMs: 5000,
    probeUrl: 'https://www.cloudflare.com/cdn-cgi/trace', requireTun: true, ...options });
  for (const other of profiles()) {
    if (c.configDir === other.configDir) throw Error('Each profile needs a distinct config directory');
    if (c.mode === 'guarded' && other.mode === 'guarded') {
      const a = [c.guardPort, Number(new URL(c.upstream).port)]; const b = [other.guardPort, Number(new URL(other.upstream).port)];
      if (a.some(p => b.includes(p))) throw Error('Each guarded environment needs distinct guard and upstream ports');
    }
  }
  // Fresh desktop environments reserve a new directory and immutable identity
  // provenance. Legacy CLI creation still preserves its existing import rules.
  require('./environments.cjs').validateCreation(n,c);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  // First-run work and CLI creation can bypass the desktop draft creator.
  // Never retrofit a legacy identity, an import or an existing draft.
  if (c.mode === 'guarded' && c.configDir === path.join(dir, '.claude') &&
      !require('./tool-exits.cjs').is(n) &&
      fs.readdirSync(dir).every(entry => ['desktop-settings.json','engine-plans','subscriptions','profile-plans'].includes(entry))) {
    const fp = require('./browser-fingerprint.cjs');
    require('./local-data-fs.cjs').safe(fp.file(c));
    fs.mkdirSync(path.dirname(fp.file(c)), {mode: 0o700});
    fs.writeFileSync(fp.file(c), JSON.stringify(fp.initialPolicy(n)) + '\n', {mode: 0o600, flag: 'wx'});
  }
  // Importing a legacy directory does not rewrite any existing settings or identities.
  fs.mkdirSync(c.configDir, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(path.join(c.configDir, 'settings.json'))) writeJSON(path.join(c.configDir, 'settings.json'), {});
  for (const [fileName, value] of Object.entries({ uuid: crypto.randomUUID(), machine_id: crypto.randomUUID().replaceAll('-', ''), hostname: `cac-${crypto.randomBytes(4).toString('hex')}`, mac_address: `02:${crypto.randomBytes(5).toString('hex').match(/../g).join(':')}` })) {
    if (!fs.existsSync(path.join(dir, fileName))) atomic(path.join(dir, fileName), value + '\n');
  }
  writeJSON(file, c);
  return c;
}
module.exports = { home, name, envDir, hash, fingerprint, atomic, writeJSON, readJSON, loopback, validate, load, profiles, create };
