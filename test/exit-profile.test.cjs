'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const cfg=require('../runtime/config.cjs'),profile=require('../runtime/exit-profile.cjs');
async function fixture(fn){const previous=process.env.CAC_HOME,home=fs.mkdtempSync(path.join(os.tmpdir(),'cac-exit-profile-'));process.env.CAC_HOME=home;
 try{const c=cfg.create('work',{expectedNode:'fixture',expectedCountry:'US',mode:'guarded'});c.guardPort=17999;await fn(c);}finally{if(previous===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=previous;fs.rmSync(home,{recursive:true,force:true});}}
const ready=c=>({state:'ready',expiresAt:Date.now()+30000,configHash:cfg.fingerprint(c),pid:42,ip:'203.0.113.9'});
const answers=(over={})=>async(host,target)=>{
 if(host==='ipinfo.io')return {ip:'203.0.113.9',country:'US',org:'AS7922 Comcast Cable Communications, LLC',...(over.ipinfo||{})};
 if(host==='www.peeringdb.com')return {data:[{asn:7922,info_type:'Cable/DSL/ISP'}],...(over.peeringdb||{})};
 throw Error('unexpected host '+host);
};
test('exit profile needs explicit acknowledgement and sends nothing while the route is not verified',()=>fixture(async c=>{
 let asked=0;const request=async()=>{asked++;return {};};
 await assert.rejects(profile.check(c,{status:async()=>ready(c),request}),/请先确认/);
 for(const bad of [{state:'blocked'},{state:'ready',expiresAt:Date.now()-1},{configHash:'other'},{ip:'not-an-ip'}])
  await assert.rejects(profile.check(c,{acknowledge:true,status:async()=>({...ready(c),...bad}),request}),/没有发出任何查询/);
 assert.equal(asked,0,'no third-party request without a verified route');
}));
test('exit profile reports the network, labels ISP honestly and stores a masked-safe record',()=>fixture(async c=>{
 const r=await profile.check(c,{acknowledge:true,status:async()=>ready(c),request:answers()});
 assert.equal(r.asn,'AS7922');assert.equal(r.kind,'isp');assert.equal(r.ipMatchesGuard,true);assert.equal(r.residentialVerified,false);assert.match(r.label,/没有核实/);
 assert.ok(!JSON.stringify(r).includes('203.0.113.9'),'the exit address is never stored');
 assert.equal(profile.status(c).state,'recorded');
 // A changed profile invalidates the stored result.
 const file=path.join(cfg.envDir(c.name),'protection','exit-profile.json');cfg.writeJSON(file,{...cfg.readJSON(file),profileHash:'0'.repeat(64)});assert.equal(profile.status(c).state,'none');
}));
test('hosting networks, unknown types, address mismatch and PeeringDB failure never claim residential',()=>fixture(async c=>{
 let r=await profile.check(c,{acknowledge:true,status:async()=>ready(c),persist:false,request:answers({peeringdb:{data:[{asn:7922,info_type:'Content'}]}})});assert.equal(r.kind,'hosting');
 r=await profile.check(c,{acknowledge:true,status:async()=>ready(c),persist:false,request:answers({ipinfo:{ip:'198.51.100.7'}})});assert.equal(r.ipMatchesGuard,false);
 r=await profile.check(c,{acknowledge:true,status:async()=>ready(c),persist:false,request:async(h,t)=>{if(h==='www.peeringdb.com')throw Error('down');return answers()(h,t);}});assert.equal(r.kind,'unknown');assert.equal(r.networkType,null);
 await assert.rejects(profile.check(c,{acknowledge:true,status:async()=>ready(c),request:answers({ipinfo:{org:'no asn here'}})}),/没有取得/);
 assert.equal(profile.classify('Cable/DSL/ISP').kind,'isp');assert.equal(profile.classify('weird').kind,'unknown');
}));
test('a connection change during the lookup stores nothing',()=>fixture(async c=>{
 let n=0;const status=async()=>({...ready(c),pid:n++?43:42});
 await assert.rejects(profile.check(c,{acknowledge:true,status,request:answers()}),/状态变化/);assert.equal(profile.status(c).state,'none');
}));
