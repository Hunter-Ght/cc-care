'use strict';
// Entirely synthetic process lifecycle fixture. No provider or config access.
const fs=require('node:fs');
const {spawn}=require('node:child_process');
const readline=require('node:readline');
const [mode,pids]=process.argv.slice(2);
if(mode==='descendant'){
  const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'inherit'});
  fs.writeFileSync(pids, JSON.stringify({agent:process.pid,child:child.pid}));
  child.unref();
  process.exit(0);
}
if(mode==='backend-stdin-closed'){
  fs.closeSync(0);
  fs.writeFileSync(pids, JSON.stringify({agent:process.pid}));
  setInterval(()=>{},1000);
  return;
}
fs.writeFileSync(pids, JSON.stringify({agent:process.pid}));
if(mode==='epipe'){
  // Start a normal protocol conversation then write after frontend disconnects.
  readline.createInterface({input:process.stdin,crlfDelay:Infinity}).on('line',line=>{
    const m=JSON.parse(line);
    if(m.method==='initialize'){
      process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}})+'\n');
    } else if(m.method==='session/new'){
      process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}})+'\n');
    } else if(m.method==='session/prompt'){
      const chunk={jsonrpc:'2.0',method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'synthetic data'}}}};
      setInterval(()=>process.stdout.write(JSON.stringify(chunk)+'\n'),50);
    }
  });
} else if(mode==='incomplete-output'){
  process.stdout.write('{"jsonrpc":"2.0","id":1');
  process.exit(0);
}
