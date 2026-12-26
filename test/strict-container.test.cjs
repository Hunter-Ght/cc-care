'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),{EventEmitter}=require('node:events'),{PassThrough}=require('node:stream');
const cfg=require('../runtime/config.cjs'),strict=require('../runtime/strict-container.cjs'),terminal=require('../runtime/desktop-terminal.cjs'),claude=require('./fixtures/container-cli.cjs');
async function fixture(fn){const previous=process.env.CAC_HOME,home=fs.mkdtempSync(path.join(os.tmpdir(),'cac-strict-'));process.env.CAC_HOME=home;try{const c=cfg.create('work',{expectedNode:'fixture',expectedCountry:'US',mode:'guarded',region:{mode:'exit-ip',language:'en-US'}}),project=path.join(home,'project');fs.mkdirSync(project);await fn({home,c,project});}finally{if(previous===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=previous;fs.rmSync(home,{recursive:true,force:true});}}
function fakeDocker({image=true,receipt=true,offline=[],known=['orbstack'],current=known[0],runtimeVersion='27.3.1',failRemove,clientLost=false}={}){
 const calls=[],containers=new Map(),networks=new Map(),volumes=new Map(),imageId='sha256:'+'a'.repeat(64);let seq=1;
 const labels=args=>Object.fromEntries(args.flatMap((x,i)=>x==='--label'?[args[i+1].split(/=(.*)/s).slice(0,2)]:[]));
 const value=(args,key)=>args[args.indexOf(key)+1],gone=()=>{throw Object.assign(Error('missing'),{stderr:'No such object',status:1});};
 const pin=()=>{for(const context of known)cfg.writeJSON(path.join(cfg.home(),'strict-images',context+'.json'),{schema:1,context,imageId,recipeHash:strict.recipeHash()});};if(image&&receipt)pin();claude.install();
 const execFileSync=(_bin,args)=>{
  calls.push(args);if(args[0]==='context')return args[1]==='show'?current:known.join('\n')+'\n';const context=args[1],a=args.slice(2);
  if(offline.includes(context))throw Error('daemon down');
  if(a[0]==='version')return runtimeVersion;
  if(a[0]==='image')return image?JSON.stringify([{Id:imageId,Config:{Labels:{'local.cac.strict.env.image':String(strict.IMAGE_VERSION)}}}]):gone();
  if(a[0]==='inspect'){const o=containers.get(a[1])||[...containers.values()].find(x=>x.Id===a[1]);return o?JSON.stringify([o]):gone();}
  if(a[0]==='network'&&a[1]==='inspect')return networks.has(a[2])?JSON.stringify([networks.get(a[2])]):gone();
  if(a[0]==='volume'&&a[1]==='inspect')return volumes.has(a[2])?JSON.stringify([volumes.get(a[2])]):gone();
  if(['network','volume'].includes(a[0])&&a[1]==='create'){const name=a.at(-1),o={Name:name,Id:'object-'+seq++,Internal:a.includes('--internal'),Driver:'bridge',Labels:labels(a),CreatedAt:'fixture-created'};(a[0]==='network'?networks:volumes).set(name,o);return name;}
  if(a[0]==='network'&&a[1]==='connect'){const o=containers.get(a.at(-1));o.NetworkSettings.Networks[a.at(-2)]={Aliases:[value(a,'--alias')]};return '';}
  // A foreground run --rm (the home volume seeding) is gone again once Docker returns.
  if(a[0]==='run'&&a.includes('--rm')&&!a.includes('-d'))return '';
  if(['create','run'].includes(a[0])){
   const i=a.findIndex(x=>x===strict.IMAGE||x===imageId),name=value(a,'--name'),id=(seq++).toString(16).padStart(64,'0');
   const o={Id:id,Name:'/'+name,Image:a[i],Args:a.slice(i+1),State:{Running:a[0]==='run',Status:a[0]==='run'?'running':'created'},Config:{Entrypoint:a.includes('--entrypoint')?[value(a,'--entrypoint')]:['/usr/local/bin/start.sh'],Labels:labels(a),User:value(a,'--user')},HostConfig:{ReadonlyRootfs:a.includes('--read-only'),Privileged:false,CapDrop:['ALL'],CapAdd:[],SecurityOpt:['no-new-privileges']},Mounts:[],NetworkSettings:{Networks:{[value(a,'--network')]:{Aliases:[]}}}};
   containers.set(name,o);return id;
  }
  if(a[0]==='ps'){const filter=value(a,'--filter').slice('label='.length),[key,want]=filter.split('=');return [...containers.values()].filter(o=>o.Config.Labels[key]===want).map(o=>o.Id).join('\n');}
  if(a[0]==='rm'){if(failRemove==='container')throw Error('cannot remove container');for(const id of a.slice(2)){const key=[...containers.keys()].find(k=>k===id||containers.get(k).Id===id);if(key)containers.delete(key);}return '';}
  if(['volume','network'].includes(a[0])&&a[1]==='rm'){if(failRemove===a[0])throw Error('fixture removal denied');(a[0]==='volume'?volumes:networks).delete(a[2]);return '';}
  throw Error('Unexpected fixture command '+a[0]);
 };
 const spawn=(_bin,args)=>{const o=[...containers.values()].find(x=>x.Id===args.at(-1));o.State={Running:true,Status:'running'};const child=new EventEmitter();child.kill=()=>{};setImmediate(()=>{if(!clientLost)o.State={Running:false,Status:'exited'};child.emit('exit',clientLost?1:0);});return child;};
 return {calls,containers,networks,volumes,imageId,pin,deps:{candidates:[process.execPath],execFileSync,spawn,withLock:fn=>fn(),containerCli:claude.containerCli},setFailure:value=>{failRemove=value;}};
}
function runDeps(d,events=[]){return {...d.deps,regionEnsure:async()=>({ip:'203.0.113.1'}),acquireEnvironment:()=>{events.push('env+');return ()=>events.push('env-');},acquireRegion:()=>{events.push('region+');return ()=>events.push('region-');}};}
async function mockedRegion(fn){const r=require('../runtime/region.cjs'),old=r.environment;r.environment=()=>({TZ:'America/Los_Angeles',LANG:'en_US.UTF-8'});try{await fn();}finally{r.environment=old;}}
function mark(c){cfg.writeJSON(path.join(cfg.envDir(c.name),'strict/state.json'),{schema:1,environment:c.name,contexts:['orbstack'],sessions:[]});}
function store(d,c){const n=strict.names(c.name),labels={'local.cac.strict.env':c.name,'local.cac.strict.home':cfg.hash(path.resolve(cfg.home()))};d.networks.set(n.network,{Id:'network-one',Internal:true,Driver:'bridge',Labels:labels});d.volumes.set(n.volume,{Name:n.volume,CreatedAt:'fixture-created',Labels:labels});mark(c);return n;}

test('workload policy permits only the generated internal network, non-root user and the allowed mounts',()=>fixture(async({c,project})=>{
 const {args,mounts}=strict.workloadArgs(c,project,{}),i=args.indexOf(strict.IMAGE);
 assert.doesNotThrow(()=>strict.assertWorkload(args,c.name,mounts));
 for(const flags of [['--mount','type=bind,src=/extra,dst=/extra'],['--network=host'],['--privileged'],['--cap-add','NET_ADMIN'],['--pid','host'],['--security-opt','seccomp=unconfined']])assert.throws(()=>strict.assertWorkload([...args.slice(0,i),...flags,...args.slice(i)],c.name,mounts));
 assert.throws(()=>strict.workloadArgs(c,project,{ANTHROPIC_API_KEY:'dummy'}),/environment refused/);
 assert.throws(()=>strict.workloadArgs(c,project,{HTTPS_PROXY:'http:\/\/other:1'}),/environment refused/);
 assert.throws(()=>strict.assertWorkload(args.map(x=>x==='1000:1000'?'0:0':x),c.name,mounts),/root/);
}));
test('new profiles default to paranoid and all container entry points apply the same telemetry policy',()=>fixture(async({c,project})=>{
 assert.equal(c.telemetry,'paranoid');
 const d=fakeDocker(),id=strict.identity(c.name);
 for(const telemetry of ['stealth','paranoid'])for(const nonessentialTraffic of [undefined,'blocked','allowed']){
  const profile={...c,telemetry,nonessentialTraffic};
  const base={DISABLE_TELEMETRY:'0',DISABLE_ERROR_REPORTING:'0',OTEL_SDK_DISABLED:'false',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'0'};
  const expected={DISABLE_TELEMETRY:'1',DISABLE_ERROR_REPORTING:'1',OTEL_SDK_DISABLED:'true',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:nonessentialTraffic==='allowed'?undefined:'1'};
  const check=env=>{for(const [key,value] of Object.entries(expected))assert.equal(env[key],value,key);};
  await mockedRegion(async()=>{
   check(strict.execEnv(profile,base,{identity:id}));
   for(const options of [{},{loginOnly:true,command:['auth','login']}]){
    const offset=d.calls.length;
    await strict.run(profile,options.loginOnly?null:project,{...runDeps(d),...options});
    const create=d.calls.slice(offset).find(a=>a[2]==='create');
    assert.ok(create);
    check(Object.fromEntries(create.flatMap((arg,i)=>arg==='-e'?[create[i+1].split(/=(.*)/s).slice(0,2)]:[])));
   }
  });
 }
}));
test('classic sessions and login use the persisted Linux identity instead of the native one',()=>fixture(async({c,project})=>{
 const id={schema:1,...fixedIdentity()};
 const root=path.join(cfg.envDir(c.name),'strict');
 cfg.writeJSON(path.join(root,'identity.json'),id);
 for(const options of [{},{loginOnly:true,command:['auth','login']}]){
  const {args,mounts}=strict.workloadArgs(c,options.loginOnly?null:project,{},options);
  assert.equal(args[args.indexOf('--hostname')+1],id.hostname);
  assert.equal(args[args.indexOf('--mac-address')+1],id.mac);
  assert.ok(args.includes('USER='+id.username));
  assert.ok(mounts.includes(path.join(root,'machine-id')+':/etc/machine-id:ro'));
  assert.equal(fs.readFileSync(path.join(root,'machine-id'),'utf8').trim(),id.machineId);
 }
}));
test('native upgrade removes the old terminal volume from OrbStack even when Apple VZ is preferred',()=>fixture(async({c})=>{
 const d=fakeDocker(),n=store(d,c),root=cfg.envDir(c.name);
 fs.unlinkSync(path.join(root,'strict','state.json'));
 cfg.writeJSON(path.join(root,'terminal-requests','a'.repeat(40)+'.json'),{schema:1,environment:c.name,purpose:'strict'});
 assert.ok(d.volumes.has(n.volume));
 strict.resetForNativeUpgrade(c.name,{...d.deps,vzStatus:()=>({prepared:true,running:false})});
 assert.equal(d.volumes.has(n.volume),false);
 assert.ok(d.calls.some(a=>a[1]==='orbstack'&&a[2]==='volume'&&a[3]==='rm'));
 assert.ok(fs.existsSync(path.join(root,'strict','state.json')));
 assert.deepEqual(strict.sessionStatus(c.name,{candidates:[],embeddedVz:false}),[]);
}));
test('egress argument policy refuses additional mounts, arbitrary images and changed Guard targets',()=>fixture(async({c})=>{
 const args=strict.egressArgs(c);assert.doesNotThrow(()=>strict.assertEgress(args,c));
 assert.throws(()=>strict.assertEgress([...args,'--mount=/host'],c));
 assert.throws(()=>strict.assertEgress(args.map(x=>x===strict.IMAGE?'evil:latest':x),c));
 assert.throws(()=>strict.assertEgress([...args.slice(0,-1),'TCP:other:443'],c));
}));
test('status never mutates resources, tries the next running runtime and requires the exact verified image receipt',()=>fixture(async()=>{
 const d=fakeDocker();assert.equal(strict.status(d.deps).imageReady,true);
 const unpinned=fakeDocker({receipt:false});fs.unlinkSync(path.join(cfg.home(),'strict-images/orbstack.json'));assert.equal(strict.status(unpinned.deps).imageReady,false);d.pin();
 const r=cfg.readJSON(path.join(cfg.home(),'strict-images/orbstack.json'));cfg.writeJSON(path.join(cfg.home(),'strict-images/orbstack.json'),{...r,imageId:'sha256:'+'b'.repeat(64)});assert.equal(strict.status(d.deps).imageReady,false);
 const fallback=fakeDocker({known:['orbstack','desktop-linux'],offline:['orbstack']});assert.equal(strict.status(fallback.deps).context,'desktop-linux');
 assert.ok(!d.calls.some(a=>['run','create','build','rm'].includes(a[2])));
}));
test('explicit asynchronous build streams stages and only publishes a verified receipt on success',()=>fixture(async()=>{
 const d=fakeDocker({receipt:false}),stages=[];
 const spawnBuild=()=>{const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();setImmediate(()=>{child.stderr.write('Generating locales\n');child.stdout.end();child.stderr.end();child.emit('close',0);});return child;};
 assert.equal((await strict.prepare({...d.deps,spawnBuild,progress:s=>stages.push(s)})).imageReady,true);assert.ok(stages.includes('ready'));
 fs.unlinkSync(path.join(cfg.home(),'strict-images/orbstack.json'));
 await assert.rejects(strict.prepare({...d.deps,progress:()=>{},spawnBuild:()=>{const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();setImmediate(()=>child.emit('close',1));return child;}}),/构建失败/);
 assert.equal(fs.existsSync(path.join(cfg.home(),'strict-images/orbstack.json')),false);
}));
test('cancelled build removes its lock without publishing image readiness',()=>fixture(async()=>{
 const d=fakeDocker({receipt:false});
 await assert.rejects(strict.prepare({...d.deps,buildTimeoutMs:10,progress:()=>{},spawnBuild:()=>{const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>setImmediate(()=>child.emit('close',143));return child;}}),/取消或超时/);
 assert.equal(fs.existsSync(path.join(cfg.home(),'strict-images/orbstack.json')),false);
 assert.equal(fs.existsSync(path.join(cfg.home(),'strict-images/orbstack.build-lock')),false);
}));
test('Docker client loss stops and confirms the actual container before releasing host leases',()=>fixture(async({c,project})=>mockedRegion(async()=>{
 const d=fakeDocker({clientLost:true}),events=[];assert.equal(await strict.run(c,project,runDeps(d,events)),1);
 assert.deepEqual(events,['env+','region+','region-','env-']);assert.equal(d.containers.size,0);
 const r=cfg.readJSON(path.join(cfg.envDir(c.name),'strict/state.json'));assert.equal(r.sessions.length,0);
 assert.ok(d.calls.some(x=>x[2]==='create'));assert.ok(d.calls.some(x=>x[2]==='rm'));
})));
test('cancelling a stdio launch stops its container and releases runtime leases',()=>fixture(async({c,project})=>mockedRegion(async()=>{
 const d=fakeDocker(),controller=new AbortController(),events=[];
 const spawn=(...args)=>{
  const child=d.deps.spawn(...args);
  child.kill=signal=>events.push(signal);
  queueMicrotask(()=>controller.abort());
  return child;
 };
 await strict.run(c,project,{...runDeps(d,events),spawn,signal:controller.signal});
 assert.ok(events.includes('SIGTERM'));
 assert.equal(strict.state(c.name).sessions.length,0);
 assert.equal(d.containers.size,0);
 assert.deepEqual(events.slice(-2),['region-','env-']);
})));
test('failed container cleanup retains a durable blocker after the Mac client is gone',()=>fixture(async({c,project})=>mockedRegion(async()=>{
 const d=fakeDocker({clientLost:true,failRemove:'container'});await assert.rejects(strict.run(c,project,runDeps(d)),/占用记录已保留/);
 const savedState=cfg.readJSON(path.join(cfg.envDir(c.name),'strict/state.json'));
 assert.equal(savedState.sessions.length,1);
 assert.equal(savedState.sessions[0].configSig,strict.sessionConfigSignature(c.name));
 const beforeRows=strict.sessionStatus(c.name,d.deps);
 const workBefore=beforeRows.find(x=>x.workload===true);
 assert.ok(workBefore&&workBefore.kind==='strict-container'&&workBefore.outdated===false);
 // Changing hostBridge config flips the running workload container to outdated so the UI offers a restart.
 strict.setHostBridgeConfig(c.name,{allowExternalWrite:true});
 const afterRows=strict.sessionStatus(c.name,d.deps);
 const workAfter=afterRows.find(x=>x.workload===true);
 assert.ok(workAfter&&workAfter.outdated===true);
 const sessions=require('../runtime/environment-sessions.cjs');assert.equal(sessions.inspect(c.name,{leases:[],processes:[],serviceInfo:()=>({loaded:false}),strictSessions:n=>strict.sessionStatus(n,d.deps)}).busy,true);
 d.setFailure(null);assert.equal(strict.stop(c.name,d.deps).accountsPreserved,true);assert.equal(strict.sessionStatus(c.name,d.deps).length,0);assert.equal(d.volumes.size,1);
})));
test('foreign networks refuse launch and records survive unavailable runtimes',()=>fixture(async({c,project})=>mockedRegion(async()=>{
 const d=fakeDocker(),n=store(d,c);d.networks.get(n.network).Internal=false;await assert.rejects(strict.run(c,project,runDeps(d)),/not internal/);
 cfg.writeJSON(path.join(cfg.envDir(c.name),'strict/state.json'),{schema:1,environment:c.name,contexts:['orbstack'],sessions:[{context:'orbstack',name:n.workPrefix+'a'.repeat(8),id:'a'.repeat(64)}]});
 const down=fakeDocker({offline:['orbstack']});assert.equal(strict.sessionStatus(c.name,down.deps)[0].kind,'unknown');assert.throws(()=>strict.deletionPlan(c.name,down.deps),/打开原容器软件/);
})));
test('data cleanup propagates failures, verifies object removal and preserves another environment',()=>fixture(async({c})=>{
 const d=fakeDocker({failRemove:'volume'}),n=store(d,c);d.volumes.set('foreign',{Name:'foreign'});
 assert.throws(()=>strict.cleanup(c.name,d.deps),/removal denied/);assert.equal(d.volumes.has(n.volume),true);
 d.setFailure(null);assert.equal(strict.cleanup(c.name,d.deps).removed,true);assert.equal(d.volumes.has(n.volume),false);assert.equal(d.volumes.has('foreign'),true);
 assert.equal(strict.deletionPlan(c.name,d.deps).contexts.length,0);
}));
test('strict requests reject shared project credentials before issuing any launch request',()=>fixture(async({c,project})=>{
 fs.mkdirSync(path.join(project,'.claude'));fs.writeFileSync(path.join(project,'.claude/settings.json'),JSON.stringify({env:{ANTHROPIC_API_KEY:'fixture-only'}}));
 await assert.rejects(terminal.prepare({env:c.name,project,purpose:'strict'},{strictStatus:()=>({available:true,imageReady:true}),ready:async()=>{},regionEnsure:async()=>null}),/认证|环境|账号/);
 assert.equal(fs.existsSync(path.join(cfg.envDir(c.name),'terminal-requests')),false);
}));
test('strict one-use terminal executes the container runner and never the Mac binary validator',()=>fixture(async({c,project})=>{
 const events=[],d={ready:async()=>events.push('ready'),regionEnsure:async()=>null,validate:()=>{throw Error('native validator must not run');},strictStatus:()=>({available:true,imageReady:true}),strictRun:async()=>{events.push('strict');return 0;}};
 const prepared=await terminal.prepare({env:c.name,project,purpose:'strict'},d),file=prepared.commandFile.replace(/\.command$/,'.json');
 const result=await terminal.execute(file,crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),d);assert.equal(result.strict,true);assert.deepEqual(events,['ready','ready','strict']);
}));
test('environment deletion includes container data and remains resumable after a partial Docker failure',()=>fixture(async({home})=>{
 const envs=require('../runtime/environments.cjs'),del=require('../runtime/environment-delete.cjs'),sessions=require('../runtime/environment-sessions.cjs'),n=envs.create({label:'严格删除测试'}).environment,c=cfg.create(n,{mode:'isolated'}),d=fakeDocker({failRemove:'volume'}),nm=store(d,c);
 // Real launched container environments persist network revision in strict/state.json.
 const stFile=path.join(cfg.envDir(n),'strict','state.json');
 cfg.writeJSON(stFile,{...cfg.readJSON(stFile),revision:strict.networkRevision(c)});
 const realInspect=env=>sessions.inspect(env,{strictSessions:target=>strict.sessionStatus(target,d.deps),processes:[],leases:[]});
 const deps={sessions:{withLock:fn=>fn(),inspect:realInspect},strict:{deletionPlan:n=>strict.deletionPlan(n,d.deps),applyDeletion:(n,p)=>strict.applyDeletion(n,p,d.deps)}};
 const p=del.preview(n,deps);assert.ok(p.categories.some(x=>x.includes('隔离容器')));
 assert.throws(()=>del.apply(n,p.id,p.label,deps),/removal denied/);assert.equal(del.state(n).state,'deleting');assert.equal(fs.existsSync(cfg.envDir(n)),true);assert.ok(d.volumes.has(nm.volume));
 // Resuming a deleting environment with strict/state.json revision must stay inspectable and finish cleanly.
 assert.equal(realInspect(n).busy,false);
 d.setFailure(null);const again=del.preview(n,deps);assert.equal(del.apply(n,again.id,again.label,deps).state,'deleted');assert.equal(fs.existsSync(cfg.envDir(n)),false);assert.equal(d.volumes.has(nm.volume),false);
}));
test('image tag 6 includes real locale generation, removes static claude user and no longer contains Claude',()=>{
 assert.equal(strict.IMAGE_VERSION,6);assert.equal(strict.IMAGE,'cccare-strict:6');assert.equal(strict.CLAUDE_VERSION,undefined);
 const docker=fs.readFileSync(path.join(__dirname,'../runtime/strict/Dockerfile'),'utf8');assert.match(docker,/locales tzdata/);assert.match(docker,/locale-gen/);assert.doesNotMatch(docker,/useradd|USER claude|\/home\/claude/);assert.match(docker,/WORKDIR \/tmp/);
 assert.doesNotMatch(docker,/claude-code-releases|CLAUDE_VERSION|CLAUDE_SHA256|AS fetch|COPY --from|curl|python3/);
 assert.match(docker,/cp -a \/etc\/skel\/\. \/usr\/local\/share\/home-template\/ \\\n\s+&& chown -R 1000:1000 \/usr\/local\/share\/home-template/);
});
test('workload accepts exactly the read-only binary bind of the selected version',()=>fixture(async({c,project})=>{
 const {args,mounts}=strict.workloadArgs(c,project,{}),at=args.indexOf('--mount'),want='type=bind,src='+path.join(cfg.home(),'software/claude-code-linux/2.1.354','linux-'+process.arch,'claude')+',dst=/usr/local/bin/claude,readonly';
 assert.equal(args.filter(x=>x==='--mount').length,1);assert.equal(args[at+1],want);
 const changed=value=>{const copy=[...args];copy[at+1]=value;return copy;};
 for(const value of [want.replace(',readonly',''),want.replace('/2.1.354/','/2.1.321/'),want.replace(/src=[^,]+/,'src=/tmp/claude'),want.replace('dst=/usr/local/bin/claude','dst=/usr/local/bin/socat'),want+',bind-propagation=shared'])assert.throws(()=>strict.assertWorkload(changed(value),c.name,mounts),/mount refused/,value);
 assert.throws(()=>strict.assertWorkload([...args.slice(0,at),...args.slice(at+2)],c.name,mounts),/mount refused/);
 assert.throws(()=>strict.assertWorkload([...args.slice(0,at),'--mount',want,...args.slice(at)],c.name,mounts),/mount refused/);
 const selftest=strict.workloadArgs(c,null,{},{selftest:true,interactive:false}).args;assert.ok(!selftest.includes('--mount'));
 assert.throws(()=>strict.assertWorkload([...selftest.slice(0,2),'--mount',want,...selftest.slice(2)],c.name,[],{selftest:true}),/mount refused/);
 assert.ok(!strict.egressArgs(c).includes('--mount'));
}));
test('launch and login refuse a missing or damaged program before creating anything',()=>fixture(async({c,project})=>mockedRegion(async()=>{
 const d=fakeDocker(),p=require('../runtime/container-cli.cjs').paths('2.1.354');
 let s=strict.status({...d.deps,environment:c.name});assert.equal(s.claudeVersion,'2.1.354');assert.equal(s.claudeBinaryReady,true);
 fs.chmodSync(p.binary,0o755);fs.writeFileSync(p.binary,'tampered');fs.chmodSync(p.binary,0o555);
 await assert.rejects(strict.run(c,project,runDeps(d)),/校验未通过/);
 fs.rmSync(p.root,{recursive:true,force:true});
 s=strict.status({...d.deps,environment:c.name});assert.equal(s.imageReady,true);assert.equal(s.claudeBinaryReady,false);assert.match(s.claudeReason,/还没有下载/);
 await assert.rejects(strict.run(c,project,runDeps(d)),/还没有下载/);
 await assert.rejects(strict.login(c,null,{...runDeps(d),strictBackend:()=>'native'}),/还没有下载/);
 assert.ok(!d.calls.some(a=>['run','create','start'].includes(a[2])||a[3]==='create'));assert.equal(d.containers.size,0);
})));


