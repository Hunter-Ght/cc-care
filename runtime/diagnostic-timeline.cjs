'use strict';
// Bounded structured timing timeline and explicit diagnostic export manifest.
//
// Persists ONLY fixed stage names, fixed service IDs, millisecond durations,
// boolean outcomes and fixed enum error codes (envs/<env>/diagnostics/timeline.json,
// 0600, max 64 entries). Never records raw IPs, domains, URLs, node names,
// credentials, raw logs or free-form error text.
const fs = require('node:fs');
const path = require('node:path');
const cfg = require('./config.cjs');
const io = require('./local-data-fs.cjs');

const MAX_ENTRIES = 64;
const STAGES = new Set([
  'lock-wait',
  'interface-query',
  'exit-probe',
  'region-lookup',
  'lease-renew',
  'recovery-wait',
  'engine-start',
  'dial-failure'
]);
const SERVICE_IDS = new Set([
  'cloudflare-www',
  'cloudflare-1111',
  'geojs',
  'ipwhois',
  'ipsb',
  'ipapi',
  'ipwhois-app',
  'guard',
  'private-engine',
  'mutation-lock',
  'unknown'
]);
const HOST_TO_SERVICE = Object.freeze({
  'www.cloudflare.com': 'cloudflare-www',
  '1.1.1.1': 'cloudflare-1111',
  'get.geojs.io': 'geojs',
  'ipwho.is': 'ipwhois',
  'api.ip.sb': 'ipsb',
  'ipapi.co': 'ipapi',
  'ipwhois.app': 'ipwhois-app'
});
const CODE_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

const EXPORT_INCLUDED = Object.freeze([
  'discovery',
  'environment-status',
  'system-network',
  'timing-timeline',
  'node-diagnosis-codes'
]);
const EXPORT_EXCLUDED = Object.freeze([
  'credentials',
  'cookies',
  'claude-conversations',
  'subscription-urls',
  'proxy-passwords',
  'raw-engine-logs',
  'private-keys',
  'raw-exit-ips'
]);

function timelineFile(envName) {
  if (envName) {
    return path.join(cfg.envDir(cfg.name(envName)), 'diagnostics', 'timeline.json');
  }
  return path.join(cfg.home(), 'diagnostics', 'timeline.json');
}

function serviceIdForHost(host) {
  const h = String(host || '').trim().toLowerCase();
  return HOST_TO_SERVICE[h] || 'unknown';
}

function sanitizeEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const stage = String(raw.stage || '');
  if (!STAGES.has(stage)) return null;
  let serviceId = String(raw.serviceId || 'unknown');
  if (!SERVICE_IDS.has(serviceId)) serviceId = serviceIdForHost(serviceId);
  const durationMs = Number.isFinite(raw.durationMs) ? Math.max(0, Math.min(3600000, Math.round(raw.durationMs))) : 0;
  const ok = raw.ok === true;
  const rawCode = typeof raw.code === 'string' ? raw.code.trim() : '';
  const code = rawCode && CODE_PATTERN.test(rawCode) ? rawCode : null;
  const at = typeof raw.at === 'string' && !Number.isNaN(Date.parse(raw.at)) ? raw.at : new Date().toISOString();
  return { at, stage, serviceId, durationMs, ok, code };
}

function read(envName = null) {
  const file = timelineFile(envName);
  const env = envName ? cfg.name(envName) : null;
  if (!fs.existsSync(file)) {
    return { schema: 1, environment: env, maxEntries: MAX_ENTRIES, entries: [] };
  }
  try {
    io.safe(file);
    const st = fs.lstatSync(file);
    if (!st.isFile() || (require('./platform/posix.cjs').mode(st) & 0o077) || st.size > 131072) {
      return { schema: 1, environment: env, maxEntries: MAX_ENTRIES, entries: [] };
    }
    const parsed = cfg.readJSON(file);
    if (!parsed || parsed.schema !== 1 || !Array.isArray(parsed.entries)) {
      return { schema: 1, environment: env, maxEntries: MAX_ENTRIES, entries: [] };
    }
    const entries = parsed.entries.map(sanitizeEntry).filter(Boolean).slice(-MAX_ENTRIES);
    return { schema: 1, environment: env, maxEntries: MAX_ENTRIES, entries };
  } catch {
    return { schema: 1, environment: env, maxEntries: MAX_ENTRIES, entries: [] };
  }
}

function record(envName, rawEntry) {
  const entry = sanitizeEntry(rawEntry);
  if (!entry) return null;
  try {
    const file = timelineFile(envName);
    const current = read(envName);
    const entries = [...current.entries, entry].slice(-MAX_ENTRIES);
    io.mkdir(path.dirname(file));
    io.write(file, { schema: 1, environment: current.environment, maxEntries: MAX_ENTRIES, entries });
    return entry;
  } catch {
    // Diagnostic telemetry must never fail or block protection operations.
    return null;
  }
}

function exportBundle(envName, payload = {}) {
  const env = envName ? cfg.name(envName) : null;
  const envTimeline = env ? read(env).entries : [];
  const globalTimeline = read(null).entries;
  return {
    ...payload,
    timeline: envTimeline,
    globalTimeline,
    manifest: {
      schema: 1,
      redactionPolicy: 'enum-codes-and-timings-only',
      included: [...EXPORT_INCLUDED],
      excluded: [...EXPORT_EXCLUDED],
      timelineEntries: envTimeline.length,
      globalTimelineEntries: globalTimeline.length
    }
  };
}

module.exports = {
  MAX_ENTRIES,
  STAGES,
  SERVICE_IDS,
  EXPORT_INCLUDED,
  EXPORT_EXCLUDED,
  serviceIdForHost,
  sanitizeEntry,
  read,
  record,
  exportBundle
};
