'use strict';
// Private, read-only source capture. Never replays a whole snapshot onto a client.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process'),YAML=require('./dependencies.cjs')('yaml');
const cfg=require('./config.cjs'),clients=require('./proxy-clients.cjs');
const root=()=>path.join(cfg.home(),'client-snapshots');
function regular(file,base){
 if(!file.startsWith(base+path.sep))throw Error('Snapshot path is outside the selected client');
 for(let p=file;p!==path.dirname(base);p=path.dirname(p))if(fs.existsSync(p)&&fs.lstatSync(p).isSymbolicLink())throw Error('Snapshot refuses symbolic links');
 if(!fs.existsSync(file))return null;
 const s=fs.lstatSync(file);if(!s.isFile()||s.size>32*1024*1024)throw Error('Snapshot file is unsafe or too large');return s;
}
function inventory(row){
 const dirs=row.directories||[];if(dirs.length!==1)throw Error('Cannot uniquely identify the client directory');
 const requested=path.resolve(dirs[0]);if(fs.lstatSync(requested).isSymbolicLink())throw Error('Client directory must not be a symbolic link');const directory=fs.realpathSync(requested);
 const names=new Set(row.id==='party'?['config.yaml','mihomo.yaml','profile.yaml','override.yaml','work/config.yaml','work/cache.db']:['verge.yaml','profiles.yaml','clash-verge.yaml','clash-meta.yaml','cache.db']);
 const registry=row.id==='party'?'profile.yaml':'profiles.yaml',meta=YAML.parse(fs.readFileSync(path.join(directory,registry),'utf8'));
 for(const item of meta.items||[]){const id=item.id||item.uid;if(!/^[A-Za-z0-9_-]{1,128}$/.test(id||''))throw Error('Invalid subscription identity');
  if(row.id==='party')names.add('profiles/'+id+'.yaml');else if(item.file){if(path.basename(item.file)!==item.file)throw Error('Invalid profile file');names.add('profiles/'+item.file);}}
 if(row.id==='party'){
  const ovs=YAML.parse(fs.readFileSync(path.join(directory,'override.yaml'),'utf8'));
  for(const item of ovs.items||[]){if(!/^[A-Za-z0-9_-]{1,128}$/.test(item.id||'')||!['js','yaml'].includes(item.ext))throw Error('Invalid override identity');names.add('override/'+item.id+'.'+item.ext);}
 }
 if(row.runtimeConfigFile){const relative=path.relative(requested,row.runtimeConfigFile);if(relative.startsWith('..')||path.isAbsolute(relative))throw Error('Runtime config is outside client directory');names.add(relative);names.add(path.join(path.dirname(relative),'cache.db'));}
 for(const folder of ['work/proxy_providers','proxy_providers']){const abs=path.join(directory,folder);if(fs.existsSync(abs)){if(fs.lstatSync(abs).isSymbolicLink())throw Error('Provider directory is a symbolic link');for(const n of fs.readdirSync(abs)){if(/^[A-Za-z0-9_.-]+\.ya?ml$/.test(n))names.add(folder+'/'+n);}}}
 if(names.size>512)throw Error('Too many client files for a safe snapshot');
 let bytes=0;const files=[...names].sort().map(relative=>{const file=path.join(directory,relative),s=regular(file,directory);if(!s)return {relative,exists:false};const data=fs.readFileSync(file);bytes+=data.length;if(bytes>128*1024*1024)throw Error('Client snapshot exceeds size limit');return {relative,exists:true,mode:require('./platform/posix.cjs').mode(s)&0o777,bytes:data.length,sha256:cfg.hash(data)};});
 return {client:row.id,directory,appPath:row.appPath,files,bytes};
}
function systemState(){
 const run=(bin,args)=>{try{return cp.execFileSync(bin,args,{encoding:'utf8',timeout:3000,maxBuffer:1024*1024,stdio:['ignore','pipe','pipe']});}catch{return 'unavailable';}};
 return {capturedAt:new Date().toISOString(),proxy:run('/usr/sbin/scutil',['--proxy']),dns:run('/usr/sbin/scutil',['--dns']),route:run('/sbin/route',['-n','get','default']),services:run('/usr/sbin/networksetup',['-listnetworkserviceorder']),network:require('./system-network.cjs').inspect(),modified:false};
}
function create(client,deps={}){
 clients.id(client);const row=(deps.rows||clients.discover()).find(r=>r.id===client);if(!row)throw Error('Client not found');
 const state=inventory(row),id=Date.now()+'-'+crypto.randomBytes(4).toString('hex'),directory=path.join(root(),id);
 fs.mkdirSync(directory,{recursive:true,mode:0o700});fs.chmodSync(directory,0o700);
 try{
  for(const f of state.files)if(f.exists){const file=path.join(state.directory,f.relative);regular(file,state.directory);const bytes=fs.readFileSync(file);if(cfg.hash(bytes)!==f.sha256)throw Error('Client changed during snapshot; retry');cfg.atomic(path.join(directory,f.sha256+'.blob'),bytes);}
  // Recheck the entire inventory: no mixed before/after state during a reload.
  if(JSON.stringify(inventory(row))!==JSON.stringify(state))throw Error('Client changed during snapshot; retry');
  cfg.writeJSON(path.join(directory,'system.json'),(deps.system||systemState)());
  cfg.writeJSON(path.join(directory,'manifest.json'),{schema:1,id,createdAt:new Date().toISOString(),...state});
  return {id,client,files:state.files.filter(f=>f.exists).length,bytes:state.bytes,private:true,networkModified:false,restoreRequiresReviewedDiff:true};
 }catch(e){fs.rmSync(directory,{recursive:true,force:true});throw e;}
}
function manifest(id){if(!/^\d+-[a-f0-9]{8}$/.test(id||''))throw Error('Invalid snapshot identity');const dir=path.join(root(),id),s=fs.lstatSync(dir);if(s.isSymbolicLink()||!s.isDirectory()||(require('./platform/posix.cjs').mode(s)&0o077))throw Error('Snapshot directory permissions are unsafe');const file=path.join(dir,'manifest.json'),st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||(require('./platform/posix.cjs').mode(st)&0o077))throw Error('Snapshot manifest is unsafe');const m=cfg.readJSON(file);if(m.schema!==1||m.id!==id||!Array.isArray(m.files))throw Error('Invalid snapshot manifest');return m;}
function diff(id){const m=manifest(id);return {id,client:m.client,networkModified:false,automaticRestore:false,changes:m.files.flatMap(f=>{const file=path.join(m.directory,f.relative);regular(file,m.directory);const actual=fs.existsSync(file)?cfg.hash(fs.readFileSync(file)):null;return actual===(f.exists?f.sha256:null)?[]:[{file:f.relative,existedAtSnapshot:f.exists,existsNow:actual!==null}];})};}
function history(){return fs.existsSync(root())?fs.readdirSync(root()).filter(n=>/^\d+-[a-f0-9]{8}$/.test(n)).sort().reverse().map(id=>{const m=manifest(id);return {id,client:m.client,createdAt:m.createdAt,files:m.files.filter(f=>f.exists).length,private:true};}):[];}
module.exports={inventory,create,diff,history,systemState};
