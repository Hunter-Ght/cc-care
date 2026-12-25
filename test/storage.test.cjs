'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const cfg=require('../runtime/config.cjs'),storage=require('../runtime/storage.cjs');
function fixture(t){const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'cccare-storage-'))),before=process.env.CAC_HOME;process.env.CAC_HOME=root;t.after(()=>{if(before===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=before;fs.rmSync(root,{recursive:true,force:true});});
 const deps={processes:()=> '1 /sbin/launchd',homedir:()=>root,alive:()=>false,birth:()=> 'proc-start:1:0',withLock:fn=>fn()};
 const put=(rel,value)=>{const p=path.join(root,rel);fs.mkdirSync(path.dirname(p),{recursive:true,mode:0o700});fs.writeFileSync(p,value,{mode:0o600});return p;};
 const json=(rel,value)=>put(rel,JSON.stringify(value));
 function runtime(name='2.0.0-preview.60-1234567890abcdef'){put('releases/'+name+'/.complete',name+'\n');put('releases/'+name+'/bin/cac.cjs','fixture');return 'releases/'+name;}
 function desktop(){const manifest=JSON.stringify({'node':cfg.hash('node fixture')});const id=cfg.hash(manifest);put('desktop-runtimes/'+id+'/runtime-id',id);put('desktop-runtimes/'+id+'/runtime-manifest.json',manifest);put('desktop-runtimes/'+id+'/node','node fixture');return 'desktop-runtimes/'+id;}
 return {root,deps,put,json,runtime,desktop,scan:()=>storage.scan(deps)};
}
test('old installations are discovered without a migration or any scan writes',t=>{
 const f=fixture(t),rel=f.runtime(),desk=f.desktop(),before=fs.readdirSync(f.root);const report=f.scan();
 assert.equal(report.items.length,2);assert(report.items.every(r=>r.deletable));assert(report.totalBytes>0);assert(report.reclaimableBytes>0);
 assert(report.items.some(r=>r.relative===rel));assert(report.items.some(r=>r.relative===desk));assert.deepEqual(fs.readdirSync(f.root),before);assert.equal(fs.existsSync(path.join(f.root,'storage-plans')),false);
});
test('current, rollback, archived environment, process and launchd references prevent deletion',t=>{
 for(const kind of ['profile','rollback','process','service']){
  const f=fixture(t),rel=f.runtime(),absolute=path.join(f.root,rel);
  if(kind==='profile')f.json('envs/archived/managed.json',{binary:absolute+'/bin/claude'});
  if(kind==='rollback')f.json('deployments/1-12345678.json',{operations:[{before:JSON.stringify({runtimeEntry:absolute+'/bin/cac.cjs'})}]});
  if(kind==='process')f.deps.processes=()=> '123 '+absolute+'/bin/cac.cjs guard serve --env work';
  if(kind==='service'){const dir=path.join(f.root,'Library/LaunchAgents');fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'local.cac.guard.work.plist'),'fixture',{mode:0o600});f.deps.plist=()=>({ProgramArguments:['node',absolute+'/bin/cac.cjs']});}
  const r=f.scan().items.find(r=>r.relative===rel);assert.equal(r.deletable,false,kind);assert(r.reason.includes('恢复'),kind);assert.throws(()=>storage.plan({items:[r.id]},f.deps),/仍被使用/);
 }
});
test('only one step back per managed file protects programs; older and finished records do not',t=>{
 const f=fixture(t),old=f.runtime('2.0.0-preview.50-aaaaaaaaaaaaaaaa'),recent=f.runtime('2.0.0-preview.60-bbbbbbbbbbbbbbbb'),pending=f.runtime('2.0.0-preview.61-cccccccccccccccc'),other=f.runtime('2.0.0-preview.59-dddddddddddddddd');
 const record=(n,state,rel,environment='work',file='/x/hardened.json')=>f.json('deployments/'+n+'-12345678.json',{environment,state,operations:[{path:file,before:path.join(f.root,rel)+'/bin/cac.cjs'}]});
 // One run writes several records owning different files; each file keeps its newest record.
 record(1,'applied',old);record(2,'applied',other,'work','/x/claude');record(3,'applied','x','work','/x/service.plist');record(4,'applied',recent);
 let r=f.scan();assert.equal(r.items.find(i=>i.relative===old).deletable,true,'an older record for the same file no longer protects');
 assert.equal(r.items.find(i=>i.relative===recent).deletable,false);assert.equal(r.items.find(i=>i.relative===recent).usage,'undo');
 assert.equal(r.items.find(i=>i.relative===other).deletable,false,'the newest record of another file is one step back too');
 assert.equal(r.items.find(i=>i.relative===old).usage,'stale');
 // A record whose files cannot be named stays.
 f.json('deployments/0-12345678.json',{environment:'work',state:'applied',operations:[{before:path.join(f.root,old)+'/bin/cac.cjs'}]});
 assert.equal(f.scan().items.find(i=>i.relative===old).deletable,false,'unnamed operations are kept');fs.unlinkSync(path.join(f.root,'deployments/0-12345678.json'));
 // Another environment keeps its own step; an unfinished record always protects.
 record(5,'applying',old,'other');r=f.scan();assert.equal(r.items.find(i=>i.relative===old).deletable,false,'unfinished records protect');
 fs.unlinkSync(path.join(f.root,'deployments/5-12345678.json'));
 f.json('workflows/1-12345678.json',{environment:'work',state:'completed',steps:[path.join(f.root,old)]});f.json('workflows/2-12345678.json',{environment:'work',state:'completed',steps:[path.join(f.root,pending)]});
 r=f.scan();assert.equal(r.items.find(i=>i.relative===old).deletable,true,'an older finished workflow does not protect');
 assert.equal(r.items.find(i=>i.relative===pending).deletable,false,'the newest finished workflow still does');
 f.json('workflows/3-12345678.json',{environment:'work',state:'failed',steps:[path.join(f.root,old)]});r=f.scan();assert.equal(r.items.find(i=>i.relative===old).deletable,false,'an unfinished workflow protects');
});
test('preview and cleanup remove only proven unreferenced program files',t=>{
 const f=fixture(t),rel=f.runtime();f.put('envs/work/.claude/.credentials.json','private-fixture');const item=f.scan().items[0];
 const plan=storage.plan({items:[item.id]},f.deps);assert(fs.existsSync(path.join(f.root,rel)));
 const result=storage.apply(plan.id,f.deps);assert.equal(result.completed,1);assert.equal(result.accountsChanged,false);assert.equal(fs.existsSync(path.join(f.root,rel)),false);assert.equal(fs.readFileSync(path.join(f.root,'envs/work/.claude/.credentials.json'),'utf8'),'private-fixture');
 assert.throws(()=>storage.apply(plan.id,f.deps),/预览已失效/);
});
test('new references or changed files after preview refuse before any deletion',t=>{
 for(const changed of ['reference','file']){
  const f=fixture(t),rel=f.runtime(),row=f.scan().items[0],plan=storage.plan({items:[row.id]},f.deps);
  if(changed==='reference')f.json('envs/work/desktop-settings.json',{binary:path.join(f.root,rel,'bin/cac.cjs')});else f.put(rel+'/new-file','later');
  assert.throws(()=>storage.apply(plan.id,f.deps),/已改变/);assert(fs.existsSync(path.join(f.root,rel)));
 }
});
test('symlink, foreign link counts, unknown ownership and process failures never become cleanup candidates',t=>{
 const f=fixture(t),rel=f.runtime();f.put('desktop-runtimes/unrecognized/file','unknown');
 const outside=f.put('outside','keep');fs.symlinkSync(outside,path.join(f.root,rel,'linked'));
 let report=f.scan();assert.equal(report.items.find(r=>r.relative===rel).deletable,false);assert.equal(report.items.find(r=>r.kind==='other').deletable,false);
 fs.unlinkSync(path.join(f.root,rel,'linked'));fs.linkSync(outside,path.join(f.root,rel,'hard'));assert.equal(f.scan().items.find(r=>r.relative===rel).deletable,false);
 fs.unlinkSync(path.join(f.root,rel,'hard'));f.deps.processes=()=>{throw Error('private process detail');};report=f.scan();assert.equal(report.items.find(r=>r.relative===rel).deletable,false);assert(!JSON.stringify(report).includes('private process detail'));
});
test('incomplete journals and live downloads block cleanup without exposing their content',t=>{
 const f=fixture(t);f.runtime();f.put('deployments/1-12345678.json','not-json credential-fixture');let r=f.scan();assert.equal(r.items[0].deletable,false);assert(!JSON.stringify(r).includes('credential-fixture'));
 fs.unlinkSync(path.join(f.root,'deployments/1-12345678.json'));f.json('storage-access/123-token.json',{pid:123});f.deps.alive=()=>true;r=f.scan();assert.equal(r.items[0].deletable,false);assert(r.warnings.some(w=>w.includes('下载')));
});
test('App runtime leases preserve idle GUI runtimes, including after an update',t=>{
 const f=fixture(t),rel=f.desktop();f.json('desktop-runtimes/leases/123.json',{pid:123,birth:'proc-start:1:0',runtime:path.join(f.root,rel)});f.deps.alive=()=>true;
 assert.equal(f.scan().items.find(r=>r.relative===rel).deletable,false);f.deps.alive=()=>false;assert.equal(f.scan().items.find(r=>r.relative===rel).deletable,true);
});
test('unidentified old live App blocks cleanup and does not stop it',t=>{
 const f=fixture(t);f.runtime();f.deps.processes=()=> '123 /Applications/CC Care.app/Contents/MacOS/CCCare';const r=f.scan();assert.equal(r.items[0].deletable,false);assert(r.warnings.some(w=>w.includes('旧 CC Care')));
});
test('backup discovery is opt-in and unknown directories remain protected',t=>{
 const f=fixture(t);f.put('envs/legacy/local-data/backups/1700000000000-1234567890abcdef/partial','encrypted-fixture');f.put('envs/legacy/local-data/backups/unknown/file','keep');
 const r=f.scan();assert.equal(r.reclaimableBytes,0);assert(storage.scan({...f.deps,mode:'stable'}).reclaimableBytes>0);assert.equal(r.items.find(r=>r.kind==='backup'&&r.deletable).environment,'legacy');assert.equal(r.items.find(r=>r.relative.endsWith('unknown')).deletable,false);
});
test('plans reject duplicates and path injection; modified private plans cannot retarget deletion',t=>{
 const f=fixture(t),rel=f.runtime(),item=f.scan().items[0];assert.throws(()=>storage.plan({items:[item.id,item.id]},f.deps));assert.throws(()=>storage.plan({items:['../outside']},f.deps));
 const p=storage.plan({items:[item.id]},f.deps),file=path.join(f.root,'storage-plans',p.id+'.json'),saved=JSON.parse(fs.readFileSync(file));saved.items[0].relative='../outside';fs.writeFileSync(file,JSON.stringify(saved));assert.throws(()=>storage.apply(p.id,f.deps),/已改变/);assert(fs.existsSync(path.join(f.root,rel)));
});
test('retained private plugin protects its exact runtime dependencies; unreferenced plugins can be removed',t=>{
 const f=fixture(t),runtime=f.runtime(),desktop=f.desktop(),name='2.1.304-1234567890abcdef',rel='envs/archived/vscode/releases/'+name,dir=rel+'/extensions/anthropic.claude-code-2.1.304';
 const policy={schema:1,name:'archived',id:name,runtimeEntry:path.join(f.root,runtime,'bin/cac.cjs'),nodeBinary:path.join(f.root,desktop,'node'),wrapper:path.join(f.root,'envs/archived/bin/claude-vscode')};
 const contents=JSON.stringify(policy);f.put(dir+'/cac-policy.json',contents);f.json(dir+'.seal.json',{treeHash:'a'.repeat(64),policyHash:cfg.hash(contents)});f.put(dir+'/extension.js','vendor-fixture');
 let r=f.scan();assert(r.items.every(x=>x.deletable));f.json('envs/archived/vscode/hardened.json',{root:path.join(f.root,dir)});r=f.scan();assert(r.items.every(x=>!x.deletable));assert(r.items.find(x=>x.relative===runtime).reason.includes('保留插件需要'));
 fs.unlinkSync(path.join(f.root,'envs/archived/vscode/hardened.json'));const row=f.scan().items.find(x=>x.relative===rel),p=storage.plan({items:[row.id]},f.deps);storage.apply(p.id,f.deps);assert(!fs.existsSync(path.join(f.root,rel)));assert(fs.existsSync(path.join(f.root,runtime)));assert(!JSON.stringify(f.scan()).includes('vendor-fixture'));
});
test('old official caches remain visible without catalog membership; built-in review baseline remains protected',t=>{
 const f=fixture(t);for(const version of ['2.1.100',require('../runtime/program-catalog.cjs').builtinRecommended]){const rel='software/claude-code/'+version+'-darwin-arm64';f.json(rel+'/receipt.json',{schema:1,version,platform:'darwin-arm64',source:'https://marketplace.visualstudio.com/official-fixture'});f.put(rel+'/extension/resources/native-binary/claude','vendor-fixture');}
 const r=f.scan();assert.equal(r.items.find(x=>x.version==='2.1.100').deletable,true);assert.equal(r.items.find(x=>x.version!=='2.1.100').deletable,false);
});
test('expired previews, unreadable environment ownership and a concurrent old preparer refuse cleanup',t=>{
 const f=fixture(t);f.runtime();const row=f.scan().items[0],p=storage.plan({items:[row.id]},f.deps),file=path.join(f.root,'storage-plans',p.id+'.json'),saved=JSON.parse(fs.readFileSync(file));saved.createdAt=Date.now()-16*60*1000;fs.writeFileSync(file,JSON.stringify(saved));assert.throws(()=>storage.apply(p.id,f.deps),/失效/);
 f.put('envs/unknown.name/file','unrecognized');assert.equal(f.scan().items[0].deletable,false);fs.rmSync(path.join(f.root,'envs/unknown.name'),{recursive:true});f.deps.processes=()=> '222 /node /some/core/bin/cac.cjs desktop program-version-apply work fixture';assert.equal(f.scan().items[0].deletable,false);
});
test('crash during program removal leaves a visible retryable item rather than an unsafe partial installation',t=>{
 const f=fixture(t),rel=f.runtime(),row=f.scan().items[0],p=storage.plan({items:[row.id]},f.deps),file=path.join(f.root,'storage-plans',p.id+'.json'),saved=JSON.parse(fs.readFileSync(file));
 const detached=path.join(f.root,'storage-trash',p.id+'-'+row.id);saved.state='interrupted';saved.detached=[row.id];saved.completed=[];fs.writeFileSync(file,JSON.stringify(saved));fs.mkdirSync(path.dirname(detached),{mode:0o700});fs.renameSync(path.join(f.root,rel),detached);fs.unlinkSync(path.join(detached,'.complete'));
 const report=f.scan(),retry=report.items.find(x=>x.kind==='discard');assert.equal(retry.deletable,true);const plan=storage.plan({items:[retry.id]},f.deps);assert.equal(storage.apply(plan.id,f.deps).completed,1);assert.equal(fs.existsSync(detached),false);
 f.put('storage-trash/unowned/file','keep');assert.equal(f.scan().items.find(x=>x.relative.endsWith('unowned')).deletable,false);
});
test('an invalid backup prevents an entire mixed batch before any program removal',t=>{
 const f=fixture(t),rel=f.runtime();f.put('envs/legacy/local-data/backups/1700000000000-1234567890abcdef/partial','fixture');const report=f.scan(),p=storage.plan({items:report.items.map(x=>x.id)},f.deps);assert.throws(()=>storage.apply(p.id,f.deps));assert(fs.existsSync(path.join(f.root,rel)));
});
test('desktop bridge scans an empty old home without creating a profile',async t=>{
 const f=fixture(t),r=await require('../runtime/desktop.cjs').main('storage-scan');assert.equal(r.items.length,0);assert.equal(fs.existsSync(path.join(f.root,'envs')),false);
});
test('legacy sealed plugins without runtimeEntry use the exact static entry contract without executing code',t=>{
 const f=fixture(t),runtime=f.runtime(),n='2.1.304-1234567890abcdef',dir='envs/old/vscode/releases/'+n+'/extensions/anthropic.claude-code-2.1.304',policy=JSON.stringify({schema:1,name:'old',id:n,nodeBinary:'/node',wrapper:'/wrapper'});
 f.put(dir+'/cac-policy.json',policy);f.json(dir+'.seal.json',{treeHash:'a'.repeat(64),policyHash:cfg.hash(policy)});
 f.put(dir+'/cac-entry.cjs',"'use strict';\nmodule.exports = require("+JSON.stringify(path.join(f.root,runtime,'runtime/vscode-host.cjs'))+").entry(__dirname, require('vscode'));\n");f.json('envs/old/vscode/hardened.json',{root:path.join(f.root,dir)});
 let r=f.scan();assert.equal(r.warnings.length,0);assert.equal(r.items.find(x=>x.relative===runtime).deletable,false);
 f.put(dir+'/cac-entry.cjs','throw Error("never execute me")');r=f.scan();assert(r.warnings.length>0);assert.equal(r.items.find(x=>x.relative===runtime).deletable,false);
});
test('cross-environment backup batch uses the existing purge transaction and preserves all live data',t=>{
 const f=fixture(t),script=String.raw`
 const cp=require('node:child_process'),original=cp.execFileSync;
 // Explicitly simulated quiet process inventory, only for this isolated child.
 // Real host Claude sessions are not stopped or hidden from production code.
 cp.execFileSync=function(file,args,options){if(file==='/bin/ps'&&args[0]==='-axo')return '';return original.call(this,file,args,options);};
 const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),cfg=require('./runtime/config.cjs'),storage=require('./runtime/storage.cjs');
 const deps={processes:()=> '1 /sbin/launchd',homedir:()=>cfg.home(),alive:()=>false};
 const ids=['1700000000000-1234567890abcdef','1700000000001-1234567890abcdef'];
 for(const name of ['batch-a','batch-b']){const c=cfg.create(name,{mode:'isolated'});cfg.atomic(path.join(cfg.envDir(name),'.claude/account-fixture'),'preserve');for(const id of ids)cfg.atomic(path.join(cfg.envDir(name),'local-data/backups',id,'partial'),'encrypted-fixture');}
 const all=storage.scan(deps),selected=all.items.filter(r=>r.relative.includes(ids[0])),p=storage.plan({items:selected.map(r=>r.id)},deps);
 const result=storage.apply(p.id,deps);assert.equal(result.completed,2);
 for(const name of ['batch-a','batch-b']){assert(!fs.existsSync(path.join(cfg.envDir(name),'local-data/backups',ids[0])));assert(fs.existsSync(path.join(cfg.envDir(name),'local-data/backups',ids[1])));assert.equal(fs.readFileSync(path.join(cfg.envDir(name),'.claude/account-fixture'),'utf8'),'preserve');assert(!fs.existsSync(path.join(cfg.envDir(name),'local-data/pending.json')));}
 `;
 const r=require('node:child_process').spawnSync(process.execPath,['-e',script],{cwd:path.resolve(__dirname,'..'),env:{...process.env,CAC_HOME:f.root},encoding:'utf8',timeout:15000});assert.equal(r.status,0,r.stderr);
});
test('a configured alias to an old program protects its real storage path',t=>{
 const f=fixture(t),rel=f.runtime(),alias=path.join(f.root,'external-program-alias');fs.symlinkSync(path.join(f.root,rel,'bin/cac.cjs'),alias);f.json('envs/work/managed.json',{binary:alias});assert.equal(f.scan().items.find(x=>x.relative===rel).deletable,false);
});

