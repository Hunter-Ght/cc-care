'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const cfg = require('./config.cjs');
const deploy = require('./deploy.cjs');
const base = c => path.join(cfg.envDir(c.name), 'login-browser');
function validate(browser) {
  if (!browser || browser.engine !== 'firefox' || typeof browser.binary !== 'string' || !path.isAbsolute(browser.binary) || /[\0\r\n]/.test(browser.binary) || Object.keys(browser).some(k => !['engine', 'binary'].includes(k))) throw Error('Login browser must be Firefox with an absolute executable path');
}
function url(value) {
  // Errors deliberately never echo OAuth URLs, state, authorization codes or tokens.
  if (typeof value !== 'string' || value.length > 16384 || /[\x00-\x20\x7f]/.test(value)) throw Error('Invalid login browser URL');
  let parsed; try { parsed = new URL(value); } catch { throw Error('Invalid login browser URL'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || (parsed.port && parsed.port !== '443')) throw Error('Login browser accepts HTTPS URLs on port 443 only');
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(parsed.hostname)) throw Error('Login browser requires a public domain name');
  return value; // Preserve OAuth query and PKCE/state bytes exactly.
}
function captchaCanvasOverrides() {
  // Scope by both top-level site and frame's base domain. Keep every other
  // target, including normalized region/font/device APIs, inherited. Never
  // grant the canvas permission: ALLOW would bypass pixel randomization.
  const overrides = '-CanvasImageExtractionPrompt,-CanvasExtractionFromThirdPartiesIsBlocked,-CanvasExtractionBeforeUserInputIsBlocked,-EfficientCanvasRandomization,+CanvasRandomization';
  // The efficient path can return unchanged synthetic pixels. Force the legacy
  // randomizer here so compatibility does not become a raw-pixel exemption.
  return JSON.stringify(['claude.ai', 'claude.com'].map(firstPartyDomain => ({
    firstPartyDomain, thirdPartyDomain: 'hcaptcha.com', overrides
  })));
}
function preferences(port, region = null, transport = 'compatible', fingerprint = 'strict', platform = process.platform) {
  if (!['compatible','standard'].includes(transport)) throw Error('Invalid browser transport mode');
  if (!['strict','natural'].includes(fingerprint)) throw Error('Invalid browser fingerprint mode');
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Invalid login browser proxy port');
  const natural = fingerprint === 'natural';
  const result = {
    ...(platform === 'win32' ? require('./platform/apps.cjs').windowsFirefoxPreferences() : {}),
    'network.proxy.type': 1, 'network.proxy.http': '127.0.0.1', 'network.proxy.http_port': port,
    'network.proxy.ssl': '127.0.0.1', 'network.proxy.ssl_port': port,
    'network.proxy.share_proxy_settings': true, 'network.proxy.failover_direct': false,
    'network.proxy.allow_bypass': false, 'network.proxy.socks_remote_dns': true,
    // Only the local OAuth callback bypasses the proxy; LAN/private subnets do not.
    'network.proxy.no_proxies_on': 'localhost, 127.0.0.1, ::1',
    'network.proxy.allow_hijacking_localhost': false,
    'network.trr.mode': 5, 'network.dns.disablePrefetch': true,
    'network.prefetch-next': false, 'network.predictor.enabled': false,
    'network.http.speculative-parallel-limit': 0, 'network.http.http3.enable': false,
    'network.http.http2.enabled': transport === 'standard',
    'network.dns.disableIPv6': true, 'media.peerconnection.enabled': false,
    'geo.enabled': false, 'permissions.default.geo': 2,
    'geo.provider.use_corelocation': false, 'geo.prompt.open_system_prefs': false,
    'privacy.resistFingerprinting': !natural, 'privacy.resistFingerprinting.letterboxing': !natural,
    'browser.contentblocking.category': 'strict',
    'browser.safebrowsing.malware.enabled': false, 'browser.safebrowsing.phishing.enabled': false,
    'browser.safebrowsing.downloads.enabled': false,
    'app.normandy.enabled': false, 'app.shield.optoutstudies.enabled': false,
    'beacon.enabled': false, 'browser.send_pings': false,
    'extensions.getAddons.cache.enabled': false, 'extensions.pocket.enabled': false,
    'datareporting.healthreport.uploadEnabled': false, 'datareporting.policy.dataSubmissionEnabled': false,
    'toolkit.telemetry.enabled': false, 'toolkit.telemetry.unified': false,
    'browser.shell.checkDefaultBrowser': false, 'browser.startup.page': 0,
    'browser.startup.homepage': 'about:blank', 'browser.startup.homepage_override.mstone': 'ignore',
    'browser.newtabpage.enabled': false, 'browser.aboutwelcome.enabled': false,
    'signon.rememberSignons': false, 'identity.fxaccounts.enabled': false,
    'browser.sessionstore.resume_from_crash': false,
    'network.protocol-handler.external-default': false,
    'network.captive-portal-service.enabled': false, 'network.connectivity-service.enabled': false
  };
  if (natural) {
    // Firefox persists preferences omitted by the next user.js. Explicitly
    // neutralize the enhanced policy's site overrides without editing prefs.js.
    Object.assign(result, {
      'privacy.resistFingerprinting.pbmode': false,
      'privacy.fingerprintingProtection': true, 'privacy.fingerprintingProtection.pbmode': true,
      'privacy.fingerprintingProtection.overrides': '-AllTargets,+FontVisibilityBaseSystem,+FontVisibilityLangPack,+FontVisibilityRestrictGenerics',
      'privacy.fingerprintingProtection.granularOverrides': '[]',
      'privacy.fingerprintingProtection.remoteOverrides.enabled': false
    });
  }
  if (region) {
    // RFP forces UTC. Use FPP for environments with an exit timezone.
    if(typeof region.timezone!=='string'||!region.timezone||typeof region.language!=='string'||Intl.getCanonicalLocales(region.language)[0]!==region.language)throw Error('Invalid browser region settings');
    new Intl.DateTimeFormat(region.language, {timeZone:region.timezone});
    if (region.locale !== region.language||!['en-US','ja-JP','zh-TW','zh-HK','en-GB','en-CA','en-AU','en-SG','de-DE','fr-FR','ko-KR'].includes(region.language)||(region.languages&&JSON.stringify(region.languages)!==JSON.stringify([region.language,new Intl.Locale(region.language).language]))) throw Error('Dedicated Firefox requires a consistent supported language policy');
    if (!natural) {
      Object.assign(result, {
        'privacy.resistFingerprinting': false, 'privacy.resistFingerprinting.pbmode': false,
        'privacy.fingerprintingProtection': true, 'privacy.fingerprintingProtection.pbmode': true,
        'privacy.fingerprintingProtection.overrides': '+AllTargets,-JSDateTimeUTC'+(region.language==='en-US'?'':',-JSLocale,-JSLocalePrompt'),
        'privacy.fingerprintingProtection.remoteOverrides.enabled': false,
        'privacy.fingerprintingProtection.granularOverrides': captchaCanvasOverrides()
      });
    }
    Object.assign(result, {
        'privacy.spoof_english': region.language==='en-US'?2:1,
        'intl.accept_languages': (region.languages || [region.language]).join(', '),
        'intl.locale.requested': region.locale,
        'intl.locale.privacy.web_exposed': region.locale,
        'intl.regional_prefs.use_os_locales': false
    });
  }
  return result;
}
const userJS = (port, region = null, transport = 'compatible', fingerprint = 'strict') => '// CAC-owned login profile. Do not reuse a personal browser profile.\n' + Object.entries(preferences(port,region,transport,fingerprint)).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n') + '\n';
function currentRegion(c) {return c.region?.mode==='exit-ip' ? require('./region.cjs').current(c) : null;}
const cachePreferences = {
  'browser.cache.disk.smart_size.enabled': false,
  'browser.cache.disk.capacity': 768 * 1024
};
function prepareCache(profile) {
  const io=require('./local-data-fs.cjs'), file=path.join(profile,'prefs.js');
  io.safe(file);
  let before='';
  if(fs.existsSync(file)){
    const stat=fs.lstatSync(file);
    if(!stat.isFile()||stat.size>4*1024*1024)throw Error('Firefox 偏好文件无法安全读取');
    const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
    try{before=fs.readFileSync(fd,'utf8');}finally{fs.closeSync(fd);}
  }
  // These are storage preferences. Keep the protected user.js byte-compatible
  // with an already deployed Guard, which can run across a desktop App update.
  const setting=/^\s*user_pref\(\s*"browser\.cache\.disk\.(?:smart_size\.enabled|capacity|parent_directory)"\s*,/;
  const prefs={...cachePreferences,'browser.cache.disk.parent_directory':profile};
  const desired=Object.entries(prefs).map(([key,value])=>`user_pref(${JSON.stringify(key)}, ${JSON.stringify(value)});`);
  const lines=before.split('\n');
  const current=lines.filter(line=>setting.test(line)).map(line=>line.trim());
  if(current.length===desired.length&&desired.every(line=>current.includes(line)))return;
  const retained=lines.filter(line=>!setting.test(line)).join('\n');
  cfg.atomic(file,retained+(!retained||retained.endsWith('\n')?'':'\n')+desired.join('\n')+'\n');
}
function checkBrowserDirectories(dir,profile) {
  const io=require('./local-data-fs.cjs');
  for(const p of [dir,profile,path.join(profile,'cache2')]){
    io.safe(p);
    if(fs.existsSync(p)&&!fs.lstatSync(p).isDirectory())throw Error('Firefox 资料位置需要是目录');
  }
}
function firefoxData(dir) {
  const io=require('./local-data-fs.cjs');
  const home=path.join(dir,'home');
  const applicationData=path.join(home,'firefox-app-data');
  const localData=path.join(home,'firefox-local-data');
  for(const p of [home,applicationData,localData])io.mkdir(p);
  return {HOME:home,MOZ_APP_DATA:applicationData,MOZ_LOCAL_APP_DATA:localData};
}
function startupError(message,code='CC_BROWSER_STARTUP') {
  return Object.assign(Error(message),{code});
}
function ensureStopped(c) {
  const f = path.join(base(c), 'process.json');
  if (!fs.existsSync(f)) return;
  if (status(c).state === 'stopped') return;
  throw Error('Close the dedicated login browser before launching or changing it');
}
function configureUnderLease(c, binary, apply = false) {
  const browser = { engine: 'firefox', binary }; validate(browser);
  if (c.mode !== 'guarded') throw Error('The login browser requires guarded mode and a validated route');
  fs.accessSync(binary, fs.constants.X_OK);
  const next = cfg.validate({ ...c, browser });
  const op = deploy.target(path.join(cfg.envDir(c.name), 'managed.json'), JSON.stringify(next, null, 2) + '\n', 'profile');
  const plan = { schema: 1, environment: c.name, operations: op.before === op.after ? [] : [op] };
  if (!apply) return { ...deploy.summary(plan), requiresVSCodeReharden: true, defaultBrowserChanged: false };
  require('./vscode.cjs').ensureStopped(c); ensureStopped(c);
  return { ...deploy.apply(plan), requiresVSCodeReharden: true, defaultBrowserChanged: false };
}
function prepareUnderLease(c, region = currentRegion(c)) {
  validate(c.browser);
  if (c.mode !== 'guarded') throw Error('The login browser requires guarded mode');
  fs.accessSync(c.browser.binary, fs.constants.X_OK); ensureStopped(c);
  const dir = base(c); const profile = path.join(dir, 'profile');
  checkBrowserDirectories(dir,profile);
  const io=require('./local-data-fs.cjs');
  const marker = path.join(dir, 'owner.json');
  io.safe(marker);
  if (fs.existsSync(profile) && !fs.existsSync(marker)) throw Error('Refusing to use an unowned browser profile');
  if (fs.existsSync(marker)) {
    const owner = cfg.readJSON(marker);
    if (owner.schema !== 1 || owner.name !== c.name || owner.profile !== profile) throw Error('Login browser ownership mismatch');
  }
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 }); fs.chmodSync(dir, 0o700); fs.chmodSync(profile, 0o700);
  cfg.writeJSON(marker, { schema: 1, name: c.name, profile });
  const file = path.join(profile, 'user.js');
  io.safe(file);
  cfg.atomic(file, userJS(c.guardPort,region,require('./browser-transport.cjs').read(c).mode,require('./browser-fingerprint.cjs').read(c).mode));
  prepareCache(profile);
  // Firefox's auto-update switches are profile preferences on macOS (see firefox-updates.cjs);
  // never part of the protected user.js, never a reason to stop the launch.
  require('./firefox-updates.cjs').applyToProfile(profile);
  return profile;
}
function configure(c,binary,apply=false) {
 if(!apply)return configureUnderLease(c,binary,apply);
 const release=require('./data-access.cjs').acquire(c,{shared:true});
 try{return configureUnderLease(c,binary,apply);}finally{release();}
}
function prepare(c, region) {
 const release=require('./data-access.cjs').acquire(c,{shared:true});
 try{return prepareUnderLease(c,region);}finally{release();}
}
function processEvidence(pid) {
  try {
    // ps lstart follows the caller's TZ/locale. The OAuth helper has the exit
    // timezone while the desktop may have the Mac's timezone; compare the
    // canonical UTC process birth used by region leases instead.
    // kill(pid,0) also succeeds for a zombie. During normal Firefox shutdown
    // its executable identity may already be gone while its parent has not
    // reaped it. A positively observed terminal state is stopped, not tampering.
    const row=execFileSync('/bin/ps',['-p',String(pid),'-o','stat=','-o','comm='],{encoding:'utf8',timeout:2000}).trim();
    const match=row.match(/^(\S+)\s+(.+)$/);if(!match)return null;
    if(match[1].startsWith('Z'))return {state:'exited'};
    if(match[1].includes('E'))return {state:'exiting'};
    const birth=require('./region.cjs').birth(pid);if(!birth)return null;
    const executable=match[2];
    return {birth,executable};
  } catch {return null;}
}
function status(c, evidence=processEvidence) {
  const record=path.join(base(c),'process.json');
  if(!fs.existsSync(record))return {state:'stopped',configured:Boolean(c.browser),settingsPrepared:false};
  const r=cfg.readJSON(record);
  if(!Number.isInteger(r.pid)||r.pid<=0)throw Error('Invalid login browser process record');
  // A protected system process can reuse the PID and refuse kill(pid, 0).
  // Only a comparable, different kernel start instant clears that old record.
  // Read it first and on its own: the evidence below also runs /bin/ps, and a
  // failing ps must not hide a positively proven reuse.
  const nativeBirth = value => typeof value === 'string' && /^proc-start:[1-9][0-9]*:(?:0|[1-9][0-9]{0,5})$/.test(value);
  if (nativeBirth(r.birth)) {const current=require('./region.cjs').birth(r.pid);if (nativeBirth(current) && current !== r.birth) return {state:'stopped',configured:Boolean(c.browser),settingsPrepared:false};}
  const actual=evidence(r.pid);
  if (nativeBirth(r.birth) && nativeBirth(actual?.birth) && r.birth !== actual.birth) return {state:'stopped',configured:Boolean(c.browser),settingsPrepared:false};
  try {process.kill(r.pid,0);} catch(e) {if(e.code==='ESRCH')return {state:'stopped',configured:Boolean(c.browser)};throw e;}
  if(actual?.state==='exited')return {state:'stopped',configured:Boolean(c.browser)};
  if(actual?.state==='exiting')return {state:'closing',configured:Boolean(c.browser),canClose:false,settingsPrepared:false};
  // The process can exit between the liveness probe and identity inspection.
  if(!actual){try{process.kill(r.pid,0);}catch(e){if(e.code==='ESRCH')return {state:'stopped',configured:Boolean(c.browser)};throw e;}}
  const verified=Boolean(actual && r.birth && actual.birth===r.birth && actual.executable===r.executable && Boolean(c.browser?.binary && fs.existsSync(c.browser.binary)) && r.executable===fs.realpathSync(c.browser.binary) && r.configHash===cfg.fingerprint(c));
  const user=path.join(base(c),'profile','user.js');let region=null,regionReady=true;
  try{region=currentRegion(c);if(region)regionReady=r.regionBindingHash===require('./region.cjs').bindingHash(region);}catch{regionReady=false;}
  const settingsPrepared=regionReady&&fs.existsSync(user)&&fs.readFileSync(user,'utf8')===userJS(c.guardPort,region,require('./browser-transport.cjs').read(c).mode,require('./browser-fingerprint.cjs').read(c).mode);
  return {state:verified?(regionReady?'running':'region-stale'):'unverified-process',pid:r.pid,configured:Boolean(c.browser),settingsPrepared,canClose:verified,regionReady,loginAcceptance:'not-tested'};
}
function close(c) {
  const s=status(c);if(s.state==='stopped')return {state:'stopped',changed:false};
  if(!s.canClose)throw Error('Dedicated browser process identity cannot be confirmed; close it yourself');
  process.kill(s.pid,'SIGTERM');return {state:'closing',changed:true,profileRetained:true};
}
async function open(c,value) {return launch(c,url(value));}
async function blank(c) {return launch(c,'about:blank');}
async function web(c) {return open(c,'https://claude.ai/new');}
function protection(c) {
  validate(c.browser);
  const file=path.join(base(c),'profile','user.js');let settingsMatch=false;
  let region=null,regionReady=true;try{region=currentRegion(c);}catch{regionReady=false;}
  const fp=require('./browser-fingerprint.cjs').read(c);
  if(regionReady&&fs.existsSync(file)){const s=fs.lstatSync(file);if(!s.isSymbolicLink()&&s.isFile())settingsMatch=fs.readFileSync(file,'utf8')===userJS(c.guardPort,region,require('./browser-transport.cjs').read(c).mode,fp.mode);}
  let handoffSupported=false,handoffVersion='';if(c.binary){try{const r=require('./browser-handoff.cjs').inspect(c.binary);handoffSupported=true;handoffVersion=r.version;}catch{}}
  const fpLabel=fp.mode==='natural'?(c.region?.mode==='exit-ip'?'natural-exit-region':'natural-fonts-only'):(c.region?.mode==='exit-ip'?'fpp-exit-region':'rfp-utc');
  return {transport:require('./browser-transport.cjs').read(c),fingerprint:fp,configured:true,engine:'firefox',settingsMatch,regionReady,fingerprintingMode:fpLabel,geolocationPolicy:'disabled',cliHandoffSupported:handoffSupported,cliHandoffVersion:handoffVersion,process:status(c).state,defaultBrowserChanged:false,expectedProxyPort:c.guardPort,scope:'configuration-and-owned-process-only',dnsLeakTested:false,udpLeakTested:false};
}
// Checks only the ownership marker and that common storage roots are not
// links out of the profile; never reads site data. null: nothing to check yet
// (Firefox never prepared); false: any other refusal, including permissions.
function profileStorage(c) {
  try {
    const io=require('./local-data-fs.cjs'),dir=base(c),profile=path.join(dir,'profile');
    const marker=path.join(dir,'owner.json');
    io.safe(marker);io.safe(profile);
    const owner=cfg.readJSON(marker);
    if(owner.schema!==1||owner.name!==c.name||owner.profile!==profile)return false;
    const st=fs.lstatSync(profile);
    if(!st.isDirectory()||(require('./platform/posix.cjs').mode(st)&0o077))return false;
    for(const item of ['cookies.sqlite','cookies.sqlite-wal','webappsstore.sqlite','storage.sqlite','storage/default','storage/temporary']) {
      io.safe(path.join(profile,item));
    }
    return true;
  } catch (e) {return e?.code==='ENOENT'?null:false;}
}
async function check(c) {
  validate(c.browser);await require('./vscode.cjs').ready(c);
  const region=c.region?.mode==='exit-ip'?await require('./region.cjs').ensure(c):null;
  const result=await require('./browser-check.cjs').run(c,(_profile,target)=>launch(c,target),{expectedRegion:region,rendering:true});
  result.checks.profileStorageOwned=profileStorage(c);
  let guard;try{const s=await require('./guard.cjs').status(c);guard={state:s.state,fresh:s.state==='ready'&&Date.now()<s.expiresAt,checkedAt:new Date().toISOString()};}catch{guard={state:'unavailable',fresh:false};}
  return {...result,configuration:protection(c),guard,wholeSystemVerified:false,realOAuthTested:false};
}
async function launchUnderLease(c, target) {
  validate(c.browser);
  if (c.mode !== 'guarded') throw Error('The login browser requires guarded mode');
  await require('./vscode.cjs').ready(c);
  const region=c.region?.mode==='exit-ip'?await require('./region.cjs').ensure(c):null;
  const io=require('./local-data-fs.cjs'),dir=base(c),recordFile=path.join(dir,'process.json');
  io.safe(dir);fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const lock=path.join(dir,'launch.lock');io.safe(lock);
  if(fs.existsSync(lock)) {
    const content=fs.readFileSync(lock,'utf8'),pid=Number(content);
    if(!Number.isInteger(pid)||pid<=0)throw Error('Unverifiable browser launch lock; inspect before removing it');
    try{process.kill(pid,0);throw Error('Another browser launch is still running');}catch(e){if(e.code!=='ESRCH')throw e;}
    if(fs.readFileSync(lock,'utf8')!==content)throw Error('Browser launch lock changed');fs.unlinkSync(lock);
  }
  const fd=fs.openSync(lock,'wx',0o600);fs.writeFileSync(fd,String(process.pid));fs.closeSync(fd);
  let child,preflight,reused=false;
  try {
    const previous=status(c);if(previous.state==='closing')throw Error('专用 Firefox 正在退出，请等窗口关闭后再打开；后台保护无需停止。');reused=previous.state!=='stopped';
    let data;
    try{data=firefoxData(dir);}
    catch{throw startupError('无法准备此环境的专用 Firefox 数据目录，请检查目录权限后重试。','CC_BROWSER_PROFILE');}
    let record,profile,proof;
    if(reused){
      if(previous.state!=='running'||!previous.canClose||!previous.settingsPrepared)throw Error('CC_BROWSER_SESSION_CHANGED: 请退出这个环境的专用 Firefox 后重新打开；后台保护无需停止，VSCode 也不用退出。');
      io.safe(recordFile);record=cfg.readJSON(recordFile);
      if(record.remotingMode!=='profile-only'||!/^[a-f0-9]{64}$/.test(record.handoffProof||''))throw Error('CC_BROWSER_SESSION_UPGRADE: 这个专用 Firefox 由旧版启动，请先退出它再重新打开一次。后台保护无需停止，VSCode 也不用退出。');
      profile=path.join(dir,'profile');proof=record.handoffProof;
      // Never rewrite a running profile, account, region lease or process owner.
      io.safe(path.join(dir,'owner.json'));checkBrowserDirectories(dir,profile);
      const owner=cfg.readJSON(path.join(dir,'owner.json'));
      if(owner.schema!==1||owner.name!==c.name||owner.profile!==profile)throw Error('Unowned login browser profile');
    }else{
      try{profile=prepare(c,region);}
      catch(e){if(!/^(EACCES|EPERM|ENOSPC|ENOTDIR|ELOOP)$/.test(e.code||'')&&!/Firefox|Unsafe local data file|unowned browser profile|Login browser ownership/.test(e.message))throw e;
        throw startupError('无法准备此环境的专用 Firefox 配置，请检查 Firefox 的安装位置、资料目录权限和可用空间。','CC_BROWSER_PROFILE');
      }
      proof=require('node:crypto').randomBytes(32).toString('hex');
    }
    // Claude privacy shims, preloads, browser overrides and authentication
    // environment never belong to Firefox or its GPU/content processes.
    let env={...data,PATH:'/usr/bin:/bin:/usr/sbin:/sbin'};
    for(const key of ['TMPDIR','USER','LOGNAME','__CF_USER_TEXT_ENCODING'])if(process.env[key])env[key]=process.env[key];
    if(region)env=require('./region.cjs').environment(c,env,region);
    const verifyOwner=()=>{
      const live=status(c);if(live.state!=='running'||!live.canClose||!live.settingsPrepared||live.pid!==(reused?previous.pid:child?.pid))throw Error('Dedicated browser changed before navigation');
      io.safe(recordFile);const current=cfg.readJSON(recordFile);if(current.handoffProof!==proof||current.remotingMode!=='profile-only')throw Error('Dedicated browser proof changed');
      if(region&&require('./region.cjs').bindingHash(currentRegion(c))!==require('./region.cjs').bindingHash(region))throw Error('Browser region changed');
    };
    // Always release remote destinations through a fresh local page. The raw
    // destination is never passed to Firefox's remote command or process list.
    preflight=await require('./browser-check.cjs').begin(c,{...(region?{expectedRegion:region,requireRegionMatch:true}:{}),navigationTarget:target,profileProof:{token:proof,initialize:!reused},beforeAccept:async()=>{await require('./vscode.cjs').ready(c);verifyOwner();}});
    if(reused){
      child=spawn(c.browser.binary,['--profile',profile,'--new-tab',preflight.url],{env,stdio:'ignore'});
      await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{child.kill('SIGTERM');reject(Error('Dedicated browser handoff timed out'));},7000);child.once('error',()=>{clearTimeout(timer);reject(Error('Dedicated browser handoff failed; no default-browser fallback'));});child.once('exit',code=>{clearTimeout(timer);code===0?resolve():reject(Error('Dedicated browser handoff failed; no default-browser fallback'));});});
      const measured=await preflight.result;verifyOwner();
      return {launched:true,reused:true,pid:previous.pid,engine:'firefox',defaultBrowserUsed:false,fingerprintAnonymityGuaranteed:false,regionPreflight:{passed:true,measuredAt:measured.measuredAt,checks:measured.checks}};
    }
    child=spawn(c.browser.binary,['--new-instance','--profile',profile,'--new-window',preflight.url],{env,stdio:'ignore',detached:true});
    const startupFailure=()=>startupError('专用 Firefox 未能完成启动。请确认 Firefox 已安装在“应用程序”中，并检查当前环境的资料权限和磁盘空间。');
    const launched=await new Promise((resolve,reject)=>{
      child.once('error',()=>reject(startupFailure()));
      child.once('spawn',()=>{
        try{const releaseChild=require('./environment-sessions.cjs').acquire(c,{pid:child.pid,role:'browser'});child.once('exit',releaseChild);
          if(region){const releaseRegion=require('./region.cjs').acquire(c,region,{pid:child.pid,role:'browser'});child.once('exit',releaseRegion);}
          const evidence=processEvidence(child.pid);if(!evidence?.birth||!evidence?.executable)throw startupFailure();
          cfg.writeJSON(recordFile,{pid:child.pid,startedAt:new Date().toISOString(),configHash:cfg.fingerprint(c),remotingMode:'profile-only',handoffProof:proof,...(region?{regionBindingHash:require('./region.cjs').bindingHash(region)}:{}),...evidence});
          child.unref();resolve({launched:true,reused:false,pid:child.pid,engine:'firefox',defaultBrowserUsed:false,fingerprintAnonymityGuaranteed:false});
        }catch(e){child.kill();reject(e);}
      });
    });
    let onExit;
    try{
      const exited=new Promise((_,reject)=>{
        onExit=()=>reject(startupFailure());
        child.once('exit',onExit);
        if(child.exitCode!==null||child.signalCode!==null)onExit();
      });
      const measured=await Promise.race([preflight.result,exited]);
      return region?{...launched,regionPreflight:{passed:true,measuredAt:measured.measuredAt,checks:measured.checks}}:launched;
    }catch(e){
      if(e.message.startsWith('Browser check timed out'))throw startupError('专用 Firefox 已启动，但还没有完成窗口初始化。请检查是否有 Firefox 弹窗，关闭后再重试。');
      throw e;
    }finally{child.removeListener('exit',onExit);}
  }catch(e){if(child&&!reused&&child.exitCode===null&&child.signalCode===null){try{child.kill('SIGTERM');}catch{}}throw e;}
  finally{preflight?.close();fs.rmSync(lock,{force:true});}
}
async function launch(c,target) {
  if(c.mode!=='guarded')throw Error('The login browser requires guarded mode');
  const release=require('./data-access.cjs').acquire(c,{shared:true});
  let releaseEnvironment;try{releaseEnvironment=require('./environment-sessions.cjs').acquire(c,{role:'browser-launch'});return await launchUnderLease(c,target);}finally{releaseEnvironment?.();release();}
}
module.exports = { profileStorage, validate, url, preferences, userJS, captchaCanvasOverrides, configure, prepare, open, blank, status, close, processEvidence, ensureStopped, base, web, check, protection };
