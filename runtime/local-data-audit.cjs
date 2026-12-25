'use strict';
// Read-only inventory. No cookie/credential database is opened and no helper is run.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const LIMIT=2000;
function inspect(file){
 try{
  let current=path.parse(path.resolve(file)).root;
  for(const part of path.resolve(file).slice(current.length).split(path.sep).filter(Boolean)){
   current=path.join(current,part);const s=fs.lstatSync(current);
   if(s.isSymbolicLink())return {present:true,status:'skipped-link'};
  }
  return {present:true,status:'available',stat:fs.lstatSync(file)};
 }catch(e){return {present:e.code==='ENOENT'?false:true,status:e.code==='ENOENT'?'missing':'unavailable'};}
}
function metadata(file,id,label){
 const initial=inspect(file),row={id,label,path:file,present:initial.present,status:initial.status,files:0,bytes:0,truncated:false};
 if(initial.status!=='available')return row;
 let visits=0;
 function walk(p,depth){
  if(++visits>LIMIT||depth>6){row.truncated=true;return;}
  const s=inspect(p);if(s.status!=='available'){if(s.status!=='missing')row.truncated=true;return;}
  if(s.stat.isFile()){row.files++;row.bytes+=s.stat.size;}
  else if(s.stat.isDirectory()){
   try{for(const name of fs.readdirSync(p)){if(visits>=LIMIT){row.truncated=true;break;}walk(path.join(p,name),depth+1);}}
   catch{row.truncated=true;row.status='unavailable';}
  }else row.truncated=true;
 }
 walk(file,0);return row;
}
function readSmall(file,max=1024*1024){
 const before=inspect(file);if(before.status!=='available')return {status:before.status};
 if(!before.stat.isFile()||before.stat.size>max)return {status:'unsupported'};
 let fd;
 try{
  fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  const s=fs.fstatSync(fd);if(s.ino!==before.stat.ino||s.dev!==before.stat.dev||s.size>max||!s.isFile())return {status:'changed'};
  const buf=Buffer.alloc(max+1),n=fs.readSync(fd,buf,0,buf.length,0);if(n>max)return {status:'unsupported'};
  return {status:'available',text:buf.subarray(0,n).toString('utf8')};
 }catch{return {status:'unavailable'};}finally{if(fd!==undefined)fs.closeSync(fd);}
}
function children(dir){if(inspect(dir).status!=='available')return [];try{return fs.readdirSync(dir,{withFileTypes:true}).slice(0,200).filter(d=>d.isDirectory()||d.isSymbolicLink()).map(d=>d.name);}catch{return [];}}
const chromium=[['cookies','网站 Cookie','Network/Cookies'],['legacy-cookies','旧版网站 Cookie','Cookies'],['local-storage','网站本地资料','Local Storage'],['indexed-db','网站数据库','IndexedDB'],['cache','浏览器缓存','Cache'],['extensions','浏览器扩展','Extensions']];
const firefox=[['cookies','网站 Cookie','cookies.sqlite'],['site-storage','网站本地资料','storage'],['cache','浏览器缓存','cache2'],['extensions','浏览器扩展','extensions']];
function profile(root,rel,index,targets){const p=path.join(root,rel),s=inspect(p);return {id:String(index),label:`资料目录 ${index+1}`,path:p,present:s.present,status:s.status,storage:s.status==='available'?targets.map(([id,label,f])=>metadata(path.join(p,f),id,label)):[]};}
function externalAudit({home=os.homedir()}={}){
 // Canonicalize only the explicitly supplied home; never follow nested profile links.
 let h=path.resolve(home);try{h=fs.realpathSync(h);}catch{}
 const support=path.join(h,'Library','Application Support');
 const defs=[['claude','普通 Claude Code',path.join(h,'.claude')],['claude-state','普通 Claude Code 账号与设置文件',path.join(h,'.claude.json')],
  ['desktop','Claude 桌面版',path.join(support,'Claude')],['desktop-third-party','Claude 桌面版其他资料',path.join(support,'Claude-3p')],
  ['shared-caches','公共 Claude 缓存与日志',path.join(h,'Library')],['desktop-system','Claude 桌面版系统资料',path.join(h,'Library')],
  ['chrome','Chrome',path.join(support,'Google','Chrome')],['edge','Edge',path.join(support,'Microsoft Edge')],
  ['brave','Brave',path.join(support,'BraveSoftware','Brave-Browser')],['chromium','Chromium',path.join(support,'Chromium')],
  ['firefox','普通 Firefox',path.join(support,'Firefox')],['safari','Safari（需在浏览器中检查）',path.join(h,'Library','Safari')],['cc-switch','CC Switch',path.join(h,'.cc-switch')]];
 return defs.map(([id,label,root])=>{
  const s=inspect(root),row={id,label,path:root,present:s.present,status:s.status,scope:'这是 CC Care 独立环境之外的资料。发现目录不代表当前环境使用它，也不代表账号被封或保护失效。仅检查位置和占用，不读取 Cookie、密码、聊天内容或数据库记录；截断时占用是下限。',profiles:[],storage:[]};
  if(s.status!=='available')return row;
  if(['chrome','edge','brave','chromium'].includes(id)){
   const actual=children(root),dirs=new Set(actual.filter(n=>n==='Default'||/^Profile \d+$/.test(n)||n==='Guest Profile'||n==='System Profile'));
   const state=readSmall(path.join(root,'Local State'),4*1024*1024);
   if(state.status==='available')try{
    const cache=JSON.parse(state.text)?.profile?.info_cache;
    if(cache&&typeof cache==='object')for(const name of Object.keys(cache))if(actual.includes(name)&&name!=='.'&&name!=='..'&&!/[\\/]/.test(name))dirs.add(name);
   }catch{}
   row.profiles=[...dirs].sort().map((n,i)=>profile(root,n,i,chromium));
   row.scope+=' 资料目录按实际文件夹和 Local State 登记盘点；不读取登记中的账号名称。';
  }else if(id==='firefox'){
   const dirs=new Set(children(path.join(root,'Profiles')).map(n=>path.join('Profiles',n)));
   const ini=readSmall(path.join(root,'profiles.ini'));
   if(ini.status==='available')for(const section of ini.text.split(/\r?\n\[/)){
    if(!/^\[?Profile\d+\]/.test(section))continue;
    const relative=section.match(/^IsRelative=(\d+)\s*$/m)?.[1],rel=section.match(/^Path=(.+)$/m)?.[1]?.trim();
    if(relative==='1'&&rel&&!path.isAbsolute(rel)&&!rel.split(/[\\/]/).includes('..'))dirs.add(rel);
   }
   row.profiles=[...dirs].slice(0,200).sort().map((n,i)=>profile(root,n,i,firefox));
   row.scope+=' profiles.ini 的绝对路径资料未扫描；符号链接不跟随。';
  }else if(id==='claude-state'){
   row.storage=[metadata(root,'state','普通安装的账号与偏好文件（只检查占用）')];
  }else if(id==='shared-caches'){
   row.storage=[['cli-cache','普通 CLI 缓存','Caches/claude-cli-nodejs'],['desktop-cache','桌面版缓存','Caches/com.anthropic.claudefordesktop'],['desktop-updater','桌面版更新缓存','Caches/com.anthropic.claudefordesktop.ShipIt'],['desktop-logs','桌面版日志','Logs/Claude']].map(([key,title,rel])=>metadata(path.join(root,rel),key,title));
  }else if(id==='desktop-system'){
   row.storage=[['http','桌面版 HTTP 存储','HTTPStorages/com.anthropic.claudefordesktop'],['webkit','桌面版 WebKit 资料','WebKit/com.anthropic.claudefordesktop'],['preferences','桌面版偏好','Preferences/com.anthropic.claudefordesktop.plist'],['saved-state','桌面版窗口状态','Saved Application State/com.anthropic.claudefordesktop.savedState'],['desktop-support','桌面版额外资料','Application Support/com.anthropic.claudefordesktop']].map(([key,title,rel])=>metadata(path.join(root,rel),key,title));
   for(const [relative,pattern,label]of [['Preferences/ByHost',/^com\.anthropic\.claudefordesktop\.[A-Za-z0-9-]+\.plist$/,'桌面版主机偏好'],['Logs/DiagnosticReports',/^Claude[-_][A-Za-z0-9_.-]+\.(ips|crash)$/,'Claude 崩溃报告']]){
    const dir=path.join(root,relative);if(inspect(dir).status!=='available')continue;
    try{for(const name of fs.readdirSync(dir).filter(n=>pattern.test(n)).slice(0,128))row.storage.push(metadata(path.join(dir,name),relative+'/'+name,label));}catch{row.scope+=' 部分系统资料无法读取。';}
   }
   row.scope+=' 桌面版资料可能包含工作区或 Cowork 内容，不能按缓存一并清理。';
  }else if(id==='safari'){
   row.scope+=' Safari 网站资料请在 Safari 设置中按网站检查，本工具未检查其数据库。';row.status='not-inspected';
  }else{
   const targets=id==='claude'?[['projects','聊天记录','projects'],['history','输入历史','history.jsonl'],['cache','缓存','cache'],['logs','调试日志','debug'],['backups','普通安装的内部备份','backups'],['credentials','本地凭据文件（只检查占用）','.credentials.json'],['settings','设置文件','settings.json']]:['desktop','desktop-third-party'].includes(id)?[['cookies','网站 Cookie','Cookies'],['storage','网站本地资料','Local Storage'],['indexed-db','网站数据库','IndexedDB'],['sessions','会话资料','local-agent-mode-sessions'],['cache','缓存','Cache']]:[['database','CC Switch 数据库','cc-switch.db'],['settings','CC Switch 设置','settings.json'],['backups','CC Switch 备份','backups']];
   row.storage=targets.map(([key,title,rel])=>metadata(path.join(root,rel),key,title));
  }
  if(['shared-caches','desktop-system'].includes(id)){row.present=row.storage.some(item=>item.present);row.status=row.present?'available':'missing';}
  return row;
 });
}
function authentication(c,{env=process.env}={}){
 const sources=[];
 const keys=[['ANTHROPIC_API_KEY','API Key 环境变量'],['ANTHROPIC_AUTH_TOKEN','认证 Token 环境变量'],['CLAUDE_CODE_OAUTH_TOKEN','OAuth Token 环境变量'],['CLAUDE_CODE_OAUTH_TOKEN_FILE','OAuth Token 文件环境变量'],['CLAUDE_CODE_USE_BEDROCK','Bedrock 配置变量'],['CLAUDE_CODE_USE_VERTEX','Vertex 配置变量'],['CLAUDE_CODE_USE_FOUNDRY','Foundry 配置变量'],['ANTHROPIC_BASE_URL','自定义服务地址变量']];
 for(const [id,label] of keys){const present=typeof env[id]==='string'&&env[id].length>0;sources.push({id,label,present,status:present?'present':'missing'});}
 const creds=inspect(path.join(c.configDir,'.credentials.json'));
 sources.push({id:'credentials-file',label:'当前配置的本地凭据文件',present:creds.present,status:creds.status});
 for(const name of ['settings.json','settings.local.json']){
  const r=readSmall(path.join(c.configDir,name));let present=null,status=r.status;
  if(status==='missing')present=false;
  if(status==='available')try{const j=JSON.parse(r.text);present=Object.hasOwn(j||{},'apiKeyHelper');status=present?'present':'missing';}catch{status='invalid';}
  sources.push({id:`helper-${name}`,label:`${name} 的认证辅助命令`,present,status});
 }
 sources.push({id:'keychain',label:'macOS 钥匙串中的登录凭据',present:null,status:'not-inspected'});
 return {loginState:'unknown',sources,notes:['这些结果只能说明存在相关配置，不能证明已登录、登录有效或具体使用了哪个账号。','环境变量检查来自当前 CAC 进程；已经打开的终端或 VSCode 可能不同。','未执行认证辅助命令，未读取凭据文件内容或钥匙串；项目、组织策略和云服务的认证来源不在本次检查内。','日常切换保留登录资料；清缓存不会退出登录。要放弃整套账号资料，请预览删除对应环境。']};
}
function ownership(c){
 const cfg=require('./config.cjs'),root=cfg.envDir(c.name),expected=path.join(root,'.claude');
 const rows=[['claude','Claude Code 登录、历史与记忆',c.configDir],['editor','专用 VSCode 资料',path.join(root,'vscode','user-data')],['browser','专用 Firefox 网站资料',path.join(root,'login-browser','profile')]]
  .map(([id,label,file])=>metadata(file,id,label));
 const settingsPinned=c.mode==='guarded'&&c.configDir===expected;
 return {settingsPinned,inspection:'directory-metadata-only',rows,
  notes:['切换环境保留各自的登录和工作资料，不复制账号、不清空资料。登录过期或被服务端撤销时仍需重新登录。',
   'CLI 与专用 VSCode 共用本环境的 Claude Code 登录；Firefox 网页登录独立保存。',
   '这里检查保存位置及目录链接，不证明程序整个运行期间的全部文件访问；不是虚拟机或整台 Mac 的隔离。',
   '同一个项目的源码、CLAUDE.md、项目设置、Git、系统工具及第三方 MCP 登录可能共享。']};
}
function audit(c,options={}){return {environment:c.name,ownership:ownership(c),external:externalAudit(options),authentication:authentication(c,options)};}
module.exports={audit,externalAudit,authentication};
