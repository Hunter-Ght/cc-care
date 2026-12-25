'use strict';
// Honest per-entry observations. Read-only status never creates launch permission.
const fs=require('node:fs'),path=require('node:path'),cfg=require('./config.cjs'),io=require('./local-data-fs.cjs');
function repairs(c){try{return {pendingRepairs:require('./protection-repair.cjs').pending(c),repairHistoryState:'read'};}catch{return {pendingRepairs:[],repairHistoryState:'unavailable'};}}
const diagnosticFile=c=>path.join(cfg.envDir(c.name),'protection','dns-check.json');
function readDNS(c,live){
 try{const f=diagnosticFile(c);io.safe(f);const s=fs.lstatSync(f);if(!s.isFile()||s.size>16384||(require('./platform/posix.cjs').mode(s)&0o077))throw Error();const v=cfg.readJSON(f);if(v.schema!==1||v.profileHash!==cfg.fingerprint(c)||v.guardPID!==live.pid||v.networkGeneration!==(live.networkObservation?.generation??null)||!live.routeFresh||!Number.isFinite(v.expiresAt)||Date.now()>=v.expiresAt)throw Error();return {state:v.passed?'passed':'unknown',detail:v.passed?'最近一次专用 DNS 入口检查与所测出口一致；未覆盖全部应用路径。':'专用 DNS 检查没有完成或未与出口一致，请查看记录。',measuredAt:v.measuredAt,scope:'selected-private-dns-paths-only',noLeakClaim:false};}catch{return {state:'unknown',detail:'尚无当前连接的专用 DNS 网络实测；不等于已发现泄漏。',noLeakClaim:false};}
}
function report(c,prepared,live){
 const monitor=live.protectionObservation,route=live.routeFresh===true,blocked=monitor?.state==='blocked';
 const isContainer=(prepared.claudeBackend||(()=>{try{return require('./strict-container.cjs').backend(c.name);}catch{return 'native';}})())==='container';
 const row=(id,title,ready,detail)=>({id,title,state:!ready?'needs-setup':'prepared',detail:!ready?'请先完成这条路径的准备。':detail,observedAt:live.observedAt,expiresAt:live.expiresAt,authenticatedTested:false});
 const paths=isContainer?[
  row('cli','Claude 命令行（隔离容器）',prepared.privacyReady&&prepared.browserReady,'在隔离容器内运行 Linux 版 Claude，仅经本环境 Guard 联网（兼容 Cindy 与终端）。启动时核对容器软件与镜像。'),
  row('vscode','VSCode Claude 插件',prepared.vscodeReady,prepared.vscodeReady?'专用 VSCode 窗口配合容器后端运行，并启用受限 IDE 联动桥。':'纯容器模式未配置专用 VSCode 插件；终端与 Cindy 可直接使用。'),
  row('firefox','登录用 Firefox',prepared.browserReady,'启动时实测时区、语言和定位策略，通过后才打开外部页面。')
 ]:[
  row('cli','Claude 命令行',prepared.privacyReady,'程序保护已准备；启动时核对本地账号。尚未验证登录后的回复。'),
  row('vscode','VSCode Claude 插件',prepared.privacyReady&&prepared.vscodeReady,'插件保护已准备；普通 VSCode 内置浏览器不在保护范围。'),
  row('firefox','登录用 Firefox',prepared.browserReady,'启动时实测时区、语言和定位策略，通过后才打开外部页面。')
 ];
 return {schema:1,environment:c.name,claudeBackend:isContainer?'container':'native',profileHash:cfg.fingerprint(c),observedAt:live.observedAt,connection:{state:route&&!blocked?'ready':'blocked',scope:'managed-https-connect'},paths,monitor:monitor||(live.serviceLoaded===false?{state:'stopped',reason:'后台尚未启动。启动保护并检查连接后，开始持续核对。'}:{state:'unknown',reason:'后台尚未提供持续核对结果，请检查后台版本。'}),dns:readDNS(c,live),exitHistory:require('./exit-history.cjs').summary(c),...repairs(c),boundaries:['应用 DNS／UDP 全链路抓包尚未验证','账号在受管启动时核对；不代表逐条请求核对','不是整机防火墙，原生调用及开发工具网络另有边界'],systemNetworkModified:false};
}
async function checkDNS(c){
 if(c.probeUrl!=='https://www.cloudflare.com/cdn-cgi/trace')throw Error('此诊断只允许固定的 Cloudflare 出口探测地址');
 const guard=require('./guard.cjs');io.write(diagnosticFile(c),{schema:1,profileHash:cfg.fingerprint(c),guardPID:null,networkGeneration:null,passed:false,state:'checking',measuredAt:new Date().toISOString(),expiresAt:Date.now()+300000,noLeakClaim:false});const before=await guard.status(c);if(before.state!=='ready'||Date.now()>=before.expiresAt||before.configHash!==cfg.fingerprint(c))throw Error('请先恢复当前专用连接，再检查 DNS');
 const measured=await require('./dns-check.cjs').check(c),after=await guard.status(c);if(after.state!=='ready'||Date.now()>=after.expiresAt||before.pid!==after.pid||before.ip!==after.ip||after.configHash!==before.configHash||after.networkObservation?.generation!==before.networkObservation?.generation)throw Error('检查期间连接发生变化，请重新检查');
 const value={...measured,schema:1,profileHash:cfg.fingerprint(c),guardPID:after.pid,networkGeneration:after.networkObservation?.generation??null,measuredAt:new Date().toISOString(),expiresAt:Date.now()+5*60*1000,targets:['www.cloudflare.com','whoami.cloudflare'],scope:'selected-private-dns-paths-only',noLeakClaim:false};io.write(diagnosticFile(c),value);return value;
}
module.exports={report,checkDNS,readDNS};
