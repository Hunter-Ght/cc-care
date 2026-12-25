'use strict';
// In-app review of a new official Claude Code release (docs/Claude-Code版本自动审核设计.md).
// A version is approved only when every check is "unchanged" or "automatically
// tightened"; anything that needs judgement stops and keeps the current version.
// Records add versions; they never change or relax the built-in catalog.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),cp=require('node:child_process');
const cfg=require('./config.cjs'),catalog=require('./program-catalog.cjs');
const TEAM='Q6L2SF6YDW',PLATFORM='darwin-arm64';
const KEY_FILES=['extension.js','package.json','webview/index.js','webview/index.css'];
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const fileHash=f=>hash(fs.readFileSync(f));
const valid=v=>{if(typeof v!=='string'||!/^\d{1,3}\.\d{1,3}\.\d{1,4}$/.test(v))throw Error('Claude Code 版本号格式无效');return v;};
const parts=v=>v.split('.').map(Number);
function newer(a,b){const x=parts(a),y=parts(b);for(let i=0;i<3;i++){if(x[i]!==y[i])return x[i]>y[i];}return false;}
function emit(onProgress,stage,extra={}){(onProgress||(e=>process.stderr.write('CC_CARE_REVIEW_EVENT '+JSON.stringify(e)+'\n')))({kind:'program-review',stage,...extra});}

// ---------- static comparison against the reviewed baseline ----------
function countAll(buffer,token){const k=Buffer.from(token);let n=0,i=0;while((i=buffer.indexOf(k,i))>=0){n++;i+=k.length;}return n;}
function strings(buffer,re){const s=buffer.toString('latin1'),out=new Set();let m;while((m=re.exec(s)))out.add(m[1]||m[0]);return out;}
function settingFiles(buffer){
 // Expand each "settings…json" match backwards over path characters (no leading wildcard).
 const s=buffer.toString('latin1'),out=new Set(),re=/settings[A-Za-z0-9_.-]{0,40}\.json/g;let m;
 while((m=re.exec(s))){let i=m.index;while(i>0&&i>m.index-80&&/[A-Za-z0-9_./-]/.test(s[i-1]))i--;out.add(s.slice(i,m.index+m[0].length));}
 return out;
}
const KEYWORDS=new Set(['if','let','var','for','new','try','void','of','in','do','env','join','return','process','typeof','null','true','false','await','async','else','case','catch','this','throw','break','const','function','export','class','while','default','switch','delete','instanceof','continue','finally','yield','static','get','set']);
function credentialModule(buffer){
 const start=buffer.indexOf(Buffer.from('"-credentials";function'));if(start<0)return null;
 let s=buffer.subarray(start,start+6000).toString('latin1');const end=s.indexOf('export{');if(end<0)return null;
 s=s.slice(0,s.indexOf('}',end)+1);const map=new Map();
 // Minified names change between releases; map every short identifier (with $) by first use.
 return s.replace(/[A-Za-z_$][\w$]*/g,t=>t.length>4||KEYWORDS.has(t)?t:(map.has(t)?map.get(t):(map.set(t,'v'+map.size),map.get(t))));
}
function vscodeAPIs(source){
 const ns=['env','window','workspace','commands','authentication','extensions','languages','debug','tasks','scm','tests','lm','chat','notebooks','comments','l10n'];
 const set=new Set(),re=new RegExp('\\.('+ns.join('|')+')\\.([A-Za-z_$][\\w$]*)','g');let m;while((m=re.exec(source)))set.add(m[1]+'.'+m[2]);return set;
}
// VSCode APIs that the facade may pass through unchanged: they expose no identity,
// network path or credential. Anything else new needs a person.
const SAFE_NEW_APIS=new Set(['env.uriScheme','env.uiKind','env.appName','env.isNewAppInstall','workspace.isTrusted','workspace.onDidGrantWorkspaceTrust','l10n.t','l10n.bundle','window.activeColorTheme','window.onDidChangeActiveColorTheme']);
const WEBVIEW_TOKENS=['RTCPeerConnection','webkitRTC','RTCDataChannel','getUserMedia','geolocation','new Worker','SharedWorker','serviceWorker','importScripts','WebSocket','EventSource','sendBeacon','XMLHttpRequest','<iframe','document.write','acquireVsCodeApi','Intl.DateTimeFormat','getTimezoneOffset','navigator.language','WebGL','AudioContext','eval(','new Function','fetch'+'(' /* a token to count, not a request */];
// Call shapes, not bare names: the native binary also embeds Bun's own help text.
const PROCESS_TOKENS=['Bun.$`','$`open ','process.dlopen(','shell.openExternal(','"/usr/bin/open"','"xdg-open"','"osascript"','spawn("open"','execFile("open"','"open",[','`open '];
const MANIFEST_FIELDS=['name','publisher','main','browser','activationEvents','enabledApiProposals','extensionDependencies','extensionPack','extensionKind','capabilities','engines'];
// New inherited variables whose names suggest account, configuration, routing or
// credential control are stripped automatically (only ever tightens auth-policy).
const RISKY=/AUTH|TOKEN|KEY|SECRET|CREDENTIAL|PASSWORD|CONFIG_DIR|SETTINGS|DELEGAT|PROVIDER|DIRECT_API|SECURE|OAUTH|ACCOUNT|_ORG|CROSS_ORG|FOUNDRY|BEDROCK|VERTEX|GATEWAY|BASE_URL|ENDPOINT|PROXY|HOST_OWNED|_HOOKS?_|REMOTE_SETTINGS|MANAGED_SETTINGS/;
function settingKeys(pkg){const c=pkg.contributes?.configuration;const arr=Array.isArray(c)?c:c?[c]:[];return Object.fromEntries(arr.flatMap(x=>Object.entries(x.properties||{}).map(([k,v])=>[k,JSON.stringify([v.type,v.default??null])])));}

