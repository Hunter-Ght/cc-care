'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const launch=require('../runtime/desktop-launch.cjs'),engine=require('../runtime/private-engine.cjs');

const c={name:'outer-fixture',engine:{interfaceName:'en0',transit:{name:'jp04'}}};
function deps(hop,over={}){
 const seen={starts:0,checks:0};
 return {seen,prepare:()=>({c}),assertSource:()=>{},status:async()=>({state:'blocked',reason:'Validation failed: Upstream closed before connection observation'}),
  outerReachable:async()=>hop,start:()=>{seen.starts++;},requestCheck:async()=>{seen.checks++;},sleep:async()=>{},...over};
}

test('an unreachable first hop is reported before Guard is asked to start or recheck',async()=>{
 const d=deps({role:'transit',name:'jp04',checked:true,reachable:false});
 await assert.rejects(launch.ready('outer-fixture',d),e=>e.code==='CC_ENGINE_OUTER_UNREACHABLE'&&/中转节点「jp04」从 en0 连不上/.test(e.message)&&/没有改走其他线路/.test(e.message)&&/暂时关闭中转/.test(e.message));
 assert.equal(d.seen.starts+d.seen.checks,0);
});

test('a reachable or unchecked first hop continues to the normal Guard validation',async()=>{
 for(const hop of [{role:'final',name:'us',checked:true,reachable:true},{role:'final',name:'hy',checked:false,reachable:null}]){
  let calls=0;const d=deps(hop,{status:async()=>calls++===0?null:{state:'ready',expiresAt:Date.now()+60000}});
  const s=await launch.ready('outer-fixture',d);
  assert.equal(s.state,'ready');assert.equal(d.seen.starts,1);
 }
});

test('an already fresh route is returned without probing the first hop',async()=>{
 let probes=0;const d=deps(null,{status:async()=>({state:'ready',expiresAt:Date.now()+60000}),outerReachable:async()=>{probes++;return {checked:true,reachable:false};}});
 assert.equal((await launch.ready('outer-fixture',d)).state,'ready');assert.equal(probes,0);
});

test('the explanation names the hop and its own way out',()=>{
 const single={engine:{interfaceName:'en0'}};
 const e=engine.outerUnreachable(single,{role:'final',name:'us-1'});
 assert.equal(e.code,'CC_ENGINE_OUTER_UNREACHABLE');assert.match(e.message,/出口节点「us-1」从 en0 连不上/);assert.match(e.message,/更换节点/);assert.doesNotMatch(e.message,/中转/);
});
