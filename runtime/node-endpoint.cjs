'use strict';
// Explicit, encrypted bootstrap for the proxy SERVER only. Never used for
// Claude destinations: the private engine resolves those through the fixed
// node. Runtime copies contain a literal, reviewed IPv4.
//
// Queries and the reachability check leave from the selected physical
// interface (source-address binding uses macOS scoped routing), the same path
// the engine dials with interface-name. A TUN/VPN client such as daily Clash
// can therefore neither answer for this Mac nor make an unreachable address
// look reachable. Several encrypted resolvers are asked because providers
// answer by region; only an address that accepts a connection from that
// interface is pinned.
const https=require('node:https'),net=require('node:net'),os=require('node:os'),fs=require('node:fs'),path=require('node:path');
const policy=require('./node-policy.cjs'),cfg=require('./config.cjs');
const RESOLVERS=[
 {url:'https://223.5.5.5/resolve',host:'223.5.5.5',label:'阿里 DNS'},
 {url:'https://1.12.12.12/dns-query',host:'1.12.12.12',label:'腾讯 DNSPod'},
 {url:'https://1.1.1.1/dns-query',host:'1.1.1.1',label:'Cloudflare'}];
// Pins made before several resolvers were used name this one.
const RESOLVER='https://1.1.1.1/dns-query',MAX_AGE=10*60*1000,MAX_CANDIDATES=8;
function publicIP(ip){return require('./subscriptions.cjs').publicIPv4(ip);}
const DNS_FAILURES={
 CC_ENDPOINT_DNS_TIMEOUT:'查询超时',
 CC_ENDPOINT_DNS_NETWORK:'HTTPS 连接失败',
 CC_ENDPOINT_DNS_HTTP:'HTTPS 响应异常',
 CC_ENDPOINT_DNS_RESPONSE:'DNS 响应无效',
 CC_ENDPOINT_DNS_STATUS:'解析器返回错误',
 CC_ENDPOINT_DNS_NO_IPV4:'无 IPv4 A 记录',
 CC_ENDPOINT_DNS_UNSAFE:'返回非公网 IPv4',
 CC_TLS_CERTIFICATE:'证书校验失败'
};
function dnsError(code){
 return Object.assign(Error('无法通过加密 DNS 确认节点地址（'+DNS_FAILURES[code]+'），不会回退到系统 DNS'),{code});
}
const canonicalName=value=>typeof value==='string'?value.replace(/\.$/,'').toLowerCase():'';
const MAX_ALIASES=16;
function readIPv4Answer(body,host,visited){
 const invalid=()=>dnsError('CC_ENDPOINT_DNS_RESPONSE');
 let value;
 try{value=JSON.parse(body);}catch{throw invalid();}
 const question=Array.isArray(value?.Question)?value.Question:[value?.Question];
 if(question.length!==1||canonicalName(question[0]?.name)!==host||question[0]?.type!==1||!Number.isInteger(value.Status))throw invalid();
 const answers=value.Answer===undefined?[]:value.Answer;
 if(!Array.isArray(answers)||answers.length>64||answers.some(a=>!a||typeof a!=='object'))throw invalid();
 const aliases=new Map(), rows=answers.filter(a=>a.type===1);
 if(rows.some(a=>!publicIP(a.data)))throw dnsError('CC_ENDPOINT_DNS_UNSAFE');
 if(value.Status===3&&!rows.length)throw dnsError('CC_ENDPOINT_DNS_NO_IPV4');
 if(value.Status!==0)throw dnsError('CC_ENDPOINT_DNS_STATUS');
 for(const a of answers){
  if(a.type!==5)continue;
  const from=canonicalName(a.name),to=canonicalName(a.data);
  if(!policy.domain(from)||!policy.domain(to)||aliases.has(from)&&aliases.get(from)!==to)throw invalid();
  aliases.set(from,to);
 }
 let target=host, followed=0;
 while(aliases.has(target)){
  target=aliases.get(target);
  if(visited.has(target)||visited.size>MAX_ALIASES)throw invalid();
  visited.add(target);
  followed++;
 }
 if(followed!==aliases.size||rows.some(a=>canonicalName(a.name)!==target))throw invalid();
 if(rows.length)return {addresses:[...new Set(rows.map(a=>a.data))].sort()};
 // A negative answer with an SOA is already complete. Follow a bare alias
 // through the same encrypted resolver when it omits the target's A records.
 if(target!==host&&!(Array.isArray(value.Authority)&&value.Authority.some(a=>a?.type===6)))return {target};
 throw dnsError('CC_ENDPOINT_DNS_NO_IPV4');
}

