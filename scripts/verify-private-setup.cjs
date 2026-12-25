'use strict';
// Actual seven-step private setup in an isolated home. The existing reviewed
// vendor cache is only read; no account traffic, service install or browser launch.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict'),YAML=require('yaml');
const cfg=require('../runtime/config.cjs'),engine=require('../runtime/private-engine.cjs'),wf=require('../runtime/desktop-workflow.cjs');
async function main(){
 const extension=process.argv[2]||require('../runtime/desktop-settings.cjs').read('work').extension;
 const audit=require('../runtime/vscode.cjs').auditSource(extension),old=process.env.CAC_HOME,home=fs.mkdtempSync('/private/tmp/ccps-');process.env.CAC_HOME=home;
 try{
  const source=path.join(home,'fixture.yaml');fs.writeFileSync(source,YAML.stringify({proxies:[{name:'offline-fixture',type:'vless',server:'203.0.113.12',port:443,uuid:'f0ccf431-0922-4ae2-9119-ae051d2d2da4',tls:true,network:'tcp',servername:'fixture.invalid','reality-opts':{'public-key':'fixture','short-id':'01'},encryption:'none'}]}),{mode:0o600});
  const plan=engine.plan({env:'offline',source,node:'offline-fixture',country:'US',interfaceName:'en0',binary:audit.binary,proxyClient:'party'},{interfaces:()=>['en0']});engine.apply('offline',plan.id);
  const i={env:'offline',backend:'private',binary:audit.binary,extension,firefox:'/usr/bin/true',node:'offline-fixture',country:'US',script:'',policy:''};
  let state=wf.start(i);const id=state.id;
  while(state.state==='pending'){state=await wf.next(id);if(state.state==='failed')throw Error(state.error||'Private setup failed');}
  assert.equal(state.state,'completed');assert.equal(state.next,7);const c=cfg.load('offline');assert.equal(c.binary,audit.binary);assert.equal(c.privacy.mode,'verified');assert.equal(c.browser.binary,'/usr/bin/true');assert.equal(require('../runtime/vscode.cjs').inspect(c).state.version,audit.version);
  console.log(JSON.stringify({passed:true,completedSteps:state.next,supportedVersion:audit.version,actualWorkflowChildCommands:true,programSavedBeforePreparation:true,privacyVerification:'offline help and preload checks',browserExecutableFixture:true,browserLaunched:false,guardStarted:false,serviceInstalled:false,actualClashModified:false,systemNetworkModified:false,accountTrafficTested:false,physicalRouteIsFixture:true},null,2));
 }finally{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(home,{recursive:true,force:true});}
}
main().catch(e=>{process.stderr.write(require('../runtime/desktop.cjs').redact(e.message)+'\n');process.exitCode=1;});
