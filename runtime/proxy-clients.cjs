'use strict';
// Read-only adapters. App-owned settings and subscriptions are never rewritten.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process'),YAML=require('./dependencies.cjs')('yaml');
const IDS=['verge','party'];
function id(value){const v=value||'verge';if(!IDS.includes(v))throw Error('Choose Clash Verge or Clash Party');return v;}
function yaml(file){if(fs.lstatSync(file).isSymbolicLink())throw Error('Client configuration cannot be a symbolic link');return YAML.parse(fs.readFileSync(file,'utf8'))||{};}
function safeId(v){return typeof v==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(v);}
function scriptFile(base,file){if(typeof file!=='string'||path.basename(file)!==file||!file.endsWith('.js'))return null;const target=path.join(base,file);try{if(!fs.lstatSync(target).isFile()||fs.lstatSync(target).isSymbolicLink()||path.dirname(fs.realpathSync(target))!==fs.realpathSync(base))return null;return target;}catch{return null;}}
function associations(client,directories){const out=[];for(const dir of directories)try{
 if(client==='verge'){
  const source=path.join(dir,'profiles.yaml'),v=yaml(source),items=v.items||[];const current=items.filter(i=>i?.uid===v.current&&['local','remote'].includes(i.type));if(current.length!==1||!safeId(current[0].option?.script))continue;
  const scripts=items.filter(i=>i?.uid===current[0].option.script&&i.type==='script');if(scripts.length!==1)continue;const file=scriptFile(path.join(dir,'profiles'),scripts[0].file);if(file)out.push({path:file,source,directory:dir,profileId:v.current,scriptId:scripts[0].uid,scope:'profile'});
 }else{
  const source=path.join(dir,'profile.yaml'),profiles=yaml(source),overrides=yaml(path.join(dir,'override.yaml'));const current=profiles.items?.filter(i=>i?.id===profiles.current);if(!safeId(profiles.current)||current?.length!==1)continue;
  const selected=current[0].override||[];if(!Array.isArray(selected))continue;
  for(const item of overrides.items||[])if(safeId(item?.id)&&item.ext==='js'&&(item.global===true||selected.includes(item.id))){const file=scriptFile(path.join(dir,'override'),item.id+'.js');if(file)out.push({path:file,source,directory:dir,profileId:profiles.current,scriptId:item.id,scope:item.global===true?'global':'profile'});}
 }
 }catch{}return out;}
