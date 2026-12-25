'use strict';
// Region evidence belongs to the verified exit IP, never to the Mac's location.
const fs=require('node:fs'),path=require('node:path'),net=require('node:net'),https=require('node:https'),tls=require('node:tls'),crypto=require('node:crypto'),cp=require('node:child_process');
const cfg=require('./config.cjs'),io=require('./local-data-fs.cjs');
// Capture before privacy adapters: birth identity must never depend on session TZ.
const nativeExecFileSync=cp.execFileSync.bind(cp),nativeBunSpawnSync=typeof Bun==='undefined'?null:Bun.spawnSync.bind(Bun);
const TTL=24*60*60*1000;
const PROVIDERS=Object.freeze([
 {host:'ipwho.is',path:'/?fields=success,ip,country_code,timezone.id'},
 {host:'ipapi.co',path:'/json/'},
 {host:'api.ip.sb',path:'/geoip'},
 {host:'ipwhois.app',path:'/json/?objects=success,ip,country_code,timezone'},
 {host:'get.geojs.io',path:'/v1/ip/geo.json'}
]);
const HOSTS=PROVIDERS.map(p=>p.host);
const failure=(message,detail)=>Object.assign(Error(message+'\n出口地区诊断：'+detail),{regionDiagnostic:detail});
function providerIssue(error){
 if(error?.code==='CC_REGION_RATE_LIMITED')return '限流';
 if(error?.code==='CC_REGION_TIMEOUT')return '超时';
 if(require('./tls-trust.cjs').isCertificateError(error))return '证书校验失败';
 if(/Invalid |rejected exit IP/.test(error?.message||''))return '未返回有效地区资料';
 return '不可用';
}
const enabled=c=>c.region?.mode==='exit-ip';
const file=c=>path.join(cfg.envDir(c.name),'region','evidence.json');
function validatePolicy(p){
 if(!p||p.mode!=='exit-ip'||Object.keys(p).some(k=>!['mode','language'].includes(k)))throw Error('Invalid exit-IP region policy');
 if(p.language!==undefined&&!['auto','en-US','ja-JP','zh-TW','zh-HK','en-GB','en-CA','en-AU','en-SG','de-DE','fr-FR','ko-KR'].includes(p.language))throw Error('请选择已适配的地区语言');
 return p;
}
function language(value){try{const normalized=Intl.getCanonicalLocales(value);if(normalized.length!==1||normalized[0]!==value||value.length>40)throw Error();return value;}catch{throw Error('Invalid region language');}}
function timezone(value){try{if(value==='UTC')return 'UTC';if(typeof value!=='string'||value.length>80||!value.includes('/')||!/^[A-Za-z0-9_+/-]+$/.test(value))throw Error();return new Intl.DateTimeFormat('en-US',{timeZone:value}).resolvedOptions().timeZone;}catch{throw Error('Invalid exit IP timezone');}}
function ip(value){if(typeof value!=='string'||!net.isIP(value))throw Error('Invalid exit IP');return net.isIP(value)===6?new URL('http://['+value+']/').hostname.slice(1,-1):value;}
function localeFor(c,country){
 validatePolicy(c.region);
 if(c.region.language!=='auto')return c.region.language||'en-US';
 return ({US:'en-US',JP:'ja-JP',TW:'zh-TW',HK:'zh-HK',GB:'en-GB',CA:'en-CA',AU:'en-AU',SG:'en-SG',DE:'de-DE',FR:'fr-FR',KR:'ko-KR'})[country]||'en-US';
}

