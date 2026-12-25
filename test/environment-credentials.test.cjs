'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const cfg=require('../runtime/config.cjs'),envs=require('../runtime/environments.cjs'),credentials=require('../runtime/environment-credentials.cjs'),del=require('../runtime/environment-delete.cjs');
function fixture(t){
 const root=fs.mkdtempSync('/private/tmp/cccare-credentials-'),old=process.env.CAC_HOME;process.env.CAC_HOME=path.join(root,'state');
 t.after(()=>{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(root,{recursive:true,force:true});});
 const a=cfg.create(envs.create({label:'删除 A'}).environment,{expectedNode:'fixture-a',expectedCountry:'US',binary:process.execPath}),b=cfg.create(envs.create({label:'保留 B'}).environment,{expectedNode:'fixture-b',expectedCountry:'US',binary:process.execPath,guardPort:17904,upstream:'http://127.0.0.1:17905'});
 const store=new Map(),calls=[];for(const c of [a,b])for(const service of credentials.contract(c.name).services)store.set(service,'metadata-'+service);
 store.set('Claude Code-credentials','global-keep');
 const deps={platform:'darwin',inspect:()=>({version:'2.1.304'}),spawn:(file,args)=>{
  calls.push({file,args});assert.equal(file,'/usr/bin/security');assert.deepEqual(args.slice(1,2),['-a']);assert.equal(args[3],'-s');assert.equal(args.length,5);
  const service=args[4];assert.notEqual(service,'Claude Code-credentials');assert.notEqual(service,'Claude Code');
  if(args[0]==='find-generic-password')return {status:store.has(service)?0:44,stdout:store.get(service)||''};
  assert.equal(args[0],'delete-generic-password');const had=store.delete(service);return {status:had?0:44};
 }};
 const sessions={withLock:fn=>fn(),inspect:()=>({busy:false,serviceLoaded:false})};
 return {a,b,root,store,calls,deps,deletion:{sessions,credentials:deps}};
}
test('exact environment credentials are previewed without secret flags; deleting A retains B and ordinary Claude credentials',t=>{
 const {a,b,store,calls,deps,deletion}=fixture(t),p=del.preview(a.name,deletion);
 assert.equal(p.credentials.present,2);assert.equal(p.credentials.state,'scoped');assert.ok(!calls.some(c=>c.args[0].startsWith('delete')));
 const bItems=credentials.contract(b.name).services.map(s=>[s,store.get(s)]);
 const result=del.apply(a.name,p.id,p.label,deletion);assert.equal(result.state,'deleted');assert.equal(result.credentials.state,'scoped');
 for(const service of credentials.contract(a.name).services)assert.equal(store.has(service),false);
 for(const [service,value]of bItems)assert.equal(store.get(service),value);
 assert.equal(store.get('Claude Code-credentials'),'global-keep');assert.ok(fs.existsSync(cfg.envDir(b.name)));
 assert.ok(!JSON.stringify(p).includes('metadata-'));assert.ok(calls.every(c=>!c.args.includes('-w')&&!c.args.includes('-g')));
 assert.equal(credentials.summary(credentials.plan(b,deps)).present,2);
});
test('changed credentials and unavailable Keychain refuse before publishing deletion or removing files',t=>{
 const {a,store,deletion,deps}=fixture(t),p=del.preview(a.name,deletion),service=credentials.contract(a.name).services[0];
 store.set(service,'new-login-metadata');assert.throws(()=>del.apply(a.name,p.id,p.label,deletion),/凭据.*变化/);assert.equal(del.state(a.name),null);assert.ok(fs.existsSync(cfg.envDir(a.name)));
 const bad={...deletion,credentials:{...deps,spawn:()=>({status:36,stderr:'PRIVATE-ERROR'})}};
 assert.throws(()=>del.preview(a.name,bad),e=>!e.message.includes('PRIVATE-ERROR')&&/钥匙串/.test(e.message));assert.equal(del.state(a.name),null);
});
test('interrupted credential deletion remains blocked, and explicit resume handles already removed items',t=>{
 const {a,store,deletion,deps}=fixture(t),p=del.preview(a.name,deletion),original=deps.spawn;let deleted=0;
 deps.spawn=(file,args)=>{if(args[0]==='delete-generic-password'&&++deleted===2)return {status:36};return original(file,args);};
 assert.throws(()=>del.apply(a.name,p.id,p.label,deletion),/钥匙串/);assert.equal(del.state(a.name).state,'deleting');assert.throws(()=>cfg.load(a.name),/已删除/);
 deps.spawn=original;const again=del.preview(a.name,deletion);assert.equal(again.resuming,true);del.apply(a.name,again.id,again.label,deletion);
 assert.equal(del.state(a.name).state,'deleted');assert.equal(fs.existsSync(cfg.envDir(a.name)),false);assert.equal(store.get('Claude Code-credentials'),'global-keep');
});
test('global-service substitution, unknown native binary and namespace collisions are refused',t=>{
 const {a,b,deps}=fixture(t),p=credentials.plan(a,deps);p.items[0].service='Claude Code-credentials';assert.throws(()=>credentials.remove(a.name,p,deps),/不一致/);
 assert.throws(()=>credentials.plan(a,{...deps,inspect:()=>({version:'unknown'})}),/2.1.304/);
 cfg.writeJSON(path.join(cfg.envDir(b.name),'managed.json'),{...b,configDir:a.configDir});assert.throws(()=>credentials.plan(a,deps),/重合/);
});
test('an external or unmanaged login directory is explicitly retained instead of guessing its Keychain service',t=>{
 const {a,deps}=fixture(t);assert.equal(credentials.plan({...a,configDir:'/external/claude'},deps),null);assert.equal(credentials.plan({...a,mode:'isolated'},deps),null);
 assert.equal(credentials.summary(null).state,'not-managed');
});

test('new explicit preview can review changed credentials after interruption; stale pre-upgrade plans refuse',t=>{
 const {a,deletion,deps,store}=fixture(t),p=del.preview(a.name,deletion),original=deps.spawn;
 const old=path.join(cfg.home(),'environment-deletions/plans',a.name,p.id+'.json'),raw=cfg.readJSON(old);raw.schema=1;fs.writeFileSync(old,JSON.stringify(raw),{mode:0o600});
 assert.throws(()=>del.apply(a.name,p.id,p.label,deletion),/预览已过期/);
 const fresh=del.preview(a.name,deletion);deps.spawn=(file,args)=>args[0]==='delete-generic-password'?{status:36}:original(file,args);
 assert.throws(()=>del.apply(a.name,fresh.id,fresh.label,deletion),/钥匙串/);deps.spawn=original;
 store.set(credentials.contract(a.name).services[0],'explicitly-reviewed-new-metadata');
 const again=del.preview(a.name,deletion);del.apply(a.name,again.id,again.label,deletion);assert.equal(del.state(a.name).state,'deleted');
});


test('reviewed 2.1.314 retains the same scoped Keychain contract and never touches ordinary credentials',t=>{
 const {a,store,deps}=fixture(t),p=credentials.plan(a,{...deps,inspect:()=>({version:'2.1.314'})});
 assert.deepEqual(p.items.map(x=>x.service),credentials.contract(a.name).services);
 credentials.remove(a.name,p,deps);assert.equal(store.get('Claude Code-credentials'),'global-keep');
});
