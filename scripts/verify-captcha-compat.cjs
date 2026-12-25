'use strict';
// Local synthetic cross-site Canvas trial. All .test HTTP origins terminate at
// this loopback proxy. No hCaptcha code, OAuth, cookies, accounts or public net.
const fs=require('fs'),path=require('path'),http=require('http'),cp=require('child_process'),assert=require('assert/strict');
const core=process.argv.find(v=>v.startsWith('--core='))?.slice(7)||path.resolve(__dirname,'..');if(!path.isAbsolute(core))throw Error('Core must be absolute');const browser=require(path.join(core,'runtime/browser.cjs'));
const temp=fs.mkdtempSync('/private/tmp/cc-canvas-trial-'),results=[];let child,resolveSample,rejectSample,timer;
const drawing=`function measure(){const canvas=document.createElement('canvas');canvas.width=64;canvas.height=64;const ctx=canvas.getContext('2d'),expected=new Uint8ClampedArray(64*64*4);let seed=23;for(let y=0;y<64;y++)for(let x=0;x<64;x++){seed=(seed*1664525+1013904223)>>>0;const r=seed&255,g=(seed>>>8)&255,b=(seed>>>16)&255;ctx.fillStyle='rgb('+r+','+g+','+b+')';ctx.fillRect(x,y,1,1);expected.set([r,g,b,255],(y*64+x)*4);}let data;try{data=ctx.getImageData(0,0,64,64).data;}catch(e){return {error:e.name};}let exact=0,near=0,hash=2166136261;for(let i=0;i<data.length;i++){if(data[i]===expected[i])exact++;if(Math.abs(data[i]-expected[i])<=2)near++;hash=Math.imul(hash^data[i],16777619)>>>0;}return {exact:exact/data.length,near:near/data.length,digest:hash.toString(16),length:data.length};}`;
const allowed=new Set(['cccare-top.test','cccare-captcha.test','cccare-other.test']);let rejected=0;
const server=http.createServer((req,res)=>{let u;try{u=new URL(req.url);}catch{res.writeHead(503);res.end();return;}if(!allowed.has(u.hostname)){rejected++;res.writeHead(503);res.end();return;}res.setHeader('Cache-Control','no-store');
 if(req.method==='POST'&&u.pathname==='/result'){let body='';req.on('data',v=>{body+=v;if(body.length>4096)req.destroy();});req.on('end',()=>{try{const v=JSON.parse(body);res.end('ok');clearTimeout(timer);resolveSample(v);}catch(e){rejectSample(e);}});return;}
 res.setHeader('Content-Type','text/html');
 if(u.pathname==='/frame'){res.end(`<script>${drawing};parent.postMessage({host:location.hostname,value:measure()},'*');</script>`);return;}
 res.end(`<html><script>${drawing};const result={firstParty:measure(),frames:{}};addEventListener('message',async e=>{if(!['http://cccare-captcha.test','http://cccare-other.test'].includes(e.origin))return;result.frames[e.data.host]=e.data.value;if(Object.keys(result.frames).length===2)await fetch('/result',{method:'POST',body:JSON.stringify(result)});});</script><iframe src="http://cccare-captcha.test/frame"></iframe><iframe src="http://cccare-other.test/frame"></iframe></html>`);
});server.on('connection',s=>s.on('error',()=>{}));server.on('clientError',(_e,s)=>s.destroy());server.on('connect',(_q,s)=>{rejected++;s.end('HTTP/1.1 503 No external traffic permitted\r\nConnection: close\r\n\r\n');});
(async()=>{await new Promise(r=>server.listen(0,'127.0.0.1',r));try{
 for(const mode of ['plain','strict','compatible','compatible-repeat']){const dir=path.join(temp,mode);fs.mkdirSync(dir,{mode:0o700});const prefs=browser.preferences(server.address().port,{timezone:'America/Los_Angeles',language:'en-US',locale:'en-US',languages:['en-US','en']});
 if(mode==='plain'){Object.assign(prefs,{'privacy.fingerprintingProtection':false,'privacy.fingerprintingProtection.pbmode':false,'privacy.baselineFingerprintingProtection':false,'browser.contentblocking.category':'custom'});}
 const production=JSON.parse(prefs['privacy.fingerprintingProtection.granularOverrides']);
 // The real scope is verified by unit tests; this native HTTP fixture replaces
 // only domains with reserved .test domains so no public origin is requested.
 if(mode.startsWith('compatible')){const mapped=production.filter(v=>v.firstPartyDomain==='claude.ai').map(v=>({...v,firstPartyDomain:'cccare-top.test',thirdPartyDomain:'cccare-captcha.test'}));assert.equal(mapped.length,1);prefs['privacy.fingerprintingProtection.granularOverrides']=JSON.stringify(mapped);}
 else prefs['privacy.fingerprintingProtection.granularOverrides']='';
 fs.writeFileSync(path.join(dir,'user.js'),Object.entries(prefs).map(([k,v])=>'user_pref('+JSON.stringify(k)+', '+JSON.stringify(v)+');').join('\n'),{mode:0o600});
 const sample=new Promise((ok,no)=>{resolveSample=ok;rejectSample=no;timer=setTimeout(()=>no(Error('Local canvas fixture timed out')),20000);});
 child=cp.spawn('/Applications/Firefox.app/Contents/MacOS/firefox',['--headless','--no-remote','--profile',dir,'http://cccare-top.test/top'],{env:{PATH:'/usr/bin:/bin',HOME:dir,TMPDIR:dir,TZ:'America/Los_Angeles',MOZ_CRASHREPORTER_DISABLE:'1'},stdio:'ignore'});child.on('error',()=>{});
 try{const value=await sample;results.push({mode,...value});}finally{clearTimeout(timer);child.kill('SIGTERM');await new Promise(r=>{const t=setTimeout(r,2000);child.once('exit',()=>{clearTimeout(t);r();});});if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');child=null;}
 }
 const plain=results.find(v=>v.mode==='plain'),strict=results.find(v=>v.mode==='strict'),a=results.find(v=>v.mode==='compatible'),b=results.find(v=>v.mode==='compatible-repeat');
 assert.equal(plain.frames['cccare-captcha.test'].exact,1);
 for(const v of [strict,a,b])assert.ok(v.frames['cccare-other.test'].near<.1,'Unrelated third party must remain blocked');
 assert.ok(strict.frames['cccare-captcha.test'].near<.1,'Strict baseline must reproduce rejection');
 for(const v of [a,b]){const frame=v.frames['cccare-captcha.test'];assert.ok(frame.near>.98&&frame.exact<1,'Compatible frame must retain the drawn content with actual pixel perturbation');assert.notEqual(frame.digest,plain.frames['cccare-captcha.test'].digest);assert.ok(v.firstParty.near<.1,'First-party protection must not be exempted');}
 assert.notEqual(a.frames['cccare-captcha.test'].digest,b.frames['cccare-captcha.test'].digest,'Separate empty profiles must not share the same Canvas result');
 console.log(JSON.stringify({passed:true,domainAndSchemeSubstitution:'reserved-.test-HTTP-origins-at-loopback-proxy',realHcaptchaAcceptance:false,results,rejectedExternalRequests:rejected,publicRequestsAllowed:false,realAccountsUsed:false,realCaptchaLoaded:false,userProfileChanged:false},null,2));
 }finally{clearTimeout(timer);if(child)child.kill('SIGTERM');server.closeAllConnections();server.close();fs.rmSync(temp,{recursive:true,force:true});}})().catch(e=>{console.error(e.message);process.exitCode=1;});
