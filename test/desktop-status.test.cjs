'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const cfg=require('../runtime/config.cjs'),status=require('../runtime/desktop-status.cjs');
function fixture(t){const old=process.env.CAC_HOME,home=fs.mkdtempSync('/private/tmp/cc-status-');process.env.CAC_HOME=home;t.after(()=>{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(home,{recursive:true,force:true});});const c=cfg.create('status',{expectedNode:'fixture',expectedCountry:'US'});return {home,c};}
test('live UI observation preserves a transient failure and later recovery without an exit probe or writes',async t=>{
 const {c,home}=fixture(t),before=fs.readFileSync(path.join(cfg.envDir(c.name),'managed.json')),files=fs.readdirSync(home);let tick=1000;
 const deps={now:()=>tick,service:()=>({loaded:true,running:true,pid:12}),region:()=>({enabled:false}),status:async()=>({state:'blocked',reason:'Validation failed: Exit probe timeout',pid:12,expiresAt:0,checkedAt:'fixture'})};
 const first=await status.snapshot(c,deps);assert.equal(first.state,'blocked');assert.match(first.reason,/timeout/);assert.equal(first.routeFresh,false);assert.equal(first.observedAt,1000);assert.equal(first.readOnly,true);
 tick=2000;const next=await status.snapshot(c,{...deps,status:async()=>({state:'ready',reason:null,pid:12,expiresAt:5000})});assert.equal(next.routeFresh,true);assert.equal(next.state,'ready');assert.equal(next.reason,null);assert.deepEqual(fs.readFileSync(path.join(cfg.envDir(c.name),'managed.json')),before);assert.deepEqual(fs.readdirSync(home),files);
});
test('expired records, wrong service PID and unavailable Guard never become a passing observation',async t=>{
 const {c}=fixture(t),deps={now:()=>10000,service:()=>({loaded:true,running:true,pid:12}),region:()=>({enabled:false})};
 const expired=await status.snapshot(c,{...deps,status:async()=>({state:'ready',pid:12,expiresAt:9000})});assert.equal(expired.state,'expired');assert.equal(expired.routeFresh,false);
 const mismatch=await status.snapshot(c,{...deps,status:async()=>({state:'ready',pid:15,expiresAt:20000})});assert.equal(mismatch.state,'ready');assert.equal(mismatch.routeFresh,false);
 const missing=await status.snapshot(c,{...deps,status:async()=>{throw Error('Guard service is unavailable');}});assert.equal(missing.state,'unavailable');assert.equal(missing.routeFresh,false);assert.equal(missing.service.running,true);assert.equal(missing.pid,null);
});
test('real loopback status adapter uses only the Guard status endpoint and reports blocked state as JSON success',async t=>{
 const http=require('node:http'),{spawn}=require('node:child_process'),{c}=fixture(t),server=http.createServer((req,res)=>{assert.equal(req.url,'/_cac/status');res.setHeader('Content-Type','application/json');res.end(JSON.stringify({name:c.name,configHash:cfg.fingerprint(c),state:'blocked',reason:'fixture failure',pid:process.pid,expiresAt:0}));});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const changed={...c,guardPort:server.address().port};cfg.writeJSON(path.join(cfg.envDir(c.name),'managed.json'),changed);
 server.removeAllListeners('request');server.on('request',(req,res)=>{assert.equal(req.url,'/_cac/status');res.end(JSON.stringify({name:c.name,configHash:cfg.fingerprint(changed),state:'blocked',reason:'fixture failure',pid:process.pid,expiresAt:0}));});
 const response=await new Promise((resolve,reject)=>{const child=spawn(process.execPath,[path.join(__dirname,'../bin/desktop.cjs'),'live-status',c.name],{env:process.env});let out='';child.stdout.on('data',b=>out+=b);child.on('error',reject);child.on('exit',code=>resolve({code,out}));});assert.equal(response.code,0);const value=JSON.parse(response.out);assert.equal(value.environment,c.name);assert.equal(value.state,'blocked');assert.equal(value.reason,'fixture failure');assert.equal(value.readOnly,true);
});
test('desktop exposes safe private network observation without claiming an exit probe',async t=>{
 const {c}=fixture(t),observation={kind:'network-changed',reason:'物理网络变化，等待重新验证',generation:2,checkedAt:'fixture',pollingOnly:true,systemNetworkModified:false};
 const s=await status.snapshot(c,{now:()=>1000,service:()=>({loaded:true,running:true,pid:12}),region:()=>({enabled:false}),status:async()=>({state:'blocked',reason:observation.reason,pid:12,expiresAt:0,networkObservation:observation})});
 assert.deepEqual(s.networkObservation,observation);assert.equal(s.readOnly,true);assert.equal(s.routeFresh,false);
});
