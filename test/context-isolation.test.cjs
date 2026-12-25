'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const cfg=require('../runtime/config.cjs'),envs=require('../runtime/environments.cjs'),browser=require('../runtime/browser.cjs');
test('A B A keeps conversation, memory, editor state and browser storage with the environment while source is shared',t=>{
 const root=fs.mkdtempSync('/private/tmp/cce-context-'),old=process.env.CAC_HOME;process.env.CAC_HOME=root;
 t.after(()=>{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(root,{recursive:true,force:true});});
 const project=path.join(root,'shared-project');fs.mkdirSync(project);fs.writeFileSync(path.join(project,'source.txt'),'original');
 const make=(label,offset)=>{const entry=envs.create({label});return cfg.create(entry.environment,{expectedNode:'fixture',expectedCountry:'US',guardPort:18000+offset,upstream:'http://127.0.0.1:'+(19000+offset),browser:{engine:'firefox',binary:'/usr/bin/true'}});};
 const a=make('A',0),b=make('B',1);
 const items=['.claude/projects/shared/session.jsonl','.claude/projects/shared/memory/MEMORY.md','.claude/history.jsonl','vscode/user-data/User/workspaceStorage/shared/state.vscdb','vscode/user-data/User/globalStorage/state.vscdb','vscode/user-data/Local Storage/leveldb/fixture','login-browser/profile/storage/default/fixture/local.sqlite'];
 for(const c of [a,b]){browser.prepare(c);for(const rel of items){const file=path.join(cfg.envDir(c.name),rel);fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});fs.writeFileSync(file,c===a?'only-A':'only-B',{mode:0o600});}}
 for(const rel of items){assert.equal(fs.readFileSync(path.join(cfg.envDir(a.name),rel),'utf8'),'only-A');assert.equal(fs.readFileSync(path.join(cfg.envDir(b.name),rel),'utf8'),'only-B');}
 fs.writeFileSync(path.join(project,'source.txt'),'shared edit');assert.equal(fs.readFileSync(path.join(project,'source.txt'),'utf8'),'shared edit');
 const uuid=fs.readFileSync(path.join(cfg.envDir(a.name),'uuid'),'utf8');envs.rename(a.name,'A renamed');assert.equal(fs.readFileSync(path.join(cfg.envDir(a.name),'uuid'),'utf8'),uuid);
 for(const rel of items)assert.equal(fs.readFileSync(path.join(cfg.envDir(a.name),rel),'utf8'),'only-A');
});
