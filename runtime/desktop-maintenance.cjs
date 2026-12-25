'use strict';
const fs=require('node:fs'),path=require('node:path');
const cfg=require('./config.cjs'),deploy=require('./deploy.cjs');
function history() {
 const dir=path.join(cfg.home(),'deployments');
 return fs.existsSync(dir)?fs.readdirSync(dir).filter(n=>/^\d+-[a-f0-9]{8}\.json$/.test(n)).sort().reverse().map(n=>cfg.readJSON(path.join(dir,n))):[];
}
function plan(n) {
 const c=cfg.load(n), records=history().filter(r=>r.environment===n);
 if(records.some(r=>['applying','rollback-applying'].includes(r.state)))throw Error('Recover the interrupted deployment before removing integration');
 const virtual=new Map(),actions=[];
 for(const r of records.filter(r=>r.state==='applied')) {
  const updates=deploy.rollbackUpdates(r,p=>virtual.has(p)?virtual.get(p):(fs.existsSync(p)?fs.readFileSync(p,'utf8'):null));
  for(const {op,text} of updates)virtual.set(op.path,text);
  actions.push({id:r.id,hash:cfg.hash(JSON.stringify(r)),changes:updates.map(({op,text})=>({path:op.path,action:text===null?'remove-owned-file':'restore-owned-settings'}))});
 }
 for(const value of virtual.values())if(typeof value==='string')require('./storage.cjs').assertRestorable(value);
 return {schema:1,environment:n,profileHash:cfg.fingerprint(c),actions,guardWillStop:deploy.serviceLoaded(n),preservesAccounts:true,systemNetworkRestored:false,requiresVergeReload:records.some(r=>r.state==='applied'&&r.operations.some(o=>o.kind==='script'))};
}
function apply(expected) {
 if(expected?.schema!==1)throw Error('Preview removal first');
 const fresh=plan(expected.environment);
 if(JSON.stringify(fresh)!==JSON.stringify(expected))throw Error('Removal plan changed since preview; preview again');
 const c=cfg.load(expected.environment);
 require('./vscode.cjs').ensureStopped(c);require('./browser.cjs').ensureStopped(c);
 if(deploy.serviceLoaded(c.name))deploy.service(c,'stop');
 const file=path.join(cfg.envDir(c.name),'maintenance.json');
 const state={schema:1,environment:c.name,action:'remove-integration',state:'running',completed:[],remaining:fresh.actions.map(a=>a.id),startedAt:new Date().toISOString()};cfg.writeJSON(file,state);
 try {
  for(const action of fresh.actions) {deploy.rollback(action.id,{retiredRemoval:true});state.completed.push(action.id);state.remaining.shift();cfg.writeJSON(file,state);}
  state.state='completed';cfg.writeJSON(file,state);
  return {state:'removed',environment:c.name,preservesAccounts:true,preservesRuntimeSnapshots:true,systemNetworkRestored:false,requiresVergeReload:fresh.requiresVergeReload};
 } catch {state.state='needs-review';cfg.writeJSON(file,state);throw Error('Removal stopped; completed rollbacks were saved. Inspect and preview the remaining integration again.');}
}
module.exports={plan,apply,history};
