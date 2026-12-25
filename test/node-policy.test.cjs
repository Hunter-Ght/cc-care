'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http'),{EventEmitter}=require('node:events'),Y=require('yaml');
const policy=require('../runtime/node-policy.cjs'),endpoint=require('../runtime/node-endpoint.cjs'),subscriptions=require('../runtime/subscriptions.cjs'),engine=require('../runtime/private-engine.cjs'),cfg=require('../runtime/config.cjs');
const uuid='63c4d21a-cd40-4706-ab98-3f9bc08b835a';
const vm={name:'VMess',type:'vmess',server:'8.8.8.8',port:443,uuid,alterId:0,cipher:'auto',tls:true,servername:'node.example.com',network:'tcp'};
const any={name:'AnyTLS',type:'anytls',server:'8.8.8.8',port:443,password:'fixture-password',sni:'node.example.com'};
function fixture(t){const dir=fs.mkdtempSync('/private/tmp/cc-protocol-'),old=process.env.CAC_HOME;process.env.CAC_HOME=dir;t.after(()=>{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(dir,{recursive:true,force:true});});const file=path.join(dir,'nodes.yaml');fs.writeFileSync(file,Y.stringify({proxies:[{...any,server:'node.example.com'}]}),{mode:0o600});const deps={interfaces:()=>['en0'],bundled:()=>({executable:process.execPath,sha256:cfg.hash(fs.readFileSync(process.execPath))}),lookup:async()=>['8.8.8.8','1.1.1.1']};return {dir,file,deps,input:{env:'p',source:file,node:any.name,country:'US',interfaceName:'en0',acknowledgeEndpointDNS:true}};}
test('shared node policy accepts reviewed AnyTLS and modern VMess variants without changing input',()=>{
 for(const n of [any,{...any,'idle-session-timeout':30,'min-idle-session':0},vm,{...vm,network:'ws','ws-opts':{path:'/ws?token=fixture',headers:{Host:'cdn.example.com'}}}]){const before=JSON.stringify(n);assert.deepEqual(policy.validate(n),n);assert.equal(JSON.stringify(n),before);}
 // Route, local-file and extra-host settings stay refused.
 for(const change of [{network:'mkcp'},{'dialer-proxy':'other'},{'interface-name':'en1'},{'routing-mark':3},{certificate:'/private/cert.pem'},{'private-key':'/private/key.pem'},{'ech-opts':{enable:true}},{server:'127.0.0.1'},{server:'198.18.0.1'},{port:0}])assert.throws(()=>policy.validate({...vm,...change}));
 // Trust downgrades are accepted with a notice; the pinned core decides details.
 for(const change of [{alterId:2},{uuid:'incorrect'},{'skip-cert-verify':true},{'ip-version':'dual'},{'ech-opts':{enable:true,config:'AEX+DQA'}}])assert.doesNotThrow(()=>policy.validate({...vm,...change}));
 assert.deepEqual(policy.warnings(policy.validate({...vm,alterId:2})).map(w=>w.code),['legacy']);assert.deepEqual(policy.warnings(policy.validate({...vm,'skip-cert-verify':true})).map(w=>w.code),['certificate']);
 assert.deepEqual(policy.warnings(policy.validate({...vm,cipher:'none',tls:false})).map(w=>w.code),['plaintext']);assert.deepEqual(policy.warnings(policy.validate({...vm,cipher:'none'})),[]);
 for(const change of [{'client-metadata':'test'},{'idle-session-timeout':30}])assert.doesNotThrow(()=>policy.validate({...any,...change}));
 // Fields the pinned core never reads are dropped, never carried into the private copy.
 const {node,notices}=policy.inspect({...any,'reality-opts':{},tls:false,'benchmark-url':'https://example.com'});assert.equal(node['reality-opts'],undefined);assert.equal(node.tls,undefined);assert.equal(node['benchmark-url'],undefined);assert.match(notices.join(),/benchmark-url/);
 // Alias spellings follow the field Mihomo reads for each protocol.
 assert.equal(policy.validate({...any,sni:undefined,servername:'n.example.com'}).sni,'n.example.com');assert.equal(policy.validate({...vm,servername:undefined,sni:'n.example.com'}).servername,'n.example.com');
});
test('WebSocket refuses malformed headers and incompatible flow while permitting encrypted VMess without TLS',()=>{
 const n={...vm,network:'ws','ws-opts':{path:'/ws',headers:{Host:'cdn.example.com'}}};
 for(const patch of [{'ws-opts':{headers:{Host:'x\r\nCookie:secret'}}},{'ws-opts':{headers:{Upgrade:'h2c'}}},{'ws-opts':{headers:{'Sec-WebSocket-Key':'x'}}},{'ws-opts':{path:'/ws\r\nX: y'}}])assert.throws(()=>policy.validate({...n,...patch}));
 for(const patch of [{'ws-opts':{headers:{Authorization:'token'}}},{'ws-opts':{'v2ray-http-upgrade':true}},{'ws-opts':{path:'/ws','max-early-data':2048}}])assert.doesNotThrow(()=>policy.validate({...n,...patch}));
 assert.equal(policy.validate({...vm,'ws-opts':{path:'/ignored'}})['ws-opts'],undefined);
 assert.throws(()=>policy.validate({...n,type:'vless',flow:'xtls-rprx-vision'}),/自相矛盾/);
 assert.throws(()=>policy.validate({...n,type:'vless','reality-opts':{'public-key':'k'}}),/自相矛盾/);
});
test('common VMess base64, AnyTLS and WS links preserve fields through the same subscription inventory',t=>{
 const f=fixture(t);const share={v:'2',ps:'VMess WS',add:'8.8.8.8',port:'443',id:uuid,aid:'0',scy:'auto',net:'ws',type:'none',host:'cdn.example.com',path:'/ws',tls:'tls',sni:'node.example.com'};
 const links=['vmess://'+Buffer.from(JSON.stringify(share)).toString('base64'),'anytls://fixture-password@8.8.8.8:443?sni=node.example.com#AnyTLS','vless://'+uuid+'@8.8.8.8:443?type=ws&security=tls&sni=node.example.com&path=%2Fws&host=cdn.example.com#VLESS','trojan://fixture-password@8.8.8.8:443?type=ws&sni=node.example.com&path=%2Fws#Trojan'];
 for(const text of [links.join('\n'),Buffer.from(links.join('\n')).toString('base64')]){
  fs.writeFileSync(f.file,subscriptions.parse(text));const rows=engine.sourceInventory(f.file).nodes;assert.equal(rows.length,4);assert.ok(rows.every(r=>r.supported));assert.ok(!JSON.stringify(rows).includes('fixture-password'));const n=Y.parse(fs.readFileSync(f.file,'utf8')).proxies;assert.equal(n[0]['ws-opts'].headers.Host,'cdn.example.com');assert.equal(n[0].servername,'node.example.com');assert.equal(n[2]['ws-opts'].path,'/ws');
 }
 const old='vmess://'+Buffer.from(JSON.stringify({...share,aid:'64'})).toString('base64');fs.writeFileSync(f.file,subscriptions.parse(old));const legacy=engine.sourceInventory(f.file).nodes[0];assert.equal(legacy.supported,true);assert.match(legacy.transportNotice,/旧式 VMess/);assert.equal(Y.parse(fs.readFileSync(f.file,'utf8')).proxies[0].alterId,64);
 for(const uri of ['anytls://p@8.8.8.8:443?insecure=1','anytls://p@8.8.8.8:443?allowInsecure=true','anytls://p@8.8.8.8:443?unknown=1']){fs.writeFileSync(f.file,subscriptions.parse(uri));assert.equal(engine.sourceInventory(f.file).nodes[0].supported,!uri.includes('unknown=1'));}
});
test('domain inventory never resolves; explicit encrypted bootstrap pins IP while preserving TLS SNI and WS Host',async t=>{
 const f=fixture(t);let lookups=0;const deps={...f.deps,lookup:async host=>{lookups++;assert.equal(host,'node.example.com');return ['8.8.8.8'];}};
 const row=engine.sourceInventory(f.file).nodes[0];assert.equal(row.supported,true);assert.equal(row.requiresEndpointResolution,true);assert.equal(lookups,0);
 await assert.rejects(endpoint.resolvePlan({...f.input,acknowledgeEndpointDNS:false},deps),/请先确认/);assert.equal(lookups,0);
 const p=await endpoint.resolvePlan(f.input,deps);assert.equal(lookups,1);assert.equal(p.endpoint.address,'8.8.8.8');assert.ok(p.expiresAt<=Date.now()+endpoint.MAX_AGE);engine.apply('p',p.id);
 const c=cfg.load('p'),n=engine.assertSource(c);assert.equal(n.server,'8.8.8.8');assert.equal(n.sni,'node.example.com');assert.equal(engine.review(c,deps).canRefresh,true);assert.equal(lookups,1);
 assert.equal(engine.configuration(c).dns['proxy-server-nameserver'].length,0);assert.deepEqual(engine.configuration(c).dns.fallback,[]);
 const identity=fs.readFileSync(path.join(cfg.envDir('p'),'uuid'));await assert.rejects(engine.refreshResolved({env:'p'},deps),/请先确认/);const refresh=await engine.refreshResolved({env:'p',acknowledgeEndpointDNS:true},deps);engine.apply('p',refresh.id);assert.deepEqual(fs.readFileSync(path.join(cfg.envDir('p'),'uuid')),identity);
 const pinned=endpoint.pinNode({...vm,server:'node.example.com',servername:undefined,network:'ws','ws-opts':{path:'/ws'}},p.endpoint);assert.equal(pinned.servername,'node.example.com');assert.equal(pinned['ws-opts'].headers.Host,'node.example.com');
});
test('domain bootstrap refuses reserved/mixed answers, source replacement, and stale apply without fallback',async t=>{
 const f=fixture(t);for(const ip of ['127.0.0.1','10.0.0.1','198.18.0.1','169.254.1.1','::1'])await assert.rejects(endpoint.resolvePlan(f.input,{...f.deps,lookup:async()=>['8.8.8.8',ip]}),/非公网/);
 await assert.rejects(endpoint.resolvePlan(f.input,{...f.deps,lookup:async()=>{fs.appendFileSync(f.file,'\n# changed');return ['8.8.8.8'];}}),/发生变化/);
 const p=await endpoint.resolvePlan(f.input,f.deps),file=path.join(cfg.envDir('p'),'engine-plans',p.id+'.json'),v=cfg.readJSON(file);v.next.engine.origin.endpoint.resolvedAt=Date.now()-endpoint.MAX_AGE-1;cfg.writeJSON(file,v);assert.throws(()=>engine.apply('p',p.id),/10 分钟/);assert.equal(fs.existsSync(path.join(cfg.envDir('p'),'managed.json')),false);
});
function mockRequest(data,{status=200,encoding,throwError=false}={}){return (url,options,cb)=>{assert.equal(new URL(url).hostname,'1.1.1.1');assert.equal(options.rejectUnauthorized,true);assert.equal(options.agent,false);assert.equal(options.headers.Accept,'application/dns-json');const req=new EventEmitter();req.destroy=()=>{};req.end=()=>process.nextTick(()=>{if(throwError){req.emit('error',Error('private-sensitive-diagnostic'));return;}const res=new EventEmitter();res.statusCode=status;res.headers={'content-encoding':encoding};res.destroy=()=>{};cb(res);if(status===200){res.emit('data',Buffer.from(typeof data==='string'?data:JSON.stringify(data)));res.emit('end');}});return req;};}
test('encrypted DNS has fixed verified endpoint, bounded JSON, correct question, CNAME chain and no redirects or system lookup',async()=>{
 const answer={Status:0,Question:[{name:'node.example.com',type:1}],Answer:[{name:'node.example.com',type:5,data:'cdn.example.com.'},{name:'cdn.example.com',type:1,data:'8.8.8.8'}]};
 assert.deepEqual(await endpoint.lookup('node.example.com',{request:mockRequest(answer)}),['8.8.8.8']);
 for(const data of [{...answer,Status:2},{...answer,Question:[{name:'other.example.com',type:1}]},{...answer,Answer:[{name:'other.example.com',type:1,data:'8.8.8.8'}]},{...answer,Answer:[...answer.Answer,{name:'cdn.example.com',type:1,data:'127.0.0.1'}]},'x'.repeat(17000)])await assert.rejects(endpoint.lookup('node.example.com',{request:mockRequest(data)}),/不会回退到系统 DNS/);
 await assert.rejects(endpoint.lookup('node.example.com',{request:mockRequest(answer,{status:302})}));await assert.rejects(endpoint.lookup('node.example.com',{request:mockRequest(answer,{throwError:true})}),e=>!e.message.includes('sensitive'));
});
test('domain resolution binds profile bytes across async work and refuses pin tampering before creation',async t=>{
 const f=fixture(t);await assert.rejects(endpoint.resolvePlan(f.input,{...f.deps,lookup:async()=>{cfg.create('p',{expectedNode:'existing',expectedCountry:'US'});return ['8.8.8.8'];}}),/环境配置发生变化/);
 const before=fs.readFileSync(path.join(cfg.envDir('p'),'managed.json'));assert.equal(cfg.load('p').expectedNode,'existing');
 const p=await endpoint.resolvePlan(f.input,f.deps),file=path.join(cfg.envDir('p'),'engine-plans',p.id+'.json'),v=cfg.readJSON(file);v.next.engine.origin.endpoint.address='9.9.9.9';cfg.writeJSON(file,v);assert.throws(()=>engine.apply('p',p.id),/地址与核对记录/);assert.deepEqual(fs.readFileSync(path.join(cfg.envDir('p'),'managed.json')),before);
});
test('inventory descriptions cannot override sanitized protocol names or expose object credentials',t=>{
 const f=fixture(t);fs.writeFileSync(f.file,Y.stringify({proxies:[{...any,type:{password:'private-never-print'},network:{token:'private-never-print'}},{...any,name:'UDP domain',type:'hysteria2',server:'quic.example.com'}]}));
 const inventory=engine.sourceInventory(f.file);assert.equal(inventory.nodes[0].type,'unknown');assert.ok(!JSON.stringify(inventory).includes('private-never-print'));assert.equal(inventory.nodes[1].supported,true);assert.equal(inventory.nodes[1].requiresEndpointResolution,true);
 const pin={domain:'quic.example.com',address:'8.8.8.8',resolvedAt:Date.now(),resolver:endpoint.RESOLVER};assert.equal(endpoint.pinNode({...any,type:'hysteria2',server:'quic.example.com',sni:undefined},pin).sni,'quic.example.com');
});
test('malformed endpoint metadata is never treated as absent and bootstrap timeout stays bounded',async t=>{
 const f=fixture(t),p=await endpoint.resolvePlan(f.input,f.deps);engine.apply('p',p.id);const c=cfg.load('p');for(const value of [null,false,{},[],{...c.engine.origin.endpoint,resolver:'https://8.8.8.8/dns-query'}])assert.throws(()=>engine.validate({...c,engine:{...c.engine,origin:{...c.engine.origin,endpoint:value}}}));
 let destroyed=false;await assert.rejects(endpoint.lookup('node.example.com',{timeoutMs:15,request:()=>{const req=new EventEmitter();req.end=()=>{};req.destroy=()=>{destroyed=true;};return req;}}),/不会回退到系统 DNS/);assert.equal(destroyed,true);
});

test('AnyTLS certificate compatibility preserves source and still supports legacy strict records',()=>{const raw={...any,'skip-cert-verify':true};assert.equal(policy.validate(raw)['skip-cert-verify'],true);assert.equal(policy.importNode(raw)['skip-cert-verify'],true);const strict=policy.importNode(raw,{verifyTLS:true});assert.equal(strict['skip-cert-verify'],false);assert.equal(raw['skip-cert-verify'],true);assert.throws(()=>policy.importNode({...raw,'dialer-proxy':'hidden'},{verifyTLS:true}),/前置代理/);assert.throws(()=>policy.importNode({...vm,'skip-cert-verify':true},{verifyTLS:true}),/仅适用于 AnyTLS/);});
