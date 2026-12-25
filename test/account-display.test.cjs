'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const cfg=require('../runtime/config.cjs'),accounts=require('../runtime/accounts.cjs');
function fixture(t){const root=fs.mkdtempSync('/private/tmp/cc-account-display-'),old=process.env.CAC_HOME;process.env.CAC_HOME=root;t.after(()=>{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(root,{recursive:true,force:true});});return cfg.create('display',{expectedNode:'fixture',expectedCountry:'US',binary:process.execPath});}
const logged=(c,email)=>({loggedIn:true,authMethod:'claude.ai',apiProvider:'firstParty',configDirectory:c.configDir,email,orgId:'fixture-org',accessToken:'never-cache-token'});
test('display remembers only masked observations, recognizes same-mask account changes and does not bind accounts',t=>{
 const c=fixture(t),a=logged(c,'alice@example.com'),b=logged(c,'anna@example.com'),dir=path.join(cfg.envDir(c.name),'accounts');
 const first=accounts.refresh(c,{observe:()=>a});assert.equal(first.maskedEmail,'a***@example.com');assert.equal(first.accountChanged,false);
 const second=accounts.refresh(c,{observe:()=>b});assert.equal(second.accountChanged,true);assert.equal(second.maskedEmail,'a***@example.com');
 assert.equal(fs.existsSync(dir+'/binding.json'),false);assert.equal(accounts.saved(c).maskedEmail,'a***@example.com');
 const bytes=fs.readFileSync(dir+'/last-observation.json','utf8');for(const v of [a.email,b.email,a.orgId,a.accessToken])assert.equal(bytes.includes(v),false);assert.equal(fs.statSync(dir+'/last-observation.json').mode&0o777,0o600);
});
test('failed account reads preserve the last observation and never execute another observer during admission',t=>{
 const c=fixture(t);accounts.refresh(c,{observe:()=>logged(c,'alice@example.com')});const file=path.join(cfg.envDir(c.name),'accounts/last-observation.json'),before=fs.readFileSync(file);
 const failed=accounts.refresh(c,{observe:()=>{throw Error('secret-token');}});assert.equal(failed.state,'unavailable');assert.equal(failed.maskedEmail,'');assert.equal(failed.lastMaskedEmail,'a***@example.com');assert.equal(JSON.stringify(failed).includes('secret-token'),false);assert.deepEqual(fs.readFileSync(file),before);
 assert.equal(accounts.assertLaunch(c,[],{observe:()=>{throw Error('admission must not perform an account probe');}}).allowed,true);
});
test('fresh display observations are reused only within the requested age and signedout clears the current hint',t=>{
 const c=fixture(t),time=Date.now();accounts.refresh(c,{now:()=>time,observe:()=>logged(c,'alice@example.com')});
 assert.equal(accounts.refresh(c,{now:()=>time+1,maxAgeMs:60000,observe:()=>{throw Error('unexpected probe');}}).cached,true);
 const out=accounts.refresh(c,{now:()=>time+60001,maxAgeMs:60000,observe:()=>({loggedIn:false,authMethod:'none',apiProvider:'firstParty',configDirectory:c.configDir})});assert.equal(out.state,'signedout');assert.equal(accounts.saved(c).maskedEmail,'');
});
test('existing local account metadata supplies a clearly unverified list hint without native execution',t=>{
 const c=fixture(t);cfg.writeJSON(path.join(c.configDir,'.claude.json'),{oauthAccount:{emailAddress:'alice@example.com',organizationUuid:'fixture'}});
 assert.equal(accounts.saved(c).maskedEmail,'a***@example.com');assert.equal(accounts.saved(c).loginVerified,false);assert.equal(accounts.saved(c).source,'local-metadata');
});
test('account changes remain allowed but credential-directory links cannot cross environments',t=>{
 const c=fixture(t),file=path.join(c.configDir,'.credentials.json'),other=path.join(cfg.home(),'other');fs.writeFileSync(other,'preserve');fs.symlinkSync(other,file);
 assert.throws(()=>accounts.assertLaunch(c,[]));assert.equal(fs.readFileSync(other,'utf8'),'preserve');
});
test('desktop display can show the full email while the durable cache and ordinary status remain masked',t=>{
 const c=fixture(t),raw=logged(c,'alice@example.com'),out=accounts.refresh(c,{observe:()=>raw,displayEmail:true});
 assert.equal(out.displayEmail,raw.email);assert.equal(accounts.status(c,{observe:()=>raw}).displayEmail,undefined);
 const file=path.join(cfg.envDir(c.name),'accounts/last-observation.json');assert.equal(fs.readFileSync(file,'utf8').includes(raw.email),false);
 cfg.writeJSON(path.join(c.configDir,'.claude.json'),{oauthAccount:{emailAddress:raw.email,organizationUuid:raw.orgId}});
 assert.equal(accounts.refresh(c,{maxAgeMs:60000,displayEmail:true}).displayEmail,raw.email);
 cfg.writeJSON(path.join(c.configDir,'.claude.json'),{oauthAccount:{emailAddress:'other@example.com',organizationUuid:raw.orgId}});
 assert.equal(accounts.refresh(c,{maxAgeMs:60000,displayEmail:true}).displayEmail,'');
 assert.equal(require('../runtime/desktop.cjs').sanitize({displayEmail:raw.email}).displayEmail,'[REDACTED]');
});

