'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),http=require('node:http');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const browser=require('../runtime/browser.cjs'),checks=require('../runtime/browser-check.cjs'),cfg=require('../runtime/config.cjs');
const expected=()=>({timezone:'America/New_York',language:'en-US',locale:'en-US',languages:['en-US','en']});
const sample=()=>({schema:2,timezone:expected().timezone,utcOffsetMinutes:checks.offsetMinutes(expected().timezone),languages:['en-US','en'],intlLocale:'en-US',workerTimezone:expected().timezone,workerLanguages:['en-US','en'],workerLocale:'en-US',workerUTCOffsetMinutes:checks.offsetMinutes(expected().timezone),geolocationAPI:false,geolocationPermission:'denied',browser:'Firefox',browserMajor:158,platform:'Mac',screen:{widthBucket:1200,heightBucket:800},hardwareConcurrency:8,canvasAvailable:true,webRTCAvailable:false});
function post(url,value,language='en-US,en;q=0.9'){
 return new Promise((resolve,reject)=>{const u=new URL(url);const req=http.request(u,{method:'POST',headers:{Origin:u.origin,'Content-Type':'application/json','Accept-Language':language},agent:false},res=>{let body='';res.on('data',c=>body+=c);res.on('end',()=>resolve({status:res.statusCode,body}));});req.on('error',reject);req.end(JSON.stringify(value));});
}
test('exit region uses all FPP targets except forced UTC and retains language, location and proxy protections',()=>{
 const p=browser.preferences(17900,expected());assert.equal(p['privacy.resistFingerprinting'],false);assert.equal(p['privacy.fingerprintingProtection'],true);assert.equal(p['privacy.fingerprintingProtection.overrides'],'+AllTargets,-JSDateTimeUTC');assert.equal(p['privacy.spoof_english'],2);assert.equal(p['intl.accept_languages'],'en-US, en');assert.equal(p['geo.enabled'],false);assert.equal(p['permissions.default.geo'],2);assert.equal(p['geo.provider.use_corelocation'],false);assert.equal(p['media.peerconnection.enabled'],false);assert.equal(p['network.proxy.failover_direct'],false);
 assert.equal(browser.preferences(17900)['privacy.resistFingerprinting'],true);
 for(const region of [{...expected(),timezone:'unknown-zone'},{...expected(),timezone:undefined},{...expected(),language:'zh-CN',locale:'zh-CN'},{...expected(),languages:['en-US','zh-CN']}])assert.throws(()=>browser.preferences(17900,region));
});
test('captcha compatibility is scoped to Claude plus hCaptcha and keeps explicit Canvas randomization',()=>{
 const p=browser.preferences(17900,expected()),overrides=JSON.parse(p['privacy.fingerprintingProtection.granularOverrides']);
 assert.deepEqual(overrides.map(v=>v.firstPartyDomain),['claude.ai','claude.com']);
 for(const v of overrides){
  assert.deepEqual(Object.keys(v),['firstPartyDomain','thirdPartyDomain','overrides']);
  assert.equal(v.thirdPartyDomain,'hcaptcha.com');assert.ok(!v.firstPartyDomain.includes('*'));
  assert.deepEqual(v.overrides.split(','),['-CanvasImageExtractionPrompt','-CanvasExtractionFromThirdPartiesIsBlocked','-CanvasExtractionBeforeUserInputIsBlocked','-EfficientCanvasRandomization','+CanvasRandomization']);
 }
 assert.equal(p['privacy.fingerprintingProtection.remoteOverrides.enabled'],false);
 assert.equal(p['privacy.fingerprintingProtection.overrides'],'+AllTargets,-JSDateTimeUTC');
 assert.equal(browser.preferences(17900)['privacy.fingerprintingProtection.granularOverrides'],undefined);
});
test('browser report checks actual window and worker regions, locale, request language and denied geolocation independently',()=>{
 const report=checks.report(sample(),expected(),{acceptLanguage:'en-US,en;q=0.9'});for(const [key,value]of Object.entries(report.checks))if(key!=='timezoneUTC'&&key!=='regionalFontsHidden')assert.equal(value,true,key);
 assert.equal(report.checks.regionalFontsHidden,null,'schema 2 pages did not measure fonts');
 assert.equal(report.checks.timezoneUTC,false);assert.deepEqual(report.expectedRegion,expected());assert.equal(report.observedAcceptLanguage,'en-US,en;q=0.9');
 const wrong=checks.report({...sample(),intlLocale:'zh-CN',workerTimezone:'Asia/Shanghai',workerLocale:'zh-CN',workerLanguages:['zh-CN'],geolocationAPI:true,geolocationPermission:'prompt'},expected(),{acceptLanguage:'zh-CN'});
 for(const k of ['localeMatchesRegion','workerTimezoneMatchesExit','workerLanguageMatchesRegion','acceptLanguageMatchesRegion','geolocationBlocked'])assert.equal(wrong.checks[k],false,k);
 assert.equal(checks.report(sample()).checks.timezoneMatchesExit,false);
 assert.equal(checks.report(sample(),expected(),{acceptLanguage:'secret\nvalue'}).observedAcceptLanguage,null);
});
test('IANA offset verification handles US DST and quarter-hour zones without a fixed country offset',()=>{
 assert.equal(checks.offsetMinutes('America/New_York',Date.parse('2026-01-15T00:00:00Z')),300);assert.equal(checks.offsetMinutes('America/New_York',Date.parse('2026-07-15T00:00:00Z')),240);
 assert.equal(checks.offsetMinutes('America/Los_Angeles',Date.parse('2026-07-15T00:00:00Z')),420);assert.equal(checks.offsetMinutes('Asia/Taipei'),-480);assert.equal(checks.offsetMinutes('Asia/Tokyo'),-540);assert.equal(checks.offsetMinutes('Asia/Kathmandu'),-345);
});
test('preflight releases a destination only after all measured region checks pass',async()=>{
 const target='https://example.invalid/oauth?state=synthetic-secret';let accepted=0;
 const session=await checks.begin({}, {timeoutMs:5000,expectedRegion:expected(),requireRegionMatch:true,navigationTarget:target,beforeAccept:()=>accepted++});
 try{const page=await new Promise((resolve,reject)=>http.get(session.url,res=>{let s='';res.on('data',c=>s+=c);res.on('end',()=>resolve(s));}).on('error',reject));assert.equal(page.includes(target),false);assert.equal(page.includes('synthetic-secret'),false);
 const response=await post(session.url+'/result',sample());assert.equal(response.status,200);assert.equal(JSON.parse(response.body).next,target);const report=await session.result;assert.equal(accepted,1);assert.equal(JSON.stringify(report).includes('synthetic-secret'),false);
 }finally{session.close();}
});
test('preflight refuses wrong timezone, active geolocation and changed route without disclosing destination',async()=>{
 for(const [data,beforeAccept]of [[{...sample(),timezone:'Asia/Shanghai'},null],[{...sample(),geolocationAPI:true,geolocationPermission:'granted'},null],[sample(),()=>{throw Error('IP changed');}]]){
 const session=await checks.begin({}, {timeoutMs:5000,expectedRegion:expected(),requireRegionMatch:true,navigationTarget:'https://example.invalid/?secret=not-to-be-released',beforeAccept});
 try{const failed=assert.rejects(session.result,/refused/);const response=await post(session.url+'/result',data);assert.equal(response.status,412);assert.doesNotMatch(response.body,/secret|example.invalid/);await failed;}finally{session.close();}
 }
});
test('browser process stays closeable when its region becomes stale and refuses preparation without region evidence',()=>{
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'cac-browser-region-status-')),previous=process.env.CAC_HOME;process.env.CAC_HOME=temp;
 const region=require('../runtime/region.cjs'),original=region.current;
 try{
  const c=cfg.create('region',{expectedNode:'fixture',expectedCountry:'US',region:{mode:'exit-ip',language:'en-US'},browser:{engine:'firefox',binary:process.execPath}}),record={...expected(),ip:'203.0.113.2',country:'US'};
  region.current=()=>record;browser.prepare(c);const processRecord={pid:process.pid,birth:'fixture-birth',executable:fs.realpathSync(process.execPath),configHash:cfg.fingerprint(c),regionBindingHash:region.bindingHash(record)};cfg.writeJSON(path.join(browser.base(c),'process.json'),processRecord);
  const evidence=()=>({birth:processRecord.birth,executable:processRecord.executable});assert.equal(browser.status(c,evidence).state,'running');
  region.current=()=>{throw Error('stale region');};const stale=browser.status(c,evidence);assert.equal(stale.state,'region-stale');assert.equal(stale.canClose,true);assert.equal(stale.settingsPrepared,false);assert.equal(browser.protection(c).regionReady,false);
  fs.rmSync(path.join(browser.base(c),'process.json'));assert.throws(()=>browser.prepare(c),/stale region/);
 }finally{region.current=original;if(previous===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=previous;fs.rmSync(temp,{recursive:true,force:true});}
});
test('browser process identity is stable when OAuth helper and desktop use different timezones and languages',()=>{
 const {execFileSync}=require('node:child_process'),file=require.resolve('../runtime/browser.cjs');
 const read=(timezone,language)=>JSON.parse(execFileSync(process.execPath,['-e',`process.stdout.write(JSON.stringify(require(${JSON.stringify(file)}).processEvidence(Number(process.argv[1]))))`,String(process.pid)],{encoding:'utf8',timeout:5000,env:{...process.env,TZ:timezone,LANG:language,LC_ALL:language,NODE_OPTIONS:'',BUN_OPTIONS:''}}));
 const expected=read('UTC','C');assert.ok(expected?.birth);assert.ok(expected.executable);
 for(const zone of ['America/Los_Angeles','America/New_York','Asia/Taipei','Asia/Tokyo','Asia/Shanghai'])assert.deepEqual(read(zone,'zh_CN.UTF-8'),expected,zone);
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'cac-browser-cross-zone-')),previous={CAC_HOME:process.env.CAC_HOME,TZ:process.env.TZ};process.env.CAC_HOME=temp;
 try{
  const c=cfg.create('browser-cross-zone',{expectedNode:'fixture',expectedCountry:'US',browser:{engine:'firefox',binary:process.execPath}});browser.prepare(c);
  cfg.writeJSON(path.join(browser.base(c),'process.json'),{pid:process.pid,...expected,configHash:cfg.fingerprint(c)});
  process.env.TZ='Asia/Shanghai';assert.equal(browser.status(c).canClose,true);
  cfg.writeJSON(path.join(browser.base(c),'process.json'),{pid:process.pid,...expected,birth:'old-local-time-or-reused-PID',configHash:cfg.fingerprint(c)});
  assert.equal(browser.status(c).canClose,false);
 }finally{for(const [key,value]of Object.entries(previous)){if(value===undefined)delete process.env[key];else process.env[key]=value;}fs.rmSync(temp,{recursive:true,force:true});}
});
test('a real unreaped zombie is stopped rather than an unverified Firefox identity',{skip:process.platform!=='darwin'},async()=>{
 const cp=require('node:child_process'),root=fs.mkdtempSync('/private/tmp/cc-zombie-browser-'),old=process.env.CAC_HOME;process.env.CAC_HOME=root;let parent;
 try{
  const c=cfg.create('zombie',{expectedNode:'fixture',expectedCountry:'US',browser:{engine:'firefox',binary:process.execPath}});
  parent=cp.spawn('/usr/bin/python3',['-c','import os,time\npid=os.fork()\nif pid==0: os._exit(0)\nprint(pid,flush=True)\ntime.sleep(30)'],{stdio:['ignore','pipe','ignore']});
  const pid=await new Promise((resolve,reject)=>{let text='';parent.stdout.on('data',b=>{text+=b;if(text.includes('\n'))resolve(Number(text.trim()));});parent.once('error',reject);});
  let terminal=false;for(let i=0;i<100;i++){const stat=cp.execFileSync('/bin/ps',['-p',String(pid),'-o','stat='],{encoding:'utf8'}).trim();if(stat.startsWith('Z')){terminal=true;break;}await new Promise(r=>setTimeout(r,10));}assert.equal(terminal,true);
  cfg.writeJSON(path.join(browser.base(c),'process.json'),{pid,birth:'old-birth',executable:process.execPath,configHash:cfg.fingerprint(c)});
  assert.equal(browser.processEvidence(pid).state,'exited');assert.equal(browser.status(c).state,'stopped');assert.equal(browser.close(c).changed,false);
  assert.equal(browser.status(c,()=>({state:'exiting'})).state,'closing');
  assert.equal(browser.status(c,()=>null).state,'unverified-process','An unknown live identity must still block');
 }finally{if(parent){parent.kill('SIGTERM');await new Promise(r=>parent.once('exit',r));}if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(root,{recursive:true,force:true});}
});

test('regional font visibility: only fixed names, three states, and bad values are refused',()=>{
 const base=()=>({...sample(),schema:3,fontsVisible:[]});
 assert.equal(checks.report(base(),expected()).checks.regionalFontsHidden,true);
 const seen=checks.report({...base(),fontsVisible:['SimSun','Microsoft YaHei']},expected());assert.equal(seen.checks.regionalFontsHidden,false);assert.deepEqual(seen.observations.fontsVisible,['SimSun','Microsoft YaHei']);
 assert.equal(checks.report(sample(),expected()).checks.regionalFontsHidden,null,'older pages are unknown, not hidden');
 for(const bad of [['Helvetica'],['SimSun','SimSun'],'SimSun',[...checks.FONT_PROBES,'SimSun'],[1]])assert.throws(()=>checks.report({...base(),fontsVisible:bad},expected()),/invalid measurements/);
 assert.throws(()=>checks.report({...sample(),schema:3},expected()),/invalid measurements/,'schema 3 requires the font field');
 // The page can only ever send names from the fixed list.
 assert.ok(checks.pageHTML('n').includes(JSON.stringify(checks.FONT_PROBES)));
});
