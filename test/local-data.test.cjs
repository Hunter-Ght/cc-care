'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawnSync}=require('node:child_process');
const cfg=require('../runtime/config.cjs'),data=require('../runtime/local-data.cjs'),io=require('../runtime/local-data-fs.cjs'),vault=require('../runtime/local-data-vault.cjs'),access=require('../runtime/data-access.cjs');
function fixture(t){const temp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'cac-data-'))),old=process.env.CAC_HOME;process.env.CAC_HOME=path.join(temp,'cac');t.after(()=>{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(temp,{recursive:true,force:true});});const c=cfg.create('test',{mode:'isolated'}),root=cfg.envDir(c.name);const put=(rel,bytes)=>{const f=path.join(root,rel);fs.mkdirSync(path.dirname(f),{recursive:true,mode:0o700});fs.writeFileSync(f,bytes,{mode:0o600});return f;};return {c,root,put,temp};}
const act=(c,kind,backup)=>data.apply(c,data.plan(c,{kind,backup}).id);
test('cache clearing is scoped, encrypted, restores exactly, and preserves settings and identity',t=>{
 const {c,root,put}=fixture(t),cache=put('.claude/cache/a','secret-cookie-like-value'),settings=put('.claude/settings.json','{"hooks":{"keep":true}}'),sessions=put('.claude/projects/session.jsonl','user conversations');
 const uuid=fs.readFileSync(path.join(root,'uuid'),'utf8'),before=io.tree(path.join(root,'.claude/cache')).digest;
 const inventory=data.inventory(c);assert.equal(inventory.rows.find(r=>r.rel==='.claude/cache').files,1);
 const result=act(c,'cache');assert(!fs.existsSync(cache));assert(fs.existsSync(settings));assert(fs.existsSync(sessions));assert.equal(fs.readFileSync(path.join(root,'uuid'),'utf8'),uuid);assert.equal(result.keychainChanged,false);
 const dir=path.join(vault.base(c),'backups',result.backupID);for(const n of fs.readdirSync(dir))assert(!fs.readFileSync(path.join(dir,n)).includes(Buffer.from('secret-cookie-like-value')));
 assert.equal(fs.statSync(path.join(vault.base(c),'vault.key')).mode&0o077,0);
 act(c,'restore',result.backupID);assert.equal(io.tree(path.join(root,'.claude/cache')).digest,before);assert.equal(fs.readFileSync(cache,'utf8'),'secret-cookie-like-value');assert.equal(data.history(c).length,2);
});
test('full local snapshot restores nested data and makes a safety snapshot of newer data',t=>{
 const {c,put,root}=fixture(t);const f=put('.claude/projects/thread.jsonl','old');put('vscode/user-data/User/settings.json','{"kept":true}');put('login-browser/profile/cookies.sqlite','private');put('login-browser/home/cache/a','aux');cfg.writeJSON(path.join(root,'login-browser/owner.json'),{schema:1,name:c.name,profile:path.join(root,'login-browser/profile')});
 const result=act(c,'backup');fs.writeFileSync(f,'new');put('.claude/new-file','newer');const restored=act(c,'restore',result.backupID);assert.equal(fs.readFileSync(f,'utf8'),'old');assert(!fs.existsSync(path.join(root,'.claude/new-file')));act(c,'restore',restored.backupID);assert.equal(fs.readFileSync(f,'utf8'),'new');assert.equal(fs.readFileSync(path.join(root,'.claude/new-file'),'utf8'),'newer');
});
test('automatic safety backups keep only the newest per operation and never delete manual backups',t=>{
 const {c,put}=fixture(t),manual=act(c,'backup');
 put('.claude/cache/first','one');act(c,'cache');put('.claude/cache/second','two');act(c,'cache');
 const rows=data.history(c),automatic=rows.filter(r=>r.automatic),manualRow=rows.find(r=>r.id===manual.backupID);
 assert.equal(automatic.length,1);assert.equal(manualRow.automatic,false);assert.equal(fs.existsSync(path.join(vault.base(c),'backups',manual.backupID)),true);
});
test('changing a file after preview refuses before touching live files',t=>{const {c,put}=fixture(t),f=put('.claude/cache/a','before'),p=data.plan(c,{kind:'cache'});fs.writeFileSync(f,'later');assert.throws(()=>data.apply(c,p.id),/changed since preview/);assert.equal(fs.readFileSync(f,'utf8'),'later');assert.equal(data.history(c).length,0);});
test('restore never silently overwrites changes made after preview',t=>{const {c,put}=fixture(t),f=put('.claude/cache/a','old'),b=act(c,'backup'),p=data.plan(c,{kind:'restore',backup:b.backupID});fs.writeFileSync(f,'do not lose');assert.throws(()=>data.apply(c,p.id),/changed since preview/);assert.equal(fs.readFileSync(f,'utf8'),'do not lose');});
test('damaged or swapped encrypted files fail authentication before writes',t=>{const {c,put}=fixture(t),f=put('.claude/cache/a','first');put('.claude/cache/b','second');const b=act(c,'backup'),dir=path.join(vault.base(c),'backups',b.backupID);const a=fs.readFileSync(path.join(dir,'0')),other=fs.readFileSync(path.join(dir,'1'));fs.writeFileSync(path.join(dir,'0'),other);fs.writeFileSync(path.join(dir,'1'),a);assert.throws(()=>data.plan(c,{kind:'restore',backup:b.backupID}));assert.equal(fs.readFileSync(f,'utf8'),'first');});
test('refuses external config roots, symbolic links, external hard links, and unowned browser data',t=>{
 const {c,put,temp}=fixture(t);
 assert.throws(()=>data.plan({...c,configDir:temp},{kind:'cache'}),/External/);
 const f=put('.claude/cache/a','keep'),link=path.join(c.configDir,'cache/link');
 fs.symlinkSync(temp,link);assert.throws(()=>data.plan(c,{kind:'cache'}),/Unsafe/);fs.unlinkSync(link);
 // A second name outside the selected cache must still refuse, even if it is
 // elsewhere in this same environment. Internal names are tested below.
 const outside=put('.claude/projects/placeholder','');fs.unlinkSync(outside);fs.linkSync(f,outside);
 assert.throws(()=>data.plan(c,{kind:'cache'}),/hard links outside/);
 assert.equal(fs.readFileSync(f,'utf8'),'keep');fs.unlinkSync(outside);
 put('login-browser/profile/user.js','');assert.throws(()=>data.plan(c,{kind:'browser'}));
});
test('browser reset removes only owned Firefox trees and keeps Claude login and device IDs',t=>{const {c,root,put}=fixture(t);put('login-browser/profile/cookies.sqlite','cookies');put('login-browser/home/cache/file','cache');put('.claude/.credentials.json','credentials');cfg.writeJSON(path.join(root,'login-browser/owner.json'),{schema:1,name:c.name,profile:path.join(root,'login-browser/profile')});const b=act(c,'browser');assert(!fs.existsSync(path.join(root,'login-browser/profile')));assert(fs.existsSync(path.join(root,'login-browser/owner.json')));assert.equal(fs.readFileSync(path.join(c.configDir,'.credentials.json'),'utf8'),'credentials');act(c,'restore',b.backupID);assert.equal(fs.readFileSync(path.join(root,'login-browser/profile/cookies.sqlite'),'utf8'),'cookies');});
test('history cleaning is separate and preserves skills, settings, debug logs, plans and cache',t=>{const {c,put}=fixture(t);for(const f of ['projects/chat','history.jsonl','file-history/a','skills/a','settings.json','debug/log','plans/a','cache/a'])put('.claude/'+f,f);act(c,'history');for(const f of ['projects','history.jsonl','file-history'])assert(!fs.existsSync(path.join(c.configDir,f)));for(const f of ['skills/a','settings.json','debug/log','plans/a','cache/a'])assert(fs.existsSync(path.join(c.configDir,f)));});
test('live process records and access leases prevent cleaning',t=>{const {c,root,put}=fixture(t);put('.claude/cache/a','keep');const release=access.acquire(c);assert.throws(()=>data.plan(c,{kind:'cache'}),/Close Claude/);release();put('login-browser/process.json',JSON.stringify({pid:process.pid}));assert.throws(()=>data.plan(c,{kind:'cache'}),/Close/);assert(fs.existsSync(path.join(root,'.claude/cache/a')));});
function interrupt(c,id,src){const code=`const fs=require('node:fs');const cfg=require(${JSON.stringify(require.resolve('../runtime/config.cjs'))});const data=require(${JSON.stringify(require.resolve('../runtime/local-data.cjs'))});const rename=fs.renameSync;fs.renameSync=function(a,b){rename(a,b);if(a===${JSON.stringify(src)})process.kill(process.pid,'SIGKILL');};data.apply(cfg.load('test'),${JSON.stringify(id)});`;const r=spawnSync(process.execPath,['-e',code],{env:process.env,encoding:'utf8'});assert.equal(r.signal,'SIGKILL',r.stderr);}
test('kill between moving originals and committing is recoverable and blocks all launchers',async t=>{const {c,put}=fixture(t),f=put('.claude/cache/a','original'),p=data.plan(c,{kind:'cache'});interrupt(c,p.id,path.dirname(f));assert(fs.existsSync(access.pending(c)));assert.throws(()=>access.acquire(c),/interrupted/);await assert.rejects(require('../runtime/launch.cjs').run(c,[]),/interrupted/);await assert.rejects(require('../runtime/browser.cjs').blank({...c,mode:'guarded'}),/interrupted/);await assert.rejects(require('../runtime/vscode.cjs').open(c,'/usr/bin/true'),/interrupted/);act(c,'recover');assert.equal(fs.readFileSync(f,'utf8'),'original');assert(!fs.existsSync(access.pending(c)));});
test('recovery refuses newer files left by another program after a crash',t=>{const {c,put}=fixture(t),f=put('.claude/cache/a','original'),p=data.plan(c,{kind:'cache'});interrupt(c,p.id,path.dirname(f));put('.claude/cache/new','new work');assert.throws(()=>data.plan(c,{kind:'recover'}),/conflict/);assert.equal(fs.readFileSync(path.join(c.configDir,'cache/new'),'utf8'),'new work');});
test('failed restore can roll back both existing and initially missing targets',t=>{const {c,put}=fixture(t);put('.claude/cache/a','archive');put('vscode/user-data/a','archive-vscode');const b=act(c,'backup');fs.rmSync(path.join(c.configDir,'cache'),{recursive:true});fs.rmSync(path.join(cfg.envDir(c.name),'vscode/user-data'),{recursive:true});put('.claude/new','new');const before=io.tree(c.configDir).digest,p=data.plan(c,{kind:'restore',backup:b.backupID});interrupt(c,p.id,c.configDir);act(c,'recover');assert.equal(io.tree(c.configDir).digest,before);assert(!fs.existsSync(path.join(cfg.envDir(c.name),'vscode/user-data')));});
test('plan binding rejects cross-profile, expired and changed profile plans',t=>{const {c,put}=fixture(t);put('.claude/cache/a','a');const p=data.plan(c,{kind:'cache'}),f=path.join(vault.base(c),'plans',p.id+'.json'),saved=cfg.readJSON(f);cfg.writeJSON(f,{...saved,at:Date.now()-1800001});assert.throws(()=>data.apply(c,p.id),/expired/);cfg.writeJSON(f,saved);cfg.writeJSON(path.join(cfg.envDir(c.name),'managed.json'),{...c,telemetry:'transparent'});assert.throws(()=>data.apply(cfg.load(c.name),p.id),/config changed/);});

