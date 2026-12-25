'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
for(const [protocol,transport]of [['two-hop','http'],['two-hop','anytls'],['two-hop','vmess-grpc'],['two-hop','vmess-plain'],['two-hop','vmess-ws-ed']]){
 test('isolated '+protocol+'/'+transport+': real encrypted handshake, TLS/auth refusal, chain and server death',{skip:!process.env.CAC_MIHOMO,timeout:90000},async()=>{
  const dir=fs.mkdtempSync('/private/tmp/cc-tcp-');
  try{
   cp.execFileSync('/usr/bin/openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',path.join(dir,'key.pem'),'-out',path.join(dir,'cert.pem'),'-days','1','-subj','/CN=trace.test','-addext','subjectAltName=DNS:trace.test,DNS:quic.test'],{stdio:'ignore'});
   const result=await new Promise((resolve,reject)=>{const p=cp.spawn(process.execPath,[path.join(__dirname,'two-hop-scenario.cjs'),dir,transport],{env:{...process.env,NODE_EXTRA_CA_CERTS:path.join(dir,'cert.pem')},stdio:['ignore','pipe','pipe']});let out='',err='';p.stdout.on('data',b=>out+=b);p.stderr.on('data',b=>err+=b);p.on('error',reject);p.on('exit',code=>code===0?resolve(JSON.parse(out)):reject(Error(err+out)));});
   for(const key of ['actualHTTPS','actualTransit','actualChainVerified','blockedAfterServerDeath','badCertificatePinRefused','untrustedCertificateRefused','badPasswordRefused'])assert.equal(result[key],true,key);
   assert.equal(result.applicationUDPEnabled,false);assert.equal(result.systemNetworkModified,false);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
 });
}
