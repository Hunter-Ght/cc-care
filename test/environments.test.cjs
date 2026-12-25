'use strict';
const {test,beforeEach,afterEach}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const cfg=require('../runtime/config.cjs'),envs=require('../runtime/environments.cjs'),settings=require('../runtime/desktop-settings.cjs');
let temp,previous;
beforeEach(()=>{previous=process.env.CAC_HOME;temp=fs.mkdtempSync('/private/tmp/cce-env-');process.env.CAC_HOME=path.join(temp,'state');});
afterEach(()=>{if(previous===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=previous;fs.rmSync(temp,{recursive:true,force:true});});
const files=['uuid','machine_id','hostname','mac_address'];
const idle={withLock:fn=>fn(),inspect:()=>({busy:false,serviceLoaded:false})};
const identities=n=>Object.fromEntries(files.map(f=>[f,fs.readFileSync(path.join(cfg.envDir(n),f),'utf8')]));
test('fresh environments have opaque nonreused IDs, independent identity and empty data despite identical friendly labels',()=>{
 const a=envs.create({label:'新节点测试'}),b=envs.create({label:'新节点测试'});
 assert.match(a.environment,/^env-[a-f0-9]{16}$/);assert.notEqual(a.environment,b.environment);assert.equal(a.label,b.label);
 assert.equal(a.state,'draft');assert.equal(a.configured,false);assert.equal(a.loginData,'empty');assert.equal(a.browserData,'empty');
 const one=identities(a.environment),two=identities(b.environment);for(const f of files)assert.notEqual(one[f],two[f]);
 assert.deepEqual(JSON.parse(fs.readFileSync(path.join(cfg.envDir(a.environment),'.claude/settings.json'))),{});
 for(const item of ['managed.json','privacy-verification.json','browser','vscode','desktop-settings.json'])assert.equal(fs.existsSync(path.join(cfg.envDir(a.environment),item)),false,item);
 const rows=envs.list();assert.equal(rows.length,2);assert.ok(rows.every(r=>r.identityProvenance==='fresh-at-creation'&&r.loginData==='not-inspected'&&r.browserData==='not-inspected'));
 assert.equal(envs.read(a.environment).label,'新节点测试');
 const draft=settings.draft(a.environment);assert.equal(draft.label,'新节点测试');assert.equal(draft.env,a.environment);assert.equal(draft.node,'');
});
test('new creation never reuses a collided legacy leftover directory, and never accepts source-copy inputs',()=>{
 fs.mkdirSync(path.join(cfg.home(),'envs'),{recursive:true,mode:0o700});
 const collided='env-'+'11'.repeat(8),dir=cfg.envDir(collided);fs.mkdirSync(dir,{mode:0o700});fs.writeFileSync(path.join(dir,'uuid'),'legacy-identity',{mode:0o600});
 const random=crypto.randomBytes;let attempts=0;
 crypto.randomBytes=size=>size===8?Buffer.alloc(8,++attempts===1?0x11:0x22):random(size);
 let fresh;try{fresh=envs.create({label:'独立环境'});}finally{crypto.randomBytes=random;}
 assert.equal(fresh.environment,'env-'+'22'.repeat(8));assert.equal(fs.readFileSync(path.join(dir,'uuid'),'utf8'),'legacy-identity');assert.equal(fs.existsSync(path.join(dir,'environment.json')),false);
 assert.throws(()=>envs.create({label:'复制',source:collided}),/只接受名称/);
 assert.throws(()=>envs.create({label:'复制',copyAccounts:true}),/只接受名称/);
});
test('failed metadata publication removes only this call generated files and preserves all existing environments',()=>{
 const a=envs.create({label:'原有环境'}),before=identities(a.environment),write=fs.linkSync;
 fs.linkSync=(from,to)=>{if(path.basename(to)==='environment.json')throw Error('fixture commit denied');return write(from,to);};
 try{assert.throws(()=>envs.create({label:'创建失败'}),/fixture commit denied/);}finally{fs.linkSync=write;}
 assert.deepEqual(identities(a.environment),before);assert.deepEqual(envs.list().map(r=>r.environment),[a.environment]);
 assert.deepEqual(fs.readdirSync(path.join(cfg.home(),'envs')),[a.environment]);
});
test('rename affects label only; profile creation keeps fresh identities, binds data path and never imports old sessions',()=>{
 const a=envs.create({label:'测试'}),before=identities(a.environment);
 const renamed=envs.rename(a.environment,'日常工作',{sessions:idle});assert.equal(renamed.label,'日常工作');assert.deepEqual(identities(a.environment),before);
 assert.throws(()=>cfg.create(a.environment,{mode:'isolated',configDir:path.join(temp,'other')}),/自己的 Claude/);
 const c=cfg.create(a.environment,{mode:'isolated'});assert.equal(c.configDir,path.join(cfg.envDir(a.environment),'.claude'));assert.deepEqual(identities(a.environment),before);
 assert.equal(envs.read(a.environment).state,'configured');assert.equal(envs.read(a.environment).loginData,'not-inspected');
 const fingerprint=cfg.fingerprint(c);envs.rename(a.environment,'另一个显示名称',{sessions:idle});assert.equal(cfg.fingerprint(cfg.load(a.environment)),fingerprint);
});
test('archive and restore share session lock, refuse active sessions or a loaded service, and preserve identity and data',()=>{
 const a=envs.create({label:'可归档'});cfg.create(a.environment,{mode:'isolated'});const before=identities(a.environment),f=path.join(cfg.envDir(a.environment),'.claude','history.jsonl');fs.writeFileSync(f,'fixture history\n',{mode:0o600});
 for(const status of [{busy:true,serviceLoaded:false},{busy:false,serviceLoaded:true}])assert.throws(()=>envs.archive(a.environment,{sessions:{...idle,inspect:()=>status}}),/退出这个环境/);
 let locks=0,inside=false;const sessions={withLock(fn){locks++;inside=true;try{return fn();}finally{inside=false;}},inspect(){assert.equal(inside,true);return {busy:false,serviceLoaded:false};}};
 assert.equal(envs.archive(a.environment,{sessions}).state,'archived');assert.equal(locks,1);assert.throws(()=>envs.assertUsable(a.environment),/归档/);
 assert.throws(()=>settings.draft(a.environment),/Configuration already exists/);
 assert.equal(fs.readFileSync(f,'utf8'),'fixture history\n');assert.deepEqual(identities(a.environment),before);
 assert.equal(envs.restore(a.environment,{sessions}).state,'configured');assert.equal(locks,2);assert.equal(envs.assertUsable(a.environment),true);assert.deepEqual(identities(a.environment),before);
});
test('existing managed profiles retain identity and label fallback without claiming fresh account or browser state',()=>{
 const c=cfg.create('work',{mode:'isolated'}),before=identities(c.name);assert.equal(envs.label('work'),'日常工作');
 const row=envs.list()[0];assert.equal(row.kind,'existing');assert.equal(row.identity,'existing');assert.equal(row.loginData,'not-inspected');assert.equal(row.browserData,'not-inspected');
 envs.rename('work','老环境',{sessions:idle});assert.deepEqual(identities('work'),before);assert.equal(envs.read('work').kind,'existing');
 const legacy=cfg.envDir('legacy');fs.mkdirSync(legacy,{mode:0o700});fs.writeFileSync(path.join(legacy,'uuid'),'existing legacy UUID\n',{mode:0o600});cfg.create('legacy',{mode:'isolated'});assert.equal(fs.readFileSync(path.join(legacy,'uuid'),'utf8'),'existing legacy UUID\n');
 fs.chmodSync(legacy,0o755);assert.equal(envs.read('legacy').identity,'existing');assert.equal(envs.label('legacy'),'legacy');assert.equal(envs.assertUsable('legacy'),true);
 envs.rename('legacy','旧 CAC 环境',{sessions:idle});assert.equal(envs.read('legacy').label,'旧 CAC 环境');assert.equal(fs.statSync(legacy).mode&0o777,0o755);
});
test('unsafe metadata, modified identities, symlinked files and unknown paths are rejected without repair',()=>{
 const a=envs.create({label:'保护资料'}),uuid=path.join(cfg.envDir(a.environment),'uuid');fs.appendFileSync(uuid,'changed');
 assert.throws(()=>envs.assertUsable(a.environment),/设备身份已改变/);assert.equal(envs.list()[0].state,'unavailable');assert.throws(()=>cfg.create(a.environment,{mode:'isolated'}),/设备身份已改变/);
 assert.throws(()=>envs.read('../other'),/Invalid environment name/);
 const b=envs.create({label:'链接检查'}),meta=path.join(cfg.envDir(b.environment),'environment.json'),bytes=fs.readFileSync(meta);fs.unlinkSync(meta);const other=path.join(temp,'metadata.json');fs.writeFileSync(other,bytes,{mode:0o600});fs.symlinkSync(other,meta);
 assert.throws(()=>envs.read(b.environment),/环境资料归属/);assert.equal(fs.lstatSync(meta).isSymbolicLink(),true);
 const d=envs.create({label:'目录链接'}),claude=path.join(cfg.envDir(d.environment),'.claude');fs.rmSync(claude,{recursive:true});fs.symlinkSync(path.join(cfg.envDir(b.environment),'.claude'),claude);
 assert.throws(()=>cfg.create(d.environment,{mode:'isolated'}),/环境目录归属/);assert.equal(fs.lstatSync(claude).isSymbolicLink(),true);
 const h=envs.create({label:'硬链接检查'}),source=path.join(cfg.envDir(h.environment),'uuid');fs.linkSync(source,path.join(temp,'linked-uuid'));assert.throws(()=>envs.assertUsable(h.environment),/环境资料归属/);
});
test('friendly labels allow Chinese and spaces but reject empty, control and oversized values without writes',()=>{
 for(const value of ['', '  ', 'abc\u0000def', 'a\u202Edef', 'x'.repeat(49),null])assert.throws(()=>envs.create({label:value}));
 assert.equal(fs.existsSync(cfg.home()),false);
 assert.equal(envs.create({label:'  我的 Claude  '}).label,'我的 Claude');
});
test('draft allocation reserves all three private connection ports including the DNS port',()=>{
 cfg.create('old',{guardPort:17901,upstream:'http://127.0.0.1:18010',expectedNode:'fixture',expectedCountry:'US'});
 const a=envs.create({label:'新环境'}),draft=settings.draft(a.environment),port=Number(new URL(draft.upstream).port);
 assert.equal([port,port+1,port+2].includes(17901),false);
 assert.equal(Number(draft.port),port+1);
});
test('draft ports also avoid non-guarded profiles, so the private preview accepts them',()=>{
 // Reproduces 2026-11-25: a private environment on 17899/17900/17901 plus an isolated profile on
 // guard port 17902. The draft used to pick 17902 and the private preview then refused it.
 cfg.create('busy',{guardPort:17900,upstream:'http://127.0.0.1:17899',expectedNode:'fixture',expectedCountry:'US'});
 cfg.create('legacy',{mode:'isolated',guardPort:17902,upstream:'http://127.0.0.1:17899'});
 const a=envs.create({label:'第二个出口'}),draft=settings.draft(a.environment),port=Number(new URL(draft.upstream).port);
 assert.deepEqual([port,port+1,port+2].filter(p=>[17899,17900,17901,17902].includes(p)),[]);
 const engine=require('../runtime/private-engine.cjs'),source=path.join(temp,'second.yaml');
 fs.writeFileSync(source,JSON.stringify({proxies:[{name:'fixture',type:'vless',server:'203.0.113.12',port:443,uuid:'f0ccf431-0922-4ae2-9119-ae051d2d2da4',tls:true,network:'tcp',servername:'fixture.invalid','reality-opts':{'public-key':'fixture','short-id':'01'},encryption:'none'}]}),{mode:0o600});
 const p=engine.plan({env:a.environment,source,node:'fixture',country:'US',interfaceName:'en0',port,guardPort:Number(draft.port)},{interfaces:()=>['en0'],bundled:()=>({executable:process.execPath,sha256:cfg.hash(fs.readFileSync(process.execPath))})});
 assert.ok(p.id);
 // Existing guarded profile on 17899/17900/17901 is not blocked by isolated profile's unused placeholder upstream 17899.
 const pBusy=engine.plan({env:'busy',source,node:'fixture',country:'US',interfaceName:'en0',port:17899,guardPort:17900},{interfaces:()=>['en0'],bundled:()=>({executable:process.execPath,sha256:cfg.hash(fs.readFileSync(process.execPath))})});
 assert.ok(pBusy.id);
 // Real port overlap with another guarded profile still fails closed and names both port and profile.
 assert.throws(()=>engine.plan({env:a.environment,source,node:'fixture',country:'US',interfaceName:'en0',port:17899,guardPort:17910},{interfaces:()=>['en0'],bundled:()=>({executable:process.execPath,sha256:cfg.hash(fs.readFileSync(process.execPath))})}),/专用端口 17899 与其他配置「busy」冲突/);
});
test('archived environments cannot prepare or apply a private connection, even from a pre-archive plan',()=>{
 const engine=require('../runtime/private-engine.cjs'),a=envs.create({label:'归档预览'}),source=path.join(temp,'source.yaml');
 fs.writeFileSync(source,JSON.stringify({proxies:[{name:'fixture',type:'vless',server:'203.0.113.12',port:443,uuid:'f0ccf431-0922-4ae2-9119-ae051d2d2da4',tls:true,network:'tcp',servername:'fixture.invalid','reality-opts':{'public-key':'fixture','short-id':'01'},encryption:'none'}]}),{mode:0o600});
 const input={env:a.environment,source,node:'fixture',country:'US',interfaceName:'en0'},deps={interfaces:()=>['en0'],bundled:()=>({executable:process.execPath,sha256:cfg.hash(fs.readFileSync(process.execPath))})};
 const p=engine.plan(input,deps);envs.archive(a.environment,{sessions:idle});
 assert.throws(()=>engine.plan(input,deps),/归档/);assert.throws(()=>engine.apply(a.environment,p.id),/归档/);
 assert.equal(fs.existsSync(path.join(cfg.envDir(a.environment),'managed.json')),false);
 assert.equal(fs.existsSync(path.join(cfg.envDir(a.environment),'private-engine')),false);
});
test('fresh macOS environments default to container backend while existing/legacy environments stay native',()=>{
 const strict=require('../runtime/strict-container.cjs');
 const fresh=envs.create({label:'默认容器环境'});
 if(process.platform==='darwin'){
  assert.equal(strict.backend(fresh.environment),'container');
  assert.equal(fs.existsSync(path.join(cfg.envDir(fresh.environment),'strict','backend.json')),true);
 }
 // Legacy environment created without strict/backend.json stays native silently
 const legacy=cfg.create('legacy-native',{mode:'isolated'});
 assert.equal(strict.backend(legacy.name),'native');
});
