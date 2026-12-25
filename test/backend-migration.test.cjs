'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const cfg=require('../runtime/config.cjs'),envs=require('../runtime/environments.cjs'),strict=require('../runtime/strict-container.cjs'),credentials=require('../runtime/environment-credentials.cjs'),migration=require('../runtime/backend-migration.cjs');

function fixture(t,{configured=true}={}){
 const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'cac-migrate-')),old=process.env.CAC_HOME;process.env.CAC_HOME=path.join(root,'state');
 t.after(()=>{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(root,{recursive:true,force:true});});
 const n=envs.create({label:'升级'}).environment;strict.setBackend(n,'native',{withLock:fn=>fn()});
 const c=configured?cfg.create(n,{expectedNode:'fixture',expectedCountry:'US'}):null;
 const deps={strictStatus:()=>({available:true,imageReady:false,context:'orbstack',reason:'需要准备',claudeVersion:'2.1.354',binary:'/secret/docker'}),panelVersion:'2.1.354',extensionStatus:()=>({ready:true,extension:'/x'})};
 return {root,n,c,deps,claude:path.join(cfg.envDir(n),'.claude')};
}
const put=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value),{mode:0o600});};
function snapshot(dir){return fs.readdirSync(dir,{recursive:true}).sort().join('\n');}

test('environment rows report the Claude backend, and unknown for a malformed record',t=>{
 const {n}=fixture(t);
 assert.equal(envs.read(n).claudeBackend,'native');
 strict.setBackend(n,'container',{withLock:fn=>fn()});
 assert.equal(envs.list().find(r=>r.environment===n).claudeBackend,'container');
 fs.writeFileSync(path.join(cfg.envDir(n),'strict','backend.json'),'{"schema":1,"backend":"vm"}');
 assert.equal(envs.read(n).claudeBackend,'unknown');
});

test('plan reports only names, counts and passed project paths, and writes nothing',t=>{
 const {root,n,deps,claude}=fixture(t);
 put(path.join(claude,'.claude.json'),{mcpServers:{'local one':{command:'/usr/local/bin/SECRET-CMD',env:{TOKEN:'SECRET-TOKEN'}},remote:{type:'http',url:'https://SECRET-URL'}},projects:{'/p':{mcpServers:{'坏名':{type:'stdio',args:['SECRET-ARG']}}}}});
 put(path.join(claude,'settings.json'),{env:{K:'SECRET-ENV'},hooks:{Stop:[{hooks:[{type:'command',command:'SECRET-HOOK'},{type:'prompt',prompt:'x'}]}],PreToolUse:[{matcher:'*',hooks:[{type:'command',command:'SECRET-HOOK2'}]}]}});
 const ssh=path.join(root,'ssh'),https=path.join(root,'https'),linked=path.join(root,'linked'),forbidden=path.join(cfg.home(),'inside');
 put(path.join(ssh,'.git/config'),'[remote "origin"]\n\turl = git@example.test:SECRET/repo.git\n');
 put(path.join(https,'.git/config'),'[remote "origin"]\n\turl = https://example.test/repo.git\n');
 put(path.join(root,'gitdir/config'),'[remote "o"]\n url=ssh://git@example.test/r\n');put(path.join(linked,'.git'),'gitdir: ../gitdir\n');
 fs.mkdirSync(forbidden);
 const before=snapshot(cfg.home()),p=migration.plan(n,{projects:[ssh,https,linked,forbidden,os.homedir(),'relative',path.join(root,'missing'),7]},deps);
 assert.equal(snapshot(cfg.home()),before);
 assert.deepEqual(p.impacts,[{kind:'mcp-stdio',detail:'local one'},{kind:'mcp-stdio',detail:'(unnamed)'},{kind:'hooks',detail:'2'},
  {kind:'ssh-remote',detail:ssh},{kind:'ssh-remote',detail:linked},{kind:'forbidden-folder',detail:forbidden},{kind:'home-folder',detail:os.homedir()}]);
 assert.deepEqual(p.runtime,{available:true,imageReady:false,context:'orbstack',reason:'需要准备',claudeVersion:'2.1.354'});
 assert.deepEqual(p.panel,{version:'2.1.354',ready:true});
 assert.equal(p.backend,'native');assert.equal(p.configured,true);assert.equal(p.legacyVolume,false);assert.equal(p.environment,n);
 assert.ok(!JSON.stringify(p).includes('SECRET'));
});

