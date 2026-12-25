'use strict';
// Subscription documents are data, never executable Mihomo configurations.
// Downloads are explicit direct requests, independent of system proxy settings.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),dns=require('node:dns').promises,http=require('node:http'),https=require('node:https'),net=require('node:net'),zlib=require('node:zlib');
const tls=require('node:tls');
const cfg=require('./config.cjs'),YAML=require('./dependencies.cjs')('yaml');
const LIMIT=4*1024*1024,MAX_NODES=512,TTL=86400000,AUTO_REFRESH_HOURS=new Set([0,6,12,24]);
const fail=message=>Error(message);
const base=env=>path.join(cfg.envDir(cfg.name(env)),'subscriptions');
function id(value){if(!/^[a-f0-9]{24}$/.test(value||''))throw fail('请选择本环境已保存的订阅');return value;}
const directory=(env,value)=>path.join(base(env),id(value));
function safePath(file){
 let current=path.parse(file).root;
 for(const part of file.slice(current.length).split(path.sep).filter(Boolean)){
  current=path.join(current,part);let s;try{s=fs.lstatSync(current);}catch(e){if(e.code==='ENOENT')continue;throw e;}if(s.isSymbolicLink())throw fail('订阅目录不能包含链接');
 }
}
function ensure(env,value){
 require('./environments.cjs').assertUsable(cfg.name(env));const dir=value?directory(env,value):base(env);
 safePath(dir);fs.mkdirSync(dir,{recursive:true,mode:0o700});
 for(const file of [cfg.envDir(env),base(env),...(value?[dir]:[])]){const s=fs.lstatSync(file);if(!s.isDirectory()||s.isSymbolicLink()||process.getuid&&s.uid!==require('./platform/posix.cjs').uid()||(require('./platform/posix.cjs').mode(s)&0o022))throw fail('订阅目录归属或权限异常');}
 return dir;
}
function read(file){
 safePath(file);const before=fs.lstatSync(file);
 if(!before.isFile()||before.nlink!==1||before.size>LIMIT||(require('./platform/posix.cjs').mode(before)&0o077)||process.getuid&&before.uid!==require('./platform/posix.cjs').uid())throw fail('订阅文件归属或权限异常');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const s=fs.fstatSync(fd);if(s.dev!==before.dev||s.ino!==before.ino)throw fail('订阅文件正在变化，请重试');const bytes=fs.readFileSync(fd);if(bytes.length>LIMIT)throw fail('订阅文件过大');return bytes;}finally{fs.closeSync(fd);}
}
function publicIPv4(ip){
 if(net.isIP(ip)!==4)return false;const [a,b,c]=ip.split('.').map(Number);
 return !(a===0||a===10||a===127||a>=224||a===100&&b>=64&&b<=127||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&(b===168||b===0&&(c===0||c===2)||b===88&&c===99)||a===198&&(b===18||b===19||b===51&&c===100)||a===203&&b===0&&c===113);
}
function url(value,allowLocal){
 if(typeof value!=='string'||value.length>8192||/[\s\0]/.test(value))throw fail('请输入完整的 HTTPS 订阅链接');
 let u;try{u=new URL(value);}catch{throw fail('订阅链接格式不正确');}
 if(u.username||u.password||u.hash)throw fail('订阅链接不能带用户名、密码或片段；令牌请保留在原链接参数中');
 const local=u.hostname==='127.0.0.1';
 if(local){if(!allowLocal||u.protocol!=='http:'||!u.port)throw fail('本机 Sub-Store 请使用带端口的 127.0.0.1 HTTP 地址，并勾选允许本机来源');}
 else if(u.protocol!=='https:'||u.hostname.startsWith('[')||net.isIP(u.hostname)&&!publicIPv4(u.hostname))throw fail('远程订阅必须使用 HTTPS 公网地址；不读取内网或 IPv6 地址');
 if(!u.hostname||u.hostname.length>253)throw fail('订阅地址无效');return u;
}
// One trust source with the other CC Care HTTPS requests (tls-trust.cjs).
function downloadTLSOptions(deps={}){return require('./tls-trust.cjs').options(deps,{scope:'download',message:'无法读取订阅下载所需的系统信任证书，请检查 Mac 证书设置或更新 CC Care；没有跳过 HTTPS 校验',code:undefined});}
const certificateCodes=new Set(['UNABLE_TO_GET_ISSUER_CERT_LOCALLY','UNABLE_TO_GET_ISSUER_CERT','UNABLE_TO_VERIFY_LEAF_SIGNATURE','CERT_HAS_EXPIRED','CERT_NOT_YET_VALID','DEPTH_ZERO_SELF_SIGNED_CERT','SELF_SIGNED_CERT_IN_CHAIN','ERR_TLS_CERT_ALTNAME_INVALID','CERT_REJECTED','CERT_UNTRUSTED']);
function downloadError(error){
 const code=typeof error?.code==='string'?error.code:'';
 if(certificateCodes.has(code))return fail('订阅 HTTPS 证书校验未通过（'+code+'）。请确认 Mac 日期正确；也可能是服务器证书链、当前网络的 HTTPS 检查或系统信任设置问题。没有导入节点，也不会跳过证书校验');
 if(/CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code))return fail('订阅 HTTPS 安全连接未建立。请检查当前网络与订阅服务器的 TLS 设置；没有跳过证书校验');
 return fail(code==='ECONNREFUSED'?'订阅服务器拒绝连接。若是本机 Sub-Store，请先确认它已启动且端口正确':'订阅连接失败或中断，请检查当前网络；只开系统代理可能不覆盖此下载，可从 Clash 或节点文件导入');
}
// Providers choose the node formats by client name. The bundled core is Mihomo
// (Meta); a plain "Clash" name makes some providers hide newer protocols
// such as AnyTLS and answer with an empty proxy list.
const USER_AGENT='Clash.Meta/CCCare mihomo/1.19.32';
async function download(value,{allowLocal=false,lookup=dns.lookup,timeoutMs=60000,idleTimeoutMs=20000}={}){
 const initial=url(value,allowLocal),deadline=Date.now()+timeoutMs;let trust;
 async function request(u,redirects){
  if(Date.now()>=deadline)throw fail('订阅下载超时，请检查网络后重试');
  let address=u.hostname;
  if(u.hostname!=='127.0.0.1'&&!net.isIP(u.hostname)){
   let rows;const left=deadline-Date.now();let timer;
   try{rows=await Promise.race([lookup(u.hostname,{family:4,all:true}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(fail('订阅地址解析超时')),left);})]);}catch{throw fail('无法解析订阅地址，请检查当前网络；也可以导入节点文件');}finally{clearTimeout(timer);}
   if(!Array.isArray(rows)||!rows.length||rows.some(r=>!publicIPv4(r.address)))throw fail('订阅地址解析到了内网或保留地址（也可能是 Clash 的虚拟 IP），已停止下载。可从 Clash 导入已保存的节点，或导入订阅文件；不会绕过地址检查');address=rows[0].address;
  }
  const remaining=deadline-Date.now();if(remaining<=0)throw fail('订阅下载超时，请重试');
  if(u.protocol==='https:')trust??=downloadTLSOptions();
  const response=await new Promise((resolve,reject)=>{
   let settled=false;const done=(error,result)=>{if(settled)return;settled=true;clearTimeout(timer);error?reject(error):resolve(result);};
   const req=(u.protocol==='https:'?https:http).request(u,{method:'GET',agent:false,...(u.protocol==='https:'?trust:{}),rejectUnauthorized:true,maxHeaderSize:16384,lookup:(_host,options,callback)=>callback(null,options?.all?[{address,family:4}]:address,4),headers:{'User-Agent':USER_AGENT,'Accept':'application/yaml, text/yaml, text/plain, */*','Accept-Encoding':'gzip, deflate, br'}},res=>{
    if([301,302,303,307,308].includes(res.statusCode)){const location=res.headers.location;res.destroy();if(typeof location!=='string')done(fail('订阅重定向缺少目标地址'));else done(null,{location});return;}
    if(res.statusCode!==200){res.destroy();done(fail('订阅服务器没有返回节点列表（HTTP '+res.statusCode+'），请检查链接是否有效'));return;}
    if(Number(res.headers['content-length'])>LIMIT){res.destroy();done(fail('订阅超过 4 MB，请使用较小的节点列表'));return;}
    const declared=res.headers['content-length'];if(declared!==undefined&&(!/^\d+$/.test(String(declared))||!Number.isSafeInteger(Number(declared)))){res.destroy();done(fail('订阅服务器返回的文件大小无效'));return;}
    const chunks=[];let size=0;
    res.on('data',chunk=>{size+=chunk.length;if(size>LIMIT){res.destroy();done(fail('订阅超过 4 MB，已停止下载'));}else chunks.push(chunk);});
    res.on('end',()=>{if(declared!==undefined&&size!==Number(declared)){done(fail('订阅没有下载完整，请重试'));return;}done(null,{bytes:Buffer.concat(chunks),encoding:String(res.headers['content-encoding']||'').trim().toLowerCase()});});
    res.on('aborted',()=>done(fail('订阅下载中断，请重试')));
    res.on('error',()=>done(fail('订阅下载中断，请重试')));
   });
   const timer=setTimeout(()=>{req.destroy();done(fail('订阅下载超时，请检查网络后重试'));},remaining);
   req.setTimeout(idleTimeoutMs,()=>{req.destroy();done(fail('订阅连接长时间没有收到数据，请检查当前网络后重试；也可以从 Clash 或节点文件导入'));});
   req.on('error',error=>done(downloadError(error)));req.end();
  });
  if(response.location!==undefined){
   let next;try{next=new URL(response.location,u);}catch{throw fail('订阅重定向无效');}
   if(redirects>=3||next.origin!==initial.origin)throw fail('订阅跳转到了其他网站或跳转过多，请直接填写最终 HTTPS 订阅链接');
   url(next.href,allowLocal);return request(next,redirects+1);
  }
  let bytes=response.bytes;
  try{const decode={gzip:zlib.gunzipSync,deflate:zlib.inflateSync,br:zlib.brotliDecompressSync}[response.encoding];if(decode)bytes=decode(bytes,{maxOutputLength:LIMIT});else if(response.encoding && response.encoding!=='identity')throw Error();if(bytes.length>LIMIT)throw Error();return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw fail('订阅编码不受支持、解压过大或不是 UTF-8 文本');}
 }
 return request(initial,0);
}
function decodeBase64(text){
 const compact=text.replace(/\s/g,'').replace(/-/g,'+').replace(/_/g,'/');
 if(!/^[A-Za-z0-9+/]+={0,2}$/.test(compact)||compact.length%4===1)throw fail('订阅不是支持的 YAML 或节点链接列表');
 try{return new TextDecoder('utf-8',{fatal:true}).decode(Buffer.from(compact,'base64'));}catch{throw fail('订阅编码无法读取');}
}
function uri(value,index){
 // Unknown protocol/transport is retained as an unsupported inventory row,
 // never stripped into a different working protocol.
 const scheme=value.match(/^([a-z0-9]+):\/\//i)?.[1]?.toLowerCase()||'unknown',type=scheme==='hy2'?'hysteria2':scheme;
 if(type==='vmess')return require('./node-links.cjs').vmess(value,index,decodeBase64);
 if(type==='ssr')return require('./node-links.cjs').ssr(value,index,decodeBase64);
 let u;try{
  if(type==='ss'&&!value.split('#')[0].includes('@')){
   const marker=value.indexOf('#'),payload=decodeBase64(value.slice(5,marker<0?undefined:marker)),at=payload.lastIndexOf('@');if(at<1)throw Error();value='ss://'+encodeURIComponent(payload.slice(0,at))+'@'+payload.slice(at+1)+(marker<0?'':value.slice(marker));
  }
  u=new URL(value);
 }catch{return {name:'无法读取的节点 '+(index+1),type:'unsupported'};}
 let name;try{name=decodeURIComponent(u.hash.slice(1))||'节点 '+(index+1);}catch{name='节点 '+(index+1);}
 const n={name,type,server:u.hostname,port:Number(u.port)||(['hysteria2','tuic'].includes(type)?443:0)};
 try{
  if(type==='anytls'){
   if(u.pathname&&u.pathname!=='/'||!u.username||new Set(u.searchParams.keys()).size!==[...u.searchParams.keys()].length||[...u.searchParams.keys()].some(k=>!['sni','peer','insecure','allowInsecure','alpn','fp'].includes(k)))throw Error();
   n.port=n.port||443;n.password=decodeURIComponent(u.username)+(u.password?':'+decodeURIComponent(u.password):'');
   if(u.searchParams.has('sni')&&u.searchParams.has('peer')&&u.searchParams.get('sni')!==u.searchParams.get('peer'))throw Error();
   const sni=u.searchParams.get('sni')||u.searchParams.get('peer');if(sni)n.sni=sni;
   for(const k of ['insecure','allowInsecure'])if(u.searchParams.has(k)){const b=u.searchParams.get(k);if(!['0','false','1','true'].includes(b))throw Error();n['skip-cert-verify']=(n['skip-cert-verify']||b==='1'||b==='true');}
   if(u.searchParams.has('alpn'))n.alpn=u.searchParams.get('alpn').split(',');if(u.searchParams.has('fp'))n['client-fingerprint']=u.searchParams.get('fp');return n;
  }
  if(['hysteria2','tuic'].includes(type)){
   const allowed=type==='hysteria2'?['sni','insecure','allowInsecure','pinSHA256','obfs','obfs-password','mport']:['sni','allow_insecure','allowInsecure','alpn','congestion_control','udp_relay_mode','disable_sni','reduce_rtt','fast_open'];
   if(u.pathname&&u.pathname!=='/'||!u.username||[...u.searchParams.keys()].some(k=>!allowed.includes(k))||new Set(u.searchParams.keys()).size!==[...u.searchParams.keys()].length)throw Error();
   const bool=(key)=>{const v=u.searchParams.get(key);if(!['0','1','false','true'].includes(v))throw Error();return v==='1'||v==='true';};
   if(type==='hysteria2'){
    n.password=decodeURIComponent(u.username)+(u.password?':'+decodeURIComponent(u.password):'');
    for(const key of ['obfs','obfs-password'])if(u.searchParams.has(key))n[key]=u.searchParams.get(key);
    if(u.searchParams.has('pinSHA256'))n.fingerprint=u.searchParams.get('pinSHA256');
    if(u.searchParams.has('mport'))n.ports=u.searchParams.get('mport');
   }else{
    if(!u.password)throw Error();n.uuid=decodeURIComponent(u.username);n.password=decodeURIComponent(u.password);
    for(const [key,target]of [['congestion_control','congestion-controller'],['udp_relay_mode','udp-relay-mode']])if(u.searchParams.has(key))n[target]=u.searchParams.get(key);
    for(const [key,target]of [['disable_sni','disable-sni'],['reduce_rtt','reduce-rtt'],['fast_open','fast-open']])if(u.searchParams.has(key))n[target]=bool(key);
    if(u.searchParams.has('alpn'))n.alpn=u.searchParams.get('alpn').split(',');
   }
   if(u.searchParams.has('sni'))n.sni=u.searchParams.get('sni');
   const insecure=['insecure','allow_insecure','allowInsecure'].filter(k=>u.searchParams.has(k));if(insecure.length>1)throw Error();if(insecure.length)n['skip-cert-verify']=bool(insecure[0]);
   return n;
  }
  if(!['vless','trojan','ss'].includes(type))return {...n,type:'unsupported'};
  // Xray exports SS with an optional native TLS/ECH transport. It is not
  // ordinary Shadowsocks and must never be silently imported without TLS.
  if(type==='ss'&&u.searchParams.get('security')==='tls')return {...n,type:'ss-tls'};
  if(u.pathname && u.pathname!=='/' || !u.username || new Set(u.searchParams.keys()).size!==[...u.searchParams.keys()].length)throw Error();
  const allowed=type==='vless'?['type','security','sni','fp','pbk','sid','flow','encryption','alpn','spx','allowInsecure','support-x25519mlkem768','path','host','serviceName','ed','eh','mode','headerType']:type==='trojan'?['type','security','sni','peer','fp','alpn','allowInsecure','path','host','serviceName','ed','eh','headerType']:['type','security','plugin'];
  if(u.searchParams.has('headerType')&&u.searchParams.get('headerType')!=='none')return {...n,type:'unsupported'};
  if([...u.searchParams.keys()].some(k=>!allowed.includes(k)))return {...n,type:'unsupported'};
  if(type==='ss'){
   if(u.searchParams.has('type')&&u.searchParams.get('type')!=='tcp'||u.searchParams.has('security')&&u.searchParams.get('security')!=='none')throw Error();let credentials=decodeURIComponent(u.username)+(u.password?':'+decodeURIComponent(u.password):'');if(!credentials.includes(':'))credentials=decodeBase64(credentials);const colon=credentials.indexOf(':');if(colon<1)throw Error();n.cipher=credentials.slice(0,colon);n.password=credentials.slice(colon+1);
   if(u.searchParams.has('plugin'))Object.assign(n,require('./node-links.cjs').ssPlugin(u.searchParams.get('plugin')));
  }else{
   if(u.password)throw Error();n[type==='vless'?'uuid':'password']=decodeURIComponent(u.username);n.network=u.searchParams.get('type')||'tcp';
   const security=u.searchParams.get('security')||(type==='trojan'?'tls':'none');if(!['none','tls','reality'].includes(security))throw Error();n.tls=security!=='none';
   if(u.searchParams.has('mode')&&n.network!=='xhttp')throw Error();
   if(n.network==='httpupgrade'){n.network='ws';n['ws-opts']={...require('./node-transports.cjs').websocket(u.searchParams.get('path'),u.searchParams.get('host')),'v2ray-http-upgrade':true};if(['serviceName','ed','eh'].some(k=>u.searchParams.has(k)))throw Error();}
   else if(n.network==='ws'){if(u.searchParams.has('serviceName'))throw Error();n['ws-opts']=require('./node-transports.cjs').websocket(u.searchParams.get('path'),u.searchParams.get('host'),u.searchParams.has('ed')?u.searchParams.get('ed'):undefined,u.searchParams.has('eh')?u.searchParams.get('eh'):undefined);}
   else if(n.network==='grpc'){if(['path','host','ed','eh'].some(k=>u.searchParams.has(k)))throw Error();n['grpc-opts']={'grpc-service-name':u.searchParams.get('serviceName')||''};}
   else if(n.network==='xhttp'&&type==='vless'){if(['serviceName','ed','eh'].some(k=>u.searchParams.has(k)))throw Error();n['xhttp-opts']={path:u.searchParams.get('path')||'/',...(u.searchParams.get('host')?{host:u.searchParams.get('host')}:{}),...(u.searchParams.get('mode')?{mode:u.searchParams.get('mode')}:{})};}
   else if(['h2','http'].includes(n.network)&&type==='vless'){if(['serviceName','ed','eh'].some(k=>u.searchParams.has(k)))throw Error();n.network='h2';n['h2-opts']={path:u.searchParams.get('path')||'/',...(u.searchParams.get('host')?{host:u.searchParams.get('host').split(',')}:{})};}
   else if(['path','host','serviceName','ed','eh'].some(k=>u.searchParams.has(k)))throw Error();
   if(u.searchParams.has('allowInsecure'))n['skip-cert-verify']=u.searchParams.get('allowInsecure')!=='0';
   // Mihomo Trojan reads sni; VLESS reads servername.
   const sniKey=type==='trojan'?'sni':'servername';
   for(const [key,target]of [['sni',sniKey],['peer',sniKey],['fp','client-fingerprint'],['flow','flow'],['encryption','encryption']])if(u.searchParams.has(key))n[target]=u.searchParams.get(key);
   if(u.searchParams.has('alpn'))n.alpn=u.searchParams.get('alpn').split(',');
   if(security==='reality'){n['reality-opts']={'public-key':u.searchParams.get('pbk')||'','short-id':u.searchParams.get('sid')||''};if(u.searchParams.has('support-x25519mlkem768'))n['reality-opts']['support-x25519mlkem768']=u.searchParams.get('support-x25519mlkem768')==='true';}
   else if(['pbk','sid','spx','support-x25519mlkem768'].some(k=>u.searchParams.has(k)))throw Error();
  }
  return n;
 }catch{return {name,type:'unsupported'};}
}
// Share links go through cccare-convert (Mihomo's own converter, GPL helper).
// The JS parser above stays the reference for the gaps of the pinned converter:
// a link keeps the JS result whenever conversion would silently drop a declared
// security or transport parameter, or the converted node is unusable while the
// JS result is valid, or the link carries a parameter the converter does not
// read. Each case is covered by test/link-convert.test.cjs.
function linkQuery(line){try{if(/^vmess:\/\//i.test(line))return new URLSearchParams();return new URL(line).searchParams;}catch{return new URLSearchParams();}}
// Parameters the pinned converter (Mihomo 1.19.32 common/convert) actually
// reads, per scheme. A link with any other parameter keeps the JS judgment:
// the converter would ignore it silently. Regenerate when Mihomo changes;
// test/link-convert.test.cjs fails on any new difference.
const V_SHARED=['alpn','ed','eh','extra','fp','headerType','host','method','mode','packetEncoding','path','pbk','pcs','security','serviceName','sid','sni','support-x25519mlkem768','type'];
const CONVERTER_READS={
 vless:[...V_SHARED,'encryption','flow','spx'],
 trojan:['allowInsecure','alpn','fp','path','pcs','serviceName','sni','type'],
 ss:['plugin','udp-over-tcp','uot'],
 hysteria2:['alpn','auth','down','insecure','obfs','obfs-password','pinSHA256','sni','up'],
 tuic:['alpn','congestion_control','disable_sni','sni','udp_relay_mode'],
 anytls:['hpkp','insecure','sni'],
 socks:[],socks5:[],http:[],https:[]
};
// spx (Reality spiderX) is read by neither parser and has no Mihomo field.
const NO_OP={ss:{type:['tcp'],security:['none']}};
function unreadParameters(line){
 const scheme=(line.match(/^([a-z0-9]+):\/\//i)?.[1]||'').toLowerCase(),key=scheme==='hy2'?'hysteria2':scheme;
 if(['vmess','ssr'].includes(key))return [];
 const reads=CONVERTER_READS[key];if(!reads)return ['scheme'];
 let u;try{u=new URL(line);}catch{return ['url'];}
 const keys=[...u.searchParams.keys()],out=[];
 if(new Set(keys).size!==keys.length)out.push('duplicate');
 if(u.pathname&&u.pathname!=='/')out.push('path');
 for(const k of keys)if(!reads.includes(k)&&!NO_OP[key]?.[k]?.includes(u.searchParams.get(k)))out.push(k);
 // The converter reads only obfs-local/simple-obfs fully; it drops other
 // plugin options and guesses v2ray-plugin TLS from a substring.
 if(key==='ss'&&u.searchParams.has('plugin')){const [name,...items]=u.searchParams.get('plugin').split(';');if(!['obfs-local','simple-obfs'].includes(name)||items.some(i=>!['obfs','obfs-host'].includes(i.split('=')[0])))out.push('plugin-options');}
 return out;
}
function vmessKeys(line){
 if(!/^vmess:\/\//i.test(line))return [];
 try{const v=JSON.parse(decodeBase64(line.slice(8)));return Object.keys(v).filter(k=>!['v','ps','add','port','id','aid','scy','net','type','host','path','tls','sni','alpn','fp','ed','eh'].includes(k));}catch{return [];}
}
function lostParameters(line,n){
 const q=linkQuery(line),truthy=k=>['1','true'].includes(String(q.get(k)).toLowerCase()),security=q.get('security'),lost=[];
 if(q.has('ech')&&!n['ech-opts'])lost.push('ech');
 if(q.has('plugin')&&(!n.plugin||['v2ray-plugin','gost-plugin'].includes(n.plugin)&&!n['plugin-opts']?.mode))lost.push('plugin');
 if(q.has('mport')&&n.ports===undefined)lost.push('mport');
 if(['insecure','allowInsecure','allow_insecure'].some(truthy)&&n['skip-cert-verify']!==true)lost.push('insecure');
 if(q.has('peer')&&!q.has('sni')&&!n.sni&&!n.servername)lost.push('peer');
 if(security==='reality'&&!n['reality-opts']||security==='tls'&&n.tls!==true&&!['trojan','anytls','hysteria2','tuic'].includes(n.type))lost.push('security');
 if(n.network==='httpupgrade')lost.push('httpupgrade');
 return lost;
}
// Converter defaults that the link never declared: UDP relay is decided by
// CC Care, and the random WebSocket User-Agent would change the list hash on
// every refresh. Empty strings mean "not set" in Mihomo.
function cleanConverted(value){
 const n={};for(const [k,v]of Object.entries(value))if(v!==''&&!['udp','xudp'].includes(k))n[k]=v;
 for(const k of ['port','alterId'])if(typeof n[k]==='string'&&/^\d{1,5}$/.test(n[k]))n[k]=Number(n[k]);
 const ws=n['ws-opts'];if(ws&&typeof ws==='object'){const o={...ws},h={...(o.headers||{})};delete h['User-Agent'];if(h.Host==='')delete h.Host;if(Object.keys(h).length)o.headers=h;else delete o.headers;if(o.path==='')o.path='/';n['ws-opts']=o;}
 return n;
}
function usable(n){if(!n||['unsupported','ss-tls'].includes(n.type))return false;try{require('./node-policy.cjs').inspect(n,{allowDomain:true});return true;}catch{return false;}}
function links(lines){
 if(lines.length>MAX_NODES)throw fail('订阅需要包含 1 至 512 个节点');
 // Xray SS+TLS must be decided before conversion: the converter would return
 // plain Shadowsocks and the policy would then drop the TLS fields.
 const early=lines.map((line,i)=>/^ss:\/\//i.test(line)&&linkQuery(line).get('security')==='tls'?uri(line,i):null);
 const converted=require('./link-convert.cjs').convert(lines.map((line,i)=>early[i]?'':line));
 if(converted===null)return lines.map(uri);
 return lines.map((line,i)=>{
  if(early[i])return early[i];
  const js=uri(line,i),raw=converted[i];
  if(!raw)return usable(js)?js:{name:'无法读取的节点 '+(i+1),type:'unsupported'};
  const n=cleanConverted(raw);
  if(unreadParameters(line).length||vmessKeys(line).length||lostParameters(line,n).length||!usable(n)&&usable(js))return js;
  return n;
 });
}
function serverResolverPolicy(value,proxies){
 const src=require('./source-dns.cjs'),hints=src.hints(value&&!Array.isArray(value)?value.dns:null);if(!hints.length)return null;
 const hosts=[...new Set(proxies.map(n=>typeof n?.server==='string'?n.server.toLowerCase():'').filter(h=>h&&!net.isIP(h)))];
 const table={};
 for(const h of hints)if(hosts.some(host=>src.matches(h.pattern,host))&&!table[h.pattern])table[h.pattern]=h.servers.map(x=>`${x.scheme}://${x.host}:${x.port}${x.path||''}`);
 return Object.keys(table).length?{'nameserver-policy':table}:null;
}
function parse(text){
 if(typeof text!=='string'||Buffer.byteLength(text)>LIMIT)throw fail('订阅内容超过 4 MB');text=text.replace(/^\uFEFF/,'').trim();
 if(/^\s*<(?:!doctype\s+html|html|head|body)\b/i.test(text))throw fail('订阅地址返回了网页，可能是登录、验证或错误页。请使用提供方的 Clash／Mihomo 订阅地址，或从 Clash／节点文件导入');
 let value;try{const doc=YAML.parseDocument(text);if(doc.errors.length||doc.warnings.length)throw Error();value=doc.toJS({maxAliasCount:20});}catch{}
 let proxies=Array.isArray(value)?value:value?.proxies;
 if(!Array.isArray(proxies)){
  const pi=require('./proxy-import.cjs');
  const surge=/^\[Proxy\]/im.test(text)?pi.parseSurge(text):null;
  const qx=!surge&&(/^\[server_local\]/im.test(text)||/^(?:shadowsocks|vmess|vless|trojan|http|socks5)\s*=\s*[^:\s]+:\d+/im.test(text))?pi.parseQuantumultX(text):null;
  if(surge){proxies=surge.proxies;}
  else if(qx){proxies=qx.proxies;}
  else{
   let lines=text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);if(!lines.every(s=>/^[a-z0-9]+:\/\//i.test(s))){text=decodeBase64(text);lines=text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);}
   if(!lines.length||!lines.every(s=>/^[a-z0-9]+:\/\//i.test(s)))throw fail('请使用 Clash／Mihomo YAML 订阅，或受支持的节点链接列表；不会执行订阅内的脚本');
   proxies=links(lines);
  }
 }
 if(!proxies.length)throw fail(Array.isArray(value)||value?.proxies!==undefined?'订阅返回了配置，但其中没有节点。提供方可能按客户端类型返回内容，或节点已过期；请在提供方后台确认订阅有效，也可从 Clash 或节点文件导入':'订阅需要包含 1 至 512 个节点');
 if(proxies.length>MAX_NODES)throw fail('订阅需要包含 1 至 512 个节点');
 if(proxies.some(n=>!n||typeof n!=='object'||Array.isArray(n)))throw fail('订阅节点格式无效');
 proxies=proxies.map((n,i)=>typeof n.name!=='string'||!n.name||n.name.length>256||/[\0\r\n]/.test(n.name)||typeof n.type!=='string'||n.type.length>64?{name:'格式不受支持的节点 '+(i+1),type:'unsupported'}:n);
 // Only the node list survives. Rules, DNS, listeners, includes, providers and
 // executable overrides from downloaded documents are never installed. The only
 // exceptions are kept as data: resolver policies (source-dns.cjs) and scoped
 // public-IPv4 hosts (node-hosts.cjs) for the nodes' own server domains.
 const dns=serverResolverPolicy(value,proxies);
 const scopedHosts=value&&!Array.isArray(value)?require('./node-hosts.cjs').extract(value.hosts,proxies):{};
 const hosts=Object.keys(scopedHosts).length?scopedHosts:null;
 let bytes;try{bytes=YAML.stringify({proxies,...(dns?{dns}:{}),...(hosts?{hosts}:{})});}catch{throw fail('订阅节点无法转换为安全的本地列表');}if(Buffer.byteLength(bytes)>LIMIT)throw fail('展开后的订阅超过 4 MB');return bytes;
}
function record(env,value){
 ensure(env);const dir=directory(env,value);let r;try{r=JSON.parse(read(path.join(dir,'private.json')).toString('utf8'));}catch{throw fail('订阅私有记录无法安全读取，请重新添加原订阅');}
 if(r.schema!==1||r.id!==value||r.environment!==env||typeof r.name!=='string'||!Number.isSafeInteger(r.updatedAt)||!/^[a-f0-9]{64}$/.test(r.hash||''))throw fail('订阅记录无效，请重新添加');
 if(r.autoRefreshHours!==undefined&&!AUTO_REFRESH_HOURS.has(r.autoRefreshHours))throw fail('订阅定时更新周期无效');
 url(r.url,r.allowLocal===true);return r;
}
function view(env,r){
 const file=path.join(directory(env,r.id),'nodes.yaml');read(file);const inventory=require('./private-engine.cjs').sourceInventory(file);
 if(inventory.hash!==r.hash)throw fail('订阅缓存不完整，请重新下载；当前节点副本不会改变');
 return {id:r.id,environment:env,name:r.name,file,hash:r.hash,nodes:inventory.nodes,count:inventory.nodes.length,supportedCount:inventory.nodes.filter(n=>n.supported||n.canEnableTLS).length,updatedAt:r.updatedAt,autoRefreshHours:AUTO_REFRESH_HOURS.has(r.autoRefreshHours)?r.autoRefreshHours:0,downloadMode:r.allowLocal?'local':'direct',clashModified:false,systemNetworkModified:false,activeConnectionChanged:false};
}
function list(env){
 cfg.name(env);const dir=base(env);require('./environments.cjs').assertUsable(env);if(!fs.existsSync(dir))return {environment:env,subscriptions:[]};ensure(env);
 return {environment:env,subscriptions:fs.readdirSync(dir).filter(v=>/^[a-f0-9]{24}$/.test(v)).map(value=>{try{return view(env,record(env,value));}catch{return {id:value,environment:env,name:'需要重新读取的订阅',unavailable:true};}})};
}
async function save(input,deps={}){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['env','id','name','url','acknowledgeDirect','allowLocal','autoRefreshHours'].includes(k)))throw fail('订阅输入无效');
 const env=cfg.name(input.env);ensure(env);const existing=input.id?record(env,id(input.id)):null;
 if(deps.requireAutoRefresh&&(!existing?.autoRefreshHours||existing.allowLocal))throw fail('这份订阅没有开启后台更新');
 if(!existing&&input.acknowledgeDirect!==true)throw fail('请先确认：订阅通过当前网络直接下载，独立于 Claude 的专用连接');
 const value=existing?.id||crypto.randomBytes(12).toString('hex'),name=existing?.name||(typeof input.name==='string'?input.name.trim():'');
 if(typeof name!=='string'||!name||name.length>80||/[\0\r\n]|:\/\//.test(name))throw fail('请给订阅起一个 1 至 80 字的名称，不要把链接或令牌填作名称');
 const address=existing?.url||input.url,allowLocal=existing?.allowLocal??input.allowLocal===true;url(address,allowLocal);
 if(existing&&['url','name','allowLocal'].some(k=>input[k]!==undefined))throw fail('更新只读取已保存的订阅，不能同时更换链接或名称');
 const autoRefreshHours=input.autoRefreshHours!==undefined?Number(input.autoRefreshHours):(existing?.autoRefreshHours||0);
 if(!AUTO_REFRESH_HOURS.has(autoRefreshHours))throw fail('定时更新周期仅支持关闭或 6、12、24 小时');
 {
  const text=await (deps.download||download)(address,{allowLocal}),bytes=parse(text),hash=cfg.hash(bytes),next={schema:1,id:value,environment:env,name,url:address,allowLocal,updatedAt:(deps.now||Date.now)(),hash,...(autoRefreshHours?{autoRefreshHours}:{})};
  return require('./environment-sessions.cjs').withLock(()=>{
   // Network I/O does not hold the environment lock. Competing updates use an
   // optimistic record check before the short synchronous commit.
   const dir=ensure(env,value);
   if(existing&&cfg.hash(read(path.join(dir,'private.json')))!==cfg.hash(JSON.stringify(existing,null,2)+'\n'))throw fail('订阅记录已经变化，请重新读取');
   cfg.atomic(path.join(dir,'nodes.yaml'),bytes);cfg.writeJSON(path.join(dir,'private.json'),next);
   return {...view(env,next),previousHash:existing?.hash||null,changed:!!existing&&hash!==existing.hash};
  });
 }
}
// Read-only preference: configures how often the cached node list refreshes.
// Never changes active connections or swaps nodes.
function setPolicy(input){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['env','id','autoRefreshHours'].includes(k)))throw fail('订阅刷新设置无效');
 const env=cfg.name(input.env),value=id(input.id),hours=Number(input.autoRefreshHours);
 if(!AUTO_REFRESH_HOURS.has(hours))throw fail('定时更新周期仅支持关闭或 6、12、24 小时');
 return require('./environment-sessions.cjs').withLock(()=>{
  const existing=record(env,value),dir=ensure(env,value);
  const next={...existing};
  if(hours)next.autoRefreshHours=hours;else delete next.autoRefreshHours;
  cfg.writeJSON(path.join(dir,'private.json'),next);
  return view(env,next);
 });
}
async function refreshDue(env,deps={}){
 cfg.name(env);const now=(deps.now||Date.now)(),dir=base(env);
 if(!fs.existsSync(dir))return {environment:env,checked:0,updated:0,changedIds:[],errors:[],activeConnectionChanged:false};
 ensure(env);
 const ids=fs.readdirSync(dir).filter(v=>/^[a-f0-9]{24}$/.test(v));
 let checked=0,updated=0;const changedIds=[],errors=[];
 for(const value of ids){
  let r;try{r=record(env,value);}catch{continue;}
  const hours=AUTO_REFRESH_HOURS.has(r.autoRefreshHours)?r.autoRefreshHours:0;
  if(!hours)continue;
  checked++;
  if(now-r.updatedAt<hours*3600*1000)continue;
  try{
   const res=await save({env,id:value},deps);
   updated++;if(res.changed)changedIds.push(value);
  }catch(e){errors.push({id:value,name:r.name,message:e.message});}
 }
 return {environment:env,checked,updated,changedIds,errors,activeConnectionChanged:false};
}
// Only already-authorized remote subscriptions that belong to this pool can
// be fetched on an outage. The Guard coalesces/throttles calls to this path.
async function refreshTransitSources(env, files, deps = {}) {
 const ids = new Set();
 for (const file of files) {
  const value = path.basename(path.dirname(file));
  if (/^[a-f0-9]{24}$/.test(value) && file === path.join(directory(env,value),'nodes.yaml')) ids.add(value);
 }
 const attempts = [];
 for (const value of ids) {
  let r;try{r=record(env,value);}catch{continue;}
  if (r.allowLocal || !r.autoRefreshHours || !AUTO_REFRESH_HOURS.has(r.autoRefreshHours)) continue;
  attempts.push(value);
  if (attempts.length === 4) break;
 }
 const results = await Promise.allSettled(attempts.map(value => save({env,id:value},{
  requireAutoRefresh:true,
  download:deps.download||((address,options)=>download(address,{...options,timeoutMs:12000,idleTimeoutMs:5000}))
 })));
 return { attempted:results.length, changed:results.some(result=>result.status==='fulfilled'&&result.value.changed) };
}

function source(env,file,{requireFresh=false}={}){
 const parent=path.dirname(file),value=path.basename(parent);
 if(file!==path.join(directory(env,value),'nodes.yaml'))throw fail('订阅节点来源不属于当前环境');const r=record(env,value),result=view(env,r);
 if(r.updatedAt>Date.now()+60000)throw fail('订阅更新时间异常，请核对本机时间或重新读取订阅');
 return result;
}
module.exports={save,list,source,parse,download,publicIPv4,url,setPolicy,refreshDue,refreshTransitSources,AUTO_REFRESH_HOURS,TTL,_testing:{downloadTLSOptions,downloadError,uri,links,lostParameters,unreadParameters,cleanConverted}};
