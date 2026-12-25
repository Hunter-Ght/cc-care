'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const checks=require('../runtime/browser-check.cjs');
const sample=()=>({schema:1,timezone:'UTC',utcOffsetMinutes:0,languages:['en-US','en'],browser:'Firefox',browserMajor:147,platform:'Mac',screen:{widthBucket:1200,heightBucket:800},hardwareConcurrency:2,canvasAvailable:true,webRTCAvailable:false});
function request(url,{method='GET',origin,host,body,contentType='application/json',cookie}={}){
 return new Promise((resolve,reject)=>{const u=new URL(url),headers={};if(origin)headers.Origin=origin;if(host)headers.Host=host;if(method==='POST')headers['Content-Type']=contentType;
 if(cookie)headers.Cookie=cookie;
 const req=http.request(u,{method,headers,agent:false},res=>{let data='';res.on('data',s=>data+=s);res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:data}));});req.on('error',reject);req.end(body);});
}
test('local check requires exact host, session path, origin and JSON before accepting one bounded report',async()=>{
 const session=await checks.begin({}, {timeoutMs:5000}),origin=new URL(session.url).origin;
 try{
  assert.equal((await request(session.url,{host:'evil.invalid'})).status,403);
  assert.equal((await request(origin+'/check/wrong')).status,404);
  assert.equal((await request(session.url,{origin:'https://evil.invalid'})).status,403);
  const page=await request(session.url);assert.equal(page.status,200);assert.equal(page.headers['cache-control'],'no-store');assert.equal(page.headers['access-control-allow-origin'],undefined);
  assert.match(page.headers['content-security-policy'],/frame-ancestors 'none'/);assert.doesNotMatch(page.body,/document\.cookie|canvas\.toDataURL|readPixels|api\.anthropic|https:\/\//);
  assert.equal((await request(session.url+'/result',{method:'POST',body:JSON.stringify(sample())})).status,403);
  assert.equal((await request(session.url+'/result',{method:'POST',origin,contentType:'text/plain',body:JSON.stringify(sample())})).status,403);
  assert.equal((await request(session.url+'/result',{method:'POST',origin,body:'{private-oauth-secret'})).status,400);
  const spoof={...sample(),secret:'opaque-authorize-token'};const invalid=await request(session.url+'/result',{method:'POST',origin,body:JSON.stringify(spoof)});assert.equal(invalid.status,400);assert.doesNotMatch(invalid.body,/opaque-authorize-token/);
  const accepted=await request(session.url+'/result',{method:'POST',origin,body:JSON.stringify(sample())});assert.equal(accepted.status,200);
  const result=await session.result;assert.deepEqual(result.observations,sample());assert.equal(result.checks.webRTCDisabled,true);assert.equal(result.guardRouteMeasured,false);assert.equal(result.dnsLeakTested,false);assert.equal(result.udpLeakTested,false);assert.equal(result.browserSelfReport,true);assert.equal(result.browserFingerprintAnonymityProven,false);
  try{const replay=await request(session.url+'/result',{method:'POST',origin,body:JSON.stringify(sample())});assert.equal(replay.status,403);}catch(e){assert.ok(['ECONNREFUSED','ECONNRESET'].includes(e.code));}
 }finally{session.close();}
});
test('invalid measurements cannot inject raw fingerprints, cookies, oversized strings or unknown fields',()=>{
 for(const candidate of [null,[],{...sample(),cookies:'secret'},{...sample(),timezone:'<script>secret</script>'},{...sample(),languages:['secret\ncookie']},{...sample(),screen:{widthBucket:1234,heightBucket:800}},{...sample(),browserMajor:Infinity},{...sample(),webRTCAvailable:'false'},{...sample(),hardwareConcurrency:12345}])assert.throws(()=>checks.normalize(candidate),/invalid measurements/);
 const result=checks.report({...sample(),webRTCAvailable:true,timezone:'Asia/Shanghai',utcOffsetMinutes:-480});assert.equal(result.checks.webRTCDisabled,false);assert.equal(result.checks.timezoneUTC,false);
 for(const timezone of ['UTC','Etc/UTC','GMT','Etc/GMT','Atlantic/Reykjavik'])assert.equal(checks.report({...sample(),timezone}).checks.timezoneUTC,true);
 assert.equal(checks.report({...sample(),timezone:'Europe/London'}).checks.timezoneUTC,false);
});
test('timeout and launch failure stop the local server and never synthesize a passing measurement',async()=>{
 const session=await checks.begin({}, {timeoutMs:40});await assert.rejects(session.result,/timed out/);await assert.rejects(request(session.url),/ECONNREFUSED|socket hang up/);
 let launchedURL;
 await assert.rejects(checks.run({},async(_c,url)=>{launchedURL=url;throw Error('dedicated launcher refused');}),/dedicated launcher refused/);
 await assert.rejects(request(launchedURL),/ECONNREFUSED|socket hang up/);
});
test('run only returns the actual page report after invoking the supplied launcher',async()=>{
 let called=0;
 const result=await checks.run({},async(_c,url)=>{called++;const origin=new URL(url).origin;assert.equal((await request(url+'/result',{method:'POST',origin,body:JSON.stringify(sample())})).status,200);});
 assert.equal(called,1);assert.equal(result.browserMeasured,true);
});
test('oversized report is refused without leaking body contents and can be retried within the same session',async()=>{
 const session=await checks.begin({}, {timeoutMs:5000});const origin=new URL(session.url).origin;
 try{const response=await request(session.url+'/result',{method:'POST',origin,body:'x'.repeat(5000)});assert.equal(response.status,413);assert.ok(response.body.length<100);
 await request(session.url+'/result',{method:'POST',origin,body:JSON.stringify(sample())});assert.equal((await session.result).browserMeasured,true);}finally{session.close();}
});

test('profile proof initializes only fresh instances and rejects wrong browser profiles before any destination release',async()=>{
 const token='a'.repeat(64),cookie='cccare_profile_proof='+token;
 for(const initialize of [true,false]){const session=await checks.begin({}, {timeoutMs:5000,profileProof:{token,initialize},navigationTarget:'https://example.invalid/oauth?state=synthetic'}),origin=new URL(session.url).origin;
 try{const first=await request(session.url);assert.equal(first.status,initialize?200:403);if(initialize){assert.match(first.headers['set-cookie'][0],/HttpOnly/);assert.match(first.headers['set-cookie'][0],/SameSite=Strict/);}else{assert.equal(first.headers['set-cookie'],undefined);assert.doesNotMatch(first.body,/synthetic/);}
 if(!initialize)assert.equal((await request(session.url,{cookie:'cccare_profile_proof=wrong'})).status,403);
 assert.equal((await request(session.url+'/result',{method:'POST',origin,body:JSON.stringify(sample())})).status,403);
 assert.equal((await request(session.url+'/result',{method:'POST',origin,cookie,body:JSON.stringify(sample())})).status,200);assert.equal((await session.result).browserMeasured,true);
 }finally{session.close();}}
});
