'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
for(const variant of ['ss-obfs-http','ss-shadowtls','ss-smux','vmess-legacy','vless-xhttp','vless-reality-vision','vless-reality-vision-mlkem']){
 test('isolated '+variant+': real handshake, credential refusal, chain and server death',{skip:!process.env.CAC_MIHOMO,timeout:90000},async()=>{
  const dir=fs.mkdtempSync('/private/tmp/cc-compat-');
  try{
   cp.execFileSync('/usr/bin/openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',path.join(dir,'key.pem'),'-out',path.join(dir,'cert.pem'),'-days','1','-subj','/CN=trace.test','-addext','subjectAltName=DNS:trace.test,DNS:quic.test'],{stdio:'ignore'});
   const result=await new Promise((resolve,reject)=>{const p=cp.spawn(process.execPath,[path.join(__dirname,'compat-protocol-scenario.cjs'),dir,variant],{env:{...process.env,NODE_EXTRA_CA_CERTS:path.join(dir,'cert.pem')},stdio:['ignore','pipe','pipe']});let out='',err='';p.stdout.on('data',b=>out+=b);p.stderr.on('data',b=>err+=b);p.on('error',reject);p.on('exit',code=>code===0?resolve(JSON.parse(out)):reject(Error(err+out)));});
   for(const key of ['actualHTTPS','actualChainVerified','blockedAfterServerDeath','badCredentialRefused'])assert.equal(result[key],true,key);
   for(const key of ['applicationUDPEnabled','physicalInterfaceAcceptance','systemTUNTested','realProviderTested','systemNetworkModified'])assert.equal(result[key],false,key);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
 });
}
