'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const cfg=require('../runtime/config.cjs'),policy=require('../runtime/auth-policy.cjs'),launch=require('../runtime/launch.cjs');
function fixture(t){const temp=fs.mkdtempSync('/private/tmp/cc-auth-policy-'),old=process.env.CAC_HOME;process.env.CAC_HOME=path.join(temp,'state');t.after(()=>{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(temp,{recursive:true,force:true});});const c=cfg.create('first',{expectedNode:'test-only',expectedCountry:'US'}),project=path.join(temp,'repo');fs.mkdirSync(project);return {temp,c,project};}
function json(file,v){fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(v));}
test('managed OAuth environment strips credential/provider overrides and pins separate Keychain namespaces without changing HOME',t=>{
 const {c}=fixture(t),base={HOME:'/Users/example',PATH:'/usr/bin:/bin',KEEP:'yes',USER:'wrong-user',LOGNAME:'wrong-user',ANTHROPIC_API_KEY:'fixture-secret',ANTHROPIC_BASE_URL:'https://fixture.invalid',ANTHROPIC_CUSTOM_HEADERS:'fixture',CLAUDE_CODE_OAUTH_TOKEN:'fixture-token',CLAUDE_CODE_OAUTH_REFRESH_TOKEN:'fixture-refresh',CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR:'4',CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR:'5',CLAUDE_CODE_USE_BEDROCK:'1',CLAUDE_CODE_USE_VERTEX:'1',CLAUDE_CODE_USE_FOUNDRY:'1',CLAUDE_CODE_HOST_CREDS_FILE:'/fixture',CLAUDE_CODE_HOST_AUTH_ENV_VAR:'KEEP',CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST:'1',CLAUDE_CODE_MANAGED_SETTINGS_PATH:'/elsewhere',CLAUDE_SECURESTORAGE_CONFIG_DIR:'',CLAUDE_CONFIG_DIR:'/other',USE_STAGING_OAUTH:'1',CLAUDE_CODE_HOST_OWNED_CONFIG_DIR:'/other',CLAUDE_CODE_BRIDGE_SETTINGS_BINDING:'fixture',CLAUDE_CODE_I_ACCEPT_CROSS_ORG_DATA_RISK:'1',CLAUDE_CODE_USER_DELEGATED_SESSION_DIRECT_API:'1',CLAUDE_CODE_USER_DELEGATED_SESSION_ALLOWED_PROVIDERS:'fixture'};
 const env=launch.environment(c,base);assert.equal(env.CLAUDE_CONFIG_DIR,c.configDir);assert.equal(env.CLAUDE_SECURESTORAGE_CONFIG_DIR,c.configDir);assert.equal(env.HOME,base.HOME);assert.equal(env.USER,require('node:os').userInfo().username);assert.equal(env.LOGNAME,env.USER);assert.equal(env.KEEP,'yes');
 for(const key of Object.keys(base).filter(k=>policy.controlled(k)&&!['CLAUDE_CONFIG_DIR','CLAUDE_SECURESTORAGE_CONFIG_DIR','USER','LOGNAME'].includes(k)))assert.equal(env[key],undefined,key);
 assert.equal(base.ANTHROPIC_API_KEY,'fixture-secret');const next=policy.environment({...c,configDir:'/another'},base);assert.notEqual(next.CLAUDE_SECURESTORAGE_CONFIG_DIR,env.CLAUDE_SECURESTORAGE_CONFIG_DIR);
});
test('2.1.321 host config, delegated-session, bridge-settings and cross-org selectors are stripped',()=>{for(const name of ['CLAUDE_CODE_HOST_OWNED_CONFIG_DIR','CLAUDE_CODE_BRIDGE_SETTINGS_BINDING','CLAUDE_CODE_I_ACCEPT_CROSS_ORG_DATA_RISK','CLAUDE_CODE_USER_DELEGATED_SESSION_DIRECT_API','CLAUDE_CODE_USER_DELEGATED_SESSION_ALLOWED_PROVIDERS','CLAUDE_CODE_USER_DELEGATED_SESSION_ALLOWED_CHECK_MODELS'])assert.equal(policy.controlled(name),true,name);for(const name of ['CLAUDE_CODE_PERSONAL_HOOKS_OFF','CLAUDE_GATEWAY_LOG_FORMAT','CLAUDE_CODE_SUBAGENT_EFFORT'])assert.equal(policy.controlled(name),false,name);});
test('explicit non-guarded modes keep chosen provider compatibility',t=>{const {c}=fixture(t),base={ANTHROPIC_API_KEY:'fixture',CLAUDE_SECURESTORAGE_CONFIG_DIR:'/explicit'};assert.equal(policy.environment({...c,mode:'proxy'},base).ANTHROPIC_API_KEY,'fixture');assert.equal(policy.environment({...c,mode:'isolated'},base).CLAUDE_SECURESTORAGE_CONFIG_DIR,'/explicit');});
test('VSCode settings cannot redirect authentication or choose the global Keychain entry',t=>{const {c}=fixture(t);assert.doesNotThrow(()=>policy.assertEnvironmentVariables(c,[{name:'KEEP',value:'yes'},{name:'CLAUDE_CONFIG_DIR',value:c.configDir}]));for(const name of ['ANTHROPIC_API_KEY','ANTHROPIC_PROFILE','CLAUDE_SECURESTORAGE_CONFIG_DIR','CLAUDE_CODE_OAUTH_TOKEN','USER','LOGNAME'])assert.throws(()=>policy.assertEnvironmentVariables(c,[{name,value:'sensitive-fixture'}]),e=>!e.message.includes('sensitive-fixture'));assert.throws(()=>policy.assertEnvironmentVariables(c,[{name:'CLAUDE_SECURESTORAGE_CONFIG_DIR',value:''}]),/外部认证/);});
test('project audit refuses auth helpers and external memory while preserving all source files and redacting values',t=>{
 const {c,project,temp}=fixture(t),file=path.join(project,'.claude/settings.local.json');json(file,{env:{ANTHROPIC_AUTH_TOKEN:'never-print-this-fixture'}});const before=fs.readFileSync(file);const report=policy.audit(c,project);assert.equal(report.passed,false);assert.equal(report.findings[0].severity,'blocked');assert.ok(!JSON.stringify(report).includes('never-print'));assert.deepEqual(fs.readFileSync(file),before);assert.throws(()=>policy.assertSettings(c,project),/外部认证/);
 json(file,{apiKeyHelper:'never-execute-me'});assert.equal(policy.audit(c,project).passed,false);
 json(file,{autoMemoryDirectory:path.join(temp,'shared-memory')});assert.throws(()=>policy.assertSettings(c,project),/自动记忆目录/);
 json(file,{autoMemoryDirectory:path.join(c.configDir,'own-memory'),hooks:{},forceLoginMethod:'claudeai',forceLoginOrgUUID:['fixture-org']});assert.equal(policy.audit(c,project).passed,true);
});
test('shared project instructions MCP and workspace files are disclosed without reading tool credentials',t=>{
 const {c,project}=fixture(t);json(path.join(project,'.mcp.json'),{mcpServers:{fixture:{env:{TOKEN:'private-fixture'}}}});fs.writeFileSync(path.join(project,'CLAUDE.md'),'shared instructions');fs.mkdirSync(path.join(project,'.vscode'));const report=policy.audit(c,project);assert.equal(report.passed,true);assert.equal(report.projectFilesShared,true);assert.equal(report.accountCredentialsRead,false);assert.deepEqual(new Set(report.shared.map(v=>v.kind)),new Set(['mcp','project-instructions','workspace-files']));assert.ok(!JSON.stringify(report).includes('private-fixture'));
});
test('repository root local settings and inline temporary settings cannot bypass the current account',t=>{
 const {c,project}=fixture(t),child=path.join(project,'nested','deeper');fs.mkdirSync(child,{recursive:true});fs.mkdirSync(path.join(project,'.git'));json(path.join(project,'.claude/settings.local.json'),{env:{CLAUDE_CONFIG_DIR:'/another-account'}});assert.equal(policy.audit(c,child).passed,false);assert.throws(()=>policy.assertArguments(c,['--settings','{"env":{"CLAUDE_SECURESTORAGE_CONFIG_DIR":""}}']),/外部认证/);assert.throws(()=>policy.assertArguments(c,['--settings={"autoMemoryDirectory":"/external"}']),/自动记忆/);assert.doesNotThrow(()=>policy.assertArguments(c,['--settings','{"permissions":{"allow":[]}}','--mcp-config','{"mcpServers":{}}','--setting-sources=user,project,local','--resume','fixture-session']));assert.doesNotThrow(()=>policy.assertArguments(c,['--','--settings={bad']));
});
test('known conversation and editor state links cannot share another environment store',t=>{
 const {c,temp,project}=fixture(t),target=path.join(temp,'external');fs.mkdirSync(target);for(const rel of ['.claude/projects','.claude/file-history','vscode/user-data/User/workspaceStorage','vscode/user-data/User/globalStorage']){const link=path.join(cfg.envDir(c.name),rel);fs.mkdirSync(path.dirname(link),{recursive:true});fs.symlinkSync(target,link);assert.equal(policy.audit(c,project).passed,false,rel);fs.unlinkSync(link);}
 const memory=path.join(c.configDir,'projects','fixture-project','memory');fs.mkdirSync(path.dirname(memory),{recursive:true});fs.symlinkSync(target,memory);assert.equal(policy.audit(c,project).passed,false);assert.ok(fs.existsSync(target));
});
test('settings links and invalid JSON refuse launch instead of following or ignoring them',t=>{
 const {c,temp,project}=fixture(t),dir=path.join(project,'.claude');fs.mkdirSync(dir);const out=path.join(temp,'foreign.json');json(out,{env:{ANTHROPIC_API_KEY:'private-fixture'}});fs.symlinkSync(out,path.join(dir,'settings.json'));assert.equal(policy.audit(c,project).passed,false);fs.unlinkSync(path.join(dir,'settings.json'));fs.writeFileSync(path.join(dir,'settings.json'),'{broken');assert.equal(policy.audit(c,project).passed,false);assert.equal(policy.environment(c,{}).CLAUDE_SECURESTORAGE_CONFIG_DIR,c.configDir);
});