function requestIPv4(host,{resolver,localAddress,request,timeoutMs,verification,trust}){
 return new Promise((resolve,reject)=>{
  let done=false,req;
  const finish=(error,body)=>{
   if(done)return;
   done=true;
   clearTimeout(timer);
   if(error)reject(error);
   else resolve(body);
  };
  const fail=code=>finish(dnsError(code));
  const timer=setTimeout(()=>{
   fail('CC_ENDPOINT_DNS_TIMEOUT');
   req?.destroy();
  },timeoutMs);
  try{
   req=request(resolver.url+'?name='+encodeURIComponent(host)+'&type=A',{
    ...verification,...(localAddress?{localAddress}:{}),method:'GET',agent:false,
    rejectUnauthorized:true,maxHeaderSize:8192,headers:{Accept:'application/dns-json','Accept-Encoding':'identity'}
   },res=>{
    if(res.statusCode!==200||res.headers['content-encoding']&&res.headers['content-encoding']!=='identity'){
     fail('CC_ENDPOINT_DNS_HTTP');
     res.destroy();
     return;
    }
    let size=0;
    const chunks=[];
    res.on('data',chunk=>{
     size+=chunk.length;
     if(size>16384){fail('CC_ENDPOINT_DNS_RESPONSE');res.destroy();}
     else chunks.push(chunk);
    });
    res.on('error',()=>fail('CC_ENDPOINT_DNS_NETWORK'));
    res.on('aborted',()=>fail('CC_ENDPOINT_DNS_NETWORK'));
    res.on('end',()=>finish(null,Buffer.concat(chunks)));
   });
   req.on('error',error=>{
    if(trust.isCertificateError(error))finish(trust.failure(error,'resolver',resolver.host));
    else fail('CC_ENDPOINT_DNS_NETWORK');
   });
   req.end();
  }catch{fail('CC_ENDPOINT_DNS_NETWORK');}
 });
}

