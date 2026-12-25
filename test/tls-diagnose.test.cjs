'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),https=require('node:https'),http=require('node:http'),net=require('node:net'),tls=require('node:tls'),cp=require('node:child_process');
const {diagnose,findings}=require('../runtime/tls-diagnose.cjs');

const row=(host,pathKind,mac,extra={})=>({host,purpose:'exit',path:pathKind,bundled:mac,mac,issuer:null,skewSeconds:mac==='ok'?0:null,...extra});
const codes=rows=>findings(rows).map(f=>f.code);

test('findings name the cause instead of a generic connection failure',()=>{
 assert.deepEqual(codes([row('a','direct','ok'),row('a','node','ok')]),['ok']);
 assert.deepEqual(codes([row('a','direct','CERT_NOT_YET_VALID'),row('a','node','CERT_NOT_YET_VALID')]),['clock']);
 assert.deepEqual(codes([row('a','direct','ok',{skewSeconds:3600}),row('a','node','ok')]),['clock']);
 assert.deepEqual(codes([row('a','direct','ok'),row('a','node','UNABLE_TO_GET_ISSUER_CERT_LOCALLY')]),['node-interception']);
 assert.deepEqual(codes([row('a','direct','SELF_SIGNED_CERT_IN_CHAIN'),row('a','node','ok')]),['local-interception']);
 assert.deepEqual(codes([row('a','direct','UNABLE_TO_GET_ISSUER_CERT_LOCALLY'),row('a','node','UNABLE_TO_GET_ISSUER_CERT_LOCALLY')]),['untrusted']);
 assert.deepEqual(codes([row('a','direct','ok',{bundled:'UNABLE_TO_GET_ISSUER_CERT_LOCALLY'}),row('a','node','ok')]),['ok','mac-roots']);
 assert.deepEqual(codes([row('a','direct','ok'),row('a','node','node-unavailable')]),['ok','node-unavailable']);
 const text=findings([row('a','direct','ok'),row('a','node','UNABLE_TO_GET_ISSUER_CERT_LOCALLY',{issuer:'Evil Proxy Inc'})])[0].text;
 assert.match(text,/经过节点时证书被替换/);assert.match(text,/Evil Proxy Inc/);assert.match(text,/不要继续使用这个节点/);
});

