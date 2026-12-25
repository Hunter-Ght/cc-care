'use strict';
// Explicitly non-Claude acceptance. The only probe destination is hardcoded
// Cloudflare trace. Never launches VSCode, Firefox, Claude, or an OAuth flow.
const fs=require('node:fs'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict'),YAML=require('yaml');
const cfg=require('../runtime/config.cjs'),deploy=require('../runtime/deploy.cjs'),guard=require('../runtime/guard.cjs'),network=require('../runtime/net.cjs');
async function freePort() {const s=net.createServer();await new Promise((r,j)=>{s.once('error',j);s.listen(0,'127.0.0.1',r);});const p=s.address().port;await new Promise(r=>s.close(r));return p;}
const PROBE='https://www.cloudflare.com/cdn-cgi/trace';
async function main(action,dir) {
 if(action==='prepare') {
  const d=require('../runtime/discover.cjs').discover(),source=d.clashVerge.configs.find(c=>c.secretPresent);
  const raw=YAML.parse(fs.readFileSync(source.path,'utf8')),profiles=YAML.parse(fs.readFileSync(path.join(d.clashVerge.directories[0],'profiles.yaml'),'utf8'));
  const profile=profiles.items.find(p=>p.uid===profiles.current),scriptItem=profiles.items.find(p=>p.uid===profile.option?.script);
  if(!scriptItem||scriptItem.type!=='script')throw Error('Current profile has no verified associated script');
  const script=path.join(d.clashVerge.directories[0],'profiles',scriptItem.file);
  dir=fs.mkdtempSync('/private/tmp/cac-live-us02-');process.env.CAC_HOME=dir;
  const secretFile=path.join(dir,'controller-secret');cfg.atomic(secretFile,raw.secret+'\n');
  const controller={socketPath:d.clashVerge.sockets[0],secretFile},c0={controller,timeoutMs:8000};
  const [config,data]=await Promise.all([network.controller(c0,'/configs'),network.controller(c0,'/proxies')]);
  const matches=Object.entries(data.proxies||{}).filter(([name,p])=>name.includes('美国')&&/02/.test(name)&&!p.all);
  if(matches.length!==1)throw Error('US 02 selection is ambiguous');
  const port=await freePort();let guardPort=await freePort();while(port===guardPort)guardPort=await freePort();
  const c=cfg.create('live_us02',{expectedNode:matches[0][0],expectedCountry:'US',controller,upstream:'http://127.0.0.1:'+port,guardPort,probeUrl:PROBE,timeoutMs:8000,ttlMs:20000});
  const before={scriptHash:cfg.hash(fs.readFileSync(script)),groups:Object.fromEntries(Object.entries(data.proxies).filter(([,p])=>p.type==='Selector').map(([n,p])=>[n,p.now])),mode:config.mode,tun:config.tun?.enable,ipv6:config.ipv6};
  if(before.mode!=='rule'||!before.tun)throw Error('Active Clash must already use Rule and TUN');
  const p=deploy.plan(c,{script});const applied=deploy.apply(p);
  cfg.writeJSON(path.join(dir,'session.json'),{directory:dir,script,before,deployment:applied.deployment,port,controller});
  console.log(JSON.stringify({directory:dir,listener:'cac-live_us02',upstreamPort:port,guardPort,node:c.expectedNode,expectedCountry:'US',onlyProbeHost:'www.cloudflare.com',requiresVergeReactivate:true}));return;
 }
 if(!dir||!path.isAbsolute(dir)||!path.basename(dir).startsWith('cac-live-us02-'))throw Error('Choose the recorded temporary acceptance directory');process.env.CAC_HOME=dir;
 const session=cfg.readJSON(path.join(dir,'session.json')),c=cfg.load('live_us02');
 if(c.probeUrl!==PROBE)throw Error('Only the hardcoded non-Claude probe is permitted');
 if(action==='probe') {
  let instance;try {
   const route=await guard.routeSnapshot(c),exit=await network.probe(c,s=>guard.inspectConnection(c,s,route));
   instance=await guard.startGuard(c);
   assert.equal(instance.state.state,'ready');
   const client={...c,upstream:'http://127.0.0.1:'+c.guardPort};const guardedExit=await network.probe(client);
   // Simulate controller loss within the disposable CAC instance only.
   c.controller={socketPath:path.join(dir,'deliberately-unavailable.sock')};
   const until=Date.now()+9000;while(instance.state.state==='ready'&&Date.now()<until)await new Promise(r=>setTimeout(r,150));
   assert.equal(instance.state.state,'blocked');let blocked=false;try{await network.probe(client);}catch{blocked=true;}assert.equal(blocked,true);
   const report={passed:true,testedAt:new Date().toISOString(),node:c.expectedNode,country:exit.country,guardedCountry:guardedExit.country,actualClashTunEnabled:true,actualClashRuleMode:true,routeVerified:true,inboundNameVerified:true,controlledControllerLossBlocked:true,onlyProbeHost:'www.cloudflare.com',claudeSitesVisited:false,oauthAttempted:false,wholeSystemDNSAccepted:false};
   cfg.writeJSON(path.join(dir,'result.json'),report);console.log(JSON.stringify(report,null,2));
  }finally{if(instance)await instance.close();}return;
 }
 if(action==='rollback') {const result=deploy.rollback(session.deployment);console.log(JSON.stringify({...result,scriptRestoredExactly:cfg.hash(fs.readFileSync(session.script))===session.before.scriptHash,requiresVergeReactivate:true},null,2));return;}
 if(action==='restored') {
  const data=await network.controller(c,'/proxies'),config=await network.controller(c,'/configs');
  const raw=YAML.parse(fs.readFileSync(require('../runtime/discover.cjs').discover().clashVerge.configs.find(x=>x.secretPresent).path,'utf8'));
  const groups=Object.fromEntries(Object.entries(data.proxies).filter(([,p])=>p.type==='Selector').map(([n,p])=>[n,p.now]));
  const report={scriptRestoredExactly:cfg.hash(fs.readFileSync(session.script))===session.before.scriptHash,listenerRemoved:!(raw.listeners||[]).some(x=>x.name==='cac-live_us02'),selectorChoicesUnchanged:JSON.stringify(groups)===JSON.stringify(session.before.groups),modeUnchanged:config.mode===session.before.mode,tunUnchanged:config.tun?.enable===session.before.tun,ipv6Unchanged:config.ipv6===session.before.ipv6};
  if(Object.values(report).some(x=>x!==true))throw Error('Restoration checks did not all pass');
  console.log(JSON.stringify(report,null,2));return;
 }
 throw Error('Unknown acceptance action');
}
main(...process.argv.slice(2)).catch(e=>{console.error(String(e.message).replace(/https?:\/\/\S+/g,'[URL]'));process.exitCode=1;});
