'use strict';
// Real vendor Bun, temporary profile/evidence, composed production hooks, and
// BOTH controller denial and OS network denial. No accounts or prompts.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process');
const [node,binary,output]=process.argv.slice(2);
if(![node,binary,output].every(p=>p&&path.isAbsolute(p)))throw Error('Pass bundled Node, supported binary, and report absolute paths');
const core=path.join(path.dirname(node),'core'),cfg=require(core+'/runtime/config.cjs'),privacy=require(core+'/runtime/privacy.cjs'),region=require(core+'/runtime/region.cjs'),handoff=require(core+'/runtime/browser-handoff.cjs');
const home=fs.mkdtempSync('/private/tmp/cccare-native-bound-package-'),old=process.env.CAC_HOME;process.env.CAC_HOME=path.join(home,'cac');
(async()=>{let injected,composed;try {
 handoff.inspect(binary);
 const c=cfg.create('packaged-bound-fixture',{expectedNode:'offline-fixture',expectedCountry:'US',binary,region:{mode:'exit-ip',language:'en-US'},browser:{engine:'firefox',binary:'/usr/bin/true'}});
 const offline=privacy.verify(c,binary);
 if(!offline.productionProcessLeaseTested||!offline.selfTests.regionProductionBinding)throw Error('Packaged verifier did not exercise native process binding');
 const now=Date.now(),state={schema:1,name:c.name,configHash:cfg.fingerprint(c),state:'ready',ip:'203.0.113.4',country:'US',route:['offline-fixture'],expiresAt:now+120000};
 cfg.writeJSON(path.join(cfg.envDir(c.name),'guard-status.json'),state);
 const record=await region.ensure(c,{status:async()=>state,request:async host=>({success:true,ip:state.ip,country_code:'US',timezone:host==='ipwho.is'?{id:'America/Los_Angeles'}:'America/Los_Angeles'})});
 const reportFile=path.join(home,'preload-report.json');
 injected=privacy.inject(c,region.environment(c,{HOME:home,TMPDIR:home,PATH:'/usr/bin:/bin:/usr/sbin:/sbin',CAC_HOME:cfg.home(),CAC_ENV:c.name,CLAUDE_CONFIG_DIR:c.configDir,HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'},record),{report:reportFile});
 composed=handoff.inject(c,injected,{privacyBridge:injected.CAC_PRIVACY_BRIDGE_DIR});
 const policy=require(core+'/runtime/controller-sandbox.cjs').policy(c)+'\n(deny network*)\n';
 const run=cp.spawnSync('/usr/bin/sandbox-exec',['-p',policy,binary,'--help'],{env:composed,cwd:home,encoding:'utf8',timeout:20000,maxBuffer:1024*1024});
 const report=fs.existsSync(reportFile)?JSON.parse(fs.readFileSync(reportFile)):null;
 const result={passed:run.status===0&&report?.loaded===true&&report?.failed!==true&&report?.region?.processLease===true&&Object.values(report?.selfTests||{}).every(Boolean),runtime:report?.runtime,profileDependenciesVerified:offline.selfTests.regionProfileDependencies===true,processBindingStage:report?.regionProcessBindingStage,productionProcessLease:report?.region?.processLease===true,composedBrowserHandoff:true,controllerSandbox:true,network:'macOS-deny-network',remainingRegionSessions:region.active(c).length,realAccountsUsed:false,actualPromptSent:false,syntheticGuardEvidence:true,actualISPTested:false};
 if(result.remainingRegionSessions!==0)result.passed=false;
 fs.writeFileSync(output,JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));if(!result.passed)throw Error('Packaged bound native backend failed: '+run.status+' '+String(run.stderr).slice(0,1600));
 }finally{handoff.cleanup(composed);privacy.cleanup(injected);if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(home,{recursive:true,force:true});}})().catch(e=>{console.error(e.message);process.exitCode=1;});
