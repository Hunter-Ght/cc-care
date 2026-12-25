'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { browserBootstrap } = require('../runtime/region-hook.cjs');
const hookPath = require.resolve('../runtime/region-hook.cjs');
function run(timeZone, locale, country) {
  const policy = { schema: 1, source: 'exit-ip', timeZone, locale, languages: [locale, locale.split('-')[0]], country, verifiedAt: new Date().toISOString() };
  const code = `const vm=require('vm'),{browserBootstrap}=require(${JSON.stringify(hookPath)});
    const c=vm.createContext({queueMicrotask,EventTarget,navigator:{language:'zh-CN',languages:['zh-CN'],geolocation:{getCurrentPosition(){throw Error('actual location API must not run')}},permissions:{query(){throw Error('actual location permission API must not run')}}}});
    vm.runInContext('('+browserBootstrap.toString()+')('+${JSON.stringify(JSON.stringify(policy))}+')',c);
    vm.runInContext('(async()=>{const winter=new Date("2026-01-15T12:00:00Z"),summer=new Date("2026-07-15T12:00:00Z");const location=await new Promise(r=>navigator.geolocation.getCurrentPosition(()=>r("unexpected"),e=>r(e.code)));const permission=await navigator.permissions.query({name:"geolocation"});result={ready:__CAC_REGION_PROTECTION__.ready,timeZone:new Intl.DateTimeFormat().resolvedOptions().timeZone,locale:new Intl.DateTimeFormat().resolvedOptions().locale,language:navigator.language,languages:navigator.languages,winter:winter.getTimezoneOffset(),summer:summer.getTimezoneOffset(),string:winter.toString(),localHour:winter.getHours(),localCtor:new Date(2026,0,15,12).toISOString(),localParse:new Date("2026-01-15T12:00:00").toISOString(),legacyParse:new Date("2026-01-15 12:00:00").toISOString(),utcDateOnly:new Date("2026-01-15").toISOString(),location,permission:permission.state,localeString:winter.toLocaleString(),workerRealmsCovered:__CAC_REGION_PROTECTION__.workerRealmsCovered}})()',c).then(()=>console.log(JSON.stringify(c.result))).catch(e=>{console.error(e);process.exitCode=1});`;
  const result = spawnSync(process.execPath, ['-e', code], { env: { ...process.env, TZ: 'Asia/Shanghai', LANG: 'zh_CN.UTF-8', LC_ALL: 'zh_CN.UTF-8' }, encoding: 'utf8', timeout: 8000 });
  assert.equal(result.status, 0, result.stderr); return JSON.parse(result.stdout);
}
for (const [zone, locale, country, winter, summer, hour, iso] of [
  ['America/Los_Angeles', 'en-US', 'US', 480, 420, 4, '2026-01-15T20:00:00.000Z'],
  ['America/New_York', 'en-US', 'US', 300, 240, 7, '2026-01-15T17:00:00.000Z'],
  ['Asia/Taipei', 'zh-TW', 'TW', -480, -480, 20, '2026-01-15T04:00:00.000Z'],
  ['Asia/Tokyo', 'ja-JP', 'JP', -540, -540, 21, '2026-01-15T03:00:00.000Z']
]) test(`webview bootstrap overrides a Shanghai host to ${zone} without native location access`, () => {
  const value = run(zone, locale, country);
  assert.equal(value.ready, true); assert.equal(value.timeZone, zone); assert.equal(value.locale, locale);
  assert.equal(value.language, locale); assert.deepEqual(value.languages, [locale, locale.split('-')[0]]);
  assert.equal(value.winter, winter); assert.equal(value.summer, summer); assert.equal(value.localHour, hour);
  assert.equal(value.localCtor, iso); assert.equal(value.localParse, iso); assert.equal(value.legacyParse, iso);
  assert.equal(value.utcDateOnly, '2026-01-15T00:00:00.000Z'); assert.equal(value.location, 1); assert.equal(value.permission, 'denied'); assert.equal(value.workerRealmsCovered, false);
  const abs = Math.abs(winter); assert.match(value.string, new RegExp(`GMT${winter > 0 ? '-' : '\\+'}${String(Math.floor(abs / 60)).padStart(2, '0')}${String(abs % 60).padStart(2, '0')}`));
});
test('webview local constructors and setters follow DST transition rules', () => {
  const c = vm.createContext({ navigator: {}, queueMicrotask, EventTarget });
  const p = { schema: 1, source: 'exit-ip', timeZone: 'America/Los_Angeles', locale: 'en-US', languages: ['en-US', 'en'] };
  vm.runInContext(`(${browserBootstrap.toString()})(${JSON.stringify(p)})`, c);
  const result = vm.runInContext(`({ gap:new Date(2026,2,8,2,30).toISOString(),repeat:new Date(2026,10,1,1,30).toISOString(),set:(()=>{const d=new Date(2026,2,8,1,30);d.setHours(2);return d.toISOString()})(),offset:new Date(2026,6,1).getTimezoneOffset(),explicit:new Intl.DateTimeFormat('en-US',{timeZone:'UTC'}).resolvedOptions().timeZone,emptyLocale:Intl.DateTimeFormat([]).resolvedOptions().locale,constructorZone:new Intl.DateTimeFormat.prototype.constructor().resolvedOptions().timeZone,constructorDate:new Date.prototype.constructor(2026,0,15,12).toISOString(),defaultCurrency:(1234.5).toLocaleString([], {style:'currency',currency:'USD'}) })`, c);
  assert.equal(result.gap, '2026-03-08T10:30:00.000Z'); assert.equal(result.repeat, '2026-11-01T08:30:00.000Z'); assert.equal(result.set, result.gap); assert.equal(result.offset, 420); assert.equal(result.explicit, 'UTC');
  assert.equal(result.emptyLocale, 'en-US'); assert.equal(result.constructorZone, 'America/Los_Angeles'); assert.equal(result.constructorDate, '2026-01-15T20:00:00.000Z'); assert.equal(result.defaultCurrency, '$1,234.50');
});
test('webview bootstrap records failure when required properties cannot be protected', () => {
  const nav = {}; Object.defineProperty(nav, 'language', { value: 'zh-CN', configurable: false });
  const c = vm.createContext({ navigator: nav, queueMicrotask, EventTarget });
  const p = { schema: 1, source: 'exit-ip', timeZone: 'Asia/Tokyo', locale: 'ja-JP', languages: ['ja-JP', 'ja'] };
  assert.throws(() => vm.runInContext(`(${browserBootstrap.toString()})(${JSON.stringify(p)})`, c), /could not start/);
  assert.equal(c.__CAC_REGION_PROTECTION__.ready, false);
});
test('webview disables WebRTC constructors and transport aliases before application code, and locks them', () => {
  const c = vm.createContext({ navigator: {}, queueMicrotask, EventTarget });
  vm.runInContext(`globalThis.rtcCalls=0;for(const name of ['RTCPeerConnection','webkitRTCPeerConnection','mozRTCPeerConnection','RTCIceTransport','RTCDtlsTransport','RTCSctpTransport','RTCFutureTransport'])globalThis[name]=class {constructor(){rtcCalls++}}`, c);
  const p = { schema: 1, source: 'exit-ip', timeZone: 'America/Los_Angeles', locale: 'en-US', languages: ['en-US', 'en'] };
  const source = `(${browserBootstrap.toString()})(${JSON.stringify(p)})`;
  vm.runInContext(source, c);
  assert.equal(c.__CAC_REGION_PROTECTION__.webRTCDisabled, true);
  assert.equal(vm.runInContext(`['RTCPeerConnection','webkitRTCPeerConnection','mozRTCPeerConnection','RTCIceTransport','RTCDtlsTransport','RTCSctpTransport','RTCFutureTransport'].every(name=>globalThis[name]===undefined)`, c), true);
  assert.equal(c.rtcCalls, 0);
  assert.throws(() => vm.runInContext(`Object.defineProperty(globalThis,'RTCPeerConnection',{value:class {}})`, c), /redefine/);
  assert.equal(vm.runInContext(`Reflect.set(globalThis,'RTCPeerConnection',class {})`, c), false);
  assert.equal(vm.runInContext(`Reflect.deleteProperty(globalThis,'RTCPeerConnection')`, c), false);
  assert.equal(vm.runInContext(source, c), c.__CAC_REGION_PROTECTION__);
});
test('nonreplaceable WebRTC and an old ready marker refuse bootstrap instead of claiming protection', () => {
  const p = { schema: 1, source: 'exit-ip', timeZone: 'America/Los_Angeles', locale: 'en-US', languages: ['en-US', 'en'] };
  for (const setup of [
    `Object.defineProperty(globalThis,'RTCPeerConnection',{value:class {},writable:false,configurable:false})`,
    `globalThis.__CAC_REGION_PROTECTION__={ready:true,timeZone:'America/Los_Angeles',locale:'en-US'}`
  ]) {
    const c = vm.createContext({ navigator: {}, queueMicrotask, EventTarget });
    vm.runInContext(setup, c);
    assert.throws(() => vm.runInContext(`(${browserBootstrap.toString()})(${JSON.stringify(p)})`, c), /could not start/);
    assert.notEqual(c.__CAC_REGION_PROTECTION__.webRTCDisabled, true);
  }
});
