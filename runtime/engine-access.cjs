'use strict';
// Backend-only, per-start credentials. These never enter managed.json, URLs,
// argv, persisted/client proxy URLs, environment variables or diagnostics.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cfg=require('./config.cjs');
const POLICY='private-v1',file=c=>path.join(cfg.envDir(c.name),'private-engine','access.json');
const enabled=c=>c.engine?.accessPolicy===POLICY;
function safeDirectory(c){
 const dir=path.dirname(file(c)),d=fs.lstatSync(dir);
 if(!d.isDirectory()||d.isSymbolicLink()||(require('./platform/posix.cjs').mode(d)&0o077)||(process.getuid&&d.uid!==require('./platform/posix.cjs').uid()))throw Error('内核授权目录权限异常');
}
function safeRead(c){
 safeDirectory(c);
 const fd=fs.openSync(file(c),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const s=fs.fstatSync(fd);if(!s.isFile()||s.nlink!==1||(require('./platform/posix.cjs').mode(s)&0o077)||s.size>4096||(process.getuid&&s.uid!==require('./platform/posix.cjs').uid()))throw Error();const bytes=fs.readFileSync(fd);return {bytes,value:JSON.parse(bytes)};}catch{throw Error('内核授权记录无法安全读取');}finally{fs.closeSync(fd);}
}
function valid(r){return r?.schema===1&&r.policy===POLICY&&typeof r.environment==='string'&&/^[a-f0-9]{64}$/.test(r.profileHash)&&/^[a-f0-9]{64}$/.test(r.executableHash)&&/^cccare-private-[a-f0-9]{64}$/.test(r.control)&&/^[a-f0-9]{64}$/.test(r.proxy);}
function read(c){
 if(!enabled(c))return null;
 const {value:r}=safeRead(c);
 if(!valid(r)||r.environment!==c.name||r.profileHash!==cfg.fingerprint(c)||r.executableHash!==c.engine.executableHash)throw Error('内核授权与当前环境不匹配，请停止保护后重新启动');
 return r;
}
function begin(c){
 if(!enabled(c))return;
 safeDirectory(c);
 // Startup already owns engine.lock and has refused existing process/socket records.
 if(fs.existsSync(file(c))){const {value:r}=safeRead(c);if(!valid(r)||r.environment!==c.name)throw Error('旧内核授权记录异常，已停止');}
 const r={schema:1,policy:POLICY,environment:c.name,profileHash:cfg.fingerprint(c),executableHash:c.engine.executableHash,control:'cccare-private-'+crypto.randomBytes(32).toString('hex'),proxy:crypto.randomBytes(32).toString('hex')};
 cfg.writeJSON(file(c),r);read(c);
}
function controlHeaders(c){const r=read(c);return r?{Authorization:'Bearer '+r.control}:{};}
function proxyCredentials(c){const r=read(c);return r?{username:'cccare-guard',password:r.proxy}:undefined;}
function assertArtifact(c){
 if(!enabled(c))return;
 // assertExecutable has already checked the pinned binary bytes. Do not hash
 // its 54 MB again on every control query; inspect only the adjacent receipt.
 const dir=path.dirname(c.engine.executable),fd=fs.openSync(path.join(dir,'manifest.json'),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const s=fs.fstatSync(fd);if(!s.isFile()||s.nlink!==1||(require('./platform/posix.cjs').mode(s)&0o022)||s.size>16384)throw Error();const m=JSON.parse(fs.readFileSync(fd));
  if(path.join(dir,require('./engine-artifact.cjs').executableName(m))!==c.engine.executable||m.sha256!==c.engine.executableHash||m.accessPolicy!==POLICY)throw Error();
 }catch{throw Error('当前内核不支持已准备的访问授权，请重新准备程序');}finally{fs.closeSync(fd);}
}
module.exports={POLICY,enabled,file,begin,read,controlHeaders,proxyCredentials,assertArtifact};
