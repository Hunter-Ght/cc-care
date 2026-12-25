'use strict';
const path=require('node:path'),cp=require('node:child_process'),region=require('./region.cjs');
// A local helper probe, not a claim that a Claude request or VSCode panel ran.
function probe(c){
 const r=region.current(c),env=region.environment(c,{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',HOME:require('node:os').tmpdir()},r);
 const hook=path.join(__dirname,'region-hook.cjs');
 const script=`(async()=>{require(${JSON.stringify(hook)}).install();const denied=await new Promise(resolve=>navigator.geolocation.getCurrentPosition(()=>resolve(false),e=>resolve(e.code===1)));const permission=await navigator.permissions.query({name:'geolocation'});process.stdout.write(JSON.stringify({timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,locale:Intl.NumberFormat().resolvedOptions().locale,language:navigator.language,geolocationDenied:denied&&permission.state==='denied'}));})().catch(()=>{process.exitCode=1});`;

 const result=cp.spawnSync(process.execPath,['-e',script],{env,encoding:'utf8',timeout:8000,maxBuffer:8192});
 if(result.status!==0||result.error)throw Error('Local region startup probe failed; region protection is not verified');
 let observed;try{observed=JSON.parse(result.stdout);}catch{throw Error('Local region startup probe returned no measurements');}
 const report={...observed,source:'local-managed-node-probe',timezoneMatches:observed.timezone===r.timezone,languageMatches:observed.locale===r.locale&&observed.language===r.language};
 if(!report.timezoneMatches||!report.languageMatches||!report.geolocationDenied)throw Error('Local region startup probe did not match the exit-IP policy');
 return report;
}
module.exports={probe};
