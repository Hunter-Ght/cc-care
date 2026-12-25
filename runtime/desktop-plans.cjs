'use strict';
const cfg=require('./config.cjs'),deploy=require('./deploy.cjs'),path=require('node:path'),crypto=require('node:crypto'),fs=require('node:fs');
function plan(input) {
 const c=cfg.load(input.env);
 require('./connection-safety.cjs').ordinarySetup(input,c);
 if(!c.engine&&!path.isAbsolute(input.script||''))throw Error('Choose the associated Clash script first');
 const p=deploy.plan(c,{...(!c.engine?{script:input.script}:{}),service:true,...(!c.engine&&input.policy?{networkPolicy:input.policy}:{})});
 const id=Date.now()+'-'+crypto.randomBytes(4).toString('hex');
 let scriptPreview=null;if(!c.engine){const op=p.operations.find(o=>o.kind==='script'),before=op?op.before:fs.readFileSync(input.script,'utf8'),after=op?op.after:before;scriptPreview=require('./script-preview.cjs').create(c.name,{script:input.script,before,after,stage:'route'});}
 cfg.writeJSON(path.join(cfg.envDir(c.name),'desktop-plans',id+'.json'),{...p,id,scriptPreview,profileHash:cfg.fingerprint(c),desktopSettings:{script:c.engine?'':input.script,policy:c.engine?'':input.policy||''}});
 return {id,scriptPreview,...deploy.summary(p)};
}
function apply(n,id) {
 if(!/^\d+-[a-f0-9]{8}$/.test(id||''))throw Error('Preview the configuration changes first');
 const c=cfg.load(n),p=cfg.readJSON(path.join(cfg.envDir(n),'desktop-plans',id+'.json'));
 require('./connection-safety.cjs').ordinarySetup(p.desktopSettings||{},c);
 if(p.environment!==n||p.profileHash!==cfg.fingerprint(c))throw Error('Configuration changed since preview; preview again');
 if(c.proxyClientBinding)require('./proxy-clients.cjs').bindingState(c);
 const result=deploy.apply(p);
 require('./desktop-settings.cjs').save(n,p.desktopSettings);return result;
}
module.exports={plan,apply};
