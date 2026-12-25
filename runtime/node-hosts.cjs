'use strict';
// Scoped top-level `hosts` extraction for proxy server domains only.
//
// Borrowed in concept from Claude Cage's internal/managedproxy/node_hosts.go (MIT).
// Only entries referenced by a proxy's `server` domain (or its alias chain, depth <= 16)
// survive, and only public IPv4 targets are accepted. Entries never reach Mihomo's
// runtime DNS or Claude's destination resolution.
const net = require('node:net');

const MAX_ALIAS_DEPTH = 16;

function normalizeDomain(value) {
  if (typeof value !== 'string') return '';
  const d = value.trim().replace(/\.$/, '').toLowerCase();
  if (!d || d.length > 253 || !d.includes('.') || net.isIP(d) || d.endsWith('.local')) return '';
  if (!d.split('.').every(l => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l))) return '';
  return d;
}

function isPublicIPv4(ip) {
  return require('./subscriptions.cjs').publicIPv4(ip);
}

function normalizeRawMap(rawHosts) {
  const map = new Map();
  if (!rawHosts || typeof rawHosts !== 'object' || Array.isArray(rawHosts)) return map;
  for (const [rawKey, rawVal] of Object.entries(rawHosts)) {
    const key = normalizeDomain(rawKey);
    if (!key) continue;
    const list = Array.isArray(rawVal) ? rawVal : (typeof rawVal === 'string' ? [rawVal] : []);
    const entries = [];
    for (const item of list) {
      if (typeof item !== 'string') continue;
      const v = item.trim();
      if (!v) continue;
      if (net.isIP(v) === 4) {
        if (isPublicIPv4(v)) entries.push({ kind: 'ip', value: v });
        else entries.push({ kind: 'unsafe-ip', value: v });
      } else {
        const alias = normalizeDomain(v);
        if (alias) entries.push({ kind: 'alias', value: alias });
      }
    }
    if (entries.length) map.set(key, entries);
  }
  return map;
}

function resolveFromMap(map, host) {
  const start = normalizeDomain(host);
  if (!start || !map.has(start)) return { ips: [], unsafe: false };
  const ips = [];
  let unsafe = false;
  const visited = new Set();
  const walk = (domain, depth) => {
    if (depth > MAX_ALIAS_DEPTH || visited.has(domain)) return;
    visited.add(domain);
    const entries = map.get(domain);
    if (!entries) return;
    for (const e of entries) {
      if (e.kind === 'unsafe-ip') { unsafe = true; continue; }
      if (e.kind === 'ip') { if (!ips.includes(e.value)) ips.push(e.value); }
      else if (e.kind === 'alias') walk(e.value, depth + 1);
    }
  };
  walk(start, 0);
  return { ips, unsafe };
}

function extract(rawHosts, proxies = []) {
  const map = normalizeRawMap(rawHosts);
  if (!map.size || !Array.isArray(proxies) || !proxies.length) return {};
  const serverDomains = new Set();
  for (const p of proxies) {
    const d = normalizeDomain(p?.server);
    if (d) serverDomains.add(d);
  }
  const scoped = {};
  for (const domain of serverDomains) {
    const res = resolveFromMap(map, domain);
    if (!res.unsafe && res.ips.length) {
      scoped[domain] = res.ips;
    }
  }
  return scoped;
}

function resolve(hostsMap, host) {
  const d = normalizeDomain(host);
  if (!d || !hostsMap || typeof hostsMap !== 'object' || Array.isArray(hostsMap)) return { ips: [], unsafe: false };
  const raw = hostsMap[d];
  if (!raw) return { ips: [], unsafe: false };
  const list = Array.isArray(raw) ? raw : (typeof raw === 'string' ? [raw] : []);
  const ips = [];
  let unsafe = false;
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const v = item.trim();
    if (net.isIP(v) === 4) {
      if (isPublicIPv4(v)) { if (!ips.includes(v)) ips.push(v); }
      else unsafe = true;
    } else if (net.isIP(v) === 6) {
      unsafe = true;
    }
  }
  return { ips, unsafe };
}

module.exports = {
  MAX_ALIAS_DEPTH,
  normalizeDomain,
  extract,
  resolve
};
