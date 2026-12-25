'use strict';
// Explicit, unauthenticated transport diagnostics. Never refreshes/logs into an account.
const https=require('node:https'),tls=require('node:tls'),path=require('node:path');
const cfg=require('./config.cjs'),io=require('./local-data-fs.cjs');
const TARGETS=[['web','claude.ai','/'],['api','api.anthropic.com','/v1/models']];
async function request(c,host,target){
 const socket=await require('./net.cjs').tunnel('http://127.0.0.1:'+c.guardPort,host,443,c.timeoutMs);
 try{return await new Promise((resolve,reject)=>{
  const verification=require('./tls-trust.cjs').options();
  const agent=new https.Agent({keepAlive:false});agent.createConnection=()=>tls.connect({...verification,socket,servername:host});
  const finish=(error,status)=>{clearTimeout(timer);agent.destroy();error?reject(Error('传输检查未完成')):resolve(status);};
  const req=https.request({hostname:host,port:443,path:target,method:'GET',agent,headers:{Accept:'application/json','User-Agent':'CC-Care-Transport/1'},maxHeaderSize:16384},res=>{res.destroy();finish(null,res.statusCode);});
  const timer=setTimeout(()=>req.destroy(Error('timeout')),Math.max(1000,c.timeoutMs));req.on('error',()=>finish(Error()));req.end();
 });}finally{socket.destroy();}
}
function classification(status){return status===401?'needs-authentication':status===403?'access-restricted':status===429?'rate-limited':status>=500?'server-error':status>=300&&status<400?'redirect-not-followed':'http-response';}
async function check(c,{acknowledge=false,...deps}={}){
 if(acknowledge!==true)throw Error('请先确认无账号诊断将访问 claude.ai 和 api.anthropic.com');
 const observe=deps.status||(()=>require('./guard.cjs').status(c)),before=await observe();
 if(before.state!=='ready'||Date.now()>=before.expiresAt||before.configHash!==cfg.fingerprint(c))throw Error('请先恢复当前专用连接，再检查服务传输');
 const checks=await Promise.all(TARGETS.map(async([id,host,target])=>{try{const status=await (deps.request||((h,p)=>request(c,h,p)))(host,target);if(!Number.isInteger(status)||status<100||status>599)throw Error();return {id,host,transport:'tls-http-response',httpStatus:status,access:classification(status)};}catch{return {id,host,transport:'unknown',access:'unknown'};}}));
 const after=await observe();if(after.state!=='ready'||Date.now()>=after.expiresAt||after.pid!==before.pid||after.ip!==before.ip||after.configHash!==before.configHash||after.networkObservation?.generation!==before.networkObservation?.generation)throw Error('检查期间连接发生变化，请重新检查');
 const value={schema:1,environment:c.name,profileHash:cfg.fingerprint(c),guardPID:after.pid,networkGeneration:after.networkObservation?.generation??null,measuredAt:new Date().toISOString(),expiresAt:Date.now()+300000,checks,scope:'unauthenticated-service-transport-only',authenticated:false,launchPermissionGranted:false,dnsLeakTested:false,noLeakClaim:false};
 if(deps.persist!==false)io.write(path.join(cfg.envDir(c.name),'protection','service-check.json'),value);return value;
}
module.exports={check,classification,TARGETS};
