'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const desktop=require('../runtime/desktop.cjs');
const network=require('../runtime/desktop-network.cjs');
test('desktop only lists concrete proxies and never proxy credentials',()=>{
 const rows=desktop.concreteNodes({DIRECT:{type:'Direct'},drop:{type:'RejectDrop'},group:{type:'Selector',all:['good']},good:{type:'Vless',password:'do-not-export'},missing:{}});
 assert.deepEqual(rows,[{name:'good',type:'Vless'}]);
});
test('diagnostic redaction preserves JSON shape while removing credentials and OAuth data',()=>{
 const value=desktop.sanitize({secret:'secret-value',nested:{url:'https://user:password@example.com/oauth?code=private#token',path:os.homedir()+'/file'},state:'private-state'});
 assert.equal(value.secret,'[REDACTED]');assert.equal(value.state,'[REDACTED]');assert.equal(value.nested.url,'https://example.com/oauth?[REDACTED]');assert.equal(value.nested.path,'~/file');assert.doesNotThrow(()=>JSON.parse(JSON.stringify(value)));
});
test('environment setup can resume an exact profile but rejects another node',async()=>{
 const old=process.env.CAC_HOME;const home=fs.mkdtempSync(path.join(os.tmpdir(),'cac-desktop-'));process.env.CAC_HOME=home;
 try {const input={env:'fixture',node:'concrete',country:'US',upstream:'http://127.0.0.1:17899',port:'17900',binary:'/fixture/claude',socket:'/fixture/controller.sock'};
 assert.equal((await desktop.main('ensure-environment',JSON.stringify(input))).created,true);
 assert.equal((await desktop.main('ensure-environment',JSON.stringify(input))).reused,true);
 await assert.rejects(desktop.main('ensure-environment',JSON.stringify({...input,node:'other'})),/differs/);
 assert.equal((await desktop.main('profile','fixture')).node,'concrete');
 } finally {if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(home,{recursive:true,force:true});}
});
test('system plan preserves DNS unless explicitly requested and handles service spaces as data',()=>{
 const calls=[];const run=args=>{calls.push(args);if(args[0]==='-listallnetworkservices')return 'header\nWi-Fi office\n';if(args[0]==='-getinfo')return 'IPv6: Automatic\n';return '192.168.1.1\n';};
 const p=network.plan({service:'Wi-Fi office',ipv6:'off'},run);
 assert.deepEqual(p,{service:'Wi-Fi office',before:{ipv6:'automatic',dns:['192.168.1.1']},after:{ipv6:'off',dns:['192.168.1.1']}});
 assert.ok(calls.every(c=>c.length===1||c[1]==='Wi-Fi office'));
 assert.deepEqual(network.plan({service:'Wi-Fi office',ipv6:'off',dns:[]},run).after.dns,[]);
});
test('network authorization rejects arbitrary operations, malformed DNS and unsupported restoration',()=>{
 const p={service:'Wi-Fi',before:{ipv6:'automatic',dns:[]},after:{ipv6:'off',dns:['1.1.1.1']}};
 assert.equal(network.validate(p),p);
 for(const change of [{service:'-evil'},{after:{ipv6:'manual',dns:[]}},{after:{ipv6:'off',dns:['1.1.1.1;id']}},{service:'Wi-Fi\nother'}])assert.throws(()=>network.validate({...p,...change}));
});
test('network recovery accepts partial application and refuses later external changes',()=>{
 const old=process.env.CAC_HOME;const home=fs.mkdtempSync(path.join(os.tmpdir(),'cac-network-'));process.env.CAC_HOME=home;
 try {
  const id='123456-1234abcd';const cfg=require('../runtime/config.cjs');const plan={service:'Wi-Fi',before:{ipv6:'automatic',dns:['192.168.1.1']},after:{ipv6:'off',dns:['1.1.1.1']}};
  cfg.writeJSON(path.join(home,'system-network',id+'.json'),{id,plan,state:'needs-review'});
  const current={ipv6:'off',dns:['192.168.1.1']};assert.deepEqual(network.restorePlan(id,()=>current),{service:'Wi-Fi',before:current,after:plan.before});
  assert.throws(()=>network.restorePlan(id,()=>({ipv6:'off',dns:['8.8.8.8']})),/outside CAC/);
  assert.throws(()=>network.restorePlan('../other'),/Invalid/);
 } finally {if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(home,{recursive:true,force:true});}
});
test('environment update preserves identities and credentials, and refuses stale plans or port overlap',()=>{
 const old=process.env.CAC_HOME;const home=fs.mkdtempSync(path.join(os.tmpdir(),'cac-profile-update-'));process.env.CAC_HOME=home;
 try {
  const cfg=require('../runtime/config.cjs'),profiles=require('../runtime/desktop-profile.cjs');
  const c=cfg.create('editable',{expectedNode:'first',expectedCountry:'US',binary:'/fixture/claude',controller:{socketPath:'/fixture/controller.sock'}});
  const idFile=path.join(cfg.envDir(c.name),'uuid'),identity=fs.readFileSync(idFile,'utf8');fs.writeFileSync(path.join(c.configDir,'fixture-account'),'retain');
  const input={env:c.name,node:'second',country:'jp',socket:c.controller.socketPath,upstream:c.upstream,port:String(c.guardPort),binary:c.binary};
  const p=profiles.plan(input);assert.deepEqual(p.changes,['expectedNode','expectedCountry']);profiles.apply(c.name,p.id);
  assert.equal(cfg.load(c.name).expectedCountry,'JP');assert.equal(fs.readFileSync(idFile,'utf8'),identity);assert.equal(fs.readFileSync(path.join(c.configDir,'fixture-account'),'utf8'),'retain');
  const stale=profiles.plan({...input,node:'third'});const newer=cfg.load(c.name);newer.binary='/external/claude';cfg.writeJSON(path.join(cfg.envDir(c.name),'managed.json'),newer);
  assert.throws(()=>profiles.apply(c.name,stale.id),/changed since planning/);
  const other=cfg.create('other',{expectedNode:'other',expectedCountry:'US',guardPort:18000,upstream:'http://127.0.0.1:18001'});
  assert.throws(()=>profiles.plan({...input,port:String(other.guardPort)}),/overlap/);
 } finally {if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(home,{recursive:true,force:true});}
});
test('plugin source and paired backend update atomically and survive a profile reread',()=>{
 const old=process.env.CAC_HOME,home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'cccare-plugin-profile-')));process.env.CAC_HOME=home;
 try{
  const cfg=require('../runtime/config.cjs'),profiles=require('../runtime/desktop-profile.cjs'),settings=require('../runtime/desktop-settings.cjs'),desktop=require('../runtime/desktop.cjs');
  const c=cfg.create('paired',{expectedNode:'fixture',expectedCountry:'US',binary:'/old/claude'});
  settings.save(c.name,{extension:'/old/extension',script:'/old/script.js',policy:'/old/policy.json'});
  const input={env:c.name,node:c.expectedNode,country:c.expectedCountry,controllerURL:c.controller.url,upstream:c.upstream,port:String(c.guardPort),binary:'/new/extension/resources/native-binary/claude',extension:'/new/extension'};
  const p=profiles.plan(input);assert.ok(p.changes.includes('binary')&&p.changes.includes('extension'));
  profiles.apply(c.name,p.id);const reread=desktop.profile(cfg.load(c.name));
  assert.equal(reread.extension,input.extension);assert.equal(reread.binary,input.binary);assert.equal(reread.script,'/old/script.js');assert.equal(reread.policy,'/old/policy.json');
  const stale=profiles.plan({...input,binary:'/third/claude',extension:'/third/extension'});
  settings.save(c.name,{extension:'/external/changed'});
  assert.throws(()=>profiles.apply(c.name,stale.id),/changed since planning/);assert.equal(cfg.load(c.name).binary,input.binary);
  assert.throws(()=>profiles.plan({...input,extension:'relative/plugin'}),/absolute/);
 }finally{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(home,{recursive:true,force:true});}
});
