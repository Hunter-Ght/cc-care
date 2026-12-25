'use strict';
// Explicit repair only: preserve a changed owned plugin before preparing anew.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const cfg=require('./config.cjs'),io=require('./local-data-fs.cjs');
const base=c=>path.join(cfg.envDir(c.name),'protection','repairs');
function file(c,id){if(!/^\d+-[a-f0-9]{8}$/.test(id||''))throw Error('请先预览保护修复');return path.join(base(c),id+'.json');}
function plan(c){
 if(pending(c).length)throw Error('上次插件修复中断，请先继续处理该修复记录');
 const vscode=require('./vscode.cjs'),id=Date.now()+'-'+crypto.randomBytes(4).toString('hex'),stateFile=vscode.stateFile(c);let move=null;
 if(fs.existsSync(stateFile)){
  io.safe(stateFile);const state=cfg.readJSON(stateFile),expected=path.join(vscode.base(c),'releases',String(state.id),'extensions','anthropic.claude-code-'+state.version);
  if(!/^\d+\.\d+\.\d+-[a-f0-9]{16}$/.test(state.id||'')||state.name!==c.name||state.root!==expected)throw Error('专用插件的归属记录异常，请先查看备份，不能自动移动未知目录');
  if(fs.existsSync(state.root)&&vscode.inventory(state.root)!==state.treeHash){
   const source=path.join(vscode.base(c),'releases',state.id),destination=path.join(cfg.envDir(c.name),'protection','quarantine',id,state.id),tree=io.tree(source);
   move={source,destination,digest:tree.digest};
  }
 }
 const p={schema:1,id,environment:c.name,profileHash:cfg.fingerprint(c),state:'review',createdAt:Date.now(),move,stateFileHash:fs.existsSync(stateFile)?cfg.hash(fs.readFileSync(stateFile)):null};io.write(file(c,id),p);
 return {id,environment:c.name,changes:move?['把已改变的专用插件副本保存在本环境的修复记录中','随后从已审阅的官方安装文件重新准备保护']:['当前不需要移动插件副本','停止保护并退出专用窗口后，重新准备受管程序和后台'],preservesAccounts:true,preservesIdentity:true,requiresStoppedSessions:true,requiresReprepare:true,systemNetworkModified:false,clashModified:false};
}
function apply(c,id){return require('./environment-sessions.cjs').withLock(()=>{
 const release=require('./data-access.cjs').acquire(c);try{
  const f=file(c,id);io.safe(f);const p=cfg.readJSON(f);
  if(p.schema!==1||p.environment!==c.name||p.id!==id||!['review','moving'].includes(p.state)||p.profileHash!==cfg.fingerprint(c)||Date.now()<p.createdAt||(p.state==='review'&&Date.now()-p.createdAt>300000))throw Error('修复预览已经变化或过期，请重新预览');
  const sessions=require('./environment-sessions.cjs').inspect(c.name);if(sessions.busy||sessions.serviceLoaded)throw Error('请先停止后台保护，并退出本环境的 CLI、VSCode 和 Firefox，再应用修复');
  const stateFile=require('./vscode.cjs').stateFile(c);if((fs.existsSync(stateFile)?cfg.hash(fs.readFileSync(stateFile)):null)!==p.stateFileHash)throw Error('插件准备记录已变化，请重新预览');
  if(p.move){
   const state=cfg.readJSON(stateFile),source=path.join(cfg.envDir(c.name),'vscode','releases',state.id),destination=path.join(cfg.envDir(c.name),'protection','quarantine',id,state.id);
   if(p.move.source!==source||p.move.destination!==destination)throw Error('修复目标已变化，请重新预览');
   if(p.state==='moving'&&!fs.existsSync(source)&&fs.existsSync(destination))io.same(destination,p.move.digest);
   else{
    if(fs.existsSync(destination))throw Error('修复保留位置已有文件，已保留现场，请先检查');
    io.same(source,p.move.digest);io.mkdir(path.dirname(destination));p.state='moving';io.write(f,p);fs.renameSync(source,destination);
   }
  }
  p.state='preserved';io.write(f,p);return {environment:c.name,id,state:p.state,privateCopyPreserved:!!p.move,requiresReprepare:true,accountsChanged:false,identityChanged:false,clashModified:false,systemNetworkModified:false};
 }finally{release();}
});}
function pending(c){
 const dir=base(c);io.safe(dir);if(!fs.existsSync(dir))return [];
 const files=fs.readdirSync(dir);if(files.length>1024)throw Error('修复记录过多，请先检查');
 return files.filter(f=>/^\d+-[a-f0-9]{8}\.json$/.test(f)).map(f=>{io.safe(path.join(dir,f));const p=cfg.readJSON(path.join(dir,f));if(p.id!==f.slice(0,-5))throw Error('修复记录标识不一致');return p.environment===c.name&&p.state==='moving'?{id:p.id,state:p.state}:null;}).filter(Boolean);
}
module.exports={plan,apply,pending};
