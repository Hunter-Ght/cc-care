'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const cfg=require('../runtime/config.cjs'),region=require('../runtime/region.cjs');
async function fixture(run){const old=process.env.CAC_HOME,dir=fs.mkdtempSync(path.join(os.tmpdir(),'cac-region-test-'));process.env.CAC_HOME=dir;try{const c=cfg.create('r',{expectedNode:'fixture',expectedCountry:'US',region:{mode:'exit-ip',language:'en-US'}});let state={schema:1,name:c.name,configHash:cfg.fingerprint(c),state:'ready',ip:'203.0.113.4',country:'US',route:['fixture'],expiresAt:Date.now()+60000};const persist=()=>cfg.writeJSON(path.join(cfg.envDir(c.name),'guard-status.json'),state);persist();const provider=(host,timezone='America/Los_Angeles')=>({success:true,ip:state.ip,country_code:state.country,timezone:host==='ipwho.is'?{id:timezone}:timezone});const deps={status:async()=>state,request:async host=>provider(host)};await run({c,state,persist,provider,deps});}finally{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(dir,{recursive:true,force:true});}}
test('exit-IP region uses matching specific IANA zones and never guesses one US timezone',()=>fixture(async({c,state,provider,deps,persist})=>{
 for(const [address,zone]of [['203.0.113.4','America/Los_Angeles'],['203.0.113.5','America/New_York']]){state.ip=address;persist();const r=await region.ensure(c,{...deps,request:async host=>provider(host,zone)});assert.equal(r.timezone,zone);assert.equal(r.language,'en-US');assert.equal(r.ip,address);assert.equal(region.current(c).timezone,zone);}
}));
test('country alone, provider disagreement, missing zone and different route IP never authorize a timezone',()=>fixture(async({c,provider,deps})=>{
 const cases=[host=>provider(host,host==='ipwho.is'?'America/New_York':'America/Los_Angeles'),host=>({...provider(host),country_code:'JP'}),host=>({...provider(host),ip:'203.0.113.9'}),host=>({...provider(host),timezone:host==='ipwho.is'?{}:null})];
 for(const request of cases)await assert.rejects(region.ensure(c,{...deps,request:async host=>request(host)}));
 assert.equal(fs.existsSync(region.file(c)),false);
}));
test('same IP cached evidence skips lookup but stale, future, altered profile or expired Guard is refused',()=>fixture(async({c,state,persist,deps})=>{
 const r=await region.ensure(c,deps);let calls=0;await region.ensure(c,{...deps,request:async()=>{calls++;throw Error();}});assert.equal(calls,0);
 assert.throws(()=>region.current(c,{status:{...state,expiresAt:r.expiresAt+1},now:r.expiresAt}),/stale/);
 assert.throws(()=>region.current(c,{status:state,now:r.createdAt-1}),/stale/);
 state.expiresAt=Date.now()-1;persist();assert.throws(()=>region.current(c),/fresh/);assert.equal(region.report(c).state,'unavailable');
 state.expiresAt=Date.now()+60000;persist();assert.throws(()=>region.current({...c,expectedNode:'another'},{status:{...state,configHash:cfg.fingerprint({...c,expectedNode:'another'})}}),/stale/);
}));
test('IP or route movement during a provider query is rejected without publishing',()=>fixture(async({c,state,provider,deps})=>{
 let calls=0;await assert.rejects(region.ensure(c,{...deps,request:async host=>{const value=provider(host);if(++calls===2)state.ip='203.0.113.5';return value;}}),/changed/);assert.equal(fs.existsSync(region.file(c)),false);
}));
test('provider outage has no fallback to system timezone or country default',()=>fixture(async({c,deps})=>{
 await assert.rejects(region.ensure(c,{...deps,request:async()=>{throw Error('fixture offline');}}),
  e=>e.regionDiagnostic?.includes('0/2')&&!e.message.includes('fixture offline'));assert.throws(()=>region.current(c));
}));
test('managed environment replaces inherited timezone and every LC category, keeps unrelated developer settings',()=>fixture(async({c,deps})=>{
 const r=await region.ensure(c,deps),env=region.environment(c,{TZ:'Asia/Shanghai',LANG:'zh_CN.UTF-8',LC_ALL:'zh_CN.UTF-8',LC_TIME:'zh_CN.UTF-8',LC_MESSAGES:'zh_CN.UTF-8',LANGUAGE:'zh-CN',KEEP:'yes'},r);
 assert.equal(env.TZ,r.timezone);assert.equal(env.LANG,'en_US.UTF-8');assert.equal(env.LC_ALL,'en_US.UTF-8');assert.equal(env.LC_TIME,undefined);assert.equal(env.LC_MESSAGES,undefined);assert.equal(env.KEEP,'yes');assert.equal(JSON.parse(env.CAC_REGION_JSON).timeZone,r.timezone);
}));
test('Taipei and Tokyo use actual provider zones and English does not inherit the Mac language',()=>fixture(async({c,state,persist,provider,deps})=>{
 for(const [country,zone]of [['TW','Asia/Taipei'],['JP','Asia/Tokyo']]){c.expectedCountry=country;cfg.writeJSON(path.join(cfg.envDir(c.name),'managed.json'),c);state.country=country;state.configHash=cfg.fingerprint(c);persist();const r=await region.ensure(c,{...deps,request:async host=>provider(host,zone)});assert.equal(r.timezone,zone);assert.equal(r.locale,'en-US');}
}));
test('a Japanese exit with one agreeing provider is refused and reports rate limits and timeouts',()=>fixture(async({c,state,provider,deps})=>{
 c.expectedCountry='JP';c.region.language='auto';state.country='JP';state.configHash=cfg.fingerprint(c);
 await assert.rejects(region.ensure(c,{...deps,request:async host=>{
  if(host==='ipwho.is')return provider(host,'Asia/Tokyo');
  if(host==='ipapi.co')return {error:true,reason:'RateLimited'};
  if(host==='api.ip.sb')throw Object.assign(Error('private response'),{code:'CC_REGION_TIMEOUT'});
  throw Error('private response');
 }}),e=>e.regionDiagnostic?.includes('1/2')&&e.regionDiagnostic.includes('ipapi.co 限流')&&e.regionDiagnostic.includes('api.ip.sb 超时')&&!e.message.includes('private response')&&require('../runtime/desktop-terminal.cjs').errorText(e)===e.regionDiagnostic);
 assert.equal(fs.existsSync(region.file(c)),false);
 const ready=await region.ensure(c,{...deps,request:async host=>{
  if(host==='ipwho.is'||host==='get.geojs.io')return provider(host,'Asia/Tokyo');
  throw Error('fixture unavailable');
 }});
 assert.deepEqual(ready.providers,['ipwho.is','get.geojs.io']);
 assert.equal(ready.timezone,'Asia/Tokyo');
 assert.equal(ready.locale,'ja-JP');
}));
test('an active process pins region across IP changes until it exits or releases',()=>fixture(async({c,state,persist,provider,deps})=>{
 const r=await region.ensure(c,deps),release=region.acquire(c,r);try{assert.equal(region.active(c).length,1);state.ip='203.0.113.5';persist();assert.throws(()=>region.assertActive(c,state.ip),/active region/);
 let requests=0;
 await assert.rejects(region.ensure(c,{...deps,request:async()=>{requests++;}}),e=>e.regionDiagnostic?.includes('PID '+process.pid)&&!e.message.includes(state.ip));
 assert.equal(requests,0);
 }finally{release();}
 const next=await region.ensure(c,{...deps,request:async host=>provider(host,'America/New_York')});assert.equal(next.timezone,'America/New_York');assert.equal(region.active(c).length,0);
}));
test('a region lease released after directory listing does not abort another startup',t=>fixture(async({c,deps})=>{
 const r=await region.ensure(c,deps),release=region.acquire(c,r),dir=path.join(cfg.envDir(c.name),'region/sessions');
 const list=fs.readdirSync,unlink=fs.unlinkSync;let removed=false;
 const mock=t.mock.method(fs,'readdirSync',function(file,...args){const names=list.call(this,file,...args);if(file===dir&&!removed){removed=true;unlink(path.join(dir,names[0]));}return names;});
 try{assert.deepEqual(region.active(c),[]);assert.equal(removed,true);}finally{mock.mock.restore();release();}
}));
test('two region scans may reclaim the same stale lease without aborting startup',t=>fixture(async({c,deps})=>{
 const r=await region.ensure(c,deps),release=region.acquire(c,r),dir=path.join(cfg.envDir(c.name),'region/sessions'),file=path.join(dir,fs.readdirSync(dir)[0]);
 const unlink=fs.unlinkSync;let raced=false;
 const mock=t.mock.method(fs,'unlinkSync',function(target,...args){if(target===file&&!raced){raced=true;unlink.call(this,target,...args);}return unlink.call(this,target,...args);});
 try{assert.deepEqual(region.active(c,{birth:()=> 'another-start'}),[]);assert.equal(raced,true);}finally{mock.mock.restore();release();}
}));
test('a region lease becomes visible only after its complete private record is written',t=>fixture(async({c,deps})=>{
 const r=await region.ensure(c,deps),dir=path.join(cfg.envDir(c.name),'region/sessions'),write=fs.writeFileSync;let observed=false;
 const mock=t.mock.method(fs,'writeFileSync',function(file,value,...args){
  if(typeof value==='string'&&value.includes('"role":"publication-fixture"')){
   observed=true;const fd=fs.openSync(file,'wx',0o600);
   try{assert.deepEqual(region.active(c),[],'a concurrent scanner must never see a partial lease');return write.call(this,fd,value);}finally{fs.closeSync(fd);}
  }
  return write.call(this,file,value,...args);
 });
 let release;try{release=region.acquire(c,r,{role:'publication-fixture'});assert.equal(observed,true);assert.equal(region.active(c).length,1);assert.equal(fs.readdirSync(dir).length,1);}finally{mock.mock.restore();release?.();}
}));
test('region scans still reject malformed, linked, insecure or unreadable records',t=>fixture(async({c,deps})=>{
 const r=await region.ensure(c,deps),release=region.acquire(c,r),dir=path.join(cfg.envDir(c.name),'region/sessions'),file=path.join(dir,fs.readdirSync(dir)[0]),bytes=fs.readFileSync(file);
 try{
  fs.writeFileSync(file,'{');assert.throws(()=>region.active(c),SyntaxError);
  fs.writeFileSync(file,bytes);fs.chmodSync(file,0o644);assert.throws(()=>region.active(c),/Unsafe region/);fs.chmodSync(file,0o600);
  fs.unlinkSync(file);const outside=path.join(cfg.envDir(c.name),'other-record');fs.writeFileSync(outside,bytes,{mode:0o600});fs.symlinkSync(outside,file);assert.throws(()=>region.active(c),/Unsafe local data/);fs.unlinkSync(file);fs.writeFileSync(file,bytes,{mode:0o600});
  const stat=fs.lstatSync,mock=t.mock.method(fs,'lstatSync',function(target,...args){if(target===file)throw Object.assign(Error('fixture denied'),{code:'EACCES'});return stat.call(this,target,...args);});
  try{assert.throws(()=>region.active(c),{code:'EACCES'});}finally{mock.mock.restore();}
 }finally{release();}
}));
test('parallel short-lived plugin tasks can register, scan and release region leases',()=>fixture(async({c,deps})=>{
 await region.ensure(c,deps);const cp=require('node:child_process');
 const source=`(async()=>{const cfg=require(${JSON.stringify(require.resolve('../runtime/config.cjs'))}),region=require(${JSON.stringify(require.resolve('../runtime/region.cjs'))}),c=cfg.load(${JSON.stringify(c.name)}),r=region.current(c);for(let i=0;i<8;i++){const release=region.acquire(c,r,{role:'plugin-task-fixture'});try{region.assertActive(c,r.ip,region.bindingHash(r));await new Promise(resolve=>setTimeout(resolve,3));region.active(c);}finally{release();}}})().catch(e=>{console.error(e);process.exitCode=1});`;
 const workers=Array.from({length:4},()=>new Promise((resolve,reject)=>{
  const child=cp.spawn(process.execPath,['-e',source],{env:process.env,stdio:['ignore','ignore','pipe']});let errors='';
  const timer=setTimeout(()=>{child.kill('SIGKILL');reject(Error('Concurrent region fixture timed out'));},20000);
  child.stderr.on('data',b=>errors+=b);child.on('error',e=>{clearTimeout(timer);reject(e);});child.on('exit',code=>{clearTimeout(timer);try{assert.equal(code,0,errors);resolve();}catch(e){reject(e);}});
 }));
 await Promise.all(workers);assert.deepEqual(region.active(c),[]);
}));
test('the local managed probe really measures region APIs and denied location',()=>fixture(async({c,deps})=>{await region.ensure(c,deps);const measured=require('../runtime/region-probe.cjs').probe(c);assert.equal(measured.timezone,'America/Los_Angeles');assert.equal(measured.locale,'en-US');assert.equal(measured.geolocationDenied,true);assert.equal(measured.source,'local-managed-node-probe');}));
test('region report expiry includes Guard freshness and does not imply native location coverage',()=>fixture(async({c,state,deps})=>{await region.ensure(c,deps);const r=region.report(c);assert.equal(r.expiresAt,state.expiresAt);assert.equal(r.nativeLocation,'not-covered');assert.equal(r.geolocation,'browser-policy-denied');}));
test('region policy excludes unverified languages, arbitrary providers and unsafe timezone strings',()=>{
 for(const p of [{mode:'exit-ip',language:'zh-CN'},{mode:'ip',language:'en-US'},{mode:'exit-ip',provider:'https://localhost'}])assert.throws(()=>region.validatePolicy(p));
 for(const v of ['../etc/passwd','Asia/Shanghai;echo','+08:00','US'])assert.throws(()=>region.timezone(v));
 assert.equal(region.timezone('Etc/UTC'),'UTC');
});
test('process birth identity is identical when read from different process timezones',()=>{
 const cp=require('node:child_process'),modulePath=path.resolve(__dirname,'../runtime/region.cjs');
 const values=['Asia/Shanghai','America/Los_Angeles','UTC'].map(TZ=>{
  const p=cp.spawnSync(process.execPath,['-e',`process.stdout.write(require(${JSON.stringify(modulePath)}).birth(${process.pid})||'')`],{env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',TZ,LANG:'en_US.UTF-8'},encoding:'utf8',timeout:5000});assert.equal(p.status,0,p.stderr);assert.ok(p.stdout.length>10);return p.stdout;
 });assert.equal(new Set(values).size,1);
});
test('region falls back to backup providers on service failure while keeping two-provider agreement fail-closed',()=>fixture(async({c,state,deps})=>{
 const seen=[];
 const r=await region.ensure(c,{...deps,request:async host=>{
  seen.push(host);
  if(host==='ipapi.co')throw Error('rate limited 429');
  return {success:true,ip:state.ip,country_code:state.country,timezone:host==='ipwho.is'?{id:'America/New_York'}:'America/New_York'};
 }});
 assert.deepEqual(seen,['ipwho.is','ipapi.co','api.ip.sb']);
 assert.deepEqual(r.providers,['ipwho.is','api.ip.sb']);
 assert.equal(region.current(c).timezone,'America/New_York');

 // Disagreement between two answering providers fails immediately without querying backups
 fs.unlinkSync(region.file(c));
 const seenDisagree=[];
 await assert.rejects(region.ensure(c,{...deps,request:async host=>{
  seenDisagree.push(host);
  const tz=host==='ipwho.is'?'America/New_York':'America/Los_Angeles';
  return {success:true,ip:state.ip,country_code:state.country,timezone:host==='ipwho.is'?{id:tz}:tz};
 }}),/ipwho\.is.*ipapi\.co/);
 assert.deepEqual(seenDisagree,['ipwho.is','ipapi.co']);
}));
