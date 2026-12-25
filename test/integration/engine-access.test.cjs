'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http'),net=require('node:net'),https=require('node:https'),cp=require('node:child_process');
const cfg=require('../../runtime/config.cjs'),pe=require('../../runtime/private-engine.cjs'),access=require('../../runtime/engine-access.cjs'),network=require('../../runtime/net.cjs'),guard=require('../../runtime/guard.cjs'),Y=require('yaml');
async function port(){const s=net.createServer();await new Promise((r,j)=>s.once('error',j).listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p;}
function control(c,method,target,{authorized=true,body,token}={}){return new Promise((resolve,reject)=>{const q=http.request({socketPath:c.controller.socketPath,path:target,method,headers:{...(authorized?(token?{Authorization:'Bearer '+token}:access.controlHeaders(c)):{}),...(body?{'Content-Type':'application/json'}:{})}},r=>{r.resume();r.once('end',()=>resolve(r.statusCode));});q.setTimeout(3000,()=>q.destroy(Error('Control fixture timeout')));q.on('error',reject);q.end(body);});}
test('personal private core: actual management and proxy authorization, scoped reload, Guard chain and credential rotation',{skip:!process.env.CAC_MIHOMO,timeout:45000},async t=>{
 const binary=path.resolve(process.env.CAC_MIHOMO),dir=path.dirname(binary),meta=path.join(dir,'manifest.json');
 if(!fs.existsSync(meta)||JSON.parse(fs.readFileSync(meta)).accessPolicy!=='private-v1'){t.skip('Selected upstream binary has no personal authorization capability');return;}
 const artifact=require('../../runtime/engine-artifact.cjs').load(dir),iface=pe.interfaces()[0];if(!iface){t.skip('No physical IPv4 interface for isolated host-local binding fixture');return;}
 const address=os.networkInterfaces()[iface].find(x=>(x.family==='IPv4'||x.family===4)&&!x.internal).address;
 const root=fs.mkdtempSync('/private/tmp/ccauth-'),old=process.env.CAC_HOME,originalInspect=pe.inspect,originalInspectAsync=pe.inspectAsync,originalEnforce=pe.enforce;process.env.CAC_HOME=root;
 const sockets=new Set(),trust=require('../../runtime/tls-trust.cjs'),originalOptions=trust.options;let core,g,c,trace,requests=0;
 const echo=http.createServer((_q,r)=>r.writeHead(405).end());echo.on('connection',s=>{sockets.add(s);s.on('error',()=>{});s.on('close',()=>sockets.delete(s));});
 echo.on('connect',(q,s,head)=>{requests++;s.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(q.url==='trace.fixture.test:443'){const remote=net.connect(trace.address().port,'127.0.0.1',()=>{if(head.length)remote.write(head);s.pipe(remote);remote.pipe(s);});remote.on('error',()=>s.destroy());s.on('close',()=>remote.destroy());}else{if(head.length)s.write(head);s.on('data',b=>s.write(b));}});
 try{
  cp.execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',path.join(root,'key.pem'),'-out',path.join(root,'cert.pem'),'-days','1','-subj','/CN=trace.fixture.test','-addext','subjectAltName=DNS:trace.fixture.test'],{stdio:'ignore'});
  const cert=fs.readFileSync(path.join(root,'cert.pem'));trust.options=()=>({...originalOptions(),ca:cert});
  trace=https.createServer({key:fs.readFileSync(path.join(root,'key.pem')),cert},(_q,r)=>r.end('ip=203.0.113.1\nloc=US\n'));trace.on('connection',s=>{sockets.add(s);s.on('close',()=>sockets.delete(s));s.on('error',()=>{});});await new Promise((r,j)=>trace.once('error',j).listen(0,'127.0.0.1',r));
  await new Promise((r,j)=>echo.once('error',j).listen(0,address,r));
  const inlet=await port(),guardPort=await port(),dnsPort=await port(),nodeFile=path.join(cfg.envDir('q'),'private-engine/node.yaml');
  const bytes=Y.stringify({proxies:[{name:'local-fixture',type:'http',server:address,port:echo.address().port}]});
  c=cfg.create('q',{expectedNode:'local-fixture',expectedCountry:'US',nodeProvider:'cccare-private',routeRoot:'cac-q-exit',upstream:'http://127.0.0.1:'+inlet,guardPort,requireTun:false,probeUrl:'https://trace.fixture.test/cdn-cgi/trace',controller:{socketPath:path.join(path.dirname(nodeFile),'control.sock')},engine:{kind:'private-mihomo',executable:artifact.executable,executableHash:artifact.sha256,accessPolicy:artifact.accessPolicy,interfaceName:iface,nodeFile,nodeHash:cfg.hash(bytes),expiresAt:Date.now()+300000,dnsPort,resolvers:['https://1.1.1.1/dns-query']}});
  cfg.atomic(nodeFile,bytes);
  // Substitute only scoped-route observation; all executable/config/PID checks
  // and the actual core/Guard/controller connection chain remain real.
  const route=()=> 'interface: '+iface;pe.inspect=x=>originalInspect(x,{route});pe.inspectAsync=x=>originalInspectAsync(x,{route});pe.enforce=(x,live)=>originalEnforce(x,live,{route});
  core=await pe.start(c,{route});assert.equal(fs.statSync(c.controller.socketPath).mode&0o777,0o600);
  for(const target of ['/configs','/version','/connections'])assert.equal(await control(c,'GET',target,{authorized:false}),401);
  assert.equal(await control(c,'GET','/configs',{token:'cccare-private-'+'0'.repeat(64)}),401);
  for(const target of ['/configs','/proxies','/providers/proxies','/connections'])assert.equal(await control(c,'GET',target),200);
  for(const [method,target]of [['GET','/version'],['GET','/logs'],['PATCH','/configs'],['PUT','/configs?force=false'],['DELETE','/connections'],['POST','/restart']])assert.equal(await control(c,method,target),405);
  for(const body of [JSON.stringify({path:'/tmp/not-owned.yaml'}),JSON.stringify({path:pe.generatedFile(c),payload:'proxies: []'}),'invalid',' '.repeat(4097)])assert.equal(await control(c,'PUT','/configs?force=true',{body}),400);
  await require('../../runtime/proxy-certificates.cjs').reload(c,pe.generatedFile(c));
  await assert.rejects(network.tunnel(c.upstream,'fixture.test',443,1000));assert.equal(requests,0);
  await assert.rejects(network.tunnel(c.upstream,'fixture.test',443,1000,{username:'cccare-guard',password:'0'.repeat(64)}));assert.equal(requests,0);
  const socks=await new Promise((resolve,reject)=>{const s=net.connect(inlet,'127.0.0.1',()=>s.write(Buffer.from([5,1,0])));let b=Buffer.alloc(0);s.on('data',x=>{b=Buffer.concat([b,x]);s.destroy();});s.on('error',()=>resolve(false));s.on('close',()=>resolve(b[0]===5&&b[1]===0));s.setTimeout(1000,()=>{s.destroy();resolve(false);});});assert.equal(socks,false);assert.equal(requests,0);
  g=await guard.startGuard(c,{persist:false,networkBinding:()=>({signature:'a'.repeat(64),interfaceName:iface,scopedRouteChecked:true})});assert.equal(g.state.state,'ready',g.state.reason);
  const s=await network.tunnel('http://127.0.0.1:'+guardPort,'fixture.test',443,2000);const got=new Promise((r,j)=>{s.once('data',r);s.once('error',j);});s.resume();s.write('authorized-guard-fixture');assert.equal((await got).toString(),'authorized-guard-fixture');s.destroy();
  const previous=access.proxyCredentials(c),controlBefore=access.read(c).control;await g.close();g=null;await core.close();core=null;
  core=await pe.start(c,{route});assert.ok(access.read(c).control!==controlBefore);await assert.rejects(network.tunnel(c.upstream,'fixture.test',443,1000,previous));
  assert.equal(await control(c,'GET','/configs',{token:controlBefore}),401);
  assert.equal(await control(c,'GET','/configs'),200);
  const current=await network.tunnel(c.upstream,'fixture.test',443,1000,access.proxyCredentials(c));current.destroy();
  await core.close();core=null;assert.equal(fs.existsSync(c.controller.socketPath),false);
 }finally{
  trust.options=originalOptions;pe.inspect=originalInspect;pe.inspectAsync=originalInspectAsync;pe.enforce=originalEnforce;if(g)await g.close();if(core)await core.close();for(const s of sockets)s.destroy();if(echo.listening)await new Promise(r=>echo.close(r));if(trace?.listening)await new Promise(r=>trace.close(r));
  if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(root,{recursive:true,force:true});
 }
});