test('plan caps and flags unreadable Claude files, legacy volumes and failed probes',t=>{
 const {root,n,deps,claude}=fixture(t);
 put(path.join(claude,'settings.json'),{mcpServers:Object.fromEntries(Array.from({length:30},(_,i)=>['s'+i,{command:'x'}]))});
 put(path.join(root,'other.json'),{mcpServers:{linked:{command:'x'}}});fs.symlinkSync(path.join(root,'other.json'),path.join(claude,'.claude.json'));
 put(path.join(cfg.envDir(n),'strict','state.json'),{schema:1,environment:n,contexts:['orbstack'],sessions:[]});
 let p=migration.plan(n,{},{...deps,strictStatus:()=>{throw Error('容器记录无法核对');},extensionStatus:()=>{throw Error('no');}});
 assert.equal(p.impacts.filter(i=>i.kind==='mcp-stdio').length,20);assert.equal(p.impacts.filter(i=>i.kind==='mcp-unknown').length,1);
 assert.equal(p.legacyVolume,true);assert.deepEqual(p.runtime,{available:false,imageReady:false,reason:'容器记录无法核对'});assert.equal(p.panel.ready,false);
 put(path.join(cfg.envDir(n),'strict','state.json'),'{}');assert.equal(migration.plan(n,{},deps).legacyVolume,null);
 assert.equal(migration.plan(n,{},{...deps,panelVersion:null}).panel,null);
});

test('plan handles a draft and refuses tool exits',t=>{
 const {n,deps}=fixture(t,{configured:false});let asked;
 const p=migration.plan(n,{},{...deps,strictStatus:v=>{asked=v;return {available:false,imageReady:false,reason:'x'};}});
 assert.equal(p.configured,false);assert.equal(p.nativeAccount,null);assert.deepEqual(asked,{});assert.deepEqual(p.impacts,[]);
 assert.throws(()=>migration.plan('exit-0123456789abcdef',{},deps),/专用出口/);
});

test('the old Keychain login is removed only from a container environment with a current preview',t=>{
 const {n}=fixture(t),services=credentials.contract(n).services,store=new Map([...services.map(s=>[s,'metadata-'+s]),['Claude Code-credentials','global-keep']]),calls=[];
 let time=1000,sessions=[{kind:'guard'}];
 const deps={platform:'darwin',now:()=>time,withLock:fn=>fn(),inspect:()=>({sessions}),spawn:(file,args)=>{
  calls.push(args);assert.equal(file,'/usr/bin/security');assert.equal(args.length,5);const service=args[4];assert.ok(services.includes(service));
  if(args[0]==='find-generic-password')return {status:store.has(service)?0:44,stdout:store.get(service)||''};
  return {status:store.delete(service)?0:44};
 }};
 assert.throws(()=>migration.loginRemovePlan(n,deps),/仍在本机/);assert.equal(calls.length,0);
 strict.setBackend(n,'container',{withLock:fn=>fn()});
 const plan=migration.loginRemovePlan(n,deps);
 assert.equal(plan.expiresAt,1000+15*60*1000);assert.equal(plan.summary.present,2);assert.ok(!JSON.stringify(plan).includes('metadata-'));
 assert.throws(()=>migration.loginRemoveApply({env:n,plan:{...plan,expiresAt:time+3600000}},deps),/过期/);
 time=plan.expiresAt;assert.throws(()=>migration.loginRemoveApply({env:n,plan},deps),/过期/);time=2000;
 sessions=[{kind:'cli'}];assert.throws(()=>migration.loginRemoveApply({env:n,plan},deps),/请先退出/);sessions=[];
 store.set(services[0],'changed');assert.throws(()=>migration.loginRemoveApply({env:n,plan},deps),/发生变化/);store.set(services[0],'metadata-'+services[0]);
 strict.setBackend(n,'native',{withLock:fn=>fn()});assert.throws(()=>migration.loginRemoveApply({env:n,plan},deps),/仍在本机/);
 strict.setBackend(n,'container',{withLock:fn=>fn()});
 assert.ok(!calls.some(a=>a[0]==='delete-generic-password'));
 assert.deepEqual(migration.loginRemoveApply({env:n,plan},deps),{state:'removed',itemsChecked:2,secretRead:false});
 assert.deepEqual([...store.keys()],['Claude Code-credentials']);
 assert.ok(calls.every(a=>!a.includes('-w')&&!a.includes('-g')));
});