function compare(baseDir,candidateDir){
 const checks=[],ok=(id,label,detail)=>checks.push({id,label,passed:true,detail}),stop=(id,label,detail)=>checks.push({id,label,passed:false,detail});
 const read=(d,f)=>fs.readFileSync(path.join(d,f));
 const basePkg=JSON.parse(read(baseDir,'package.json')),pkg=JSON.parse(read(candidateDir,'package.json'));
 const changed=MANIFEST_FIELDS.filter(f=>JSON.stringify(basePkg[f]??null)!==JSON.stringify(pkg[f]??null));
 const keysA=settingKeys(basePkg),keysB=settingKeys(pkg),newKeys=Object.keys(keysB).filter(k=>!keysA[k]),retyped=Object.keys(keysB).filter(k=>keysA[k]&&keysA[k]!==keysB[k]);
 if(changed.length||newKeys.length||retyped.length)stop('manifest','插件清单有变化',[...changed.map(f=>'字段 '+f),...newKeys.map(k=>'新设置 '+k),...retyped.map(k=>'设置类型变化 '+k)].join('；'));
 else ok('manifest','插件清单与已审核版本一致');
 const apiA=vscodeAPIs(read(baseDir,'extension.js').toString('utf8')),apiB=vscodeAPIs(read(candidateDir,'extension.js').toString('utf8'));
 const newAPIs=[...apiB].filter(a=>!apiA.has(a)&&!a.startsWith('env.CLAUDE_')&&!a.startsWith('env.ANTHROPIC_')),unsafe=newAPIs.filter(a=>!SAFE_NEW_APIS.has(a));
 if(unsafe.length)stop('vscode-api','插件用到了新的 VSCode 接口',unsafe.join('、'));else ok('vscode-api','新用到的 VSCode 接口都可以原样透传',newAPIs.join('、')||'无新增');
 const wa=read(baseDir,'webview/index.js').toString('utf8'),wb=read(candidateDir,'webview/index.js').toString('utf8');
 const grown=WEBVIEW_TOKENS.filter(t=>wb.split(t).length>wa.split(t).length);
 if(grown.length)stop('webview','面板网页的敏感调用变多',grown.join('、'));else ok('webview','面板网页的敏感调用没有增加');
 const binA=read(baseDir,'resources/native-binary/claude'),binB=read(candidateDir,'resources/native-binary/claude');
 const kcA=credentialModule(binA),kcB=credentialModule(binB);
 if(!kcA||!kcB||kcA!==kcB)stop('keychain','钥匙串凭据命名代码有变化或无法定位','账号读取和凭据删除需要人工重新核对');else ok('keychain','钥匙串凭据命名代码与已审核版本一致');
 const sfA=settingFiles(binA),sfB=settingFiles(binB),newFiles=[...sfB].filter(f=>!sfA.has(f));
 const srcRe=/"([a-zA-Z]{2,40}Settings)"/g,ssA=strings(binA,srcRe),ssB=strings(binB,srcRe),newSources=[...ssB].filter(s=>!ssA.has(s)&&!/^(forward|default|apply|merge|read|write|load|save|parse|update)/i.test(s));
 if(newFiles.length||newSources.length)stop('settings','出现新的设置文件或设置来源',[...newFiles,...newSources].join('、'));else ok('settings','设置文件和设置来源没有新增');
 const grownProcess=PROCESS_TOKENS.filter(t=>countAll(binB,t)>countAll(binA,t));
 if(grownProcess.length)stop('process','原生程序新增了打开外部程序的方式',grownProcess.join('、'));else ok('process','打开浏览器和外部程序的方式没有新增');
 const envRe=/\b((?:CLAUDE|ANTHROPIC)_[A-Z0-9_]{2,80})\b/g,envA=strings(binA,envRe),envB=strings(binB,envRe);
 const policy=require('./auth-policy.cjs'),added=[...envB].filter(v=>!envA.has(v)),strip=added.filter(v=>RISKY.test(v)&&!policy.controlled(v)).sort();
 ok('environment','新增环境变量已处理',`新增 ${added.length} 个，其中 ${strip.length} 个涉及账号、配置或线路，已加入继承剥离`);
 return {checks,strip,newEnvironmentVariables:added.length};
}

