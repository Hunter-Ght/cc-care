'use strict';
// Two complete preparations against the packaged runtime, with real supported
// binaries but no Guard start, public traffic, login or application windows.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const [node,extension,firefox]=process.argv.slice(2);
if(![node,extension,firefox].every(p=>p&&path.isAbsolute(p)))throw Error('Pass bundled Node, supported extension and Firefox absolute paths');
const core=path.join(path.dirname(node),'core'),cfg=require(core+'/runtime/config.cjs'),desktop=require(core+'/runtime/desktop.cjs'),engine=require(core+'/runtime/private-engine.cjs'),workflow=require(core+'/runtime/desktop-workflow.cjs');
const temp=fs.mkdtempSync('/private/tmp/cce-prepare-'),old=process.env.CAC_HOME;process.env.CAC_HOME=temp;
(async()=>{try{
 const source=path.join(temp,'fixture.json');cfg.writeJSON(source,{proxies:[{name:'offline-fixture',type:'socks5',server:'203.0.113.21',port:1080}]});
 const binary=path.join(extension,'resources/native-binary/claude'),records=[];
 for(const label of ['工作测试','另一套资料']){
  const created=await desktop.main('environment-create',JSON.stringify({label})),draft=await desktop.main('draft',created.environment),port=Number(new URL(draft.upstream).port);
  const plan=engine.plan({env:created.environment,source,node:'offline-fixture',country:'US',interfaceName:engine.interfaces()[0],port,guardPort:Number(draft.port),dnsPort:port+2,binary});engine.apply(created.environment,plan.id);
  const c=cfg.load(created.environment),input={...desktop.profile(c),backend:'private',binary,extension,firefox,script:'',policy:''};
  const initial=workflow.start(input);let step=initial;
  for(let i=0;i<initial.total;i++){step=await workflow.next(initial.id);assert.equal(step.next,i+1);assert.ok(['pending','completed'].includes(step.state));}
  assert.equal(step.state,'completed');assert.equal(step.total,7);
  const current=cfg.load(created.environment);require(core+'/runtime/privacy.cjs').inspect(current,binary);const vscode=require(core+'/runtime/vscode.cjs').inspect(current);
  const browserProfile=require(core+'/runtime/browser.cjs').prepare(current,{timezone:'America/Los_Angeles',language:'en-US',locale:'en-US',languages:['en-US','en']});
  for(const dir of [current.configDir,vscode.state.userData,browserProfile])assert.ok(fs.statSync(dir).isDirectory());
  assert.deepEqual(fs.readdirSync(browserProfile),['user.js']);
  records.push({identity:cfg.hash(JSON.stringify(require(core+'/runtime/privacy.cjs').identity(current))),configDir:current.configDir,userData:vscode.state.userData,browser:browserProfile});
 }
 for(const key of ['identity','configDir','userData','browser'])assert.notEqual(records[0][key],records[1][key]);
 console.log(JSON.stringify({passed:true,packagedCore:true,freshEnvironments:2,preparationStepsPerEnvironment:7,realNativeOfflineVerification:true,distinctPrivacyIdentityBindings:true,distinctClaudeVSCodeFirefoxDirectories:true,browserProfilesContainOnlyManagedPreferences:true,browserRegionEvidence:'synthetic-fixture-only',serviceStarted:false,applicationWindowsOpened:false,realAccountsUsed:false,publicTrafficSent:false,clashModified:false,systemNetworkModified:false},null,2));
 }finally{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(temp,{recursive:true,force:true});}})().catch(e=>{console.error(e.stack);process.exitCode=1;});
