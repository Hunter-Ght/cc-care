'use strict';
// A managed subscription environment chooses its own login. Ambient shell,
// editor or project credentials must never select another account or endpoint.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const cfg=require('./config.cjs');
const namespaces=new Set(['CLAUDE_CONFIG_DIR','CLAUDE_SECURESTORAGE_CONFIG_DIR']);
const exact=new Set(['USER','LOGNAME','USE_LOCAL_OAUTH','USE_STAGING_OAUTH','CLAUDE_CODE_USE_BEDROCK','CLAUDE_CODE_USE_VERTEX','CLAUDE_CODE_USE_FOUNDRY','CLAUDE_CODE_SKIP_AUTH_LOGIN','CLAUDE_CODE_DISABLE_AUTH_LOGIN','CLAUDE_CODE_REMOTE_SETTINGS_PATH','CLAUDE_CODE_MANAGED_SETTINGS_PATH','CLAUDE_CODE_HOST_CREDS_FILE','CLAUDE_CODE_HOST_AUTH_ENV_VAR','CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST','CLAUDE_CODE_CUSTOM_OAUTH_URL','CLAUDE_CODE_OAUTH_CLIENT_ID','CLAUDE_CODE_OAUTH_SCOPES','AGENT_PROXY_AUTH_TOKEN','AGENT_PROXY_TOKEN_FILE_DESCRIPTOR','CLAUDE_CODE_PROJECT_DIR_NAME',
 // 2.1.321: host-owned config folder, bridge settings binding and cross-org connector tokens.
 'CLAUDE_CODE_HOST_OWNED_CONFIG_DIR','CLAUDE_CODE_BRIDGE_SETTINGS_BINDING','CLAUDE_CODE_I_ACCEPT_CROSS_ORG_DATA_RISK']);