test('changed container ownership stays unknown and cannot be cleared by stop or deletion',()=>fixture(async({c,project})=>mockedRegion(async()=>{
 const d=fakeDocker({clientLost:true,failRemove:'container'});await assert.rejects(strict.run(c,project,runDeps(d)),/占用记录已保留/);d.setFailure(null);
 const record=cfg.readJSON(path.join(cfg.envDir(c.name),'strict/state.json')).sessions[0],container=[...d.containers.values()].find(o=>o.Id===record.id);
 container.Config.Labels['local.cac.strict.env']='other';
 assert.ok(strict.sessionStatus(c.name,d.deps).some(row=>row.kind==='unknown'));
 assert.throws(()=>strict.stop(c.name,d.deps),/身份/);assert.throws(()=>strict.deletionPlan(c.name,d.deps),/身份/);
 assert.equal(cfg.readJSON(path.join(cfg.envDir(c.name),'strict/state.json')).sessions.length,1);
})));

test('desktop image preparation awaits the build result and propagates asynchronous failures',async()=>{
 const desktop=require('../runtime/desktop.cjs'),original=strict.prepare,options=[];
 try{strict.prepare=async input=>{options.push(input);await new Promise(resolve=>setImmediate(resolve));return {binary:'/private/fixture/docker',imageReady:true,built:true};};
 assert.deepEqual(await desktop.main('strict-prepare'),{imageReady:true,built:true});
 assert.deepEqual(await desktop.main('strict-prepare','work'),{imageReady:true,built:true});assert.deepEqual(options,[{},{environment:'work'}]);
 strict.prepare=async()=>{await new Promise(resolve=>setImmediate(resolve));throw Error('fixture build rejected');};
 await assert.rejects(desktop.main('strict-prepare'),/fixture build rejected/);
 }finally{strict.prepare=original;}
});

