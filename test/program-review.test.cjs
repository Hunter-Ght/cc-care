'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process'),{EventEmitter}=require('node:events');
const repo=path.resolve(__dirname,'..'),core=require('../package.json').version;
const hex=c=>c.repeat(64);
function home(t){const dir=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'cccare-review-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;}
function record(over={}){return {schema:1,state:'approved',version:'2.1.399',platform:'darwin-arm64',core,baseline:'2.1.321',reviewedAt:'2026-11-09T00:00:00Z',
 pins:{archiveSHA256:hex('a'),archiveBytes:1000,files:[hex('b'),hex('c'),hex('d'),hex('e')],treeHash:hex('f'),binarySHA256:hex('1'),linuxSHA256:hex('2')},
 strip:['CLAUDE_CODE_FIXTURE_TOKEN'],checks:require('../runtime/program-catalog.cjs').requiredReviewChecks.map(id=>({id,label:'ok',passed:true})),...over};}
function put(dir,r,mode=0o600){const d=path.join(dir,'software','claude-code','reviews');fs.mkdirSync(d,{recursive:true,mode:0o700});const f=path.join(d,r.version+'.json');fs.writeFileSync(f,JSON.stringify(r));fs.chmodSync(f,mode);return f;}
// The catalog reads records once at load, so every case runs in a fresh process.
function catalogIn(dir,extra={}){
 const out=cp.execFileSync(process.execPath,['-e',`const c=require(${JSON.stringify(repo+'/runtime/program-catalog.cjs')});const p=require(${JSON.stringify(repo+'/runtime/auth-policy.cjs')});process.stdout.write(JSON.stringify({recommended:c.recommended,reviewed:c.reviewed,downloadable:c.downloadable,versions:c.versions,accounts:c.accountVersions,strip:c.strip,native:c.native,stripped:p.controlled('CLAUDE_CODE_FIXTURE_TOKEN')}))`],{env:{PATH:'/usr/bin:/bin',HOME:dir,CAC_HOME:dir,...extra},encoding:'utf8'});
 return JSON.parse(out);
}

test('an approved record bound to this core adds a newer version and only tightens auth policy',t=>{
 const dir=home(t);put(dir,record());const c=catalogIn(dir);
 assert.deepEqual(c.reviewed,['2.1.399']);assert.equal(c.recommended,'2.1.399');assert.ok(c.downloadable.includes('2.1.399'));assert.ok(c.accounts.includes('2.1.399'));
 assert.equal(c.native[hex('1')],'2.1.399');assert.deepEqual(c.strip,['CLAUDE_CODE_FIXTURE_TOKEN']);assert.equal(c.stripped,true);
 assert.ok(c.versions.includes('2.1.321'),'built-in versions stay');
});
test('records for another core, with public permissions, failed checks or bad pins are ignored',t=>{
 for(const [name,r,mode] of [['core',record({core:'0.0.1'})],['mode',record(),0o644],['failed',record({checks:[{id:'x',label:'x',passed:false}]})],['pins',record({pins:{...record().pins,files:['short']}})],['strip',record({strip:['PATH']})],['state',record({state:'refused'})]]){
  const dir=home(t);put(dir,r,mode);const c=catalogIn(dir);assert.deepEqual(c.reviewed,[],name);assert.equal(c.recommended,'2.1.321',name);assert.equal(c.stripped,false,name);
 }
});
test('a record can never replace or relax a built-in version',t=>{
 const dir=home(t);put(dir,record({version:'2.1.321',pins:{...record().pins,binarySHA256:hex('9')}}));const c=catalogIn(dir);
 assert.deepEqual(c.reviewed,[]);assert.equal(c.native[hex('9')],undefined);
});
test('partial approvals, missing roundtrip and duplicate check IDs are ignored',t=>{
 for(const checks of [[{id:'signature',passed:true}],record().checks.filter(c=>c.id!=='version-roundtrip'),[...record().checks,record().checks[0]]]){
  const dir=home(t);put(dir,record({checks}));assert.deepEqual(catalogIn(dir).reviewed,[]);
 }
});
test('a candidate is visible only to processes that name its exact path, and is never recommended',t=>{
 const dir=home(t),file=put(dir,record({state:'candidate',checks:record().checks.slice(0,9)}));
 assert.deepEqual(catalogIn(dir).downloadable.includes('2.1.399'),false);
 const c=catalogIn(dir,{CAC_PROGRAM_REVIEW_CANDIDATE:file});assert.ok(c.downloadable.includes('2.1.399'));assert.ok(c.accounts.includes('2.1.399'));assert.equal(c.recommended,'2.1.321');assert.deepEqual(c.reviewed,[]);
 assert.equal(catalogIn(dir,{CAC_PROGRAM_REVIEW_CANDIDATE:path.join(dir,'elsewhere','2.1.399.json')}).downloadable.includes('2.1.399'),false);
});

// ---------- static comparison ----------
const review=require('../runtime/program-review.cjs');
const KEYCHAIN='"-credentials";function aB(){let e=process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR;return e}function cD(n=""){return`Claude Code${n}`}export{aB,cD};';
function tree(root,{pkg={},ext='',webview='',bin=''}={}){
 const e=path.join(root,'extension');fs.mkdirSync(path.join(e,'webview'),{recursive:true});fs.mkdirSync(path.join(e,'resources','native-binary'),{recursive:true});
 fs.writeFileSync(path.join(e,'package.json'),JSON.stringify({name:'claude-code',publisher:'Anthropic',version:'2.1.399',main:'./extension.js',engines:{vscode:'^1.94.0'},contributes:{configuration:{properties:{'claudeCode.useTerminal':{type:'boolean',default:false}}}},...pkg}));
 fs.writeFileSync(path.join(e,'extension.js'),'a.env.machineId;a.window.createWebviewPanel();'+ext);fs.writeFileSync(path.join(e,'webview','index.js'),'acquireVsCodeApi();'+webview);fs.writeFileSync(path.join(e,'webview','index.css'),'');
 fs.writeFileSync(path.join(e,'resources','native-binary','claude'),'BIN CLAUDE_CODE_OLD settings.json "userSettings" '+KEYCHAIN+bin);return e;
}
function diff(t,candidate){const dir=home(t);return review.compare(tree(path.join(dir,'a')),tree(path.join(dir,'b'),candidate));}
const failed=d=>d.checks.filter(c=>!c.passed).map(c=>c.id);
test('identical behaviour passes, including minifier renames in the Keychain module',t=>{
 const d=diff(t,{bin:'',ext:'a.env.uriScheme;'});assert.deepEqual(failed(d),[]);
 const renamed=diff(t,{bin:''});assert.deepEqual(failed(renamed),[]);
 const dir=home(t),a=tree(path.join(dir,'a')),b=tree(path.join(dir,'b'));fs.writeFileSync(path.join(b,'resources','native-binary','claude'),'BIN CLAUDE_CODE_OLD settings.json "userSettings" '+KEYCHAIN.replaceAll('aB','$Q').replaceAll('cD','zz'));
 assert.deepEqual(failed(review.compare(a,b)),[]);
});
test('every change that needs a person stops the review',t=>{
 assert.deepEqual(failed(diff(t,{pkg:{contributes:{configuration:{properties:{'claudeCode.useTerminal':{type:'boolean',default:false},'claudeCode.apiKeyHelper':{type:'string'}}}}}})),['manifest']);
 assert.deepEqual(failed(diff(t,{pkg:{enabledApiProposals:['terminalDataWriteEvent']}})),['manifest']);
 assert.deepEqual(failed(diff(t,{ext:'a.env.appRoot;'})),['vscode-api']);
 assert.deepEqual(failed(diff(t,{webview:'new RTCPeerConnection()'})),['webview']);
 assert.deepEqual(failed(diff(t,{bin:' settings.override.json'})),['settings']);
 assert.deepEqual(failed(diff(t,{bin:' "policyOverrideSettings"'})),['settings']);
 assert.deepEqual(failed(diff(t,{bin:' spawn("open",[u])'})),['process']);
 const dir=home(t),a=tree(path.join(dir,'a')),b=tree(path.join(dir,'b'));fs.writeFileSync(path.join(b,'resources','native-binary','claude'),'BIN CLAUDE_CODE_OLD settings.json "userSettings" '+KEYCHAIN.replace('Claude Code','Claude Code-other'));
 assert.deepEqual(failed(review.compare(a,b)),['keychain']);
});
test('new account, configuration or routing variables are stripped automatically; plain toggles are not',t=>{
 const d=diff(t,{bin:' CLAUDE_CODE_NEW_OAUTH_HELPER CLAUDE_CODE_SOME_PROVIDER_ID CLAUDE_CODE_SHOW_SPINNER ANTHROPIC_NEW_BASE_URL CLAUDE_CODE_OLD'});
 assert.deepEqual(failed(d),[]);assert.deepEqual(d.strip,['CLAUDE_CODE_NEW_OAUTH_HELPER','CLAUDE_CODE_SOME_PROVIDER_ID']);
});

// ---------- the review flow ----------
function flow(t,{team='Q6L2SF6YDW',manifestSum,verifierExit=0,failScript,version='2.1.399'}={}){
 const dir=home(t),prev=process.env.CAC_HOME;process.env.CAC_HOME=path.join(dir,'cac');t.after(()=>{if(prev===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=prev;});
 const base=tree(path.join(dir,'base')),src=path.join(dir,'src');tree(src,{pkg:{version}});
 const bin=fs.readFileSync(path.join(src,'extension','resources','native-binary','claude')),binSum=require('node:crypto').createHash('sha256').update(bin).digest('hex');
 const zip=path.join(dir,'fixture.zip');cp.execFileSync('/usr/bin/ditto',['-c','-k',src,zip]);
 const calls={verifiers:[],commands:[],installed:null};
 const installer={install:async()=>({ready:true,extension:base,binary:path.join(base,'resources/native-binary/claude')}),
  fetchUnreviewed:async(v,target)=>{fs.copyFileSync(zip,target);return {archiveSHA256:hex('a'),archiveBytes:fs.statSync(zip).size};},
  installLocal:async v=>{calls.installed=v;},_testing:require('../runtime/extension-installer.cjs')._testing};
 const deps={installer,exists:()=>true,
  get:async()=>({json:async()=>({version,platforms:{'darwin-arm64':{checksum:manifestSum||binSum},'linux-arm64':{checksum:hex('2')}}})}),
  spawnSync:(file,args)=>args[0]==='--verify'?{status:0}:{status:0,stderr:'TeamIdentifier='+team+'\n'},
  spawn:(file,args,options)=>{calls.verifiers.push(path.basename(args[0]));calls.commands.push({args,options});const child=new EventEmitter();child.pid=999999;child.stdout=new EventEmitter();child.stderr=new EventEmitter();setImmediate(()=>child.emit('exit',path.basename(args[0])===failScript?1:verifierExit));return child;}};
 return {deps,calls,run:()=>review.review(version,{onProgress:()=>{}},deps),file:()=>path.join(process.env.CAC_HOME,'software','claude-code','reviews',version+'.json')};
}
test('a release passing provenance, comparison and every verifier is approved and published',async t=>{
 const f=flow(t),r=await f.run();
 assert.equal(r.approved,true,JSON.stringify(r.checks));assert.equal(f.calls.installed,'2.1.399');assert.equal(f.calls.verifiers.length,8);
 const roundtrip=f.calls.commands.find(c=>path.basename(c.args[0])==='verify-program-version-roundtrip.cjs');
 assert.equal(roundtrip.args[3],'2.1.399','candidate must be explicit, never the recommended baseline');
 assert.equal(JSON.parse(fs.readFileSync(path.join(roundtrip.args[1],'package.json'),'utf8')).name,'claude-code');
 assert.equal(roundtrip.options.env.CAC_PROGRAM_REVIEW_CANDIDATE,f.file());
 assert.equal(f.calls.verifiers.at(-1),'verify-vscode-region.cjs');
 const saved=JSON.parse(fs.readFileSync(f.file(),'utf8'));assert.equal(saved.state,'approved');assert.equal(saved.core,core);assert.equal((fs.statSync(f.file()).mode&0o777),0o600);
});
test('roundtrip failure refuses approval and skips the real panel and publication',async t=>{
 const f=flow(t,{failScript:'verify-program-version-roundtrip.cjs'}),r=await f.run();
 assert.equal(r.approved,false);assert.equal(f.calls.verifiers.length,7);assert.equal(f.calls.installed,null);
 assert.equal(f.calls.verifiers.includes('verify-vscode-region.cjs'),false);
 assert.equal(r.checks.find(c=>c.id==='version-roundtrip').passed,false);
 assert.equal(JSON.parse(fs.readFileSync(f.file(),'utf8')).state,'refused');
});
test('a wrong signature or a release manifest mismatch refuses before any verifier runs',async t=>{
 for(const opts of [{team:'ABCDEFGHIJ'},{manifestSum:hex('7')}]){
  const f=flow(t,opts),r=await f.run();assert.equal(r.approved,false);assert.equal(f.calls.verifiers.length,0);assert.equal(f.calls.installed,null);
  assert.equal(JSON.parse(fs.readFileSync(f.file(),'utf8')).state,'refused');
 }
});
test('a failing verifier stops the review and nothing is published',async t=>{
 const f=flow(t,{verifierExit:1}),r=await f.run();
 assert.equal(r.approved,false);assert.equal(f.calls.verifiers.length,1);assert.equal(f.calls.installed,null);assert.equal(JSON.parse(fs.readFileSync(f.file(),'utf8')).state,'refused');
});
test('built-in or older versions are not reviewed',async t=>{
 await assert.rejects(review.review('2.1.321',{},{}),/内置/);await assert.rejects(review.review('2.1.300',{},{}),/更新的版本/);await assert.rejects(review.review('latest',{},{}),/格式/);
});
test('offline file check failure stops approval before panel or publication', async t => {
 const f=flow(t,{failScript:'verify-offline-files.cjs'}), result=await f.run();
 assert.equal(result.approved,false);
 assert.equal(f.calls.installed,null);
 assert.deepEqual(f.calls.verifiers,['verify-native-privacy.cjs','verify-offline-files.cjs']);
 assert.equal(result.checks.at(-1).id,'offline-files');
 assert.equal(JSON.parse(fs.readFileSync(f.file(),'utf8')).state,'refused');
});
test('an approval missing the offline file check cannot enter the catalog', t => {
 const dir=home(t), r=record();
 r.checks=r.checks.filter(c=>c.id!=='offline-files');
 put(dir,r);
 assert.ok(!catalogIn(dir).versions.includes(r.version));
});
