'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const browser = require('../runtime/browser.cjs');
const cfg = require('../runtime/config.cjs');
const { facade } = require('../runtime/vscode-facade.cjs');
test('browser URLs preserve OAuth bytes and reject executable schemes without echoing secrets', () => {
  const good = 'https://claude.com/cai/oauth/authorize?state=a%2Fb&code_challenge=c%2Bd';
  assert.equal(browser.url(good), good);
  for (const bad of ['file:///etc/passwd?secret=private', 'javascript:private', 'https://u:private@claude.ai/', 'http://claude.ai/?private', 'https://claude.ai:444/?private', 'https://claude.ai/\nprivate', '--private', 'https://127.0.0.1/private']) {
    assert.throws(() => browser.url(bad), e => !e.message.includes('private'));
  }
});
test('configured VSCode external links use the dedicated browser and never fall back on failure', async () => {
  let ordinary = 0; const launches = [];
  const real = { env: { openExternal: () => ordinary++ }, workspace: {}, window: {} };
  const c = { browser: { engine: 'firefox', binary: '/browser' } };
  const target = 'https://claude.ai/oauth/authorize?state=opaque';
  const api = facade(real, c, {}, () => {}, async (_c, value) => launches.push(value));
  assert.equal(await api.env.openExternal({ toString: raw => { assert.equal(raw, true); return target; } }), true);
  assert.deepEqual(launches, [target]); assert.equal(ordinary, 0);
  const broken = facade(real, c, {}, () => {}, async () => { throw Error('browser failed'); });
  await assert.rejects(broken.env.openExternal(target), /browser failed/); assert.equal(ordinary, 0);
});
test('browser configuration is reversible and guarded profiles only; dedicated files cannot overwrite a personal profile', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-browser-test-')); const previous = process.env.CAC_HOME; process.env.CAC_HOME = dir;
  try {
    let c = cfg.create('login', { expectedNode: 'test-node', expectedCountry: 'US' });
    const plan = browser.configure(c, process.execPath); assert.equal(plan.defaultBrowserChanged, false); assert.equal(cfg.load(c.name).browser, undefined);
    const applied = browser.configure(c, process.execPath, true); c = cfg.load(c.name);
    const profile = browser.prepare(c); const userJS = fs.readFileSync(path.join(profile, 'user.js'), 'utf8');
    assert.ok(userJS.includes('privacy.resistFingerprinting')); assert.ok(userJS.includes('network.proxy.failover_direct'));
    assert.equal(fs.statSync(profile).mode & 0o777, 0o700);
    cfg.writeJSON(path.join(browser.base(c), 'process.json'), { pid: process.pid });
    assert.throws(() => browser.prepare(c), /Close/);
    assert.throws(() => require('../runtime/deploy.cjs').rollback(applied.deployment), /Close/);
    fs.rmSync(path.join(browser.base(c), 'process.json'));
    require('../runtime/deploy.cjs').rollback(applied.deployment); assert.equal(cfg.load(c.name).browser, undefined);
    fs.rmSync(path.join(browser.base(c), 'owner.json'));
    assert.throws(() => browser.prepare(c), /unowned/);
    const isolated = cfg.create('isolated', { mode: 'isolated' });
    assert.throws(() => browser.configure(isolated, process.execPath, true), /guarded/);
  } finally { if (previous === undefined) delete process.env.CAC_HOME; else process.env.CAC_HOME = previous; fs.rmSync(dir, { recursive: true, force: true }); }
});
test('browser launch refuses an absent Guard before starting a browser', async () => {
  await assert.rejects(browser.open({ mode: 'isolated', browser: { engine: 'firefox', binary: process.execPath } }, 'https://claude.ai/'), /guarded/);
});
test('browser launcher checks live route and isolated application data before releasing OAuth navigation', async t => {
  const http = require('node:http');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-browser-launch-'));
  const previous = process.env.CAC_HOME; process.env.CAC_HOME = dir;
  const inherited = Object.fromEntries(['NODE_OPTIONS', 'SSLKEYLOGFILE', 'MOZ_DISABLE_CONTENT_SANDBOX','MOZ_APP_DATA','MOZ_LOCAL_APP_DATA'].map(k => [k, process.env[k]]));
  let childPid, c, state = 'blocked';
  let navigation;
  const preflight={url:'http://127.0.0.1:9999/check/fixture',result:Promise.resolve({}),close(){}};
  const begin=t.mock.method(require('../runtime/browser-check.cjs'),'begin',async(_c,options)=>{
    navigation=options.navigationTarget;
    assert.equal(options.profileProof.initialize,true);
    return preflight;
  });
  const server = http.createServer((_req, res) => res.end(JSON.stringify({ name: c.name, configHash: cfg.fingerprint(c), state, expiresAt: Date.now() + 10000 })));
  try {
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const helper = path.join(dir, 'browser'); const report = path.join(dir, 'launch.json');
    const script=path.join(dir,'browser-fixture.cjs'),quote=value=>"'"+String(value).replaceAll("'","'\\''")+"'";
    const earlyExit=path.join(dir,'exit');
    fs.writeFileSync(script, `const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(report)},JSON.stringify({args:process.argv.slice(2),home:process.env.HOME,appData:process.env.MOZ_APP_DATA,localData:process.env.MOZ_LOCAL_APP_DATA,nodeOptions:process.env.NODE_OPTIONS,keyLog:process.env.SSLKEYLOGFILE,disableSandbox:process.env.MOZ_DISABLE_CONTENT_SANDBOX}));setTimeout(()=>{},fs.existsSync(${JSON.stringify(earlyExit)})?1500:10000);\n`);
    // Kernel shebangs cannot quote the spaces in "CC Care.app". Use the same
    // explicit executable quoting as a real launcher instead of a broken fixture.
    fs.writeFileSync(helper, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n`, { mode: 0o700 });
    c = cfg.create('launcher', { expectedNode: 'test', expectedCountry: 'US', guardPort: server.address().port, browser: { engine: 'firefox', binary: helper } });
    const target = 'https://claude.ai/oauth/authorize?state=synthetic%2Fvalue';
    await assert.rejects(browser.open(c, target), /fresh validated/); assert.equal(fs.existsSync(report), false);
    assert.equal(begin.mock.callCount(),0);
    state = 'ready'; process.env.NODE_OPTIONS = '--invalid-cac-test'; process.env.SSLKEYLOGFILE = '/should-not-write'; process.env.MOZ_DISABLE_CONTENT_SANDBOX = '1';
    process.env.MOZ_APP_DATA=process.env.MOZ_LOCAL_APP_DATA=path.join(dir,'outside');
    const home=path.join(browser.base(c),'home');
    fs.mkdirSync(home,{recursive:true});
    const outside=path.join(dir,'outside');
    fs.mkdirSync(outside);
    fs.symlinkSync(outside,path.join(home,'firefox-app-data'),'dir');
    await assert.rejects(browser.open(c,target),{code:'CC_BROWSER_PROFILE'});
    assert.equal(begin.mock.callCount(),0);
    assert.deepEqual(fs.readdirSync(outside),[]);
    fs.unlinkSync(path.join(home,'firefox-app-data'));
    const started = await browser.open(c, target); childPid = started.pid;
    // Full-suite child process startup can exceed two seconds under load. Wait
    // for the fixture's actual signal, with an explicit bounded failure, rather
    // than assuming elapsed sleep means its report has been written.
    const fixtureDeadline=Date.now()+10000;
    while (!fs.existsSync(report) && Date.now()<fixtureDeadline) {
      assert.doesNotThrow(()=>process.kill(childPid,0),'browser fixture exited before signaling readiness');
      await new Promise(r=>setTimeout(r,25));
    }
    assert.ok(fs.existsSync(report),'browser fixture did not signal readiness within 10 seconds');
    const actual = cfg.readJSON(report);
    assert.deepEqual(actual.args, ['--new-instance', '--profile', path.join(browser.base(c), 'profile'), '--new-window', preflight.url]);
    assert.equal(navigation,target);
    assert.equal(actual.home,home);
    assert.equal(actual.appData,path.join(home,'firefox-app-data'));
    assert.equal(actual.localData,path.join(home,'firefox-local-data'));
    for(const folder of [actual.appData,actual.localData])assert.equal(fs.statSync(folder).mode&0o777,0o700);
    assert.equal(actual.nodeOptions, undefined); assert.equal(actual.keyLog, undefined); assert.equal(actual.disableSandbox, undefined);
    await assert.rejects(browser.open(c, target), /CC_BROWSER_SESSION_CHANGED/);
    process.kill(-childPid,'SIGTERM');
    const stoppedDeadline=Date.now()+5000;
    while(browser.status(c).state!=='stopped'&&Date.now()<stoppedDeadline)await new Promise(r=>setTimeout(r,25));
    assert.equal(browser.status(c).state,'stopped');
    childPid=undefined;
    fs.writeFileSync(earlyExit,'');
    preflight.result=new Promise(()=>{});
    await assert.rejects(browser.open(c,target),{code:'CC_BROWSER_STARTUP'});
    assert.equal(fs.existsSync(path.join(browser.base(c), 'launch.lock')), false);
  } finally {
    if (childPid) { try { process.kill(-childPid, 'SIGTERM'); } catch {} }
    await new Promise(r => server.close(r));
    for (const [k, v] of Object.entries(inherited)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    if (previous === undefined) delete process.env.CAC_HOME; else process.env.CAC_HOME = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test('cache sizing preserves existing cache, browser data and the managed preferences Guard checks',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cac-browser-cache-')),old=process.env.CAC_HOME;
  process.env.CAC_HOME=dir;
  t.after(()=>{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(dir,{recursive:true,force:true});});
  const c=cfg.create('cache',{expectedNode:'fixture',expectedCountry:'US',browser:{engine:'firefox',binary:process.execPath}});
  const profile=browser.prepare(c),prefs=path.join(profile,'prefs.js'),managed=fs.readFileSync(path.join(profile,'user.js'),'utf8');
  fs.mkdirSync(path.join(profile,'cache2'));
  fs.writeFileSync(path.join(profile,'cache2','existing'),'warm cache');
  fs.writeFileSync(path.join(profile,'cookies.sqlite'),'fixture login');
  fs.writeFileSync(prefs,'user_pref("browser.cache.disk.capacity", 65536);\nuser_pref("browser.startup.page", 3);\n');
  browser.prepare(c);
  const next=fs.readFileSync(prefs,'utf8');
  assert.match(next,/browser\.cache\.disk\.capacity", 786432/);
  assert.match(next,/browser\.cache\.disk\.smart_size\.enabled", false/);
  assert.ok(next.includes(`user_pref("browser.cache.disk.parent_directory", ${JSON.stringify(profile)});`));
  assert.doesNotMatch(next,/65536/);
  assert.match(next,/browser\.startup\.page", 3/);
  assert.equal(fs.readFileSync(path.join(profile,'user.js'),'utf8'),managed);
  assert.equal(fs.readFileSync(path.join(profile,'cache2','existing'),'utf8'),'warm cache');
  assert.equal(fs.readFileSync(path.join(profile,'cookies.sqlite'),'utf8'),'fixture login');
  browser.prepare(c);
  assert.equal(fs.readFileSync(prefs,'utf8'),next);
});
test('browser lifecycle refuses PID reuse or unverifiable identity',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cac-browser-identity-')),previous=process.env.CAC_HOME;process.env.CAC_HOME=dir;
 try {
  const c=cfg.create('identity',{expectedNode:'fixture',expectedCountry:'US',browser:{engine:'firefox',binary:process.execPath}});
  browser.prepare(c);const record={pid:process.pid,birth:'fixture-birth',executable:fs.realpathSync(process.execPath),configHash:cfg.fingerprint(c)};
  cfg.writeJSON(path.join(browser.base(c),'process.json'),record);
  const evidence=()=>({birth:record.birth,executable:record.executable});assert.equal(browser.status(c,evidence).canClose,true);
  assert.equal(browser.status(c,()=>({...evidence(),birth:'reused-pid'})).canClose,false);
  assert.equal(browser.status({...c,guardPort:c.guardPort+1},evidence).canClose,false);
  assert.throws(()=>browser.close(c),/cannot be confirmed/);
 } finally {if(previous===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=previous;fs.rmSync(dir,{recursive:true,force:true});}
});

test('dedicated browser disables external protocol handoff and uses fixed web entry',async()=>{
 assert.equal(browser.preferences(17900)['network.protocol-handler.external-default'],false);
 assert.equal(typeof browser.web,'function');
});

test('a positively reused native PID is stopped and can never be signalled as Firefox',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cac-browser-reused-')),old=process.env.CAC_HOME;process.env.CAC_HOME=dir;
 // Exercise the evidence path alone: no direct native start instant.
 t.mock.method(require('../runtime/region.cjs'),'birth',()=>null);
 try{
  const c=cfg.create('reuse',{expectedNode:'fixture',expectedCountry:'US',browser:{engine:'firefox',binary:process.execPath}});
  const file=path.join(browser.base(c),'process.json');cfg.writeJSON(file,{pid:process.pid,birth:'proc-start:100:123',executable:process.execPath});
  assert.equal(browser.status(c,()=>({birth:'proc-start:200:456',executable:'/unrelated'})).state,'stopped');
  assert.equal(browser.status(c,()=>({birth:'legacy-incomparable',executable:'/unrelated'})).state,'unverified-process');
  assert.equal(browser.status(c,()=>null).state,'unverified-process');
 }finally{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(dir,{recursive:true,force:true});}
});
test('protected reused browser PIDs are stopped before signalling, but uncertain identity still refuses',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cac-browser-eperm-')),old=process.env.CAC_HOME;process.env.CAC_HOME=dir;
 try{
  const c=cfg.create('reuse',{expectedNode:'fixture',expectedCountry:'US',browser:{engine:'firefox',binary:process.execPath}});
  const file=path.join(browser.base(c),'process.json');cfg.writeJSON(file,{pid:69794,birth:'proc-start:1793152915:182200',executable:'/fixture/firefox'});
  const bytes=fs.readFileSync(file),kill=t.mock.method(process,'kill',()=>{throw Object.assign(Error('permission denied'),{code:'EPERM'});});
  const evidence=()=>({birth:'proc-start:1793932683:685578',executable:'/usr/libexec/logd_helper'});
  assert.equal(browser.status(c,evidence).state,'stopped');assert.equal(kill.mock.callCount(),0);
  for(const actual of [null,{birth:'legacy-incomparable'}, {birth:'proc-start:1793152915:182200'}])assert.throws(()=>browser.status(c,()=>actual),{code:'EPERM'});
  assert.deepEqual(fs.readFileSync(file),bytes);
 }finally{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(dir,{recursive:true,force:true});}
});
test('a positively reused browser PID is stopped even when ps-based evidence fails',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cac-browser-reuse-nops-')),old=process.env.CAC_HOME;process.env.CAC_HOME=dir;
 try{
  const c=cfg.create('reuse-nops',{expectedNode:'fixture',expectedCountry:'US',browser:{engine:'firefox',binary:process.execPath}});
  cfg.writeJSON(path.join(browser.base(c),'process.json'),{pid:process.pid,birth:'proc-start:100:123',executable:'/fixture/firefox'});
  const birth=t.mock.method(require('../runtime/region.cjs'),'birth',()=>'proc-start:200:456');
  assert.equal(browser.status(c,()=>null).state,'stopped');
  // Same instant: the recorded browser is still this process, never cleared.
  birth.mock.mockImplementation(()=>'proc-start:100:123');
  assert.notEqual(browser.status(c,()=>null).state,'stopped');
 }finally{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(dir,{recursive:true,force:true});}
});
test('browser preparation ignores a positively reused birth but still refuses an unknown live browser',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cac-browser-preparation-reuse-')),old=process.env.CAC_HOME;process.env.CAC_HOME=dir;
 try{
  const c=cfg.create('reuse',{expectedNode:'fixture',expectedCountry:'US',browser:{engine:'firefox',binary:process.execPath}});
  const file=path.join(browser.base(c),'process.json');cfg.writeJSON(file,{pid:process.pid,birth:'proc-start:100:123',executable:'/fixture/firefox'});
  const birth=t.mock.method(require('../runtime/region.cjs'),'birth',()=>'proc-start:200:456');
  assert.doesNotThrow(()=>browser.ensureStopped(c));
  birth.mock.mockImplementation(()=>null);
  assert.throws(()=>browser.ensureStopped(c),/Close the dedicated login browser/);
 }finally{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(dir,{recursive:true,force:true});}
});
