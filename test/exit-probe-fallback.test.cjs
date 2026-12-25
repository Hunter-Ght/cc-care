'use strict';
// Exit probe fallback: a second trace service is used only when the probe
// service failed, never when an answer contradicts the expected country.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),https=require('node:https'),http=require('node:http'),net=require('node:net'),tls=require('node:tls'),cp=require('node:child_process');
const trust=require('../runtime/tls-trust.cjs'),{probe,DEFAULT_PROBE,FALLBACK_PROBES}=require('../runtime/net.cjs');

function pki(root,name,hosts){
 const run=args=>cp.execFileSync('/usr/bin/openssl',args,{stdio:'ignore'}),p=f=>path.join(root,name+'-'+f);
 run(['req','-x509','-newkey','rsa:2048','-nodes','-keyout',p('ca.key'),'-out',p('ca.pem'),'-days','1','-subj','/CN=CC Care '+name+' Root']);
 const leaves={};
 for(const host of hosts){
  const q=f=>path.join(root,name+'-'+host+'-'+f);
  run(['req','-new','-newkey','rsa:2048','-nodes','-keyout',q('key'),'-out',q('csr'),'-subj','/CN='+host]);
  fs.writeFileSync(q('ext'),'basicConstraints=CA:FALSE\nsubjectAltName=DNS:'+host+'\nextendedKeyUsage=serverAuth\n');
  run(['x509','-req','-in',q('csr'),'-CA',p('ca.pem'),'-CAkey',p('ca.key'),'-CAcreateserial','-out',q('pem'),'-days','1','-extfile',q('ext')]);
  leaves[host]={key:fs.readFileSync(q('key')),cert:fs.readFileSync(q('pem'))};
 }
 return {ca:fs.readFileSync(p('ca.pem'),'utf8'),leaves};
}

async function harness(t,routes){
 const root=fs.mkdtempSync('/private/tmp/cccare-probe-fallback-');t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const good=pki(root,'trusted',['primary.test','backup.test']),bad=pki(root,'unknown',['primary.test']);
 const peers=new Set(),servers=[],ports={},destinations=[];
 const track=s=>{peers.add(s);s.on('close',()=>peers.delete(s));s.on('error',()=>{});};
 const listen=s=>new Promise(resolve=>{s.on('connection',track);s.listen(0,'127.0.0.1',()=>resolve(s.address().port));servers.push(s);});
 for(const [host,route]of Object.entries(routes)){
  const leaf=(route.untrusted?bad:good).leaves[host];
  ports[host]=await listen(https.createServer(leaf,(_q,r)=>{r.statusCode=route.status||200;r.end(route.body);}));
 }
 const proxy=http.createServer();proxy.on('connect',(req,client)=>{const host=req.url.split(':')[0];destinations.push(host);const remote=net.connect(ports[host],'127.0.0.1',()=>{client.write('HTTP/1.1 200 Connection Established\r\n\r\n');remote.pipe(client);client.pipe(remote);});remote.on('error',()=>client.destroy());client.on('error',()=>remote.destroy());});
 const proxyPort=await listen(proxy);
 t.after(async()=>{for(const s of peers)s.destroy();await Promise.all(servers.map(s=>new Promise(r=>s.close(r))));});
 const tlsOptions=()=>trust.options({platform:'darwin',getCACertificates:type=>type==='system'?[good.ca]:[...tls.rootCertificates]});
 let inspected=0;
 const c={probeUrl:'https://primary.test/cdn-cgi/trace',expectedCountry:'US',upstream:'http://127.0.0.1:'+proxyPort,timeoutMs:3000};
 const run=()=>probe(c,()=>{inspected++;},{tlsOptions,probeUrls:['https://primary.test/cdn-cgi/trace','https://backup.test/cdn-cgi/trace']});
 return {run,destinations,inspections:()=>inspected};
}
const US='ip=203.0.113.9\nloc=US\n',HK='ip=203.0.113.9\nloc=HK\n';