// ---------- provenance ----------
function codesignTeam(binary,deps={}){
 const run=deps.spawnSync||cp.spawnSync,env={PATH:'/usr/bin:/bin',LANG:'C'};
 const verify=run('/usr/bin/codesign',['--verify','--strict',binary],{env,encoding:'utf8',timeout:120000});if(verify.status!==0)return null;
 const info=run('/usr/bin/codesign',['-dv',binary],{env,encoding:'utf8',timeout:60000});const m=/^TeamIdentifier=([A-Z0-9]{10})$/m.exec(String(info.stderr||''));return m?m[1]:null;
}
async function releaseManifest(version,deps={}){
 const versions=require('./versions.cjs');const res=await (deps.get||versions.get)(`${versions.bucket}/${version}/manifest.json`);const m=await res.json();
 if(m?.version!==version)throw Error('官方发布清单的版本号不一致');
 const sum=p=>{const c=m.platforms?.[p]?.checksum;if(!/^[a-f0-9]{64}$/.test(c||''))throw Error('官方发布清单缺少 '+p+' 校验和');return c;};
 return {darwin:sum(PLATFORM),linux:sum('linux-arm64')};
}
async function latest(deps={}){
 const versions=require('./versions.cjs');const text=(await (await (deps.get||versions.get)(`${versions.bucket}/latest`)).text()).trim();return valid(text);
}

// ---------- records ----------
const dir=()=>path.join(cfg.home(),'software','claude-code','reviews');
const recordFile=v=>path.join(dir(),valid(v)+'.json');
function coreVersion(){return require('../package.json').version;}
function writeRecord(record){fs.mkdirSync(dir(),{recursive:true,mode:0o700});fs.chmodSync(dir(),0o700);cfg.atomic(recordFile(record.version),JSON.stringify(record,null,2)+'\n',0o600);}
function records(){
 if(!fs.existsSync(dir()))return [];
 return fs.readdirSync(dir()).filter(f=>/^\d+\.\d+\.\d+\.json$/.test(f)).map(f=>{try{return JSON.parse(fs.readFileSync(path.join(dir(),f),'utf8'));}catch{return null;}}).filter(Boolean)
  .map(r=>({version:r.version,state:r.state,reviewedAt:r.reviewedAt,core:r.core,current:r.core===coreVersion(),loaded:catalog.reviewed.includes(r.version),failures:(r.checks||[]).filter(c=>!c.passed).map(c=>({label:c.label,detail:c.detail}))}));
}
function status(){
 const known=catalog.versions.reduce((a,v)=>newer(v,a)?v:a,'0.0.0');
 return {builtinRecommended:catalog.builtinRecommended,recommended:catalog.recommended,newestKnown:known,core:coreVersion(),reviews:records()};
}
async function check(deps={}){
 const s=status(),official=await latest(deps);
 const review=s.reviews.find(r=>r.version===official);
 return {...s,official,checkedAt:new Date().toISOString(),needsReview:newer(official,s.newestKnown)&&!(review?.loaded),previousFailure:review&&review.state==='refused'&&review.current?review.failures:null};
}

