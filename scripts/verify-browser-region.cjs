'use strict';
// Real Firefox reads against a local-only page and rejecting proxy. Synthetic
// region inputs exercise US DST zones and Asian locales without GeoIP traffic.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http');
const cp=require('node:child_process'),assert=require('node:assert/strict');
const spawn=cp.spawn;
// Observe, but do not replace, the production Firefox spawn. The browser module
// captures this transparent wrapper only within this standalone fixture process.
const observedEnvironments=[];
cp.spawn=function(file,args,options){if(file===process.argv[2]){
 const env=options.env;assert.equal(env.LC_TIME,undefined);assert.equal(env.LC_MESSAGES,undefined);assert.equal(env.LC_ALL,'en_US.UTF-8');assert.equal(env.LANG,'en_US.UTF-8');
 observedEnvironments.push({timezone:env.TZ,language:env.LANG,lcAll:env.LC_ALL,inheritedLCTimeAbsent:!Object.hasOwn(env,'LC_TIME'),inheritedLCMessagesAbsent:!Object.hasOwn(env,'LC_MESSAGES')});
 }return spawn(file,args,options);};
const browser=require('../runtime/browser.cjs'),checks=require('../runtime/browser-check.cjs'),cfg=require('../runtime/config.cjs');
const binary=process.argv[2];if(!binary||!path.isAbsolute(binary))throw Error('Pass an absolute Firefox executable');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'cac-browser-region-'));
const managed=process.argv.includes('--managed'),previous={CAC_HOME:process.env.CAC_HOME,MOZ_HEADLESS:process.env.MOZ_HEADLESS,LC_TIME:process.env.LC_TIME,LC_MESSAGES:process.env.LC_MESSAGES};
const sockets=new Set();let rejected=0,child,current;
const proxy=http.createServer((req,res)=>{if(current&&req.url==='/_cac/status'){const status={name:current.name,configHash:cfg.fingerprint(current),state:'ready',country:current.expectedCountry,ip:'203.0.113.21',route:['synthetic-route'],expiresAt:Date.now()+10000};cfg.writeJSON(path.join(cfg.envDir(current.name),'guard-status.json'),status);res.setHeader('Content-Type','application/json');res.end(JSON.stringify(status));return;}rejected++;res.writeHead(503);res.end();});
proxy.on('connect',(_req,s)=>{rejected++;s.end('HTTP/1.1 503 Local rejecting fixture\r\nConnection: close\r\n\r\n');});
proxy.on('connection',s=>{sockets.add(s);s.on('error',()=>{});s.once('close',()=>sockets.delete(s));});
async function stop(){
 if(current){const status=browser.status(current);if(status.state!=='stopped'){browser.close(current);const deadline=Date.now()+3000;while(Date.now()<deadline&&browser.status(current).state!=='stopped')await new Promise(r=>setTimeout(r,50));if(browser.status(current).state!=='stopped')throw Error('Managed fixture browser did not stop');}current=null;}
 if(!child)return;try{process.kill(-child.pid,'SIGTERM');}catch{}await new Promise(r=>{if(child.exitCode!==null||child.signalCode)return r();const timer=setTimeout(r,3000);child.once('exit',()=>{clearTimeout(timer);r();});});if(child.exitCode===null&&!child.signalCode)throw Error('Fixture browser did not stop');child=null;
}
async function main(){
 fs.accessSync(binary,fs.constants.X_OK);await new Promise((r,j)=>{proxy.once('error',j);proxy.listen(0,'127.0.0.1',r);});
 const results=[];
 for(const [timezone,language]of [['America/New_York','en-US'],['America/Los_Angeles','en-US'],['Asia/Taipei','en-US'],['Asia/Tokyo','en-US']]){
  const region={timezone,language,locale:language,languages:[language,language.split('-')[0]]};
  const dir=path.join(temp,String(results.length)),profile=path.join(dir,'profile');fs.mkdirSync(profile,{recursive:true,mode:0o700});
  let result;
  if(managed){
   process.env.CAC_HOME=path.join(dir,'managed');process.env.MOZ_HEADLESS='1';
   process.env.LC_TIME='zh_CN.UTF-8';process.env.LC_MESSAGES='zh_CN.UTF-8';
   const country=timezone==='Asia/Taipei'?'TW':timezone==='Asia/Tokyo'?'JP':'US';
   current=cfg.create('browser-region-fixture',{expectedNode:'synthetic-reject-fixture',expectedCountry:country,guardPort:proxy.address().port,browser:{engine:'firefox',binary},region:{mode:'exit-ip',language:'en-US'}});
   const createdAt=Date.now();cfg.writeJSON(require('../runtime/region.cjs').file(current),{schema:1,...region,ip:'203.0.113.21',country,node:current.expectedNode,profileHash:cfg.fingerprint(current),providers:require('../runtime/region.cjs').HOSTS,createdAt,checkedAt:new Date(createdAt).toISOString(),expiresAt:createdAt+require('../runtime/region.cjs').TTL});
   result=await browser.check(current);await stop();
   // A separate production blank launch exercises real mandatory preflight.
   current=cfg.load('browser-region-fixture');const opened=await browser.blank(current);result={...result,mandatoryLaunchPreflight:opened.regionPreflight};await stop();
  }else{
   fs.writeFileSync(path.join(profile,'user.js'),browser.userJS(proxy.address().port,region),{mode:0o600});
   result=await checks.run({},async(_c,url)=>{
   child=spawn(binary,['--headless','--no-remote','--profile',profile,url],{env:{HOME:dir,TMPDIR:dir,PATH:process.env.PATH,TZ:timezone,LANG:language.replace('-','_')+'.UTF-8',LC_ALL:language.replace('-','_')+'.UTF-8'},stdio:'ignore',detached:true});
   await new Promise((r,j)=>{child.once('spawn',r);child.once('error',()=>j(Error('Firefox fixture could not launch')));});
   },{expectedRegion:region,timeoutMs:45000});
  }
  results.push(result);await stop();
 }
 const passed=results.every(r=>Object.entries(r.checks).filter(([k])=>k!=='timezoneUTC').every(([,v])=>v===true)&&(!managed||r.mandatoryLaunchPreflight?.passed===true));
 return {passed,testedAt:new Date().toISOString(),fixture:managed?'managed-real-firefox-headless-local-region-reads-preflight-reject-proxy':'real-firefox-headless-local-region-reads-reject-proxy',results,spawnEnvironmentObservations:observedEnvironments,inheritedChineseLocaleFixture:managed,proxyRejectedRequests:rejected,syntheticRegionInputs:true,syntheticGuardStatus:managed,liveGeoIPTested:false,usedRealAccount:false,authenticatedOAuthTested:false,allBrowserTrafficAudited:false,wholeSystemFirewall:false};
}
main().catch(e=>({passed:false,error:e.message,syntheticRegionInputs:true,usedRealAccount:false})).then(async result=>{try{await stop();}catch{result.passed=false;result.cleanupFailed=true;}for(const s of sockets)s.destroy();if(proxy.listening)await new Promise(r=>proxy.close(r));for(const [key,value]of Object.entries(previous)){if(value===undefined)delete process.env[key];else process.env[key]=value;}if(result.passed)fs.rmSync(temp,{recursive:true,force:true});process.stdout.write(JSON.stringify(result,null,2)+'\n');if(!result.passed)process.exitCode=1;});