function association(client,dirs){const a=associations(client,dirs);return a.length===1?{state:'linked',...a[0]}:{state:a.length?'ambiguous':'unknown',path:'',source:'',candidates:a};}
function socketsFor(client,uid=process.getuid?.()){const candidates=client==='verge'?[`/var/run/clash-verge-service/users/${uid}/verge-mihomo.sock`,'/tmp/verge/verge-mihomo.sock']:['/tmp/mihomo-party.sock','/tmp/mihomo-party-admin.sock',`/tmp/mihomo-party-${uid}.sock`,...fs.readdirSync('/tmp').filter(n=>new RegExp(`^mihomo-party-${uid}-[0-9]+\\.sock$`).test(n)).map(n=>path.join('/tmp',n))];return candidates.filter(f=>{try{return fs.statSync(f).isSocket();}catch{return false;}});}
function discover(options={}){
 const userHome=options.home||os.homedir(),support=path.join(userHome,'Library','Application Support'),apps=options.applications||['/Applications',path.join(userHome,'Applications')];
 return IDS.map(client=>{
  const title=client==='verge'?'Clash Verge':'Clash Party',appPath=apps.map(d=>path.join(d,title+'.app')).find(fs.existsSync)||'';
  const names=client==='verge'?['io.github.clash-verge-rev.clash-verge-rev','io.github.clash-verge-rev.clash-verge','io.github.clash-verge.clash-verge']:['mihomo-party','clash-party'];
  const directories=names.map(n=>path.join(support,n)).filter(fs.existsSync);if(client==='party'&&appPath){const portable=path.join(appPath,'Contents','MacOS','data');if(fs.existsSync(path.join(appPath,'Contents','MacOS','PORTABLE'))&&fs.existsSync(portable))directories.push(portable);}
  let coreKind=client==='verge'?'mihomo':null,runtimeConfigFile='';const configs=[];
  for(const dir of directories){if(client==='party')try{const app=yaml(path.join(dir,'config.yaml')),p=yaml(path.join(dir,'profile.yaml'));coreKind=app.core||'mihomo';runtimeConfigFile=path.join(dir,'work',...(app.diffWorkDir&&safeId(p.current)?[p.current]:[]),'config.yaml');}catch{}
   for(const n of client==='verge'?['clash-verge.yaml','clash-meta.yaml','verge.yaml','profiles.yaml']:['mihomo.yaml',path.relative(dir,runtimeConfigFile)]){if(!n)continue;const file=path.join(dir,n);if(!fs.existsSync(file))continue;try{const v=yaml(file);configs.push({path:file,controllerURL:normalizeController(v['external-controller']),controller:typeof v['external-controller']==='string'?v['external-controller']:null,socket:typeof v['external-controller-unix']==='string'?v['external-controller-unix']:null,secretPresent:Boolean(v.secret),mixedPort:v['mixed-port']||null,tun:v.tun?.enable??null});if(client==='verge'&&n==='clash-verge.yaml')runtimeConfigFile=file;}catch{configs.push({path:file,error:'unreadable-or-invalid-yaml'});}}
  }
  const corePath=appPath?path.join(appPath,'Contents',client==='verge'?'MacOS':'Resources/sidecar',client==='verge'?'verge-mihomo':coreKind||'mihomo'):'';let coreVersion=null;
  if(corePath&&fs.existsSync(corePath)&&['mihomo','mihomo-alpha'].includes(coreKind))try{coreVersion=cp.execFileSync(corePath,['-v'],{timeout:2000,encoding:'utf8'}).split('\n')[0];}catch{}
  const scripts=directories.flatMap(d=>{const base=path.join(d,client==='verge'?'profiles':'override');try{return fs.readdirSync(base).map(n=>scriptFile(base,n)).filter(Boolean);}catch{return [];}});
  return {id:client,title,installed:Boolean(appPath),appPath,directories,configs,sockets:socketsFor(client,options.uid),scriptAssociation:association(client,directories),scripts,coreVersion,coreKind,corePath,runtimeConfigFile,runtimeConfigSource:client==='verge'?'client-generated-and-live-inbound':'generated-core-work-file'};
 });
}
function validateBinding(c){if(c.proxyClient!==undefined)id(c.proxyClient);const b=c.proxyClientBinding;if(!b)return;if(!c.proxyClient||!path.isAbsolute(b.directory||'')||!safeId(b.profileId)||!path.isAbsolute(b.scriptPath||''))throw Error('Invalid proxy client binding');}
function assertOwnedScope(client,association) {
 if(client!=='party'||association.scope!=='global'||!/^cccare_[a-f0-9]{16}\.js$/.test(path.basename(association.path)))return;
 const text=fs.readFileSync(association.path,'utf8');
 if(text.startsWith('// CC Care owned subscription hook\n'))throw Error('CC Care 覆写被改成了“全局启用”。请只关闭这份 CC Care 覆写的全局开关，保留当前订阅的关联，再重新检查。全局开关不是重载；不要改动原有 ISP 覆写');
}
function bind(client,script,rows=discover()){client=id(client);if(!script||!path.isAbsolute(script))throw Error('Choose the linked client script');const row=rows.find(r=>r.id===client);const a=associations(client,row?.directories||[]).filter(a=>a.path===script);if(a.length!==1)throw Error('所选脚本尚未关联到当前订阅，请先在所选 Clash 客户端关联覆写');assertOwnedScope(client,a[0]);if(client==='party'&&!['mihomo','mihomo-alpha'].includes(row.coreKind))throw Error('Clash Party Smart 内核尚未验收，请改用 Mihomo 内核');return {directory:a[0].directory,profileId:a[0].profileId,scriptPath:a[0].path};}
function bindingState(c){validateBinding(c);if(!c.proxyClientBinding)return null;const b=c.proxyClientBinding,a=associations(id(c.proxyClient),[b.directory]).filter(a=>a.profileId===b.profileId&&a.path===b.scriptPath);if(a.length!==1)throw Error('所选 Clash 的订阅或覆写关联已改变，请重新检查配置');assertOwnedScope(c.proxyClient,a[0]);let runtimeConfigFile,coreKind='mihomo';if(c.proxyClient==='party'){const app=yaml(path.join(b.directory,'config.yaml'));coreKind=app.core||'mihomo';if(!['mihomo','mihomo-alpha'].includes(coreKind))throw Error('Clash Party Smart 内核尚未验收');runtimeConfigFile=path.join(b.directory,'work',...(app.diffWorkDir?[b.profileId]:[]),'config.yaml');}else runtimeConfigFile=path.join(b.directory,'clash-verge.yaml');return {runtimeConfigFile,coreKind};}
function normalizeController(v){if(typeof v!=='string'||!v)return null;try{const u=new URL(v.includes('://')?v:'http://'+v);if(u.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(u.hostname)||u.username||u.password||u.pathname!=='/'||u.search||u.hash)return null;return u.href;}catch{return null;}}
function coreProcesses(c,state,readProcesses){
 const work=path.dirname(state.runtimeConfigFile), client=id(c.proxyClient);
 const apps=['/Applications',path.join(os.homedir(),'Applications')].map(d=>path.join(d,client==='party'?'Clash Party.app/Contents/Resources/sidecar/'+state.coreKind:'Clash Verge.app/Contents/MacOS/verge-mihomo'));
 if(client==='verge')apps.push('/Library/Application Support/clash-verge-service/cores/verge-mihomo');
 let text;try{text=(readProcesses||(()=>cp.execFileSync('/bin/ps',['-axo','command='],{encoding:'utf8',timeout:2000,maxBuffer:8*1024*1024})))();}catch{throw Error('无法确认所选 Clash 的后台进程');}
 const knownVergeDirs=['io.github.clash-verge-rev.clash-verge-rev','io.github.clash-verge-rev.clash-verge','io.github.clash-verge.clash-verge'].map(n=>path.join(os.homedir(),'Library','Application Support',n));
 const helperWork=`/Library/Application Support/clash-verge-service/users/${process.getuid?.()}/runtime`;
 const works=[work,...(client==='verge'&&knownVergeDirs.includes(c.proxyClientBinding?.directory)?[helperWork]:[])];
 return text.split('\n').filter(line=>apps.some(app=>line.startsWith(app+' '))&&works.some(d=>line.includes(' -d '+d+' ')||line.endsWith(' -d '+d))).filter(command=>{const f=command.match(/ -f (.*?)(?= -|$)/)?.[1];return !f||f===state.runtimeConfigFile||(client==='verge'&&knownVergeDirs.includes(c.proxyClientBinding?.directory)&&f===path.join(helperWork,'config.yaml'));}).map(command=>({command,socket:command.match(/ -(?:ext-ctl-unix|ext-ctl-pipe) ([^ ]+)/)?.[1]||null}));
}
function endpoint(c,deps={}){if(c.engine){require('./private-engine.cjs').inspect(c);return c.controller;}if(!c.proxyClientBinding)return c.controller;const state=bindingState(c),v=yaml(state.runtimeConfigFile),ctl=c.controller,processes=(deps.processes||coreProcesses)(c,state);
 if(processes.length!==1)throw Error('无法唯一确认所选 Clash 的运行内核，请关闭重复实例');
 if(ctl.url){const wanted=normalizeController(ctl.url),actual=normalizeController(v['external-controller']);if(!wanted||wanted!==actual)throw Error('控制接口不属于所选客户端的最终配置');return ctl;}
 const socket=processes[0].socket||v['external-controller-unix'];
 if(!socket||!path.isAbsolute(socket))throw Error('所选 Clash 没有可验证的本机控制接口');
 try{if(!fs.statSync(socket).isSocket())throw Error();}catch{throw Error('所选 Clash 控制接口不可用，请重新读取客户端');}
 // PID-derived Party sockets can change on restart, while the bound work directory stays stable.
 return {...ctl,socketPath:socket};
}
function enforce(c,liveConfigs,deps={}){if(c.engine){const pe=require('./private-engine.cjs');const expected=pe.enforce(c,liveConfigs,deps);require('./provider-nodes.cjs').enforce(c,expected);return;}const state=bindingState(c);if(!state)return;endpoint(c,deps);if(c.networkPolicy&&c.networkPolicy.runtimeConfigFile!==state.runtimeConfigFile)throw Error('网络策略不属于当前绑定客户端的最终配置');const v=yaml(state.runtimeConfigFile),name=`cac-${c.name}`,wanted={type:'mixed',listen:'127.0.0.1',port:Number(new URL(c.upstream).port),udp:false,proxy:c.routeRoot||c.expectedNode};if(v['proxy-groups']?.some(g=>g?.name==='claude-guard-exit')||v.listeners?.some(l=>l?.name==='claude-guard-upstream')||JSON.stringify(v.dns||{}).includes('claude-guard-exit'))throw Error('最终运行配置仍包含旧 Claude Guard 分组、入口或 DNS 引用，请先迁移并重载；不会自动删除配置');const list=v.listeners?.filter(x=>x?.name===name);if(list?.length!==1||Object.entries(wanted).some(([k,x])=>list[0][k]!==x))throw Error('最终运行配置缺少专用入口或入口已改变，请在所选 Clash 重载');require('./provider-nodes.cjs').enforce(c,v);if(String(v.mode).toLowerCase()!=='rule')throw Error('最终运行配置必须使用规则模式');require('./network-policy.cjs').enforcePolicy(c,v);if(v['mixed-port']&&liveConfigs['mixed-port']&&v['mixed-port']!==liveConfigs['mixed-port'])throw Error('控制接口与最终运行配置不一致');}
module.exports={id,discover,associations,association,bind,validateBinding,bindingState,normalizeController,coreProcesses,endpoint,enforce};
