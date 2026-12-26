'use strict';
// Synthetic ACP v1 agent. No provider, credentials, or network access.
const readline = require('node:readline');
const fs = require('node:fs');
const send = data => process.stdout.write(JSON.stringify({jsonrpc:'2.0', ...data})+'\n');
const sessions = new Map();
const permissions = new Map();
let nextSession=0, nextRequest=100;
const result=(id,value)=>send({id,result:value});
const error=(id,code,message)=>send({id,error:{code,message}});
const update=(sessionId, data)=>send({method:'session/update',params:{sessionId,update:data}});
readline.createInterface({input:process.stdin,crlfDelay:Infinity}).on('line',line=>{
  let m; try {m=JSON.parse(line)} catch {error(null,-32700,'Parse error');return;}
  if (m.method==='initialize') {
    result(m.id,{protocolVersion:1,agentCapabilities:{loadSession:false,promptCapabilities:{image:false,audio:false,embeddedContext:false}},agentInfo:{name:'synthetic-acp-fixture',version:'1.0.0'},authMethods:[]});
  } else if(m.method==='session/new'){
    if(m.params.cwd!==process.cwd()) {error(m.id,-32602,'Unexpected workspace');return;}
    const sessionId='s'+ ++nextSession;
    sessions.set(sessionId,{pending:null});
    result(m.id,{sessionId});
  } else if(m.method==='session/prompt'){
    const {sessionId,prompt}=m.params||{}, session=sessions.get(sessionId);
    if(!session){error(m.id,-32602,'Unknown session');return;}
    const message=prompt?.[0]?.text;
    if(message==='isolation-check'){
      const data={cwd:process.cwd(),home:process.env.HOME,xdg:process.env.XDG_CONFIG_HOME,homeExists:fs.existsSync(process.env.HOME||''),testSecretPresent:'ACP_FIXTURE_SECRET' in process.env,apiKeyPresent:'ANTHROPIC_API_KEY' in process.env,productionStatePresent:'CAC_HOME' in process.env};
      update(sessionId,{sessionUpdate:'agent_message_chunk',content:{type:'text',text:JSON.stringify(data)}});
      result(m.id,{stopReason:'end_turn'});
    } else if(message==='wait-for-cancel'){
      session.pending=m.id;
      update(sessionId,{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'waiting'}});
    } else if(message==='request-permission'){
      const p=++nextRequest;
      permissions.set(p,{sessionId,promptId:m.id});
      send({id:p,method:'session/request_permission',params:{sessionId,toolCall:{toolCallId:'synthetic-tool',title:'Simulated edit',kind:'edit',status:'pending'},options:[{optionId:'allow-once',name:'Allow once',kind:'allow_once'},{optionId:'reject-once',name:'Reject once',kind:'reject_once'}]}});
    } else {
      update(sessionId,{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'synthetic '}});
      update(sessionId,{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'response'}});
      result(m.id,{stopReason:'end_turn'});
    }
  } else if(m.method==='session/cancel'){
    const s=sessions.get(m.params.sessionId);
    if(s && s.pending!==null){result(s.pending,{stopReason:'cancelled'});s.pending=null;}
  } else if(!m.method && permissions.has(m.id)){
    const p=permissions.get(m.id); permissions.delete(m.id);
    update(p.sessionId,{sessionUpdate:'agent_message_chunk',content:{type:'text',text:m.result?.outcome?.optionId==='allow-once'?'allowed (simulated)':'denied (simulated)'}});
    result(p.promptId,{stopReason:'end_turn'});
  } else if(m.id!==undefined){error(m.id,-32601,'Method not found');}
});
