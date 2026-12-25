'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const cfg = require('./config.cjs');
// Exact macOS arm64 binaries studied offline. Version strings do not approve replacements.
const supported = require('./program-catalog.cjs').native;
function inspect(binary) {
  const hash = crypto.createHash('sha256').update(fs.readFileSync(binary)).digest('hex');
  if (!supported[hash]) throw Error('This Claude binary has no verified dedicated-browser handoff; use the supported managed Claude version');
  return { version: supported[hash], binaryHash: hash, platform: 'macOS-arm64', scope: 'selected-Node-and-Bun-system-URL-openers', realOAuthAccepted: false };
}
function inject(c, base, { privacyBridge, broker } = {}) {
  const dir = fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/private/tmp' : os.tmpdir(), 'cac-browser-handoff-'));
  fs.chmodSync(dir, 0o700);
  const bridge = path.join(dir, 'bootstrap.cjs');
  // Only compose the private bridge made by our own privacy injector. Arbitrary
  // inherited Node/Bun preload options must not enter a managed browser session.
  const previous = privacyBridge;
  let source = "'use strict';\n";
  if (previous) source += `require(${JSON.stringify(path.join(previous, 'bootstrap.cjs'))});\n`;
  source += `require(${JSON.stringify(path.join(__dirname, 'browser-handoff-hook.cjs'))});\n`;
  cfg.atomic(bridge, source);
  const helper = path.join(dir, 'browser');
  const quote = value => `'${String(value).replaceAll("'", "'\\''")}'`;
  cfg.atomic(helper, `#!/bin/sh\nexport NODE_OPTIONS= BUN_OPTIONS= CAC_PRIVACY_REPORT=\nexec ${quote(process.execPath)} ${quote(path.join(__dirname, 'browser-handoff-client.cjs'))} "$@"\n`, 0o700);
  const clean={...base};for(const key of ['CAC_BROWSER_BROKER_PORT','CAC_BROWSER_BROKER_TOKEN'])delete clean[key];
  return { ...clean, ...(broker?.environment||{}), CAC_BROWSER_HANDOFF_NAME: c.name, CAC_BROWSER_HANDOFF_HASH: cfg.fingerprint(c), CAC_BROWSER_HANDOFF_HOME: cfg.home(),
    CAC_BROWSER_HANDOFF_NODE: process.execPath, CAC_BROWSER_HANDOFF_DIR: dir, BROWSER: helper,
    NODE_OPTIONS: `--require ${JSON.stringify(bridge)}`, BUN_OPTIONS: `--preload=${bridge}` };
}
function cleanup(env) {
  const dir = env?.CAC_BROWSER_HANDOFF_DIR;
  const root = process.platform === 'darwin' ? '/private/tmp' : os.tmpdir();
  if (dir && path.dirname(dir) === root && path.basename(dir).startsWith('cac-browser-handoff-')) fs.rmSync(dir, { recursive: true, force: true });
}
module.exports = { supported, inspect, inject, cleanup };
