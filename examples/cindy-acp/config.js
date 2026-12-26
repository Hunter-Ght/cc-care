'use strict';
const fs = require('node:fs');
const path = require('node:path');

function readConfig() {
  const file = path.join(__dirname, 'config.local.json');
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > 16384) throw new Error('Expected small regular configuration file');
  const value = JSON.parse(fs.readFileSync(file, 'utf8'));
  const keys = ['node', 'gateway', 'agent', 'adapter', 'claudeExecutable', 'workspace', 'agentArgs'];
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !keys.includes(key))) throw new Error('Unexpected configuration');
  const hasAgent = Object.hasOwn(value, 'agent');
  const hasAdapter = Object.hasOwn(value, 'adapter');
  const hasClaude = Object.hasOwn(value, 'claudeExecutable');
  if ((hasAgent && (hasAdapter || hasClaude)) || (!hasAgent && !(hasAdapter && hasClaude))) {
    throw new Error('Choose either agent or a complete adapter/claudeExecutable pair');
  }
  const result = {};
  const routeKeys = hasAgent ? ['agent'] : ['adapter', 'claudeExecutable'];
  for (const key of ['node', 'gateway', 'workspace', ...routeKeys]) {
    if (typeof value[key] !== 'string' || !path.isAbsolute(value[key]) || value[key].includes('\0')) {
      throw new Error('Paths must be explicit and absolute');
    }
    const resolved = fs.realpathSync(value[key]);
    const info = fs.statSync(resolved);
    if (key === 'workspace' ? (!info.isDirectory() || resolved === path.parse(resolved).root) : !info.isFile()) throw new Error('Invalid configured path');
    if (key === 'node' || routeKeys.includes(key)) fs.accessSync(resolved, fs.constants.X_OK);
    result[key] = resolved;
  }
  if (!Array.isArray(value.agentArgs) || value.agentArgs.length > 32 ||
      value.agentArgs.some(arg => typeof arg !== 'string' || arg.length > 4096 || arg.includes('\0'))) {
    throw new Error('Agent arguments must be an explicit string array');
  }
  result.agentArgs = value.agentArgs;
  return result;
}
module.exports = { readConfig };
