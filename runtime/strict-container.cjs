'use strict';
// Workloads have only an internal network. The independent egress forwards to
// the selected Guard. Durable records describe Docker containers, not clients.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),cp=require('node:child_process');
const cfg=require('./config.cjs'),io=require('./local-data-fs.cjs'),claudeCli=require('./container-cli.cjs');
// The image holds no Claude: the reviewed Linux program is mounted read-only
// from CC Care's store (container-cli.cjs), so a version change keeps the image.
const IMAGE_VERSION=6,IMAGE=`cccare-strict:${IMAGE_VERSION}`;
const LABEL='local.cac.strict.env',HOME_LABEL='local.cac.strict.home',CONTEXTS=['embedded-vz','orbstack','desktop-linux'];
const VZ_DOCKER_CLI=path.join(__dirname,'vz-docker-cli.cjs');
const CANDIDATES=[path.join(os.homedir(),'.docker/bin/docker'),path.join(os.homedir(),'.orbstack/bin/docker'),'/usr/local/bin/docker','/opt/homebrew/bin/docker','/Applications/OrbStack.app/Contents/MacOS/xbin/docker','/Applications/Docker.app/Contents/Resources/bin/docker'];
const SAFE_ENV=/^(TZ|LANG|LANGUAGE|LC_[A-Z]+|TERM|HOME|USER|LOGNAME|EXIT_PROXY|DISABLE_AUTOUPDATER|DISABLE_TELEMETRY|DISABLE_ERROR_REPORTING|OTEL_SDK_DISABLED|CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC)=[^\0\n]*$/;
const NATIVE_TERMINAL_SELECTION='CLAUDE_CODE_DISABLE_MOUSE=1';
// Isolation self-test, run inside the workload (same hardening and network as a
// real session, no project or data mounted). Bash only: the slim image has no
// curl, dig or ip, and the image is attested, so nothing is added to it.
// "pass" = the expected outcome was observed; "info" is reachability only.
const SELFTEST_SCRIPT=String.raw`set +e
chk(){ printf 'CHECK %s %s %s\n' "$1" "$2" "$3"; }
fails(){ timeout "$1" bash -c "$2" >/dev/null 2>&1 && return 1 || return 0; }
cap=$(awk '/^CapEff:/{print $2}' /proc/self/status)
[ "$cap" = 0000000000000000 ] && chk capabilities pass none || chk capabilities fail "$cap"
[ "$(id -u)" != 0 ] && chk non-root pass uid || chk non-root fail root
act=0; for d in /sys/class/net/*; do n=$(basename "$d"); [ "$n" = lo ] && continue; fl=$(cat "$d/flags" 2>/dev/null); [ -n "$fl" ] || fl=0x0; [ $(( fl & 1 )) = 1 ] && act=$((act+1)); done
[ "$act" = 1 ] && chk single-interface pass 1 || chk single-interface fail "$act"
r4=$(awk 'NR>1 && $2=="00000000"{print $1}' /proc/net/route | tr '\n' ' ')
r6=$(awk '$1=="00000000000000000000000000000000" && $2=="00" && $10!="lo"{print $10}' /proc/net/ipv6_route 2>/dev/null | tr '\n' ' ')
[ -z "$r4$r6" ] && chk default-route pass none || chk default-route fail "$r4$r6"
fails 4 'exec 3<>/dev/tcp/1.1.1.1/443' && chk direct-tcp-ip pass blocked || chk direct-tcp-ip fail connected
fails 4 'exec 3<>/dev/tcp/8.8.8.8/53' && chk direct-tcp-dns pass blocked || chk direct-tcp-dns fail connected
fails 4 'exec 3<>/dev/tcp/1.1.1.1/853' && chk direct-dot pass blocked || chk direct-dot fail connected
fails 4 'exec 3<>/dev/udp/1.1.1.1/53; printf x >&3' && chk direct-udp pass blocked || chk direct-udp fail sent
fails 6 'getent hosts example.com | grep -q .' && chk system-dns pass no-answer || chk system-dns fail resolved
if [ -r /etc/resolv.conf ]; then extns=$(awk '$1=="nameserver" && $2!="127.0.0.11" && $2!="127.0.0.1" && $2!="::1"{print $2}' /etc/resolv.conf | tr '\n' ' '); [ -z "$extns" ] && chk dns-resolver pass internal-only || chk dns-resolver fail "$extns"; else chk dns-resolver unknown unreadable; fi
if [ -r /proc/net/if_inet6 ]; then g6=$(awk '$4=="00" && $6!="lo"{print $6}' /proc/net/if_inet6 | tr '\n' ' '); [ -z "$g6" ] && chk global-ipv6 pass none || chk global-ipv6 fail "$g6"; else chk global-ipv6 pass none; fi
fails 3 'exec 3<>/dev/tcp/169.254.169.254/80' && chk link-local-metadata pass blocked || chk link-local-metadata fail connected
fails 4 'getent hosts host.docker.internal | grep -q .' && chk host-name pass no-answer || chk host-name fail resolved
hp=blocked; for p in 7890 7897 1080 1087 17890; do if timeout 2 bash -c "exec 3<>/dev/tcp/host.docker.internal/$p" >/dev/null 2>&1; then hp="open-$p"; break; fi; done
[ "$hp" = blocked ] && chk host-proxy-ports pass blocked || chk host-proxy-ports fail "$hp"
[ ! -S /var/run/docker'.'sock ] && [ ! -S /run/docker'.'sock ] && chk runtime-socket pass absent || chk runtime-socket fail present
line=$( { exec 3<>/dev/tcp/egress/3128 && printf 'CONNECT 192.0.2.1:443 HTTP/1.1\r\nHost: 192.0.2.1:443\r\n\r\n' >&3 && timeout 5 head -n1 <&3; } 2>/dev/null )
case "$line" in HTTP/1.*) chk guard-reachable info answered;; *) chk guard-reachable info no-answer;; esac
echo SELFTEST_DONE
`;
const homeID=()=>cfg.hash(path.resolve(cfg.home())),defaultHome=()=>path.resolve(cfg.home())===path.join(os.homedir(),'.cac');
// Bind strict-mode evidence to the selected route without storing node URLs,
// secrets, or other profile contents. A node/country/port change must never
// inherit a self-test or live container record from the previous route.
const networkRevision=c=>cfg.hash(JSON.stringify({environment:c.name,node:c.expectedNode||'',country:c.expectedCountry||'',guardPort:c.guardPort||0,upstream:c.upstream||'',region:c.region?.mode||''}));
function names(n){cfg.name(n);const id=cfg.hash(n).slice(0,12);return {id,network:`cccare-${id}-internal`,egress:`cccare-${id}-egress`,volume:`cccare-${id}-home`,workPrefix:`cccare-${id}-work-`,label:`${LABEL}=${n}`};}
function dockerBinaries(deps={}){const binaries=[];for(const file of deps.candidates||CANDIDATES)try{const real=fs.realpathSync(file),s=fs.statSync(real);if(s.isFile()&&(require('./platform/posix.cjs').mode(s)&0o111)&&!(require('./platform/posix.cjs').mode(s)&0o6000)&&!binaries.includes(real))binaries.push(real);}catch{}return binaries;}
function dockerBinary(deps={}){return dockerBinaries(deps)[0]||null;}
const dockerPath=b=>[path.dirname(b),path.join(os.homedir(),'.docker/bin'),path.join(os.homedir(),'.orbstack/bin'),'/Applications/Docker.app/Contents/Resources/bin','/Applications/OrbStack.app/Contents/MacOS/xbin','/usr/local/bin','/opt/homebrew/bin','/usr/bin','/bin','/usr/sbin','/sbin'].join(':');
const dockerEnv=(b,context='')=>({PATH:dockerPath(b),HOME:os.homedir(),...(context==='embedded-vz'?(process.env.CAC_HOME?{CAC_HOME:process.env.CAC_HOME}:{}):{}),...(context==='embedded-vz'?(process.env.TMPDIR?{TMPDIR:process.env.TMPDIR}:{}):{})});
const dockerCommand=(binary,context,args)=>context==='embedded-vz'&&binary===process.execPath?{cmd:process.execPath,argv:[VZ_DOCKER_CLI,'--context',context,...args]}:{cmd:binary,argv:['--context',context,...args]};
const locked=(fn,deps={})=>(deps.withLock||require('./environment-sessions.cjs').withLock)(fn);
function redactLaunchText(text){return String(text||'').replace(/(https?:\/\/)[^/@\s]+:[^/@\s]+@/g,'$1REDACTED@').replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi,'Bearer REDACTED');}
function sanitizeExecError(err,subcmd){
 const rawStderr=err?.stderr?(Buffer.isBuffer(err.stderr)?err.stderr.toString('utf8'):String(err.stderr)):'';
 const rawMsg=String(err?.message||'');
 const isExecFailure=Boolean(rawStderr)||/^Command failed:/i.test(rawMsg)||err?.code==='ETIMEDOUT'||Boolean(err?.killed&&err?.signal);
 if(!isExecFailure)return err;
 const cleanLine=rawStderr.replace(/\x1b\[[0-9;]*m/g,'').split(/\r?\n/).map(s=>s.trim()).find(s=>s&&!/^at\s+/.test(s))||'';
 let summary=redactLaunchText(cleanLine);
 if(err?.code==='ETIMEDOUT'||(err?.killed&&err?.signal==='SIGTERM')){
  summary=summary?`容器命令超时（${subcmd||'docker'}）：${summary}`:`容器命令超时（${subcmd||'docker'}）`;
 }else if(!summary){
  summary=redactLaunchText(/^Command failed:/i.test(rawMsg)?`容器命令执行失败（${subcmd||'docker'}，退出码 ${err?.status??'未知'}）`:rawMsg.split(/\r?\n/)[0].trim());
 }
 if(summary.length>240)summary=summary.slice(0,240)+'…';
 const wrapped=Error(summary||'容器命令执行失败');
 if(err?.stderr!==undefined)wrapped.stderr=err.stderr;
 if(err?.status!==undefined)wrapped.status=err.status;
 if(err?.code!==undefined)wrapped.code=err.code;
 return wrapped;
}
function stageError(stage,err){
 const raw=redactLaunchText(String(err?.message||err||'未知错误').split(/\r?\n/).map(s=>s.trim()).find(Boolean)||'未知错误');
 if(raw.startsWith('启动失败（'))return err instanceof Error?err:Error(raw);
 const concise=raw.length>260?raw.slice(0,260)+'…':raw;
 const out=Error(`启动失败（${stage}）：${concise}`);
 if(err?.code!==undefined)out.code=err.code;
 if(err?.status!==undefined)out.status=err.status;
 return out;
}
function exec(binary,context,args,{timeout=15000,deps={}}={}){const d=dockerCommand(binary,context,args);try{return (deps.execFileSync||cp.execFileSync)(d.cmd,d.argv,{encoding:'utf8',timeout,env:dockerEnv(binary,context),stdio:['ignore','pipe','pipe'],maxBuffer:8*1024*1024});}catch(e){throw sanitizeExecError(e,args?.[0]);}}
function contexts(binary,deps={}){try{const known=(deps.execFileSync||cp.execFileSync)(binary,['context','ls','--format','{{.Name}}'],{encoding:'utf8',timeout:5000,env:dockerEnv(binary),stdio:['ignore','pipe','pipe']}).split('\n').map(x=>x.trim());return CONTEXTS.filter(x=>x!=='embedded-vz'&&known.includes(x));}catch{return [];}}
// Discover supported contexts across built-in Apple VZ and installed CLIs. A stale first CLI
// must not hide a working Desktop/OrbStack installation. Version is display-only.
function connections(deps={}){
 const found=new Map();let preferred='';
 if(deps.embeddedVz!==false){
  try{
   const vz=require('./vz-runtime.cjs'),vs=(deps.vzStatus||vz.status)({...deps,probeLive:false});
   if(vs&&(vs.prepared||(deps.allowOutdatedVz&&vs.needsRebuild))){
    found.set('embedded-vz',{binary:process.execPath,context:'embedded-vz',available:true,idle:!vs.running,runtimeVersion:vs.uname?'Apple VZ · '+vs.uname:'Apple VZ'});
    preferred='embedded-vz';
   }
  }catch{}
 }
 for(const binary of dockerBinaries(deps)){
  const known=contexts(binary,deps);if(!known.length)continue;
  if(!preferred)try{const current=(deps.execFileSync||cp.execFileSync)(binary,['context','show'],{encoding:'utf8',timeout:3000,env:dockerEnv(binary),stdio:['ignore','pipe','pipe']}).trim();if(CONTEXTS.includes(current))preferred=current;}catch{}
  for(const context of known){
   if(found.get(context)?.available)continue;
   let available=false,runtimeVersion='';
   try{const version=String(exec(binary,context,['version','--format','{{.Server.Version}}'],{timeout:3000,deps})).trim();available=true;if(/^[A-Za-z0-9.+_-]{1,64}$/.test(version))runtimeVersion=version;}catch{}
   const previous=found.get(context);if(!previous||available)found.set(context,{binary,context,available,runtimeVersion});
  }
 }
 return CONTEXTS.filter(x=>found.has(x)).map(x=>({...found.get(x),current:x===preferred}));
}
const recipeHash=()=>cfg.hash(['Dockerfile','start.sh'].map(f=>fs.readFileSync(path.join(__dirname,'strict',f))).join('\0'));
const imageFile=context=>path.join(cfg.home(),'strict-images',context+'.json');
// Read-only local receipt check for fast dashboard renders; never invokes Docker
// and never grants launch permission (exec/run always verify the live image).
function hasPreparedImageReceipt(){
 const want=recipeHash();
 for(const context of CONTEXTS){
  try{
   const f=imageFile(context);
   if(!fs.existsSync(f))continue;
   const r=privateJSON(f);
   if(r.schema===1&&r.context===context&&r.recipeHash===want&&/^sha256:[a-f0-9]{64}$/.test(r.imageId))return true;
  }catch{}
 }
 return false;
}
function privateJSON(file){io.safe(file);const s=fs.lstatSync(file);if(!s.isFile()||(require('./platform/posix.cjs').mode(s)&0o077)||s.size>1024*1024)throw Error('容器隔离记录权限或格式异常');return cfg.readJSON(file);}
function missing(e){return /No such (?:object|container|network|volume|image)|(?:network|volume) .* not found/i.test(String(e.stderr||e.message||''));}
function inspect(s,kind,name,deps={}){try{const args=kind==='container'?['inspect',name]:[kind,'inspect',name],v=JSON.parse(exec(s.binary,s.context,args,{deps}));if(!Array.isArray(v)||v.length!==1||!v[0]||typeof v[0]!=='object')throw Error('容器隔离对象无法核对');return v[0];}catch(e){if(missing(e))return null;throw e;}}
// The environment's selected program and whether the stored copy verifies.
function cliState(deps={}){
 try{const version=claudeCli.selected(deps.environment||null,deps),r=claudeCli.ready(version,deps);return {claudeVersion:version,claudeBinaryReady:r.ready,...(r.ready?{}:{claudeReason:r.reason})};}
 catch(e){return {claudeVersion:null,claudeBinaryReady:false,claudeReason:e.message};}
}
function status(deps={}){
 const all=connections(deps),binding=deps.environment?state(cfg.name(deps.environment)):null,bound=binding?.contexts||[];
 if(bound.length>1)throw Error('这个环境有多个容器隔离运行时记录，请先核对并清理，不能自动更换登录资料来源');
 const candidates=bound.length?all.filter(x=>x.context===bound[0]):all,s=candidates.find(x=>x.available&&x.current)||candidates.find(x=>x.available),binary=all[0]?.binary||dockerBinary(deps);
 if(!s)return {available:false,...(binary?{binary}:{}),...(bound[0]||candidates[0]?.context?{context:bound[0]||candidates[0].context}:{}),image:IMAGE,...cliState(deps),reason:bound.length?'请打开这个环境原来使用的容器软件；不会自动更换运行时或登录资料。':!binary?'没有找到容器命令。请准备内置 Apple 虚拟机，或安装 OrbStack / Docker Desktop。':!all.length?'没有找到内置虚拟机、OrbStack 或 Docker Desktop 的连接配置。':'容器软件尚未连接。打开 OrbStack 或 Docker Desktop，等待它启动完成后重试。CC Care 不会自动启动它们。'};
 let imageId=null,reason='容器隔离镜像还没有准备，或需要更新。';
 if(s.context==='embedded-vz'&&s.idle){
  try{const r=privateJSON(imageFile(s.context));if(r.schema===1&&r.context===s.context&&r.recipeHash===recipeHash()&&/^sha256:[a-f0-9]{64}$/.test(r.imageId)){imageId=r.imageId;reason='';}}catch{}
 }else{
  try{const r=privateJSON(imageFile(s.context)),image=inspect(s,'image',IMAGE,deps);if(r.schema===1&&r.context===s.context&&r.recipeHash===recipeHash()&&/^sha256:[a-f0-9]{64}$/.test(r.imageId)&&image?.Id===r.imageId&&image.Config?.Labels?.[LABEL+'.image']===String(IMAGE_VERSION)){imageId=r.imageId;reason='';}}catch{}
 }
 const out={...s,verified:s.context==='orbstack'||s.context==='embedded-vz',image:IMAGE,imageReady:!!imageId,imageId,...cliState(deps),reason};
 if(deps.environment){
  const envName=cfg.name(deps.environment);
  if(fs.existsSync(path.join(cfg.envDir(envName),'managed.json'))){
   out.networkRevision=networkRevision(cfg.load(envName));
   if(imageId){const t=readSelfTest(envName,out);if(t)out.selfTest=t;}
  }
 }
 return out;
}
function writeEmbeddedVzImageReceipt(imageId){
 if(!/^sha256:[a-f0-9]{64}$/.test(imageId||''))throw Error('内置虚拟机内的容器隔离镜像标识无效');
 io.write(imageFile('embedded-vz'),{schema:1,context:'embedded-vz',imageId,recipeHash:recipeHash()});
 return {context:'embedded-vz',imageId,recipeHash:recipeHash()};
}
function syncEmbeddedVzImageReceipt(deps={}){
 const s={binary:process.execPath,context:'embedded-vz'};
 const image=inspect(s,'image',IMAGE,deps);
 if(!/^sha256:[a-f0-9]{64}$/.test(image?.Id||'')||image.Config?.Labels?.[LABEL+'.image']!==String(IMAGE_VERSION))throw Error('内置虚拟机内的容器隔离镜像未通过核对');
 return writeEmbeddedVzImageReceipt(image.Id);
}
function embeddedVzReady(deps={}){
 try{
  const vz=require('./vz-runtime.cjs'),vs=(deps.vzStatus||vz.status)({...deps,probeLive:false});
  if(!vs||!vs.available||!vs.prepared)return {ready:false,reason:vs?.reason||'内置 Apple 虚拟机尚未准备完成'};
  const f=imageFile('embedded-vz');
  if(!fs.existsSync(f))return {ready:false,reason:'内置 Apple 虚拟机的容器镜像尚未核对，请先准备内置虚拟机'};
  const r=privateJSON(f);
  if(r.schema!==1||r.context!=='embedded-vz'||r.recipeHash!==recipeHash()||!/^sha256:[a-f0-9]{64}$/.test(r.imageId)){
   return {ready:false,reason:'内置 Apple 虚拟机的容器镜像记录已过期，请先重新准备内置虚拟机'};
  }
  if(vs.running&&deps.probeLive!==false){
   const image=inspect({binary:process.execPath,context:'embedded-vz'},'image',IMAGE,deps);
   if(!image||image.Id!==r.imageId||image.Config?.Labels?.[LABEL+'.image']!==String(IMAGE_VERSION)){
    return {ready:false,reason:'内置 Apple 虚拟机内的容器镜像与记录不一致，请先重新准备内置虚拟机'};
   }
  }
  return {ready:true,imageId:r.imageId,running:Boolean(vs.running)};
 }catch(e){
  return {ready:false,reason:e.message||'无法核对内置 Apple 虚拟机状态'};
 }
}
async function wakeIfIdleVz(s,deps={}){
 if(s?.context==='embedded-vz'&&s.idle){
  await (deps.vzEnsureRunning||require('./vz-runtime.cjs').ensureRunning)(deps);
  return status(deps);
 }
 return s;
}
async function wakeEmbeddedVzForEnv(n,deps={}){
 cfg.name(n);
 const hasState=fs.existsSync(stateFile(n));
 const r=hasState?state(n):{schema:1,environment:n,contexts:[],sessions:[]};
 const needsVz=r.contexts.includes('embedded-vz')||r.sessions.some(x=>x.context==='embedded-vz')||(Boolean(deps.evenWithoutState)&&!r.contexts.length);
 if(!needsVz)return {woke:false,running:false};
 const vz=require('./vz-runtime.cjs'),vs=(deps.vzStatus||vz.status)({...deps,probeLive:false});
 const wakeOutdated=Boolean(vs&&vs.needsRebuild&&!vs.prepared&&(r.contexts.includes('embedded-vz')||r.sessions.some(x=>x.context==='embedded-vz')));
 if(!vs||(!vs.prepared&&!wakeOutdated)||vs.running)return {woke:false,running:Boolean(vs?.running)};
 await (deps.vzEnsureRunning||vz.ensureRunning)(wakeOutdated?{...deps,allowOutdatedRecipe:true}:deps);
 return {woke:true,running:true};
}
async function prepare(deps={}){
 let s=status(deps);if(!s.available)throw Error(s.reason);
 s=await wakeIfIdleVz(s,deps);
 const lock=path.join(cfg.home(),'strict-images',s.context+'.build-lock');
 locked(()=>{io.mkdir(path.dirname(lock));if(fs.existsSync(lock)){const old=privateJSON(lock);try{process.kill(old.pid,0);throw Error('容器隔离镜像正在准备，请等待或先结束上次构建');}catch(e){if(e.code!=='ESRCH')throw e;}fs.unlinkSync(lock);}fs.writeFileSync(lock,JSON.stringify({pid:process.pid}),{flag:'wx',mode:0o600});},deps);
 const recipe=recipeHash(),emit=(stage,extra={})=>{if(deps.progress)deps.progress(stage);else process.stderr.write('CC_CARE_STRICT_EVENT '+JSON.stringify({stage,...extra})+'\n');};
 const download=new AbortController();
 let child,cancelled=false,timer,force;const stop=()=>{cancelled=true;download.abort();try{if(child?.pid)process.kill(-child.pid,'SIGTERM');else child?.kill('SIGTERM');}catch{}force=setTimeout(()=>{try{if(child?.pid)process.kill(-child.pid,'SIGKILL');else child?.kill('SIGKILL');}catch{}},2000);force.unref?.();};
 try{
  emit('building');
  const buildCmd=dockerCommand(s.binary,s.context,['build','--pull=false','--progress','plain','-t',IMAGE,'--label',`${LABEL}.image=${IMAGE_VERSION}`,path.join(__dirname,'strict')]);
  child=(deps.spawnBuild||cp.spawn)(buildCmd.cmd,buildCmd.argv,{env:dockerEnv(s.binary,s.context),stdio:['ignore','pipe','pipe'],detached:true});
  let last='building';for(const stream of [child.stdout,child.stderr])stream?.on('data',bytes=>{const text=String(bytes),stage=/exporting|naming to/.test(text)?'finishing':/locale-gen|Generating locales/.test(text)?'locales':'building';if(stage!==last){last=stage;emit(stage);}});
  process.on('SIGTERM',stop);process.on('SIGHUP',stop);timer=setTimeout(stop,deps.buildTimeoutMs||3600000);
  await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',code=>code===0&&!cancelled?resolve():reject(Error(cancelled?'容器隔离镜像准备已取消或超时，未保存验证记录。':'容器隔离镜像构建失败，请检查容器软件和下载连接后重试。')));});
  // The build limit does not cover the program download, which has none.
  clearTimeout(timer);clearTimeout(force);
  if(recipe!==recipeHash())throw Error('容器隔离镜像配方已变化，请重新准备');
  const image=inspect(s,'image',IMAGE,deps);if(!/^sha256:[a-f0-9]{64}$/.test(image?.Id||'')||image.Config?.Labels?.[LABEL+'.image']!==String(IMAGE_VERSION))throw Error('容器隔离镜像未通过构建核对');
  io.write(imageFile(s.context),{schema:1,context:s.context,imageId:image.Id,recipeHash:recipe});
  const version=claudeCli.selected(deps.environment||null,deps);
  if(!claudeCli.ready(version,deps).ready){emit('claude');await claudeCli.download(version,{...deps,signal:download.signal,onProgress:e=>{if(e.stage==='download')emit('claude',{received:e.received,total:e.total});}});}
  emit('ready');return {...status(deps),built:true};
 }finally{clearTimeout(timer);clearTimeout(force);process.off('SIGTERM',stop);process.off('SIGHUP',stop);locked(()=>{if(fs.existsSync(lock)&&privateJSON(lock).pid===process.pid)fs.unlinkSync(lock);},deps);}
}
function parseRun(args){const flags={},bool=new Set(['--rm','-it','-i','-t','-d','--read-only']),values=new Set(['--name','--label','--hostname','--mac-address','--network','--cap-drop','--security-opt','--user','--pids-limit','--mount','-v','-w','-e','--entrypoint']);if(!['run','create'].includes(args[0]))throw Error('Strict arguments refused');let i=1;for(;i<args.length&&args[i].startsWith('-');i++){const f=args[i];if(!bool.has(f)&&!values.has(f))throw Error('Strict argument refused: '+f);(flags[f]||=[]).push(bool.has(f)?true:args[++i]);}if(i===args.length)throw Error('Strict image missing');return {flags,image:args[i],command:args.slice(i+1)};}
function assertWorkload(args,n,mounts,{selftest=false,exec=false,loginOnly=false,ideBridge=null,hostBridge=null,cli={}}={}){
 const p=parseRun(args),f=p.flags,nm=names(n),only=(key,v)=>JSON.stringify(f[key]||[])===JSON.stringify(v),gi=require('./guest-identity.cjs');
 if(!only('--network',[nm.network]))throw Error('Strict workload must use only its internal network');
 if(!only('--cap-drop',['ALL'])||!only('--security-opt',['no-new-privileges']))throw Error('Strict workload capabilities refused');
 if(!only('--user',['1000:1000']))throw Error('Strict workload must not run as root');
 if(!Array.isArray(f['--mac-address'])||f['--mac-address'].length!==1||!/^[0-9a-f][26ae](?::[0-9a-f]{2}){5}$/.test(f['--mac-address'][0]))throw Error('Strict workload MAC address refused');
 if(JSON.stringify((f['-v']||[]).sort())!==JSON.stringify([...mounts].sort()))throw Error('Strict workload mounts changed');
 if(f['--entrypoint']||f['-d']||f['--read-only'])throw Error('Strict workload argument refused');
 // The only --mount flag binds this environment's selected program, read-only, from
 // CC Care's store. The self-test runs no Claude and gets none.
 if(selftest?f['--mount']:!only('--mount',[claudeCli.mountSpec(claudeCli.selected(n,cli),cli)]))throw Error('Strict workload mount refused');
 if(![IMAGE].includes(p.image)&&!/^sha256:[a-f0-9]{64}$/.test(p.image))throw Error('Strict image refused');
 const envMap={};
 for(const e of f['-e']||[]){
  if(e===NATIVE_TERMINAL_SELECTION&&!selftest&&f['-it'])continue;
  if(!(exec?EXEC_ENV:SAFE_ENV).test(e))throw Error('Strict workload environment refused');
  const eq=e.indexOf('=');envMap[e.slice(0,eq)]=e.slice(eq+1);
 }
 if('MCP_TOOL_TIMEOUT' in envMap&&!/^\d{4,7}$/.test(envMap.MCP_TOOL_TIMEOUT))throw Error('Strict workload environment refused');
 if('CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS' in envMap&&!/^[01]$/.test(envMap.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS))throw Error('Strict workload environment refused');
 if('CLAUDE_CODE_ENABLE_BG_SHELL_PRESSURE_REAP' in envMap&&!/^[01]$/.test(envMap.CLAUDE_CODE_ENABLE_BG_SHELL_PRESSURE_REAP))throw Error('Strict workload environment refused');
 const ideKeys=['CAC_IDE_BRIDGE_HOST','CAC_IDE_BRIDGE_PORT','CLAUDE_CODE_SSE_PORT','ENABLE_IDE_INTEGRATION','CLAUDE_CODE_IDE_SKIP_VALID_CHECK'];
 const hasIdeEnv=ideKeys.some(k=>k in envMap);
 if(!ideBridge){
  if(hasIdeEnv)throw Error('Strict workload IDE bridge refused');
 }else{
  if(!exec||!/^ide-bridge-[a-f0-9]{8}$/.test(ideBridge.alias||'')||!Number.isSafeInteger(ideBridge.idePort)||ideBridge.idePort<10000||ideBridge.idePort>65535)throw Error('Strict workload IDE bridge refused');
  if(envMap.CAC_IDE_BRIDGE_HOST!==ideBridge.alias||envMap.CAC_IDE_BRIDGE_PORT!==String(ideBridge.idePort)||envMap.CLAUDE_CODE_SSE_PORT!==String(ideBridge.idePort)||envMap.ENABLE_IDE_INTEGRATION!=='true'||envMap.CLAUDE_CODE_IDE_SKIP_VALID_CHECK!=='true')throw Error('Strict workload IDE bridge refused');
 }
 const hostBridgeKeys=['CAC_HOST_BRIDGE_HOST','CAC_HOST_BRIDGE_PORT'];
 const hasHostBridgeEnv=hostBridgeKeys.some(k=>k in envMap);
 const hostBridgeRunDir=path.join(cfg.envDir(n),'strict','run')+path.sep;
 const hostBridgeContainerPath=require('./container-host-bridge.cjs').CONTAINER_MCP_CONFIG_PATH;
 if(!hostBridge){
  if(hasHostBridgeEnv)throw Error('Strict workload host bridge refused');
 }else{
  if(!exec||!/^host-bridge-[a-f0-9]{8}$/.test(hostBridge.alias||'')||!Number.isSafeInteger(hostBridge.bridgePort)||hostBridge.bridgePort<10000||hostBridge.bridgePort>65535)throw Error('Strict workload host bridge refused');
  if(envMap.CAC_HOST_BRIDGE_HOST!==hostBridge.alias||envMap.CAC_HOST_BRIDGE_PORT!==String(hostBridge.bridgePort))throw Error('Strict workload host bridge refused');
  if(typeof hostBridge.mcpConfigHostPath!=='string'||!hostBridge.mcpConfigHostPath.startsWith(hostBridgeRunDir)||!/^[a-f0-9]{8}-mcp\.json$/.test(path.basename(hostBridge.mcpConfigHostPath)))throw Error('Strict workload host bridge config refused');
 }
 const user=envMap.USER;if(!gi.validateUsername(user)||envMap.LOGNAME!==user||envMap.HOME!==`/home/${user}`)throw Error('Strict workload user identity refused');
 const wantPasswd=`${passwdFile(n)}:/etc/passwd:ro`,wantGroup=`${groupFile(n)}:/etc/group:ro`,wantHome=`${nm.volume}:/home/${user}`;
 const wantMachine=machineIdFile(n)+':/etc/machine-id:ro';
 if(selftest){
  if(mounts.length)throw Error('Strict workload mount refused');
 }else if(!mounts.includes(wantPasswd)||!mounts.includes(wantGroup)||!mounts.includes(wantMachine))throw Error('Strict workload identity mount refused');
 if(!exec&&!selftest&&loginOnly){
  if(!mounts.includes(wantHome))throw Error('Strict workload home mount refused');
  for(const m of mounts)if(m!==wantHome&&m!==wantPasswd&&m!==wantGroup&&m!==wantMachine)throw Error('Strict workload mount refused');
  if(JSON.stringify(p.command)!==JSON.stringify(['claude','auth','login']))throw Error('Strict workload argument refused');
 }
 if(!exec&&!selftest&&!loginOnly){
  if(!mounts.includes(wantHome))throw Error('Strict workload home mount refused');
  const ws=mounts.filter(m=>m.split(':')[1]==='/workspace');
  if(ws.length!==1||ws[0].split(':').length!==2)throw Error('Strict workload workspace mount refused');
  let wsReal=ws[0].split(':')[0];try{wsReal=fs.realpathSync(wsReal);}catch{}
  for(const m of mounts){const parts=m.split(':');
   if(m===wantHome||m===wantPasswd||m===wantGroup||m===wantMachine)continue;
   if(m===ws[0])continue;
   if(parts.length!==3||parts[2]!=='ro'||!path.isAbsolute(parts[0])||!parts[1].startsWith('/workspace/')||forbiddenMount(parts[0]))throw Error('Strict workload mount refused');
   let srcReal=parts[0];try{srcReal=fs.realpathSync(parts[0]);}catch{throw Error('Strict workload mount refused');}
   const rel=path.relative(wsReal,srcReal);if(!rel||rel.startsWith('..')||path.isAbsolute(rel))throw Error('Strict workload mount refused');
  }
 }
 if(exec){
  if(f['-t'])throw Error('Strict workload argument refused');
  if(!mounts.includes(wantHome))throw Error('Strict workload home mount missing');
  if(envMap.CLAUDE_CONFIG_DIR&&envMap.CLAUDE_CONFIG_DIR!==`/home/${user}/.claude`)throw Error('Strict workload CLAUDE_CONFIG_DIR refused');
  const w=f['-w']||[];if(w.length!==1||!(sameBindTarget(w[0],mounts,user)||homeOnly(w[0])))throw Error('Strict workload folder must be a mounted host folder');
  if('ORCA_CHAT_SCRATCH_DIR' in envMap){
   const sd=envMap.ORCA_CHAT_SCRATCH_DIR;
   if(!path.isAbsolute(sd)||sd.includes(':')||forbiddenMount(sd,n)||!sameBindTarget(sd,mounts,user))throw Error('Strict workload environment refused');
  }
  const gitCfgKeys=Object.keys(envMap).filter(k=>/^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+)$/.test(k));
  if(gitCfgKeys.length){
   const cnt=Number(envMap.GIT_CONFIG_COUNT);
   if(!Number.isInteger(cnt)||cnt<1||cnt>16||gitCfgKeys.length!==1+cnt*2)throw Error('Strict workload environment refused');
   for(let giIdx=0;giIdx<cnt;giIdx++){
    const kv=envMap[`GIT_CONFIG_KEY_${giIdx}`],vv=envMap[`GIT_CONFIG_VALUE_${giIdx}`];
    if(kv!=='safe.directory'||!path.isAbsolute(vv||'')||vv.includes(':')||forbiddenMount(vv,n)||!sameBindTarget(vv,mounts,user))throw Error('Strict workload environment refused');
   }
  }
  const envConf=cfg.load(n).configDir;
  for(const m of mounts){const parts=m.split(':');
   if(m===wantHome||m===wantPasswd||m===wantGroup||m===wantMachine)continue;
   if(parts.length===3&&parts[1]===hostBridgeContainerPath&&parts[2]==='ro'&&hostBridge&&parts[0]===hostBridge.mcpConfigHostPath)continue;
   if(parts.length===2&&parts[1]===`/home/${user}/.claude`&&aliasOf(parts[0],envConf))continue;
   const appPluginRo=parts.length===3&&parts[2]==='ro'&&isAllowedAppBundlePluginDir(parts[0],parts[1]);
   if(!path.isAbsolute(parts[0])||!path.isAbsolute(parts[1])||!aliasOf(parts[0],parts[1])||parts.length>3||(parts.length===3&&parts[2]!=='ro')||(!appPluginRo&&(forbiddenMount(parts[0],n)||forbiddenMount(parts[1],n))))throw Error('Strict workload mount refused');
  }
 }
 if((selftest?JSON.stringify(p.command)!==JSON.stringify(['bash','-c',SELFTEST_SCRIPT]):p.command[0]!=='claude')||args.some(x=>/docker\.sock/.test(x)||['--privileged','--cap-add'].includes(x)))throw Error('Strict workload argument refused');
}
function egressArgs(c,{image=IMAGE}={}){if(!Number.isSafeInteger(c.guardPort)||c.guardPort<1024||c.guardPort>65535)throw Error('Invalid Guard port');const n=names(c.name);return ['run','-d','--rm','--name',n.egress,'--label',n.label,'--label',HOME_LABEL+'='+homeID(),'--cap-drop','ALL','--security-opt','no-new-privileges','--read-only','--user','1000:1000','--network','bridge','--entrypoint','socat',image,'TCP-LISTEN:3128,fork,reuseaddr',`TCP:host.docker.internal:${c.guardPort}`];}
function assertEgress(args,c){const p=parseRun(args);if(p.image!==IMAGE&&!/^sha256:[a-f0-9]{64}$/.test(p.image))throw Error('Strict image refused');if(JSON.stringify(args)!==JSON.stringify(egressArgs(c,{image:p.image})))throw Error('Strict egress arguments refused; target must be this environment Guard');}
function ideBridgeArgs(c,{image=IMAGE,name,idePort,gatePort}={}){
 const n=names(c.name);
 if(typeof name!=='string'||!name.startsWith(`cac-${n.id}-ide-`)||!/^[a-f0-9]{8}$/.test(name.slice(`cac-${n.id}-ide-`.length)))throw Error('Invalid IDE bridge container name');
 if(!Number.isSafeInteger(idePort)||idePort<10000||idePort>65535||!Number.isSafeInteger(gatePort)||gatePort<1024||gatePort>65535)throw Error('Invalid IDE bridge port');
 return ['run','-d','--rm','--name',name,'--label',n.label,'--label',HOME_LABEL+'='+homeID(),'--cap-drop','ALL','--security-opt','no-new-privileges','--read-only','--user','1000:1000','--network','bridge','--entrypoint','socat',image,`TCP-LISTEN:${idePort},fork,reuseaddr`,`TCP:host.docker.internal:${gatePort}`];
}
function assertIdeBridge(args,c,{name,idePort,gatePort}={}){
 const p=parseRun(args);
 if(p.image!==IMAGE&&!/^sha256:[a-f0-9]{64}$/.test(p.image))throw Error('Strict image refused');
 if(JSON.stringify(args)!==JSON.stringify(ideBridgeArgs(c,{image:p.image,name,idePort,gatePort})))throw Error('Strict IDE bridge arguments refused; target must be the authenticated IDE gate');
}
function hostBridgeArgs(c,{image=IMAGE,name,bridgePort,gatePort}={}){
 const n=names(c.name);
 if(typeof name!=='string'||!name.startsWith(`cac-${n.id}-host-`)||!/^[a-f0-9]{8}$/.test(name.slice(`cac-${n.id}-host-`.length)))throw Error('Invalid host bridge container name');
 if(!Number.isSafeInteger(bridgePort)||bridgePort<10000||bridgePort>65535||!Number.isSafeInteger(gatePort)||gatePort<1024||gatePort>65535)throw Error('Invalid host bridge port');
 return ['run','-d','--rm','--name',name,'--label',n.label,'--label',HOME_LABEL+'='+homeID(),'--cap-drop','ALL','--security-opt','no-new-privileges','--read-only','--user','1000:1000','--network','bridge','--entrypoint','socat',image,`TCP-LISTEN:${bridgePort},fork,reuseaddr`,`TCP:host.docker.internal:${gatePort}`];
}
function assertHostBridge(args,c,{name,bridgePort,gatePort}={}){
 const p=parseRun(args);
 if(p.image!==IMAGE&&!/^sha256:[a-f0-9]{64}$/.test(p.image))throw Error('Strict image refused');
 if(JSON.stringify(args)!==JSON.stringify(hostBridgeArgs(c,{image:p.image,name,bridgePort,gatePort})))throw Error('Strict host bridge arguments refused; target must be the authenticated host bridge gate');
}
// ---------- container backend: same-path exec for Cindy, the VSCode panel and bin/claude ----------
// An environment whose backend is "container" starts every Claude (terminal,
// local hosts through bin/claude, the dedicated VSCode panel) as the Linux
// binary in this environment's isolated container. Device identifiers come
// from the container (strict/identity.json), never from this Mac; the only way
// out stays the egress container in front of this environment's Guard.
const EXEC_PASS=new Set(['CLAUDE_CODE_ENTRYPOINT','CLAUDE_AGENT_SDK_VERSION','CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS','CLAUDE_CODE_ENABLE_BG_SHELL_PRESSURE_REAP','CLAUDE_CODE_MAX_CONTEXT_TOKENS','CLAUDE_CODE_AUTO_COMPACT_WINDOW','CLAUDE_AUTOCOMPACT_PCT_OVERRIDE','CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING','CLAUDE_CODE_ENABLE_TODO_TOOLS','CLAUDE_CODE_DISABLE_CRON','CLAUDE_STREAM_IDLE_TIMEOUT_MS','CLAUDE_ENABLE_STREAM_WATCHDOG','CLAUDE_CODE_SKIP_FAST_MODE_NETWORK_ERRORS','CLAUDE_CODE_ATTRIBUTION_HEADER','CLAUDE_CODE_MAX_OUTPUT_TOKENS','MAX_THINKING_TOKENS','COLORTERM','MCP_TOOL_TIMEOUT']);
const EXEC_ENV=new RegExp('^(?:TZ|LANG|LANGUAGE|LC_[A-Z]+|TERM|HOME|USER|LOGNAME|EXIT_PROXY|DISABLE_AUTOUPDATER|DISABLE_TELEMETRY|DISABLE_ERROR_REPORTING|CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC|OTEL_SDK_DISABLED|CLAUDE_CONFIG_DIR|CAC_IDE_BRIDGE_HOST|CAC_IDE_BRIDGE_PORT|CLAUDE_CODE_SSE_PORT|ENABLE_IDE_INTEGRATION|CLAUDE_CODE_IDE_SKIP_VALID_CHECK|CAC_HOST_BRIDGE_HOST|CAC_HOST_BRIDGE_PORT|ORCA_CHAT_SCRATCH_DIR|GIT_CONFIG_COUNT|GIT_CONFIG_KEY_\\d+|GIT_CONFIG_VALUE_\\d+|'+[...EXEC_PASS].join('|')+')=[^\\0\\n]*$');
const backendFile=n=>path.join(cfg.envDir(n),'strict','backend.json');
const extraMountsFile=n=>path.join(cfg.envDir(n),'strict','extra-mounts.json');
const hostBridgeFile=n=>path.join(cfg.envDir(n),'strict','host-bridge.json');
const identityFile=n=>path.join(cfg.envDir(n),'strict','identity.json');
const machineIdFile=n=>path.join(cfg.envDir(n),'strict','machine-id');
const passwdFile=n=>path.join(cfg.envDir(n),'strict','passwd');
const groupFile=n=>path.join(cfg.envDir(n),'strict','group');
function extraMounts(n){
 const f=extraMountsFile(cfg.name(n));
 if(!fs.existsSync(f))return {schema:1,environment:n,mounts:[]};
 const r=privateJSON(f);
 if(r.schema!==1||!Array.isArray(r.mounts)||r.mounts.length>16)throw Error('附加共享目录记录无效');
 const mounts=r.mounts.map(item=>{
  if(!item||typeof item!=='object'||typeof item.path!=='string'||!path.isAbsolute(item.path)||/[\0\r\n:]/.test(item.path))throw Error('附加共享目录路径无效');
  return {path:path.resolve(item.path),readOnly:item.readOnly!==false};
 });
 return {schema:1,environment:n,mounts};
}
function setExtraMounts(n,list,deps={}){
 cfg.name(n);
 if(!Array.isArray(list)||list.length>16)throw Error('附加共享目录最多 16 个');
 const hostExec=require('./host-exec-files.cjs'),seen=new Set(),clean=[];
 for(const item of list){
  if(!item||typeof item!=='object'||typeof item.path!=='string'||!item.path.trim())throw Error('附加共享目录路径不能为空');
  if(!path.isAbsolute(item.path)||/[\0\r\n:]/.test(item.path))throw Error('附加共享目录必须是绝对路径且不能包含冒号：'+item.path);
  const real=realPath(item.path,'附加共享目录');
  if(!fs.statSync(real).isDirectory())throw Error('附加共享目录必须是文件夹：'+item.path);
  if(forbiddenMount(real,n)||forbiddenMount(path.resolve(item.path),n))throw Error('附加共享目录不能放进隔离容器：'+item.path);
  const readOnly=item.readOnly!==false;
  if(!readOnly){const safety=hostExec.isUnsafeProjectRoot(real);if(safety.unsafe)throw Error(safety.reason);}
  if(seen.has(real))continue;
  seen.add(real);clean.push({path:real,readOnly});
 }
 return locked(()=>{
  const record={schema:1,environment:n,mounts:clean,updatedAt:new Date().toISOString()};
  io.mkdir(path.dirname(extraMountsFile(n)));
  io.write(extraMountsFile(n),record);
  return record;
 },deps);
}
function hostBridgeConfig(n){
 const hb=require('./container-host-bridge.cjs'),f=hostBridgeFile(cfg.name(n));
 if(!fs.existsSync(f))return {environment:n,...hb.normalizeConfig(null)};
 const r=privateJSON(f);
 if(r.schema!==1)throw Error('本机能力桥接配置记录无效');
 return {environment:n,...hb.normalizeConfig(r)};
}
function setHostBridgeConfig(n,patch,deps={}){
 cfg.name(n);
 const hb=require('./container-host-bridge.cjs');
 return locked(()=>{
  const current=fs.existsSync(hostBridgeFile(n))?privateJSON(hostBridgeFile(n)):null;
  const next=hb.validateConfigPatch(current,patch);
  const record={...next,environment:n,updatedAt:new Date().toISOString()};
  io.mkdir(path.dirname(hostBridgeFile(n)));
  io.write(hostBridgeFile(n),record);
  return record;
 },deps);
}
function backend(n){const f=backendFile(cfg.name(n));if(!fs.existsSync(f))return 'native';const r=privateJSON(f);if(r.schema!==1||!['native','container'].includes(r.backend))throw Error('Claude 运行位置记录无法核对，请在 CC Care 重新选择');return r.backend;}
function setBackend(n,value,deps={}){cfg.name(n);if(!['native','container'].includes(value))throw Error('Claude 运行位置只能是 native 或 container');return locked(()=>{io.mkdir(path.dirname(backendFile(n)));io.write(backendFile(n),{schema:1,backend:value,at:new Date().toISOString()});return {environment:n,backend:value};},deps);}
// Existing Linux environments keep their identity. New records use Linux defaults.
function identity(n,deps={}){
 const f=identityFile(n),gi=require('./guest-identity.cjs');
 if(fs.existsSync(f)){
  const r=privateJSON(f);if(r.schema!==1)throw Error('容器设备身份记录无效');
  if(!r.username){const fresh=(deps.createIdentity||gi.create)(),upgraded={...r,username:fresh.username};gi.validate(upgraded);io.write(f,upgraded);return upgraded;}
  return gi.validate(r);
 }
 const record={schema:1,...gi.validate((deps.createIdentity||gi.create)()),createdAt:new Date().toISOString()};
 io.mkdir(path.dirname(f));io.write(f,record);return record;
}
const IDENTITY_LINKAGE_WARNING='已更换容器设备身份（主机名、MAC、machine-id 与容器用户名）。如果继续登录旧账号或保留原登录资料，新设备身份仍可能与原账号关联；如需彻底隔离，请同时清理本环境 Claude 登录与设备状态、重置容器数据卷并换用独立账号。';
const IDENTITY_RESET_COMPLETE_NOTE='已更换容器设备身份，并清除本环境的容器登录凭据、设备密钥、账号绑定、专用 VSCode 设备标识缓存与旧版 .claude.json 设备状态（项目源码、settings.json 与对话记录已保留）。请重新登录新的独立账号，并建议同步清理本环境专用 Firefox 数据或更换独立出口节点。';
function identityStatus(n){
 cfg.name(n);const f=identityFile(n);
 if(!fs.existsSync(f))return {environment:n,exists:false};
 const r=identity(n);
 return {environment:n,exists:true,hostname:r.hostname,username:r.username,createdAt:r.createdAt||null};
}
function isClaudeMetaFile(name,relative){
 return (name==='.claude.json'&&!relative)||/^\.claude\.json\.(?:backup|bak|corrupted)(?:[.-][\w-]+)*$/i.test(name);
}
// Pre-validate every Claude state and account binding file before mutating the
// volume or identity record, so a symlink or foreign configDir aborts cleanly.
function collectClaudeIdentityResetPlan(n){
 const envDir=cfg.envDir(n),configDir=path.join(envDir,'.claude'),managedFile=path.join(envDir,'managed.json');
 const c=fs.existsSync(managedFile)?cfg.load(n):null;
 if(c&&c.configDir!==configDir)throw Error('清理登录与设备状态只支持当前环境自己的 Claude 资料目录');
 const metaEntries=[],accountFiles=[];
 for(const relative of ['','backups']){
  const dir=path.join(configDir,relative);
  io.safe(dir);
  if(!fs.existsSync(dir))continue;
  for(const name of fs.readdirSync(dir)){
   if(!isClaudeMetaFile(name,relative))continue;
   const file=path.join(dir,name);
   io.safe(file);
   if(!fs.lstatSync(file).isFile())throw Error('旧 Claude 客户端资料类型无法核对');
   metaEntries.push({dir,relative,name,file});
  }
 }
 const credPath=path.join(configDir,'.credentials.json');
 io.safe(credPath);
 let credentialsFile=null;
 if(fs.existsSync(credPath)){
  if(!fs.lstatSync(credPath).isFile())throw Error('旧 Claude 登录凭据类型无法核对');
  credentialsFile=credPath;
 }
 const deviceKeys=require('./environment-credentials.cjs').deviceKeyFiles(n);
 const accountsDir=path.join(envDir,'accounts');
 io.safe(accountsDir);
 let hasAccountBinding=false;
 if(fs.existsSync(accountsDir)){
  for(const name of ['binding.json','last-observation.json']){
   const file=path.join(accountsDir,name);
   io.safe(file);
   if(!fs.existsSync(file))continue;
   if(!fs.lstatSync(file).isFile())throw Error('旧账号绑定记录类型无法核对');
   if(name==='binding.json')hasAccountBinding=true;
   accountFiles.push(file);
  }
  const plansDir=path.join(accountsDir,'plans');
  io.safe(plansDir);
  if(fs.existsSync(plansDir)){
   for(const name of fs.readdirSync(plansDir)){
    if(!name.endsWith('.json'))continue;
    const file=path.join(plansDir,name);
    io.safe(file);
    if(!fs.lstatSync(file).isFile())throw Error('旧账号预览记录类型无法核对');
    accountFiles.push(file);
   }
  }
 }
 const vscodeStorageFiles=[];
 const vscodeGlobalStorage=path.join(envDir,'vscode','user-data','User','globalStorage');
 io.safe(vscodeGlobalStorage);
 if(fs.existsSync(vscodeGlobalStorage)){
  for(const name of ['storage.json','state.vscdb','state.vscdb.backup','state.vscdb-wal','state.vscdb-shm']){
   const file=path.join(vscodeGlobalStorage,name);
   io.safe(file);
   if(!fs.existsSync(file))continue;
   if(!fs.lstatSync(file).isFile())throw Error('专用 VSCode 设备标识缓存类型无法核对');
   vscodeStorageFiles.push(file);
  }
 }
 return {c,metaEntries,credentialsFile,deviceKeys,accountFiles,hasAccountBinding,vscodeStorageFiles};
}
function rotateIdentity(n,opts={}){
 cfg.name(n);const {resetVolume=false,resetClaudeState=false,...deps}=opts||{};
 const withOuterLock=resetClaudeState?(deps.withSessionLock||(deps.withLock?fn=>fn():require('./environment-sessions.cjs').withLock)):(fn=>fn());
 return withOuterLock(()=>locked(()=>{
  if(sessionStatus(n,deps).length)throw Error('请先退出这个环境的所有隔离容器，再更换设备身份');
  if(resetClaudeState){
   const observed=(deps.inspectSessions||require('./environment-sessions.cjs').inspect)(n);
   if(observed.busy||observed.sessions.some(s=>!['guard-service','guard','private-engine'].includes(s.kind)))throw Error('请先退出这个环境的 Claude 命令行、Cindy 任务、专用 VSCode 和 Firefox，再清理登录与设备状态');
  }
  const gi=require('./guest-identity.cjs'),f=identityFile(n);
  let previous=null;try{if(fs.existsSync(f))previous=privateJSON(f);}catch{}
  const make=deps.createIdentity||gi.create;
  let fresh=gi.validate(make());
  if(!deps.createIdentity&&previous){
   for(let i=0;i<8&&(fresh.hostname===previous.hostname||fresh.username===previous.username);i++)fresh=gi.validate(make());
  }
  const claudePlan=resetClaudeState?collectClaudeIdentityResetPlan(n):null;
  const legacyDeviceKeys=!resetClaudeState&&resetVolume?require('./environment-credentials.cjs').deviceKeyFiles(n):[];
  const releaseData=claudePlan?.c?(deps.acquireData||require('./data-access.cjs').acquire)(claudePlan.c):()=>{};
  try{
   let volumeReset=false;
   if(resetVolume){
    const r=state(n),all=connections(deps),nm=names(n);
    const targetContexts=r.contexts.length?r.contexts:all.filter(s=>s.available).map(s=>s.context);
    for(const context of targetContexts){
     const s=all.find(x=>x.context===context&&x.available);
     if(!s)throw Error('请打开原容器软件，再重置隔离容器数据卷');
     if(s.context==='embedded-vz'&&s.idle)throw Error('内置虚拟机当前已休眠，请先启动内置虚拟机后再重置隔离容器数据卷');
     if(recordedMismatch(s,n,r,deps))throw Error('隔离容器身份与运行记录不一致，已保留现场');
     const vol=inspect(s,'volume',nm.volume,deps);
     if(!vol)continue;
     if(!owned(vol,'volume',n)&&!(defaultHome()&&!Object.keys(vol.Labels||{}).length))throw Error('容器隔离数据卷归属无法核对，已停止重置');
     exec(s.binary,s.context,['volume','rm',nm.volume],{deps});
     if(inspect(s,'volume',nm.volume,deps))throw Error('容器隔离数据卷未确认删除，请重试');
     volumeReset=true;
    }
   }
   let claudeStateReset=false,clearedCredentials=false,archivedClaudeMetaCount=0,clearedDeviceKeysCount=0,clearedAccountBinding=false,clearedVscodeStateCount=0;
   if(claudePlan){
    if(claudePlan.metaEntries.length){
     const archive=path.join(cfg.envDir(n),'strict','identity-reset-archive');
     io.mkdir(archive);
     const target=fs.mkdtempSync(path.join(archive,'reset-'));
     fs.chmodSync(target,0o700);
     for(const e of claudePlan.metaEntries){
      const dest=path.join(target,e.relative);
      io.mkdir(dest);
      fs.chmodSync(e.file,0o600);
      io.rename(e.file,path.join(dest,e.name));
      archivedClaudeMetaCount++;
     }
    }
    if(claudePlan.credentialsFile&&fs.existsSync(claudePlan.credentialsFile)){
     io.unlink(claudePlan.credentialsFile);
     clearedCredentials=true;
    }
    for(const file of claudePlan.deviceKeys){
     io.unlink(file);
     clearedDeviceKeysCount++;
    }
    for(const file of claudePlan.accountFiles)io.unlink(file);
    for(const file of claudePlan.vscodeStorageFiles){
     io.unlink(file);
     clearedVscodeStateCount++;
    }
    clearedAccountBinding=claudePlan.hasAccountBinding;
    claudeStateReset=true;
   }else if(resetVolume){
    for(const file of legacyDeviceKeys){
     io.unlink(file);
     clearedDeviceKeysCount++;
    }
   }
   const record={schema:1,...fresh,createdAt:new Date().toISOString()};
   io.mkdir(path.dirname(f));io.write(f,record);
   for(const file of [machineIdFile(n),passwdFile(n),groupFile(n)])try{if(fs.existsSync(file))fs.unlinkSync(file);}catch{}
   return {environment:n,hostname:record.hostname,username:record.username,createdAt:record.createdAt,volumeReset,claudeStateReset,clearedCredentials,archivedClaudeMetaCount,clearedDeviceKeysCount,clearedAccountBinding,clearedVscodeStateCount,accountLinkageWarning:claudeStateReset?IDENTITY_RESET_COMPLETE_NOTE:IDENTITY_LINKAGE_WARNING};
  }finally{releaseData();}
 },deps));
}
function writeMachineId(n,id){const f=machineIdFile(n),want=id.machineId+'\n';io.mkdir(path.dirname(f));io.safe(f);if(!fs.existsSync(f)||fs.readFileSync(f,'utf8')!==want)cfg.atomic(f,want,0o644);return f;}
function writePasswdFiles(n,id){
 const gi=require('./guest-identity.cjs');if(!gi.validateUsername(id?.username))throw Error('容器用户名无效');
 const u=id.username,pf=passwdFile(n),gf=groupFile(n);
 const wantPasswd=[
  'root:x:0:0:root:/root:/bin/bash',
  'daemon:x:1:1:daemon:/usr/sbin:/usr/sbin/nologin',
  'bin:x:2:2:bin:/bin:/usr/sbin/nologin',
  'sys:x:3:3:sys:/dev:/usr/sbin/nologin',
  'sync:x:4:65534:sync:/bin:/bin/sync',
  'nobody:x:65534:65534:nobody:/nonexistent:/usr/sbin/nologin',
  '_apt:x:42:65534::/nonexistent:/usr/sbin/nologin',
  `${u}:x:1000:1000::/home/${u}:/bin/bash`,''
 ].join('\n');
 const wantGroup=[
  'root:x:0:',
  'daemon:x:1:',
  'bin:x:2:',
  'sys:x:3:',
  'nogroup:x:65534:',
  `${u}:x:1000:`,''
 ].join('\n');
 io.mkdir(path.dirname(pf));
 io.safe(pf);if(!fs.existsSync(pf)||fs.readFileSync(pf,'utf8')!==wantPasswd)cfg.atomic(pf,wantPasswd,0o644);
 io.safe(gf);if(!fs.existsSync(gf)||fs.readFileSync(gf,'utf8')!==wantGroup)cfg.atomic(gf,wantGroup,0o644);
 return {passwd:pf,group:gf};
}
// Mounting must never hand the container credentials, system folders or another environment.
function forbiddenMount(p,ownEnv=null){
 const home=os.homedir(),cac=path.resolve(cfg.home()),r=path.resolve(p);
 if(r==='/'||r===home||r===path.dirname(home)||/:/.test(r)||/docker\.sock|\.orbstack\/run/i.test(r))return true;
 if(['/System','/Library','/Applications','/bin','/sbin','/usr','/etc','/private/etc','/dev','/Volumes','/private/var/db'].some(x=>r===x||r.startsWith(x+'/')))return true;
 for(const x of ['.ssh','.aws','.gnupg','.docker','.orbstack','.kube','.config/gh','.netrc','.cccare-license','Library/Keychains','Library/Application Support/com.apple.TCC','Library/Cookies','Library/Mail','Library/Messages'])if(r===path.join(home,x)||r.startsWith(path.join(home,x)+'/'))return true;
 // Inside CC Care's data only this environment's own Claude folder may be shared.
 let real=cac;try{real=fs.realpathSync(cac);}catch{}
 for(const root of new Set([cac,real]))if(r===root||r.startsWith(root+'/')){
  const m=/^\/envs\/([^/]+)\/\.claude(?:\/|$)/.exec(r.slice(root.length));
  if(!m)return true;
  if(ownEnv&&m[1]!==ownEnv)return true;
  return false;
 }
 return false;
}
const sameBindTarget=(dir,mounts,user)=>mounts.some(m=>{const b=m.split(':')[1];return path.isAbsolute(b)&&b!=='/home/claude'&&b!==`/home/${user}`&&b!==`/home/${user}/.claude`&&b!=='/etc/machine-id'&&b!=='/etc/passwd'&&b!=='/etc/group'&&b!=='/run/local-mcp/config.json'&&(dir===b||dir.startsWith(b.endsWith('/')?b:b+'/'));});
// A host path is shared at the path the launcher named; on macOS that may be a
// link (/var -> /private/var) whose real directory is the bind source.
const aliasOf=(source,target)=>{if(source===target)return true;try{return fs.realpathSync(target)===source;}catch{return false;}};
// Tightly scoped read-only exception for bundled Claude plugin directories inside macOS
// .app/Contents/Resources (e.g. Orca's native-chat-visuals). Never writable, never exposes
// the .app bundle root/executables, and requires a real non-symlink .claude-plugin/plugin.json.
function isAllowedAppBundlePluginDir(realTarget,shown){
 if(!realTarget||!shown||realTarget.includes(':')||shown.includes(':'))return false;
 const homeApps=path.join(os.homedir(),'Applications');
 const roots=['/Applications',homeApps];
 const validAppResPath=p=>{
  const norm=path.resolve(p);
  for(const base of roots){
   const rel=path.relative(base,norm);
   if(!rel||rel.startsWith('..')||path.isAbsolute(rel))continue;
   const segs=rel.split(path.sep);
   if(segs.length>=4&&segs[0].endsWith('.app')&&segs[1]==='Contents'&&segs[2]==='Resources'&&segs.slice(3).every(s=>s&&s!=='.'&&s!=='..'))return true;
  }
  return false;
 };
 if(!validAppResPath(realTarget)||!validAppResPath(shown))return false;
 try{
  const dirSt=fs.lstatSync(realTarget);
  if(!dirSt.isDirectory()||dirSt.isSymbolicLink())return false;
  const pluginJson=path.join(realTarget,'.claude-plugin','plugin.json');
  const pjSt=fs.lstatSync(pluginJson);
  if(!pjSt.isFile()||pjSt.isSymbolicLink()||pjSt.size>65536)return false;
  if(fs.realpathSync(pluginJson)!==path.join(fs.realpathSync(realTarget),'.claude-plugin','plugin.json'))return false;
  return true;
 }catch{return false;}
}
const PATH_FLAGS={'--add-dir':false,'--plugin-dir':true,'--settings':true,'--mcp-config':true,'--system-prompt-file':true,'--append-system-prompt-file':true};
function realPath(p,what,{allowAppPlugin=false}={}){let r;try{r=fs.realpathSync(p);}catch{throw Error(what+'不存在：'+p);}if(forbiddenMount(r)&&!(allowAppPlugin&&isAllowedAppBundlePluginDir(r,path.resolve(p))))throw Error(what+'不能放进隔离容器（系统目录、主目录本身、凭据目录或 CC Care 资料）：'+r);return r;}
// Same-path binds: working folder (rw), the environment's Claude folder (rw:
// account and history stay where local hosts read them) and every host path a
// launcher names in its arguments (read-only except --add-dir).
// Local hosts hand over directories of links (Cindy's skills point into its
// own Application Support). Inside the container a link only resolves when its
// target is mounted at the same path, so read-only arguments also mount the
// link targets found within 4 levels (at most 64), read-only, same checks.
const LINK_DEPTH=4,LINK_LIMIT=64;
function linkTargets(root){
 const out=new Map(),inside=p=>p===root||p.startsWith(root+'/');
 const walk=(dir,depth)=>{let entries;try{entries=fs.readdirSync(dir,{withFileTypes:true});}catch{return;}
  for(const e of entries){const p=path.join(dir,e.name);
   if(e.isSymbolicLink()){let t,shown;try{t=fs.realpathSync(p);shown=path.resolve(dir,fs.readlinkSync(p));}catch{continue;}if(inside(t)||out.has(shown))continue;
    if(out.size>=LINK_LIMIT)throw Error('传给隔离容器的目录里链接太多');
    if(forbiddenMount(t)||forbiddenMount(shown))throw Error('传给隔离容器的目录链接到了不能共享的位置：'+t);out.set(shown,t);}
   else if(e.isDirectory()&&depth<LINK_DEPTH)walk(p,depth+1);}};
 walk(root,1);return [...out].map(([shown,source])=>({path:shown,source}));
}
// The home folder itself is never shared; a local host task started there (a
// general chat) runs at the same path with nothing of the home folder visible.
const homeOnly=dir=>{try{return dir===fs.realpathSync(os.homedir());}catch{return false;}};
function execBinds(c,cwd,args,opts={}){
 const hostExec=require('./host-exec-files.cjs'),id=opts.identity||identity(c.name,opts);
 const binds=new Map(),add=(source,readOnly,shown=source)=>{const old=binds.get(shown);if(old&&old.source!==source)throw Error('隔离容器挂载位置冲突：'+shown);binds.set(shown,{path:shown,source,readOnly:old?old.readOnly||readOnly:readOnly});};
 const addProjectOverlays=(dir,containerRoot)=>{for(const ov of hostExec.projectOverlayMounts(dir,containerRoot,{envName:c.name}))add(ov.source,true,ov.path);};
 const addWorktreeBinds=(dir)=>{
  const wt=hostExec.worktreeGitBinds(dir);
  for(const m of wt.mounts){
   if(m.source.includes(':')||m.path.includes(':')||forbiddenMount(m.source,c.name)||forbiddenMount(m.path,c.name))throw Error('Git 工作树目录无法放进隔离容器：'+m.source);
   add(m.source,false,m.path);
  }
  for(const ov of wt.overlays)add(ov.source,true,ov.path);
 };
 {let r;try{r=fs.realpathSync(cwd);}catch{throw Error('工作文件夹不存在：'+cwd);}if(!homeOnly(r)){const realDir=realPath(cwd,'工作文件夹');const safety=hostExec.isUnsafeProjectRoot(realDir);if(safety.unsafe)throw Error(safety.reason);add(realDir,false);addProjectOverlays(realDir,realDir);addWorktreeBinds(realDir);}}
 for(const item of extraMounts(c.name).mounts){
  if(!fs.existsSync(item.path))continue;
  const target=realPath(item.path,'附加共享目录');
  if(forbiddenMount(target,c.name)||forbiddenMount(item.path,c.name))throw Error('附加共享目录不能放进隔离容器：'+item.path);
  if(!item.readOnly){const safety=hostExec.isUnsafeProjectRoot(target);if(safety.unsafe)throw Error(safety.reason);}
  add(target,Boolean(item.readOnly));
  if(!item.readOnly){addProjectOverlays(target,target);addWorktreeBinds(target);}
 }
 io.mkdir(c.configDir);const conf=fs.realpathSync(c.configDir);if(forbiddenMount(conf,c.name))throw Error('环境的 Claude 资料目录无法放进隔离容器');add(conf,false,`/home/${id.username}/.claude`);
 for(let i=0;i<args.length;i++){
  const a=args[i];if(a==='--')break;const m=/^(--[a-z-]+)(?:=([\s\S]*))?$/.exec(a);if(!m||!Object.hasOwn(PATH_FLAGS,m[1]))continue;
  const value=m[2]!==undefined?m[2]:args[++i];if(typeof value!=='string'||!value)continue;
  if((m[1]==='--settings'||m[1]==='--mcp-config')&&value.trim().startsWith('{'))continue;
  if(!path.isAbsolute(value))throw Error(m[1]+' 在隔离容器中需要绝对路径');
  const allowAppPlugin=m[1]==='--plugin-dir';
  const target=realPath(value,m[1]+' 指向的位置',{allowAppPlugin}),shown=path.resolve(value);
  const appPluginOk=allowAppPlugin&&isAllowedAppBundlePluginDir(target,shown);
  if(!appPluginOk&&(forbiddenMount(target,c.name)||forbiddenMount(shown,c.name)))throw Error(m[1]+' 指向的位置不能放进隔离容器：'+shown);
  if(!PATH_FLAGS[m[1]]&&fs.statSync(target).isDirectory()){const safety=hostExec.isUnsafeProjectRoot(target);if(safety.unsafe)throw Error(safety.reason);}
  add(target,PATH_FLAGS[m[1]],shown);
  if(!PATH_FLAGS[m[1]]&&fs.statSync(target).isDirectory()){addProjectOverlays(target,shown);addWorktreeBinds(target);}
  if(PATH_FLAGS[m[1]]&&fs.statSync(target).isDirectory())for(const linked of linkTargets(target))add(linked.source,true,linked.path);
 }
 return [...binds.values()];
}
function execEnv(c,base=process.env,opts={}){
 const id=opts.identity||identity(c.name,opts),homeDir=`/home/${id.username}`;
 const out=regionEnv(c);Object.assign(out,{HOME:homeDir,USER:id.username,LOGNAME:id.username,CLAUDE_CONFIG_DIR:`${homeDir}/.claude`,TERM:base.TERM||'xterm-256color'});
 for(const k of EXEC_PASS){
  if(typeof base[k]!=='string'||/[\0\n]/.test(base[k]))continue;
  if(k==='MCP_TOOL_TIMEOUT'&&!/^\d{4,7}$/.test(base[k]))continue;
  if((k==='CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS'||k==='CLAUDE_CODE_ENABLE_BG_SHELL_PRESSURE_REAP')&&!/^[01]$/.test(base[k]))continue;
  out[k]=base[k];
 }
 if(Array.isArray(opts.binds)&&opts.binds.length){
  const mountedWritableDirs=[];
  for(const b of opts.binds){
   if(b.readOnly||b.path===`${homeDir}/.claude`)continue;
   try{if(!fs.statSync(b.source||b.path).isDirectory())continue;}catch{continue;}
   if(!mountedWritableDirs.includes(b.path))mountedWritableDirs.push(b.path);
  }
  if(typeof base.ORCA_CHAT_SCRATCH_DIR==='string'&&!/[\0\n:]/.test(base.ORCA_CHAT_SCRATCH_DIR)&&path.isAbsolute(base.ORCA_CHAT_SCRATCH_DIR)&&!forbiddenMount(base.ORCA_CHAT_SCRATCH_DIR,c.name)){
   const sd=path.resolve(base.ORCA_CHAT_SCRATCH_DIR);
   if(mountedWritableDirs.some(d=>sd===d||sd.startsWith(d.endsWith('/')?d:d+'/')))out.ORCA_CHAT_SCRATCH_DIR=sd;
  }
  // VirtioFS preserves host macOS UID (e.g. 501) while the container runs as UID 1000.
  // Trust only the exact mounted writable project/worktree dirs (never wildcard '*').
  const safeDirs=mountedWritableDirs.filter(d=>!d.includes(':')&&!forbiddenMount(d,c.name)).slice(0,16);
  if(safeDirs.length){
   out.GIT_CONFIG_COUNT=String(safeDirs.length);
   for(let i=0;i<safeDirs.length;i++){
    out[`GIT_CONFIG_KEY_${i}`]='safe.directory';
    out[`GIT_CONFIG_VALUE_${i}`]=safeDirs[i];
   }
  }
 }
 if(opts.ideBridge){
  out.CAC_IDE_BRIDGE_HOST=opts.ideBridge.alias;
  out.CAC_IDE_BRIDGE_PORT=String(opts.ideBridge.idePort);
  out.CLAUDE_CODE_SSE_PORT=String(opts.ideBridge.idePort);
  out.ENABLE_IDE_INTEGRATION='true';
  out.CLAUDE_CODE_IDE_SKIP_VALID_CHECK='true';
 }
 if(opts.hostBridge){
  out.CAC_HOST_BRIDGE_HOST=opts.hostBridge.alias;
  out.CAC_HOST_BRIDGE_PORT=String(opts.hostBridge.bridgePort);
  if(!out.MCP_TOOL_TIMEOUT)out.MCP_TOOL_TIMEOUT=String(require('./container-host-bridge.cjs').DEFAULT_MCP_TOOL_TIMEOUT_MS);
 }
 return out;
}
// VSCode passes the extension's macOS binary first; the container never runs it.
function execCommand(args,vscode){const rest=[...args];if(vscode&&rest[0]&&path.isAbsolute(rest[0])&&/(?:^|\/)claude$/.test(rest[0]))rest.shift();return rest;}
async function execBackend(c,cwd,args,deps={}){
 const preCommand=execCommand(args,deps.vscode);
 // Fast, fail-closed version probe (zero network, zero credentials, zero container/VM wake).
 // Allows hosts such as Orca (1.5s CLI capability probe budget) to learn the exact verified
 // Linux Claude version immediately without waking the VM or requiring an active Guard.
 if(!deps.loginOnly&&!deps.watchLogin&&!deps.vscode&&preCommand.length===1&&(preCommand[0]==='--version'||preCommand[0]==='-v')){
  let pin;
  try{pin=claudeCli.verify(claudeCli.selected(c.name,deps),deps);}catch(e){throw stageError('校验 Claude 程序',e);}
  (deps.stdout||process.stdout).write(`${pin.version} (Claude Code)\n`);
  return 0;
 }
 if(c.mode==='guarded'){let g;try{g=await (deps.guardStatus||require('./guard.cjs').status)(c);}catch(e){throw stageError('检查 Guard 保护',e);}if(g.state!=='ready'||Date.now()>=g.expiresAt)throw stageError('检查 Guard 保护',Error('Guard has no fresh validated route; refusing to launch Claude'));}
 let command,id,binds,realCwd;
 try{
  command=preCommand;require('./auth-policy.cjs').assertArguments(c,command);
  id=identity(c.name,deps);binds=execBinds(c,cwd,command,{identity:id});realCwd=fs.realpathSync(cwd);
 }catch(e){throw stageError('检查启动目录与参数',e);}
 const tty=deps.tty??(!!process.stdin.isTTY&&!!process.stdout.isTTY);
 const baseEnv=deps.env||process.env;
 let ideBridge=null,gate=null,hostBridge=null,hostBridgeGate=null,finalCommand=command;
 try{
  if(deps.vscode&&deps.ideBridge!==false){
   try{
    const bridgeMod=require('./container-ide-bridge.cjs');
    const lock=(deps.discoverIdeLock||bridgeMod.discoverLock)(c,realCwd,{preferredPort:deps.preferredIdePort??baseEnv.CLAUDE_CODE_SSE_PORT,verifyPid:deps.verifyIdePid});
    if(lock){
     // File operations through VSCode may only touch the folders the container can already write.
     const roots=[...new Set(binds.filter(b=>!b.readOnly&&b.path!==`/home/${id.username}/.claude`).flatMap(b=>[b.path,b.source||b.path]))];
     gate=await (deps.createIdeGate||bridgeMod.createGate)({...lock,roots});
     const token=crypto.randomBytes(4).toString('hex');
     ideBridge={token,name:`cac-${names(c.name).id}-ide-${token}`,alias:`ide-bridge-${token}`,idePort:gate.idePort,gatePort:gate.gatePort};
    }
   }catch(e){throw stageError('启动 IDE 联动桥',e);}
  }
  if(deps.hostBridge!==false){
   try{
    const hbMod=require('./container-host-bridge.cjs');
    const hbCfg=hostBridgeConfig(c.name);
    const caller=hbMod.detectCaller({args:command,env:baseEnv,tty,vscode:Boolean(deps.vscode),cwd:realCwd,loginOnly:Boolean(deps.loginOnly),watchLogin:Boolean(deps.watchLogin)});
    if(hbMod.shouldEnableBridge(hbCfg,caller)){
     const isHome=homeOnly(realCwd);
     const effectiveMode=(hbCfg.mode==='full-host'||(isHome&&hbCfg.autoFullHostForHomeCwd))?'full-host':'hybrid';
     const projectRoots=[...new Set(binds.filter(b=>b.path!==`/home/${id.username}/.claude`).map(b=>b.source||b.path))];
     const writableRoots=[...new Set(binds.filter(b=>!b.readOnly&&b.path!==`/home/${id.username}/.claude`).map(b=>b.source||b.path))];
     hostBridgeGate=await (deps.createHostBridge||hbMod.createHostBridge)({
      envName:c.name,
      config:hbCfg,
      effectiveMode,
      defaultDir:realCwd,
      projectRoots,
      writableRoots,
      forbiddenMountFn:forbiddenMount,
      baseEnv
     });
     const token8=crypto.randomBytes(4).toString('hex');
     let bridgePort=19100+crypto.randomInt(0,10000);
     if(ideBridge&&bridgePort===ideBridge.idePort)bridgePort=bridgePort===29099?19100:bridgePort+1;
     const prepared=hbMod.prepareSessionMcpArgs(finalCommand,{envName:c.name,token8,bridgePort,bridgeToken:hostBridgeGate.token});
     finalCommand=prepared.args;
     const toDisallow=hbMod.disallowedToolsForSession(effectiveMode,hbCfg);
     if(toDisallow.length)finalCommand=hbMod.mergeDisallowedTools(finalCommand,toDisallow);
     hostBridge={token:token8,name:`cac-${names(c.name).id}-host-${token8}`,alias:`host-bridge-${token8}`,bridgePort,gatePort:hostBridgeGate.gatePort,mcpConfigHostPath:prepared.hostPath,caller:caller.kind,effectiveMode};
    }
   }catch(e){throw stageError('启动本机能力桥接',e);}
  }
  return await run(c,realCwd,{...deps,command:finalCommand,exec:{cwd:realCwd,binds,identity:id,tty,ideBridge,hostBridge},interactive:tty});
 }finally{
  if(gate){try{await gate.close();}catch{}}
  if(hostBridgeGate){try{await hostBridgeGate.close();}catch{}}
  if(hostBridge?.mcpConfigHostPath){try{fs.unlinkSync(hostBridge.mcpConfigHostPath);}catch{}}
 }
}
function classicProjectMounts(c,project){
 if(!project)return [];
 if(project.includes(':'))throw Error('容器隔离项目路径暂不支持冒号，请选择其他目录');
 const mounts=[`${project}:/workspace`];
 if(fs.existsSync(project)){
  const hostExec=require('./host-exec-files.cjs');
  for(const ov of hostExec.projectOverlayMounts(project,'/workspace',{envName:c.name})){
   if(ov.source.includes(':'))throw Error('容器隔离项目路径暂不支持冒号，请选择其他目录');
   mounts.push(`${ov.source}:${ov.path}:ro`);
  }
 }
 return mounts;
}
function workloadArgs(c,project,env,{interactive=true,command=[],image=IMAGE,selftest=false,exec=null,loginOnly=false,identity:optId=null,cli={}}={}){const n=names(c.name),name=n.workPrefix+crypto.randomBytes(4).toString('hex');
 const id=exec?.identity||optId||identity(c.name),homeDir=`/home/${id.username}`,pf=selftest?null:writePasswdFiles(c.name,id);
 // exec: host paths are mounted at the same path so a host client (Cindy, the
 // VSCode panel) and the containerized Claude agree on every file name, while
 // CLAUDE_CONFIG_DIR stays at /home/<user>/.claude (backed by c.configDir).
 const hostBridgeMount=exec?.hostBridge?.mcpConfigHostPath?[`${exec.hostBridge.mcpConfigHostPath}:${require('./container-host-bridge.cjs').CONTAINER_MCP_CONFIG_PATH}:ro`]:[];
 const identityMounts=selftest?[]:[`${n.volume}:${homeDir}`,`${exec?.machineIdFile||writeMachineId(c.name,id)}:/etc/machine-id:ro`,`${pf.passwd}:/etc/passwd:ro`,`${pf.group}:/etc/group:ro`];
 const workspaceMounts=selftest||loginOnly?[]:exec?exec.binds.map(b=>(b.source||b.path)+':'+b.path+(b.readOnly?':ro':'')):classicProjectMounts(c,project);
 const mounts=[...workspaceMounts,...hostBridgeMount,...identityMounts];
 const vars={...env,HOME:homeDir,USER:id.username,LOGNAME:id.username,EXIT_PROXY:'http://egress:3128',DISABLE_AUTOUPDATER:'1'};
 const tty=exec?(exec.tty?['-it']:['-i']):interactive?['-it']:[];
 // Terminal.app cannot receive Claude Code's OSC 52 clipboard writes. Let the
 // host terminal handle selection so users can copy a login link with Cmd+C.
 const selection=!selftest&&tty.includes('-it')?['-e',NATIVE_TERMINAL_SELECTION]:[];
 const args=['run','--rm',...tty,'--name',name,'--label',n.label,'--label',HOME_LABEL+'='+homeID(),'--hostname',id.hostname,'--mac-address',id.mac,'--network',n.network,'--cap-drop','ALL','--security-opt','no-new-privileges','--user','1000:1000','--pids-limit','4096',...(selftest?[]:['--mount',claudeCli.mountSpec(claudeCli.selected(c.name,cli),cli)]),...mounts.flatMap(m=>['-v',m]),'-w',selftest?'/tmp':exec?exec.cwd:loginOnly?homeDir:'/workspace',...Object.entries(vars).flatMap(([k,v])=>['-e',k+'='+v]),...selection,image,...(selftest?['bash','-c',SELFTEST_SCRIPT]:['claude',...command])];assertWorkload(args,c.name,mounts,{selftest,exec:!!exec,loginOnly,ideBridge:exec?.ideBridge||null,hostBridge:exec?.hostBridge||null,cli});return {args,name,mounts};}
