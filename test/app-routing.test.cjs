'use strict';
// Fixed exit for other AI tools: a managed block in the daily-Clash hook forwards
// the tools' own processes to one environment's Guard. Only that block is owned;
// the user's script is preserved and never executed; plans bind file hashes.
const {test,beforeEach,afterEach}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const routing=require('../runtime/app-routing.cjs'),YAML=require('../runtime/dependencies.cjs')('yaml');
let temp,previous,dir,apps;
beforeEach(()=>{
 temp=fs.mkdtempSync(path.join(os.tmpdir(),'cac-apps-'));previous=process.env.CAC_HOME;process.env.CAC_HOME=path.join(temp,'.cac');
 dir=path.join(temp,'verge');fs.mkdirSync(path.join(dir,'profiles'),{recursive:true});
 apps=path.join(temp,'Applications');for(const n of ['ChatGPT.app','Antigravity.app'])fs.mkdirSync(path.join(apps,n,'Contents'),{recursive:true});
});
afterEach(()=>{fs.rmSync(temp,{recursive:true,force:true});if(previous===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=previous;});
const profiles=(extra={})=>fs.writeFileSync(path.join(dir,'profiles.yaml'),YAML.stringify({current:'sub1',items:[{uid:'sub1',type:'remote',name:'Daily',...extra}]}));
function deps(over={}){
 const real=fs.realpathSync(apps);
 return {
  discover:()=>[{id:'verge',title:'Clash Verge',installed:true,appPath:path.join(temp,'Clash Verge.app'),directories:[dir],sockets:['/tmp/x.sock'],runtimeConfigFile:path.join(dir,'clash-verge.yaml'),coreKind:'mihomo'}],
  applications:[apps],home:temp,pathDirs:[],
  bundleId:p=>p===path.join(real,'ChatGPT.app')?'com.openai.codex':p===path.join(real,'Antigravity.app')?'com.google.antigravity':null,
  environments:()=>[{environment:'exitA',label:'出口 A',configured:true,state:'available'},{environment:'shared',label:'共享',configured:true,state:'available'}],
  load:n=>({name:n,guardPort:n==='exitA'?17911:17912}),independent:n=>n==='exitA',
  guards:()=>[{environment:'exitA',state:'active'}],clientRunning:()=>false,snapshot:()=>({id:'snap-1'}),...over};
}

test('rules forward only the tool bundles, reject their UDP and come first',()=>{
 const r=[{app:'codex',env:'exitA',proxy:'cccare-apps-exitA',port:17911,pattern:routing.pattern('/Applications/ChatGPT.app')}];
 assert.deepEqual(routing.rules(r),['AND,((PROCESS-PATH-REGEX,^/Applications/ChatGPT\\.app/),(NETWORK,UDP)),REJECT','PROCESS-PATH-REGEX,^/Applications/ChatGPT\\.app/,cccare-apps-exitA']);
 assert.deepEqual(routing.proxies(r),[{name:'cccare-apps-exitA',type:'http',server:'127.0.0.1',port:17911,udp:false}]);
 assert.throws(()=>routing.pattern('/Applications/A,B.app'),/逗号或括号/);
 const s={main:c=>c,out:null};vm.createContext(s);
 new vm.Script(routing.block(r)+'\nout=main({proxies:[],rules:["PROCESS-PATH-REGEX,^/Applications/ChatGPT\\\\.app/,cccare-apps-exitA","MATCH,DIRECT"]});').runInContext(s);
 assert.equal(s.out.rules.length,3,'an existing copy of our rule is not duplicated');assert.equal(s.out.rules[2],'MATCH,DIRECT');
 const c={main:c=>c,out:null};vm.createContext(c);
 assert.throws(()=>new vm.Script(routing.block(r)+'\nmain({proxies:[{name:"cccare-apps-exitA",type:"socks5"}],rules:[]});').runInContext(c),/name conflict/);
});

test('first use registers an owned hook for the current subscription and keeps the user script untouched',()=>{
 profiles();
 const p=routing.plan({apps:{codex:'exitA',antigravity:'exitA'}},deps());
 assert.equal(p.mode,'create-verge');assert.equal(p.requiresClientRestart,true);assert.deepEqual(p.after,['Codex → exitA','Antigravity → exitA']);
 assert.equal(p.proxies.length,1,'both tools share one forward proxy for the same environment');
 const r=routing.apply(p.id,deps());assert.equal(r.applied,true);assert.equal(r.clientSnapshot,'snap-1');
 const script=fs.readFileSync(r.script,'utf8');assert.match(script,/^\/\/ CC Care owned subscription hook\n/);
 assert.equal(routing.findBlock(script).data.routes.length,2);
 const reg=YAML.parse(fs.readFileSync(path.join(dir,'profiles.yaml'),'utf8'));assert.equal(reg.items[0].option.script,reg.items[1].uid);assert.equal(reg.items[1].name,'CC Care · 其他 AI 工具');
 // Status reads the block back and asks for a reload until Clash's live config has the rules.
 let st=routing.status({},deps());assert.equal(st.routes.length,2);assert.equal(st.covered,false);assert.ok(st.warnings.some(w=>w.code==='runtime-unreadable'));
 fs.writeFileSync(path.join(dir,'clash-verge.yaml'),YAML.stringify({mode:'rule',tun:{enable:true},proxies:routing.proxies(st.routes),rules:[...routing.rules(st.routes),'MATCH,DIRECT']}));
 st=routing.status({},deps());assert.equal(st.covered,true,JSON.stringify(st.warnings));
 fs.writeFileSync(path.join(dir,'clash-verge.yaml'),YAML.stringify({mode:'rule',tun:{enable:false},proxies:routing.proxies(st.routes),rules:routing.rules(st.routes)}));
 st=routing.status({},deps({guards:()=>[]}));assert.equal(st.covered,false);
 assert.deepEqual(st.warnings.map(w=>w.code).sort(),['guard-stopped','guard-stopped','tun-off']);
});

test('an existing subscription script is extended, replaced in place and finally restored byte for byte',()=>{
 const own='// my ISP hook\nfunction main(config) { config.rules = ["DOMAIN,x.test,DIRECT", ...(config.rules||[])]; return config; }\n';
 fs.writeFileSync(path.join(dir,'profiles','user.js'),own);
 fs.writeFileSync(path.join(dir,'profiles.yaml'),YAML.stringify({current:'sub1',items:[{uid:'sub1',type:'remote',name:'Daily',option:{script:'userScript'}},{uid:'userScript',type:'script',file:'user.js'}]}));
 const file=path.join(dir,'profiles','user.js');
 let p=routing.plan({apps:{codex:'exitA'}},deps());assert.equal(p.mode,'reuse');assert.equal(p.requiresClientRestart,false);
 routing.apply(p.id,deps());assert.ok(fs.readFileSync(file,'utf8').startsWith(own));
 p=routing.plan({apps:{codex:'exitA',antigravity:'exitA'}},deps());routing.apply(p.id,deps());
 const text=fs.readFileSync(file,'utf8');assert.equal(text.split(routing.BEGIN).length,2,'one block only');assert.equal(routing.findBlock(text).data.routes.length,2);
 p=routing.plan({apps:{}},deps());assert.match(p.message,/移除/);routing.apply(p.id,deps());
 assert.equal(fs.readFileSync(file,'utf8'),own);
 assert.equal(routing.plan({apps:{}},deps()).changed,false);
});

test('plans refuse ineligible environments, missing apps, stale files and a running client on first registration',()=>{
 profiles();
 assert.throws(()=>routing.plan({apps:{codex:'shared'}},deps()),/互相独立/);
 assert.throws(()=>routing.plan({apps:{codex:'exitA'}},deps({bundleId:()=>null})),/没有安装/);
 let p=routing.plan({apps:{codex:'exitA'}},deps());
 assert.throws(()=>routing.apply(p.id,deps({clientRunning:()=>true})),/完全退出/);
 fs.appendFileSync(path.join(dir,'profiles.yaml'),'# edited\n');
 assert.throws(()=>routing.apply(p.id,deps()),/已改变/);
 p=routing.plan({apps:{codex:'exitA'}},deps());
 assert.throws(()=>routing.apply(p.id,deps({now:()=>Date.now()+31*60*1000})),/30 分钟/);
 assert.throws(()=>routing.apply('bad',deps()),/预览/);
});

test('a tool binary outside the App bundle is reported as not covered',()=>{
 profiles();const bin=path.join(temp,'bin');fs.mkdirSync(bin);fs.writeFileSync(path.join(bin,'codex'),'#!/usr/bin/env node\n',{mode:0o755});
 const p=routing.plan({apps:{codex:'exitA'}},deps());routing.apply(p.id,deps());
 const st=routing.status({},deps({pathDirs:[bin]}));
 assert.deepEqual(st.apps.find(a=>a.id==='codex').unmatchedCli,[fs.realpathSync(path.join(bin,'codex'))]);
 assert.ok(st.warnings.some(w=>w.code==='stray-cli'));
});

test('when both Clash clients are live, prefers the single client with TUN enabled and falls back to explicit choice if ambiguous',()=>{
 const partyDir=path.join(temp,'party');fs.mkdirSync(partyDir,{recursive:true});
 const vergeCfg=path.join(dir,'clash-verge.yaml'),partyCfg=path.join(partyDir,'config.yaml');
 fs.writeFileSync(vergeCfg,YAML.stringify({mode:'rule',tun:{enable:false},proxies:[],rules:[]}));
 fs.writeFileSync(partyCfg,YAML.stringify({mode:'rule',tun:{enable:true},proxies:[],rules:[]}));
 const both=deps({discover:()=>[
  {id:'verge',title:'Clash Verge',installed:true,appPath:path.join(temp,'Clash Verge.app'),directories:[dir],sockets:['/tmp/v.sock'],runtimeConfigFile:vergeCfg,coreKind:'mihomo'},
  {id:'party',title:'Clash Party',installed:true,appPath:path.join(temp,'Clash Party.app'),directories:[partyDir],sockets:['/tmp/p.sock'],runtimeConfigFile:partyCfg,coreKind:'mihomo'}
 ]});
 const st=routing.status({},both);
 assert.equal(st.client,'party');assert.equal(st.clientError,null);
 // When neither has TUN enabled and neither has existing CC Care app-routing rules, remain explicit.
 fs.writeFileSync(partyCfg,YAML.stringify({mode:'rule',tun:{enable:false},proxies:[],rules:[]}));
 const ambiguous=routing.status({},both);
 assert.equal(ambiguous.client,null);assert.match(ambiguous.clientError,/请先选择客户端/);
});
