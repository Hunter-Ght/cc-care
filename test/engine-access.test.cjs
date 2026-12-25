'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const cfg=require('../runtime/config.cjs'),pe=require('../runtime/private-engine.cjs'),access=require('../runtime/engine-access.cjs');
function fixture(t){
 const root=fs.mkdtempSync('/private/tmp/cc-engine-access-'),old=process.env.CAC_HOME;process.env.CAC_HOME=root;
 t.after(()=>{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(root,{recursive:true,force:true});});
 const dir=path.join(root,'artifact');fs.mkdirSync(dir);const exe=path.join(dir,'CCCareNetworkCore');fs.writeFileSync(exe,'reviewed fixture',{mode:0o700});
 const m={version:'v1.19.32',executable:'CCCareNetworkCore',distribution:'personal',component:'CCCareNetworkCore',componentVersion:'1.1.0',accessPolicy:'private-v1',sha256:cfg.hash(fs.readFileSync(exe))};fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify(m));
 const source=path.join(root,'source.json');fs.writeFileSync(source,JSON.stringify({proxies:[{name:'fixed',type:'ss',server:'8.8.8.8',port:443,cipher:'aes-128-gcm',password:'fixture-only'}]}),{mode:0o600});
 const plan=pe.plan({env:'access',source,node:'fixed',country:'US',interfaceName:'en0'},{interfaces:()=>['en0'],bundled:()=>require('../runtime/engine-artifact.cjs').load(dir)});pe.apply('access',plan.id);
 return {root,c:cfg.load('access'),manifest:path.join(dir,'manifest.json')};
}
test('private authorization is created only at startup, bound to profile and binary, and rotated without touching identity',t=>{
 const {c}=fixture(t);assert.equal(c.engine.accessPolicy,'private-v1');assert.equal(fs.existsSync(access.file(c)),false);assert.throws(()=>pe.configuration(c));
 const profile=fs.readFileSync(path.join(cfg.envDir(c.name),'managed.json')),node=fs.readFileSync(c.engine.nodeFile);
 access.begin(c);const first=access.read(c);assert.ok((fs.statSync(access.file(c)).mode&0o077)===0);
 const v=pe.configuration(c);assert.ok(v.secret===first.control&&v.listeners[0].users[0].password===first.proxy);assert.equal(v.listeners[0].type,'http');assert.equal(v.listeners[0].udp,undefined);assert.equal(v.tun.enable,false);assert.equal(v.ipv6,false);assert.deepEqual(v.rules,['MATCH,REJECT']);
 const publicProfile=JSON.stringify(require('../runtime/desktop.cjs').profile(c));assert.ok(!publicProfile.includes(first.control)&&!publicProfile.includes(first.proxy));assert.ok(!profile.includes(Buffer.from(first.control))&&!profile.includes(Buffer.from(first.proxy)));
 assert.throws(()=>access.read({...c,expectedCountry:'JP'}),/不匹配/);access.begin(c);const second=access.read(c);assert.ok(first.control!==second.control&&first.proxy!==second.proxy);
 assert.ok(fs.readFileSync(path.join(cfg.envDir(c.name),'managed.json')).equals(profile));assert.ok(fs.readFileSync(c.engine.nodeFile).equals(node));
});
test('private authorization refuses unsafe records and does not fall back to unauthenticated settings',t=>{
 const {c}=fixture(t);access.begin(c);const file=access.file(c);fs.chmodSync(file,0o644);assert.throws(()=>pe.configuration(c),/安全/);fs.chmodSync(file,0o600);
 fs.linkSync(file,file+'.link');assert.throws(()=>access.proxyCredentials(c),/安全/);fs.unlinkSync(file+'.link');
 fs.renameSync(file,file+'.old');fs.symlinkSync(file+'.old',file);assert.throws(()=>access.read(c));assert.throws(()=>access.begin(c));fs.unlinkSync(file);fs.renameSync(file+'.old',file);
 fs.chmodSync(path.dirname(file),0o755);assert.throws(()=>access.begin(c),/权限/);fs.chmodSync(path.dirname(file),0o700);
 fs.writeFileSync(file,'{}');assert.throws(()=>access.begin(c),/异常/);assert.throws(()=>pe.configuration(c));
});
test('private capability cannot be silently retained with a legacy or changed artifact',t=>{
 const {c,manifest}=fixture(t);pe.assertExecutable(c);const m=JSON.parse(fs.readFileSync(manifest));delete m.accessPolicy;m.componentVersion='1.0.0';fs.writeFileSync(manifest,JSON.stringify(m));
 assert.throws(()=>pe.assertExecutable(c),/不支持/);const legacy={...c,engine:{...c.engine}};delete legacy.engine.accessPolicy;assert.doesNotThrow(()=>pe.assertExecutable(legacy));assert.equal(access.read(legacy),null);
 assert.equal(pe.configuration(legacy).listeners[0].type,'mixed');assert.equal(access.proxyCredentials(legacy),undefined);
});
