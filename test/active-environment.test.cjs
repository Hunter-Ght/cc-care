'use strict';
// The active-environment record is what local hosts (Cindy) follow; it must only
// ever name the Guard that claimed it and must not be removed by another Guard.
const {test,beforeEach,afterEach}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const cfg=require('../runtime/config.cjs'),active=require('../runtime/active-environment.cjs');
let temp,previous;
beforeEach(()=>{temp=fs.mkdtempSync(path.join(os.tmpdir(),'cac-active-environment-'));previous=process.env.CAC_HOME;process.env.CAC_HOME=temp;});
afterEach(()=>{fs.rmSync(temp,{recursive:true,force:true});if(previous===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=previous;});
const profile=n=>cfg.create(n,{mode:'isolated',binary:process.execPath});

test('a claim names the environment launcher and config directory privately',()=>{
 const a=profile('a');assert.deepEqual(active.status(),{environment:null,state:'none',environments:[]});
 const r=active.claim(a);
 assert.equal(r.launcher,path.join(cfg.envDir('a'),'bin','claude'));assert.equal(r.configDir,a.configDir);
 assert.equal(fs.statSync(active.file()).mode&0o777,0o600);
 assert.equal(active.status().state,'active');assert.equal(active.status().environment,'a');
});

test('release only removes the records of the same environment and process',()=>{
 const a=profile('a'),b=profile('b');active.claim(a);active.claim(b,{pid:process.pid});
 assert.equal(active.release(a),true);assert.equal(active.readEnvironment('a'),null);assert.equal(active.read().environment,'b');assert.equal(active.readEnvironment('b').environment,'b');
 assert.equal(active.release(b,{pid:process.pid+1}),false);assert.equal(active.read().environment,'b');
 assert.equal(active.release(b),true);assert.equal(active.read(),null);
});

test('a record left by a dead Guard is reported stale, and malformed records fail closed',()=>{
 const a=profile('a');active.claim(a);
 assert.equal(active.status({alive:()=>false}).state,'stale');
 fs.writeFileSync(active.file(),'{"schema":1}',{mode:0o600});assert.throws(()=>active.status(),/无效/);
 fs.chmodSync(active.file(),0o644);assert.throws(()=>active.status(),/权限或格式异常/);
});

test('independent Guards each keep their own record and the legacy record moves to one still running',()=>{
 const a=profile('a'),b=profile('b'),self=process.pid,other=process.pid+100000,live=pid=>pid===self||pid===other;
 active.claim(a,{pid:other,now:()=>new Date('2026-11-14T00:00:00Z')});active.claim(b,{now:()=>new Date('2026-11-14T00:01:00Z')});
 assert.deepEqual(active.list({alive:live}).map(r=>[r.environment,r.state]),[['b','active'],['a','active']]);
 assert.equal(fs.statSync(active.environmentFile('a')).mode&0o777,0o600);
 assert.equal(active.release(b,{alive:live}),true);
 assert.equal(active.read().environment,'a');assert.equal(active.readEnvironment('b'),null);
 assert.equal(active.release(a,{pid:other,alive:live}),true);assert.equal(active.read(),null);assert.deepEqual(active.list(),[]);
});

test('an unreadable per-environment record is reported instead of read as stopped',()=>{
 const a=profile('a');active.claim(a);fs.chmodSync(active.environmentFile('a'),0o644);
 assert.deepEqual(active.list().map(r=>[r.environment,r.state]),[['a','invalid']]);
});
