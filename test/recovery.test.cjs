'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const cfg=require('../runtime/config.cjs'),deploy=require('../runtime/deploy.cjs'),maintenance=require('../runtime/desktop-maintenance.cjs'),workflow=require('../runtime/desktop-workflow.cjs');
async function fixture(fn) {
 const old=process.env.CAC_HOME;const root=fs.mkdtempSync(path.join(os.tmpdir(),'cac-recovery-'));process.env.CAC_HOME=root;
 try {const c=cfg.create('test',{expectedNode:'fixture',expectedCountry:'US'});await fn(root,c);}
 finally {if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(root,{recursive:true,force:true});}
}
function deadPid() {for(let pid=999999;pid>900000;pid--){try{process.kill(pid,0);}catch(e){if(e.code==='ESRCH')return pid;}}throw Error('No dead PID for fixture');}
test('interrupted deployment recovery reads actual hashes, including a write before progress was saved',()=>fixture((root,c)=>{
 const a=path.join(root,'file-a'),b=path.join(root,'file-b');fs.writeFileSync(a,'before');
 const operations=[deploy.target(a,'after'),deploy.target(b,'created')];fs.writeFileSync(a,'after');
 const id='12345678-1234abcd';cfg.writeJSON(path.join(root,'deployments',id+'.json'),{schema:1,id,environment:c.name,state:'applying',ownerPid:deadPid(),operations,applied:[]});
 fs.writeFileSync(path.join(root,'deployment.lock'),String(deadPid()));
 assert.equal(deploy.recover(id).changes.length,1);assert.equal(fs.readFileSync(a,'utf8'),'after');
 assert.equal(deploy.recover(id,true).state,'recovered');assert.equal(fs.readFileSync(a,'utf8'),'before');assert.equal(fs.existsSync(b),false);assert.equal(fs.existsSync(path.join(root,'deployment.lock')),false);
}));
test('interrupted recovery refuses external changes before writing any file or discarding a live lock',()=>fixture((root,c)=>{
 const a=path.join(root,'a'),b=path.join(root,'b');fs.writeFileSync(a,'original');fs.writeFileSync(b,'original');
 const operations=[deploy.target(a,'cac'),deploy.target(b,'cac')];fs.writeFileSync(a,'external');fs.writeFileSync(b,'cac');
 const id='12345678-2234abcd';const record={schema:1,id,environment:c.name,state:'rollback-applying',ownerPid:deadPid(),operations};cfg.writeJSON(path.join(root,'deployments',id+'.json'),record);
 assert.throws(()=>deploy.recover(id,true),/outside/);assert.equal(fs.readFileSync(b,'utf8'),'cac');
 fs.writeFileSync(a,'cac');fs.writeFileSync(path.join(root,'deployment.lock'),String(process.pid));
 assert.throws(()=>deploy.recover(id,true),/still running/);assert.equal(fs.readFileSync(a,'utf8'),'cac');
}));
test('maintenance simulates reverse profile changes and retains account and identity files',()=>fixture((root,c)=>{
 const file=path.join(cfg.envDir(c.name),'managed.json');const first={...c,binary:'/first/claude'},second={...first,binary:'/second/claude'};
 const apply=value=>deploy.apply({schema:1,environment:c.name,operations:[deploy.target(file,JSON.stringify(value,null,2)+'\n','profile')]});
 apply(first);apply(second);
 const account=path.join(c.configDir,'credentials');fs.writeFileSync(account,'fixture-account');const uuid=fs.readFileSync(path.join(cfg.envDir(c.name),'uuid'),'utf8');
 const plan=maintenance.plan(c.name);assert.equal(plan.actions.length,2);
 assert.equal(maintenance.apply(plan).state,'removed');assert.equal(cfg.load(c.name).binary,c.binary);assert.equal(fs.readFileSync(account,'utf8'),'fixture-account');assert.equal(fs.readFileSync(path.join(cfg.envDir(c.name),'uuid'),'utf8'),uuid);
}));
test('maintenance rejects a changed plan before restoring anything',()=>fixture((root,c)=>{
 const file=path.join(root,'owned');fs.writeFileSync(file,'before');deploy.apply({schema:1,environment:c.name,operations:[deploy.target(file,'after')]});
 const plan=maintenance.plan(c.name);fs.writeFileSync(file,'external');assert.throws(()=>maintenance.apply(plan),/changed/);assert.equal(fs.readFileSync(file,'utf8'),'external');
}));
test('workflow commits each result and never replays completed work',()=>fixture(async(root,c)=>{
 const id='12345678-3234abcd';const file=path.join(root,'workflows',id+'.json');cfg.writeJSON(file,{schema:1,id,environment:c.name,state:'pending',index:0,steps:[{label:'first',args:['fixture']},{label:'second',args:['fixture']}],createdAt:new Date().toISOString()});
 let calls=0;const executor=async()=>{calls++;return {code:0,output:'done'};};
 let result=await workflow.next(id,executor);assert.equal(result.next,1);assert.equal(result.state,'pending');
 result=await workflow.next(id,executor);assert.equal(result.state,'completed');assert.equal(calls,2);assert.equal(result.preparedProfileHash,cfg.fingerprint(cfg.load(c.name)));
 await assert.rejects(workflow.next(id,executor),/resume/);assert.equal(calls,2);
}));
test('workflow failure and live owner are not silently treated as completion',()=>fixture(async(root,c)=>{
 const id='12345678-4234abcd';const file=path.join(root,'workflows',id+'.json');const record={schema:1,id,environment:c.name,state:'pending',index:0,steps:[{label:'step',args:['fixture']}]};cfg.writeJSON(file,record);
 const failed=await workflow.next(id,async()=>({code:1,output:'https://example.com/oauth?code=fixture-secret'}));
 assert.equal(failed.state,'failed');assert.equal(failed.next,0);assert.equal(JSON.stringify(cfg.readJSON(file)).includes('fixture-secret'),false);
 cfg.writeJSON(file,{...record,state:'running',ownerPid:process.pid});assert.throws(()=>workflow.resume(id),/still running/);assert.throws(()=>workflow.abandon(id),/still running/);
}));
