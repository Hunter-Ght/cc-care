'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..');const cfg=require(root+'/runtime/config.cjs'),privacy=require(root+'/runtime/privacy.cjs'),region=require(root+'/runtime/region.cjs');
const binaries=[],argv=process.argv.slice(2);let mode,outputFile;
for(let i=0;i<argv.length;i++){if(argv[i]==='--binary'&&argv[i+1])binaries.push(path.resolve(argv[++i]));else if(argv[i]==='--output'&&argv[i+1])outputFile=path.resolve(argv[++i]);else if(argv[i]==='--mode'&&argv[i+1])mode=argv[++i];else throw Error('Use --binary /absolute/claude [--binary ...] --mode reject-proxy-binding|sandbox-api --output /absolute/report.json');}
if(!binaries.length||!outputFile||!['reject-proxy-binding','sandbox-api'].includes(mode))throw Error('Explicit binaries, evidence mode and output are required; this verifier only runs --help with empty credentials');
const contracts=binaries.map(binary=>({binary,...require(root+'/runtime/browser-handoff.cjs').inspect(binary)}));
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'cac-region-native-'));process.env.CAC_HOME=path.join(temp,'cac');
(async()=>{const reports=[];let index=0;try {
 for(const {version,binary} of contracts)for(const [timeZone,country]of [['America/Los_Angeles','US'],['America/New_York','US'],['Asia/Taipei','TW'],['Asia/Tokyo','JP']]){
   const name='native-'+version.replaceAll('.','')+'-'+country+(timeZone.includes('New_York')?'-ny':'');
   const c=cfg.create(name,{guardPort:51000+index*2,upstream:'http://127.0.0.1:'+String(51001+index++*2),expectedNode:'offline-fixture',expectedCountry:country,region:{mode:'exit-ip',language:'en-US'}});
   const state={schema:1,name:c.name,configHash:cfg.fingerprint(c),state:'ready',ip:'203.0.113.4',country,route:['offline-fixture'],expiresAt:Date.now()+60000};
   cfg.writeJSON(path.join(cfg.envDir(c.name),'guard-status.json'),state);
   const record=await region.ensure(c,{status:async()=>state,request:async host=>({success:true,ip:state.ip,country_code:country,timezone:host==='ipwho.is'?{id:timeZone}:timeZone})});
   const reportFile=path.join(temp,name+'-report.json');
   const base=region.environment(c,{HOME:temp,TMPDIR:temp,PATH:'/usr/bin:/bin:/usr/sbin:/sbin',CAC_HOME:process.env.CAC_HOME,CAC_ENV:name,CLAUDE_CONFIG_DIR:path.join(temp,'no-account-config'),HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',http_proxy:'http://127.0.0.1:1',https_proxy:'http://127.0.0.1:1'},record);
   if(mode==='sandbox-api')delete base.CAC_REGION_BINDING;const env=privacy.inject(c,base,{report:reportFile});
   try{
    const result=cp.spawnSync(mode==='sandbox-api'?'/usr/bin/sandbox-exec':binary,mode==='sandbox-api'?['-p','(version 1) (allow default) (deny network*)',binary,'--help']:['--help'],{cwd:temp,env,encoding:'utf8',timeout:20000,maxBuffer:1024*1024});
    const report=fs.existsSync(reportFile)?JSON.parse(fs.readFileSync(reportFile,'utf8')):null;
    const remainingSessions=region.active(c).length;
    const passed=result.status===0&&!result.error&&report?.loaded&&!report.failed&&Object.values(report.selfTests||{}).every(v=>v===true)&&report.region?.timeZone===timeZone&&(mode==='sandbox-api'?report.region?.processLease!==true:report.region?.processLease===true)&&remainingSessions===0;
    reports.push({version,timeZone,locale:'en-US',passed,status:result.status,signal:result.signal,binaryHash:privacy.fileHash(binary),selfTests:report?.selfTests,bindingStage:report?.regionProcessBindingStage,productionProcessLease:report?.region?.processLease===true,remainingSessions,applicationReads:report?.applicationReads,regionReads:report?.region?.reads,...(!passed?{stderr:result.stderr.slice(0,2000),error:result.error?.message}:{} )});
   }finally{privacy.cleanup(env);}
 }
 const output={schema:1,checkedAt:new Date().toISOString(),hookHash:privacy.hookHash(),passed:reports.every(r=>r.passed),probe:mode==='sandbox-api'?'actual-pinned-Bun-help-api-selftests-without-process-lease':'actual-pinned-Bun-help-with-production-process-lease',sampleOnly:true,syntheticGuardEvidence:true,actualExitIPTested:false,network:mode==='sandbox-api'?'macOS-deny-network-sandbox':'loopback-reject-proxy-no-OS-network-isolation',realHomeRead:false,credentialsProvided:false,accountDataModified:false,authenticatedRequestsTested:false,rawNativeAPIsCovered:false,results:reports};
 fs.writeFileSync(outputFile,JSON.stringify(output,null,2)+'\n');console.log(JSON.stringify(output,null,2));if(!output.passed)process.exitCode=1;
}finally{fs.rmSync(temp,{recursive:true,force:true});}})().catch(e=>{console.error(e);process.exitCode=1});
