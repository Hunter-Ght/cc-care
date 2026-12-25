'use strict';
// A local observation token, not an OS firewall. Signatures contain no network
// addresses; their inputs are read by the private engine's scoped-route check.
function create(c,deps={}) {
 const now=deps.now||Date.now,read=deps.readBinding||(()=>require('./private-engine.cjs').networkBinding(c));
 const maxGap=deps.maxGapMs||c.ttlMs;
 let signature=null,generation=0,lastAt=null,available=false,confirmed=false;
 let kind='checking',reason='正在核对内置专用代理的物理网络。';
 function status(){return {kind,reason,generation,checkedAt:lastAt===null?null:new Date(lastAt).toISOString(),pollingOnly:true,systemNetworkModified:false};}
 function sample(){
  const stamp=now(),gap=lastAt!==null&&(stamp<lastAt||stamp-lastAt>maxGap);
  // Observation work can itself be slow; the next scheduling gap starts at
  // completion, while a real pre-observation gap still revokes old evidence.
  let current;
  try{current=read();if(!current||!/^[a-f0-9]{64}$/.test(current.signature)||current.interfaceName!==c.engine.interfaceName||current.scopedRouteChecked!==true)throw Error('Unverified network binding');}
  catch(error){
   const invalidated=available||signature===null||gap;
   if(invalidated)generation++;
   available=false;confirmed=false;lastAt=now();
   if(error?.code==='CC_ENGINE_NODE_CHANGED'){kind='node-changed';reason='已保存的专用节点内容发生变化，连接已阻断。请核对节点并重新准备，不能按普通断网自动放行。';}
   else if(error?.code==='CC_ENGINE_SOURCE_EXPIRED'){kind='source-expired';reason='专用节点来源的核对已过期，连接已暂停。请预览并核对来源更新；不会自动换节点。';}
   else if(typeof error?.code==='string'&&error.code.startsWith('CC_ENGINE_SOURCE_')){kind='source-unavailable';reason='无法确认专用节点来源，连接已暂停。请查看来源状态并重新核对；不会借用日常 Clash。';}
   else{kind='interface-unavailable';reason='无法确认原来的物理网卡或限定路由，内置专用代理已暂停；不会切换节点或借用日常 Clash。';}
   return {available:false,invalidated,token:generation,reason,status:status()};
  }
  const changed=signature!==null&&signature!==current.signature,restored=lastAt!==null&&!available;
  const invalidated=changed||gap||restored;
  if(invalidated)generation++;
  signature=current.signature;available=true;lastAt=now();
  if(invalidated){confirmed=false;kind='network-changed';reason=gap?'检测到检查中断或休眠恢复，已暂停旧连接，等待重新验证固定出口。':'检测到物理网络变化，已暂停旧连接，等待重新验证固定出口。';}
  else if(!confirmed){kind='checking';reason='正在重新验证原网卡、固定节点和实际出口。';}
  return {available:true,invalidated,token:generation,reason,status:status()};
 }
 function confirm(token){if(!available||token!==generation)return false;confirmed=true;kind='ready';reason='原物理网络和固定出口已重新验证。';return true;}
 function reject(){
  // Losing exit validation is not evidence that the physical network changed.
  // Preserve a more precise change/source/interface failure already observed.
  if(confirmed||kind==='ready'){confirmed=false;kind='checking';reason='固定出口检查尚未通过，等待新的出口验证。';}
  return status();
 }
 return {sample,confirm,reject,status};
}
module.exports={create};