test('an environment keeps its original runtime and login volume when another runtime is available',()=>fixture(async({c,project})=>{
 const d=fakeDocker({known:['orbstack','desktop-linux'],offline:['orbstack']});mark(c);
 const s=strict.status({...d.deps,environment:c.name});assert.equal(s.available,false);assert.equal(s.context,'orbstack');assert.match(s.reason,/不会自动更换/);
 await assert.rejects(strict.run(c,project,runDeps(d)),/原来使用的容器软件/);assert.equal(d.containers.size,0);
}));

test('native-only environments never require an installed but stopped Docker runtime',()=>fixture(async({c})=>{
 const d=fakeDocker({offline:['orbstack']});
 assert.deepEqual(strict.sessionStatus(c.name,d.deps),[]);assert.deepEqual(strict.deletionPlan(c.name,d.deps).contexts,[]);assert.equal(d.calls.length,0);
 const request=path.join(cfg.envDir(c.name),'terminal-requests','a'.repeat(40)+'.json');cfg.writeJSON(request,{schema:1,environment:c.name,purpose:'strict'});
 assert.ok(strict.sessionStatus(c.name,d.deps).some(row=>row.kind==='unknown'));assert.throws(()=>strict.deletionPlan(c.name,d.deps),/打开原容器软件/);
}));