// The verified answer becomes the pinned node address. Use one deadline per
// resolver, including alias follow-ups, and preserve the same physical binding.
async function lookup(host,{resolver=RESOLVERS[2],localAddress,request=https.request,timeoutMs=5000,tlsOptions}={}){
 if(!policy.domain(host))throw Error('节点域名格式无效');
 const trust=require('./tls-trust.cjs');
 const verification=tlsOptions||trust.options({},{scope:'download',message:'无法读取查询节点地址所需的系统信任证书。请检查 Mac 证书设置或更新 CC Care；没有跳过 HTTPS 校验，也不会回退到系统 DNS'});
 const clock=require('node:perf_hooks').performance;
 const deadline=clock.now()+timeoutMs;
 const visited=new Set([host]);
 let target=host;
 for(;;){
  const remaining=deadline-clock.now();
  if(remaining<=0)throw dnsError('CC_ENDPOINT_DNS_TIMEOUT');
  const body=await requestIPv4(target,{resolver,localAddress,request,timeoutMs:remaining,verification,trust});
  const result=readIPv4Answer(body,target,visited);
  if(result.addresses)return result.addresses;
  target=result.target;
 }
}
const usableIPv4=r=>(r.family==='IPv4'||r.family===4)&&!r.internal&&net.isIP(r.address)===4&&!r.address.startsWith('169.254.');
function bindAddress(interfaceName,deps={}){
 const rows=(deps.networkInterfaces||os.networkInterfaces)()[interfaceName];
 const address=Array.isArray(rows)?rows.filter(usableIPv4).map(r=>r.address).sort()[0]:undefined;
 if(!address)throw Object.assign(Error(`选择的物理网卡 ${interfaceName||''} 没有可用的 IPv4 地址，无法查询节点地址`),{code:'CC_ENGINE_INTERFACE_UNAVAILABLE'});
 return address;
}
// One TCP connection from the bound address; nothing is sent.
function reachTimed(address,port,localAddress,{timeoutMs=4000,connect=net.connect}={}){
 return new Promise(resolve=>{let done=false;const t0=require('node:perf_hooks').performance.now();const s=connect({host:address,port,localAddress,timeout:timeoutMs});
  const end=ok=>{if(done)return;done=true;const ms=Math.max(1,Math.round(require('node:perf_hooks').performance.now()-t0));s.destroy();resolve({ok,ms});};
  s.once('connect',()=>end(true));s.once('timeout',()=>end(false));s.once('error',()=>end(false));});
}
function reach(address,port,localAddress,opts={}){
 return reachTimed(address,port,localAddress,opts).then(r=>r.ok);
}
// Multi-sample TCP reachability + RTT + loss measurement from the bound physical interface.
// When a custom boolean `reachFn` is injected (tests), calls it once to keep fixture contracts exact.
async function probeQuality(address,port,localAddress,{samples=3,gapMs=35,timeoutMs=2500,connect=net.connect,reachFn}={}){
 if(reachFn){
  const ok=await reachFn(address,port,localAddress);
  return {reachable:Boolean(ok),lossRate:ok?0:1,medianMs:ok?0:Infinity,samples:1,succeeded:ok?1:0};
 }
 const rtts=[];let failed=0;
 const count=Math.max(1,Math.min(8,Number(samples)||3));
 for(let i=0;i<count;i++){
  if(i>0&&gapMs>0)await new Promise(r=>setTimeout(r,gapMs));
  const r=await reachTimed(address,port,localAddress,{timeoutMs,connect});
  if(r.ok)rtts.push(r.ms);else failed++;
 }
 if(!rtts.length)return {reachable:false,lossRate:1,medianMs:Infinity,samples:count,succeeded:0};
 rtts.sort((a,b)=>a-b);
 const mid=Math.floor(rtts.length/2);
 const medianMs=rtts.length%2?rtts[mid]:Math.round((rtts[mid-1]+rtts[mid])/2);
 return {reachable:true,lossRate:failed/count,medianMs,samples:count,succeeded:rtts.length};
}
async function resolverAnswers(host,localAddress,interfaceName,deps={},role='节点'){
 const ask=deps.lookup||lookup;
 const results=await Promise.all(RESOLVERS.map(async r=>{
  try{return {r,a:await ask(host,{resolver:r,localAddress,timeoutMs:deps.dnsTimeoutMs})};}
  catch(error){return {r,error};}
 }));
 const answered=results.filter(x=>Array.isArray(x.a)&&x.a.length);
 // Even a minority answer with a non-public address is a hard refusal.
 if(results.some(x=>x.error?.code==='CC_ENDPOINT_DNS_UNSAFE')||answered.some(x=>x.a.some(ip=>!publicIP(ip)))){
  throw Object.assign(Error(role+'域名指向非公网地址，已停止准备'),{code:'CC_ENDPOINT_DNS_UNSAFE'});
 }
 if(answered.length)return answered;
 const certificate=results.find(x=>x.error?.code==='CC_TLS_CERTIFICATE');
 const trustFailure=results.find(x=>x.error?.code==='CC_TLS_TRUST_UNAVAILABLE');
 if(certificate||trustFailure)throw (certificate||trustFailure).error;
 const noIPv4=results.some(x=>x.error?.code==='CC_ENDPOINT_DNS_NO_IPV4');
 const summary=results.map(({r,error})=>r.label+'：'+(Object.hasOwn(DNS_FAILURES,error?.code)?DNS_FAILURES[error.code]:'查询失败')).join('；');
 const reason=noIPv4?'未查到公网 IPv4 A 记录':'加密 DNS 查询失败';
 throw Object.assign(Error(`从 ${interfaceName} 查询${role}地址时${reason}（${summary}）。请更新节点来源，或导入服务商提供的公网 IPv4 节点；不会改用系统 DNS`),{
  code:noIPv4?'CC_ENDPOINT_DNS_NO_IPV4':'CC_ENDPOINT_DNS_UNAVAILABLE'
 });
}