// Names added by approved in-app reviews only ever tighten this list.
function controlled(name){return namespaces.has(name)||exact.has(name)||require('./program-catalog.cjs').strip.includes(name)||/^ANTHROPIC_/i.test(name)||/^CLAUDE_CODE_(?:OAUTH|API_KEY|GATEWAY_TOKEN|WEBSOCKET_AUTH|PROXY_AUTH_HELPER)(?:_|$)/i.test(name)||/^CLAUDE_(?:BRIDGE_OAUTH|TRUSTED_DELEGATION)_/i.test(name)||/^CLAUDE_CODE_USER_DELEGATED_SESSION_/i.test(name)||/^CCR_.*(?:TOKEN|AUTH|CREDENTIAL)/i.test(name);}
function managed(c){return c.mode==='guarded';}
function environment(c,base={}){
 const env={...base};
 if(managed(c))for(const name of Object.keys(env))if(controlled(name))delete env[name];
 env.CLAUDE_CONFIG_DIR=c.configDir;
 if(managed(c)){env.CLAUDE_SECURESTORAGE_CONFIG_DIR=c.configDir;env.USER=os.userInfo().username;env.LOGNAME=env.USER;}
 return env;
}
function assertEnvironmentVariables(c,entries){
 if(!Array.isArray(entries))throw Error('Claude environmentVariables must be an array');
 if(!managed(c))return;
 for(const entry of entries){
  if(!entry||typeof entry.name!=='string'||typeof entry.value!=='string')throw Error('Claude 环境变量格式无效，请在设置中检查');
  // Correct, already managed namespace values are harmless; all other auth
  // source variables are refused even when empty (empty storage means global).
  if(namespaces.has(entry.name)&&entry.value===c.configDir)continue;
  if(controlled(entry.name))throw Error('Claude 设置包含外部认证或登录目录覆盖。请移除该覆盖，再使用当前环境；不会改动或显示凭据');
 }
}
function resolved(file){
 let p=path.resolve(file),parts=[];
 for(;;){try{fs.lstatSync(p);break;}catch(e){if(e.code!=='ENOENT')throw e;}const parent=path.dirname(p);if(parent===p)break;parts.unshift(path.basename(p));p=parent;}
 return path.join(fs.realpathSync(p),...parts);
}
const within=(root,file)=>file===root||file.startsWith(root+path.sep);
function settingsValue(c,value,file,report){
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Claude 设置格式无效，请检查对应设置文件');
 if(value.env!==undefined){
  if(!value.env||typeof value.env!=='object'||Array.isArray(value.env))throw Error('Claude 设置中的环境变量格式无效');
  assertEnvironmentVariables(c,Object.entries(value.env).map(([name,value])=>({name,value})));
 }
 const credentialKeys=['apiKeyHelper','awsAuthRefresh','awsCredentialExport'];
 if(credentialKeys.some(k=>Object.hasOwn(value,k)))throw Error('Claude 设置包含独立的认证方式或账号限制。请先在账号设置中检查，不能把它当作当前环境的登录');
 if(Object.hasOwn(value,'forceLoginMethod')&&value.forceLoginMethod!=='claudeai')throw Error('Claude 设置要求使用另一种认证方式，请先检查当前环境的账号设置');
 if(Object.hasOwn(value,'forceLoginOrgUUID'))report.shared.push({kind:'organization-restriction',path:file,review:'organization-policy-preserved'});
 if(Object.hasOwn(value,'autoMemoryDirectory')){
  const d=value.autoMemoryDirectory;
  if(typeof d!=='string'||!(path.isAbsolute(d)||d.startsWith('~/')))throw Error('自动记忆目录格式无效，请使用当前环境内的绝对目录');
  const memory=resolved(d.startsWith('~/')?path.join(os.homedir(),d.slice(2)):d);
  if(!within(resolved(c.configDir),memory))throw Error('自动记忆目录指向当前环境之外，可能与其他账号共用。请移除该覆盖或改到当前环境内');
 }
 if(value.hooks)report.shared.push({kind:'hooks',path:file,review:'project-or-settings-code'});
 if(value.mcpServers||value.enabledMcpjsonServers||value.enableAllProjectMcpServers)report.shared.push({kind:'mcp',path:file,review:'external-tool-credentials-not-inspected'});
}
function readSettings(c,file,report){
 let stat;try{stat=fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')return;throw Error('无法读取 Claude 设置，已停止启动');}
 if(stat.isSymbolicLink()||!stat.isFile()||stat.size>1024*1024)throw Error('Claude 设置文件类型或大小异常，请先检查；不会跟随设置文件链接');
 const parser=require('./dependencies.cjs')('jsonc-parser'),errors=[],value=parser.parse(fs.readFileSync(file,'utf8'),errors,{allowTrailingComma:true});
 if(errors.length)throw Error('Claude 设置无法解析，请检查对应设置文件');
 settingsValue(c,value,file,report);report.inspectedSettings.push(file);
}
// Reviewed 2.1.304 / 2.1.314 / 2.1.321 scope: project settings use the primary cwd;
// local settings use an owned Git/main-worktree root plus a legacy cwd file.
// User settings move with CLAUDE_CONFIG_DIR and are never ancestor settings.
function projectSettingsFiles(cwd){
 const files=new Set([path.join(cwd,'.claude','settings.json'),path.join(cwd,'.claude','settings.local.json')]);
 const readMarker=(file)=>{const st=fs.lstatSync(file);if(st.isSymbolicLink()||!st.isFile()||st.size>8192)throw Error('Git 工作树目录记录无法核对，请先检查项目设置范围');return fs.readFileSync(file,'utf8').trim();};
 let dir=cwd,root=null;
 for(;;){
  const entry=path.join(dir,'.git');let st;try{st=fs.lstatSync(entry);}catch(e){if(e.code!=='ENOENT')throw Error('Git 项目目录无法核对，请先检查项目设置范围');}
  if(st){
   if(st.isDirectory()&&!st.isSymbolicLink())root=dir;
   else if(st.isFile()&&!st.isSymbolicLink()){
    const marker=readMarker(entry),match=marker.match(/^gitdir: ([^\r\n]+)$/);if(!match)throw Error('Git 工作树目录记录无法核对，请先检查项目设置范围');
    const gitDir=path.resolve(dir,match[1]),commonFile=path.join(gitDir,'commondir');
    if(fs.existsSync(commonFile)){
     const common=path.resolve(gitDir,readMarker(commonFile));
     if(path.basename(common)!=='.git')throw Error('Git 主工作树设置目录无法核对，请先检查项目设置范围');
     root=path.dirname(common);
    }else root=dir;
   }else throw Error('Git 项目目录是链接或类型异常，请先检查项目设置范围');
   break;
  }
  const parent=path.dirname(dir);if(parent===dir)break;dir=parent;
 }
 if(root&&resolved(root)!==resolved(os.homedir())){
  const uid=process.geteuid?.()??process.getuid?.();
  let owned=true;for(const file of [root,path.join(root,'.git'),path.join(root,'.claude')]){try{const st=file===root?fs.statSync(file):fs.lstatSync(file);if(uid!==undefined&&st.uid!==uid)owned=false;}catch(e){if(e.code!=='ENOENT')owned=false;else if(file!==path.join(root,'.claude'))owned=false;}}
  if(owned)files.add(path.join(root,'.claude','settings.local.json'));
 }
 return [...files];
}
function inspect(c,project=process.cwd()){
 const report={passed:true,mode:managed(c)?'subscription-oauth':'explicit-unmanaged',authSourcePinned:managed(c),keychainNamespacePinned:managed(c),projectFilesShared:true,inspectedSettings:[],shared:[],findings:[],accountCredentialsRead:false};
 const check=(file,fn)=>{try{fn();}catch(e){report.passed=false;report.findings.push({severity:'blocked',label:'设置需要检查',message:e.message,path:file});}};
 if(!managed(c))return report;
 if(typeof project!=='string'||!path.isAbsolute(project))throw Error('请选择本机绝对项目目录');
 for(const name of ['settings.json','settings.local.json','.claude.json'])check(path.join(c.configDir,name),()=>readSettings(c,path.join(c.configDir,name),report));
 const ownedRoots=[c.configDir,path.join(cfg.envDir(c.name),'vscode','user-data'),path.join(cfg.envDir(c.name),'login-browser','profile')];
 const stateDirs=[['projects','file-history','memory','cache','todos','tasks','plans','session-env','plugins'],['User','User/workspaceStorage','User/globalStorage','Local Storage','Session Storage','Cache','Code Cache'],['storage','storage/default','cache2']];
 const observed=new Set();let entriesChecked=0;
 const shared='当前环境的会话或缓存资料是链接或归属异常，可能与其他环境共用，请先检查';
 // Claude Code's FileHistory hard-links backups into a resumed session. A file with
 // several names is accepted only when every one of its names is found inside this
 // environment's walked state directories (nlink counts all names on the volume).
 const stateStat=(file,{linked=false}={})=>{let st;try{st=fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')return null;throw Error('无法读取当前环境的会话或缓存资料');}if(st.isSymbolicLink()||(st.isFile()&&st.nlink!==1&&!linked)||(process.getuid&&st.uid!==require('./platform/posix.cjs').uid()))throw Error(shared);return st;};
 const links=new Map();
 const checkState=(file)=>check(file,()=>stateStat(file));
 const walkState=(file)=>{
  const st=stateStat(file,{linked:true});if(!st)return;
  const key=st.dev+':'+st.ino;
  if(st.isFile()&&st.nlink>1){const seen=links.get(key)||{nlink:st.nlink,names:new Set(),file};seen.names.add(file);links.set(key,seen);}
  if(observed.has(key))return;observed.add(key);
  if(++entriesChecked>30000)throw Error('会话与缓存资料超过 30000 项，无法完成有界隔离检查；请先备份并整理当前环境资料');
  if(st.isDirectory())for(const name of fs.readdirSync(file))walkState(path.join(file,name));
 };
 for(let i=0;i<ownedRoots.length;i++){
  const root=ownedRoots[i];let rootSafe=true;try{stateStat(root);}catch{rootSafe=false;checkState(root);}if(!rootSafe)continue;
  for(const relative of stateDirs[i])check(path.join(root,relative),()=>walkState(path.join(root,relative)));
 }
 for(const seen of links.values())check(seen.file,()=>{let now;try{now=fs.lstatSync(seen.file).nlink;}catch{now=-1;}if(seen.names.size!==seen.nlink||now!==seen.nlink)throw Error(shared);});
 for(const name of ['history.jsonl','stats-cache.json'])checkState(path.join(c.configDir,name));
 report.stateMetadataEntriesChecked=entriesChecked;

 const parents=[];let current=path.resolve(project);
 if(fs.existsSync(current)&&!fs.statSync(current).isDirectory())current=path.dirname(current);
 const cwd=current;
 for(;;){parents.unshift(current);const parent=path.dirname(current);if(parent===current)break;current=parent;}
 const seen=new Set(report.inspectedSettings);let projectFiles=[];
 check(cwd,()=>{projectFiles=projectSettingsFiles(cwd);});
 for(const file of projectFiles){
  const dir=path.dirname(file);
  if(fs.existsSync(dir)&&fs.lstatSync(dir).isSymbolicLink()){check(dir,()=>{throw Error('项目的 Claude 设置目录是链接，可能共用其他环境资料；请先检查');});continue;}
  if(!seen.has(file)){check(file,()=>readSettings(c,file,report));seen.add(file);}
 }
 for(const root of parents)for(const name of ['CLAUDE.md','CLAUDE.local.md'])if(fs.existsSync(path.join(root,name)))report.shared.push({kind:'project-instructions',path:path.join(root,name),review:'shared-project-files'});
 for(const [name,kind]of [['.mcp.json','mcp'],['.vscode','workspace-files']])if(fs.existsSync(path.join(cwd,name)))report.shared.push({kind,path:path.join(cwd,name),review:kind==='mcp'?'external-tool-credentials-not-inspected':'shared-project-files'});
 const managedDir='/Library/Application Support/ClaudeCode';
 check(managedDir,()=>{let st;try{st=fs.lstatSync(managedDir);}catch(e){if(e.code==='ENOENT')return;throw Error('无法读取系统 Claude 设置目录');}if(st.isSymbolicLink()||!st.isDirectory())throw Error('系统 Claude 设置目录是链接或类型异常，请先检查');});
 check(path.join(managedDir,'managed-settings.json'),()=>readSettings(c,path.join(managedDir,'managed-settings.json'),report));
 const fragments=path.join(managedDir,'managed-settings.d');
 if(fs.existsSync(fragments))check(fragments,()=>{if(fs.lstatSync(fragments).isSymbolicLink())throw Error('系统 Claude 设置目录是链接，请先检查');const names=fs.readdirSync(fragments).filter(n=>n.endsWith('.json'));if(names.length>128)throw Error('系统 Claude 设置文件过多，请先检查');for(const name of names)check(path.join(fragments,name),()=>readSettings(c,path.join(fragments,name),report));});
 for(const item of report.shared)report.findings.push({severity:'info',label:item.kind==='mcp'?'外部工具凭据未核对':item.kind==='organization-restriction'?'沿用组织登录限制':'项目资料会共享',message:item.kind==='mcp'?'MCP 服务可能另有自己的登录，不会因切换 Claude 环境自动更换。':'不同环境打开同一项目时，仍会读取这里的文件或设置。',path:item.path});
 return report;
}
function assertSettings(c,project){const report=inspect(c,project);if(!report.passed)throw Error(report.findings.find(f=>f.severity==='blocked').message);return report;}
function assertArguments(c,args){
 if(!managed(c))return;
 const report={inspectedSettings:[],shared:[]};
 for(let i=0;i<args.length;i++){
  const arg=args[i];if(arg==='--')break;
  if(/^--(?:config-dir|securestorage-config-dir)(?:=|$)/.test(arg))throw Error('受管 Claude 不接受登录资料目录覆盖，请使用当前环境');
  if(arg==='--settings'||arg.startsWith('--settings=')){
   const value=arg==='--settings'?args[++i]:arg.slice('--settings='.length);
   if(typeof value!=='string'||!value)throw Error('临时 Claude 设置缺少内容');
   if(value.trim().startsWith('{')){let parsed;try{parsed=JSON.parse(value);}catch{throw Error('临时 Claude 设置无法解析');}settingsValue(c,parsed,'临时启动设置',report);}
   else {const file=path.resolve(value);if(!fs.existsSync(file))throw Error('临时 Claude 设置文件不存在，请先检查');readSettings(c,file,report);}
  }
 }
}
module.exports={environment,controlled,assertEnvironmentVariables,assertSettings,assertArguments,inspect,audit:inspect};
