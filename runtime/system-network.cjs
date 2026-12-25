'use strict';
const { execFileSync } = require('node:child_process');
const os = require('node:os');
const net = require('node:net');
function parseInfo(text) {
  const mode = text.match(/^IPv6:\s*(.+)$/m)?.[1]?.trim().toLowerCase();
  return { ipv6: mode === 'off' ? 'off' : mode || 'unknown', disabledVerified: mode === 'off' };
}
function resolverCategory(ip) {
  if (ip === '127.0.0.1' || ip === '::1') return 'loopback';
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|fe[89ab]|f[cd])/i.test(ip)) return 'private-or-link-local';
  return net.isIP(ip) ? 'public' : 'unknown';
}
function inspect() {
  if (process.platform !== 'darwin') return { supported: false, modified: false };
  const run = args => execFileSync('/usr/sbin/networksetup', args, { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] });
  const services = [];
  try {
    const list = run(['-listallnetworkservices']).split('\n').slice(1).filter(x => x && !x.startsWith('*'));
    for (const name of list) {
      try {
        const info = parseInfo(run(['-getinfo', name])); const dns = run(['-getdnsservers', name]).split('\n').filter(x => net.isIP(x));
        services.push({ name, ...info, explicitDNS: dns.length ? dns.map(resolverCategory) : ['automatic-or-unreported'], routerDNSNeedsSeparateCheck: dns.some(x => resolverCategory(x) === 'private-or-link-local') });
      } catch { services.push({ name, ipv6: 'unknown', disabledVerified: false }); }
    }
  } catch { return { supported: true, modified: false, error: 'networksetup-unavailable', services, activeServiceVerified: false }; }
  const nonLinkLocalIPv6Observed = Object.values(os.networkInterfaces()).flat().some(x => !x.internal && x.family === 'IPv6' && !/^fe[89ab]/i.test(x.address));
  return { supported: true, modified: false, services, nonLinkLocalIPv6Observed, activeServiceVerified: false, browserDoH: 'unverified', automaticResolvers: 'use-scutil-dns-on-target-machine' };
}
module.exports = { parseInfo, resolverCategory, inspect };