const SOURCE_PREFIX='source-dns:';
const SOURCE_HOSTS_PIN='source-hosts';
const SOURCE_PIN=/^source-dns:(udp|tcp|tls|https):\/\/([a-z0-9.-]{1,253}):(\d{1,5})$/;
// Resolvers the node's own source names for this domain (see source-dns.cjs).
// Returns null when the source has none that may be used for this role.
async function sourceAnswers(host,local,interfaceName,deps,role){
 const sd=deps.sourceDNS;if(!sd||!Array.isArray(sd.policies)||!sd.policies.length)return null;
 const src=require('./source-dns.cjs'),matched=src.serversFor(sd.policies,host);
 if(!matched.length)return null;
 const servers=matched.filter(s=>sd.allowPlaintext===true||src.encrypted(s));
 if(!servers.length)return {answered:[],results:[],plaintextOnly:true};
 const resolve=deps.sourceResolve||src.resolveWith;
 const results=await Promise.all(servers.map(async s=>{
  const r={url:SOURCE_PREFIX+src.serverId(s),host:s.host,label:'订阅指定 DNS（'+s.host+'）'};
  try{return {r,a:await resolve(s,host,{localAddress:local,interfaceName,timeoutMs:deps.dnsTimeoutMs||5000,lookup:deps.lookup,dnsTimeoutMs:deps.dnsTimeoutMs})};}
  catch(error){return {r,error};}
 }));
 if(results.some(x=>x.error?.code==='CC_ENDPOINT_DNS_UNSAFE'||Array.isArray(x.a)&&x.a.some(ip=>!publicIP(ip))))throw Object.assign(Error(role+'域名经订阅指定 DNS 查询指向非公网地址，已停止准备'),{code:'CC_ENDPOINT_DNS_UNSAFE'});
 return {answered:results.filter(x=>Array.isArray(x.a)&&x.a.length),results};
}
// Like Clash, scoped hosts and source policies for the domain are checked first;
// the public encrypted resolvers remain the fallback. All candidates still undergo
// physical-interface TCP reachability verification before pinning.
async function endpointAnswers(host,local,interfaceName,deps,role){
 if(deps.sourceHosts){
  const nh=require('./node-hosts.cjs').resolve(deps.sourceHosts,host);
  if(nh.unsafe)throw Object.assign(Error(role+'在来源 hosts 中指向非公网地址，已停止准备'),{code:'CC_ENDPOINT_DNS_UNSAFE'});
  if(nh.ips.length)return [{r:{url:SOURCE_HOSTS_PIN,host,label:'订阅内置节点 hosts'},a:nh.ips}];
 }
 const source=await sourceAnswers(host,local,interfaceName,deps,role);
 if(source?.answered.length)return source.answered;
 try{return await resolverAnswers(host,local,interfaceName,deps,role);}
 catch(error){
  if(!source||error.code==='CC_ENDPOINT_DNS_UNSAFE')throw error;
  const note=source.plaintextOnly
   ?'订阅为这个域名指定的是未加密 DNS，最终出口节点不使用未加密 DNS'
   :'订阅指定 DNS：'+source.results.map(({r,error:e})=>r.host+' '+(Object.hasOwn(DNS_FAILURES,e?.code)?DNS_FAILURES[e.code]:'查询失败')).join('；');
  throw Object.assign(Error(error.message.replace(/。/,'；'+note+'。')),{code:error.code});
 }
}