test('backend switches require all sessions stopped and desktop upgrades are one-way',t=>{
 const {n}=fixture(t);
 const observe=(sessions,serviceLoaded=false)=>({withLock:fn=>fn(),inspect:()=>({environment:n,busy:sessions.length>0||serviceLoaded,sessions,serviceLoaded})});
 assert.throws(()=>migration.setBackend(n,'container',observe([{kind:'guard-service'}],true)),/停止这个环境的后台保护/);
 for(const kind of ['cli','cli-child','claude','claude-child','privacy-process','vscode-window','browser','strict-container','unknown']){
  assert.throws(()=>migration.setBackend(n,'container',observe([{kind}])),/结束这个环境的所有 Claude CLI 和 Cindy 任务/);
 }
 assert.equal(strict.backend(n),'native');
 assert.deepEqual(migration.setBackend(n,'container',observe([])),{environment:n,backend:'container',changed:true});
 assert.equal(strict.backend(n),'container');
 assert.deepEqual(migration.setBackend(n,'container',observe([],true)),{environment:n,backend:'container',changed:false});
 assert.throws(()=>migration.setBackend(n,'native',observe([{kind:'cli'}])),/结束这个环境/);
 assert.throws(()=>migration.setBackend(n,'native',{...observe([]),desktopOneWay:true}),/不能从桌面切回旧模式/);
 assert.throws(()=>migration.setBackend(n,'vm',observe([])),/native 或 container/);
});

test('native upgrade retires the legacy volume and client state before committing the backend',t=>{
 const {n,c,claude}=fixture(t);
 const root=cfg.envDir(n),dir=path.join(root,'strict');
 const old=strict.identity(n);
 put(path.join(dir,'state.json'),{schema:1,environment:n,contexts:['orbstack'],sessions:[]});
 put(path.join(dir,'machine-id'),old.machineId);
 const nativeHostname=fs.readFileSync(path.join(root,'hostname'),'utf8').trim();
 const nativeMac=fs.readFileSync(path.join(root,'mac_address'),'utf8').trim();
 put(path.join(claude,'.credentials.json'),{fixture:'old-login'});
 const deviceKeys=['.device-keys.json','.device-keys.json.42.tmp','backups/.device-keys.json.backup.1'].map(name=>path.join(claude,name));
 for(const file of deviceKeys)put(file,{fixture:'previous device'});
 const oldMeta={userID:'native-user',anonymousId:'native-device',projects:{'/project':{fixture:true}}};
 put(path.join(claude,'.claude.json'),oldMeta);
 put(path.join(claude,'backups','.claude.json.backup.123456789'),oldMeta);
 put(path.join(claude,'backups','project-backup.json'),{keep:true});
 put(path.join(claude,'projects/project/history.jsonl'),'previous conversation');
 put(path.join(claude,'settings.json'),{fixture:'settings'});
 const before=fs.readFileSync(path.join(root,'managed.json'),'utf8');
 const deps={withLock:fn=>fn(),inspect:()=>({busy:false,sessions:[],serviceLoaded:false})};
 assert.throws(()=>migration.setBackend(n,'container',{...deps,cleanup:()=>{throw Error('old runtime unavailable');}}),/old runtime unavailable/);
 assert.equal(strict.backend(n),'native');
 assert.ok(fs.existsSync(path.join(claude,'.credentials.json')));
 assert.deepEqual(strict.identity(n),old);

 for(const file of deviceKeys)assert.ok(fs.existsSync(file));
 const linked=path.join(claude,'.device-keys.json.tmp');
 fs.symlinkSync(deviceKeys[0],linked);
 assert.throws(()=>migration.setBackend(n,'container',{...deps,cleanup:()=>assert.fail('unsafe device file must block before cleanup')}),/Unsafe local data file/);
 fs.unlinkSync(linked);

 let cleans=0;
 migration.setBackend(n,'container',{...deps,cleanup:env=>{
  cleans++;assert.equal(env,n);assert.equal(strict.backend(n),'native');
  assert.deepEqual(strict.state(n).contexts,['orbstack']);
  put(path.join(dir,'state.json'),{schema:1,environment:n,contexts:[],sessions:[]});
 }});
 assert.equal(cleans,1);
 for(const file of deviceKeys)assert.equal(fs.existsSync(file),false);
 const fresh=strict.identity(n);
 for(const key of ['hostname','mac','machineId','username'])assert.notEqual(fresh[key],old[key],key);
 assert.notEqual(fresh.hostname,nativeHostname);assert.notEqual(fresh.mac,nativeMac);
 for(const file of [path.join(dir,'machine-id'),path.join(claude,'.credentials.json'),path.join(claude,'.claude.json')])assert.equal(fs.existsSync(file),false);
 const archive=path.join(dir,'native-client-archive');
 const [folder]=fs.readdirSync(archive);
 assert.deepEqual(fs.readdirSync(path.join(archive,folder)).sort(),['.claude.json','backups']);
 assert.deepEqual(cfg.readJSON(path.join(archive,folder,'backups','.claude.json.backup.123456789')),oldMeta);
 assert.deepEqual(fs.readdirSync(path.join(claude,'backups')),['project-backup.json']);
 assert.deepEqual(JSON.parse(fs.readFileSync(path.join(archive,folder,'.claude.json'))),oldMeta);
 assert.equal(fs.readFileSync(path.join(claude,'projects/project/history.jsonl'),'utf8'),'previous conversation');
 assert.deepEqual(cfg.readJSON(path.join(claude,'settings.json')),{fixture:'settings'});
 assert.equal(fs.readFileSync(path.join(root,'managed.json'),'utf8'),before);
 assert.equal(cfg.load(n).configDir,c.configDir);
 migration.setBackend(n,'container',{...deps,cleanup:()=>assert.fail('repeated switch must not reset an existing container')});
 assert.deepEqual(strict.identity(n),fresh);
});

