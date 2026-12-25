'use strict';
// Natural per-environment machine identity for the isolated (container) backend.
//
// Ported from Claude Cage's shared/guestidentity (Apache-2.0, commit 1e67196,
// see runtime/guest-identity/LICENSE and THIRD_PARTY_NOTICES.md). The embedded
// catalog holds only public model names from vendor driver catalogs; creation
// never downloads anything or reads this Mac's hardware.
//
// Hostname styles, five equally likely (not a market-share claim):
//   DESKTOP-XXXXXXX | LAPTOP-XXXXXXX | <computer model alias>-XXXXXX(X) (two slots)
//   | <motherboard alias>-XXXXXX(X); model styles are randomly upper or lower case.
// No fixed product prefix (the old native identity used "cac-"), nothing derived
// from this Mac, the project or the environment name. MACs are locally
// administered unicast with no fixed vendor prefix.
//
// These values are public identifiers, never credentials. Persist them once and
// reuse them; rotating is an explicit user action.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const HOSTNAME = /^[A-Za-z](?:[A-Za-z0-9-]{0,13}[A-Za-z0-9])?$/;
const PREFIX = /^[A-Z][A-Z0-9]{1,6}$/;
const MAC = /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/;
const MACHINE_ID = /^[0-9a-f]{32}$/;
const USERNAME = /^[a-z][a-z0-9_]{0,23}$/;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const RESERVED_USERNAMES = new Set([
  'root', 'daemon', 'bin', 'sys', 'sync', 'games', 'man', 'lp', 'mail', 'news',
  'uucp', 'proxy', 'www_data', 'www-data', 'backup', 'list', 'irc', 'gnats',
  'nobody', 'systemd_network', 'systemd_timesync', 'systemd-network',
  'systemd-resolve', 'systemd-timesync', 'messagebus', 'sshd', 'pulse',
  'polkitd', 'cage', 'cagesetup', 'cageprovision', 'claude', 'ubuntu', 'debian',
  'admin', 'user', 'guest', 'docker', 'orbstack', 'cccare', 'cac'
]);
const FIRST_NAMES = [
  'alex', 'ben', 'chris', 'dan', 'eli', 'finn', 'grace', 'hannah', 'ian', 'jack',
  'kate', 'leo', 'maya', 'noah', 'olivia', 'paul', 'quinn', 'ryan', 'sam', 'tina',
  'uma', 'victor', 'wendy', 'xander', 'yuki', 'zoe', 'adam', 'claire', 'david', 'emma',
  'frank', 'george', 'helen', 'isaac', 'julia', 'kevin', 'liam', 'megan', 'nathan', 'owen',
  'peter', 'rachel', 'simon', 'thomas', 'clara', 'dylan', 'elena', 'felix', 'gavin', 'hazel',
  'ivan', 'jenny', 'kyle', 'laura', 'marcus', 'nora', 'oscar', 'priya', 'robin', 'sophie'
];

let catalog;
function loadCatalog(text = fs.readFileSync(path.join(__dirname, 'guest-identity', 'hardware.csv'), 'utf8')) {
  const lines = text.split(/\r?\n/).filter(Boolean);
  if (lines.shift() !== 'kind,vendor,model,prefix') throw Error('Invalid hardware catalog header');
  const computers = [], motherboards = [], seen = new Set();
  for (const line of lines) {
    const row = parseCSV(line);
    if (row.length !== 4) throw Error('Invalid hardware catalog row');
    const [kind, vendor, model, prefix] = row;
    if (!PREFIX.test(prefix) || !model || model.length > 256 || model.trim() !== model || /[\0-\x1f\x7f]/.test(model)) throw Error('Invalid hardware model or hostname prefix');
    if (!['Dell', 'HP', 'Lenovo', 'ASRock'].includes(vendor)) throw Error('Unknown hardware catalog vendor');
    const key = row.slice(0, 3).join('\0'); if (seen.has(key)) throw Error('Duplicate hardware catalog model'); seen.add(key);
    if (['desktop', 'laptop', 'workstation'].includes(kind)) computers.push(prefix);
    else if (kind === 'motherboard') motherboards.push(prefix);
    else throw Error('Unknown hardware catalog kind');
  }
  if (!computers.length || !motherboards.length) throw Error('Hardware catalog is missing a required model group');
  return { computers, motherboards };
}
// RFC 4180 subset: quoted fields with doubled quotes, no embedded newlines.
function parseCSV(line) {
  const out = []; let field = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) { if (ch === '"') { if (line[i + 1] === '"') { field += '"'; i++; } else quoted = false; } else field += ch; }
    else if (ch === '"' && field === '') quoted = true;
    else if (ch === ',') { out.push(field); field = ''; }
    else field += ch;
  }
  if (quoted) throw Error('Invalid hardware catalog row');
  out.push(field); return out;
}

// Unbiased choices from a byte source (tests inject a deterministic one).
function source(random = crypto.randomBytes) {
  let pool = Buffer.alloc(0);
  const byte = () => { if (!pool.length) pool = random(64); const b = pool[0]; pool = pool.subarray(1); return b; };
  return {
    byte,
    index(n) {
      if (!Number.isSafeInteger(n) || n < 1 || n > 0xffffff) throw Error('Empty identity choice');
      const limit = 0x1000000 - (0x1000000 % n);
      for (;;) { const v = (byte() << 16) | (byte() << 8) | byte(); if (v < limit) return v % n; }
    },
    suffix(length) { let s = ''; while (s.length < length) { const b = byte(); if (b < 252) s += ALPHABET[b % 36]; } return s; },
    bytes(n) { return Buffer.from(Array.from({ length: n }, byte)); }
  };
}

function hostname(random) {
  catalog ||= loadCatalog();
  const r = source(random), style = r.index(5);
  if (style < 2) return ['DESKTOP', 'LAPTOP'][style] + '-' + r.suffix(7);
  const list = style === 4 ? catalog.motherboards : catalog.computers;
  let name = list[r.index(list.length)] + '-' + r.suffix(6 + r.index(2));
  if (r.index(2) === 1) name = name.toLowerCase();
  if (!HOSTNAME.test(name)) throw Error('Generated hostname exceeds portable naming rules');
  return name;
}
function mac(random) {
  const b = source(random).bytes(6); b[0] = (b[0] & 0xfc) | 0x02;
  return [...b].map(x => x.toString(16).padStart(2, '0')).join(':');
}
function validateUsername(u) {
  return typeof u === 'string' && USERNAME.test(u) && !RESERVED_USERNAMES.has(u);
}
function username(random) {
  const r = source(random);
  const name = FIRST_NAMES[r.index(FIRST_NAMES.length)] + String(10 + r.index(90));
  if (!validateUsername(name)) throw Error('Generated username violates naming rules');
  return name;
}
function create(random) {
  const r = source(random), id = r.bytes(16); id[6] = (id[6] & 0x0f) | 0x40; id[8] = (id[8] & 0x3f) | 0x80;
  return { hostname: hostname(random), mac: mac(random), machineId: id.toString('hex'), username: username(random) };
}
function validate(v) {
  if (!v || typeof v !== 'object' || !HOSTNAME.test(v.hostname) || !MAC.test(v.mac) || (parseInt(v.mac.slice(0, 2), 16) & 3) !== 2 || !MACHINE_ID.test(v.machineId) || /^0+$/.test(v.machineId) || !validateUsername(v.username)) throw Error('容器设备身份记录无效');
  return v;
}
module.exports = { create, validate, hostname, mac, username, validateUsername, loadCatalog, HOSTNAME, USERNAME, RESERVED_USERNAMES, _testing: { source, parseCSV } };
