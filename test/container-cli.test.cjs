'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),{PassThrough}=require('node:stream');
const cfg=require('../runtime/config.cjs'),cli=require('../runtime/container-cli.cjs'),catalog=require('../runtime/program-catalog.cjs'),claude=require('./fixtures/container-cli.cjs');
async function fixture(fn){const previous=process.env.CAC_HOME,home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'cac-cli-')));process.env.CAC_HOME=path.join(home,'.cac');try{const c=cfg.create('work',{mode:'isolated'});await fn({home,c});}finally{if(previous===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=previous;fs.rmSync(home,{recursive:true,force:true});}}
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const NEXT=Buffer.from('fixture linux claude 2.1.360\n');
const pins={...claude.containerCli,'2.1.360':{'linux-arm64':{sha256:sha(NEXT)}}};
const deps=(extra={})=>({arch:'arm64',containerCli:pins,onProgress:()=>{},acquireStorage:()=>()=>{},withLock:fn=>fn(),...extra});
function server(files,seen=[]){return async url=>{seen.push(url);const key=Object.keys(files).find(k=>url.endsWith(k)),body=key?files[key]:null,r=new PassThrough();r.statusCode=body===null?404:typeof body==='number'?body:200;r.headers={};r.end(typeof body==='number'||body===null?'':body);return r;};}
const manifest=sum=>JSON.stringify({platforms:{'linux-arm64':{checksum:sum}}});
const store=()=>path.join(cfg.home(),'software','claude-code-linux');
const leftovers=()=>fs.existsSync(store())?fs.readdirSync(store(),{recursive:true}).filter(n=>String(n).includes('.stage-')):[];

