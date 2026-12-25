'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const cfg=require('../runtime/config.cjs'),desktop=require('../runtime/desktop.cjs');
function fixture(t){const dir=fs.mkdtempSync('/private/tmp/cce-route-'),old=process.env.CAC_HOME;process.env.CAC_HOME=dir;t.after(()=>{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(dir,{recursive:true,force:true});});return dir;}
test('desktop creation, relabeling, draft recovery and archive routes preserve independent data',async t=>{
 fixture(t);
 const missing=await desktop.main('environment-switch-check','not-created');assert.equal(missing.allowed,false);assert.equal(missing.blockers[0].kind,'missing');
 const first=await desktop.main('environment-create',JSON.stringify({label:'日常工作'}));
 const second=await desktop.main('environment-create',JSON.stringify({label:'新节点测试'}));
 assert.match(first.environment,/^env-[a-f0-9]{16}$/);assert.notEqual(first.environment,second.environment);
 assert.equal(first.loginData,'empty');assert.equal(second.browserData,'empty');
 const ids=n=>Object.fromEntries(['uuid','machine_id','hostname','mac_address'].map(k=>[k,fs.readFileSync(path.join(cfg.envDir(n),k),'utf8')]));
 const before=ids(first.environment),other=ids(second.environment);
 for(const key of Object.keys(before))assert.notEqual(before[key],other[key]);
 const recovered=await desktop.main('draft',second.environment);assert.equal(recovered.env,second.environment);assert.equal(recovered.label,'新节点测试');
 await desktop.main('environment-rename',JSON.stringify({env:first.environment,label:'正式工作'}));
 assert.deepEqual(ids(first.environment),before);
 let rows=await desktop.main('environments');assert.equal(rows.find(r=>r.environment===first.environment).label,'正式工作');assert.equal(rows.find(r=>r.environment===second.environment).state,'draft');
 const serialized=JSON.stringify(rows);for(const value of Object.values(before))assert.equal(serialized.includes(value.trim()),false);
 assert.equal(rows.find(r=>r.environment===first.environment).loginData,'not-inspected');
 await desktop.main('environment-archive',second.environment);
 const blocked=await desktop.main('environment-switch-check',second.environment);assert.equal(blocked.allowed,false);assert.equal(blocked.blockers[0].kind,'archived');
 assert.ok(fs.existsSync(path.join(cfg.envDir(second.environment),'.claude','settings.json')));
 await desktop.main('environment-restore',second.environment);
 assert.equal((await desktop.main('environment-switch-check',second.environment)).allowed,true);
 assert.deepEqual(ids(second.environment),other);
});
test('existing managed profile keeps its paths and identity while new metadata is added',async t=>{
 fixture(t);const existing=cfg.create('work',{mode:'isolated'}),identity=fs.readFileSync(path.join(cfg.envDir('work'),'uuid'),'utf8');
 const oldConfig=fs.readFileSync(path.join(cfg.envDir('work'),'managed.json'),'utf8');
 const p=desktop.profile(existing);assert.equal(p.label,'日常工作');assert.equal(p.env,'work');
 await desktop.main('environment-rename',JSON.stringify({env:'work',label:'原来的工作环境'}));
 assert.equal(desktop.profile(cfg.load('work')).label,'原来的工作环境');
 assert.equal(fs.readFileSync(path.join(cfg.envDir('work'),'managed.json'),'utf8'),oldConfig);
 assert.equal(fs.readFileSync(path.join(cfg.envDir('work'),'uuid'),'utf8'),identity);
 await assert.rejects(desktop.main('environment-create',JSON.stringify({label:'不复制资料',clone:'work'})),/只接受名称/);
});
