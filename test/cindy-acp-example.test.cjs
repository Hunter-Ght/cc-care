'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawn,spawnSync}=require('node:child_process');
const readline=require('node:readline');

const repo=path.resolve(__dirname,'..');
const node=fs.realpathSync(process.execPath);
const fixture=path.join(repo,'test','fixtures','acp-mock-agent.cjs');
const gateway=path.join(repo,'bin','cc-care-acp.cjs');
function setup(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'cindy-acp-example-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const plugin=path.join(root,'plugin');
  fs.cpSync(path.join(repo,'examples','cindy-acp'),plugin,{recursive:true,filter:src=>path.basename(src)!=='config.local.json'});
  const workspace=path.join(root,'workspace');
  fs.mkdirSync(workspace);
  const config={node,gateway,agent:node,workspace,agentArgs:[fixture]};
  const save=(value=config)=>fs.writeFileSync(path.join(plugin,'config.local.json'),JSON.stringify(value));
  return {root,plugin,workspace,config,save};
}
const req=JSON.stringify({jsonrpc:'2.0',id:1,method:'detect'})+'\n';
function run(plugin, entry,args=[],input=''){
  const result=spawnSync(node,[path.join(plugin,entry),...args],{input,encoding:'utf8',timeout:5000});
  assert.equal(result.error,undefined);return result;
}
function detect(plugin) {
  const r=run(plugin,'worker.js',[],req);
  assert.equal(r.status,0);
  assert.equal(r.stderr,'');
  return JSON.parse(r.stdout).result;
}

test('Cindy ACP example manifest matches executable entry and local-only declaration',t=>{
 const {plugin}=setup(t);
 const m=JSON.parse(fs.readFileSync(path.join(plugin,'ghost.json')));
 assert.equal(m.schemaVersion,3);
 assert.equal(m.harnesses[0].protocol,'acp');
 assert.ok(m.node.entries.includes(m.harnesses[0].entry));
 assert.equal(m.node.inheritEnv,undefined);
 assert.equal(m.harnesses[0].hostModelRouting,undefined);
 for(const name of [m.entry,m.node.entry,...m.node.entries])
   assert.ok(fs.statSync(path.join(plugin,name)).isFile());
});

test('Cindy worker detects only valid explicit config; local engine rejects invalid config and remote/guest flags',t=>{
  const p=setup(t);
  assert.equal(detect(p.plugin).available,false);
  assert.equal(run(p.plugin,'engine.js').status,1);
  for(const value of [
    {...p.config,agent:'relative'},
    {...p.config,agent:path.join(p.root,'missing')},
    {...p.config,workspace:p.config.gateway},
    {...p.config,workspace:path.parse(p.workspace).root},
    {...p.config,agentArgs:['okay',42]},
    {...p.config,secret:'synthetic-untrusted-field'},
    {...p.config,adapter:node,claudeExecutable:node},
    {...p.config,claudeExecutable:node},
    {...p.config,agent:undefined,adapter:node},
    {...p.config,agent:undefined,claudeExecutable:node},
    {...p.config,agent:undefined,adapter:'relative',claudeExecutable:node},
    {...p.config,agent:undefined,adapter:node,claudeExecutable:path.join(p.root,'missing')},
  ]) {
    p.save(value);assert.equal(detect(p.plugin).available,false);
    const r=run(p.plugin,'engine.js');assert.equal(r.status,1);assert.equal(r.stdout,'');
  }
  p.save();assert.equal(detect(p.plugin).available,true);
  for(const flag of ['--cindy-remote-workspace','--cindy-guest-workspace','--cindy-account-dir','--unknown']) {
    const r=run(p.plugin,'engine.js',[flag]);
    assert.equal(r.status,1);assert.equal(r.stdout,'');
  }
});

