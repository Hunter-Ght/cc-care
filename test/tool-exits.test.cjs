'use strict';
// Tool exits are fixed exits for other AI tools that must never behave like Claude
// environments: hidden from the catalog, never followed by Cindy, never able to open Claude.
const {test,beforeEach,afterEach}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
const cfg=require('../runtime/config.cjs'),exits=require('../runtime/tool-exits.cjs');
const CAC=path.join(__dirname,'..','bin','cac.cjs');
let temp,previous;
beforeEach(()=>{temp=fs.realpathSync(fs.mkdtempSync('/tmp/cx-'));previous=process.env.CAC_HOME;process.env.CAC_HOME=path.join(temp,'.cac');});
afterEach(()=>{fs.rmSync(temp,{recursive:true,force:true});if(previous===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=previous;});
const source=()=>{const f=path.join(temp,'nodes.yaml');fs.writeFileSync(f,JSON.stringify({proxies:[{name:'jp-1',type:'vless',server:'203.0.113.12',port:443,uuid:'f0ccf431-0922-4ae2-9119-ae051d2d2da4',tls:true,network:'tcp',servername:'fixture.invalid','reality-opts':{'public-key':'fixture','short-id':'01'},encryption:'none'}]}),{mode:0o600});return f;};
const engineDeps={interfaces:()=>['en0'],bundled:()=>({executable:process.execPath,sha256:cfg.hash(fs.readFileSync(process.execPath))})};

test('a tool exit is hidden from the Claude environment catalog and validates its name',async()=>{
 const e=exits.create({label:'Codex 日本'});
 assert.match(e.exit,/^exit-[a-f0-9]{16}$/);assert.equal(exits.is(e.exit),true);assert.equal(exits.is('env-0123456789abcdef'),false);
 assert.deepEqual(require('../runtime/environments.cjs').list(),[]);
 const listed=await exits.list();assert.equal(listed.exits.length,1);assert.equal(listed.exits[0].state,'draft');assert.equal(listed.exits[0].label,'Codex 日本');
 assert.throws(()=>exits.create({label:'x',copy:'work'}),/只需要名称/);assert.throws(()=>exits.create({label:' '}),/1–32/);
 assert.equal(exits.rename(e.exit,'Codex 东京').label,'Codex 东京');
});

test('the preview uses its own port range, avoids every saved profile and needs a country',async()=>{
 cfg.create('busy',{guardPort:18900,upstream:'http://127.0.0.1:18899',expectedNode:'x',expectedCountry:'US'});
 const e=exits.create({label:'Codex'}),file=source();
 await assert.rejects(()=>exits.plan({exit:e.exit,source:file,node:'jp-1',interfaceName:'en0'},{engineDeps}),/国家/);
 const p=await exits.plan({exit:e.exit,source:file,node:'jp-1',country:'JP',interfaceName:'en0'},{engineDeps});
 assert.equal(p.exit,e.exit);assert.equal(p.create,true);
 const saved=JSON.parse(fs.readFileSync(path.join(cfg.envDir(e.exit),'engine-plans',p.id+'.json'),'utf8'));
 const ports=[Number(new URL(saved.next.upstream).port),saved.next.guardPort,saved.next.engine.dnsPort];
 assert.ok(ports.every(x=>x>=18899),'separate range from environment drafts');
 assert.deepEqual(ports.filter(x=>[18899,18900].includes(x)),[]);
 assert.equal(saved.next.expectedCountry,'JP');
 assert.equal(saved.next.region,undefined,'no Claude region record: Guard would refuse every destination without one');
 await assert.rejects(()=>exits.plan({exit:'work',source:file,node:'jp-1',country:'JP',interfaceName:'en0'},{engineDeps}),/编号无效/);
});

test('a first preview creates the exit, and a failed one leaves nothing behind',async()=>{
 const file=source();
 await assert.rejects(()=>exits.plan({label:'Codex',source:file,node:'missing',country:'JP',interfaceName:'en0'},{engineDeps}),/唯一的具体节点/);
 assert.deepEqual(exits.ids(),[]);
 const p=await exits.plan({label:'Codex',source:file,node:'jp-1',country:'JP',interfaceName:'en0'},{engineDeps});
 assert.deepEqual(exits.ids(),[p.exit]);assert.equal(p.label,'Codex');
 assert.equal(exits.discardDraft(p.exit).removed,true);assert.deepEqual(exits.ids(),[]);
});

test('removal refuses while a tool uses the exit, then deletes only its own files and journals',()=>{
 const e=exits.create({label:'Codex'}),other=exits.create({label:'保留'});
 const journals=path.join(cfg.home(),'deployments');fs.mkdirSync(journals,{recursive:true});
 fs.writeFileSync(path.join(journals,'1-aaaaaaaa.json'),JSON.stringify({environment:e.exit,state:'applied'}));
 fs.writeFileSync(path.join(journals,'2-bbbbbbbb.json'),JSON.stringify({environment:'work',state:'applied'}));
 assert.throws(()=>exits.remove(e.exit,{routes:()=>[{app:'codex',env:e.exit}]}),/还有工具在用/);
 const r=exits.remove(e.exit,{routes:()=>[]});assert.equal(r.removed,true);assert.equal(r.journals,1);
 assert.equal(fs.existsSync(cfg.envDir(e.exit)),false);assert.equal(fs.existsSync(cfg.envDir(other.exit)),true);
 assert.deepEqual(fs.readdirSync(journals),['2-bbbbbbbb.json']);
});

test('a tool exit cannot open Claude through the launcher',()=>{
 const e=exits.create({label:'Codex'});cfg.create(e.exit,{mode:'isolated'});
 const r=cp.spawnSync(process.execPath,[CAC,'run','--env',e.exit,'--','--version'],{encoding:'utf8',env:{...process.env,NODE_OPTIONS:''}});
 assert.notEqual(r.status,0);assert.match(r.stderr+r.stdout,/不能用来打开 Claude/);
});

test('other tools can pick a tool exit, listed before Claude environments',()=>{
 const routing=require('../runtime/app-routing.cjs'),e=exits.create({label:'Codex 日本'});
 const st=routing.status({},{discover:()=>[],applications:[temp],pathDirs:[],environments:()=>[{environment:'work',label:'日常工作',configured:true,state:'available'}],load:n=>({guardPort:n==='work'?17900:18900,expectedCountry:n==='work'?'US':'JP'}),independent:()=>true,guards:()=>[],exits:()=>[e.exit],serviceInfo:()=>({loaded:true,running:true})});
 assert.deepEqual(st.environments.map(x=>[x.kind,x.label,x.guard]),[['exit','Codex 日本','running'],['environment','日常工作','stopped']]);
});

test('a tool exit does not wait for Claude environments, and does not block them either',()=>{
 const sessions=require('../runtime/environment-sessions.cjs'),e=exits.create({label:'Codex'});
 // A Claude environment the pinned release could not read used to refuse the exit's Guard for days.
 const busy=()=>{throw Error('must not inspect Claude environments for an exit');};
 assert.deepEqual(sessions.switchCheck(e.exit,{names:['work'],leases:[],processes:[],independent:busy}),{environment:e.exit,allowed:true,blockers:[]});
 const r=sessions.switchCheck('work',{names:[e.exit],leases:[{environment:e.exit,role:'guard',pid:1,state:'alive'}],processes:[],independent:n=>n==='work'?false:busy()});
 assert.equal(r.allowed,true);
});

test('starting rewrites a stopped exit service file, never a loaded one',async()=>{
 const e=exits.create({label:'Codex'}),log=[];
 await assert.rejects(()=>exits.start(e.exit,{ready:async()=>log.push('ready')}),/还没有选择节点/);
 assert.deepEqual(log,[]);
 const src=fs.readFileSync(path.join(__dirname,'..','runtime','tool-exits.cjs'),'utf8');
 assert.match(src,/!require\('\.\/deploy\.cjs'\)\.serviceLoaded\(n\)\)syncService/);
});
