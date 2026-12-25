'use strict';
// The Linux Claude of the isolated container, kept outside the image. Only the
// bytes pinned in program-catalog.containerCli are ever stored or mounted: a
// download or an imported file is hashed against the pin before it is published,
// and the stored file is hashed again before it is used. Nothing here runs it.
const fs=require('node:fs'),path=require('node:path'),https=require('node:https'),crypto=require('node:crypto');
const {Transform}=require('node:stream'),{pipeline}=require('node:stream/promises');
const cfg=require('./config.cjs'),io=require('./local-data-fs.cjs'),catalog=require('./program-catalog.cjs');
const posix=require('./platform/posix.cjs');
const TARGET='/usr/local/bin/claude',MAX_BYTES=400*1024*1024,STALE_STAGE=24*3600*1000;
// Read and execute only: the container user has to run the mounted file.
const MODE=0o555;
const table=deps=>deps.containerCli||catalog.containerCli;
const platformKey=(deps={})=>{const a=deps.arch||process.arch;if(a!=='arm64'&&a!=='x64')throw Error('隔离容器不支持这台电脑的处理器架构');return 'linux-'+a;};
const validVersion=v=>{if(typeof v!=='string'||!/^\d{1,3}\.\d{1,3}\.\d{1,4}$/.test(v))throw Error('Claude Code 版本号格式无效');return v;};
const later=(a,b)=>{const x=a.split('.').map(Number),y=b.split('.').map(Number);for(let i=0;i<3;i++)if(x[i]!==y[i])return x[i]>y[i];return false;};
const versions=(deps={})=>Object.keys(table(deps)).sort((a,b)=>later(a,b)?-1:later(b,a)?1:0);
const recommended=(deps={})=>versions(deps)[0];
function pin(version,deps={}){
 const all=table(deps),key=platformKey(deps);validVersion(version);
 const p=Object.hasOwn(all,version)&&Object.hasOwn(all[version],key)?all[version][key]:null;
 if(!p||!/^[a-f0-9]{64}$/.test(p.sha256))throw Error(`Claude Code ${version} 没有适用于这台电脑的已审核 Linux 程序`);
 return p;
}
const base=()=>path.join(path.resolve(cfg.home()),'software','claude-code-linux');
function paths(version,deps={}){const root=path.join(base(),validVersion(version),platformKey(deps));return {base:base(),root,binary:path.join(root,'claude'),receipt:path.join(root,'receipt.json')};}
// The one extra bind a workload may carry. --mount refuses a missing source
// instead of creating a folder; its value is comma separated.
function mountSpec(version,deps={}){const file=paths(version,deps).binary;if(/[,"\r\n]/.test(file))throw Error('CC Care 资料目录路径包含逗号或引号，无法挂载进隔离容器');return `type=bind,src=${file},dst=${TARGET},readonly`;}
function hashFd(fd){const h=crypto.createHash('sha256'),b=Buffer.alloc(1024*1024);let at=0,n;while((n=fs.readSync(fd,b,0,b.length,at))){h.update(b.subarray(0,n));at+=n;if(at>MAX_BYTES)throw Error('Claude 程序文件超过大小限制');}return h.digest('hex');}
const digests=new Map();
const identityOf=s=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');
function verify(version,deps={}){
 const {sha256}=pin(version,deps),p=paths(version,deps),arch=platformKey(deps);
 const missing=()=>Error(`隔离容器的 Claude Code ${version} 程序还没有下载，请先在 CC Care 下载或导入`);
 const damaged=()=>Error(`隔离容器的 Claude Code ${version} 程序校验未通过，没有使用。请在 CC Care 重新下载或导入`);
 let fd;
 try{
  io.safe(p.binary);io.safe(p.receipt);
  const receipt=cfg.readJSON(p.receipt);if(receipt.schema!==1||receipt.version!==version||receipt.arch!==arch||receipt.sha256!==sha256)throw damaged();
  fd=fs.openSync(p.binary,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  const st=fs.fstatSync(fd);if(!st.isFile()||st.nlink!==1||st.uid!==posix.uid()||(posix.mode(st)&0o7777)!==MODE||st.size>MAX_BYTES)throw damaged();
  const before=identityOf(fs.fstatSync(fd,{bigint:true})),key=before+':'+sha256;
  if(!digests.has(key)){
   if(hashFd(fd)!==sha256||identityOf(fs.fstatSync(fd,{bigint:true}))!==before)throw damaged();
   if(digests.size>=8)digests.clear();digests.set(key,true);
  }
  return {version,arch,file:p.binary,sha256};
 }catch(e){if(e.code==='ENOENT')throw missing();throw damaged();}
 finally{if(fd!==undefined)fs.closeSync(fd);}
}
function ready(version,deps={}){try{verify(version,deps);return {ready:true,reason:''};}catch(e){return {ready:false,reason:e.message};}}
// Per-environment pointer. Absent means the recommended reviewed version.
const pointerFile=n=>path.join(cfg.envDir(cfg.name(n)),'strict','claude-version.json');
function pointer(n){
 const file=pointerFile(n),bad=()=>Error('这个环境的容器 Claude 版本记录无法核对，请在 CC Care 重新选择版本');
 try{
  io.safe(file);let st;try{st=fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')return null;throw e;}
  if(!st.isFile()||(posix.mode(st)&0o077)||st.size>4096)throw bad();
  const r=cfg.readJSON(file);if(r.schema!==1)throw bad();return validVersion(r.version);
 }catch{throw bad();}
}
function selected(n,deps={}){const v=(n?pointer(n):null)||recommended(deps);pin(v,deps);return v;}
function status(n=null,deps={}){
 let version=null,reason='',ok=false,explicit=false;
 try{explicit=!!(n&&pointer(n));version=selected(n,deps);({ready:ok,reason}=ready(version,deps));}catch(e){reason=e.message;}
 let arch=null;try{arch=platformKey(deps);}catch{}
 const rows=versions(deps).map(v=>{let available=false;try{pin(v,deps);available=true;}catch{}return {version:v,available,ready:available&&ready(v,deps).ready};});
 return {...(n?{environment:n}:{}),version,arch,ready:ok,reason,explicit,recommended:recommended(deps),versions:rows};
}
function emit(deps,event){if(deps.onProgress)deps.onProgress(event);else process.stderr.write('CC_CARE_CLI_EVENT '+JSON.stringify(event)+'\n');}
const cancelled=()=>Error('容器 Claude 程序下载已取消，可以重新尝试');
function httpsRequest(url,signal){
 const trust=require('./tls-trust.cjs'),verification=trust.options({},{scope:'download',message:'无法读取 Claude 下载所需的系统信任证书；没有跳过 HTTPS 校验'});
 return new Promise((resolve,reject)=>{const r=https.get(url,{...verification,signal,agent:false,headers:{'User-Agent':'CC-Care','Accept-Encoding':'identity'}},resolve);r.once('error',e=>reject(trust.failure(e,'download',new URL(url).hostname)));});
}
// Official release bucket only; a redirect or any other status is refused.
async function fetchOfficial(url,signal,deps){
 const response=await (deps.request||httpsRequest)(url,signal);
 if(response.statusCode!==200){response.destroy();throw Error('Claude 官方下载暂不可用（HTTP '+response.statusCode+'），请重试或改用文件导入');}
 if(String(response.headers['content-encoding']||'identity').toLowerCase()!=='identity'){response.destroy();throw Error('不支持的下载传输格式');}
 return response;
}
async function manifestChecksum(version,key,signal,deps){
 const response=await fetchOfficial(`${require('./versions.cjs').bucket}/${version}/manifest.json`,signal,deps);
 const chunks=[];let total=0;
 for await(const chunk of response){total+=chunk.length;if(total>1024*1024){response.destroy();throw Error('Claude 官方发布清单过大');}chunks.push(Buffer.from(chunk));}
 let value;try{value=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw Error('Claude 官方发布清单无法读取');}
 return value?.platforms?.[key]?.checksum;
}
function sweepStages(){
 let names=[];try{names=fs.readdirSync(base());}catch{return;}
 for(const n of names.filter(n=>/^\.stage-[A-Za-z0-9]{6}$/.test(n)))try{const p=path.join(base(),n),st=fs.lstatSync(p);if(st.isDirectory()&&Date.now()-st.mtimeMs>STALE_STAGE)fs.rmSync(p,{recursive:true,force:true});}catch{}
}
// fill() writes the candidate into a private stage file; it is published only
// when its digest equals the pin, by renaming the whole stage into place.
async function publish(version,deps,fill){
 const {sha256}=pin(version,deps),p=paths(version,deps),arch=platformKey(deps);
 io.mkdir(p.base);sweepStages();
 const stage=fs.mkdtempSync(path.join(p.base,'.stage-'));
 try{
  fs.chmodSync(stage,0o700);const file=path.join(stage,'claude'),digest=await fill(file);
  if(digest!==sha256)throw Error('Claude 程序完整性检查失败，没有保存');
  const fd=fs.openSync(file,'r');try{fs.fchmodSync(fd,MODE);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  cfg.writeJSON(path.join(stage,'receipt.json'),{schema:1,version,arch,sha256});
  (deps.withLock||require('./environment-sessions.cjs').withLock)(()=>{
   if(ready(version,deps).ready)return;
   io.mkdir(path.dirname(p.root));io.safe(p.root);
   // A damaged copy is replaced as a whole; never write into an existing file.
   if(fs.existsSync(p.root))fs.renameSync(p.root,path.join(stage,'damaged'));
   fs.renameSync(stage,p.root);
   fs.rmSync(path.join(p.root,'damaged'),{recursive:true,force:true});
  });
  verify(version,deps);
 }finally{fs.rmSync(stage,{recursive:true,force:true});}
}
const storageLease=deps=>(deps.acquireStorage||require('./storage.cjs').acquire)();
async function download(version,deps={}){
 pin(version,deps);const key=platformKey(deps),done=extra=>({version,arch:key,ready:true,...extra});
 if(ready(version,deps).ready)return done({downloaded:false});
 const release=storageLease(deps),controller=new AbortController(),cancel=()=>controller.abort();
 let terminated=false;const terminate=()=>{terminated=true;cancel();};
 process.once('SIGTERM',terminate);deps.signal?.addEventListener('abort',cancel,{once:true});if(deps.signal?.aborted)cancel();
 try{
  await publish(version,deps,async file=>{
   if(controller.signal.aborted)throw cancelled();
   if(await manifestChecksum(version,key,controller.signal,deps)!==pin(version,deps).sha256)throw Error('官方发布清单的校验值与 CC Care 内置记录不一致，已停止下载');
   const response=await fetchOfficial(`${require('./versions.cjs').bucket}/${version}/${key}/claude`,controller.signal,deps);
   const declared=response.headers['content-length'],total=declared===undefined?null:Number(declared);
   if(total!==null&&(!Number.isSafeInteger(total)||total<=0||total>MAX_BYTES)){response.destroy();throw Error('Claude 程序下载大小不符合要求');}
   const hash=crypto.createHash('sha256');let received=0,last=0;emit(deps,{stage:'download',version,received,total});
   const check=new Transform({transform(chunk,_e,next){received+=chunk.length;if(received>MAX_BYTES)return next(Error('Claude 程序下载超过大小限制'));hash.update(chunk);if(Date.now()-last>150){last=Date.now();emit(deps,{stage:'download',version,received,total});}next(null,chunk);}});
   await pipeline(response,check,fs.createWriteStream(file,{flags:'wx',mode:0o600}),{signal:controller.signal});
   if(total!==null&&received!==total)throw Error('Claude 程序没有下载完整，请重试');
   emit(deps,{stage:'verify',version,received,total});return hash.digest('hex');
  });
  emit(deps,{stage:'ready',version});return done({downloaded:true});
 }catch(e){if(controller.signal.aborted)throw cancelled();throw e;}
 finally{process.removeListener('SIGTERM',terminate);deps.signal?.removeEventListener('abort',cancel);release();if(terminated)process.exitCode=143;}
}
// A file copied from another Mac or downloaded in a browser. Its name and origin
// never matter: the digest decides which pin it is, and an unknown file is
// refused before anything is written.
async function importFile(file,deps={}){
 if(typeof file!=='string'||!path.isAbsolute(file)||file.includes('\0'))throw Error('请选择 Linux 版 Claude 程序文件');
 let fd;try{fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);}catch{throw Error('无法读取所选文件（不支持链接）');}
 try{
  const st=fs.fstatSync(fd);if(!st.isFile()||st.size<1||st.size>MAX_BYTES)throw Error('所选文件不是大小合理的 Claude 程序文件');
  const digest=hashFd(fd);let match=null;
  for(const [version,arches]of Object.entries(table(deps)))for(const [key,p]of Object.entries(arches))if(!match&&p.sha256===digest)match={version,arch:key.slice('linux-'.length)};
  if(!match)throw Error('这个文件不是 CC Care 认识的 Linux 版 Claude Code 程序，已拒绝。请使用官方下载的原始 claude 文件。');
  const local={...deps,arch:match.arch},result={version:match.version,arch:platformKey(local),ready:true,imported:true};
  if(ready(match.version,local).ready)return {...result,imported:false};
  const release=storageLease(deps);
  try{
   emit(deps,{stage:'import',version:match.version});
   await publish(match.version,local,async target=>{
    const hash=crypto.createHash('sha256');
    const check=new Transform({transform(chunk,_e,next){hash.update(chunk);next(null,chunk);}});
    await pipeline(fs.createReadStream(null,{fd,start:0,autoClose:false}),check,fs.createWriteStream(target,{flags:'wx',mode:0o600}));
    return hash.digest('hex');
   });
  }finally{release();}
  emit(deps,{stage:'ready',version:match.version});return result;
 }finally{fs.closeSync(fd);}
}
// Changes only which stored program new containers of this environment mount.
function select(env,version,deps={}){
 const n=cfg.name(env);if(require('./tool-exits.cjs').is(n))throw Error('专用出口不能运行 Claude');
 require('./environments.cjs').assertUsable(n);
 if(!fs.existsSync(cfg.envDir(n)))throw Error('找不到这个环境');
 pin(version,deps);verify(version,deps);
 return (deps.withLock||require('./environment-sessions.cjs').withLock)(()=>{
  let previous=null;try{previous=selected(n,deps);}catch{}
  if(previous!==version&&(deps.sessionStatus||require('./strict-container.cjs').sessionStatus)(n).length)throw Error('请先退出这个环境的所有隔离容器，再更改 Claude 版本');
  io.mkdir(path.dirname(pointerFile(n)));io.write(pointerFile(n),{schema:1,version});
  return {environment:n,version,changed:previous!==version};
 });
}
module.exports={TARGET,MAX_BYTES,platformKey,versions,recommended,pin,paths,mountSpec,verify,ready,selected,status,download,importFile,select};
