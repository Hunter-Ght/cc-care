'use strict';
// Node-hop certificate decisions for the fixed outer node. Never applies to
// Claude HTTPS, DNS, browsers, Reality, explicit certificate pins, or another
// environment.
//
// Like Clash, a node is verified unless its source declares skip-cert-verify.
// When the core reports that a node's certificate cannot be verified, CC Care
// only records the failure. Trusting the node without verification is the
// user's explicit decision (trust), which can be withdrawn (untrust). Records
// written by the former automatic AnyTLS compatibility stay honored so working
// connections do not break; they are shown as trusted and can be withdrawn.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),cfg=require('./config.cjs');
const consentFile=c=>path.join(cfg.envDir(c.name),'private-engine','certificate-compatibility.json');
const failureFile=c=>path.join(cfg.envDir(c.name),'private-engine','certificate-failure.json');
function outer(c){return require('./private-route.cjs').outer(c);}
// TLS hops whose identity rests on the CA chain. Reality and pinned
// fingerprints authenticate differently, so they are never relaxed here.
function eligible(n){
 if(!n||n.fingerprint||n['reality-opts'])return false;
 if(['anytls','trojan','hysteria2','tuic'].includes(n.type))return true;
 return ['vless','vmess','http','socks5'].includes(n.type)&&n.tls===true;
}
function identity(c,n){return cfg.hash(JSON.stringify({profile:cfg.fingerprint(c),node:n}));}
function readRecord(c,n,file,reasons){
 const f=file(c);if(!fs.existsSync(f))return null;require('./local-data-fs.cjs').safe(f);
 const st=fs.lstatSync(f);if(!st.isFile()||(require('./platform/posix.cjs').mode(st)&0o077)||st.size>8192)throw Error('证书记录无法安全读取');
 const r=cfg.readJSON(f);return r.schema===1&&r.binding===identity(c,n)&&r.node===n.name&&reasons.includes(r.reason)?r:null;
}
// 'certificate-verification-failed' is the former automatic record.
const read=(c,n)=>readRecord(c,n,consentFile,['user-trusted','certificate-verification-failed']);
const failed=(c,n)=>readRecord(c,n,failureFile,['certificate-verification-failed']);
function warning(n){return '证书未验证：'+n.name+'。已按你的选择信任这个节点，不再核实机场服务器身份；最终出口检查和其他保护照常执行。';}
// Persistent notices for every saved hop. A plaintext final behind a transit is
// carried inside the transit's encryption, so it is not reported.
function report(c){
 if(!c.engine)return [];const policy=require('./node-policy.cjs'),first=outer(c),out=[];
 const hops=c.engine.transit?[first,require('./private-engine.cjs').assertSource(c)]:[first];
 for(const n of hops){
  for(const w of policy.warnings(n))if(!(w.code==='plaintext'&&n!==first))out.push(n.name+'：'+w.text);
  if(n===first&&eligible(n)&&n['skip-cert-verify']!==true&&read(c,n))out.push(warning(n));
 }
 return [...new Set(out)];
}
// The decision the user has to make, if any: the fixed node's certificate did
// not verify and it is neither declared unverified nor already trusted.
function pending(c){
 if(!c.engine)return null;const n=outer(c);
 if(!eligible(n)||n['skip-cert-verify']===true||read(c,n)||!failed(c,n))return null;
 return {node:n.name,type:n.type,observedAt:failed(c,n).at};
}
function trusted(c){if(!c.engine)return null;const n=outer(c);const r=eligible(n)?read(c,n):null;return r?{node:n.name,automatic:r.reason==='certificate-verification-failed',at:r.at||null}:null;}
function configure(c,config){const n=outer(c);if(!eligible(n)||!read(c,n))return config;if(c.engine.transit){const p=config.proxies?.find(p=>p.name===n.name);if(!p)throw Error('证书兼容节点与固定中转不一致');p['skip-cert-verify']=true;}else{const p=config['proxy-providers']['cccare-private'];p.override={...p.override,'skip-cert-verify':true};}return config;}
function certificateError(text){return /(?:tls: failed to verify certificate|x509:)/i.test(text)&&/unknown authority|unknown issuer|expired|not yet valid|not valid for|valid for|cannot validate certificate|certificate.*(?:name|hostname)/i.test(text);}
function applies(c,n,line){if(!eligible(n)||n['skip-cert-verify']===true||!certificateError(line)||!/error:.*failed to create session: (?:tls: failed to verify certificate|x509:)/i.test(line))return false;
 // There must be evidence of this fixed adapter. When both hops can fail
 // certificate verification, the log alone cannot identify the hop: never guess.
 const final=require('./private-engine.cjs').assertSource(c);if(c.engine.transit&&eligible(final))return false;
 return line.includes(n.name)||line.includes('failed to create session:');}
