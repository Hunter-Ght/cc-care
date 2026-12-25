'use strict';
// Process-scoped adapters. These do not change macOS or cover raw native syscalls.
const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const OriginalDateTimeFormat = Intl.DateTimeFormat;
const canonicalLocales = Intl.getCanonicalLocales.bind(Intl);
const installed = Symbol.for('cac.region-hook.v1');

function parsePolicy(raw = process.env.CAC_REGION_JSON) {
  if (!raw) return null;
  let p;
  try { p = JSON.parse(raw); } catch { throw Error('CAC region policy is invalid'); }
  if (p?.schema !== 1 || p.source !== 'exit-ip' || !/^[A-Z]{2}$/.test(p.country || '') ||
      typeof p.timeZone !== 'string' || !/^[A-Za-z0-9_+/-]{1,100}$/.test(p.timeZone) ||
      typeof p.locale !== 'string' || !Array.isArray(p.languages) || !p.languages.length || p.languages.length > 5 ||
      p.languages.some(v => typeof v !== 'string') || typeof p.verifiedAt !== 'string' || !Number.isFinite(Date.parse(p.verifiedAt))) {
    throw Error('CAC region policy is invalid');
  }
  try {
    new OriginalDateTimeFormat('en-US', { timeZone: p.timeZone }).format(0);
    const locale = canonicalLocales(p.locale)[0];
    const languages = p.languages.map(v => canonicalLocales(v)[0]);
    if (!locale || languages[0] !== locale || languages.some(v => !v)) throw Error('locale');
    return Object.freeze({ schema: 1, country: p.country, timeZone: p.timeZone, locale, languages: Object.freeze(languages), source: 'exit-ip', verifiedAt: p.verifiedAt });
  } catch { throw Error('CAC region policy has an unsupported time zone or locale'); }
}