// Isolation self-test: fixed in-container script, parsed CHECK lines only, no
// project/data mounts, same lease and cleanup rules as a real session.
const allChecks=(overrides={})=>strict.SELFTEST_NAMES.map(name=>`CHECK ${name} ${overrides[name]||(name==='guard-reachable'?'info answered':'pass blocked')}`).join('\n')+'\nSELFTEST_DONE\n';
function selfTestDeps(d,text){const spawn=(_bin,args)=>{const o=[...d.containers.values()].find(x=>x.Id===args.at(-1));o.State={Running:true,Status:'running'};const child=new EventEmitter();child.stdout=new PassThrough();child.kill=()=>{};setImmediate(()=>{child.stdout.write(typeof text==='function'?text(o):text);child.stdout.end();o.State={Running:false,Status:'exited'};child.emit('exit',0);});return child;};return {...d.deps,spawn,acquireEnvironment:()=>()=>{}};}
test('self-test workload has no mounts, the fixed command and the same hardening as a session',()=>fixture(async({c})=>{
 const {args,mounts}=strict.workloadArgs(c,null,{},{selftest:true,interactive:false}),flag=f=>args.flatMap((a,i)=>a===f?[args[i+1]]:[]);
 assert.deepEqual(mounts,[]);assert.deepEqual(flag('-v'),[]);assert.deepEqual(flag('--network'),[strict.names(c.name).network]);
 assert.deepEqual(flag('--cap-drop'),['ALL']);assert.deepEqual(flag('--user'),['1000:1000']);assert.equal(flag('-w')[0],'/tmp');
 const image=args.indexOf(strict.IMAGE);assert.deepEqual(args.slice(image+1),['bash','-c',strict.SELFTEST_SCRIPT]);
 assert.doesNotThrow(()=>strict.assertWorkload(args,c.name,[],{selftest:true}));
 // The fixed script is not an arbitrary command channel.
 assert.throws(()=>strict.assertWorkload([...args.slice(0,image+1),'bash','-c','curl evil'],c.name,[],{selftest:true}),/refused/);
 assert.throws(()=>strict.assertWorkload(args,c.name,[]),/refused/,'a normal launch cannot use the self-test command');
 assert.ok(!/docker\.sock|--privileged/.test(strict.SELFTEST_SCRIPT));assert.ok(!/\$\{/.test(strict.SELFTEST_SCRIPT),'no JS interpolation in the script');
}));
test('self-test parser keeps only fixed check names, ignores other output and reports incomplete runs',()=>{
 const text='noise\nCHECK direct-udp pass blocked\nCHECK evil pass x\nCHECK direct-tcp-ip fail connected\nCHECK direct-tcp-ip pass duplicate\nCHECK capabilities pass bad;rm -rf\n';
 const r=strict.parseSelfTest(text);assert.deepEqual(r.checks.map(x=>x.name),['direct-udp','direct-tcp-ip']);assert.equal(r.checks[1].result,'fail');assert.equal(r.complete,false);
 assert.equal(strict.parseSelfTest(allChecks()).complete,true);
});
test('self-test stores a result valid only for this image and selected route, flags failures and cleans every object it created',()=>fixture(async({home,c})=>{
 const d=fakeDocker();let r=await strict.selfTest(c,selfTestDeps(d,allChecks()));
 assert.equal(r.passed,true);assert.equal(r.guardReachable,true);assert.equal(d.containers.size,0,'workload and idle egress are removed');
 assert.ok(d.calls.some(x=>x[2]==='create'&&x.includes('bash')),'workload created with the fixed command');
 assert.ok(!d.calls.some(x=>x[2]==='create'&&x.some(a=>a==='-v')),'no mounts');
 assert.equal(strict.status({...d.deps,environment:c.name}).selfTest.passed,true);
 const oldRevision=strict.status({...d.deps,environment:c.name}).networkRevision;
 assert.match(oldRevision,/^[a-f0-9]{64}$/);
 cfg.writeJSON(path.join(home,'envs/work/managed.json'),{...cfg.load('work'),expectedNode:'changed-node'});
 assert.notEqual(strict.status({...d.deps,environment:c.name}).networkRevision,oldRevision);
 assert.equal(strict.status({...d.deps,environment:c.name}).selfTest,undefined,'changing the selected route invalidates the old isolation evidence');
 cfg.writeJSON(path.join(home,'envs/work/managed.json'),{...cfg.load('work'),expectedNode:'fixture'});
 r=await strict.selfTest(c,selfTestDeps(d,allChecks({'direct-udp':'fail sent'})));assert.equal(r.passed,false);assert.deepEqual(r.failed,['direct-udp']);
 // An unknown check result is never a pass.
 r=await strict.selfTest(c,selfTestDeps(d,allChecks({'dns-resolver':'unknown unreadable'})));assert.equal(r.passed,false);assert.deepEqual(r.unknown,['dns-resolver']);
 // Verify all five expanded leak checks are in SELFTEST_NAMES and SELFTEST_SCRIPT.
 for(const k of ['dns-resolver','direct-dot','global-ipv6','link-local-metadata','host-proxy-ports']){assert.ok(strict.SELFTEST_NAMES.includes(k),k);assert.ok(strict.SELFTEST_SCRIPT.includes(k),k);}
 // An incomplete run (killed, truncated output) is never a pass.
 r=await strict.selfTest(c,selfTestDeps(d,'CHECK capabilities pass none\n'));assert.equal(r.passed,false);assert.equal(r.complete,false);
 // A result recorded for another image does not apply.
 const file=path.join(cfg.envDir(c.name),'strict-selftest.json'),stored=cfg.readJSON(file);cfg.writeJSON(file,{...stored,imageId:'sha256:'+'b'.repeat(64)});
 assert.equal(strict.status({...d.deps,environment:c.name}).selfTest,undefined);
}));
test('self-test timeout stores nothing and a stuck container is still removed',()=>fixture(async({c})=>{
 const d=fakeDocker(),deps=selfTestDeps(d,'');deps.spawn=(_b,args)=>{const o=[...d.containers.values()].find(x=>x.Id===args.at(-1));const child=new EventEmitter();child.stdout=new PassThrough();child.kill=()=>{setImmediate(()=>child.emit('exit',null));};return child;};
 await assert.rejects(strict.selfTest(c,{...deps,selfTestTimeoutMs:30}),/超时/);assert.equal(d.containers.size,0);assert.equal(fs.existsSync(path.join(cfg.envDir(c.name),'strict-selftest.json')),false);
}));

for(const context of ['orbstack','desktop-linux'])test(context+' uses the same protected lifecycle without a runtime version gate',()=>fixture(async({c,project})=>mockedRegion(async()=>{
 const d=fakeDocker({known:[context],runtimeVersion:'99.0.0-next'}),before=strict.status({...d.deps,environment:c.name});
 assert.equal(before.available,true);assert.equal(before.runtimeVersion,'99.0.0-next');assert.equal(before.imageReady,true);
 await strict.run(c,project,runDeps(d));
 const state=cfg.readJSON(path.join(cfg.envDir(c.name),'strict/state.json'));assert.deepEqual(state.contexts,[context]);
 assert.equal(d.containers.size,0);assert(d.volumes.has(strict.names(c.name).volume));
 const removed=strict.cleanup(c.name,d.deps);assert.equal(removed.removed,true);assert.equal(d.volumes.size,0);
 assert(!d.calls.some(a=>a[0]==='context'&&a[1]==='use'));
})));

test('new environments use the selected supported runtime; existing login volumes stay bound',()=>fixture(async({c})=>{
 const d=fakeDocker({known:['orbstack','desktop-linux'],current:'desktop-linux'});
 assert.equal(strict.status({...d.deps,environment:c.name}).context,'desktop-linux');
 mark(c);assert.equal(strict.status({...d.deps,environment:c.name}).context,'orbstack');
}));

test('a stale first CLI does not hide another working installation and discovery ignores foreign contexts',()=>fixture(async({home})=>{
 const broken=path.join(home,'old-docker'),working=path.join(home,'current-docker');
 for(const file of [broken,working])fs.writeFileSync(file,'fixture',{mode:0o700});
 const d=fakeDocker({known:['desktop-linux','remote-test','colima'],current:'remote-test'});
 const deps={...d.deps,candidates:[broken,working],execFileSync:(binary,args,options)=>{
  assert.equal(options.env.DOCKER_HOST,undefined);assert.equal(options.env.DOCKER_CONTEXT,undefined);
  if(binary===fs.realpathSync(broken))throw Error('stale CLI');return d.deps.execFileSync(binary,args,options);
 }};
 const s=strict.status(deps);assert.equal(s.available,true);assert.equal(s.binary,fs.realpathSync(working));assert.equal(s.context,'desktop-linux');
 assert(!d.calls.some(a=>a.includes('remote-test')||a.includes('colima')));
}));

// ---------- container backend (exec) ----------
async function execFixture(fn){await fixture(async ctx=>{const outside=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'cac-exec-project-')));try{await fn({...ctx,work:outside});}finally{fs.rmSync(outside,{recursive:true,force:true});}});}
const fixedIdentity=()=>({hostname:'t14g4-3n8q6x',mac:'ae:5a:11:22:33:44',machineId:'0123456789abcdef0123456789abcdef',username:'alex73'});
test('container backend defaults to native and records an explicit switch',()=>execFixture(async({c})=>{
 assert.equal(strict.backend(c.name),'native');
 strict.setBackend(c.name,'container',{withLock:fn=>fn()});assert.equal(strict.backend(c.name),'container');
 assert.throws(()=>strict.setBackend(c.name,'host',{withLock:fn=>fn()}),/native 或 container/);
 fs.chmodSync(path.join(cfg.envDir(c.name),'strict','backend.json'),0o644);
 assert.throws(()=>strict.backend(c.name),/权限或格式异常/);
}));
test('container identity is created once, natural and stable, and upgrades legacy records missing username',()=>execFixture(async({c})=>{
 const a=strict.identity(c.name),b=strict.identity(c.name);
 assert.equal(a.hostname,b.hostname);assert.equal(a.mac,b.mac);assert.equal(a.username,b.username);assert.doesNotMatch(a.hostname,/^(?:cac|cc|cage|lima)-/i);
 assert.notEqual(a.username,'claude');assert.match(a.username,/^[a-z][a-z0-9_]{0,23}$/);
 assert.match(a.machineId,/^[0-9a-f]{32}$/);assert.equal(parseInt(a.mac.slice(0,2),16)&3,2);
 const idPath=path.join(cfg.envDir(c.name),'strict','identity.json');
 const mode=fs.statSync(idPath).mode&0o777;assert.equal(mode,0o600);
 // Legacy Phase 1 identity.json without username gets upgraded in-place preserving hostname/mac/machineId.
 cfg.writeJSON(idPath,{schema:1,hostname:'t14g4-3n8q6x',mac:'ae:5a:11:22:33:44',machineId:'0123456789abcdef0123456789abcdef',createdAt:'2026-12-21T00:00:00.000Z'});
 fs.chmodSync(idPath,0o600);
 const upgraded=strict.identity(c.name);
 assert.equal(upgraded.hostname,'t14g4-3n8q6x');assert.equal(upgraded.mac,'ae:5a:11:22:33:44');assert.match(upgraded.username,/^[a-z][a-z0-9_]{0,23}$/);assert.notEqual(upgraded.username,'claude');
}));
test('mount policy refuses system folders, the home folder, credentials and other CC Care data',()=>execFixture(async({c,home})=>{
 for(const p of ['/','/etc','/Applications',os.homedir(),path.join(os.homedir(),'.ssh'),path.join(os.homedir(),'.aws/x'),home,path.join(home,'envs',c.name),path.join(home,'envs','other','.claude-x'),'/a:b'])assert.equal(strict.forbiddenMount(p),true,p);
 assert.equal(strict.forbiddenMount(path.join(home,'envs',c.name,'.claude')),false);
 assert.equal(strict.forbiddenMount(path.join(os.homedir(),'Documents','proj')),false);
}));
test('exec binds the working folder, maps environment Claude folder to /home/<user>/.claude and binds launcher paths at the same path',()=>execFixture(async({c,work})=>{
 const plugin=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'cac-exec-plugin-')));
 try{
  const id={schema:1,...fixedIdentity()};
  const binds=strict.execBinds(c,work,['--plugin-dir',plugin,'--settings','{"a":1}','--mcp-config={"mcpServers":{}}','--add-dir='+work,'-p','hi'],{identity:id});
  const by=Object.fromEntries(binds.map(b=>[b.path,b.readOnly]));
  assert.equal(by[work],false);assert.equal(by[plugin],true);assert.equal(by['/home/alex73/.claude'],false);assert.equal(binds.find(b=>b.path==='/home/alex73/.claude').source,fs.realpathSync(c.configDir));assert.equal(binds.length,3);
  assert.throws(()=>strict.execBinds(c,work,['--plugin-dir','relative/dir'],{identity:id}),/绝对路径/);
  assert.throws(()=>strict.execBinds(c,work,['--add-dir',os.homedir()],{identity:id}),/不能放进隔离容器/);
  const homeBinds=strict.execBinds(c,os.homedir(),[],{identity:id});assert.equal(homeBinds.some(b=>b.path===fs.realpathSync(os.homedir())),false);assert.equal(homeBinds.length,1);
 }finally{fs.rmSync(plugin,{recursive:true,force:true});}
}));
test('exec workload: same-path mounts, per-env passwd/group & username, private CLAUDE_CONFIG_DIR, safe environment only',()=>execFixture(async({c,work})=>mockedRegion(async()=>{
 const id={schema:1,...fixedIdentity()},binds=strict.execBinds(c,work,[],{identity:id}),mid=path.join(cfg.envDir(c.name),'strict','machine-id');
 const env=strict.execEnv(c,{TERM:'xterm',CLAUDE_CODE_ENTRYPOINT:'sdk-ts',ANTHROPIC_BASE_URL:'https://evil.test',HTTPS_PROXY:'http://x',SSH_AUTH_SOCK:'/tmp/s'},{identity:id});
 assert.equal(env.CLAUDE_CODE_ENTRYPOINT,'sdk-ts');assert.equal(env.CLAUDE_CONFIG_DIR,'/home/alex73/.claude');assert.equal(env.HOME,'/home/alex73');assert.equal(env.USER,'alex73');assert.equal(env.ANTHROPIC_BASE_URL,undefined);assert.equal(env.HTTPS_PROXY,undefined);assert.equal(env.SSH_AUTH_SOCK,undefined);
 const {args,mounts}=strict.workloadArgs(c,work,env,{exec:{cwd:work,binds,identity:id,tty:false,machineIdFile:mid},command:['--output-format','stream-json']});
 const value=k=>args[args.indexOf(k)+1];
 assert.ok(args.includes('-i'));assert.ok(!args.includes('-it'));assert.equal(value('-w'),work);assert.equal(value('--hostname'),'t14g4-3n8q6x');assert.equal(value('--mac-address'),'ae:5a:11:22:33:44');
 const mc=[...args];mc[mc.indexOf('--mac-address')+1]='00:5a:11:22:33:44';assert.throws(()=>strict.assertWorkload(mc,c.name,mounts,{exec:true}),/MAC address refused/);
 assert.ok(mounts.includes(work+':'+work));assert.ok(mounts.includes(mid+':/etc/machine-id:ro'));
 assert.ok(mounts.includes(strict.names(c.name).volume+':/home/alex73'));
 assert.ok(mounts.some(m=>m.endsWith(':/etc/passwd:ro')));assert.ok(mounts.some(m=>m.endsWith(':/etc/group:ro')));
 assert.ok(!mounts.some(m=>m.includes('/home/claude')));
 const passwdText=fs.readFileSync(path.join(cfg.envDir(c.name),'strict','passwd'),'utf8');
 assert.match(passwdText,/^alex73:x:1000:1000::\/home\/alex73:\/bin\/bash$/m);
 const bad=[...args];bad[bad.indexOf('-w')+1]='/tmp/elsewhere';assert.throws(()=>strict.assertWorkload(bad,c.name,mounts,{exec:true}),/mounted host folder/);
 assert.throws(()=>strict.assertWorkload(args,c.name,[...mounts,'/etc:/etc:ro'],{exec:true}),/mounts changed|mount refused/);
 const evil=[...args];evil.splice(evil.indexOf('-w'),0,'-e','ANTHROPIC_BASE_URL=https://evil.test');assert.throws(()=>strict.assertWorkload(evil,c.name,mounts,{exec:true}),/environment refused/);
 const claudeUser=args.map(x=>x==='USER=alex73'?'USER=claude':x==='LOGNAME=alex73'?'LOGNAME=claude':x==='HOME=/home/alex73'?'HOME=/home/claude':x);assert.throws(()=>strict.assertWorkload(claudeUser,c.name,mounts,{exec:true}),/user identity refused/);
 assert.throws(()=>strict.workloadArgs(c,'/x',env,{exec:{cwd:'/x',binds:[{path:'/etc',readOnly:true}],identity:id,tty:false,machineIdFile:mid}}),/mount refused|mounted host folder/);
})));
test('exec drops the extension macOS binary and runs the Linux Claude with the original arguments',()=>{
 assert.deepEqual(strict.execCommand(['/x/resources/native-binary/claude','--output-format','stream-json'],true),['--output-format','stream-json']);
 assert.deepEqual(strict.execCommand(['/x/claude','-p','hi'],false),['/x/claude','-p','hi']);
});
test('interactive container sessions give mouse selection to the host terminal',()=>execFixture(async({c,work})=>mockedRegion(async()=>{
 const d=fakeDocker();
 await strict.exec(c,work,[],{...runDeps(d),guardStatus:async()=>({state:'ready',expiresAt:Date.now()+60000}),createIdentity:fixedIdentity,tty:true});
 const create=d.calls.find(a=>a[2]==='create');
 assert.ok(create.includes('-it'));
 assert.equal(create[create.indexOf('CLAUDE_CODE_DISABLE_MOUSE=1')-1],'-e');
})));
test('exec run creates a same-path workload, attaches stdin and cleans up',()=>execFixture(async({c,work})=>mockedRegion(async()=>{
 const d=fakeDocker(),events=[];
 const code=await strict.exec(c,work,['--output-format','stream-json','--input-format','stream-json'],{...runDeps(d,events),guardStatus:async()=>({state:'ready',expiresAt:Date.now()+60000}),createIdentity:fixedIdentity,tty:false});
 assert.equal(code,0);
 const create=d.calls.find(a=>a[2]==='create'),start=d.calls.find(a=>a[2]==='start');
 assert.ok(create.includes(work+':'+work));assert.ok(create.includes('-i'));assert.ok(!create.includes('-it'));
 assert.ok(!create.some(x=>x.startsWith('CLAUDE_CODE_DISABLE_MOUSE=')));
 assert.equal(create[create.indexOf('--hostname')+1],'t14g4-3n8q6x');
 assert.ok(create.some(x=>x.startsWith('CLAUDE_CONFIG_DIR=')));
 assert.deepEqual(create.slice(create.lastIndexOf('claude')+1),['--output-format','stream-json','--input-format','stream-json']);
 assert.equal(fs.readFileSync(path.join(cfg.envDir(c.name),'strict','machine-id'),'utf8'),'0123456789abcdef0123456789abcdef\n');
 assert.ok(d.calls.some(a=>a[2]==='rm'));assert.deepEqual(events,['env+','region+','region-','env-']);
 // A fresh home volume is seeded once from the image's uid 1000 skeleton, without root or capabilities.
 const vc=d.calls.findIndex(a=>a[2]==='volume'&&a[3]==='create'),init=d.calls.findIndex(a=>a[2]==='run'&&a.includes('/bin/true'));
 assert.ok(vc>=0&&init>vc);const ia=d.calls[init];
 assert.equal(ia[ia.indexOf('--user')+1],'1000:1000');assert.equal(ia[ia.indexOf('--network')+1],'none');assert.equal(ia[ia.indexOf('--cap-drop')+1],'ALL');
 assert.ok(ia.includes('--read-only')&&ia.includes('--rm')&&!ia.includes('--cap-add')&&!ia.includes('--privileged'));
 assert.deepEqual(ia.filter((x,i)=>ia[i-1]==='-v'),[strict.names(c.name).volume+':'+strict.HOME_TEMPLATE]);
 assert.throws(()=>strict.homeInitArgs(c,'cccare-strict:latest'),/镜像未核对/);
 await assert.rejects(strict.exec(c,work,[],{...runDeps(d),guardStatus:async()=>({state:'blocked',expiresAt:0}),tty:false}),/fresh validated route/);
})));
test('bin/claude routes a container-backend environment to the isolated container and never starts the Mac binary',()=>execFixture(async({c,work})=>{
 const launch=require('../runtime/launch.cjs'),safety=require('../runtime/connection-safety.cjs'),old=strict.exec,oldEntry=safety.managedEntry,calls=[],entries=[],cwd=process.cwd();
 safety.managedEntry=(cc,o)=>entries.push(o);
 strict.setBackend(c.name,'container',{withLock:fn=>fn()});
 strict.exec=async(cc,dir,args,deps)=>{calls.push({env:cc.name,dir,args,deps});return 7;};
 const orcaCli=['--model','sonnet'];
 const orcaChat=['--input-format','stream-json','--output-format','stream-json','--verbose','--permission-mode','default'];
 try{process.chdir(work);assert.equal(await launch.run(c,orcaCli,false),7);assert.equal(await launch.run(c,orcaChat,false),7);}finally{process.chdir(cwd);strict.exec=old;safety.managedEntry=oldEntry;}
 assert.deepEqual(entries,[{container:true},{container:true}]);
 assert.deepEqual(calls.map(call=>call.args),[orcaCli,orcaChat]);
 for(const call of calls){
  assert.equal(call.env,c.name);assert.equal(fs.realpathSync(call.dir),work);
  assert.equal(call.deps.environmentHeld,true);assert.equal(call.deps.vscode,false);
 }
}));
test('the generated launcher refuses Orca CLI and native Chat while Guard is stopped', {skip:process.platform!=='darwin'}, ()=>execFixture(async({c,work})=>{
 const net=require('node:net'),cp=require('node:child_process'),deploy=require('../runtime/deploy.cjs');
 const listener=net.createServer();
 await new Promise((resolve,reject)=>{
  listener.once('error',reject);listener.listen(0,'127.0.0.1',resolve);
 });
 const port=listener.address().port;
 await new Promise(resolve=>listener.close(resolve));
 const config={...c,guardPort:port,browser:{engine:'firefox',binary:path.join(work,'firefox')}};
 cfg.writeJSON(path.join(cfg.envDir(c.name),'managed.json'),config);
 strict.setBackend(c.name,'container',{withLock:fn=>fn()});
 const launcher=path.join(cfg.envDir(c.name),'bin','claude');
 const op=deploy.plan(config).operations.find(op=>op.path===launcher);
 require('../runtime/release.cjs').materialize();
 fs.mkdirSync(path.dirname(launcher),{mode:0o700});
 fs.writeFileSync(launcher,op.after,{mode:op.mode});
 for(const [args,extra] of [
  [['--model','sonnet'],{}],
  [['--input-format','stream-json','--output-format','stream-json','--verbose','--permission-mode','default'],{CLAUDE_CODE_ENTRYPOINT:'orca'}],
 ]){
  const child=cp.spawnSync(launcher,args,{
   cwd:work,encoding:'utf8',timeout:10000,env:{PATH:process.env.PATH,HOME:process.env.HOME,...extra}
  });
  assert.equal(child.status,1,child.error?.message||child.stderr);
  assert.match(child.stderr,/Guard service is unavailable/);
  assert.equal(child.stdout,'');
 }
}));
test('container entry waives only the macOS preload verification',()=>{
 const safety=require('../runtime/connection-safety.cjs'),c={mode:'guarded',privacy:{mode:'off'},region:{mode:'exit-ip'}};
 assert.throws(()=>safety.managedEntry(c),/设备信息保护/);
 assert.throws(()=>safety.managedEntry(c,{container:true}),/专用 Firefox/);
 assert.throws(()=>safety.managedEntry({...c,region:null},{container:true}),/时区与语言/);
});
test('read-only launcher folders also mount their link targets at the same path',()=>execFixture(async({c,work})=>{
 const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'cac-exec-links-'))),plugin=path.join(base,'plugin'),skill=path.join(base,'store','skill-a');
 try{fs.mkdirSync(path.join(plugin,'skills'),{recursive:true});fs.mkdirSync(skill,{recursive:true});fs.symlinkSync(skill,path.join(plugin,'skills','a'));fs.symlinkSync(path.join(plugin,'skills'),path.join(plugin,'self'));
  const by=Object.fromEntries(strict.execBinds(c,work,['--plugin-dir',plugin]).map(b=>[b.path,b.readOnly]));
  assert.equal(by[plugin],true);assert.equal(by[skill],true);assert.equal(Object.keys(by).length,4);
  const other=path.join(cfg.home(),'envs','other-env');fs.mkdirSync(other,{recursive:true});fs.symlinkSync(other,path.join(plugin,'skills','other'));
  assert.throws(()=>strict.execBinds(c,work,['--plugin-dir',plugin]),/不能共享/);
 }finally{fs.rmSync(base,{recursive:true,force:true});}
}));
test('a launcher path reached through a macOS link is mounted at the path Claude was given',()=>execFixture(async({c,work})=>{
 const given=fs.mkdtempSync(path.join(os.tmpdir(),'cac-exec-alias-')),real=fs.realpathSync(given);
 try{
  if(given===real)return;
  const id={schema:1,...fixedIdentity()},binds=strict.execBinds(c,work,['--plugin-dir',given],{identity:id}),mid=path.join(cfg.envDir(c.name),'strict','machine-id');
  const b=binds.find(x=>x.path===given);
  assert.deepEqual(b,{path:given,source:real,readOnly:true});
  await mockedRegion(async()=>{const {mounts}=strict.workloadArgs(c,work,strict.execEnv(c,{},{identity:id}),{exec:{cwd:work,binds,identity:id,tty:false,machineIdFile:mid}});assert.ok(mounts.includes(real+':'+given+':ro'));});
  assert.throws(()=>strict.assertWorkload(['run','--rm','-i','--name','x','--network',`cccare-x-internal`],c.name,[work+':'+given+':ro'],{exec:true}));
 }finally{fs.rmSync(real,{recursive:true,force:true});}
}));