function bindingHash(r){return cfg.hash(JSON.stringify([r.ip,r.country,r.timezone,r.language,r.locale]));}
function checkedStatus(c,s,now=Date.now()){
 if(!s||s.name!==c.name||s.configHash!==cfg.fingerprint(c)||s.state!=='ready'||!Number.isFinite(s.expiresAt)||now>=s.expiresAt||s.country!==c.expectedCountry)throw Error('Region protection requires a fresh validated Guard route');
 return {...s,ip:ip(s.ip)};
}
function readJSON(f){io.safe(f);const st=fs.lstatSync(f);if(!st.isFile()||st.size>16384||(require('./platform/posix.cjs').mode(st)&0o077)!==0)throw Error('Unsafe region evidence');return JSON.parse(fs.readFileSync(f,'utf8'));}
function statusFile(c){return readJSON(path.join(cfg.envDir(c.name),'guard-status.json'));}
function validProviderPair(list){return Array.isArray(list)&&list.length===2&&new Set(list).size===2&&list.every(h=>HOSTS.includes(h));}
function evidence(c,r,s,now){
 if(!r||r.schema!==1||r.profileHash!==cfg.fingerprint(c)||r.node!==c.expectedNode||r.country!==c.expectedCountry||ip(r.ip)!==s.ip||!Number.isFinite(r.createdAt)||now<r.createdAt||r.expiresAt!==r.createdAt+TTL||now>=r.expiresAt||r.timezone!==timezone(r.timezone)||r.language!==localeFor(c,r.country)||r.locale!==r.language||JSON.stringify(r.languages)!==JSON.stringify([r.language,new Intl.Locale(r.language).language])||!validProviderPair(r.providers))throw Error('Exit IP region evidence is missing, stale or changed; check region again');
 return r;
}
function current(c,deps={}){
 if(!enabled(c))return null;
 const now=deps.now??Date.now(),s=checkedStatus(c,deps.status||statusFile(c),now);
 return evidence(c,readJSON(file(c)),s,now);
}
function request(c,host,target){
 if(!HOSTS.includes(host))throw Error('Unsupported region provider');
 return (async()=>{
  const socket=await require('./net.cjs').tunnel(`http://127.0.0.1:${c.guardPort}`,host,443,c.timeoutMs);
  try{return await new Promise((resolve,reject)=>{
   const trust=require('./tls-trust.cjs'),verification=trust.options();
   const agent=new https.Agent({keepAlive:false});agent.createConnection=()=>tls.connect({...verification,socket,servername:host});
   const req=https.get('https://'+host+target,{agent,headers:{Accept:'application/json','Accept-Encoding':'identity','User-Agent':'CAC-Region/1'}},res=>{
    let body='';res.setEncoding('utf8');res.on('data',chunk=>{body+=chunk;if(Buffer.byteLength(body)>16384)req.destroy(Error('Region provider response too large'));});res.on('error',reject);res.on('end',()=>{clearTimeout(deadline);agent.destroy();if(res.statusCode===429)return reject(Object.assign(Error('Region provider rate limited'),{code:'CC_REGION_RATE_LIMITED'}));if(res.statusCode!==200)return reject(Error('Region provider unavailable'));try{resolve(JSON.parse(body));}catch{reject(Error('Invalid region provider JSON'));}});
   });
   const deadline=setTimeout(()=>req.destroy(Object.assign(Error('Region provider timeout'),{code:'CC_REGION_TIMEOUT'})),Math.max(5000,c.timeoutMs));
   req.on('error',error=>{clearTimeout(deadline);agent.destroy();const checked=trust.failure(error,'region',host);reject(error.code==='CC_REGION_TIMEOUT'?error:checked===error?Error('Region provider unavailable; no direct fallback'):checked);});
  });}finally{socket.destroy();}
 })();
}
function normalize(host,value){
 if(value&&(value.error||value.success===false)&&[value.reason,value.message].some(text=>typeof text==='string'&&/rate[\s_-]*limit|too many requests/i.test(text)))throw Object.assign(Error('Region provider rate limited'),{code:'CC_REGION_RATE_LIMITED'});
 if(!value||value.success===false||value.error||typeof value.country_code!=='string'||!/^[A-Z]{2}$/.test(value.country_code))throw Error('Region provider rejected exit IP');
 const tz=typeof value.timezone==='object'&&value.timezone!==null?value.timezone.id:value.timezone;
 return {host,ip:ip(value.ip),country:value.country_code,timezone:timezone(tz)};
}
async function ensure(c,deps={}){
 if(!enabled(c))return null;
 validatePolicy(c.region);
 const status=deps.status||(()=>require('./guard.cjs').status(c)),now=()=>deps.now?.()??Date.now();
 const before=checkedStatus(c,await status(),now());
 try{const cached=current(c,{status:before,now:now()});assertActive(c,cached.ip,bindingHash(cached),deps);return cached;}catch(e){if(/active region|Unverifiable region/.test(e.message))throw e;}
 assertActive(c,before.ip,null,deps);
 const get=deps.request||((host,target)=>request(c,host,target));
 // Query the two primary providers first; fall back to backups ONLY when a
 // provider is unavailable or returns invalid data. Contradictory answers
 // (wrong IP/country or timezone disagreement) fail immediately without fallback.
 const accepted=[];
 const failed=new Map();
 const verifyOne=(res)=>{
  if(res.ip!==before.ip||res.country!==c.expectedCountry){
   const detail=res.country!==c.expectedCountry?`返回国家 ${res.country}，已验证国家为 ${c.expectedCountry}`:'返回的 IP 与已验证出口不同';
   throw failure('Exit IP region provider disagrees with the verified route',`${res.host} ${detail}。请重新检查出口或更换节点。`);
  }
  if(accepted.length===1&&accepted[0].timezone!==res.timezone){
   throw failure('Exit IP region providers disagree',`${accepted[0].host} 返回 ${accepted[0].timezone}，${res.host} 返回 ${res.timezone}。请重新检查出口或更换节点。`);
  }
  accepted.push(res);
 };
 const tryProvider=async(p)=>{
  try{
   const raw=await get(p.host,p.path);
   return {ok:true,value:normalize(p.host,raw)};
  }catch(e){
   failed.set(p.host,providerIssue(e));
   return {ok:false};
  }
 };
 const primary=await Promise.all(PROVIDERS.slice(0,2).map(tryProvider));
 for(const item of primary){if(item.ok)verifyOne(item.value);}
 for(const p of PROVIDERS.slice(2)){
  if(accepted.length>=2)break;
  const item=await tryProvider(p);
  if(item.ok)verifyOne(item.value);
 }
 if(accepted.length<2)throw failure('Region providers unavailable',`只取得 ${accepted.length}/2 个有效结果。 ${HOSTS.filter(host=>failed.has(host)).map(host=>host+' '+failed.get(host)).join('；')}。稍后重试。`);
 const usedProviders=accepted.map(r=>r.host);
 const after=checkedStatus(c,await status(),now());
 if(after.ip!==before.ip||JSON.stringify(after.route)!==JSON.stringify(before.route))throw Error('Exit IP changed during region lookup; retry after closing old sessions');
 const createdAt=now(),lang=localeFor(c,after.country),r={schema:1,profileHash:cfg.fingerprint(c),node:c.expectedNode,ip:after.ip,country:after.country,timezone:accepted[0].timezone,language:lang,locale:lang,languages:[lang,new Intl.Locale(lang).language],providers:usedProviders,createdAt,checkedAt:new Date(createdAt).toISOString(),expiresAt:createdAt+TTL};
 assertActive(c,r.ip,bindingHash(r),deps);io.mkdir(path.dirname(file(c)));io.write(file(c),r);return r;
}
function environment(c,base,r){
 if(!enabled(c))return {...base};
 r=r||current(c);
 const payload={schema:1,timeZone:r.timezone,locale:r.locale,languages:r.languages,country:r.country,source:'exit-ip',verifiedAt:r.checkedAt};
 const cleaned={...base};for(const key of Object.keys(cleaned))if(key.startsWith('LC_')||['TZ','LANG','LANGUAGE','CAC_REGION_JSON','CAC_REGION_BINDING'].includes(key))delete cleaned[key];
 return {...cleaned,TZ:r.timezone,LANG:r.language.replaceAll('-','_')+'.UTF-8',LC_ALL:r.language.replaceAll('-','_')+'.UTF-8',LANGUAGE:r.languages.join(':'),CAC_REGION_JSON:JSON.stringify(payload),CAC_REGION_BINDING:bindingHash(r)};
}
const leaseDir=c=>path.join(cfg.envDir(c.name),'region','sessions');
function removeLease(file){try{io.unlink(file);}catch(e){if(e.code!=='ENOENT')throw e;}}
function birth(pid){
 if(!Number.isInteger(pid)||pid<=0||pid>2147483647)return null;
 // Windows: process creation time from the bundled helper, same format as the
 // macOS helper. No helper means no identity, which callers refuse.
 if(process.platform==='win32')return require('./platform/process.cjs').processBirth(pid);
 try{const env={PATH:'/usr/bin:/bin:/usr/sbin:/sbin',TZ:'UTC',LANG:'C',LC_ALL:'C'};
 const helper=path.join(__dirname,'native','process-identity');
 if(fs.existsSync(helper)){
  const stat=fs.lstatSync(helper);if(!stat.isFile()||stat.isSymbolicLink()||(require('./platform/posix.cjs').mode(stat)&0o6000)!==0)return null;
  let output;
  if(nativeBunSpawnSync){const result=nativeBunSpawnSync([helper,String(pid)],{env,stdout:'pipe',stderr:'pipe',timeout:2000});if(result.exitCode!==0)return null;output=Buffer.from(result.stdout).toString().trim();}
  else output=nativeExecFileSync(helper,[String(pid)],{env,encoding:'utf8',timeout:2000,maxBuffer:1024,stdio:['ignore','pipe','ignore']}).trim();
  return /^proc-start:[1-9][0-9]*:(?:0|[1-9][0-9]{0,5})$/.test(output)?output:null;
 }
 // Source checkouts can run without a compiled macOS helper. Distributed Apps
 // require the signed native helper; an installed-but-failing helper never
 // falls back to the setuid /bin/ps executable inside a restricted process.
 const args=['-p',String(pid),'-o','lstart='];
 if(nativeBunSpawnSync){const result=nativeBunSpawnSync(['/bin/ps',...args],{env,stdout:'pipe',stderr:'pipe'});return result.exitCode===0?Buffer.from(result.stdout).toString().trim()||null:null;}
 return nativeExecFileSync('/bin/ps',args,{env,encoding:'utf8',timeout:2000,stdio:['ignore','pipe','ignore']}).trim()||null;
 }catch{return null;}
}

