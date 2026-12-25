'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const endpoint=require('../runtime/node-endpoint.cjs');

const node={name:'jp',type:'anytls',server:'entry.example.com',port:494,password:'x'};
const interfaces={en0:[{family:'IPv4',internal:false,address:'192.168.0.104',netmask:'255.255.255.0'}],utun9:[{family:'IPv4',internal:false,address:'198.18.0.1',netmask:'255.255.255.252'}]};
function deps(answers,reachable,calls={lookups:[],probes:[]}){
 return {networkInterfaces:()=>interfaces,calls,
  lookup:async(host,{resolver,localAddress})=>{calls.lookups.push({host,resolver:resolver.url,localAddress});const a=answers[resolver.host];if(a instanceof Error)throw a;return a;},
  reach:async(ip,port,localAddress)=>{calls.probes.push({ip,port,localAddress});return reachable.includes(ip);}};
}

test('every query and probe leaves from the selected interface, never the default route',async()=>{
 const d=deps({'223.5.5.5':['182.255.60.58'],'1.12.12.12':['182.255.60.58'],'1.1.1.1':['185.241.40.45']},['182.255.60.58']);
 const pin=await endpoint.resolveEndpoint(node,'en0',d);
 assert.equal(pin.address,'182.255.60.58');
 assert.equal(pin.domain,'entry.example.com');
 assert.equal(pin.resolver,'https://223.5.5.5/resolve');
 assert.deepEqual(d.calls.lookups.map(x=>x.resolver),endpoint.RESOLVERS.map(r=>r.url));
 assert.ok(d.calls.lookups.every(x=>x.localAddress==='192.168.0.104'));
 assert.ok(d.calls.probes.every(x=>x.localAddress==='192.168.0.104'&&x.port===494));
 assert.doesNotThrow(()=>endpoint.validate(pin));
});

test('an address that only works through another route is never pinned',async()=>{
 // The incident: 1.1.1.1 only answered through a TUN and its address was unreachable from en0.
 const d=deps({'223.5.5.5':new Error('timeout'),'1.12.12.12':new Error('timeout'),'1.1.1.1':['185.241.40.45']},[]);
 await assert.rejects(endpoint.resolveEndpoint(node,'en0',d),e=>e.code==='CC_ENDPOINT_UNREACHABLE'&&/en0 都连不上/.test(e.message)&&/不会改走日常 Clash/.test(e.message));
});

test('a reachable minority answer wins over an unreachable majority',async()=>{
 const d=deps({'223.5.5.5':['114.94.203.36'],'1.12.12.12':['114.94.203.36'],'1.1.1.1':['183.232.253.16']},['183.232.253.16']);
 assert.equal((await endpoint.resolveEndpoint(node,'en0',d)).address,'183.232.253.16');
});

test('a private or reserved answer from any resolver stops resolution',async()=>{
 for(const bad of ['10.0.0.1','127.0.0.1','198.18.0.5','169.254.1.1']){
  const d=deps({'223.5.5.5':['182.255.60.58'],'1.12.12.12':[bad],'1.1.1.1':['182.255.60.58']},['182.255.60.58',bad]);
  await assert.rejects(endpoint.resolveEndpoint(node,'en0',d),/非公网地址/);
  assert.equal(d.calls.probes.length,0,'nothing is dialled after a poisoned answer');
 }
});

test('no resolver answer and no usable interface both refuse without a system DNS fallback',async()=>{
 const err=new Error('down');
 await assert.rejects(endpoint.resolveEndpoint(node,'en0',deps({'223.5.5.5':err,'1.12.12.12':err,'1.1.1.1':err},[])),e=>e.code==='CC_ENDPOINT_DNS_UNAVAILABLE'&&/不会改用系统 DNS/.test(e.message));
 await assert.rejects(endpoint.resolveEndpoint(node,'en5',deps({},[])),e=>e.code==='CC_ENGINE_INTERFACE_UNAVAILABLE');
 const certificate=Object.assign(new Error('cert'),{code:'CC_TLS_CERTIFICATE'});
 await assert.rejects(endpoint.resolveEndpoint(node,'en0',deps({'223.5.5.5':certificate,'1.12.12.12':err,'1.1.1.1':err},[])),e=>e===certificate);
});

test('UDP-only nodes take the agreed address without a TCP probe',async()=>{
 const d=deps({'223.5.5.5':['114.94.203.36'],'1.12.12.12':['114.94.203.36'],'1.1.1.1':['183.232.253.16']},[]);
 const pin=await endpoint.resolveEndpoint({name:'hy',type:'hysteria2',server:'entry.example.com',port:443,password:'x'},'en0',d);
 assert.equal(pin.address,'114.94.203.36');assert.equal(d.calls.probes.length,0);
});

test('pins name a known resolver; legacy Cloudflare pins stay valid',()=>{
 const base={domain:'entry.example.com',address:'182.255.60.58',resolvedAt:Date.now()};
 for(const r of endpoint.RESOLVERS)assert.doesNotThrow(()=>endpoint.validate({...base,resolver:r.url}));
 assert.doesNotThrow(()=>endpoint.validate({...base,resolver:endpoint.RESOLVER}));
 assert.throws(()=>endpoint.validate({...base,resolver:'https://8.8.8.8/resolve'}),/无效/);
});