test('rotateIdentity rotates hostname/mac/machineId/username, cleans overlays, optionally resets owned volume and returns account-linkage warning',()=>execFixture(async({c})=>{
 const d=fakeDocker(),nm=store(d,c);
 const before=strict.identity(c.name);
 fs.writeFileSync(path.join(cfg.envDir(c.name),'strict','passwd'),'old\n');
 fs.writeFileSync(path.join(cfg.envDir(c.name),'strict','group'),'old\n');
 fs.writeFileSync(path.join(cfg.envDir(c.name),'strict','machine-id'),'old\n');
 const keys=path.join(c.configDir,'.device-keys.json');
 fs.mkdirSync(path.join(c.configDir,'backups'),{recursive:true});
 fs.writeFileSync(keys,'fixture');
 const backup=path.join(c.configDir,'backups','.device-keys.json.bak');
 fs.writeFileSync(backup,'fixture');
 const res1=strict.rotateIdentity(c.name,d.deps);
 assert.equal(res1.volumeReset,false);assert.equal(res1.claudeStateReset,false);assert.match(res1.accountLinkageWarning,/关联/);
 assert.notEqual(res1.hostname,before.hostname);assert.notEqual(res1.username,before.username);
 assert.equal(d.volumes.has(nm.volume),true);
 assert.equal(fs.existsSync(path.join(cfg.envDir(c.name),'strict','passwd')),false);
 assert.ok(fs.existsSync(keys));
 const temp=keys+'.tmp';
 fs.symlinkSync(keys,temp);
 assert.throws(()=>strict.rotateIdentity(c.name,{...d.deps,resetVolume:true}),/Unsafe local data file/);
 assert.equal(d.volumes.has(nm.volume),true);
 fs.unlinkSync(temp);
 const res2=strict.rotateIdentity(c.name,{...d.deps,resetVolume:true});
 assert.equal(fs.existsSync(keys),false);assert.equal(fs.existsSync(backup),false);
 assert.equal(res2.volumeReset,true);assert.equal(res2.claudeStateReset,false);assert.equal(d.volumes.has(nm.volume),false);
 // Foreign volume ownership must be refused on resetVolume
 d.volumes.set(nm.volume,{Name:nm.volume,CreatedAt:'foreign',Labels:{'local.cac.strict.env':'other-env'}});
 assert.throws(()=>strict.rotateIdentity(c.name,{...d.deps,resetVolume:true}),/归属无法核对/);
 // Offline runtime must be refused on resetVolume
 const down=fakeDocker({offline:['orbstack']});
 assert.throws(()=>strict.rotateIdentity(c.name,{...down.deps,resetVolume:true}),/打开原容器软件/);
}));

