'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {spawn}=require('node:child_process');
const readline=require('node:readline');
const node=fs.realpathSync(process.execPath);
const entry=path.resolve(__dirname,'../bin/cc-care-acp.cjs');
const agent=path.join(__dirname,'fixtures','acp-policy-agent.cjs');
const temp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'acp-policy-test-'));
const delay=ms=>new Promise(r=>setTimeout(r,ms));
function start(t, useDefault=false){
 const d=temp(), workspace=path.join(d,'workspace'), sibling=path.join(d,'outside'), log=path.join(d,'agent.log');
 fs.mkdirSync(workspace);fs.mkdirSync(sibling);fs.symlinkSync(sibling,path.join(workspace,'escape'),'dir');
 const c=spawn(node,[entry,'--agent',node,'--workspace',workspace,...(useDefault?[]:['--mode','restricted-v1']),'--',agent,log],{
  stdio:['pipe','pipe','pipe'],env:{PATH:'/usr/bin:/bin',HOME:d,ANTHROPIC_API_KEY:'synthetic-fake-token',CAC_HOME:d}
 });
 const messages=[];let stderr='';const out=readline.createInterface({input:c.stdout});out.on('line',line=>{try{messages.push(JSON.parse(line));}catch{messages.push({invalid:line})}});
 c.stderr.on('data',b=>{stderr+=b.toString()});c.stdin.on('error',()=>{});
 let exit=null;const closed=new Promise(r=>c.once('close',(code,signal)=>{exit={code,signal};r(exit)}));
 t.after(async()=>{c.stdin.end();await Promise.race([closed,delay(1500).then(()=>c.kill('SIGKILL'))]);out.close();fs.rmSync(d,{recursive:true,force:true});});
 const send=m=>c.stdin.write(JSON.stringify({jsonrpc:'2.0',...m})+'\n');
 const find=async pred=>{for(let i=0;i<100;i++){const v=messages.find(pred);if(v)return v;if(exit)break;await delay(20);}throw Error('Timed out waiting for valid message: '+stderr)};
 const events=()=>fs.existsSync(log)?fs.readFileSync(log,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[];
 async function deny(id, predicate){
  // Restricted policy violations terminate the launcher and do not relay payloads.
  const deadline=Date.now()+5500;
  while(Date.now()<deadline && !exit) await delay(20);
  assert.ok(exit&&(exit.code!==0||exit.signal),'Expected nonzero fail-closed exit: '+stderr);
  assert.equal(messages.some(predicate),false,'Prohibited data reached client');
 }
 return {workspace,sibling,send,find,events,deny,messages,c,closed};
}
async function init(c){
 c.send({id:1,method:'initialize',params:{protocolVersion:1,clientCapabilities:{fs:{readTextFile:true,writeTextFile:true},terminal:true},clientInfo:{name:'mock',version:'1'}}});
 assert.equal((await c.find(m=>m.id===1)).result.protocolVersion,1);
 assert.deepEqual(c.events().find(m=>m.method==='initialize').capabilities,{});
}
async function session(c,id=2){
 c.send({id,method:'session/new',params:{cwd:c.workspace,mcpServers:[]}});
 return (await c.find(m=>m.id===id)).result.sessionId;
}
const prompt=(c,s,text,id=3)=>c.send({id,method:'session/prompt',params:{sessionId:s,prompt:[{type:'text',text}]}});
test('restricted v1 authorized permission reply and cancellation', {timeout:12000},async t=>{
 const c=start(t);await init(c);const s=await session(c);prompt(c,s,'permission');
 const permission=await c.find(m=>m.method==='session/request_permission');
 assert.equal(permission.params.sessionId,s);
 c.send({id:permission.id,result:{outcome:{outcome:'selected',optionId:'deny'}}});
 assert.equal((await c.find(m=>m.id===3)).result.stopReason,'end_turn');
 prompt(c,s,'wait',4);await c.find(m=>m.method==='session/update'&&m.params.update.content.text==='waiting');
 c.send({method:'session/cancel',params:{sessionId:s}});
 assert.equal((await c.find(m=>m.id===4)).result.stopReason,'cancelled');
});
for(const [name,create] of [
 ['outside cwd',c=>({cwd:c.sibling,mcpServers:[]})],
 ['symlink workspace escape',c=>({cwd:path.join(c.workspace,'escape'),mcpServers:[]})],
 ['client-supplied MCP',c=>({cwd:c.workspace,mcpServers:[{name:'synthetic',command:node,args:[],env:[]} ]})]
]){
 test('restricted denies '+name,{timeout:10000},async t=>{
  const c=start(t);await init(c);c.send({id:2,method:'session/new',params:create(c)});
  await c.deny(2,m=>m.id===2&&m.result);
  assert.equal(c.events().some(m=>m.method==='session/new'),false);
 });
}
test('restricted denies unknown sessions without forwarding prompt',{timeout:12000},async t=>{
 const c=start(t);await init(c);await session(c);
 prompt(c,'another-session','hello');await c.deny(3,m=>m.id===3&&m.result);
 assert.equal(c.events().some(m=>m.method==='session/prompt'),false);
});
test('restricted denies unmatched permission response',{timeout:12000},async t=>{
 const c=start(t);await init(c);const s=await session(c);prompt(c,s,'permission');
 await c.find(m=>m.method==='session/request_permission');
 c.send({id:99,result:{outcome:{outcome:'selected',optionId:'deny'}}});
 await c.deny(99,m=>m.id===3&&m.result);
 assert.equal(c.events().some(m=>m.id===99),false);
});
for(const [name,text,prohibited] of [
 ['host file callback','host-read',m=>m.method==='fs/read_text_file'],
 ['host terminal callback','host-terminal',m=>m.method==='terminal/create'],
 ['host MCP callback','host-mcp',m=>m.method==='mcp/call_tool'],
 ['wrong-session update','wrong-session',m=>m.params?.sessionId==='not-owned'],
 ['malformed content','malformed-content',m=>m.params?.update?.content===12345],
 ['malformed permission','malformed-permission',m=>m.id===94],
 ['malformed backend message','malformed-backend',m=>m.invalid!==undefined],
 ['oversized backend frame','oversized-backend',m=>m.params?.update?.content?.text?.length>1000000]
]){
 test('restricted blocks '+name,{timeout:12000},async t=>{
  const c=start(t);await init(c);const s=await session(c);prompt(c,s,text);
  await c.deny(3,prohibited);
 });
}
test('restricted malformed client frame is not forwarded',{timeout:12000},async t=>{
 const c=start(t);await init(c);
 c.c.stdin.write('not valid json\n');
 await c.deny(null,m=>m.error?.message==='UNEXPECTED INPUT FORWARDED');
});
test('restricted concurrent processes retain independent sessions',{timeout:15000},async t=>{
 const a=start(t),b=start(t);await Promise.all([init(a),init(b)]);const sa=await session(a),sb=await session(b);
 await session(a,7); // Only a owns its second session.
 assert.equal(sa,sb);prompt(b,'synthetic-2','hello');
 await b.deny(3,m=>m.id===3&&m.result);
 prompt(a,'synthetic-2','hello');
 assert.equal((await a.find(m=>m.id===3)).result.stopReason,'end_turn');
});
test('restricted denies oversized client frame before forwarding',{timeout:12000},async t=>{
 const c=start(t);await init(c);const s=await session(c);
 prompt(c,s,'x'.repeat(1024*1024*2));
 await c.deny(3,m=>m.id===3&&m.result);
 assert.equal(c.events().some(m=>m.method==='session/prompt'),false);
});
test('restricted rejects permission decision not offered by backend',{timeout:12000},async t=>{
 const c=start(t);await init(c);const s=await session(c);prompt(c,s,'permission');
 const p=await c.find(m=>m.method==='session/request_permission');
 c.send({id:p.id,result:{outcome:{outcome:'selected',optionId:'invented'}}});
 await c.deny(p.id,m=>m.id===3&&m.result);
 assert.equal(c.events().some(m=>m.method==='response'),false);
});
test('restricted canonicalizes in-workspace symlink before agent launch request',{timeout:12000},async t=>{
 const c=start(t);await init(c);
 const sub=path.join(c.workspace,'sub');fs.mkdirSync(sub);const alias=path.join(c.workspace,'alias');fs.symlinkSync(sub,alias,'dir');
 c.send({id:2,method:'session/new',params:{cwd:alias,mcpServers:[]}});
 assert.ok((await c.find(m=>m.id===2)).result.sessionId);
 assert.equal(c.events().find(m=>m.method==='session/new').cwd,fs.realpathSync(sub));
});

// These tests deliberately hold frontend stdin open until launcher exits.
const processFixture=path.join(__dirname,'fixtures','acp-process-agent.cjs');
function running(pid){
 if(!Number.isInteger(pid))return false;
 try{process.kill(pid,0);}catch(e){if(e.code==='ESRCH')return false;throw e;}
 // A killed detached descendant may briefly be an unreaped zombie in CI.
 if(process.platform==='linux'){
  try{if(/\) Z\s/.test(fs.readFileSync('/proc/'+pid+'/stat','utf8')))return false;}catch{}
 }
 return true;
}
function processCase(t,mode){
 const workspace=temp(),pids=path.join(workspace,'pids.json');
 const child=spawn(node,[entry,'--agent',node,'--workspace',workspace,'--mode','restricted-v1','--',processFixture,mode,pids],{stdio:['pipe','pipe','pipe']});
 let stderr='',stdout='',exit=null;
 child.stderr.on('data',b=>stderr+=String(b));child.stdout.on('data',b=>stdout+=String(b));child.stdin.on('error',()=>{});
 const done=new Promise(r=>child.once('close',(code,signal)=>{exit={code,signal};r(exit)}));
 const readPids=()=>{try{return JSON.parse(fs.readFileSync(pids,'utf8'))}catch{return {}}};
 const wait=async pred=>{const until=Date.now()+5500;while(Date.now()<until){if(pred())return;await delay(20);}throw Error('Lifecycle timeout: '+stderr);};
 t.after(async()=>{
  // Only fixture-written PIDs are eligible for cleanup; never use host processes.
  for(const pid of Object.values(readPids()))if(running(pid))try{process.kill(pid,'SIGKILL')}catch{}
  child.stdin.end();if(!exit)child.kill('SIGKILL');await Promise.race([done,delay(1000)]);
  fs.rmSync(workspace,{recursive:true,force:true});
 });
 const send=data=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...data})+'\n');
 return {child,readPids,wait,send,workspace,get exit(){return exit},get stdout(){return stdout}};
}
test('launcher cleans process group when backend exits with descendant holding stdio', {timeout:12000},async t=>{
 const c=processCase(t,'descendant');
 await c.wait(()=>Number.isInteger(c.readPids().child));await c.wait(()=>c.exit!==null);
 assert.equal(running(c.readPids().child),false,'agent descendant survived launcher exit');
});
test('launcher cleans backend when frontend closes stdout but leaves stdin open',{timeout:12000},async t=>{
 const c=processCase(t,'epipe');
 await c.wait(()=>Number.isInteger(c.readPids().agent));
 c.send({id:1,method:'initialize',params:{protocolVersion:1,clientCapabilities:{}}});
 await c.wait(()=>c.stdout.includes('"protocolVersion":1'));
 c.send({id:2,method:'session/new',params:{cwd:c.workspace,mcpServers:[]}});
 await c.wait(()=>c.stdout.includes('sessionId'));
 c.child.stdout.destroy();
 c.send({id:3,method:'session/prompt',params:{sessionId:'s',prompt:[{type:'text',text:'synthetic'}]}});
 await c.wait(()=>c.exit!==null);
 assert.notEqual(c.exit.code,0);
 assert.equal(running(c.readPids().agent),false,'backend survived frontend disconnect');
});