test('reused App PIDs cannot make an old unleased GUI appear identified; unknown births block cleanup',t=>{
 const f=fixture(t),rel=f.desktop();f.json('desktop-runtimes/leases/123.json',{pid:123,birth:'proc-start:1:0',runtime:path.join(f.root,rel)});f.deps.alive=()=>true;f.deps.birth=()=> 'proc-start:2:0';
 assert.equal(f.scan().items.find(x=>x.relative===rel).deletable,true);
 f.deps.processes=()=> '123 /Applications/CC Care.app/Contents/MacOS/CCCare';assert.equal(f.scan().items.find(x=>x.relative===rel).deletable,false);assert(f.scan().warnings.some(x=>x.includes('旧 CC Care')));
 f.deps.birth=()=>null;assert(f.scan().warnings.some(x=>x.includes('启动身份')));
});
test('stable mode explicitly retires finished history, keeps all current and pending references and blocks old rollback',t=>{
 const f=fixture(t),old=f.runtime('2.0.0-preview.50-aaaaaaaaaaaaaaaa'),current=f.runtime('2.0.0-preview.60-bbbbbbbbbbbbbbbb'),pending=f.runtime('2.0.0-preview.61-cccccccccccccccc');
 f.json('envs/archived/managed.json',{binary:path.join(f.root,current,'bin/cac.cjs')});
 const record='deployments/1700000000000-12345678.json';f.json(record,{schema:1,id:'1700000000000-12345678',environment:'archived',state:'applied',operations:[{before:path.join(f.root,old,'bin/cac.cjs')}]});
 f.json('workflows/1-12345678.json',{schema:1,environment:'archived',state:'failed',input:{binary:path.join(f.root,pending,'bin/cac.cjs')}});
 assert.equal(f.scan().items.find(x=>x.relative===old).deletable,false);
 const report=storage.scan({...f.deps,mode:'stable'}),history=report.items.find(x=>x.kind==='history'),row=report.items.find(x=>x.relative===old);
 assert(row.deletable);assert.equal(report.items.find(x=>x.relative===current).deletable,false);assert.equal(report.items.find(x=>x.relative===pending).deletable,false);
 assert.throws(()=>storage.plan({mode:'stable',items:[row.id]},f.deps),/同时确认/);
 const preview=storage.plan({mode:'stable',items:[history.id,row.id]},f.deps);assert.equal(preview.retiredHistoryCount,1);storage.apply(preview.id,f.deps);
 assert.equal(JSON.parse(fs.readFileSync(path.join(f.root,record))).storageRetired,true);assert(!fs.existsSync(path.join(f.root,old)));assert(fs.existsSync(path.join(f.root,current)));assert(fs.existsSync(path.join(f.root,pending)));
 assert.throws(()=>storage.assertRestorable(path.join(f.root,old,'bin/cac.cjs')),/已清理/);assert.doesNotThrow(()=>storage.assertRestorable('unrelated user settings'));
 assert.throws(()=>require('../runtime/deploy.cjs').rollback('1700000000000-12345678'),/回退已/);
});
test('a changed history or new current reference after stable preview refuses all deletion',t=>{
 for(const changed of ['history','profile']){const f=fixture(t),rel=f.runtime(),record='deployments/1700000000000-12345678.json';f.json(record,{schema:1,environment:'work',state:'applied',operations:[{before:path.join(f.root,rel)}]});const report=storage.scan({...f.deps,mode:'stable'}),p=storage.plan({mode:'stable',items:report.items.filter(x=>x.deletable).map(x=>x.id)},f.deps);
 if(changed==='history')f.json(record,{schema:1,environment:'work',state:'applying',operations:[{before:path.join(f.root,rel)}]});else f.json('envs/work/managed.json',{binary:path.join(f.root,rel,'bin/cac.cjs')});assert.throws(()=>storage.apply(p.id,f.deps),/已改变/);assert(fs.existsSync(path.join(f.root,rel)));assert.notEqual(JSON.parse(fs.readFileSync(path.join(f.root,record))).storageRetired,true);}
});
test('legacy incident backups are default cleanup candidates only with known ownership evidence; small network undo records stay',t=>{
 const f=fixture(t),rel='incident-backups/20261025-163727-party-uninstall-reset';f.json(rel+'/manifest.json',{schema:1});f.put(rel+'/party-user-data.tgz','private archived fixture');f.put('incident-backups/20261025-181928-system-dns/network-change.json','keep undo');
 const report=f.scan(),row=report.items.find(x=>x.relative===rel);assert(row.deletable);assert.equal(report.items.find(x=>x.relative.endsWith('system-dns')).deletable,false);const p=storage.plan({items:[row.id]},f.deps);storage.apply(p.id,f.deps);assert(!fs.existsSync(path.join(f.root,rel)));assert(fs.existsSync(path.join(f.root,'incident-backups/20261025-181928-system-dns/network-change.json')));
});
test('read-only measurement counts blocked data; internal relative links and private-root legacy modes remain safe',t=>{
 const f=fixture(t),rel=f.runtime(),target=f.put(rel+'/payload','fixture');fs.symlinkSync('payload',path.join(f.root,rel,'inside'));fs.chmodSync(target,0o664);
 let r=f.scan().items.find(x=>x.relative===rel);assert(r.measured&&r.deletable&&r.bytes>0);fs.unlinkSync(path.join(f.root,rel,'inside'));const outside=f.put('outside','outside content');fs.symlinkSync(outside,path.join(f.root,rel,'outside-link'));r=f.scan().items.find(x=>x.relative===rel);assert(r.measured&&r.bytes>0&&!r.deletable);
});
test('browser cache is an independently selectable owned category and never includes cookies',t=>{
 const f=fixture(t),rel='envs/work/login-browser/profile/cache2';f.put(rel+'/entry','cached page');f.put('envs/work/login-browser/profile/cookies.sqlite','account fixture');f.json('envs/work/login-browser/owner.json',{schema:1,name:'work',profile:path.join(f.root,'envs/work/login-browser/profile')});const r=f.scan();assert(r.items.find(x=>x.relative===rel).deletable);assert(!r.items.some(x=>x.relative.endsWith('cookies.sqlite')));assert.equal(r.reclaimableBytes,0);
});

