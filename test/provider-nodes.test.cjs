'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const sources=require('../runtime/provider-nodes.cjs'),guard=require('../runtime/guard.cjs'),cfg=require('../runtime/config.cjs'),deploy=require('../runtime/deploy.cjs');
const profile=()=>({name:'fixture',mode:'guarded',nodeProvider:'isp_2',routeRoot:'cac-fixture-exit',expectedNode:'ISP [2].+$'});
const data=()=>({proxies:{'cac-fixture-exit':{type:'Selector',all:['ISP [2].+$'],now:'ISP [2].+$',emptyFallback:'REJECT'}},providers:{isp_2:{proxies:[{name:'ISP [2].+$',type:'Vless',password:'never-return'}]},airport:{proxies:[{name:'Airport',type:'Shadowsocks'}]}}});
function temporary(t){const previous=process.env.CAC_HOME,root=fs.mkdtempSync(path.join(os.tmpdir(),'cccare-provider-'));process.env.CAC_HOME=root;t.after(()=>{if(previous===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=previous;fs.rmSync(root,{recursive:true,force:true});});return root;}
test('provider inventory keeps source and name distinct without leaking credentials',()=>{
 const d=data();d.providers.airport.proxies.push({name:'ISP [2].+$',type:'Vless',password:'other-secret'});
 const rows=sources.rows({Direct:{type:'Direct'},regular:{type:'Vless',password:'secret'},group:{type:'Selector',all:['regular']}},d.providers);
 assert.equal(rows.length,4);assert.equal(rows.filter(r=>r.name==='ISP [2].+$').length,2);assert.ok(rows.some(r=>r.name==='regular'&&r.provider===''));
 assert.ok(!JSON.stringify(rows).includes('secret'));assert.deepEqual(sources.rows({}, {default:{vehicleType:'Compatible',proxies:[{name:'ordinary',type:'Vless'}]}}),[]);assert.equal(sources.rows({bad:{type:'Selector'}},{}).length,0);
 d.providers.isp_2.proxies.push({name:'ISP [2].+$',type:'Vless'});assert.throws(()=>sources.rows({},d.providers),/duplicate/);
});
test('provider guard accepts the exact singleton selector and refuses missing, changed and ambiguous sources',()=>{
 const c=profile(),d=data();assert.deepEqual(guard.resolveRoute(c,d.proxies,d.providers),[c.routeRoot,c.expectedNode]);
 const cases=[
  x=>delete x.providers.isp_2,
  x=>x.providers.isp_2.proxies=[],
  x=>x.providers.isp_2.proxies.push({...x.providers.isp_2.proxies[0]}),
  x=>x.providers.airport.proxies.push({...x.providers.isp_2.proxies[0]}),
  x=>x.proxies[c.expectedNode]={type:'Vless'},
  x=>x.proxies[c.routeRoot].all.push('DIRECT'),
  x=>x.proxies[c.routeRoot].now='Airport',
  x=>x.proxies[c.routeRoot].type='URLTest',
  x=>x.proxies[c.routeRoot].emptyFallback='DIRECT',
  x=>delete x.proxies[c.routeRoot].emptyFallback,
  x=>x.providers.isp_2.proxies[0].type='Direct'
 ];
 for(const mutate of cases){const sample=structuredClone(d);mutate(sample);assert.throws(()=>guard.resolveRoute(c,sample.proxies,sample.providers));}
 assert.throws(()=>guard.resolveRoute(c,d.proxies),/provider/);
 assert.deepEqual(guard.resolveRoute({expectedNode:'plain'},{plain:{type:'Vless'}}),['plain']);
});
test('generated group escapes RE2 metacharacters and has a rejecting empty fallback',()=>{
 const c=profile(),g=sources.group(c),r=new RegExp(g.filter);
 assert.ok(r.test(c.expectedNode));assert.ok(!r.test('ISP 2xxxx'));assert.ok(!r.test(c.expectedNode+'extra'));
 assert.deepEqual(g.use,['isp_2']);assert.equal(g['empty-fallback'],'REJECT');assert.equal(sources.group({}),null);assert.equal(sources.exactFilter('a`b'),'^a\\x60b$');
});
test('appended provider deployment preserves airport rules, DNS, unrelated listeners and user main',()=>{
 const c={...profile(),upstream:'http://127.0.0.1:17899'};
 const initial={'proxy-providers':{isp_2:{type:'file',path:'fixture.yaml'}},'proxy-groups':[{name:'AI',type:'select',proxies:['Airport']}],rules:['MATCH,AI'],dns:{'nameserver-policy':{'+.lan':'system'}},listeners:[{name:'ordinary',port:7890}]};
 const ctx=vm.createContext({});new vm.Script('function main(config){config.userKept=true;return config;}\n'+deploy.managedBlock(c)).runInContext(ctx);
 ctx.input=initial;const result=JSON.parse(JSON.stringify(vm.runInContext('main(input)',ctx)));
 assert.equal(result.userKept,true);assert.deepEqual(result.rules,initial.rules);assert.deepEqual(result.dns,initial.dns);assert.deepEqual(result['proxy-groups'][0],initial['proxy-groups'][0]);assert.deepEqual(result.listeners[0],initial.listeners[0]);
 assert.deepEqual(result['proxy-groups'][1],sources.group(c));assert.equal(result.listeners[1].proxy,c.routeRoot);
 assert.doesNotThrow(()=>sources.enforce(c,result));const again=JSON.parse(JSON.stringify(vm.runInContext('main(main(input))',ctx)));assert.equal(again['proxy-groups'].length,2);assert.equal(again.listeners.length,2);
 for(const bad of [
  {...initial,'proxy-providers':{}},
  {...initial,'proxy-groups':[...initial['proxy-groups'],{...sources.group(c),filter:'.*'}]},
  {...initial,proxies:[{name:c.expectedNode,type:'vless'}]}
 ]){ctx.input=bad;assert.throws(()=>vm.runInContext('main(input)',ctx));}
 result['proxy-groups'][1].use=['airport'];assert.throws(()=>sources.enforce(c,result),/changed/);
});
test('provider API failure never becomes an empty trusted provider inventory',async()=>{
 const d=data();const request=async(_c,url)=>url==='/proxies'?{proxies:d.proxies}:{providers:d.providers};
 assert.deepEqual(await sources.inventory({},request),d);
 const missing=async(_c,url)=>{if(url==='/proxies')return {proxies:{plain:{type:'Vless'}}};throw Error('Controller HTTP 404');};
 assert.deepEqual((await sources.inventory({},missing)).providers,{});
 await assert.rejects(sources.inventory({},missing,true),/404/);
 await assert.rejects(sources.inventory({},async()=>{throw Error('Controller unavailable');}),/unavailable/);
 await assert.rejects(sources.inventory({},async(_c,url)=>url==='/proxies'?{proxies:{}}:{}),/incomplete/);
});
test('provider profile lifecycle stores the source and returns to direct-node mode explicitly',t=>{
 temporary(t);const manager=require('../runtime/desktop-profile.cjs'),desktop=require('../runtime/desktop.cjs');
 const c=cfg.create('fixture',{nodeProvider:'isp_2',expectedNode:'Node',expectedCountry:'US',binary:'/fixture/claude'});
 assert.equal(c.routeRoot,'cac-fixture-exit');assert.equal(desktop.profile(c).nodeProvider,'isp_2');
 const input={env:c.name,node:c.expectedNode,nodeProvider:'other',country:c.expectedCountry,controllerURL:c.controller.url,upstream:c.upstream,port:String(c.guardPort),binary:c.binary};
 const planned=manager.plan(input);assert.ok(planned.changes.includes('nodeProvider'));manager.apply(c.name,planned.id);assert.equal(cfg.load(c.name).nodeProvider,'other');
 const clear=manager.plan({...input,nodeProvider:''});manager.apply(c.name,clear.id);const direct=cfg.load(c.name);assert.equal(direct.nodeProvider,undefined);assert.equal(direct.routeRoot,null);
 for(const value of [false,12,{},'\ninvalid'])assert.throws(()=>manager.options({...input,nodeProvider:value}));
 assert.throws(()=>cfg.validate({...c,routeRoot:'AI'}),/dedicated/);assert.throws(()=>cfg.validate({...c,nodeProvider:12}));
});
test('deployment refuses a legacy Guard without modifying its script',t=>{
 const root=temporary(t),file=path.join(root,'script.js'),text='function main(c){c.listeners=[{name:"claude-guard-upstream",port:7898}];return c;}';fs.writeFileSync(file,text);
 const c=cfg.create('fixture',{expectedNode:'Node',expectedCountry:'US'});assert.throws(()=>deploy.plan(c,{script:file}),/旧 Claude Guard/);assert.equal(fs.readFileSync(file,'utf8'),text);
});

test('new UI empty provider field resumes a legacy ordinary profile without inventing a source',async t=>{
 temporary(t);const desktop=require('../runtime/desktop.cjs');
 const input={env:'legacy',node:'Node',country:'US',binary:'/fixture/claude',socket:'/fixture/controller.sock',upstream:'http://127.0.0.1:17899',port:'17900'};
 assert.equal((await desktop.main('ensure-environment',JSON.stringify(input))).created,true);
 assert.equal((await desktop.main('ensure-environment',JSON.stringify({...input,nodeProvider:''}))).reused,true);
 assert.equal(desktop.profile(cfg.load('legacy')).nodeProvider,'');
});

test('ordinary custom selector survives new UI reuse and unrelated profile updates',async t=>{
 temporary(t);const desktop=require('../runtime/desktop.cjs'),manager=require('../runtime/desktop-profile.cjs');
 const input={env:'custom',node:'Node',nodeProvider:'',country:'US',binary:'/fixture/claude',socket:'/fixture/controller.sock',upstream:'http://127.0.0.1:17899',port:'17900'};
 cfg.create('custom',{expectedNode:'Node',routeRoot:'AI',expectedCountry:'US',binary:input.binary,controller:{socketPath:input.socket},upstream:input.upstream,guardPort:17900,region:{mode:'exit-ip',language:'en-US'}});
 assert.equal((await desktop.main('ensure-environment',JSON.stringify(input))).reused,true);
 const plan=manager.plan({...input,binary:'/fixture/new-claude'});assert.ok(!plan.changes.includes('routeRoot'));
 manager.apply('custom',plan.id);assert.equal(cfg.load('custom').routeRoot,'AI');assert.equal(cfg.load('custom').nodeProvider,undefined);
});
