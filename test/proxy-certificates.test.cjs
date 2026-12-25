'use strict';const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path'),os=require('os'),cfg=require('../runtime/config.cjs'),pe=require('../runtime/private-engine.cjs'),cert=require('../runtime/proxy-certificates.cjs'),Y=require('../runtime/dependencies.cjs')('yaml');
const bad='[TCP] dial Final error: failed to create session: tls: failed to verify certificate: x509: certificate signed by unknown authority';
async function fixture(t,fn){const old=process.env.CAC_HOME,home=fs.mkdtempSync('/private/tmp/cc-cert-test-');process.env.CAC_HOME=home;try{const source=path.join(home,'final.yaml'),transit=path.join(home,'transit.yaml');fs.writeFileSync(source,Y.stringify({proxies:[{name:'Final',type:'ss',server:'8.8.8.8',port:443,cipher:'aes-256-gcm',password:'fixture-final'}]}));fs.writeFileSync(transit,Y.stringify({proxies:[{name:'Airport',type:'anytls',server:'9.9.9.9',port:443,sni:'fixture.invalid',password:'fixture-airport','skip-cert-verify':false}]}));const p=pe.plan({env:'fixture',source,node:'Final',country:'US',interfaceName:'en0',transit:{name:'Airport',source:transit,hash:cfg.hash(fs.readFileSync(transit)),label:'airport',client:'file',mlkem:false}},{interfaces:()=>['en0'],bundled:()=>({executable:process.execPath,sha256:cfg.hash(fs.readFileSync(process.execPath))})});pe.apply('fixture',p.id);const c=cfg.load('fixture'),dir=pe.base(c),config=Y.stringify(pe.configuration(c));cfg.atomic(pe.generatedFile(c),config);cfg.writeJSON(path.join(dir,'process.json'),{pid:123,configHash:cfg.hash(config)});await fn(c,home);}finally{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(home,{recursive:true,force:true})}}

