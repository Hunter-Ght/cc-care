'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
const repo=path.resolve(__dirname,'..');
function fixture(fn) {
 const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'cccare-dependencies-'))),core=path.join(dir,'copied core with spaces');
 fs.mkdirSync(core);fs.cpSync(path.join(repo,'runtime'),path.join(core,'runtime'),{recursive:true});
 fs.copyFileSync(path.join(repo,'package.json'),path.join(core,'package.json'));
 for(const name of ['yaml','jsonc-parser'])fs.cpSync(path.join(repo,'node_modules',name),path.join(core,'node_modules',name),{recursive:true});
 try{fn({dir,core});}finally{fs.rmSync(dir,{recursive:true,force:true});}
}
function run(core,source,extraEnv={}) {
 return cp.spawnSync(process.execPath,['-e',source],{cwd:core,env:{PATH:process.env.PATH||'',NODE_OPTIONS:'',BUN_OPTIONS:'',...extraEnv},encoding:'utf8',timeout:15000});
}
test('a copied core loads its own YAML and JSONC dependencies without parent node_modules',()=>fixture(({dir,core})=>{
 // Parent packages deliberately fail if Node's upward package search is used.
 for(const name of ['yaml','jsonc-parser']) {
  const folder=path.join(dir,'node_modules',name);fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,'index.js'),"throw Error('Untrusted parent package loaded');");
 }
 const source=`const load=require('./runtime/dependencies.cjs');
 if(load('yaml').parse('fixture: true').fixture!==true)throw Error('YAML failed');
 if(load('jsonc-parser').parse('{/*fixture*/"ok":true}').ok!==true)throw Error('JSONC failed');
 for(const file of ['client-network-audit','vscode','private-engine','client-snapshot','discover','deploy','proxy-clients','network-policy','clash-setup'])require('./runtime/'+file+'.cjs');
 console.log('bundled-only');`;
 let result=run(core,source);assert.equal(result.status,0,result.stderr);assert.equal(result.stdout.trim(),'bundled-only');
 fs.rmSync(path.join(dir,'node_modules'),{recursive:true});
 result=run(core,source);assert.equal(result.status,0,result.stderr);assert.equal(result.stdout.trim(),'bundled-only');
}));
test('missing bundled entries fail rather than loading parent or NODE_PATH packages',()=>fixture(({dir,core})=>{
 for(const name of ['yaml','jsonc-parser']) {
  const parent=path.join(dir,'node_modules',name);fs.mkdirSync(parent,{recursive:true});fs.writeFileSync(path.join(parent,'index.js'),"module.exports={untrustedFallback:true};");
  fs.rmSync(path.join(core,'node_modules',name),{recursive:true});
  const result=run(core,`require('./runtime/dependencies.cjs')(${JSON.stringify(name)});`,{NODE_PATH:path.join(dir,'node_modules')});
  assert.notEqual(result.status,0);assert.match(result.stderr,/MODULE_NOT_FOUND/);assert.ok(result.stderr.includes(path.join(core,'node_modules',name)));
 }
}));
test('dependency loader refuses unknown package names and path traversal',()=>fixture(({core})=>{
 for(const name of ['fs','node:fs','../../yaml','yaml/dist/index.js','jsonc-parser/../../other']) {
  const result=run(core,`require('./runtime/dependencies.cjs')(${JSON.stringify(name)});`);
  assert.notEqual(result.status,0);assert.match(result.stderr,/Unsupported bundled dependency/);
 }
}));
test('all runtime YAML and JSONC imports use the bundled dependency loader',()=>{
 for(const file of fs.readdirSync(path.join(repo,'runtime')).filter(n=>n.endsWith('.cjs'))) {
  assert.doesNotMatch(fs.readFileSync(path.join(repo,'runtime',file),'utf8'),/require\(['"](?:yaml|jsonc-parser)['"]\)/,file);
 }
 assert.ok(fs.readFileSync(path.join(repo,'runtime/privacy.cjs'),'utf8').includes("'dependencies.cjs'"));
});
