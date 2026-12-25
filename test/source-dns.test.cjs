'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const dgram=require('node:dgram'),net=require('node:net');
const src=require('../runtime/source-dns.cjs'),endpoint=require('../runtime/node-endpoint.cjs');

const node={name:'jp',type:'ss',server:'5.7.1.x.jp07-ae5.entry.provider-3a.example',port:494,cipher:'aes-128-gcm',password:'x'};
const interfaces={en0:[{family:'IPv4',internal:false,address:'192.168.0.104',netmask:'255.255.255.0'}]};

test('only domain policies for proxy servers are read, in Mihomo order',()=>{
 const dns={
  nameserver:['223.5.5.5'],
  'nameserver-policy':{
   '+.provider-3a.example':'tcp://ns.provider.example:8080',
   'geosite:cn':['223.5.5.5'],
   'rule-set:ads':'rcode://success',
   'a.example,*.b.example':['tls://9.9.9.9','https://dns.example/q?x=1','udp://1.1.1.1#proxy','dhcp://en0','udp://10.0.0.1','user:pw@1.2.3.4'],
  }};
 const h=src.hints(dns);
 assert.deepEqual(h.map(x=>x.pattern),['+.provider-3a.example','a.example','*.b.example']);
 assert.deepEqual(h[0].servers,[{scheme:'tcp',host:'ns.provider.example',port:8080}]);
 assert.deepEqual(h[1].servers,[{scheme:'tls',host:'9.9.9.9',port:853},{scheme:'https',host:'dns.example',port:443,path:'/q'}]);
 // With proxy-server-nameserver set, Mihomo uses its own policy table instead.
 assert.deepEqual(src.hints({...dns,'proxy-server-nameserver':['1.1.1.1'],'proxy-server-nameserver-policy':{'x.example':'8.8.8.8'}}).map(x=>x.pattern),['x.example']);
 assert.deepEqual(src.hints({...dns,'proxy-server-nameserver':['1.1.1.1']}),[]);
 for(const bad of [null,[],'x',{'nameserver-policy':[]}])assert.deepEqual(src.hints(bad),[]);
});

test('patterns match like Mihomo and the most specific one wins',()=>{
 assert.ok(src.matches('+.a.example','a.example'));assert.ok(src.matches('+.a.example','x.y.a.example'));
 assert.ok(!src.matches('.a.example','a.example'));assert.ok(src.matches('.a.example','x.y.a.example'));
 assert.ok(src.matches('*.a.example','x.a.example'));assert.ok(!src.matches('*.a.example','x.y.a.example'));
 assert.ok(!src.matches('a.example','x.a.example'));assert.ok(!src.matches('+.a.example','xa.example'));
 const list=[{pattern:'+.example',servers:[{scheme:'udp',host:'1.1.1.1',port:53}]},{pattern:'+.provider-3a.example',servers:[{scheme:'tcp',host:'8.8.8.8',port:53}]}];
 assert.equal(src.serversFor(list,node.server)[0].host,'8.8.8.8');
 assert.deepEqual(src.serversFor(list,'other.test'),[]);
});

function answer(query,records,{rcode=0,id,qname}={}){
 const q=query.subarray(12);let end=0;while(q[end]!==0)end+=q[end]+1;const question=q.subarray(0,end+5);
 const head=Buffer.alloc(12);head.writeUInt16BE(id??query.readUInt16BE(0),0);head.writeUInt16BE(0x8180|rcode,2);head.writeUInt16BE(1,4);head.writeUInt16BE(records.length,6);
 const name=n=>Buffer.concat([...n.split('.').map(l=>Buffer.concat([Buffer.from([l.length]),Buffer.from(l)])),Buffer.from([0])]);
 const body=records.map(r=>{const data=r.type===1?Buffer.from(r.data.split('.').map(Number)):name(r.data);const h=Buffer.alloc(10);h.writeUInt16BE(r.type,0);h.writeUInt16BE(1,2);h.writeUInt32BE(60,4);h.writeUInt16BE(data.length,8);return Buffer.concat([r.name==='@'?Buffer.from([0xc0,12]):name(r.name),h,data]);});
 return Buffer.concat([head,qname?name(qname).subarray(0,0):Buffer.alloc(0),question,...body]);
}
const qname=b=>{let o=12,l=[];while(b[o]){l.push(b.toString('latin1',o+1,o+1+b[o]));o+=b[o]+1;}return l.join('.');};

async function udpServer(handler){
 const s=dgram.createSocket('udp4');s.on('message',(m,r)=>{const out=handler(m,qname(m));if(out)s.send(out,r.port,r.address);});
 await new Promise(r=>s.bind(0,'127.0.0.1',r));return s;
}
async function tcpServer(handler){
 const s=net.createServer(c=>{let b=Buffer.alloc(0);c.on('data',d=>{b=Buffer.concat([b,d]);if(b.length>=2&&b.length>=b.readUInt16BE(0)+2){const m=b.subarray(2,b.readUInt16BE(0)+2);const out=handler(m,qname(m));c.end(Buffer.concat([Buffer.from([out.length>>8,out.length&0xff]),out]));}});});
 await new Promise(r=>s.listen(0,'127.0.0.1',r));return s;
}