test('restricted rejects incomplete client frame on EOF',{timeout:12000},async t=>{
 const c=start(t);await init(c);c.c.stdin.end('{"jsonrpc":"2.0","id":33');
 await c.deny(33,m=>m.id===33);
});
test('restricted rejects incomplete backend frame on clean exit',{timeout:12000},async t=>{
 const c=processCase(t,'incomplete-output');await c.wait(()=>c.exit!==null);
 assert.notEqual(c.exit.code,0);assert.equal(c.stdout,'');
});

const select=(c,s,value,id=30,configId='model')=>c.send({id,method:'session/set_config_option',params:{sessionId:s,configId,value}});
test('restricted default advertises safe model options and allows exact idle selection',{timeout:12000},async t=>{
 const c=start(t,true);await init(c);const s=await session(c);
 const result=await c.find(m=>m.id===2);
 assert.deepEqual(result.result.configOptions.map(o=>o.id),['model']);
 assert.equal(result.result.configOptions[0].currentValue,s+'-a');
 assert.equal(c.messages.some(m=>m.params?.sessionId==='not-established'),false);
 select(c,s,s+'-b');const changed=await c.find(m=>m.id===30);
 assert.deepEqual(changed.result.configOptions.map(o=>o.id),['model']);
 assert.equal(changed.result.configOptions[0].currentValue,s+'-b');
 assert.equal(c.events().filter(m=>m.method==='session/set_config_option').length,1);
 prompt(c,s,'hello',31);assert.equal((await c.find(m=>m.id===31)).result.stopReason,'end_turn');
});
for(const [name,choose] of [
 ['unadvertised model', (c,s)=>select(c,s,'unadvertised')],
 ['cross-session model option', async(c,s)=>{const other=await session(c,7);select(c,s,other+'-b');}],
 ['permission mode', (c,s)=>select(c,s,'unrestricted',30,'mode')],
 ['active prompt', async(c,s)=>{prompt(c,s,'wait',4);await c.find(m=>m.method==='session/update'&&m.params.update.content?.text==='waiting');select(c,s,s+'-b');}]
]){
 test('restricted refuses '+name+' config selection',{timeout:12000},async t=>{
  const c=start(t);await init(c);const s=await session(c);await choose(c,s);
  await c.deny(30,m=>m.id===30&&m.result);
  assert.equal(c.events().some(m=>m.method==='session/set_config_option'),false);
 });
}
test('restricted rejects success response that does not match selected model',{timeout:12000},async t=>{
 const c=start(t);await init(c);await session(c);await session(c,7);const s=await session(c,8);
 assert.equal(s,'synthetic-3');select(c,s,s+'-b');await c.deny(30,m=>m.id===30&&m.result);
 assert.equal(c.events().filter(m=>m.method==='session/set_config_option').length,1);
});
test('restricted denies unsolicited config notice for unknown session',{timeout:12000},async t=>{
 const c=start(t);await init(c);const s=await session(c);prompt(c,s,'foreign-config');
 await c.deny(3,m=>m.params?.sessionId==='not-established');
});
test('restricted strips permission configurations in owned-session notification',{timeout:12000},async t=>{
 const c=start(t);await init(c);const s=await session(c);prompt(c,s,'owned-config');
 const notice=await c.find(m=>m.method==='session/update'&&m.params.update.sessionUpdate==='config_option_update');
 assert.deepEqual(notice.params.update.configOptions.map(o=>o.id),['model']);
 assert.equal((await c.find(m=>m.id===3)).result.stopReason,'end_turn');
 select(c,s,'unrestricted',30,'mode');await c.deny(30,m=>m.id===30&&m.result);
 assert.equal(c.events().some(m=>m.method==='session/set_config_option'),false);
});

