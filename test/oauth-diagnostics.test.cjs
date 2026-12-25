'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {create,stage}=require('../runtime/oauth-diagnostics.cjs');
const url='https://platform.claude.com/v1/oauth/token';
function fixture(body,headers={'content-type':'application/json'},sink){
 const records=[],req=new EventEmitter(),res=new EventEmitter();res.statusCode=400;res.headers=headers;
 create(sink|| (r=>records.push(r)))(req,url);let received='';req.on('response',r=>r.on('data',b=>received+=b));
 assert.equal(res.listenerCount('data'),0);req.emit('response',res);
 for(const chunk of body)res.emit('data',Buffer.from(chunk));res.emit('end');return {records,received};
}
test('preserves chunks and emits only allowlisted fields, never server text or secrets',()=>{
 const body=JSON.stringify({error:'invalid_grant',error_description:'SECRET_CODE#SECRET_STATE',access_token:'SECRET_TOKEN'});
 const r=fixture([body.slice(0,23),body.slice(23)]);assert.equal(r.received,body);assert.equal(r.records.at(-1).category,'invalid_grant');assert(!JSON.stringify(r.records).includes('SECRET'));assert.deepEqual(Object.keys(r.records[0]),['stage','status','category','transport']);
});
test('unknown, compressed and oversized responses stay generic',()=>{
 for(const [body,headers]of [[JSON.stringify({error:'SECRET'}),undefined],['x'.repeat(9000),undefined],[JSON.stringify({error:'invalid_grant'}),{'content-type':'application/json','content-encoding':'gzip'}]]){const r=fixture([body],headers);assert.equal(r.records.at(-1).category,'unclassified');assert.equal(r.received,body);}
});
test('diagnostic failure does not prevent vendor consumption',()=>{assert.equal(fixture(['abc'],undefined,()=>{throw Error('disk failed');}).received,'abc');});
test('scope refuses unrelated origins and paths',()=>{for(const s of ['http://platform.claude.com/v1/oauth/token','https://platform.claude.com.evil/v1/oauth/token','https://platform.claude.com/v1/messages','https://user:secret@platform.claude.com/v1/oauth/token'])assert.equal(stage(s),null);});
test('observation does not start streams and keeps original error behavior',()=>{
 const req=new EventEmitter(),res=new EventEmitter();res.statusCode=400;res.headers={};create(()=>{})(req,url);req.emit('response',res);assert.equal(res.listenerCount('data'),0);const err=Error('original');assert.throws(()=>res.emit('error',err),e=>e===err);
});
