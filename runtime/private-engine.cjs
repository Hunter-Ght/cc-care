'use strict';
// Dedicated user process: no TUN, system proxy, system DNS or client mutations.
const fs=require('node:fs'),path=require('node:path'),net=require('node:net'),os=require('node:os'),cp=require('node:child_process'),crypto=require('node:crypto'),YAML=require('./dependencies.cjs')('yaml');
const cfg=require('./config.cjs');
const platformFs=require('./platform/fs-acl.cjs'),platformIpc=require('./platform/ipc.cjs'),platformNet=require('./platform/net.cjs'),platformProc=require('./platform/process.cjs');
const base=c=>path.join(cfg.envDir(c.name),'private-engine');
const generatedFile=c=>path.join(base(c),'config.yaml');
const enabled=c=>c.engine?.kind==='private-mihomo';
// Outer interfaces: Wi-Fi/Ethernet (enN) or a PPPoE dial-up link on top of
// Ethernet (pppN). TUN/utun, bridges, IPsec and other virtual links stay refused.
// A self-assigned 169.254 address cannot reach a node: an Ethernet port that
// only carries PPPoE is not offered as an exit.
const OUTER_INTERFACE=/^(?:en|ppp)[0-9]+$/,POINT_TO_POINT=/^ppp[0-9]+$/;
const usableIPv4=r=>(r.family==='IPv4'||r.family===4)&&!r.internal&&net.isIP(r.address)===4&&!r.address.startsWith('169.254.');
function failure(code,message){const error=Error(message);error.code=code;return error;}
function sourcePath(file){
 if(!path.isAbsolute(file||'')||path.normalize(file)!==file||/[\0\r\n]/.test(file))throw failure('CC_ENGINE_SOURCE_UNAVAILABLE','请选择本机节点 YAML 文件');
 let current=path.parse(file).root;for(const part of file.slice(current.length).split(path.sep).filter(Boolean)){current=path.join(current,part);const stat=fs.lstatSync(current);if(stat.isSymbolicLink())throw failure('CC_ENGINE_SOURCE_UNAVAILABLE','节点来源路径不能包含链接，请重新选择原始文件');}
 const stat=fs.lstatSync(file),owned=!process.getuid||stat.uid===require('./platform/posix.cjs').uid(),privilegedCache=stat.uid===0&&(require('./platform/posix.cjs').mode(stat)&0o022)===0;
 if(!stat.isFile()||stat.nlink!==1||stat.size>4*1024*1024||(!owned&&!privilegedCache))throw failure('CC_ENGINE_SOURCE_UNAVAILABLE','节点来源文件归属、类型或大小异常，请重新选择');
 return stat;
}
const group=c=>require('./provider-nodes.cjs').groupName(c);
function privateFile(file){const s=fs.lstatSync(file);if(s.isSymbolicLink()||!s.isFile()||!platformFs.isStatPrivate(s))throw Error('专用代理文件归属或权限异常');if(process.platform==='win32')platformFs.verifyPrivatePath(file);return s;}
const statSig=s=>[s.dev,s.ino,s.mode,s.uid,s.gid,s.nlink,s.size,s.mtimeNs,s.ctimeNs].map(String).join(':');
// Stat-verified short cache for private YAML/JSON files (node.yaml, config.yaml).
// Opens with O_NOFOLLOW and validates full inode/ctime/mtime/size/mode on every call;
// any change (even with restored mtime, which updates ctimeNs) immediately misses.
const parsedPrivateCache=new Map();
function readPrivateVerified(file,parse,{expectedHash,onHashMismatch}={}){
 if(process.platform==='win32')platformFs.verifyPrivatePath(file);
 const fd=fs.openSync(file,platformFs.openFlagsReadNoFollow());
 try{
  const s=fs.fstatSync(fd,{bigint:true});
  if(!s.isFile()||!platformFs.isStatPrivate(s))throw Error('专用代理文件归属或权限异常');
  const sig=statSig(s),now=require('node:perf_hooks').performance.now(),old=parsedPrivateCache.get(file);
  if(old&&old.sig===sig&&now>=old.at&&now-old.at<1000){
   if(expectedHash&&old.hash!==expectedHash)throw onHashMismatch();
   return old;
  }
  const bytes=fs.readFileSync(fd),after=fs.fstatSync(fd,{bigint:true});
  if(statSig(after)!==sig)throw Error('专用代理文件在核对期间发生变化');
  const hash=cfg.hash(bytes);
  if(expectedHash&&hash!==expectedHash)throw onHashMismatch();
  const entry={sig,at:now,bytes,hash,value:parse(bytes)};
  parsedPrivateCache.set(file,entry);
  if(parsedPrivateCache.size>32)parsedPrivateCache.delete(parsedPrivateCache.keys().next().value);
  return entry;
 }finally{fs.closeSync(fd);}
}
function validate(c){
 if(!c.engine)return;
 const e=c.engine,keys=['kind','executable','executableHash','interfaceName','nodeFile','nodeHash','expiresAt','dnsPort','resolvers','origin','transit','accessPolicy','devAcceleration'];
 if(!enabled(c)||Object.keys(e).some(k=>!keys.includes(k)))throw Error('专用代理设置格式无效');
 if(c.mode!=='guarded'||c.requireTun!==false||c.proxyClientBinding||c.networkPolicy||c.rulesHostSuffixes?.length)throw Error('专用代理不能混用 Clash 接入、全局 DNS 或旁路设置');
 if(c.nodeProvider!=='cccare-private'||c.routeRoot!==group(c))throw Error('专用代理必须绑定独立来源和固定分组');
 if(!path.isAbsolute(e.executable||'')||!/^([a-f0-9]{64})$/.test(e.executableHash||'')||e.nodeFile!==path.join(base(c),'node.yaml')||!/^[a-f0-9]{64}$/.test(e.nodeHash||''))throw Error('专用引擎或节点文件未锁定');
 if(!platformNet.isValidOuterInterfaceName(e.interfaceName||''))throw Error('请选择真实 Wi-Fi／以太网／PPPoE 拨号接口，不能使用 TUN 接口');
 if(!Number.isSafeInteger(e.expiresAt)||!Number.isInteger(e.dnsPort)||e.dnsPort<1024||e.dnsPort>65535||[c.guardPort,Number(new URL(c.upstream).port)].includes(e.dnsPort))throw Error('专用 DNS 端口或来源有效期无效');
 if(!Array.isArray(e.resolvers)||!e.resolvers.length||e.resolvers.length>4)throw Error('请选择专用加密 DNS');
 for(const value of e.resolvers){const u=new URL(value);if(u.protocol!=='https:'||net.isIP(u.hostname)!==4||u.username||u.password||u.search||u.hash||u.pathname!=='/dns-query'||u.port)throw Error('专用 DNS 只支持明确 IPv4 的 HTTPS DoH 地址');}
 if(e.accessPolicy!==undefined&&e.accessPolicy!=='private-v1')throw Error('专用代理授权策略不受支持');
 if(e.transit)require('./private-route.cjs').validateTransit(e.transit);
 require('./dev-acceleration.cjs').validate(c);
 if(e.origin){const o=e.origin;if(Object.keys(o).some(k=>!['client','file','hash','label','mlkem','endpoint','verifyTLS'].includes(k))||!['party','verge','file','subscription'].includes(o.client)||!path.isAbsolute(o.file||'')||!/^[a-f0-9]{64}$/.test(o.hash||'')||typeof o.label!=='string'||o.label.length>256||/[\0\r\n]/.test(o.label)||typeof o.mlkem!=='boolean')throw Error('节点来源记录无效');if(o.verifyTLS!==undefined&&typeof o.verifyTLS!=='boolean')throw Error('证书验证确认无效');if(Object.hasOwn(o,'endpoint'))require('./node-endpoint.cjs').validate(o.endpoint,{finalHop:true});}
 platformIpc.validateControlEndpoint(c.name,base(c),c.controller);
}
function node(value,options){return require('./node-policy.cjs').validate(value,options);}
function readSourceSnapshot(file,{allowMissingProxies=false}={}){
 const before=sourcePath(file),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let bytes,stat;
 try{stat=fs.fstatSync(fd);if(before.dev!==stat.dev||before.ino!==stat.ino)throw failure('CC_ENGINE_SOURCE_UNAVAILABLE','节点来源在读取时发生变化，请重试');bytes=fs.readFileSync(fd);const after=fs.fstatSync(fd);if(after.size!==stat.size||after.mtimeMs!==stat.mtimeMs||after.ctimeMs!==stat.ctimeMs)throw failure('CC_ENGINE_SOURCE_UNAVAILABLE','节点来源在读取时发生变化，请重试');}finally{fs.closeSync(fd);}
 if(bytes.length>4*1024*1024)throw Error('节点来源文件过大');let v;try{const document=YAML.parseDocument(bytes.toString('utf8'));if(document.errors.length||document.warnings.length)throw Error();v=document.toJS({maxAliasCount:20});}catch{throw Error('节点 YAML 无法读取');}
 if(allowMissingProxies&&v&&typeof v==='object'&&!Object.hasOwn(v,'proxies'))v={proxies:[]};
 if(!Array.isArray(v?.proxies)||v.proxies.length>512)throw Error('来源必须包含 proxies 节点列表');
 // Only resolver hints (source-dns.cjs) and scoped public-IPv4 hosts (node-hosts.cjs)
 // for proxy server domains are read from the source document.
 return {values:v.proxies,dns:require('./source-dns.cjs').hints(v.dns),hosts:require('./node-hosts.cjs').extract(v.hosts,v.proxies),hash:cfg.hash(bytes),identity:{dev:stat.dev,ino:stat.ino,size:stat.size,mtimeMs:stat.mtimeMs,ctimeMs:stat.ctimeMs}};
}
function sourceInventory(file,snapshot=readSourceSnapshot(file)){
 const policy=require('./node-policy.cjs');
 const values=snapshot.values,counts=new Map();for(const n of values)counts.set(n?.name,(counts.get(n?.name)||0)+1);
 return {hash:snapshot.hash,nodes:values.map(n=>{const ph=policy.isInfoPlaceholder(n);let reason='';if(ph){reason='订阅信息占位节点（'+ph.label+'），不是实际代理节点';}else{try{if(n?.type==='unsupported'&&n['cccare-import-error']==='vmess-format')throw Error('VMess 分享链接格式、旧式认证或参数暂不支持，请导出 Clash YAML 节点重试');node(n,{allowDomain:true});if(counts.get(n.name)!==1)throw Error('同一来源存在重名节点，请先修改名称');}catch(e){reason=e.message;}}let canEnableTLS=false;if(!ph&&n?.type==='anytls'&&n['skip-cert-verify']===true){try{policy.importNode(n,{allowDomain:true,verifyTLS:true});canEnableTLS=counts.get(n.name)===1;}catch{}}const notes=ph?{transport:null,certificate:null}:nodeNotes(n);return {transportNotice:notes.transport,canEnableTLS,placeholder:Boolean(ph),name:typeof n?.name==='string'?n.name.slice(0,256):'无效节点',type:typeof n?.type==='string'&&n.type.length<=64?n.type:'unknown',outerTransport:require('./udp-nodes.cjs').isUDP(n)?'udp-quic':'tcp',...policy.describe(n),supported:!reason,reason,certificateWarning:notes.certificate,reality:!!n?.['reality-opts'],mlkem:n?.['reality-opts']?.['support-x25519mlkem768']===true};})};
}
// Inventory notices: trust downgrades and normalizations, never route changes.
function nodeNotes(n){
 const policy=require('./node-policy.cjs');let node,notices=[];
 try{({node,notices}=policy.inspect(n,{allowDomain:true}));}catch{return {transport:null,certificate:null};}
 const w=policy.warnings(node),certificate=w.some(x=>x.code==='certificate')?policy.TEXT.certificate:null;
 const transport=[...w.filter(x=>x.code!=='certificate').map(x=>x.text),...(node.type==='vmess'&&node.tls!==true&&!w.some(x=>x.code==='plaintext')?['VMess 自身加密；此节点未使用额外 TLS']:[]),...notices];
 return {transport:transport.length?transport.join('；'):null,certificate};
}
function sourceNodes(file){return sourceInventory(file).nodes;}
function cachedSources(client){
 const row=require('./proxy-clients.cjs').discover().find(r=>r.id===client);
 if(!row||row.directories.length!==1||!row.runtimeConfigFile)throw Error('无法确认这个客户端保存节点的位置。可以重新检查本机应用，或导入它导出的节点文件；不需要更换日常代理。');
 const result=[];
 function add(file,name,allowMissingProxies=false){try{const snapshot=readSourceSnapshot(file,{allowMissingProxies});if(snapshot.values.length)result.push({name,file,...sourceInventory(file,snapshot)});}catch{result.push({name,file,hash:'',nodes:[],unavailable:true,reason:'这份本机文件无法安全读取；其他已核实的列表仍可导入。'});}}
 if(fs.existsSync(row.runtimeConfigFile))add(row.runtimeConfigFile,'当前订阅中的普通节点',true);
 const dir=path.join(path.dirname(row.runtimeConfigFile),'proxy_providers');if(!fs.existsSync(dir))return result;if(fs.lstatSync(dir).isSymbolicLink())throw Error('来源目录不能是链接');
 const files=fs.readdirSync(dir).filter(n=>/^[A-Za-z0-9_.-]+\.ya?ml$/.test(n));if(files.length>128)throw Error('本机来源文件过多，请导出需要的节点列表后单独导入');
 for(const name of files)add(path.join(dir,name),path.basename(name,path.extname(name)));return result;
}
function interfaces(){return platformNet.listPhysicalInterfaces();}
// Read-only import provenance. A cached source can disappear without changing
// the reviewed private copy; only the fixed 24h review deadline gates traffic.
function review(c,deps={}){
 const available=(deps.interfaces||interfaces)(),report={environment:c.name,engine:'mihomo',node:c.expectedNode||'',interfaceName:c.engine?.interfaceName||'',interfaces:available,interfaceAvailable:available.includes(c.engine?.interfaceName),source:{state:'unavailable',available:false,changed:false,expiresAt:c.engine?.expiresAt||0,expired:false,label:c.engine?.origin?.label||'',client:c.engine?.origin?.client||'file'},canRefresh:false,reasonCode:'CC_ENGINE_SOURCE_UNAVAILABLE',reason:'无法确认原节点来源，请重新导入完整节点。'};
 try{
  validate(c);if(!enabled(c))throw Error();storedNode(c);
  const origin=c.engine.origin;if(!origin){report.reasonCode='CC_ENGINE_ORIGIN_MISSING';return finishReview(report);}
  let snapshot;try{snapshot=readSourceSnapshot(origin.file);}catch(e){report.source.state=e.code==='ENOENT'?'missing':'unavailable';report.reasonCode=e.code==='ENOENT'?'CC_ENGINE_SOURCE_MISSING':'CC_ENGINE_SOURCE_UNAVAILABLE';report.reason=report.source.state==='missing'?'原节点来源文件已不存在。已保存的专用副本不会跟随删除，请重新选择节点文件；不会借用日常 Clash。':'原节点来源无法安全读取，请重新选择原始文件；不会读取链接或改动 Clash。';return finishReview(report);}
  report.source.available=true;report.source.changed=snapshot.hash!==origin.hash;report.source.state=report.source.changed?'changed':'unchanged';
  if(origin.client==='subscription'){
   try{report.subscription=require('./subscriptions.cjs').source(c.name,origin.file,{requireFresh:true});delete report.subscription.file;delete report.subscription.nodes;}
   catch{report.reasonCode='CC_ENGINE_SUBSCRIPTION_UPDATE_REQUIRED';report.reason='请先读取这份订阅的最新节点列表，再预览原节点更新。不会自动续期或更换节点。';return finishReview(report);}
  }
  const selected=snapshot.values.filter(n=>n?.name===c.expectedNode);
  if(selected.length!==1){report.reasonCode='CC_ENGINE_SOURCE_NODE_MISSING';report.reason='原来源中找不到唯一的已选节点。请重新导入并明确选择，不会自动选择其他节点。';return finishReview(report);}
  try{const value=require('./node-policy.cjs').importNode(selected[0],{allowDomain:true,verifyTLS:origin.verifyTLS===true});if(origin.mlkem===true){if(!value['reality-opts'])throw Error();value['reality-opts']['support-x25519mlkem768']=true;}}catch{report.reasonCode='CC_ENGINE_SOURCE_NODE_UNSUPPORTED';report.reason='原节点更新后包含尚未支持的配置，请重新核对；不会忽略字段或更换节点。';return finishReview(report);}
  report.requiresEndpointResolution=require('./node-policy.cjs').domain(selected[0].server);report.canRefresh=available.length>0;
  if(!report.interfaceAvailable){report.reasonCode='CC_ENGINE_INTERFACE_UNAVAILABLE';report.reason='原物理网卡不可用。请选择当前 Wi-Fi／以太网／PPPoE 拨号接口并预览，不会自动切换网卡。';}
  else if(report.source.changed){report.reasonCode='CC_ENGINE_SOURCE_CHANGED';report.reason='原来源有更新。当前仍固定使用已保存副本，预览并确认后才会更新。';}
  else {report.reasonCode='CC_ENGINE_SOURCE_CURRENT';report.reason='来源与已保存的副本一致。查看来源不会更新节点、重启后台或延长核对期限。';}
 }catch{report.reasonCode='CC_ENGINE_CONFIGURATION_UNVERIFIED';report.reason='专用代理设置或节点副本无法确认，请检查备份后重新导入。';}
 if(c.engine?.transit){report.canRefresh=false;report.reason+=' 两跳连接需要在节点设置重新载入两个来源并预览保存，不会单独替换其中一跳。';}
 return finishReview(report);
}
function finishReview(report){return {...report,sourceState:report.source.state,sourceLabel:report.source.label,expired:report.source.expired,clashModified:false,systemNetworkModified:false,routeValidated:false};}
function refreshPlan(input,deps={}){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['env','interfaceName'].includes(k)))throw Error('来源更新只接受当前环境与明确选择的物理网卡');
 const c=cfg.load(cfg.name(input.env));require('./environments.cjs').assertUsable(c.name);validate(c);if(!enabled(c)||!c.engine.origin)throw Error('这套连接没有可核对的原节点来源，请重新导入');
 if(c.engine.transit)throw Error('两跳连接请在节点设置中重新载入两个来源并预览，不会只更新其中一跳');
 const before=storedNode(c),origin=c.engine.origin,snapshot=readSourceSnapshot(origin.file),selected=snapshot.values.filter(n=>n?.name===c.expectedNode);if(selected.length!==1)throw Error('原来源中找不到唯一的已选节点，请重新导入；不会自动选择其他节点');
 let after=require('./node-policy.cjs').importNode(selected[0],{allowDomain:true,verifyTLS:origin.verifyTLS===true});if(deps.endpoint&&require('./node-policy.cjs').domain(after.server))after=require('./node-endpoint.cjs').pinNode(after,deps.endpoint);if(origin.mlkem){if(!after['reality-opts'])throw Error('原节点已不再是 Reality 节点，请重新导入并核对');after['reality-opts']['support-x25519mlkem768']=true;}
 const interfaceName=input.interfaceName===undefined?c.engine.interfaceName:input.interfaceName;
 const changedNodeConfiguration=JSON.stringify(before)!==JSON.stringify(after),sourceChanged=snapshot.hash!==origin.hash,interfaceChanged=interfaceName!==c.engine.interfaceName;
 const result=plan({env:c.name,source:origin.file,sourceHash:snapshot.hash,sourceLabel:origin.label,sourceClient:origin.client,node:c.expectedNode,country:c.expectedCountry,interfaceName,port:Number(new URL(c.upstream).port),guardPort:c.guardPort,dnsPort:c.engine.dnsPort,mlkem:origin.mlkem,verifyTLS:origin.verifyTLS===true,binary:c.binary,...(c.proxyClient?{proxyClient:c.proxyClient}:{})},deps);
 const changes=[...(changedNodeConfiguration?['更新原节点的连接参数']:[]),...(sourceChanged?['核对原节点来源的新版本']:[]),...(interfaceChanged?['改用明确选择的物理网卡']:[]),'确认后更新节点副本（不会自动更换）'];
 return {...result,refresh:true,changes,changedNodeConfiguration,sourceChanged,interfaceChanged,preservesIdentity:true,accountChanged:false,requiresRestart:true,requiresReprepare:true};
}
async function refreshResolved(input,deps={}){
 if(!input||Object.keys(input).some(k=>!['env','interfaceName','acknowledgeEndpointDNS'].includes(k)))throw Error('来源更新只接受当前环境、物理网卡和域名查询确认');
 const c=cfg.load(cfg.name(input.env)),o=c.engine?.origin;if(c.engine?.transit)throw Error('两跳连接请在节点设置中重新载入两个来源并预览');if(!o)throw Error('没有原节点来源，请重新导入');
 const snapshot=readSourceSnapshot(o.file),matches=snapshot.values.filter(n=>n?.name===c.expectedNode);if(matches.length!==1)throw Error('原节点不存在或重名');
 if(!require('./node-policy.cjs').domain(matches[0].server))return refreshPlan({env:input.env,interfaceName:input.interfaceName},deps);
 const result=await require('./node-endpoint.cjs').resolvePlan({env:c.name,source:o.file,sourceHash:snapshot.hash,sourceLabel:o.label,sourceClient:o.client,node:c.expectedNode,country:c.expectedCountry,interfaceName:input.interfaceName||c.engine.interfaceName,port:Number(new URL(c.upstream).port),guardPort:c.guardPort,dnsPort:c.engine.dnsPort,mlkem:o.mlkem,verifyTLS:o.verifyTLS===true,binary:c.binary,acknowledgeEndpointDNS:input.acknowledgeEndpointDNS},deps);
 return {...result,refresh:true,preservesIdentity:true,accountChanged:false,requiresRestart:true,requiresReprepare:true};
}
function networkBinding(c,deps={}){
 const selected=require('./private-route.cjs').outer(c),all=(deps.networkInterfaces||os.networkInterfaces)(),rows=all[c.engine.interfaceName];
 if(!OUTER_INTERFACE.test(c.engine.interfaceName)||!Array.isArray(rows))throw failure('CC_ENGINE_INTERFACE_UNAVAILABLE','原来选择的物理网卡不可用；Claude 已停止联网');
 const addresses=rows.filter(r=>usableIPv4(r)&&net.isIP(r.netmask)===4).map(r=>({address:r.address,netmask:r.netmask})).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
 if(!addresses.length)throw failure('CC_ENGINE_INTERFACE_UNAVAILABLE','原来选择的物理网卡没有可用的 IPv4 地址；Claude 已停止联网');
 let output;try{output=(deps.route||((args)=>cp.execFileSync('/sbin/route',args,{encoding:'utf8',timeout:2000,stdio:['ignore','pipe','pipe']})))(['-n','get','-ifscope',c.engine.interfaceName,selected.server]);}catch{throw failure('CC_ENGINE_ROUTE_UNAVAILABLE','无法核验节点到物理网卡的限定路由；Claude 已停止联网');}
 const field=name=>String(output).match(new RegExp('^\\s*'+name+':\\s*(\\S+)','m'))?.[1]||'';
 const route={interface:field('interface'),gateway:field('gateway'),source:field('source'),ifa:field('ifa')};
 if(route.interface!==c.engine.interfaceName)throw failure('CC_ENGINE_ROUTE_MISMATCH','节点外层连接未指向选定物理网卡；Claude 已停止联网');
 // PPP is point-to-point: macOS may report no gateway or the peer address.
 // Wi-Fi/Ethernet still require a scoped gateway; a reported one is always checked.
 if((!route.gateway&&!POINT_TO_POINT.test(c.engine.interfaceName))||route.gateway.length>128||/[\0\r\n]/.test(route.gateway))throw failure('CC_ENGINE_ROUTE_UNAVAILABLE','无法确认物理网卡的限定网关，Claude 已停止联网');
 const signature=cfg.hash(JSON.stringify({interfaceName:c.engine.interfaceName,addresses,route}));
 return {signature,hash:signature,interfaceName:c.engine.interfaceName,scopedRouteChecked:true};
}
function storedNode(c){validate(c);const e=c.engine;const entry=readPrivateVerified(e.nodeFile,b=>YAML.parse(b.toString('utf8')),{expectedHash:e.nodeHash,onHashMismatch:()=>failure('CC_ENGINE_NODE_CHANGED','专用节点内容已改变，请重新准备')});const value=entry.value;require('./private-route.cjs').validateStored(c,value);if(value.proxies?.length!==1||value.proxies[0].name!==c.expectedNode)throw failure('CC_ENGINE_NODE_CHANGED','专用节点身份已改变');const n=node(value.proxies[0]);if(c.engine.origin?.endpoint&&n.server!==c.engine.origin.endpoint.address)throw failure('CC_ENGINE_NODE_CHANGED','节点地址与核对记录不一致');return n;}
function assertSource(c){return storedNode(c);}
// The first hop the engine dials (the transit on a two-hop route), tested with one
// TCP connection from the configured interface, the same path as interface-name.
// It is evidence for a message, never permission: Guard still validates the route.
async function outerReachable(c,deps={}){
 const route=require('./private-route.cjs'),role=c.engine.transit?'transit':'final';
 const ep=require('./node-endpoint.cjs'),udp=require('./udp-nodes.cjs');
 if(route.isPool(c.engine.transit)){
  const hops=route.outerHops(c).filter(h=>!udp.isUDP(h)).slice(0,6);
  if(!hops.length)return {role,name:c.engine.transit.name,checked:false,reachable:null};
  const local=ep.bindAddress(c.engine.interfaceName,deps);
  const results=await Promise.all(hops.map(h=>(deps.reach||ep.reach)(h.server,h.port,local).catch(()=>false)));
  const reachable=results.some(Boolean);
  // A sampled TCP subset cannot rule out the remaining members or QUIC.
  const checked=reachable||hops.length===route.transit(c).members.length;
  return {role,name:c.engine.transit.name,checked,reachable:checked?reachable:null};
 }
 const hop=route.outer(c);
 if(udp.isUDP(hop))return {role,name:hop.name,checked:false,reachable:null};
 const local=ep.bindAddress(c.engine.interfaceName,deps);
 return {role,name:hop.name,checked:true,reachable:await (deps.reach||ep.reach)(hop.server,hop.port,local)};
}
function outerUnreachable(c,hop){
 const what=hop.role==='transit'?`中转节点「${hop.name}」`:`出口节点「${hop.name}」`;
 return failure('CC_ENGINE_OUTER_UNREACHABLE',`${what}从 ${c.engine.interfaceName} 连不上，Claude 的连接保持拦截，没有改走其他线路。可以重新预览这个节点（会重新查询并核对地址），或更换${hop.role==='transit'?'中转、暂时关闭中转':'节点'}。`);
}

