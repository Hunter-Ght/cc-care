'use strict';
const fs=require('node:fs'),path=require('node:path'),net=require('node:net'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const cfg=require('./config.cjs');
function read(service,run=args=>execFileSync('/usr/sbin/networksetup',args,{encoding:'utf8',timeout:5000})) {
 if(typeof service!=='string'||!service||service.length>256||/[\0\r\n]/.test(service)||service.startsWith('-'))throw Error('Invalid network service');
 const names=run(['-listallnetworkservices']).split('\n').slice(1).filter(x=>x&&!x.startsWith('*'));
 if(!names.includes(service))throw Error('Selected network service is unavailable');
 const ipv6=run(['-getinfo',service]).match(/^IPv6:\s*(.+)$/m)?.[1]?.trim().toLowerCase();
 const dns=run(['-getdnsservers',service]).split('\n').filter(x=>net.isIP(x));
 return {ipv6,dns};
}
function validate(p) {
 if(!p||typeof p.service!=='string'||!p.service||p.service.length>256||/[\0\r\n]/.test(p.service)||p.service.startsWith('-'))throw Error('Invalid network service');
 for(const s of [p.before,p.after]) if(!s||!['off','automatic','link-local only'].includes(s.ipv6)||!Array.isArray(s.dns)||s.dns.length>8||s.dns.some(x=>typeof x!=='string'||!net.isIP(x)))throw Error('Manual/unknown IPv6 cannot be changed safely; use System Settings');
 return p;
}
function plan(input,run) {
 const before=read(input.service,run);
 return validate({service:input.service,before,after:{ipv6:input.ipv6||before.ipv6,dns:input.dns===undefined?before.dns:input.dns}});
}
const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
function apply(p,runPrivileged) {
 validate(p);
 if(JSON.stringify(read(p.service))!==JSON.stringify(p.before))throw Error('Network settings changed since preview; preview again');
 const dir=path.join(cfg.home(),'system-network');const id=Date.now()+'-'+crypto.randomBytes(4).toString('hex');
 const file=path.join(dir,id+'.json');const record={id,plan:p,state:'pending',at:new Date().toISOString()};cfg.writeJSON(file,record);
 try {
  const helper=path.resolve(__dirname,'../../NetworkHelper');
  if(!fs.existsSync(helper))throw Error('Use the bundled CAC.app for administrator network operations');
  const command=quote(helper)+' apply '+quote(Buffer.from(JSON.stringify(p)).toString('base64'));
  // The only interpolated argument is a base64 data plan. The native helper validates
  // it again and executes fixed networksetup arguments; no user shell is evaluated.
  const script='do shell script '+JSON.stringify(command)+' with administrator privileges';
  (runPrivileged||((s)=>execFileSync('/usr/bin/osascript',['-e',s],{encoding:'utf8',stdio:['ignore','pipe','pipe']})))(script);
  const actual=read(p.service);if(JSON.stringify(actual)!==JSON.stringify(p.after))throw Error('System readback differs');
  record.state='applied';cfg.writeJSON(file,record);return {id,state:record.state,service:p.service,actual};
 } catch {record.state='needs-review';cfg.writeJSON(file,record);throw Error('System change did not complete or authorization was cancelled. Review network history '+id+' before retrying.');}
}
function history() {const dir=path.join(cfg.home(),'system-network');return fs.existsSync(dir)?fs.readdirSync(dir).filter(n=>/^\d+-[a-f0-9]{8}\.json$/.test(n)).sort().reverse().map(n=>cfg.readJSON(path.join(dir,n))):[];}
function restorePlan(id, reader=read) {
 if(!/^\d+-[a-f0-9]{8}$/.test(id||''))throw Error('Invalid network backup ID');
 const r=cfg.readJSON(path.join(cfg.home(),'system-network',id+'.json'));validate(r.plan);
 const current=reader(r.plan.service);
 // Permit a partially applied transaction, but never overwrite a third value.
 for(const key of ['ipv6','dns']) if(![r.plan.before[key],r.plan.after[key]].some(v=>JSON.stringify(v)===JSON.stringify(current[key])))throw Error('Network settings were changed outside CAC; automatic restore refused');
 return validate({service:r.plan.service,before:current,after:r.plan.before});
}
module.exports={read,validate,plan,apply,history,restorePlan};
