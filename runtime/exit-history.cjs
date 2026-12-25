'use strict';
// Per-environment, bounded local history. Never store full IPs or account data.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),net=require('node:net');
const cfg=require('./config.cjs'),io=require('./local-data-fs.cjs');
const TTL=48*60*60*1000,LIMIT=256,base=c=>path.join(cfg.envDir(c.name),'exit-history');
function read(file){io.safe(file);const s=fs.lstatSync(file);if(!s.isFile()||s.nlink!==1||(require('./platform/posix.cjs').mode(s)&0o077)||s.size>262144)throw Error('出口记录无法安全读取');return fs.readFileSync(file);}
function load(c){const f=path.join(base(c),'events.json');try{const v=JSON.parse(read(f));if(v.schema!==1||v.environment!==c.name||!Array.isArray(v.events)||v.events.length>LIMIT)throw Error();for(const e of v.events)if(!e||Object.keys(e).some(k=>!['at','ipTag','maskedIP','country','nodeTag'].includes(k))||!Number.isSafeInteger(e.at)||!/^\d+\.\d+\.\*\.\*$/.test(e.maskedIP)||!/^[A-Z]{2}$/.test(e.country)||![e.ipTag,e.nodeTag].every(s=>/^[a-f0-9]{64}$/.test(s)))throw Error();return v;}catch(e){if(e.code==='ENOENT')return {schema:1,environment:c.name,events:[]};throw Error('出口记录格式或权限异常，未覆盖原记录');}}
function record(c,exit,{now=Date.now()}={}){
 if(net.isIP(exit.ip)!==4||!/^[A-Z]{2}$/.test(exit.country)||!Number.isSafeInteger(now))throw Error('出口记录输入无效');
 const dir=base(c);io.safe(dir);const value=load(c);io.mkdir(dir);const f=path.join(dir,'history.key');let key;
 try{key=read(f);}catch(e){if(e.code!=='ENOENT')throw e;if(value.events.length)throw Error('出口记录密钥缺失，未替换');key=crypto.randomBytes(32);fs.writeFileSync(f,key,{flag:'wx',mode:0o600});}if(key.length!==32)throw Error('出口记录密钥无效');
 const tag=s=>crypto.createHmac('sha256',key).update(s).digest('hex');const entry={at:now,ipTag:tag('ip:'+exit.ip),maskedIP:exit.ip.split('.').slice(0,2).join('.')+'.*.*',country:exit.country,nodeTag:tag('node:'+c.expectedNode)};
 const events=value.events.filter(e=>e.at<=now&&now-e.at<TTL),last=events.at(-1);if(!last||last.ipTag!==entry.ipTag||last.country!==entry.country||last.nodeTag!==entry.nodeTag)events.push(entry);
 const next={...value,events:events.slice(-LIMIT)};if(JSON.stringify(next)!==JSON.stringify(value))io.write(path.join(dir,'events.json'),next);return summary(c,{now});
}
function summary(c,{now=Date.now()}={}){
 try{const events=load(c).events.filter(e=>e.at<=now&&now-e.at<TTL);return {state:events.length?'recorded':'empty',hours:48,changes:Math.max(0,events.length-1),distinctExits:new Set(events.map(e=>e.ipTag)).size,events:events.slice(-12).reverse().map(e=>({at:e.at,maskedIP:e.maskedIP,country:e.country})),scope:'local-verified-route-history',accountRiskScore:false};}
 catch{return {state:'unavailable',hours:48,events:[],reason:'无法安全读取出口记录；没有覆盖或重建记录。',accountRiskScore:false};}
}
// Authenticate a committed transit revision with the existing local
// verified-route key. The purpose prefix keeps it separate from IP tags.
function transitTag(c, payload) {
 const key=read(path.join(base(c),'history.key'));
 if(key.length!==32)throw Error('出口记录密钥无效');
 return crypto.createHmac('sha256',key).update('transit-revision:').update(payload).digest('hex');
}
module.exports={record,summary,transitTag,TTL,LIMIT};