function configuration(c){validate(c);let config=platformIpc.applyControlConfig({mode:'rule','log-level':'warning',ipv6:false,'allow-lan':false,'interface-name':c.engine.interfaceName,'find-process-mode':'off',profile:{'store-selected':false,'store-fake-ip':false},tun:{enable:false},sniffer:{enable:false},'external-controller':'','proxy-providers':{'cccare-private':{type:'file',path:c.engine.nodeFile,'health-check':{enable:false}}},'proxy-groups':[require('./provider-nodes.cjs').group(c)],listeners:[{name:'cac-'+c.name,type:'mixed',listen:'127.0.0.1',port:Number(new URL(c.upstream).port),udp:false,proxy:c.routeRoot}],dns:{enable:true,listen:'127.0.0.1:'+c.engine.dnsPort,ipv6:false,'enhanced-mode':'redir-host','use-hosts':false,'use-system-hosts':false,'respect-rules':false,'prefer-h3':false,nameserver:c.engine.resolvers.map(u=>u+'#'+c.routeRoot),'default-nameserver':['127.0.0.1:9'],'proxy-server-nameserver':[],'direct-nameserver':[],fallback:[]},rules:['MATCH,REJECT']},c);const access=require('./engine-access.cjs');let accessRead=null;if(access.enabled(c)){accessRead=access.read(c);config.secret=accessRead.control;config.listeners[0].type='http';delete config.listeners[0].udp;config.listeners[0].users=[{username:'cccare-guard',password:accessRead.proxy}];}config=require('./private-route.cjs').configure(c,config);config=require('./dev-acceleration.cjs').configure(c,config);return require('./proxy-certificates.cjs').configure(c,config);}
// Coalesce repeated hashing of the same immutable executable during bursts.
// Every caller still opens without following links, checks the exact metadata
// and permissions, and rehashes after any change or at most one second.
const executableChecks=new Map();
function assertExecutable(c){
 const e=c.engine;if(process.platform!=='win32')fs.accessSync(e.executable,fs.constants.X_OK);
 const fd=fs.openSync(e.executable,platformFs.openFlagsReadNoFollow());
 try{
  const s=fs.fstatSync(fd,{bigint:true});
  if(!platformFs.isExecutableFile(s))throw Error('专用引擎文件权限异常');
  const signature=[s.dev,s.ino,s.mode,s.uid,s.gid,s.nlink,s.size,s.mtimeNs,s.ctimeNs].map(String).join(':');
  const now=require('node:perf_hooks').performance.now(),old=executableChecks.get(e.executable);
  if(!old||old.signature!==signature||old.expected!==e.executableHash||now<old.at||now-old.at>=1000){
   const actual=cfg.hash(fs.readFileSync(fd)),after=fs.fstatSync(fd,{bigint:true});
   if([after.dev,after.ino,after.mode,after.uid,after.gid,after.nlink,after.size,after.mtimeNs,after.ctimeNs].map(String).join(':')!==signature)throw Error('专用引擎在核对期间发生变化');
   if(actual!==e.executableHash)throw failure('CC_ENGINE_PROGRAM_CHANGED','内置代理引擎已随 APP 更新或发生变化。请停止后台保护，在“连接与保护”重新准备程序和后台，再启动保护；不需要重新选择节点');
   executableChecks.set(e.executable,{signature,expected:e.executableHash,at:now});
   if(executableChecks.size>16)executableChecks.delete(executableChecks.keys().next().value);
  }
 }finally{fs.closeSync(fd);}
 require('./engine-access.cjs').assertArtifact(c);
}

