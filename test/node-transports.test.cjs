'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),Y=require('yaml');
const policy=require('../runtime/node-policy.cjs'),sub=require('../runtime/subscriptions.cjs'),engine=require('../runtime/private-engine.cjs');
const uuid='63c4d21a-cd40-4706-ab98-3f9bc08b835a';
const vm={name:'modern',type:'vmess',server:'8.8.8.8',port:443,uuid,alterId:0,cipher:'auto'};
test('VMess defaults are normalized without editing source; legacy auth and plaintext are accepted with notices',()=>{
 for(const network of ['tcp','ws'])for(const alterId of [undefined,'0',0]){
  const n={...vm,network,alterId,tls:false};const before=JSON.stringify(n),out=policy.validate(n);assert.equal(out.alterId,0);assert.equal(out.tls,false);assert.equal(JSON.stringify(n),before);
 }
 for(const alterId of [1,'64'])assert.deepEqual(policy.warnings(policy.validate({...vm,alterId})).map(w=>w.code),['legacy']);
 for(const alterId of [false,'many'])assert.throws(()=>policy.validate({...vm,alterId}),/格式无效/);
 for(const cipher of ['none','zero'])assert.deepEqual(policy.warnings(policy.validate({...vm,cipher,tls:false})).map(w=>w.code),['plaintext']);
});
test('gRPC, HTTP/2 and XHTTP keep reviewed options; mismatched transport options are dropped, not trusted',()=>{
 for(const type of ['vmess','vless','trojan']){
  const n=type==='vmess'?vm:type==='vless'?{name:'v',type,server:vm.server,port:443,uuid}:{name:'t',type,server:vm.server,port:443,password:'fixture'};
  const value={...n,...(type==='trojan'?{}:{tls:true}),network:'grpc','grpc-opts':{'grpc-service-name':'service/name','grpc-user-agent':'fixture/1','ping-interval':30,'max-connections':2,'min-streams':1,'max-streams':8}};
  assert.deepEqual(policy.validate(value),value);
  if(type==='vless')assert.throws(()=>policy.validate({...value,flow:'xtls-rprx-vision'}),/自相矛盾/);else assert.equal(policy.validate({...value,flow:'xtls-rprx-vision'}).flow,undefined);
  assert.throws(()=>policy.validate({...value,'grpc-opts':{'grpc-service-name':'x\r\nHeader:y'}}),/格式无效/);
  assert.equal(policy.validate({...value,'grpc-opts':{unknown:1}})['grpc-opts'].unknown,undefined);
 }
 const xhttp={name:'x',type:'vless',server:vm.server,port:443,uuid,tls:true,network:'xhttp','xhttp-opts':{path:'/x',mode:'auto'},'reality-opts':{'public-key':'k'}};
 assert.deepEqual(policy.validate(xhttp),xhttp);
 assert.throws(()=>policy.validate({...xhttp,'xhttp-opts':{path:'/x','download-settings':{server:'9.9.9.9'}}}),/另一台服务器/);
 assert.doesNotThrow(()=>policy.validate({...xhttp,'xhttp-opts':{path:'/x','download-settings':{path:'/down'}}}));
 assert.throws(()=>policy.validate({...xhttp,type:'trojan',password:'p'}),/暂不支持/);
 assert.equal(policy.validate({...vm,network:'tcp','grpc-opts':{}})['grpc-opts'],undefined);
});
test('Shadowsocks plugins and ShadowsocksR import; kcptun and local certificate files stay refused',()=>{
 const ss={name:'s',type:'ss',server:vm.server,port:8388,cipher:'aes-128-gcm',password:'p'};
 for(const [plugin,opts]of [['obfs',{mode:'http',host:'bing.com'}],['obfs',{mode:'tls'}],['v2ray-plugin',{mode:'websocket',tls:true,host:'cdn.example.com',path:'/ws',mux:true}],['shadow-tls',{host:'www.example.com',password:'x',version:3}]]){const n={...ss,plugin,'plugin-opts':opts};assert.deepEqual(policy.validate(n),n);}
 assert.throws(()=>policy.validate({...ss,plugin:'kcptun','plugin-opts':{}}),/UDP/);
 assert.throws(()=>policy.validate({...ss,plugin:'unknown-plugin'}),/插件/);
 assert.throws(()=>policy.validate({...ss,plugin:'obfs','plugin-opts':{mode:'websocket'}}),/模式/);
 assert.throws(()=>policy.validate({...ss,plugin:'v2ray-plugin','plugin-opts':{mode:'websocket',certificate:'/private/cert'}}),/本机证书/);
 assert.deepEqual(policy.warnings(policy.validate({...ss,cipher:'aes-256-cfb'})).map(w=>w.code),['legacy']);
 assert.deepEqual(policy.warnings(policy.validate({...ss,cipher:'none'})).map(w=>w.code),['plaintext']);
 assert.deepEqual(policy.warnings(policy.validate({...ss,cipher:'none',plugin:'shadow-tls','plugin-opts':{host:'www.example.com',version:3,password:'x'}})),[]);
 const ssr={name:'r',type:'ssr',server:vm.server,port:443,cipher:'aes-256-cfb',password:'p',obfs:'tls1.2_ticket_auth',protocol:'auth_aes128_md5','obfs-param':'bing.com'};
 assert.deepEqual(policy.validate(ssr),ssr);assert.deepEqual(policy.warnings(ssr).map(w=>w.code),['legacy']);
 const smux={...ss,smux:{enabled:true,protocol:'h2mux','max-streams':8}};assert.deepEqual(policy.validate(smux),smux);
});
test('share links and YAML converge in inventory without discarding gRPC or early data options',()=>{
 const base={v:'2',ps:'vmgrpc',add:'8.8.8.8',port:'443',id:uuid,net:'grpc',path:'service',tls:'tls'};
 const links=['vmess://'+Buffer.from(JSON.stringify(base)).toString('base64'),`vless://${uuid}@8.8.8.8:443?type=grpc&security=tls&serviceName=service#vg`,`trojan://fixture@8.8.8.8:443?type=grpc&serviceName=service#tg`,`vless://${uuid}@8.8.8.8:443?type=ws&security=tls&ed=2048&eh=Sec-WebSocket-Protocol#ed`,'vmess://'+Buffer.from(JSON.stringify({...base,ps:'vmws',net:'ws',tls:'',path:'/ws',ed:2048,eh:'Sec-WebSocket-Protocol'})).toString('base64')];
 const bytes=sub.parse(links.join('\n')),nodes=Y.parse(bytes).proxies;
 for(const n of nodes)policy.validate(n);
 for(const n of nodes.slice(0,3))assert.equal(n['grpc-opts']['grpc-service-name'],'service');
 assert.equal(nodes[3]['ws-opts']['max-early-data'],2048);assert.equal(nodes[4].tls,false);
 const dir=fs.mkdtempSync('/private/tmp/cc-transport-');try{const file=dir+'/nodes.yaml';fs.writeFileSync(file,bytes);assert.ok(engine.sourceInventory(file).nodes.every(n=>n.supported));}finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('new share-link forms map to the fields Mihomo actually reads',()=>{
 const b64=s=>Buffer.from(s).toString('base64url');
 const links=[
  'ss://'+b64('aes-128-gcm:p')+'@8.8.8.8:8388?plugin='+encodeURIComponent('obfs-local;obfs=http;obfs-host=bing.com')+'#obfs',
  'ss://'+b64('aes-128-gcm:p')+'@8.8.8.8:8388?plugin='+encodeURIComponent('v2ray-plugin;tls;host=cdn.example.com;path=/ws')+'#v2ray',
  'ssr://'+b64('8.8.8.8:443:auth_aes128_md5:aes-256-cfb:tls1.2_ticket_auth:'+b64('secret')+'/?obfsparam='+b64('bing.com')+'&remarks='+b64('SSR 节点')),
  `trojan://p@8.8.8.8:443?sni=t.example.com#trojan`,
  `vless://${uuid}@8.8.8.8:443?type=xhttp&security=reality&pbk=k&sid=01&sni=r.example.com&path=%2Fx&mode=auto&spx=%2F#xhttp`,
  `vless://${uuid}@8.8.8.8:443?type=httpupgrade&security=tls&sni=h.example.com&path=%2Fup&host=h.example.com#upgrade`,
  'hy2://p@8.8.8.8:443/?sni=q.example.com&mport=20000-30000#hop'
 ];
 const n=Y.parse(sub.parse(links.join('\n'))).proxies;
 assert.deepEqual([n[0].plugin,n[0]['plugin-opts']],['obfs',{mode:'http',host:'bing.com'}]);
 assert.deepEqual([n[1].plugin,n[1]['plugin-opts']],['v2ray-plugin',{mode:'websocket',tls:true,host:'cdn.example.com',path:'/ws'}]);
 assert.deepEqual([n[2].type,n[2].name,n[2].password,n[2]['obfs-param']],['ssr','SSR 节点','secret','bing.com']);
 assert.equal(n[3].sni,'t.example.com');assert.equal(n[3].servername,undefined);
 assert.deepEqual(n[4]['xhttp-opts'],{path:'/x',mode:'auto'});assert.equal(n[4]['reality-opts']['_spider-x'],undefined);
 assert.deepEqual([n[5].network,n[5]['ws-opts']['v2ray-http-upgrade']],['ws',true]);
 assert.equal(n[6].ports,'20000-30000');
 for(const node of n)assert.doesNotThrow(()=>policy.validate(node),node.name);
 for(const bad of ['ss://'+b64('aes-128-gcm:p')+'@8.8.8.8:8388?plugin='+encodeURIComponent('kcptun;key=x')+'#k','ss://'+b64('aes-128-gcm:p')+'@8.8.8.8:8388?plugin='+encodeURIComponent('obfs-local;obfs=http;unknown=1')+'#u'])assert.equal(Y.parse(sub.parse(bad)).proxies[0].type,'unsupported');
});
