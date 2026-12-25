'use strict';
// Before a non-English policy can be saved, measure this Firefox without any
// real profile or external page. A failed trial never changes the saved policy.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),cp=require('node:child_process');
async function verify(c,language,{launch,timeoutMs=25000}={}){
 const region=require('./region.cjs'),policy={mode:'exit-ip',language};region.validatePolicy(policy);
 const locale=region.localeFor({...c,region:policy},c.expectedCountry);
 if(locale==='en-US')return {required:false,language,locale};
 if(!c.browser)throw Error('请先准备专用 Firefox，再验证地区语言');
 const expected={timezone:'UTC',language:locale,locale,languages:[locale,new Intl.Locale(locale).language]},dir=fs.mkdtempSync('/private/tmp/cc-language-trial-');let child,session;const beforeHash=require('./privacy.cjs').fileHash(c.browser.binary);const cancel=()=>session?.close();process.once('SIGTERM',cancel);process.once('SIGINT',cancel);
 const proxy=http.createServer((_q,r)=>{r.writeHead(502);r.end();});proxy.on('connect',(_q,s)=>s.end('HTTP/1.1 503 Refused\r\nConnection: close\r\n\r\n'));
 try{
  await new Promise((ok,no)=>{proxy.once('error',no);proxy.listen(0,'127.0.0.1',ok);});
  fs.writeFileSync(path.join(dir,'user.js'),require('./browser.cjs').userJS(proxy.address().port,expected,require('./browser-transport.cjs').read(c).mode,require('./browser-fingerprint.cjs').read(c).mode),{mode:0o600});
  session=await require('./browser-check.cjs').begin(c,{expectedRegion:expected,requireRegionMatch:true,timeoutMs});
  const spawn=launch||(()=>cp.spawn(c.browser.binary,['--headless','--no-remote','--profile',dir,session.url],{env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',HOME:dir,MOZ_APP_DATA:path.join(dir,'firefox-app-data'),MOZ_LOCAL_APP_DATA:path.join(dir,'firefox-local-data'),TMPDIR:dir,TZ:'UTC',LANG:locale.replaceAll('-','_')+'.UTF-8',LC_ALL:locale.replaceAll('-','_')+'.UTF-8',MOZ_CRASHREPORTER_DISABLE:'1'},stdio:'ignore'}));
  child=spawn();child?.on?.('error',()=>{});await session.result;if(beforeHash!==require('./privacy.cjs').fileHash(c.browser.binary))throw Error();
  return {required:true,passed:true,language,locale,binaryHash:require('./privacy.cjs').fileHash(c.browser.binary),measuredAt:Date.now(),scope:'disposable-local-renderer-only',realAccountsUsed:false,externalNetworkAllowed:false};
 }catch{throw Error('当前 Firefox 未能一致输出所选语言与日期格式，设置尚未修改。请保持英文，或准备支持该语言的 Firefox 后重新验证；不会按本机地区放行。');}
 finally{process.removeListener('SIGTERM',cancel);process.removeListener('SIGINT',cancel);session?.close();if(child&&child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');await Promise.race([new Promise(r=>child.once('exit',r)),new Promise(r=>setTimeout(r,2000))]);if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');}proxy.closeAllConnections();proxy.close();fs.rmSync(dir,{recursive:true,force:true});}
}
module.exports={verify};