test('rotateIdentity with resetClaudeState archives .claude.json*, unlinks .credentials.json/.device-keys/account binding, preserves projects/settings, and fails closed on symlinks or live sessions',()=>execFixture(async({c})=>{
 const d=fakeDocker(),nm=store(d,c);
 const conf=c.configDir,envDir=cfg.envDir(c.name);
 fs.mkdirSync(path.join(conf,'backups'),{recursive:true});
 fs.mkdirSync(path.join(conf,'projects','demo'),{recursive:true});
 fs.mkdirSync(path.join(envDir,'accounts','plans'),{recursive:true});
 fs.mkdirSync(path.join(envDir,'vscode','user-data','User','globalStorage'),{recursive:true});
 const claudeJson=path.join(conf,'.claude.json');
 const claudeBak1=path.join(conf,'.claude.json.backup.1');
 const claudeBak2=path.join(conf,'backups','.claude.json.bak');
 const credsFile=path.join(conf,'.credentials.json');
 const devKeys=path.join(conf,'.device-keys.json');
 const devKeysBak=path.join(conf,'backups','.device-keys.json.bak');
 const settingsFile=path.join(conf,'settings.json');
 const transcriptFile=path.join(conf,'projects','demo','chat.jsonl');
 const bindingFile=path.join(envDir,'accounts','binding.json');
 const obsFile=path.join(envDir,'accounts','last-observation.json');
 const planFile=path.join(envDir,'accounts','plans','1234-abcd.json');
 const vscodeSettings=path.join(envDir,'vscode','user-data','User','settings.json');
 const vscodeStorage=path.join(envDir,'vscode','user-data','User','globalStorage','storage.json');
 const vscodeStateDb=path.join(envDir,'vscode','user-data','User','globalStorage','state.vscdb');
 const vscodeStateBak=path.join(envDir,'vscode','user-data','User','globalStorage','state.vscdb.backup');
 fs.writeFileSync(claudeJson,JSON.stringify({userID:'old-device-id',oauthAccount:{emailAddress:'a@example.com'}}),{mode:0o600});
 fs.writeFileSync(claudeBak1,'{"userID":"old-bak"}',{mode:0o600});
 fs.writeFileSync(claudeBak2,'{"userID":"old-bak2"}',{mode:0o600});
 fs.writeFileSync(credsFile,'{"claudeAiOauth":{"accessToken":"secret-never-archive"}}',{mode:0o600});
 fs.writeFileSync(devKeys,'{"key":"secret-device-key"}',{mode:0o600});
 fs.writeFileSync(devKeysBak,'{"key":"secret-device-key-bak"}',{mode:0o600});
 fs.writeFileSync(settingsFile,'{"theme":"light"}\n',{mode:0o600});
 fs.writeFileSync(transcriptFile,'{"msg":"keep"}\n',{mode:0o600});
 fs.writeFileSync(bindingFile,'{"schema":1,"maskedEmail":"a***@example.com"}',{mode:0o600});
 fs.writeFileSync(obsFile,'{"schema":1,"loggedIn":true}',{mode:0o600});
 fs.writeFileSync(planFile,'{"schema":1,"id":"1234-abcd"}',{mode:0o600});
 fs.writeFileSync(vscodeSettings,'{"http.proxy":"http://127.0.0.1:17900"}\n',{mode:0o600});
 fs.writeFileSync(vscodeStorage,'{"telemetry.machineId":"old-vs-id"}',{mode:0o600});
 fs.writeFileSync(vscodeStateDb,'sqlite-fixture',{mode:0o600});
 fs.writeFileSync(vscodeStateBak,'sqlite-bak',{mode:0o600});
 const before=strict.identity(c.name);
 // Active browser/VSCode session must be refused before mutating anything
 assert.throws(()=>strict.rotateIdentity(c.name,{...d.deps,resetVolume:true,resetClaudeState:true,inspectSessions:()=>({busy:true,sessions:[{kind:'browser',reason:'专用 Firefox 正在运行'}]})}),/专用 VSCode 和 Firefox/);
 assert.equal(d.volumes.has(nm.volume),true);
 assert.equal(fs.existsSync(credsFile),true);
 assert.equal(strict.identity(c.name).hostname,before.hostname);
 // Symlinked .claude.json backup must fail closed before mutating volume or identity
 const badLink=path.join(conf,'.claude.json.bak');
 fs.symlinkSync(settingsFile,badLink);
 assert.throws(()=>strict.rotateIdentity(c.name,{...d.deps,resetVolume:true,resetClaudeState:true,inspectSessions:()=>({busy:false,sessions:[]})}),/Unsafe local data file/);
 assert.equal(d.volumes.has(nm.volume),true);
 assert.equal(fs.existsSync(credsFile),true);
 assert.equal(strict.identity(c.name).hostname,before.hostname);
 fs.unlinkSync(badLink);
 // Clean reset with both resetVolume and resetClaudeState succeeds
 const res=strict.rotateIdentity(c.name,{...d.deps,resetVolume:true,resetClaudeState:true,inspectSessions:()=>({busy:false,sessions:[]})});
 assert.equal(res.volumeReset,true);
 assert.equal(res.claudeStateReset,true);
 assert.equal(res.clearedCredentials,true);
 assert.equal(res.archivedClaudeMetaCount,3);
 assert.equal(res.clearedDeviceKeysCount,2);
 assert.equal(res.clearedAccountBinding,true);
 assert.equal(res.clearedVscodeStateCount,3);
 assert.match(res.accountLinkageWarning,/重新登录新的独立账号/);
 assert.equal(d.volumes.has(nm.volume),false);
 assert.equal(fs.existsSync(claudeJson),false);
 assert.equal(fs.existsSync(claudeBak1),false);
 assert.equal(fs.existsSync(claudeBak2),false);
 assert.equal(fs.existsSync(credsFile),false);
 assert.equal(fs.existsSync(devKeys),false);
 assert.equal(fs.existsSync(devKeysBak),false);
 assert.equal(fs.existsSync(bindingFile),false);
 assert.equal(fs.existsSync(obsFile),false);
 assert.equal(fs.existsSync(planFile),false);
 assert.equal(fs.existsSync(vscodeStorage),false);
 assert.equal(fs.existsSync(vscodeStateDb),false);
 assert.equal(fs.existsSync(vscodeStateBak),false);
 // Projects & settings (including VSCode settings.json) remain untouched
 assert.equal(fs.readFileSync(settingsFile,'utf8'),'{"theme":"light"}\n');
 assert.equal(fs.readFileSync(transcriptFile,'utf8'),'{"msg":"keep"}\n');
 assert.equal(fs.readFileSync(vscodeSettings,'utf8'),'{"http.proxy":"http://127.0.0.1:17900"}\n');
 // Archived .claude.json* lives outside mounted .claude/ and never contains credentials
 const archiveRoot=path.join(envDir,'strict','identity-reset-archive');
 const batches=fs.readdirSync(archiveRoot);
 assert.equal(batches.length,1);
 const batchDir=path.join(archiveRoot,batches[0]);
 assert.equal(fs.existsSync(path.join(batchDir,'.claude.json')),true);
 assert.equal(fs.existsSync(path.join(batchDir,'.claude.json.backup.1')),true);
 assert.equal(fs.existsSync(path.join(batchDir,'backups','.claude.json.bak')),true);
 assert.equal(fs.existsSync(path.join(batchDir,'.credentials.json')),false);
 assert.equal(fs.existsSync(path.join(batchDir,'.device-keys.json')),false);
 assert.notEqual(res.hostname,before.hostname);
}));

