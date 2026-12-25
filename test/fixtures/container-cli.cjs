'use strict';
// A stand-in Linux Claude in the temp CAC_HOME store, with matching fake pins.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const cfg=require('../../runtime/config.cjs'),cli=require('../../runtime/container-cli.cjs');
const BYTES=Buffer.from('fixture linux claude 2.1.354\n'),sha256=crypto.createHash('sha256').update(BYTES).digest('hex');
const containerCli={'2.1.354':{'linux-arm64':{sha256},'linux-x64':{sha256}}};
function install(version='2.1.354',{bytes=BYTES,hash=sha256}={}){
 const p=cli.paths(version);if(fs.existsSync(p.binary))return {containerCli};
 fs.mkdirSync(p.root,{recursive:true,mode:0o700});fs.writeFileSync(p.binary,bytes);fs.chmodSync(p.binary,0o555);
 cfg.writeJSON(p.receipt,{schema:1,version,arch:cli.platformKey(),sha256:hash});
 return {containerCli};
}
module.exports={BYTES,sha256,containerCli,install};
