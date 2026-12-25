'use strict';
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), cp = require('node:child_process');
const repo=path.resolve(__dirname,'..');
const args=process.argv.slice(2), binaries=[]; let output;
for(let i=0;i<args.length;i++){if(args[i]==='--binary'&&args[i+1])binaries.push(path.resolve(args[++i]));else if(args[i]==='--output'&&args[i+1])output=path.resolve(args[++i]);else throw Error('Use --binary /absolute/claude [--binary ...] --output /absolute/report.json');}
if(!binaries.length||!output)throw Error('Select explicit binaries and report output. This verifier never signs in or accesses Claude.');
const handoff = require(path.join(repo,'runtime/browser-handoff.cjs'));
const cfg = require(path.join(repo,'runtime/config.cjs'));
const privacy = require(path.join(repo,'runtime/privacy.cjs'));
const results=[];
for(const binary of binaries) {
 const contract=handoff.inspect(binary);
 const tmp=fs.mkdtempSync('/private/tmp/cac-browser-native-probe-');
 const report=path.join(tmp,'report.json');
 const oldHome=process.env.CAC_HOME; process.env.CAC_HOME=path.join(tmp,'cac');
 const c=cfg.create('offline-fixture',{expectedNode:'offline-fixture',expectedCountry:'US',region:{mode:'exit-ip',language:'en-US'}});
 const state={schema:1,name:c.name,configHash:cfg.fingerprint(c),state:'ready',ip:'203.0.113.4',country:'US',route:['offline-fixture'],expiresAt:Date.now()+60000};
 cfg.writeJSON(path.join(cfg.envDir(c.name),'guard-status.json'),state);
 const createdAt=Date.now();const record={schema:1,profileHash:cfg.fingerprint(c),node:c.expectedNode,ip:state.ip,country:'US',timezone:'America/Los_Angeles',language:'en-US',locale:'en-US',languages:['en-US','en'],providers:['ipwho.is','ipapi.co'],createdAt,checkedAt:new Date(createdAt).toISOString(),expiresAt:createdAt+86400000};
 cfg.writeJSON(require(path.join(repo,'runtime/region.cjs')).file(c),record);
 const regional=require(path.join(repo,'runtime/region.cjs')).environment(c,{});delete regional.CAC_REGION_BINDING;
 const helperRuns=path.join(tmp,'helper-runs.txt');
 const privacyReport=path.join(tmp,'privacy-report.json');
 const privacyEnv=privacy.inject(c,{...regional,HOME:tmp,PATH:process.env.PATH,CAC_HOME:process.env.CAC_HOME,CLAUDE_CONFIG_DIR:c.configDir,HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'}, {directory:path.join(tmp,'privacy'),report:privacyReport});
 let env=handoff.inject(c,privacyEnv,{privacyBridge:privacyEnv.CAC_PRIVACY_BRIDGE_DIR});
 // Install a non-launching sentinel *before* hook: a test regression cannot open
 // a real browser, even outside the process's network sandbox.
 const bridge=path.join(env.CAC_BROWSER_HANDOFF_DIR,'bootstrap.cjs');
 const hook=path.join(repo,'runtime/browser-handoff-hook.cjs');
 const source=`'use strict';
 require(${JSON.stringify(path.join(privacyEnv.CAC_PRIVACY_BRIDGE_DIR,'bootstrap.cjs'))});
 const cp=require('node:child_process'),fs=require('node:fs');
 if(typeof Bun==='undefined'){fs.appendFileSync(${JSON.stringify(helperRuns)},'helper\\n');require(${JSON.stringify(hook)});}else{
 const r={runtime:typeof Bun==='undefined'?'node':'bun',systemOpenerCalled:false,nodeAsyncRedirect:false,nodeSyncRedirect:false,bunRedirect:false,bunObjectRedirect:false,realOAuth:false,networkDenied:true};
 const original=cp.spawn;
 cp.spawn=function(file,...args){if(file==='open'||file==='/usr/bin/open'){r.systemOpenerCalled=true;throw Error('inert default-opener sentinel');}return original.call(cp,file,...args);};
 const sync=cp.spawnSync;
 cp.spawnSync=function(file,...args){if(file==='open'||file==='/usr/bin/open'){r.systemOpenerCalled=true;return {status:99};}return sync.call(cp,file,...args);};
 if(typeof Bun!=='undefined') {const bs=Bun.spawnSync;Bun.spawnSync=function(cmd,...args){if(cmd[0]==='open'||cmd[0]==='/usr/bin/open'){r.systemOpenerCalled=true;return {exitCode:99};}return bs.call(Bun,cmd,...args);};}
 require(${JSON.stringify(hook)});
 // No browser is configured in the isolated test profile, so the helper must fail closed.
 const args=['https://example.test/oauth?state=fake-offline-only'];
 r.nodeSyncRedirect=cp.spawnSync('/usr/bin/open',args).status===1;
 if(typeof Bun!=='undefined'){r.bunRedirect=Bun.spawnSync(['open',...args]).exitCode===1;r.bunObjectRedirect=Bun.spawnSync({cmd:['/usr/bin/open',...args]}).exitCode===1;}
 const child=cp.spawn('open',args,{});child.on('error',()=>{});Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,700);r.nodeAsyncRedirect=child.spawnfile===process.env.CAC_BROWSER_HANDOFF_NODE && !child.spawnargs.some(x=>x.includes('fake-offline-only'));fs.writeFileSync(${JSON.stringify(report)},JSON.stringify(r),{mode:0o600});
 }
 `;
 fs.writeFileSync(bridge,source,{mode:0o600});
 try {
  const result=cp.spawnSync('/usr/bin/sandbox-exec',['-p','(version 1) (allow default) (deny network*)',binary,'--help'],{env,cwd:tmp,timeout:15000,encoding:'utf8',maxBuffer:1024*1024});
  if(result.status!==0||!fs.existsSync(report))throw Error('Native probe failed: '+result.status+' '+result.stderr);
  const data=JSON.parse(fs.readFileSync(report)); if(data.systemOpenerCalled||!data.nodeAsyncRedirect||!data.nodeSyncRedirect||!data.bunRedirect||!data.bunObjectRedirect)throw Error('Native opener check failed '+JSON.stringify(data));
  const helperCount=fs.existsSync(helperRuns)?(fs.readFileSync(helperRuns,'utf8').match(/helper/g)||[]).length:0;if(helperCount!==4)throw Error('Unexpected helper count or recursion: '+helperCount);
  const device=JSON.parse(fs.readFileSync(privacyReport));
  if(!device.loaded||device.failed||!Object.keys(device.selfTests||{}).length||!Object.values(device.selfTests).every(x=>x===true))throw Error('Composed privacy self-test failed');
  results.push({...contract,...data,privacyComposition:true,privacyHookHash:privacy.hookHash(),privacySelfTests:device.selfTests,regionSelfTests:device.region,helperLaunches:fs.existsSync(helperRuns)?(fs.readFileSync(helperRuns,'utf8').match(/helper/g)||[]).length:0,regionEnabled:true,processLeaseTested:false,passed:true,probe:'network-denied-native-help-with-inert-default-opener-sentinel'});
 } finally {handoff.cleanup(env);privacy.cleanup(privacyEnv);fs.rmSync(tmp,{recursive:true,force:true});if(oldHome===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=oldHome;}
}
fs.writeFileSync(output,JSON.stringify({schema:1,checkedAt:new Date().toISOString(),results,authenticatedRequestsTested:false,scope:'Synthetic selected opener calls inside actual native --help process; not actual OAuth control-flow acceptance'},null,2)+'\n',{mode:0o600});
console.log(JSON.stringify(results));