test('fresh container-default environment preserves full Cindy stream-json, skill symlink, configDir and isolation compatibility',()=>fixture(async ()=>{
 if(process.platform!=='darwin')return;
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cac-cindy-')),reg=require('../runtime/region.cjs'),oldEnv=reg.environment;
 reg.environment=()=>({TZ:'America/Los_Angeles',LANG:'en_US.UTF-8'});
 try{
  const envs=require('../runtime/environments.cjs'),active=require('../runtime/active-environment.cjs');
  const created=envs.create({label:'Cindy 容器环境'}),other=envs.create({label:'其他环境'});
  assert.equal(strict.backend(created.environment),'container');
  const c=cfg.create(created.environment,{expectedNode:'fixture',expectedCountry:'US',mode:'guarded',guardPort:17914,upstream:'http://127.0.0.1:17913',region:{mode:'exit-ip',language:'en-US'},browser:{engine:'firefox',binary:process.execPath}});
  const otherCfg=cfg.create(other.environment,{expectedNode:'fixture2',expectedCountry:'US',mode:'guarded',guardPort:17916,upstream:'http://127.0.0.1:17915',region:{mode:'exit-ip',language:'en-US'},browser:{engine:'firefox',binary:process.execPath}});

  // Active environment record keeps bin/claude + host configDir for Cindy discovery
  const claim=active.claim(c);
  assert.equal(claim.launcher,path.join(cfg.envDir(c.name),'bin','claude'));
  assert.equal(claim.configDir,c.configDir);

  // Simulate Cindy workspace, symlinked skills plugin-dir, mcp-config, and stream-json SDK flags
  const proj=path.join(dir,'cindy-project'),skillsRoot=path.join(dir,'cindy-skills-store','demo-skill'),pluginDir=path.join(dir,'cindy-plugins'),mcpFile=path.join(dir,'mcp.json');
  fs.mkdirSync(proj,{recursive:true});fs.mkdirSync(skillsRoot,{recursive:true});fs.mkdirSync(pluginDir,{recursive:true});
  fs.writeFileSync(path.join(skillsRoot,'SKILL.md'),'# demo\n');
  fs.symlinkSync(skillsRoot,path.join(pluginDir,'linked-skill'));
  fs.writeFileSync(mcpFile,'{"mcpServers":{}}\n');

  const id=strict.identity(c.name);
  const args=['--output-format','stream-json','--input-format','stream-json','--plugin-dir',pluginDir,'--mcp-config',mcpFile];
  const binds=strict.execBinds(c,proj,args,{identity:id});
  // Project mounted at same path (rw)
  assert.ok(binds.some(b=>b.path===fs.realpathSync(proj)&&b.readOnly===false));
  // Host configDir mapped to /home/<user>/.claude (rw) so transcripts persist to c.configDir for Cindy
  assert.ok(binds.some(b=>b.source===fs.realpathSync(c.configDir)&&b.path===`/home/${id.username}/.claude`&&b.readOnly===false));
  // Plugin dir + linked skill target + mcp config mounted read-only at exact paths
  assert.ok(binds.some(b=>b.path===path.resolve(pluginDir)&&b.readOnly===true));
  assert.ok(binds.some(b=>b.source===fs.realpathSync(skillsRoot)&&b.readOnly===true));
  assert.ok(binds.some(b=>b.path===path.resolve(mcpFile)&&b.readOnly===true));

  // Cross-environment .claude mount via launcher flags must be refused
  assert.throws(()=>strict.execBinds(c,proj,['--settings',path.join(otherCfg.configDir,'settings.json')],{identity:id}),/不能放进隔离容器/);

  // Cindy SDK env vars preserved while proxies / ANTHROPIC overrides / SSH agent are stripped
  const env=strict.execEnv(c,{
   CLAUDE_CODE_ENTRYPOINT:'sdk-ts',
   CLAUDE_AGENT_SDK_VERSION:'0.2.99',
   CLAUDE_CODE_MAX_CONTEXT_TOKENS:'200000',
   HTTP_PROXY:'http://127.0.0.1:7890',
   ANTHROPIC_BASE_URL:'https://evil.invalid',
   SSH_AUTH_SOCK:'/tmp/ssh.sock'
  },{identity:id});
  assert.equal(env.CLAUDE_CODE_ENTRYPOINT,'sdk-ts');
  assert.equal(env.CLAUDE_AGENT_SDK_VERSION,'0.2.99');
  assert.equal(env.CLAUDE_CONFIG_DIR,`/home/${id.username}/.claude`);
  assert.equal(env.HTTP_PROXY,undefined);
  assert.equal(env.ANTHROPIC_BASE_URL,undefined);
  assert.equal(env.SSH_AUTH_SOCK,undefined);

  // Non-TTY stream-json workload uses -i without -t and passes assertWorkload
  const w=strict.workloadArgs(c,proj,env,{exec:{cwd:fs.realpathSync(proj),binds,identity:id,tty:false,machineIdFile:path.join(cfg.envDir(c.name),'strict','machine-id')},command:args,interactive:false});
  assert.ok(w.args.includes('-i'));
  assert.ok(!w.args.includes('-t')&&!w.args.includes('-it'));
 }finally{reg.environment=oldEnv;fs.rmSync(dir,{recursive:true,force:true});}
}));

