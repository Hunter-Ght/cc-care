'use strict';
const fs=require('node:fs'),path=require('node:path');
function inspectText(text){
 if(typeof text!=='string'||Buffer.byteLength(text)>4*1024*1024)throw Error('脚本过大或格式无效，无法完成只读检查');
 // String indicators intentionally include comments. They are a conservative warning,
 // never proof that an expression executes or permission to delete matching text.
 const legacyGroup=text.includes('claude-guard-exit');
 const legacyListener=text.includes('claude-guard-upstream');
 const legacyPort=/\b7898\b/.test(text);
 const dnsSettings=/(?:config\s*\.\s*dns|config\s*\[\s*["']dns["']\s*\]|["'](?:nameserver|proxy-server-nameserver|fallback|dns-hijack)["'])/.test(text);
 const legacyDNSReference=legacyGroup&&dnsSettings&&/(?:#[^\s"']*claude-guard-exit|nameserver[\s\S]{0,2048}claude-guard-exit)/.test(text);
 const cacEnvironments=[...new Set([...text.matchAll(/\/\/ BEGIN CAC ([A-Za-z0-9_-]{1,64})(?:\r?\n|$)/g)].map(x=>x[1]))];
 const findings=[];
 if(legacyGroup||legacyListener) findings.push({code:'legacy-guard',title:'发现旧 Claude Guard 标记',detail:'可能仍有旧分组或专用入口。先核对旧服务和原会话，再决定迁移；不要同时让两套 Guard 接管同一入口。'});
 if(legacyPort) findings.push({code:'legacy-port',title:'脚本中出现 7898',detail:'这是旧方案常用端口，也可能是其他用途。本检查不会占用端口或自动停止进程。'});
 if(legacyDNSReference) findings.push({code:'legacy-dns-reference',title:'DNS 可能仍引用旧 Guard 分组',detail:'删掉旧分组后，DNS 仍指向它可能导致解析失败。需要把 DNS 和分组作为同一次迁移核对，不能只删除入口。'});
 else if(dnsSettings) findings.push({code:'dns-settings',title:'原覆写包含 DNS 设置',detail:'导入 ISP 不需要改动这部分。若要调整，请单独预览影响范围；这里不会判定整机防泄露通过。'});
 if(cacEnvironments.length)findings.push({code:'cac-block',title:'发现 CC Care 管理块',detail:'更新来源时保留已有管理块。重新部署只应更新 CC Care 自己的部分。'});
 return {schema:1,readOnly:true,scope:'script-text-indicators-only',legacyGroup,legacyListener,legacyPort,dnsSettings,legacyDNSReference,cacEnvironments,findings,hasLegacyGuard:legacyGroup||legacyListener,requiresManualMigration:legacyGroup||legacyListener||legacyDNSReference,safeToAutoRemove:false,serviceStateInspected:false,actualRuntimeInspected:false,networkModified:false,note:'这是文本提示，可能包含注释中的旧内容；不会执行脚本，也不能证明旧服务正在运行或已停用。'};
}
function inspectFile(file){
 if(typeof file!=='string'||!path.isAbsolute(file)||/[\0\r\n]/.test(file))throw Error('请选择本机脚本的完整路径');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.size>4*1024*1024)throw Error('请选择不超过 4MB 的普通脚本文件');return inspectText(fs.readFileSync(fd,'utf8'));}finally{fs.closeSync(fd);}
}
module.exports={inspectText,inspectFile};
