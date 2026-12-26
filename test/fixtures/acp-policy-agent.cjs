'use strict';
const fs=require('node:fs');
const readline=require('node:readline');
const send=data=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...data})+'\n');
const ret=(id,result)=>send({id,result});
const upd=(sessionId,text)=>send({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}});
let counter=0,pending=null;
const config=(sessionId,current=sessionId+'-a')=>[
  {id:'model',name:'Model',category:'model',type:'select',currentValue:current,options:[
    {value:sessionId+'-a',name:'Synthetic A'},{value:sessionId+'-b',name:'Synthetic B'}]},
  {id:'mode',name:'Permissions',category:'mode',type:'select',currentValue:'ask',options:[
    {value:'ask',name:'Ask'},{value:'unrestricted',name:'Unrestricted'}]}
];
const configUpdate=(s,opts)=>send({method:'session/update',params:{sessionId:s,update:{sessionUpdate:'config_option_update',configOptions:opts}}});
const configs=new Map();
readline.createInterface({input:process.stdin,crlfDelay:Infinity}).on('line',line=>{
 let m;
 try{m=JSON.parse(line)}catch{send({error:{code:-32700,message:'UNEXPECTED INPUT FORWARDED'},id:null});return;}
 // Record only synthetic request method and session for boundary assertions.
 if(process.argv[2]) fs.appendFileSync(process.argv[2],JSON.stringify({method:m.method||'response',id:m.id,sessionId:m.params?.sessionId,capabilities:m.params?.clientCapabilities,cwd:m.params?.cwd,configId:m.params?.configId,value:m.params?.value})+'\n');
 if(m.method==='initialize')ret(m.id,{protocolVersion:1,agentCapabilities:{loadSession:false},authMethods:[]});
 else if(m.method==='session/new'){
  const s='synthetic-'+(++counter);
  // Pre-session notice must not authorize an unrelated, unestablished ID.
  configUpdate('not-established', config('not-established'));
  const opts=config(s);configs.set(s,opts);ret(m.id,{sessionId:s,configOptions:opts});
 }
 else if(m.method==='session/set_config_option'){
   const {sessionId:s,value}=m.params;
   const opts=config(s,s.endsWith('-3')?s+'-a':value);
   configs.set(s,opts);ret(m.id,{configOptions:opts});
 }
 else if(m.method==='session/prompt'){
  const s=m.params.sessionId, text=m.params.prompt[0].text;
  if(text==='foreign-config'){configUpdate('not-established',config('not-established'));return;}
  if(text==='owned-config'){configUpdate(s,config(s));ret(m.id,{stopReason:'end_turn'});return;}
  if(text==='error-with-data'){send({id:m.id,error:{code:-32001,message:'Synthetic error',data:{sensitive:'TEST-ONLY-SENTINEL'},debug:'TEST-ONLY-DEBUG'}});return;}
  if(text==='pending-eof'){process.exit(0);return;}
  if(text==='wait'){pending=m.id;upd(s,'waiting');return;}
  if(text==='permission'){pending=m.id;send({id:77,method:'session/request_permission',params:{sessionId:s,toolCall:{toolCallId:'tool-1',title:'Simulated edit',kind:'edit',status:'pending'},options:[{optionId:'deny',name:'Deny',kind:'reject_once'}]}});return;}
  if(text==='host-read'){send({id:91,method:'fs/read_text_file',params:{sessionId:s,path:'/synthetic-file'}});return;}
  if(text==='host-terminal'){send({id:92,method:'terminal/create',params:{sessionId:s,command:'synthetic-command'}});return;}
  if(text==='host-mcp'){send({id:93,method:'mcp/call_tool',params:{sessionId:s,name:'synthetic-tool'}});return;}
  if(text==='wrong-session'){upd('not-owned','UNAUTHORIZED UPDATE');return;}
  if(text==='malformed-content'){send({method:'session/update',params:{sessionId:s,update:{sessionUpdate:'agent_message_chunk',content:12345}}});return;}
  if(text==='malformed-permission'){send({id:94,method:'session/request_permission',params:{sessionId:s,toolCall:{},options:[{optionId:'a',kind:'allow_once',name:7}]}});return;}
  if(text==='malformed-backend'){process.stdout.write('malformed backend data\n');return;}
  if(text==='oversized-backend'){upd(s,'x'.repeat(1024*1024*5));return;}
  upd(s,'synthetic response');ret(m.id,{stopReason:'end_turn'});
 } else if(m.method==='session/cancel'&&pending!==null){ret(pending,{stopReason:'cancelled'});pending=null;}
 else if(!m.method&&m.id===77&&pending!==null){ret(pending,{stopReason:'end_turn'});pending=null;}
 else if(m.id!==undefined)ret(m.id,{unexpected:true});
});