function install(raw = process.env.CAC_REGION_JSON) {
  const policy = parsePolicy(raw);
  if (!policy) return null;
  if (globalThis[installed]) {
    if (JSON.stringify(globalThis[installed].policy) !== JSON.stringify(policy)) throw Error('CAC region policy changed inside a protected process');
    return globalThis[installed];
  }
  if (process.env.TZ !== policy.timeZone) throw Error('CAC region time zone does not match the launch environment');
  // Tool runners often supply an intentionally small environment or another
  // HOME. Keep the verified CAC profile address independent from either choice.
  let sessionContext = null;
  if (process.env.CAC_REGION_BINDING && process.env.CAC_ENV) {
    const config = require('./config.cjs');
    const profile = config.load(process.env.CAC_ENV);
    sessionContext = Object.freeze({ CAC_HOME: config.home(), CAC_ENV: profile.name, CAC_ENV_DIR: config.envDir(profile.name), CLAUDE_CONFIG_DIR: profile.configDir });
  }
  const reads = { timeZone: 0, locale: 0, localtime: 0, locationDenied: 0 };
  const zoneFile = path.join('/usr/share/zoneinfo', policy.timeZone);
  if (!fs.statSync(zoneFile).isFile()) throw Error('CAC region time zone data is unavailable');
  const filePath = value => {
    try { return value instanceof URL ? fileURLToPath(value) : Buffer.isBuffer(value) ? value.toString() : typeof value === 'string' ? path.resolve(value) : ''; } catch { return ''; }
  };
  const localtime = value => ['/etc/localtime', '/private/etc/localtime'].includes(filePath(value));
  const timezone = value => ['/etc/timezone', '/private/etc/timezone'].includes(filePath(value));
  const encoded = (value, options) => {
    const encoding = typeof options === 'string' ? options : options?.encoding;
    return encoding && encoding !== 'buffer' ? Buffer.from(value).toString(encoding) : Buffer.from(value);
  };
  for (const name of ['readlinkSync', 'realpathSync']) {
    const original = fs[name];
    const wrapped = function(file, options) { if (localtime(file)) { reads.localtime++; return encoded(zoneFile, options); } return original.call(fs, file, options); };
    if (original.native) wrapped.native = function(file, options) { if (localtime(file)) { reads.localtime++; return encoded(zoneFile, options); } return original.native.call(fs, file, options); };
    fs[name] = wrapped;
  }
  // readlink defaults to a string, unlike readFile. Preserve each API's encoding contract.
  for (const name of ['readlinkSync', 'realpathSync']) {
    const wrapped = fs[name];
    fs[name] = function(file, options) { const r = wrapped(file, options); return localtime(file) && options !== 'buffer' && options?.encoding !== 'buffer' && Buffer.isBuffer(r) ? r.toString() : r; };
    if (wrapped.native) fs[name].native = function(file, options) { const r = wrapped.native(file, options); return localtime(file) && options !== 'buffer' && options?.encoding !== 'buffer' && Buffer.isBuffer(r) ? r.toString() : r; };
  }
  for (const name of ['readlink', 'realpath']) {
    const original = fs[name];
    fs[name] = function(file, options, callback) {
      if (typeof options === 'function') { callback = options; options = undefined; }
      if (localtime(file)) {
        if (typeof callback !== 'function') throw TypeError('A callback is required');
        reads.localtime++; const value = encoded(zoneFile, options || 'utf8');
        process.nextTick(callback, null, value); return;
      }
      return original.call(fs, file, options, callback);
    };
    if (original.native) fs[name].native = fs[name];
    const promise = fs.promises[name].bind(fs.promises);
    fs.promises[name] = async function(file, options) {
      if (localtime(file)) { reads.localtime++; return encoded(zoneFile, options || 'utf8'); }
      return promise(file, options);
    };
  }
  const originalReadSync = fs.readFileSync.bind(fs);
  fs.readFileSync = function(file, options) {
    if (timezone(file)) { reads.localtime++; return encoded(policy.timeZone + '\n', options); }
    if (localtime(file)) { reads.localtime++; return originalReadSync(zoneFile, options); }
    return originalReadSync(file, options);
  };
  const originalRead = fs.readFile.bind(fs);
  fs.readFile = function(file, options, callback) {
    if (typeof options === 'function') { callback = options; options = undefined; }
    if (timezone(file)) { if (typeof callback !== 'function') throw TypeError('A callback is required'); reads.localtime++; process.nextTick(callback, null, encoded(policy.timeZone + '\n', options)); return; }
    if (localtime(file)) { reads.localtime++; return originalRead(zoneFile, options, callback); }
    return originalRead(file, options, callback);
  };
  const promiseRead = fs.promises.readFile.bind(fs.promises);
  fs.promises.readFile = async function(file, options) {
    if (timezone(file)) { reads.localtime++; return encoded(policy.timeZone + '\n', options); }
    if (localtime(file)) { reads.localtime++; return promiseRead(zoneFile, options); }
    return promiseRead(file, options);
  };
  // A caller can read timezone bytes through a descriptor or stream as well.
  // Only read-only localtime opens are redirected; writes are never redirected.
  const readFlags = flags => flags === undefined || ['r', 'rs', 'sr'].includes(flags) || (typeof flags === 'number' && (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_APPEND)) === 0);
  const mappedOpen = (file, flags) => { if (localtime(file) && readFlags(flags)) { reads.localtime++; return zoneFile; } return file; };
  const openSync = fs.openSync.bind(fs);
  fs.openSync = function(file, flags, mode) { return openSync(mappedOpen(file, flags), flags, mode); };
  const open = fs.open.bind(fs);
  fs.open = function(file, flags, ...args) { return open(mappedOpen(file, flags), flags, ...args); };
  const promiseOpen = fs.promises.open.bind(fs.promises);
  fs.promises.open = async function(file, flags, mode) { return promiseOpen(mappedOpen(file, flags), flags, mode); };
  const stream = fs.createReadStream.bind(fs);
  fs.createReadStream = function(file, options) { return stream(mappedOpen(file, options?.flags), options); };
  const names = ['Collator', 'DateTimeFormat', 'DisplayNames', 'ListFormat', 'NumberFormat', 'PluralRules', 'RelativeTimeFormat', 'Segmenter'];
  for (const name of names) {
    const Original = Intl[name]; if (typeof Original !== 'function') continue;
    const Wrapped = function(locales, options) {
      if (locales === undefined || (Array.isArray(locales) && locales.length === 0)) { locales = policy.locale; reads.locale++; }
      if (options === null || (options !== undefined && typeof options !== 'object')) return new.target ? Reflect.construct(Original, [locales, options], new.target === Wrapped ? Original : new.target) : Original.call(this, locales, options);
      if (name === 'DateTimeFormat' && options?.timeZone === undefined) { options = { ...options, timeZone: policy.timeZone }; reads.timeZone++; }
      return new.target ? Reflect.construct(Original, [locales, options], new.target === Wrapped ? Original : new.target) : Original.call(this, locales, options);
    };
    Object.setPrototypeOf(Wrapped, Original); Wrapped.prototype = Original.prototype;
    Object.defineProperty(Original.prototype, 'constructor', { value: Wrapped, configurable: true, writable: true });
    Object.defineProperty(Wrapped, 'name', { value: name });
    Intl[name] = Wrapped;
  }
  for (const name of ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString']) {
    const original = Date.prototype[name];
    Date.prototype[name] = function(locales, options) {
      if (locales === undefined || (Array.isArray(locales) && locales.length === 0)) { locales = policy.locale; reads.locale++; }
      if (options === null || (options !== undefined && typeof options !== 'object')) return original.call(this, locales, options);
      if (options?.timeZone === undefined) { options = { ...options, timeZone: policy.timeZone }; reads.timeZone++; }
      return original.call(this, locales, options);
    };
  }
  for (const type of [Number, BigInt]) {
    const original = type.prototype.toLocaleString;
    type.prototype.toLocaleString = function(locales, options) { if (locales === undefined || (Array.isArray(locales) && !locales.length)) { locales = policy.locale; reads.locale++; } return original.call(this, locales, options); };
  }
  const compare = String.prototype.localeCompare;
  String.prototype.localeCompare = function(other, locales, options) { if (locales === undefined || (Array.isArray(locales) && !locales.length)) { locales = policy.locale; reads.locale++; } return compare.call(this, other, locales, options); };
  // Node/Bun have no standard CoreLocation API. Cover an exposed web-style API if
  // one exists and supply the same denied interface to controlled JS callers.
  let nav = globalThis.navigator;
  if (!nav) { nav = {}; Object.defineProperty(globalThis, 'navigator', { value: nav, configurable: true }); }
  let nextWatch = 1;
  const watches = new Set();
  const denied = callback => { reads.locationDenied++; if (typeof callback === 'function') queueMicrotask(() => callback(Object.freeze({ code: 1, message: 'Location access is disabled by CAC.', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 }))); };
  const geolocation = Object.freeze({
    getCurrentPosition(_success, failure) { denied(failure); },
    watchPosition(_success, failure) { const id = nextWatch++; watches.add(id); reads.locationDenied++; queueMicrotask(() => { if (watches.delete(id) && typeof failure === 'function') failure(Object.freeze({ code: 1, message: 'Location access is disabled by CAC.', PERMISSION_DENIED: 1 })); }); return id; },
    clearWatch(id) { watches.delete(id); }
  });
  Object.defineProperties(nav, {
    language: { get() { reads.locale++; return policy.locale; }, configurable: true },
    languages: { get() { reads.locale++; return policy.languages; }, configurable: true },
    geolocation: { value: geolocation, configurable: true }
  });
  const existingPermissions = nav.permissions;
  const query = existingPermissions?.query?.bind(existingPermissions);
  const permissions = Object.create(existingPermissions || null);
  Object.defineProperty(permissions, 'query', { value: function(descriptor) {
    if (descriptor?.name === 'geolocation') {
      reads.locationDenied++; const result = new EventTarget(); Object.defineProperties(result, { state: { value: 'denied' }, onchange: { value: null, writable: true } }); return Promise.resolve(result);
    }
    return query ? query(descriptor) : Promise.reject(TypeError('Unsupported permission'));
  } });
  Object.defineProperty(nav, 'permissions', { value: permissions, configurable: true });
  const result = {
    policy, reads,
    childOptions(options = {}, helper = false) {
      const env = { ...(options.env || process.env) };
      for (const key of Object.keys(env)) if (key.startsWith('LC_')) delete env[key];
      for (const key of ['TZ', 'LANG', 'LC_ALL', 'LANGUAGE', 'CAC_REGION_JSON', 'CAC_REGION_BINDING']) if (process.env[key] !== undefined) env[key] = process.env[key];
      if (process.env.CAC_REGION_BINDING) {
        if (!sessionContext) throw Error('CAC region child process has no verified profile context');
        Object.assign(env, sessionContext);
      }
      const shim = process.env.CAC_PRIVACY_SHIM_DIR;
      if (shim) env.PATH = [shim, ...(env.PATH || process.env.PATH || '').split(path.delimiter).filter(v => v !== shim)].join(path.delimiter);
      if (!helper) for (const key of ['CAC_PRIVACY_IDENTITY', 'CAC_PRIVACY_SHIM_DIR', 'CAC_NODE_BIN', 'CAC_PRIVACY_BRIDGE_DIR', 'NODE_OPTIONS', 'BUN_OPTIONS']) if (process.env[key] !== undefined) env[key] = process.env[key];
      return { ...options, env };
    },
    selfTests() {
      const expectedZone = new OriginalDateTimeFormat('en-US', { timeZone: policy.timeZone }).resolvedOptions().timeZone;
      const actual = new Intl.DateTimeFormat().resolvedOptions();
      const now = new Date();
      const parts = Object.fromEntries(new OriginalDateTimeFormat('en-US', { timeZone: policy.timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(now).map(p => [p.type, p.value]));
      const zoneEpoch = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
      const expectedOffset = Math.round((Math.floor(now.getTime() / 1000) * 1000 - zoneEpoch) / 60000);
      const test = {
        regionTimeZone: actual.timeZone === expectedZone,
        regionDateOffset: now.getTimezoneOffset() === expectedOffset,
        regionLocale: actual.locale === policy.locale && navigator.language === policy.locale && navigator.languages[0] === policy.locale,
        regionLocaltime: fs.readlinkSync('/etc/localtime') === zoneFile && fs.readFileSync('/etc/timezone', 'utf8').trim() === policy.timeZone,
        regionLocationDenied: navigator.geolocation === geolocation && typeof navigator.permissions.query === 'function'
      };
      for (const key of Object.keys(reads)) reads[key] = 0;
      return test;
    }
  };
  Object.defineProperty(globalThis, installed, { value: result });
  try { require('node:module').syncBuiltinESMExports(); } catch {}
  return result;
}
// Kept self-contained so the private extension can inline it, before its vendor
// script, into the controlled webview. No Node or macOS APIs are used here.
function browserBootstrap(policy) {
  const marker = '__CAC_REGION_PROTECTION__';
  try {
    // CSP connect-src does not establish WebRTC isolation. Remove the actual
    // constructors before vendor code runs, including prefixed aliases and
    // exposed RTC transport APIs. Frames/workers are separately denied by CSP.
    const rtcNames = [...new Set([
      'RTCPeerConnection', 'webkitRTCPeerConnection', 'mozRTCPeerConnection',
      'RTCIceTransport', 'RTCDtlsTransport', 'RTCSctpTransport',
      ...Object.getOwnPropertyNames(globalThis).filter(name => /^RTC/.test(name))
    ])];
    const rtcDisabled = () => rtcNames.every(name => {
      const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
      return descriptor && Object.hasOwn(descriptor, 'value') && descriptor.value === undefined &&
        descriptor.writable === false && descriptor.configurable === false && globalThis[name] === undefined;
    });
    const Previous = globalThis[marker];
    if (Previous) {
      if (!Previous.ready || !Previous.webRTCDisabled || !rtcDisabled() || Previous.timeZone !== policy.timeZone || Previous.locale !== policy.locale) throw Error('Region mismatch');
      return Previous;
    }
    for (const name of rtcNames) {
      const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
      Object.defineProperty(globalThis, name, { value: undefined, writable: false, configurable: false, enumerable: descriptor?.enumerable ?? false });
    }
    if (!rtcDisabled()) throw Error('WebRTC protection could not start');
    const RealDate = globalThis.Date;
    const RealDTF = Intl.DateTimeFormat;
    if (!policy || policy.schema !== 1 || policy.source !== 'exit-ip' || !Array.isArray(policy.languages) || policy.languages[0] !== policy.locale) throw Error('Invalid region');
    const canonical = Intl.getCanonicalLocales(policy.locale)[0];
    const zone = new RealDTF('en-US', { timeZone: policy.timeZone }).resolvedOptions().timeZone;
    if (canonical !== policy.locale) throw Error('Invalid locale');
    const time = RealDate.prototype.getTime;
    const hostGetters = Object.fromEntries(['FullYear', 'Month', 'Date', 'Hours', 'Minutes', 'Seconds', 'Milliseconds'].map(name => [name, RealDate.prototype['get' + name]]));
    const formatter = new RealDTF('en-US-u-ca-gregory-nu-latn', { timeZone: policy.timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
    const utc = RealDate.UTC;
    const parts = value => Object.fromEntries(formatter.formatToParts(value).map(p => [p.type, p.value]));
    const offset = value => {
      const epoch = time.call(value); if (!Number.isFinite(epoch)) return NaN;
      const p = parts(value);
      return Math.round((Math.floor(epoch / 1000) * 1000 - utc(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second)) / 60000);
    };
    const wallDate = value => new RealDate(time.call(value) - offset(value) * 60000);
    const fromWall = wall => {
      const wallEpoch = time.call(wall); if (!Number.isFinite(wallEpoch)) return NaN;
      const candidates = [...new Set([-86400000, 0, 86400000].map(delta => wallEpoch + offset(new RealDate(wallEpoch + delta)) * 60000))];
      const valid = candidates.filter(epoch => time.call(wallDate(new RealDate(epoch))) === wallEpoch);
      // ECMAScript chooses the earlier instant in repeated time and moves
      // forward across a missing daylight-saving interval.
      return valid.length ? Math.min(...valid) : Math.max(...candidates);
    };
    const nativeSetTime = RealDate.prototype.setTime;
    const dateParts = ['FullYear', 'Month', 'Date', 'Day', 'Hours', 'Minutes', 'Seconds', 'Milliseconds'];
    for (const name of dateParts) {
      const utcGetter = RealDate.prototype['getUTC' + name];
      RealDate.prototype['get' + name] = function() { return utcGetter.call(wallDate(this)); };
    }
    RealDate.prototype.getYear = function() { return this.getFullYear() - 1900; };
    RealDate.prototype.getTimezoneOffset = function() { return offset(this); };
    for (const name of ['FullYear', 'Month', 'Date', 'Hours', 'Minutes', 'Seconds', 'Milliseconds']) {
      const utcSetter = RealDate.prototype['setUTC' + name];
      RealDate.prototype['set' + name] = function(...args) { const wall = wallDate(this); utcSetter.apply(wall, args); return nativeSetTime.call(this, fromWall(wall)); };
    }
    RealDate.prototype.setYear = function(year) { year = Number(year); if (year >= 0 && year <= 99) year += 1900; return this.setFullYear(year); };
    const display = (value, date, clock) => {
      const epoch = time.call(value); if (!Number.isFinite(epoch)) return 'Invalid Date';
      const p = parts(value);
      const y = +p.year;
      const wall = wallDate(value);
      const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const prefix = `${days[wall.getUTCDay()]} ${months[+p.month - 1]} ${p.day} ${String(y).padStart(4, '0')}`;
      const minutes = -offset(value), sign = minutes < 0 ? '-' : '+';
      const digits = `${String(Math.floor(Math.abs(minutes) / 60)).padStart(2, '0')}${String(Math.abs(minutes) % 60).padStart(2, '0')}`;
      const zoneName = new RealDTF('en-US', { timeZone: policy.timeZone, timeZoneName: 'long' }).formatToParts(value).find(p => p.type === 'timeZoneName')?.value || policy.timeZone;
      const suffix = `${p.hour}:${p.minute}:${p.second} GMT${sign}${digits} (${zoneName})`;
      return date && clock ? prefix + ' ' + suffix : date ? prefix : suffix;
    };
    RealDate.prototype.toString = function() { return display(this, true, true); };
    RealDate.prototype.toDateString = function() { return display(this, true, false); };
    RealDate.prototype.toTimeString = function() { return display(this, false, true); };
    for (const name of ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString']) {
      const original = RealDate.prototype[name];
      RealDate.prototype[name] = function(locales, options) {
        if (options === null || (options !== undefined && typeof options !== 'object')) return original.call(this, locales, options);
        return original.call(this, locales === undefined || (Array.isArray(locales) && !locales.length) ? policy.locale : locales, options?.timeZone === undefined ? { ...options, timeZone: policy.timeZone } : options);
      };
    }
    const nativeParse = RealDate.parse;
    const parse = value => {
      // ISO local date-times are interpreted in the selected zone. Explicit
      // offsets and date-only ISO strings keep ECMAScript's original meaning.
      const match = typeof value === 'string' && /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(value);
      if (match) return fromWall(new RealDate(utc(+match[1], +match[2] - 1, +match[3], +match[4], +match[5], +(match[6] || 0), +String(match[7] || '0').padEnd(3, '0'))));
      const epoch = nativeParse(value);
      if (!Number.isFinite(epoch) || typeof value !== 'string' || /^\d{4}-\d{2}-\d{2}$/.test(value) || /(?:[zZ]|[+-]\d\d(?::?\d\d)?)\s*$/.test(value) || /\b(?:GMT|UTC|[ECMP][SD]T)\b/i.test(value)) return epoch;
      const parsed = new RealDate(epoch);
      return fromWall(new RealDate(utc(...Object.values(hostGetters).map(get => get.call(parsed)))));
    };
    const WrappedDate = function(...args) {
      if (!new.target) return display(new RealDate(), true, true);
      let values = args;
      if (args.length >= 2) values = [fromWall(new RealDate(utc(...args)))];
      else if (args.length === 1 && typeof args[0] === 'string') values = [parse(args[0])];
      return Reflect.construct(RealDate, values, new.target === WrappedDate ? RealDate : new.target);
    };
    Object.setPrototypeOf(WrappedDate, RealDate); WrappedDate.prototype = RealDate.prototype;
    Object.defineProperty(RealDate.prototype, 'constructor', { value: WrappedDate, configurable: true, writable: true });
    Object.defineProperties(WrappedDate, { name: { value: 'Date' }, parse: { value: parse } });
    globalThis.Date = WrappedDate;
    for (const name of ['Collator', 'DateTimeFormat', 'DisplayNames', 'ListFormat', 'NumberFormat', 'PluralRules', 'RelativeTimeFormat', 'Segmenter']) {
      const Original = Intl[name]; if (typeof Original !== 'function') continue;
      const Wrapped = function(locales, options) {
        if (locales === undefined || (Array.isArray(locales) && !locales.length)) locales = policy.locale;
        if (name === 'DateTimeFormat' && options !== null && (options === undefined || typeof options === 'object') && options?.timeZone === undefined) options = { ...options, timeZone: policy.timeZone };
        return new.target ? Reflect.construct(Original, [locales, options], new.target === Wrapped ? Original : new.target) : Original.call(this, locales, options);
      };
      Object.setPrototypeOf(Wrapped, Original); Wrapped.prototype = Original.prototype; Object.defineProperty(Original.prototype, 'constructor', { value: Wrapped, configurable: true, writable: true }); Object.defineProperty(Wrapped, 'name', { value: name }); Intl[name] = Wrapped;
    }
    for (const type of [Number, BigInt]) {
      const original = type.prototype.toLocaleString;
      type.prototype.toLocaleString = function(locales, options) { return original.call(this, locales === undefined || (Array.isArray(locales) && !locales.length) ? policy.locale : locales, options); };
    }
    const compare = String.prototype.localeCompare;
    String.prototype.localeCompare = function(other, locales, options) { return compare.call(this, other, locales === undefined || (Array.isArray(locales) && !locales.length) ? policy.locale : locales, options); };
    const nav = globalThis.navigator;
    if (!nav) throw Error('Navigator unavailable');
    const languages = Object.freeze([...policy.languages]);
    let watch = 0;
    const watches = new Set();
    const deny = callback => { if (typeof callback === 'function') queueMicrotask(() => callback(Object.freeze({ code: 1, message: 'Location access is disabled by CAC.', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 }))); };
    const geo = Object.freeze({ getCurrentPosition(_success, failure) { deny(failure); }, watchPosition(_success, failure) { const id = ++watch; watches.add(id); queueMicrotask(() => { if (watches.delete(id)) deny(failure); }); return id; }, clearWatch(id) { watches.delete(id); } });
    Object.defineProperties(nav, { language: { get: () => policy.locale }, languages: { get: () => languages }, geolocation: { value: geo } });
    const originalQuery = nav.permissions?.query?.bind(nav.permissions);
    const permissions = Object.create(nav.permissions || null);
    Object.defineProperty(permissions, 'query', { value: descriptor => {
      if (descriptor?.name !== 'geolocation') return originalQuery ? originalQuery(descriptor) : Promise.reject(TypeError('Unsupported permission'));
      const result = new EventTarget(); Object.defineProperties(result, { state: { value: 'denied' }, onchange: { value: null, writable: true } }); return Promise.resolve(result);
    } });
    Object.defineProperty(nav, 'permissions', { value: permissions });
    if (new Intl.DateTimeFormat().resolvedOptions().timeZone !== zone || new Intl.DateTimeFormat().resolvedOptions().locale !== policy.locale || navigator.language !== policy.locale || navigator.geolocation !== geo) throw Error('Region self-test failed');
    const result = Object.freeze({ ready: true, timeZone: policy.timeZone, locale: policy.locale, preciseLocation: 'denied', webRTCDisabled: rtcDisabled(), rawNativeAPIsCovered: false, workerRealmsCovered: false });
    Object.defineProperty(globalThis, marker, { value: result });
    return result;
  } catch {
    if (!globalThis[marker]) Object.defineProperty(globalThis, marker, { value: Object.freeze({ ready: false }) });
    throw Error('CAC webview region protection could not start');
  }
}
module.exports = { parsePolicy, install, browserBootstrap };
