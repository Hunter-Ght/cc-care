'use strict';
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const YAML = require('./dependencies.cjs')('yaml');

function validatePolicy(p) {
  if (!p || p.schema !== 1 || !['disable', 'preserve'].includes(p.ipv6) || !['preserve', 'strict', 'fallback'].includes(p.dns?.mode)) throw Error('Invalid network policy schema/IPv6/DNS mode');
  if (typeof p.runtimeConfigFile !== 'string' || !path.isAbsolute(p.runtimeConfigFile)) throw Error('Select the absolute generated Mihomo configuration path');
  if (p.dns.mode !== 'preserve') {
    const d = p.dns;
    if (!Number.isInteger(d.port) || d.port < 1024 || d.port > 65535) throw Error('Invalid DNS listen port');
    if (!['fake-ip', 'redir-host'].includes(d.enhancedMode)) throw Error('Choose DNS enhanced mode explicitly');
    for (const key of ['primary', 'bootstrap', 'nodeBootstrap', 'fallback']) if (!Array.isArray(d[key])) throw Error(`DNS ${key} must be an array`);
    if (!d.primary.length || !d.bootstrap.length || !d.nodeBootstrap.length) throw Error('DNS upstreams and explicit node bootstrap are required');
    for (const value of d.bootstrap) if (net.isIP(value) !== 4) throw Error('Bootstrap resolvers must be IPv4 addresses');
    const doh = (value, direct) => {
      let u; try { u = new URL(value); } catch { throw Error('Invalid DoH URL'); }
      if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash !== (direct ? '#DIRECT' : '') || /[\s\[\]]/.test(value) || !u.pathname || u.pathname === '/' || net.isIP(u.hostname) !== 4) throw Error('Use verified IPv4 HTTPS DNS URLs; only explicit bootstrap/fallback may use #DIRECT');
    };
    d.primary.forEach(x => doh(x, false)); d.nodeBootstrap.forEach(x => doh(x, true)); d.fallback.forEach(x => doh(x, true));
    if (d.mode === 'strict' && d.fallback.length) throw Error('Strict DNS cannot contain a direct fallback');
    if (d.mode === 'fallback' && !d.fallback.length) throw Error('Fallback DNS needs explicit backup resolvers');
    if (d.acknowledgeBootstrapExposure !== true) throw Error('Acknowledge direct bootstrap DNS exposure explicitly');
    if (d.mode === 'fallback' && d.acknowledgeFallbackExposure !== true) throw Error('Acknowledge backup DNS exposure explicitly');
    if (typeof d.replacePolicies !== 'boolean') throw Error('Choose whether reviewed existing DNS policies may be replaced');
  }
  return p;
}

