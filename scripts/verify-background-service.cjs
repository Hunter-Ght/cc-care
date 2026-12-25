'use strict';
// Explicit local launchd acceptance. Uses a unique disposable profile, closed
// loopback controller and no proxy subscriptions or external destinations.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net'),assert=require('node:assert/strict');
const {execFileSync,spawnSync}=require('node:child_process');
const cfg=require('../runtime/config.cjs'),deploy=require('../runtime/deploy.cjs'),guard=require('../runtime/guard.cjs');
async function port(){const s=net.createServer();await new Promise((r,j)=>{s.once('error',j);s.listen(0,'127.0.0.1',r);});const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function main(){
 if(process.platform!=='darwin')throw Error('This verifier requires macOS launchd');
 if(process.argv[2]!=='--apply-disposable-service')throw Error('Use --apply-disposable-service; this installs and removes one uniquely named test service');
 const old=process.env.CAC_HOME,dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'cc-care-service-'))),name='cccare_test_'+process.pid;
 process.env.CAC_HOME=dir;let deployment,started=false;
 const plist=path.join(os.homedir(),'Library/LaunchAgents','local.cac.guard.'+name+'.plist');
 assert.equal(fs.existsSync(plist),false,'Refusing an existing service');
 try{
  const ports=new Set();while(ports.size<3)ports.add(await port());const [controllerPort,upstreamPort,guardPort]=ports;
  const c=cfg.create(name,{expectedNode:'Disposable fixture only',expectedCountry:'US',controller:{url:'http://127.0.0.1:'+controllerPort},upstream:'http://127.0.0.1:'+upstreamPort,guardPort,requireTun:false,timeoutMs:300,intervalMs:1000,ttlMs:1500});
  deployment=deploy.apply(deploy.plan(c,{service:true})).deployment;
  const start=deploy.service(c,'start');started=true;assert.equal(start.loaded,true);
  let before;for(let i=0;i<60;i++){try{before=await guard.status(c);break;}catch{}await new Promise(r=>setTimeout(r,250));}
  assert.ok(before,'Registered service never returned a status');assert.equal(before.state,'blocked');assert.equal(deploy.serviceLoaded(name),true);assert.equal(deploy.serviceInfo(name).pid,before.pid);assert.equal(deploy.serviceInfo(name).running,true);
  const checkpoint=process.env.CAC_SERVICE_CHECKPOINT;
  if(checkpoint){
   if(!path.isAbsolute(checkpoint)||!path.basename(checkpoint).startsWith('cc-care-test-'))throw Error('Invalid disposable checkpoint path');
   cfg.writeJSON(checkpoint,{fixture:true,pid:before.pid,loaded:true,state:before.state});
   process.stdout.write('Disposable background is running; waiting for GUI-quit checkpoint.\n');
   let released=false;for(let i=0;i<240;i++){if(fs.existsSync(checkpoint+'.continue')){released=true;break;}await new Promise(r=>setTimeout(r,250));}
   assert.equal(released,true,'GUI-quit checkpoint was not completed within 60 seconds');
  }
  await new Promise(r=>setTimeout(r,1200));
  const after=await guard.status(c);assert.equal(after.pid,before.pid);assert.equal(after.state,'blocked');assert.equal(deploy.serviceLoaded(name),true);
  const cli=spawnSync(process.execPath,[path.join(__dirname,'../bin/cac.cjs'),'guard','status','--env',name],{encoding:'utf8',env:process.env});
  assert.equal(cli.status,2);const response=JSON.parse(cli.stdout);assert.equal(response.serviceLoaded,true);assert.equal(response.service.running,true);assert.equal(response.service.pid,response.pid);
  const raw=JSON.parse(execFileSync('/usr/bin/plutil',['-convert','json','-o','-',plist],{encoding:'utf8'}));
  assert.equal(raw.ProcessType,'Interactive');assert.equal(raw.ProgramArguments[1].startsWith(path.join(dir,'releases')+path.sep),true);
  const report={passed:true,scope:'actual disposable launchd service; deliberately unavailable loopback controller',registeredService:true,statusAvailable:true,cliServicePIDMatchesGuard:true,independentProcess:true,samePIDAcrossCheckpoint:true,guiQuitCheckpoint:!!checkpoint,blockedWithoutValidatedRoute:true,readyClaimed:false,externalNetworkTested:false,activeProxyChanged:false,systemNetworkChanged:false};
  deploy.service(c,'stop');started=false;assert.equal(deploy.serviceLoaded(name),false);
  deploy.rollback(deployment);deployment=null;assert.equal(fs.existsSync(plist),false);report.serviceAndPlistRemoved=true;
  process.stdout.write(JSON.stringify(report,null,2)+'\n');
 }finally{
  if(started){try{deploy.service({name},'stop');}catch{}}
  if(deployment){try{deploy.rollback(deployment);}catch(e){process.stderr.write('Fixture rollback requires review: '+e.message+'\n');throw e;}}
  if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;
  fs.rmSync(dir,{recursive:true,force:true});
 }
}
main().catch(e=>{process.stderr.write(e.stack+'\n');process.exitCode=1;});
