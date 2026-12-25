'use strict';
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const readline = require('node:readline');
const cfg = require('../runtime/config.cjs');
const privacy = require('../runtime/privacy.cjs');
const commands = require('../runtime/device-command.cjs');
const { parsePolicy } = require('../runtime/region-hook.cjs');
let temp;
beforeEach(() => { temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-region-api-')); process.env.CAC_HOME = path.join(temp, 'data'); });
afterEach(() => { fs.rmSync(temp, { recursive: true, force: true }); delete process.env.CAC_HOME; });
const policy = (timeZone = 'America/Los_Angeles', locale = 'en-US', country = 'US') => ({ schema: 1, timeZone, locale, languages: [locale, locale.split('-')[0]], country, source: 'exit-ip', verifiedAt: new Date().toISOString() });
function run(source, p = policy()) {
  const c = cfg.create('region', { mode: 'isolated' });
  const report = path.join(temp, 'report.json');
  const env = privacy.inject(c, { ...process.env, TZ: p.timeZone, LANG: p.locale.replace('-', '_') + '.UTF-8', LC_ALL: p.locale.replace('-', '_') + '.UTF-8', LANGUAGE: p.languages.join(':'), CAC_REGION_JSON: JSON.stringify(p) }, { report });
  try {
    const result = spawnSync(process.execPath, ['-e', source], { env, encoding: 'utf8', timeout: 12000 });
    assert.equal(result.status, 0, result.stderr);
    return { value: JSON.parse(result.stdout), report: JSON.parse(fs.readFileSync(report, 'utf8')) };
  } finally { privacy.cleanup(env); }
}
for (const [zone, locale, country, winter, summer] of [
  ['America/Los_Angeles', 'en-US', 'US', 480, 420],
  ['America/New_York', 'en-US', 'US', 300, 240],
  ['Asia/Taipei', 'zh-TW', 'TW', -480, -480],
  ['Asia/Tokyo', 'ja-JP', 'JP', -540, -540]
]) test(`real Node defaults follow ${zone}, including seasonal offsets, locale and location denial`, () => {
  const { value, report } = run(`(async()=>{
    const permission=await navigator.permissions.query({name:'geolocation'});
    const location=await new Promise(resolve=>navigator.geolocation.getCurrentPosition(()=>resolve('unexpected-position'), e=>resolve(e.code)));
    console.log(JSON.stringify({timezone:new Intl.DateTimeFormat().resolvedOptions().timeZone,locale:new Intl.DateTimeFormat().resolvedOptions().locale,numberLocale:new Intl.NumberFormat().resolvedOptions().locale,
      language:navigator.language,languages:navigator.languages,winter:new Date('2026-01-15T12:00:00Z').getTimezoneOffset(),summer:new Date('2026-07-15T12:00:00Z').getTimezoneOffset(),permission:permission.state,location,
      explicitZone:new Intl.DateTimeFormat('en-US',{timeZone:'UTC'}).resolvedOptions().timeZone,localDate:new Date('2026-01-15T12:00:00Z').toLocaleString()}));
  })().catch(e=>{console.error(e);process.exitCode=1})`, policy(zone, locale, country));
  assert.equal(value.timezone, zone); assert.equal(value.locale, locale); assert.equal(value.numberLocale, locale);
  assert.equal(value.language, locale); assert.deepEqual(value.languages, [locale, locale.split('-')[0]]);
  assert.equal(value.winter, winter); assert.equal(value.summer, summer); assert.equal(value.permission, 'denied'); assert.equal(value.location, 1); assert.equal(value.explicitZone, 'UTC');
  for (const [key, v] of Object.entries(report.selfTests)) assert.equal(v, true, key);
  assert.equal(report.region.rawNativeAPIsCovered, false); assert.ok(report.region.reads.locationDenied >= 2);
});
test('sync, callback, promise and ESM localtime reads agree without changing host files', () => {
  const before = fs.readlinkSync('/etc/localtime');
  const { value } = run(`(async()=>{const fs=require('fs'),{promisify}=require('util'); const esm=await import('node:fs');
    const bytes=fs.readFileSync('/etc/localtime');const expected=fs.readFileSync('/usr/share/zoneinfo/America/Los_Angeles');
    const fd=fs.openSync('/etc/localtime','r');const opened=fs.readFileSync(fd);fs.closeSync(fd);
    const handle=await fs.promises.open('/etc/localtime','r');const promiseOpened=await handle.readFile();await handle.close();
    const streamParts=[];for await(const chunk of fs.createReadStream('/etc/localtime'))streamParts.push(chunk);
    console.log(JSON.stringify({sync:fs.readlinkSync('/etc/localtime'),buffer:fs.readlinkSync('/etc/localtime',{encoding:'buffer'}).toString(),native:fs.realpathSync.native('/etc/localtime'),callback:await promisify(fs.readlink)('/etc/localtime'),promise:await fs.promises.readlink('/etc/localtime'),realpath:await fs.promises.realpath('/etc/localtime'),esm:esm.readlinkSync('/etc/localtime'),tz:await fs.promises.readFile('/etc/timezone','utf8'),bytes:bytes.equals(expected),callbackBytes:(await promisify(fs.readFile)('/etc/localtime')).equals(expected),promiseBytes:(await fs.promises.readFile('/etc/localtime')).equals(expected),opened:opened.equals(expected),promiseOpened:promiseOpened.equals(expected),stream:Buffer.concat(streamParts).equals(expected)}));
  })().catch(e=>{console.error(e);process.exitCode=1})`);
  for (const key of ['sync', 'buffer', 'native', 'callback', 'promise', 'realpath', 'esm']) assert.equal(value[key], '/usr/share/zoneinfo/America/Los_Angeles');
  assert.equal(value.tz, 'America/Los_Angeles\n'); for (const key of ['bytes', 'callbackBytes', 'promiseBytes', 'opened', 'promiseOpened', 'stream']) assert.equal(value[key], true);
  assert.equal(fs.readlinkSync('/etc/localtime'), before);
});
test('selected system commands and explicit child environments retain protected region', () => {
  const { value } = run(`(async()=>{const cp=require('child_process'),{promisify}=require('util');
    const read=(file,args)=>cp.execFileSync(file,args,{encoding:'utf8',env:{PATH:'/usr/bin',TZ:'Asia/Shanghai',LANG:'zh_CN.UTF-8',LC_ALL:'zh_CN.UTF-8',LC_TIME:'zh_CN.UTF-8',CAC_REGION_JSON:''}}).trim();
    const denied=cp.spawnSync('/opt/homebrew/bin/CoreLocationCLI',['-once'],{encoding:'utf8'});
    const child=read(process.execPath,['-e','console.log(JSON.stringify({timeZone:new Intl.DateTimeFormat().resolvedOptions().timeZone,locale:new Intl.DateTimeFormat().resolvedOptions().locale,language:navigator.language,link:require("fs").readlinkSync("/etc/localtime"),lcTime:process.env.LC_TIME||null}))']);
    console.log(JSON.stringify({timezone:read('/usr/sbin/systemsetup',['-gettimezone']),locale:read('/usr/bin/defaults',['read','-g','AppleLocale']),languages:read('/usr/bin/defaults',['read','NSGlobalDomain','AppleLanguages']),link:read('/usr/bin/readlink',['/etc/localtime']),tz:read('/bin/cat',['/etc/timezone']),date:read('/bin/date',['-r','0','+%z']),dateUTC:read('/bin/date',['-u','-r','0','+%z']),pipe:cp.execSync('/bin/date -r 0 +%z | /bin/cat',{encoding:'utf8'}).trim(),quoted:cp.execSync("'/usr/sbin/systemsetup' -gettimezone",{encoding:'utf8'}).trim(),callback:(await promisify(cp.execFile)('/usr/sbin/systemsetup',['-gettimezone'])).stdout.trim(),denied:denied.status,deniedMessage:denied.stderr,child:JSON.parse(child)}));
  })().catch(e=>{console.error(e);process.exitCode=1})`);
  assert.equal(value.timezone, 'Time Zone: America/Los_Angeles'); assert.equal(value.locale, 'en_US'); assert.match(value.languages, /"en-US"/);
  assert.equal(value.link, '/usr/share/zoneinfo/America/Los_Angeles'); assert.equal(value.tz, 'America/Los_Angeles');
  assert.equal(value.date, '-0800'); assert.equal(value.dateUTC, '+0000'); assert.equal(value.pipe, '-0800'); assert.equal(value.callback, value.timezone); assert.equal(value.quoted, value.timezone);
  assert.equal(value.denied, 77); assert.match(value.deniedMessage, /location access denied/);
  assert.deepEqual(value.child, { timeZone: 'America/Los_Angeles', locale: 'en-US', language: 'en-US', link: value.link, lcTime: null });
});
test('region command adapters leave unrelated project and system commands alone', () => {
  assert.equal(commands.selected('/bin/date', ['-s', '1234'], true), null);
  assert.equal(commands.selected('/usr/bin/defaults', ['read', '-g', 'AppleInterfaceStyle'], true), null);
  assert.equal(commands.selected('/usr/bin/defaults', ['write', '-g', 'AppleLocale', 'bad'], true), null);
  assert.equal(commands.selected('/bin/cat', ['/tmp/project.txt'], true), null);
  assert.equal(commands.selected('/usr/bin/readlink', ['/tmp/project'], true), null);
  assert.equal(commands.selected('/usr/sbin/systemsetup', ['-settimezone', 'UTC'], true), null);
  assert.equal(commands.selected('whereami', [], true), null);
  assert.equal(commands.selected('location', [], true), null);
  assert.equal(commands.selected('/bin/date', [], false), null);
});
test('unsupported or malformed region policies fail closed before a protected process starts', () => {
  assert.equal(parsePolicy(''), null);
  for (const p of ['{', JSON.stringify({ ...policy(), timeZone: '../../etc/passwd' }), JSON.stringify({ ...policy(), timeZone: 'America/Unknown' }), JSON.stringify({ ...policy(), locale: '!' }), JSON.stringify({ ...policy(), languages: ['zh-CN'] })]) assert.throws(() => parsePolicy(p), /region policy/);
  const p = policy(); const script = `require(${JSON.stringify(path.resolve(__dirname, '../runtime/region-hook.cjs'))}).install()`;
  const result = spawnSync(process.execPath, ['-e', script], { env: { ...process.env, TZ: 'Asia/Shanghai', CAC_REGION_JSON: JSON.stringify(p) }, encoding: 'utf8' });
  assert.notEqual(result.status, 0); assert.match(result.stderr, /does not match/);
});
test('production preload binds parent and minimal-env tool child despite a different HOME and timezone', async () => {
  const region = require('../runtime/region.cjs');
  const parentHome = path.join(temp, 'parent home');
  process.env.CAC_HOME = path.join(parentHome, '.cac');
  const c = cfg.create('bound', { expectedNode: 'fixture', expectedCountry: 'US', region: { mode: 'exit-ip', language: 'en-US' } });
  const state = { schema: 1, name: c.name, configHash: cfg.fingerprint(c), state: 'ready', ip: '203.0.113.4', country: 'US', route: ['fixture'], expiresAt: Date.now() + 60000 };
  cfg.writeJSON(path.join(cfg.envDir(c.name), 'guard-status.json'), state);
  const record = await region.ensure(c, { status: async () => state, request: async host => ({ success: true, ip: state.ip, country_code: 'US', timezone: host === 'ipwho.is' ? { id: 'America/Los_Angeles' } : 'America/Los_Angeles' }) });
  // Intentionally omit CAC_HOME from the launching environment: the preloader
  // must resolve and preserve its absolute default profile address.
  const env = privacy.inject(c, region.environment(c, { ...process.env, HOME: parentHome, CAC_ENV: c.name }, record));
  delete env.CAC_HOME;
  const alternateHome = path.join(temp, 'tool home'); fs.mkdirSync(alternateHome);
  const grandchildSource = `console.log(JSON.stringify({pid:process.pid,tz:process.env.TZ,home:process.env.HOME,cacHome:process.env.CAC_HOME,cacEnv:process.env.CAC_ENV,cacEnvDir:process.env.CAC_ENV_DIR,config:process.env.CLAUDE_CONFIG_DIR,binding:process.env.CAC_REGION_BINDING,locale:Intl.DateTimeFormat().resolvedOptions().locale}));process.stdin.once('data',()=>process.exit(0));`;
  const source = `(async()=>{const cp=require('child_process'),{once}=require('events'),rl=require('readline');
    const tool=cp.spawn(process.execPath,['-e',${JSON.stringify(grandchildSource)}],{env:{PATH:'/usr/bin:/bin',HOME:${JSON.stringify(alternateHome)},CAC_HOME:'/wrong-cac',CAC_ENV:'wrong-profile',CAC_ENV_DIR:'/wrong-env',CLAUDE_CONFIG_DIR:'/wrong-config'},stdio:['pipe','pipe','pipe']});
    let error='';tool.stderr.on('data',b=>error+=b);const lines=rl.createInterface({input:tool.stdout});
    const [line]=await Promise.race([once(lines,'line'),once(tool,'exit').then(()=>{throw Error(error||'Tool exited before startup')})]);lines.close();
    console.log(JSON.stringify({pid:process.pid,tz:process.env.TZ,tool:JSON.parse(line)}));await once(process.stdin,'data');const stopped=once(tool,'exit');tool.stdin.end('done');const [status]=await stopped;process.exit(status);
  })().catch(e=>{console.error(e);process.exit(1)});`;
  const child = spawn(process.execPath, ['-e', source], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = ''; child.stderr.on('data', b => { stderr += b; });
  try {
    const lines = readline.createInterface({ input: child.stdout });
    const [line] = await Promise.race([once(lines, 'line'), once(child, 'exit').then(() => { throw Error(stderr || 'Protected fixture exited before startup'); })]);
    lines.close(); const announced = JSON.parse(line);
    assert.equal(announced.tz, 'America/Los_Angeles');
    assert.equal(announced.tool.home, alternateHome); assert.equal(announced.tool.cacHome, cfg.home()); assert.equal(announced.tool.cacEnv, c.name); assert.equal(announced.tool.cacEnvDir, cfg.envDir(c.name)); assert.equal(announced.tool.config, c.configDir); assert.equal(announced.tool.tz, record.timezone); assert.equal(announced.tool.locale, record.locale); assert.equal(announced.tool.binding, region.bindingHash(record));
    const sessions = region.active(c); assert.equal(sessions.length, 2); assert.deepEqual(sessions.map(s => s.pid).sort(), [child.pid, announced.tool.pid].sort()); assert.ok(sessions.every(s => s.role === 'privacy-process'));
    assert.throws(() => region.assertActive(c, '203.0.113.5'), /active region/);
    const report = JSON.parse(fs.readFileSync(env.CAC_PRIVACY_REPORT, 'utf8')); assert.equal(report.region.processLease, true);
    const exit = once(child, 'exit'); child.stdin.end('done'); assert.equal((await exit)[0], 0, stderr); assert.equal(region.active(c).length, 0);
  } finally { child.kill('SIGKILL'); privacy.cleanup(env); }
});