// Kept self-contained so the exact same implementation runs in the Verge script.
function applyPolicy(input, policy, route) {
  const config = JSON.parse(JSON.stringify(input));
  config.dns = config.dns || {};
  if (policy.ipv6 === 'disable') { config.ipv6 = false; config.dns.ipv6 = false; }
  const d = policy.dns;
  if (d.mode === 'preserve') return config;
  if (['mixed-port', 'port', 'socks-port', 'redir-port', 'tproxy-port'].some(key => Number(config[key]) === d.port) || (config.listeners || []).some(listener => Number(listener.port) === d.port)) throw Error('CAC: DNS port conflicts with an existing proxy listener');
  for (const key of ['nameserver-policy', 'proxy-server-nameserver-policy', 'fake-ip-filter']) {
    const existing = config.dns[key];
    if (existing && Object.keys(existing).length) {
      if (!d.replacePolicies) throw Error('CAC: existing DNS policy/filter needs explicit review');
      delete config.dns[key];
    }
  }
  Object.assign(config.dns, {
    enable: true, listen: '127.0.0.1:' + d.port, 'enhanced-mode': d.enhancedMode,
    'respect-rules': false, nameserver: d.primary.map(url => url + '#' + encodeURIComponent(route)),
    'default-nameserver': d.bootstrap, 'proxy-server-nameserver': d.nodeBootstrap,
    'direct-nameserver': [], 'direct-nameserver-follow-policy': false,
    fallback: d.mode === 'fallback' ? d.fallback : [], 'fallback-lazy-query': true,
    'fallback-filter': { geoip: false, geosite: [], ipcidr: [], domain: [] },
    'prefer-h3': false,
  });
  if (d.enhancedMode === 'fake-ip' && !config.dns['fake-ip-range']) config.dns['fake-ip-range'] = '198.18.0.1/16';
  config.tun = config.tun || {};
  config.tun['dns-hijack'] = Array.from(new Set([...(config.tun['dns-hijack'] || []), 'any:53', 'tcp://any:53']));
  return config;
}
function expectedPolicy(c) {
  if (!c.networkPolicy) return null;
  return applyPolicy({}, c.networkPolicy, c.routeRoot || c.expectedNode);
}
function compareGenerated(c, config) {
  const expected = expectedPolicy(c); if (!expected) return { checked: false, violations: [], coverage: 'not-configured' };
  const violations = [];
  if (c.networkPolicy.ipv6 === 'disable' && (config.ipv6 !== false || config.dns?.ipv6 !== false)) violations.push('IPv6 must be false at both core and DNS levels');
  if (c.networkPolicy.dns.mode !== 'preserve') {
    for (const [key, value] of Object.entries(expected.dns)) {
      if (JSON.stringify(config.dns?.[key]) !== JSON.stringify(value)) violations.push(`Generated DNS field differs: ${key}`);
    }
    for (const key of ['nameserver-policy', 'proxy-server-nameserver-policy', 'fake-ip-filter']) if (config.dns?.[key] && Object.keys(config.dns[key]).length) violations.push(`Generated DNS has additional policy/filter: ${key}`);
    const hijack = config.tun?.['dns-hijack'] || [];
    if (!['any:53', 'tcp://any:53'].every(x => hijack.includes(x))) violations.push('DNS hijack must include UDP and TCP');
  }
  return { checked: true, violations, coverage: 'generated-file-only', browserDNS: 'unverified', systemDNS: 'unverified' };
}
function inspectGenerated(c) {
  if (!c.networkPolicy) return { checked: false, violations: [], coverage: 'not-configured' };
  try { return compareGenerated(c, YAML.parse(fs.readFileSync(c.networkPolicy.runtimeConfigFile, 'utf8'))); }
  catch { return { checked: false, violations: ['Generated Mihomo configuration is unavailable or invalid'], coverage: 'unavailable' }; }
}
function enforcePolicy(c, configs) {
  if (!c.networkPolicy) return;
  if (c.networkPolicy.ipv6 === 'disable' && configs.ipv6 !== false) throw Error('Runtime core IPv6 is not disabled or not observable');
  const hijack = configs.tun?.['dns-hijack'];
  if (c.networkPolicy.dns.mode !== 'preserve' && hijack && !['any:53', 'tcp://any:53'].every(x => hijack.includes(x))) throw Error('Runtime TUN DNS hijack lost UDP or TCP coverage');
  const result = inspectGenerated(c);
  if (!result.checked || result.violations.length) throw Error('Generated DNS/IPv6 policy is missing or differs from the selected policy');
}
function evidence(c) {
  return { ...inspectGenerated(c), dnsMode: c.networkPolicy?.dns.mode || 'not-configured', coreIPv6Policy: c.networkPolicy?.ipv6 || 'preserve', bootstrapDisclosure: c.networkPolicy?.dns.mode !== 'preserve' && Boolean(c.networkPolicy), fallbackDisclosure: c.networkPolicy?.dns.mode === 'fallback', systemIPv6: 'separate-macos-setting', noLeakClaim: false };
}
module.exports = { validatePolicy, applyPolicy, expectedPolicy, compareGenerated, inspectGenerated, enforcePolicy, evidence };