test('the catalog pins the reviewed Linux arm64 program and invents no other platform',()=>{
 assert.deepEqual(catalog.containerCli['2.1.354'],{'linux-arm64':{sha256:'55193c39ec51dd1c4629b69717761f1ce4ff2fa1f119f8d9d99e5a23c27546ef'}});
 assert.equal(cli.recommended(),'2.1.354');assert.throws(()=>cli.pin('2.1.354',{arch:'x64'}),/没有适用于/);assert.throws(()=>cli.pin('../1',{}),/版本号格式无效/);
});
test('download verifies the manifest and bytes and publishes a private read-and-execute copy',()=>fixture(async()=>{
 const seen=[],events=[],d=deps({onProgress:e=>events.push(e.stage),request:server({'/2.1.354/manifest.json':manifest(claude.sha256),'/2.1.354/linux-arm64/claude':claude.BYTES},seen)});
 assert.deepEqual(await cli.download('2.1.354',d),{version:'2.1.354',arch:'linux-arm64',ready:true,downloaded:true});
 const p=cli.paths('2.1.354',d),st=fs.statSync(p.binary);assert.equal(p.binary,path.join(store(),'2.1.354','linux-arm64','claude'));
 assert.equal(st.mode&0o7777,0o555);assert.equal(st.nlink,1);assert.deepEqual(cfg.readJSON(p.receipt),{schema:1,version:'2.1.354',arch:'linux-arm64',sha256:claude.sha256});
 assert.ok(seen.every(u=>u.startsWith(require('../runtime/versions.cjs').bucket+'/2.1.354/')));assert.ok(events.includes('download')&&events.includes('ready'));assert.deepEqual(leftovers(),[]);
 seen.length=0;assert.equal((await cli.download('2.1.354',d)).downloaded,false);assert.equal(seen.length,0);
}));
test('a manifest or byte mismatch against the pin, a redirect or an unpinned version publishes nothing',()=>fixture(async()=>{
 const run=files=>cli.download('2.1.354',deps({request:server(files)}));
 await assert.rejects(run({'manifest.json':manifest('0'.repeat(64))}),/不一致/);
 await assert.rejects(run({'manifest.json':manifest(claude.sha256),'/claude':Buffer.from('other bytes')}),/完整性/);
 await assert.rejects(run({'manifest.json':302}),/HTTP 302/);
 await assert.rejects(cli.download('2.1.999',deps({request:()=>{throw Error('must not fetch');}})),/没有适用于/);
 assert.equal(cli.ready('2.1.354',deps()).ready,false);assert.deepEqual(leftovers(),[]);assert.equal(fs.existsSync(path.join(store(),'2.1.354')),false);
}));
test('a damaged stored copy is replaced only by a fresh verified download',()=>fixture(async()=>{
 claude.install();const p=cli.paths('2.1.354',deps());fs.chmodSync(p.binary,0o755);fs.writeFileSync(p.binary,'changed');fs.chmodSync(p.binary,0o555);
 assert.throws(()=>cli.verify('2.1.354',deps()),/校验未通过/);
 await cli.download('2.1.354',deps({request:server({'manifest.json':manifest(claude.sha256),'/claude':claude.BYTES})}));
 assert.equal(cli.verify('2.1.354',deps()).file,p.binary);assert.deepEqual(leftovers(),[]);
}));
test('links, extra names, other modes and a foreign receipt are refused on every use',()=>fixture(async({home})=>{
 claude.install();const d=deps(),p=cli.paths('2.1.354',d),check=()=>assert.throws(()=>cli.verify('2.1.354',d),/校验未通过/);
 cli.verify('2.1.354',d);
 fs.linkSync(p.binary,path.join(home,'second-name'));check();fs.unlinkSync(path.join(home,'second-name'));cli.verify('2.1.354',d);
 for(const mode of [0o755,0o444,0o777]){fs.chmodSync(p.binary,mode);check();}fs.chmodSync(p.binary,0o555);
 const outside=path.join(home,'outside');fs.writeFileSync(outside,claude.BYTES,{mode:0o555});fs.unlinkSync(p.binary);fs.symlinkSync(outside,p.binary);check();
 fs.unlinkSync(p.binary);fs.writeFileSync(p.binary,claude.BYTES,{mode:0o555});fs.chmodSync(p.binary,0o555);cli.verify('2.1.354',d);
 cfg.writeJSON(p.receipt,{...cfg.readJSON(p.receipt),sha256:'0'.repeat(64)});check();
 const real=path.join(home,'moved');fs.renameSync(p.root,real);fs.symlinkSync(real,p.root);check();
}));
test('import accepts only pinned bytes, writes nothing for an unknown file and refuses links',()=>fixture(async({home})=>{
 const good=path.join(home,'any-name'),bad=path.join(home,'claude'),link=path.join(home,'link');
 fs.writeFileSync(good,claude.BYTES);fs.writeFileSync(bad,'not reviewed');fs.symlinkSync(good,link);
 let leased=0;const d=deps({acquireStorage:()=>{leased++;return ()=>{};}});
 await assert.rejects(cli.importFile(bad,d),/不是 CC Care 认识的/);assert.equal(leased,0);assert.equal(fs.existsSync(path.join(cfg.home(),'software')),false);
 await assert.rejects(cli.importFile(link,d),/链接/);await assert.rejects(cli.importFile('relative',d),/请选择/);await assert.rejects(cli.importFile(home,d),/大小合理/);
 assert.deepEqual(await cli.importFile(good,d),{version:'2.1.354',arch:'linux-arm64',ready:true,imported:true});
 assert.equal(fs.statSync(cli.paths('2.1.354',d).binary).mode&0o7777,0o555);assert.equal(fs.readFileSync(good,'utf8'),claude.BYTES.toString());
 assert.equal((await cli.importFile(good,d)).imported,false);assert.deepEqual(leftovers(),[]);
}));
test('the version pointer defaults to the recommended version and changes only when stored and idle',()=>fixture(async({home,c})=>{
 const d=deps({sessionStatus:()=>[]}),file=path.join(cfg.envDir(c.name),'strict','claude-version.json');
 assert.equal(cli.recommended(d),'2.1.360');assert.equal(cli.selected(c.name,deps({containerCli:claude.containerCli})),'2.1.354');
 assert.throws(()=>cli.select(c.name,'2.1.354',d),/还没有下载/);assert.equal(fs.existsSync(file),false);
 claude.install();
 assert.throws(()=>cli.select(c.name,'2.1.354',{...d,sessionStatus:()=>[{kind:'strict-container'}]}),/先退出/);assert.equal(fs.existsSync(file),false);
 assert.deepEqual(cli.select(c.name,'2.1.354',d),{environment:c.name,version:'2.1.354',changed:true});
 assert.equal(fs.statSync(file).mode&0o777,0o600);assert.deepEqual(cfg.readJSON(file),{schema:1,version:'2.1.354'});
 assert.equal(cli.selected(c.name,d),'2.1.354');assert.equal(cli.select(c.name,'2.1.354',d).changed,false);
 const s=cli.status(c.name,d);assert.equal(s.version,'2.1.354');assert.equal(s.ready,true);assert.equal(s.explicit,true);assert.equal(s.recommended,'2.1.360');
 assert.deepEqual(s.versions,[{version:'2.1.360',available:true,ready:false},{version:'2.1.354',available:true,ready:true}]);
 assert.throws(()=>cli.select('missing-env','2.1.354',d),/找不到/);
 fs.chmodSync(file,0o644);assert.throws(()=>cli.selected(c.name,d),/版本记录无法核对/);assert.equal(cli.status(c.name,d).ready,false);
 fs.chmodSync(file,0o600);cfg.writeJSON(file,{schema:1,version:'2.1.1'});assert.throws(()=>cli.selected(c.name,d),/没有适用于/);
}));
test('strict-prepare downloads a missing program after building the image',()=>fixture(async()=>{
 const strict=require('../runtime/strict-container.cjs'),{EventEmitter}=require('node:events'),imageId='sha256:'+'a'.repeat(64),stages=[];
 const execFileSync=(_b,args)=>{if(args[0]==='context')return 'orbstack\n';const a=args.slice(2);if(a[0]==='version')return '27.3.1';if(a[0]==='image')return JSON.stringify([{Id:imageId,Config:{Labels:{'local.cac.strict.env.image':'6'}}}]);throw Error('unexpected');};
 const spawnBuild=()=>{const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();setImmediate(()=>child.emit('close',0));return child;};
 const s=await strict.prepare(deps({containerCli:claude.containerCli,candidates:[process.execPath],execFileSync,spawnBuild,progress:x=>stages.push(x),request:server({'manifest.json':manifest(claude.sha256),'/claude':claude.BYTES})}));
 assert.equal(s.imageReady,true);assert.equal(s.claudeBinaryReady,true);assert.equal(s.image,'cccare-strict:6');assert.ok(stages.indexOf('claude')>0&&stages.at(-1)==='ready');
}));
test('program cleanup keeps recommended and selected container programs and offers only unused ones',()=>fixture(async({c,home})=>{
 const storage=require('../runtime/storage.cjs');
 const put=v=>{const root=path.join(store(),v,'linux-arm64');fs.mkdirSync(root,{recursive:true,mode:0o700});fs.writeFileSync(path.join(root,'claude'),'x',{mode:0o555});cfg.writeJSON(path.join(root,'receipt.json'),{schema:1,version:v,arch:'linux-arm64',sha256:'0'.repeat(64)});};
 put('2.1.354');put('2.1.300');put('2.1.200');cfg.writeJSON(path.join(cfg.envDir(c.name),'strict','claude-version.json'),{schema:1,version:'2.1.300'});
 const rows=()=>Object.fromEntries(storage._testing.inspect({processes:()=>'',homedir:()=>home,alive:()=>false}).items.filter(r=>r.relative.startsWith('software/claude-code-linux/')).map(r=>[r.version,r.deletable]));
 assert.deepEqual(rows(),{'2.1.200':true,'2.1.300':false,'2.1.354':false});
 cfg.writeJSON(path.join(cfg.envDir(c.name),'strict','state.json'),{schema:1,environment:c.name,contexts:['orbstack'],sessions:[{context:'orbstack',name:'x'}]});
 assert.equal(rows()['2.1.200'],false);
}));
test('desktop actions and platform table expose the program store',async()=>{
 const support=require('../runtime/platform/support.cjs');
 for(const a of ['status','download','import','select'])assert.equal(support.featureOf('container-cli-'+a),'strictContainer');
 assert.ok(require('../scripts/desktop-distribution-files.json').files.includes('runtime/container-cli.cjs'));
});
// Desktop dispatch is refused by the platform table away from macOS.
test('container-cli-status reports the environment selection',{skip:process.platform!=='darwin'},()=>fixture(async({c})=>{const s=await require('../runtime/desktop.cjs').main('container-cli-status',c.name);assert.equal(s.environment,c.name);assert.equal(s.version,'2.1.354');assert.equal(s.ready,false);}));
