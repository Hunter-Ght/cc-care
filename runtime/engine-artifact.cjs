'use strict';
// Artifact identity only. Existing profiles keep their pinned path and hash;
// changing editions never adopts a new executable at service startup.
const fs=require('node:fs'),path=require('node:path'),cfg=require('./config.cjs');
function executableName(manifest){
 const name=manifest.executable??'mihomo';
 if(name==='mihomo'&&manifest.distribution!=='personal'&&manifest.accessPolicy===undefined)return name;
 if(name==='CCCareNetworkCore'&&manifest.distribution==='personal'&&manifest.component==='CCCareNetworkCore'&&((manifest.componentVersion==='1.0.0'&&manifest.accessPolicy===undefined)||(manifest.componentVersion==='1.1.0'&&manifest.accessPolicy==='private-v1')))return name;
 throw Error('内置代理组件名称或发行类型不受支持');
}
function load(dir){
 const meta=path.join(dir,'manifest.json');if(!fs.existsSync(meta))return null;
 const pfs=require('./platform/fs-acl.cjs'),manifest=cfg.readJSON(meta),executable=path.join(dir,pfs.exeName(executableName(manifest)));
 const s=fs.lstatSync(executable);
 if(!s.isFile()||s.isSymbolicLink()||!pfs.isExecutableFile(s)||!s.size||!/^[a-f0-9]{64}$/.test(manifest.sha256)||cfg.hash(fs.readFileSync(executable))!==manifest.sha256)throw Error('内置代理引擎校验失败');
 return {executable,sha256:manifest.sha256,version:manifest.version,...(manifest.accessPolicy?{accessPolicy:manifest.accessPolicy}:{})};
}
module.exports={executableName,load};
