'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const cfg=require('./config.cjs'),io=require('./local-data-fs.cjs');
const pending=c=>path.join(cfg.envDir(c.name),'local-data','pending.json');
function parseBirthMs(text){
 if(typeof text!=='string')return null;
 const s=text.trim();if(!s)return null;
 const m=s.match(/^proc-start:([1-9]\d*):(\d{1,6})$/);
 if(m)return Number(m[1])*1000+Math.floor(Number(m[2])/1000);
 const t=Date.parse(s+' UTC');
 return Number.isFinite(t)?t:null;
}
function sameBirth(a,b){
 if(a===b)return true;
 const aProc=a.startsWith('proc-start:'),bProc=b.startsWith('proc-start:');
 if(aProc===bProc)return false;
 const ma=parseBirthMs(a),mb=parseBirthMs(b);
 return ma!==null&&mb!==null&&Math.abs(ma-mb)<1500;
}
function safeBirth(pid,deps={}){
 const fn=deps.birth||(p=>require('./region.cjs').birth(p));
 try{return fn(pid)||null;}catch{return null;}
}
function parseToken(raw){
 if(typeof raw!=='string'||!raw||raw.length>256)return null;
 const lines=raw.replace(/\r?\n$/,'').split('\n');
 if(lines.length>2||!/^[1-9]\d*$/.test(lines[0]))return null;
 const pid=Number(lines[0]);
 if(!Number.isSafeInteger(pid)||pid<=0)return null;
 const birth=lines.length===2&&lines[1].trim()?lines[1].trim():null;
 return {pid,birth};
}
function isStaleProcess(pid,storedBirth,fileStat,deps={}){
 const kill=deps.kill||((p,sig)=>process.kill(p,sig));
 try{kill(pid,0);}catch(e){
  if(e&&e.code==='ESRCH')return true;
  if(!e||e.code!=='EPERM')throw e;
 }
 const actual=safeBirth(pid,deps);
 if(storedBirth)return Boolean(actual&&!sameBirth(actual,storedBirth));
 const actualMs=parseBirthMs(actual);
 return Boolean(actualMs!==null&&fileStat&&Number.isFinite(fileStat.mtimeMs)&&actualMs>fileStat.mtimeMs+5000);
}
function acquire(c,{recovery=false,shared=false,...deps}={}) {
 const root=cfg.envDir(c.name),file=path.join(root,'data-access.lock');
 io.safe(root);
 if(!recovery&&fs.existsSync(pending(c)))throw Error('Local data operation was interrupted; recover it before opening Claude');
 if(shared){
  if(fs.existsSync(file))throw Error('Local data operation is running; wait before opening Claude');
  const dir=path.join(root,'data-access.readers');
  io.safe(dir);
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const id=process.pid+'-'+crypto.randomBytes(12).toString('hex');
  const stage=path.join(dir,'.stage-'+id),token=path.join(dir,id);
  const birth=safeBirth(process.pid,deps),body=birth?process.pid+'\n'+birth:String(process.pid);
  try{fs.writeFileSync(stage,body,{mode:0o600,flag:'wx'});fs.renameSync(stage,token);}
  finally{try{if(fs.existsSync(stage))fs.unlinkSync(stage);}catch{}}
  if(fs.existsSync(file)||fs.existsSync(pending(c))){try{fs.unlinkSync(token);}catch{}throw Error('Local data operation is running or interrupted; wait or recover it');}
  let released=false;return ()=>{if(!released){released=true;try{fs.unlinkSync(token);}catch(e){if(e.code!=='ENOENT')throw e;}}};
 }
 // The immutable owner filename lets stale reclamation unlink only the old owner.
 // Publish a prepared nonempty directory atomically; empty lock dirs can only be
 // interrupted reclamation/release and cannot belong to a newly acquiring writer.
 if(fs.existsSync(file)){
  io.safe(file);const st=fs.lstatSync(file);
  if(!st.isDirectory())throw Error('Legacy local data lock must be inspected before removal');
  const names=fs.readdirSync(file);
  if(names.length===0){try{fs.rmdirSync(file);}catch(e){if(!['ENOENT','ENOTEMPTY'].includes(e.code))throw e;}}
  else {
  if(names.length!==1||!/^owner-\d+-[a-f0-9]{24}$/.test(names[0]))throw Error('Unverifiable local data lock');
  const owner=path.join(file,names[0]);io.safe(owner);const ost=fs.lstatSync(owner),raw=fs.readFileSync(owner,'utf8'),parsed=parseToken(raw);
  if(!parsed||!names[0].startsWith('owner-'+parsed.pid+'-'))throw Error('Unverifiable local data lock');
  if(!isStaleProcess(parsed.pid,parsed.birth,ost,deps))throw Error('Close Claude or wait for the current local data operation');
  // Competing reclaimers cannot unlink a new owner's differently named file.
  try{if(fs.readFileSync(owner,'utf8')===raw){fs.unlinkSync(owner);fs.rmdirSync(file);}}catch(e){if(!['ENOENT','ENOTEMPTY'].includes(e.code))throw e;}
  }
 }
 const ownerName='owner-'+process.pid+'-'+crypto.randomBytes(12).toString('hex');
 const ownerBirth=safeBirth(process.pid,deps),ownerBody=ownerBirth?process.pid+'\n'+ownerBirth:String(process.pid);
 const stage=path.join(root,'.data-access-'+ownerName);
 fs.mkdirSync(stage,{mode:0o700});
 try{fs.writeFileSync(path.join(stage,ownerName),ownerBody,{flag:'wx',mode:0o600});fs.renameSync(stage,file);}
 catch(e){fs.rmSync(stage,{recursive:true,force:true});throw e;}
 const owner=path.join(file,ownerName);
 const readers=path.join(root,'data-access.readers');
 try {
  if(fs.existsSync(readers)){
   io.safe(readers);
   const now=deps.now?deps.now():Date.now();
   for(const n of fs.readdirSync(readers)){
    const f=path.join(readers,n);
    let st;try{io.safe(f);st=fs.lstatSync(f);}catch(e){if(e.code==='ENOENT')continue;throw e;}
    if(!st.isFile()||st.isSymbolicLink())throw Error('Unverifiable local data reader');
    const stageMatch=n.match(/^\.stage-(\d+)-[a-f0-9]{24}$/);
    if(stageMatch){
     const spid=Number(stageMatch[1]);
     if(!Number.isSafeInteger(spid)||spid<=0||st.size>256)throw Error('Unverifiable local data reader');
     if(!isStaleProcess(spid,null,st,deps))throw Error('Close Claude before changing local data');
     try{fs.unlinkSync(f);}catch(e){if(e.code!=='ENOENT')throw e;}
     continue;
    }
    const tokenMatch=n.match(/^(\d+)-[a-f0-9]{24}$/);
    if(!tokenMatch)throw Error('Unverifiable local data reader');
    const namePid=Number(tokenMatch[1]);
    let raw;try{raw=fs.readFileSync(f,'utf8');}catch(e){if(e.code==='ENOENT')continue;throw e;}
    if(raw===''&&st.size===0){
     if(now-st.mtimeMs>=5000&&isStaleProcess(namePid,null,st,deps)){
      try{if(fs.readFileSync(f,'utf8')==='')fs.unlinkSync(f);}catch(e){if(e.code!=='ENOENT')throw e;}
      continue;
     }
     throw Error('Unverifiable local data reader');
    }
    const parsed=parseToken(raw);
    if(!parsed||parsed.pid!==namePid)throw Error('Unverifiable local data reader');
    if(!isStaleProcess(parsed.pid,parsed.birth,st,deps))throw Error('Close Claude before changing local data');
    try{if(fs.readFileSync(f,'utf8')!==raw)throw Error('Local data reader changed');fs.unlinkSync(f);}catch(e){if(e.code!=='ENOENT')throw e;}
   }
  }
 }catch(e){fs.unlinkSync(owner);fs.rmdirSync(file);throw e;}
 let released=false;return ()=>{if(!released){released=true;if(fs.readFileSync(owner,'utf8')!==ownerBody)throw Error('Local data lock ownership changed');fs.unlinkSync(owner);fs.rmdirSync(file);}};
}
module.exports={acquire,pending,parseBirthMs};
