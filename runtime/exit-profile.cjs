'use strict';
// Explicit exit network profile for one environment: which network (ASN) and
// what kind of network the verified exit belongs to. A third-party lookup, so it
// only runs when the user asks, only through this environment's Guard and only
// while the route is verified; nothing is sent when the path is not ready.
// "ISP" is a network category, never proof that a specific IP is residential.
const https=require('node:https'),tls=require('node:tls'),path=require('node:path'),net=require('node:net');
const cfg=require('./config.cjs'),io=require('./local-data-fs.cjs');
const MAX_BODY=16384,file=c=>path.join(cfg.envDir(c.name),'protection','exit-profile.json');
async function request(c,host,target){
 const socket=await require('./net.cjs').tunnel('http://127.0.0.1:'+c.guardPort,host,443,c.timeoutMs);
 try{return await new Promise((resolve,reject)=>{
  const verification=require('./tls-trust.cjs').options();
  const agent=new https.Agent({keepAlive:false});agent.createConnection=()=>tls.connect({...verification,socket,servername:host});
  const timer=setTimeout(()=>req.destroy(Error('timeout')),Math.max(1000,c.timeoutMs)),done=(error,value)=>{clearTimeout(timer);agent.destroy();error?reject(Error('出口网络查询未完成')):resolve(value);};
  const req=https.request({hostname:host,port:443,path:target,method:'GET',agent,headers:{Accept:'application/json','User-Agent':'CC-Care-ExitProfile/1'},maxHeaderSize:16384},res=>{
   if(res.statusCode!==200){res.resume();return done(Error());}
   let body='';res.setEncoding('utf8');res.on('data',chunk=>{body+=chunk;if(body.length>MAX_BODY){res.destroy();done(Error());}});res.on('end',()=>{try{done(null,JSON.parse(body));}catch{done(Error());}});res.on('error',()=>done(Error()));
  });req.on('error',()=>done(Error()));req.end();
 });}finally{socket.destroy();}
}
// info_type values are PeeringDB's. Unknown values stay "other"; they are never guessed.
function classify(infoType){
 if(infoType==='Cable/DSL/ISP')return {kind:'isp',label:'运营商网络（ISP）；具体 IP 的住宅属性没有核实'};
 if(['Content','NSP','Network Services','Route Server','Route Collector'].includes(infoType))return {kind:'hosting',label:'托管 / 内容 / 骨干网络，更像机房出口'};
 if(['Enterprise','Educational/Research','Non-Profit','Government'].includes(infoType))return {kind:'other',label:infoType+' 网络'};
 return {kind:'unknown',label:'网络类型没有确认'};
}
const clean=(value,max)=>typeof value==='string'?value.replace(/[\u0000-\u001f\u007f]/g,'').trim().slice(0,max):'';
async function check(c,{acknowledge=false,...deps}={}){
 if(acknowledge!==true)throw Error('请先确认：将通过这个环境的固定出口，向 ipinfo.io 和 PeeringDB 查询出口网络类型');
 if(c.mode!=='guarded')throw Error('出口网络查询需要后台保护');
 const observe=deps.status||(()=>require('./guard.cjs').status(c)),before=await observe();
 // Path not verified: send nothing at all, not even a retry.
 if(before.state!=='ready'||Date.now()>=before.expiresAt||before.configHash!==cfg.fingerprint(c)||net.isIP(before.ip)!==4)throw Error('固定出口还没有通过检查，没有发出任何查询。请先恢复当前专用连接。');
 const ask=deps.request||((h,p)=>request(c,h,p));
 const whoami=await ask('ipinfo.io','/json'),orgField=clean(whoami?.org,120),match=/^AS(\d{1,10})\s+(.{1,100})$/.exec(orgField);
 if(!match)throw Error('没有取得出口网络信息');
 const asn='AS'+match[1],org=clean(match[2],80);let infoType='';
 try{const net_=await ask('www.peeringdb.com','/api/net?asn='+encodeURIComponent(match[1])+'&fields=asn,info_type'),row=(Array.isArray(net_?.data)?net_.data:[]).find(r=>String(r?.asn)===match[1]);infoType=clean(row?.info_type,40);}catch{}
 const after=await observe();
 if(after.state!=='ready'||after.pid!==before.pid||after.ip!==before.ip||after.configHash!==before.configHash)throw Error('检查期间连接状态变化，没有保存结果。');
 const kind=classify(infoType);
 // The lookup service reports the address it saw; it must be this verified exit.
 const value={schema:1,environment:c.name,profileHash:cfg.fingerprint(c),measuredAt:new Date().toISOString(),asn,org,networkType:infoType||null,kind:kind.kind,label:kind.label,
  ipMatchesGuard:whoami?.ip===before.ip,country:/^[A-Z]{2}$/.test(whoami?.country||'')?whoami.country:null,scope:'third-party-lookup',residentialVerified:false};
 if(deps.persist!==false)io.write(file(c),value);
 return value;
}
// Last stored result, only for the current profile.
function status(c){
 try{const v=require('./local-data-fs.cjs');v.safe(file(c));const r=cfg.readJSON(file(c));
  if(r.schema!==1||r.environment!==c.name||r.profileHash!==cfg.fingerprint(c))return {state:'none'};return {state:'recorded',...r};}
 catch{return {state:'none'};}
}
module.exports={check,status,classify};
