'use strict';
// First-use reads rediscover only the explicitly selected client. No reload or route change.
const path=require('node:path'),clients=require('./proxy-clients.cjs');
function resolve(input,rows,processes=clients.coreProcesses) {
 if(!['verge','party'].includes(input.proxyClient))throw Error('请先选择正在使用的 Clash 客户端');
 const client=clients.id(input.proxyClient),row=rows.find(r=>r.id===client);
 if(!row)throw Error('没有找到所选 Clash 客户端，请先打开它，再重新读取节点');
 let socket=input.socket||'',url=input.controllerURL||'';
 const sockets=[...new Set(row.sockets||[])],urls=[...new Set((row.configs||[]).map(c=>c.controllerURL).filter(Boolean))];
 let running;
 const current=()=>{if(running!==undefined)return running;running=[];if(row.runtimeConfigFile)try{running=processes({proxyClient:client,proxyClientBinding:{directory:row.directories?.[0]}},{runtimeConfigFile:row.runtimeConfigFile,coreKind:row.coreKind});}catch{}return running;};
 if(input.autoDetect===true&&!url){
  const active=current();
  if(active.length>1)throw Error('检测到多个所选 Clash 运行实例，请退出重复实例后重新读取节点');
  if(active.length===1&&active[0].socket&&path.isAbsolute(active[0].socket)){socket=active[0].socket;if(!sockets.includes(socket))sockets.push(socket);}
  else if(socket&&!sockets.includes(socket))socket='';
 }
 if(!socket&&!url) {
  const running=current();
  if(running.length>1)throw Error('检测到多个所选 Clash 运行实例，请退出重复实例后重新读取节点');
  if(running.length===1&&running[0].socket&&path.isAbsolute(running[0].socket))socket=running[0].socket;
  else if(sockets.length===1)socket=sockets[0];
  else if(sockets.length>1)throw Error('检测到多个 Clash 控制接口，无法确认当前实例。请完全退出并重新打开所选 Clash，再读取节点；也可展开手动设置选择控制接口');
  else if(urls.length===1)url=urls[0];
  else if(urls.length>1)throw Error('检测到多个 Clash 控制接口，请展开手动设置，填写所选客户端当前的控制接口');
  else throw Error('没有找到 Clash 控制接口。请先打开所选 Clash 并启动代理内核，再点击读取节点');
  // A process-verified socket may use a new client naming convention.
  if(socket&&!sockets.includes(socket))sockets.push(socket);
 }
 if(socket&&url)throw Error('控制接口只能选择一种，请保留 Unix socket 或本机 URL');
 if(url){url=clients.normalizeController(url);if(!url||!urls.includes(url))throw Error('控制接口不属于所选客户端，请重新检测或核对手动设置');}
 if(socket&&(!path.isAbsolute(socket)||!sockets.includes(socket)))throw Error('控制接口不属于所选客户端，请重新检测或核对手动设置');
 const controller=url?{url}:{socketPath:socket};
 if(input.secret){if(!path.isAbsolute(input.secret))throw Error('控制器密钥文件需要使用完整路径');controller.secretFile=input.secret;}
 return {controller,socket:socket||'',controllerURL:url||'',proxyClient:client};
}
async function read(input,deps={}) {
 const selected=resolve(input,(deps.discover||clients.discover)(),deps.processes);
 try {
  const data=await (deps.inventory||require('./provider-nodes.cjs').inventory)({controller:selected.controller,timeoutMs:4000},require('./net.cjs').controller);
  return {proxyClient:selected.proxyClient,socket:selected.socket,controllerURL:selected.controllerURL,nodes:require('./provider-nodes.cjs').rows(data.proxies,data.providers)};
 }catch(e){
  if(/Controller HTTP (401|403)/.test(e.message))throw Error('Clash 控制接口需要认证。请展开手动设置，选择控制器密钥文件后重新读取节点');
  throw Error('暂时无法读取 Clash 节点。请确认所选客户端的代理内核正在运行，再重新读取；若手动填过控制接口，请核对它是否仍有效');
 }
}
module.exports={resolve,read};
