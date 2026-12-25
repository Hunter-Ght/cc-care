'use strict';
// Real upstream Mihomo (the commercial core) enforces the developer-download
// listener's own credential for loopback clients. The listener comes from the
// production generator; only its outbound is DIRECT so the fixture target is a
// local HTTP server. Not a transit, provider or TUN acceptance test.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),net=require('node:net'),http=require('node:http'),cp=require('node:child_process');
const runtime=process.env.CAC_TEST_RUNTIME||path.resolve(__dirname,'../../runtime');
const binary=process.env.CAC_MIHOMO||path.resolve(__dirname,'../../vendor/mihomo/mihomo');
// Mihomo answers a missing credential with 407 and a wrong one with 403: both refuse.
const refused=r=>[403,407].includes(r.status);
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function freePort(){const s=net.createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p;}
function connect(port,target,auth){
 return new Promise(resolve=>{
  const s=net.connect(port,'127.0.0.1',()=>{
   s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n`+(auth?`Proxy-Authorization: Basic ${Buffer.from(auth).toString('base64')}\r\n`:'')+'\r\n');
  });
  let buf='';
  s.on('data',b=>{
   buf+=b;
   const head=buf.split('\r\n')[0];
   if(!/\r\n\r\n/.test(buf))return;
   const status=Number(head.split(' ')[1]);
   if(status!==200){s.destroy();return resolve({status});}
   // Tunnel open: speak HTTP to the target through it.
   s.removeAllListeners('data');let body='';
   s.on('data',d=>{body+=d;});s.on('end',()=>resolve({status,body}));
   s.write('GET / HTTP/1.1\r\nHost: target\r\nConnection: close\r\n\r\n');
  });
  s.on('error',e=>resolve({error:e.code}));
  s.setTimeout(5000,()=>{s.destroy();resolve({error:'timeout'});});
 });
}

test('upstream Mihomo refuses the transit listener without its per-start credential, also from loopback',{skip:!fs.existsSync(binary)&&'bundled Mihomo missing'},async t=>{
 const dir=fs.mkdtempSync('/private/tmp/cc-dev-wire-'),old=process.env.CAC_HOME;
 process.env.CAC_HOME=path.join(dir,'state');
 const target=http.createServer((_q,r)=>r.end('fixture-ok'));
 let child;
 t.after(async()=>{
  if(child&&child.exitCode===null){child.kill('SIGTERM');for(let i=0;i<50&&child.exitCode===null;i++)await pause(20);}
  await new Promise(r=>target.close(r));
  if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;
  fs.rmSync(dir,{recursive:true,force:true});
 });
 await new Promise(r=>target.listen(0,'127.0.0.1',r));
 const cfg=require(runtime+'/config.cjs'),accel=require(runtime+'/dev-acceleration.cjs');
 const port=await freePort();
 const c={name:'devwire',engine:{transit:{name:'DIRECT'},devAcceleration:{categories:['github'],port}}};
 fs.mkdirSync(path.join(cfg.envDir(c.name),'private-engine'),{recursive:true,mode:0o700});
 accel.beginCredentials(c);
 const generated=accel.configure(c,{listeners:[]}),creds=accel.credentials(c);
 assert.equal(require(runtime+'/engine-access.cjs').enabled(c),false,'this is the commercial path');
 const config={mode:'rule','log-level':'silent',ipv6:false,'allow-lan':false,'external-controller':'',dns:{enable:false},listeners:generated.listeners,rules:['MATCH,REJECT']};
 const work=path.join(dir,'core');fs.mkdirSync(work,{mode:0o700});
 const file=path.join(work,'config.yaml');fs.writeFileSync(file,require(runtime+'/dependencies.cjs')('yaml').stringify(config),{mode:0o600});
 cp.execFileSync(binary,['-t','-d',work,'-f',file],{stdio:'pipe',timeout:8000,env:{PATH:'/usr/bin:/bin',HOME:work}});
 child=cp.spawn(binary,['-d',work,'-f',file],{stdio:'ignore',env:{PATH:'/usr/bin:/bin',HOME:work}});
 for(let i=0;i<100;i++){const ok=await new Promise(r=>{const s=net.connect(port,'127.0.0.1',()=>{s.destroy();r(true);});s.on('error',()=>r(false));});if(ok)break;await pause(50);}
 const targetAddr='127.0.0.1:'+target.address().port;
 assert.equal((await connect(port,targetAddr)).status,407,'no credential is refused');
 assert.ok(refused(await connect(port,targetAddr,creds.username+':wrong')),'a wrong credential is refused');
 assert.ok(refused(await connect(port,targetAddr,'cccare-guard:'+creds.password)),'the password alone is not enough');
 const ok=await connect(port,targetAddr,creds.username+':'+creds.password);
 assert.equal(ok.status,200);
 assert.match(ok.body,/fixture-ok/);
});
