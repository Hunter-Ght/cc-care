'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawn,spawnSync}=require('node:child_process');
const readline=require('node:readline');
const root=path.resolve(__dirname,'..');
const entry=path.join(root,'bin','cc-care-acp.cjs');
const cli=path.join(root,'bin','cac.cjs');
const fixture=path.join(__dirname,'fixtures','acp-mock-agent.cjs');
const node=fs.realpathSync(process.execPath);
const temporary=()=>fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'cc-care-acp-test-')));
const command=(workspace)=>['--agent',node,'--workspace',workspace,'--mode','transparent','--',fixture];

function connect(t, workspace, throughCli=false){
 const child=spawn(node,throughCli?[cli,'acp',...command(workspace)]:[entry,...command(workspace)],{stdio:['pipe','pipe','pipe'],env:{PATH:process.env.PATH,HOME:workspace,CAC_HOME:workspace,ANTHROPIC_API_KEY:'synthetic-never-valid',ACP_FIXTURE_SECRET:'sentinel'}});
 const msgs=[]; let stderr=''; const waiters=[];
 const lines=readline.createInterface({input:child.stdout});
 child.stderr.on('data',b=>{stderr+=b.toString();});
 child.stdin.on('error',e=>{stderr+=' stdin: '+e.message;});
 lines.on('line',l=>{let m;try{m=JSON.parse(l)}catch{m={invalid:l}};msgs.push(m);for(const w of [...waiters])w();});
 const wait=(pred)=>new Promise((res,rej)=>{
   let timer; const poll=()=>{const idx=msgs.findIndex(pred);if(idx>=0){clearTimeout(timer);waiters.splice(waiters.indexOf(poll),1);res(msgs.splice(idx,1)[0]);}};
   timer=setTimeout(()=>{waiters.splice(waiters.indexOf(poll),1);rej(new Error('ACP response timeout; stderr='+stderr));},3000);
   waiters.push(poll);poll();
 });
 t.after(async()=>{child.stdin.end();if(child.exitCode===null){await Promise.race([new Promise(r=>child.once('exit',r)),new Promise(r=>setTimeout(()=>{child.kill();r()},1000))]);}lines.close();});
 return {child,msgs,send:m=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...m})+'\n'),wait};
}
async function initialize(c,workspace){
 c.send({id:1,method:'initialize',params:{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'synthetic-client',version:'1'}}});
 let response=await c.wait(m=>m.id===1); assert.equal(response.result.protocolVersion,1);
 c.send({id:2,method:'session/new',params:{cwd:workspace,mcpServers:[]}});
 response=await c.wait(m=>m.id===2);assert.ok(response.result.sessionId);return response.result.sessionId;
}
const prompt=(c,id,sessionId,text)=>c.send({id,method:'session/prompt',params:{sessionId,prompt:[{type:'text',text}]}});
const chunk=(c,sessionId)=>c.wait(m=>m.method==='session/update'&&m.params.sessionId===sessionId);

test('ACP user entry preserves protocol handshake, text streaming, permission exchange and cancellation', {timeout:15000},async t=>{
 const workspace=temporary();t.after(()=>fs.rmSync(workspace,{recursive:true,force:true}));const c=connect(t,workspace,true);
 const s=await initialize(c,workspace);
 prompt(c,3,s,'hello');
 const a=await chunk(c,s), b=await chunk(c,s);
 assert.equal(a.params.update.content.text+b.params.update.content.text,'synthetic response');
 assert.equal((await c.wait(m=>m.id===3)).result.stopReason,'end_turn');
 prompt(c,4,s,'request-permission');
 const q=await c.wait(m=>m.method==='session/request_permission');assert.equal(q.params.sessionId,s);assert.equal(q.params.toolCall.toolCallId,'synthetic-tool');
 c.send({id:q.id,result:{outcome:{outcome:'selected',optionId:'reject-once'}}});
 assert.equal((await chunk(c,s)).params.update.content.text,'denied (simulated)');
 assert.equal((await c.wait(m=>m.id===4)).result.stopReason,'end_turn');
 prompt(c,5,s,'wait-for-cancel');
 assert.equal((await chunk(c,s)).params.update.content.text,'waiting');
 c.send({method:'session/cancel',params:{sessionId:s}});
 assert.equal((await c.wait(m=>m.id===5)).result.stopReason,'cancelled');
 assert.equal(c.msgs.some(m=>m.invalid),false);
});

