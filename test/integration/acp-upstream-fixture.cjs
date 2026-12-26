#!/usr/bin/env node
'use strict';
// SYNTHETIC CONTRACT FIXTURE ONLY. Never forwards a request or calls a provider.
const rl = require('node:readline');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs'), path=require('node:path');
const trace = event => fs.appendFileSync(path.join(__dirname,'fixture-trace.ndjson'),JSON.stringify(event)+'\n');
trace({type:'environment',sentinelPresent:Object.hasOwn(process.env,'ACP_TEST_PARENT_SENTINEL'),apiKeyPresent:Object.hasOwn(process.env,'ANTHROPIC_API_KEY'),proxyPresent:Object.hasOwn(process.env,'HTTPS_PROXY'),cacHomePresent:Object.hasOwn(process.env,'CAC_HOME'),homeIsFixtureParent:process.env.HOME===path.join(__dirname,'home')});
const argv = process.argv.slice(2);
if (argv.includes('--version')) { console.log('2.1.354 (synthetic fixture)'); process.exit(0); }
if (argv[0] === 'auth' && argv[1] === 'status') { console.log(JSON.stringify({ loggedIn: false })); process.exit(0); }
const sessionId = argv[argv.indexOf('--session-id')+1] || randomUUID();
const send = x => console.log(JSON.stringify(x));
const usage = {input_tokens:0,output_tokens:0,cache_creation_input_tokens:0,cache_read_input_tokens:0};
let model = 'claude-sonnet-4-6';
const alternateModel='claude-opus-4-6';
const init = {commands:[], agents:[], output_style:'default', available_output_styles:['default'], models:[{value:model,displayName:'Synthetic fixture Sonnet',description:'No provider',supportsEffort:false},{value:alternateModel,displayName:'Synthetic fixture Opus',description:'No provider',supportsEffort:false}], account:{}, hooks_applied:true,hook_on_failure_supported:true};
let initialized = false;
rl.createInterface({input:process.stdin}).on('line',line=>{
  const x = JSON.parse(line);
  if(x.type==='control_request'){
    const type=x.request.subtype;
    trace({type:'control',subtype:type});
    let response={};
    if(type==='initialize') response=init;
    if(type==='get_settings') response={effective:{},sources:[]};
    if(type==='list_models') response={models:init.models};
    if(type==='set_model'){const selection=x.request.model;trace({type:'model-selection',value:selection});if(![...init.models.map(m=>m.value),'default',null,undefined].includes(selection))throw Error('Unexpected fixture model selection');model=selection&&selection!=='default'?selection:init.models[0].value;}
    if(type==='mcp_status') response={mcpServers:[]};
    if(type==='get_binary_version') response={version:'2.1.354'};
    send({type:'control_response',response:{subtype:'success',request_id:x.request_id,response}});
    return;
  }
  if(x.type==='user'){
    const text = typeof x.message?.content === 'string' ? x.message.content : (x.message?.content||[]).filter(b=>b.type==='text').map(b=>b.text).join('');
    trace({type:'prompt',text,model});
    if (!['Synthetic prompt only','Synthetic second turn'].includes(text)) throw Error('Unexpected synthetic prompt');
    const answer='SYNTHETIC ACP RESPONSE: '+text;
    if(!initialized){initialized=true;send({type:'system',subtype:'init',uuid:randomUUID(),session_id:sessionId,model,cwd:process.cwd(),tools:[],mcp_servers:[],permissionMode:'default',slash_commands:[],apiKeySource:'none',claude_code_version:'2.1.354',output_style:'default',skills:[],plugins:[]});}
    send({type:'assistant',uuid:randomUUID(),session_id:sessionId,parent_tool_use_id:null,user_message_uuid:x.uuid,message:{id:'msg_fake',type:'message',role:'assistant',model,content:[{type:'text',text:answer}],stop_reason:'end_turn',stop_sequence:null,usage}});
    send({type:'result',subtype:'success',uuid:randomUUID(),session_id:sessionId,user_message_uuid:x.uuid,duration_ms:1,duration_api_ms:0,is_error:false,num_turns:1,result:answer,stop_reason:'end_turn',total_cost_usd:0,usage,modelUsage:{},permission_denials:[]});
  }
});
