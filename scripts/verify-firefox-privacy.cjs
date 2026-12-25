'use strict';
// Offline trial: two empty profiles, same loopback origin, no account or public requests.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {spawn}=require('node:child_process'),assert=require('node:assert/strict');
const browser=require('../runtime/browser.cjs'),checks=require('../runtime/browser-check.cjs');
const region={timezone:'America/Los_Angeles',language:'en-US',locale:'en-US',languages:['en-US','en']};
const root=fs.mkdtempSync('/private/tmp/cc-firefox-privacy-');
let observation;
const local=http.createServer((req,res)=>{
  if(req.headers.host!=='127.0.0.1:'+local.address().port){res.writeHead(503);res.end();return;}
  if(req.url==='/'){
    res.setHeader('Content-Type','text/html');
    res.end(`<script>
      const old=localStorage.getItem('fixture');
      localStorage.setItem('fixture','seen');
      location.replace('/continue/'+(old==='seen'?'known':'new'));
    </script>`);
  }else if(['/continue/known','/continue/new'].includes(req.url)){
    observation={storage:req.url.endsWith('known'),cookie:(req.headers.cookie||'').split('; ').includes('fixture=seen')};
    res.writeHead(200,{'Set-Cookie':'fixture=seen; Max-Age=600; SameSite=Strict; Path=/'});res.end('ok');
  }else{res.writeHead(404);res.end();}
});
local.on('connect',(_req,s)=>s.destroy());
async function trial(label,mode,known) {
  const profile=path.join(root,label);
  fs.mkdirSync(profile,{recursive:true,mode:0o700});
  fs.writeFileSync(path.join(profile,'user.js'),browser.userJS(local.address().port,region,'compatible',mode),{mode:0o600});
  const session=await checks.begin({},{rendering:true,timeoutMs:18000,expectedRegion:region,requireRegionMatch:true});
  const preflight=await checks.begin({},{expectedRegion:region,requireRegionMatch:true,timeoutMs:15000,
    navigationTarget:session.url,profileProof:{initialize:true,token:require('node:crypto').randomBytes(32).toString('hex')}});
  observation=null;
  const child=spawn('/Applications/Firefox.app/Contents/MacOS/firefox',['--headless','--no-remote','--profile',profile,preflight.url,'http://127.0.0.1:'+local.address().port+'/'],
    {env:{HOME:profile,TMPDIR:profile,PATH:'/usr/bin:/bin',TZ:region.timezone,LANG:'en_US.UTF-8',MOZ_CRASHREPORTER_DISABLE:'1'},stdio:'ignore'});
  const exit=new Promise(resolve=>child.once('exit',resolve));
  try{
    const pre=await preflight.result;
    assert.equal(pre.observations.schema,3);
    const {observations:o}=await session.result;
    for(let i=0;i<50&&!observation;i++)await new Promise(r=>setTimeout(r,50));
    assert.deepEqual(observation,{storage:known,cookie:known});
    // Headless SIGTERM may precede the background storage flush.
    if(!known)await new Promise(resolve=>setTimeout(resolve,6500));
    const file=path.join(profile,'prefs.js');
    for(let attempt=0;attempt<80;attempt++){
      const line=fs.existsSync(file)&&fs.readFileSync(file,'utf8').split('\n').find(l=>l.startsWith('user_pref("privacy.fingerprintingProtection.granularOverrides",'));
      if(line && (mode==='natural'?line.endsWith(', "[]");'):line.includes('hcaptcha.com')))break;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.equal(o.schema,4);
    if(mode==='natural'){assert.equal(o.canvasConsistent,true);assert.equal(o.audioConsistent,true);}
    console.log({label,mode,storageAndCookieVerified:true,canvas:o.canvasConsistent,audio:o.audioConsistent});
  }finally{
    preflight.close();session.close();child.kill('SIGTERM');
    const timer=setTimeout(()=>child.kill('SIGKILL'),4000);await exit;clearTimeout(timer);
  }
  const saved=fs.readFileSync(path.join(profile,'prefs.js'),'utf8');
  const granular=saved.split('\n').find(l=>l.startsWith('user_pref("privacy.fingerprintingProtection.granularOverrides",'));
  if(mode==='natural')assert.ok(!granular||granular.endsWith(', "[]");'));
  else assert.ok(granular?.includes('hcaptcha.com'));
}
(async()=>{
  try{
    await new Promise(resolve=>local.listen(0,'127.0.0.1',resolve));
    await trial('A','strict',false);
    await trial('B','natural',false);
    await trial('A','natural',true);
    await trial('A','strict',true);
  }finally{local.closeAllConnections();local.close();fs.rmSync(root,{recursive:true,force:true});}
})().catch(e=>{console.error(e.message);process.exitCode=1;});