test('container backend reads account status offline from 0600 .credentials.json and .claude.json without Mac binary or leaking tokens',t=>{
 const root=fs.mkdtempSync('/private/tmp/cc-container-acct-'),old=process.env.CAC_HOME;process.env.CAC_HOME=root;
 t.after(()=>{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(root,{recursive:true,force:true});});
 const strict=require('../runtime/strict-container.cjs');
 const c=cfg.create('cenv',{expectedNode:'fixture',expectedCountry:'US'}); // No Mac binary!
 strict.setBackend(c.name,'container');

 // Absent .credentials.json -> signedout without invoking Mac binary.
 const empty=accounts.refresh(c,{displayEmail:true});
 assert.equal(empty.state,'signedout');
 assert.equal(empty.loggedIn,false);
 assert.equal(empty.credentialSource,'credentials-file');

 // Valid 0600 .credentials.json + .claude.json (including 0644 umask) -> logged in, masked cache, displayEmail, zero token leakage.
 const credFile=path.join(c.configDir,'.credentials.json');
 const metaFile=path.join(c.configDir,'.claude.json');
 const secretAccess='sk-ant-oat01-secret-access-token-value',secretRefresh='sk-ant-ort01-secret-refresh-token-value';
 fs.mkdirSync(c.configDir,{recursive:true,mode:0o700});
 fs.writeFileSync(credFile,JSON.stringify({claudeAiOauth:{accessToken:secretAccess,refreshToken:secretRefresh}}),{mode:0o600});
 fs.writeFileSync(metaFile,JSON.stringify({oauthAccount:{emailAddress:'ContainerUser@Example.COM',organizationUuid:'org-uuid-1234'}}),{mode:0o644});

 const live=accounts.refresh(c,{displayEmail:true});
 assert.equal(live.state,'unbound');
 assert.equal(live.loggedIn,true);
 assert.equal(live.authMethod,'claude.ai');
 assert.equal(live.credentialSource,'credentials-file');
 assert.equal(live.maskedEmail,'c***@example.com');
 assert.equal(live.displayEmail,'containeruser@example.com');
 const liveJson=JSON.stringify(live);
 assert.equal(liveJson.includes(secretAccess),false);
 assert.equal(liveJson.includes(secretRefresh),false);
 const cachedBytes=fs.readFileSync(path.join(cfg.envDir(c.name),'accounts','last-observation.json'),'utf8');
 assert.equal(cachedBytes.includes(secretAccess),false);
 assert.equal(cachedBytes.includes(secretRefresh),false);
 assert.equal(cachedBytes.includes('containeruser@example.com'),false);

 // Cached refresh still resolves displayEmail from 0644 .claude.json.
 const cached=accounts.refresh(c,{maxAgeMs:60000,displayEmail:true});
 assert.equal(cached.cached,true);
 assert.equal(cached.displayEmail,'containeruser@example.com');

 // Missing oauthAccount metadata while credentials exist fails closed to unavailable (does not fabricate email or claim signedout).
 fs.writeFileSync(metaFile,JSON.stringify({}),{mode:0o600});
 const missingMeta=accounts.status(c);
 assert.equal(missingMeta.state,'unavailable');
 assert.equal(missingMeta.credentialSource,'credentials-file');

 // Restore metadata, then widen .credentials.json permissions to 0644 -> fails closed to unavailable.
 fs.writeFileSync(metaFile,JSON.stringify({oauthAccount:{emailAddress:'ContainerUser@Example.COM',accountUuid:'acct-fallback-999'}}),{mode:0o600});
 assert.equal(accounts.status(c).loggedIn,true);
 fs.chmodSync(credFile,0o644);
 assert.equal(accounts.status(c).state,'unavailable');

 // Hardlink on .credentials.json (nlink > 1) -> fails closed.
 fs.chmodSync(credFile,0o600);
 const linked=path.join(root,'hardlinked-creds.json');
 fs.linkSync(credFile,linked);
 assert.equal(accounts.status(c).state,'unavailable');
 fs.unlinkSync(linked);
 assert.equal(accounts.status(c).loggedIn,true);

 // Symlink on .credentials.json -> fails closed.
 fs.unlinkSync(credFile);
 const extFile=path.join(root,'other-creds.json');
 fs.writeFileSync(extFile,JSON.stringify({claudeAiOauth:{accessToken:secretAccess}}),{mode:0o600});
 fs.symlinkSync(extFile,credFile);
 assert.equal(accounts.status(c).state,'unavailable');
});