test('UDP and TCP resolvers answer from the bound address, following CNAME with the same resolver',async()=>{
 const seen=[];
 const handler=(m,name)=>{seen.push(name);return name==='gtm.provider.example'?answer(m,[{name:'@',type:1,data:'27.44.127.109'}]):answer(m,[{name:'@',type:5,data:'gtm.provider.example'}]);};
 const u=await udpServer(handler),t=await tcpServer(handler);
 try{
  for(const [scheme,port] of [['udp',u.address().port],['tcp',t.address().port]]){
   seen.length=0;
   const a=await src.resolveWith({scheme,host:'ns.provider.example',port},node.server,{address:'127.0.0.1',localAddress:'127.0.0.1',timeoutMs:2000});
   assert.deepEqual(a,['27.44.127.109']);assert.deepEqual(seen,[node.server,'gtm.provider.example']);
  }
 }finally{u.close();t.close();}
});

test('non-public, empty, mismatched and refused answers are refused',async()=>{
 const cases=[
  [(m)=>answer(m,[{name:'@',type:1,data:'10.0.0.5'}]),'CC_ENDPOINT_DNS_UNSAFE'],
  [(m)=>answer(m,[{name:'@',type:1,data:'198.18.0.9'}]),'CC_ENDPOINT_DNS_UNSAFE'],
  [(m)=>answer(m,[]),'CC_ENDPOINT_DNS_NO_IPV4'],
  [(m)=>answer(m,[],{rcode:3}),'CC_ENDPOINT_DNS_NO_IPV4'],
  [(m)=>answer(m,[],{rcode:5}),'CC_ENDPOINT_DNS_STATUS'],
  [(m)=>answer(m,[{name:'@',type:1,data:'27.44.127.109'}],{id:(m.readUInt16BE(0)+1)&0xffff}),'CC_ENDPOINT_DNS_RESPONSE'],
 ];
 for(const [handler,code] of cases){
  const t=await tcpServer(handler);
  try{await assert.rejects(src.resolveWith({scheme:'tcp',host:'8.8.8.8',port:t.address().port},node.server,{address:'127.0.0.1',localAddress:'127.0.0.1',timeoutMs:2000}),e=>e.code===code);}
  finally{t.close();}
 }
});

function deps(publicAnswers,source,reachable,calls={lookups:[],source:[],probes:[]}){
 return {networkInterfaces:()=>interfaces,calls,
  lookup:async(host,{resolver})=>{calls.lookups.push(host);const a=publicAnswers[resolver.host];if(a instanceof Error)throw a;return a;},
  sourceResolve:async(s,host,o)=>{calls.source.push({server:s.scheme+'://'+s.host,host,localAddress:o.localAddress});if(source instanceof Error)throw source;return source;},
  reach:async(ip,port,localAddress)=>{calls.probes.push({ip,localAddress});return reachable.includes(ip);}};
}
const empty=Object.assign(new Error('empty'),{code:'CC_ENDPOINT_DNS_NO_IPV4'});
const publicEmpty={'223.5.5.5':empty,'1.12.12.12':empty,'1.1.1.1':Object.assign(new Error('t'),{code:'CC_ENDPOINT_DNS_TIMEOUT'})};
const policies=[{pattern:'+.provider-3a.example',servers:[{scheme:'tcp',host:'ns.provider.example',port:8080}]}];

test('the incident: public resolvers are empty, the source resolver answers and the transit is pinned',async()=>{
 const d=deps(publicEmpty,['27.44.127.109'],['27.44.127.109']);
 const pin=await endpoint.resolveEndpoint(node,'en0',{...d,sourceDNS:{policies,allowPlaintext:true}},'中转节点');
 assert.equal(pin.address,'27.44.127.109');
 assert.equal(pin.resolver,'source-dns:tcp://ns.provider.example:8080');
 assert.deepEqual(d.calls.source.map(x=>x.localAddress),['192.168.0.104']);
 assert.deepEqual(d.calls.lookups,[],'public resolvers are not asked when the source resolver answers');
 assert.doesNotThrow(()=>endpoint.validate(pin));
 assert.throws(()=>endpoint.validate(pin,{finalHop:true}),/未加密 DNS/);
});

test('the final hop never uses a plaintext source resolver, but may use an encrypted one',async()=>{
 const d=deps(publicEmpty,['27.44.127.109'],['27.44.127.109']);
 await assert.rejects(endpoint.resolveEndpoint(node,'en0',{...d,sourceDNS:{policies,allowPlaintext:false}},'最终出口节点'),e=>e.code==='CC_ENDPOINT_DNS_NO_IPV4'&&/最终出口节点不使用未加密 DNS/.test(e.message));
 assert.equal(d.calls.source.length,0);
 const tls=[{pattern:'+.provider-3a.example',servers:[{scheme:'tls',host:'ns.provider.example',port:853}]}];
 const pin=await endpoint.resolveEndpoint(node,'en0',{...deps(publicEmpty,['27.44.127.109'],['27.44.127.109']),sourceDNS:{policies:tls,allowPlaintext:false}},'最终出口节点');
 assert.doesNotThrow(()=>endpoint.validate(pin,{finalHop:true}));
});

