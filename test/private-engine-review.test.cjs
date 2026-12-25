'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),Y=require('yaml');
const cfg=require('../runtime/config.cjs'),engine=require('../runtime/private-engine.cjs');
function fixture(t,interfaceName='en0'){
 const root=fs.mkdtempSync('/private/tmp/cce-review-'),old=process.env.CAC_HOME;process.env.CAC_HOME=path.join(root,'state');
 t.after(()=>{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(root,{recursive:true,force:true});});
 const source=path.join(root,'nodes.yaml'),value={name:'Original ISP',type:'vless',server:'203.0.113.19',port:443,uuid:'fixture-secret-uuid',tls:true,network:'tcp',servername:'fixture.invalid','reality-opts':{'public-key':'fixture-private-key','short-id':'01'}};
 fs.writeFileSync(source,Y.stringify({proxies:[value]}),{mode:0o600});
 const deps={interfaces:()=>interfaceName==='en0'?['en0','en1']:['en0','en1',interfaceName],bundled:()=>({executable:process.execPath,sha256:cfg.hash(fs.readFileSync(process.execPath)),version:'fixture'})};
 const input={env:'review_'+process.pid,source,node:value.name,country:'US',interfaceName,mlkem:true,binary:process.execPath};
 const plan=engine.plan(input,deps);engine.apply(input.env,plan.id);return {root,source,value,deps,c:cfg.load(input.env)};
}
const save=(file,proxies)=>fs.writeFileSync(file,Y.stringify({proxies}),{mode:0o600});
test('source review is read-only, safe and does not require a running Clash or engine',t=>{
 const {c,deps,source,value}=fixture(t),before=fs.readFileSync(path.join(cfg.envDir(c.name),'managed.json')),out=engine.review(c,deps);
 assert.equal(out.source.state,'unchanged');assert.equal(out.source.available,true);assert.equal(out.expired,false);assert.equal(out.canRefresh,true);assert.deepEqual(out.interfaces,['en0','en1']);assert.equal(out.routeValidated,false);
 const text=JSON.stringify(out);for(const secret of [source,value.server,value.uuid,value['reality-opts']['public-key']])assert.equal(text.includes(secret),false);
 assert.deepEqual(fs.readFileSync(path.join(cfg.envDir(c.name),'managed.json')),before);assert.equal(fs.existsSync(path.join(engine.base(c),'engine.lock')),false);
});
test('reviewed refresh keeps node country ports identity account and MLKEM while showing source and interface changes',t=>{
 const {c,deps,source,value}=fixture(t),identity=fs.readFileSync(path.join(cfg.envDir(c.name),'uuid'),'utf8');
 cfg.writeJSON(path.join(cfg.envDir(c.name),'accounts','binding.json'),{fixture:'preserved'});
 save(source,[{...value,port:8443}, {...value,name:'Different ISP',server:'203.0.113.20'}]);
 const review=engine.review(c,{interfaces:()=>['en1']});assert.equal(review.source.state,'changed');assert.equal(review.interfaceAvailable,false);assert.equal(review.canRefresh,true);assert.equal(review.reasonCode,'CC_ENGINE_INTERFACE_UNAVAILABLE');
 const p=engine.refreshPlan({env:c.name,interfaceName:'en1'},deps);assert.equal(p.refresh,true);assert.equal(p.node,c.expectedNode);assert.equal(p.changedNodeConfiguration,true);assert.equal(p.sourceChanged,true);assert.equal(p.interfaceChanged,true);assert.equal(p.accountChanged,false);
 engine.apply(c.name,p.id);const after=cfg.load(c.name);assert.equal(after.expectedNode,c.expectedNode);assert.equal(after.expectedCountry,'US');assert.equal(after.guardPort,c.guardPort);assert.equal(after.upstream,c.upstream);assert.equal(after.engine.dnsPort,c.engine.dnsPort);assert.equal(after.engine.interfaceName,'en1');assert.equal(after.binary,c.binary);assert.equal(after.engine.origin.mlkem,true);assert.equal(engine.assertSource(after)['reality-opts']['support-x25519mlkem768'],true);assert.equal(engine.assertSource(after).port,8443);
 assert.equal(fs.readFileSync(path.join(cfg.envDir(c.name),'uuid'),'utf8'),identity);assert.deepEqual(cfg.readJSON(path.join(cfg.envDir(c.name),'accounts','binding.json')),{fixture:'preserved'});
});
test('expiry requires explicit renewal and a read-only review never extends it',t=>{
 const {c,deps}=fixture(t),expired={...c,engine:{...c.engine,expiresAt:Date.now()-1}},file=path.join(cfg.envDir(c.name),'managed.json');cfg.writeJSON(file,expired);
 const before=fs.readFileSync(file);assert.doesNotThrow(()=>engine.assertSource(expired));const r=engine.review(expired,deps);assert.equal(r.expired,false);assert.equal(r.canRefresh,true);assert.equal(r.reasonCode,'CC_ENGINE_SOURCE_CURRENT');assert.deepEqual(fs.readFileSync(file),before);
 const p=engine.refreshPlan({env:c.name},deps);assert.equal(p.changedNodeConfiguration,false);assert.equal(p.sourceChanged,false);assert.equal(p.interfaceChanged,false);assert.ok(p.expiresAt>Date.now()&&p.expiresAt<=Date.now()+1800000);assert.deepEqual(fs.readFileSync(file),before);engine.apply(c.name,p.id);assert.doesNotThrow(()=>engine.assertSource(cfg.load(c.name)));
});
test('missing duplicate or unsupported original nodes never select another route',t=>{
 const {c,deps,source,value}=fixture(t);
 for(const values of [[{...value,name:'other'}],[value,value],[{...value,network:'ws'}]]){save(source,values);const r=engine.review(c,deps);assert.equal(r.canRefresh,false);assert.throws(()=>engine.refreshPlan({env:c.name},deps));assert.equal(cfg.load(c.name).expectedNode,c.expectedNode);}
 fs.unlinkSync(source);const missing=engine.review(c,deps);assert.equal(missing.source.state,'missing');assert.equal(missing.canRefresh,false);assert.equal(missing.reasonCode,'CC_ENGINE_SOURCE_MISSING');assert.doesNotThrow(()=>engine.assertSource(c),'Saved reviewed copy remains usable without its origin');
});
test('source symlinks hardlinks and replacement after preview fail without applying',t=>{
 const {c,deps,source,value,root}=fixture(t),outside=path.join(root,'other.yaml');save(outside,[value]);
 const original=fs.readFileSync(source);fs.unlinkSync(source);fs.symlinkSync(outside,source);assert.equal(engine.review(c,deps).canRefresh,false);assert.throws(()=>engine.refreshPlan({env:c.name},deps));fs.unlinkSync(source);
 fs.linkSync(outside,source);assert.equal(engine.review(c,deps).canRefresh,false);assert.throws(()=>engine.refreshPlan({env:c.name},deps));fs.unlinkSync(source);fs.writeFileSync(source,original,{mode:0o600});
 const p=engine.refreshPlan({env:c.name},deps),saved=fs.readFileSync(path.join(cfg.envDir(c.name),'managed.json'));const replacement=path.join(root,'replacement.yaml');fs.writeFileSync(replacement,original,{mode:0o600});fs.renameSync(replacement,source);
 assert.throws(()=>engine.apply(c.name,p.id),/来源已改变/);assert.deepEqual(fs.readFileSync(path.join(cfg.envDir(c.name),'managed.json')),saved);
});
test('refresh accepts only current env and explicit interface, and never chooses another available interface',t=>{
 const {c,deps}=fixture(t);assert.throws(()=>engine.refreshPlan({env:c.name,node:'other'},deps),/只接受/);assert.throws(()=>engine.refreshPlan({env:c.name,interfaceName:'utun4'},deps),/当前可用/);assert.throws(()=>engine.refreshPlan({env:c.name},{...deps,interfaces:()=>['en1']}),/当前可用/);
 const p=engine.refreshPlan({env:c.name,interfaceName:'en1'},deps);assert.equal(p.interfaceName,'en1');
});
test('live dedicated windows and local-data writers block applying a reviewed refresh while CLI sessions do not',t=>{
 const {c,deps}=fixture(t),p=engine.refreshPlan({env:c.name},deps),sessions=require('../runtime/environment-sessions.cjs'),access=require('../runtime/data-access.cjs');
 for(const role of ['vscode-window','browser']){const release=sessions.acquire(c,{role});try{assert.throws(()=>engine.apply(c.name,p.id),/停止后台/);}finally{release();}}
 const writer=access.acquire(c);try{assert.throws(()=>engine.apply(c.name,p.id),/Local data operation/);}finally{writer();}
 const releaseCli=sessions.acquire(c,{role:'cli'});try{engine.apply(c.name,p.id);}finally{releaseCli();}
});
test('network binding hashes physical addresses and scoped gateway without exposing values',t=>{
 const {c}=fixture(t),rows={en0:[{family:'IPv4',internal:false,address:'192.0.2.10',netmask:'255.255.255.0'}]},route=()=> 'gateway: 192.0.2.1\ninterface: en0\nsource: 192.0.2.10\n';
 const a=engine.networkBinding(c,{networkInterfaces:()=>rows,route}),b=engine.networkBinding(c,{networkInterfaces:()=>rows,route});assert.equal(a.signature,b.signature);assert.match(a.signature,/^[a-f0-9]{64}$/);assert.equal(a.hash,a.signature);assert.equal(a.interfaceName,'en0');assert.equal(JSON.stringify(a).includes('192.0.2'),false);
 const changedIP={en0:[{...rows.en0[0],address:'192.0.2.11'}]};assert.notEqual(engine.networkBinding(c,{networkInterfaces:()=>changedIP,route}).signature,a.signature);
 assert.notEqual(engine.networkBinding(c,{networkInterfaces:()=>rows,route:()=>route().replace('192.0.2.1\n','192.0.2.254\n')}).signature,a.signature);
 for(const [networkInterfaces,otherRoute,code]of [[()=>({}),route,'CC_ENGINE_INTERFACE_UNAVAILABLE'],[()=>rows,()=> 'gateway: 192.0.2.1\ninterface: utun4\n','CC_ENGINE_ROUTE_MISMATCH'],[()=>rows,()=> 'interface: en0\n','CC_ENGINE_ROUTE_UNAVAILABLE']])assert.throws(()=>engine.networkBinding(c,{networkInterfaces,route:otherRoute}),e=>e.code===code);
});
test('PPPoE dial-up interface can be the outer interface; scoped route must still match and TUN stays refused',t=>{
 const {c}=fixture(t,'ppp0'),rows={ppp0:[{family:'IPv4',internal:false,address:'10.102.138.131',netmask:'255.255.192.0'}]};
 assert.equal(c.engine.interfaceName,'ppp0');assert.equal(engine.configuration(c)['interface-name'],'ppp0');
 // Point-to-point: macOS may omit the gateway or report the peer address.
 const noGateway=()=> 'interface: ppp0\nsource: 10.102.138.131\n',peer=()=> 'gateway: 10.102.255.254\ninterface: ppp0\n';
 const a=engine.networkBinding(c,{networkInterfaces:()=>rows,route:noGateway}),b=engine.networkBinding(c,{networkInterfaces:()=>rows,route:peer});
 assert.equal(a.interfaceName,'ppp0');assert.equal(a.scopedRouteChecked,true);assert.match(a.signature,/^[a-f0-9]{64}$/);assert.notEqual(a.signature,b.signature);assert.equal(JSON.stringify(a).includes('10.102'),false);
 assert.equal(engine.assertInterface(c,args=>{assert.deepEqual(args.slice(0,4),['-n','get','-ifscope','ppp0']);return 'interface: ppp0';}).scopedRouteChecked,true);
 for(const [networkInterfaces,route,code] of [[()=>({}),noGateway,'CC_ENGINE_INTERFACE_UNAVAILABLE'],[()=>({ppp0:[{family:'IPv6',internal:false,address:'fe80::1',netmask:'ffff:ffff:ffff:ffff::'}]}),noGateway,'CC_ENGINE_INTERFACE_UNAVAILABLE'],[()=>rows,()=> 'interface: utun5\n','CC_ENGINE_ROUTE_MISMATCH'],[()=>rows,()=> 'gateway: 10.102.255.254\ninterface: en1\n','CC_ENGINE_ROUTE_MISMATCH'],[()=>rows,()=>{throw Error('not in table');},'CC_ENGINE_ROUTE_UNAVAILABLE']])assert.throws(()=>engine.networkBinding(c,{networkInterfaces,route}),e=>e.code===code);
 assert.throws(()=>engine.assertInterface(c,()=> 'interface: en0'),/外层连接/);
 for(const name of ['utun5','ppp','pppoe0','bridge0','ipsec0','en0x'])assert.throws(()=>cfg.validate({...c,engine:{...c.engine,interfaceName:name}}));
});
test('Wi-Fi and Ethernet still require a scoped gateway; only reachable en/ppp interfaces are offered',t=>{
 const {c}=fixture(t),rows={en0:[{family:'IPv4',internal:false,address:'192.0.2.10',netmask:'255.255.255.0'}]};
 assert.throws(()=>engine.networkBinding(c,{networkInterfaces:()=>rows,route:()=> 'interface: en0\n'}),e=>e.code==='CC_ENGINE_ROUTE_UNAVAILABLE');
 // An Ethernet port that only carries PPPoE has a self-assigned address and is not an exit.
 assert.throws(()=>engine.networkBinding(c,{networkInterfaces:()=>({en0:[{family:'IPv4',internal:false,address:'169.254.50.157',netmask:'255.255.0.0'}]}),route:()=> 'gateway: 169.254.1.1\ninterface: en0\n'}),e=>e.code==='CC_ENGINE_INTERFACE_UNAVAILABLE');
 const os=require('node:os'),original=os.networkInterfaces,v4=address=>[{family:'IPv4',internal:false,address,netmask:'255.255.255.0'}];
 os.networkInterfaces=()=>({lo0:[{family:'IPv4',internal:true,address:'127.0.0.1',netmask:'255.0.0.0'}],en0:[{family:'IPv4',internal:false,address:'169.254.50.157',netmask:'255.255.0.0'}],en1:[],en5:v4('192.0.2.20'),ppp0:v4('10.102.138.131'),utun5:v4('100.104.4.68'),bridge0:v4('192.0.2.2'),pppoe1:v4('192.0.2.3')});
 try{assert.deepEqual(engine.interfaces(),['en5','ppp0']);}finally{os.networkInterfaces=original;}
});
test('privileged client source caches accept only non-writable root ownership without changing permissions',t=>{
 const {source}=fixture(t),original=fs.lstatSync,actual=original(source),before=fs.readFileSync(source),modeBefore=actual.mode;
 let uid=0,permissions=0o644;
 fs.lstatSync=function(file,...args){const stat=original.call(this,file,...args);if(file!==source)return stat;return Object.assign(Object.create(Object.getPrototypeOf(stat)),stat,{uid,mode:(stat.mode&~0o777)|permissions});};
 try{
  for(const mode of [0o600,0o644]){permissions=mode;assert.equal(engine.sourceInventory(source).nodes[0].supported,true);}
  for(const mode of [0o620,0o602,0o666]){permissions=mode;assert.throws(()=>engine.sourceInventory(source),/归属、类型或大小异常/);}
  uid=(process.getuid?.()||501)+1;permissions=0o600;assert.throws(()=>engine.sourceInventory(source),/归属、类型或大小异常/);
 }finally{fs.lstatSync=original;}
 assert.equal(original(source).mode,modeBefore);assert.deepEqual(fs.readFileSync(source),before);
});
