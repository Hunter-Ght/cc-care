'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http'),zlib=require('node:zlib'),cp=require('node:child_process'),Y=require('yaml');
const cfg=require('../runtime/config.cjs'),subscriptions=require('../runtime/subscriptions.cjs'),engine=require('../runtime/private-engine.cjs');
const node={name:'Pinned ISP',type:'vless',server:'203.0.113.7',port:443,uuid:'fixture-secret',tls:true,servername:'example.invalid','reality-opts':{'public-key':'fixture-public','short-id':'01'}};
const document=nodes=>Y.stringify({proxies:nodes||[node],tun:{enable:true},dns:{nameserver:['192.168.1.1']},rules:['MATCH,DIRECT'],'proxy-providers':{evil:{url:'http://127.0.0.1:80/private'}},script:'throw Error("must never run")'});
function fixture(t){const old=process.env.CAC_HOME,root=fs.mkdtempSync('/private/tmp/cc-sub-');process.env.CAC_HOME=path.join(root,'state');t.after(()=>{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(root,{recursive:true,force:true});});const env='sub_'+process.pid;fs.mkdirSync(cfg.envDir(env),{recursive:true,mode:0o700});return {root,env,input:{env,name:'工作订阅',url:'https://subscription.example.invalid/secret-path?token=fixture-token',acknowledgeDirect:true},deps:{download:async()=>document()}};}
async function server(t,handler){const s=http.createServer(handler);await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));t.after(()=>{s.closeAllConnections();s.close();});return 'http://127.0.0.1:'+s.address().port;}
test('subscription import saves only nodes privately, exposes no URL or credentials and never discovers Clash',async t=>{
 const {env,input,deps}=fixture(t),clients=require('../runtime/proxy-clients.cjs'),original=clients.discover;clients.discover=()=>{throw Error('Clash must not be consulted');};
 try{const result=await subscriptions.save(input,deps),text=JSON.stringify(result);assert.equal(result.nodes[0].supported,true);for(const secret of ['fixture-token','secret-path','fixture-secret',node.server])assert.equal(text.includes(secret),false);
 assert.equal(result.activeConnectionChanged,false);assert.equal(result.systemNetworkModified,false);assert.deepEqual(Object.keys(Y.parse(fs.readFileSync(result.file,'utf8'))),['proxies']);
 for(const file of [result.file,path.join(path.dirname(result.file),'private.json')])assert.equal(fs.statSync(file).mode&0o077,0);
 assert.equal(subscriptions.list(env).subscriptions.length,1);assert.equal(fs.existsSync(path.join(cfg.envDir(env),'managed.json')),false);
 }finally{clients.discover=original;}
});
test('updating a subscription changes only cached inventory until the original fixed node is reviewed and applied',async t=>{
 const {env,input,deps}=fixture(t),imported=await subscriptions.save(input,deps),engineDeps={interfaces:()=>['en0'],bundled:()=>({executable:process.execPath,sha256:cfg.hash(fs.readFileSync(process.execPath))})};
 const p=engine.plan({env,source:imported.file,sourceClient:'subscription',sourceLabel:imported.name,sourceHash:imported.hash,node:node.name,interfaceName:'en0',country:'US',mlkem:true,binary:process.execPath},engineDeps);engine.apply(env,p.id);
 const before=cfg.load(env),identity=fs.readFileSync(path.join(cfg.envDir(env),'uuid')),profile=fs.readFileSync(path.join(cfg.envDir(env),'managed.json'));
 await subscriptions.save({env,id:imported.id},{download:async()=>document([{...node,port:8443},{...node,name:'Different ISP'}])});
 assert.deepEqual(fs.readFileSync(path.join(cfg.envDir(env),'managed.json')),profile);assert.equal(engine.assertSource(before).port,443);
 const review=engine.review(before,{interfaces:()=>['en0']});assert.equal(review.source.state,'changed');assert.equal(review.canRefresh,true);assert.equal(review.subscription.id,imported.id);assert.equal(review.subscription.file,undefined);
 const update=engine.refreshPlan({env},engineDeps);assert.equal(update.node,node.name);engine.apply(env,update.id);const after=cfg.load(env);assert.equal(engine.assertSource(after).port,8443);assert.equal(after.expectedNode,node.name);assert.equal(after.expectedCountry,'US');assert.deepEqual(fs.readFileSync(path.join(cfg.envDir(env),'uuid')),identity);
 assert.equal(engine.assertSource(after)['reality-opts']['support-x25519mlkem768'],true);assert.equal(after.engine.origin.client,'subscription');
});
test('deleted original node, unsupported transport and duplicates never select a substitute',async t=>{
 const {env,input,deps}=fixture(t),first=await subscriptions.save(input,deps);
 for(const nodes of [[{...node,name:'Other ISP'}],[{...node,type:'hysteria2'}],[{...node,network:'mkcp'}],[node,node]]){
  const out=await subscriptions.save({env,id:first.id},{download:async()=>document(nodes)});
  if(nodes.length>1||nodes[0].name===node.name)assert.equal(out.nodes.every(n=>!n.supported),true);
 }
 assert.equal(fs.existsSync(path.join(cfg.envDir(env),'managed.json')),false);
});
test('failed fetch or malformed replacement retains previous cache and metadata byte for byte',async t=>{
 const {env,input,deps}=fixture(t),first=await subscriptions.save(input,deps),before=fs.readFileSync(first.file),meta=fs.readFileSync(path.join(path.dirname(first.file),'private.json'));
 for(const download of [async()=>{throw Error('offline');},async()=>'<html>login</html>',async()=>document([]),async()=>Y.stringify({proxies:Array(513).fill(node)})]){
  await assert.rejects(subscriptions.save({env,id:first.id},{download}));assert.deepEqual(fs.readFileSync(first.file),before);assert.deepEqual(fs.readFileSync(path.join(path.dirname(first.file),'private.json')),meta);
 }
});
test('old cached subscription remains usable without downloads or forced review',async t=>{
 const {env,input,deps}=fixture(t),r=await subscriptions.save(input,deps),meta=path.join(path.dirname(r.file),'private.json'),record=cfg.readJSON(meta);record.updatedAt=Date.now()-subscriptions.TTL-1;cfg.writeJSON(meta,record);
 assert.equal(subscriptions.list(env).subscriptions[0].updatedAt,record.updatedAt);assert.doesNotThrow(()=>subscriptions.source(env,r.file,{requireFresh:true}));
 assert.doesNotThrow(()=>engine.plan({env,source:r.file,sourceClient:'subscription',node:node.name,interfaceName:'en0',country:'US'},{interfaces:()=>['en0'],bundled:()=>({executable:process.execPath,sha256:cfg.hash(fs.readFileSync(process.execPath))})}));
 await subscriptions.save({env,id:r.id},deps);assert.doesNotThrow(()=>subscriptions.source(env,r.file,{requireFresh:true}));
});
test('subscriptions are environment scoped and cannot follow symlinks or weak private metadata permissions',async t=>{
 const {env,input,deps,root}=fixture(t),r=await subscriptions.save(input,deps),other='other_'+process.pid;fs.mkdirSync(cfg.envDir(other),{recursive:true,mode:0o700});
 assert.throws(()=>subscriptions.source(other,r.file),/本环境|当前环境|ENOENT/);await assert.rejects(subscriptions.save({env:other,id:r.id},deps));
 const meta=path.join(path.dirname(r.file),'private.json'),bytes=fs.readFileSync(meta);fs.chmodSync(meta,0o644);assert.equal(subscriptions.list(env).subscriptions[0].unavailable,true);fs.chmodSync(meta,0o600);
 fs.unlinkSync(meta);const target=path.join(root,'elsewhere');fs.writeFileSync(target,bytes,{mode:0o600});fs.symlinkSync(target,meta);await assert.rejects(subscriptions.save({env,id:r.id},deps),e=>/无法安全读取/.test(e.message)&&!e.message.includes(input.url));
});
test('competing downloads cannot overwrite a more recently committed update',async t=>{
 const {env,input,deps}=fixture(t),r=await subscriptions.save(input,deps);let finish;
 const first=subscriptions.save({env,id:r.id},{download:()=>new Promise(resolve=>{finish=resolve;})});
 await subscriptions.save({env,id:r.id},{download:async()=>document([{...node,port:8443}])});finish(document([{...node,port:9443}]));await assert.rejects(first,/已经变化/);assert.equal(Y.parse(fs.readFileSync(r.file,'utf8')).proxies[0].port,8443);
});
test('HTTPS, direct-download acknowledgement and explicit loopback access are enforced',async t=>{
 const {env,input,deps}=fixture(t);await assert.rejects(subscriptions.save({...input,acknowledgeDirect:false},deps),/直接下载/);
 for(const address of ['http://example.com/sub','https://127.0.0.1/sub','https://10.0.0.1/sub','https://[::1]/sub','https://user:password@example.com/sub','https://example.com/sub#secret'])assert.throws(()=>subscriptions.url(address,false));
 assert.throws(()=>subscriptions.url('http://127.0.0.1:38324/sub',false));assert.doesNotThrow(()=>subscriptions.url('http://127.0.0.1:38324/sub',true));
 for(const ip of ['0.0.0.0','10.0.0.1','100.64.0.1','127.0.0.2','169.254.1.1','172.16.1.1','192.168.0.1','198.18.0.1','224.0.0.1'])assert.equal(subscriptions.publicIPv4(ip),false);assert.equal(subscriptions.publicIPv4('1.1.1.1'),true);
 await assert.rejects(subscriptions.download('https://public.example/sub',{lookup:async()=>[{address:'127.0.0.1'}]}),/内网或保留地址/);assert.equal(subscriptions.list(env).subscriptions.length,0);
});
test('real local download handles relative redirects and bounded gzip without proxy environment variables',async t=>{
 fixture(t);const address=await server(t,(req,res)=>{if(req.url==='/start'){res.writeHead(302,{location:'/nodes?token=hidden'});res.end();}else{res.writeHead(200,{'content-encoding':'gzip'});res.end(zlib.gzipSync(document()));}});
 const before=process.env.HTTPS_PROXY;process.env.HTTPS_PROXY='http://127.0.0.1:1';try{const result=await subscriptions.download(address+'/start',{allowLocal:true});assert.equal(Y.parse(subscriptions.parse(result)).proxies[0].name,node.name);}finally{if(before===undefined)delete process.env.HTTPS_PROXY;else process.env.HTTPS_PROXY=before;}
});
test('raw indented link lists and top-level node arrays import only the node data',t=>{
 fixture(t);const links=['trojan://fixture-password@203.0.113.8:443?sni=example.invalid#First','trojan://other-password@203.0.113.9:443?sni=example.invalid#Second'];
 assert.deepEqual(Y.parse(subscriptions.parse('  '+links[0]+' \r\n\t'+links[1]+'\n\n')),Y.parse(subscriptions.parse(links.join('\n'))));
 assert.deepEqual(Y.parse(subscriptions.parse(Y.stringify([node]))),{proxies:[node]});
 assert.deepEqual(Y.parse(subscriptions.parse(JSON.stringify({proxies:[node],rules:['MATCH,DIRECT']}))),{proxies:[node]});
 assert.throws(()=>subscriptions.parse('<!DOCTYPE html><html>private-token</html>'),e=>e.message.includes('返回了网页')&&!e.message.includes('private-token'));
});
test('real subscription transport supports bounded Brotli, deflate and mixed-case gzip',async t=>{
 fixture(t);const encoders={br:zlib.brotliCompressSync,deflate:zlib.deflateSync,' GZip ':zlib.gzipSync};
 const address=await server(t,(req,res)=>{const encoding=decodeURIComponent(req.url.slice(1));res.writeHead(200,{'content-encoding':encoding});res.end(encoders[encoding](document()));});
 for(const encoding of Object.keys(encoders)){
  const text=await subscriptions.download(address+'/'+encodeURIComponent(encoding),{allowLocal:true});assert.equal(Y.parse(subscriptions.parse(text)).proxies[0].name,node.name);
 }
 const large=await server(t,(_req,res)=>{res.writeHead(200,{'content-encoding':'br'});res.end(zlib.brotliCompressSync('x'.repeat(5*1024*1024)));});
 await assert.rejects(subscriptions.download(large,{allowLocal:true}),/解压过大/);
});
test('subscription idle timeout and early response termination fail promptly without leaking link details',async t=>{
 fixture(t);const address=await server(t,(req,res)=>{res.writeHead(200,{'content-type':'text/plain'});res.write('proxies:');if(req.url.includes('cut'))setTimeout(()=>res.destroy(),10);});
 await assert.rejects(subscriptions.download(address+'/private-token',{allowLocal:true,idleTimeoutMs:30,timeoutMs:3000}),e=>/没有收到数据/.test(e.message)&&!e.message.includes('private-token'));
 await assert.rejects(subscriptions.download(address+'/cut-secret',{allowLocal:true,idleTimeoutMs:100,timeoutMs:3000}),e=>/中断/.test(e.message)&&!e.message.includes('cut-secret'));
});
test('cross-origin redirects, oversized responses, HTML, HTTP errors and timeouts fail safely',async t=>{
 fixture(t);const address=await server(t,(req,res)=>{if(req.url==='/cross'){res.writeHead(302,{location:'http://127.0.0.1:1/credential'});res.end();}else if(req.url==='/large'){res.writeHead(200,{'content-length':5*1024*1024});res.end();}else if(req.url==='/zip'){res.writeHead(200,{'content-encoding':'gzip'});res.end(zlib.gzipSync('x'.repeat(5*1024*1024)));}else if(req.url==='/error'){res.writeHead(403);res.end('secret failure');}else if(req.url==='/slow'){}else{res.end('<html>login</html>');}});
 for(const pathname of ['/cross','/large','/zip','/error','/slow'])await assert.rejects(subscriptions.download(address+pathname,{allowLocal:true,timeoutMs:200}),e=>!e.message.includes('credential')&&!e.message.includes('secret failure'));
 assert.throws(()=>subscriptions.parse('<html>login</html>'));assert.throws(()=>subscriptions.parse('proxies: &x [*x]'));
});
test('base64 and raw VLESS Trojan SS links retain transport security and do not downgrade unknown options',t=>{
 fixture(t);const vless='vless://fixture-uuid@203.0.113.7:443?security=reality&sni=example.invalid&fp=chrome&pbk=public&sid=01&flow=xtls-rprx-vision#US',trojan='trojan://fixture-password@203.0.113.8:443?sni=example.invalid#Trojan',ss='ss://'+Buffer.from('aes-128-gcm:fixture-password').toString('base64')+'@203.0.113.9:443#SS';
 const raw=[vless,trojan,ss].join('\n'),a=Y.parse(subscriptions.parse(raw)),b=Y.parse(subscriptions.parse(Buffer.from(raw).toString('base64')));assert.deepEqual(a,b);assert.equal(a.proxies[0]['reality-opts']['public-key'],'public');assert.equal(a.proxies[1].password,'fixture-password');assert.equal(a.proxies[2].password,'fixture-password');
 assert.equal(Y.parse(subscriptions.parse(vless.replace('security=reality','security=reality&unknown=1'))).proxies[0].type,'unsupported');assert.equal(Y.parse(subscriptions.parse(vless.replace('security=reality','security=reality&type=ws'))).proxies[0].network,'ws');
 const legacy='ss://'+Buffer.from('aes-128-gcm:fixture-password@203.0.113.9:443').toString('base64')+'#SS';assert.deepEqual(Y.parse(subscriptions.parse(legacy)).proxies[0],a.proxies[2]);
 assert.equal(Y.parse(subscriptions.parse(vless.replace('?security','/unknown?security'))).proxies[0].type,'unsupported');assert.equal(Y.parse(subscriptions.parse(vless.replace('security=reality','security=reality&security=tls'))).proxies[0].type,'unsupported');
});
test('SS-2022 TCP imports but Xray SS TLS/ECH remains explicitly unsupported',t=>{
 fixture(t);
 const plain='ss://2022-blake3-aes-256-gcm:fixture-key@203.0.113.9:31561#SS2022';
 const node=Y.parse(subscriptions.parse(plain)).proxies[0];
 assert.equal(node.type,'ss');assert.equal(node.cipher,'2022-blake3-aes-256-gcm');
 assert.equal(require('../runtime/node-policy.cjs').validate(node).type,'ss');
 for(const query of ['type=tcp','type=tcp&security=none'])assert.deepEqual(Y.parse(subscriptions.parse(plain.replace('#','?'+query+'#'))).proxies[0],node);
 for(const query of ['type=ws','security=reality','plugin=obfs-local','type=tcp&type=ws'])assert.equal(Y.parse(subscriptions.parse(plain.replace('#','?'+query+'#'))).proxies[0].type,'unsupported');
 const tls=Y.parse(subscriptions.parse(plain.replace('#','?type=tcp&security=tls&ech=fixture&fp=chrome&alpn=h2%2Chttp%2F1.1&sni=#'))).proxies[0];
 assert.equal(tls.type,'ss-tls');assert.equal(tls.password,undefined);
 assert.throws(()=>require('../runtime/node-policy.cjs').validate(tls),/TLS／ECH/);
});
test('desktop subscription input stays on stdin, output and errors contain no subscription URL',async t=>{
 const {env}=fixture(t),address=await server(t,(_req,res)=>res.end(document())),link=address+'/private-path?token=secret-token';
 const result=await new Promise(resolve=>{const p=cp.spawn(process.execPath,['bin/desktop.cjs','subscription-add',env],{cwd:path.resolve(__dirname,'..'),env:process.env});let stdout='',stderr='';p.stdout.on('data',b=>stdout+=b);p.stderr.on('data',b=>stderr+=b);p.on('exit',code=>resolve({code,stdout,stderr}));p.stdin.end(JSON.stringify({env,name:'Desktop fixture',url:link,allowLocal:true,acknowledgeDirect:true}));});
 assert.equal(result.code,0,result.stderr);for(const secret of ['private-path','secret-token',node.uuid])assert.equal((result.stdout+result.stderr).includes(secret),false);assert.equal(JSON.parse(result.stdout).environment,env);
});
test('untrusted YAML tags never emit raw subscription warnings or execute configuration',t=>{
 fixture(t);const original=process.emitWarning;let warnings=0;process.emitWarning=()=>{warnings++;};
 try{assert.throws(()=>subscriptions.parse('proxies: !https://private.invalid/credential [one]'));assert.equal(warnings,0);}finally{process.emitWarning=original;}
});
test('malformed node display fields cannot echo credential objects into inventory output',async t=>{
 const {input}=fixture(t),result=await subscriptions.save(input,{download:async()=>document([{...node,type:{password:'must-not-appear'}},{...node,name:{uuid:'must-not-appear'}}])});
 assert.equal(result.supportedCount,0);assert.equal(JSON.stringify(result).includes('must-not-appear'),false);
});
test('HTTPS still rejects a real self-signed TLS server even with an inherited insecure environment',async t=>{
 const {root}=fixture(t),https=require('node:https');cp.execFileSync('/usr/bin/openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',path.join(root,'key.pem'),'-out',path.join(root,'cert.pem'),'-days','1','-subj','/CN=subscription.example.invalid'],{stdio:'ignore'});
 let hits=0;const s=https.createServer({key:fs.readFileSync(path.join(root,'key.pem')),cert:fs.readFileSync(path.join(root,'cert.pem'))},(_req,res)=>{hits++;res.end(document());});await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));t.after(()=>{s.closeAllConnections();s.close();});
 const original=https.request,old=process.env.NODE_TLS_REJECT_UNAUTHORIZED;process.env.NODE_TLS_REJECT_UNAUTHORIZED='0';
 https.request=(_url,options,callback)=>original(new URL('https://127.0.0.1:'+s.address().port),{...options,servername:'subscription.example.invalid'},callback);
 try{await assert.rejects(subscriptions.download('https://subscription.example.invalid/private-token',{lookup:async()=>[{address:'1.1.1.1'}]}),e=>/证书/.test(e.message)&&!e.message.includes('private-token'));assert.equal(hits,0);}finally{https.request=original;if(old===undefined)delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;else process.env.NODE_TLS_REJECT_UNAUTHORIZED=old;}
});

