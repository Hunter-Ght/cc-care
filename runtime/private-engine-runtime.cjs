'use strict';
// Explicit preparation only. Never adopt changed binaries during Guard checks.
const fs=require('node:fs'),path=require('node:path'),cfg=require('./config.cjs');
function prepare(n,deps={}){
 return require('./environment-sessions.cjs').withLock(()=>{
  const c=cfg.load(n),engine=require('./private-engine.cjs');
  if(!c.engine)return {environment:n,changed:false};
  engine.assertSource(c);
  // Source-only development has no distributed engine to adopt. Private node
  // plans there keep their explicitly supplied executable.
  if(!deps.candidate&&!fs.existsSync(path.resolve(__dirname,'..','engine')))return {environment:n,changed:false,sourceCheckout:true};
  const candidate=deps.candidate?deps.candidate():(()=>{
   const trusted=engine.bundled(),root=require('./release.cjs').materialize();
   return {...trusted,executable:path.join(root,'engine',path.basename(trusted.executable))};
  })();
  if(!candidate||!path.isAbsolute(candidate.executable||'')||!/^[a-f0-9]{64}$/.test(candidate.sha256||''))throw Error('内置代理引擎无法校验，请重新安装完整的 CC Care');
  const nextEngine={...c.engine,executable:candidate.executable,executableHash:candidate.sha256};delete nextEngine.accessPolicy;if(candidate.accessPolicy)nextEngine.accessPolicy=candidate.accessPolicy;
  const next=cfg.validate({...c,engine:nextEngine});
  engine.assertExecutable(next);
  if(c.engine.executable===next.engine.executable&&c.engine.executableHash===next.engine.executableHash&&c.engine.accessPolicy===next.engine.accessPolicy)return {environment:n,changed:false};
  const envSessions=require('./environment-sessions.cjs');
  const sessions=(deps.sessions||envSessions.inspect)(n);
  // Claude CLI and container sessions only reach the network through Guard (same fixed final exit,
  // country and guardPort here), so they pause fail-closed while Guard restarts; editors, browsers,
  // Guard, private-engine and unknown sessions still block.
  if(envSessions.hasNonCliBlocker(sessions,{allowContainerSessions:true}))throw Error('请先停止后台保护，并退出仍在运行的专用窗口，再重新准备内置代理（仍在运行：'+envSessions.nonCliBlockerReasons(sessions,{allowContainerSessions:true})+'）');
  const deploy=require('./deploy.cjs'),op=deploy.target(path.join(cfg.envDir(n),'managed.json'),JSON.stringify(next,null,2)+'\n','profile');
  const result=deploy.apply({schema:1,environment:n,operations:[op]});
  return {...result,environment:n,changed:true,preservesIdentity:true,preservesNode:true,requiresReprepare:true};
 });
}
async function prepareForDesktop(n,deps={}){
 await require('./strict-container.cjs').reconcileEmbeddedSessions(n,deps);
 return prepare(n,deps);
}
module.exports={prepare,prepareForDesktop};
