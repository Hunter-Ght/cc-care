'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),rl=require('node:readline'),{spawn,spawnSync}=require('node:child_process');
// Optional offline integration: ACP_UPSTREAM_BIN must point to a trusted local
// @agentclientprotocol/claude-agent-acp JavaScript entry (dist/index.js).
// Tested with 0.119.2. Missing opt-in skips rather than downloading anything.
const adapter=process.env.ACP_UPSTREAM_BIN&&path.resolve(process.env.ACP_UPSTREAM_BIN);
for (const mode of ['direct','transparent','restricted-v1','explicit-adapter']) test('official ACP adapter with synthetic SDK stream-json fixture: '+mode, {skip:!adapter, timeout:30000},async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'acp-upstream-contract-')), fixture=path.join(root,'claude');
  fs.copyFileSync(path.join(__dirname,'acp-upstream-fixture.cjs'),fixture);fs.chmodSync(fixture,0o700);
  const home=path.join(root,'home'),cwd=path.join(root,'project');fs.mkdirSync(home);fs.mkdirSync(cwd);
  // Explicit empty HOME and env allowlist; the fake executable cannot call providers.
  const env={PATH:process.env.PATH,HOME:home,CLAUDE_CODE_EXECUTABLE:fixture,CLAUDE_AGENT_ACP_PROTOCOL:'v1'};
  const wrapper=path.join(root,'trusted-fixture-adapter.cjs');
  fs.writeFileSync(wrapper, 'const {spawn}=require("node:child_process"); const p=spawn(process.execPath,['+JSON.stringify(path.resolve(adapter))+'],{env:{...process.env,CLAUDE_CODE_EXECUTABLE:'+JSON.stringify(fixture)+',CLAUDE_AGENT_ACP_PROTOCOL:"v1"},stdio:"inherit"});p.on("exit",code=>{process.exitCode=code??1;});');
  const cli=path.resolve(__dirname,'../../bin/cac.cjs');
  const args=mode==='direct'?[adapter]:mode==='explicit-adapter'?[cli,'acp','--adapter',process.execPath,'--claude-executable',fixture,'--workspace',cwd,'--',adapter]:[cli,'acp','--agent',process.execPath,'--workspace',cwd,'--mode',mode,'--',wrapper];
  if(mode==='explicit-adapter') Object.assign(env,{ACP_TEST_PARENT_SENTINEL:'synthetic',ANTHROPIC_API_KEY:'invalid-synthetic-never-valid',HTTPS_PROXY:'http://127.0.0.1:1',CAC_HOME:root,CLAUDE_CODE_EXECUTABLE:path.join(root,'wrong-should-not-be-used'),CLAUDE_AGENT_ACP_PROTOCOL:'v2'});
  const child=spawn(process.execPath,args,{cwd,env,stdio:['pipe','pipe','pipe']});
  let id=0,stderr='',updates=[],methods=[],callbackCount=0;const pending=new Map();child.stderr.on('data',d=>{stderr+=d;});
  const lines=rl.createInterface({input:child.stdout});lines.on('line',line=>{
    const m=JSON.parse(line);if(m.method)methods.push(m.method+(m.params?.update?.sessionUpdate?':'+m.params.update.sessionUpdate:''));if(m.method==='session/update')updates.push(m.params);
    if(m.method && m.id!==undefined){callbackCount++;child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:m.id,error:{code:-32601,message:'Unsupported in no-tool fixture'}})+'\n');return;}
    if(m.id!==undefined){const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(new Error(JSON.stringify(m.error))):p.resolve(m.result);}}
  });
  child.on('exit',(code)=>{for(const p of pending.values()) p.reject(new Error('adapter exited '+code+' '+stderr));});
  const call=(method,params)=>new Promise((resolve,reject)=>{const n=++id;const timer=setTimeout(()=>{pending.delete(n);reject(new Error('Timed out: '+method));},7000);pending.set(n,{resolve:v=>{clearTimeout(timer);resolve(v);},reject:e=>{clearTimeout(timer);reject(e);}});child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:n,method,params})+'\n');});
  try{
    const initialized=await call('initialize',{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'offline-fixture',version:'1'}});
    assert.equal(initialized.protocolVersion,1);
    const session=await call('session/new',{cwd,mcpServers:[]});assert.ok(session.sessionId);
    const restricted=['restricted-v1','explicit-adapter'].includes(mode);
    const safeConfigIds=new Set(['model','context_size','effort','fast']);
    const validateConfig=options=>{assert.ok(Array.isArray(options));for(const o of options){assert.ok(safeConfigIds.has(o.id),'unexpected config id '+o.id);assert.equal(o.type,'select');assert.ok(!Object.hasOwn(o,'_meta'));}};
    if(restricted){validateConfig(session.configOptions);assert.ok(!Object.hasOwn(session,'models'));}
    const modelOption=session.configOptions?.find(o=>o.id==='model');assert.ok(modelOption,JSON.stringify(session.configOptions));
    const modelValues=modelOption.options.flatMap(o=>o.options||[o]);
    const selected=modelValues.find(o=>o.value==='claude-opus-4-6');assert.ok(selected,JSON.stringify(modelValues));
    const configured=await call('session/set_config_option',{sessionId:session.sessionId,configId:'model',value:selected.value});
    if(restricted)validateConfig(configured.configOptions);
    assert.equal(configured.configOptions?.find(o=>o.id==='model')?.currentValue,selected.value);
    const result=await call('session/prompt',{sessionId:session.sessionId,prompt:[{type:'text',text:'Synthetic prompt only'}]});
    assert.equal(result.stopReason,'end_turn');assert.ok(updates.some(x=>x.update?.sessionUpdate==='agent_message_chunk' && x.update.content?.text?.includes('SYNTHETIC ACP RESPONSE: Synthetic prompt only')),JSON.stringify(updates));
    const second=await call('session/prompt',{sessionId:session.sessionId,prompt:[{type:'text',text:'Synthetic second turn'}]});
    assert.equal(second.stopReason,'end_turn');
    assert.ok(updates.some(x=>x.update?.sessionUpdate==='agent_message_chunk'&&x.update.content?.text?.includes('SYNTHETIC ACP RESPONSE: Synthetic second turn')),JSON.stringify(updates));
    const trace=fs.readFileSync(path.join(root,'fixture-trace.ndjson'),'utf8').trim().split('\n').map(JSON.parse);
    assert.ok(trace.some(x=>x.type==='control'&&x.subtype==='initialize'));
    assert.deepEqual(trace.filter(x=>x.type==='prompt').map(x=>x.text),['Synthetic prompt only','Synthetic second turn']);
    assert.ok(trace.some(x=>x.type==='model-selection'&&x.value===selected.value),'the synthetic CLI never received the selected model');
    assert.ok(trace.filter(x=>x.type==='prompt').every(x=>x.model===selected.value),'prompt used unexpected fixture model');
    assert.equal(callbackCount,0,'text-only smoke must not request client tools');
    if(mode==='explicit-adapter'){
      const launches=trace.filter(x=>x.type==='environment');
      assert.ok(launches.length>=1,'explicit selected fixture must start');
      assert.ok(launches.every(e=>!e.sentinelPresent&&!e.apiKeyPresent&&!e.proxyPresent&&!e.cacHomePresent&&!e.homeIsFixtureParent),'fixture must not inherit parent private scope');
    }
    if(restricted){
      assert.ok(methods.every(x=>['session/update:agent_message_chunk','session/update:config_option_update'].includes(x)),'restricted must not advertise optional callbacks or extensions: '+methods);
      for(const update of updates.filter(x=>x.update.sessionUpdate==='config_option_update')) {assert.equal(update.sessionId,session.sessionId);validateConfig(update.update.configOptions);}
    }
    console.log('Adapter methods: '+[...new Set(methods)].join(', '));
    console.log('Fixture control requests: '+[...new Set(trace.filter(x=>x.type==='control').map(x=>x.subtype))].join(', '));
  }catch(e){throw new Error(e.message+'\n'+stderr,{cause:e});}
  finally{
    const exited=new Promise(resolve=>child.once('close',resolve));
    child.stdin.end();
    if(child.exitCode===null&&child.signalCode===null){
      let timer;await Promise.race([exited,new Promise(r=>{timer=setTimeout(()=>{child.kill();r();},2000);})]);clearTimeout(timer);
    }
    lines.close();fs.rmSync(root,{recursive:true,force:true});
  }
});

