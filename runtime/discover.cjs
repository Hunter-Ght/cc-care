'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const YAML = require('./dependencies.cjs')('yaml');
const { execFileSync } = require('node:child_process');
const { home, profiles, readJSON } = require('./config.cjs');
const { status } = require('./guard.cjs');
function discover() {
  if (process.platform === 'win32') {
    const winApps = require('./platform/apps.cjs').discoverWindowsApps();
    const winEnv = require('./platform/apps.cjs').windowsEnv();
    const proxyClients = require('./proxy-clients.cjs').discover();
    return {
      platform: process.platform,
      architecture: process.arch,
      node: process.versions.node,
      cacHome: home(),
      proxyClients,
      clashVerge: proxyClients.find(c => c.id === 'verge'),
      vscodeSettings: path.join(winEnv.appData, 'Code', 'User', 'settings.json'),
      windowsApps: winApps,
      liveNetworkVerified: false
    };
  }
  const support = path.join(os.homedir(), 'Library', 'Application Support');
  const proxyClients=require('./proxy-clients.cjs').discover();
  return { platform: process.platform, architecture: process.arch, node: process.versions.node, cacHome: home(), proxyClients, clashVerge:proxyClients.find(c=>c.id==='verge'), vscodeSettings: path.join(support, 'Code', 'User', 'settings.json'), liveNetworkVerified: false };
}
async function doctor(live = false) {
  const result = discover(); result.profiles = [];
  for (const c of profiles()) {
    const row = { name: c.name, mode: c.mode, binaryPolicy: c.binaryPolicy, privacy: require('./privacy.cjs').status(c), isolation: 'config-directory', processFirewall: 'not-enabled' };
    row.networkPolicy = require('./network-policy.cjs').evidence(c);
    if (live && c.mode === 'guarded') { try { row.guard = await status(c); } catch { row.guard = { state: 'unavailable' }; } }
    result.profiles.push(row);
  }
  return result;
}
function secretFromConfig(source, target) {
  const { atomic } = require('./config.cjs');
  if (fs.existsSync(target)) throw Error('Secret destination already exists');
  const data = YAML.parse(fs.readFileSync(source, 'utf8'));
  if (typeof data?.secret !== 'string' || !data.secret.trim()) throw Error('No controller secret in this config');
  atomic(target, data.secret + '\n'); return { written: path.resolve(target), content: 'redacted' };
}
module.exports = { discover, doctor, secretFromConfig };
