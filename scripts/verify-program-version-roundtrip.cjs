'use strict';
const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const core=path.resolve(__dirname,'..'),cfg=require(core+'/runtime/config.cjs'),program=require(core+'/runtime/program-versions.cjs'),workflow=require(core+'/runtime/desktop-workflow.cjs'),installer=require(core+'/runtime/extension-installer.cjs');
const temp=fs.mkdtempSync('/private/tmp/cccare-version-roundtrip-');process.env.CAC_HOME=temp;
(async()=>{try{
 const old=process.argv[2],archive=process.argv[3],catalog=require(core+'/runtime/program-catalog.cjs');
 if(![old,archive].every(f=>f&&path.isAbsolute(f)))throw Error('Pass an absolute older reviewed extension directory and the decoded official VSIX, optionally followed by the reviewed target version');
 // Candidates are deliberately never recommended. The in-app reviewer names
 // its exact candidate explicitly; descriptor still requires validated pins.
 const to=process.argv[4]||catalog.recommended;catalog.descriptor(to);
 const oldBinary=path.join(old,'resources/native-binary/claude'),from=cfg.readJSON(path.join(old,'package.json')).version;
 if(from===to)throw Error('The older extension must differ from the recommended version');
 const downloaded=await installer.install({version:to,onProgress:()=>{}},{request:async()=>Object.assign(fs.createReadStream(archive),{statusCode:200,headers:{'content-length':String(fs.statSync(archive).size)}})});assert.equal(downloaded.ready,true);
 const engine=require(core+'/runtime/private-engine.cjs'),source=path.join(temp,'source.json');cfg.writeJSON(source,{proxies:[{name:'offline-fixture',type:'socks5',server:'203.0.113.21',port:1080}]});
 const p=engine.plan({env:'roundtrip',source,node:'offline-fixture',country:'US',interfaceName:engine.interfaces()[0],binary:oldBinary});engine.apply('roundtrip',p.id);
 require(core+'/runtime/desktop-settings.cjs').save('roundtrip',{extension:old,script:'',policy:''});
 const before=cfg.load('roundtrip'),identity=JSON.stringify(require(core+'/runtime/privacy.cjs').identity(before));const marker=path.join(before.configDir,'roundtrip-preserve');cfg.atomic(marker,'synthetic-persisted-data');
 async function prepare(){const c=cfg.load('roundtrip'),input={...require(core+'/runtime/desktop.cjs').profile(c),backend:'private',firefox:'/Applications/Firefox.app/Contents/MacOS/firefox'},first=workflow.start(input);let step=first;for(let i=0;i<first.total;i++){step=await workflow.next(first.id);assert.notEqual(step.state,'failed',step.error);}assert.equal(step.state,'completed');const current=cfg.load('roundtrip');require(core+'/runtime/privacy.cjs').inspect(current,current.binary);require(core+'/runtime/vscode.cjs').inspect(current);return first.total;}
 await prepare();const up=program.plan('roundtrip',{version:to});program.apply('roundtrip',up.id);assert.equal(await prepare(),7);assert.equal(program.status('roundtrip').current.extensionVersion,to);
 const localAccount=require(core+'/runtime/accounts.cjs').observe(cfg.load('roundtrip'));assert.equal(localAccount.loggedIn,false);assert.equal(localAccount.configDirectory,cfg.load('roundtrip').configDir);
 const back=program.plan('roundtrip',{rollback:up.id});program.apply('roundtrip',back.id);assert.equal(await prepare(),7);const current=cfg.load('roundtrip');assert.equal(program.status('roundtrip').current.extensionVersion,from);assert.equal(JSON.stringify(require(core+'/runtime/privacy.cjs').identity(current)),identity);assert.equal(current.expectedNode,before.expectedNode);assert.equal(current.engine.nodeHash,before.engine.nodeHash);assert.equal(fs.readFileSync(marker,'utf8'),'synthetic-persisted-data');
 console.log(JSON.stringify({passed:true,officialDownloadFromLocalVerifiedArchive:true,from,to,rolledBackTo:from,preparationPasses:3,stepsPerPass:7,realNativeOfflineVerification:true,offlineLocalAccountRead:true,realExtensionCopiesVerified:true,identityPreserved:true,routePreserved:true,syntheticUserDataPreserved:true,serviceStarted:false,realAccountsUsed:false,claudeRequestsSent:false,systemNetworkModified:false},null,2));
 }finally{fs.rmSync(temp,{recursive:true,force:true});}})().catch(e=>{console.error(e.stack);process.exitCode=1});
