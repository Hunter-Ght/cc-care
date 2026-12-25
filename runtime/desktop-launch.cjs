'use strict';
const fs=require('node:fs'),path=require('node:path'),cfg=require('./config.cjs');
function prepare(n) {
 const c=cfg.load(n);
 const containerMode=(()=>{try{return require('./strict-container.cjs').backend(c.name)==='container';}catch{return false;}})();
 if(c.engine){require('./private-engine.cjs').assertSource(c);require('./private-engine.cjs').assertExecutable(c);}
 if(c.mode!=='guarded')throw Error('This desktop launcher requires guarded mode');
 require('./connection-safety.cjs').managedEntry(c,{container:containerMode});
 if(!require('./region.cjs').enabled(c))throw Error('Enable exit-IP region protection and reprepare this profile');
 let state=null;
 if(!containerMode){
  ({state}=require('./vscode.cjs').inspect(c));
  if(c.privacy?.mode!=='verified'||!c.binary)throw Error('Prepare Claude device privacy first');
  require('./privacy.cjs').inspect(c,c.binary);require('./browser-handoff.cjs').inspect(c.binary);
 }
 if(!c.browser)throw Error('Configure the dedicated Firefox first');
 require('./browser.cjs').validate(c.browser);fs.accessSync(c.browser.binary,fs.constants.X_OK);
 return {c,state,container:containerMode};
}
async function ready(n,deps={}) {
 const {c}= (deps.prepare||prepare)(n);
 // Fail before loading a KeepAlive job if its fixed source cannot start.
 // This check never downloads, changes the node or renews the review deadline.
 if(c.engine)(deps.assertSource||require('./private-engine.cjs').assertSource)(c);
 const status=deps.status||require('./guard.cjs').status;
 const current=async()=>{try{return await status(c);}catch{return null;}};
 let s=await current();
 if(s?.state==='ready'&&Date.now()<s.expiresAt)return s;
 // A first hop that cannot be reached from the bound interface can never pass;
 // say so now instead of after a 30-second wait for Guard.
 const outer=c.engine?(deps.outerReachable||require('./private-engine.cjs').outerReachable):null;
 if(outer){const hop=await outer(c);if(hop.checked&&!hop.reachable)throw require('./private-engine.cjs').outerUnreachable(c,hop);}
  if(s) {
    // A loaded Guard may be blocked or expired while its service is still
    // healthy.  Starting launchd again does nothing in that case.  Ask the
    // running Guard to perform an explicit fresh check, then keep polling its
    // own result.  Read-only status refreshes still remain read-only.
    const requestCheck=deps.requestCheck||(deps.status?null:require('./guard.cjs').requestCheck);
    if(requestCheck) { try { await requestCheck(c); } catch {} }
  } else {
    (deps.start||((c)=>require('./deploy.cjs').service(c,'start')))(c);
  }
 // Starting launchd is not validation. Wait for fresh evidence; never open the
 // editor on a service-start acknowledgment or a stale cached result.
 // A fresh check can include a complete proxy CONNECT, chain observation and
 // HTTPS probe.  Give the running Guard enough time to finish one bounded
 // attempt before reporting a startup failure.
 for(let i=0;i<30;i++) {
  await (deps.sleep||((ms)=>new Promise(r=>setTimeout(r,ms))))(1000);
  s=await current();if(s?.state==='ready'&&Date.now()<s.expiresAt)return s;
 }
 if(outer){const hop=await outer(c).catch(()=>null);if(hop?.checked&&!hop.reachable)throw require('./private-engine.cjs').outerUnreachable(c,hop);}
 if(!s)throw Error('Guard service startup has no status response; inspect background startup settings and service logs before changing the proxy node');
 const diag=s.nodeDiagnosis||(c.engine?require('./node-diagnose.cjs').read(c):null);
 const diagText=diag?` ${require('./node-diagnose.cjs').formatFailure(diag)}`:'';
 throw Error(`Background protection has no fresh validated route (${s.state}). Latest validation: ${s.reason||'no fresh evidence'}.${diagText} Check the reported failure before changing settings.`);
}
async function open(input,deps={}) {
 cfg.name(input.env);
 if(!path.isAbsolute(input.code||'')||!path.isAbsolute(input.project||''))throw Error('Choose an installed VSCode and a local project folder');
 if(!deps.open){fs.accessSync(input.code,fs.constants.X_OK);if(!fs.statSync(input.project).isDirectory())throw Error('Project folder does not exist');}
 await ready(input.env,deps);
 const c=(deps.load||cfg.load)(input.env);
 const result=await (deps.open||require('./vscode.cjs').open)(c,input.code,[input.project]);
 if(result!==0)throw Error('VSCode did not open successfully');
 return {opened:true,environment:c.name,authenticatedAcceptance:false};
}
module.exports={prepare,ready,open};