test('preparing browser or VSCode cannot write while local data writer is active',t=>{
 const {c}=fixture(t),release=access.acquire(c);
 try{
  assert.throws(()=>require('../runtime/browser.cjs').prepare(c),/running/);
  assert.throws(()=>require('../runtime/browser.cjs').configure(c,'/usr/bin/true',true),/running/);
  assert.throws(()=>require('../runtime/vscode.cjs').harden(c,'/missing',true),/running/);
 }finally{release();}
});
test('recovery itself can crash after reverting one target and resume without data loss',t=>{
 const {c,root,put}=fixture(t);const a=put('.claude/cache/a','archive'),b=put('vscode/user-data/User/a','archive-vscode');
 const snapshot=act(c,'backup');fs.writeFileSync(a,'new claude');fs.writeFileSync(b,'new vscode');
 const beforeClaude=io.tree(c.configDir).digest,beforeCode=io.tree(path.join(root,'vscode/user-data')).digest;
 const p=data.plan(c,{kind:'restore',backup:snapshot.backupID});interrupt(c,p.id,path.join(root,'vscode/user-data'));
 const recover=data.plan(c,{kind:'recover'});interrupt(c,recover.id,c.configDir);
 assert(fs.existsSync(access.pending(c)));act(c,'recover');
 assert.equal(io.tree(c.configDir).digest,beforeClaude);assert.equal(io.tree(path.join(root,'vscode/user-data')).digest,beforeCode);
 assert(!fs.existsSync(access.pending(c)));
});
test('named pipes are rejected without reading or removing them',t=>{
 const {c,put}=fixture(t);put('.claude/cache/a','keep');const fifo=path.join(c.configDir,'cache/pipe');
 const r=spawnSync('/usr/bin/mkfifo',[fifo]);assert.equal(r.status,0);
 assert.throws(()=>data.plan(c,{kind:'cache'}),/Unsafe/);assert(fs.lstatSync(fifo).isFIFO());
});
test('writer publication crash and an interrupted empty release do not strand the profile',t=>{
 const {c,root}=fixture(t);
 const code=`const fs=require('node:fs');const cfg=require(${JSON.stringify(require.resolve('../runtime/config.cjs'))});const access=require(${JSON.stringify(require.resolve('../runtime/data-access.cjs'))});const rename=fs.renameSync;fs.renameSync=function(a,b){if(b.endsWith('/data-access.lock'))process.kill(process.pid,'SIGKILL');return rename(a,b);};access.acquire(cfg.load('test'));`;
 const killed=spawnSync(process.execPath,['-e',code],{env:process.env,encoding:'utf8'});assert.equal(killed.signal,'SIGKILL',killed.stderr);
 assert(!fs.existsSync(path.join(root,'data-access.lock')));access.acquire(c)();
 fs.mkdirSync(path.join(root,'data-access.lock'),{mode:0o700});access.acquire(c)();
 assert(!fs.existsSync(path.join(root,'data-access.lock')));
});