test('tampering private history lists cannot redirect retirement outside the discovered history',t=>{
 const f=fixture(t),record='deployments/1700000000000-12345678.json';f.json(record,{schema:1,environment:'work',state:'applied',operations:[]});f.json('unrelated.json',{keep:true});const r=storage.scan({...f.deps,mode:'stable'}),p=storage.plan({mode:'stable',items:[r.items.find(x=>x.kind==='history').id]},f.deps);const file=path.join(f.root,'storage-plans',p.id+'.json'),v=JSON.parse(fs.readFileSync(file));v.items[0].histories=[{relative:'unrelated.json',hash:cfg.hash(fs.readFileSync(path.join(f.root,'unrelated.json')))}];fs.writeFileSync(file,JSON.stringify(v));storage.apply(p.id,f.deps);assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.root,'unrelated.json'))),{keep:true});assert.equal(JSON.parse(fs.readFileSync(path.join(f.root,record))).storageRetired,true);
});
test('retired integration history restores only a validated final result, before any live side effects',t=>{
 const f=fixture(t),script=String.raw`
 const cp=require('node:child_process'),native=cp.execFileSync;cp.execFileSync=function(f,a,o){if(f==='/bin/ps'&&a[0]==='-axo')return '';return native.call(this,f,a,o);};
 const fs=require('fs'),path=require('path'),assert=require('assert/strict'),cfg=require('./runtime/config.cjs'),deploy=require('./runtime/deploy.cjs'),store=require('./runtime/storage.cjs'),maintenance=require('./runtime/desktop-maintenance.cjs');
 const deps={processes:()=>'',homedir:()=>cfg.home(),alive:()=>false};
 for(const dangling of [true,false]){const name='stable-removal-'+process.pid+'-'+dangling,c=cfg.create(name,{mode:'isolated'}),id=(dangling?'1700000000000':'1700000000001')+'-12345678',rel='releases/2.0.0-preview.60-'+(dangling?'a':'b').repeat(16),root=path.join(cfg.home(),rel);cfg.atomic(path.join(root,'.complete'),path.basename(root)+'\n');cfg.atomic(path.join(root,'bin/cac.cjs'),'fixture');const file=path.join(cfg.envDir(name),'owned-script'),before=dangling?path.join(root,'bin/cac.cjs'):'original-user-script';cfg.atomic(file,before);const op=deploy.target(file,'managed-script','file');cfg.atomic(file,op.after);cfg.writeJSON(path.join(cfg.home(),'deployments',id+'.json'),{schema:1,id,environment:name,state:'applied',operations:[op]});
 const r=store.scan({...deps,mode:'stable'}),p=store.plan({mode:'stable',items:[r.items.find(x=>x.kind==='history').id,r.items.find(x=>x.relative===rel).id]},deps);store.apply(p.id,deps);
 assert.throws(()=>deploy.rollback(id),/回退已/);
 if(dangling){assert.throws(()=>maintenance.plan(name),/已清理/);assert.equal(fs.readFileSync(file,'utf8'),'managed-script');}else{maintenance.apply(maintenance.plan(name));assert.equal(fs.readFileSync(file,'utf8'),'original-user-script');}
 }
 `;
 const r=require('node:child_process').spawnSync(process.execPath,['-e',script],{cwd:path.resolve(__dirname,'..'),env:{...process.env,CAC_HOME:f.root},encoding:'utf8',timeout:20000});assert.equal(r.status,0,r.stderr);
});
test('optional cache removal retains cookies and all unselected browser files through the real data lease',t=>{
 const f=fixture(t),script=String.raw`
 const cp=require('node:child_process'),native=cp.execFileSync;cp.execFileSync=function(f,a,o){if(f==='/bin/ps'&&a[0]==='-axo')return '';return native.call(this,f,a,o);};
 const fs=require('fs'),path=require('path'),assert=require('assert/strict'),cfg=require('./runtime/config.cjs'),store=require('./runtime/storage.cjs'),c=cfg.create('cache-fixture',{mode:'isolated'}),profile=path.join(cfg.envDir(c.name),'login-browser/profile');
 cfg.writeJSON(path.join(cfg.envDir(c.name),'login-browser/owner.json'),{schema:1,name:c.name,profile});for(const n of ['cache2/page','startupCache/keep','cookies.sqlite','prefs.js'])cfg.atomic(path.join(profile,n),'preserve-'+n);
 const deps={processes:()=>'',homedir:()=>cfg.home(),alive:()=>false},r=store.scan(deps),row=r.items.find(x=>x.kind==='cache'&&x.relative.endsWith('cache2'));assert(row.deletable);const p=store.plan({items:[row.id]},deps);store.apply(p.id,deps);assert(!fs.existsSync(path.join(profile,'cache2')));for(const n of ['startupCache/keep','cookies.sqlite','prefs.js'])assert.equal(fs.readFileSync(path.join(profile,n),'utf8'),'preserve-'+n);
 `;
 const r=require('node:child_process').spawnSync(process.execPath,['-e',script],{cwd:path.resolve(__dirname,'..'),env:{...process.env,CAC_HOME:f.root},encoding:'utf8',timeout:15000});assert.equal(r.status,0,r.stderr);
});

