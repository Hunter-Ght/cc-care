'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const cfg=require('../runtime/config.cjs'),terminal=require('../runtime/desktop-terminal.cjs');
async function fixture(fn){
 const previous=process.env.CAC_HOME,home=fs.mkdtempSync(path.join(os.tmpdir(),'cac-terminal-'));process.env.CAC_HOME=home;
 try{const c=cfg.create('work',{expectedNode:'fixture',expectedCountry:'US'}),project=path.join(home,"项目 ' $(touch bad) $HOME");fs.mkdirSync(project);await fn({home,c,project});}
 finally{if(previous===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=previous;fs.rmSync(home,{recursive:true,force:true});}
}
const deps=extra=>({validate:()=>{},ready:async()=>{},...extra});
function request(result){const file=result.commandFile.replace(/\.command$/,'.json'),bytes=fs.readFileSync(file);return {file,hash:crypto.createHash('sha256').update(bytes).digest('hex'),data:JSON.parse(bytes)};}
test('terminal handoff uses an absolute pinned runtime, private one-use request and no project shell interpolation',()=>fixture(async({c,project})=>{
 const result=await terminal.prepare({env:c.name,project},deps()),r=request(result),script=fs.readFileSync(result.commandFile,'utf8');
 assert.equal(result.handoffOnly,true);assert.equal(result.authenticatedAcceptance,false);assert.equal(r.data.project.path,fs.realpathSync(project));
 assert.match(script,/exec \/usr\/bin\/env -i /);assert.ok(script.includes(terminal.quote(fs.realpathSync(process.execPath))));assert.ok(script.includes('terminal-session.cjs'));
 assert.ok(!script.includes(project));assert.ok(!/osascript|AppleScript|\bclaude\b/.test(script.replace(/^#.*$/gm,'')));
 assert.equal(fs.statSync(r.file).mode&0o777,0o400);assert.equal(fs.statSync(result.commandFile).mode&0o777,0o500);
 assert.ok(script.includes(terminal.quote('PATH=/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin')));
 assert.match(script,/HOME=/);assert.ok(!script.includes('ANTHROPIC_API_KEY'));assert.equal(terminal.quote("a'b"),"'a'\\''b'");
}));
test('terminal rechecks protection at execution and passes selected cwd to managed launch only',()=>fixture(async({c,project})=>{
 const events=[],d=deps({validate:()=>events.push('validate'),ready:async()=>events.push('ready'),run:async(actual,folder)=>{events.push('run');assert.equal(actual.name,c.name);assert.equal(folder,fs.realpathSync(project));return 0;}});
 const result=await terminal.prepare({env:c.name,project},d),r=request(result);assert.deepEqual(events,['validate','ready']);events.length=0;
 const executed=await terminal.execute(r.file,r.hash,d);assert.deepEqual(events,['validate','ready','run']);assert.equal(executed.exitCode,0);
 assert.equal(JSON.parse(fs.readFileSync(r.file.replace('.json','.receipt.json'))).state,'completed');
 await assert.rejects(terminal.execute(r.file,r.hash,d),/already used/);
}));
test('expired, modified and wrong-home terminal requests never launch',()=>fixture(async({c,project})=>{
 let ran=false;const d=deps({run:async()=>{ran=true;}}),result=await terminal.prepare({env:c.name,project},d),r=request(result);
 await assert.rejects(terminal.execute(r.file,r.hash,{...d,now:()=>r.data.expiresAt}),/expired/);
 fs.chmodSync(r.file,0o600);fs.appendFileSync(r.file,' ');await assert.rejects(terminal.execute(r.file,r.hash,d),/changed/);assert.equal(ran,false);
}));
test('profile drift before or during fresh Guard validation blocks the terminal',()=>fixture(async({c,project})=>{
 const d=deps({run:async()=>{throw Error('must not run');}}),result=await terminal.prepare({env:c.name,project},d),r=request(result);
 cfg.writeJSON(path.join(cfg.envDir(c.name),'managed.json'),{...c,expectedCountry:'JP'});await assert.rejects(terminal.execute(r.file,r.hash,d),/Profile changed/);
 cfg.writeJSON(path.join(cfg.envDir(c.name),'managed.json'),c);const second=request(await terminal.prepare({env:c.name,project},d));
 await assert.rejects(terminal.execute(second.file,second.hash,{...d,ready:async()=>cfg.writeJSON(path.join(cfg.envDir(c.name),'managed.json'),{...c,expectedCountry:'JP'})}),/Profile changed/);
}));
test('a blocked Guard or changed project fails without invoking Claude',()=>fixture(async({c,project})=>{
 let ran=false;const d=deps({run:async()=>{ran=true;}}),r=request(await terminal.prepare({env:c.name,project},d));
 await assert.rejects(terminal.execute(r.file,r.hash,{...d,ready:async()=>{throw Error('route blocked');}}),/route blocked/);assert.equal(ran,false);
 const second=request(await terminal.prepare({env:c.name,project},d));fs.renameSync(project,project+'old');fs.mkdirSync(project);
 await assert.rejects(terminal.execute(second.file,second.hash,d),/Project folder changed/);assert.equal(ran,false);
}));
test('pending cleanup blocks terminal preparation and shared execution lease blocks writers until CLI exits',()=>fixture(async({c,project})=>{
 const access=require('../runtime/data-access.cjs'),pending=access.pending(c);fs.mkdirSync(path.dirname(pending),{recursive:true});fs.writeFileSync(pending,'{}');
 await assert.rejects(terminal.prepare({env:c.name,project},deps()),/interrupted/);fs.unlinkSync(pending);
 const r=request(await terminal.prepare({env:c.name,project},deps()));
 await terminal.execute(r.file,r.hash,deps({run:async()=>{assert.throws(()=>access.acquire(c),/Close Claude/);return 0;}}));
 const release=access.acquire(c);release();
}));
test('CLI preparation does not depend on a VSCode plugin and validation failure makes no launch request',()=>fixture(async({c,project})=>{
 let ready=false;await assert.rejects(terminal.prepare({env:c.name,project},deps({validate:()=>{throw Error('binary not verified');},ready:async()=>{ready=true;}})),/binary not verified/);assert.equal(ready,false);
 assert.equal(fs.existsSync(path.join(cfg.envDir(c.name),'terminal-requests')),false);
 await assert.rejects(terminal.prepare({env:c.name,project:'relative'},deps()),/local project/);
 const result=await terminal.prepare({env:c.name,project},deps());assert.equal(result.environment,c.name);
}));
test('terminal errors explain the next action without echoing unknown secrets',()=>{
 assert.ok(!terminal.errorText(Error('parse failed: secret-token-value')).includes('secret-token-value'));
 assert.match(terminal.errorText(Error('Project terminal request expired')),/过期/);
 assert.match(terminal.errorText(Error('Guard has no fresh validated route')),/后台保护/);
});
test('generated command handles quoted Unicode CAC paths and strips inherited preload/auth without running Claude',()=>fixture(async({home,project})=>{
 const before=process.env.CAC_HOME,special=path.join(home,"资料 ' $(touch INJECTED)");process.env.CAC_HOME=special;
 try{
  const c=cfg.create('quoted',{expectedNode:'fixture',expectedCountry:'US'}),result=await terminal.prepare({env:c.name,project},deps());
  // Production validation rejects this unprepared fixture before Guard or Claude.
  const script=fs.readFileSync(result.commandFile,'utf8');assert.ok(script.includes(terminal.quote('CAC_HOME='+special)));
  const child=require('node:child_process').spawnSync('/bin/sh',[result.commandFile],{cwd:home,env:{...process.env,NODE_OPTIONS:'--require /does/not/exist',ANTHROPIC_API_KEY:'not-a-real-secret'},encoding:'utf8',timeout:5000});
  assert.equal(child.status,1);assert.match(child.stderr,/出口时区或语言保护尚未就绪/);assert.ok(!child.stderr.includes('not-a-real-secret'));assert.ok(!child.stderr.includes('/does/not/exist'));assert.equal(fs.existsSync(path.join(home,'INJECTED')),false);
 }finally{process.env.CAC_HOME=before;}
}));
test('explicit account recovery request runs only auth login, preserves pinned profile, and refuses live windows',()=>fixture(async({c,project})=>{
 const d=deps({inspect:()=>({sessions:[]}),run:async(actual,folder,args)=>{assert.equal(actual.name,c.name);assert.equal(folder,fs.realpathSync(cfg.envDir(c.name)));assert.deepEqual(args,['auth','login']);return 0;}});
 const result=await terminal.prepare({env:c.name,project,purpose:'login'},d),r=request(result);assert.equal(result.purpose,'login');assert.equal(r.data.purpose,'login');
 assert.equal((await terminal.execute(r.file,r.hash,d)).exitCode,0);
 await assert.rejects(terminal.prepare({env:c.name,project,purpose:'login'},deps({inspect:()=>({sessions:[{kind:'vscode'}]})})),/退出这个环境/);
 await assert.rejects(terminal.prepare({env:c.name,project,purpose:'arbitrary'},d),/Invalid terminal purpose/);
 const again=request(await terminal.prepare({env:c.name,project,purpose:'login'},d));
 await assert.rejects(terminal.execute(again.file,again.hash,{...d,inspect:()=>({sessions:[{kind:'browser'}]})}),/退出这个环境/);
}));
