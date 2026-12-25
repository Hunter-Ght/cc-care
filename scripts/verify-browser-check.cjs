'use strict';
// Real Firefox, fresh temporary profile, reject proxy, loopback measurement only.
// No account, OAuth server, Claude page or third-party measurement service.
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {spawn}=require('node:child_process');
const assert=require('node:assert/strict');
const browser=require('../runtime/browser.cjs');
const checks=require('../runtime/browser-check.cjs');
const cfg=require('../runtime/config.cjs');
const binary=process.argv[2];
if(!binary||!path.isAbsolute(binary))throw Error('Pass an absolute Firefox executable');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'cac-browser-check-'));
const managed=process.argv[3]==='--managed';
const previous={CAC_HOME:process.env.CAC_HOME,MOZ_HEADLESS:process.env.MOZ_HEADLESS};
const sockets=new Set();let child,managedProfile,rejectedRequests=0;
const proxy=http.createServer((req,res)=>{
 if(managedProfile&&req.url==='/_cac/status'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({name:managedProfile.name,configHash:cfg.fingerprint(managedProfile),state:'ready',expiresAt:Date.now()+10000}));return;}
 rejectedRequests++;res.writeHead(503);res.end();
});
proxy.on('connect',(_req,socket)=>{rejectedRequests++;socket.end('HTTP/1.1 503 Local fixture rejects upstream\r\nConnection: close\r\n\r\n');});
proxy.on('connection',s=>{sockets.add(s);s.on('error',()=>{});s.once('close',()=>sockets.delete(s));});
async function main(){
 fs.accessSync(binary,fs.constants.X_OK);
 await new Promise((r,j)=>{proxy.once('error',j);proxy.listen(0,'127.0.0.1',r);});
 let result;
 if(managed){
  process.env.CAC_HOME=path.join(temp,'managed');process.env.MOZ_HEADLESS='1';
  managedProfile=cfg.create('browser-check-fixture',{expectedNode:'local-reject-fixture',expectedCountry:'US',guardPort:proxy.address().port,browser:{engine:'firefox',binary}});
  result=await browser.check(managedProfile);
  assert.equal(result.configuration.settingsMatch,true);assert.equal(result.guard.fresh,true);
 }else{
  const profile=path.join(temp,'profile');fs.mkdirSync(profile,{mode:0o700});
  fs.writeFileSync(path.join(profile,'user.js'),browser.userJS(proxy.address().port),{mode:0o600});
  result=await checks.run({},async(_c,url)=>{
   child=spawn(binary,['--headless','--no-remote','--profile',profile,url],{env:{HOME:temp,TMPDIR:temp,PATH:process.env.PATH},stdio:'ignore',detached:true});
   await new Promise((r,j)=>{child.once('spawn',r);child.once('error',()=>j(Error('Firefox fixture could not launch')));});
  },{timeoutMs:45000});
 }
 assert.equal(result.observations.browser,'Firefox');assert.equal(result.checks.webRTCDisabled,true);assert.equal(result.checks.timezoneUTC,true);
 assert.equal(result.authenticatedOAuthTested,false);assert.equal(result.dnsLeakTested,false);assert.equal(result.udpLeakTested,false);
 return {passed:true,testedAt:new Date().toISOString(),fixture:managed?'managed-browser-check-real-firefox-headless-local-page':'real-firefox-headless-local-page-reject-proxy',...result,syntheticGuardStatus:managed,liveGuardRouteTested:false,proxyRejectedRequests:rejectedRequests,usedRealAccount:false,allBrowserTrafficAudited:false,wholeSystemFirewall:false};
}
async function cleanup(){
 if(child?.pid){try{process.kill(-child.pid,'SIGTERM');}catch{}await new Promise(r=>{if(child.exitCode!==null||child.signalCode)return r();let t=setTimeout(r,2000);child.once('exit',()=>{clearTimeout(t);r();});});}
 if(managedProfile){
  const state=browser.status(managedProfile);
  if(state.state!=='stopped'){
   if(!state.canClose)throw Error('Fixture browser process identity could not be confirmed');
   browser.close(managedProfile);
   const deadline=Date.now()+3000;
   while(Date.now()<deadline){if(browser.status(managedProfile).state==='stopped')break;await new Promise(r=>setTimeout(r,50));}
   if(browser.status(managedProfile).state!=='stopped')throw Error('Fixture browser did not stop');
  }
 }
}
const failure=()=>({passed:false,error:'Local Firefox browser measurement fixture or process cleanup failed',usedRealAccount:false,authenticatedOAuthTested:false});
main().catch(()=>failure()).then(async result=>{
 let output=result;
 try{await cleanup();output={...output,browserProcessStopped:true};}catch{output=failure();}
 if(!output.passed)process.exitCode=1;
 for(const socket of sockets)socket.destroy();if(proxy.listening)await new Promise(r=>proxy.close(r));
 for(const [key,value]of Object.entries(previous)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
 if(output.passed)fs.rmSync(temp,{recursive:true,force:true});
 process.stdout.write(JSON.stringify(output,null,2)+'\n');
});