test('overview presents normal and further cleanup in one read-only list without selecting or retiring records',t=>{
 const f=fixture(t),old=f.runtime('2.0.0-preview.50-aaaaaaaaaaaaaaaa'),ordinary=f.runtime('2.0.0-preview.60-bbbbbbbbbbbbbbbb');f.json('deployments/1700000000000-12345678.json',{schema:1,environment:'work',state:'applied',operations:[{before:path.join(f.root,old)}]});
 const r=storage.scan({...f.deps,mode:'overview'});assert.equal(r.mode,'overview');const a=r.items.find(x=>x.relative===ordinary),b=r.items.find(x=>x.relative===old),h=r.items.find(x=>x.kind==='history');assert(a.deletable&&a.ordinaryDeletable&&!a.requiresRetirement);assert(b.deletable&&!b.ordinaryDeletable&&b.requiresRetirement);assert(h.deletable);assert(!JSON.stringify(r).includes('histories'));assert(!fs.existsSync(path.join(f.root,'storage-plans')));assert.notEqual(JSON.parse(fs.readFileSync(path.join(f.root,'deployments/1700000000000-12345678.json'))).storageRetired,true);
 assert.doesNotThrow(()=>storage.plan({items:[a.id]},f.deps));assert.throws(()=>storage.plan({items:[b.id]},f.deps));assert.doesNotThrow(()=>storage.plan({mode:'stable',items:[a.id,b.id,h.id]},f.deps));
});
test('automatic pruning after preparation removes only stale program copies and keeps in-use, undo, downloads and backups',t=>{
 const f=fixture(t),stale=f.runtime('2.0.0-preview.50-aaaaaaaaaaaaaaaa'),undo=f.runtime('2.0.0-preview.60-bbbbbbbbbbbbbbbb'),current=f.runtime('2.0.0-preview.61-cccccccccccccccc'),desk=f.desktop();
 f.json('deployments/1-12345678.json',{environment:'work',state:'applied',operations:[{path:'/x/claude',before:path.join(f.root,undo)+'/bin/cac.cjs'}]});
 f.json('envs/work/managed.json',{binary:path.join(f.root,current)+'/bin/cac.cjs'});
 f.json('software/claude-code/9.9.9-darwin-arm64/receipt.json',{schema:1,version:'9.9.9',platform:'darwin-arm64',source:'https://marketplace.visualstudio.com/fixture'});f.put('software/claude-code/9.9.9-darwin-arm64/extension/resources/native-binary/claude','bin');
 f.put('envs/work/local-data/backups/1700000000000-0123456789abcdef/manifest','backup');
 const report=f.scan(),use=rel=>report.items.find(i=>i.relative===rel).usage;
 assert.equal(use(stale),'stale');assert.equal(use(undo),'undo');assert.equal(use(current),'current');assert.equal(use(desk),'stale');
 assert.equal(report.items.find(i=>i.kind==='backup').usage,'data');
 assert(report.usageBytes.stale>0&&report.usageBytes.undo>0&&report.usageBytes.current>0);
 const result=storage.autoPrune(f.deps);
 assert.equal(result.completed,2);assert.deepEqual(result.kinds.sort(),['desktop','runtime']);
 for(const [rel,kept] of [[stale,false],[desk,false],[undo,true],[current,true],['software/claude-code/9.9.9-darwin-arm64',true],['envs/work/local-data/backups/1700000000000-0123456789abcdef',true]])assert.equal(fs.existsSync(path.join(f.root,rel)),kept,rel);
 // The removal is recorded like a manual cleanup, so a later undo can explain a missing program.
 const plans=fs.readdirSync(path.join(f.root,'storage-plans'));assert.equal(plans.length,1);assert.equal(JSON.parse(fs.readFileSync(path.join(f.root,'storage-plans',plans[0]))).state,'completed');
 assert.deepEqual(storage.autoPrune(f.deps),{completed:0,bytes:0,kept:'nothing-stale'});
});
test('automatic pruning removes nothing while any use cannot be verified',t=>{
 const f=fixture(t),rel=f.runtime();f.deps.processes=()=>{throw Error('ps refused');};
 assert.deepEqual(storage.autoPrune(f.deps),{completed:0,bytes:0,kept:'unverified'});assert(fs.existsSync(path.join(f.root,rel)));assert.equal(fs.existsSync(path.join(f.root,'storage-plans')),false);
});
test('tree clone shares nothing with the source on write, drops quarantine and falls back to a plain copy',t=>{
 const clone=require('../runtime/clone-copy.cjs'),root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'cccare-clone-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const src=path.join(root,'src');fs.mkdirSync(path.join(src,'bin'),{recursive:true});fs.writeFileSync(path.join(src,'bin/tool'),'payload',{mode:0o755});fs.writeFileSync(path.join(src,'data'),'data',{mode:0o644});
 assert.throws(()=>clone.tree('src',path.join(root,'a')),/absolute/);
 const how=clone.tree(src,path.join(root,'a'));if(process.platform==='darwin')assert.equal(how,'clone');
 assert.equal(fs.readFileSync(path.join(root,'a/bin/tool'),'utf8'),'payload');assert.equal(fs.statSync(path.join(root,'a/bin/tool')).mode&0o777,0o755);assert.equal(fs.statSync(path.join(root,'a/bin/tool')).nlink,1);
 fs.writeFileSync(path.join(root,'a/data'),'changed');assert.equal(fs.readFileSync(path.join(src,'data'),'utf8'),'data','writing the copy never changes the source');
 assert.throws(()=>clone.tree(src,path.join(root,'a')),/exists/);
 assert.equal(clone.tree(src,path.join(root,'b'),{platform:'darwin',execFileSync:()=>{throw Error('cp refused');}}),'copy');assert.equal(fs.readFileSync(path.join(root,'b/bin/tool'),'utf8'),'payload');
 assert.equal(clone.tree(src,path.join(root,'c'),{platform:'win32'}),'copy');
 if(process.platform==='darwin'){require('node:child_process').execFileSync('/usr/bin/xattr',['-w','com.apple.quarantine','0081;0;fixture;',path.join(src,'data')]);clone.tree(src,path.join(root,'d'));assert(!require('node:child_process').execFileSync('/usr/bin/xattr',[path.join(root,'d/data')],{encoding:'utf8'}).includes('quarantine'));}
});
