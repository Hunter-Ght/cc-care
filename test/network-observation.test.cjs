'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {create}=require('../runtime/network-observation.cjs');
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
test('physical address or gateway generations invalidate confirmation without exposing network inputs',()=>{
 let at=100000,signature=hash('ipv4-a/gateway-a'),failed=false;
 const observer=create({ttlMs:15000,engine:{interfaceName:'en0'}},{now:()=>at,readBinding:()=>{if(failed)throw Error('private-ip-do-not-expose');return {signature,interfaceName:'en0',scopedRouteChecked:true};}});
 let s=observer.sample();assert.equal(s.invalidated,false);assert.equal(s.status.kind,'checking');assert.equal(observer.confirm(s.token),true);
 at+=1000;s=observer.sample();assert.equal(s.status.kind,'ready');assert.equal(s.invalidated,false);
 for(const value of ['ipv4-b/gateway-a','ipv4-b/gateway-b']){signature=hash(value);at+=1000;const next=observer.sample();assert.equal(next.invalidated,true);assert.equal(next.status.kind,'network-changed');assert.equal(observer.confirm(s.token),false);assert.equal(observer.confirm(next.token),true);s=next;}
 failed=true;at+=1000;s=observer.sample();assert.equal(s.available,false);assert.equal(s.status.kind,'interface-unavailable');assert.equal(observer.confirm(s.token),false);assert.equal(JSON.stringify(s).includes('private-ip'),false);
 failed=false;at+=1000;s=observer.sample();assert.equal(s.invalidated,true);assert.equal(observer.confirm(s.token),true);
});
test('sleep-sized polling gaps and backwards time invalidate a previously confirmed generation',()=>{
 let at=100000;const o=create({ttlMs:15000,engine:{interfaceName:'en0'}},{now:()=>at,maxGapMs:5000,readBinding:()=>({signature:hash('physical'),interfaceName:'en0',scopedRouteChecked:true})});
 let s=o.sample();o.confirm(s.token);at+=6000;let next=o.sample();assert.equal(next.invalidated,true);assert.equal(next.status.kind,'network-changed');assert.match(next.reason,/休眠/);assert.equal(o.confirm(s.token),false);o.confirm(next.token);
 s=next;at-=1;next=o.sample();assert.equal(next.invalidated,true);assert.equal(o.confirm(s.token),false);
});
test('malformed observations or an unexpected interface never grant confirmation',()=>{
 for(const observation of [null,{signature:'raw-address',interfaceName:'en0',scopedRouteChecked:true},{signature:hash('x'),interfaceName:'utun5',scopedRouteChecked:true},{signature:hash('x'),interfaceName:'en0',scopedRouteChecked:false}]){
  const o=create({ttlMs:15000,engine:{interfaceName:'en0'}},{readBinding:()=>observation});const s=o.sample();assert.equal(s.available,false);assert.equal(o.confirm(s.token),false);
 }
});
test('source expiry is distinct from interface failure and raw errors never enter status',()=>{
 for(const [code,kind]of [['CC_ENGINE_NODE_CHANGED','node-changed'],['CC_ENGINE_SOURCE_EXPIRED','source-expired'],['CC_ENGINE_SOURCE_CHANGED','source-unavailable'],['CC_ENGINE_INTERFACE_UNAVAILABLE','interface-unavailable']]){
  const o=create({ttlMs:15000,engine:{interfaceName:'en0'}},{readBinding:()=>{throw Object.assign(Error('private-node-address-or-password'),{code});}}),s=o.sample();
  assert.equal(s.available,false);assert.equal(s.status.kind,kind);assert.equal(JSON.stringify(s).includes('private-node-address-or-password'),false);assert.equal(o.confirm(s.token),false);
 }
});
test('exit validation failure clears ready without inventing a physical generation or hiding source failure',()=>{
 let failed=false;
 const o=create({ttlMs:15000,engine:{interfaceName:'en0'}},{readBinding:()=>{if(failed)throw Object.assign(Error('hidden'),{code:'CC_ENGINE_SOURCE_EXPIRED'});return {signature:hash('same-network'),interfaceName:'en0',scopedRouteChecked:true};}});
 const first=o.sample();o.confirm(first.token);assert.equal(o.status().kind,'ready');
 const rejected=o.reject();assert.equal(rejected.kind,'checking');assert.equal(rejected.generation,first.token);assert.equal(o.sample().status.kind,'checking');
 failed=true;o.sample();assert.equal(o.reject().kind,'source-expired');
});
test('slow local observation work does not manufacture a sleep gap; real idle gaps still revoke',()=>{
 let at=100000,offline=false;
 const o=create({ttlMs:15000,engine:{interfaceName:'en0'}},{now:()=>at,maxGapMs:5000,readBinding:()=>{at+=7000;if(offline)throw Error('offline');return {signature:hash('same-physical-route'),interfaceName:'en0',scopedRouteChecked:true};}});
 let s=o.sample();o.confirm(s.token);
 at+=1000;s=o.sample();assert.equal(s.invalidated,false);assert.equal(s.status.kind,'ready');
 offline=true;at+=1000;s=o.sample();assert.equal(s.available,false);
 at+=1000;s=o.sample();assert.equal(s.invalidated,false,'repeated slow failures do not add a synthetic gap');
 offline=false;at+=1000;s=o.sample();assert.equal(s.invalidated,true);o.confirm(s.token);
 at+=6000;const old=s.token;s=o.sample();assert.equal(s.invalidated,true);assert.notEqual(s.token,old);assert.equal(o.confirm(old),false);
});
