'use strict';
// Offline fail-closed mainland China exit IPv4 CIDR defense layer.
//
// Embedded dataset (china_ip_list, MIT, Copyright (c) 2017 Yifan Gao) sourced via
// Claude Cage commit 1e67196ade5c015f10bd75ecf5ded556dbeee9cd. Verified by SHA-256
// and prefix count on load; any corruption refuses rather than failing open.
// Complements expectedCountry verification so even a lying geolocation service
// cannot pass a mainland China exit IPv4.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');

const DATA_DIR = path.join(__dirname, 'exit-policy');
const SOURCE_FILE = path.join(DATA_DIR, 'source.json');
const DATA_FILE = path.join(DATA_DIR, 'mainland-ipv4.txt');

let cached = null;

function ipv4ToUint32(ip) {
  const parts = String(ip).split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    value = ((value << 8) | n) >>> 0;
  }
  return value;
}

function normalizeIPv4(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (net.isIP(trimmed) === 4) return trimmed;
  if (trimmed.startsWith('::ffff:')) {
    const mapped = trimmed.slice(7);
    if (net.isIP(mapped) === 4) return mapped;
  }
  return null;
}

function parseCIDRs(text) {
  const raw = [];
  for (const line of String(text).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const [ipStr, prefixStr] = trimmed.split('/');
    const base = ipv4ToUint32(ipStr);
    const prefix = Number(prefixStr);
    if (base === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
      throw Error('Mainland IPv4 CIDR dataset contains an invalid entry');
    }
    const mask = prefix === 0 ? 0 : ((0xffffffff << (32 - prefix)) >>> 0);
    const start = (base & mask) >>> 0;
    const end = (start | (~mask >>> 0)) >>> 0;
    raw.push([start, end]);
  }
  const count = raw.length;
  raw.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
  const merged = [];
  for (const [start, end] of raw) {
    if (!merged.length || start > merged[merged.length - 1][1] + 1) {
      merged.push([start, end]);
    } else if (end > merged[merged.length - 1][1]) {
      merged[merged.length - 1][1] = end;
    }
  }
  return { count, intervals: merged };
}

function loadDataset(opts = {}) {
  const sourcePath = opts.sourceFile || SOURCE_FILE;
  const dataPath = opts.dataFile || DATA_FILE;
  const meta = JSON.parse(fs.readFileSync(sourcePath, 'utf8'));
  if (!meta || meta.schema !== 1 || !/^[a-f0-9]{64}$/.test(meta.sha256 || '') || !Number.isInteger(meta.ipv4_prefixes) || meta.ipv4_prefixes < 1) {
    throw Error('Mainland IPv4 dataset metadata is invalid');
  }
  const bytes = fs.readFileSync(dataPath);
  const actualSha = crypto.createHash('sha256').update(bytes).digest('hex');
  if (actualSha !== meta.sha256) {
    throw Error('Mainland IPv4 CIDR dataset SHA-256 verification failed');
  }
  const parsed = parseCIDRs(bytes.toString('utf8'));
  if (parsed.count !== meta.ipv4_prefixes) {
    throw Error('Mainland IPv4 CIDR dataset prefix count mismatch');
  }
  return {
    sha256: actualSha,
    ipv4Prefixes: parsed.count,
    license: meta.license,
    upstream: meta.upstream,
    intervals: parsed.intervals
  };
}

function getDataset() {
  if (!cached) cached = loadDataset();
  return cached;
}

function containsUint32(intervals, target) {
  let lo = 0;
  let hi = intervals.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const [start, end] = intervals[mid];
    if (target < start) hi = mid - 1;
    else if (target > end) lo = mid + 1;
    else return true;
  }
  return false;
}

function isMainlandIPv4(ip, dataset = getDataset()) {
  const v4 = normalizeIPv4(ip);
  if (!v4) return false;
  const u32 = ipv4ToUint32(v4);
  if (u32 === null) return false;
  return containsUint32(dataset.intervals, u32);
}

function assertNotMainlandExit(ip, dataset = getDataset()) {
  if (isMainlandIPv4(ip, dataset)) {
    throw Object.assign(Error('Exit IP belongs to mainland China CIDR; refusing connection'), {
      code: 'CC_EXIT_MAINLAND_IP'
    });
  }
}

function metadata() {
  const d = getDataset();
  return {
    sha256: d.sha256,
    ipv4Prefixes: d.ipv4Prefixes,
    mergedRanges: d.intervals.length,
    license: d.license,
    upstream: d.upstream
  };
}

module.exports = {
  isMainlandIPv4,
  assertNotMainlandExit,
  metadata,
  loadDataset
};