const consent=c=>path.join(cfg.envDir(c.name),'private-engine','certificate-compatibility.json'),failure=c=>path.join(cfg.envDir(c.name),'private-engine','certificate-failure.json');
const skip=c=>pe.configuration(c).proxies[0]['skip-cert-verify'];
test('every CA-verified TLS hop is eligible; Reality, pinned fingerprints and plain hops are not',()=>{
 for(const n of [{type:'anytls'},{type:'trojan'},{type:'hysteria2'},{type:'tuic'},{type:'vless',tls:true},{type:'vmess',tls:true},{type:'http',tls:true},{type:'socks5',tls:true}])assert.equal(cert.eligible(n),true,n.type);
 for(const n of [{type:'vless',tls:true,'reality-opts':{'public-key':'k'}},{type:'anytls',fingerprint:'ab'.repeat(32)},{type:'vless'},{type:'vmess',tls:false},{type:'ss'},{type:'ssr'},null])assert.equal(cert.eligible(n),false,JSON.stringify(n));
 assert.equal(cert.certificateError(bad),true);for(const s of ['EOF','timeout','bad password','connection refused','x509: malformed certificate data'])assert.equal(cert.certificateError(s),false);
});
test('a certificate failure is only recorded: nothing in the configuration changes',t=>fixture(t,async c=>{
 const config=fs.readFileSync(pe.generatedFile(c)),profile=fs.readFileSync(path.join(cfg.envDir(c.name),'managed.json'));
 const w=cert.watcher(c);for(const s of ['[TCP] dial Airport error: EOF','[TCP] dial Airport error: bad password'])assert.equal(await w.observe(s),false);
 assert.equal(cert.pending(c),null);assert.equal(await w.observe(bad),true);assert.equal(await w.observe(bad),false);
 assert.deepEqual(cert.pending(c),{node:'Airport',type:'anytls',observedAt:cert.pending(c).observedAt});
 assert.equal(skip(c),false);assert.deepEqual(fs.readFileSync(pe.generatedFile(c)),config);assert.deepEqual(fs.readFileSync(path.join(cfg.envDir(c.name),'managed.json')),profile);
 assert.ok(!cert.report(c).some(x=>/已按你的选择信任/.test(x)));
}));
test('trusting is explicit, reloads the running engine and shows a persistent notice',t=>fixture(t,async c=>{
 await assert.rejects(cert.trust(c,{inspect:()=>{},reload:async()=>{throw Error('must not reload')}}),/没有证书校验失败的记录/);
 await cert.watcher(c).observe(bad);let reloaded=0;
 const r=await cert.trust(c,{inspect:()=>{},reload:async()=>{reloaded++;assert.equal(skip(c),true);}});
 assert.deepEqual(r,{node:'Airport',running:true,reloaded:true});assert.equal(reloaded,1);
 assert.equal(cert.pending(c),null);assert.equal(fs.existsSync(failure(c)),false);assert.equal(cert.trusted(c).automatic,false);
 assert.ok(cert.report(c).some(x=>/证书未验证：Airport。已按你的选择信任/.test(x)));
 assert.equal(cfg.readJSON(path.join(pe.base(c),'process.json')).configHash,cfg.hash(fs.readFileSync(pe.generatedFile(c))));
}));
test('a failed reload restores every file and leaves the decision pending',t=>fixture(t,async c=>{
 await cert.watcher(c).observe(bad);const config=fs.readFileSync(pe.generatedFile(c)),record=fs.readFileSync(path.join(pe.base(c),'process.json'));
 await assert.rejects(cert.trust(c,{inspect:()=>{},reload:async()=>{throw Error('fixture timeout');}}),/fixture timeout/);
 assert.deepEqual(fs.readFileSync(pe.generatedFile(c)),config);assert.deepEqual(fs.readFileSync(path.join(pe.base(c),'process.json')),record);
 assert.equal(fs.existsSync(consent(c)),false);assert.equal(cert.pending(c).node,'Airport');assert.equal(skip(c),false);
}));
test('withdrawing trust verifies the certificate again and offers the decision again',t=>fixture(t,async c=>{
 await cert.watcher(c).observe(bad);await cert.trust(c,{inspect:()=>{},reload:async()=>{}});
 let reloaded=0;await cert.untrust(c,{inspect:()=>{},reload:async()=>{reloaded++;assert.equal(skip(c),false);}});
 assert.equal(reloaded,1);assert.equal(cert.trusted(c),null);assert.equal(cert.pending(c).node,'Airport');
 await assert.rejects(cert.untrust(c,{inspect:()=>{},reload:async()=>{}}),/没有被信任/);
}));
test('with the engine stopped, trust is saved for the next start without a reload',t=>fixture(t,async c=>{
 await cert.watcher(c).observe(bad);
 const r=await cert.trust(c,{inspect:()=>{throw Error('not running');},reload:async()=>{throw Error('must not reload');}});
 assert.deepEqual(r,{node:'Airport',running:false,reloaded:false});assert.equal(skip(c),true);
}));
test('records from the former automatic AnyTLS compatibility stay honored and can be withdrawn',t=>fixture(t,async c=>{
 const n=require('../runtime/private-route.cjs').outer(c);
 cfg.writeJSON(consent(c),{schema:1,binding:cfg.hash(JSON.stringify({profile:cfg.fingerprint(c),node:n})),node:'Airport',reason:'certificate-verification-failed',at:'2026-10-30T00:00:00.000Z'});
 assert.equal(skip(c),true);assert.equal(cert.trusted(c).automatic,true);assert.equal(cert.pending(c),null);
 await cert.untrust(c,{inspect:()=>{},reload:async()=>{}});assert.equal(skip(c),false);
}));
test('declared compatibility is visible without any network access or record',t=>fixture(t,async c=>{
 const n=Y.parse(fs.readFileSync(c.engine.nodeFile,'utf8'));n.transit['skip-cert-verify']=true;const bytes=Y.stringify(n);cfg.atomic(c.engine.nodeFile,bytes);c.engine.nodeHash=cfg.hash(bytes);
 assert.match(cert.report(c)[0],/证书未验证/);assert.equal(skip(c),true);assert.equal(cert.pending(c),null);
}));
