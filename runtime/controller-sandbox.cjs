'use strict';
const fs=require('node:fs'),path=require('node:path');
function networkMode(c,options={}){
  if(options.networkMode)return require('./cli-network-sandbox.cjs').validateMode(options.networkMode);
  if(!c?.name)return 'standard';
  return require('./cli-network-sandbox.cjs').read(c.name).mode;
}
function policy(c,options={}) {
  const clauses=[];
  if(networkMode(c,options)==='strict'){
    // Kernel-level anti-bypass egress lock: deny every direct external TCP/UDP
    // IPv4/IPv6 outbound connection while keeping loopback (Guard inlet, OAuth
    // callback and local dev servers) reachable. The deny rules appended below
    // (controller, developer-download listener) still take precedence.
    clauses.push('(deny network-outbound (remote ip "*:*"))');
    clauses.push('(allow network-outbound (remote ip "localhost:*"))');
  }
  // Per-start credentials and the generated configuration that embeds them.
  const secretFiles=[...(require('./engine-access.cjs').enabled(c)?['access.json','config.yaml']:[]),...(c?.engine?.devAcceleration?.port!==undefined?['dev-access.json','config.yaml']:[])];
  if(secretFiles.length){
    const base=path.join(require('./config.cjs').envDir(c.name),'private-engine');
    for(const name of new Set(secretFiles)){
      const file=path.join(base,name),files=new Set([file]);try{files.add(fs.realpathSync(file));}catch{}
      for(const value of files)clauses.push('(deny file-read* file-write* (literal '+JSON.stringify(value)+'))');
    }
  }
  // The developer-download listener leaves through the transit, not the final
  // exit. Only Guard may use it; Claude and its children are refused even though
  // the listener also requires credentials they cannot read.
  const devPort=c?.engine?.devAcceleration?.port;
  if(devPort!==undefined){
    if(!Number.isInteger(devPort)||devPort<1024||devPort>65535)throw Error('开发下载加速端口无效');
    clauses.push('(deny network-outbound (remote tcp '+JSON.stringify('localhost:'+devPort)+'))');
  }
  // Party sockets change on restart. Restrict known control sockets for this UID,
  // as well as the exact selected path, so a stale saved socket cannot weaken it.
  const uid=process.getuid?.();
  if(Number.isInteger(uid))for(const regex of [
    '^(/private)?/tmp/mihomo-party(-admin|-'+uid+'(-[0-9]+)?)?[.]sock$',
    '^(/private)?/tmp/verge/verge-mihomo[.]sock$',
    '^(/private)?/var/run/clash-verge-service/users/'+uid+'/verge-mihomo[.]sock$'
  ])clauses.push('(deny network-outbound (remote unix-socket (regex #'+JSON.stringify(regex)+')))');
  if(c.controller?.socketPath){
    const original=c.controller.socketPath;
    if(!path.isAbsolute(original)||/[\0\r\n]/.test(original))throw Error('控制接口路径无效');
    const candidates=new Set([original]);
    try{candidates.add(fs.realpathSync(original));}catch{}
    if(original.startsWith('/tmp/'))candidates.add('/private'+original);
    if(original.startsWith('/var/'))candidates.add('/private'+original);
    for(const value of candidates)clauses.push('(deny network-outbound (remote unix-socket (literal '+JSON.stringify(value)+')))');
  }else{
    const u=new URL(c.controller?.url||'');
    if(!['localhost','127.0.0.1','[::1]'].includes(u.hostname)||u.protocol!=='http:')throw Error('控制接口必须是本机地址');
    clauses.push('(deny network-outbound (remote tcp '+JSON.stringify('localhost:'+(u.port||'80'))+'))');
  }
  return '(version 1)\n(allow default)\n'+clauses.join('\n')+'\n';
}
function command(c,executable,args,options={}) {
  if(c.mode!=='guarded')return {executable,args};
  // Windows: opening Claude waits for its Windows privacy verification and
  // browser handoff (runtime/platform/support.cjs claudeTerminal).
  if(process.platform==='win32')throw Error('Windows 版暂不支持打开 Claude；不会以未受保护的方式启动');
  if(process.platform!=='darwin')throw Error('此受管启动入口需要 macOS 控制口沙箱；不会降级为不受限制的进程');
  fs.accessSync('/usr/bin/sandbox-exec',fs.constants.X_OK);
  return {executable:'/usr/bin/sandbox-exec',args:['-p',policy(c,options),executable,...args]};
}
module.exports={policy,command,networkMode};
