'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const updates=require('../runtime/firefox-updates.cjs');

// On macOS Firefox 161 reads app.update.auto and app.update.background.enabled as PROFILE
// preferences (UpdateUtils PER_INSTALLATION_PREFS_PLATFORMS = ["win"]); update-config.json is
// a Windows-only file. These tests pin that the switch is written to the dedicated profile's
// prefs.js and nowhere else.
const C={name:'t',browser:{engine:'firefox',binary:'/Applications/Firefox.app/Contents/MacOS/firefox'}};
function fixture(t,{prefs,policy={},noProfile=false}={}){
 const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'cc-ffu-'))),cacHome=path.join(home,'.cac'),profile=path.join(cacHome,'envs','t','login-browser','profile');
 // Local data checks only accept paths inside CAC_HOME.
 const oldHome=process.env.CAC_HOME;process.env.CAC_HOME=cacHome;fs.mkdirSync(path.dirname(profile),{recursive:true,mode:0o700});
 t.after(()=>{if(oldHome===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=oldHome;fs.rmSync(home,{recursive:true,force:true});});
 if(!noProfile)fs.mkdirSync(profile,{mode:0o700});
 const file=path.join(profile,'prefs.js');if(prefs!==undefined)fs.writeFileSync(file,prefs);
 const root=path.join(home,'Library/Caches/Mozilla/updates/Applications/Firefox');fs.mkdirSync(path.join(root,'updates/0'),{recursive:true});
 return {deps:{home,cacHome,policy,profile},home,profile,file,root,text:()=>fs.readFileSync(file,'utf8'),pref:()=>JSON.parse(fs.readFileSync(path.join(cacHome,'firefox-updates.json'),'utf8'))};
}
const OFF='user_pref("app.update.auto", false);\nuser_pref("app.update.background.enabled", false);\n';

test('a profile without the switches means Firefox defaults: both on, and reading writes nothing',t=>{
 const f=fixture(t,{prefs:'user_pref("browser.startup.page", 0);\n'});const s=updates.status(C,f.deps);
 assert.equal(s.state,'on');assert.equal(s.autoUpdate,true);assert.equal(s.backgroundUpdate,true);assert.equal(s.choice,null);
 assert.equal(f.text(),'user_pref("browser.startup.page", 0);\n');assert.equal(fs.existsSync(path.join(f.deps.cacHome,'firefox-updates.json')),false);
});

test('the default turns both switches off in prefs.js, keeps every other line, and records the choice',t=>{
 const f=fixture(t,{prefs:'user_pref("browser.cache.disk.capacity", 786432);\nuser_pref("app.update.auto", true);'});
 const r=updates.applyDefault(C,f.deps);
 assert.equal(r.applied,true);assert.equal(r.state,'off');
 assert.equal(f.text(),'user_pref("browser.cache.disk.capacity", 786432);\n'+OFF);
 assert.equal(f.pref().choice,'block');
});

test('nothing is written to the Firefox update cache, the way the Windows file would be',t=>{
 const f=fixture(t,{prefs:''});updates.applyDefault(C,f.deps);
 assert.equal(fs.existsSync(path.join(f.root,'update-config.json')),false);
});

test('running the default again changes nothing',t=>{
 const f=fixture(t,{prefs:''});updates.applyDefault(C,f.deps);const before=f.text();
 const again=updates.applyDefault(C,f.deps);
 assert.equal(again.applied,false);assert.equal(again.skipped,'already-off');assert.equal(f.text(),before);
});

test('the user can turn updates back on and the default then respects that choice',t=>{
 const f=fixture(t,{prefs:'user_pref("a.b", 1);\n'});updates.applyDefault(C,f.deps);
 const on=updates.enable(C,f.deps);
 assert.equal(on.state,'on');assert.equal(f.pref().choice,'allow');
 assert.equal(f.text(),'user_pref("a.b", 1);\n');
 const skipped=updates.applyDefault(C,f.deps);
 assert.equal(skipped.applied,false);assert.equal(skipped.skipped,'user-kept-updates');assert.equal(updates.status(C,f.deps).state,'on');
 assert.equal(updates.applyToProfile(f.profile,f.deps).skipped,'user-kept-updates');assert.equal(f.text(),'user_pref("a.b", 1);\n');
 assert.equal(updates.disable(C,f.deps).state,'off');assert.equal(f.pref().choice,'block');
});