test('direct deployment apply, rollback and recovery share the local-data access lease',t=>{
 const {c,root,put}=fixture(t),deploy=require('../runtime/deploy.cjs');
 const file=put('vscode/user-data/User/settings.json','{"keep":true}');
 const plan={schema:1,environment:c.name,operations:[deploy.target(file,'{"keep":true,"changed":true}')]};
 let release=access.acquire(c);
 try{assert.throws(()=>deploy.apply(plan),/running/);assert.equal(fs.readFileSync(file,'utf8'),'{"keep":true}');}finally{release();}
 let overlapChecked=false,result;const rename=fs.renameSync;fs.renameSync=function(a,b){if(b===file){assert.throws(()=>access.acquire(c),/Close Claude/);overlapChecked=true;}return rename(a,b);};
 try{result=deploy.apply(plan);}finally{fs.renameSync=rename;}assert(overlapChecked);
 const journal=path.join(cfg.home(),'deployments',result.deployment+'.json');
 release=access.acquire(c);
 try{
  assert.throws(()=>deploy.rollback(result.deployment),/running/);
  const saved=cfg.readJSON(journal);cfg.writeJSON(journal,{...saved,state:'applying',ownerPid:99999999});
  assert.throws(()=>deploy.recover(result.deployment,true),/running/);
  assert.equal(fs.readFileSync(file,'utf8'),'{"keep":true,"changed":true}');cfg.writeJSON(journal,saved);
 }finally{release();}
 deploy.rollback(result.deployment);assert.equal(fs.readFileSync(file,'utf8'),'{"keep":true}');
});

