'use strict';
// Share links are converted by cccare-convert, a separately licensed GPL-3.0
// helper built from the bundled Mihomo source (common/convert). This MIT
// runtime only executes it; no converter code is ported here.
//
// The helper is hash-checked before every call. Inside the app a missing or
// modified helper is an error. Only a source checkout that has not built the
// helper falls back to the JS parser (null return); tests mark that skipped.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const MAX_LINKS=512,MAX_INPUT=4*1024*1024,MAX_OUTPUT=16*1024*1024;
function fail(message){const e=Error(message);e.code='CC_LINK_CONVERT';return e;}
function locate(deps={}){
 const base=deps.base||path.resolve(__dirname,'..'),packaged=path.join(base,'engine');
 if(fs.existsSync(packaged))return {mode:'app',dir:path.join(packaged,'mihomo-convert'),mihomo:path.join(packaged,'manifest.json'),source:path.join(packaged,'mihomo-v1.19.32-source.tar.gz')};
 return {mode:'source',dir:path.join(base,'vendor','mihomo-convert'),mihomo:path.join(base,'vendor','mihomo','manifest.json'),source:path.join(base,'vendor','mihomo','mihomo-v1.19.32-source.tar.gz')};
}
// The helper must be built from the Mihomo source shipped beside it. The npm
// package carries that source archive but not the core binary or its manifest.
function bundledSourceSha(where){
 if(fs.existsSync(where.mihomo))return readJSON(where.mihomo).sourceSha256;
 const s=fs.lstatSync(where.source);if(!s.isFile())throw Error();return crypto.createHash('sha256').update(fs.readFileSync(where.source)).digest('hex');
}
function readJSON(file){const s=fs.lstatSync(file);if(!s.isFile()||s.size>65536)throw Error();return JSON.parse(fs.readFileSync(file,'utf8'));}
// Returns the verified executable path, or null when a source checkout has no build.
function helper(deps={}){
 const where=locate(deps),executable=path.join(where.dir,require('./platform/fs-acl.cjs').exeName('cccare-convert')),manifest=path.join(where.dir,'manifest.json');
 if(!fs.existsSync(executable)||!fs.existsSync(manifest)){
  if(where.mode==='source')return null;
  throw fail('安装包缺少节点链接转换程序，请重新安装完整的 CC Care');
 }
 let m,source;try{m=readJSON(manifest);source=bundledSourceSha(where);}catch{throw fail('节点链接转换程序的清单无法读取，请重新安装');}
 const stat=fs.lstatSync(executable);
 if(m.schema!==1||m.license!=='GPL-3.0'||!/^[a-f0-9]{64}$/.test(m.sha256||'')||m.mihomoSourceSha256!==source||!stat.isFile()||stat.isSymbolicLink()||(process.platform!=='win32'&&!(require('./platform/posix.cjs').mode(stat)&0o100)))throw fail('节点链接转换程序与内置内核不匹配，请重新安装');
 const actual=crypto.createHash('sha256').update(fs.readFileSync(executable)).digest('hex');
 if(actual!==m.sha256)throw fail('节点链接转换程序的校验值不一致，可能已被修改；请重新安装');
 return executable;
}
// links: string[]. Returns an array of the same length with a proxy object or
// null per link, or null when a source checkout has not built the helper.
function convert(links,deps={}){
 if(!Array.isArray(links)||links.some(s=>typeof s!=='string'))throw fail('节点链接列表无效');
 if(links.length>MAX_LINKS)throw fail('订阅需要包含 1 至 512 个节点');
 const input=JSON.stringify(links);if(Buffer.byteLength(input)>MAX_INPUT)throw fail('订阅内容超过 4 MB');
 const executable=(deps.helper||helper)(deps);if(executable===null)return null;
 let text;try{
  // Links carry credentials: no shell, no inherited environment, stderr dropped.
  text=execFileSync(executable,[],{input,timeout:10000,maxBuffer:MAX_OUTPUT,env:{PATH:'/usr/bin:/bin'},stdio:['pipe','pipe','ignore'],encoding:'utf8'});
 }catch{throw fail('节点链接转换没有完成，请稍后重试');}
 let out;try{out=JSON.parse(text);}catch{throw fail('节点链接转换结果无法读取');}
 const plain=v=>v&&typeof v==='object'&&!Array.isArray(v);
 if(!Array.isArray(out)||out.length!==links.length||out.some(r=>!plain(r)||typeof r.ok!=='boolean'||r.ok&&!plain(r.proxy)))throw fail('节点链接转换结果不完整');
 return out.map(r=>r.ok?r.proxy:null);
}
module.exports={convert,helper,locate,MAX_LINKS};
