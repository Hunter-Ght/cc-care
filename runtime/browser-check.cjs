'use strict';
// A local, one-shot observation page. It measures no OAuth/account data and makes
// no remote requests. A page self-report is not attestation of network safety.
const http = require('node:http');
const { randomBytes } = require('node:crypto');
const MAX_BODY = 4096;
const fields = ['schema','timezone','utcOffsetMinutes','languages','browser','browserMajor','platform','screen','hardwareConcurrency','canvasAvailable','webRTCAvailable'];
// Fonts that ship with Windows/Chinese office software or common Chinese Linux
// packages and are rare on a US Mac. Names are fixed: a page can only ever report
// members of this list, never the user's full font inventory.
const FONT_PROBES=['SimSun','NSimSun','SimHei','KaiTi','FangSong','Microsoft YaHei','Microsoft JhengHei','DengXian','WenQuanYi Micro Hei','WenQuanYi Zen Hei','FZShuSong-Z01','FZKai-Z03'];
const fontFields=['fontsVisible'];
const renderFields=['canvasConsistent','audioConsistent'];
const regionFields=['geolocationAPI','geolocationPermission','intlLocale','workerTimezone','workerLanguages','workerLocale','workerUTCOffsetMinutes'];
function exact(value, keys) { return value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value,k)); }
function normalize(value) {
  const invalid=()=>{ throw Error('Browser check returned invalid measurements'); };
  const keys=value?.schema===4?[...fields,...regionFields,...fontFields,...renderFields]:value?.schema===3?[...fields,...regionFields,...fontFields]:value?.schema===2?[...fields,...regionFields]:fields;
  if (!exact(value,keys) || ![1,2,3,4].includes(value.schema)) invalid();
  if(value.schema===4 && renderFields.some(k=>value[k]!==null && typeof value[k]!=='boolean'))invalid();
  if(value.schema>=3&&(!Array.isArray(value.fontsVisible)||value.fontsVisible.length>FONT_PROBES.length||value.fontsVisible.some((v,i,a)=>!FONT_PROBES.includes(v)||a.indexOf(v)!==i)))invalid();
  if(typeof value.timezone!=='string'||value.timezone.length>80||!/^[-A-Za-z0-9_+/]+$/.test(value.timezone))invalid();
  if(!Number.isInteger(value.utcOffsetMinutes)||Math.abs(value.utcOffsetMinutes)>1440)invalid();
  if(!Array.isArray(value.languages)||!value.languages.length||value.languages.length>5||value.languages.some(v=>typeof v!=='string'||v.length>35||!/^([A-Za-z]{2,8})(-[A-Za-z0-9]{1,8})*$/.test(v)))invalid();
  if(!['Firefox','Chromium','Other'].includes(value.browser)||!Number.isInteger(value.browserMajor)||value.browserMajor<0||value.browserMajor>999)invalid();
  if(!['Mac','Windows','Linux','Other'].includes(value.platform))invalid();
  if(!exact(value.screen,['widthBucket','heightBucket'])||Object.values(value.screen).some(v=>!Number.isInteger(v)||v<0||v>20000||v%100!==0))invalid();
  if(![0,1,2,4,8,16,32,64].includes(value.hardwareConcurrency)||typeof value.canvasAvailable!=='boolean'||typeof value.webRTCAvailable!=='boolean')invalid();
  if(value.schema>=2&&(typeof value.geolocationAPI!=='boolean'||!['denied','prompt','granted','unavailable'].includes(value.geolocationPermission)||typeof value.intlLocale!=='string'||value.intlLocale.length>35||!/^([A-Za-z]{2,8})(-[A-Za-z0-9]{1,8})*$/.test(value.intlLocale)))invalid();
  if(value.schema>=2&&(typeof value.workerTimezone!=='string'||value.workerTimezone.length>80||!/^[-A-Za-z0-9_+/]+$/.test(value.workerTimezone)||typeof value.workerLocale!=='string'||value.workerLocale.length>35||!/^([A-Za-z]{2,8})(-[A-Za-z0-9]{1,8})*$/.test(value.workerLocale)||!Number.isInteger(value.workerUTCOffsetMinutes)||Math.abs(value.workerUTCOffsetMinutes)>1440||!Array.isArray(value.workerLanguages)||value.workerLanguages.length>5||!value.workerLanguages.length||value.workerLanguages.some(v=>typeof v!=='string'||v.length>35||!/^([A-Za-z]{2,8})(-[A-Za-z0-9]{1,8})*$/.test(v))))invalid();
  // Copy only accepted values; retain neither request headers nor arbitrary text.
  return Object.fromEntries(keys.map(k=>[k,k==='screen'?{...value.screen}:k==='languages'?[...value.languages]:value[k]]));
}
function offsetMinutes(zone,now=Date.now()) {
  const text=new Intl.DateTimeFormat('en-US',{timeZone:zone,timeZoneName:'shortOffset'}).formatToParts(now).find(p=>p.type==='timeZoneName').value;
  if(text==='GMT')return 0;const m=text.match(/^GMT([+-])(\d{1,2})(?::(\d{2}))?$/);if(!m)throw Error('Cannot verify region timezone offset');
  return (m[1]==='+'?-1:1)*(Number(m[2])*60+Number(m[3]||0));
}
function sameZone(a,b) {try{return new Intl.DateTimeFormat('en-US',{timeZone:a}).resolvedOptions().timeZone===new Intl.DateTimeFormat('en-US',{timeZone:b}).resolvedOptions().timeZone;}catch{return false;}}
function report(value,expectedRegion=null,headers={}) {
  const observations=normalize(value);
  const expected=expectedRegion?{timezone:expectedRegion.timezone,language:expectedRegion.language,locale:expectedRegion.locale,languages:expectedRegion.languages||[expectedRegion.language]}:null;
  const acceptLanguage=typeof headers.acceptLanguage==='string'&&headers.acceptLanguage.length<250&&/^[A-Za-z0-9,;.\- =]*$/.test(headers.acceptLanguage)?headers.acceptLanguage:null;
  return {
    schema:1, measuredAt:new Date().toISOString(), source:'dedicated-browser-local-page', browserMeasured:true,
    observations,expectedRegion:expected,observedAcceptLanguage:acceptLanguage,
    checks:{firefox:observations.browser==='Firefox',webRTCDisabled:!observations.webRTCAvailable,timezoneUTC:['UTC','Etc/UTC','GMT','Etc/GMT','Atlantic/Reykjavik'].includes(observations.timezone)&&observations.utcOffsetMinutes===0,
      timezoneMatchesExit:Boolean(expected&&sameZone(observations.timezone,expected.timezone)&&observations.utcOffsetMinutes===offsetMinutes(expected.timezone)),
      languageMatchesRegion:Boolean(expected&&observations.languages[0]===expected.language&&observations.languages.every(v=>expected.languages.includes(v))),
      localeMatchesRegion:Boolean(expected&&observations.intlLocale&&Intl.getCanonicalLocales(observations.intlLocale)[0]===Intl.getCanonicalLocales(expected.locale)[0]),
      acceptLanguageMatchesRegion:Boolean(expected&&acceptLanguage?.split(',')[0].trim()===expected.language),
      workerTimezoneMatchesExit:Boolean(expected&&sameZone(observations.workerTimezone,expected.timezone)&&observations.workerUTCOffsetMinutes===offsetMinutes(expected.timezone)),
      workerLanguageMatchesRegion:Boolean(expected&&observations.workerLanguages?.[0]===expected.language&&observations.workerLanguages.every(v=>expected.languages.includes(v))&&observations.workerLocale===expected.locale),
      geolocationBlocked:observations.geolocationAPI===false||observations.geolocationPermission==='denied',
      // null: an older page did not measure fonts. Fonts are what a web page can detect, not what is installed.
      regionalFontsHidden:Array.isArray(observations.fontsVisible)?observations.fontsVisible.length===0:null},
    browserSelfReport:true, guardRouteMeasured:false, dnsLeakTested:false, udpLeakTested:false,
    authenticatedOAuthTested:false, browserFingerprintAnonymityProven:false
  };
}
// Serialized only into an explicit local check, never the login preflight.
// Compare synthetic readings in page memory. No digest or sample crosses HTTP.
async function compareRendering() {
  function pixels() {
    const canvas=document.createElement('canvas');
    canvas.width=120;canvas.height=40;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='#385580';ctx.fillRect(0,0,120,40);
    ctx.fillStyle='#fff';ctx.font='16px sans-serif';ctx.fillText('CC Care',8,24);
    return ctx.getImageData(0,0,120,40).data;
  }
  async function samples() {
    const ctx=new OfflineAudioContext(1,4096,44100);
    const tone=ctx.createOscillator();
    tone.connect(ctx.destination);tone.start();
    return (await ctx.startRendering()).getChannelData(0);
  }
  async function compare(render,valid) {
    try {
      const a=await render(),b=await render();
      if(!valid(a)||!valid(b)||a.length!==b.length)return null;
      return a.every((v,i)=>v===b[i]);
    } catch {return null;}
  }
  const canvasConsistent=await compare(pixels,a=>a.some((v,i)=>i%4===0&&v!==a[0]));
  const audioConsistent=await Promise.race([
    compare(samples,a=>a.every(Number.isFinite)&&a.some(v=>Math.abs(v)>0.000001)),
    new Promise(resolve=>setTimeout(()=>resolve(null),2000))
  ]);
  return {canvasConsistent,audioConsistent};
}
function pageHTML(nonce,rendering=false) {
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>CC Care 浏览器检查</title>
<style nonce="${nonce}">body{font:16px -apple-system,BlinkMacSystemFont,sans-serif;max-width:640px;margin:10vh auto;padding:24px;color:#213547;background:#f7f8fa}main{padding:32px;border-radius:20px;background:white}h1{font-size:26px}p{line-height:1.7;color:#526173}#state{font-weight:600;color:#245d44}li{margin:12px 0}small{color:#687786}</style>
<main><h1>检查专用浏览器</h1><p>本页只在这台 Mac 上运行。它会读取浏览器公开的基本设置，不读取网站 Cookie、登录信息或聊天，也不会连接外部检测网站。${rendering?'本页比较两次合成图像与离线音频，只报告一致性，不保存样本。':''}</p><p id="state">正在检查…</p><ul id="details"></ul><small>这次检查不包含 DNS、UDP 泄漏测试，也不能证明匿名或账号不可关联。实际代理出口请回到 CC Care 查看网络检查。</small></main>
<script nonce="${nonce}">
(async()=>{const state=document.getElementById('state'),list=document.getElementById('details');try{
 const ua=navigator.userAgent,firefox=ua.match(/Firefox\\/(\\d+)/),chrome=ua.match(/(?:Chrome|Chromium)\\/(\\d+)/);
 const bucket=n=>Math.min(20000,Math.max(0,Math.round(n/100)*100));
 const cpu=n=>[1,2,4,8,16,32,64].find(v=>n<=v)||64;
 let permission='unavailable';try{const r=await Promise.race([navigator.permissions.query({name:'geolocation'}),new Promise(r=>setTimeout(()=>r(null),1500))]);if(r&&['denied','prompt','granted'].includes(r.state))permission=r.state}catch{}
 const worker=await new Promise((resolve,reject)=>{let w;const timer=setTimeout(()=>{w?.terminate();reject(Error('Worker measurement timed out'))},5000);try{w=new Worker(location.pathname+'/worker');w.onmessage=e=>{clearTimeout(timer);w.terminate();resolve(e.data)};w.onerror=()=>{clearTimeout(timer);w.terminate();reject(Error('Worker measurement failed'))}}catch(e){clearTimeout(timer);reject(e)}});
 const probe=(()=>{try{const ctx=document.createElement('canvas').getContext('2d'),text='mmmmmmmmmmlli\u4e2d\u6587\u5b57\u4f53',bases=['monospace','sans-serif','serif'],width=(font)=>{ctx.font='72px '+font;return ctx.measureText(text).width},ref=bases.map(b=>width(b));return ${JSON.stringify(FONT_PROBES)}.filter(f=>bases.some((b,i)=>Math.abs(width('"'+f+'",'+b)-ref[i])>0.01))}catch{return []}})();
 const data={schema:3,fontsVisible:probe,timezone:Intl.DateTimeFormat().resolvedOptions().timeZone||'Unknown',utcOffsetMinutes:new Date().getTimezoneOffset(),languages:Array.from(navigator.languages||[navigator.language]).slice(0,5),intlLocale:Intl.DateTimeFormat().resolvedOptions().locale,workerTimezone:worker.timezone,workerLanguages:worker.languages,workerLocale:worker.locale,workerUTCOffsetMinutes:worker.utcOffsetMinutes,geolocationAPI:typeof navigator.geolocation!=='undefined',geolocationPermission:permission,browser:firefox?'Firefox':chrome?'Chromium':'Other',browserMajor:Number((firefox||chrome||[])[1]||0),platform:/Mac/.test(navigator.platform)?'Mac':/Win/.test(navigator.platform)?'Windows':/Linux/.test(navigator.platform)?'Linux':'Other',screen:{widthBucket:bucket(screen.width),heightBucket:bucket(screen.height)},hardwareConcurrency:cpu(navigator.hardwareConcurrency||1),canvasAvailable:Boolean(document.createElement('canvas').getContext('2d')),webRTCAvailable:typeof RTCPeerConnection!=='undefined'||typeof webkitRTCPeerConnection!=='undefined'};
 ${rendering ? 'Object.assign(data,{schema:4},await ('+compareRendering.toString()+')());' : ''}
 const response=await fetch(location.pathname+'/result',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),credentials:'same-origin',cache:'no-store'});if(!response.ok)throw Error('rejected');const accepted=await response.json();
 state.textContent='检查完成，请回到 CC Care 查看结果。';for(const line of ['浏览器：'+data.browser+' '+data.browserMajor,'时区：'+data.timezone,'语言：'+data.languages.join('、'),'定位：'+(!data.geolocationAPI||data.geolocationPermission==='denied'?'已拒绝':'尚未确认拒绝，不能视为通过'),'WebRTC：'+(data.webRTCAvailable?'接口可用，请检查设置':'接口已关闭'),'屏幕尺寸：约 '+data.screen.widthBucket+' × '+data.screen.heightBucket+'（已取整）','Canvas：'+(data.canvasAvailable?'接口可用':'接口不可用'),'地区特征字体：'+(data.fontsVisible.length?'网页可以探测到 '+data.fontsVisible.length+' 个':'网页探测不到')]){const li=document.createElement('li');li.textContent=line;list.appendChild(li)}
 if(data.schema===4){
   for(const [name,value] of [['Canvas',data.canvasConsistent],['离线音频',data.audioConsistent]]){
     const li=document.createElement('li');li.textContent=name+' 重复渲染：'+(value===null?'未取得有效读数':value?'两次一致':'两次不同');list.appendChild(li);
   }
 }
 if(accepted.next)location.replace(accepted.next);
 }catch{state.textContent='检查未通过，已停止打开外部页面。请回到 CC Care 查看设置并重新检查。'}})();</script></html>`;
}
async function begin(_c, options={}) {
  const proof=options.profileProof;
  const rendering=options.rendering===true&&!proof&&!options.navigationTarget;
  if(proof&&(!/^[a-f0-9]{64}$/.test(proof.token)||typeof proof.initialize!=='boolean'))throw Error('Invalid dedicated browser proof');
  const timeoutMs=options.timeoutMs??45000;
  if(!Number.isInteger(timeoutMs)||timeoutMs<25||timeoutMs>120000)throw Error('Invalid browser check timeout');
  const token=randomBytes(32).toString('hex'),nonce=randomBytes(24).toString('base64');
  const route='/check/'+token;
  let resolve,reject,settled=false,timer,origin,closed=false;
  const result=new Promise((r,j)=>{resolve=r;reject=j;});result.catch(()=>{});
  const sockets=new Set();
  const finish=(err,value)=>{if(settled)return;settled=true;clearTimeout(timer);if(err)reject(err);else resolve(value);};
  const server=http.createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('Content-Security-Policy',`default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
    const deny=(status=403)=>{res.writeHead(status);res.end('Request refused');};
    if(settled||req.headers.host!==origin?.slice(7)||req.headers.origin&&req.headers.origin!==origin||req.headers['sec-fetch-site']==='cross-site')return deny();
    // A reusable browser must already own the private loopback proof cookie.
    // Only a newly spawned, explicit-profile instance may initialize it. Never
    // send a destination (including an OAuth URL) to the wrong profile.
    const cookieOK=!proof||String(req.headers.cookie||'').split(';').map(s=>s.trim()).filter(s=>s.startsWith('cccare_profile_proof=')).length===1&&String(req.headers.cookie||'').split(';').map(s=>s.trim()).includes('cccare_profile_proof='+proof.token);
    if(!cookieOK&&!(proof?.initialize&&req.method==='GET'&&req.url===route))return deny();
    if(req.method==='GET'&&req.url===route){if(proof?.initialize)res.setHeader('Set-Cookie','cccare_profile_proof='+proof.token+'; Path=/; HttpOnly; SameSite=Strict');res.setHeader('Content-Type','text/html; charset=utf-8');res.end(pageHTML(nonce,rendering));return;}
    if(req.method==='GET'&&req.url===route+'/worker'){res.setHeader('Content-Type','application/javascript');res.end("postMessage({timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,utcOffsetMinutes:new Date().getTimezoneOffset(),locale:Intl.DateTimeFormat().resolvedOptions().locale,languages:Array.from(navigator.languages||[navigator.language]).slice(0,5)})");return;}
    if(req.method!=='POST'||req.url!==route+'/result')return deny(404);
    if(req.headers.origin!==origin||req.headers['content-type']!=='application/json'||req.headers['content-encoding'])return deny();
    let size=0,chunks=[];
    try{
      for await(const chunk of req){size+=chunk.length;if(size>MAX_BODY){deny(413);req.resume();return;}chunks.push(chunk);}
      const value=report(JSON.parse(Buffer.concat(chunks).toString('utf8')),options.expectedRegion,{acceptLanguage:req.headers['accept-language']});
      if((value.observations.schema===4)!==rendering)return deny(400);
      if(options.requireRegionMatch&&(!value.checks.firefox||!value.checks.webRTCDisabled||!value.checks.geolocationBlocked||!value.checks.timezoneMatchesExit||!value.checks.languageMatchesRegion||!value.checks.localeMatchesRegion||!value.checks.acceptLanguageMatchesRegion||!value.checks.workerTimezoneMatchesExit||!value.checks.workerLanguageMatchesRegion)){
        res.writeHead(412);res.end('Browser region protection did not match');finish(Error('Dedicated browser region or location protection did not match; external navigation refused'));setImmediate(closeServer);return;
      }
      if(options.beforeAccept){try{await options.beforeAccept();}catch{res.writeHead(412);res.end('Validated route changed');finish(Error('Validated region changed before external navigation; refused'));setImmediate(closeServer);return;}}
      // Commit once before yielding to prevent concurrent reports/replay.
      if(settled)return deny(409);
      res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({accepted:true,...(options.navigationTarget?{next:options.navigationTarget}:{})}));finish(null,value);
      setImmediate(closeServer);
    }catch{deny(400);}
  });
  server.headersTimeout=5000;server.requestTimeout=5000;server.keepAliveTimeout=1000;
  server.maxConnections=8;server.maxHeadersCount=24;
  server.on('connection',socket=>{sockets.add(socket);socket.on('error',()=>{});socket.once('close',()=>sockets.delete(socket));});
  function closeServer(){if(closed)return;closed=true;server.close();server.closeIdleConnections();for(const socket of sockets)socket.destroy();}
  await new Promise((r,j)=>{server.once('error',j);server.listen(0,'127.0.0.1',r);});
  origin=`http://127.0.0.1:${server.address().port}`;
  timer=setTimeout(()=>{finish(Error('Browser check timed out; no browser measurements received'));closeServer();},timeoutMs);
  return {url:origin+route,result,close(){finish(Error('Browser check cancelled'));closeServer();}};
}
async function run(c,launchFn,options={}){
  if(typeof launchFn!=='function')throw Error('Browser check requires the dedicated browser launcher');
  const session=await begin(c,options);
  try{await launchFn(c,session.url);return await session.result;}finally{session.close();}
}
module.exports={begin,run,normalize,report,pageHTML,offsetMinutes,sameZone,FONT_PROBES};
