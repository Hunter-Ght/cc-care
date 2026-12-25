'use strict';
// Certificate diagnosis for the services CC Care's checks depend on. It tells
// apart a wrong Mac clock, missing roots in Node's own list, HTTPS interception
// on the current network, and interception on the node's path.
//
// For each service it opens TLS twice per path - directly over the current
// network and through this environment's fixed node - once with Node's bundled
// roots only and once with the Mac's roots added. A handshake that does not
// verify never carries a request: only the issuer name is read, then the socket
// closes. A verified handshake sends one HEAD request to read the server Date.
// Nothing is changed and no certificate, credential or URL is recorded.
const tls=require('node:tls'),net=require('node:net');
const trust=require('./tls-trust.cjs');
const TARGETS=[
 {host:'www.cloudflare.com',purpose:'exit'},
 {host:'1.1.1.1',purpose:'exit-fallback'},
 {host:'ipwho.is',purpose:'region'},
 {host:'ipapi.co',purpose:'region'},
];
const PURPOSE={exit:'出口检查',['exit-fallback']:'备用出口检查与节点地址查询',region:'时区查询'};
function issuerName(cert){
 const v=cert?.issuer?.O||cert?.issuer?.CN;
 return typeof v==='string'?v.replace(/[^\p{L}\p{N} .,&()'_-]/gu,'').slice(0,64):null;
}
// Verification is evaluated here instead of by the TLS layer only so the issuer
// name of a rejected chain can be reported. An unverified socket sends nothing.
function handshake(target,ca,{socket,address,timeoutMs=6000}={}){
 return new Promise(resolve=>{
  let done=false;const finish=v=>{if(done)return;done=true;clearTimeout(timer);try{s.destroy();}catch{}resolve(v);};
  const options={ca,rejectUnauthorized:false,minVersion:'TLSv1.2',servername:net.isIP(target.host)?undefined:target.host,...(socket?{socket}:address?{host:address.host,port:address.port}:{host:target.host,port:443})};
  let s;try{s=tls.connect(options);}catch{return resolve({result:'connect-failed'});}
  const timer=setTimeout(()=>finish({result:'timeout'}),timeoutMs);
  s.on('error',e=>finish({result:/^(?:ECONN|EHOST|ENET|ETIMEDOUT|EAI_)/.test(e?.code||'')?'connect-failed':'tls-failed'}));
  s.on('secureConnect',()=>{
   let error=s.authorized?null:s.authorizationError;
   if(!error){const identity=tls.checkServerIdentity(target.host,s.getPeerCertificate());if(identity)error=identity.code||'ERR_TLS_CERT_ALTNAME_INVALID';}
   const issuer=issuerName(s.getPeerCertificate());
   // Unverified: read nothing further and send nothing.
   if(error)return finish({result:String(error.code||error),issuer});
   s.write('HEAD / HTTP/1.1\r\nHost: '+target.host+'\r\nUser-Agent: CC-Care-TLS-Diagnose/1\r\nConnection: close\r\n\r\n');
   let head='';s.setEncoding('latin1');s.on('data',d=>{head+=d;if(head.includes('\r\n\r\n')||head.length>8192){const m=head.match(/\r\ndate: ([^\r\n]+)/i),t=m?Date.parse(m[1]):NaN;finish({result:'ok',issuer,serverTime:Number.isFinite(t)?t:null});}});
   s.on('end',()=>finish({result:'ok',issuer,serverTime:null}));
  });
 });
}
async function viaNode(c,target,deps){
 if(!c.upstream)return null;
 try{return await (deps.tunnel||require('./net.cjs').tunnel)(c.upstream,target.host,443,deps.timeoutMs||6000,require('./engine-access.cjs').proxyCredentials(c));}catch{return null;}
}
async function diagnose(c,deps={}){
 const roots=deps.roots||{bundled:tls.getCACertificates('bundled'),mac:trust.options({},{scope:'download'}).ca};
 const now=deps.now||Date.now,targets=deps.targets||TARGETS,rows=[];
 for(const target of targets){
  for(const path of ['direct','node']){
   const attempt=async ca=>{
    if(path==='direct')return handshake(target,ca,{...deps,address:deps.directAddress?.(target)});
    const socket=await viaNode(c,target,deps);if(!socket)return {result:'node-unavailable'};
    return handshake(target,ca,{...deps,socket});
   };
   const bundled=await attempt(roots.bundled),mac=await attempt(roots.mac);
   rows.push({host:target.host,purpose:target.purpose,path,bundled:bundled.result,mac:mac.result,issuer:mac.issuer||bundled.issuer||null,skewSeconds:mac.serverTime?Math.round((now()-mac.serverTime)/1000):null});
  }
 }
 return {schema:1,environment:c.name,checkedAt:new Date(now()).toISOString(),rows,findings:findings(rows),readOnly:true};
}
const CLOCK=new Set(['CERT_NOT_YET_VALID','CERT_HAS_EXPIRED']),UNTRUSTED=new Set(['UNABLE_TO_GET_ISSUER_CERT_LOCALLY','UNABLE_TO_GET_ISSUER_CERT','UNABLE_TO_VERIFY_LEAF_SIGNATURE','SELF_SIGNED_CERT_IN_CHAIN','DEPTH_ZERO_SELF_SIGNED_CERT','CERT_UNTRUSTED','ERR_TLS_CERT_ALTNAME_INVALID','CERT_SIGNATURE_FAILURE','CERT_REJECTED']);
function findings(rows){
 const out=[],skews=rows.map(r=>r.skewSeconds).filter(Number.isFinite),name=r=>PURPOSE[r.purpose]+'（'+r.host+'）';
 if(rows.some(r=>CLOCK.has(r.mac))||skews.some(s=>Math.abs(s)>600))out.push({code:'clock',severity:'error',text:'Mac 的日期或时间不对，证书因此被判为过期或尚未生效。请在“系统设置 › 通用 › 日期与时间”里开启自动设置时间。'});
 for(const host of [...new Set(rows.map(r=>r.host))]){
  const d=rows.find(r=>r.host===host&&r.path==='direct'),n=rows.find(r=>r.host===host&&r.path==='node');
  if(n&&n.mac!=='ok'&&UNTRUSTED.has(n.mac)&&d?.mac==='ok')out.push({code:'node-interception',severity:'error',text:name(n)+'：直连时证书正常，经过节点时证书被替换'+(n.issuer?'（签发者：'+n.issuer+'）':'')+'。节点或线路在拦截 HTTPS，不要继续使用这个节点。'});
  else if(d&&UNTRUSTED.has(d.mac)&&n?.mac==='ok')out.push({code:'local-interception',severity:'info',text:name(d)+'：当前网络（不经过节点）在拦截 HTTPS'+(d.issuer?'，签发者：'+d.issuer:'')+'，例如公司网络或安全软件。经过节点的检查不受影响。'});
  else if(n&&UNTRUSTED.has(n.mac)&&d&&UNTRUSTED.has(d.mac))out.push({code:'untrusted',severity:'error',text:name(n)+'：直连和经过节点都无法验证证书'+(n.issuer?'（签发者：'+n.issuer+'）':'')+'。可能是这台 Mac 的系统证书被改动，或装了拦截 HTTPS 的软件。'});
  if([d,n].some(r=>r&&r.bundled!=='ok'&&r.mac==='ok'&&UNTRUSTED.has(r.bundled)))out.push({code:'mac-roots',severity:'info',text:name(n||d)+'：需要 Mac 系统里的根证书才能验证。CC Care 已自动加上 Mac 系统证书，不影响使用。'});
 }
 if(rows.some(r=>r.path==='node'&&r.mac==='node-unavailable'))out.push({code:'node-unavailable',severity:'info',text:'内置代理没有在运行，跳过了“经过节点”的检查。启动保护后再诊断一次可以得到完整结果。'});
 if(!out.some(f=>f.severity==='error')&&rows.every(r=>r.mac==='ok'||r.mac==='node-unavailable'))out.unshift({code:'ok',severity:'ok',text:'所有检测服务的证书都能正常验证。'});
 return out;
}
module.exports={diagnose,findings,handshake,TARGETS};
