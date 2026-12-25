'use strict';
// Bounded filesystem observation, not a firewall or browser-memory attestation.
const fs=require('node:fs'),path=require('node:path');
const cfg=require('./config.cjs'),io=require('./local-data-fs.cjs');
function stamp(file){
 let s;try{s=fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')return 'missing';throw e;}
 if(s.isSymbolicLink())return 'link:'+fs.readlinkSync(file);
 return [s.dev,s.ino,s.mode,s.uid,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
}
function tree(dir){io.safe(dir);if(!fs.existsSync(dir))return 'missing';const result=[];let count=0;function walk(file){if(++count>12000)throw Error('受管插件文件过多，无法完成有界核对');const s=fs.lstatSync(file);if(s.isSymbolicLink())throw Error('受管插件出现链接');result.push(file+':'+stamp(file));if(s.isDirectory())for(const name of fs.readdirSync(file).sort())walk(path.join(file,name));}walk(dir);return cfg.hash(result.join('\n'));}
const BROWSER_KEYS=['network.proxy.type','network.proxy.http','network.proxy.http_port','network.proxy.ssl','network.proxy.ssl_port','network.proxy.failover_direct','network.proxy.no_proxies_on','network.http.http3.enable','network.http.http2.enabled','media.peerconnection.enabled','geo.enabled','permissions.default.geo','network.trr.mode','network.dns.disableIPv6'];
function inspectBrowserPrefs(c,region,startedAt){
 const file=path.join(cfg.envDir(c.name),'login-browser/profile/prefs.js');io.safe(file);if(!fs.existsSync(file))return {state:'not-observed'};
 const stat=fs.lstatSync(file);if(!stat.isFile()||stat.size>4*1024*1024)throw Error('Firefox 偏好文件无法核对');
 if(!Number.isFinite(Date.parse(startedAt))||stat.mtimeMs<Date.parse(startedAt))return {state:'not-observed'};
 inspectPreferenceFile(c,region,file);
 return {state:'verified-persisted-file',browserMemoryVerified:false};
}
function inspectPreferenceFile(c,region,file){
 io.safe(file);const stat=fs.lstatSync(file);if(!stat.isFile()||stat.size>4*1024*1024)throw Error('Firefox 偏好文件无法核对');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let text;try{text=fs.readFileSync(fd,'utf8');}finally{fs.closeSync(fd);}
 const values=new Map();for(const line of text.split('\n')){const m=line.match(/^user_pref\(("(?:[^"\\]|\\.)*"),\s*(.*)\);\s*$/);if(!m)continue;const key=JSON.parse(m[1]);if(BROWSER_KEYS.includes(key)){if(values.has(key))throw Error('Firefox 关键偏好重复');values.set(key,JSON.parse(m[2]));}}
 const expected=require('./browser.cjs').preferences(c.guardPort,region,require('./browser-transport.cjs').read(c).mode,require('./browser-fingerprint.cjs').read(c).mode);for(const key of BROWSER_KEYS)if(!values.has(key)||values.get(key)!==expected[key])throw Error('Firefox 的代理、WebRTC 或定位偏好已改变');
}
function create(c,deps={}){
 const clock=deps.now||Date.now,root=cfg.envDir(c.name),cache=new Map();let latched=null,lastFull=0,lastAt=null,stage='verification',generation=0,asyncRehash=null;
 const browserStamp=c.browser?stamp(c.browser.binary):null;
 // Container backend: no entry starts the Mac Claude binary (launch.run enters
 // the container first), so its attestation is not checked here even when an
 // earlier native setup left privacy.mode=verified and a now-stale record
 // (0.36.33 regression: such environments latched CC_PROTECTION_PRIVACY). The
 // container backend record and identity are checked instead; switching the
 // backend back while Guard runs latches, and a native start checks privacy.
 const startedAsPureContainer=(()=>{try{return require('./strict-container.cjs').backend(c.name)==='container';}catch{return false;}})();
 const state={state:'pending',checkedAt:null,scope:'owned-files-and-startup-account-evidence',browserMemoryVerified:false,perRequestAccountVerified:false,firewall:false};
 const privacy=()=>{require('./privacy.cjs').inspect(c,c.binary);};
 const plugin=()=>require('./vscode.cjs').inspect(c);
 function latchFailure(failedStage){
  latched=true;
  const [kind,reason]=failures[failedStage]||failures[failedStage.startsWith('firefox')?'firefox':'verification'];
  Object.assign(state,{state:'blocked',generation:++generation,checkedAt:new Date(clock()).toISOString(),reasonCode:'CC_PROTECTION_'+kind.toUpperCase().replaceAll('-','_'),reason,repair:kind==='account'?'review-local-account':'reprepare-owned-environment'});
 }
 // Periodic 60s re-hash of the ~200MB Claude binary uses chunked async streams
 // so Guard's single-threaded TCP forwarding event loop never freezes for ~250ms.
 // Any stat/inode/mtime/ctime change still triggers an immediate synchronous check.
 function scheduleBinaryRehash(){
  if(asyncRehash||startedAsPureContainer||!c.binary||c.privacy?.mode!=='verified')return;
  const expected=c.privacy?.binaryHash;
  if(!expected||!/^[a-f0-9]{64}$/.test(expected))return;
  const crypto=require('node:crypto');
  asyncRehash=new Promise(resolve=>{
   try{
    const s=fs.lstatSync(c.binary);if(s.isSymbolicLink()||!s.isFile()){latchFailure('privacy');return resolve();}
    const h=crypto.createHash('sha256'),stream=fs.createReadStream(c.binary,{highWaterMark:256*1024});
    stream.on('data',chunk=>h.update(chunk));
    stream.once('error',()=>{latchFailure('privacy');resolve();});
    stream.once('end',()=>{if(h.digest('hex')!==expected)latchFailure('privacy');resolve();});
   }catch{latchFailure('privacy');resolve();}
  }).finally(()=>{asyncRehash=null;});
 }
 function checkItem(id,files,verify){stage=id;for(const file of files)if(file.startsWith(cfg.home()+path.sep))io.safe(file);const signature=cfg.hash(files.map(file=>file+':'+stamp(file)).join('\n'));if(cache.get(id)!==signature){verify();cache.set(id,signature);}}
 const failures={
  verification:['verification','受管保护核对未通过，请退出专用窗口后重新准备。'],
  'browser-program':['browser-program','Firefox 程序发生变化，请退出专用浏览器后重新准备。'],
  profile:['profile','环境设置发生变化，请停止保护后重新准备。'],
  privacy:['privacy','Claude 程序或设备信息保护校验未通过，请退出专用窗口后重新准备。'],
  'container-backend':['container-backend','隔离容器配置或设备身份记录校验未通过，请退出容器后重新核对。'],
  plugin:['plugin','专用插件或启动器校验未通过，请退出专用 VSCode 后查看修复方案。'],
  firefox:['firefox','专用 Firefox 的身份、地区或关键设置核对未通过，请先退出专用浏览器后重新检查。'],
  account:['account','本地账号核对未通过，请到“Claude 与浏览器”核对账号；无需清空环境。']
 };
 function sample(){
  if(latched)return {...state};
  try{
   const now=clock();
   if(lastAt!==null&&(now<lastAt||now-lastAt>Math.max(2000,c.intervalMs||5000))){
    // Sleep/scheduling gaps invalidate observations, not the protected files.
    // Revoke old connections now; only a full next sample and a fresh route
    // probe may recover. Permanent integrity failures remain latched below.
    cache.clear();lastFull=0;lastAt=now;generation++;
    Object.assign(state,{state:'rechecking',generation,checkedAt:new Date(now).toISOString(),reasonCode:'CC_PROTECTION_OBSERVATION_GAP',reason:'检测到休眠或后台检查中断，旧连接已暂停。正在重新核对程序、账号和固定出口；通过后自动恢复，无需重新配置。',repair:'wait-for-fresh-verification'});
    return {...state};
   }
   stage='verification';
   if(now-lastFull>60000){
    const hadPrivacy=cache.has('privacy');
    const savedPrivacy=cache.get('privacy');
    cache.clear();
    if(!deps.verify&&hadPrivacy&&savedPrivacy&&c.privacy?.binaryHash){
     // Keep the verified stat signature so unchanged 200MB binaries re-hash asynchronously
     // via chunked streams instead of freezing Guard's event loop; any stat change still
     // mismatches immediately and runs synchronous privacy.inspect().
     cache.set('privacy',savedPrivacy);
     scheduleBinaryRehash();
    }
    lastFull=now;
   }
   if(deps.verify){deps.verify();}
   else{
    stage='browser-program';if(c.browser&&stamp(c.browser.binary)!==browserStamp)throw Error('Firefox 程序发生变化，请重新准备并实测');
    stage='profile';
    if(cfg.fingerprint(cfg.load(c.name))!==cfg.fingerprint(c))throw Error('环境配置已改变，请停止保护并重新准备');
    if(!startedAsPureContainer){
     checkItem('privacy',[c.binary,path.join(root,'privacy-verification.json'),...['uuid','hostname','mac_address','machine_id'].map(k=>path.join(root,k))],privacy);
    }else{
     checkItem('container-backend',[path.join(root,'strict','backend.json'),path.join(root,'strict','identity.json')],()=>{
      const strict=require('./strict-container.cjs');
      if(strict.backend(c.name)!=='container')throw Error('隔离容器后端状态已改变');
      strict.identityStatus(c.name);
     });
    }
    stage='plugin';const stateFile=require('./vscode.cjs').stateFile(c);
    if(fs.existsSync(stateFile)){
     io.safe(stateFile);const record=cfg.readJSON(stateFile);if(typeof record.root!=='string'||path.resolve(record.root)!==record.root||!record.root.startsWith(path.join(root,'vscode','releases')+path.sep))throw Error('专用插件目录不属于当前环境');
     const signature=tree(record.root);checkItem('plugin',[stateFile,path.join(record.root,'cac-policy.json'),record.root+'.seal.json',path.join(root,'bin','claude-vscode'),path.join(root,'vscode/user-data/User/settings.json')],()=>{plugin();cache.set('plugin-tree',signature);});
     if(cache.get('plugin-tree')!==signature){plugin();cache.set('plugin-tree',signature);}
    }
    stage='firefox';const user=path.join(root,'login-browser/profile/user.js'),processFile=path.join(root,'login-browser/process.json'),prefs=path.join(root,'login-browser/profile/prefs.js');
    // A stopped browser can still have the previous exit's timezone in user.js.
    // Launch rewrites it and checks actual renderer readings before navigation;
    // do not deadlock Guard readiness on a browser that is not running.
    if(fs.existsSync(processFile)){
     io.safe(processFile);state.browserCheckStage='process-identity';const browser=require('./browser.cjs'),status=browser.status(c);
     if(status.state!=='stopped'&&status.state!=='closing'){
      if(!status.canClose)throw Error('专用浏览器身份已失效，请先退出浏览器');
     let region;try{region=require('./region.cjs').current(c);}catch{region=null;}
      // Route expiry makes status region-stale too. It is not evidence that
      // Firefox identity/settings were changed. Keep critical proxy/RTC/geo
      // checks, while Guard and region leases separately deny stale routes.
      state.browserRegionObservation=region?'verified':'awaiting-fresh-route';
      state.browserCheckStage='managed-preferences';
      checkItem('firefox-'+(region?require('./region.cjs').bindingHash(region):'route-unverified'),[user,c.browser.binary,require('./browser-transport.cjs').file(c),require('./browser-fingerprint.cjs').file(c)],()=>{inspectPreferenceFile(c,region,user);if(region&&fs.readFileSync(user,'utf8')!==browser.userJS(c.guardPort,region,require('./browser-transport.cjs').read(c).mode,require('./browser-fingerprint.cjs').read(c).mode))throw Error('专用 Firefox 保护设置已改变，请退出浏览器后重新准备');});
      state.browserCheckStage='persisted-preferences';
      checkItem('firefox-persisted',[processFile,prefs],()=>{const record=cfg.readJSON(processFile);state.persistedBrowserPreferences=inspectBrowserPrefs(c,region,record.startedAt).state;});
      state.browserCheckStage='verified';
     }else{state.persistedBrowserPreferences=status.state==='closing'?'browser-exiting':'browser-stopped';state.browserCheckStage=status.state==='closing'?'exiting':'stopped';}
    }
    const accountFiles=['accounts/binding.json','.claude/.credentials.json','.claude/.claude.json'].map(k=>path.join(root,k));
    checkItem('account',accountFiles,()=>{require('./accounts.cjs').assertLaunch(c);});
   }
   Object.assign(state,{state:'verified',generation,checkedAt:new Date(clock()).toISOString(),reason:null,reasonCode:null,repair:null});
  }catch{latched=true;const [kind,reason]=failures[stage]||failures[stage.startsWith('firefox')?'firefox':'verification'];Object.assign(state,{state:'blocked',generation:++generation,checkedAt:new Date(clock()).toISOString(),reasonCode:'CC_PROTECTION_'+kind.toUpperCase().replaceAll('-','_'),reason,repair:kind==='account'?'review-local-account':'reprepare-owned-environment'});}
  // Synchronous hashing/offline auth checks can themselves take seconds. Count
  // the gap from completion, otherwise a successful slow check causes a loop.
  lastAt=clock();
  return {...state};
 }
 return {sample,status:()=>({...state})};
}
module.exports={create,stamp,tree,inspectBrowserPrefs,BROWSER_KEYS};