function processCommand(pid){return platformProc.processCommand(pid);}
async function processCommandAsync(pid){return platformProc.processCommandAsync(pid);}
function assertInterface(c,run){
 const n=require('./private-route.cjs').outer(c);
 return platformNet.checkScopedRoute(c.engine.interfaceName,n.server,run?{route:run}:{});
}
async function assertInterfaceAsync(c,run){
 const n=require('./private-route.cjs').outer(c);
 return platformNet.checkScopedRouteAsync(c.engine.interfaceName,n.server,run?{route:run}:{});
}
function inspectFiles(c){
 const f=generatedFile(c),entry=readPrivateVerified(f,b=>YAML.parse(b.toString('utf8')));
 const expected=configuration(c);
 if(JSON.stringify(entry.value)!==JSON.stringify(expected))throw Error('专用引擎配置发生漂移；Claude 已停止联网');
 const p=path.join(base(c),'process.json'),procEntry=readPrivateVerified(p,b=>JSON.parse(b.toString('utf8')));
 const record=procEntry.value,expectedCommand=[c.engine.executable,...platformIpc.engineArgs(c,base(c),f)].join(' ');
 if(record.profileHash!==cfg.fingerprint(c)||record.configHash!==entry.hash||!Number.isSafeInteger(record.pid)||record.pid<=0)throw Error('专用代理进程无法确认；Claude 已停止联网');
 return {expected,record,expectedCommand};
}
function inspect(c,deps={}){
 c=require('./transit-runtime.cjs').pin(c);
 assertSource(c);assertExecutable(c);
 if(!(deps.interfaces||interfaces)().includes(c.engine.interfaceName))throw failure('CC_ENGINE_INTERFACE_UNAVAILABLE','原来选择的物理网卡不可用；Claude 已停止联网');
 assertInterface(c,deps.route);
 const {expected,record,expectedCommand}=inspectFiles(c);
 if((deps.processCommand||processCommand)(record.pid)!==expectedCommand)throw Error('专用代理进程无法确认；Claude 已停止联网');
 return {pid:record.pid,expected,record};
}
async function inspectAsync(c,deps={}){
 c=require('./transit-runtime.cjs').pin(c);
 assertSource(c);assertExecutable(c);
 if(!(deps.interfaces||interfaces)().includes(c.engine.interfaceName))throw failure('CC_ENGINE_INTERFACE_UNAVAILABLE','原来选择的物理网卡不可用；Claude 已停止联网');
 const {expected,record,expectedCommand}=inspectFiles(c);
 const [,actualCommand]=await Promise.all([
  assertInterfaceAsync(c,deps.route?args=>Promise.resolve(deps.route(args)):undefined),
  deps.processCommand?Promise.resolve(deps.processCommand(record.pid)):processCommandAsync(record.pid)
 ]);
 if(actualCommand!==expectedCommand)throw Error('专用代理进程无法确认；Claude 已停止联网');
 return {pid:record.pid,expected,record};
}
function enforce(c,live,deps={}){const expected=deps.verifiedExpected||(inspect(c,deps).expected);if(live.tun?.enable!==false||live.ipv6!==false||live.mode!=='rule')throw Error('专用代理启用了非预期路由或 IPv6');return expected;}
function bundled(){const packaged=path.resolve(__dirname,'..','engine'),dir=fs.existsSync(packaged)?packaged:path.resolve(__dirname,'..','vendor','mihomo');return require('./engine-artifact.cjs').load(dir);}
function plan(input,deps={}){
 cfg.name(input.env);require('./environments.cjs').assertUsable(input.env);const oldFile=path.join(cfg.envDir(input.env),'managed.json'),current=fs.existsSync(oldFile)?cfg.load(input.env):null;
 const migrationChecks=[];
 if(current?.proxyClientBinding){const pc=require('./proxy-clients.cjs'),b=current.proxyClientBinding,linked=pc.associations(current.proxyClient,[b.directory]).some(a=>a.path===b.scriptPath),runtime=pc.discover().find(r=>r.id===current.proxyClient)?.runtimeConfigFile;if(linked||!runtime)throw Error('请先按备份记录解除旧 Clash 接入，再迁移到专用代理；不会留下两套部署');const v=YAML.parse(fs.readFileSync(runtime,'utf8'));if((v.listeners||[]).some(l=>l.name==='cac-'+current.name)||(v['proxy-groups']||[]).some(g=>g.name===group(current))||JSON.stringify(v.dns||{}).includes(group(current)))throw Error('旧专用入口或 DNS 引用仍在生效，请先完成旧部署恢复');for(const file of [path.join(b.directory,current.proxyClient==='party'?'profile.yaml':'profiles.yaml'),runtime])migrationChecks.push({file,hash:cfg.hash(fs.readFileSync(file))});}
 if(current){require('./vscode.cjs').ensureStopped(current);require('./browser.cjs').ensureStopped(current);if(require('./deploy.cjs').serviceLoaded(current.name))throw Error('请先停止原后台保护');}
 const sourceSnapshot=readSourceSnapshot(input.source),inventory=sourceInventory(input.source,sourceSnapshot);if(input.sourceHash!==undefined&&input.sourceHash!==inventory.hash)throw Error('选定后节点来源已更新，请重新读取并核对节点');
 const subscription=input.sourceClient==='subscription'?require('./subscriptions.cjs').source(input.env,input.source,{requireFresh:true}):null;
 const selected=sourceSnapshot.values.filter(n=>n.name===input.node);if(selected.length!==1)throw Error('请选择来源中唯一的具体节点');let n=require('./node-policy.cjs').importNode(selected[0],{allowDomain:true,verifyTLS:input.verifyTLS===true});let endpoint;
 if(require('./node-policy.cjs').domain(n.server)){endpoint=require('./node-endpoint.cjs').validate(deps.endpoint);if(Date.now()-endpoint.resolvedAt>require('./node-endpoint.cjs').MAX_AGE)throw Error('节点域名核对已过期，请重新预览');n=require('./node-endpoint.cjs').pinNode(n,endpoint);}
 if(input.mlkem===true){if(!n['reality-opts'])throw Error('这个节点不是 Reality 节点，无需 MLKEM 修正');n['reality-opts']['support-x25519mlkem768']=true;}
 const binary=(deps.bundled||bundled)();if(!binary)throw Error('安装包缺少专用引擎，请使用包含引擎的新安装包');
 if(!(deps.interfaces||interfaces)().includes(input.interfaceName))throw Error('请选择当前可用的 Wi-Fi／以太网／PPPoE 拨号接口');
 const port=Number(input.port||17899),guardPort=Number(input.guardPort||17900),dnsPort=Number(input.dnsPort||(guardPort+1));
 const transit=require('./private-route.cjs').prepare(input,n,deps);
 const file=path.join(cfg.envDir(input.env),'private-engine','node.yaml'),bytes=YAML.stringify({proxies:[n],...(transit?(transit.pool?{transitPool:transit.nodes}:{transit:transit.node}):{})});
 const options={mode:'guarded',expectedNode:n.name,expectedCountry:String(input.country||'').toUpperCase(),nodeProvider:'cccare-private',routeRoot:group({name:input.env}),upstream:'http://127.0.0.1:'+port,guardPort,requireTun:false,controller:{socketPath:platformIpc.controlEndpoint(input.env,path.join(cfg.envDir(input.env),'private-engine')).socketPath},engine:{kind:'private-mihomo',executable:binary.executable,executableHash:binary.sha256,...(binary.accessPolicy?{accessPolicy:binary.accessPolicy}:{}),interfaceName:input.interfaceName,nodeFile:file,nodeHash:cfg.hash(bytes),expiresAt:current?.engine?.expiresAt||0,dnsPort,resolvers:['https://1.1.1.1/dns-query','https://1.0.0.1/dns-query']},...(input.noRegion===true?{}:{region:current?.region||{mode:'exit-ip',language:'en-US'}})};
 if(input.binary!==undefined){if(!path.isAbsolute(input.binary||'')||/[\0\r\n]/.test(input.binary))throw Error('请选择完整的 Claude 程序路径');fs.accessSync(input.binary,fs.constants.X_OK);options.binary=input.binary;}
 if(input.proxyClient)options.proxyClient=require('./proxy-clients.cjs').id(input.proxyClient);
 options.engine.origin={client:['party','verge','subscription'].includes(input.sourceClient)?input.sourceClient:'file',file:input.source,hash:inventory.hash,label:typeof input.sourceLabel==='string'?input.sourceLabel:path.basename(input.source),mlkem:input.mlkem===true};
 if(input.verifyTLS===true)options.engine.origin.verifyTLS=true;
 if(endpoint)options.engine.origin.endpoint=endpoint;
 if(transit){options.engine.transit=transit.record;if(current?.engine?.devAcceleration)options.engine.devAcceleration=current.engine.devAcceleration;}
 else if(current?.engine?.devAcceleration?.via==='host'){options.engine.devAcceleration=current.engine.devAcceleration;}
 // Legacy expiresAt is retained for schema compatibility, never connection permission.
 const seed=current||{schema:1,name:input.env,binaryPolicy:'bundled',telemetry:'paranoid',configDir:path.join(cfg.envDir(input.env),'.claude'),intervalMs:5000,ttlMs:15000,timeoutMs:5000,probeUrl:'https://www.cloudflare.com/cdn-cgi/trace'};
 const next={...seed,...options};if(input.noRegion===true)delete next.region;delete next.networkPolicy;delete next.proxyClientBinding;delete next.rulesHostSuffixes;delete next.rulesUpstream;cfg.validate(next);assertExecutable(next);
 const ownPorts=[port,guardPort,dnsPort,...(next.engine.devAcceleration?.port?[next.engine.devAcceleration.port]:[])];
 for(const other of cfg.profiles().filter(c=>c.name!==input.env&&c.mode!=='isolated')){
  let up=null;try{up=Number(new URL(other.upstream).port);}catch{}
  const used=[other.guardPort,up,other.engine?.dnsPort,other.engine?.devAcceleration?.port].filter(Number.isInteger);
  const conflict=ownPorts.find(p=>used.includes(p));
  if(conflict!==undefined)throw Error(`专用端口 ${conflict} 与其他配置「${other.name}」冲突`);
 }
 const id=Date.now()+'-'+crypto.randomBytes(4).toString('hex'),p={schema:1,id,environment:input.env,create:!current,options,sourceHash:inventory.hash,sourceIdentity:sourceSnapshot.identity,source:input.source,transitSource:transit?.snapshot,...(transit?.snapshots?{transitSources:transit.snapshots}:{}),profileBeforeHash:current?cfg.hash(fs.readFileSync(oldFile)):null,migrationChecks,nodeBytes:bytes,next,previewExpiresAt:Date.now()+1800000};
 cfg.writeJSON(path.join(cfg.envDir(input.env),'engine-plans',id+'.json'),p);
 const epMaxAge=require('./node-endpoint.cjs').MAX_AGE;
 const allExpires=[p.previewExpiresAt,...(endpoint?[endpoint.resolvedAt+epMaxAge]:[]),...(transit?.record?.endpoint?[transit.record.endpoint.resolvedAt+epMaxAge]:[]),...((transit?.record?.members||[]).filter(m=>m.endpoint).map(m=>m.endpoint.resolvedAt+epMaxAge))];
 const transitChangeText=transit?(transit.pool?`中转池（${transit.record.strategy==='url-test'?'最低延迟':'断线顺延'}，${transit.record.members.length} 个候选）→ ${n.name}；最终出口固定，全部中转不可用时直接阻断`:'固定中转：'+transit.record.name+' → '+n.name+'；中断时不换出口'):null;
 return {id,environment:input.env,node:n.name,transit:transit?.record||null,transitPool:transit?.pool?{group:transit.record.group,strategy:transit.record.strategy,selection:transit.record.selection,total:transit.record.members.length,members:transit.record.members.map(m=>({name:m.name,label:m.label,client:m.client}))}:null,interfaceName:input.interfaceName,expiresAt:Math.min(...allExpires),existingIdentityPreserved:true,changes:[...(transitChangeText?[transitChangeText]:[]),...(transit?.record.endpoint?.resolver?.startsWith('source-dns:')?['中转服务器地址按订阅指定的 DNS（'+require('./node-endpoint.cjs').sourceResolver(transit.record.endpoint.resolver).host+'）从 '+input.interfaceName+' 查询并固定，不用于 Claude 的 DNS']:[]),'独立 Claude 代理','通过固定 ISP 的专用 DNS','独立控制接口与缓存',...(endpoint?['节点服务器地址已通过加密 DNS 查询并固定；地址变化需手动重新预览']:[])],endpoint: endpoint?{...endpoint}:null,systemNetworkModified:false,clashModified:false,requiresReprepare:true,ready:false};
}
function apply(env,id,deps={}){return require('./environment-sessions.cjs').withLock(()=>{const release=require('./data-access.cjs').acquire({name:cfg.name(env)},{shared:true});try{return applyLocked(env,id,deps);}finally{release();}});}
function applyLocked(env,id,deps={}){cfg.name(env);require('./environments.cjs').assertUsable(env);if(!/^\d+-[a-f0-9]{8}$/.test(id||''))throw Error('请先生成专用连接预览');const file=path.join(cfg.envDir(env),'engine-plans',id+'.json');privateFile(file);const p=cfg.readJSON(file);if(p.storageRetired===true)throw Error('该过期准备记录已在稳定精简中放弃，请重新预览');require('./private-route.cjs').checkPreview(p);const fresh=readSourceSnapshot(p.source);if(p.environment!==env||fresh.hash!==p.sourceHash||p.sourceIdentity&&JSON.stringify(fresh.identity)!==JSON.stringify(p.sourceIdentity))throw Error('节点来源已改变，请重新预览');for(const check of p.migrationChecks||[])if(cfg.hash(fs.readFileSync(check.file))!==check.hash)throw Error('原 Clash 接入已改变，请重新检查迁移');const target=path.join(cfg.envDir(env),'managed.json'),now=fs.existsSync(target)?cfg.hash(fs.readFileSync(target)):null;if(now!==p.profileBeforeHash)throw Error('配置已改变，请重新预览');cfg.validate(p.next);if(!Number.isSafeInteger(p.previewExpiresAt)||Date.now()>=p.previewExpiresAt)throw Error('专用连接预览已过期，请重新预览');if(cfg.hash(p.nodeBytes)!==p.next.engine.nodeHash)throw Error('节点预览内容异常');
 if(p.next.engine.origin?.endpoint&&Date.now()-p.next.engine.origin.endpoint.resolvedAt>require('./node-endpoint.cjs').MAX_AGE)throw Error('节点域名预览超过 10 分钟，请重新预览');
 const proposed=YAML.parse(p.nodeBytes);require('./private-route.cjs').validateStored(p.next,proposed);if(proposed?.proxies?.length!==1||proposed.proxies[0].name!==p.next.expectedNode)throw Error('节点预览内容异常');node(proposed.proxies[0]);if(p.next.engine.origin?.endpoint&&proposed.proxies[0].server!==p.next.engine.origin.endpoint.address)throw Error('节点预览地址与核对记录不一致');
 if(p.create)cfg.create(env,p.options);else{const c=cfg.load(env);require('./vscode.cjs').ensureStopped(c);require('./browser.cjs').ensureStopped(c);if(require('./deploy.cjs').serviceLoaded(env))throw Error('请先停止原后台保护');const envSessions=require('./environment-sessions.cjs'),observed=(deps.sessions||envSessions.inspect)(env),sameFinalExit=p.next.expectedNode===c.expectedNode&&p.next.expectedCountry===c.expectedCountry&&p.next.guardPort===c.guardPort,blockerOpts={allowContainerSessions:sameFinalExit};if(envSessions.hasNonCliBlocker(observed,blockerOpts))throw Error((sameFinalExit?'请先停止后台保护，并退出仍在运行的专用窗口':'请先停止后台保护，并退出本环境的专用窗口与隔离容器')+'（仍在运行：'+envSessions.nonCliBlockerReasons(observed,blockerOpts)+'）');}
 const deploy=require('./deploy.cjs');const result=deploy.apply({schema:1,environment:env,operations:[deploy.target(p.next.engine.nodeFile,p.nodeBytes,'file'),deploy.target(target,JSON.stringify(p.next,null,2)+'\n','profile')]});return {...result,environment:env,systemNetworkModified:false,clashModified:false,requiresReprepare:true};}
