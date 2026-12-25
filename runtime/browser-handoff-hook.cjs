'use strict';
// Preload before the managed backend. This is a selected API boundary, not an
// operating-system restriction on unrelated apps or arbitrary native code.
const cp = require('node:child_process');
const path = require('node:path');
const { syncBuiltinESMExports } = require('node:module');
const original = Object.fromEntries(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync'].map(k => [k, cp[k].bind(cp)]));
const node = process.env.CAC_BROWSER_HANDOFF_NODE;
const helper = path.join(__dirname, 'browser-handoff-client.cjs');
if (!node || !path.isAbsolute(node) || !process.env.CAC_BROWSER_HANDOFF_NAME || !process.env.CAC_BROWSER_HANDOFF_HASH) throw Error('CAC dedicated-browser handoff is not configured');
const denied = () => Error('CAC blocked a system-browser handoff; use the dedicated browser in CAC');
const shellBrowser = text => /(?:^|[\s;&|(/])(?:open|xdg-open|sensible-browser)(?=[\s'";]|$)/.test(String(text)) && /[a-z][a-z0-9+.-]*:\/\//i.test(String(text));
function select(file, args) {
  const name = path.basename(String(file));
  if (['sh', 'bash', 'zsh', 'dash', 'ksh'].includes(name) && args.some(a => typeof a === 'string' && /^-[a-z]*c[a-z]*$/.test(a)) && args.some(shellBrowser)) throw denied();
  if (!['open', 'xdg-open', 'sensible-browser', 'start'].includes(name)) return null;
  // Never hand a URL to a general opener, even when flags are malformed. File
  // reveals via `open /some/local/path` retain their existing behavior.
  if (!args.some(a => typeof a === 'string' && /^[a-z][a-z0-9+.-]*:/i.test(a))) return null;
  const flags = new Set(['-g', '--background', '-n', '--new', '-W', '--wait-apps']);
  const targets = args.filter(a => !flags.has(a));
  if (targets.length !== 1) throw denied();
  // Keep the preload dependency-free: native Bun's bundled resolver differs
  // from Node's. The Node helper revalidates with browser.url before launch.
  const value = targets[0]; let parsed;
  try { parsed = new URL(value); } catch { throw denied(); }
  if (value.length > 16384 || /[\x00-\x20\x7f]/.test(value) || parsed.protocol !== 'https:' || parsed.username || parsed.password || (parsed.port && parsed.port !== '443') || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(parsed.hostname)) throw denied();
  return targets[0];
}
function options(value = {}) {
  const env = { ...(value.env || process.env) };
  for (const key of ['NODE_OPTIONS', 'BUN_OPTIONS', 'CAC_PRIVACY_REPORT']) delete env[key];
  // Pin routing to the parent's CAC profile rather than a child-supplied env.
  for (const key of ['CAC_BROWSER_HANDOFF_NAME', 'CAC_BROWSER_HANDOFF_HASH', 'CAC_BROWSER_HANDOFF_HOME','CAC_BROWSER_BROKER_PORT','CAC_BROWSER_BROKER_TOKEN']) env[key] = process.env[key];
  return { ...value, shell: false, env };
}
for (const method of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
  const wrapped = function(file, args, opts, callback) {
    if (typeof args === 'function') { callback = args; args = []; opts = {}; }
    else if (!Array.isArray(args)) { callback = typeof opts === 'function' ? opts : callback; opts = args || {}; args = []; }
    if (typeof opts === 'function') { callback = opts; opts = {}; }
    const target = select(file, args);
    if (target === null) return method === 'execFile' ? original[method](file, args, opts || {}, callback) : original[method](file, args, opts || {});
    const safe = options(opts);
    if (method === 'spawn') {
      safe.stdio = ['pipe', 'ignore', 'ignore'];
      const child = original.spawn(node, [helper], safe);
      child.stdin.on('error', () => {}); child.stdin.end(target);
      return child;
    }
    if (method === 'spawnSync') return original.spawnSync(node, [helper], { ...safe, input: target, stdio: ['pipe', 'ignore', 'ignore'] });
    if (method === 'execFileSync') return original.execFileSync(node, [helper], { ...safe, input: target, stdio: ['pipe', 'ignore', 'ignore'] });
    const child = original.execFile(node, [helper], safe, callback);
    child.stdin.on('error', () => {}); child.stdin.end(target); return child;
  };
  Object.assign(wrapped, cp[method]); cp[method] = wrapped;
  if (method === 'execFile') wrapped[require('node:util').promisify.custom] = (...args) => new Promise((resolve, reject) => wrapped(...args, (err, stdout, stderr) => err ? reject(denied()) : resolve({ stdout, stderr })));
}
for (const method of ['exec', 'execSync']) {
  const wrapped = function(text, ...args) {
    // Shell syntax is intentionally not parsed or rewritten; URL opener shell
    // invocations must fail closed, avoiding shell escaping and fallback chains.
    if (shellBrowser(text)) throw denied();
    return original[method](text, ...args);
  };
  Object.assign(wrapped, cp[method]); cp[method] = wrapped;
  if (method === 'exec') wrapped[require('node:util').promisify.custom] = (...args) => new Promise((resolve, reject) => wrapped(...args, (err, stdout, stderr) => err ? reject(err) : resolve({ stdout, stderr })));
}
if (typeof Bun !== 'undefined') {
  for (const method of ['spawn', 'spawnSync']) {
    const call = Bun[method].bind(Bun);
    Bun[method] = function(input, opts = {}) {
      const argv = Array.isArray(input) ? input : input?.cmd;
      const value = Array.isArray(input) ? opts : input;
      if (!Array.isArray(argv) || !argv.length) return call(input, opts);
      const target = select(argv[0], argv.slice(1));
      if (target === null) return call(input, opts);
      return call([node, helper], { ...options(value), stdin: Buffer.from(target), stdout: 'ignore', stderr: 'ignore' });
    };
  }
}
syncBuiltinESMExports();
