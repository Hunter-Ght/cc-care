'use strict';
// Non-secret GUI paths, scoped to one profile. Never borrow another profile's
// script, policy or extension when switching the desktop selection.
const fs=require('node:fs'),path=require('node:path'),cfg=require('./config.cjs');
const keys=['extension','script','policy'];
function read(n) {
 const file=path.join(cfg.envDir(n),'desktop-settings.json');
 let value={};
 if(fs.existsSync(file))value=cfg.readJSON(file);
 else {
  const dir=path.join(cfg.home(),'workflows');
  if(fs.existsSync(dir))for(const name of fs.readdirSync(dir).filter(f=>/^\d+-[a-f0-9]{8}\.json$/.test(f)).sort().reverse()) {
   const j=cfg.readJSON(path.join(dir,name));if(j.environment===n){value=j.input||{};break;}
  }
 }
 return Object.fromEntries(keys.map(k=>[k,typeof value[k]==='string'&&(!value[k]||path.isAbsolute(value[k]))?value[k]:'']));
}
function save(n,input) {
 const value={...read(n)};
 for(const k of keys)if(Object.hasOwn(input,k)) {
  if(typeof input[k]!=='string'||(input[k]&&!path.isAbsolute(input[k]))||/[\0\r\n]/.test(input[k]))throw Error('Desktop settings require absolute local paths');
  value[k]=input[k];
 }
 cfg.writeJSON(path.join(cfg.envDir(n),'desktop-settings.json'),value);
}
// Upstream, Guard and DNS ports for a new private connection (environment or tool exit).
// Every saved profile's ports count, whatever its mode: private-engine preview refuses any
// overlap with another profile, so skipping non-guarded ones produced a draft that could
// never be saved (2026-11-25: an isolated profile on 17902 blocked a second independent environment).
function freePorts(profiles=cfg.profiles(),start=17899){
 const used=new Set(profiles.flatMap(c=>{let up=null;try{up=Number(new URL(c.upstream).port);}catch{}return [c.guardPort,up,c.engine?.dnsPort,c.engine?.devAcceleration?.port].filter(Number.isInteger);}));
 let port=start;while(port<65533&&[port,port+1,port+2].some(p=>used.has(p)))port+=3;
 if(port>=65533)throw Error('No unused profile port pair');
 return port;
}
function draft(n) {
 cfg.name(n);const profiles=cfg.profiles();if(profiles.some(c=>c.name===n))throw Error('Configuration already exists; select it instead');
 const environments=require('./environments.cjs');environments.assertUsable(n);
 const port=freePorts(profiles);
 const claudeBackend=(()=>{try{return require('./strict-container.cjs').backend(n);}catch{return 'native';}})();
 return {env:n,label:environments.label(n),claudeBackend,proxyClient:'',controllerURL:'',node:'',country:'',socket:'',secret:'',upstream:`http://127.0.0.1:${port}`,port:String(port+1),binary:'',firefox:'',extension:'',script:'',policy:''};
}
module.exports={read,save,draft,freePorts};