async function available(port){await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',()=>reject(Error('专用代理或 DNS 端口已占用')));s.listen(port,'127.0.0.1',()=>s.close(resolve));});}
// Startup recovery is serialized with the existing environment mutation lock.
// Never call recover() here: that explicit action may terminate a live orphan.
// Automatic startup only reclaims complete records whose TWO PIDs are dead.
function startupLock(c){
 return require('./environment-sessions.cjs').withLock(()=>{
  const dir=base(c),lock=path.join(dir,'engine.lock'),record=path.join(dir,'process.json');
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const directory=fs.lstatSync(dir),posix=require('./platform/posix.cjs');
  if(!directory.isDirectory()||directory.isSymbolicLink()||directory.uid!==posix.uid()||(Number(posix.mode(directory))&0o077))throw failure('CC_ENGINE_STARTUP_RECORD','专用代理目录归属或权限异常，已保留现场');
  const blocked=message=>failure('CC_ENGINE_STARTUP_RECORD',message+'；已保留现场，不会启动第二份内核');
  const snapshots=[];
  const snapshot=(file,socket=false)=>{
   let stat;try{stat=fs.lstatSync(file,{bigint:true});}catch(e){if(e.code==='ENOENT')return null;throw e;}
   const posix=require('./platform/posix.cjs');
   if(stat.isSymbolicLink()||!(socket?stat.isSocket():stat.isFile())||stat.nlink!==1n||Number(stat.uid)!==posix.uid()||(!socket&&(Number(posix.mode(stat))&0o077)))throw blocked('专用代理残留文件的类型、归属或权限异常');
   if(!socket&&stat.size>16384n)throw blocked('专用代理残留记录过大');
   let bytes=null;
   if(!socket){const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{if(statSig(fs.fstatSync(fd,{bigint:true}))!==statSig(stat))throw blocked('专用代理记录在读取时发生变化');bytes=fs.readFileSync(fd,'utf8');}finally{fs.closeSync(fd);}}
   const item={file,signature:statSig(stat),bytes};snapshots.push(item);return item;
  };
  const oldLock=snapshot(lock),oldRecord=snapshot(record);
  const pipe=process.platform==='win32';
  const oldSocket=pipe?null:snapshot(c.controller.socketPath,true);
  const dead=pid=>{
   if(!Number.isSafeInteger(pid)||pid<=0||pid>2147483647)throw blocked('专用代理进程编号无效');
   try{process.kill(pid,0);return false;}catch(e){if(e.code==='ESRCH')return true;throw blocked('无法确认专用代理进程是否已退出');}
  };
  if(oldLock||oldRecord||oldSocket){
   // Missing/partially written records cannot exclude an unpublished child.
   if(!oldRecord)throw blocked('专用代理启动记录不完整，请使用中断恢复');
   let r;try{r=JSON.parse(oldRecord.bytes);}catch{throw blocked('专用代理进程记录无法读取');}
   if(!r||typeof r!=='object'||Array.isArray(r)||!/^[a-f0-9]{64}$/.test(r.profileHash||'')||!/^[a-f0-9]{64}$/.test(r.configHash||''))throw blocked('专用代理进程记录格式异常');
   if(oldLock&&(!/^[1-9][0-9]*$/.test(oldLock.bytes)||Number(oldLock.bytes)!==r.owner))throw blocked('专用代理锁与管理进程记录不匹配');
   if(!dead(r.owner)||!dead(r.pid))throw blocked('专用代理管理进程或内核仍在运行，请先停止后台保护或检查中断记录');
   // Check the entire set again before the first unlink. A changed file wins.
   for(const item of snapshots){if(statSig(fs.lstatSync(item.file,{bigint:true}))!==item.signature||item.bytes!==null&&fs.readFileSync(item.file,'utf8')!==item.bytes)throw blocked('专用代理残留记录在恢复期间发生变化');}
   // Keep process.json until last so a crash during cleanup is recoverable.
   if(oldSocket)fs.unlinkSync(oldSocket.file);
   if(oldLock)fs.unlinkSync(lock);
   fs.unlinkSync(oldRecord.file);
  }
  const fd=fs.openSync(lock,'wx',0o600);
  try{fs.writeFileSync(fd,String(process.pid));}catch(e){fs.closeSync(fd);fs.unlinkSync(lock);throw e;}
  const own=fs.fstatSync(fd,{bigint:true});let released=false;
  return {
   recovered:Boolean(oldRecord),
   release(cleanup=()=>{}){
    if(released)return;
    return require('./environment-sessions.cjs').withLock(()=>{
     const live=fs.lstatSync(lock,{bigint:true});
     if(live.dev!==own.dev||live.ino!==own.ino||fs.readFileSync(lock,'utf8')!==String(process.pid))throw blocked('专用代理启动锁已被替换');
     // process.json is removed by cleanup last, after the slot/socket.
     fs.unlinkSync(lock);try{cleanup();}finally{fs.closeSync(fd);released=true;}
    });
   }
  };
 });
}
async function start(c,deps={}){
 c=require('./transit-runtime.cjs').pin(c);
 const startedAt=Date.now();
 assertSource(c);assertExecutable(c);if(!(deps.interfaces||interfaces)().includes(c.engine.interfaceName))throw Error('选定物理网卡不可用');
 assertInterface(c,deps.route);
 const dir=base(c),lease=startupLock(c);
 let child,certificateWatcher,dialWatcher,closed=false,ownsProcess=false;const cleanup=async()=>{if(closed)return;closed=true;certificateWatcher?.close();dialWatcher?.close();if(child&&child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');await Promise.race([new Promise(r=>child.once('exit',r)),new Promise(r=>setTimeout(r,2000))]);if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');}lease.release(()=>{if(ownsProcess){if(process.platform!=='win32')fs.rmSync(c.controller.socketPath,{force:true});fs.rmSync(path.join(dir,'process.json'),{force:true});}});};
 try{
  if(fs.existsSync(path.join(dir,'process.json')))throw Error('专用代理保留了中断进程记录，请先核对恢复');
  const isPipe=String(c.controller.socketPath||'').startsWith('\\\\.\\pipe\\');
  if(!isPipe&&fs.existsSync(c.controller.socketPath))throw Error('专用控制接口已有文件，请先检查中断记录');
  await available(Number(new URL(c.upstream).port));await available(c.engine.dnsPort);if(c.engine.devAcceleration?.port)await available(c.engine.devAcceleration.port);
  require('./engine-access.cjs').begin(c);require('./dev-acceleration.cjs').beginCredentials(c);
  const config=YAML.stringify(configuration(c));cfg.atomic(generatedFile(c),config);
  const spawnEnv=process.platform==='win32'?{SystemRoot:process.env.SystemRoot||'C:\\Windows',PATH:process.env.SystemRoot?`${process.env.SystemRoot}\\System32`:'C:\\Windows\\System32'}:{PATH:'/usr/bin:/bin'};
  const result=cp.spawnSync(c.engine.executable,['-t','-d',dir,'-f',generatedFile(c)],{timeout:8000,encoding:'utf8',windowsHide:true,env:spawnEnv});if(result.status!==0)throw Error('专用引擎配置检查失败；详细配置保存在私有目录');
  child=cp.spawn(c.engine.executable,platformIpc.engineArgs(c,dir,generatedFile(c)),{stdio:['ignore','pipe','pipe'],windowsHide:true,env:spawnEnv});child.on('error',()=>{});
  certificateWatcher=require('./proxy-certificates.cjs').watcher(c,{failure:cleanup});dialWatcher=require('./node-diagnose.cjs').watcher(c,{getPid:()=>child?.pid||null});for(const stream of [child.stdout,child.stderr]){let partial='';stream.on('data',chunk=>{partial+=chunk.toString();if(partial.length>65536)partial=partial.slice(-65536);let end;while((end=partial.indexOf('\n'))>=0){const line=partial.slice(0,end);partial=partial.slice(end+1);dialWatcher.observe(line);void certificateWatcher.observe(line).catch(()=>cleanup());}});}
  await new Promise((r,j)=>{child.once('spawn',r);child.once('error',()=>j(Error('专用引擎无法启动')));});
  ownsProcess=true;cfg.writeJSON(path.join(dir,'process.json'),{pid:child.pid,owner:process.pid,profileHash:cfg.fingerprint(c),configHash:cfg.hash(config)});
  const endpointReady=async()=>{if(!isPipe)return fs.existsSync(c.controller.socketPath);return await new Promise(r=>{const s=net.connect(c.controller.socketPath,()=>{s.destroy();r(true);});s.once('error',()=>r(false));s.setTimeout(150,()=>{s.destroy();r(false);});});};
  for(let i=0;i<75;i++){if(child.exitCode!==null||child.signalCode!==null)throw Error('专用引擎启动后退出');if(await endpointReady()){inspect(c,deps);require('./diagnostic-timeline.cjs').record(c.name,{stage:'engine-start',serviceId:'private-engine',durationMs:Date.now()-startedAt,ok:true});return {close:cleanup,onExit:fn=>{if(child.exitCode!==null||child.signalCode!==null)queueMicrotask(fn);else child.once('exit',fn);}};}await new Promise(r=>setTimeout(r,40));}throw Error('专用引擎启动超时');
 }catch(e){require('./diagnostic-timeline.cjs').record(c.name,{stage:'engine-start',serviceId:'private-engine',durationMs:Date.now()-startedAt,ok:false,code:e?.code||'engine-start-failed'});await cleanup();throw e;}
}
function status(c){if(!enabled(c))return {enabled:false};try{const s=inspect(c);return {enabled:true,state:'running',pid:s.pid,interfaceName:c.engine.interfaceName,certificateWarnings:require('./proxy-certificates.cjs').report(c),certificateFailure:require('./proxy-certificates.cjs').pending(c),certificateTrust:require('./proxy-certificates.cjs').trusted(c),nodeDiagnosis:require('./node-diagnose.cjs').read(c),savedNodePersistent:true,dns:'fixed-isp-encrypted',tun:false,systemNetworkModified:false,routeValidated:false};}catch(e){return {enabled:true,state:'unavailable',reason:e.message,reasonCode:e.code||'CC_ENGINE_UNAVAILABLE',nodeDiagnosis:require('./node-diagnose.cjs').read(c),savedNodePersistent:true,tun:false,routeValidated:false};}}
async function recover(c){
 validate(c);const dir=base(c),lock=path.join(dir,'engine.lock'),processFile=path.join(dir,'process.json'),isPipe=String(c.controller.socketPath||'').startsWith('\\\\.\\pipe\\');
 const filesToClean=isPipe?[lock,processFile]:[c.controller.socketPath,lock,processFile];
 const signature=file=>{try{const s=fs.lstatSync(file,{bigint:true});if(s.isSymbolicLink())throw Error('恢复目标出现链接，已停止');return statSig(s);}catch(e){if(e.code==='ENOENT')return null;throw e;}};
 const before=filesToClean.map(signature);
 const alive=pid=>{if(!Number.isSafeInteger(pid)||pid<=0)throw Error('专用代理进程记录无效');try{process.kill(pid,0);return true;}catch(e){if(e.code==='ESRCH')return false;throw e;}};
 if(fs.existsSync(lock)){privateFile(lock);const owner=Number(fs.readFileSync(lock,'utf8'));if(alive(owner))throw Error('专用代理的管理进程仍在运行，请先停止后台保护');}
 if(fs.existsSync(processFile)){privateFile(processFile);const r=cfg.readJSON(processFile);if(alive(r.pid)){const expected=[c.engine.executable,...platformIpc.engineArgs(c,dir,generatedFile(c))].join(' ');if(r.profileHash!==cfg.fingerprint(c)||processCommand(r.pid)!==expected)throw Error('无法确认中断进程归属，已保留现场');platformProc.terminatePid(r.pid);for(let i=0;i<30&&alive(r.pid);i++)await new Promise(resolve=>setTimeout(resolve,100));if(alive(r.pid))throw Error('原专用代理仍未退出，已保留现场');}}
 return require('./environment-sessions.cjs').withLock(()=>{
  if(filesToClean.some((file,i)=>signature(file)!==before[i]))throw Error('恢复记录已被其他启动或停止操作改变，已保留现场');
  for(const file of filesToClean)fs.rmSync(file,{force:true});return {recovered:true,systemNetworkModified:false,requiresRestart:true};
 });
}
module.exports={startupLock,outerReachable,outerUnreachable,enabled,validate,node,review,refreshPlan,networkBinding,binding:networkBinding,readSourceSnapshot,refreshResolved,sourceNodes,sourceInventory,cachedSources,interfaces,configuration,assertSource,assertExecutable,assertInterface,inspect,inspectAsync,readPrivateVerified,enforce,bundled,plan,apply,start,status,recover,base,generatedFile};
