'use strict';
// Provider identity stays separate from node names. Never flatten all sources into
// the global proxy map: the same name may refer to different upstream servers.
const own=(object,key)=>Object.prototype.hasOwnProperty.call(object||{},key);
const concrete=(name,p)=>typeof name==='string' && name.length>0 && name.length<=512 && !/[\0\r\n]/.test(name) && p && typeof p.type==='string' && !p.all && !/^(direct|reject|rejectdrop|pass|compatible|selector|urltest|fallback|loadbalance|relay|smart)$/i.test(p.type) && !/^(DIRECT|REJECT|PASS|GLOBAL|COMPATIBLE)$/i.test(name);
function providerName(value) {
 if(typeof value!=='string'||!value.trim()||value.length>256||/[\0\r\n]/.test(value))throw Error('Choose a valid provider name');
 return value;
}
function groupName(c){return `cac-${c.name}-exit`;}
function exactFilter(name){return '^'+name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replaceAll('`','\\x60')+'$';}
function group(c){if(!c.nodeProvider)return null;return {name:groupName(c),type:'select',use:[c.nodeProvider],filter:exactFilter(c.expectedNode),'empty-fallback':'REJECT'};}
function validate(c) {
 if(c.nodeProvider!==undefined && c.nodeProvider!==null && c.nodeProvider!=='')providerName(c.nodeProvider);
 if(c.nodeProvider){if(c.mode!=='guarded'||c.routeRoot!==groupName(c))throw Error('Provider nodes require their dedicated CC Care selector');if(c.expectedNode===c.routeRoot||!concrete(c.expectedNode,{type:'node'}))throw Error('Choose one concrete provider node');}
}
function rows(proxies,providers={}) {
 const out=[];
 for(const [name,p] of Object.entries(proxies||{}))if(concrete(name,p))out.push({name,type:p.type,provider:''});
 for(const [provider,entry] of Object.entries(providers||{})) {
  providerName(provider);
  if(String(entry?.vehicleType).toLowerCase()==='compatible')continue;
  if(!entry||!Array.isArray(entry.proxies))throw Error('Provider node inventory is incomplete');
  const seen=new Set();
  for(const p of entry.proxies)if(concrete(p?.name,p)) {
   if(seen.has(p.name))throw Error('Provider contains duplicate node names');seen.add(p.name);
   out.push({name:p.name,type:p.type,provider});
  }
 }
 return out.sort((a,b)=>a.provider.localeCompare(b.provider)||a.name.localeCompare(b.name));
}
function resolve(c,proxies,providers) {
 validate(c);
 if(!providers || !own(providers,c.nodeProvider))throw Error('Expected provider is missing');
 const selected=providers[c.nodeProvider];
 if(String(selected?.vehicleType).toLowerCase()==='compatible')throw Error('Choose an explicit provider rather than a synthesized compatible source');
 if(!Array.isArray(selected?.proxies))throw Error('Provider node inventory is incomplete');
 const matches=selected.proxies.filter(p=>p?.name===c.expectedNode);
 if(matches.length!==1||!concrete(c.expectedNode,matches[0]))throw Error('Expected provider node is missing or ambiguous');
 // Controller chains contain names rather than source IDs. Refuse collisions
 // instead of attributing another source's equal-looking name to this provider.
 if(own(proxies,c.expectedNode))throw Error('Provider node name conflicts with a global proxy');
 for(const [source,p] of Object.entries(providers))if(source!==c.nodeProvider) {
  if(!Array.isArray(p?.proxies))throw Error('Provider node inventory is incomplete');
  if(p.proxies.some(n=>n?.name===c.expectedNode))throw Error('Provider node name conflicts with another source');
 }
 const root=own(proxies,c.routeRoot)?proxies[c.routeRoot]:null;
 if(root?.type!=='Selector'||!Array.isArray(root.all)||root.all.length!==1||root.all[0]!==c.expectedNode||root.now!==c.expectedNode)throw Error('Dedicated provider selector differs from the fixed node');
 if(root.emptyFallback!=='REJECT')throw Error('Provider selector has an unsafe empty fallback');
 return [c.routeRoot,c.expectedNode];
}
function same(a,b){if(Array.isArray(a)||Array.isArray(b))return JSON.stringify(a)===JSON.stringify(b);if(a&&b&&typeof a==='object'&&typeof b==='object'){const ak=Object.keys(a).sort(),bk=Object.keys(b).sort();return JSON.stringify(ak)===JSON.stringify(bk)&&ak.every(k=>same(a[k],b[k]));}return a===b;}
function enforce(c,config) {
 if(!c.nodeProvider)return;
 const wanted=group(c),matches=config['proxy-groups']?.filter(g=>g?.name===wanted.name);
 if(matches?.length!==1||!same(matches[0],wanted))throw Error('Dedicated provider group changed; reprepare and reload Clash');
 if(!own(config['proxy-providers'],c.nodeProvider))throw Error('Expected provider is missing from final configuration');
 if(config.proxies?.some(p=>p?.name===c.expectedNode))throw Error('Provider node name conflicts with an ordinary proxy');
}
async function inventory(c,request,strict=false) {
 const proxies=await request(c,'/proxies');let providers={};
 try {const data=await request(c,'/providers/proxies');if(!data||!data.providers||typeof data.providers!=='object'||Array.isArray(data.providers))throw Error('Provider node inventory is incomplete');providers=data.providers;}
 catch(error){if(strict||!/^Controller HTTP 404$/.test(error.message))throw error;}
 return {proxies:proxies.proxies||{},providers};
}
module.exports={providerName,groupName,exactFilter,group,validate,rows,resolve,enforce,inventory,concrete};