test('expanded cache and optional logs preserve user history, settings and skills',t=>{
 const {c,put}=fixture(t);for(const n of ['stats-cache.json','usage-data/a','usage.jsonl','usage.with-fix.jsonl','debug/log','projects/chat','settings.json','skills/a'])put('.claude/'+n,n);
 const cleared=act(c,'cache');for(const n of ['stats-cache.json','usage-data','usage.jsonl','usage.with-fix.jsonl'])assert(!fs.existsSync(path.join(c.configDir,n)));
 for(const n of ['debug/log','projects/chat','settings.json','skills/a'])assert(fs.existsSync(path.join(c.configDir,n)));
 act(c,'logs');assert(!fs.existsSync(path.join(c.configDir,'debug')));act(c,'restore',cleared.backupID);assert.equal(fs.readFileSync(path.join(c.configDir,'usage.jsonl'),'utf8'),'usage.jsonl');
});
test('Firefox selective cleanup retains prefs, bookmarks, passwords and unrelated browser data',t=>{
 const {c,put,root}=fixture(t);for(const n of ['cache2/a','startupCache/a','shader-cache/a','cookies.sqlite','cookies.sqlite-wal','cookies.sqlite-shm','storage/default/site/a','storage/temporary/a','storage.sqlite','webappsstore.sqlite','prefs.js','user.js','places.sqlite','logins.json','key4.db','storage/permanent/a'])put('login-browser/profile/'+n,n);
 cfg.writeJSON(path.join(root,'login-browser/owner.json'),{schema:1,name:c.name,profile:path.join(root,'login-browser/profile')});
 act(c,'browser-cache');assert(!fs.existsSync(path.join(root,'login-browser/profile/cache2')));assert(fs.existsSync(path.join(root,'login-browser/profile/cookies.sqlite')));
 const sites=act(c,'browser-sites');for(const n of ['cookies.sqlite','cookies.sqlite-wal','cookies.sqlite-shm','storage/default','storage/temporary','storage.sqlite','webappsstore.sqlite'])assert(!fs.existsSync(path.join(root,'login-browser/profile',n)));
 for(const n of ['prefs.js','user.js','places.sqlite','logins.json','key4.db','storage/permanent/a'])assert(fs.existsSync(path.join(root,'login-browser/profile',n)));
 act(c,'restore',sites.backupID);assert.equal(fs.readFileSync(path.join(root,'login-browser/profile/cookies.sqlite'),'utf8'),'cookies.sqlite');
});
test('purge deletes exactly the selected backup without creating another or deleting key/live files',t=>{
 const {c,put}=fixture(t);const live=put('.claude/cache/a','keep'),a=act(c,'backup'),b=act(c,'backup'),key=fs.readFileSync(path.join(vault.base(c),'vault.key'));
 const p=data.plan(c,{kind:'purge',backup:a.backupID});assert.equal(p.permanentDeletion,true);assert.equal(p.targets.length,1);const result=data.apply(c,p.id);
 assert.equal(result.deletedBackupID,a.backupID);assert.equal(result.backupID,'');assert.deepEqual(data.history(c).map(b=>b.id),[b.backupID]);assert.equal(fs.readFileSync(live,'utf8'),'keep');assert.deepEqual(fs.readFileSync(path.join(vault.base(c),'vault.key')),key);
 assert.throws(()=>data.plan(c,{kind:'purge',backup:'../../vault.key'}),/Invalid/);
});
test('purge refuses changed backup after preview and pending recovery protects all backups',t=>{
 const {c,put}=fixture(t);put('.claude/cache/a','keep');const a=act(c,'backup'),p=data.plan(c,{kind:'purge',backup:a.backupID}),blob=path.join(vault.base(c),'backups',a.backupID,'0');fs.appendFileSync(blob,'changed');assert.throws(()=>data.apply(c,p.id),/changed since preview/);assert(fs.existsSync(blob));
 const clean=data.plan(c,{kind:'cache'});interrupt(c,clean.id,path.join(c.configDir,'cache'));assert.throws(()=>data.plan(c,{kind:'purge',backup:a.backupID}),/interrupted/);act(c,'recover');
});
test('purge interrupted after quarantine rename completes only the selected deletion',t=>{
 const {c,put}=fixture(t);put('.claude/cache/a','keep');const a=act(c,'backup'),b=act(c,'backup'),p=data.plan(c,{kind:'purge',backup:a.backupID});interrupt(c,p.id,path.join(vault.base(c),'backups',a.backupID));
 assert(fs.existsSync(access.pending(c)));const recover=data.plan(c,{kind:'recover'});assert.equal(recover.recoveryAction,'complete-backup-deletion');data.apply(c,recover.id);assert(!fs.existsSync(access.pending(c)));assert.deepEqual(data.history(c).map(x=>x.id),[b.backupID]);
});
test('purge interrupted midway through removal resumes and refuses newly added quarantine files',t=>{
 const {c,put}=fixture(t);put('.claude/cache/a','keep');const a=act(c,'backup'),p=data.plan(c,{kind:'purge',backup:a.backupID});interrupt(c,p.id,path.join(vault.base(c),'backups',a.backupID));const j=cfg.readJSON(access.pending(c)),held=path.join(vault.base(c),'work',j.id,'purge');fs.unlinkSync(path.join(held,'0'));const added=path.join(held,'newer');fs.writeFileSync(added,'do not lose');assert.throws(()=>data.plan(c,{kind:'recover'}),/conflict/);fs.unlinkSync(added);act(c,'recover');assert(!fs.existsSync(held));
});
test('incomplete backup directories remain visible for deletion but cannot restore',t=>{
 const {c,put}=fixture(t);put('.claude/cache/a','keep');const good=act(c,'backup'),root=path.join(vault.base(c),'backups');
 const incomplete=vault.newID(),dir=path.join(root,incomplete);io.mkdir(dir);fs.writeFileSync(path.join(dir,'0'),'partial encrypted bytes');
 const corrupt=vault.newID();io.mkdir(path.join(root,corrupt));fs.writeFileSync(path.join(root,corrupt,'record.json'),'broken');
 const linked=vault.newID();fs.symlinkSync(dir,path.join(root,linked));
 const file=vault.newID();fs.writeFileSync(path.join(root,file),'not a directory');
 const rows=data.history(c);assert.equal(rows.length,3);assert.equal(rows.find(r=>r.id===good.backupID).usable,true);
 for(const id of [incomplete,corrupt]){const row=rows.find(r=>r.id===id);assert.equal(row.state,'incomplete');assert.equal(row.usable,false);assert.equal(row.deletable,true);assert.equal(row.sizeUnknown,true);assert.throws(()=>data.plan(c,{kind:'restore',backup:id}));}
 act(c,'purge',incomplete);assert(!fs.existsSync(dir));assert(fs.existsSync(path.join(root,good.backupID)));
});
test('a published manifest without verified record cannot be restored after crash',t=>{
 const {c,put}=fixture(t);const live=put('.claude/cache/a','before'),b=act(c,'backup');fs.unlinkSync(path.join(vault.base(c),'backups',b.backupID,'record.json'));
 assert.equal(data.history(c)[0].usable,false);assert.throws(()=>data.plan(c,{kind:'restore',backup:b.backupID}));assert.equal(fs.readFileSync(live,'utf8'),'before');
});
test('tree, same and removal retain explicit finite byte and entry bounds',t=>{
 const {put}=fixture(t),f=put('.claude/cache/a','12345'),dir=path.dirname(f),bounds={maxBytes:5,maxEntries:2},digest=io.tree(dir,bounds).digest;
 assert.throws(()=>io.tree(dir,{maxBytes:4,maxEntries:2}),/bounded byte limit/);assert.throws(()=>io.tree(dir,{maxBytes:5,maxEntries:1}),/too many/);assert.throws(()=>io.tree(dir,{maxBytes:Infinity}),/Invalid/);
 io.same(dir,digest,bounds);assert.throws(()=>io.remove(dir,{maxBytes:4,maxEntries:2}),/bounded byte limit/);assert(fs.existsSync(f));io.remove(dir,bounds);assert(!fs.existsSync(dir));
});
test('backup purge uses aggregate archive bounds at preview, apply and interrupted recovery',t=>{
 const {c,put}=fixture(t);put('.claude/cache/a','one target');put('vscode/user-data/a','another target');const b=act(c,'backup');
 // Enforce a small synthetic per-target budget only at archive roots. This catches
 // accidental default traversals without allocating a multi-GiB fixture.
 const originals={tree:io.tree,same:io.same,remove:io.remove};let checks=0;
 for(const method of Object.keys(originals))io[method]=function(p,...args){if(p.endsWith('/'+b.backupID)||p.endsWith('/purge')){const limits=args[method==='same'?1:0];assert.deepEqual(limits,io.ARCHIVE_LIMITS);assert(Number.isSafeInteger(limits.maxBytes));assert(limits.maxBytes>20*io.MAX_BYTES);assert(limits.maxEntries>20*io.MAX_ENTRIES);checks++;}return originals[method](p,...args);};
 try{const p=data.plan(c,{kind:'purge',backup:b.backupID});interrupt(c,p.id,path.join(vault.base(c),'backups',b.backupID));act(c,'recover');assert(checks>=5);assert(!fs.existsSync(path.join(vault.base(c),'backups',b.backupID)));}finally{Object.assign(io,originals);}
});
test('ordinary commit and crash recovery clean work directories using aggregate bounds',t=>{
 const {c,put}=fixture(t);const f=put('.claude/cache/a','archive');put('vscode/user-data/a','code');const b=act(c,'backup');fs.writeFileSync(f,'newer');
 const original=io.remove;let checks=0;io.remove=function(p,limits){if(path.dirname(p)===path.join(vault.base(c),'work')){assert.deepEqual(limits,io.WORK_LIMITS);assert(Number.isSafeInteger(limits.maxBytes));assert(limits.maxBytes>=40*io.MAX_BYTES);assert(limits.maxEntries>=40*io.MAX_ENTRIES+1);checks++;}return original(p,limits);};
 try{act(c,'restore',b.backupID);const p=data.plan(c,{kind:'cache'});interrupt(c,p.id,path.dirname(f));act(c,'recover');assert.equal(checks,2);}finally{io.remove=original;}
 assert.equal(fs.readFileSync(f,'utf8'),'archive');
});
test('a failed multi-target vault creation cleans partial encrypted archive with archive bounds',t=>{
 const {c,put}=fixture(t),a=put('.claude/cache/a','one'),b=put('vscode/user-data/a','two');const originals={same:io.same,remove:io.remove};let checks=0;
 io.same=function(p,...args){if(p===path.dirname(b))throw Error('injected backup failure');return originals.same(p,...args);};
 io.remove=function(p,limits){if(path.dirname(p)===path.join(vault.base(c),'backups')){assert.deepEqual(limits,io.ARCHIVE_LIMITS);assert(fs.readdirSync(p).length>=2);checks++;}return originals.remove(p,limits);};
 try{assert.throws(()=>vault.create(c,[{absolute:path.dirname(a),rel:'.claude/cache'},{absolute:path.dirname(b),rel:'vscode/user-data'}],'backup'),/injected backup failure/);}finally{Object.assign(io,originals);}
 assert.equal(checks,1);assert.equal(data.history(c).length,0);assert.equal(fs.readFileSync(a,'utf8'),'one');assert.equal(fs.readFileSync(b,'utf8'),'two');assert.equal(data.kindTitle['portable-import'],'导入的资料');
});
test('FileHistory hard links are accepted by traversal only when every name is inside the traversed tree',t=>{
 const {root,put,temp}=fixture(t),old=put('.claude/file-history/session-old/a1@v1','backup-bytes'),resumed=path.join(root,'.claude/file-history/session-new/a1@v1');
 fs.mkdirSync(path.dirname(resumed),{recursive:true,mode:0o700});fs.linkSync(old,resumed);
 const tree=io.tree(path.join(root,'.claude/file-history'));assert.equal(tree.files,2);assert.equal(tree.entries.filter(e=>e.type==='file').every(e=>e.size===12),true);
 assert.throws(()=>io.tree(path.join(root,'.claude/file-history/session-new')),/hard links outside/,'a subtree holding only one name is not proof');
 const outside=path.join(temp,'outside-name');fs.linkSync(old,outside);assert.throws(()=>io.tree(path.join(root,'.claude')),/hard links outside/);fs.unlinkSync(outside);
 assert.throws(()=>io.hashFile(old),/Unsafe local data file/,'ordinary single-file reads stay single-name');
});
test('FileHistory hard links back up and restore as identical independent files',t=>{
 const {c,root,put}=fixture(t),old=put('.claude/file-history/session-old/a1@v1','backup-bytes'),resumed=path.join(root,'.claude/file-history/session-new/a1@v1');
 fs.mkdirSync(path.dirname(resumed),{recursive:true,mode:0o700});fs.linkSync(old,resumed);
 const b=act(c,'backup');fs.writeFileSync(old,'changed');act(c,'restore',b.backupID);
 assert.equal(fs.readFileSync(old,'utf8'),'backup-bytes');assert.equal(fs.readFileSync(resumed,'utf8'),'backup-bytes');
});

test('display inventory reads metadata only; mutation fingerprints still read contents',t=>{
 const {c,put,root}=fixture(t),file=put('.claude/cache/large','private content');
 const original=fs.openSync;let opened=0;
 fs.openSync=function(p,...args){if(p===file)opened++;return original.call(this,p,...args);};
 try {
  const quick=data.inventory(c,{summaryOnly:true});assert.deepEqual(quick.rows,[]);assert.equal(opened,0);
  const report=data.inventory(c);assert.equal(report.rows.find(r=>r.rel==='.claude/cache').bytes,15);assert.equal(opened,0);
  const measured=io.measure(path.join(root,'.claude/cache'));assert.equal(measured.present,true);assert.equal(measured.digest,undefined);assert.equal(opened,0);
  io.tree(path.join(root,'.claude/cache'));assert(opened>0);
 }finally{fs.openSync=original;}
});