test('subscription HTTPS uses scoped bundled and macOS trust without changing TLS globals',()=>{
 const tls=require('node:tls'),{downloadTLSOptions}=subscriptions._testing;
 const a='-----BEGIN CERTIFICATE-----\nfixture-a',b='-----BEGIN CERTIFICATE-----\nfixture-b',calls=[];
 const trust=downloadTLSOptions({platform:'darwin',getCACertificates:kind=>{calls.push(kind);return kind==='bundled'?[a]:[a,b];}});
 assert.deepEqual(calls,['bundled','system']);assert.deepEqual(trust.ca,[a,b]);assert.equal(trust.rejectUnauthorized,true);assert.equal(trust.checkServerIdentity,tls.checkServerIdentity);assert.equal(trust.minVersion,'TLSv1.2');
 assert.throws(()=>downloadTLSOptions({platform:'darwin',getCACertificates:()=>{throw Error('private-certificate');}}),e=>e.message.includes('系统信任证书')&&!e.message.includes('private-certificate'));
 assert.throws(()=>downloadTLSOptions({platform:'darwin',getCACertificates:()=>['malformed']}));
});
test('certificate error categories are actionable without echoing URL or raw errors',()=>{
 const {downloadError}=subscriptions._testing;
 for(const code of ['UNABLE_TO_VERIFY_LEAF_SIGNATURE','CERT_HAS_EXPIRED','ERR_TLS_CERT_ALTNAME_INVALID']){
  const e=downloadError({code,message:'SECRET_URL',response:'SECRET_TOKEN'});assert(e.message.includes(code));assert(!e.message.includes('SECRET'));
 }
 assert(!downloadError({code:'ERR_TLS_HANDSHAKE_TIMEOUT'}).message.includes('证书校验未通过'));
 assert(!downloadError({code:'SECRET_URL'}).message.includes('SECRET'));
});
test('subscription downloads identify as the Mihomo core so providers keep newer protocols',async t=>{
 fixture(t);const seen=[];
 const address=await server(t,(req,res)=>{seen.push(req.headers['user-agent']);
  // Some providers answer an old "Clash" client with an empty proxy list because it cannot use AnyTLS.
  res.end(/meta|mihomo/i.test(req.headers['user-agent']||'')?document():Y.stringify({'mixed-port':7897,proxies:[],'proxy-groups':[],rules:['MATCH,DIRECT']}));});
 const text=await subscriptions.download(address+'/sub',{allowLocal:true});
 assert.match(seen[0],/Meta/i);assert.equal(Y.parse(subscriptions.parse(text)).proxies[0].name,node.name);
 assert.throws(()=>subscriptions.parse(Y.stringify({'mixed-port':7897,proxies:[],rules:[]})),/返回了配置，但其中没有节点/);
});
