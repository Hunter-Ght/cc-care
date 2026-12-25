'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{resolve,read}=require('../runtime/desktop-nodes.cjs');
const party={id:'party',sockets:['/old.sock','/current.sock'],configs:[],runtimeConfigFile:'/party/work/config.yaml',directories:['/party'],coreKind:'mihomo'};
test('first-use read resolves current Party process among stale sockets without using Verge',()=>{
 const selected=resolve({proxyClient:'party'},[{id:'verge',sockets:['/verge.sock']},party],(c,s)=>{assert.equal(c.proxyClient,'party');assert.equal(s.runtimeConfigFile,party.runtimeConfigFile);return [{socket:'/current.sock'}];});
 assert.deepEqual(selected.controller,{socketPath:'/current.sock'});
});
test('after Party restart automatic reading refreshes a saved socket even if the old path still exists',()=>{
 const input={proxyClient:'party',socket:'/old.sock',autoDetect:true};
 assert.equal(resolve(input,[party],()=>[{socket:'/current.sock'}]).socket,'/current.sock');
 assert.throws(()=>resolve(input,[party],()=>[{socket:'/old.sock'},{socket:'/current.sock'}]),/多个所选 Clash/);
});
test('ambiguous or absent endpoints explain recovery instead of choosing a different client',()=>{
 assert.throws(()=>resolve({proxyClient:'party'},[party],()=>[]),/多个 Clash 控制接口/);
 assert.throws(()=>resolve({proxyClient:'party'},[party],()=>[{socket:'/a'},{socket:'/b'}]),/多个所选 Clash 运行实例/);
 assert.throws(()=>resolve({proxyClient:'party'},[{id:'party',configs:[],sockets:[]},{id:'verge',sockets:['/verge.sock']}]),/没有找到 Clash 控制接口/);
 assert.throws(()=>resolve({},[party]),/先选择/);
});
test('duplicate discovered HTTP URLs count as one endpoint and manual choices remain scoped',()=>{
 const row={id:'party',sockets:[],configs:[{controllerURL:'http://127.0.0.1:9090/'},{controllerURL:'http://127.0.0.1:9090/'}]};
 assert.equal(resolve({proxyClient:'party'},[row]).controller.url,'http://127.0.0.1:9090/');
 assert.throws(()=>resolve({proxyClient:'party',controllerURL:'http://example.com:9090'},[row]),/不属于所选客户端/);
 assert.throws(()=>resolve({proxyClient:'party',socket:'/verge.sock'},[row]),/不属于所选客户端/);
 assert.throws(()=>resolve({proxyClient:'party',socket:'/current.sock',controllerURL:'http://127.0.0.1:9090'},[party]),/只能选择一种/);
});
test('each read rediscovers endpoints and exports node metadata without credentials',async()=>{
 let calls=0,inventoryCalls=0;
 const deps={discover:()=>{calls++;return [party];},processes:()=>[{socket:'/current.sock'}],inventory:async c=>{inventoryCalls++;assert.equal(c.controller.socketPath,'/current.sock');return {proxies:{Airport:{type:'Vless',password:'never-export'}},providers:{isp_2:{proxies:[{name:'ISP',type:'Vless',password:'never-export'}]}}};}};
 const result=await read({proxyClient:'party'},deps);await read({proxyClient:'party'},deps);
 assert.equal(calls,2);assert.equal(inventoryCalls,2);assert.equal(result.socket,'/current.sock');assert.equal(result.nodes.length,2);assert.ok(!JSON.stringify(result).includes('never-export'));
});
test('failed detection never sends a controller request and authentication errors offer a next step',async()=>{
 let contacted=false;await assert.rejects(read({proxyClient:'party'},{discover:()=>[party],processes:()=>[],inventory:()=>{contacted=true;}}),/多个 Clash 控制接口/);assert.equal(contacted,false);
 await assert.rejects(read({proxyClient:'party'},{discover:()=>[party],processes:()=>[{socket:'/current.sock'}],inventory:async()=>{throw Error('Controller HTTP 401');}}),/密钥文件/);
});