function connect(t,p){
 const child=spawn(node,[path.join(p.plugin,'engine.js')],{
   stdio:['pipe','pipe','pipe'],
   env:{PATH:process.env.PATH,HOME:p.root,CAC_HOME:p.root,ANTHROPIC_API_KEY:'synthetic-not-a-key',
     CINDY_HOST_MODEL_PROXY_TOKEN:'synthetic-token',ACP_FIXTURE_SECRET:'synthetic-secret',CLAUDE_CODE_EXECUTABLE:'/synthetic/untrusted-inherited'},
 });
 const messages=[];const waiters=new Set();let stderr='';
 child.stderr.on('data',x=>{stderr+=x.toString()});
 child.stdin.on('error',()=>{});
 const closed=new Promise(resolve=>child.once('close',(code,signal)=>resolve({code,signal})));
 const lines=readline.createInterface({input:child.stdout});
 lines.on('line',line=>{messages.push(JSON.parse(line));for(const w of [...waiters]) w();});
 function wait(predicate) {
   return new Promise((resolve,reject)=>{
     const check=()=>{const index=messages.findIndex(predicate);if(index!==-1){clearTimeout(timer);waiters.delete(check);resolve(messages.splice(index,1)[0]);}};
     const timer=setTimeout(()=>{waiters.delete(check);reject(Error('ACP response timeout: '+stderr))},3000);
     waiters.add(check);check();
   });
 }
 t.after(async()=>{
   child.stdin.end();
   if(child.exitCode===null && child.signalCode===null) {
     child.kill('SIGTERM');
     await closed;
   }
   lines.close();
 });
 return {child,send:m=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...m})+'\n'),wait,closed};
}

test('Cindy engine forwards ACP handshake and isolated mock response, then cleans temporary home',{timeout:12000,skip:process.platform==='win32'},async t=>{
  const p=setup(t);p.save();const c=connect(t,p);
  c.send({id:1,method:'initialize',params:{protocolVersion:1,clientCapabilities:{}}});
  const hello=await c.wait(m=>m.id===1);
  assert.equal(hello.result.protocolVersion,1);
  assert.equal(hello.result.agentInfo.name,'synthetic-acp-fixture');
  c.send({id:2,method:'session/new',params:{cwd:p.workspace,mcpServers:[]}});
  const sessionId=(await c.wait(m=>m.id===2)).result.sessionId;
  c.send({id:3,method:'session/prompt',params:{sessionId,prompt:[{type:'text',text:'isolation-check'}]}});
  const chunk=await c.wait(m=>m.method==='session/update');
  const data=JSON.parse(chunk.params.update.content.text);
  assert.notEqual(data.home,p.root);
  assert.equal(data.homeExists,true);
  assert.equal(data.testSecretPresent,false);
  assert.equal(data.apiKeyPresent,false);
  assert.equal(data.productionStatePresent,false);
  assert.equal((await c.wait(m=>m.id===3)).result.stopReason,'end_turn');
  c.child.stdin.end();
  const exit=await c.closed;
  assert.equal(exit.code,0);
  assert.equal(fs.existsSync(data.home),false);
});

test('Cindy local entry forwards shutdown to gateway, which cleans stubborn backend and temp home',{timeout:12000,skip:process.platform==='win32'},async t=>{
  const p=setup(t);const stubborn=path.join(p.root,'stubborn.cjs');
  fs.writeFileSync(stubborn,"const rl=require('node:readline').createInterface({input:process.stdin});const fs=require('node:fs');fs.writeFileSync('probe.json', JSON.stringify({home:process.env.HOME,pid:process.pid,cindyTokenPresent:'CINDY_HOST_MODEL_PROXY_TOKEN' in process.env}));process.on('SIGTERM',()=>{});rl.on('line',l=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1,agentCapabilities:{},authMethods:[]}}));});setInterval(()=>{},1000);\n");
  p.save({...p.config,agentArgs:[stubborn]});
  const c=connect(t,p);
  c.send({id:1,method:'initialize',params:{protocolVersion:1,clientCapabilities:{}}});
  assert.equal((await c.wait(x=>x.id===1)).result.protocolVersion,1);
  const m=JSON.parse(fs.readFileSync(path.join(p.workspace,'probe.json'),'utf8'));
  assert.equal(m.cindyTokenPresent,false);
  assert.ok(fs.existsSync(m.home));
  c.child.kill('SIGTERM');
  const exit=await c.closed;
  assert.notEqual(exit.code,0);
  assert.equal(fs.existsSync(m.home),false);
  assert.throws(()=>process.kill(m.pid,0),{code:'ESRCH'});
});

test('Cindy preview refuses unsupported ACP session/MCP requests through the restricted broker',{timeout:10000,skip:process.platform==='win32'},async t=>{
  const p=setup(t);p.save();const c=connect(t,p);
  c.send({id:1,method:'initialize',params:{protocolVersion:1,clientCapabilities:{}}});
  assert.equal((await c.wait(m=>m.id===1)).result.protocolVersion,1);
  c.send({id:2,method:'session/new',params:{cwd:p.workspace,mcpServers:[{name:'unapproved',command:node,args:[],env:[]}]}});
  const exit=await c.closed;
  assert.notEqual(exit.code,0);
});