function pki(root,name,host){
 const run=args=>cp.execFileSync('/usr/bin/openssl',args,{stdio:'ignore'}),p=f=>path.join(root,name+'-'+f);
 run(['req','-x509','-newkey','rsa:2048','-nodes','-keyout',p('ca.key'),'-out',p('ca.pem'),'-days','1','-subj','/O='+name+'/CN='+name+' Root']);
 run(['req','-new','-newkey','rsa:2048','-nodes','-keyout',p('key'),'-out',p('csr'),'-subj','/CN='+host]);
 fs.writeFileSync(p('ext'),'basicConstraints=CA:FALSE\nsubjectAltName=DNS:'+host+'\nextendedKeyUsage=serverAuth\n');
 run(['x509','-req','-in',p('csr'),'-CA',p('ca.pem'),'-CAkey',p('ca.key'),'-CAcreateserial','-out',p('pem'),'-days','1','-extfile',p('ext')]);
 return {ca:fs.readFileSync(p('ca.pem'),'utf8'),key:fs.readFileSync(p('key')),cert:fs.readFileSync(p('pem'))};
}
test('a certificate replaced on the node path is reported, and the replaced server never receives a request',async t=>{
 const root=fs.mkdtempSync('/private/tmp/cccare-tls-diagnose-');t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const good=pki(root,'Trusted Test CA','probe.test'),evil=pki(root,'Evil Proxy Inc','probe.test');
 const peers=new Set(),servers=[],requests={good:0,evil:0};
 const track=s=>{peers.add(s);s.on('close',()=>peers.delete(s));s.on('error',()=>{});};
 const listen=s=>new Promise(r=>{s.on('connection',track);s.listen(0,'127.0.0.1',()=>r(s.address().port));servers.push(s);});
 const goodPort=await listen(https.createServer(good,(_q,r)=>{requests.good++;r.setHeader('Date',new Date().toUTCString());r.end();}));
 const evilPort=await listen(https.createServer(evil,(_q,r)=>{requests.evil++;r.end();}));
 const proxy=http.createServer();proxy.on('connect',(_req,client)=>{const remote=net.connect(evilPort,'127.0.0.1',()=>{client.write('HTTP/1.1 200 Connection Established\r\n\r\n');remote.pipe(client);client.pipe(remote);});remote.on('error',()=>client.destroy());client.on('error',()=>remote.destroy());});
 const proxyPort=await listen(proxy);
 t.after(async()=>{for(const s of peers)s.destroy();await Promise.all(servers.map(s=>new Promise(r=>s.close(r))));});
 const report=await diagnose({name:'fixture',upstream:'http://127.0.0.1:'+proxyPort},{targets:[{host:'probe.test',purpose:'exit'}],roots:{bundled:[...tls.rootCertificates],mac:[...tls.rootCertificates,good.ca]},directAddress:()=>({host:'127.0.0.1',port:goodPort}),timeoutMs:4000});
 const direct=report.rows.find(r=>r.path==='direct'),node=report.rows.find(r=>r.path==='node');
 assert.equal(direct.mac,'ok');assert.match(direct.bundled,/^(?:UNABLE_TO_GET_ISSUER_CERT_LOCALLY|SELF_SIGNED_CERT_IN_CHAIN)$/);
 assert.notEqual(node.mac,'ok');assert.equal(node.issuer,'Evil Proxy Inc');
 assert.deepEqual(report.findings.map(f=>f.code),['node-interception','mac-roots']);
 assert.equal(requests.evil,0,'an unverified connection must not carry a request');assert.equal(requests.good,1);
 assert.equal(report.readOnly,true);assert.doesNotMatch(JSON.stringify(report),/BEGIN CERTIFICATE/);
});
test('without a running engine the node path is skipped, not failed',async()=>{
 const report=await diagnose({name:'fixture'},{targets:[{host:'probe.test',purpose:'exit'}],roots:{bundled:[],mac:[]},directAddress:()=>({host:'127.0.0.1',port:1}),timeoutMs:1000});
 assert.equal(report.rows.find(r=>r.path==='node').mac,'node-unavailable');assert.ok(report.findings.some(f=>f.code==='node-unavailable'));
});

test('the node path authenticates to a private-v1 inlet and sends no credentials to legacy profiles',async t=>{
 const root=fs.mkdtempSync('/private/tmp/cccare-tls-access-'),old=process.env.CAC_HOME;process.env.CAC_HOME=root;
 t.after(()=>{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(root,{recursive:true,force:true});});
 const cfg=require('../runtime/config.cjs'),access=require('../runtime/engine-access.cjs');
 const seen=[],deps={targets:[{host:'probe.test',purpose:'exit'}],roots:{bundled:[],mac:[]},tunnel:async(...args)=>{seen.push(args);throw Error('stop');}};
 await diagnose({name:'legacy',upstream:'http://127.0.0.1:1'},deps);
 assert.equal(seen[0][4],undefined);
 const c={name:'priv',upstream:'http://127.0.0.1:1',engine:{accessPolicy:'private-v1',executableHash:'a'.repeat(64)}};
 fs.mkdirSync(path.join(cfg.envDir('priv'),'private-engine'),{recursive:true,mode:0o700});fs.chmodSync(path.join(cfg.envDir('priv'),'private-engine'),0o700);
 access.begin(c);seen.length=0;await diagnose(c,deps);
 assert.deepEqual(seen[0][4],access.proxyCredentials(c));assert.equal(seen[0][4].username,'cccare-guard');
});
