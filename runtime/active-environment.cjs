'use strict';
// Which environments' Guards currently hold admission. Written only by the Guard
// service after it owns its environment lease, removed when that same Guard
// closes. Local hosts read them to choose an environment launcher:
// - active-environments/<env>.json: one record per running Guard. Independent
//   environments (see environment-sessions.cjs) may run side by side, so a host
//   that pins a task to one environment checks that environment's own record.
// - active-environment.json: the most recently claimed environment, kept for
//   hosts that follow "the environment in use" (for example Cindy). When its
//   Guard closes while another Guard still runs, it moves to the newest of them.
//
// These records are hints, not a security boundary: every managed launcher still
// enforces admission and a fresh validated route. A stale record (crashed Guard)
// therefore only makes a follower's launch fail closed.
const fs=require('node:fs'),path=require('node:path');
const cfg=require('./config.cjs'),io=require('./local-data-fs.cjs');

const file=()=>path.join(cfg.home(),'active-environment.json');
const directory=()=>path.join(cfg.home(),'active-environments');
const environmentFile=n=>{cfg.name(n);return path.join(directory(),n+'.json');};

function alive(pid){try{process.kill(pid,0);return true;}catch(e){return e.code==='EPERM';}}

function parse(f){
 io.safe(f);
 let st;try{st=fs.lstatSync(f);}catch(e){if(e.code==='ENOENT')return null;throw e;}
 if(!st.isFile()||(require('./platform/posix.cjs').mode(st)&0o077)||st.size>4096)throw Error('当前环境记录的权限或格式异常');
 const r=JSON.parse(fs.readFileSync(f,'utf8'));
 if(!r||r.schema!==1||!Number.isSafeInteger(r.pid)||r.pid<=0||typeof r.configDir!=='string'||!path.isAbsolute(r.configDir))throw Error('当前环境记录无效');
 cfg.name(r.environment);
 return r;
}

function read(){return parse(file());}

function readEnvironment(n){
 const r=parse(environmentFile(n));
 if(r&&r.environment!==n)throw Error('当前环境记录无效');
 return r;
}

// Unreadable records are reported, never silently dropped: a follower must fail
// closed rather than treat an environment as stopped.
function list(deps={}){
 const dir=directory();io.safe(dir);if(!fs.existsSync(dir))return [];
 const names=fs.readdirSync(dir).filter(n=>/^[a-zA-Z0-9_-]{1,64}\.json$/.test(n));if(names.length>512)throw Error('当前环境记录过多，请先排查');
 const out=[];
 for(const name of names){
  const n=name.slice(0,-5);let r;
  try{r=readEnvironment(n);}catch{out.push({environment:n,state:'invalid'});continue;}
  if(r)out.push({...r,state:(deps.alive||alive)(r.pid)?'active':'stale'});
 }
 return out.sort((a,b)=>String(b.claimedAt||'').localeCompare(String(a.claimedAt||'')));
}

function claim(c,{pid=process.pid,now=()=>new Date()}={}){
 cfg.name(c.name);
 const record={schema:1,environment:c.name,pid,configDir:c.configDir,launcher:path.join(cfg.envDir(c.name),'bin','claude'),claimedAt:now().toISOString()};
 io.mkdir(directory());
 cfg.writeJSON(environmentFile(c.name),record);
 cfg.writeJSON(file(),record);
 return record;
}

// Remove only our own records: another Guard may have claimed after us.
function release(c,{pid=process.pid,alive:isAlive}={}){
 let own=false;
 try{const r=readEnvironment(c.name);if(r&&r.pid===pid){fs.unlinkSync(environmentFile(c.name));own=true;}}catch(e){if(e.code&&e.code!=='ENOENT')throw e;}
 let r;try{r=read();}catch{return own;}
 if(!r||r.environment!==c.name||r.pid!==pid)return own;
 // Hand the legacy record to the newest Guard that is still running, if any.
 let next=null;try{next=list({alive:isAlive}).find(x=>x.state==='active'&&x.environment!==c.name)||null;}catch{next=null;}
 if(next){const {state,...record}=next;cfg.writeJSON(file(),record);}
 else{try{fs.unlinkSync(file());}catch(e){if(e.code!=='ENOENT')throw e;}}
 return true;
}

function status(deps={}){
 const r=read();
 let environments;try{environments=list(deps);}catch{environments=[{environment:'unknown',state:'invalid'}];}
 if(!r)return {environment:null,state:'none',environments};
 const live=(deps.alive||alive)(r.pid);
 return {...r,state:live?'active':'stale',environments};
}

module.exports={file,directory,environmentFile,read,readEnvironment,list,claim,release,status};
