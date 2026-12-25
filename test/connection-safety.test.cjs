'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const cfg=require('../runtime/config.cjs'),safety=require('../runtime/connection-safety.cjs'),deploy=require('../runtime/deploy.cjs');
function fixture(t){const old=process.env.CAC_HOME,root=fs.mkdtempSync('/private/tmp/ccs-');process.env.CAC_HOME=root;t.after(()=>{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(root,{recursive:true,force:true});});return {root,c:cfg.create('test',{expectedNode:'fixed',expectedCountry:'US'})};}
function execute(script,input){const context=vm.createContext({input:structuredClone(input)});new vm.Script(script).runInContext(context,{timeout:500});new vm.Script('result=main(input)').runInContext(context,{timeout:500});return JSON.parse(JSON.stringify(context.result));}
function daily(){return {ipv6:true,mode:'rule','mixed-port':7890,proxies:[{name:'airport',type:'ss'}],'proxy-groups':[{name:'AI',type:'select',proxies:['airport']},{name:'Google',type:'select',proxies:['airport']}],'proxy-providers':{isp_2:{type:'file',path:'private.yaml'}},dns:{enable:true,'fake-ip-filter':['*.local'],'nameserver-policy':{'+.corp':'192.168.0.1'},nameserver:['https://dns.example/dns-query']},tun:{enable:true,stack:'gvisor','dns-hijack':['any:53','tcp://any:53']},sniffer:{enable:true,'override-destination':true},rules:['MATCH,AI'],'rule-providers':{corp:{type:'file',path:'corp.yaml'}},listeners:[{name:'daily',type:'mixed',port:7891}]};}
test('ordinary generated hook preserves the entire daily configuration, including DNS/TUN/sniffer/rules',t=>{
 const {c}=fixture(t),input=daily(),script='function main(c){return c;}\n'+deploy.managedBlock(c),result=execute(script,input);
 assert.deepEqual({...result,listeners:result.listeners.filter(x=>x.name!=='cac-test')},input);
 assert.equal(result.listeners.at(-1).proxy,'fixed');
 assert.deepEqual(execute(script,result),result);
});
test('a preserve-only historical policy cannot even create an empty global DNS section',t=>{
 const {root,c}=fixture(t),profile={...c,networkPolicy:{schema:1,ipv6:'preserve',runtimeConfigFile:path.join(root,'live.yaml'),dns:{mode:'preserve'}}};
 const input=daily();delete input.dns;const output=execute('function main(c){return c;}\n'+deploy.managedBlock(profile),input);
 assert.equal(Object.hasOwn(output,'dns'),false);assert.deepEqual(output.tun,input.tun);
});
test('an existing user hook executes first and its ISP candidates and DNS choices remain intact',t=>{
 const {c}=fixture(t),script='function main(c){c["proxy-groups"][0].proxies.push("ISP");c.dns.nameserver=["https://user.example/dns-query"];return c;}\n'+deploy.managedBlock(c),result=execute(script,daily());
 assert.deepEqual(result['proxy-groups'][0].proxies,['airport','ISP']);assert.deepEqual(result.dns.nameserver,['https://user.example/dns-query']);
});
test('generated hook rejects a conflicting listener and never changes the ordinary node selector',t=>{
 const {c}=fixture(t),input=daily();input.listeners.push({name:'cac-test',port:7890,proxy:'DIRECT'});
 assert.throws(()=>execute('function main(c){return c;}\n'+deploy.managedBlock(c),input),/conflict/);
});
test('a preexisting global policy cannot ride along in an ordinary redeployment',t=>{
 const {root,c}=fixture(t),p={schema:1,ipv6:'disable',runtimeConfigFile:path.join(root,'live.yaml'),dns:{mode:'preserve'}};
 assert.throws(()=>deploy.plan({...c,networkPolicy:p},{script:path.join(root,'hook.js')}),/单独复核/);
 assert.throws(()=>require('../runtime/desktop-plans.cjs').plan({env:c.name,script:path.join(root,'hook.js'),policy:path.join(root,'policy.json')}),/普通接入/);
 assert.equal(fs.existsSync(path.join(root,'hook.js')),false);
});
test('existing protection policies are refused, not silently removed or treated as optional',t=>{
 const {root,c}=fixture(t),policy={schema:1,ipv6:'disable',runtimeConfigFile:path.join(root,'live.yaml'),dns:{mode:'preserve'}};
 cfg.writeJSON(path.join(cfg.envDir(c.name),'managed.json'),{...c,networkPolicy:policy});
 assert.throws(()=>require('../runtime/desktop-plans.cjs').plan({env:c.name,script:'/not-used'}),/普通接入/);
 assert.deepEqual(cfg.load(c.name).networkPolicy,policy);
});
test('private backend and shared backend retain the same Claude proxy and telemetry environment',t=>{
 const {c}=fixture(t),launch=require('../runtime/launch.cjs'),base={HTTPS_PROXY:'http://wrong:1',NO_PROXY:'*',TZ:'Asia/Shanghai'};
 const protectedProfile={...c,telemetry:'paranoid',privacy:{mode:'verified'},browser:{engine:'firefox',binary:'/fixture/firefox'},region:{mode:'exit-ip',language:'en-US'}};
 // No geo provider is queried by environment construction; the launch performs the fresh region check separately.
 const shared={...protectedProfile};delete shared.region;const privateProfile={...shared,engine:{kind:'private-mihomo'},requireTun:false};
 assert.deepEqual(launch.environment(privateProfile,base),launch.environment(shared,base));
 const e=launch.environment(privateProfile,base);assert.equal(e.NO_PROXY,'localhost,127.0.0.1,::1');assert.equal(e.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC,'1');
});
test('CLI and plugin entry cannot start with missing identity, region or dedicated-browser setup',async t=>{
 const {c}=fixture(t),launch=require('../runtime/launch.cjs');
 await assert.rejects(launch.run(c,['--help']),/设备信息保护/);
 await assert.rejects(launch.run(c,['--help'],true),/设备信息保护/);
 const identity={...c,privacy:{mode:'verified'}};assert.throws(()=>safety.managedEntry(identity),/时区/);
 const region={...identity,region:{mode:'exit-ip'}};assert.throws(()=>safety.managedEntry(region),/专用 Firefox/);
 assert.doesNotThrow(()=>safety.managedEntry({...region,browser:{engine:'firefox',binary:'/fixture/firefox'}}));
 assert.throws(()=>safety.managedEntry({...region,browser:{engine:'system',binary:'/fixture/browser'}}),/Firefox/);
});
test('OAuth browser retains fixed Guard, no direct fallback, WebRTC denial and local-only callback bypass',()=>{
 const p=require('../runtime/browser.cjs').preferences(17900,{timezone:'America/New_York',language:'en-US',locale:'en-US',languages:['en-US','en']});
 assert.equal(p['network.proxy.ssl_port'],17900);assert.equal(p['network.proxy.failover_direct'],false);assert.equal(p['network.proxy.no_proxies_on'],'localhost, 127.0.0.1, ::1');
 assert.equal(p['media.peerconnection.enabled'],false);assert.equal(p['network.trr.mode'],5);assert.equal(p['network.http.http3.enable'],false);assert.equal(p['geo.enabled'],false);assert.equal(p['privacy.fingerprintingProtection'],true);
});
test('configuration report never overstates OS isolation or authenticated acceptance',()=>{
 const d=safety.describe({engine:{kind:'private-mihomo'},privacy:{mode:'verified'},browser:{engine:'firefox'},region:{mode:'exit-ip'}});
 assert.equal(d.privateDNS,true);assert.equal(d.fullSystemFirewall,false);assert.equal(d.authenticatedAcceptance,false);assert.equal(d.evidence,'configuration-only');
});
