'use strict';
// One policy for file, subscription and external-client inventories.
// Field names and types come from the pinned Mihomo schema (node-schema.json).
// Only settings that change where traffic leaves, contact another host, or read
// local files are refused. Weaker trust on the node hop is accepted with a
// persistent notice: Claude traffic stays end-to-end HTTPS and Guard still
// verifies the fixed exit. Fields the pinned core never reads are dropped from
// the private copy so a later core upgrade cannot activate them unreviewed.
const net=require('node:net'),schema=require('./node-schema.json');
const plain=v=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
const domain=s=>typeof s==='string'&&s.length<=253&&s===s.toLowerCase()&&s.includes('.')&&!net.isIP(s)&&!s.endsWith('.local')&&s.split('.').every(l=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l));
const NETWORKS={vmess:['tcp','ws','grpc','http','h2'],vless:['tcp','ws','grpc','http','h2','xhttp'],trojan:['tcp','ws','grpc']};
const OPTS={ws:'ws-opts',grpc:'grpc-opts',http:'http-opts',h2:'h2-opts',xhttp:'xhttp-opts'};
const PLUGINS=['obfs','v2ray-plugin','gost-plugin','shadow-tls','restls','jls'];
const MODERN_SS=new Set(['aes-128-gcm','aes-192-gcm','aes-256-gcm','chacha20-ietf-poly1305','xchacha20-ietf-poly1305','2022-blake3-aes-128-gcm','2022-blake3-aes-256-gcm','2022-blake3-chacha20-poly1305']);
const PLAIN_SS=new Set(['none','plain','dummy']);
const REQUIRED={ss:['cipher','password'],ssr:['cipher','password','obfs','protocol'],vmess:['uuid'],vless:['uuid'],trojan:['password'],anytls:['password'],http:[],socks5:[],hysteria2:['password'],tuic:[['uuid','token']],ssh:['username',['password','private-key']]};
const HANDSHAKE=/^(?:connection|upgrade|content-length|transfer-encoding|sec-websocket-key|sec-websocket-version|sec-websocket-extensions)$/i;
const PLACEHOLDER_LABELS=new Set(['剩余流量','距离下次重置剩余','套餐到期','官网','当前入口','流量重置','过期时间','到期时间','最新网址']);
const SSH_PEM=/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;
const TEXT={
 certificate:'证书未验证：无法核实节点服务器身份。Claude 仍是端到端 HTTPS，出口检查照常执行',
 legacyVMess:'旧式 VMess 认证（alterId 不为 0）：较容易被识别和干扰',
 legacyCipher:'旧式加密方式：较容易被识别和干扰',
 plaintext:'节点外层未加密：单独使用时本地网络能看到访问的网站域名，内容仍是 HTTPS；放在中转后面则由中转加密',
 sshHostKey:'SSH 节点未填写 host-key 主机公钥指纹，建议填写以防止中间人伪造服务器'
};
// Detects subscription notice placeholders (ported from Claude Cage import.go).
// Real CDN nodes can share 1.1.1.1:443 with TLS, so 1.1.1.1:443 requires
// explicit non-TLS VLESS plus a notice label.
function isInfoPlaceholder(n){
 if(!plain(n))return null;
 const server=typeof n.server==='string'?n.server.trim():'';
 const port=Number(n.port);
 if(server==='8.8.8.8'){
  if(port!==8)return null;
 }else if(server==='1.1.1.1'){
  if(n.type!=='vless'||n.tls!==false||port!==443)return null;
 }else return null;
 const name=typeof n.name==='string'?n.name.trim():'';
 if(name.startsWith('强烈推荐使用官方客户端'))return {placeholder:true,label:'强烈推荐使用官方客户端'};
 const sep=name.search(/[:：]/);
 if(sep>0){
  const label=name.slice(0,sep).trim();
  if(PLACEHOLDER_LABELS.has(label))return {placeholder:true,label};
 }
 return null;
}
function address(server,{allowDomain=false}={}){
 if(allowDomain&&domain(server))return;
 if(net.isIP(server)!==4||/^(?:0\.|127\.|169\.254\.|198\.1[89]\.)/.test(server)||Number(server.split('.')[0])>=224)throw Error('节点地址需为真实 IPv4 或受支持的服务器域名；不支持 IPv6、回环或 fake-IP');
}
function invalid(where){return Error('节点字段 '+where+' 的格式无效');}
// Mirrors Mihomo's weakly typed decoding, but emits the canonical value so the
// checks below and the core read the same thing.
function coerce(v,type,where,tag,ignored){
 if(type.startsWith('struct:'))return walk(v,type.slice(7),tag,where,ignored);
 if(type.startsWith('[]')){if(!Array.isArray(v)||v.length>64)throw invalid(where);return v.map(x=>coerce(x,type.slice(2),where,tag,ignored));}
 const map=type.match(/^map\[string\](.+)$/);
 if(map){if(!plain(v)||Object.keys(v).length>32)throw invalid(where);return Object.fromEntries(Object.entries(v).map(([k,x])=>{if(!k||k.length>256||/[\x00-\x1f\x7f]/.test(k))throw invalid(where);return [k,map[1]==='any'?x:coerce(x,map[1],where+'.'+k,tag,ignored)];}));}
 if(type==='bool'){if(typeof v==='boolean')return v;if(v==='true'||v===1)return true;if(v==='false'||v===0)return false;throw invalid(where);}
 if(/^u?int\d*$/.test(type)){const n=typeof v==='string'&&/^\d{1,15}$/.test(v)?Number(v):v;if(!Number.isSafeInteger(n)||n<0&&type.startsWith('u'))throw invalid(where);return n;}
 if(type==='float64'){if(typeof v!=='number'||!Number.isFinite(v))throw invalid(where);return v;}
 if(type==='string'||type==='scalar'){
  if(typeof v==='number'&&Number.isFinite(v))return v;
  const allowPEM=where==='private-key'&&typeof v==='string'&&SSH_PEM.test(v);
  if(typeof v!=='string'||v.length>(allowPEM?16384:8192)||(allowPEM?/\0/.test(v):/[\0\r\n]/.test(v)))throw invalid(where);
  return v;
 }
 return v;
}
function walk(value,struct,tag,where,ignored){
 if(!plain(value))throw invalid(where||'节点');
 const fields=schema.structs[struct+'#'+tag],out={};if(!fields)throw invalid(where||'节点');
 for(const [k,v]of Object.entries(value)){
  const p=where?where+'.'+k:k;
  if(!Object.hasOwn(fields,k)){ignored.push(p);continue;}
  if(v===null||v===undefined)continue;
  out[k]=coerce(v,fields[k],p,tag,ignored);
 }
 return out;
}
function deep(value,fn,where=''){if(Array.isArray(value))value.forEach((v,i)=>deep(v,fn,where));else if(plain(value))for(const [k,v]of Object.entries(value)){fn(k,v,value);deep(v,fn,where+'.'+k);}}
// Alias spellings used by other clients. Mihomo reads only one per protocol.
function aliases(value,notices){
 const n={...value},sniField=['vmess','vless'].includes(n.type)?'servername':['trojan','anytls','hysteria2','tuic','http'].includes(n.type)?'sni':null;
 const other=sniField==='servername'?'sni':'servername';
 if(sniField&&n[other]!==undefined){if(n[sniField]===undefined){n[sniField]=n[other];notices.push('已按 '+sniField+' 读取 '+other+' 字段');}delete n[other];}
 if(['vless','vmess'].includes(n.type)&&n.uid!==undefined){
  if(n.uuid===undefined){n.uuid=n.uid;notices.push('已按 uuid 读取 uid 字段');}
  delete n.uid;
 }
 if(n['ws-path']!==undefined||n['ws-headers']!==undefined){
  const opts=plain(n['ws-opts'])?{...n['ws-opts']}:n['ws-opts']===undefined?{}:null;
  if(!opts)throw Error('WebSocket 字段 ws-opts 格式无效');
  if(n['ws-path']!==undefined){
   if(typeof n['ws-path']!=='string'||!n['ws-path']||/[\0\r\n]/.test(n['ws-path']))throw Error('WebSocket 字段 ws-path 无效，未忽略该字段');
   if(opts.path!==undefined&&opts.path!==n['ws-path'])throw Error('WebSocket 字段 ws-path 与 ws-opts.path 冲突');
   opts.path=n['ws-path'];
   delete n['ws-path'];
  }
  if(n['ws-headers']!==undefined){
   if(!plain(n['ws-headers']))throw Error('WebSocket 字段 ws-headers 格式无效');
   const headers=plain(opts.headers)?{...opts.headers}:opts.headers===undefined?{}:null;
   if(!headers)throw Error('WebSocket 字段 ws-opts.headers 格式无效');
   for(const [k,v]of Object.entries(n['ws-headers'])){
    if(headers[k]!==undefined&&headers[k]!==v)throw Error('WebSocket 字段 ws-headers 与 ws-opts.headers 冲突');
    headers[k]=v;
   }
   opts.headers=headers;
   delete n['ws-headers'];
  }
  n['ws-opts']=opts;
  notices.push('已按 ws-opts 读取旧式 WebSocket 字段');
 }
 if(n.type==='vmess'){if(n.alterId===undefined)n.alterId=0;if(n.cipher===undefined)n.cipher='auto';}
 return n;
}
function inspect(input,{allowDomain=false}={}){
 if(!plain(input))throw Error('请选择一个完整节点');
 if(input.type==='ss-tls')throw Error('这份 Shadowsocks 节点额外启用了 TLS／ECH，当前不支持。请在 3X-UI 使用普通 TCP 的 SS-2022 入站（安全选项 none），再更新订阅；不要只删除链接参数');
 if(!schema.types[input.type])throw Error('尚未支持这个节点协议；可使用 Shadowsocks（含 obfs／v2ray-plugin／shadow-tls）、ShadowsocksR、VMess、VLESS、Trojan、AnyTLS、Hysteria2、TUIC、SSH、HTTP 或 SOCKS5');
 // Mihomo reads type and smux outside the protocol struct.
 const notices=[],ignored=[],value=aliases(input,notices),{type,smux,...rest}=value;
 const n={type,...walk(rest,schema.types[type],'proxy','',ignored)};
 if(smux!==undefined&&smux!==null)n.smux=walk(smux,schema.smux,'proxy','smux',ignored);
 if(typeof n.name!=='string'||!n.name||n.name.length>256||/[\x00-\x1f\x7f]/.test(n.name)||['DIRECT','REJECT','GLOBAL','PASS','COMPATIBLE'].includes(n.name.toUpperCase()))throw Error('节点名称无效');
 address(n.server,{allowDomain});
 // A node without its credential cannot connect; do not list it as usable.
 const need=REQUIRED[n.type].find(k=>Array.isArray(k)?!k.some(x=>n[x]):!n[k]);
 if(need)throw Error('节点缺少 '+[need].flat().join(' 或 ')+'，请重新导出完整节点');
 // Route: the exit, interface and outer hop are fixed by CC Care.
 if(['dialer-proxy','interface-name','routing-mark'].some(k=>n[k]!==undefined))throw Error('节点自带前置代理、出口网卡或路由标记；这些由 CC Care 固定，不会采用');
 if(n.type==='hysteria2'&&n.ports!==undefined){
  const ports=String(n.ports);if(!/^\d{1,5}(?:-\d{1,5})?(?:,\d{1,5}(?:-\d{1,5})?)*$/.test(ports)||ports.split(/[,-]/).some(p=>Number(p)<1||Number(p)>65535))throw Error('Hysteria2 端口跳跃范围无效');
  if(n['hop-interval']!==undefined&&!/^\d{1,5}(?:-\d{1,5})?$/.test(String(n['hop-interval'])))throw Error('Hysteria2 端口跳跃间隔无效');
  if(n.port!==undefined&&(!Number.isInteger(n.port)||n.port<1||n.port>65535))throw Error('节点端口无效');
 }else if(!Number.isInteger(n.port)||n.port<1||n.port>65535)throw Error('节点端口无效');
 if(n.type==='tuic'&&n.ip!==undefined&&n.ip!==n.server)throw Error('TUIC 节点指定了另一个连接地址，不会采用');
 if(n['realm-opts']?.enable===true)throw Error('Hysteria2 Realm 需要连接第三方服务器，不支持');
 const download=n['xhttp-opts']?.['download-settings'];
 if(download&&(download.server!==undefined&&download.server!==n.server||download.port!==undefined&&download.port!==n.port))throw Error('XHTTP 下行指向另一台服务器，不支持');
 // Outer transport. UDP outer layers inside TCP protocols are not classified as UDP nodes.
 const network=n.network||'tcp';
 if(NETWORKS[n.type]&&!NETWORKS[n.type].includes(network))throw Error('传输方式 '+network+' 暂不支持；mKCP 等外层 UDP 传输不会采用');
 if(['tlsmirror-opts','mekya-opts','mkcp-opts'].some(k=>n[k]!==undefined))throw Error('节点使用尚未支持的传输伪装');
 for(const [net,key]of Object.entries(OPTS))if(n[key]!==undefined&&(net!==network||!NETWORKS[n.type])){delete n[key];ignored.push(key);}
 if(n.flow&&network!=='tcp')throw Error('订阅配置自相矛盾：Vision flow 只能用于 TCP 传输，请联系提供方修正');
 if(n['reality-opts']&&!['tcp','grpc','xhttp'].includes(network))throw Error('订阅配置自相矛盾：Reality 不能配合 '+network+' 传输，请联系提供方修正');
 for(const h of [n['ws-opts']?.headers,n['xhttp-opts']?.headers,n['plugin-opts']?.headers])if(h&&Object.keys(h).some(k=>HANDSHAKE.test(k)))throw Error('节点请求头与传输握手冲突');
 if(n.type==='ss'&&(n.plugin!==undefined||n['plugin-opts']!==undefined)){
  if(n.plugin==='kcptun')throw Error('kcptun 插件使用 UDP 外层，暂不支持');
  if(!PLUGINS.includes(n.plugin))throw Error('不认识的 Shadowsocks 插件');
  n['plugin-opts']=walk(n['plugin-opts']||{},schema.plugins[n.plugin],'obfs','plugin-opts',ignored);
  const mode=n['plugin-opts'].mode;
  if(n.plugin==='obfs'&&!['http','tls'].includes(mode)||['v2ray-plugin','gost-plugin'].includes(n.plugin)&&mode!=='websocket')throw Error('Shadowsocks 插件模式无效');
  if(n.plugin==='shadow-tls'&&!n['plugin-opts'].host)throw Error('shadow-tls 缺少握手域名 host');
 }
 // Inspect the canonical plugin fields too: weakly typed switches must be
 // normalized before deciding whether they trigger additional DNS or file I/O.
 // Local data and extra lookups.
 let deny='';
 deep(n,(k,v,parent)=>{
  if(k==='certificate'&&v)deny='节点要求读取本机证书文件，不会采用';
  if(k==='private-key'&&v){
   if(n.type==='ssh'&&parent===n){
    if(typeof v!=='string'||!SSH_PEM.test(v))deny='SSH 节点的 private-key 必须直接填写私钥内容，不能引用本机文件';
   }else{
    deny='节点要求读取本机证书文件，不会采用';
   }
  }
  if(k==='ech-opts'&&plain(v)&&v.enable===true&&!v.config)deny='节点的 ECH 需要额外 DNS 查询；只支持写明 ECH 配置的节点';
 });
 if(deny)throw Error(deny);
 if(ignored.length)notices.push('已忽略内置内核不使用的字段：'+[...new Set(ignored)].slice(0,8).join('、'));
 return {node:JSON.parse(JSON.stringify(n)),notices};
}
function validate(value,options){return inspect(value,options).node;}
// Trust downgrades shown with the node; none of them changes the exit.
function warnings(n){
 const out=[],tls=n.tls===true||!!n['reality-opts']||['trojan','anytls','hysteria2','tuic'].includes(n.type);
 let skip=false;deep(n,(k,v)=>{if(k==='skip-cert-verify'&&v===true)skip=true;});
 if(skip&&!n['reality-opts'])out.push({code:'certificate',text:TEXT.certificate});
 if(n.type==='ssh'&&(!Array.isArray(n['host-key'])||!n['host-key'].length))out.push({code:'host-key',text:TEXT.sshHostKey});
 if(n.type==='vmess'&&n.alterId>0)out.push({code:'legacy',text:TEXT.legacyVMess});
 if(n.type==='ssr'||n.type==='ss'&&!MODERN_SS.has(n.cipher)&&!PLAIN_SS.has(n.cipher))out.push({code:'legacy',text:TEXT.legacyCipher});
 const wrapped=n.type==='ss'&&(['shadow-tls','restls','jls'].includes(n.plugin)||n['plugin-opts']?.tls===true);
 if(n.type==='ss'&&PLAIN_SS.has(n.cipher)&&!wrapped||n.type==='vmess'&&['none','zero'].includes(n.cipher)&&!tls||n.type==='vless'&&!tls&&(!n.encryption||n.encryption==='none')||['http','socks5'].includes(n.type)&&!tls)out.push({code:'plaintext',text:TEXT.plaintext});
 return out;
}
function describe(n){const udp=require('./udp-nodes.cjs').isUDP(n);return {transport:udp?'quic':n?.network===undefined?'tcp':['tcp','ws','grpc','h2','http','xhttp','mkcp','kcp'].includes(n?.network)?n.network:'unknown',requiresEndpointResolution:domain(n?.server)};}
function importNode(value,{verifyTLS=false,...options}={}){
 if(verifyTLS!==false&&verifyTLS!==true)throw Error('证书验证选项必须明确开启或关闭');
 if(verifyTLS){if(value?.type!=='anytls')throw Error('此证书修正仅适用于 AnyTLS');return validate({...value,'skip-cert-verify':false},options);}
 return validate(value,options);
}
module.exports={validate,inspect,warnings,importNode,isInfoPlaceholder,domain,address,describe,TEXT};
