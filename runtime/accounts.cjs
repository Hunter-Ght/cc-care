'use strict';
// Account metadata only. Never copies credentials, logs native stdout, logs in,
// refreshes a token, or treats a locally stored login as server acceptance.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),cp=require('node:child_process');
// Captured before privacy-hook installs child inheritance. The offline observer
// must keep its explicit clean environment and read-only/no-network sandbox;
// inheriting a running plugin's preload makes that sandbox reject its writes.
const nativeSpawnSync=cp.spawnSync.bind(cp);
const cfg=require('./config.cjs'),io=require('./local-data-fs.cjs');
const TTL=5*60*1000;
const directory=c=>path.join(cfg.envDir(c.name),'accounts');
const bindingFile=c=>path.join(directory(c),'binding.json');
const now=deps=>(deps.now||Date.now)();
const namespace=c=>cfg.hash(c.configDir.normalize('NFC'));
function withData(c,fn,deps={}){const release=(deps.acquire||require('./data-access.cjs').acquire)(c,{shared:true});try{return fn();}finally{release();}}
function owned(c){cfg.name(c.name);if(c.configDir!==path.join(cfg.envDir(c.name),'.claude'))throw Error('账号核对只支持当前环境自己的 Claude 资料目录');io.safe(cfg.envDir(c.name));io.safe(c.configDir);for(const name of ['.credentials.json','.claude.json'])io.safe(path.join(c.configDir,name));require('./environments.cjs').assertUsable(c.name);}
function read(file){io.safe(file);const st=fs.lstatSync(file);if(!st.isFile()||st.size>32768||(require('./platform/posix.cjs').mode(st)&0o777)!==0o600)throw Error('账号核对记录权限或格式异常');return JSON.parse(fs.readFileSync(file,'utf8'));}
function optional(file){io.safe(file);try{fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')return null;throw e;}return read(file);}
function readNoFollow(file){const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{return JSON.parse(fs.readFileSync(fd,'utf8'));}finally{fs.closeSync(fd);}}
function readPrivateCredentials(file){
 io.safe(file);
 let st;try{st=fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')return null;throw e;}
 if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>65536||(require('./platform/posix.cjs').mode(st)&0o777)!==0o600)throw Error('容器凭据文件权限或链接异常');
 return readNoFollow(file);
}
function readClaudeMeta(c){
 const file=path.join(c.configDir,'.claude.json');
 io.safe(file);
 let st;try{st=fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')return null;throw e;}
 if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>2*1024*1024||(require('./platform/posix.cjs').mode(st)&0o022)!==0)throw Error('账号元数据文件权限或格式异常');
 return readNoFollow(file);
}
function isContainerBackend(c,deps={}){
 try{return (deps.strictBackend||require('./strict-container.cjs').backend)(c.name)==='container';}catch{return false;}
}
function observeContainer(c){
 owned(c);
 const creds=readPrivateCredentials(path.join(c.configDir,'.credentials.json'));
 if(!creds||typeof creds!=='object'||Array.isArray(creds))return {loggedIn:false,authMethod:'none',apiProvider:'firstParty',configDirectory:c.configDir};
 const oauth=creds.claudeAiOauth;
 const hasToken=Boolean(oauth&&typeof oauth==='object'&&!Array.isArray(oauth)&&((typeof oauth.accessToken==='string'&&oauth.accessToken.trim().length>0)||(typeof oauth.refreshToken==='string'&&oauth.refreshToken.trim().length>0)));
 if(!hasToken)return {loggedIn:false,authMethod:'none',apiProvider:'firstParty',configDirectory:c.configDir};
 const meta=readClaudeMeta(c),acct=meta?.oauthAccount;
 const email=typeof acct?.emailAddress==='string'?acct.emailAddress:'';
 const orgId=typeof acct?.organizationUuid==='string'&&acct.organizationUuid?acct.organizationUuid:(typeof acct?.accountUuid==='string'&&acct.accountUuid?acct.accountUuid:'');
 return {loggedIn:true,authMethod:'claude.ai',apiProvider:'firstParty',configDirectory:c.configDir,email,orgId};
}
function digest(file){const value=optional(file);return value===null?null:cfg.hash(JSON.stringify(value));}
function maskedEmail(value){const [user,domain]=value.split('@');return user.slice(0,1)+'***@'+domain;}
function normalized(c,value){
 if(!value||typeof value!=='object'||Array.isArray(value)||typeof value.loggedIn!=='boolean'||value.apiProvider!=='firstParty'||value.configDirectory!==c.configDir)throw Error('账号来源或资料目录无法确认');
 if(!value.loggedIn){if(value.authMethod!=='none')throw Error('未登录状态与认证来源不一致');return {loggedIn:false,authMethod:'none',maskedEmail:'',accountHash:null};}
 if(value.authMethod!=='claude.ai')throw Error('当前环境只支持独立的 Claude 订阅登录，请移除 API Key、外部认证或第三方平台设置');
 const email=typeof value.email==='string'?value.email.normalize('NFC').trim().toLowerCase():'';
 if(!/^[^\s@\p{Cc}\p{Cf}]+@[^\s@\p{Cc}\p{Cf}]+\.[^\s@\p{Cc}\p{Cf}]+$/u.test(email)||email.length>320||typeof value.orgId!=='string'||!value.orgId||value.orgId.length>128||/[\p{Cc}\p{Cf}]/u.test(value.orgId))throw Error('本地登录资料缺少可核对的账号或组织信息');
 return {loggedIn:true,email,authMethod:value.authMethod,maskedEmail:maskedEmail(email),accountHash:cfg.hash(JSON.stringify({provider:'firstParty',method:value.authMethod,email,orgId:value.orgId}))};
}
function observe(c,deps={}){return withData(c,()=>observeUnderLease(c,deps),deps);}
function observeUnderLease(c,deps={}){
 owned(c);
 if(isContainerBackend(c,deps))return observeContainer(c);
 if(process.platform!=='darwin')throw Error('账号核对需要 macOS 的离线只读沙箱');
 const audited=require('./browser-handoff.cjs').inspect(c.binary);
 if(!require('./program-catalog.cjs').accountVersions.includes(audited.version))throw Error('当前 Claude 版本尚未适配本地账号读取，请使用已验证版本；这不会阻止使用');
 const temp=fs.mkdtempSync('/private/tmp/cac-account-status-');fs.chmodSync(temp,0o700);
 try{
  require('./auth-policy.cjs').assertSettings(c,temp);
  // security uses HOME to select the user's Keychain search list. Pin Claude
  // namespaces separately; deny writes and networking instead of faking HOME.
  const base={HOME:os.homedir(),TMPDIR:temp,PATH:'/usr/bin:/bin:/usr/sbin:/sbin',USER:os.userInfo().username,LOGNAME:os.userInfo().username,LANG:'en_US.UTF-8',LC_ALL:'en_US.UTF-8',CAC_HOME:cfg.home(),DISABLE_TELEMETRY:'1',DISABLE_ERROR_REPORTING:'1',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',OTEL_SDK_DISABLED:'true',DO_NOT_TRACK:'1'};
  const env=require('./auth-policy.cjs').environment(c,base);
  // No target config/cache/log writes; stdout/stderr remain inherited pipe FDs.
  // This is read-only local credential discovery, never an auth refresh probe.
  const policy='(version 1)\n(allow default)\n(deny network*)\n(deny file-write*)\n(allow file-write* (subpath '+JSON.stringify(temp)+') (literal "/dev/null"))\n';
  const result=nativeSpawnSync('/usr/bin/sandbox-exec',['-p',policy,c.binary,'auth','status','--json'],{env,cwd:temp,encoding:'utf8',timeout:7000,maxBuffer:32768,stdio:['ignore','pipe','pipe']});
  if(result.error||result.signal||![0,1].includes(result.status)||typeof result.stdout!=='string')throw Error('本地账号状态读取失败，请检查钥匙串和受支持程序后重试');
  let value;try{value=JSON.parse(result.stdout);}catch{throw Error('本地账号状态无法解析，请重新准备受支持程序');}
  if(value.loggedIn===(result.status===1))throw Error('本地账号状态与程序结果不一致');
  if(value.loggedIn===false&&require('./environment-credentials.cjs').plan(c,{spawn:nativeSpawnSync})?.items[1]?.present)throw Error('凭据条目存在，但本次未能读取登录状态；不能据此判断未登录');
  return value;
 }finally{fs.rmSync(temp,{recursive:true,force:true});}
}
function binding(c){
 const b=optional(bindingFile(c));if(b===null)return null;
 if(!b||Object.keys(b).some(k=>!['schema','environment','namespaceHash','accountHash','maskedEmail','createdAt','updatedAt'].includes(k))||b.schema!==1||b.environment!==c.name||b.namespaceHash!==namespace(c)||!/^[a-f0-9]{64}$/.test(b.accountHash)||typeof b.maskedEmail!=='string'||!/^.{1}\*\*\*@[^\s@]+\.[^\s@]+$/u.test(b.maskedEmail)||!Number.isFinite(Date.parse(b.createdAt))||!Number.isFinite(Date.parse(b.updatedAt)))throw Error('账号绑定记录与当前环境不一致，请检查备份');
 return b;
}
function result(c,b,o,deps={}){
 const state=!o.loggedIn?'signedout':!b?'unbound':b.accountHash===o.accountHash?'match':'mismatch';
 const reason=state==='signedout'?(b?'本次未发现 Claude Code 的本地登录；上次账号记录保留，仅供参考。':'本次未发现 Claude Code 的本地登录；网页登录单独保存。需要时可在专用 Claude 中登录。'):state==='unbound'?'检测到本地 Claude 登录资料。此环境可直接使用；账号信息仅用于显示。':state==='mismatch'?'本地账号与之前的记录不同。将使用你当前登录的账号，无需确认绑定。':'本地账号资料与这个环境一致；这不验证服务器登录状态或凭据有效期。';
 return {schema:1,environment:c.name,state,loggedIn:o.loggedIn,maskedEmail:o.maskedEmail,boundMaskedEmail:b?.maskedEmail||'',bound:!!b,authMethod:o.authMethod,credentialSource:isContainerBackend(c,deps)?'credentials-file':'keychain',checkedAt:new Date(now(deps)).toISOString(),reason,observation:'local-offline',startupOnly:true,serverVerified:false};
}
function status(c,deps={}){
 try{return withData(c,()=>{owned(c);const b=binding(c),o=normalized(c,(deps.observe||(v=>observeUnderLease(v,deps)))(c));return result(c,b,o,deps);},deps);}
 catch{return {schema:1,environment:c.name,state:'unavailable',loggedIn:null,maskedEmail:'',boundMaskedEmail:'',bound:false,authMethod:null,credentialSource:isContainerBackend(c,deps)?'credentials-file':'keychain',checkedAt:new Date(now(deps)).toISOString(),reason:'本次账号读取失败，请稍后刷新。已保存的登录不会被修改，也不会阻止使用。',observation:'local-offline',startupOnly:true,serverVerified:false};}
}
function plan(c,deps={}){
 return withData(c,()=>{
 owned(c);const b=binding(c),o=normalized(c,(deps.observe||observeUnderLease)(c));if(!o.loggedIn)throw Error('这个环境尚未登录，请先用专用 Claude 登录，再核对并绑定账号');
 const id=Date.now()+'-'+crypto.randomBytes(8).toString('hex'),created=now(deps),p={schema:1,id,environment:c.name,namespaceHash:namespace(c),accountHash:o.accountHash,maskedEmail:o.maskedEmail,previousHash:digest(bindingFile(c)),previousMaskedEmail:b?.maskedEmail||'',createdAt:created,expiresAt:created+TTL};
 io.write(path.join(directory(c),'plans',id+'.json'),p);
 return {id,environment:c.name,state:'review',maskedEmail:o.maskedEmail,previousMaskedEmail:p.previousMaskedEmail,changesAccount:!!b&&b.accountHash!==o.accountHash,expiresAt:p.expiresAt,requiresConfirmation:true,serverVerified:false,startupOnly:true};
 },deps);
}
function apply(c,id,deps={}){
 if(!/^\d+-[a-f0-9]{16}$/.test(id||''))throw Error('账号绑定预览无效，请重新核对');
 return (deps.withLock||require('./environment-sessions.cjs').withLock)(()=>withData(c,()=>{
  owned(c);const file=path.join(directory(c),'plans',id+'.json'),p=read(file),time=now(deps);
  if(!p||Object.keys(p).some(k=>!['schema','id','environment','namespaceHash','accountHash','maskedEmail','previousHash','previousMaskedEmail','createdAt','expiresAt'].includes(k))||p.schema!==1||p.id!==id||p.environment!==c.name||p.namespaceHash!==namespace(c)||!/^[a-f0-9]{64}$/.test(p.accountHash)||!(p.previousHash===null||/^[a-f0-9]{64}$/.test(p.previousHash))||!Number.isSafeInteger(p.expiresAt)||!Number.isSafeInteger(p.createdAt)||time<p.createdAt||time>=p.expiresAt||p.expiresAt-p.createdAt!==TTL)throw Error('账号绑定预览已失效，请重新核对');
  if(digest(bindingFile(c))!==p.previousHash)throw Error('账号绑定已改变，请重新核对');
  const sessions=(deps.inspect||require('./environment-sessions.cjs').inspect)(c.name);
  if(sessions.sessions.some(s=>!['guard-service','guard','private-engine'].includes(s.kind)))throw Error('请先退出这个环境的 Claude 命令行、专用 VSCode 和 Firefox，再绑定账号');
  const b=binding(c),o=normalized(c,(deps.observe||observeUnderLease)(c));
  if(!o.loggedIn||o.accountHash!==p.accountHash||o.maskedEmail!==p.maskedEmail)throw Error('登录账号在预览后发生变化，请重新核对');
  const stamp=new Date(time).toISOString();
  io.write(bindingFile(c),{schema:1,environment:c.name,namespaceHash:namespace(c),accountHash:o.accountHash,maskedEmail:o.maskedEmail,createdAt:b?.createdAt||stamp,updatedAt:stamp});
  return {...result(c,binding(c),o,deps),applied:true,identityChanged:false,loginChanged:false};
 },deps));
}
function recovery(args){
 if(!Array.isArray(args)||args.some(x=>typeof x!=='string'))return false;
 if(args.length===1&&['--help','-h','--version','-v'].includes(args[0]))return true;
 if(args[0]!=='auth'||!['login','logout','status'].includes(args[1]))return false;
 if(args.length===2)return true;
 return args.length===3&&(args[1]==='status'?['--json','--text','--help','-h']:['--help','-h']).includes(args[2]);
}
function assertLaunch(c,args=[],deps={}){
 if(c.mode!=='guarded'||recovery(args))return {allowed:true,recovery:recovery(args),startupOnly:true};
 // Account identity is advisory. Keep directory ownership isolation, while
 // account changes, missing login and observer failures never revoke networking.
 owned(c);return {...saved(c),allowed:true,advisory:true,startupOnly:true};
}
// Catalog hint only: never invokes the vendor or reads credentials while viewing.
function legacySaved(c){
 try{const b=binding(c);return {state:b?'saved':'unbound',maskedEmail:b?.maskedEmail||'',serverVerified:false,loginVerified:false};}
 catch{return {state:'unavailable',maskedEmail:'',serverVerified:false,loginVerified:false};}
}

const observationFile=c=>path.join(directory(c),'last-observation.json');
function lastObservation(c){
 try{const o=optional(observationFile(c));if(!o||Object.keys(o).some(k=>!['schema','environment','state','loggedIn','maskedEmail','boundMaskedEmail','bound','authMethod','credentialSource','checkedAt','reason','observation','startupOnly','serverVerified','advisory','accountChanged','previousMaskedEmail','accountHash','namespaceHash'].includes(k))||o.schema!==1||o.environment!==c.name||o.namespaceHash!==namespace(c)||!['unbound','match','mismatch','signedout'].includes(o.state)||!(o.accountHash===null||/^[a-f0-9]{64}$/.test(o.accountHash||''))||typeof o.loggedIn!=='boolean'||typeof o.maskedEmail!=='string'||o.maskedEmail.length>320||/[\x00-\x1f\x7f]/.test(o.maskedEmail)||!Number.isFinite(Date.parse(o.checkedAt)))return null;return o;}catch{return null;}
}
function refresh(c,deps={}){
 const old=lastObservation(c),time=now(deps),age=old?time-Date.parse(old.checkedAt):Infinity;
 if(deps.maxAgeMs>0&&age>=0&&age<deps.maxAgeMs)return {...old,observation:'local-offline',serverVerified:false,cached:true,...(deps.displayEmail?{displayEmail:displayIdentity(c,old.accountHash)}:{})};
 let accountHash=null,displayEmail='';
 const s=status(c,{...deps,observe:value=>{const raw=(deps.observe||(v=>observeUnderLease(v,deps)))(value);const identity=normalized(value,raw);accountHash=identity.accountHash;displayEmail=identity.email||'';return raw;}});s.advisory=true;
 if(s.state==='unavailable')return {...s,lastMaskedEmail:old?.maskedEmail||legacySaved(c).maskedEmail||'',lastCheckedAt:old?.checkedAt||''};
 s.accountChanged=!!(old?.loggedIn&&s.loggedIn&&old.accountHash!==accountHash)||s.state==='mismatch';
 if(s.accountChanged){s.previousMaskedEmail=old?.maskedEmail||s.boundMaskedEmail;s.reason='当前本地账号与之前记录不同，已显示你现在使用的账号；不会阻止启动或更改登录。';}
 try{io.write(observationFile(c),{...s,accountHash,namespaceHash:namespace(c)});}catch{/* A failed display cache must not affect login or Guard. */}
 return {...s,...(deps.displayEmail?{displayEmail}:{})};
}
function displayIdentity(c,expected){
 try{owned(c);const m=readClaudeMeta(c)?.oauthAccount;if(!m)return '';const orgId=m.organizationUuid||m.accountUuid||'';const id=normalized(c,{loggedIn:true,authMethod:'claude.ai',apiProvider:'firstParty',configDirectory:c.configDir,email:m.emailAddress,orgId});return id.accountHash===expected?id.email:'';}catch{return '';}
}
function saved(c){
 const o=lastObservation(c);
 if(o)return {state:o.loggedIn?'saved':'signedout',maskedEmail:o.loggedIn?o.maskedEmail:'',checkedAt:o.checkedAt,source:'last-observation',serverVerified:false,loginVerified:false};
 try{owned(c);const m=readClaudeMeta(c)?.oauthAccount,email=m?.emailAddress;
  if(typeof email==='string'&&email.length<=320&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return {state:'saved',maskedEmail:maskedEmail(email.toLowerCase()),source:'local-metadata',serverVerified:false,loginVerified:false};
 }catch{/* Directory or metadata failures never cause another account lookup. */}
 return legacySaved(c);
}

module.exports={status,refresh,lastObservation,plan,apply,assertLaunch,observe,observeContainer,recovery,saved};
