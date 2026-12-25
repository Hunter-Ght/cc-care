'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const cfg=require('../runtime/config.cjs'),settings=require('../runtime/desktop-settings.cjs'),desktop=require('../runtime/desktop.cjs'),launch=require('../runtime/desktop-launch.cjs');
test('Clash script autofill requires one explicit association and rejects traversal or ambiguous installations',()=>fixture(home=>{
 const association=require('../runtime/desktop-clash.cjs').association;
 const one=path.join(home,'one'),two=path.join(home,'two');
 for(const dir of [one,two]){fs.mkdirSync(path.join(dir,'profiles'),{recursive:true});fs.writeFileSync(path.join(dir,'profiles','attached.js'),'function main(config){return config;}');cfg.writeJSON(path.join(dir,'profiles.yaml'),{current:'chosen',items:[{uid:'chosen',type:'remote',option:{script:'s1'}},{uid:'s1',type:'script',file:'attached.js'},{uid:'Script',type:'script',file:'Script.js'}]});}
 assert.equal(association([one]).path,path.join(one,'profiles','attached.js'));assert.equal(association([one,two]).state,'ambiguous');
 const file=path.join(one,'profiles.yaml'),data=JSON.parse(fs.readFileSync(file));data.items[1].file='../attached.js';cfg.writeJSON(file,data);assert.equal(association([one]).state,'unknown');
 data.items[1].file='attached.js';delete data.items[0].option.script;cfg.writeJSON(file,data);assert.equal(association([one]).state,'unknown');
}));
function fixture(fn){const old=process.env.CAC_HOME,home=fs.mkdtempSync(path.join(os.tmpdir(),'cac-ux-'));process.env.CAC_HOME=home;try{return fn(home);}finally{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(home,{recursive:true,force:true});}}
test('switching profile returns all auxiliary fields without borrowing another profile paths',()=>fixture(()=>{
 const a=cfg.create('a',{expectedNode:'one',expectedCountry:'US'}),b=cfg.create('b',{expectedNode:'two',expectedCountry:'JP',guardPort:18001,upstream:'http://127.0.0.1:18000'});
 settings.save('a',{extension:'/a/extension',script:'/a/script.js',policy:'/a/policy.json'});
 assert.equal(desktop.profile(a).script,'/a/script.js');
 for(const key of ['extension','script','policy'])assert.equal(desktop.profile(b)[key],'');
 settings.save('b',{script:'/b/script.js'});assert.equal(desktop.profile(a).script,'/a/script.js');assert.equal(desktop.profile(b).script,'/b/script.js');
 assert.throws(()=>settings.save('b',{script:'relative.js'}),/absolute/);
}));
test('older workflow input is recovered for its own profile and new drafts avoid saved port pairs',()=>fixture(home=>{
 cfg.create('old',{expectedNode:'one',expectedCountry:'US'});
 cfg.writeJSON(path.join(home,'workflows','123456-1234abcd.json'),{environment:'old',input:{extension:'/old/plugin',script:'/old/script.js',policy:''}});
 assert.equal(settings.read('old').extension,'/old/plugin');assert.equal(settings.read('fresh').extension,'');
 const draft=settings.draft('fresh');assert.notEqual(draft.port,'17900');assert.notEqual(new URL(draft.upstream).port,'17899');assert.equal(draft.node,'');assert.equal(draft.script,'');
 assert.throws(()=>settings.draft('old'),/already exists/);
}));
test('dashboard represents an unconfigured profile without claiming readiness',async()=>{
 const old=process.env.CAC_HOME,home=fs.mkdtempSync(path.join(os.tmpdir(),'cac-dashboard-'));process.env.CAC_HOME=home;
 try{const result=await desktop.dashboard('new');assert.equal(result.configured,false);for(const key of ['privacyReady','vscodeReady','browserReady'])assert.equal(result[key],false);}finally{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(home,{recursive:true,force:true});}
});
test('launch waits for real fresh route after start, then opens exactly the selected folder',async()=>{
 const events=[],c={name:'fixture'},states=[null,{state:'checking'},{state:'ready',expiresAt:Date.now()+10000}];
 const result=await launch.open({env:'fixture',code:'/fixture/code',project:'/fixture/project'},{prepare:()=>({c}),status:async()=>{const s=states.shift();if(!s)throw Error('not started');return s;},start:()=>events.push('start'),sleep:async()=>events.push('wait'),load:()=>c,open:async(_c,code,paths)=>{events.push('open');assert.equal(code,'/fixture/code');assert.deepEqual(paths,['/fixture/project']);return 0;}});
 assert.equal(result.opened,true);assert.deepEqual(events,['start','wait','wait','open']);assert.equal(result.authenticatedAcceptance,false);
});
test('launch asks an existing blocked Guard to recheck instead of restarting its service',async()=>{
 const events=[],c={name:'fixture'},states=[{state:'blocked',expiresAt:0},{state:'checking',expiresAt:0},{state:'ready',expiresAt:Date.now()+10000}];
 const result=await launch.open({env:'fixture',code:'/fixture/code',project:'/fixture/project'},{prepare:()=>({c}),status:async()=>states.shift()||states.at(-1),requestCheck:async()=>events.push('request-check'),start:()=>events.push('start'),sleep:async()=>events.push('wait'),load:()=>c,open:async()=>{events.push('open');return 0;}});
 assert.equal(result.opened,true);assert.deepEqual(events,['request-check','wait','wait','open']);
});
test('blocked or expired protection never opens editor and does not reset an existing guard',async()=>{
 for(const state of ['blocked','ready']){let opened=false,started=false;await assert.rejects(launch.open({env:'fixture',code:'/fixture/code',project:'/fixture/project'},{prepare:()=>({c:{name:'fixture'}}),status:async()=>({state,expiresAt:Date.now()-100}),start:()=>started=true,sleep:async()=>{},open:async()=>{opened=true;return 0;}}),/no fresh validated route/);assert.equal(opened,false);assert.equal(started,false);}
});
test('invalid preparation fails before background service or editor start',async()=>{
 let started=false,opened=false;await assert.rejects(launch.open({env:'fixture',code:'/fixture/code',project:'/fixture/project'},{prepare:()=>{throw Error('invalid plugin');},start:()=>started=true,open:async()=>opened=true}),/invalid plugin/);assert.equal(started,false);assert.equal(opened,false);
});
test('saved desktop plan rejects file or profile changes after user preview',()=>fixture(home=>{
 const plans=require('../runtime/desktop-plans.cjs'),c=cfg.create('preview-fixture',{expectedNode:'one',expectedCountry:'US'}),script=path.join(home,'script.js');fs.writeFileSync(script,'function main(config) { return config; }\n');
 const p=plans.plan({env:c.name,script});assert.ok(p.changes.some(c=>c.kind==='script'));fs.appendFileSync(script,'// external change\n');
 assert.throws(()=>plans.apply(c.name,p.id),/changed since planning/);assert.match(fs.readFileSync(script,'utf8'),/external change/);
 const fresh=plans.plan({env:c.name,script});cfg.writeJSON(path.join(cfg.envDir(c.name),'managed.json'),{...c,expectedCountry:'JP'});assert.throws(()=>plans.apply(c.name,fresh.id),/changed since preview/);
}));