test('the default probe has multi-service fallbacks across independent hosts',()=>{
 assert.equal(DEFAULT_PROBE,'https://www.cloudflare.com/cdn-cgi/trace');
 assert.deepEqual(FALLBACK_PROBES,[
  'https://1.1.1.1/cdn-cgi/trace',
  'https://get.geojs.io/v1/ip/geo.json',
  'https://ipwho.is/?fields=success,ip,country_code',
  'https://api.ip.sb/geoip'
 ]);
});
test('JSON fallback services parse ip and country_code and record sanitized attempts without raw IP',async t=>{
 const h=await harness(t,{'primary.test':{status:503,body:'busy'},'backup.test':{body:JSON.stringify({ip:'203.0.113.9',country_code:'US'})}});
 const r=await probe({probeUrl:'https://primary.test/cdn-cgi/trace',expectedCountry:'US',upstream:'http://127.0.0.1:1',timeoutMs:3000},()=>{},{tlsOptions:()=>{},probeUrls:[]}).catch(()=>null);
 assert.equal(r,null);
 // Use harness with JSON path
 const root=fs.mkdtempSync('/private/tmp/cccare-probe-json-');t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const good=pki(root,'trusted',['primary.test','geo.test']);
 const peers=new Set(),servers=[],ports={};
 const track=s=>{peers.add(s);s.on('close',()=>peers.delete(s));s.on('error',()=>{});};
 const listen=s=>new Promise(resolve=>{s.on('connection',track);s.listen(0,'127.0.0.1',()=>resolve(s.address().port));servers.push(s);});
 ports['primary.test']=await listen(https.createServer(good.leaves['primary.test'],(_q,res)=>{res.statusCode=503;res.end('down');}));
 ports['geo.test']=await listen(https.createServer(good.leaves['geo.test'],(_q,res)=>{res.statusCode=200;res.end(JSON.stringify({ip:'203.0.113.9',country_code:'US'}));}));
 const proxy=http.createServer();proxy.on('connect',(req,client)=>{const host=req.url.split(':')[0];const remote=net.connect(ports[host],'127.0.0.1',()=>{client.write('HTTP/1.1 200 Connection Established\r\n\r\n');remote.pipe(client);client.pipe(remote);});remote.on('error',()=>client.destroy());client.on('error',()=>remote.destroy());});
 const proxyPort=await listen(proxy);
 t.after(async()=>{for(const s of peers)s.destroy();await Promise.all(servers.map(s=>new Promise(resolve=>s.close(resolve))));});
 const tlsOptions=()=>trust.options({platform:'darwin',getCACertificates:type=>type==='system'?[good.ca]:[...tls.rootCertificates]});
 const res=await probe({probeUrl:'https://primary.test/cdn-cgi/trace',expectedCountry:'US',upstream:'http://127.0.0.1:'+proxyPort,timeoutMs:3000},null,{tlsOptions,probeUrls:['https://primary.test/cdn-cgi/trace','https://geo.test/v1/ip/geo.json']});
 assert.equal(res.country,'US');assert.equal(res.ip,'203.0.113.9');assert.equal(res.probe,'geo.test');assert.equal(res.fallbackFrom,'CC_EXIT_PROBE_HTTP');
 assert.equal(res.attempts.length,2);assert.equal(res.attempts[0].ok,false);assert.equal(res.attempts[0].failureCode,'CC_EXIT_PROBE_HTTP');assert.equal(res.attempts[1].ok,true);
 assert.ok(!JSON.stringify(res.attempts).includes('203.0.113.9'));
});
test('an untrusted certificate on the primary falls back, through the same chain inspection',async t=>{
 const h=await harness(t,{'primary.test':{untrusted:true,body:US},'backup.test':{body:US}});
 const r=await h.run();
 assert.equal(r.country,'US');assert.equal(r.probe,'backup.test');assert.equal(r.fallbackFrom,'CC_TLS_CERTIFICATE');
 assert.deepEqual(h.destinations,['primary.test','backup.test']);assert.equal(h.inspections(),2);
});
test('an HTTP failure or malformed answer from the primary falls back',async t=>{
 for(const primary of [{status:503,body:'busy'},{body:'not a trace'}]){
  const h=await harness(t,{'primary.test':primary,'backup.test':{body:US}});
  assert.equal((await h.run()).probe,'backup.test');
 }
});
test('a wrong country is evidence: no fallback is tried',async t=>{
 const h=await harness(t,{'primary.test':{body:HK},'backup.test':{body:US}});
 await assert.rejects(h.run(),e=>e.code==='CC_EXIT_COUNTRY_MISMATCH'&&e.country==='HK'&&/country/.test(e.message));
 assert.deepEqual(h.destinations,['primary.test']);
});
test('a wrong country on the fallback still blocks',async t=>{
 const h=await harness(t,{'primary.test':{untrusted:true,body:US},'backup.test':{body:HK}});
 await assert.rejects(h.run(),e=>e.code==='CC_EXIT_COUNTRY_MISMATCH');
});
test('when every probe service fails, the primary failure is reported and nothing passes',async t=>{
 const h=await harness(t,{'primary.test':{untrusted:true,body:US},'backup.test':{status:500,body:''}});
 await assert.rejects(h.run(),e=>e.code==='CC_TLS_CERTIFICATE'&&e.message.includes('出口检查网站 primary.test'));
 assert.deepEqual(h.destinations,['primary.test','backup.test']);
});
