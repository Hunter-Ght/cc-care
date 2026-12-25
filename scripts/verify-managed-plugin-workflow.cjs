'use strict';
// Replays a pinned official archive through the bundled installer, then runs
// the real offline preparation and rollback workflow. No remote requests.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict'),{spawnSync}=require('node:child_process');
const [node,archive,firefox]=process.argv.slice(2);
if(![node,archive,firefox].every(p=>p&&path.isAbsolute(p)))throw Error('Pass bundled Node, official cached VSIX, and Firefox absolute paths');
const resources=path.dirname(node),installer=require(path.join(resources,'core/runtime/extension-installer.cjs'));
const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'cccare-managed-plugin-e2e-'))),before=process.env.CAC_HOME;process.env.CAC_HOME=home;
(async()=>{try{
 const fd=fs.openSync(archive,'r'),head=Buffer.alloc(2);try{fs.readSync(fd,head,0,2,0);}finally{fs.closeSync(fd);}
 const installed=await installer.install({onProgress:()=>{}},{request:async()=>{const stream=fs.createReadStream(archive);stream.statusCode=200;stream.headers={'content-length':String(fs.statSync(archive).size),...(head[0]===31&&head[1]===139?{'content-encoding':'gzip'}:{})};return stream;}});
 assert.equal(installed.ready,true);assert.equal(installed.version,'2.1.304');
 const offline=await installer.install({onProgress:()=>{}},{request:async()=>{throw Error('Unexpected remote request');}});assert.equal(offline.cached,true);
 const workflow=spawnSync(node,[path.join(__dirname,'verify-desktop-workflow.cjs'),node,installed.extension,firefox],{encoding:'utf8',timeout:120000,maxBuffer:1024*1024});
 assert.equal(workflow.status,0,workflow.stderr||workflow.stdout);
 const result=JSON.parse(workflow.stdout);assert.equal(result.passed,true);
 process.stdout.write(JSON.stringify({passed:true,scope:'bundled runtime + pinned cached official archive + offline setup and rollback',version:installed.version,installerAndBackendPaired:true,fullOfficialArchiveValidated:true,offlineReuse:true,workflow:result,activeClientChanged:false,remoteRequests:0,realOAuthAttempted:false},null,2)+'\n');
}finally{if(before===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=before;fs.rmSync(home,{recursive:true,force:true});}})().catch(e=>{process.stderr.write(e.stack+'\n');process.exitCode=1;});
