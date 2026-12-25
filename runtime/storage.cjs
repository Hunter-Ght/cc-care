'use strict';
// Read-only discovery includes installations predating this module. Never infer
// that a directory is disposable merely from its age or from its display name.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const cfg=require('./config.cjs'),io=require('./local-data-fs.cjs');
const titles={plugin:'专用插件副本',desktop:'桌面运行快照',runtime:'后台运行快照',download:'程序安装缓存',backup:'资料备份',incident:'旧故障备份',cache:'浏览器缓存（默认保留）',history:'放弃旧程序回退',discard:'上次清理未完成的文件',other:'待核实的旧文件'};
const exists=p=>fs.existsSync(p);
const UNDO='已保留的部署、回退或准备记录',DEPENDENCY='保留插件需要的运行文件';
// Program kinds that a successful preparation may remove on its own once the
// usual checks prove them unused. Downloads, backups, caches and old incident
// copies always stay the user's choice.
const AUTO_KINDS=['plugin','desktop','runtime','discard'];
function names(p){io.safe(p);if(!exists(p))return [];const st=fs.lstatSync(p);if(!st.isDirectory())throw Error('存储目录类型异常');const list=fs.readdirSync(p).sort();if(list.length>4096)throw Error('存储目录项目过多，请先检查');return list;}
function json(file,max=8*1024*1024){io.safe(file);const st=fs.lstatSync(file);if(!st.isFile()||st.size>max||(require('./platform/posix.cjs').mode(st)&0o022))throw Error('无法安全读取存储归属记录');return JSON.parse(fs.readFileSync(file,'utf8'));}
function text(file,max=1024*1024){io.safe(file);const st=fs.lstatSync(file);if(!st.isFile()||st.size>max||(require('./platform/posix.cjs').mode(st)&0o022))throw Error('无法安全读取启动记录');return fs.readFileSync(file,'utf8');}
function metadata(root,{measureOnly=false}={}){
 io.safe(root);const initial=fs.lstatSync(root),rows=[],privateRoot=(require('./platform/posix.cjs').mode(initial)&0o077)===0;let bytes=0,files=0;
 function walk(p){const s=fs.lstatSync(p);if(rows.length>=60000)throw Error('目录超过本次扫描上限');
  if(s.uid!==require('./platform/posix.cjs').uid()||s.dev!==initial.dev||(!s.isDirectory()&&!s.isFile()&&!s.isSymbolicLink())||!measureOnly&&((require('./platform/posix.cjs').mode(s)&0o022)&&!privateRoot||s.isFile()&&s.nlink!==1))throw Error('目录归属、权限或链接无法核实');
  if(s.isSymbolicLink()){
   const link=fs.readlinkSync(p),resolved=fs.realpathSync(p),relative=path.relative(root,resolved);
   if(!measureOnly&&(path.isAbsolute(link)||relative.startsWith('..')||path.isAbsolute(relative)))throw Error('目录包含外部链接');
   rows.push([path.relative(root,p),s.dev,s.ino,s.mode,s.size,s.mtimeMs,s.ctimeMs,link]);bytes+=s.size;files++;return;
  }
  if(rows.length>=60000)throw Error('目录超过本次扫描上限');
  rows.push([path.relative(root,p),s.dev,s.ino,s.mode,s.nlink,s.size,s.mtimeMs,s.ctimeMs]);
  if(rows.length%250===0 && process.env.CAC_DATA_PROGRESS==='1')process.stderr.write(JSON.stringify({type:'data-progress',entries:rows.length})+'\n');
  if(s.isDirectory())for(const n of fs.readdirSync(p).sort())walk(path.join(p,n));else{bytes+=s.size;files++;}
 }walk(root);return {digest:cfg.hash(JSON.stringify(rows)),bytes,files};
}
function resolvedReferences(value){
 const resolved=[];let count=0;
 function visit(v,depth=0){if(depth>32||++count>50000)throw Error('引用记录超过检查上限');
  if(typeof v==='string'){
   if(v.startsWith('/')&&!v.includes('\n'))try{resolved.push(fs.realpathSync(v));}catch{}
   if(depth<4&&(v.startsWith('{')||v.startsWith('[')))try{visit(JSON.parse(v),depth+1);}catch{}
  }else if(v&&typeof v==='object')for(const child of Object.values(v))visit(child,depth+1);
 }visit(value);return resolved;
}
// Only the recent part of a history can still restore a working program. One
// setup run writes several records, each owning some files (plugin state,
// launchers, service, node), so a fixed record count is the wrong unit. Keep,
// per environment, the newest applied record for every managed file: undoing it
// returns that file to its previous version, i.e. exactly one step back. Every
// unfinished record and the newest finished workflow also stay. A record whose
// files cannot be named is kept.
function recentRecords(dir,folder){
 const list=names(dir).filter(n=>n.endsWith('.json')),keep=new Set(),finished=new Map(),seen=new Map();
 for(const n of list.slice().reverse()){
  let r;try{r=json(path.join(dir,n));}catch{keep.add(n);continue;}if(r.storageRetired===true&&['applied','rolled-back','recovered','failed-restored','completed','abandoned'].includes(r.state))continue;
  const env=String(r.environment||'');
  if(folder==='deployments'){
   if(r.state!=='applied'&&!['rolled-back','recovered'].includes(r.state)){keep.add(n);continue;}
   if(r.state==='applied'){
    const ops=Array.isArray(r.operations)?r.operations:[],targets=ops.map(o=>o&&typeof o.path==='string'?o.path:null);
    if(!targets.length||targets.includes(null)){keep.add(n);continue;}
    if(!seen.has(env))seen.set(env,new Set());const files=seen.get(env);
    if(targets.some(p=>!files.has(p)))keep.add(n);for(const p of targets)files.add(p);
   }
  }else if(folder==='workflows'){
   if(!['completed','abandoned'].includes(r.state)){keep.add(n);continue;}
   if(!finished.has(env)){finished.set(env,1);keep.add(n);}
  }else keep.add(n);
 }
 return list.filter(n=>keep.has(n));
}
function inspect(deps={}){
 const home=cfg.home(),items=[],warnings=[],sources=[],histories=[];const mode=deps.mode||'normal';if(!['normal','stable'].includes(mode))throw Error('请选择普通清理或稳定精简');
 const measure=(root,options={})=>{const key=root+'|'+!!options.measureOnly;const cache=deps.measurements;if(cache?.has(key)){const value=cache.get(key);if(value instanceof Error)throw value;return value;}try{const value=metadata(root,options);cache?.set(key,value);return value;}catch(error){cache?.set(key,error);throw error;}};
 const add=(rel,kind,environment='',version='')=>{const absolute=path.join(home,rel),id=cfg.hash(rel);let value={id,kind,category:titles[kind],relative:rel,environment,version,bytes:0,files:0,measured:false,deletable:false,reason:'',digest:''};
  try{Object.assign(value,measure(absolute),{measured:true});}catch{try{Object.assign(value,measure(absolute,{measureOnly:true}),{measured:true});}catch{}value.reason='无法完整核实目录内容，保留';value.unsafe=true;}
  items.push(value);return value;
 };
 function source(file,label,folder=''){if(!exists(file))return;try{const r=json(file);const finished=folder==='deployments'&&['applied','rolled-back','recovered','failed-restored'].includes(r.state)||folder==='workflows'&&['completed','abandoned'].includes(r.state)||folder==='program-versions'&&(r.state==='saved'||r.state==='review'&&Number.isFinite(r.createdAt)&&r.createdAt+900000<Date.now())||folder==='engine-plans'&&Number.isFinite(r.previewExpiresAt)&&r.previewExpiresAt<Date.now();if(folder&&r.storageRetired===true&&finished)return;if(mode==='stable'&&finished&&(r.schema===1||folder==='engine-plans'&&typeof r.environment==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(r.environment)&&r.next&&typeof r.id==='string')){histories.push({relative:path.relative(home,file),hash:cfg.hash(fs.readFileSync(file))});return;}sources.push({label,value:r});}catch{warnings.push('有归属或恢复记录无法读取，程序文件暂不允许清理');}}
 const activeLauncher=require('./orca-integration.cjs').activeLauncherPath();
 try{sources.push({label:'Orca 活跃环境启动器',value:text(activeLauncher).replaceAll("'\\''","'")});}
 catch(e){if(e.code!=='ENOENT')warnings.push('Orca 启动器无法核实，程序文件暂不允许清理');}
 const environmentNames=names(path.join(home,'envs'));
 const envs=environmentNames.filter(n=>/^[A-Za-z0-9_-]{1,64}$/.test(n));
 if(envs.length!==environmentNames.length)warnings.push('存在无法识别的环境目录，程序文件暂不允许清理');
 for(const env of envs){
  const base=cfg.envDir(env);
  for(const name of ['managed.json','desktop-settings.json','vscode/hardened.json','maintenance.json','strict/state.json'])source(path.join(base,name),'环境 '+env+' 的当前设置');
  for(const rel of ['bin/claude','bin/claude-vscode'])if(exists(path.join(base,rel)))try{sources.push({label:'环境 '+env+' 的启动器',value:text(path.join(base,rel))});}catch{warnings.push('启动器无法核实，程序文件暂不允许清理');}
  for(const folder of ['program-versions','engine-plans'])for(const n of names(path.join(base,folder)).filter(n=>n.endsWith('.json')))source(path.join(base,folder,n),'环境 '+env+' 的版本或准备记录',folder);
  for(const n of names(path.join(base,'vscode/releases'))){
   const rel=path.join('envs',env,'vscode/releases',n),row=add(rel,'plugin',env,n.split('-')[0]);
   try{if(!/^\d+\.\d+\.\d+-[a-f0-9]{16}$/.test(n))throw Error();const dir=path.join(home,rel,'extensions',`anthropic.claude-code-${row.version}`),p=json(path.join(dir,'cac-policy.json')),seal=json(dir+'.seal.json');
    let runtime=p.runtimeEntry;
    if(runtime===undefined){const entry=text(path.join(dir,'cac-entry.cjs')),m=/^'use strict';\nmodule\.exports = require\(("(?:[^"\\]|\\.)+")\)\.entry\(__dirname, require\('vscode'\)\);\n$/.exec(entry);
     if(!m)throw Error();const host=JSON.parse(m[1]);if(!path.isAbsolute(host)||!host.endsWith('/runtime/vscode-host.cjs'))throw Error();runtime=path.join(path.dirname(path.dirname(host)),'bin/cac.cjs');
    }
    if(p.name!==env||p.id!==n||p.schema!==1||![runtime,p.nodeBinary,p.wrapper].every(v=>typeof v==='string'&&path.isAbsolute(v))||seal.policyHash!==cfg.hash(text(path.join(dir,'cac-policy.json')))||!/^([a-f0-9]{64})$/.test(seal.treeHash))throw Error();
    row.owned=true;row.dependencies=[runtime,p.nodeBinary,p.wrapper];
   }catch{row.reason='旧插件缺少可核实的保护记录，保留';}
  }
  for(const part of ['cache2','startupCache','shader-cache']){const rel=path.join('envs',env,'login-browser/profile',part);if(!exists(path.join(home,rel)))continue;const row=add(rel,'cache',env);try{const owner=json(path.join(base,'login-browser/owner.json'));if(owner.schema!==1||owner.name!==env||owner.profile!==path.join(base,'login-browser/profile'))throw Error();row.owned=true;row.reason='只清网页缓存；Cookie、登录和设置保留，需先退出专用 Firefox';}catch{row.reason='浏览器资料归属无法核实，保留';}}
  for(const n of names(path.join(base,'local-data/backups'))){const rel=path.join('envs',env,'local-data/backups',n),row=add(rel,'backup',env);
   if(/^\d{13}-[a-f0-9]{16}$/.test(n)){row.owned=true;row.reason='由你选择删除；不可恢复';}else row.reason='无法识别的备份目录，保留';
  }
 }
 for(const [folder,kind,pattern]of [['desktop-runtimes','desktop',/^[a-f0-9]{64}$/],['releases','runtime',/^[A-Za-z0-9][A-Za-z0-9.+_-]*-[a-f0-9]{16}$/],['software/claude-code','download',/^\d+\.\d+\.\d+-darwin-arm64$/]]){
  for(const n of names(path.join(home,folder))){if(kind==='download'&&(n==='reviews'||n.endsWith('.lock')))continue;
   if(kind==='desktop'&&n==='leases')continue;
   const rel=path.join(folder,n),row=add(rel,pattern.test(n)?kind:'other','',kind==='download'?n.replace('-darwin-arm64',''):'');
   try{if(!pattern.test(n))throw Error();const base=path.join(home,rel);
    if(kind==='desktop'){const manifest=text(path.join(base,'runtime-manifest.json'),16*1024*1024);if(text(path.join(base,'runtime-id')).trim()!==n||cfg.hash(manifest)!==n)throw Error();}
    if(kind==='runtime'&&text(path.join(base,'.complete')).trim()!==n)throw Error();
    if(kind==='download'){const r=json(path.join(base,'receipt.json'));if(r.schema!==1||r.version!==row.version||r.platform!=='darwin-arm64'||!/^https:\/\/(marketplace\.visualstudio\.com|anthropic\.gallery\.vsassets\.io)\//.test(r.source)||!exists(path.join(base,'extension/resources/native-binary/claude')))throw Error();}
    row.owned=true;
   }catch{row.reason='缺少可核实的完整安装记录，保留';}
  }
 }
 // Container Linux programs: kept while recommended, selected by any environment,
 // or while any container is recorded (it may have one of them mounted).
 {const store=path.join('software','claude-code-linux'),cli=require('./container-cli.cjs');
  let keepAll='';const chosen=new Map([[cli.recommended(),'当前推荐的容器 Claude 版本']]);
  for(const env of envs){
   try{const file=path.join(cfg.envDir(env),'strict/claude-version.json');if(exists(file))chosen.set(json(file).version,'环境 '+env+' 选择的容器 Claude 版本');}catch{warnings.push('有归属或恢复记录无法读取，程序文件暂不允许清理');}
   try{const file=path.join(cfg.envDir(env),'strict/state.json');if(exists(file)&&json(file).sessions?.length)keepAll='尚有隔离容器记录';}catch{keepAll='尚有隔离容器记录';}
  }
  for(const n of names(path.join(home,store))){if(n.startsWith('.stage-'))continue;
   const valid=/^\d+\.\d+\.\d+$/.test(n),rel=path.join(store,n),row=add(rel,valid?'download':'other','',valid?n:'');
   try{if(!valid)throw Error();const arches=names(path.join(home,rel));if(!arches.length)throw Error();
    for(const a of arches){const r=json(path.join(home,rel,a,'receipt.json'));if(r.schema!==1||r.version!==n||r.arch!==a||!/^linux-(?:arm64|x64)$/.test(a)||!exists(path.join(home,rel,a,'claude')))throw Error();}
    row.owned=true;
   }catch{row.reason='缺少可核实的完整安装记录，保留';}
   const label=chosen.get(n)||keepAll;if(label)sources.push({label,value:path.join(home,rel)});
  }
 }
 for(const n of names(path.join(home,'incident-backups'))){
  const rel=path.join('incident-backups',n),row=add(rel,'incident');
  // Recognise legacy repair bundles by both directory identity and their
  // contents. Keep small DNS/network undo files out of the default selection.
  try{if(!/^\d{8}-\d{6,8}-[a-z0-9-]+$/.test(n))throw Error();const entries=names(path.join(home,rel));
   const known=entries.includes('manifest.json')&&entries.some(v=>['party-app-and-helper.tgz','cccare-before-reset.tgz','party-user-data.tgz'].includes(v))||entries.includes('disable-report.json')&&entries.includes('desktop-preferences-before.plist')&&entries.includes('envs');
   if(!known)throw Error();const marker=json(path.join(home,rel,entries.includes('manifest.json')?'manifest.json':'disable-report.json'));if(!marker||typeof marker!=='object'||Array.isArray(marker))throw Error();row.owned=true;row.reason='旧故障处理的独立副本；删除后不能恢复到该次故障前';
  }catch{row.reason='保留网络恢复记录或归属待核实的小备份';}
 }
 // Program deletion first detaches exactly one reviewed directory. A crash
 // leaves a visible, retryable item rather than an unidentifiable half-install.
 for(const n of names(path.join(home,'storage-trash'))){const row=add(path.join('storage-trash',n),'discard');
  try{const m=/^(\d+-[a-f0-9]{16})-([a-f0-9]{64})$/.exec(n);if(!m)throw Error();const p=json(path.join(home,'storage-plans',m[1]+'.json'));
   if(p.schema!==1||p.id!==m[1]||!['applying','interrupted','completed'].includes(p.state)||!p.detached?.includes(m[2])||!p.items?.some(r=>r.id===m[2]&&['plugin','desktop','runtime','download','incident','cache'].includes(r.kind)))throw Error();row.owned=true;
  }catch{row.reason='没有可核实的清理记录，保留';}
 }
 for(const folder of ['deployments','workflows','engine-plans'])for(const n of (mode==='stable'?names(path.join(home,folder)).filter(n=>n.endsWith('.json')):recentRecords(path.join(home,folder),folder)))source(path.join(home,folder,n),UNDO,folder);
 source(path.join(home,'active-environment.json'),'当前环境记录');
 for(const n of names(path.join(home,'active-environments')).filter(n=>n.endsWith('.json')))source(path.join(home,'active-environments',n),'当前环境记录');
 // The running App's materialized runtime may differ from this source checkout.
 sources.push({label:'当前管理进程',value:[__dirname,process.execPath]});
 sources.push({label:'新版本审核的基准程序',value:path.join(home,'software','claude-code',require('./program-catalog.cjs').builtinRecommended+'-darwin-arm64')});
 let processes;
 try{processes=deps.processes?deps.processes():cp.execFileSync('/bin/ps',['-axo','pid=,command='],{encoding:'utf8',timeout:5000,maxBuffer:16*1024*1024});if(typeof processes!=='string')throw Error();sources.push({label:'仍在运行的程序',value:processes});}catch{warnings.push('无法核实运行中的程序，程序文件暂不允许清理');}
 const alive=deps.alive||(pid=>{try{process.kill(pid,0);return true;}catch(e){if(e.code==='ESRCH')return false;return true;}});
 const appPIDs=new Set();
 for(const n of names(path.join(home,'desktop-runtimes/leases'))){try{const r=json(path.join(home,'desktop-runtimes/leases',n));if(!Number.isSafeInteger(r.pid)||r.pid<1||typeof r.runtime!=='string'||!/^\d+\.json$/.test(n)||n!==r.pid+'.json'||!/^([a-f0-9]{64})$/.test(path.basename(r.runtime))||path.dirname(r.runtime)!==path.join(home,'desktop-runtimes'))throw Error();if(alive(r.pid)){
   const birth=(deps.birth||require('./region.cjs').birth)(r.pid);
   if(/^proc-start:[1-9][0-9]*:(?:0|[1-9][0-9]{0,5})$/.test(r.birth||'')&&birth===r.birth){sources.push({label:'仍在运行的 CC Care 界面',value:r.runtime});appPIDs.add(r.pid);}
   else if(!/^proc-start:[1-9][0-9]*:(?:0|[1-9][0-9]{0,5})$/.test(birth||'')||!/^proc-start:[1-9][0-9]*:(?:0|[1-9][0-9]{0,5})$/.test(r.birth||'')){sources.push({label:'启动身份待核实的界面',value:r.runtime});warnings.push('界面的进程启动身份无法核实，程序文件暂不允许清理');}
  }}catch{warnings.push('界面运行记录无法核实，程序文件暂不允许清理');}}
 for(const line of (processes||'').split('\n')){
  const m=/^\s*(\d+)\s+.*\.app\/Contents\/MacOS\/(?:CCCare|CAC)(?:\s|$)/.exec(line);if(m&&!appPIDs.has(Number(m[1])))warnings.push('请先退出未提供运行记录的旧 CC Care 界面，再清理程序文件');
  const p=/^\s*(\d+)\s+(.+)$/.exec(line);
  if(p&&Number(p[1])!==process.pid&&/\/bin\/(?:cac|desktop)\.cjs\s/.test(p[2])&&/\b(?:extension-(?:install|import)|program-review-run|program-version-(?:plan|apply)|workflow-(?:create|next|resume)|deployment-apply|deploy (?:apply|rollback|recover)|vscode harden)\b/.test(p[2]))warnings.push('另一个 CC Care 操作正在准备或更换程序，请完成后重新扫描');
 }
 for(const n of names(path.join(home,'storage-access'))){try{const r=json(path.join(home,'storage-access',n));if(!Number.isSafeInteger(r.pid)||r.pid<1)throw Error();if(alive(r.pid))warnings.push('程序正在下载、审核或准备，请完成后重新扫描');}catch{warnings.push('程序准备记录无法核实，暂不清理程序文件');}}
 // Read only our existing launchd definitions; never load or unload them.
 try{const dir=path.join((deps.homedir||require('node:os').homedir)(),'Library/LaunchAgents');if(exists(dir))for(const n of fs.readdirSync(dir).filter(n=>/^local\.cac\.guard\.[A-Za-z0-9_-]+\.plist$/.test(n))){const p=path.join(dir,n),s=fs.lstatSync(p);if(!s.isFile()||s.isSymbolicLink()||s.uid!==require('./platform/posix.cjs').uid()||(require('./platform/posix.cjs').mode(s)&0o022))throw Error();const value=(deps.plist||((f)=>JSON.parse(cp.execFileSync('/usr/bin/plutil',['-convert','json','-o','-',f],{encoding:'utf8',timeout:3000,maxBuffer:1024*1024}))))(p);sources.push({label:'已安装的后台服务',value});}}catch{warnings.push('后台服务定义无法核实，程序文件暂不允许清理');}
 // Old journals contain before/after script text. Examine locally, never return
 // raw records, commands, subscription URLs or credentials to the UI.
 for(const source of sources){let encoded=JSON.stringify([source.value,resolvedReferences(source.value)]);encoded=encoded.replaceAll('\\/','/').replaceAll('\\\\','\\');for(const row of items.filter(r=>r.kind!=='backup')){const absolute=path.join(home,row.relative);if(encoded.includes(absolute)||encoded.includes(absolute.replaceAll(' ','\\ ')))row.references=[...new Set([...(row.references||[]),source.label])];}}
 // What keeps a program: current settings, launchers, processes and services
 // (in use), or only the retained undo records (one step back).
 const usageOf=refs=>refs.some(l=>l!==UNDO&&l!==DEPENDENCY)?'current':refs.includes(UNDO)?'undo':'';
 // Protect runtime dependencies of every retained plugin, even a historical one.
 for(const plugin of items.filter(r=>r.kind==='plugin'&&(r.references?.length||!r.owned))){const kept=plugin.owned?usageOf(plugin.references||[]):'current';for(const row of items.filter(r=>r.kind!=='backup'))if(plugin.dependencies?.some(p=>typeof p==='string'&&(p===path.join(home,row.relative)||p.startsWith(path.join(home,row.relative)+path.sep)))){row.references=[...new Set([...(row.references||[]),DEPENDENCY])];if(kept==='current'||!row.dependencyUsage)row.dependencyUsage=kept;}}
 // Any unreadable retained plugin could refer to a runtime we cannot identify.
 if(items.some(r=>r.kind==='plugin'&&!r.owned))warnings.push('存在归属不完整的旧插件，程序文件暂不允许清理');
 if(mode==='stable'&&histories.length){const relative='storage-history',id=cfg.hash(relative);items.unshift({id,relative,kind:'history',category:titles.history,environment:'',version:'',bytes:0,files:histories.length,measured:true,owned:true,deletable:!warnings.length,reason:'放弃 '+histories.length+' 条已结束的旧回退或过期准备记录；小型审计记录保留',digest:cfg.hash(JSON.stringify(histories)),histories});}
 for(const row of items){if(row.kind==='history')continue;if(row.kind==='backup'){row.deletable=!!row.owned&&row.measured&&!row.unsafe;continue;}
  if(row.references?.length)row.reason='正在使用或用于恢复：'+row.references.join('；');
  else if(warnings.length)row.reason='有使用关系待核实，暂不清理';
  else if(row.owned&&row.measured&&!row.unsafe){row.deletable=true;row.reason='未发现使用或恢复引用，可清理';}
 }
 for(const row of items){
  if(['backup','cache','incident','history'].includes(row.kind)){row.usage='data';continue;}
  const own=usageOf(row.references||[]),dep=row.dependencyUsage||'';
  row.usage=row.deletable?'stale':own==='current'||dep==='current'?'current':own==='undo'||dep==='undo'?'undo':'unknown';
 }
 const totalBytes=items.reduce((n,r)=>n+r.bytes,0),reclaimableBytes=items.filter(r=>r.deletable&&r.kind!=='cache'&&(mode==='stable'||r.kind!=='backup')).reduce((n,r)=>n+r.bytes,0);
 return {schema:1,mode,retiredHistoryCount:histories.length,scannedAt:new Date().toISOString(),totalBytes,reclaimableBytes,items,warnings:[...new Set(warnings)],scope:'CC Care 程序文件与各环境资料备份；目录大小不等于实际可释放磁盘块'};
}
const publicReport=r=>({...r,usageBytes:usageBytes(r.items),items:r.items.map(({owned,digest,dependencies,dependencyUsage,histories,unsafe,...row})=>row)});
// Directory sizes per usage. APFS clones share blocks, so these are upper bounds.
function usageBytes(items){const out={current:0,undo:0,stale:0,unknown:0,data:0};for(const r of items)if(out[r.usage]!==undefined)out[r.usage]+=r.bytes;return out;}
function scan(deps={}){
 if(deps.mode!=='overview')return publicReport(inspect(deps));
 const measurements=new Map();
 const normal=inspect({...deps,measurements,mode:'normal'}),stable=inspect({...deps,measurements,mode:'stable'});
 return publicReport({...stable,mode:'overview',items:stable.items.map(row=>{
  const ordinary=normal.items.find(r=>r.id===row.id);
  // Usage is what the item is for today (normal retention), not what further slimming could free.
  return {...row,usage:ordinary?.usage||row.usage,ordinaryDeletable:ordinary?.deletable===true,requiresRetirement:row.deletable&&!ordinary?.deletable&&row.kind!=='history',reason:row.kind==='history'?row.reason:row.deletable&&!ordinary?.deletable?'进一步精简：放弃旧回退后可删除；'+row.reason:row.reason};
 })});
}
// After a successful preparation run, remove program copies that the usual
// checks prove unused (no current setting, launcher, process, service, App
// lease or retained undo record refers to them). It is the ordinary cleanup
// with the same preview, lock, fresh recheck and detach-then-remove steps,
// limited to AUTO_KINDS; any warning (unverifiable process, record or lease)
// leaves everything in place. Never called on App startup.
function autoPrune(deps={}){
 const report=inspect({...deps,mode:'normal'});
 const rows=report.items.filter(r=>r.deletable&&AUTO_KINDS.includes(r.kind)).slice(0,200);
 if(!rows.length)return {completed:0,bytes:0,kept:report.warnings.length?'unverified':'nothing-stale'};
 const p=plan({items:rows.map(r=>r.id)},deps);
 return {...apply(p.id,deps),kinds:[...new Set(rows.map(r=>r.kind))]};
}
const plans=()=>path.join(cfg.home(),'storage-plans');
function plan(input,deps={}){
 if(!input||input.mode!==undefined&&!['normal','stable'].includes(input.mode)||Object.keys(input).some(k=>!['items','mode'].includes(k))||!Array.isArray(input.items)||!input.items.length||input.items.length>200||input.items.some(id=>typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id))||new Set(input.items).size!==input.items.length)throw Error('请选择 1 至 200 项要清理的内容');
 const report=inspect({...deps,mode:input.mode||'normal'}),selected=input.items.map(id=>{const r=report.items.find(r=>r.id===id);if(!r?.deletable)throw Error('所选内容仍被使用、已改变或无法核实，请重新扫描');return r;});
 if(report.mode==='stable'&&report.retiredHistoryCount&&!selected.some(r=>r.kind==='history'))throw Error('稳定精简需要同时确认放弃旧回退记录');
 const id=Date.now()+'-'+require('node:crypto').randomBytes(8).toString('hex');
 cfg.writeJSON(path.join(plans(),id+'.json'),{schema:1,id,createdAt:Date.now(),state:'preview',mode:report.mode,items:selected});
 return {id,mode:report.mode,retiredHistoryCount:report.retiredHistoryCount,items:publicReport({...report,items:selected}).items,bytes:selected.reduce((n,r)=>n+r.bytes,0),permanent:true};
}
function apply(id,deps={}){
 if(!/^\d+-[a-f0-9]{16}$/.test(id||''))throw Error('请先预览清理内容');
 const file=path.join(plans(),id+'.json'),p=json(file);if(p.schema!==1||p.id!==id||p.state!=='preview'||!Number.isSafeInteger(p.createdAt)||!Array.isArray(p.items)||!p.items.length||p.items.length>200||new Set(p.items.map(r=>r?.id)).size!==p.items.length||Date.now()<p.createdAt||Date.now()-p.createdAt>15*60*1000)throw Error('清理预览已失效，请重新扫描');
 return (deps.withLock||require('./environment-sessions.cjs').withLock)(()=>{
  const fresh=inspect({...deps,mode:p.mode||'normal'});
  for(const old of p.items){const row=fresh.items.find(r=>r.id===old?.id);if(!row?.deletable||row.relative!==old.relative||row.kind!==old.kind||row.environment!==old.environment||row.digest!==old.digest)throw Error('文件或使用关系已改变，没有清理；请重新扫描');}
  if(p.mode==='stable'&&fresh.retiredHistoryCount&&!p.items.some(r=>r.kind==='history'))throw Error('稳定精简预览缺少旧回退确认，请重新预览');
  // Use only freshly discovered private fields, never paths supplied by a saved preview.
  p.items=p.items.map(old=>fresh.items.find(r=>r.id===old.id));
  // Preflight every backup before deleting any program file. Existing backup
  // journals and stopped-session checks remain the authority for data changes.
  const backups=new Map();
  try{for(const row of p.items.filter(r=>r.kind==='backup')){const c=cfg.load(row.environment),data=require('./local-data.cjs');backups.set(row.id,{c,id:data.plan(c,{kind:'purge',backup:path.basename(row.relative)}).id});}}
  catch{throw Error('尚未删除任何所选内容。请先退出备份所属环境的 Claude 与专用窗口，并到该环境的资料与备份检查配置或处理中断，再重新扫描。');}
  const cacheReleases=[];
  try{for(const env of new Set(p.items.filter(r=>r.kind==='cache').map(r=>r.environment))){const c=cfg.load(env);cacheReleases.push(require('./data-access.cjs').acquire(c));require('./browser.cjs').ensureStopped(c);}}
  catch{for(const release of cacheReleases.reverse())release();throw Error('尚未删除任何内容。请退出所选环境的专用 Firefox 和占用资料的会话，再重新预览缓存清理。');}
  // Record intent before deletion. A crash leaves a bounded, readable receipt;
  // it never authorizes a blind recursive retry of arbitrary stored paths.
  p.state='applying';p.completed=[];cfg.writeJSON(file,p);
   try{for(const row of [...p.items].sort((a,b)=>(a.kind==='history'?0:1)-(b.kind==='history'?0:1))){
    if(row.kind==='history'){for(const record of row.histories){const target=path.join(cfg.home(),record.relative);if(cfg.hash(fs.readFileSync(target))!==record.hash)throw Error('旧回退记录发生变化');const value=json(target);cfg.writeJSON(target,{...value,storageRetired:true,storageRetiredAt:new Date().toISOString()});}}
    else if(row.kind==='backup'){const b=backups.get(row.id);require('./local-data.cjs').apply(b.c,b.id);}
    else {let target=path.join(cfg.home(),row.relative);if(metadata(target).digest!==row.digest)throw Error('清理期间文件已改变，已停止');
     if(row.kind!=='discard'){const detached=path.join(cfg.home(),'storage-trash',id+'-'+row.id);io.mkdir(path.dirname(detached));io.safe(detached);if(exists(detached))throw Error('清理暂存位置已存在');p.detached=[...(p.detached||[]),row.id];cfg.writeJSON(file,p);fs.renameSync(target,detached);target=detached;}
     fs.rmSync(target,{recursive:true});}
    p.completed.push(row.id);cfg.writeJSON(file,p);
   }p.state='completed';cfg.writeJSON(file,p);return {completed:p.completed.length,bytes:p.items.reduce((n,r)=>n+r.bytes,0),accountsChanged:false,systemNetworkModified:false};
  }catch(e){p.state='interrupted';cfg.writeJSON(file,p);throw Error('清理未全部完成，已完成 '+p.completed.length+' 项；请重新扫描剩余内容。'+(p.items.some(r=>r.kind==='backup')?'若备份删除中断，请到该环境的资料与备份处理中断。':''));}finally{for(const release of cacheReleases.reverse())release();}
 });
}
function acquire(){return require('./environment-sessions.cjs').withLock(()=>{
 const file=path.join(cfg.home(),'storage-access',process.pid+'-'+require('node:crypto').randomBytes(8).toString('hex')+'.json');cfg.writeJSON(file,{pid:process.pid});let done=false;
 return ()=>{if(!done){done=true;fs.unlinkSync(file);}};
});}
function assertRestorable(value){
 for(const n of names(plans()).filter(n=>/^\d+-[a-f0-9]{16}\.json$/.test(n))){const p=json(path.join(plans(),n));if(!Array.isArray(p.detached)||!Array.isArray(p.items))continue;
  for(const r of p.items){if(!p.detached.includes(r.id)||!['plugin','desktop','runtime','download'].includes(r.kind)||typeof r.relative!=='string')continue;
   const absolute=path.resolve(cfg.home(),r.relative);if(!absolute.startsWith(cfg.home()+path.sep))throw Error('清理记录异常，请先检查');
   if(!exists(absolute)&&(value.includes(absolute)||value.includes(absolute.replaceAll(' ','\\ '))))throw Error('恢复后的设置需要已清理的旧程序，请先重新准备对应程序，再预览停用；当前环境和账号保留');
  }
 }
}
module.exports={scan,plan,apply,autoPrune,acquire,assertRestorable,AUTO_KINDS,_testing:{inspect,metadata}};