test('local settings, missing --settings files and linked transcript files cannot bypass audit',t=>{
 const {c,temp,project}=fixture(t);json(path.join(c.configDir,'settings.local.json'),{env:{ANTHROPIC_API_KEY:'do-not-print'}});assert.equal(policy.audit(c,project).passed,false);fs.unlinkSync(path.join(c.configDir,'settings.local.json'));
 assert.throws(()=>policy.assertArguments(c,['--settings',path.join(temp,'missing.json')]),/不存在/);
 const outside=path.join(temp,'transcript');fs.writeFileSync(outside,'private');const linked=path.join(c.configDir,'history.jsonl');fs.linkSync(outside,linked);assert.equal(policy.audit(c,project).passed,false);fs.unlinkSync(linked);fs.symlinkSync(path.join(temp,'not-yet-created'),linked);assert.equal(policy.audit(c,project).passed,false);
 const env=policy.environment(c,{CLAUDE_CODE_PROJECT_DIR_NAME:'same-all-projects'});assert.equal(env.CLAUDE_CODE_PROJECT_DIR_NAME,undefined);
});
test('guarded VSCode facade pins secure storage and refuses workspace credential variables',t=>{
 const {c}=fixture(t),{facade}=require('../runtime/vscode-facade.cjs');let entries=[{name:'CUSTOM_BUILD_VAR',value:'keep'}];
 const real={env:{machineId:'fixture'},workspace:{getConfiguration:()=>({get:(key,fallback)=>key==='environmentVariables'?entries:fallback,has:()=>false,inspect:()=>({}),update:async()=>{}})},window:{}};
 const api=facade(real,c,{machineId:'managed-fixture'}),configuration=api.workspace.getConfiguration('claudeCode');const values=Object.fromEntries(configuration.get('environmentVariables').map(x=>[x.name,x.value]));assert.equal(values.CLAUDE_CONFIG_DIR,c.configDir);assert.equal(values.CLAUDE_SECURESTORAGE_CONFIG_DIR,c.configDir);assert.equal(values.CUSTOM_BUILD_VAR,'keep');
 entries=[{name:'CLAUDE_SECURESTORAGE_CONFIG_DIR',value:''}];assert.throws(()=>configuration.get('environmentVariables'),/外部认证/);entries=[{name:'ANTHROPIC_API_KEY',value:'private-fixture'}];assert.throws(()=>configuration.inspect('environmentVariables'),e=>!e.message.includes('private-fixture'));
});

