'use strict';
// Source-declared resolvers for proxy SERVER domains.
//
// Some providers publish node domains that only their own resolver answers
// (public resolvers get an empty answer on purpose). Clash/Mihomo clients
// follow the subscription's `nameserver-policy` for those names, so CC Care
// does the same, with narrower rules:
// - Only policy entries from the same source bytes as the node (the caller
//   passes the snapshot, whose hash the preview already binds) and only plain
//   domain patterns that match the node's server. geosite/rule-set keys, the
//   generic nameserver lists, proxied (`#name`) resolvers and other schemes
//   are ignored.
// - Used only during an explicit preview/refresh/probe to pick an address.
//   The result is pinned like every other endpoint; nothing here reaches the
//   private engine's runtime DNS, and Claude destinations never use it.
// - Queries leave from the selected physical interface (source-address
//   binding), never through system DNS or a TUN. A resolver named by domain
//   is located through the public encrypted resolvers first.
// - Answers must be public IPv4; any other address is a hard refusal.
// Callers decide whether a plaintext (udp/tcp) resolver is acceptable: the
// transit hop allows it (an altered address only breaks the route; the inner
// hop stays encrypted and Guard checks the fixed exit), the final hop does not.
const dgram=require('node:dgram'),net=require('node:net'),tls=require('node:tls'),https=require('node:https'),crypto=require('node:crypto');
const policy=require('./node-policy.cjs');

const MAX_POLICIES=64,MAX_SERVERS=4,MAX_HOPS=8,MAX_MESSAGE=16384;
const DEFAULT_PORT={udp:53,tcp:53,tls:853,https:443};
const canonical=v=>String(v).replace(/\.$/,'').toLowerCase();
const publicIP=ip=>require('./subscriptions.cjs').publicIPv4(ip);
const endpoint=()=>require('./node-endpoint.cjs');

// Mihomo's own parsing: bare host → udp://host, scheme://host[:port][/path][#fragment].
function server(raw){
 if(typeof raw!=='string'||!raw||raw.length>512||/[\s\0]/.test(raw))return null;
 let text=raw;
 if(!text.includes('://'))text='udp://'+text;
 let u;try{u=new URL(text);}catch{return null;}
 const scheme=u.protocol.slice(0,-1);
 if(!Object.hasOwn(DEFAULT_PORT,scheme))return null;
 // `#proxy` would send the query through a daily-client proxy; `#DIRECT` is what we do anyway.
 let fragment;try{fragment=decodeURIComponent(u.hash.slice(1));}catch{return null;}
 if(fragment&&fragment!=='DIRECT')return null;
 if(u.username||u.password)return null;
 const host=canonical(u.hostname);
 if(net.isIP(host)===4){if(!publicIP(host))return null;}
 else if(!policy.domain(host))return null;
 const port=u.port?Number(u.port):DEFAULT_PORT[scheme];
 if(!Number.isInteger(port)||port<1||port>65535)return null;
 const path=scheme==='https'?(u.pathname&&u.pathname!=='/'?u.pathname:'/dns-query'):undefined;
 if(path!==undefined&&(path.length>256||!/^\/[A-Za-z0-9._~\/-]*$/.test(path)))return null;
 return {scheme,host,port,...(path?{path}:{})};
}
const serverId=s=>`${s.scheme}://${s.host}:${s.port}`;
const encrypted=s=>s.scheme==='tls'||s.scheme==='https';

