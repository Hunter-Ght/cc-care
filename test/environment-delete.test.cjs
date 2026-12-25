'use strict';
const {test,beforeEach,afterEach}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const cfg=require('../runtime/config.cjs'),envs=require('../runtime/environments.cjs'),del=require('../runtime/environment-delete.cjs');
let dir,previous;
const sessions={withLock:fn=>fn(),inspect:()=>({busy:false,serviceLoaded:false})},deps={sessions};
beforeEach(()=>{previous=process.env.CAC_HOME;dir=fs.mkdtempSync('/private/tmp/cccare-delete-');process.env.CAC_HOME=path.join(dir,'state');});
afterEach(()=>{if(previous===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=previous;fs.rmSync(dir,{recursive:true,force:true});});
const fresh=label=>envs.create({label:label||'待删除'}).environment;
const write=(f,b='fixture')=>{fs.mkdirSync(path.dirname(f),{recursive:true,mode:0o700});fs.writeFileSync(f,b,{mode:0o600});};
function record(n,ops,id='1000-1234abcd'){write(path.join(cfg.home(),'deployments',id+'.json'),JSON.stringify({id,environment:n,state:'applied',operations:ops}));}
test('preview changes no environment; name confirmation, data changes and expiry refuse without deletion',()=>{
 const n=fresh(),file=path.join(cfg.envDir(n),'.claude/history.jsonl');write(file);
 const p=del.preview(n,deps);assert.equal(p.permanent,true);assert.ok(p.files>=7);assert.ok(envs.read(n));
 assert.throws(()=>del.apply(n,p.id,'wrong',deps),/环境名称/);assert.ok(envs.read(n));
 write(file,'new');assert.throws(()=>del.apply(n,p.id,p.label,deps),/资料已改变/);
 const p2=del.preview(n,deps),pf=path.join(cfg.home(),'environment-deletions/plans',n,p2.id+'.json'),data=cfg.readJSON(pf);data.expiresAt=0;write(pf,JSON.stringify(data));
 assert.throws(()=>del.apply(n,p2.id,p2.label,deps),/预览已过期/);assert.ok(envs.read(n));
});
test('available and archived environments permanently delete owned data and backups, preserve projects, other environments and shared files',()=>{
 for(const archived of [false,true]){
  const n=fresh(archived?'已归档':'可用'),other=fresh('保留'),project=path.join(dir,'source');write(path.join(project,'code.txt'),'project');
  cfg.create(n,{mode:'isolated'});write(path.join(cfg.envDir(n),'local-data/backups/fixture/manifest'),'secret');write(path.join(cfg.envDir(n),'login-browser/profile/cookies.sqlite'),'cookie');
  fs.symlinkSync(project,path.join(cfg.envDir(n),'project-link'));
  write(path.join(cfg.home(),'software/shared'),'software');write(path.join(dir,'exported-backup'),'backup');
  if(archived)envs.archive(n,{sessions});
  const p=del.preview(n,deps);assert.deepEqual(del.apply(n,p.id,p.label,deps).state,'deleted');
  assert.equal(fs.existsSync(cfg.envDir(n)),false);assert.equal(envs.read(n),null);assert.ok(envs.read(other));
  assert.equal(fs.readFileSync(path.join(project,'code.txt'),'utf8'),'project');assert.equal(fs.readFileSync(path.join(dir,'exported-backup'),'utf8'),'backup');
  assert.equal(fs.existsSync(path.join(cfg.home(),'environment-deletions/plans',n)),false);
  const marker=del.state(n);assert.deepEqual(Object.keys(marker).sort(),['completedAt','environment','schema','state']);
  assert.throws(()=>cfg.create(n,{mode:'isolated'}),/已删除/);assert.throws(()=>require('../runtime/desktop-settings.cjs').draft(n),/已删除/);
  assert.throws(()=>cfg.writeJSON(path.join(cfg.envDir(n),'managed.json'),{}),/已删除/);assert.equal(fs.existsSync(cfg.envDir(n)),false);
 }
});
test('running and unknown sessions, loaded services, and live workflow writers block both preview and apply',()=>{
 const n=fresh(),p=del.preview(n,deps);
 for(const s of [{busy:true},{busy:false,serviceLoaded:true}]){
  const busy={sessions:{...sessions,inspect:()=>s}};
  assert.throws(()=>del.preview(n,busy),/停止它的后台/);assert.throws(()=>del.apply(n,p.id,p.label,busy),/停止它的后台/);
 }
 write(path.join(cfg.home(),'workflows/1000-1234abcd.json'),JSON.stringify({environment:n,ownerPid:process.pid}));
 assert.throws(()=>del.preview(n,deps),/流程仍在运行/);assert.ok(envs.read(n));
});
test('external owned entry is restored and sensitive journals removed without touching another environment records',()=>{
 const n=fresh(),other=fresh('保留'),f=path.join(dir,'dedicated-entry');write(f,'managed');
 record(n,[{path:f,kind:'file',before:'original',after:'managed',beforeHash:cfg.hash('original'),afterHash:cfg.hash('managed')}]);
 record(other,[],'1001-1234abcd');
 write(path.join(cfg.home(),'workflows/1000-1234abcd.json'),JSON.stringify({environment:n,state:'completed',input:{node:'private'}}));
 const p=del.preview(n,deps);assert.equal(p.external.length,1);assert.equal(p.external[0].action.includes('保留原有'),true);
 del.apply(n,p.id,p.label,deps);assert.equal(fs.readFileSync(f,'utf8'),'original');
 assert.equal(fs.existsSync(path.join(cfg.home(),'deployments/1000-1234abcd.json')),false);assert.equal(fs.existsSync(path.join(cfg.home(),'workflows/1000-1234abcd.json')),false);
 assert.equal(fs.existsSync(path.join(cfg.home(),'deployments/1001-1234abcd.json')),true);
});
test('conflicting external entry, hard links and a symlinked environment root refuse before mutation',()=>{
 const n=fresh(),file=path.join(cfg.envDir(n),'hard');write(file);fs.linkSync(file,path.join(dir,'hard-copy'));assert.throws(()=>del.preview(n,deps),/硬链接/);fs.unlinkSync(file);
 const f=path.join(dir,'entry');write(f,'unrelated');record(n,[{path:f,kind:'file',before:null,after:'managed',afterHash:cfg.hash('managed')}]);assert.throws(()=>del.preview(n,deps),/rollback stopped/);assert.equal(del.state(n),null);
 const other=fresh('链接');fs.renameSync(cfg.envDir(other),path.join(dir,'moved'));fs.symlinkSync(path.join(dir,'moved'),cfg.envDir(other));assert.throws(()=>del.preview(other,deps),/Unsafe|归属/);
});
test('interrupted deletion is visible, blocks launch, and only resumes after a new explicit preview',()=>{
 const n=fresh(),f=path.join(cfg.envDir(n),'keep-until-delete');write(f);
 const p=del.preview(n,deps),unlink=fs.unlinkSync;let injected=false;
 fs.unlinkSync=file=>{if(file===f&&!injected){injected=true;throw Error('fixture interrupted');}return unlink(file);};
 try{assert.throws(()=>del.apply(n,p.id,p.label,deps),/fixture interrupted/);}finally{fs.unlinkSync=unlink;}
 assert.equal(del.state(n).state,'deleting');assert.throws(()=>envs.assertUsable(n),/已删除或正在删除/);
 assert.equal(envs.list().find(x=>x.environment===n).state,'deleting');
 const again=del.preview(n,deps);assert.equal(again.resuming,true);del.apply(n,again.id,again.label,deps);assert.equal(del.state(n).state,'deleted');assert.equal(fs.existsSync(cfg.envDir(n)),false);
});
test('external settings preserve unrelated keys; a changed entry after preview refuses all deletion',()=>{
 const n=fresh(),f=path.join(dir,'settings.json'),original='{"theme":"dark"}',after='{"theme":"dark","managed":true}',current='{"theme":"light","managed":true}';write(f,current);
 record(n,[{path:f,kind:'settings',before:original,after,beforeHash:cfg.hash(original),afterHash:cfg.hash(after),keys:{managed:true},oldKeys:{managed:null}}]);
 const p=del.preview(n,deps);write(f,'{"theme":"light","managed":false}');assert.throws(()=>del.apply(n,p.id,p.label,deps),/外部接入已改变/);assert.equal(del.state(n),null);assert.ok(envs.read(n));
 write(f,current);const p2=del.preview(n,deps);del.apply(n,p2.id,p2.label,deps);assert.deepEqual(JSON.parse(fs.readFileSync(f,'utf8')),{theme:'light'});
});
test('external Claude directory and exported backup are explicitly retained; stale previews cannot resurrect deleted data',()=>{
 const n=fresh(),external=path.join(dir,'outside-claude');write(path.join(external,'credentials'),'keep');cfg.create(n,{mode:'isolated',configDir:path.join(cfg.envDir(n),'.claude')});
 // Legacy profiles may explicitly own a directory outside envs. Deletion does
 // not infer ownership of that location from a path in a configuration file.
 const c=cfg.load(n);c.configDir=external;cfg.writeJSON(path.join(cfg.envDir(n),'managed.json'),c);
 const p=del.preview(n,deps);assert.ok(p.preserves.some(x=>x.includes(external)));del.apply(n,p.id,p.label,deps);assert.equal(fs.readFileSync(path.join(external,'credentials'),'utf8'),'keep');assert.throws(()=>cfg.load(n),/已删除/);
});
test('a crash-owned deployment lock can be reclaimed on explicit deletion resume, unrelated live lock cannot',()=>{
 const n=fresh(),file=path.join(cfg.envDir(n),'remaining');write(file);const p=del.preview(n,deps),unlink=fs.unlinkSync;
 fs.unlinkSync=f=>{if(f===file)throw Error('fixture interrupt');return unlink(f);};try{assert.throws(()=>del.apply(n,p.id,p.label,deps),/fixture interrupt/);}finally{fs.unlinkSync=unlink;}
 const marker=path.join(cfg.home(),'environment-deletions',n+'.json'),j=cfg.readJSON(marker),pid=2147483646;assert.throws(()=>process.kill(pid,0),e=>e.code==='ESRCH');j.ownerPid=pid;write(marker,JSON.stringify(j));
 const lock=path.join(cfg.home(),'deployment.lock');write(lock,String(process.pid));assert.throws(()=>del.preview(n,deps),/另一项部署/);write(lock,String(pid));
 const resume=del.preview(n,deps);del.apply(n,resume.id,resume.label,deps);assert.equal(del.state(n).state,'deleted');assert.equal(fs.existsSync(lock),false);
});
test('Clash registration cleanup retains client ownership metadata for its stopped-client gate',()=>{
 const n=fresh(),f=path.join(dir,'profiles.json');write(f,'managed');
 record(n,[{path:f,kind:'client-registration',clientAppPath:path.join(dir,'NotInstalled.app'),before:'original',after:'managed',beforeHash:cfg.hash('original'),afterHash:cfg.hash('managed')}]);
 const p=del.preview(n,deps);assert.equal(p.requiresClashReload,true);del.apply(n,p.id,p.label,deps);assert.equal(fs.readFileSync(f,'utf8'),'original');
});
test('FileHistory hard links inside the environment are deleted; a name outside it refuses before deletion',()=>{
 const n=fresh(),old=path.join(cfg.envDir(n),'.claude/file-history/s1/a@v1'),resumed=path.join(cfg.envDir(n),'.claude/file-history/s2/a@v1');
 write(old,'bytes');fs.mkdirSync(path.dirname(resumed),{recursive:true,mode:0o700});fs.linkSync(old,resumed);
 const outside=path.join(dir,'outside-name');fs.linkSync(old,outside);
 assert.throws(()=>del.preview(n,deps),/环境外的硬链接/);assert.ok(fs.existsSync(old));fs.unlinkSync(outside);
 const p=del.preview(n,deps);del.apply(n,p.id,p.label,deps);assert.equal(fs.existsSync(cfg.envDir(n)),false);
});
test('permanent deletion succeeds when data-access.readers contains dead, PID-reused, and stale 0-byte leases',()=>{
 const n=fresh('带过期锁');
 const readers=path.join(cfg.envDir(n),'data-access.readers');
 fs.mkdirSync(readers,{recursive:true,mode:0o700});
 const oldDate=new Date('2020-01-01T00:00:00Z');
 const put=(name,body,mtime)=>{const f=path.join(readers,name);fs.writeFileSync(f,body,{mode:0o600});if(mtime)fs.utimesSync(f,mtime,mtime);};
 put('2147483646-aaaaaaaaaaaaaaaaaaaaaaaa','2147483646',oldDate);
 put(process.pid+'-bbbbbbbbbbbbbbbbbbbbbbbb',String(process.pid),oldDate);
 put('2147483645-cccccccccccccccccccccccc','',oldDate);
 const p=del.preview(n,deps);
 const result=del.apply(n,p.id,p.label,deps);
 assert.equal(result.state,'deleted');
 assert.equal(fs.existsSync(cfg.envDir(n)),false);
});
