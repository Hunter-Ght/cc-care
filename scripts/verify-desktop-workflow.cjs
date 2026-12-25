'use strict';
// Full local setup/preflight in a disposable CAC_HOME, never an active Verge
// script, launchd service, real login, or target-machine acceptance.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict'),{spawnSync}=require('node:child_process');
const [node,extension,firefox]=process.argv.slice(2);
if(![node,extension,firefox].every(p=>p&&path.isAbsolute(p)))throw Error('Pass bundled Node, reviewed extension and Firefox absolute paths');
const home=fs.mkdtempSync('/private/tmp/cac-desktop-e2e-');
const entry=path.join(path.dirname(node),'core','bin','desktop.cjs');
function op(...args) {const r=spawnSync(node,[entry,...args],{env:{...process.env,CAC_HOME:home,NODE_OPTIONS:'',BUN_OPTIONS:''},encoding:'utf8',timeout:90000,maxBuffer:500000});if(r.status!==0)throw Error(r.stderr||'Desktop operation failed');return JSON.parse(r.stdout);}
try {
 const script=path.join(home,'synthetic-verge.js');fs.writeFileSync(script,'function main(config) { return config; }\n');
 const input={env:'e2e',node:'fixture-only',country:'US',socket:'/private/tmp/cac-unconnected-controller.sock',upstream:'http://127.0.0.1:17899',port:'17900',binary:path.join(extension,'resources/native-binary/claude'),extension,script,firefox};
 let state=op('workflow-start',JSON.stringify(input));const id=state.id;
 state=op('workflow-next',id);assert.equal(state.next,1);
 // A new process resumes the journal after a simulated GUI restart.
 assert.equal(op('workflow-list','e2e')[0].next,1);state=op('workflow-resume',id);
 while(state.state==='pending') {state=op('workflow-next',id);if(state.state==='failed')throw Error(state.error);}
 assert.equal(state.state,'completed');assert.equal(fs.readFileSync(script,'utf8'),'function main(config) { return config; }\n');
 const deployments=op('history');assert.ok(deployments.length>=3);
 const planned=op('remove-plan','e2e');assert.ok(planned.actions.length>=3);
 const removed=op('remove-apply',JSON.stringify(planned));assert.equal(removed.preservesAccounts,true);
 assert.equal(fs.existsSync(path.join(home,'envs/e2e/uuid')),true);
 const profile=JSON.parse(fs.readFileSync(path.join(home,'envs/e2e/managed.json')));assert.equal(profile.privacy,undefined);assert.equal(profile.browser,undefined);
 console.log(JSON.stringify({passed:true,completedSteps:state.total,resumedFromDisk:true,reversedDeployments:planned.actions.length,bundledNode:true,browserLaunched:false,firefoxExecutableFixture:firefox==='/usr/bin/true',activeVergeModified:false,systemNetworkModified:false,authenticatedAcceptance:false},null,2));
} finally {fs.rmSync(home,{recursive:true,force:true});}