function patterns(key){
 if(typeof key!=='string'||!key||key.length>1024)return [];
 const lower=key.toLowerCase();
 if(lower.startsWith('geosite:')||lower.startsWith('rule-set:'))return [];
 return key.split(',').map(k=>k.trim().toLowerCase()).filter(k=>{
  const base=k.replace(/^(\+\.|\*\.|\.)/,'');
  return base&&policy.domain(base);
 });
}
// Mihomo resolves proxy servers with proxy-server-nameserver(-policy) when that
// list is set, otherwise with the main resolver and nameserver-policy.
function hints(dns){
 if(!dns||typeof dns!=='object'||Array.isArray(dns))return [];
 const proxyList=dns['proxy-server-nameserver'];
 const table=Array.isArray(proxyList)&&proxyList.length?dns['proxy-server-nameserver-policy']:dns['nameserver-policy'];
 if(!table||typeof table!=='object'||Array.isArray(table))return [];
 const out=[];
 for(const [key,value] of Object.entries(table)){
  const list=(Array.isArray(value)?value:[value]).map(server).filter(Boolean);
  const unique=[...new Map(list.map(s=>[serverId(s)+(s.path||''),s])).values()].slice(0,MAX_SERVERS);
  if(!unique.length)continue;
  for(const pattern of patterns(key)){out.push({pattern,servers:unique});if(out.length>=MAX_POLICIES)return out;}
 }
 return out;
}
function matches(pattern,host){
 if(pattern.startsWith('+.')){const b=pattern.slice(2);return host===b||host.endsWith('.'+b);}
 if(pattern.startsWith('.')){return host.endsWith(pattern);}
 if(pattern.startsWith('*.')){const b=pattern.slice(2);return host.endsWith('.'+b)&&!host.slice(0,-b.length-1).includes('.');}
 return host===pattern;
}
// Exact names win, then the longest matching suffix (Mihomo's trie behaves the same way).
function serversFor(list,host){
 host=canonical(host);
 let best=null,score=-1;
 for(const p of Array.isArray(list)?list:[]){
  if(!p||typeof p.pattern!=='string'||!Array.isArray(p.servers)||!matches(p.pattern,host))continue;
  const s=p.pattern.startsWith('+.')||p.pattern.startsWith('*.')||p.pattern.startsWith('.')?p.pattern.replace(/^(\+|\*)?\./,'').length:100000;
  if(s>score){best=p;score=s;}
 }
 return best?best.servers:[];
}

function encodeName(name){
 const parts=canonical(name).split('.');const out=[];
 for(const p of parts){const b=Buffer.from(p,'ascii');if(!b.length||b.length>63)throw Error('invalid name');out.push(Buffer.from([b.length]),b);}
 out.push(Buffer.from([0]));return Buffer.concat(out);
}
function message(host){
 const id=crypto.randomBytes(2);
 return {id:id.readUInt16BE(0),bytes:Buffer.concat([id,Buffer.from([0x01,0x00,0,1,0,0,0,0,0,0]),encodeName(host),Buffer.from([0,1,0,1])])};
}
function readName(buf,offset){
 const labels=[];let jumped=false,next=offset,guard=0;
 for(;;){
  if(offset>=buf.length||++guard>128)throw Error('bad name');
  const len=buf[offset];
  if(len===0){offset++;break;}
  if((len&0xc0)===0xc0){if(offset+1>=buf.length)throw Error('bad pointer');const ptr=((len&0x3f)<<8)|buf[offset+1];if(!jumped)next=offset+2;jumped=true;offset=ptr;continue;}
  if(len&0xc0)throw Error('bad label');
  if(offset+1+len>buf.length)throw Error('bad label');
  labels.push(buf.toString('latin1',offset+1,offset+1+len));offset+=1+len;
 }
 return {name:canonical(labels.join('.')),next:jumped?next:offset};
}
// Returns {rcode, answers:[{name,type,data}]} after checking it answers our query.
function parse(buf,id,host){
 if(!Buffer.isBuffer(buf)||buf.length<12||buf.length>MAX_MESSAGE)throw Error('bad message');
 if(buf.readUInt16BE(0)!==id)throw Error('bad id');
 const flags=buf.readUInt16BE(2);
 if(!(flags&0x8000)||((flags>>11)&0xf)!==0)throw Error('not a response');
 const qd=buf.readUInt16BE(4),an=buf.readUInt16BE(6);
 if(qd!==1||an>64)throw Error('bad counts');
 let q=readName(buf,12);
 if(q.name!==canonical(host)||q.next+4>buf.length||buf.readUInt16BE(q.next)!==1||buf.readUInt16BE(q.next+2)!==1)throw Error('bad question');
 let offset=q.next+4;const answers=[];
 for(let i=0;i<an;i++){
  const r=readName(buf,offset);offset=r.next;
  if(offset+10>buf.length)throw Error('bad record');
  const type=buf.readUInt16BE(offset),klass=buf.readUInt16BE(offset+2),len=buf.readUInt16BE(offset+8);offset+=10;
  if(offset+len>buf.length)throw Error('bad record');
  if(klass===1&&type===1){if(len!==4)throw Error('bad A');answers.push({name:r.name,type:1,data:[...buf.subarray(offset,offset+4)].join('.')});}
  else if(klass===1&&type===5){answers.push({name:r.name,type:5,data:readName(buf,offset).name});}
  offset+=len;
 }
 return {rcode:flags&0xf,truncated:!!(flags&0x0200),answers};
}

