'use strict';
// Read-only observation: never starts Guard, probes an exit or changes a route.
const cfg=require('./config.cjs');
async function snapshot(c,deps={}) {
 const now=deps.now||Date.now,observedAt=now();
 let route;
 try {route=await (deps.status||require('./guard.cjs').status)(c);}
 catch(e){route={state:'unavailable',expiresAt:0,reason:e.message||'Guard service is unavailable'};}
 const service=(deps.service||require('./deploy.cjs').serviceInfo)(c.name);
 const matched=service.loaded===true&&service.running===true&&Number.isSafeInteger(service.pid)&&service.pid>0&&service.pid===route.pid;
 return {schema:1,environment:c.name,profileHash:cfg.fingerprint(c),observedAt,state:route.state==='ready'&&now()>=route.expiresAt?'expired':route.state,
  expiresAt:route.expiresAt||0,checkedAt:route.checkedAt||null,reason:route.reason||null,pid:route.pid||null,service,serviceLoaded:service.loaded,
  routeFresh:matched&&route.state==='ready'&&Number.isFinite(route.expiresAt)&&now()<route.expiresAt,
  recovery:route.recovery||null,nextRecheckAt:route.nextRecheckAt||route.recovery?.nextRecheckAt||null,waitReason:route.waitReason||route.recovery?.waitReason||null,networkObservation:route.networkObservation||null,
  checkCertificate:route.checkCertificate||null,exitProbe:route.exitProbe||null,
  protectionObservation:route.protectionObservation||null,certificateWarnings:c.engine?require('./proxy-certificates.cjs').report(c):[],
  certificateFailure:c.engine?require('./proxy-certificates.cjs').pending(c):null,certificateTrust:c.engine?require('./proxy-certificates.cjs').trusted(c):null,
  nodeDiagnosis:route.nodeDiagnosis||(c.engine?require('./node-diagnose.cjs').read(c,{now:observedAt}):null),
  activeTransit:route.activeTransit||null,
  transitPool:route.transitPool||null, transitRecovery:route.transitRecovery||null,
  exitHistory:require('./exit-history.cjs').summary(c),
  exitIpLock:route.exitIpLock||require('./exit-ip-lock.cjs').status(c),
  region:(deps.region||require('./region.cjs').report)(c),readOnly:true};
}
module.exports={snapshot};