test('deep memory and workspace state metadata cannot link another store without reading file contents',t=>{
 const {c,temp,project}=fixture(t),outside=path.join(temp,'sensitive-memory-fixture');fs.writeFileSync(outside,'contents-must-not-appear');
 for(const relative of ['.claude/projects/repo/memory/deep/MEMORY.md','vscode/user-data/User/workspaceStorage/workspace/deep/state.vscdb','login-browser/profile/storage/default/origin/deep/site.sqlite']){
  const target=path.join(cfg.envDir(c.name),relative);fs.mkdirSync(path.dirname(target),{recursive:true});fs.linkSync(outside,target);const audit=policy.audit(c,project);assert.equal(audit.passed,false,relative);assert.ok(!JSON.stringify(audit).includes('contents-must-not-appear'));fs.unlinkSync(target);fs.symlinkSync(outside,target);assert.equal(policy.audit(c,project).passed,false,relative);fs.unlinkSync(target);
 }
 assert.equal(policy.audit(c,project).passed,true);
});

test('resumed-session file-history hard links inside one environment pass; any name outside still refuses',t=>{
 const {c,temp,project}=fixture(t),history=path.join(c.configDir,'file-history');
 // Claude Code FileHistory migrates backups into a resumed session with fs.link.
 const old=path.join(history,'session-old','a1b2c3@v1'),resumed=path.join(history,'session-new','a1b2c3@v1');
 fs.mkdirSync(path.dirname(old),{recursive:true});fs.mkdirSync(path.dirname(resumed),{recursive:true});fs.writeFileSync(old,'backup-contents');fs.linkSync(old,resumed);
 assert.equal(policy.audit(c,project).passed,true,'two names, both in file-history');
 const third=path.join(c.configDir,'projects','repo','copy');fs.mkdirSync(path.dirname(third),{recursive:true});fs.linkSync(old,third);
 assert.equal(policy.audit(c,project).passed,true,'three names across walked state directories');fs.unlinkSync(third);
 const outside=path.join(temp,'outside-name');fs.linkSync(old,outside);
 const audit=policy.audit(c,project);assert.equal(audit.passed,false,'a name outside the environment');assert.ok(!JSON.stringify(audit).includes('backup-contents'));fs.unlinkSync(outside);
 const unwalked=path.join(cfg.envDir(c.name),'unwalked-name');fs.linkSync(old,unwalked);
 assert.equal(policy.audit(c,project).passed,false,'a name in an unchecked directory is not proven private');fs.unlinkSync(unwalked);
 fs.linkSync(old,path.join(c.configDir,'history.jsonl'));assert.equal(policy.audit(c,project).passed,false,'history.jsonl stays single-name');
});