// These fail-closed checks do not require an installed upstream package.
test('explicit adapter rejects incomplete/conflicting options before spawn', {timeout:30000,skip:process.platform==='win32'},()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'acp-upstream-invalid-')), marker=path.join(root,'spawned');
  const trusted=path.join(root,'never-start.cjs');
  fs.writeFileSync(trusted,'#!'+process.execPath+'\nrequire("node:fs").writeFileSync('+JSON.stringify(marker)+',"started");\n');
  fs.chmodSync(trusted,0o700);
  const cli=path.resolve(__dirname,'../../bin/cac.cjs');
  const workspace=['--workspace',root],adapterArg=['--adapter',trusted],claudeArg=['--claude-executable',trusted];
  try{
    for(const opts of [
      [...adapterArg,...workspace],
      [...claudeArg,...workspace],
      ['--agent',trusted,...adapterArg,...claudeArg,...workspace],
      [...adapterArg,...claudeArg,...workspace,'--mode','transparent'],
      [...adapterArg,'--claude-executable',path.join(root,'missing'),...workspace],
      ['--adapter',path.join(root,'missing'),...claudeArg,...workspace],
      [...adapterArg,'--claude-executable','relative',...workspace],
    ]){
      const r=spawnSync(process.execPath,[cli,'acp',...opts],{timeout:4000,encoding:'utf8',env:{HOME:root,PATH:process.env.PATH,CLAUDE_CODE_EXECUTABLE:trusted}});
      assert.equal(r.error,undefined, JSON.stringify(opts));
      assert.notEqual(r.status,0,'expected a pre-spawn failure: '+JSON.stringify(opts));
      assert.equal(r.stdout,'');
      assert.equal(fs.existsSync(marker),false,'invalid invocation started the backend');
    }
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});
