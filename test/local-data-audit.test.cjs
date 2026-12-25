'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const audit=require('../runtime/local-data-audit.cjs');
function fixture(t){const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'cac-audit-')));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));const configDir=path.join(home,'.cac','envs','work','.claude');fs.mkdirSync(configDir,{recursive:true});return {home,c:{name:'work',configDir},env:{}};}
function put(file,text='fixture'){fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,text);}
test('audit inventories browser storage metadata without opening databases or returning secrets',t=>{
 const o=fixture(t),support=path.join(o.home,'Library','Application Support');
 put(path.join(support,'Google','Chrome','Profile 3','Network','Cookies'),'COOKIE-SECRET');
 put(path.join(support,'Microsoft Edge','Default','Local Storage','leveldb','0001.log'),'SESSION-SECRET');
 put(path.join(o.c.configDir,'.credentials.json'),'CREDENTIAL-SECRET');
 put(path.join(o.c.configDir,'settings.json'),JSON.stringify({apiKeyHelper:'do-not-execute-SECRET',env:{SECRET:'SETTINGS-SECRET'}}));
 o.env={ANTHROPIC_API_KEY:'API-SECRET',ANTHROPIC_BASE_URL:'https://SECRET.invalid'};
 const originalRead=fs.readFileSync,originalOpen=fs.openSync,opened=[];
 t.mock.method(fs,'readFileSync',function(file,...args){opened.push(String(file));return originalRead.call(fs,file,...args);});
 t.mock.method(fs,'openSync',function(file,...args){opened.push(String(file));return originalOpen.call(fs,file,...args);});
 const result=audit.audit(o.c,o),encoded=JSON.stringify(result);
 assert.equal(result.environment,'work');assert.equal(result.authentication.loginState,'unknown');
 assert.ok(!encoded.includes('SECRET'));
 assert.ok(!opened.some(f=>/Cookies|credentials|0001/.test(f)));
 const chrome=result.external.find(r=>r.id==='chrome');assert.equal(chrome.profiles.length,1);
 const cookie=chrome.profiles[0].storage.find(s=>s.id==='cookies');assert.equal(cookie.files,1);assert.equal(cookie.bytes,13);
 assert.equal(result.authentication.sources.find(s=>s.id==='helper-settings.json').present,true);
 assert.equal(result.authentication.sources.find(s=>s.id==='keychain').present,null);
});
test('Firefox actual and registered relative profiles are deduplicated; external paths and symlinks are not followed',t=>{
 const o=fixture(t),root=path.join(o.home,'Library','Application Support','Firefox'),outside=path.join(o.home,'outside');
 put(path.join(root,'Profiles','abc.default','cookies.sqlite'),'one');
 put(path.join(root,'custom','cookies.sqlite'),'two');put(path.join(outside,'cookies.sqlite'),'outside');
 fs.symlinkSync(outside,path.join(root,'Profiles','linked'));
 put(path.join(root,'profiles.ini'),'[Profile0]\nIsRelative=1\nPath=Profiles/abc.default\n[Profile1]\nIsRelative=1\nPath=custom\n[Profile2]\nIsRelative=0\nPath='+outside+'\n[Profile3]\nIsRelative=1\nPath=../../outside\n');
 const row=audit.audit(o.c,o).external.find(r=>r.id==='firefox');
 assert.equal(row.profiles.length,3);assert.equal(row.profiles.find(p=>p.path.endsWith('/linked')).status,'skipped-link');
 assert.deepEqual(row.profiles.find(p=>p.path.endsWith('/linked')).storage,[]);
 assert.equal(row.profiles.filter(p=>p.path.endsWith('/abc.default')).length,1);
 assert.ok(!row.profiles.some(p=>p.path===outside));
});
test('missing, linked and invalid authentication settings are distinguished',t=>{
 const o=fixture(t),outside=path.join(o.home,'private.json');put(outside,'{"apiKeyHelper":"secret"}');
 fs.symlinkSync(outside,path.join(o.c.configDir,'settings.json'));put(path.join(o.c.configDir,'settings.local.json'),'{broken');
 const r=audit.authentication(o.c,o);
 assert.equal(r.sources.find(s=>s.id==='helper-settings.json').status,'skipped-link');
 assert.equal(r.sources.find(s=>s.id==='helper-settings.json').present,null);
 assert.equal(r.sources.find(s=>s.id==='helper-settings.local.json').status,'invalid');
 assert.equal(r.sources.find(s=>s.id==='credentials-file').status,'missing');
 assert.equal(r.sources.find(s=>s.id==='ANTHROPIC_API_KEY').present,false);
});
test('deep storage is explicitly partial rather than reporting a complete size',t=>{
 const o=fixture(t),root=path.join(o.home,'Library','Application Support','Google','Chrome','Default','Cache');
 put(path.join(root,...Array(9).fill('nested'),'data'),'hidden');
 const row=audit.externalAudit(o).find(r=>r.id==='chrome').profiles[0].storage.find(s=>s.id==='cache');
 assert.equal(row.truncated,true);assert.equal(row.files,0);
});
test('a symlink at a browser ancestor never leads to an external profile scan',t=>{
 const o=fixture(t),support=path.join(o.home,'Library','Application Support'),outside=path.join(o.home,'elsewhere');
 put(path.join(outside,'Chrome','Default','Cookies'),'secret');fs.mkdirSync(support,{recursive:true});fs.symlinkSync(outside,path.join(support,'Google'));
 const row=audit.externalAudit(o).find(r=>r.id==='chrome');assert.equal(row.status,'skipped-link');assert.equal(row.present,true);assert.deepEqual(row.profiles,[]);
});
test('Chromium registered custom directories are included without account labels or vanished profiles',t=>{
 const o=fixture(t),root=path.join(o.home,'Library','Application Support','Google','Chrome');
 put(path.join(root,'Custom','Cookies'),'fixture');
 put(path.join(root,'Local State'),JSON.stringify({profile:{info_cache:{Custom:{user_name:'PRIVATE-EMAIL'},Gone:{},'../elsewhere':{}}}}));
 const row=audit.externalAudit(o).find(r=>r.id==='chrome');assert.equal(row.profiles.length,1);
 assert.ok(row.profiles[0].path.endsWith('/Custom'));assert.ok(!JSON.stringify(row).includes('PRIVATE-EMAIL'));
});
test('public caches, Desktop state, crash reports and ordinary account files are informational metadata only',t=>{
 const o=fixture(t),lib=path.join(o.home,'Library');
 put(path.join(o.home,'.claude.json'),'PRIVATE-ACCOUNT');
 put(path.join(lib,'Caches','claude-cli-nodejs','cache'),'PRIVATE-CACHE');
 put(path.join(lib,'Application Support','Claude-3p','Cookies'),'PRIVATE-COOKIE');
 put(path.join(lib,'Logs','DiagnosticReports','Claude-2026.ips'),'PRIVATE-CRASH');
 put(path.join(lib,'Logs','DiagnosticReports','Other-2026.ips'),'PRIVATE-OTHER');
 put(path.join(lib,'Preferences','ByHost','com.anthropic.claudefordesktop.ABCD.plist'),'PRIVATE-PREF');
 const original=fs.openSync,opened=[];t.mock.method(fs,'openSync',function(file,...args){opened.push(String(file));return original.call(fs,file,...args);});
 const r=audit.audit(o.c,o);assert.ok(!JSON.stringify(r).includes('PRIVATE-'));
 assert.equal(r.external.find(x=>x.id==='claude-state').storage[0].bytes,15);
 assert.equal(r.external.find(x=>x.id==='shared-caches').storage[0].present,true);
 const system=r.external.find(x=>x.id==='desktop-system');assert.ok(system.storage.some(x=>x.path.endsWith('Claude-2026.ips')));assert.ok(!system.storage.some(x=>x.path.endsWith('Other-2026.ips')));
 assert.ok(!opened.some(f=>/claude.json|Cookies|2026.ips|ABCD.plist/.test(f)));
 assert.equal(r.ownership.inspection,'directory-metadata-only');assert.equal(r.ownership.settingsPinned,false);
 assert.ok(r.external.every(x=>x.scope.includes('不代表')));
});