function exchange(s,address,host,{localAddress,timeoutMs,trust,verification,forceTCP=false}){
 const q=message(host);
 return new Promise((resolve,reject)=>{
  let done=false,sock;
  const finish=(error,value)=>{if(done)return;done=true;clearTimeout(timer);try{sock?.destroy?sock.destroy():sock?.close();}catch{}error?reject(error):resolve(value);};
  const fail=code=>finish(endpoint().dnsError(code));
  const timer=setTimeout(()=>fail('CC_ENDPOINT_DNS_TIMEOUT'),timeoutMs);
  const accept=buf=>{try{finish(null,parse(buf,q.id,host));}catch{fail('CC_ENDPOINT_DNS_RESPONSE');}};
  const onError=error=>trust&&trust.isCertificateError(error)?finish(trust.failure(error,'resolver',s.host)):fail('CC_ENDPOINT_DNS_NETWORK');
  try{
   if(s.scheme==='udp'&&!forceTCP){
    sock=dgram.createSocket('udp4');
    sock.on('error',onError);
    sock.on('message',(buf,rinfo)=>{if(rinfo.address!==address||rinfo.port!==s.port)return;accept(buf);});
    sock.bind({address:localAddress,port:0},()=>sock.send(q.bytes,s.port,address,e=>e&&onError(e)));
    return;
   }
   if(s.scheme==='https'){
    const req=https.request({...verification,host:address,port:s.port,path:s.path,method:'POST',localAddress,agent:false,rejectUnauthorized:true,maxHeaderSize:8192,
     ...(net.isIP(s.host)?{}:{servername:s.host}),
     headers:{Host:s.port===443?s.host:`${s.host}:${s.port}`,Accept:'application/dns-message','Content-Type':'application/dns-message','Content-Length':q.bytes.length,'Accept-Encoding':'identity'}},res=>{
     if(res.statusCode!==200||res.headers['content-encoding']&&res.headers['content-encoding']!=='identity'){res.destroy();fail('CC_ENDPOINT_DNS_HTTP');return;}
     const chunks=[];let size=0;
     res.on('data',c=>{size+=c.length;if(size>MAX_MESSAGE){res.destroy();fail('CC_ENDPOINT_DNS_RESPONSE');}else chunks.push(c);});
     res.on('error',()=>fail('CC_ENDPOINT_DNS_NETWORK'));res.on('aborted',()=>fail('CC_ENDPOINT_DNS_NETWORK'));
     res.on('end',()=>accept(Buffer.concat(chunks)));
    });
    sock=req;req.on('error',onError);req.end(q.bytes);return;
   }
   // TCP and TLS share the two-byte length framing.
   const framed=Buffer.concat([Buffer.from([q.bytes.length>>8,q.bytes.length&0xff]),q.bytes]);
   const onConnect=()=>sock.write(framed);
   sock=s.scheme==='tls'
    ?tls.connect({...verification,host:address,port:s.port,localAddress,rejectUnauthorized:true,...(net.isIP(s.host)?{}:{servername:s.host})},onConnect)
    :net.connect({host:address,port:s.port,localAddress},onConnect);
   let buf=Buffer.alloc(0);
   sock.on('data',c=>{buf=Buffer.concat([buf,c]);if(buf.length>MAX_MESSAGE+2){fail('CC_ENDPOINT_DNS_RESPONSE');return;}if(buf.length>=2){const n=buf.readUInt16BE(0);if(buf.length>=n+2)accept(buf.subarray(2,n+2));}});
   sock.on('error',onError);
   sock.on('end',()=>fail('CC_ENDPOINT_DNS_NETWORK'));
  }catch{fail('CC_ENDPOINT_DNS_NETWORK');}
 });
}