function regionEnv(c){
 const out={DISABLE_TELEMETRY:'1',DISABLE_ERROR_REPORTING:'1',OTEL_SDK_DISABLED:'true'};
 const region=require('./region.cjs').environment(c,{});
 for(const [key,value] of Object.entries(region))if(/^(TZ|LANG|LANGUAGE|LC_[A-Z]+)$/.test(key)&&typeof value==='string')out[key]=value;
 return require('./telemetry.cjs').applyNonessential(c,out);
}
const stateFile=n=>path.join(cfg.envDir(n),'strict','state.json');
function sessionConfigSignature(n){
 return cfg.hash(JSON.stringify({
  release:require('./release.cjs').identity(),
  hostBridge:hostBridgeConfig(n),
  extraMounts:extraMounts(n).mounts
 }));
}
function state(n){if(!fs.existsSync(stateFile(n)))return {schema:1,environment:n,contexts:[],sessions:[]};const r=privateJSON(stateFile(n)),prefix=names(n).workPrefix;if(r.schema!==1||r.environment!==n||(r.revision!==undefined&&!/^[a-f0-9]{64}$/.test(r.revision))||!Array.isArray(r.contexts)||r.contexts.some(x=>!CONTEXTS.includes(x))||!Array.isArray(r.sessions)||r.sessions.length>128||r.sessions.some(x=>!CONTEXTS.includes(x.context)||typeof x.name!=='string'||!x.name.startsWith(prefix)||!/^[a-f0-9]{8}$/.test(x.name.slice(prefix.length))||(x.id&&!/^[a-f0-9]{64}$/.test(x.id))||(x.configSig!==undefined&&!/^[a-f0-9]{64}$/.test(x.configSig))||(x.hostBridge!==undefined&&typeof x.hostBridge!=='boolean')))throw Error('容器隔离运行记录无法核对');return r;}
function updateSession(n,session,remove=false){const r=state(n);r.contexts=[...new Set([...r.contexts,session.context])];r.sessions=r.sessions.filter(x=>x.name!==session.name);if(!remove)r.sessions.push(session);io.write(stateFile(n),r);}
function labelsOf(o,kind){return kind==='container'?o.Config?.Labels||{}:o.Labels||{};}
function owned(o,kind,n){const l=labelsOf(o,kind);return l[LABEL]===n&&(l[HOME_LABEL]===homeID()||(!l[HOME_LABEL]&&defaultHome()));}
function requireOwned(o,kind,n){if(!owned(o,kind,n))throw Error('容器隔离同名对象不属于这个环境，已保留现场');}
function containerRows(s,n,deps={}){const ids=exec(s.binary,s.context,['ps','-aq','--filter','label='+names(n).label],{deps}).trim().split(/\s+/).filter(Boolean);if(ids.length>128||ids.some(x=>!/^[a-f0-9]{12,64}$/.test(x)))throw Error('隔离容器列表无法核对');return ids.map(id=>inspect(s,'container',id,deps)).filter(o=>o&&owned(o,'container',n));}
function loadProfileForMismatch(n){
 if(require('./environment-delete.cjs').state(n)?.state==='deleting'){
  const f=path.join(cfg.envDir(n),'managed.json');
  return fs.existsSync(f)?cfg.validate(cfg.readJSON(f)):null;
 }
 return cfg.load(n);
}
function recordedMismatch(s,n,r,deps={}){if(r.sessions.length&&r.revision){const c=loadProfileForMismatch(n);if(!c||r.revision!==networkRevision(c))return true;}return r.sessions.filter(x=>x.context===s.context).some(entry=>{const o=inspect(s,'container',entry.id||entry.name,deps);return o&&(!owned(o,'container',n)||o.Name!=='/'+entry.name||entry.id&&o.Id!==entry.id);});}
function legacyUsed(n){
 const dir=path.join(cfg.envDir(n),'terminal-requests');if(!fs.existsSync(dir))return false;
 io.safe(dir);const files=fs.readdirSync(dir);if(files.length>20000)throw Error('旧版终端记录过多，请先核对容器隔离资料');
 return files.filter(f=>/^[a-f0-9]{40}\.json$/.test(f)).some(f=>{const r=privateJSON(path.join(dir,f));return r.schema===1&&r.environment===n&&r.purpose==='strict';});
}
function sessionStatus(n,deps={}){
 const registered=fs.existsSync(stateFile(n)),legacy=!registered&&legacyUsed(n);if(!registered&&!legacy)return [];
 const r=state(n),out=[],all=connections({...deps,allowOutdatedVz:true}),currentSig=sessionConfigSignature(n),workPrefix='/'+names(n).workPrefix;
 if(legacy&&!all.some(s=>s.context!=='embedded-vz'&&s.available))out.push({kind:'unknown',reason:'旧版容器终端曾在此环境启动，请打开原容器软件核对是否已退出'});
 for(const s of all){if(!s.available){if(r.sessions.some(x=>x.context===s.context))out.push({kind:'unknown',reason:'隔离容器尚未确认退出，请打开原容器软件后检查或停止遗留容器'});continue;}
  if(s.context==='embedded-vz'&&s.idle){
   if(r.sessions.some(x=>x.context===s.context))out.push({kind:'unknown',action:'strict-stop',reason:'内置虚拟机当前已休眠，但仍记录有未清理的会话；请先启动内置虚拟机核对或停止遗留容器'});
   continue;
  }
  if(recordedMismatch(s,n,r,deps))out.push({kind:'unknown',reason:'隔离容器身份与运行记录不一致，已保留现场，请核对后处理'});
  for(const o of containerRows(s,n,deps))if(o.State?.Running||o.State?.Paused||o.State?.Restarting||o.State?.Status==='created'){
   const isWorkload=typeof o.Name==='string'&&o.Name.startsWith(workPrefix);
   const entry=isWorkload?r.sessions.find(x=>x.context===s.context&&((x.id&&x.id===o.Id)||'/'+x.name===o.Name)):null;
   const outdated=isWorkload&&(!entry||entry.configSig!==currentSig);
   out.push({kind:'strict-container',reason:'这个环境仍有隔离容器，请先退出容器终端或停止遗留容器',workload:isWorkload,outdated,hostBridge:Boolean(entry?.hostBridge)});
  }
 }
 if(r.sessions.some(x=>!all.some(s=>s.context===x.context)))out.push({kind:'unknown',reason:'找不到原隔离容器运行时，暂不能确认容器已退出'});
 return out;
}
// Update preparation may wake the built-in VM to verify old records. Never
// stop a container or discard a record on an unavailable Docker API.
async function reconcileEmbeddedSessions(n,deps={}){
 if(!state(n).sessions.some(entry=>entry.context==='embedded-vz'))return 0;
 const runtime=()=>connections({...deps,allowOutdatedVz:true}).find(s=>s.context==='embedded-vz');
 const before=runtime();
 if(!before?.available)return 0;
 if(before.idle)await (deps.vzEnsureRunning||require('./vz-runtime.cjs').ensureRunning)({...deps,allowOutdatedRecipe:true});
 return locked(()=>{
  const current=state(n),s=runtime();
  if(!s?.available||s.idle)throw Error('内置虚拟机尚未就绪，无法核对遗留容器。请启动内置虚拟机后再试');
  const sessions=current.sessions.filter(entry=>{
   if(entry.context!=='embedded-vz')return true;
   const container=inspect(s,'container',entry.id||entry.name,deps);
   if(!container)return Boolean(entry.id&&inspect(s,'container',entry.name,deps));
   if(!owned(container,'container',n)||container.Name!=='/'+entry.name||(entry.id&&container.Id!==entry.id))return true;
   return container.State?.Running!==false||!['exited','dead'].includes(container.State?.Status);
  });
  if(sessions.length!==current.sessions.length)io.write(stateFile(n),{...current,sessions});
  return current.sessions.length-sessions.length;
 },deps);
}

