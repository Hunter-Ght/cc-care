'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const policy=require('../runtime/node-policy.cjs');
const ss={name:'fixture',type:'ss',server:'8.8.8.8',port:443,cipher:'aes-128-gcm',password:'fixture'};
test('SS plugin ECH guards inspect normalized switches, not raw subscription types',()=>{
 for(const plugin of ['v2ray-plugin','gost-plugin'])for(const enable of [true,'true',1]){
  const n={...ss,plugin,'plugin-opts':{mode:'websocket',tls:true,'ech-opts':{enable}}};
  assert.throws(()=>policy.validate(n),/ECH.*DNS/);
  const configured={...n,'plugin-opts':{...n['plugin-opts'],'ech-opts':{enable,config:'static-fixture'}}};
  assert.equal(policy.validate(configured)['plugin-opts']['ech-opts'].enable,true);
 }
 for(const enable of [false,'false',0])assert.equal(policy.validate({...ss,plugin:'v2ray-plugin','plugin-opts':{mode:'websocket','ech-opts':{enable}}})['plugin-opts']['ech-opts'].enable,false);
});
test('canonical plugin checks preserve file refusal and ignore fields the plugin never reads',()=>{
 for(const plugin of ['v2ray-plugin','gost-plugin','shadow-tls'])for(const field of ['certificate','private-key']){
  assert.throws(()=>policy.validate({...ss,plugin,'plugin-opts':{...(plugin==='shadow-tls'?{host:'fixture.test'}:{mode:'websocket'}),[field]:'/private/fixture.pem'}}),/本机证书/);
 }
 // The obfs plugin has no ECH support. Unknown data is removed rather than
 // mistaken for an active network option, and the user receives a notice.
 const result=policy.inspect({...ss,plugin:'obfs','plugin-opts':{mode:'http','ech-opts':{enable:true}}});
 assert.equal(result.node['plugin-opts']['ech-opts'],undefined);
 assert.match(result.notices.join(),/plugin-opts.ech-opts/);
});