test('container launch failures return concise Chinese stage and reason without leaking full launch arguments',()=>execFixture(async({c,work})=>mockedRegion(async()=>{
 const d=fakeDocker();
 const origExec=d.deps.execFileSync;
 const readyGuard=async()=>({state:'ready',expiresAt:Date.now()+60000});
 // Simulate a real Node cp.execFileSync failure on `create` whose err.message dumps full CLI flags.
 const createFailDeps={
  ...runDeps(d),
  guardStatus:readyGuard,
  execFileSync:(bin,argv,opts)=>{
   if(argv[2]==='create'){
    const stderr='内置虚拟机的 Claude 程序卷无法核对\n';
    const err=Error(`Command failed: ${bin} ${argv.join(' ')} Bearer topsecret-token\n${stderr}`);
    err.stderr=stderr;
    err.status=1;
    throw err;
   }
   return origExec(bin,argv,opts);
  }
 };
 await assert.rejects(
  strict.exec(c,work,['--resume','sensitive-session-uuid-1234'],{...createFailDeps,tty:false,hostBridge:false}),
  err=>{
   assert.equal(err.message,'启动失败（创建隔离容器）：内置虚拟机的 Claude 程序卷无法核对');
   assert.ok(!err.message.includes('Command failed:'));
   assert.ok(!err.message.includes('--resume'));
   assert.ok(!err.message.includes('sensitive-session-uuid-1234'));
   assert.ok(!err.message.includes('topsecret-token'));
   return true;
  }
 );

 // Simulate ETIMEDOUT on `create`: concise Chinese timeout, zero leaked args.
 const timeoutDeps={
  ...runDeps(d),
  guardStatus:readyGuard,
  execFileSync:(bin,argv,opts)=>{
   if(argv[2]==='create'){
    const err=Error(`spawnSync ${bin} ${argv.join(' ')} ETIMEDOUT`);
    err.code='ETIMEDOUT';
    err.stderr='';
    throw err;
   }
   return origExec(bin,argv,opts);
  }
 };
 await assert.rejects(
  strict.exec(c,work,['--resume','timeout-secret-uuid'],{...timeoutDeps,tty:false,hostBridge:false}),
  err=>{
   assert.match(err.message,/^启动失败（创建隔离容器）：容器命令超时（create）/);
   assert.ok(!err.message.includes('timeout-secret-uuid'));
   return true;
  }
 );
})));
test('wakeEmbeddedVzForEnv wakes a hibernated built-in VM only for environments that need it',()=>fixture(async({c})=>{
 const statePath=path.join(cfg.envDir(c.name),'strict','state.json');
 let wakes=0;
 const sleepingDeps={vzStatus:()=>({prepared:true,running:false}),vzEnsureRunning:async()=>{wakes++;}};
 const runningDeps={vzStatus:()=>({prepared:true,running:true}),vzEnsureRunning:async()=>{wakes++;}};

 // No state.json: does not wake unless evenWithoutState is requested.
 assert.deepEqual(await strict.wakeEmbeddedVzForEnv(c.name,sleepingDeps),{woke:false,running:false});
 assert.equal(wakes,0);
 assert.deepEqual(await strict.wakeEmbeddedVzForEnv(c.name,{...sleepingDeps,evenWithoutState:true}),{woke:true,running:true});
 assert.equal(wakes,1);

 // OrbStack-only state.json: never wakes embedded-vz.
 cfg.writeJSON(statePath,{schema:1,environment:c.name,contexts:['orbstack'],sessions:[]});
 assert.deepEqual(await strict.wakeEmbeddedVzForEnv(c.name,sleepingDeps),{woke:false,running:false});
 assert.equal(wakes,1);

 // embedded-vz state.json: wakes when sleeping, skips when already running.
 cfg.writeJSON(statePath,{schema:1,environment:c.name,contexts:['embedded-vz'],sessions:[]});
 assert.deepEqual(await strict.wakeEmbeddedVzForEnv(c.name,sleepingDeps),{woke:true,running:true});
 assert.equal(wakes,2);
 assert.deepEqual(await strict.wakeEmbeddedVzForEnv(c.name,runningDeps),{woke:false,running:true});
 assert.equal(wakes,2);
}));
test('strict.status supports unconfigured draft environments without managed.json once a runtime is available',()=>fixture(async()=>{
 const draftEnv='draft-fresh-env';
 const imageId='sha256:'+'e'.repeat(64);
 strict.setBackend(draftEnv,'container',{withLock:f=>f()});
 cfg.writeJSON(path.join(cfg.home(),'strict-images','embedded-vz.json'),{schema:1,context:'embedded-vz',imageId,recipeHash:strict.recipeHash()});
 assert.equal(fs.existsSync(path.join(cfg.envDir(draftEnv),'managed.json')),false);
 const st=strict.status({
  environment:draftEnv,
  candidates:[],
  vzStatus:()=>({supported:true,available:true,prepared:true,running:false,uname:'6.12.22-arm64'})
 });
 assert.equal(st.available,true);
 assert.equal(st.context,'embedded-vz');
 assert.equal(st.imageReady,true);
 assert.equal(st.networkRevision,undefined);
 assert.equal(st.selfTest,undefined);
}));
