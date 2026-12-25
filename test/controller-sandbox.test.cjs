'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),net=require('node:net'),path=require('node:path'),{spawn}=require('node:child_process');
const sandbox=require('../runtime/controller-sandbox.cjs');
function listen(server,...args){return new Promise((resolve,reject)=>{server.once('error',reject);server.listen(...args,resolve);});}
function close(server){return new Promise(resolve=>server.close(resolve));}
async function child(c,script){const cmd=sandbox.command(c,process.execPath,['-e',script]);return new Promise((resolve,reject)=>{let out='',err='';const p=spawn(cmd.executable,cmd.args,{stdio:['ignore','pipe','pipe']});p.stdout.on('data',b=>out+=b);p.stderr.on('data',b=>err+=b);p.once('error',reject);const timer=setTimeout(()=>{p.kill();reject(Error('Sandbox child timeout'));},8000);p.once('exit',code=>{clearTimeout(timer);if(code!==0)reject(Error('Sandbox child failed: '+err));else try{resolve(JSON.parse(out));}catch(e){reject(e);}});});}
const attempt=`async function attempt(options){return new Promise(resolve=>{const s=net.connect(options,()=>{s.end();resolve('allowed');});s.on('error',e=>resolve(e.code));s.setTimeout(1000,()=>{s.destroy();resolve('timeout');});});}`;
test('real backend sandbox denies private authorization and generated config reads while preserving ordinary project reads',{skip:process.platform!=='darwin'},async()=>{
 const root=fs.mkdtempSync('/private/tmp/cc-access-sandbox-'),old=process.env.CAC_HOME;process.env.CAC_HOME=root;
 try{
  const base=path.join(root,'envs','fixture','private-engine');fs.mkdirSync(base,{recursive:true});for(const f of ['access.json','config.yaml','project.txt'])fs.writeFileSync(path.join(base,f),'fixture');
  const c={name:'fixture',mode:'guarded',engine:{accessPolicy:'private-v1'},controller:{socketPath:path.join(base,'control.sock')}};
  const script=`const fs=require('node:fs');const base=${JSON.stringify(base)};const r={};for(const f of ['access.json','config.yaml','project.txt']){try{fs.readFileSync(base+'/'+f);r[f]='allowed';}catch(e){r[f]=e.code;}}console.log(JSON.stringify(r));`;
  const r=await child(c,script);assert.ok(['EPERM','EACCES'].includes(r['access.json']));assert.ok(['EPERM','EACCES'].includes(r['config.yaml']));assert.equal(r['project.txt'],'allowed');
 }finally{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(root,{recursive:true,force:true});}
});
test('real macOS backend sandbox denies its control socket while preserving callback and development TCP', {skip:process.platform!=='darwin'},async()=>{
 const root=fs.mkdtempSync('/private/tmp/cc-sb-'),controller=path.join(root,'control [a]+.sock'),callback=path.join(root,'oauth.sock');const servers=[net.createServer(s=>s.end()),net.createServer(s=>s.end()),net.createServer(s=>s.end())];
 try{
  await listen(servers[0],controller);await listen(servers[1],callback);await listen(servers[2],0,'127.0.0.1');
  const c={mode:'guarded',controller:{socketPath:controller}},script=`const net=require('net');${attempt}(async()=>{const control=await attempt({path:${JSON.stringify(controller)}});const callback=await attempt({path:${JSON.stringify(callback)}});const development=await attempt({host:'127.0.0.1',port:${servers[2].address().port}});console.log(JSON.stringify({control,callback,development}));})();`;
  const result=await child(c,script);assert.ok(['EPERM','EACCES'].includes(result.control),JSON.stringify(result));assert.equal(result.callback,'allowed');assert.equal(result.development,'allowed');
 }finally{for(const s of servers)if(s.listening)await close(s);fs.rmSync(root,{recursive:true,force:true});}
});
test('real macOS backend sandbox also denies loopback HTTP controller without blocking another proxy port',{skip:process.platform!=='darwin'},async()=>{
 const control=net.createServer(s=>s.end()),proxy=net.createServer(s=>s.end());
 try{
  await listen(control,0,'127.0.0.1');await listen(proxy,0,'127.0.0.1');
  const c={mode:'guarded',controller:{url:'http://127.0.0.1:'+control.address().port}},script=`const net=require('net');${attempt}(async()=>console.log(JSON.stringify({control:await attempt({host:'127.0.0.1',port:${control.address().port}}),proxy:await attempt({host:'127.0.0.1',port:${proxy.address().port}})})))();`;
  const result=await child(c,script);assert.ok(['EPERM','EACCES'].includes(result.control),JSON.stringify(result));assert.equal(result.proxy,'allowed');
 }finally{if(control.listening)await close(control);if(proxy.listening)await close(proxy);}
});
test('non-guarded explicit modes are unchanged and controller paths are treated as data',()=>{
 assert.deepEqual(sandbox.command({mode:'isolated'},'/fixture/claude',['a b']),{executable:'/fixture/claude',args:['a b']});
 assert.throws(()=>sandbox.policy({controller:{socketPath:'relative'}}),/路径/);
 assert.throws(()=>sandbox.policy({controller:{url:'http://remote.example:9090'}}),/本机/);
 assert.ok(sandbox.policy({controller:{socketPath:'/tmp/control.sock'}}).includes('/private/tmp/control'));
});
test('a restarted Party control socket is denied even when the saved socket is stale',{skip:process.platform!=='darwin'},async()=>{
 const file='/private/tmp/mihomo-party-'+process.getuid()+'-'+String(10000000+Math.floor(Math.random()*90000000))+'.sock';
 assert.equal(fs.existsSync(file),false);const server=net.createServer(s=>s.end());
 try{
  await listen(server,file);
  const script=`const net=require('net');${attempt}(async()=>console.log(JSON.stringify({control:await attempt({path:${JSON.stringify(file)}})})))();`;
  const result=await child({mode:'guarded',controller:{socketPath:'/private/tmp/stale-private-controller.sock'}},script);
  assert.ok(['EPERM','EACCES'].includes(result.control),JSON.stringify(result));
 }finally{if(server.listening)await close(server);fs.rmSync(file,{force:true});}
});