function ensureResources(s,c,deps={}){
 const n=names(c.name),labels=['--label',n.label,'--label',HOME_LABEL+'='+homeID()];
 const network=inspect(s,'network',n.network,deps);if(network){requireOwned(network,'network',c.name);if(network.Internal!==true||network.Driver!=='bridge')throw Error('Strict network is not internal bridge');}else exec(s.binary,s.context,['network','create','--internal',...labels,n.network],{deps});
 const volume=inspect(s,'volume',n.volume,deps);if(volume){if(!owned(volume,'volume',c.name)&&!(defaultHome()&&!Object.keys(volume.Labels||{}).length))throw Error('容器隔离数据卷归属无法核对');}else{exec(s.binary,s.context,['volume','create',...labels,n.volume],{deps});initHome(s,c,deps);}
 let egress=inspect(s,'container',n.egress,deps);
 if(egress){requireOwned(egress,'container',c.name);const h=egress.HostConfig||{},valid=egress.Image===s.imageId&&JSON.stringify(egress.Config?.Entrypoint)===JSON.stringify(['socat'])&&JSON.stringify(egress.Args)===JSON.stringify(['TCP-LISTEN:3128,fork,reuseaddr',`TCP:host.docker.internal:${c.guardPort}`])&&egress.Config?.User==='1000:1000'&&h.ReadonlyRootfs===true&&!h.Privileged&&JSON.stringify(h.CapDrop)===JSON.stringify(['ALL'])&&!(h.CapAdd||[]).length&&!(egress.Mounts||[]).length&&(h.SecurityOpt||[]).some(x=>/^no-new-privileges(?::true)?$/.test(x));
  if(!valid||!egress.State?.Running){if(containerRows(s,c.name,deps).some(o=>o.Name!=='/'+n.egress&&(o.State?.Running||o.State?.Status==='created')))throw Error('请先退出容器终端，再更新隔离出口容器');exec(s.binary,s.context,['rm','-f',n.egress],{deps});egress=null;}}
 if(!egress){const args=egressArgs(c,{image:s.imageId});assertEgress(args,c);exec(s.binary,s.context,args,{deps});egress=inspect(s,'container',n.egress,deps);if(!egress)throw Error('隔离出口未启动');}
 const nets=Object.keys(egress.NetworkSettings?.Networks||{});if(nets.some(x=>!['bridge',n.network].includes(x)))throw Error('隔离出口带有额外网络，未使用');
 if(!nets.includes('bridge'))exec(s.binary,s.context,['network','connect','bridge',n.egress],{deps});
 if(!nets.includes(n.network))exec(s.binary,s.context,['network','connect','--alias','egress',n.network,n.egress],{deps});
 const verified=inspect(s,'container',n.egress,deps),attached=verified?.NetworkSettings?.Networks?.[n.network];if(!attached||!(attached.Aliases||[]).includes('egress'))throw Error('隔离出口尚未接入内部网络');
}
// A fresh named volume is owned by root. Mounting it once, empty, over the image's
// uid 1000 skeleton makes Docker copy the skeleton and its ownership into it, so
// the per-environment user can write its home without root or capabilities.
const HOME_TEMPLATE='/usr/local/share/home-template';
function homeInitArgs(c,imageId){if(!/^sha256:[a-f0-9]{64}$/.test(imageId||''))throw Error('容器隔离镜像未核对');const n=names(c.name);return ['run','--rm','--label',n.label,'--label',HOME_LABEL+'='+homeID(),'--network','none','--cap-drop','ALL','--security-opt','no-new-privileges','--read-only','--user','1000:1000','--entrypoint','/bin/true','-v',`${n.volume}:${HOME_TEMPLATE}`,imageId];}
function initHome(s,c,deps={}){exec(s.binary,s.context,homeInitArgs(c,s.imageId),{deps,timeout:60000});}
function removeContainer(s,n,id,deps={}){const o=inspect(s,'container',id,deps);if(!o)return;requireOwned(o,'container',n);exec(s.binary,s.context,['rm','-f',o.Id],{deps});if(inspect(s,'container',o.Id,deps))throw Error('隔离容器未确认移除，请停止遗留容器后重试');}
function stopEgressIfIdle(s,n,deps={}){const nm=names(n),remaining=containerRows(s,n,deps).filter(o=>o.Name!=='/'+nm.egress);if(!remaining.length)removeContainer(s,n,nm.egress,deps);}
function forwardContainerCallback(s,containerId,rawHttp,port,deps={}){
 if(!/^[a-f0-9]{64}$/.test(containerId||'')||!Number.isInteger(port)||port<1024||port>65535)return Promise.reject(Error('容器回调目标无效'));
 return new Promise((resolve,reject)=>{
  const d=dockerCommand(s.binary,s.context,['exec','-i',containerId,'socat','-',`TCP:127.0.0.1:${port}`]);
  const proc=(deps.spawn||cp.spawn)(d.cmd,d.argv,{stdio:['pipe','pipe','pipe'],env:dockerEnv(s.binary,s.context)});
  const chunks=[];let total=0,done=false;
  const finish=(err,buf)=>{if(done)return;done=true;clearTimeout(timer);err?reject(err):resolve(buf);};
  const timer=setTimeout(()=>{try{proc.kill('SIGTERM');}catch{}finish(Error('容器登录回调转发超时'));},10000);
  proc.stdout?.on('data',b=>{if(total<65536){const slice=b.subarray(0,65536-total);chunks.push(slice);total+=slice.length;}});
  proc.once('error',err=>finish(err));
  proc.once('close',code=>{const out=Buffer.concat(chunks);if(code===0||out.length)finish(null,out);else finish(Error('容器回调转发失败'));});
  try{proc.stdin?.end(rawHttp);}catch(err){finish(err);}
 });
}
async function run(c,project,deps={}){
 if(c.mode!=='guarded'||!require('./region.cjs').enabled(c))throw stageError('检查环境配置',Error('Strict mode requires guarded exit-IP region protection'));
 const settingsTarget=(deps.exec&&project&&homeOnly(project))?c.configDir:project;
 if(settingsTarget&&!deps.loginOnly)require('./auth-policy.cjs').assertSettings(c,settingsTarget);
 let s;
 try{s=status({...deps,environment:c.name});}catch(e){throw stageError('检查容器运行时',e);}
 if(!s.available)throw stageError('检查容器运行时',Error(s.reason));
 try{s=await wakeIfIdleVz(s,{...deps,environment:c.name});}catch(e){throw stageError('唤醒内置虚拟机',e);}
 if(!s.imageReady)throw stageError('检查容器镜像',Error('容器隔离镜像尚未核对，请先准备镜像。'));
 // Refuse before creating anything; no other version is ever substituted.
 try{claudeCli.verify(claudeCli.selected(c.name,deps),deps);}catch(e){throw stageError('校验 Claude 程序',e);}
 const hostExec=require('./host-exec-files.cjs');
 const watchHostExec=Boolean(project&&!deps.loginOnly&&!homeOnly(project)&&fs.existsSync(project));
 if(watchHostExec){const safety=hostExec.isUnsafeProjectRoot(project);if(safety.unsafe)throw stageError('检查工作目录',Error(safety.reason));}
 const beforeHostExec=watchHostExec?hostExec.snapshot(project):null;
 deps.signal?.throwIfAborted();
 const region=require('./region.cjs'),r=await(deps.regionEnsure||region.ensure)(c),releaseEnv=deps.environmentHeld?()=>{}:(deps.acquireEnvironment||require('./environment-sessions.cjs').acquire)(c,{role:'cli'});let releaseRegion,releaseKeepawake=()=>{},child,record,ideRecord,hostBridgeRecord,cleanupError;
 const ignoreInterrupt=()=>{},stop=()=>{try{child?.kill('SIGTERM');}catch{}};
 const loginWatcher=deps.watchLogin?require('./container-login.cjs').createWatcher(c,{...deps,forwardCallback:deps.forwardCallback||((rawHttp,port)=>forwardContainerCallback(s,record?.id,rawHttp,port,deps))}):null;
 try{
  deps.signal?.throwIfAborted();
  if(!deps.environmentHeld){try{releaseKeepawake=(deps.acquireKeepawake||require('./keepawake.cjs').acquireForTask)();}catch{}}
  releaseRegion=(deps.acquireRegion||region.acquire)(c,r,{role:'strict-container'});
  locked(()=>{
   // Record the runtime before creating external data, including failed starts.
   const prior=state(c.name);if(recordedMismatch(s,c.name,prior,deps))throw stageError('核对容器运行记录',Error('隔离容器身份或网络配置与运行记录不一致，已保留现场'));io.write(stateFile(c.name),{...prior,revision:networkRevision(c),contexts:[...new Set([...prior.contexts,s.context])]});
   try{ensureResources(s,c,deps);}catch(e){throw stageError('准备隔离网络与数据卷',e);}
   if(settingsTarget&&!deps.loginOnly)require('./auth-policy.cjs').assertSettings(c,settingsTarget);
   if(deps.exec?.ideBridge){
    try{
     const ib=deps.exec.ideBridge,n=names(c.name);
     const bArgs=ideBridgeArgs(c,{image:s.imageId,name:ib.name,idePort:ib.idePort,gatePort:ib.gatePort});
     assertIdeBridge(bArgs,c,{name:ib.name,idePort:ib.idePort,gatePort:ib.gatePort});
     exec(s.binary,s.context,bArgs,{deps});
     ideRecord={name:ib.name};
     exec(s.binary,s.context,['network','connect','--alias',ib.alias,n.network,ib.name],{deps});
     const verified=inspect(s,'container',ib.name,deps),attached=verified?.NetworkSettings?.Networks?.[n.network];
     if(!attached||!(attached.Aliases||[]).includes(ib.alias))throw Error('IDE 联动桥尚未接入内部网络');
    }catch(e){throw stageError('启动 IDE 联动桥',e);}
   }
   if(deps.exec?.hostBridge){
    try{
     const hb=deps.exec.hostBridge,n=names(c.name);
     const hArgs=hostBridgeArgs(c,{image:s.imageId,name:hb.name,bridgePort:hb.bridgePort,gatePort:hb.gatePort});
     assertHostBridge(hArgs,c,{name:hb.name,bridgePort:hb.bridgePort,gatePort:hb.gatePort});
     exec(s.binary,s.context,hArgs,{deps});
     hostBridgeRecord={name:hb.name};
     exec(s.binary,s.context,['network','connect','--alias',hb.alias,n.network,hb.name],{deps});
     const verified=inspect(s,'container',hb.name,deps),attached=verified?.NetworkSettings?.Networks?.[n.network];
     if(!attached||!(attached.Aliases||[]).includes(hb.alias))throw Error('本机能力执行桥尚未接入内部网络');
    }catch(e){throw stageError('启动本机能力桥接',e);}
   }
   // The selection may have changed since the first check.
   try{claudeCli.verify(claudeCli.selected(c.name,deps),deps);}catch(e){throw stageError('校验 Claude 程序',e);}
   let id;
   try{
    const w=workloadArgs(c,project,deps.exec?execEnv(c,deps.env||process.env,{identity:deps.exec.identity,binds:deps.exec.binds,ideBridge:deps.exec.ideBridge,hostBridge:deps.exec.hostBridge}):regionEnv(c),{image:s.imageId,command:deps.command||[],interactive:deps.interactive!==false,loginOnly:Boolean(deps.loginOnly),cli:deps,exec:deps.exec?{...deps.exec,machineIdFile:writeMachineId(c.name,deps.exec.identity)}:null});
    record={context:s.context,name:w.name,id:null,configSig:sessionConfigSignature(c.name),hostBridge:Boolean(deps.exec?.hostBridge)};updateSession(c.name,record);
    const args=w.args.filter(x=>x!=='--rm');args[0]='create';
    id=exec(s.binary,s.context,args,{deps,timeout:s.context==='embedded-vz'?120000:15000}).trim();if(!/^[a-f0-9]{64}$/.test(id))throw Error('隔离容器标识无效');
   }catch(e){throw stageError('创建隔离容器',e);}
   record.id=id;updateSession(c.name,record);
  },deps);
  process.on('SIGINT',ignoreInterrupt);process.on('SIGTERM',stop);process.on('SIGHUP',stop);
  deps.signal?.throwIfAborted();
  deps.signal?.addEventListener('abort',stop,{once:true});
  const stdio=loginWatcher?['inherit','pipe','pipe']:'inherit';
  const startCmd=dockerCommand(s.binary,s.context,['start','--attach',...(deps.interactive===false&&!deps.exec?[]:['--interactive']),record.id]);
  child=(deps.spawn||cp.spawn)(startCmd.cmd,startCmd.argv,{stdio,env:{...dockerEnv(s.binary,s.context),TERM:process.env.TERM||'xterm-256color'}});
  if(loginWatcher){
   const out=deps.stdout||process.stdout,err=deps.stderr||process.stderr;
   child.stdout?.on('data',chunk=>{try{out.write(chunk);}catch{}loginWatcher.feed(chunk);});
   child.stderr?.on('data',chunk=>{try{err.write(chunk);}catch{}loginWatcher.feed(chunk);});
  }
  const code=await new Promise((resolve,reject)=>{child.once('error',e=>reject(stageError('启动隔离容器',e)));child.once('exit',c=>resolve(c??1));});
  if(loginWatcher)await loginWatcher.flush();
  return code;
 }finally{
  try{loginWatcher?.close?.();}catch{}
  deps.signal?.removeEventListener('abort',stop);
  process.off('SIGINT',ignoreInterrupt);process.off('SIGTERM',stop);process.off('SIGHUP',stop);
  try{locked(()=>{if(record){removeContainer(s,c.name,record.id||record.name,deps);updateSession(c.name,record,true);}if(ideRecord){removeContainer(s,c.name,ideRecord.name,deps);}if(hostBridgeRecord){removeContainer(s,c.name,hostBridgeRecord.name,deps);}stopEgressIfIdle(s,c.name,deps);},deps);}catch(e){cleanupError=e;}
  try{releaseKeepawake();}catch{}
  try{releaseRegion?.();}finally{releaseEnv();}
  if(beforeHostExec){try{const report=hostExec.diff(beforeHostExec,hostExec.snapshot(project));if(report.changed){const saved=hostExec.saveReport(c.name,project,report);(deps.stderr||process.stderr).write(hostExec.formatWarning(saved));}}catch{}}
  if(cleanupError)throw Error('隔离容器未确认清理，环境占用记录已保留。请在CLI 容器隔离页面停止遗留容器并重试。');
 }
}
const SELFTEST_NAMES=['capabilities','non-root','single-interface','default-route','direct-tcp-ip','direct-tcp-dns','direct-dot','direct-udp','system-dns','dns-resolver','global-ipv6','link-local-metadata','host-name','host-proxy-ports','runtime-socket','guard-reachable'];
const selfTestFile=n=>path.join(cfg.envDir(n),'strict-selftest.json');
// Parses the fixed CHECK lines only; everything else the workload prints is ignored.
function parseSelfTest(text){
 const checks=[];
 for(const line of String(text).split('\n')){
  const m=/^CHECK ([a-z0-9-]+) (pass|fail|info|unknown) ([A-Za-z0-9._ -]{0,60})$/.exec(line.trim());
  if(m&&SELFTEST_NAMES.includes(m[1])&&!checks.some(c=>c.name===m[1]))checks.push({name:m[1],result:m[2],detail:m[3].trim()});
 }
 const complete=/^SELFTEST_DONE$/m.test(String(text))&&SELFTEST_NAMES.every(x=>checks.some(c=>c.name===x));
 return {checks,complete};
}
// Last stored result, valid only for the image and runtime that produced it.
function readSelfTest(n,s){
 try{
  const r=privateJSON(selfTestFile(n));
  if(r.schema!==1||r.environment!==n||r.imageId!==s.imageId||r.context!==s.context||r.networkRevision!==s.networkRevision||!Array.isArray(r.checks))return null;
  const failed=r.checks.filter(c=>c.result==='fail').map(c=>c.name);
  const unknown=r.checks.filter(c=>c.result==='unknown').map(c=>c.name);
  return {checkedAt:r.checkedAt,passed:r.complete===true&&!failed.length&&!unknown.length,complete:r.complete===true,failed,unknown,guardReachable:r.checks.find(c=>c.name==='guard-reachable')?.detail==='answered'};
 }catch{return null;}
}
// Runs the isolation checks from inside a throwaway workload. Read-only from the
// user's point of view: no project, no credentials, no Claude traffic; the only
// network request is a CONNECT to a literal IP that Guard refuses before dialing.
async function selfTest(c,deps={}){
 if(c.mode!=='guarded')throw Error('Strict mode requires guarded mode');
 let s=status({...deps,environment:c.name});if(!s.available)throw Error(s.reason);
 s=await wakeIfIdleVz(s,{...deps,environment:c.name});
 if(!s.imageReady)throw Error('容器隔离镜像尚未核对，请先准备镜像。');
 const releaseEnv=(deps.acquireEnvironment||require('./environment-sessions.cjs').acquire)(c,{role:'cli'});let record,output='',cleanupError,timedOut=false;
 try{
  locked(()=>{
   const prior=state(c.name);if(recordedMismatch(s,c.name,prior,deps))throw Error('隔离容器身份或网络配置与运行记录不一致，已保留现场');io.write(stateFile(c.name),{...prior,revision:networkRevision(c),contexts:[...new Set([...prior.contexts,s.context])]});
   ensureResources(s,c,deps);
   const w=workloadArgs(c,null,{},{image:s.imageId,interactive:false,selftest:true});
   record={context:s.context,name:w.name,id:null};updateSession(c.name,record);
   const args=w.args.filter(x=>x!=='--rm');args[0]='create';
   const id=exec(s.binary,s.context,args,{deps}).trim();if(!/^[a-f0-9]{64}$/.test(id))throw Error('隔离容器标识无效');record.id=id;updateSession(c.name,record);
  },deps);
  const stCmd=dockerCommand(s.binary,s.context,['start','--attach',record.id]);
  const child=(deps.spawn||cp.spawn)(stCmd.cmd,stCmd.argv,{stdio:['ignore','pipe','pipe'],env:dockerEnv(s.binary,s.context)});
  const timer=setTimeout(()=>{timedOut=true;try{child.kill('SIGTERM');}catch{}},deps.selfTestTimeoutMs||60000);
  child.stdout?.on('data',b=>{if(output.length<65536)output+=String(b);});
  await new Promise((resolve,reject)=>{child.once('error',e=>{clearTimeout(timer);reject(e);});child.once('exit',()=>{clearTimeout(timer);resolve();});});
 }finally{
  try{locked(()=>{if(record){removeContainer(s,c.name,record.id||record.name,deps);updateSession(c.name,record,true);}stopEgressIfIdle(s,c.name,deps);},deps);}catch(e){cleanupError=e;}
  releaseEnv();
  if(cleanupError)throw Error('隔离容器未确认清理，环境占用记录已保留。请在CLI 容器隔离页面停止遗留容器并重试。');
 }
 if(timedOut)throw Error('容器隔离自检超时，没有保存结果。');
 const parsed=parseSelfTest(output);
 const result={schema:1,environment:c.name,context:s.context,imageId:s.imageId,networkRevision:networkRevision(c),checkedAt:new Date().toISOString(),complete:parsed.complete,checks:parsed.checks};
 io.write(selfTestFile(c.name),result);
 return {environment:c.name,...readSelfTest(c.name,s),checks:parsed.checks};
}
function deletionPlan(n,deps={}){
 cfg.name(n);const registered=fs.existsSync(stateFile(n)),legacy=!registered&&legacyUsed(n);if(!registered&&!legacy)return {schema:1,environment:n,contexts:[],digest:cfg.hash('[]')};
 const r=state(n);if(registered&&!r.contexts.length&&!r.sessions.length)return {schema:1,environment:n,contexts:[],digest:cfg.hash('[]')};const all=connections({...deps,allowOutdatedVz:true}),result=[];
 // Before state.json, legacy terminals could only use an external runtime.
 const wanted=legacy?all.filter(s=>s.context!=='embedded-vz').map(s=>s.context):r.contexts;
 for(const context of wanted){const s=all.find(x=>x.context===context);if(!s?.available)throw Error('请打开原容器软件，核对并删除容器隔离登录资料后再彻底删除环境');
  if(s.context==='embedded-vz'&&s.idle)throw Error('内置虚拟机当前已休眠，请先启动内置虚拟机后再核对并删除容器隔离资料');
  if(recordedMismatch(s,n,r,deps))throw Error('隔离容器身份与运行记录不一致，已保留现场');
  const nm=names(n),containers=containerRows(s,n,deps);if(containers.some(o=>o.State?.Running||o.State?.Paused||o.State?.Status==='created'))throw Error('请先退出容器终端，或在CLI 容器隔离页面停止遗留容器');
  const network=inspect(s,'network',nm.network,deps),volume=inspect(s,'volume',nm.volume,deps);if(network)requireOwned(network,'network',n);if(volume&&!owned(volume,'volume',n)&&!(defaultHome()&&!Object.keys(volume.Labels||{}).length))throw Error('容器隔离数据卷归属无法核对');
  result.push({context,containers:containers.map(o=>o.Id).sort(),network:network?.Id||null,volume:volume?{name:nm.volume,createdAt:volume.CreatedAt,labels:volume.Labels||{}}:null});
 }
 if((registered||legacy)&&!wanted.length)throw Error('容器隔离记录缺少运行时，不能确认资料已清理');
 return {schema:1,environment:n,contexts:result,digest:cfg.hash(JSON.stringify(result))};
}
function applyDeletion(n,plan,deps={}){
 if(!plan||plan.schema!==1||plan.environment!==n||deletionPlan(n,deps).digest!==plan.digest)throw Error('容器隔离资料已变化，请重新预览删除范围');
 const all=connections({...deps,allowOutdatedVz:true}),nm=names(n);
 for(const item of plan.contexts){const s=all.find(x=>x.context===item.context&&x.available);if(!s)throw Error('容器软件无法连接，未确认清理完成');for(const id of item.containers)removeContainer(s,n,id,deps);
  for(const[kind,name,existed]of [['network',nm.network,item.network],['volume',nm.volume,item.volume]])if(existed){exec(s.binary,s.context,[kind,'rm',name],{deps});if(inspect(s,kind,name,deps))throw Error('容器隔离资料未确认删除，请重试');}
 }
 return {removed:true,contexts:plan.contexts.length};
}
function cleanup(n,deps={}){return locked(()=>{const plan=deletionPlan(n,deps),result=applyDeletion(n,plan,deps);if(fs.existsSync(stateFile(n)))io.write(stateFile(n),{schema:1,environment:n,contexts:[],sessions:[]});return result;},deps);}
function resetForNativeUpgrade(n,deps={}){
 const f=identityFile(n),gi=require('./guest-identity.cjs');
 const fresh={schema:1,...gi.validate((deps.createIdentity||gi.create)()),createdAt:new Date().toISOString()};
 for(const file of [f,machineIdFile(n),passwdFile(n),groupFile(n)])io.safe(file);
 const cleaned=(deps.cleanup||cleanup)(n,deps);
 if(cleaned?.contexts&&!fs.existsSync(stateFile(n)))io.write(stateFile(n),state(n));
 // These files are regenerated from the fresh identity at the next launch.
 for(const file of [machineIdFile(n),passwdFile(n),groupFile(n)])if(fs.existsSync(file))io.unlink(file);
 io.mkdir(path.dirname(f));io.write(f,fresh);
}