function active(c,deps={}){
 const dir=leaseDir(c);io.safe(dir);if(!fs.existsSync(dir))return [];
 const names=fs.readdirSync(dir);if(names.length>1024)throw Error('Unverifiable region sessions');
 const result=[];
 for(const name of names){
  if(!/^\d+-[a-f0-9]{24}\.json$/.test(name))throw Error('Unverifiable region session');
  const f=path.join(dir,name);let r;
  // Directory snapshots outlive short plugin tasks. Their normal release may
  // remove a record before this scan opens it; all other read failures matter.
  try{r=readJSON(f);}catch(e){if(e.code==='ENOENT')continue;throw e;}
  if(r.schema!==1||!Number.isInteger(r.pid)||r.pid<=0||!name.startsWith(r.pid+'-')||!r.birth||!/^[a-f0-9]{64}$/.test(r.binding)||!net.isIP(r.ip))throw Error('Unverifiable region session');
  const actual=(deps.birth||birth)(r.pid);
  if(actual===r.birth)result.push(r);
  else if(actual===null){try{process.kill(r.pid,0);throw Error('Unverifiable region process');}catch(e){if(e.code!=='ESRCH')throw e;}}
  // Dead and reused PID records are ignored. Clean only this exact immutable name.
  if(actual!==r.birth)removeLease(f);
 }
 return result;
}
function assertActive(c,exitIP,binding,deps={}){
 if(!enabled(c))return;
 const blockers=active(c,deps).filter(r=>r.ip!==exitIP||(binding&&r.binding!==binding));
 if(blockers.length){
  const roles={claude:'Claude',browser:'专用 Firefox','strict-container':'容器 Claude','vscode-host':'专用 VSCode','claude-child':'Claude 子进程','privacy-process':'Claude 子进程'};
  const sessions=blockers.slice(0,4).map(r=>`${Object.hasOwn(roles,r.role)?roles[r.role]:'专用会话'} PID ${r.pid}`);
  throw failure('Close active region sessions before using a changed exit IP or timezone',`请先退出使用旧出口或时区的会话：${sessions.join('、')}${blockers.length>4?` 等 ${blockers.length} 个会话`:''}，再重新打开。`);
 }
}
function acquire(c,r,{pid=process.pid,role='claude',...deps}={}){
 if(!enabled(c))return ()=>{};
 const currentRecord=current(c),hash=bindingHash(r);
 if(bindingHash(currentRecord)!==hash)throw Error('Region changed before session start');
 assertActive(c,r.ip,hash,deps);const started=(deps.birth||birth)(pid);if(!started)throw Error('Cannot verify region session process');
 io.mkdir(leaseDir(c));const token=pid+'-'+crypto.randomBytes(12).toString('hex'),target=path.join(leaseDir(c),token+'.json');
 // Stage outside the scanned directory so no peer sees partial JSON or a
 // temporary filename. Rename publishes the complete private record at once.
 const stage=path.join(path.dirname(leaseDir(c)),'.session-'+token);io.safe(stage);
 try{fs.writeFileSync(stage,JSON.stringify({schema:1,pid,birth:started,binding:hash,ip:r.ip,role})+'\n',{mode:0o600,flag:'wx'});io.rename(stage,target);}finally{if(fs.existsSync(stage))io.unlink(stage);}
 try{if(bindingHash(current(c))!==hash)throw Error('Region changed during session start');assertActive(c,r.ip,hash,deps);}catch(e){removeLease(target);throw e;}
 let released=false;return ()=>{if(!released){removeLease(target);released=true;}};
}
function report(c){
 if(!enabled(c))return {enabled:false,mode:'disabled',state:'disabled',geolocation:'not-verified',nativeLocation:'not-covered'};
 try{const r=current(c);return {enabled:true,mode:'exit-ip',languagePolicy:c.region.language||'en-US',state:'ready',timezone:r.timezone,language:r.language,locale:r.locale,country:r.country,ipMasked:net.isIP(r.ip)===4?r.ip.split('.').slice(0,2).join('.')+'.*.*':r.ip.split(':').slice(0,2).join(':')+'::…',checkedAt:r.checkedAt,expiresAt:Math.min(r.expiresAt,checkedStatus(c,statusFile(c)).expiresAt),browserPolicy:'denied',geolocation:'browser-policy-denied',nativeLocation:'not-covered',fingerprintingMode:'regional-targets',providers:r.providers};}catch{return {enabled:true,mode:'exit-ip',languagePolicy:c.region.language||'en-US',state:'unavailable',geolocation:'not-verified',nativeLocation:'not-covered'};}
}
module.exports={TTL,HOSTS,PROVIDERS,enabled,validatePolicy,timezone,localeFor,bindingHash,current,ensure,environment,active,assertActive,acquire,report,normalize,checkedStatus,file,birth};