test('restricted fails closed when backend stops accepting stdin while frontend open',{timeout:12000},async t=>{
 const c=processCase(t,'backend-stdin-closed');
 await c.wait(()=>Number.isInteger(c.readPids().agent));
 c.send({id:1,method:'initialize',params:{protocolVersion:1,clientCapabilities:{}}});
 await c.wait(()=>c.exit!==null);
 assert.notEqual(c.exit.code,0);
 assert.equal(running(c.readPids().agent),false);
 assert.equal(c.stdout,'');
});

test('restricted backend error response removes arbitrary data and extension fields',{timeout:12000},async t=>{
 const c=start(t);await init(c);const s=await session(c);prompt(c,s,'error-with-data');
 const response=await c.find(m=>m.id===3);
 assert.deepEqual(response.error,{code:-32001,message:'Synthetic error'});
 assert.equal(JSON.stringify(c.messages).includes('TEST-ONLY-SENTINEL'),false);
 assert.equal(JSON.stringify(c.messages).includes('TEST-ONLY-DEBUG'),false);
 prompt(c,s,'hello',4);assert.equal((await c.find(m=>m.id===4)).result.stopReason,'end_turn');
});
test('restricted clean backend EOF with complete but unanswered request fails closed',{timeout:12000},async t=>{
 const c=start(t);await init(c);const s=await session(c);prompt(c,s,'pending-eof');
 await c.deny(3,m=>m.id===3&&m.result);
 assert.equal(c.events().some(m=>m.method==='session/prompt'&&m.id===3),true);
});
