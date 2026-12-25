'use strict';
// Actual supported native auth-status under deny-network; security is a recording
// fixture and the real Keychain CLI is denied. No login, tokens or user profiles.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const cfg=require('../runtime/config.cjs'),auth=require('../runtime/auth-policy.cjs'),credentials=require('../runtime/environment-credentials.cjs');
const binary=process.argv[2];if(process.platform!=='darwin'||!binary||!path.isAbsolute(binary))throw Error('Pass a supported native Claude binary on macOS');
assert.ok(require('../runtime/program-catalog.cjs').accountVersions.includes(require('../runtime/browser-handoff.cjs').inspect(binary).version));
const root=fs.mkdtempSync('/private/tmp/cccare-native-namespace-'),old=process.env.CAC_HOME;process.env.CAC_HOME=path.join(root,'state');
try{
 const home=path.join(root,'home'),shim=path.join(root,'shim'),capture=path.join(home,'capture');fs.mkdirSync(home,{mode:0o700});fs.mkdirSync(shim,{mode:0o700});
 fs.writeFileSync(path.join(shim,'security'),'#!/bin/sh\nservice=\naccount=\nwhile [ "$#" -gt 0 ]; do\n case "$1" in\n -s) shift; service="$1";;\n -a) shift; account="$1";;\n esac\n shift\ndone\nprintf "%s\\t%s\\n" "$service" "$account" >> "$CC_NAMESPACE_CAPTURE"\nexit 44\n',{mode:0o700});
 const a=cfg.create('native-a',{expectedNode:'fixture-a',expectedCountry:'US',binary}),b=cfg.create('native-b',{expectedNode:'fixture-b',expectedCountry:'US',binary,guardPort:17903,upstream:'http://127.0.0.1:17902'});
 const samples=[];
 for(const c of [a,b,a]){
  fs.writeFileSync(capture,'',{mode:0o600});
  const policy='(version 1)\n(allow default)\n(deny network*)\n(deny process-exec (literal "/usr/bin/security"))\n(deny file-write*)\n(allow file-write* (subpath '+JSON.stringify(home)+') (literal "/dev/null"))\n';
  const env=auth.environment(c,{HOME:home,TMPDIR:home,PATH:shim+':/usr/bin:/bin',USER:'untrusted-shell-user',LOGNAME:'untrusted-shell-user',CAC_HOME:cfg.home(),CC_NAMESPACE_CAPTURE:capture,LANG:'en_US.UTF-8',LC_ALL:'en_US.UTF-8',DISABLE_TELEMETRY:'1',DISABLE_ERROR_REPORTING:'1',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1'});
  const before=fs.readdirSync(c.configDir).map(n=>[n,cfg.hash(fs.readFileSync(path.join(c.configDir,n)))]);
  const r=cp.spawnSync('/usr/bin/sandbox-exec',['-p',policy,binary,'auth','status','--json'],{env,cwd:home,encoding:'utf8',timeout:12000,maxBuffer:65536,stdio:['ignore','pipe','pipe']});
  assert.ok(!r.error&&!r.signal&&r.status===1,'Native offline status must report signed out');
  const out=JSON.parse(r.stdout);assert.equal(out.loggedIn,false);assert.equal(out.configDirectory,c.configDir);
  const expected=credentials.contract(c.name),calls=fs.readFileSync(capture,'utf8').trim().split('\n').filter(Boolean).map(line=>line.split('\t'));
  assert.ok(calls.length>0,'Native must reach the recording Keychain fixture');
  assert.ok(calls.some(([service,account])=>service===expected.services[1]&&account===expected.account),'Native credential namespace must match the deletion adapter');
  assert.ok(calls.every(([service,account])=>expected.services.includes(service)&&account===expected.account),'No global or other-environment Keychain namespace may be used');
  assert.deepEqual(fs.readdirSync(c.configDir).map(n=>[n,cfg.hash(fs.readFileSync(path.join(c.configDir,n)))]),before);
  samples.push({environment:c.name,nativeNamespaceMatched:true,targetFilesUnchanged:true});
 }
 console.log(JSON.stringify({passed:true,samples,actualSupportedNative:true,keychain:'recording-fixture-only',realKeychainCLI:'denied',network:'denied',realAccountsRead:false,realLogin:false,realMultiAccountAcceptance:false},null,2));
}finally{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(root,{recursive:true,force:true});}
