'use strict';
// Register persistent, subscription-scoped hooks. Never reload a live client here.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process'),YAML=require('./dependencies.cjs')('yaml');
const cfg=require('./config.cjs'),clients=require('./proxy-clients.cjs'),deploy=require('./deploy.cjs');
const marker='// CC Care owned subscription hook';
function safe(value){return typeof value==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(value);}
function regular(file){if(!fs.existsSync(file))return;const st=fs.lstatSync(file);if(st.isSymbolicLink()||!st.isFile())throw Error('接入配置文件类型异常，已停止');}
function within(file,directory){if(!file.startsWith(directory+path.sep))throw Error('接入文件超出所选 Clash 目录');for(let parent=path.dirname(file);parent!==path.dirname(directory);parent=path.dirname(parent)){if(fs.existsSync(parent)&&fs.lstatSync(parent).isSymbolicLink())throw Error('接入文件目录发生变化，请重新检查');}}
function document(file){regular(file);const text=fs.readFileSync(file,'utf8'),doc=YAML.parseDocument(text);if(doc.errors.length)throw Error('Clash 接入记录无法读取，请先在客户端检查订阅');return {text,doc,value:doc.toJS()};}
function clientRunning(row,read=()=>cp.execFileSync('/bin/ps',['-axo','command='],{encoding:'utf8',timeout:3000,maxBuffer:8*1024*1024})) {
 if(!row.appPath)throw Error('无法确认 Clash 的安装位置，请重新检查软件');
 let text;try{text=read();}catch{throw Error('无法确认 Clash 是否已经退出，请完全退出客户端后重试');}
 const base=row.appPath+'/Contents/MacOS/';
 return text.split('\n').some(l=>l.startsWith(base)&&!/^verge-mihomo(?:-alpha)?(?: |$)/.test(l.slice(base.length)));
}
function build(input,rows=clients.discover()) {
 // hookName: a non-environment owner (app routing) gets its own hook identity and label.
 const hook=input.hookName===undefined?null:String(input.hookName);if(hook!==null&&!/^[a-z][a-z0-9-]{1,31}$/.test(hook))throw Error('接入名称无效');
 if(hook===null)cfg.name(input.env);if(!['verge','party'].includes(input.proxyClient))throw Error('请先选择正在使用的 Clash 客户端');
 const row=rows.find(r=>r.id===input.proxyClient);if(!row)throw Error('没有找到所选 Clash，请重新检查软件');
 if(row.id==='party'&&!['mihomo','mihomo-alpha'].includes(row.coreKind))throw Error('Clash Party Smart 内核尚未验收，请改用 Mihomo 内核');
 const existing=hook===null?path.join(cfg.envDir(input.env),'managed.json'):'';
 let script=input.script||'';
 if(!script&&existing&&fs.existsSync(existing)){const c=cfg.load(input.env);if(c.proxyClient===row.id&&c.proxyClientBinding)script=c.proxyClientBinding.scriptPath;}
 const validDirs=(row.directories||[]).filter(dir=>fs.existsSync(path.join(dir,row.id==='party'?'profile.yaml':'profiles.yaml')));
 if(validDirs.length!==1)throw Error('无法唯一确认 Clash 的订阅目录，请在高级选项检查安装位置');
 const directory=validDirs[0];if(fs.lstatSync(directory).isSymbolicLink())throw Error('Clash 订阅目录不能是符号链接');
 const profileFile=path.join(directory,row.id==='party'?'profile.yaml':'profiles.yaml'),profile=document(profileFile),items=profile.value?.items;
 if(!safe(profile.value?.current)||!Array.isArray(items))throw Error('请先在所选 Clash 导入并启用一个订阅，再检查接入配置');
 const index=items.findIndex(i=>(i?.id||i?.uid)===profile.value.current);
 if(index<0||items.filter(i=>(i?.id||i?.uid)===profile.value.current).length!==1)throw Error('当前 Clash 订阅记录不唯一，已停止');
 const current=items[index],checks=new Map([[profileFile,cfg.hash(profile.text)]]),operations=[];
 const scriptBase=path.join(directory,row.id==='party'?'override':'profiles');
 if(fs.existsSync(scriptBase)&&fs.lstatSync(scriptBase).isSymbolicLink())throw Error('Clash 脚本目录不能是符号链接');
 const identity='cccare_'+crypto.createHash('sha256').update((hook===null?input.env:'@'+hook)+'\0'+profile.value.current).digest('hex').slice(0,16),scriptFile=path.join(scriptBase,identity+'.js');
 let mode='reuse',text='function main(config) { return config; }\n';
 if(script){clients.bind(row.id,script,[row]);regular(script);checks.set(script,cfg.hash(fs.readFileSync(script)));}
 else if(row.id==='verge') {
  if(!['local','remote'].includes(current.type))throw Error('请先在 Clash Verge 选择一个普通订阅');
  const linked=current.option?.script;
  if(linked){
   if(!safe(linked))throw Error('Clash Verge 扩展脚本记录异常，已停止');
   const found=items.filter(x=>x?.uid===linked&&x.type==='script');
   if(found.length!==1||typeof found[0].file!=='string'||path.basename(found[0].file)!==found[0].file||!found[0].file.endsWith('.js'))throw Error('Clash Verge 扩展脚本关联损坏，请先在客户端修复');
   const candidate=path.join(scriptBase,found[0].file);regular(candidate);const original=fs.readFileSync(candidate,'utf8');checks.set(candidate,cfg.hash(original));
   // The global Script already runs upstream; do not execute its code twice.
   if(linked!=='Script')text=original;
   if(linked!=='Script'&&items.filter(x=>x.option?.script===linked).length===1)script=candidate;
  }
  if(!script){
   if(items.some(x=>x?.uid===identity)||fs.existsSync(scriptFile))throw Error('已有同名接入文件，请先检查归属；不会覆盖');
   script=scriptFile;mode='create-verge';
   profile.doc.addIn(['items'],{uid:identity,type:'script',name:'CC Care · '+(input.hookLabel||input.env),file:identity+'.js',updated:Math.floor(Date.now()/1000)});
   profile.doc.setIn(['items',index,'option','script'],identity);
   operations.push(deploy.target(script,marker+'\n'+text,'file'),deploy.target(profileFile,profile.doc.toString(),'client-registration'));
  }
 }else {
  const overrideFile=path.join(directory,'override.yaml'),overrides=document(overrideFile);checks.set(overrideFile,cfg.hash(overrides.text));
  if(!Array.isArray(overrides.value?.items)||current.override!==undefined&&!Array.isArray(current.override))throw Error('Clash Party 覆写记录格式异常，已停止');
  const found=overrides.value.items.filter(i=>i?.id===identity);
  if(found.length){
   if(found.length!==1||found[0].type!=='local'||found[0].ext!=='js'||found[0].global===true)throw Error('已有同名接入记录，请先检查归属');
   regular(scriptFile);text=fs.readFileSync(scriptFile,'utf8');if(!text.startsWith(marker+'\n'))throw Error('接入文件归属无法确认，已停止');
   if(!current.override?.includes(identity))throw Error('CC Care 接入记录已被取消关联，请先核对；不会自动重新启用');
   script=scriptFile;checks.set(script,cfg.hash(text));
  }else {
   if(fs.existsSync(scriptFile))throw Error('已有同名接入文件，请先检查归属；不会覆盖');
   script=scriptFile;mode='create-party';
   // Party runs globals first, then the subscription's list. Append after existing ISP hooks.
   overrides.doc.addIn(['items'],{id:identity,name:'CC Care · '+(input.hookLabel||input.env),type:'local',ext:'js',global:false,updated:Date.now()});
   profile.doc.setIn(['items',index,'override'],[...(current.override||[]),identity]);
   operations.push(deploy.target(script,marker+'\n'+text,'file'),deploy.target(overrideFile,overrides.doc.toString(),'client-registration'),deploy.target(profileFile,profile.doc.toString(),'client-registration'));
  }
 }
 if(!operations.length){clients.bind(row.id,script,[row]);checks.set(script,cfg.hash(fs.readFileSync(script)));}
 for(const linked of clients.associations(row.id,[directory]))if(require('./legacy-guard-audit.cjs').inspectFile(linked.path).requiresManualMigration)throw Error('发现旧 Claude Guard 接入配置，请先备份并迁移旧入口及 DNS，再设置 CC Care');
 const content=operations.find(o=>o.path===script)?.after||fs.readFileSync(script,'utf8');new (require('node:vm').Script)(content);if(!/\bfunction\s+main\s*\(/.test(content))throw Error('扩展脚本没有 main 函数，请在高级选项核对');
 for(const op of operations)if(op.kind==='client-registration')op.clientAppPath=row.appPath;
 return {schema:1,environment:input.env,proxyClient:row.id,directory,profileId:profile.value.current,script,mode,operations,checks:[...checks].map(([file,hash])=>({file,hash})),requiresClientRestart:operations.some(o=>o.kind==='client-registration'),requiresClashReload:true,routeReady:false};
}
function summary(p){return {id:p.id,environment:p.environment,proxyClient:p.proxyClient,script:p.script,scriptPreview:p.scriptPreview||null,mode:p.mode,verified:p.operations.length===0,requiresClientRestart:p.requiresClientRestart,requiresClashReload:true,routeReady:false,changes:p.operations.map(o=>({path:o.path,kind:o.kind,action:o.before===null?'create':'update'})),message:p.mode==='create-party'?'将为当前订阅添加 CC Care 配置，原有设置保留。':p.mode==='create-verge'?'将为当前订阅准备扩展脚本，不需要你写代码。':'已核对当前订阅的接入位置，原有内容保留；后续只追加 CC Care 配置。'};}
function plan(input,deps={}) {
 const p=build(input,(deps.discover||clients.discover)());p.id=Date.now()+'-'+crypto.randomBytes(4).toString('hex');
 const op=p.operations.find(o=>o.path===p.script),before=op?op.before:fs.readFileSync(p.script,'utf8'),after=op?op.after:before;
 p.scriptPreview=require('./script-preview.cjs').create(p.environment,{script:p.script,before,after,stage:'connection'});
 cfg.writeJSON(path.join(cfg.envDir(p.environment),'clash-setup-plans',p.id+'.json'),p);return summary(p);
}
function apply(env,id,deps={}) {
 cfg.name(env);if(!/^\d+-[a-f0-9]{8}$/.test(id||''))throw Error('请先检查并预览接入配置');
 const p=cfg.readJSON(path.join(cfg.envDir(env),'clash-setup-plans',id+'.json'));if(p.environment!==env)throw Error('接入预览不属于当前配置');
 const row=(deps.discover||clients.discover)().find(r=>r.id===p.proxyClient);
 if(!row||!row.directories.includes(p.directory))throw Error('Clash 安装目录已改变，请重新检查接入配置');
 if(row.id==='party'&&!['mihomo','mihomo-alpha'].includes(row.coreKind))throw Error('Clash Party Smart 内核尚未验收');
 for(const file of [...p.checks.map(c=>c.file),...p.operations.map(o=>o.path)])within(file,p.directory);
 for(const c of p.checks){regular(c.file);if(!fs.existsSync(c.file)||cfg.hash(fs.readFileSync(c.file))!==c.hash)throw Error('接入预览后文件已改变，请重新检查；没有覆盖新改动');}
 if(p.requiresClientRestart&&(deps.clientRunning||clientRunning)(row))throw Error('首次关联接入配置前，请从菜单栏完全退出所选 Clash，再点击应用。只关窗口不算退出；应用后重新打开客户端');
 if(fs.existsSync(path.join(cfg.envDir(env),'managed.json'))&&p.operations.length){const c=cfg.load(env);require('./vscode.cjs').ensureStopped(c);require('./browser.cjs').ensureStopped(c);if(deploy.serviceLoaded(env))throw Error('请先停止 CC Care 后台保护，再修改接入关联');}
 const snapshot=p.operations.length?(deps.snapshot||require('./client-snapshot.cjs').create)(p.proxyClient,{rows:[row]}):null;
 const result=p.operations.length?deploy.apply({schema:1,environment:env,operations:p.operations,clientSnapshot:snapshot?.id}):{changed:false};
 clients.bind(p.proxyClient,p.script,[row]);
 return {...summary(p),...result,...(snapshot?{clientSnapshot:snapshot.id}:{}),verified:true,routeReady:false,requiresClientReopen:p.requiresClientRestart};
}
function assertRegistrationClientsClosed(operations) {
 for(const appPath of new Set(operations.filter(o=>o.kind==='client-registration').map(o=>o.clientAppPath))){
  if(!appPath||!path.isAbsolute(appPath))throw Error('接入恢复记录缺少客户端归属，请先人工核对');
  if(fs.existsSync(appPath)&&clientRunning({appPath}))throw Error('恢复接入关联前，请先从菜单栏完全退出所选 Clash；恢复后重新打开客户端');
 }
}
module.exports={build,plan,apply,clientRunning,summary,assertRegistrationClientsClosed};