function reload(c,configFile){return new Promise((resolve,reject)=>{const body=JSON.stringify({path:configFile});const req=http.request({socketPath:c.controller.socketPath,path:'/configs?force=true',method:'PUT',headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body),...require('./engine-access.cjs').controlHeaders(c)}},res=>{res.resume();res.on('end',()=>res.statusCode===204?resolve():reject(Error('专用代理未接受证书设置')))});req.setTimeout(5000,()=>req.destroy(Error('证书设置重载超时')));req.on('error',reject);req.end(body);});}
// Observation only: record that the fixed node's certificate failed. Nothing
// in the configuration changes until the user decides.
function watcher(c){const n=outer(c);let done=false,closed=false;return {close(){closed=true;},async observe(line){
 if(closed||done||!applies(c,n,line))return false;done=true;
 if(read(c,n)||failed(c,n))return false;
 cfg.writeJSON(failureFile(c),{schema:1,binding:identity(c,n),node:n.name,reason:'certificate-verification-failed',at:new Date().toISOString()});return true;
}};}
// Rewrites the generated configuration and, when the engine runs, reloads it.
// Any failure restores every file it touched.
async function rewrite(c,change,deps={}){
 const pe=require('./private-engine.cjs'),configFile=pe.generatedFile(c),recordFile=path.join(pe.base(c),'process.json'),files=[consentFile(c),failureFile(c),configFile,recordFile],before=files.map(f=>fs.existsSync(f)?fs.readFileSync(f):null);
 let running=true;try{(deps.inspect||pe.inspect)(c);}catch{running=false;}
 try{
  change();
  if(running){const config=require('./dependencies.cjs')('yaml').stringify(pe.configuration(c));cfg.atomic(configFile,config);const record=cfg.readJSON(recordFile);cfg.writeJSON(recordFile,{...record,configHash:cfg.hash(config)});await (deps.reload||reload)(c,configFile);}
  return {running,reloaded:running};
 }catch(error){for(let i=0;i<files.length;i++){if(before[i]===null){if(fs.existsSync(files[i]))fs.unlinkSync(files[i]);}else cfg.atomic(files[i],before[i]);}throw error;}
}
async function trust(c,deps={}){
 const p=pending(c);if(!p)throw Error('这个节点当前没有证书校验失败的记录，无需信任');
 const n=outer(c);
 return {node:n.name,...await rewrite(c,()=>{cfg.writeJSON(consentFile(c),{schema:1,binding:identity(c,n),node:n.name,reason:'user-trusted',at:new Date().toISOString()});if(fs.existsSync(failureFile(c)))fs.unlinkSync(failureFile(c));},deps)};
}
async function untrust(c,deps={}){
 const n=outer(c);if(!eligible(n)||!read(c,n))throw Error('这个节点没有被信任，无需撤销');
 // Without trust the certificate is verified again; restore the failure so
 // the decision is offered again instead of failing silently.
 return {node:n.name,...await rewrite(c,()=>{fs.unlinkSync(consentFile(c));cfg.writeJSON(failureFile(c),{schema:1,binding:identity(c,n),node:n.name,reason:'certificate-verification-failed',at:new Date().toISOString()});},deps)};
}
module.exports={eligible,warning,report,pending,trusted,configure,certificateError,applies,watcher,trust,untrust,reload};
