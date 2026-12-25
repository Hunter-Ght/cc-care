'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const {hardenHtml,panelProof}=require('../runtime/vscode-facade.cjs');
const input=`<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-fixture123';"><script nonce="fixture123">globalThis.vendorRan=true;</script></head><body><div>Claude panel</div></body></html>`;
const policy=zone=>({schema:1,timeZone:zone,locale:'en-US',languages:['en-US','en'],country:'US',source:'exit-ip',verifiedAt:new Date().toISOString()});
function context(broken=false){let written=null,opened=0;const message={textContent:'正在检查时区、语言、定位和 WebRTC 保护…',removed:false,remove(){this.removed=true;}};const navigator={};if(broken)Object.defineProperty(navigator,'language',{value:'zh-CN',configurable:false});const c=vm.createContext({navigator,EventTarget,queueMicrotask,document:{getElementById:()=>message,open(){opened++;},write(html){written=html;},close(){}}});return {c,get written(){return written;},get opened(){return opened;},message};}
test('private webview verifies timezone/language/location before installing any vendor document',()=>{
 for(const zone of ['America/New_York','America/Los_Angeles','Asia/Taipei','Asia/Tokyo']){
  const html=hardenHtml(input,'vscode-webview://fixture',policy(zone)),script=/<script nonce="fixture123">([\s\S]*)<\/script>/.exec(html)[1];
  assert.ok(html.includes("worker-src 'none'; frame-src 'none'; child-src 'none'"));
  // No active vendor script exists outside the escaped document payload.
  assert.equal((html.match(/<script nonce=/g)||[]).length,1);
  const c=context();vm.runInContext(script,c.c);assert.equal(c.opened,1);assert.ok(c.written.includes('Claude panel'));assert.equal(c.c.vendorRan,undefined);assert.equal(c.message.removed,true);
  assert.equal(vm.runInContext('Intl.DateTimeFormat().resolvedOptions().timeZone',c.c),zone);
  assert.equal(vm.runInContext('navigator.language',c.c),'en-US');assert.equal(c.c.__CAC_REGION_PROTECTION__.preciseLocation,'denied');
  assert.equal(c.c.__CAC_REGION_PROTECTION__.webRTCDisabled,true);
 }
});
test('blocked WebRTC hardening leaves vendor document unavailable and explains the repair',()=>{
 const html=hardenHtml(input,'vscode-webview://fixture',policy('America/Los_Angeles')),script=/<script nonce="fixture123">([\s\S]*)<\/script>/.exec(html)[1],c=context();
 vm.runInContext(`Object.defineProperty(globalThis,'RTCPeerConnection',{value:class {},writable:false,configurable:false})`,c.c);
 vm.runInContext(script,c.c);assert.equal(c.opened,0);assert.equal(c.written,null);assert.equal(c.c.vendorRan,undefined);assert.equal(c.message.removed,false);assert.match(c.message.textContent,/WebRTC.*保护未能启动/);
});
test('failed webview bootstrap leaves vendor scripts unavailable and gives a local actionable error',()=>{
 const html=hardenHtml(input,'vscode-webview://fixture',policy('America/Los_Angeles')),script=/<script nonce="fixture123">([\s\S]*)<\/script>/.exec(html)[1],c=context(true);
 vm.runInContext(script,c.c);assert.equal(c.opened,0);assert.equal(c.written,null);assert.equal(c.c.vendorRan,undefined);assert.equal(c.c.__CAC_REGION_PROTECTION__.ready,false);assert.equal(c.message.removed,false);assert.match(c.message.textContent,/保护未能启动/);
});
test('webview document payload cannot terminate the nonce bootstrap script',()=>{
 const html=hardenHtml(input.replace('Claude panel','</script><script>attacker()</script>'),'vscode-webview://fixture',policy('Asia/Tokyo'));
 assert.equal((html.match(/<script/g)||[]).length,1);assert.equal((html.match(/<\/script>/g)||[]).length,1);
 const c=context();vm.runInContext(/<script nonce="fixture123">([\s\S]*)<\/script>/.exec(html)[1],c.c);assert.ok(c.written.includes('</script><script>attacker()'));
});
test('failed vendor document delivery retains an actionable protection screen',()=>{
 const c=context(),html=hardenHtml(input,'vscode-webview://fixture',policy('America/Los_Angeles'));
 c.c.document.write=()=>{throw Error('Fixture document delivery failure');};
 vm.runInContext(/<script nonce="fixture123">([\s\S]*)<\/script>/.exec(html)[1],c.c);
 assert.equal(c.message.removed,false);assert.equal(c.written,null);assert.match(c.message.textContent,/保护未能启动/);
});
test('real panel proof waits for vendor bridge acquisition and preserves the VSCode bridge contract',()=>{
 const token='ab'.repeat(24),p=policy('America/Los_Angeles'),c=context(),messages=[];
 let acquired=0;
 const api={postMessage:message=>messages.push(message),getState:()=>({fixture:true})};
 c.c.acquireVsCodeApi=()=>{if(acquired++)throw Error('already acquired');return api;};
 const html=hardenHtml(input,'vscode-webview://fixture',p,token),script=/<script nonce="fixture123">([\s\S]*)<\/script>/.exec(html)[1];
 vm.runInContext(script,c.c);assert.equal(c.opened,1);assert.equal(acquired,0);assert.equal(messages.length,0);
 assert.equal(vm.runInContext('acquireVsCodeApi()',c.c),api);assert.equal(messages.length,1);
 assert.throws(()=>vm.runInContext('acquireVsCodeApi()',c.c),/already acquired/);
 const proof=panelProof(messages[0],token,p);
 assert.equal(proof.webRTCDisabled,true);assert.equal(proof.vendorBridgeAcquired,true);assert.equal(proof.scope,'claude-webview-bootstrap');assert.equal(proof.authenticatedRequestsTested,false);
 assert.equal(panelProof(messages[0],'cd'.repeat(24),p),null);
 for(const bad of [{...messages[0],webRTCDisabled:false},{...messages[0],timezone:'Asia/Shanghai'},{...messages[0],languages:['zh-CN']},{...messages[0],kind:'vendor'}])assert.equal(panelProof(bad,token,p),null);
 assert.equal(proof.token,undefined);
});
test('missing real renderer bridge blocks the vendor document when panel proof is requested',()=>{
 const c=context(),html=hardenHtml(input,'vscode-webview://fixture',policy('America/Los_Angeles'),'ab'.repeat(24));
 vm.runInContext(/<script nonce="fixture123">([\s\S]*)<\/script>/.exec(html)[1],c.c);
 assert.equal(c.opened,0);assert.equal(c.written,null);assert.match(c.message.textContent,/保护未能启动/);
 assert.throws(()=>hardenHtml(input,'vscode-webview://fixture',policy('America/Los_Angeles'),'</script>'),/proof token/);
});