test('native upgrade refuses a live data reader before touching legacy files',t=>{
 const {n,c,claude}=fixture(t);
 put(path.join(claude,'.claude.json'),{userID:'native'});
 const release=require('../runtime/data-access.cjs').acquire(c,{shared:true});
 try {
  assert.throws(()=>migration.setBackend(n,'container',{
   withLock:fn=>fn(),inspect:()=>({busy:false,sessions:[],serviceLoaded:false}),
   cleanup:()=>assert.fail('legacy cleanup cannot run with a reader')
  }),/Close Claude/);
 }finally{release();}
 assert.equal(strict.backend(n),'native');
 assert.deepEqual(cfg.readJSON(path.join(claude,'.claude.json')),{userID:'native'});
});

test('the public strict backend CLI refuses switching while a Cindy CLI lease is held',t=>{
 const {n,c}=fixture(t);
 const release=require('../runtime/environment-sessions.cjs').acquire(c,{role:'cli'});
 try{
  const result=require('node:child_process').spawnSync(process.execPath,[path.join(__dirname,'../bin/cac.cjs'),'strict','backend','container','--env',n],{
   env:{...process.env,CAC_CLIENT:'Cindy'},encoding:'utf8'
  });
  assert.equal(result.status,1);
  assert.match(result.stderr,/结束这个环境的所有 Claude CLI 和 Cindy 任务/);
  assert.equal(strict.backend(n),'native');
 }finally{release();}
});

test('plan includes built-in Apple VM readiness without writing state or leaking secrets',t=>{
 const {n,deps}=fixture(t);
 const before=snapshot(cfg.home());
 const p=migration.plan(n,{},{...deps,vzStatus:()=>({supported:true,available:true,prepared:false,needsRebuild:false,baseImageReady:false})});
 assert.equal(snapshot(cfg.home()),before);
 assert.deepEqual(p.vz,{supported:true,available:true,prepared:false,needsRebuild:false,baseImageReady:false});
});