test('a partly disabled profile is reported and completed',t=>{
 const f=fixture(t,{prefs:'user_pref("app.update.auto", false);\n'});
 assert.equal(updates.status(C,f.deps).state,'partial');
 assert.equal(updates.applyDefault(C,f.deps).state,'off');assert.equal(f.text(),OFF);
});

test('preparing the browser applies the default and is idempotent',t=>{
 const f=fixture(t,{prefs:'user_pref("x", 1);\n'});
 assert.equal(updates.applyToProfile(f.profile,f.deps).applied,true);
 assert.equal(updates.applyToProfile(f.profile,f.deps).applied,false);
 assert.equal(f.text(),'user_pref("x", 1);\n'+OFF);
});

test('an oversized or linked preference file is never overwritten',t=>{
 const f=fixture(t);
 fs.writeFileSync(f.file,'x'.repeat(5*1024*1024));
 assert.equal(updates.status(C,f.deps).state,'unreadable');
 const r=updates.applyDefault(C,f.deps);assert.equal(r.applied,false);assert.equal(r.state,'unreadable');
 assert.equal(fs.statSync(f.file).size,5*1024*1024);
 fs.rmSync(f.file);fs.symlinkSync('/etc/hosts',f.file);
 assert.equal(updates.status(C,f.deps).state,'unreadable');assert.equal(updates.disable(C,f.deps).applied,false);
 assert.equal(fs.readlinkSync(f.file),'/etc/hosts');
});

test('an enterprise policy that fixes the setting is respected and never overridden',t=>{
 const f=fixture(t,{prefs:'',policy:{AppAutoUpdate:true}});
 const s=updates.status(C,f.deps);assert.equal(s.state,'locked');assert.equal(s.locked,true);
 for(const run of [()=>updates.applyDefault(C,f.deps),()=>updates.disable(C,f.deps)]){const r=run();assert.equal(r.applied,false);}
 assert.equal(f.text(),'');
 const off=fixture(t,{prefs:'',policy:{DisableAppUpdate:true}});const d=updates.status(C,off.deps);
 assert.equal(d.state,'locked');assert.equal(d.autoUpdate,false);assert.equal(d.backgroundUpdate,false);
});

test('a browser that was never prepared has no profile yet: the default is applied at its first launch',t=>{
 const f=fixture(t,{noProfile:true});
 assert.equal(updates.status(C,f.deps).state,'off');
 const r=updates.applyDefault(C,f.deps);assert.equal(r.applied,false);assert.equal(r.skipped,'applied-at-first-launch');
 assert.equal(fs.existsSync(f.profile),false,'no unowned profile directory is created');assert.equal(f.pref().choice,'block');
});

test('a staged update is reported but not touched',t=>{
 const f=fixture(t,{prefs:''});fs.writeFileSync(path.join(f.root,'updates/0/update.status'),'applied\n');fs.writeFileSync(path.join(f.root,'updates/0/update.version'),'162.0.1');
 const s=updates.status(C,f.deps);assert.deepEqual(s.pendingUpdate,{state:'applied',version:'162.0.1'});
 updates.applyDefault(C,f.deps);assert.equal(fs.readFileSync(path.join(f.root,'updates/0/update.status'),'utf8'),'applied\n');
});

test('an environment without a Firefox program is unsupported',t=>{
 const f=fixture(t,{prefs:''});
 for(const binary of ['relative/firefox','/Applications/Firefox.app/Contents/Resources/firefox','']){
  const r=updates.applyDefault({name:'t',browser:{binary}},f.deps);assert.equal(r.applied,false);assert.equal(r.state,'unsupported');
 }
 assert.equal(updates.updateRoot('/Applications/Firefox Nightly.app/Contents/MacOS/firefox',{home:'/h'}),'/h/Library/Caches/Mozilla/updates/Applications/Firefox Nightly');
});

test('browser preparation writes the switches into the profile, not into the protected user.js',t=>{
 const src=fs.readFileSync(path.join(__dirname,'../runtime/browser.cjs'),'utf8');
 assert.ok(src.indexOf("firefox-updates.cjs').applyToProfile(profile)")>src.indexOf('prepareCache(profile);'));
 const browser=require('../runtime/browser.cjs');
 const user=browser.userJS(18000,null,'compatible','natural');
 assert.ok(!user.includes('app.update.'),'user.js stays byte-compatible with a deployed Guard');
 const wf=fs.readFileSync(path.join(__dirname,'../runtime/desktop-workflow.cjs'),'utf8');
 assert.ok(wf.indexOf("'browser','firefox-updates','default'")>wf.indexOf("'browser','configure'"));
});
