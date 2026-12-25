'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
for(const [transit,final]of [['ss','plain'],['ss','mlkem'],['anytls','plain'],['anytls','mlkem']]){
 test('isolated two-hop '+transit+' → reality-vision/'+final+': real transit, inner chain, credential refusal and hop death',{skip:!process.env.CAC_MIHOMO,timeout:120000},async()=>{
  const dir=fs.mkdtempSync('/private/tmp/cc-reality-');
  try{
   cp.execFileSync('/usr/bin/openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',path.join(dir,'key.pem'),'-out',path.join(dir,'cert.pem'),'-days','1','-subj','/CN=trace.test','-addext','subjectAltName=DNS:trace.test,DNS:quic.test'],{stdio:'ignore'});
   const result=await new Promise((resolve,reject)=>{const p=cp.spawn(process.execPath,[path.join(__dirname,'two-hop-reality-scenario.cjs'),dir,transit,final],{env:{...process.env,NODE_EXTRA_CA_CERTS:path.join(dir,'cert.pem')},stdio:['ignore','pipe','pipe']});let out='',err='';p.stdout.on('data',b=>out+=b);p.stderr.on('data',b=>err+=b);p.on('error',reject);p.on('exit',code=>code===0?resolve(JSON.parse(out)):reject(Error(err+out)));});
   for(const key of ['actualHTTPS','actualTransit','actualChainVerified','innerConnectionVerified','blockedAfterFinalDeath','blockedAfterTransitDeath','badTransitPasswordRefused','badFinalUUIDRefused'])assert.equal(result[key],true,key);
   assert.equal(result.mlkem,final==='mlkem');
   for(const key of ['applicationUDPEnabled','physicalInterfaceAcceptance','systemTUNTested','realProviderTested','systemNetworkModified'])assert.equal(result[key],false,key);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
 });
}