// The resolver's own address: literal IPv4, or a domain looked up through the
// public encrypted resolvers from the same interface.
// A short in-process memo keeps one probe run from locating the same resolver
// for every node; entries are per interface address and expire after a minute.
const located=new Map(),LOCATE_TTL=60*1000;
async function locate(s,localAddress,interfaceName,deps){
 if(net.isIP(s.host)===4)return s.host;
 if(deps.lookup)return locateUncached(s,localAddress,interfaceName,deps);
 const key=s.host+'|'+localAddress,hit=located.get(key);
 if(hit&&Date.now()-hit.at<LOCATE_TTL)return hit.promise;
 const entry={at:Date.now(),promise:locateUncached(s,localAddress,interfaceName,deps)};
 located.set(key,entry);if(located.size>32)located.delete(located.keys().next().value);
 entry.promise.catch(()=>{if(located.get(key)===entry)located.delete(key);});
 return entry.promise;
}
async function locateUncached(s,localAddress,interfaceName,deps){
 const answered=await endpoint().resolverAnswers(s.host,localAddress,interfaceName,{lookup:deps.lookup,dnsTimeoutMs:deps.dnsTimeoutMs},'订阅指定 DNS 服务器');
 const counts=new Map();for(const x of answered)for(const ip of new Set(x.a))counts.set(ip,(counts.get(ip)||0)+1);
 return [...counts.entries()].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]))[0][0];
}

// Resolve host through one source resolver; follows bare CNAME answers with
// the same resolver. Throws node-endpoint DNS errors.
async function resolveWith(s,host,{localAddress,interfaceName,timeoutMs=5000,exchange:ex=exchange,...deps}={}){
 let trust,verification;
 if(encrypted(s)){
  trust=require('./tls-trust.cjs');
  verification=deps.tlsOptions||trust.options({},{scope:'download',message:'无法读取查询节点地址所需的系统信任证书；没有跳过 HTTPS 校验，也不会回退到系统 DNS'});
 }
 const address=deps.address||await locate(s,localAddress,interfaceName,deps);
 // Locating the resolver has its own per-resolver deadline; the query budget starts here.
 const clock=require('node:perf_hooks').performance,deadline=clock.now()+timeoutMs;
 const visited=new Set([canonical(host)]);let target=canonical(host);
 for(let hop=0;hop<MAX_HOPS;hop++){
  const remaining=deadline-clock.now();if(remaining<=0)throw endpoint().dnsError('CC_ENDPOINT_DNS_TIMEOUT');
  let r=await ex(s,address,target,{localAddress,timeoutMs:remaining,trust,verification});
  if(r.truncated&&s.scheme==='udp')r=await ex(s,address,target,{localAddress,timeoutMs:Math.max(1,deadline-clock.now()),forceTCP:true});
  const rows=r.answers.filter(a=>a.type===1);
  if(rows.some(a=>!publicIP(a.data)))throw endpoint().dnsError('CC_ENDPOINT_DNS_UNSAFE');
  if(r.rcode===3)throw endpoint().dnsError('CC_ENDPOINT_DNS_NO_IPV4');
  if(r.rcode!==0)throw endpoint().dnsError('CC_ENDPOINT_DNS_STATUS');
  const alias=new Map();for(const a of r.answers)if(a.type===5&&policy.domain(a.data))alias.set(a.name,a.data);
  let name=target;
  while(alias.has(name)){name=alias.get(name);if(visited.has(name)||visited.size>16)throw endpoint().dnsError('CC_ENDPOINT_DNS_RESPONSE');visited.add(name);}
  const found=rows.filter(a=>a.name===name).map(a=>a.data);
  if(found.length)return [...new Set(found)].sort();
  if(name===target)throw endpoint().dnsError('CC_ENDPOINT_DNS_NO_IPV4');
  target=name;
 }
 throw endpoint().dnsError('CC_ENDPOINT_DNS_RESPONSE');
}

module.exports={hints,serversFor,server,serverId,encrypted,matches,resolveWith,exchange,parse,message};
