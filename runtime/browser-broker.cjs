'use strict';
// The managed launcher owns this narrow broker OUTSIDE the Claude sandbox.
// A sandboxed child may request a validated browser navigation, never a command.
const http=require('node:http'),crypto=require('node:crypto');
const cfg=require('./config.cjs');
const PORT='CAC_BROWSER_BROKER_PORT',TOKEN='CAC_BROWSER_BROKER_TOKEN',MAX_BODY=20000;
const denied=()=>Error('专用浏览器交接失败；不会调用系统默认浏览器或在 Claude 的受限进程内启动 Firefox');
async function create(c,deps={}){
 const token=crypto.randomBytes(32).toString('hex'),hash=cfg.fingerprint(c);let busy=false,closed=false;
 const sockets=new Set();const server=http.createServer(async(req,res)=>{
  const reply=status=>{if(!res.destroyed){res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','Connection':'close'});res.end(status===200?'{}':'{"error":"browser-handoff-refused"}');}};
  if(closed||req.method!=='POST'||req.url!=='/navigate'||req.headers.origin||req.headers['content-type']!=='application/json'){req.resume();reply(403);return;}
  const auth=req.headers.authorization||'',expected='Bearer '+token;
  if(!/^Bearer [a-f0-9]{64}$/.test(auth)||!crypto.timingSafeEqual(Buffer.from(auth),Buffer.from(expected))){req.resume();reply(403);return;}
  if(busy){req.resume();reply(409);return;}
  busy=true;let size=0;const parts=[];
  try{
   for await(const part of req){size+=part.length;if(size>MAX_BODY)throw denied();parts.push(part);}
   const data=JSON.parse(Buffer.concat(parts));if(!data||Object.keys(data).join(',')!=='target'||typeof data.target!=='string')throw denied();
   const target=require('./browser.cjs').url(data.target);
   if(closed||cfg.fingerprint(cfg.load(c.name))!==hash)throw denied();
   await (deps.open||require('./browser.cjs').open)(c,target);reply(200);
  }catch{reply(503);}finally{busy=false;}
 });
 server.maxConnections=16;server.setTimeout(50000,s=>s.destroy());
 server.headersTimeout=5000;server.requestTimeout=10000;server.maxHeadersCount=12;
 server.on('connection',s=>{sockets.add(s);s.on('error',()=>{});s.on('close',()=>sockets.delete(s));});
 server.on('clientError',(_e,s)=>s.destroy());
 try{await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});}catch{server.close();throw denied();}
 const port=String(server.address().port);
 return {environment:{[PORT]:port,[TOKEN]:token},close(){if(closed)return;closed=true;server.close();server.closeIdleConnections();for(const s of sockets)s.destroy();}};
}
async function request(target,env=process.env,{timeoutMs=45000}={}){
 const port=env[PORT],token=env[TOKEN];if(!/^[0-9]{1,5}$/.test(port||'')||Number(port)<1024||Number(port)>65535||!/^[a-f0-9]{64}$/.test(token||''))throw denied();
 const data=JSON.stringify({target:require('./browser.cjs').url(target)});if(Buffer.byteLength(data)>MAX_BODY)throw denied();
 await new Promise((resolve,reject)=>{
  let done=false;const finish=error=>{if(done)return;done=true;clearTimeout(timer);error?reject(denied()):resolve();};
  const req=http.request({hostname:'127.0.0.1',port:Number(port),path:'/navigate',method:'POST',agent:false,maxHeaderSize:4096,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','Content-Length':Buffer.byteLength(data)}},res=>{res.resume();res.on('end',()=>finish(res.statusCode!==200));res.on('error',()=>finish(true));});
  const timer=setTimeout(()=>{req.destroy();finish(true);},timeoutMs);req.on('error',()=>finish(true));req.end(data);
 });
}
module.exports={create,request,PORT,TOKEN};
