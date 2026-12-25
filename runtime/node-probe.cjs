'use strict';
// Read-only latency and packet-loss probing from the selected physical interface.
// Never sends Claude traffic, never touches system DNS or Clash TUN, and never returns secrets.
const net=require('node:net');
const cfg=require('./config.cjs');
const endpoint=require('./node-endpoint.cjs');
const policy=require('./node-policy.cjs');
const udp=require('./udp-nodes.cjs');

const MAX_PROBE_NODES=64,CONCURRENCY=6;

async function mapLimit(items,limit,fn){
 const out=new Array(items.length);let next=0;
 async function worker(){while(next<items.length){const i=next++;out[i]=await fn(items[i],i);}}
 await Promise.all(Array.from({length:Math.min(limit,items.length)},worker));
 return out;
}

async function resolveFirstPublic(host,localAddress,deps){
 if(net.isIP(host)===4)return [host];
 if(!policy.domain(host))return [];
 // Read-only measurement: the source's own resolver policy is followed like Clash does.
 const results=await endpoint.endpointAnswers(host,localAddress,deps.interfaceName,{
  lookup:deps.lookup,dnsTimeoutMs:deps.timeoutMs||2500,sourceResolve:deps.sourceResolve,
  sourceDNS:{policies:deps.sourceDNS||[],allowPlaintext:true},
  sourceHosts:deps.sourceHosts||{}
 },deps.role);
 const ips=[...new Set(results.flatMap(result=>result.a))];
 return ips;
}

async function probeSource(input,deps={}){
 if(!input||typeof input!=='object'||Array.isArray(input))throw Error('节点测速输入无效');
 const pe=require('./private-engine.cjs');
 if(input.env)cfg.name(input.env);
 const interfaceName=String(input.interfaceName||'');
 if(!/^(?:en|ppp)[0-9]+$/.test(interfaceName))throw Error('请选择有效的物理网卡后再测速');
 const local=deps.localAddress||endpoint.bindAddress(interfaceName,deps);
 const snapshot=pe.readSourceSnapshot(input.source);
 const wanted=Array.isArray(input.names)&&input.names.length?new Set(input.names.map(String)):null;
 const candidates=[];
 for(const raw of snapshot.values){
  if(!raw||typeof raw.name!=='string')continue;
  if(wanted&&!wanted.has(raw.name))continue;
  try{
   const imported=policy.importNode(raw,{allowDomain:true,verifyTLS:raw.type==='anytls'&&raw['skip-cert-verify']===true});
   candidates.push(imported);
  }catch{continue;}
  if(candidates.length>=MAX_PROBE_NODES)break;
 }
 const domainCache=new Map();
 const measure=deps.probeQuality||((ip,port,la)=>endpoint.probeQuality(ip,port,la,{samples:deps.samples||3,gapMs:30,timeoutMs:deps.timeoutMs||2500}));
 const rows=await mapLimit(candidates,CONCURRENCY,async n=>{
  if(udp.isUDP(n))return {name:n.name,status:'udp-skip',reachable:null,medianMs:null,lossPercent:null,note:'QUIC/UDP 节点不支持 TCP 握手测速'};
  try{
   let ips;
   if(net.isIP(n.server)===4)ips=[n.server];
   else{
    if(!domainCache.has(n.server))domainCache.set(n.server,resolveFirstPublic(n.server,local,{...deps,interfaceName,sourceDNS:snapshot.dns,sourceHosts:snapshot.hosts}));
    ips=await domainCache.get(n.server);
   }
   if(!ips.length)return {name:n.name,status:'unreachable',reachable:false,medianMs:null,lossPercent:100,note:'加密 DNS 未返回可达公网地址'};
   // Probe up to 3 candidate IPs for this domain and report the healthiest one.
   const qualities=await Promise.all(ips.slice(0,3).map(ip=>measure(ip,n.port,local)));
   const good=qualities.filter(q=>q.reachable).sort((a,b)=>(a.lossRate-b.lossRate)||(a.medianMs-b.medianMs));
   if(!good.length)return {name:n.name,status:'unreachable',reachable:false,medianMs:null,lossPercent:100};
   const best=good[0],lossPercent=Math.round(best.lossRate*100);
   return {name:n.name,status:lossPercent>0?'loss':'ok',reachable:true,medianMs:Math.round(best.medianMs),lossPercent};
  }catch(error){
   const dnsNotes={CC_ENDPOINT_DNS_NO_IPV4:'没有 IPv4 A 记录',CC_ENDPOINT_DNS_UNAVAILABLE:'加密 DNS 查询失败',CC_ENDPOINT_DNS_UNSAFE:'解析返回非公网 IPv4',CC_TLS_CERTIFICATE:'加密 DNS 证书校验失败',CC_TLS_TRUST_UNAVAILABLE:'无法读取加密 DNS 信任证书'};
   if(Object.hasOwn(dnsNotes,error?.code))return {name:n.name,status:'unreachable',reachable:false,medianMs:null,lossPercent:null,note:dnsNotes[error.code]};
   return {name:n.name,status:'unreachable',reachable:false,medianMs:null,lossPercent:100};
  }
 });
 return {schema:1,interfaceName,checkedAt:new Date().toISOString(),total:rows.length,results:rows,systemNetworkModified:false,clashModified:false};
}