test('a poisoned source answer stops everything; a failing source falls back to public resolvers',async()=>{
 const poisoned=deps(publicEmpty,['10.1.2.3'],['10.1.2.3']);
 await assert.rejects(endpoint.resolveEndpoint(node,'en0',{...poisoned,sourceDNS:{policies,allowPlaintext:true}},'中转节点'),e=>e.code==='CC_ENDPOINT_DNS_UNSAFE');
 assert.equal(poisoned.calls.probes.length,0);
 const fallback=deps({'223.5.5.5':['182.255.60.58'],'1.12.12.12':['182.255.60.58'],'1.1.1.1':empty},Object.assign(new Error('t'),{code:'CC_ENDPOINT_DNS_TIMEOUT'}),['182.255.60.58']);
 const pin=await endpoint.resolveEndpoint(node,'en0',{...fallback,sourceDNS:{policies,allowPlaintext:true}},'中转节点');
 assert.equal(pin.resolver,'https://223.5.5.5/resolve');
 const both=deps(publicEmpty,Object.assign(new Error('t'),{code:'CC_ENDPOINT_DNS_TIMEOUT'}),[]);
 await assert.rejects(endpoint.resolveEndpoint(node,'en0',{...both,sourceDNS:{policies,allowPlaintext:true}},'中转节点'),e=>/订阅指定 DNS：ns\.provider\.example 查询超时/.test(e.message)&&/不会改用系统 DNS/.test(e.message));
});

test('domains without a matching policy keep the public resolvers only',async()=>{
 const d=deps({'223.5.5.5':['182.255.60.58'],'1.12.12.12':['182.255.60.58'],'1.1.1.1':empty},['9.9.9.9'],['182.255.60.58']);
 const pin=await endpoint.resolveEndpoint({...node,server:'entry.other.example'},'en0',{...d,sourceDNS:{policies,allowPlaintext:true}},'中转节点');
 assert.equal(pin.address,'182.255.60.58');assert.equal(d.calls.source.length,0);
});

test('source resolver pins are validated strictly',()=>{
 const base={domain:'entry.example.com',address:'182.255.60.58',resolvedAt:Date.now()};
 for(const r of ['source-dns:tcp://ns.example.com:8080','source-dns:https://dns.example.com:443','source-dns:udp://8.8.8.8:53'])assert.doesNotThrow(()=>endpoint.validate({...base,resolver:r}));
 for(const r of ['source-dns:tcp://10.0.0.1:53','source-dns:ftp://ns.example.com:21','source-dns:tcp://ns.example.com:0','source-dns:tcp://ns.example.com','source-dns:tcp://ns.example.com:53/x','https://8.8.8.8/dns-query'])assert.throws(()=>endpoint.validate({...base,resolver:r}),/核对记录无效/);
});

test('a downloaded subscription keeps only resolver policies for its own server domains',()=>{
 const YAML=require('../runtime/dependencies.cjs')('yaml'),subs=require('../runtime/subscriptions.cjs');
 const text=YAML.stringify({dns:{'enhanced-mode':'fake-ip',nameserver:['223.5.5.5'],'nameserver-policy':{'+.provider-3a.example':'tcp://ns.provider.example:8080','+.unrelated.example':'1.1.1.1','geosite:cn':'223.5.5.5'}},rules:['MATCH,DIRECT'],proxies:[node,{name:'ip',type:'ss',server:'1.2.3.4',port:1,cipher:'aes-128-gcm',password:'x'}]});
 const saved=YAML.parse(subs.parse(text).toString());
 assert.deepEqual(Object.keys(saved).sort(),['dns','proxies']);
 assert.deepEqual(saved.dns,{'nameserver-policy':{'+.provider-3a.example':['tcp://ns.provider.example:8080']}});
 assert.deepEqual(src.hints(saved.dns),[{pattern:'+.provider-3a.example',servers:[{scheme:'tcp',host:'ns.provider.example',port:8080}]}]);
 const plain=YAML.parse(subs.parse(YAML.stringify({proxies:[node]})).toString());
 assert.deepEqual(Object.keys(plain),['proxies']);
});

test('a malformed resolver fragment cannot discard a subscription or its valid resolver',()=>{
 const YAML=require('../runtime/dependencies.cjs')('yaml'),subs=require('../runtime/subscriptions.cjs');
 const config={proxies:[node],dns:{'nameserver-policy':{
  '+.provider-3a.example':['udp://1.1.1.1#%zz','tcp://ns.provider.example:8080']
 }}};
 const saved=YAML.parse(subs.parse(YAML.stringify(config)).toString());
 assert.equal(saved.proxies[0].name,node.name);
 assert.deepEqual(saved.dns,{'nameserver-policy':{'+.provider-3a.example':['tcp://ns.provider.example:8080']}});
});