function stop(n,deps={}){return locked(()=>{const r=state(n),all=connections({...deps,allowOutdatedVz:true});if(r.sessions.some(x=>!all.some(s=>s.context===x.context&&s.available)))throw Error('请打开原容器软件，再停止遗留容器');const idleVz=all.find(s=>s.context==='embedded-vz'&&s.idle);if(idleVz&&r.sessions.some(x=>x.context==='embedded-vz'))throw Error('内置虚拟机当前已休眠，请先启动内置虚拟机后再停止遗留容器');const live=all.filter(x=>x.available&&!(x.context==='embedded-vz'&&x.idle));for(const s of live)if(recordedMismatch(s,n,r,deps))throw Error('隔离容器身份与运行记录不一致，已保留现场');for(const s of live)for(const o of containerRows(s,n,deps))removeContainer(s,n,o.Id,deps);if(fs.existsSync(stateFile(n)))io.write(stateFile(n),{...r,sessions:[]});return {stopped:true,accountsPreserved:true};},deps);}
async function login(c,cwd=null,deps={}){
 const mode=(deps.strictBackend||backend)(c.name);
 if(mode==='container'){
  const safeCwd=cwd&&!forbiddenMount(cwd)?cwd:os.homedir();
  return execBackend(c,safeCwd,['auth','login'],{...deps,watchLogin:true,tty:deps.tty??(!!process.stdin.isTTY&&!!process.stdout.isTTY)});
 }
 return run(c,null,{...deps,command:['auth','login'],loginOnly:true,watchLogin:true,interactive:deps.interactive??true});
}
function openLoginUrl(c,rawUrl,deps={}){
 return require('./container-login.cjs').openInDedicatedBrowser(c,rawUrl,deps);
}
module.exports={exec:execBackend,homeInitArgs,HOME_TEMPLATE,hasPreparedImageReceipt,writeEmbeddedVzImageReceipt,syncEmbeddedVzImageReceipt,embeddedVzReady,wakeEmbeddedVzForEnv,dockerCommand,ideBridgeArgs,assertIdeBridge,hostBridgeArgs,assertHostBridge,extraMounts,setExtraMounts,hostBridgeConfig,setHostBridgeConfig,login,openLoginUrl,backend,setBackend,identity,identityStatus,rotateIdentity,execBinds,execEnv,execCommand,forbiddenMount,SELFTEST_NAMES,selfTest,parseSelfTest,readSelfTest,SELFTEST_SCRIPT,resetForNativeUpgrade,IMAGE,IMAGE_VERSION,names,status,prepare,run,cleanup,stop,deletionPlan,applyDeletion,sessionStatus,reconcileEmbeddedSessions,sessionConfigSignature,state,egressArgs,workloadArgs,assertWorkload,assertEgress,dockerBinary,recipeHash,networkRevision};