// ---------- dynamic verification ----------
const VERIFIERS=[
 ['native-privacy','原生程序离线隐私验证',(ext,bin)=>['verify-native-privacy.cjs',bin]],
 ['offline-files','文件与会话离线验证',(ext,bin)=>['verify-offline-files.cjs',bin]],
 ['extension-contract','插件真实代码契约（遥测开关、浏览器入口、篡改拒绝）',(ext)=>['verify-vscode-extension.cjs',ext]],
 ['account-namespace','账号命名空间与钥匙串名称（禁网，假钥匙串）',(ext,bin)=>['verify-account-namespace.cjs',bin]],
 ['browser-handoff','专用浏览器转交与地区',(ext,bin,out)=>['verify-browser-handoff-region.cjs','--binary',bin,'--output',path.join(out,'browser-handoff.json')]],
 ['native-region','原生地区与沙箱接口',(ext,bin,out)=>['verify-native-region.cjs','--binary',bin,'--mode','sandbox-api','--output',path.join(out,'native-region.json')]],
 ['version-roundtrip','配套版本切换与回退（临时环境）',(ext,bin,out,context)=>['verify-program-version-roundtrip.cjs',context.baseline,context.archive,context.version]],
 ['vscode-panel','真实 VSCode 空白资料面板测试',(ext)=>['verify-vscode-region.cjs','--extension='+ext]]
];
const active=new Set();
function runVerifier(script,args,candidate,work,deps={}){
 const scripts=path.join(__dirname,'..','scripts');
 return new Promise(resolve=>{
  const env={HOME:os.homedir(),PATH:'/usr/bin:/bin:/usr/sbin:/sbin',TMPDIR:work,LANG:'en_US.UTF-8',CAC_PROGRAM_REVIEW_CANDIDATE:candidate};
  const child=(deps.spawn||cp.spawn)(process.execPath,[path.join(scripts,script),...args],{env,cwd:work,stdio:['ignore','pipe','pipe'],detached:true});
  active.add(child.pid);let out='',err='';child.stdout.on('data',d=>{if(out.length<262144)out+=d;});child.stderr.on('data',d=>{if(err.length<262144)err+=d;});
  const timer=setTimeout(()=>{try{process.kill(-child.pid,'SIGKILL');}catch{}},deps.timeoutMs||15*60*1000);
  child.on('error',e=>{clearTimeout(timer);active.delete(child.pid);resolve({passed:false,error:e.message});});
  child.on('exit',code=>{clearTimeout(timer);active.delete(child.pid);resolve({passed:code===0,error:code===0?'':(err||out).split('\n').filter(Boolean).slice(-3).join(' ').slice(0,400)});});
 });
}