// Read-only health diagnosis of the active two-hop transit node from the bound interface.
// Compares the currently pinned transit entry against the latest same-named node in its source.
async function transitHealth(c,deps={}){
 const pe=require('./private-engine.cjs'),route=require('./private-route.cjs');
 pe.validate(c);
 if(!c.engine?.transit)return {schema:1,environment:c.name,hasTransit:false,checkedAt:new Date().toISOString()};
 c=require('./transit-runtime.cjs').pin(c);
 const tRecord=route.transit(c),interfaceName=c.engine.interfaceName;
 const storedData=route.read(c);
 const isPool=route.isPool(tRecord);
 const stored=isPool?storedData.transitPool[0]:storedData.transit;
 const checkedAt=new Date().toISOString();
 const base={schema:1,environment:c.name,hasTransit:true,isPool,poolCount:isPool?tRecord.members.length:1,transitName:tRecord.name,interfaceName,autoFollow:require('./transit-refresh.cjs').readPolicy(c.name).autoFollow,checkedAt,currentReachable:null,currentMs:null,currentLossPercent:null,sourceChanged:false,entryChanged:false,candidateReachable:null,candidateMs:null,candidateLossPercent:null,canRefresh:false,recommendRefresh:false,reason:'',systemNetworkModified:false,clashModified:false};
 let local;
 try{local=deps.localAddress||endpoint.bindAddress(interfaceName,deps);}catch(e){return {...base,reason:e.message};}
 const measure=deps.probeQuality||((ip,port,la)=>endpoint.probeQuality(ip,port,la,{samples:deps.samples||4,gapMs:40,timeoutMs:deps.timeoutMs||2500}));
 if(isPool){
  const tcpMembers=storedData.transitPool.filter(n=>!udp.isUDP(n)).slice(0,6);
  if(!tcpMembers.length){
   base.reason=`中转池（${tRecord.members.length} 个 QUIC/UDP 候选）不做 TCP 丢包探测；仍可刷新来源。`;
  }else{
   const stats=await Promise.all(tcpMembers.map(async n=>({n,q:await measure(n.server,n.port,local)})));
   const ok=stats.filter(x=>x.q.reachable).sort((a,b)=>(a.q.lossRate-b.q.lossRate)||(a.q.medianMs-b.q.medianMs));
   base.currentReachable=ok.length>0?true:tcpMembers.length===tRecord.members.length?false:null;
   if(ok.length){
    base.currentMs=Math.round(ok[0].q.medianMs);
    base.currentLossPercent=Math.round(ok[0].q.lossRate*100);
    base.reason=`中转池已抽检 ${tcpMembers.length}/${tRecord.members.length} 个候选，${ok.length} 个可达（最优 ${ok[0].n.name} · ${base.currentMs}ms）。`;
   }else{
    if(base.currentReachable===false)base.currentLossPercent=100;
    base.reason=`抽检的 ${tcpMembers.length}/${tRecord.members.length} 个 TCP 入口均未连通。整条路线以后台保护检查为准。`;
   }
  }
  try{
   const seenSources=new Set([tRecord.source,...tRecord.members.map(m=>m.source)]);
   for(const src of seenSources){
    const snap=pe.readSourceSnapshot(src);
    const savedHash=src===tRecord.source?tRecord.hash:tRecord.members.find(m=>m.source===src)?.hash;
    if(savedHash&&snap.hash!==savedHash)base.sourceChanged=true;
   }
   base.canRefresh=true;
   // Pool recovery is driven by Guard's full-route checks, not sampled TCP.
  }catch{}
  return base;
 }
 if(udp.isUDP(stored)){
  base.reason='当前中转为 QUIC/UDP 协议，不做 TCP 丢包探测；仍可检查来源是否更新。';
 }else{
  const cur=await measure(stored.server,stored.port,local);
  base.currentReachable=cur.reachable;
  base.currentMs=cur.reachable?Math.round(cur.medianMs):null;
  base.currentLossPercent=Math.round(cur.lossRate*100);
 }
 let candidateDNSError;
 // Inspect saved transit source read-only to see if the same-named transit has a newer/healthier entry.
 try{
  const snap=pe.readSourceSnapshot(tRecord.source);
  base.sourceChanged=snap.hash!==tRecord.hash;
  const matches=snap.values.filter(n=>n?.name===tRecord.name);
  if(matches.length===1){
   const fresh=policy.importNode(matches[0],{allowDomain:true,verifyTLS:tRecord.verifyTLS===true});
   const domainChanged=policy.domain(fresh.server)&&fresh.server!==tRecord.endpoint?.domain;
   const staticChanged=!policy.domain(fresh.server)&&(fresh.server!==stored.server||fresh.port!==stored.port);
   base.canRefresh=true;
   if(!udp.isUDP(fresh)){
    let candIps=[];
    if(net.isIP(fresh.server)===4)candIps=[fresh.server];
    else{
     try{candIps=await resolveFirstPublic(fresh.server,local,{...deps,interfaceName,role:'中转节点',sourceDNS:snap.dns,sourceHosts:snap.hosts});}
     catch(error){candidateDNSError=error.message;base.candidateReachable=false;}
    }
    if(candIps.length){
     const qualities=await Promise.all(candIps.slice(0,4).map(async ip=>({ip,q:await measure(ip,fresh.port,local)})));
     const reachable=qualities.filter(x=>x.q.reachable).sort((a,b)=>(a.q.lossRate-b.q.lossRate)||(a.q.medianMs-b.q.medianMs));
     if(reachable.length){
      const best=reachable[0];
      base.candidateReachable=true;
      base.candidateMs=Math.round(best.q.medianMs);
      base.candidateLossPercent=Math.round(best.q.lossRate*100);
      base.entryChanged=best.ip!==stored.server||fresh.port!==stored.port||domainChanged||staticChanged;
     }else{
      base.candidateReachable=false;base.candidateLossPercent=100;
     }
    }
   }else{
    base.entryChanged=base.sourceChanged;
   }
  }
 }catch{/* source file might be absent; current entry diagnosis still stands */}

 if(base.candidateReachable===false)base.canRefresh=false;
 const candidateFailure=candidateDNSError||(base.candidateReachable===false?'来源里的同名入口也连不上，请更换中转节点或更新来源。':'');
 const curBad=base.currentReachable===false||(base.currentLossPercent!==null&&base.currentLossPercent>=10);
 const candClearlyBetter=base.candidateReachable===true&&base.entryChanged&&(
  base.currentReachable===false||
  (base.currentLossPercent!==null&&base.candidateLossPercent!==null&&base.currentLossPercent-base.candidateLossPercent>=10)||
  (base.currentMs!==null&&base.candidateMs!==null&&base.candidateLossPercent===0&&base.currentMs-base.candidateMs>=40)
 );
 if(candClearlyBetter){
  base.recommendRefresh=true;
  base.reason=base.currentReachable===false
   ?`当前中转入口从 ${interfaceName} 连不上，来源已有可达新入口（${base.candidateMs}ms · 丢包 ${base.candidateLossPercent}%），最终出口不变。`
   :`当前中转入口${base.currentLossPercent>0?`丢包 ${base.currentLossPercent}% · `:''}${base.currentMs}ms，来源已有更稳入口（丢包 ${base.candidateLossPercent}% · ${base.candidateMs}ms），最终出口不变。`;
 }else if(curBad){
  base.reason=base.currentReachable===false
   ?`当前中转入口从 ${interfaceName} 连不上。${candidateFailure||'建议更换中转节点或更新来源。'}`
   :`当前中转入口丢包偏高（${base.currentLossPercent}% · ${base.currentMs}ms），容易引起两跳掉速，建议换一个丢包为 0% 的中转。`;
 }else if(base.sourceChanged&&base.canRefresh){
  base.reason=base.currentReachable===null?'中转来源文件有更新。当前入口未做 TCP 探测，保存后仍需验证整条线路。':'中转来源文件有更新；按需可刷新中转入口。';
 }else if(base.currentReachable===true){
  base.reason=`当前中转入口可达（${base.currentMs}ms · 丢包 ${base.currentLossPercent}%）。${candidateFailure}`;
 }
 return base;
}

module.exports={probeSource,transitHealth,MAX_PROBE_NODES};
