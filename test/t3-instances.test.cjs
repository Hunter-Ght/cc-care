'use strict';
// `cac t3 sync` writes CC Care environments into T3 Code's settings. It must only
// own the ccCare-* instances, never create or overwrite an unreadable file, and
// never delete an instance whose environment went away (T3 threads point at it).
const {test,beforeEach,afterEach}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
const cfg=require('../runtime/config.cjs'),t3=require('../runtime/t3-instances.cjs');
// The environment is idle; real session inspection is covered elsewhere.
const idle={withLock:fn=>fn(),inspect:()=>({busy:false,serviceLoaded:false})};
const CAC=path.join(__dirname,'..','bin','cac.cjs');
let temp,previous,previousT3,file;
beforeEach(()=>{
 temp=fs.mkdtempSync(path.join(os.tmpdir(),'cac-t3-'));previous=process.env.CAC_HOME;process.env.CAC_HOME=path.join(temp,'.cac');
 previousT3=process.env.T3CODE_HOME;process.env.T3CODE_HOME=path.join(temp,'.t3');
 file=path.join(temp,'.t3','userdata','settings.json');fs.mkdirSync(path.dirname(file),{recursive:true});
});
afterEach(()=>{fs.rmSync(temp,{recursive:true,force:true});if(previous===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=previous;if(previousT3===undefined)delete process.env.T3CODE_HOME;else process.env.T3CODE_HOME=previousT3;});
function environment(n,{launcher=true}={}){
 const c=cfg.create(n,{mode:'isolated',binary:process.execPath});
 if(launcher){const b=path.join(cfg.envDir(n),'bin');fs.mkdirSync(b,{recursive:true});fs.writeFileSync(path.join(b,'claude'),'#!/bin/sh\n',{mode:0o700});}
 return c;
}
function cac(...args){
 const r=cp.spawnSync(process.execPath,[CAC,...args,'--file',file],{encoding:'utf8',env:{...process.env,NODE_OPTIONS:''}});
 return {status:r.status,out:r.status===0?JSON.parse(r.stdout):null,err:r.stderr};
}
const write=v=>fs.writeFileSync(file,typeof v==='string'?v:JSON.stringify(v,null,2),{mode:0o644});
const read=()=>JSON.parse(fs.readFileSync(file,'utf8'));

test('sync adds one Claude instance per usable environment and keeps every other setting',()=>{
 const work=environment('work');environment('draft',{launcher:false});
 const other={idleCompaction:'onReturn',providerInstances:{antigravity:{driver:'antigravity',enabled:true}}};write(other);
 const r=cac('t3','sync');
 assert.equal(r.status,0,r.err);assert.equal(r.out.applied,true);
 assert.deepEqual(r.out.changes,[{instance:'ccCare-work',environment:'work',action:'created'}]);
 const s=read();
 assert.equal(s.idleCompaction,'onReturn');assert.deepEqual(s.providerInstances.antigravity,other.providerInstances.antigravity);
 assert.equal(s.providerInstances.claudeAgent,undefined,'the built-in instance is not created or changed');
 assert.deepEqual(s.providerInstances['ccCare-work'],{driver:'claudeAgent',displayName:'Claude · 日常工作 (CC Care)',enabled:true,
  config:{binaryPath:path.join(cfg.envDir('work'),'bin','claude'),homePath:work.configDir}});
 assert.equal(s.providerInstances['ccCare-draft'],undefined,'an environment without a launcher gets no instance');
 assert.equal(fs.statSync(file).mode&0o777,0o644);
 assert.deepEqual(JSON.parse(fs.readFileSync(file+'.cc-care-backup','utf8')),other);
 assert.deepEqual(fs.readdirSync(path.dirname(file)).filter(n=>n.endsWith('.tmp')),[]);
});

test('a second sync writes nothing, and user edits to name, switch and other fields survive',()=>{
 environment('work');write({});cac('t3','sync');
 const s=read();const i=s.providerInstances['ccCare-work'];
 i.displayName='我的工作号';i.enabled=false;i.config.launchArgs='--chrome';i.config.binaryPath='/tmp/elsewhere/claude';write(s);
 const r=cac('t3','sync');assert.equal(r.status,0,r.err);
 assert.deepEqual(r.out.changes,[{instance:'ccCare-work',environment:'work',action:'updated'}]);
 const after=read().providerInstances['ccCare-work'];
 assert.equal(after.displayName,'我的工作号');assert.equal(after.enabled,false);assert.equal(after.config.launchArgs,'--chrome');
 assert.equal(after.config.binaryPath,path.join(cfg.envDir('work'),'bin','claude'));
 const before=fs.readFileSync(file,'utf8'),again=cac('t3','sync');
 assert.equal(again.out.applied,false);assert.deepEqual(again.out.changes,[]);assert.equal(fs.readFileSync(file,'utf8'),before);
});

test('an instance whose environment is gone is disabled, not deleted; another CAC_HOME\'s instance is left alone',()=>{
 environment('work');const gone=path.join(cfg.envDir('old'),'bin','claude');
 write({providerInstances:{'ccCare-old':{driver:'claudeAgent',enabled:true,config:{binaryPath:gone}},'ccCare-elsewhere':{driver:'claudeAgent',enabled:true,config:{binaryPath:'/x/envs/elsewhere/bin/claude'}}}});
 const r=cac('t3','sync');assert.equal(r.status,0,r.err);
 assert.ok(r.out.changes.some(c=>c.instance==='ccCare-old'&&c.action==='disabled'));
 assert.deepEqual(read().providerInstances['ccCare-old'],{driver:'claudeAgent',enabled:false,config:{binaryPath:gone}});
 assert.equal(read().providerInstances['ccCare-elsewhere'].enabled,true);
});

test('status reports the plan without writing',()=>{
 environment('work');write({});const before=fs.readFileSync(file,'utf8');
 const r=cac('t3','status');assert.equal(r.status,0,r.err);
 assert.equal(r.out.applied,false);assert.equal(r.out.changes[0].action,'created');
 assert.equal(fs.readFileSync(file,'utf8'),before);assert.equal(fs.existsSync(file+'.cc-care-backup'),false);
});

test('a missing, malformed or foreign same-name entry is never overwritten',()=>{
 environment('work');
 let r=cac('t3','sync');assert.notEqual(r.status,0);assert.match(r.err,/先打开一次 T3 Code/);assert.equal(fs.existsSync(file),false);
 write('{ "providerInstances": ');r=cac('t3','sync');assert.notEqual(r.status,0);assert.equal(fs.readFileSync(file,'utf8'),'{ "providerInstances": ');
 write({providerInstances:{'ccCare-work':{driver:'codex',enabled:true}}});r=cac('t3','sync');
 assert.equal(r.status,0,r.err);assert.equal(r.out.applied,false);assert.equal(r.out.conflicts[0].instance,'ccCare-work');
 assert.deepEqual(read().providerInstances['ccCare-work'],{driver:'codex',enabled:true});
});

test('a change made by T3 during the sync wins and nothing is written',()=>{
 environment('work');write({});
 const changed=JSON.stringify({providerInstances:{codex:{driver:'codex',enabled:false}}});
 assert.throws(()=>t3.sync({file,beforeCommit:()=>fs.writeFileSync(file,changed)}),/刚刚修改了设置/);
 assert.equal(fs.readFileSync(file,'utf8'),changed);
 assert.deepEqual(fs.readdirSync(path.dirname(file)).filter(n=>n.endsWith('.tmp')),[]);
});

test('environment changes sync T3 automatically only after the user opted in once',()=>{
 const envs=require('../runtime/environments.cjs');environment('work');const d={sessions:idle};
 // Not opted in: archiving and restoring never write T3's file.
 write({});const untouched=fs.readFileSync(file,'utf8');
 envs.archive('work',d);envs.restore('work',d);
 assert.equal(fs.readFileSync(file,'utf8'),untouched);
 // Opted in with one manual sync: archive disables, restore keeps the user's switch off.
 assert.equal(cac('t3','sync').status,0);
 envs.archive('work',d);
 assert.equal(read().providerInstances['ccCare-work'].enabled,false);
 envs.restore('work',d);
 assert.equal(read().providerInstances['ccCare-work'].enabled,false,'re-enabling stays the user\'s choice');
 // A new usable environment appears without another manual sync.
 environment('second');envs.archive('second',d);envs.restore('second',d);
 assert.equal(read().providerInstances['ccCare-second'].enabled,true);
});

test('a broken T3 file never fails the environment operation',()=>{
 const envs=require('../runtime/environments.cjs');environment('work');const d={sessions:idle};write('{ broken');
 assert.equal(envs.archive('work',d).state,'archived');
 assert.equal(fs.readFileSync(file,'utf8'),'{ broken');
});