test('ACP standalone entry isolates child home and strips synthetic credential env', {timeout:12000},async t=>{
 const workspace=temporary();t.after(()=>fs.rmSync(workspace,{recursive:true,force:true}));const c=connect(t,workspace);
 const s=await initialize(c,workspace);
 prompt(c,3,s,'isolation-check');
 const p=JSON.parse((await chunk(c,s)).params.update.content.text);
 assert.equal(p.cwd,workspace);assert.equal(p.homeExists,true);assert.notEqual(p.home,workspace);
 assert.equal(p.testSecretPresent,false);assert.equal(p.apiKeyPresent,false);assert.equal(p.productionStatePresent,false);
 assert.equal((await c.wait(m=>m.id===3)).result.stopReason,'end_turn');
 c.child.stdin.write('not-json\n');
 assert.equal((await c.wait(m=>m.id===null)).error.code,-32700);
 c.send({id:8,method:'session/prompt',params:{sessionId:'not-created',prompt:[]}});
 assert.equal((await c.wait(m=>m.id===8)).error.code,-32602);
 c.send({id:9,method:'session/new',params:{cwd:path.join(workspace,'different'),mcpServers:[]}});
 assert.equal((await c.wait(m=>m.id===9)).error.code,-32602);
});

test('ACP invalid launch inputs fail closed with no protocol stdout', {timeout:12000},t=>{
 const w=temporary();t.after(()=>fs.rmSync(w,{recursive:true,force:true}));
 for(const args of [
  ['--env'],
  ['--agent','node','--workspace',w],
  ['--agent',path.join(w,'missing'),'--workspace',w],
  ['--agent',node,'--workspace','relative'],
  ['--agent',node,'--workspace',path.join(w,'missing')],
 ]){
  const r=spawnSync(node,[entry,...args],{timeout:3000,encoding:'utf8'});
  assert.equal(r.error,undefined);assert.notEqual(r.status,0);assert.equal(r.stdout,'');
 }
});

test('ACP canonical workspace check rejects a symlink to filesystem root', {skip:process.platform==='win32',timeout:10000},t=>{
 const w=temporary();t.after(()=>fs.rmSync(w,{recursive:true,force:true}));
 const link=path.join(w,'root-link');fs.symlinkSync(path.parse(w).root,link,'dir');
 const r=spawnSync(node,[entry,...command(link)],{timeout:3000,encoding:'utf8'});
 assert.equal(r.error,undefined);assert.notEqual(r.status,0);assert.equal(r.stdout,'');
});

test('ACP cleans temporary home and terminates unresponsive backend on frontend EOF', {skip:process.platform==='win32',timeout:12000},async t=>{
 const w=temporary();t.after(()=>fs.rmSync(w,{recursive:true,force:true}));
 const daemon=path.join(w,'stubborn.cjs');
 fs.writeFileSync(daemon,"process.on('SIGTERM',()=>{});process.stdin.resume();process.stdin.on('end',()=>{});console.log(JSON.stringify({home:process.env.HOME}));setInterval(()=>{},1000);\n");
 const child=spawn(node,[entry,'--agent',node,'--workspace',w,'--mode','transparent','--',daemon],{stdio:['pipe','pipe','pipe']});
 t.after(()=>{if(child.exitCode===null)child.kill('SIGKILL')});
 const lines=readline.createInterface({input:child.stdout});t.after(()=>lines.close());
 const data=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('fixture startup timeout')),3000);lines.once('line',line=>{clearTimeout(timer);resolve(JSON.parse(line))});});
 assert.ok(fs.existsSync(data.home));
 const exit=new Promise(resolve=>child.once('close',resolve));child.stdin.end();
 const code=await exit;assert.notEqual(code,0);assert.equal(fs.existsSync(data.home),false);
});
