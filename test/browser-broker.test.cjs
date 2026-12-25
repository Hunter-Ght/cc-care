'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http'),cp=require('node:child_process');
const cfg=require('../runtime/config.cjs'),broker=require('../runtime/browser-broker.cjs'),handoff=require('../runtime/browser-handoff.cjs');
function fixture(t){const old=process.env.CAC_HOME,root=fs.mkdtempSync('/private/tmp/cc-broker-');process.env.CAC_HOME=root;t.after(()=>{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(root,{recursive:true,force:true});});return cfg.create('broker',{expectedNode:'fixture',expectedCountry:'US',browser:{engine:'firefox',binary:process.execPath}});}
function raw(env,{token=env[broker.TOKEN],target='https://example.test/',origin,body,method='POST',url='/navigate'}={}){return new Promise((resolve,reject)=>{const data=body||JSON.stringify({target});const req=http.request({hostname:'127.0.0.1',port:env[broker.PORT],path:url,method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',...(origin?{Origin:origin}:{}),'Content-Length':Buffer.byteLength(data)}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});req.on('error',reject);req.end(data);});}
test('authenticated parent broker preserves URL bytes, refuses cross-origin/default browser paths and never persists the URL or token',async t=>{
 const c=fixture(t),seen=[],b=await broker.create(c,{open:async(profile,target)=>{assert.equal(profile,c);seen.push(target);}});t.after(()=>b.close());const target='https://example.test/oauth?state=private-fixture%2F&code_challenge=a+b';
 await broker.request(target,b.environment);assert.deepEqual(seen,[target]);
 for(const options of [{token:'a'.repeat(64)},{token:'ö'.repeat(64)},{origin:'https://evil.test'},{target:'http://example.test/'},{target:'file:///tmp/a'},{body:JSON.stringify({target,command:'open'})},{url:'/other'}])assert.notEqual(await raw(b.environment,options),200);
 assert.equal(seen.length,1);const files=fs.readdirSync(cfg.envDir(c.name));assert.ok(!files.some(n=>n.includes('broker')));
 const injection=handoff.inject(c,{CAC_BROWSER_BROKER_PORT:'1',CAC_BROWSER_BROKER_TOKEN:'foreign'},{broker:b});try{assert.equal(injection[broker.TOKEN],b.environment[broker.TOKEN]);assert.equal(injection[broker.PORT],b.environment[broker.PORT]);}finally{handoff.cleanup(injection);}
 const clean=handoff.inject(c,b.environment);try{assert.equal(clean[broker.TOKEN],undefined);assert.equal(clean[broker.PORT],undefined);}finally{handoff.cleanup(clean);}
});
test('broker rejects changed profile, overlap, missing authorization and closed parent without browser fallback',async t=>{
 const c=fixture(t);let release,calls=0;const b=await broker.create(c,{open:async()=>{calls++;await new Promise(r=>release=r);}});t.after(()=>b.close());
 const pending=broker.request('https://example.test/',b.environment);while(!release)await new Promise(r=>setTimeout(r,5));assert.equal(await raw(b.environment),409);release();await pending;assert.equal(calls,1);
 const file=path.join(cfg.envDir(c.name),'managed.json');cfg.writeJSON(file,{...c,telemetry:'transparent'});await assert.rejects(broker.request('https://example.test/',b.environment));assert.equal(calls,1);b.close();
 await assert.rejects(broker.request('https://example.test/',b.environment));await assert.rejects(broker.request('https://example.test/',{}));
});
test('real restricted helper can request the outside parent broker while direct identity inspection and nested sandbox are denied',{skip:process.platform!=='darwin'},async t=>{
 const c=fixture(t);let called=0;const b=await broker.create(c,{open:async()=>{called++;}});t.after(()=>b.close());const policy=require('../runtime/controller-sandbox.cjs').policy(c),target='https://example.test/oauth?state=synthetic-private-value';
 const command=cp.spawnSync('/usr/bin/sandbox-exec',['-p',policy,'/bin/ps','-p',String(process.pid),'-o','comm='],{encoding:'utf8'});assert.notEqual(command.status,0);
 const nested=cp.spawnSync('/usr/bin/sandbox-exec',['-p',policy,'/usr/bin/sandbox-exec','-p','(version 1) (allow default)','/usr/bin/true'],{encoding:'utf8'});assert.notEqual(nested.status,0);
 const child=cp.spawn('/usr/bin/sandbox-exec',['-p',policy,process.execPath,path.resolve(__dirname,'../runtime/browser-handoff-client.cjs')],{env:{...process.env,NODE_OPTIONS:'',BUN_OPTIONS:'',CAC_HOME:cfg.home(),CAC_BROWSER_HANDOFF_NAME:c.name,CAC_BROWSER_HANDOFF_HOME:cfg.home(),CAC_BROWSER_HANDOFF_HASH:cfg.fingerprint(c),...b.environment},stdio:['pipe','pipe','pipe']});let output='';child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>output+=b);child.stdin.end(target);const status=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});assert.equal(status,0,output);assert.equal(called,1);assert.ok(!output.includes('synthetic-private-value'));
});