test('Cindy resident page publishes only availability and refreshes without claiming models or remote capabilities',async t=>{
  const {plugin}=setup(t);const vm=require('node:vm');
  const published=[];
  let listener;
  const state={available:false,reason:'not-configured',message:'safe message',remoteWorkspace:true,models:[{id:'unverified'}]};
  const context={
    cindy:{
      node:{request:async request=>{assert.equal(request.method,'detect');return {ok:true,result:state};}},
      onHostMessage(fn){listener=fn;},
    },
    fetch:async(url,options)=>{assert.equal(url,'/harnesses');assert.equal(options.method,'PUT');published.push(JSON.parse(options.body));return {ok:true};},
  };
  vm.runInNewContext(fs.readFileSync(path.join(plugin,'main.js'),'utf8'),context);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(published,[{harnesses:[{id:'cc-care',available:false,reason:'not-configured',message:'safe message'}]}]);
  state.available=true;listener({type:'harnesses-refresh-requested'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(published[1],{harnesses:[{id:'cc-care',available:true}]});
});

test('Cindy explicit adapter route supplies only configured synthetic CLI path through restricted gateway',{timeout:12000,skip:process.platform==='win32'},async t=>{
  const p=setup(t);
  const adapter=path.join(p.root,'test-adapter');
  const claudeExecutable=path.join(p.root,'synthetic-claude');
  fs.writeFileSync(claudeExecutable,`#!${node}\nprocess.exit(99);\n`,{mode:0o700}); // sentinel, never execute
  fs.writeFileSync(adapter,`#!${node}
'use strict';
const fs=require('node:fs');
const readline=require('node:readline');
const probe={
  claudeExecutable:process.env.CLAUDE_CODE_EXECUTABLE,
  apiKeyPresent:'ANTHROPIC_API_KEY' in process.env,
  cindyTokenPresent:'CINDY_HOST_MODEL_PROXY_TOKEN' in process.env,
  cacHomePresent:'CAC_HOME' in process.env,
  secretPresent:'ACP_FIXTURE_SECRET' in process.env,
  home:process.env.HOME,
  args:process.argv.slice(2),
};
fs.writeFileSync('adapter-probe.json',JSON.stringify(probe));
readline.createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);
 if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1,agentCapabilities:{},authMethods:[]}}));
});
`,{mode:0o700});
  p.save({...p.config,agent:undefined,adapter,claudeExecutable,agentArgs:['literal value',';not-shell']});
  assert.equal(detect(p.plugin).available,true);
  const c=connect(t,p);
  c.send({id:1,method:'initialize',params:{protocolVersion:1,clientCapabilities:{}}});
  assert.equal((await c.wait(x=>x.id===1)).result.protocolVersion,1);
  const probe=JSON.parse(fs.readFileSync(path.join(p.workspace,'adapter-probe.json'),'utf8'));
  assert.equal(probe.claudeExecutable,fs.realpathSync(claudeExecutable));
  assert.equal(probe.apiKeyPresent,false);
  assert.equal(probe.cindyTokenPresent,false);
  assert.equal(probe.cacHomePresent,false);
  assert.equal(probe.secretPresent,false);
  assert.notEqual(probe.home,p.root);
  assert.deepEqual(probe.args,['literal value',';not-shell']);
  c.child.stdin.end();
  const exit=await c.closed;
  assert.equal(exit.code,0);
  assert.equal(fs.existsSync(probe.home),false);
});

test('Cindy adapter path validation requires executable regular files', {skip:process.platform==='win32'},t=>{
 const p=setup(t), regular=path.join(p.root,'not-executable');
 fs.writeFileSync(regular,'synthetic',{mode:0o600});
 for(const fields of [
  {adapter:regular,claudeExecutable:node},
  {adapter:node,claudeExecutable:regular},
  {adapter:p.workspace,claudeExecutable:node},
 ]) {
   p.save({...p.config,agent:undefined,...fields});
   assert.equal(detect(p.plugin).available,false);
   assert.equal(run(p.plugin,'engine.js').status,1);
 }
});