// Only TCP nodes can be tested with a TCP handshake before pinning.
async function resolveEndpoint(n,interfaceName,deps={},role='节点'){
 const host=n.server;
 if(deps.lookup&&!deps.reach&&!deps.probeQuality){// Fixture path for tests that predate reachability checks.
  const a=await deps.lookup(host);if(!Array.isArray(a)||!a.length||a.some(ip=>!publicIP(ip)))throw Error('节点域名指向非公网地址，已停止准备');
  return {domain:host,address:[...new Set(a)].sort()[0],resolvedAt:Date.now(),resolver:RESOLVER};
 }
 const local=deps.localAddress||bindAddress(interfaceName,deps);
 const measure=deps.probeQuality||(deps.reach?(ip,port,la)=>probeQuality(ip,port,la,{reachFn:deps.reach}):(ip,port,la)=>probeQuality(ip,port,la,{samples:deps.samples||3,timeoutMs:deps.timeoutMs||2500}));
 const answered=await endpointAnswers(host,local,interfaceName,deps,role);
 const votes=new Map();answered.forEach((x,order)=>{for(const ip of new Set(x.a)){const v=votes.get(ip)||{ip,count:0,first:order,resolver:x.r.url};v.count++;votes.set(ip,v);}});
 const ranked=[...votes.values()].sort((a,b)=>b.count-a.count||a.first-b.first||a.ip.localeCompare(b.ip)).slice(0,MAX_CANDIDATES);
 const pin=v=>({domain:host,address:v.ip,resolvedAt:Date.now(),resolver:v.resolver});
 if(require('./udp-nodes.cjs').isUDP(n))return pin(ranked[0]);
 const quality=await Promise.all(ranked.map(v=>measure(v.ip,n.port,local)));
 const reachable=ranked.map((v,i)=>({v,q:quality[i],order:i})).filter(x=>x.q&&x.q.reachable===true);
 if(!reachable.length)throw Object.assign(Error(`${role}的 ${ranked.length} 个公网 IPv4 地址从 ${interfaceName} 都连不上，没有保存。请换一个节点，或稍后重新预览；不会改走日常 Clash 或其他网卡`),{code:'CC_ENDPOINT_UNREACHABLE'});
 // Prefer 0% packet loss first, then lowest median RTT, then resolver consensus order.
 reachable.sort((a,b)=>(a.q.lossRate-b.q.lossRate)||(a.q.medianMs-b.q.medianMs)||(a.order-b.order));
 return pin(reachable[0].v);
}
function sourceResolver(value){
 const m=typeof value==='string'&&SOURCE_PIN.exec(value);if(!m)return null;
 const port=Number(m[3]),host=m[2];
 if(port<1||port>65535||!(net.isIP(host)===4?publicIP(host):policy.domain(host)))return null;
 return {scheme:m[1],host,port};
}
// finalHop: the identity-bearing hop only accepts encrypted resolvers.
function validate(pin,{finalHop=false}={}){
 if(!pin||Object.keys(pin).sort().join(',')!==['address','domain','resolvedAt','resolver'].sort().join(',')||!policy.domain(pin.domain)||!publicIP(pin.address)||!Number.isSafeInteger(pin.resolvedAt)||pin.resolvedAt<=0||pin.resolvedAt>Date.now()+60000)throw Error('节点服务器地址核对记录无效');
 const source=sourceResolver(pin.resolver);
 if(![RESOLVER,SOURCE_HOSTS_PIN,...RESOLVERS.map(r=>r.url)].includes(pin.resolver)&&!source)throw Error('节点服务器地址核对记录无效');
 if(finalHop&&source&&!['tls','https'].includes(source.scheme))throw Error('最终出口节点地址不能来自未加密 DNS');
 return pin;
}
function pinNode(value,pin){
 const n={...policy.validate(value,{allowDomain:true}),server:pin.address};validate(pin);if(value.server!==pin.domain)throw Error('节点域名与地址核对记录不一致');
 // Mihomo derives these names from server when absent; keep the original domain.
 if(['anytls','hysteria2','tuic','trojan'].includes(n.type)||n.type==='http'&&n.tls){if(!n.sni)n.sni=pin.domain;}
 else if(['vless','vmess'].includes(n.type)&&(n.tls||n['reality-opts'])){if(!n.servername)n.servername=pin.domain;}
 if(n.network==='ws')n['ws-opts']={...n['ws-opts'],headers:{...(n['ws-opts']?.headers||{})}};
 if(n.network==='ws'&&!Object.keys(n['ws-opts'].headers).some(k=>k.toLowerCase()==='host'))n['ws-opts'].headers.Host=pin.domain;
 if(n.network==='xhttp'&&!n['xhttp-opts']?.host)n['xhttp-opts']={...n['xhttp-opts'],host:pin.domain};
 if(n.type==='ss'&&['v2ray-plugin','gost-plugin'].includes(n.plugin)&&!n['plugin-opts']?.host)n['plugin-opts']={...n['plugin-opts'],host:pin.domain};
 return policy.validate(n);
}
async function resolvePlan(input,deps={}){
 cfg.name(input.env);require('./environments.cjs').assertUsable(input.env);
 if(input.transit) {const prepared=await require('./private-route.cjs').resolveTransit(input,deps);deps={...deps,transitEndpoint:prepared};}
 const engine=require('./private-engine.cjs'),snapshot=engine.readSourceSnapshot(input.source);if(input.sourceHash!==undefined&&input.sourceHash!==snapshot.hash)throw Error('选定后节点来源已更新，请重新读取并核对节点');
 const matches=snapshot.values.filter(n=>n?.name===input.node);if(matches.length!==1)throw Error('请选择来源中唯一的具体节点');const n=policy.importNode(matches[0],{allowDomain:true,verifyTLS:input.verifyTLS===true});
 if(!policy.domain(n.server))return engine.plan(input,deps);
 if(input.acknowledgeEndpointDNS!==true)throw Error('这是域名节点，请先确认允许查询节点服务器的加密 DNS；不会使用系统 DNS 作为后备');
 const profileFile=path.join(cfg.envDir(input.env),'managed.json'),beforeProfile=fs.existsSync(profileFile)?cfg.hash(fs.readFileSync(profileFile)):null;
 const endpoint=await resolveEndpoint(n,input.interfaceName,{...deps,sourceDNS:{policies:snapshot.dns||[],allowPlaintext:false},sourceHosts:snapshot.hosts||{}},'最终出口节点');
 if((fs.existsSync(profileFile)?cfg.hash(fs.readFileSync(profileFile)):null)!==beforeProfile)throw Error('查询期间环境配置发生变化，请重新预览');
 const after=engine.readSourceSnapshot(input.source);if(snapshot.hash!==after.hash||JSON.stringify(snapshot.identity)!==JSON.stringify(after.identity))throw Error('查询期间节点来源发生变化，请重新预览');
 return engine.plan({...input,sourceHash:snapshot.hash},{...deps,endpoint});
}
module.exports={dnsError,sourceResolver,endpointAnswers,lookup,resolverAnswers,reach,reachTimed,probeQuality,bindAddress,resolveEndpoint,validate,pinNode,resolvePlan,MAX_AGE,RESOLVER,RESOLVERS,SOURCE_HOSTS_PIN};
