'use strict';
// Disposable real VSCode GUI fixture. Guard/GeoIP are synthetic and every HTTP
// proxy request is rejected. This is not OS-level network or OAuth acceptance.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {spawn}=require('node:child_process');
const core=process.argv.find(v=>v.startsWith('--core='))?.slice(7)||path.resolve(__dirname,'..');
if(!path.isAbsolute(core))throw Error('Core must be an absolute source or packaged directory');
const cfg=require(core+'/runtime/config.cjs'),privacy=require(core+'/runtime/privacy.cjs');
const vscode=require(core+'/runtime/vscode.cjs'),browser=require(core+'/runtime/browser.cjs'),region=require(core+'/runtime/region.cjs');
const source=process.argv.find(v=>v.startsWith('--extension='))?.slice(12)||path.join(require('node:os').homedir(),'.vscode/extensions/anthropic.claude-code-2.1.304-darwin-arm64');
const editor=process.argv.find(v=>v.startsWith('--editor='))?.slice(9)||'/Applications/Visual Studio Code.app/Contents/MacOS/Code';
const firefox=process.argv.find(v=>v.startsWith('--firefox='))?.slice(10)||'/Applications/Firefox.app/Contents/MacOS/firefox';
const zones=process.argv.includes('--all-zones')?['America/Los_Angeles','America/New_York','Asia/Taipei','Asia/Tokyo']:['America/Los_Angeles'];
let panelObserver=null,panelDOM=[];const debugServer=require('node:net').createServer();let debugPort;
const loginFlow=process.argv.includes('--login-flow');let loginFlowProof=null;
const hold=Number(process.env.CAC_REGION_GUI_HOLD_MS||0);
if(!Number.isSafeInteger(hold)||hold<0||hold>60000)throw Error('CAC_REGION_GUI_HOLD_MS must be between 0 and 60000');
const temp=fs.mkdtempSync('/private/tmp/cac-vr-'),previous=process.env.CAC_HOME,sockets=new Set();
let active=null,child=null,heartbeat=null,rejected=0,canaryHits=0;
function status(){const value={name:active.name,configHash:cfg.fingerprint(active),state:'ready',country:active.expectedCountry,ip:'203.0.113.21',route:['synthetic-reject-only-fixture'],expiresAt:Date.now()+20000};cfg.writeJSON(path.join(cfg.envDir(active.name),'guard-status.json'),value);return value;}
function server(guard=false){
 const s=http.createServer((req,res)=>{if(req.url.includes('cccare-panel-network-canary')){canaryHits++;res.end('UNEXPECTED DIRECT REQUEST');return;}if(guard&&active&&req.url==='/_cac/status'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(status()));return;}rejected++;res.writeHead(503);res.end('Local fixture denies upstream traffic');});
 s.on('connect',(_req,socket)=>{rejected++;socket.end('HTTP/1.1 503 Local fixture denies upstream traffic\r\nConnection: close\r\n\r\n');});
 s.on('connection',socket=>{sockets.add(socket);socket.on('error',()=>{});socket.once('close',()=>sockets.delete(socket));});return s;
}
const guardServer=server(true),upstream=server();
const listen=s=>new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',resolve);});
async function stopChild(){if(loginFlow&&active){try{const b=browser.status(active);if(b.canClose){browser.close(active);await new Promise(r=>setTimeout(r,1200));}}catch{}}if(!child)return;const old=child;child=null;try{process.kill(-old.pid,'SIGTERM');}catch{}await new Promise(resolve=>{if(old.exitCode!==null||old.signalCode)return resolve();const timer=setTimeout(resolve,3000);old.once('exit',()=>{clearTimeout(timer);resolve();});});if(old.exitCode===null&&!old.signalCode){try{process.kill(-old.pid,'SIGKILL');}catch{}}}
async function session(timezone,index){
 const expectedOffsetMinutes={'America/Los_Angeles':420,'America/New_York':240,'Asia/Taipei':-480,'Asia/Tokyo':-540}[timezone];
 const folder=path.join(temp,'s'+index);fs.mkdirSync(folder,{mode:0o700});process.env.CAC_HOME=path.join(folder,'c');
 const binary=vscode.auditSource(source).binary,country=timezone==='Asia/Taipei'?'TW':timezone==='Asia/Tokyo'?'JP':'US';
 let c=cfg.create('gui',{binary,expectedNode:'synthetic-reject-only-fixture',expectedCountry:country,guardPort:guardServer.address().port,upstream:'http://127.0.0.1:'+upstream.address().port,controller:{url:'http://127.0.0.1:1'},region:{mode:'exit-ip',language:'en-US'},browser:{engine:'firefox',binary:firefox}});
 const verified=privacy.verify(c,binary);privacy.enable(c,binary);c=cfg.load(c.name);browser.configure(c,firefox,true);c=cfg.load(c.name);active=c;status();
 const record=await region.ensure(c,{status:async()=>status(),request:async host=>({success:true,ip:'203.0.113.21',country_code:country,timezone:host==='ipwho.is'?{id:timezone}:timezone})});
 browser.prepare(c,record);vscode.harden(c,source,true);const {state}=vscode.inspect(c);
 const project=path.join(folder,'CAC-'+timezone.replaceAll('/','-'));fs.mkdirSync(project,{mode:0o700});
 const proof=path.join(folder,'proof.json'),runner=path.join(folder,'runner.cjs'),hostReport=path.join(vscode.base(c),'host-status.json');
 fs.writeFileSync(runner,`'use strict';
const fs=require('node:fs'),vscode=require('vscode');
exports.run=async()=>{try{
 const ext=vscode.extensions.all.find(e=>e.id.toLowerCase()==='anthropic.claude-code');if(!ext)throw Error('Private Claude extension not discovered');
 await ext.activate();await vscode.commands.executeCommand('claude-vscode.editor.open');await vscode.commands.executeCommand('claude-vscode.sidebar.open');
 let report;const deadline=Date.now()+25000;while(Date.now()<deadline){try{report=JSON.parse(fs.readFileSync(${JSON.stringify(hostReport)},'utf8'));}catch{}if(report?.activated&&report.observations?.webviewCsp&&report.webviewProtection?.webRTCDisabled)break;await new Promise(r=>setTimeout(r,100));}
 if(!report?.activated||!report.observations?.webviewCsp||!report.webviewProtection?.webRTCDisabled)throw Error('Real Claude panel renderer protection proof was not observed');
 const reads={timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,locale:Intl.DateTimeFormat().resolvedOptions().locale,language:globalThis.navigator?.language,languages:globalThis.navigator?.languages,TZ:process.env.TZ};
 const fixture=vscode.window.createWebviewPanel('cac-region-readings','CAC local Chromium region check',vscode.ViewColumn.Beside,{enableScripts:true,retainContextWhenHidden:true});
 let webviewReads;try{
 webviewReads=await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>{listener.dispose();reject(Error('Actual Chromium region fixture did not report reads'));},15000);
  const listener=fixture.webview.onDidReceiveMessage(message=>{if(message?.kind!=='cac-region-local-readings')return;clearTimeout(timer);listener.dispose();resolve(message);});
  const script="(async()=>{const api=acquireVsCodeApi();try{const options=Intl.DateTimeFormat().resolvedOptions();const rtcNames=Object.getOwnPropertyNames(globalThis).filter(name=>/^RTC/.test(name)).concat(['RTCPeerConnection','webkitRTCPeerConnection','mozRTCPeerConnection']);const webRTCDisabled=rtcNames.every(name=>globalThis[name]===undefined);let networkBlocked=false;try{await fetch('http://127.0.0.1:${guardServer.address().port}/cccare-panel-network-canary',{cache:'no-store'});}catch{networkBlocked=true;}const permission=await navigator.permissions.query({name:'geolocation'});const location=await new Promise(resolve=>{let settled=false;const finish=value=>{if(!settled){settled=true;resolve(value)}};const timer=setTimeout(()=>finish({state:'timeout'}),2000);navigator.geolocation.getCurrentPosition(()=>{clearTimeout(timer);finish({state:'unexpected-success'})},error=>{clearTimeout(timer);finish({state:'denied',code:error.code})});});api.postMessage({kind:'cac-region-local-readings',timezone:options.timeZone,locale:options.locale,language:navigator.language,languages:[...navigator.languages],dateOffsetMinutes:new Date('2026-07-15T12:00:00Z').getTimezoneOffset(),dateString:new Date('2026-07-15T12:00:00Z').toString(),webRTCDisabled,networkBlocked,permission:permission.state,location});}catch(e){api.postMessage({kind:'cac-region-local-readings',error:String(e)})}})();";
  const html='<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src \\'none\\'; script-src \\'nonce-cacregionfixture\\';"><title>Local region fixture</title></head><body><p>Local region fixture. No external content.</p><script nonce="cacregionfixture">'+script+'</script></body></html>';
  const production=require(${JSON.stringify(path.join(core,'runtime/vscode-facade.cjs'))});
  fixture.webview.html=production.hardenHtml(html,fixture.webview.cspSource,JSON.parse(process.env.CAC_REGION_JSON));
 });}finally{fixture.dispose();}
 const webviewPassed=!webviewReads.error&&webviewReads.webRTCDisabled===true&&webviewReads.networkBlocked===true&&webviewReads.timezone===${JSON.stringify(timezone)}&&webviewReads.dateOffsetMinutes===${expectedOffsetMinutes}&&webviewReads.locale==='en-US'&&webviewReads.language==='en-US'&&JSON.stringify(webviewReads.languages)===JSON.stringify(['en-US','en'])&&webviewReads.permission==='denied'&&webviewReads.location?.state==='denied'&&webviewReads.location?.code===1;
 const passed=report.webviewProtection?.webRTCDisabled===true&&report.webviewProtection?.vendorBridgeAcquired===true&&Object.values(report.selfTests).every(v=>v===true)&&reads.timezone===${JSON.stringify(timezone)}&&reads.locale==='en-US'&&report.region?.timezone===${JSON.stringify(timezone)}&&webviewPassed;
 fs.writeFileSync(${JSON.stringify(proof)},JSON.stringify({passed,editorVersion:vscode.version,extensionActive:ext.isActive,hostActivated:report.activated,hostSelfTests:report.selfTests,hostRegion:report.region,hostReads:reads,observations:report.observations,realPanelCreated:true,vendorPanelBootstrapMeasured:true,vendorPanelProtection:report.webviewProtection,protectedHTMLAssigned:true,vendorRendered:false,webviewRegionJSMeasured:true,webviewFixture:'separate-disposable-Chromium-webview-using-production-hardenHtml',webviewReads,webviewPassed,vendorDOMRead:false,authenticatedRequestsTested:false}));
 await new Promise(r=>setTimeout(r,${loginFlow?35000:5000}+${hold}));if(!passed)throw Error('Extension host region readings did not match');
 }catch(e){if(!fs.existsSync(${JSON.stringify(proof)}))fs.writeFileSync(${JSON.stringify(proof)},JSON.stringify({passed:false,error:String(e?.stack||e)}));throw e;}};\n`,{mode:0o600});
 const environment=require(core+'/runtime/launch.cjs').environment(c,{HOME:folder,TMPDIR:folder,PATH:process.env.PATH,CAC_HOME:cfg.home(),DISABLE_TELEMETRY:'1',DISABLE_ERROR_REPORTING:'1',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',DO_NOT_TRACK:'1'});
 Object.assign(environment,{CAC_VSCODE_BUILD:state.id,CAC_VSCODE_USER_DATA:state.userData});
 // The loopback debugger is used only by this empty-profile GUI fixture.
 const args=['--remote-debugging-port='+debugPort,'--remote-debugging-address=127.0.0.1','--locale','en-US','--deny-permission-prompts',...vscode.openArguments(state,[project]),'--extensionDevelopmentPath='+state.root,'--extensionTestsPath='+runner,'--skip-welcome','--skip-release-notes','--disable-updates',...require('./vscode-ui-policy.cjs').credentialFlags(),'--proxy-server=http://127.0.0.1:'+c.guardPort,'--disable-quic','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost'];
 child=spawn(editor,args,{cwd:project,env:environment,stdio:['ignore','pipe','pipe'],detached:true});child.stderr.resume();child.stdout.resume();
 panelObserver=await require('./vscode-panel-observer.cjs').start(debugPort);
 const panelDeadline=Date.now()+25000;while(Date.now()<panelDeadline){panelDOM=await panelObserver.scan();if(panelDOM.some(r=>r.sidebar&&r.children>0)&&panelDOM.some(r=>!r.sidebar&&r.children>0))break;await new Promise(r=>setTimeout(r,100));}
 if(loginFlow){
  let clicked;const clickDeadline=Date.now()+20000;while(Date.now()<clickDeadline){clicked=await panelObserver.loginState(true);if(clicked?.clicked)break;await new Promise(r=>setTimeout(r,200));}if(!clicked?.clicked)throw Error('Disposable sidebar subscription login button could not be clicked: '+JSON.stringify(clicked));
  const deadline=Date.now()+25000;let observation,host;
  while(Date.now()<deadline){observation=await panelObserver.loginState();try{host=cfg.readJSON(hostReport);}catch{}
   if(observation?.backendExited||observation?.accountUnavailable)break;
   if(observation?.oauthURLShown&&host?.observations?.dedicatedBrowserLaunch>0)break;
   await new Promise(r=>setTimeout(r,200));
  }
  const b=browser.status(c);loginFlowProof={clickedActualSubscriptionButton:true,accountUnavailable:observation?.accountUnavailable===true,privacyStartupFailed:observation?.privacyStartupFailed===true,backendExited:observation?.backendExited===true,oauthURLShown:observation?.oauthURLShown===true,dedicatedFirefoxOpened:host?.observations?.dedicatedBrowserLaunch>0&&b.state==='running'&&b.canClose===true,realBrowserDefaultUsed:false,realOAuthCompleted:false,scope:'actual-vendor-sidebar-to-native-backend-to-owned-Firefox-with-rejecting-proxy'};
  if(loginFlowProof.accountUnavailable||loginFlowProof.backendExited||!loginFlowProof.oauthURLShown||!loginFlowProof.dedicatedFirefoxOpened)throw Error('Subscription login fixture failed: '+JSON.stringify(loginFlowProof));
 }
 panelObserver.close();panelObserver=null;
 let announced=false;const timer=setInterval(()=>{if(!announced&&fs.existsSync(proof)){announced=true;process.stderr.write('CAC region GUI proof ready: '+timezone+'; pid '+child?.pid+'; window '+path.basename(project)+'; hold '+hold+' ms\n');}},100);
 try{await new Promise((resolve,reject)=>{const timeout=setTimeout(resolve,40000+hold);child.once('error',e=>{clearTimeout(timeout);reject(e);});child.once('exit',()=>{clearTimeout(timeout);resolve();});});}finally{clearInterval(timer);await stopChild();}
 if(!panelDOM.some(r=>r.sidebar&&r.children>0)||!panelDOM.some(r=>!r.sidebar&&r.children>0)||panelDOM.some(r=>r.placeholder||!r.protected))throw Error('Actual sidebar/editor did not clear the protection placeholder after rendering: '+JSON.stringify(panelDOM));
 if(!fs.existsSync(proof))throw Error('No real VSCode proof; raw host output is intentionally not logged');const output=cfg.readJSON(proof);if(!output.passed)throw Error(output.error||'Real host region test failed');
 vscode.inspect(c);const editorSettings=require(core+'/runtime/deploy.cjs').json(fs.readFileSync(path.join(state.userData,'User/settings.json'),'utf8'));output.settingsReinspectedAfterEditorStartup=true;output.extensionAutoUpdateAfterStartup=editorSettings['extensions.autoUpdate'];
 return {...output,...(loginFlow?{loginFlow:loginFlowProof}:{}),vendorDOMRead:true,vendorRendered:true,panelDOM,pendingPlaceholderCleared:true,actualSidebarAndEditorRendered:true,expectedTimezone:timezone,expectedLanguage:'en-US',extensionVersion:state.version,binaryHelpSelfTests:verified.selfTests,extensionImplementationHash:vscode.implementationHash(),privacyHookHash:privacy.hookHash(),regionBinding:region.bindingHash(record)};
}
async function main(){
 for(const executable of [editor,firefox])fs.accessSync(executable,fs.constants.X_OK);await Promise.all([listen(guardServer),listen(upstream)]);await new Promise((ok,no)=>{debugServer.once('error',no);debugServer.listen(0,'127.0.0.1',ok);});debugPort=debugServer.address().port;await new Promise(r=>debugServer.close(r));heartbeat=setInterval(()=>{if(active)status();},1000);
 const results=[];for(let i=0;i<zones.length;i++)results.push(await session(zones[i],i));
 return {passed:results.every(r=>r.passed)&&canaryHits===0,directPanelCanaryHits:canaryHits,testedAt:new Date().toISOString(),fixture:'real-vscode-private-extension-synthetic-guard-region-reject-proxy',results,rejectedProxyRequests:rejected,syntheticGuardStatus:true,syntheticGeoIPProviders:true,liveExitIPTested:false,liveGeoIPTested:false,vendorDOMRead:true,vendorDOMScope:'empty-profile-sidebar-and-editor-structural-readings-only',actualSidebarAndEditorRendered:results.every(r=>r.actualSidebarAndEditorRendered),pendingPlaceholderCleared:results.every(r=>r.pendingPlaceholderCleared),webviewRegionJSMeasured:results.every(r=>r.webviewRegionJSMeasured===true),webviewMeasurementsScope:'separate-disposable-Chromium-fixture-using-production-hardenHtml-not-vendor-DOM',loginInitiatedInEmptyFixture:loginFlow,network:'rejecting-HTTP-proxy-not-OS-isolation',electronSandboxDisabled:false,mockKeychainForDisposableFixture:process.platform==='darwin',credentialStoreUnderTest:false,credentialsImported:false,loginAttempted:false,authenticatedOAuthTested:false,wholeEditorIsolated:false};
}
main().catch(e=>({passed:false,testedAt:new Date().toISOString(),error:String(e.stack||e).replaceAll(temp,'<temporary-directory>'),syntheticGuardStatus:true,syntheticGeoIPProviders:true,loginAttempted:false,authenticatedOAuthTested:false})).then(async result=>{clearInterval(heartbeat);panelObserver?.close();await stopChild();active=null;for(const socket of sockets)socket.destroy();await Promise.all([guardServer,upstream].map(s=>s.listening?new Promise(resolve=>s.close(resolve)):Promise.resolve()));if(previous===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=previous;fs.rmSync(temp,{recursive:true,force:true});process.stdout.write(JSON.stringify(result,null,2)+'\n');if(!result.passed)process.exitCode=1;});
