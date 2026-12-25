'use strict';
// Raw scripts stay in a private local file, never in command output/diagnostics.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cfg=require('./config.cjs');
function create(env,{script,before,after,stage}) {
 cfg.name(env);
 const data=JSON.stringify({schema:1,environment:env,script,before,after,stage},null,2)+'\n';
 if(Buffer.byteLength(data)>4*1024*1024)throw Error('脚本预览超过 4 MB，请先缩小脚本或使用本机编辑器核对');
 const file=path.join(cfg.envDir(env),'script-previews',Date.now()+'-'+crypto.randomBytes(8).toString('hex')+'.json');
 cfg.atomic(file,data,0o600);
 return {path:file,sha256:cfg.hash(data)};
}
module.exports={create};
