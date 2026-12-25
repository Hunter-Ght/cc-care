'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http');const {inspectConnection}=require('../runtime/guard.cjs');
async function fixture(t,answer){const s=http.createServer((_q,r)=>r.end(JSON.stringify(answer())));await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>s.close(resolve)));return {name:'fixture',controller:{url:'http://127.0.0.1:'+s.address().port},timeoutMs:1200};}
const connection=()=>({id:'connection-1',metadata:{sourcePort:45678,sourceIP:'127.0.0.1',inboundName:'cac-fixture'},chains:['ISP','fixed']});
test('connection visibility may take longer than 240ms without weakening source, chain or inlet checks',async t=>{const start=Date.now(),c=await fixture(t,()=>({connections:Date.now()-start>450?[connection()]:[]}));assert.equal(await inspectConnection(c,{localPort:45678},['fixed','ISP']),'connection-1');assert.ok(Date.now()-start>=450);});
test('late incorrect chain is rejected rather than tolerated',async t=>{const start=Date.now(),c=await fixture(t,()=>({connections:Date.now()-start>300?[{...connection(),chains:['wrong']}]:[]}));await assert.rejects(inspectConnection(c,{localPort:45678},['fixed','ISP']),/does not match/);});
test('missing observation remains bounded by the configured deadline',async t=>{const c=await fixture(t,()=>({connections:[]}));c.timeoutMs=180;const start=Date.now();await assert.rejects(inspectConnection(c,{localPort:45678},['fixed','ISP']),/did not expose/);assert.ok(Date.now()-start>=150&&Date.now()-start<1200);});
test('the last controller poll exhausting the observation budget remains missing request evidence; an actual refused controller is not softened',async t=>{
 const server=http.createServer((_q,r)=>setTimeout(()=>r.end('{"connections":[]}'),250));await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;
 t.after(()=>{server.closeAllConnections();return new Promise(r=>server.close(r));});
 const c={name:'fixture',controller:{url:'http://127.0.0.1:'+port},timeoutMs:100};
 await assert.rejects(inspectConnection(c,{localPort:45678},['fixed']),{code:'CC_CONNECTION_UNOBSERVED'});
 await new Promise(r=>server.close(r));await assert.rejects(inspectConnection(c,{localPort:45678},['fixed']),error=>error.code!=='CC_CONNECTION_UNOBSERVED'&&/Controller unavailable/.test(error.message));
});
