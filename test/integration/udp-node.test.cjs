'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
for(const [protocol,obfs]of [['hysteria2',false],['hysteria2',true],['tuic',false]]){
 test('isolated '+protocol+(obfs?' salamander':'')+': actual QUIC, certificate/auth refusal and Guard fail-closed',{skip:!process.env.CAC_MIHOMO,timeout:60000},async()=>{
  const dir=fs.mkdtempSync('/private/tmp/cc-q-');
  try{
   cp.execFileSync('/usr/bin/openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',path.join(dir,'key.pem'),'-out',path.join(dir,'cert.pem'),'-days','1','-subj','/CN=trace.test','-addext','subjectAltName=DNS:trace.test,DNS:quic.test'],{stdio:'ignore'});
   const result=await new Promise((resolve,reject)=>{const p=cp.spawn(process.execPath,[path.join(__dirname,'udp-scenario.cjs'),dir,protocol,obfs?'salamander':'none'],{env:{...process.env,NODE_EXTRA_CA_CERTS:path.join(dir,'cert.pem')},stdio:['ignore','pipe','pipe']});let out='',err='';p.stdout.on('data',b=>out+=b);p.stderr.on('data',b=>err+=b);p.on('error',reject);p.on('exit',code=>code===0?resolve(JSON.parse(out)):reject(Error(err+out)));});
   assert.equal(result.actualUDPDatagrams,true);assert.equal(result.actualHTTPSOverQUIC,true);assert.equal(result.actualChainVerified,true);assert.equal(result.blockedAfterUDPServerDeath,true);assert.equal(result.badCertificatePinRefused,true);assert.equal(result.untrustedCertificateRefused,true);assert.equal(result.badPasswordRefused,true);assert.equal(result.applicationUDPEnabled,false);assert.equal(result.systemNetworkModified,false);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
 });
}
