'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),YAML=require('yaml');
const cfg=require('../runtime/config.cjs'),setup=require('../runtime/clash-setup.cjs'),pc=require('../runtime/proxy-clients.cjs'),deploy=require('../runtime/deploy.cjs');
function fixture(t,client='party'){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'cccare-setup-')),directory=path.join(root,client),old=process.env.CAC_HOME;process.env.CAC_HOME=path.join(root,'state');
 t.after(()=>{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(root,{recursive:true,force:true});});
 fs.mkdirSync(directory);const write=(name,value)=>{const file=path.join(directory,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof value==='string'?value:YAML.stringify(value));return file;};
 const profile=client==='party'?'profile.yaml':'profiles.yaml';write(profile,{current:'airport',extra:'preserved',items:[client==='party'?{id:'airport',type:'remote',url:'https://private.invalid/?token=secret',override:[]}:{uid:'airport',type:'remote',url:'https://private.invalid/?token=secret',option:{update_interval:60}}]});
 if(client==='party'){write('override.yaml',{items:[],other:'preserved'});write('config.yaml',{core:'mihomo'});}
 const row={id:client,directories:[directory],appPath:path.join(root,'apps',client+'.app'),coreKind:'mihomo'};
 return {root,directory,write,profile,row,input:{env:'work',proxyClient:client},deps:{discover:()=>[row],clientRunning:()=>false}};
}
test('ordinary Party first use previews and registers its own scoped hook without requiring ISP scripts',t=>{
 const f=fixture(t),before=fs.readFileSync(path.join(f.directory,f.profile),'utf8'),p=setup.plan(f.input,f.deps);
 assert.equal(p.mode,'create-party');assert.equal(p.requiresClientRestart,true);assert.equal(p.routeReady,false);assert.equal(p.changes.length,3);assert.equal(fs.existsSync(p.script),false);assert.equal(fs.readFileSync(path.join(f.directory,f.profile),'utf8'),before);assert.ok(!JSON.stringify(p).includes('token=secret'));
 const applied=setup.apply('work',p.id,f.deps);assert.equal(applied.verified,true);assert.equal(applied.routeReady,false);assert.equal(applied.requiresClientReopen,true);assert.equal(pc.association('party',[f.directory]).path,p.script);
 const preview=cfg.readJSON(p.scriptPreview.path);assert.equal(preview.before,null);assert.equal(preview.after,fs.readFileSync(p.script,'utf8'));assert.equal(preview.stage,'connection');assert.equal(cfg.hash(fs.readFileSync(p.scriptPreview.path)),p.scriptPreview.sha256);
 const records=YAML.parse(fs.readFileSync(path.join(f.directory,f.profile),'utf8'));assert.equal(records.items[0].url,'https://private.invalid/?token=secret');assert.equal(records.extra,'preserved');
 const next=setup.plan(f.input,f.deps);assert.equal(next.mode,'reuse');assert.equal(next.changes.length,0);assert.equal(next.script,p.script);
 deploy.rollback(applied.deployment);assert.equal(fs.readFileSync(path.join(f.directory,f.profile),'utf8'),before);assert.equal(fs.existsSync(p.script),false);
});
test('Party preserves global and per-subscription ISP overrides and puts CC Care last',t=>{
 const f=fixture(t);f.write('profile.yaml',{current:'airport',items:[{id:'airport',override:['isp']},{id:'other',override:['otherisp']}]});f.write('override.yaml',{items:[{id:'global',ext:'js',type:'local',global:true},{id:'isp',ext:'js',type:'local'},{id:'otherisp',ext:'js',type:'local'}]});
 for(const n of ['global','isp','otherisp'])f.write('override/'+n+'.js','function main(config){return config;}');const original=fs.readFileSync(path.join(f.directory,'override/isp.js'));
 const p=setup.plan(f.input,f.deps);setup.apply('work',p.id,f.deps);const v=YAML.parse(fs.readFileSync(path.join(f.directory,'profile.yaml'),'utf8'));
 assert.deepEqual(v.items[0].override.slice(0,-1),['isp']);assert.deepEqual(v.items[1].override,['otherisp']);assert.deepEqual(fs.readFileSync(path.join(f.directory,'override/isp.js')),original);assert.equal(pc.associations('party',[f.directory]).length,3);
 assert.equal(pc.bind('party',p.script,[f.row]).scriptPath,p.script);
});
test('Verge reuses the already-created per-subscription extension without a restart or manual checkbox',t=>{
 const f=fixture(t,'verge'),script=f.write('profiles/standard.js','function main(config){return config;}');f.write('profiles.yaml',{current:'airport',items:[{uid:'airport',type:'remote',option:{script:'standard',merge:'preserved'}},{uid:'standard',type:'script',file:'standard.js'}]});
 const p=setup.plan(f.input,f.deps);assert.equal(p.mode,'reuse');assert.equal(p.requiresClientRestart,false);assert.equal(p.script,script);assert.deepEqual(p.changes,[]);
 const result=setup.apply('work',p.id,{...f.deps,clientRunning:()=>true});assert.equal(result.verified,true);assert.equal(result.changed,false);
});
test('Verge without an extension creates and attaches it while preserving metadata and comments',t=>{
 const f=fixture(t,'verge');const file=path.join(f.directory,f.profile);fs.writeFileSync(file,'# user comment\n'+fs.readFileSync(file,'utf8'));
 const p=setup.plan(f.input,f.deps);assert.equal(p.mode,'create-verge');setup.apply('work',p.id,f.deps);assert.equal(pc.association('verge',[f.directory]).path,p.script);assert.ok(fs.readFileSync(file,'utf8').includes('# user comment'));
 const v=YAML.parse(fs.readFileSync(file,'utf8'));assert.equal(v.items[0].option.update_interval,60);assert.equal(v.items[0].url,'https://private.invalid/?token=secret');
});
test('Verge shared script is copied into a scoped extension instead of changing other subscriptions',t=>{
 const f=fixture(t,'verge'),text='function main(c){c.test="keep";return c;}';const original=f.write('profiles/shared.js',text);f.write('profiles.yaml',{current:'airport',items:[{uid:'airport',type:'remote',option:{script:'shared'}},{uid:'other',type:'remote',option:{script:'shared'}},{uid:'shared',type:'script',file:'shared.js'}]});
 const p=setup.plan(f.input,f.deps);setup.apply('work',p.id,f.deps);assert.equal(fs.readFileSync(original,'utf8'),text);assert.ok(fs.readFileSync(p.script,'utf8').includes(text));assert.equal(YAML.parse(fs.readFileSync(path.join(f.directory,f.profile),'utf8')).items[1].option.script,'shared');
});
test('Verge global Script remains global and is not duplicated into the subscription hook',t=>{
 const f=fixture(t,'verge'),original=f.write('profiles/global.js','function main(c){c.rules.push("global-once");return c;}');f.write('profiles.yaml',{current:'airport',items:[{uid:'airport',type:'remote',option:{script:'Script'}},{uid:'Script',type:'script',file:'global.js'}]});
 const p=setup.plan(f.input,f.deps);setup.apply('work',p.id,f.deps);assert.ok(!fs.readFileSync(p.script,'utf8').includes('global-once'));assert.ok(fs.readFileSync(original,'utf8').includes('global-once'));
});
test('new registration refuses a running client; metadata drift refuses before creating any hook',t=>{
 const f=fixture(t),p=setup.plan(f.input,f.deps);assert.throws(()=>setup.apply('work',p.id,{...f.deps,clientRunning:()=>true}),/完全退出/);assert.equal(fs.existsSync(p.script),false);
 fs.appendFileSync(path.join(f.directory,f.profile),'\n# newer edit\n');assert.throws(()=>setup.apply('work',p.id,f.deps),/文件已改变/);assert.equal(fs.existsSync(p.script),false);
});
test('manual mode checks the real association and does not register a replacement',t=>{
 const f=fixture(t);f.write('profile.yaml',{current:'airport',items:[{id:'airport',override:['manual']}]});f.write('override.yaml',{items:[{id:'manual',type:'local',ext:'js'}]});const file=f.write('override/manual.js','function main(c){return c;}');
 assert.equal(setup.plan({...f.input,script:file},f.deps).mode,'reuse');const other=f.write('override/unlinked.js','function main(c){return c;}');assert.throws(()=>setup.plan({...f.input,script:other},f.deps),/尚未关联/);
});
test('script preview retains exact private content locally without exporting it in command output',t=>{
 const f=fixture(t);f.write('profile.yaml',{current:'airport',items:[{id:'airport',override:['manual']}]});f.write('override.yaml',{items:[{id:'manual',type:'local',ext:'js'}]});
 const text='function main(c){ const password="private-script-credential"; return c; }',file=f.write('override/manual.js',text);
 const p=setup.plan({...f.input,script:file},f.deps);assert.ok(!JSON.stringify(p).includes('private-script-credential'));const preview=cfg.readJSON(p.scriptPreview.path);assert.equal(preview.before,text);assert.equal(preview.after,text);assert.equal(fs.statSync(p.scriptPreview.path).mode&0o777,0o600);
});
test('fixed outlet deployment preview contains the full before and after script without raw output',t=>{
 const f=fixture(t),p=setup.plan(f.input,f.deps);setup.apply('work',p.id,f.deps);const before=fs.readFileSync(p.script,'utf8');
 cfg.create('work',{proxyClient:'party',proxyClientBinding:pc.bind('party',p.script,[f.row]),expectedNode:'Airport',expectedCountry:'US'});
 const original=pc.discover;pc.discover=()=>[f.row];t.after(()=>{pc.discover=original;});
 const plan=require('../runtime/desktop-plans.cjs').plan({env:'work',script:p.script});const saved=cfg.readJSON(path.join(cfg.envDir('work'),'desktop-plans',plan.id+'.json'));const preview=cfg.readJSON(plan.scriptPreview.path);
 assert.equal(preview.before,before);assert.equal(preview.after,saved.operations.find(o=>o.kind==='script').after);assert.ok(preview.after.includes('BEGIN CAC work'));assert.equal(preview.stage,'route');assert.ok(!JSON.stringify(plan).includes('BEGIN CAC work'));
});
test('old Guard hooks and symlinked directories cannot be silently adopted',t=>{
 const f=fixture(t);f.write('override.yaml',{items:[{id:'legacy',ext:'js',global:true}]});f.write('override/legacy.js','// claude-guard-upstream\nfunction main(c){return c;}');assert.throws(()=>setup.plan(f.input,f.deps),/旧 Claude Guard/);
 f.write('override.yaml',{items:[]});const p=setup.plan(f.input,f.deps);fs.renameSync(path.join(f.directory,'override'),path.join(f.directory,'old-override'));fs.symlinkSync(path.join(f.directory,'old-override'),path.join(f.directory,'override'));assert.throws(()=>setup.apply('work',p.id,f.deps),/目录发生变化/);
});
test('client exit check catches the app but permits an independently running Verge service core',()=>{
 const row={appPath:'/Applications/Clash Verge.app'};
 assert.equal(setup.clientRunning(row,()=>'/Applications/Clash Verge.app/Contents/MacOS/clash-verge --args'),true);
 assert.equal(setup.clientRunning(row,()=>'/Applications/Clash Verge.app/Contents/MacOS/verge-mihomo -d /tmp'),false);
 assert.throws(()=>setup.clientRunning(row,()=>{throw Error('ps denied');}),/无法确认/);
});
test('new ordinary hook accepts the managed fixed inlet while preserving original rules and DNS',t=>{
 const f=fixture(t),p=setup.plan(f.input,f.deps);setup.apply('work',p.id,f.deps);
 const c=cfg.create('work',{proxyClient:'party',proxyClientBinding:pc.bind('party',p.script,[f.row]),expectedNode:'Airport',expectedCountry:'US'});
 const change=deploy.plan(c,{script:p.script}).operations.find(o=>o.kind==='script');
 const context={};require('node:vm').runInNewContext(change.after,context);const original={proxies:[{name:'Airport',type:'http',server:'127.0.0.1',port:9}],rules:['MATCH,Airport'],dns:{nameserver:['1.1.1.1']}};
 const out=context.main(original);assert.equal(out.listeners[0].proxy,'Airport');assert.equal(JSON.stringify(out.rules),JSON.stringify(original.rules));assert.equal(JSON.stringify(out.dns),JSON.stringify(original.dns));
});
test('provider selection survives preparation input and the first durable setup command',t=>{
 const f=fixture(t),script=f.write('plain.js','function main(c){return c;}');
 const input=require('../runtime/desktop-workflow.cjs').input({env:'work',binary:process.execPath,firefox:process.execPath,extension:f.directory,script,node:'ISP',nodeProvider:'isp_2',country:'US'});
 assert.equal(input.nodeProvider,'isp_2');assert.equal(JSON.parse(require('../runtime/desktop-workflow.cjs').build(input)[0].args[2]).nodeProvider,'isp_2');
});
test('interrupted first registration can recover before a managed Claude profile exists',t=>{
 const f=fixture(t);f.input.env='test_registration_'+process.pid;const p=setup.build(f.input,[f.row]),id='12345678-ccaa1234';
 fs.mkdirSync(path.dirname(p.script),{recursive:true});fs.writeFileSync(p.script,p.operations[0].after);
 cfg.writeJSON(path.join(cfg.home(),'deployments',id+'.json'),{schema:1,id,environment:f.input.env,state:'applying',ownerPid:99999999,operations:p.operations,applied:[]});
 assert.equal(fs.existsSync(path.join(cfg.envDir(f.input.env),'managed.json')),false);assert.equal(deploy.recover(id,true).state,'recovered');assert.equal(fs.existsSync(p.script),false);
});
