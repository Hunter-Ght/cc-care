'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),Y=require('yaml');
const cfg=require('../runtime/config.cjs'),engine=require('../runtime/private-engine.cjs'),subs=require('../runtime/subscriptions.cjs');
const hy={name:'Hysteria2 fixture',type:'hysteria2',server:'203.0.113.24',port:443,password:'private-fixture-password',sni:'quic.test','skip-cert-verify':false};
const tuic={name:'TUIC fixture',type:'tuic',server:'203.0.113.25',port:443,uuid:'63c4d21a-cd40-4706-ab98-3f9bc08b835a',password:'private-fixture-password',sni:'quic.test',alpn:['h3'],'reduce-rtt':false,'fast-open':false,'disable-sni':false};
function fixture(t){const root=fs.mkdtempSync('/private/tmp/cc-udp-nodes-'),old=process.env.CAC_HOME;process.env.CAC_HOME=path.join(root,'state');t.after(()=>{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(root,{recursive:true,force:true});});const source=path.join(root,'nodes.yaml');fs.writeFileSync(source,Y.stringify({proxies:[hy,tuic]}),{mode:0o600});return {root,source};}
test('Hysteria2 and TUIC v5 keep reviewed options while all source types use one node policy',t=>{
 const {source}=fixture(t),a={...hy,up:'20 Mbps',down:50,obfs:'salamander','obfs-password':'private-obfs','handshake-timeout':5},b={...tuic,'congestion-controller':'bbr','udp-relay-mode':'native','heartbeat-interval':10000,'request-timeout':8000,'max-open-streams':100};
 assert.deepEqual(engine.node(a),a);assert.deepEqual(engine.node(b),b);const i=engine.sourceInventory(source);assert.equal(i.nodes.length,2);assert.equal(i.nodes.every(n=>n.supported&&n.outerTransport==='udp-quic'),true);for(const secret of [hy.password,tuic.uuid,hy.server])assert.equal(JSON.stringify(i).includes(secret),false);
});
test('UDP protocols refuse address overrides, hidden chains, local files and third-party rendezvous',t=>{
 fixture(t);
 for(const original of [hy,tuic])for(const change of [{server:'quic.example.invalid'},{server:'::1'},{server:'127.0.0.1'},{server:'255.255.255.255'},{server:'240.0.0.1'},{'dialer-proxy':'hidden'},{'interface-name':'utun9'},{'private-key':'/private/file'},{certificate:'/private/file'},{'ech-opts':{enable:true}}])assert.throws(()=>engine.node({...original,...change}));
 assert.throws(()=>engine.node({...tuic,ip:'8.8.8.8'}),/另一个连接地址/);assert.doesNotThrow(()=>engine.node({...tuic,ip:tuic.server}));
 assert.throws(()=>engine.node({...hy,'realm-opts':{enable:true,'server-url':'https://realm.example.com'}}),/Realm/);
 // Same server, exit unchanged: accepted. Certificate bypass is accepted with a notice.
 for(const change of [{'skip-cert-verify':true},{port:'443'},{'ip-version':'dual'}])for(const original of [hy,tuic])assert.doesNotThrow(()=>engine.node({...original,...change}));
 for(const change of [{'disable-sni':true},{'reduce-rtt':true},{'fast-open':true},{token:'v4-auth'}])assert.doesNotThrow(()=>engine.node({...tuic,...change}));
 assert.deepEqual(require('../runtime/node-policy.cjs').warnings(engine.node({...hy,'skip-cert-verify':true})).map(w=>w.code),['certificate']);
});
test('Hysteria2 port hopping is accepted on the same server, with malformed ranges and values refused',t=>{
 fixture(t);const {port,...hop}=hy;
 for(const change of [{ports:'20000-30000','hop-interval':30},{ports:'443,8443,20000-20010'},{ports:'20000-30000',port:443}])assert.doesNotThrow(()=>engine.node({...hop,...change}));
 for(const change of [{ports:'0-10'},{ports:'20000-70000'},{ports:'a-b'},{ports:'1-2','hop-interval':'x'},{}])assert.throws(()=>engine.node({...hop,...change}));
 for(const change of [{up:{secret:'invalid'}},{down:Infinity},{alpn:['h3\nunsafe']}])assert.throws(()=>engine.node({...hy,...change}),/格式无效/);
 assert.doesNotThrow(()=>engine.node({...hy,fingerprint:'ab'.repeat(32)}));assert.doesNotThrow(()=>engine.node({...tuic,fingerprint:Array(32).fill('ab').join(':')}));
});
test('UDP outer support never enables application UDP TUN LAN DNS fallback or system changes',t=>{
 const {source}=fixture(t),deps={interfaces:()=>['en0'],bundled:()=>({executable:process.execPath,sha256:cfg.hash(fs.readFileSync(process.execPath))})};
 for(const [index,n]of [hy,tuic].entries()){
  const env='udp_'+process.pid+'_'+index,port=21000+index*10,p=engine.plan({env,source,node:n.name,country:'US',interfaceName:'en0',port,guardPort:port+1,dnsPort:port+2,binary:process.execPath},deps);engine.apply(env,p.id);const c=cfg.load(env),out=engine.configuration(c);
  assert.equal(engine.assertSource(c).type,n.type);assert.equal(out.tun.enable,false);assert.equal(out.ipv6,false);assert.equal(out['allow-lan'],false);assert.equal(out.listeners[0].udp,false);assert.deepEqual(out.dns.fallback,[]);assert.deepEqual(out.rules,['MATCH,REJECT']);assert.equal(p.systemNetworkModified,false);assert.equal(p.clashModified,false);
  const identity=fs.readFileSync(path.join(cfg.envDir(env),'uuid'));const update=engine.refreshPlan({env},deps);engine.apply(env,update.id);assert.deepEqual(fs.readFileSync(path.join(cfg.envDir(env),'uuid')),identity);assert.equal(cfg.load(env).expectedNode,n.name);
 }
});
test('new QUIC node formats parse from raw and Base64 subscriptions without weakening TLS fields',t=>{
 fixture(t);const values=['hy2://password@203.0.113.24:443/?sni=quic.test&insecure=0&obfs=salamander&obfs-password=obfs#Hy2','hysteria2://user:password@203.0.113.24/?sni=quic.test#Hy2auth','tuic://'+tuic.uuid+':password@203.0.113.25:443?sni=quic.test&alpn=h3&congestion_control=bbr&disable_sni=0&reduce_rtt=false#Tuic'];
 const a=Y.parse(subs.parse(values.join('\n'))),b=Y.parse(subs.parse(Buffer.from(values.join('\n')).toString('base64')));assert.deepEqual(a,b);assert.equal(a.proxies[0].type,'hysteria2');assert.equal(a.proxies[0]['skip-cert-verify'],false);assert.equal(a.proxies[1].password,'user:password');assert.equal(a.proxies[1].port,443);assert.equal(a.proxies[2]['disable-sni'],false);for(const n of a.proxies)assert.doesNotThrow(()=>engine.node(n));
 const insecure=Y.parse(subs.parse(values[0].replace('insecure=0','insecure=1'))).proxies[0];assert.equal(engine.node(insecure)['skip-cert-verify'],true);assert.deepEqual(require('../runtime/node-policy.cjs').warnings(insecure).map(w=>w.code),['certificate']);
 for(const value of [values[0].replace('insecure=0','insecure=0&unknown=value'),values[0].replace('sni=quic.test','sni=a&sni=b'),values[2].replace('disable_sni=0','disable_sni=invalid')]){const node=Y.parse(subs.parse(value)).proxies[0];if(node.type!=='unsupported')assert.throws(()=>engine.node(node));}
});