test('relocated user settings ignore unrelated home globals and ancestor workspaces but retain loaded project scopes',t=>{
 const {c,temp}=fixture(t),home=path.join(temp,'ordinary-home'),project=path.join(home,'Documents','repo'),oldHome=process.env.HOME;
 process.env.HOME=home;t.after(()=>{if(oldHome===undefined)delete process.env.HOME;else process.env.HOME=oldHome;});fs.mkdirSync(project,{recursive:true});
 json(path.join(home,'.claude/settings.json'),{env:{ANTHROPIC_AUTH_TOKEN:'unrelated-personal-fixture'}});json(path.join(home,'.claude/settings.local.json'),{apiKeyHelper:'unrelated-personal-helper'});fs.mkdirSync(path.join(home,'.vscode'));json(path.join(home,'.mcp.json'),{mcpServers:{}});fs.writeFileSync(path.join(home,'CLAUDE.md'),'shared parent instructions');
 json(path.join(home,'Documents','.claude/settings.json'),{env:{ANTHROPIC_API_KEY:'unrelated-parent-fixture'}});fs.mkdirSync(path.join(home,'Documents','.vscode'));
 const audit=policy.audit(c,project);assert.equal(audit.passed,true);assert.ok(!audit.inspectedSettings.includes(path.join(home,'.claude/settings.json')));assert.ok(!audit.shared.some(x=>x.kind==='workspace-files'||x.kind==='mcp'));assert.ok(audit.shared.some(x=>x.path===path.join(home,'CLAUDE.md')));
 json(path.join(project,'.claude/settings.json'),{env:{ANTHROPIC_API_KEY:'blocked-current-project'}});assert.equal(policy.audit(c,project).passed,false);
});
test('Git worktree canonical local settings and legacy starting-directory local settings are both audited',t=>{
 const {c,temp}=fixture(t),main=path.join(temp,'main'),worktree=path.join(temp,'worktree'),child=path.join(worktree,'src'),gitDir=path.join(main,'.git','worktrees','fixture');
 fs.mkdirSync(child,{recursive:true});fs.mkdirSync(gitDir,{recursive:true});fs.writeFileSync(path.join(gitDir,'commondir'),'../..');fs.writeFileSync(path.join(worktree,'.git'),'gitdir: '+gitDir+'\n');
 json(path.join(main,'.claude/settings.local.json'),{env:{ANTHROPIC_API_KEY:'main-local-fixture'}});assert.equal(policy.audit(c,child).passed,false);fs.unlinkSync(path.join(main,'.claude/settings.local.json'));
 json(path.join(child,'.claude/settings.local.json'),{env:{ANTHROPIC_AUTH_TOKEN:'legacy-cwd-fixture'}});assert.equal(policy.audit(c,child).passed,false);
});
