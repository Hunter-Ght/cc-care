'use strict';
// Terminal.app is only a transport. The one-use request is checked again inside
// the terminal; a successful application handoff never means Claude has started.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const cfg=require('./config.cjs'),io=require('./local-data-fs.cjs');
const TTL=5*60*1000;
const quote=s=>"'"+String(s).replaceAll("'","'\\''")+"'";
const root=n=>path.join(cfg.envDir(n),'terminal-requests');
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const now=deps=>(deps.now||Date.now)();
function project(value){
 if(typeof value!=='string'||!path.isAbsolute(value)||value.includes('\0'))throw Error('Choose a local project folder');
 const real=fs.realpathSync(value),st=fs.statSync(real);
 if(!st.isDirectory())throw Error('Project folder does not exist');
 return {path:real,device:st.dev,inode:st.ino};
}
// Strict terminals run the Linux CLI in a container (strict-container.cjs):
// the Mac binary attestation and browser handoff do not apply there.
function validateStrict(c,deps={}){
 if(c.mode!=='guarded')throw Error('The project terminal requires guarded mode');
 if(!require('./region.cjs').enabled(c))throw Error('Enable exit-IP region protection and reprepare this profile');
 const s=(deps.strictStatus||require('./strict-container.cjs').status)(deps);
 if(!s.available)throw Error('Strict mode unavailable: '+s.reason);
 if(!s.imageReady)throw Error('Strict mode image is not prepared');
 return {c};
}
function validateStrictLogin(c,deps={}){
 validateStrict(c,deps);
 if(!c.browser)throw Error('Configure the dedicated Firefox first');
 require('./browser.cjs').validate(c.browser);fs.accessSync(c.browser.binary,fs.constants.X_OK);
 return {c};
}
function isContainerBackend(c,deps={}){
 try{return (deps.strictBackend||require('./strict-container.cjs').backend)(c.name)==='container';}catch{return false;}
}
function isStrictLogin(purpose,c,deps={}){
 if(purpose==='strict-login')return true;
 if(purpose==='login')return isContainerBackend(c,deps);
 return false;
}
const validator=(purpose,deps)=>c=>{
 if(purpose==='strict')return validateStrict(c,deps);
 if(isStrictLogin(purpose,c,deps))return validateStrictLogin(c,deps);
 if((!purpose||purpose==='work')&&isContainerBackend(c,deps))return validateStrictLogin(c,deps);
 return (deps.validate||validate)(c);
};
function validate(c){
 if(c.mode!=='guarded')throw Error('The project terminal requires guarded mode');
 if(!require('./region.cjs').enabled(c))throw Error('Enable exit-IP region protection and reprepare this profile');
 if(c.privacy?.mode!=='verified'||!c.binary)throw Error('Prepare Claude device privacy first');
 fs.accessSync(c.binary,fs.constants.X_OK);
 require('./privacy.cjs').inspect(c,c.binary);
 require('./browser-handoff.cjs').inspect(c.binary);
 if(!c.browser)throw Error('Configure the dedicated Firefox first');
 require('./browser.cjs').validate(c.browser);fs.accessSync(c.browser.binary,fs.constants.X_OK);
 return {c};
}
const runtimeIdentity=()=>({node:fs.realpathSync(process.execPath),session:path.resolve(__dirname,'../bin/terminal-session.cjs'),implementation:digest(fs.readFileSync(__filename)),sessionHash:digest(fs.readFileSync(path.resolve(__dirname,'../bin/terminal-session.cjs')))});
async function fresh(c,deps){
 await (deps.ready||require('./desktop-launch.cjs').ready)(c.name,{...deps.guard,prepare:()=>({c})});
 await (deps.regionEnsure||require('./region.cjs').ensure)(c);
}
function command(requestFile,requestDigest,runtime){
 // No shell startup files, aliases, inherited preload/auth/proxy variables or
 // global `claude` lookup enter this command. HOME stays the actual user's HOME,
 // preserving normal macOS Keychain access rather than creating a fake home.
 const assignments={HOME:os.homedir(),USER:os.userInfo().username,LOGNAME:os.userInfo().username,TMPDIR:os.tmpdir(),LANG:'en_US.UTF-8',PATH:'/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin',CAC_HOME:cfg.home()};
 return '#!/bin/sh\n# CAC managed Claude project terminal; this request can be used once.\nexec /usr/bin/env -i '+Object.entries(assignments).map(([k,v])=>quote(k+'='+v)).join(' ')+' TERM="${TERM:-xterm-256color}" '+[runtime.node,runtime.session,'--request',requestFile,'--digest',requestDigest].map(quote).join(' ')+'\n';
}
async function prepare(input,deps={}){
 if(input.purpose!==undefined&&!['work','login','strict','strict-login'].includes(input.purpose))throw Error('Invalid terminal purpose');
 cfg.name(input.env);const c=(deps.load||cfg.load)(input.env),selected=project(input.purpose==='login'||input.purpose==='strict-login'?cfg.envDir(c.name):input.project);
 const release=(deps.acquire||require('./data-access.cjs').acquire)(c,{shared:true});
 try{
  validator(input.purpose,deps)(c);if(input.purpose==='strict')require('./auth-policy.cjs').assertSettings(c,selected.path);if(input.purpose==='login'||input.purpose==='strict-login')loginIdle(c,deps);await fresh(c,deps);
  if(cfg.fingerprint((deps.load||cfg.load)(input.env))!==cfg.fingerprint(c))throw Error('Profile changed; open the project terminal again');
  const id=crypto.randomBytes(20).toString('hex'),dir=root(c.name);io.mkdir(dir);
  const createdAt=now(deps),runtime=runtimeIdentity(),request={schema:1,id,environment:c.name,purpose:input.purpose||'work',profileHash:cfg.fingerprint(c),project:selected,createdAt,expiresAt:createdAt+TTL,home:cfg.home(),runtime};
  const requestFile=path.join(dir,id+'.json'),commandFile=path.join(dir,id+'.command'),bytes=JSON.stringify(request)+'\n';
  fs.writeFileSync(requestFile,bytes,{mode:0o400,flag:'wx'});
  try{fs.writeFileSync(commandFile,command(requestFile,digest(bytes),runtime),{mode:0o500,flag:'wx'});}catch(e){fs.unlinkSync(requestFile);throw e;}
  io.syncDir(dir);
  return {commandFile,requestId:id,environment:c.name,purpose:request.purpose,project:selected.path,expiresAt:request.expiresAt,handoffOnly:true,authenticatedAcceptance:false};
 }finally{release();}
}
function readRequest(file,expectedDigest){
 if(!path.isAbsolute(file||'')||!/^[a-f0-9]{64}$/.test(expectedDigest||''))throw Error('Invalid project terminal request');
 io.safe(file);const st=fs.lstatSync(file);
 if(!st.isFile()||st.size>16384||(require('./platform/posix.cjs').mode(st)&0o077)!==0)throw Error('Unsafe project terminal request');
 const bytes=fs.readFileSync(file);if(digest(bytes)!==expectedDigest)throw Error('Project terminal request changed');
 const r=JSON.parse(bytes);cfg.name(r.environment);if(!['work','login','strict','strict-login'].includes(r.purpose))throw Error('Invalid terminal purpose');
 if(r.schema!==1||!/^[a-f0-9]{40}$/.test(r.id||'')||path.resolve(file)!==path.join(root(r.environment),r.id+'.json')||r.home!==cfg.home()||!Number.isSafeInteger(r.createdAt)||r.expiresAt!==r.createdAt+TTL||JSON.stringify(r.runtime)!==JSON.stringify(runtimeIdentity()))throw Error('Invalid or outdated project terminal request');
 return r;
}
function errorText(error){
 const message=String(error?.message||'');
 if(typeof error?.regionDiagnostic==='string')return error.regionDiagnostic;
 if(/账号|认证|钥匙串|记忆目录/.test(message))return '账号或资料隔离检查未通过。请在 CC Care“设置与帮助 → 独立环境”检查当前账号和项目共享设置；不会自动改用其他账号。';
 if(/Strict mode|严格模式|容器隔离/.test(message))return 'CLI 容器隔离还没有准备好：请打开 OrbStack 或 Docker Desktop，并在 CC Care“设置与帮助 › CLI 容器隔离”中准备镜像。';
 if(/already used/.test(message))return '这个启动请求已经用过，请从 CAC 重新打开。';
 if(/expired|outdated/.test(message))return '启动请求已过期，请从 CAC 重新打开。';
 if(/Profile changed/.test(message))return '配置已经更改，请回到 CAC 重新检查。';
 if(/Project folder|project folder/.test(message))return '项目文件夹不存在或已经改变，请重新选择。';
 if(/Local data|Close Claude/.test(message))return '本地资料正在维护或需要恢复，请先在 CAC 处理。';
 if(/Privacy|privacy|binary|handoff|Firefox/.test(message))return 'Claude 程序或专用浏览器尚未通过检查，请在 CAC 重新准备。';
 if(/region|timezone|Region/.test(message))return '出口时区或语言保护尚未就绪，请在 CAC 检查地区保护并重新准备。';
 if(/Guard|protection|route|startup/.test(message))return '后台保护尚未确认当前出口，请回到 CAC 查看检查结果。';
 // Do not echo unknown native, JSON or network errors: they can include file
 // contents, proxy details or other inherited sensitive context.
 return '启动检查未通过，请回到 CAC 查看当前配置。';
}
async function execute(file,expectedDigest,deps={}){
 const r=readRequest(file,expectedDigest),receipt=path.join(root(r.environment),r.id+'.receipt.json');
 const validTime=()=>{const t=now(deps);if(t<r.createdAt||t>=r.expiresAt)throw Error('Project terminal request expired; open it again from CAC');};
 validTime();
 // An immutable exclusive marker makes duplicate Terminal deliveries fail closed.
 const claim=path.join(root(r.environment),r.id+'.claimed');io.safe(claim);
 try{fs.writeFileSync(claim,String(process.pid),{flag:'wx',mode:0o400});}catch(e){if(e.code==='EEXIST')throw Error('Project terminal request was already used; open a new terminal from CAC');throw e;}
 const write=state=>io.write(receipt,{schema:1,requestId:r.id,environment:r.environment,state,at:now(deps),authenticatedAcceptance:false});
 let release;
 try{
  const load=deps.load||cfg.load,c=load(r.environment);
  const unchanged=()=>{if(cfg.fingerprint(load(r.environment))!==r.profileHash)throw Error('Profile changed; open a new project terminal from CAC');};
  release=(deps.acquire||require('./data-access.cjs').acquire)(c,{shared:true});
  unchanged();validator(r.purpose,deps)(c);
  if(JSON.stringify(project(r.project.path))!==JSON.stringify(r.project))throw Error('Project folder changed; choose it again in CAC');
  if(r.purpose==='strict')require('./auth-policy.cjs').assertSettings(c,r.project.path);
  write('checking');await fresh(c,deps);validTime();unchanged();
  if(JSON.stringify(project(r.project.path))!==JSON.stringify(r.project))throw Error('Project folder changed; choose it again in CAC');
  if(r.purpose==='login'||r.purpose==='strict-login')loginIdle(c,deps);
  write('launching');
  if(r.purpose==='strict'){
   const code=await (deps.strictRun||require('./strict-container.cjs').run)(c,r.project.path,deps);
   write(code===0?'completed':'exited');return {exitCode:code,environment:c.name,strict:true,authenticatedAcceptance:false};
  }
  if(isStrictLogin(r.purpose,c,deps)){
   const code=await (deps.strictLogin||require('./strict-container.cjs').login)(c,null,deps);
   write(code===0?'completed':'exited');return {exitCode:code,environment:c.name,strict:true,login:true,authenticatedAcceptance:false};
  }
  const args=r.purpose==='login'?['auth','login']:[];
  const code=await (deps.run||(async(c,folder,args)=>{process.chdir(folder);return require('./launch.cjs').run(c,args,false);}))(c,r.project.path,args);
  write(code===0?'completed':'exited');return {exitCode:code,environment:c.name,authenticatedAcceptance:false};
 }catch(e){try{write('failed');}catch{}throw e;}finally{if(release)release();}
}
function loginIdle(c,deps){
 const observed=(deps.inspect||require('./environment-sessions.cjs').inspect)(c.name);
 if(observed.sessions.some(s=>!['guard-service','guard','private-engine'].includes(s.kind)))throw Error('请先退出这个环境的 Claude 命令行、VSCode 和 Firefox，再重新登录账号');
}
module.exports={prepare,execute,validate,validateStrict,quote,errorText,TTL};
