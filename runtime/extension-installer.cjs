'use strict';
const fs=require('node:fs'),path=require('node:path'),https=require('node:https'),tls=require('node:tls'),zlib=require('node:zlib'),crypto=require('node:crypto'),cp=require('node:child_process');
const {Transform}=require('node:stream'),{pipeline}=require('node:stream/promises'),cfg=require('./config.cjs');
const versions=require('./program-catalog.cjs'),VERSION=versions.recommended,PLATFORM=versions.platform;
const DESCRIPTOR=versions.descriptor(),URL=DESCRIPTOR.source,URLS=DESCRIPTOR.allowedURLs;
const MAX_BYTES=400*1024*1024;
function retryable(message,code='CC_DOWNLOAD_TRANSIENT'){return Object.assign(Error(message),{code});}
// Only public, hash-pinned vendor downloads. One trust source with the other
// CC Care HTTPS requests; the download scope keeps NODE_EXTRA_CA_CERTS out.
function downloadTLSOptions(deps={}){return require('./tls-trust.cjs').options(deps,{scope:'download',message:'无法读取插件下载所需的系统信任证书。请检查 Mac 的证书设置或更新 CC Care；没有绕过 HTTPS 校验。',code:'CC_DOWNLOAD_CA_UNAVAILABLE'});}
const CERTIFICATE_CODES=new Set(['UNABLE_TO_GET_ISSUER_CERT_LOCALLY','UNABLE_TO_GET_ISSUER_CERT','UNABLE_TO_VERIFY_LEAF_SIGNATURE','CERT_HAS_EXPIRED','CERT_NOT_YET_VALID','DEPTH_ZERO_SELF_SIGNED_CERT','SELF_SIGNED_CERT_IN_CHAIN','ERR_TLS_CERT_ALTNAME_INVALID','CERT_REJECTED','CERT_UNTRUSTED']);
function certificateFailure(error){
 if(!CERTIFICATE_CODES.has(error?.code))return error;
 return Object.assign(Error('插件下载的 HTTPS 证书校验未通过（'+error.code+'）。请确认 Mac 日期正确；若当前网络有企业证书、HTTPS 检查或证书链缺失，请联系网络管理员或换可信网络重试下载。这不是下载超时；没有安装文件，也不会跳过证书校验。'),{code:'CC_DOWNLOAD_CERTIFICATE'});
}
function catalog(version=VERSION){const d=versions.descriptor(version);return {...d,title:'Claude Code '+d.version+' · Apple 芯片 Mac',recommended:d.version===VERSION};}
function paths(version=VERSION){versions.descriptor(version);const base=path.join(cfg.home(),'software','claude-code'),root=path.join(base,version+'-'+PLATFORM);return {base,root,extension:path.join(root,'extension'),binary:path.join(root,'extension','resources','native-binary','claude'),receipt:path.join(root,'receipt.json'),lock:path.join(base,version+'-'+PLATFORM+'.lock')};}
function checkedDirectory(dir){const absolute=path.resolve(dir),parts=absolute.split(path.sep);let current=path.parse(absolute).root;for(const part of parts.filter(Boolean)){current=path.join(current,part);try{if(fs.lstatSync(current).isSymbolicLink())throw Error('软件缓存路径不能是符号链接');}catch(e){if(e.code!=='ENOENT')throw e;}}}
function validURL(value,descriptor=DESCRIPTOR){let u;try{u=new globalThis.URL(value);}catch{throw Error('插件下载地址无效');}if(u.protocol!=='https:'||u.username||u.password||u.hash||!descriptor.allowedURLs.includes(u.href))throw Error('插件下载跳转不在已审核的微软官方地址中');return u.href;}
function progress(callback,event){if(callback)callback(event);else process.stderr.write('CC_CARE_EVENT '+JSON.stringify(event)+'\n');}
async function downloadOnce(target,descriptor=DESCRIPTOR,deps={}){
 let current=validURL(deps.startURL||descriptor.source,descriptor),response;
 const controller=new AbortController(),cancel=()=>controller.abort();deps.signal?.addEventListener('abort',cancel,{once:true});if(deps.signal?.aborted)cancel();
 let downloadTrust;
 // Slow headers and long gaps are allowed until explicit cancellation or a real
 // transport error. Do not add an App, request, idle or whole-download timer.
 const request=deps.request||((url,signal)=>{downloadTrust??=downloadTLSOptions();return new Promise((resolve,reject)=>{const r=https.get(url,{...downloadTrust,signal,agent:false,headers:{'User-Agent':'CC-Care','Accept-Encoding':'identity'}},resolve);r.setTimeout(0);r.once('error',reject);});});
 try{
  for(let redirects=0;redirects<=3;redirects++){
   if(controller.signal.aborted)throw Error('插件准备已取消，可以重新尝试');
   let abortWait,abandoned=false;const requested=Promise.resolve().then(()=>request(current,controller.signal));
   // Abort while waiting for headers; dispose even a late provider response.
   requested.then(value=>{if(abandoned)value.destroy();},()=>{});
   try{response=await Promise.race([requested,new Promise((_,reject)=>{
    abortWait=()=>reject(Error('插件准备已取消，可以重新尝试'));controller.signal.addEventListener('abort',abortWait,{once:true});
    if(controller.signal.aborted)abortWait();
   })]);}catch(e){abandoned=true;throw e;}finally{controller.signal.removeEventListener('abort',abortWait);}
   if([301,302,303,307,308].includes(response.statusCode)){const location=response.headers.location;response.destroy();if(redirects===3)throw Error('插件下载跳转次数过多');current=validURL(new globalThis.URL(location,current).href,descriptor);continue;}
   if(response.statusCode!==200){response.destroy();const message='微软插件下载暂不可用（HTTP '+response.statusCode+'），请重试';throw [408,429,500,502,503,504].includes(response.statusCode)?retryable(message):Error(message);}break;
  }
  const declared=response.headers['content-length'];const total=declared===undefined?null:Number(declared);if(total!==null&&(!Number.isSafeInteger(total)||total<=0||total>MAX_BYTES))throw Error('插件下载大小不符合要求');
  const encoding=String(response.headers['content-encoding']||'identity').toLowerCase();if(!['identity','gzip'].includes(encoding))throw Error('不支持的插件传输格式');
  let received=0,decoded=0,last=0;const hash=crypto.createHash('sha256');progress(deps.onProgress,{stage:'download',received:0,total});
  const raw=new Transform({transform(chunk,_encoding,done){received+=chunk.length;if(received>MAX_BYTES)return done(Error('插件下载超过大小限制'));if(Date.now()-last>150){last=Date.now();progress(deps.onProgress,{stage:'download',received,total});}done(null,chunk);}});
  const check=new Transform({transform(chunk,_encoding,done){decoded+=chunk.length;if(decoded>MAX_BYTES)return done(Error('插件解压传输超过大小限制'));hash.update(chunk);done(null,chunk);}});
  const streams=[response,raw,...(encoding==='gzip'?[zlib.createGunzip()]:[]),check,fs.createWriteStream(target,{flags:'wx',mode:0o600})];await pipeline(...streams,{signal:controller.signal});
  if(total!==null&&received!==total)throw retryable('插件没有下载完整，请重试');
  const digest=hash.digest('hex');if(descriptor.sha256!==null&&(decoded!==descriptor.archiveBytes||digest!==descriptor.sha256))throw Error('插件完整性检查失败，已停止安装，请重试');
  progress(deps.onProgress,{stage:'verify',received,total});return {archiveSHA256:digest,archiveBytes:decoded,transportBytes:received,source:current};
 }catch(e){response?.destroy();fs.rmSync(target,{force:true});if(deps.signal?.aborted)throw Error('插件准备已取消，可以重新尝试');throw e;}finally{deps.signal?.removeEventListener('abort',cancel);controller.abort();}
}
async function download(target,descriptor=DESCRIPTOR,deps={}){
 // Retry actual transient failures once from zero, never elapsed time alone.
 // Never retry TLS/hash/format errors, cancellation or other files.
 for(let attempt=1;attempt<=2;attempt++){
  try{return await downloadOnce(target,descriptor,{...deps,startURL:attempt===1?descriptor.source:descriptor.allowedURLs[1]||descriptor.source});}
  catch(error){
   const transient=['CC_DOWNLOAD_TRANSIENT','ECONNRESET','ECONNREFUSED','ETIMEDOUT','EAI_AGAIN','ENOTFOUND','EPIPE','ERR_STREAM_PREMATURE_CLOSE'].includes(error.code);
   if(attempt===2||!transient||deps.signal?.aborted)throw certificateFailure(error);
   progress(deps.onProgress,{stage:'retry',attempt:2,maximumAttempts:2});
   await new Promise((resolve,reject)=>{const abort=()=>{clearTimeout(timer);deps.signal?.removeEventListener('abort',abort);reject(Error('插件准备已取消，可以重新尝试'));};const timer=setTimeout(()=>{deps.signal?.removeEventListener('abort',abort);resolve();},deps.retryDelayMs??1000);deps.signal?.addEventListener('abort',abort,{once:true});if(deps.signal?.aborted)abort();});
  }
 }
}
function inspectArchive(file){
 const fd=fs.openSync(file,'r');try{const size=fs.fstatSync(fd).size;if(size>MAX_BYTES||size<22)throw Error('插件压缩包大小无效');const tail=Buffer.alloc(Math.min(size,65557));fs.readSync(fd,tail,0,tail.length,size-tail.length);let end=-1;for(let i=tail.length-22;i>=0;i--)if(tail.readUInt32LE(i)===0x06054b50&&i+22+tail.readUInt16LE(i+20)===tail.length){end=i;break;}if(end<0)throw Error('插件压缩包目录损坏');const count=tail.readUInt16LE(end+10),bytes=tail.readUInt32LE(end+12),offset=tail.readUInt32LE(end+16);if(tail.readUInt16LE(end+4)||tail.readUInt16LE(end+6)||count===65535||count>20000||bytes>16*1024*1024||offset+bytes>size)throw Error('不支持的插件压缩包目录');const central=Buffer.alloc(bytes);fs.readSync(fd,central,0,bytes,offset);let at=0,total=0;const names=new Set();for(let i=0;i<count;i++){if(at+46>central.length||central.readUInt32LE(at)!==0x02014b50)throw Error('插件压缩包目录不完整');const flags=central.readUInt16LE(at+8),length=central.readUInt16LE(at+28),extra=central.readUInt16LE(at+30),comment=central.readUInt16LE(at+32),mode=central.readUInt32LE(at+38)>>>16;const name=central.subarray(at+46,at+46+length).toString('utf8');if(!name||name.includes('\0')||name.includes('\\')||name.startsWith('/')||name.split('/').some(x=>x==='..'||x==='.')||name.includes(':')||names.has(name)||(flags&1)||![0,0o040000,0o100000].includes(mode&0o170000))throw Error('插件压缩包包含不安全的路径或链接');names.add(name);total+=central.readUInt32LE(at+24);if(total>600*1024*1024)throw Error('插件展开后超过大小限制');at+=46+length+extra+comment;}if(at!==bytes||!names.has('extension/package.json'))throw Error('插件压缩包不是支持的 VSIX 格式');return {entries:count,expandedBytes:total};}finally{fs.closeSync(fd);}
}
function extract(file,destination,signal,onSpawn){return new Promise((resolve,reject)=>{
 const child=cp.spawn('/usr/bin/ditto',['-x','-k',file,destination],{stdio:['ignore','ignore','pipe'],env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',HOME:process.env.HOME||'/',LANG:'C'}});let timedOut=false,killTimer;
 const stop=()=>{child.kill('SIGTERM');killTimer=setTimeout(()=>child.kill('SIGKILL'),2000);};
 const timer=setTimeout(()=>{timedOut=true;stop();},60000);signal?.addEventListener('abort',stop,{once:true});if(signal?.aborted)stop();
 child.stderr.resume();child.once('spawn',()=>onSpawn?.(child.pid));
 function cleanup(){clearTimeout(timer);clearTimeout(killTimer);signal?.removeEventListener('abort',stop);}
 child.once('error',e=>{cleanup();reject(e);});child.once('exit',code=>{cleanup();if(signal?.aborted)return reject(Error('插件准备已取消，可以重新尝试'));code===0&&!timedOut?resolve():reject(Error('插件展开失败，请重试'));});
 });}

function audited(extension,deps={},version=VERSION){const DESCRIPTOR=versions.descriptor(version),VERSION=version;const result=(deps.audit||require('./vscode.cjs').auditSource)(extension);if(result.version!==VERSION)throw Error('插件版本不是已审核版本');if(result.treeHash!==DESCRIPTOR.treeHash)throw Error('插件完整文件目录校验失败');const binary=path.join(extension,'resources','native-binary','claude');
 // A container-only interface never runs its bundled Mac program (the backend is
 // the Linux Claude in the container), so it gets no Mac browser-handoff review;
 // the program file is still pinned by its digest.
 if(DESCRIPTOR.containerOnly){if(!result.containerOnly||require('./privacy.cjs').fileHash(binary)!==DESCRIPTOR.binarySHA256)throw Error('插件后端程序校验失败');return {...result,binary};}
 const native=(deps.inspectBinary||require('./browser-handoff.cjs').inspect)(binary);if(native.version!==VERSION||native.binaryHash!==DESCRIPTOR.binarySHA256)throw Error('插件后端程序校验失败');return {...result,binary};}
function status(deps={},version=VERSION){const DESCRIPTOR=versions.descriptor(version),VERSION=version,URL=DESCRIPTOR.source,p=paths(version),base={version:VERSION,extension:p.extension,binary:p.binary,ready:false,cached:fs.existsSync(p.root),preparing:fs.existsSync(p.lock),source:URL};try{checkedDirectory(p.root);const receipt=cfg.readJSON(p.receipt);if(receipt.schema!==1||receipt.version!==VERSION||receipt.platform!==PLATFORM||receipt.archiveSHA256!==DESCRIPTOR.sha256||receipt.archiveBytes!==DESCRIPTOR.archiveBytes||receipt.source!==URL)throw Error('缓存记录不匹配');const result=audited(p.extension,deps,version);if(result.treeHash!==receipt.treeHash)throw Error('缓存内容已改变');return {...base,ready:true,cached:true,preparing:false};}catch(e){return {...base,reason:base.cached?'缓存检查未通过，现有文件已保留':base.preparing?'插件准备尚未结束；重试会检查并恢复中断下载':'尚未下载支持的插件'};}}
function claimLock(p){
 // Serialise stale-lock recovery and creation. Inode checks alone cannot stop
 // two reclaimers from unlinking a newly created owner's lock between checks.
 // A crash during this short synchronous gate fails closed for manual review.
 const gate=p.lock+'.claim';try{fs.mkdirSync(gate,{mode:0o700});}catch(e){if(e.code==='EEXIST')throw Error('另一操作正在检查插件下载锁，请稍后重试；持续出现时需检查保留的锁目录');throw e;}
 try{
 function read(){const st=fs.lstatSync(p.lock);if(!st.isFile()||st.isSymbolicLink()||st.uid!==process.getuid?.()||(require('./platform/posix.cjs').mode(st)&0o077))throw Error('插件下载锁需要检查，已保留现有文件');const value=cfg.readJSON(p.lock);if(value.schema!==1||!Number.isInteger(value.pid)||value.pid<=0||typeof value.birth!=='string'||!value.birth||!/^[a-f0-9]{32}$/.test(value.token)||value.uid!==process.getuid?.())throw Error('插件下载锁记录无效，已保留现有文件');return {value,st};}
 try{const {value,st}=read();let alive=true;try{process.kill(value.pid,0);}catch(e){if(e.code==='ESRCH')alive=false;else throw e;}if(alive){const currentBirth=require('./region.cjs').birth(value.pid);if(!currentBirth)throw Error('无法确认已有下载进程，现有文件已保留');if(currentBirth===value.birth)throw Error('插件正在准备中，请稍候');}
  if(value.childPID){let childAlive=true;try{process.kill(value.childPID,0);}catch(e){if(e.code==='ESRCH')childAlive=false;else throw e;}if(childAlive){const birth=require('./region.cjs').birth(value.childPID);if(!value.childBirth||!birth||birth===value.childBirth)throw Error('上次插件展开进程尚未结束，请稍候重试');}}
  const now=fs.lstatSync(p.lock);if(now.ino!==st.ino||cfg.readJSON(p.lock).token!==value.token)throw Error('插件正在由另一操作准备，请稍候');
  if(value.stage){if(path.dirname(value.stage)!==p.base||!/^\.stage-[A-Za-z0-9]{6}$/.test(path.basename(value.stage)))throw Error('插件临时目录记录需要检查');checkedDirectory(value.stage);fs.rmSync(value.stage,{recursive:true,force:true});}
  fs.rmSync(p.lock);
 }catch(e){if(e.code!=='ENOENT')throw e;}
 const token=crypto.randomBytes(16).toString('hex'),birth=require('./region.cjs').birth(process.pid);if(!birth)throw Error('无法确认下载进程，请重试');let fd;try{fd=fs.openSync(p.lock,'wx',0o600);}catch(e){if(e.code==='EEXIST')throw Error('插件正在准备中，请稍候');throw e;}
 const record={schema:1,pid:process.pid,uid:process.getuid?.(),birth,token};fs.writeFileSync(fd,JSON.stringify(record));fs.closeSync(fd);
 return {update(stage,childPID){record.stage=stage;if(childPID){record.childPID=childPID;record.childBirth=require('./region.cjs').birth(childPID);}cfg.atomic(p.lock,JSON.stringify(record));},release(){try{if(cfg.readJSON(p.lock).token===token)fs.rmSync(p.lock);}catch(e){if(e.code!=='ENOENT')throw e;}}};
 }finally{fs.rmdirSync(gate);}
}
async function install(options={},deps={}){
 const releaseStorage=require('./storage.cjs').acquire();
 try{return await installUnderStorage(options,deps);}finally{releaseStorage();}
}
async function installUnderStorage(options={},deps={}){
 if(process.platform!=='darwin'||process.arch!=='arm64')throw Error('目前支持在 Apple 芯片 Mac 上准备此插件');
 const VERSION=options.version||versions.recommended,DESCRIPTOR=versions.descriptor(VERSION),URL=DESCRIPTOR.source,p=paths(VERSION);checkedDirectory(p.base);fs.mkdirSync(p.base,{recursive:true,mode:0o700});let lock,stage,terminated=false;const cancellation=new AbortController();
 const cancel=()=>cancellation.abort();options.signal?.addEventListener('abort',cancel,{once:true});if(options.signal?.aborted)cancel();
 const cleanup=()=>{if(stage)fs.rmSync(stage,{recursive:true,force:true});lock?.release();};
 const terminate=()=>{terminated=true;cancel();};
 process.once('SIGTERM',terminate);
 try{if(cancellation.signal.aborted)throw Error('插件准备已取消，可以重新尝试');lock=claimLock(p);
  const before=status(deps,VERSION);if(before.ready){progress(options.onProgress,{stage:'ready',received:DESCRIPTOR.archiveBytes,total:DESCRIPTOR.archiveBytes});return before;}
  // A damaged owned cache is replaced only after a fresh pinned archive fully validates.
  const repair=before.cached;
  stage=fs.mkdtempSync(path.join(p.base,'.stage-'));fs.chmodSync(stage,0o700);lock.update(stage);const archive=path.join(stage,'extension.zip'),unpacked=path.join(stage,'unpacked');
  await download(archive,DESCRIPTOR,{...deps,signal:cancellation.signal,onProgress:options.onProgress});if(cancellation.signal.aborted)throw Error('插件准备已取消，可以重新尝试');inspectArchive(archive);progress(options.onProgress,{stage:'extract',received:DESCRIPTOR.archiveBytes,total:DESCRIPTOR.archiveBytes});
  await (deps.extract||extract)(archive,unpacked,cancellation.signal,pid=>lock.update(stage,pid));const extension=path.join(unpacked,'extension');const audit=audited(extension,deps,VERSION);if(cancellation.signal.aborted)throw Error('插件准备已取消，可以重新尝试');
  const publish=path.join(stage,'publish');fs.mkdirSync(publish,{mode:0o700});fs.renameSync(extension,path.join(publish,'extension'));cfg.writeJSON(path.join(publish,'receipt.json'),{schema:1,version:VERSION,platform:PLATFORM,source:URL,archiveSHA256:DESCRIPTOR.sha256,archiveBytes:DESCRIPTOR.archiveBytes,binarySHA256:DESCRIPTOR.binarySHA256,treeHash:audit.treeHash,preparedAt:new Date().toISOString()});
  let backup=null;if(fs.existsSync(p.root)){if(!repair)throw Error('插件缓存已由其他操作创建，请重新检查');checkedDirectory(p.root);backup=path.join(p.base,'.quarantine-'+VERSION+'-'+Date.now()+'-'+crypto.randomBytes(4).toString('hex'));fs.renameSync(p.root,backup);}
  try{fs.renameSync(publish,p.root);}catch(e){if(backup&&!fs.existsSync(p.root))fs.renameSync(backup,p.root);throw e;}const result=status(deps,VERSION);if(!result.ready)throw Error('插件发布后校验失败');progress(options.onProgress,{stage:'ready',received:DESCRIPTOR.archiveBytes,total:DESCRIPTOR.archiveBytes});return {...result,cached:false};
 }finally{process.removeListener('SIGTERM',terminate);options.signal?.removeEventListener('abort',cancel);cleanup();if(terminated)process.exitCode=143;}
}
// Import a VSIX the user already has (copied from another Mac, downloaded in a
// browser). The bytes go through the same pinned install path as a download:
// decoded SHA256 and size, archive checks, file and tree pins, receipt. Where the
// file came from never matters; only a file matching a built-in or approved pin
// installs. A gzip-wrapped file (what the Marketplace serves) is decoded first.
const IMPORT_MAX=MAX_BYTES;
function sniffImport(file){
 if(typeof file!=='string'||!path.isAbsolute(file))throw Error('请选择插件安装文件（.vsix）');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
 try{const st=fs.fstatSync(fd);if(!st.isFile())throw Error('请选择插件安装文件（.vsix）');if(st.size<22||st.size>IMPORT_MAX)throw Error('插件安装文件大小不符合要求');const head=Buffer.alloc(4);fs.readSync(fd,head,0,4,0);
  const gzip=head[0]===0x1f&&head[1]===0x8b,zip=head.readUInt32LE(0)===0x04034b50;if(!gzip&&!zip)throw Error('这个文件不是插件安装包（.vsix）');return {gzip,size:st.size};}
 finally{fs.closeSync(fd);}
}
function digestImport(file,gzip){return new Promise((resolve,reject)=>{const hash=crypto.createHash('sha256');let bytes=0;
 const src=fs.createReadStream(file,{flags:fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)}),count=new Transform({transform(c,_e,d){bytes+=c.length;if(bytes>IMPORT_MAX)return d(Error('插件安装文件超过大小限制'));hash.update(c);d();}});
 pipeline(...[src,...(gzip?[zlib.createGunzip()]:[]),count]).then(()=>resolve({sha256:hash.digest('hex'),bytes}),()=>reject(Error('插件安装文件已损坏或不完整')));});}
function versionForArchive(sha256,bytes){for(const v of [...versions.containerPanelVersions,...versions.downloadable]){let d;try{d=versions.descriptor(v);}catch{continue;}if(d.sha256===sha256&&d.archiveBytes===bytes)return v;}return null;}
async function importLocal(file,options={},deps={}){
 const {gzip,size}=sniffImport(file),{sha256,bytes}=await digestImport(file,gzip);const version=versionForArchive(sha256,bytes);
 if(!version)throw Error('这个文件不是 CC Care 认识的 Claude Code 插件版本（Apple 芯片 Mac 版），已拒绝。请使用微软官方下载的原始 .vsix 文件，不要解压或改名后重新打包。');
 if(options.version&&options.version!==version)throw Error(`这个文件是 ${version}，不是要导入的 ${options.version}`);
 progress(options.onProgress,{stage:'import',version});
 const request=async()=>Object.assign(fs.createReadStream(file,{flags:fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)}),{statusCode:200,headers:{'content-length':String(size),...(gzip?{'content-encoding':'gzip'}:{})}});
 const onProgress=e=>progress(options.onProgress,e.stage==='download'?{...e,stage:'reading'}:e);
 const result=await install({version,signal:options.signal,onProgress},{...deps,request});return {...result,imported:true,containerOnly:!!versions.descriptor(version).containerOnly};
}
// Unreviewed official package for program-review: same official URLs, TLS and
// limits, no pins. The caller must not trust or install it until review passes.
async function fetchUnreviewed(version,target,deps={}){return download(target,versions.unreviewedDescriptor(version),deps);}
// After approval, install the exact local archive through the normal pinned path
// in a fresh process, so the newly approved record is part of its catalog.
function installLocal(version,archive){return new Promise((resolve,reject)=>{
 const script=`const fs=require('fs');require(${JSON.stringify(__filename)}).install({version:${JSON.stringify(version)},onProgress:()=>{}},{request:async()=>Object.assign(fs.createReadStream(${JSON.stringify(archive)}),{statusCode:200,headers:{'content-length':String(fs.statSync(${JSON.stringify(archive)}).size)}})}).then(r=>{if(!r.ready)throw Error('not ready');process.stdout.write(JSON.stringify(r));}).catch(e=>{process.stderr.write(e.message);process.exitCode=1;});`;
 const env={...process.env};delete env.CAC_PROGRAM_REVIEW_CANDIDATE;delete env.NODE_OPTIONS;
 const child=cp.spawn(process.execPath,['-e',script],{env,stdio:['ignore','pipe','pipe']});let out='',err='';child.stdout.on('data',d=>out+=d);child.stderr.on('data',d=>err+=d);
 child.on('error',reject);child.on('exit',code=>code===0?resolve(JSON.parse(out)):reject(Error('审核通过，但写入 CC Care 缓存失败：'+err.slice(0,300))));
});}
module.exports={catalog,status,install,importLocal,fetchUnreviewed,installLocal,_testing:{versionForArchive,sniffImport,download,inspectArchive,validURL,paths,audited,extract,claimLock,downloadTLSOptions,certificateFailure}};
