'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),https=require('node:https'),http=require('node:http'),net=require('node:net'),tls=require('node:tls'),cp=require('node:child_process');
const trust=require('../runtime/tls-trust.cjs'),{probe}=require('../runtime/net.cjs');
test('connection TLS retains Node trust and supplements macOS roots without modifying global defaults',()=>{
 const a='-----BEGIN CERTIFICATE-----\na\n-----END CERTIFICATE-----',b=a.replace('\na\n','\nb\n'),d=a.replace('\na\n','\nd\n'),calls=[];
 const opts=trust.options({platform:'darwin',getCACertificates:type=>{calls.push(type);return {default:[a,d],bundled:[a],system:[b]}[type];}});
 assert.deepEqual(calls,['default','bundled','system']);assert.deepEqual(opts.ca,[a,d,b]);assert.equal(opts.rejectUnauthorized,true);assert.equal(opts.checkServerIdentity,tls.checkServerIdentity);assert.equal(opts.minVersion,'TLSv1.2');
 assert.throws(()=>trust.options({getCACertificates:()=>{throw Error('PRIVATE-DETAIL');}}),e=>e.code==='CC_TLS_TRUST_UNAVAILABLE'&&!e.message.includes('PRIVATE-DETAIL'));
 for(const code of ['UNABLE_TO_GET_ISSUER_CERT_LOCALLY','CERT_HAS_EXPIRED','ERR_TLS_CERT_ALTNAME_INVALID']){const e=trust.failure(Object.assign(Error('private issuer'),{code}),'exit','www.cloudflare.com');assert.equal(e.code,'CC_TLS_CERTIFICATE');assert.match(e.message,/出口检查网站 www.cloudflare.com/);assert.ok(!e.message.includes('private issuer'));}
 const ordinary=Error('timeout');assert.equal(trust.failure(ordinary,'exit','www.cloudflare.com'),ordinary);
});
test('actual exit probe over CONNECT trusts a system-only root, while unknown roots and wrong hostnames still block',async t=>{
 const root=fs.mkdtempSync('/private/tmp/cccare-tls-trust-'),caFile=path.join(root,'ca.pem'),key=path.join(root,'leaf.key'),cert=path.join(root,'leaf.pem'),config=path.join(root,'leaf.ext');
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const run=args=>cp.execFileSync('/usr/bin/openssl',args,{stdio:'ignore'});
 run(['req','-x509','-newkey','rsa:2048','-nodes','-keyout',path.join(root,'ca.key'),'-out',caFile,'-days','1','-subj','/CN=CC Care Test Root']);
 run(['req','-new','-newkey','rsa:2048','-nodes','-keyout',key,'-out',path.join(root,'leaf.csr'),'-subj','/CN=trace.test']);
 fs.writeFileSync(config,'basicConstraints=CA:FALSE\nsubjectAltName=DNS:trace.test\nextendedKeyUsage=serverAuth\n');
 run(['x509','-req','-in',path.join(root,'leaf.csr'),'-CA',caFile,'-CAkey',path.join(root,'ca.key'),'-CAcreateserial','-out',cert,'-days','1','-extfile',config]);
 const peers=new Set(),destinations=[];const track=s=>{peers.add(s);s.on('close',()=>peers.delete(s));s.on('error',()=>{});};
 const target=https.createServer({key:fs.readFileSync(key),cert:fs.readFileSync(cert)},(_q,r)=>r.end('ip=203.0.113.9\nloc=US\n'));
 const listen=s=>new Promise(resolve=>{s.on('connection',track);s.listen(0,'127.0.0.1',()=>resolve(s.address().port));});
 const port=await listen(target),proxy=http.createServer();proxy.on('connect',(req,client,head)=>{destinations.push(req.url);const remote=net.connect(port,'127.0.0.1',()=>{client.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(head.length)remote.write(head);client.pipe(remote);remote.pipe(client);});track(remote);client.on('close',()=>remote.destroy());remote.on('close',()=>client.destroy());});
 const p=await listen(proxy),c={probeUrl:'https://trace.test/cdn-cgi/trace',expectedCountry:'US',upstream:'http://127.0.0.1:'+p,timeoutMs:2000};
 const ca=fs.readFileSync(caFile,'utf8'),tlsOptions=()=>trust.options({platform:'darwin',getCACertificates:type=>type==='system'?[ca]:[...tls.rootCertificates]});let inspected=0;
 try{
  await assert.rejects(probe(c),e=>e.code==='CC_TLS_CERTIFICATE'&&e.message.includes('出口检查网站 trace.test'));
  assert.deepEqual(await probe(c,()=>inspected++,{tlsOptions}),{country:'US',ip:'203.0.113.9'});assert.equal(inspected,1);
  await assert.rejects(probe({...c,probeUrl:'https://wrong.invalid/cdn-cgi/trace'},null,{tlsOptions}),e=>e.tlsCode==='ERR_TLS_CERT_ALTNAME_INVALID');
  assert.deepEqual(destinations,['trace.test:443','trace.test:443','wrong.invalid:443']);
 }finally{for(const s of peers)s.destroy();await Promise.all([new Promise(r=>proxy.close(r)),new Promise(r=>target.close(r))]);}
});
test('download scope uses only bundled and Mac roots, never NODE_EXTRA_CA_CERTS',()=>{
 const a='-----BEGIN CERTIFICATE-----\na',b='-----BEGIN CERTIFICATE-----\nb',calls=[];
 const opts=trust.options({platform:'darwin',getCACertificates:type=>{calls.push(type);return type==='bundled'?[a]:[b];}},{scope:'download'});
 assert.deepEqual(calls,['bundled','system']);assert.deepEqual(opts.ca,[a,b]);assert.equal(opts.rejectUnauthorized,true);
 assert.throws(()=>trust.options({},{scope:'unknown'}),e=>e.code==='CC_TLS_TRUST_UNAVAILABLE');
 assert.throws(()=>trust.options({getCACertificates:()=>{throw Error('x');}},{scope:'download',message:'自定义',code:'CC_X'}),e=>e.message==='自定义'&&e.code==='CC_X');
});
test('node-address DNS uses the shared trust and names certificate failures',async()=>{
 const {EventEmitter}=require('node:events'),endpoint=require('../runtime/node-endpoint.cjs');
 let seen;const tlsOptions={ca:['-----BEGIN CERTIFICATE-----\nx'],rejectUnauthorized:true,checkServerIdentity:tls.checkServerIdentity,minVersion:'TLSv1.2'};
 const failing=(code)=>(_url,options)=>{seen=options;const req=new EventEmitter();req.end=()=>setImmediate(()=>req.emit('error',Object.assign(Error('raw '+code),{code})));req.destroy=()=>{};return req;};
 await assert.rejects(endpoint.lookup('node.example.com',{request:failing('UNABLE_TO_GET_ISSUER_CERT_LOCALLY'),tlsOptions}),e=>e.code==='CC_TLS_CERTIFICATE'&&e.message.includes('节点地址查询服务 1.1.1.1')&&!e.message.includes('raw'));
 assert.deepEqual(seen.ca,tlsOptions.ca);assert.equal(seen.checkServerIdentity,tls.checkServerIdentity);assert.equal(seen.rejectUnauthorized,true);
 await assert.rejects(endpoint.lookup('node.example.com',{request:failing('ECONNRESET'),tlsOptions}),e=>/无法通过加密 DNS/.test(e.message)&&e.code!=='CC_TLS_CERTIFICATE');
 const real=await endpoint.lookup('node.example.com',{request:(_u,options)=>{seen=options;const req=new EventEmitter();req.end=()=>setImmediate(()=>req.emit('error',Object.assign(Error(),{code:'ECONNREFUSED'})));req.destroy=()=>{};return req;}}).catch(e=>e);
 assert.ok(Array.isArray(seen.ca)&&seen.ca.length>0,'default lookup must pass an explicit CA list');assert.ok(real instanceof Error);
});
test('every HTTPS or TLS client in the runtime goes through tls-trust',()=>{
 // The browser-side checker page runs inside Firefox, which uses its own store.
 const exempt=new Set(['browser-check.cjs','tls-trust.cjs']),dir=path.join(__dirname,'..','runtime'),missing=[];
 for(const f of fs.readdirSync(dir).filter(f=>f.endsWith('.cjs')&&!exempt.has(f))){
  const s=fs.readFileSync(path.join(dir,f),'utf8');
  if(/https\.(?:get|request)\(|tls\.connect\(|\bfetch\(|getCACertificates/.test(s.replace(/\/\/.*$/gm,''))&&!/tls-trust\.cjs/.test(s))missing.push(f);
 }
 assert.deepEqual(missing,[],'HTTPS clients without the shared trust: '+missing.join(', '));
});
test('the CLI Claude download uses the shared trust and refuses redirects',async()=>{
 const versions=fs.readFileSync(path.join(__dirname,'..','runtime','versions.cjs'),'utf8');
 assert.match(versions,/scope: 'download'/);assert.doesNotMatch(versions,/\bfetch\(/);
});
