'use strict';
// Account-free native observation, including the inherited plugin preload which
// used to contaminate the observer's no-write/no-network child environment.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const [node,binary,sourceCore]=process.argv.slice(2);
if(![node,binary].every(p=>p&&path.isAbsolute(p))||(sourceCore&&!path.isAbsolute(sourceCore)))throw Error('Pass bundled Node, supported Claude, and optional core absolute paths');
const core=sourceCore||path.join(path.dirname(node),'core'),cfg=require(core+'/runtime/config.cjs'),privacy=require(core+'/runtime/privacy.cjs'),region=require(core+'/runtime/region.cjs');
const home=fs.mkdtempSync('/private/tmp/cc-account-package-'),old=process.env.CAC_HOME;process.env.CAC_HOME=home;let injected;
try{
 const c=cfg.create('account-offline-fixture',{expectedNode:'offline-only',expectedCountry:'US',binary,region:{mode:'exit-ip',language:'en-US'}}),now=Date.now();
 const record={schema:1,profileHash:cfg.fingerprint(c),node:c.expectedNode,ip:'203.0.113.4',country:'US',timezone:'America/Los_Angeles',language:'en-US',locale:'en-US',languages:['en-US','en'],providers:region.HOSTS,createdAt:now,checkedAt:new Date(now).toISOString(),expiresAt:now+region.TTL};
 cfg.writeJSON(region.file(c),record);cfg.writeJSON(path.join(cfg.envDir(c.name),'guard-status.json'),{schema:1,name:c.name,configHash:cfg.fingerprint(c),state:'ready',ip:record.ip,country:'US',expiresAt:now+120000});
 const entries=fs.readdirSync(c.configDir).sort(),before=Object.fromEntries(entries.map(n=>[n,cfg.hash(fs.readFileSync(path.join(c.configDir,n)))]));
 const script=path.join(home,'observe.cjs');
 fs.writeFileSync(script,`const cfg=require(${JSON.stringify(core+'/runtime/config.cjs')}),accounts=require(${JSON.stringify(core+'/runtime/accounts.cjs')}),c=cfg.load('account-offline-fixture');const s=accounts.status(c);const plugin=accounts.assertLaunch(c,['--print','--input-format','stream-json','--output-format','stream-json']);console.log(JSON.stringify({state:s.state,loggedIn:s.loggedIn,bound:s.bound,serverVerified:s.serverVerified,startupOnly:s.startupOnly,pluginBackendAllowed:plugin.allowed,protectedParent:!!process.env.CAC_REGION_BINDING}));`,{mode:0o600});
 const base={HOME:home,TMPDIR:home,PATH:'/usr/bin:/bin:/usr/sbin:/sbin',CAC_HOME:home,CAC_ENV:c.name};
 const cases=[];
 for(const protectedParent of [false,true]){
  const env=protectedParent?(injected=privacy.inject(c,region.environment(c,base,record),{nodeBinary:node,directory:path.join(home,'identity'),report:path.join(home,'preload-report.json')})):base;
  const result=cp.spawnSync(node,[script],{env,cwd:home,encoding:'utf8',timeout:25000,maxBuffer:32768,stdio:['ignore','pipe','pipe']});
  // Never include native stdout, stderr or credentials in errors/reports.
  assert.equal(result.status,0,'Offline account probe child failed');let s;try{s=JSON.parse(result.stdout);}catch{throw Error('Offline account probe report invalid');}
  assert.equal(s.state,'signedout');assert.equal(s.loggedIn,false);assert.equal(s.bound,false);assert.equal(s.serverVerified,false);assert.equal(s.startupOnly,true);assert.equal(s.pluginBackendAllowed,true);assert.equal(s.protectedParent,protectedParent);
  cases.push({protectedParent,state:s.state,pluginBackendAllowed:s.pluginBackendAllowed});
 }
 assert.deepEqual(fs.readdirSync(c.configDir).sort(),entries);for(const n of entries)assert.equal(cfg.hash(fs.readFileSync(path.join(c.configDir,n))),before[n]);
 assert.equal(fs.existsSync(path.join(cfg.envDir(c.name),'accounts')),false);
 const preload=cfg.readJSON(path.join(home,'preload-report.json'));assert.equal(preload.loaded,true);assert.ok(Object.values(preload.selfTests).every(v=>v===true));
 console.log(JSON.stringify({passed:true,coreScope:sourceCore?'source':'packaged',actualNativeAuthStatus:true,cases,protectedParentSelfTestsPassed:true,targetConfigUnchanged:true,accountMetadataCreated:false,probeNetwork:'macOS-deny-network',probeWrites:'temporary-directory-only',realAccountsRead:false,realLoginAttempted:false,serverAuthenticationVerified:false,startupOnly:true},null,2));
}finally{privacy.cleanup(injected);if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(home,{recursive:true,force:true});}