function fakeRequest(body,seen){
 return (url,options,callback)=>{seen.push({url,localAddress:options.localAddress});const req=new EventEmitter();req.end=()=>{const res=new EventEmitter();res.statusCode=200;res.headers={};res.destroy=()=>{};callback(res);res.emit('data',Buffer.from(JSON.stringify(body)));res.emit('end');};req.destroy=()=>{};return req;};
}
test('both JSON answer shapes parse and the query is bound to the local address',async()=>{
 const answer=[{name:'entry.example.com.',type:1,data:'182.255.60.58'}],seen=[];
 const ali=await endpoint.lookup('entry.example.com',{resolver:endpoint.RESOLVERS[0],localAddress:'192.168.0.104',tlsOptions:{},request:fakeRequest({Status:0,Question:{name:'entry.example.com.',type:1},Answer:answer},seen)});
 const pod=await endpoint.lookup('entry.example.com',{resolver:endpoint.RESOLVERS[1],localAddress:'192.168.0.104',tlsOptions:{},request:fakeRequest({Status:0,Question:[{name:'entry.example.com.',type:1}],Answer:answer},seen)});
 assert.deepEqual(ali,['182.255.60.58']);assert.deepEqual(pod,['182.255.60.58']);
 assert.ok(seen[0].url.startsWith('https://223.5.5.5/resolve?name=entry.example.com'));
 assert.ok(seen.every(x=>x.localAddress==='192.168.0.104'));
 await assert.rejects(endpoint.lookup('entry.example.com',{resolver:endpoint.RESOLVERS[0],tlsOptions:{},request:fakeRequest({Status:0,Question:{name:'other.example.com.',type:1},Answer:answer},[])}));
});

test('a CNAME-only answer can resolve to a public IPv4 through the same encrypted resolver',async()=>{
 const host=node.server,alias='alias.example.com',requests=[];
 const request=(url,options,callback)=>{
  const {searchParams}=new URL(url),target=searchParams.get('name');
  assert.equal(searchParams.get('type'),'A');
  return fakeRequest({
   Status:0,Question:[{name:target,type:1}],Answer:target===host
    ?[{name:host,type:5,data:alias}]
    :[{name:alias,type:1,data:'182.255.60.58'}]
  },requests)(url,options,callback);
 };
 const resolver=endpoint.RESOLVERS[0],localAddress='192.168.0.104';
 assert.deepEqual(await endpoint.lookup(host,{resolver,localAddress,tlsOptions:{},request}),['182.255.60.58']);
 assert.deepEqual(requests.map(({url,localAddress})=>[url,localAddress]),[
  [resolver.url+'?name='+host+'&type=A',localAddress],
  [resolver.url+'?name='+alias+'&type=A',localAddress]
 ]);
});

test('a completed negative IPv4 response is distinct from a resolver connection failure',async()=>{
 const seen=[],host=node.server;
 const lookup=(resolver,body)=>endpoint.lookup(host,{resolver,tlsOptions:{},request:fakeRequest(body,seen)});
 const negative={Status:0,Question:{name:host,type:1},Answer:[{name:host,type:5,data:'alias.example.com'}],Authority:[{type:6}]};
 await assert.rejects(lookup(endpoint.RESOLVERS[0],negative),{code:'CC_ENDPOINT_DNS_NO_IPV4'});
 assert.equal(seen.length,1);
 const options=deps({},[]);
 options.lookup=async(_host,{resolver})=>{
  if(resolver===endpoint.RESOLVERS[2])throw Object.assign(Error('redact this'),{code:'CC_ENDPOINT_DNS_NETWORK'});
  return lookup(resolver,negative);
 };
 await assert.rejects(endpoint.resolveEndpoint(node,'en0',options,'中转节点'),error=>
  error.code==='CC_ENDPOINT_DNS_NO_IPV4'&&/中转节点/.test(error.message)&&/阿里 DNS：无 IPv4 A 记录/.test(error.message)&&
  /Cloudflare：HTTPS 连接失败/.test(error.message)&&!error.message.includes('redact this')&&!error.message.includes(host));
 assert.equal(options.calls.probes.length,0);
});

test('a real resolver response containing a reserved IPv4 vetoes a usable answer elsewhere',async()=>{
 const options=deps({'223.5.5.5':['182.255.60.58'],'1.1.1.1':['182.255.60.58']},['182.255.60.58']);
 const fixtureLookup=options.lookup;
 options.lookup=(host,query)=>query.resolver===endpoint.RESOLVERS[1]
  ?endpoint.lookup(host,{...query,tlsOptions:{},request:fakeRequest({Status:0,Question:{name:host,type:1},Answer:[{name:host,type:1,data:'198.18.0.1'}]},[])})
  :fixtureLookup(host,query);
 await assert.rejects(endpoint.resolveEndpoint(node,'en0',options),{code:'CC_ENDPOINT_DNS_UNSAFE'});
 assert.equal(options.calls.probes.length,0);
});

test('reach reports only a completed connection',async()=>{
 const net=require('node:net'),server=net.createServer(s=>s.destroy());await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const port=server.address().port;
 assert.equal(await endpoint.reach('127.0.0.1',port,'127.0.0.1'),true);
 await new Promise(r=>server.close(r));
 assert.equal(await endpoint.reach('127.0.0.1',port,'127.0.0.1',{timeoutMs:500}),false);
});