// ---------- the review ----------
async function review(version,options={},deps={}){
 const releaseStorage=require('./storage.cjs').acquire();
 try{return await reviewUnderStorage(version,options,deps);}finally{releaseStorage();}
}
async function reviewUnderStorage(version,options={},deps={}){
 const v=valid(version),on=options.onProgress,installer=deps.installer||require('./extension-installer.cjs');
 // Cancelling from the App terminates this process: stop downloads and every verifier group.
 const abort=new AbortController(),signal=options.signal||abort.signal;
 const stopAll=()=>{abort.abort();for(const pid of active){try{process.kill(-pid,'SIGKILL');}catch{}}};process.once('SIGTERM',stopAll);process.once('SIGHUP',stopAll);
 if(catalog.builtin.includes(v))throw Error('这个版本已经内置在 CC Care 里，不需要审核');
 const base=catalog.builtinRecommended;if(!newer(v,base))throw Error('只能审核比 CC Care 内置推荐版本 '+base+' 更新的版本');
 const work=fs.mkdtempSync(path.join(fs.realpathSync('/private/tmp'),'cccare-review-'));fs.chmodSync(work,0o700);
 const record={schema:1,state:'refused',version:v,platform:PLATFORM,core:coreVersion(),baseline:base,reviewedAt:null,checks:[]};
 const step=(stage,label)=>emit(on,stage,{label});
 try{
  step('baseline','准备已审核的基准版本 '+base);
  // Read-only cache check first; download through the pinned installer only when missing.
  let baseline=installer.status?installer.status({},base):{ready:false};if(!baseline.ready)baseline=await installer.install({version:base,onProgress:()=>{}});if(!baseline.ready)throw Error('基准版本没有准备好');
  step('official','读取 Anthropic 官方发布清单');
  const official=await releaseManifest(v,deps);
  step('download','从微软官方插件市场下载 '+v);
  const archive=path.join(work,'official.vsix');
  const fetched=await installer.fetchUnreviewed(v,archive,{onProgress:e=>emit(on,'download',{received:e.received,total:e.total}),signal});
  step('extract','展开插件包');
  installer._testing.inspectArchive(archive);const tree=path.join(work,'extracted');fs.mkdirSync(tree,{mode:0o700});await installer._testing.extract(archive,tree,signal);
  const ext=path.join(tree,'extension'),bin=path.join(ext,'resources','native-binary','claude');
  const pkg=JSON.parse(fs.readFileSync(path.join(ext,'package.json'),'utf8'));
  if(pkg.version!==v||pkg.name!=='claude-code'||String(pkg.publisher).toLowerCase()!=='anthropic')throw Error('插件包的名称或版本与官方发布不一致');
  const pins={archiveSHA256:fetched.archiveSHA256,archiveBytes:fetched.archiveBytes,files:KEY_FILES.map(f=>fileHash(path.join(ext,f))),treeHash:require('./vscode.cjs').inventory(ext),binarySHA256:fileHash(bin),linuxSHA256:official.linux};
  step('provenance','核对来源和签名');
  const team=codesignTeam(bin,deps);
  record.checks.push(team===TEAM?{id:'signature',label:'原生程序带 Anthropic 官方签名',passed:true}:{id:'signature',label:'原生程序签名不是 Anthropic',passed:false,detail:String(team||'无法验证')});
  record.checks.push(pins.binarySHA256===official.darwin?{id:'release-manifest',label:'原生程序与官方发布清单一致',passed:true}:{id:'release-manifest',label:'原生程序与官方发布清单不一致',passed:false});
  step('compare','与已审核的 '+base+' 逐项对比');
  const diff=compare(baseline.extension,ext);record.checks.push(...diff.checks);
  record.pins=pins;record.strip=diff.strip;
  if(record.checks.some(c=>!c.passed)){writeRecord(record);return result(record);}
  // Candidate pins let the existing verifiers audit this exact tree; only processes
  // started with this variable read it, and only while it stays a candidate.
  const candidate=recordFile(v);writeRecord({...record,state:'candidate'});
  const out=path.join(work,'reports');fs.mkdirSync(out,{mode:0o700});
  for(let i=0;i<VERIFIERS.length;i++){
   const [id,label,args]=VERIFIERS[i];if(signal.aborted)throw Error('审核已取消');
   emit(on,'verify',{label,index:i+1,total:VERIFIERS.length});
   if(id==='vscode-panel'&&!(deps.exists||fs.existsSync)('/Applications/Visual Studio Code.app/Contents/MacOS/Code')){record.checks.push({id,label,passed:false,detail:'需要先在“应用程序”里安装 VSCode，才能完成面板测试'});break;}
   const [script,...rest]=args(ext,bin,out,{baseline:baseline.extension,archive,version:v});const r=await runVerifier(script,rest,candidate,work,deps);
   record.checks.push({id,label,passed:r.passed,...(r.passed?{}:{detail:r.error||'未通过'})});
   if(!r.passed)break;
  }
  if(record.checks.every(c=>c.passed)){
   step('publish','把审核通过的程序放进 CC Care 缓存');
   record.state='approved';record.reviewedAt=new Date().toISOString();writeRecord(record);
   // Install from the already verified local archive through the normal pinned installer.
   // A failure here leaves the approval; the version can still be downloaded normally.
   try{await installer.installLocal(v,archive);}catch(e){record.cacheError=e.message;}
  }else writeRecord(record);
  return result(record);
 }catch(e){
  record.checks.push({id:'error',label:'审核没有完成',passed:false,detail:e.message});
  try{writeRecord(record);}catch{}
  throw e;
 }finally{process.off('SIGTERM',stopAll);process.off('SIGHUP',stopAll);stopAll();fs.rmSync(work,{recursive:true,force:true});}
}
function result(r){return {version:r.version,state:r.state,approved:r.state==='approved',...(r.cacheError?{cacheError:r.cacheError}:{}),checks:r.checks.map(({id,label,passed,detail})=>({id,label,passed,...(detail?{detail}:{})})),strip:r.strip||[]};}
module.exports={status,check,review,latest,compare,credentialModule,records,newer,RISKY,_testing:{settingFiles,vscodeAPIs,recordFile}};
