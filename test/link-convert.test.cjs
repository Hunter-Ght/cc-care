'use strict';
// Share links: JS parser vs. cccare-convert (Mihomo common/convert).
// Every link has a written expectation. A new difference after a Mihomo
// update fails here instead of passing silently.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const Y=require('../runtime/dependencies.cjs')('yaml');
const subscriptions=require('../runtime/subscriptions.cjs'),policy=require('../runtime/node-policy.cjs'),convert=require('../runtime/link-convert.cjs');
const corpus=require('./fixtures/share-links.cjs');
const T=subscriptions._testing,built=convert.helper()!==null;

// Which parser decides each link, and why. 'js' entries are the known gaps of
// the pinned converter (Mihomo 1.19.32): taking its output would drop a
// declared security/transport parameter or produce a node its own core
// cannot run.
const USE_JS={
 'vless httpupgrade':'converter writes network httpupgrade without v2ray-http-upgrade; the core only reads ws',
 'vless tls insecure':'converter ignores allowInsecure for VLESS',
 'vless tls ech':'converter drops ech; the link must not become TLS without ECH',
 'trojan peer':'converter ignores peer (SNI alias)',
 'ss legacy whole base64':'converter cannot read whole-base64 SS links',
 'ss v2ray-plugin tls':'converter leaves plugin mode empty',
 'ss shadow-tls':'converter drops the shadow-tls plugin',
 'ss kcptun':'converter drops the kcptun plugin; JS refuses kcptun',
 'ss security tls':'pre-check: Xray SS+TLS must not become plain SS',
 'ss security tls ws':'pre-check: Xray SS+TLS must not become plain SS',
 'ssr':'converter only reads unpadded base64 passwords',
 'vmess httpupgrade':'converter httpupgrade is not runnable; JS refuses it',
 'hy2 mport':'converter ignores mport (port hopping)',
 'tuic insecure':'converter ignores allow_insecure',
 'anytls allowInsecure':'converter ignores allowInsecure for AnyTLS',
 'anytls unknown param':'unknown parameters are never dropped silently; JS refuses them',
 'trojan security none':'converter does not read security for Trojan',
};
// Links the JS parser could not use but the converter reads correctly.
const CONVERTER_ADDS={
 'vless headerType http':'TCP HTTP header obfuscation (network http)',
 'vmess h2 tls':'VMess HTTP/2 transport',
 'vmess http header':'VMess TCP HTTP header obfuscation',
 'socks':'SOCKS5 node (plaintext warning shown)',
 'http proxy':'HTTP node (plaintext warning shown)',
};
// Both unusable; only the message differs.
const BOTH_UNUSABLE=new Set(['vless xhttp download elsewhere','hysteria v1','wireguard','broken vmess']);

function judge(n){
 if(['unsupported','ss-tls'].includes(n.type))return {state:n.type};
 try{const r=policy.inspect(n,{allowDomain:true});return {state:'ok',node:r.node,warnings:policy.warnings(r.node).map(w=>w.code).sort()};}
 catch(e){return {state:'refused',reason:e.message};}
}
// Spellings Mihomo treats as identical.
function canonical(n,link){
 const c=JSON.parse(JSON.stringify(n));
 if(c['skip-cert-verify']===false)delete c['skip-cert-verify'];
 if(c.network==='tcp')delete c.network;
 if(c.tls===false)delete c.tls;
 // Converter default when the link names no fingerprint; Clash clients do the same.
 if(c['client-fingerprint']==='chrome'&&!/[?&]fp=/.test(link))delete c['client-fingerprint'];
 const sort=v=>Array.isArray(v)?v.map(sort):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sort(v[k])])):v;
 return sort(c);
}

test('the corpus has an expectation for every difference',{skip:!built&&'cccare-convert is not built in this checkout'},()=>{
 const links=corpus.map(c=>c[1]),merged=T.links(links);
 for(const [i,[label,link]]of corpus.entries()){
  const js=T.uri(link,i),m=merged[i],a=judge(js),b=judge(m);
  if(USE_JS[label]){assert.deepEqual(m,js,label+': '+USE_JS[label]);continue;}
  if(CONVERTER_ADDS[label]){assert.notEqual(a.state,'ok',label);assert.equal(b.state,'ok',label+': '+(b.reason||''));continue;}
  if(BOTH_UNUSABLE.has(label)){assert.notEqual(a.state,'ok',label);assert.notEqual(b.state,'ok',label);continue;}
  assert.equal(b.state,a.state,label+': '+(b.reason||''));
  if(a.state==='ok'){assert.deepEqual(canonical(b.node,link),canonical(a.node,link),label);assert.deepEqual(b.warnings,a.warnings,label+' warnings');}
 }
});

test('converted lists are deterministic and carry no converter-only defaults',{skip:!built&&'cccare-convert is not built in this checkout'},()=>{
 const text=corpus.map(c=>c[1]).join('\n'),first=subscriptions.parse(text);
 assert.equal(subscriptions.parse(text),first,'same subscription must hash the same on every refresh');
 assert.doesNotMatch(first,/User-Agent|\bxudp\b|\budp:/);
 for(const n of Y.parse(first).proxies)assert.ok(!Object.values(n).includes(''),n.name);
});

test('Xray SS with TLS is decided before conversion and never becomes plain SS',{skip:!built&&'cccare-convert is not built in this checkout'},()=>{
 for(const link of corpus.filter(c=>c[0].startsWith('ss security tls')).map(c=>c[1])){
  const n=Y.parse(subscriptions.parse(link)).proxies[0];
  assert.equal(n.type,'ss-tls');assert.throws(()=>policy.validate(n),/TLS／ECH/);
 }
});

test('failed links, stderr and errors never contain link credentials',{skip:!built&&'cccare-convert is not built in this checkout'},()=>{
 const {spawnSync}=require('node:child_process'),secret='SECRET-'+crypto.randomBytes(6).toString('hex'),pattern=new RegExp(secret);
 // Converted links legitimately carry their credential to the caller; failed
 // ones must not be echoed anywhere, and stderr stays empty.
 const failing=['vmess://'+secret,'ssr://'+secret,'unknownscheme://'+secret+'@8.8.8.8:1','no scheme '+secret];
 const r=spawnSync(convert.helper(),[],{input:JSON.stringify([...failing,'trojan://'+secret+'@8.8.8.8:443#ok']),encoding:'utf8',env:{PATH:'/usr/bin:/bin'}});
 assert.equal(r.status,0);assert.equal(r.stderr,'');
 const out=JSON.parse(r.stdout);assert.deepEqual(out.slice(0,4),[{ok:false},{ok:false},{ok:false},{ok:false}]);assert.equal(out[4].proxy.password,secret);
 const invalid=spawnSync(convert.helper(),[],{input:'{"'+secret+'":1}',encoding:'utf8',env:{PATH:'/usr/bin:/bin'}});
 assert.notEqual(invalid.status,0);assert.doesNotMatch(invalid.stderr+invalid.stdout,pattern);
 assert.notEqual(spawnSync(convert.helper(),[],{input:JSON.stringify(Array(513).fill('ss://x')),encoding:'utf8'}).status,0);
 assert.throws(()=>convert.convert(Array(513).fill('ss://x')),/512/);
 // A helper failure surfaces a fixed message, never the links it was given.
 assert.throws(()=>convert.convert(['trojan://'+secret+'@8.8.8.8:443'],{helper:()=>'/usr/bin/false'}),e=>e.code==='CC_LINK_CONVERT'&&!pattern.test(e.message));
 const rows=Y.parse(subscriptions.parse(failing.slice(0,3).join('\n'))).proxies;
 assert.ok(rows.every(n=>n.type==='unsupported'));assert.doesNotMatch(JSON.stringify(rows),pattern);
});

function fakeTree(mode,{binary=true,sha}={}){
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'cccare-convert-')),src=path.join(__dirname,'..','vendor');
 const helperDir=mode==='app'?path.join(base,'engine','mihomo-convert'):path.join(base,'vendor','mihomo-convert');
 const core=mode==='app'?path.join(base,'engine','manifest.json'):path.join(base,'vendor','mihomo','manifest.json');
 fs.mkdirSync(helperDir,{recursive:true});fs.mkdirSync(path.dirname(core),{recursive:true});
 fs.copyFileSync(path.join(src,'mihomo','manifest.json'),core);
 if(binary){
  const exe=path.join(helperDir,'cccare-convert');fs.writeFileSync(exe,'#!/bin/sh\necho "[]"\n',{mode:0o755});
  const m=JSON.parse(fs.readFileSync(path.join(src,'mihomo-convert','manifest.json'),'utf8'));
  m.sha256=sha||crypto.createHash('sha256').update(fs.readFileSync(exe)).digest('hex');
  fs.writeFileSync(path.join(helperDir,'manifest.json'),JSON.stringify(m));
 }
 return base;
}
test('a modified helper is refused before it runs, in the app and in a checkout',()=>{
 for(const mode of ['app','source']){
  const base=fakeTree(mode,{sha:'0'.repeat(64)});
  try{assert.throws(()=>convert.convert(['ss://x'],{base}),e=>e.code==='CC_LINK_CONVERT'&&/校验值/.test(e.message));}finally{fs.rmSync(base,{recursive:true,force:true});}
 }
});
test('inside the app a missing helper is an error, never a fallback',()=>{
 const base=fakeTree('app',{binary:false});
 try{assert.throws(()=>convert.convert(['ss://x'],{base}),/缺少节点链接转换程序/);}finally{fs.rmSync(base,{recursive:true,force:true});}
});
test('a checkout without a build falls back to the JS parser',()=>{
 const base=fakeTree('source',{binary:false});
 try{assert.equal(convert.convert(['ss://x'],{base}),null);}finally{fs.rmSync(base,{recursive:true,force:true});}
});
test('a helper answering with the wrong shape is rejected',()=>{
 const base=fakeTree('app');
 try{assert.throws(()=>convert.convert(['ss://x'],{base}),/不完整/);}finally{fs.rmSync(base,{recursive:true,force:true});}
});
test('the helper is pinned to the bundled Mihomo source',()=>{
 const m=JSON.parse(fs.readFileSync(path.join(__dirname,'..','vendor','mihomo-convert','manifest.json'),'utf8'));
 const core=JSON.parse(fs.readFileSync(path.join(__dirname,'..','vendor','mihomo','manifest.json'),'utf8'));
 assert.equal(m.license,'GPL-3.0');assert.equal(m.mihomoSourceSha256,core.sourceSha256);assert.equal(m.platform,'darwin-arm64');assert.match(m.goVersion,/^go1\.\d+\.\d+$/);
 for(const f of ['main.go','go.mod','go.sum','LICENSE','NOTICE.md'])assert.ok(fs.existsSync(path.join(__dirname,'..','vendor','mihomo-convert',f)),f);
 assert.match(fs.readFileSync(path.join(__dirname,'..','vendor','mihomo-convert','go.mod'),'utf8'),/replace github\.com\/metacubex\/mihomo => \.\/\.build\/mihomo-1\.19\.32/);
});
test('the npm layout verifies the helper against the shipped source archive',{skip:!built&&'cccare-convert is not built in this checkout'},()=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'cccare-convert-npm-')),vendor=path.join(__dirname,'..','vendor');
 try{
  fs.mkdirSync(path.join(base,'vendor','mihomo'),{recursive:true});fs.mkdirSync(path.join(base,'vendor','mihomo-convert'));
  fs.copyFileSync(path.join(vendor,'mihomo','mihomo-v1.19.32-source.tar.gz'),path.join(base,'vendor','mihomo','mihomo-v1.19.32-source.tar.gz'));
  for(const f of ['cccare-convert','manifest.json'])fs.copyFileSync(path.join(vendor,'mihomo-convert',f),path.join(base,'vendor','mihomo-convert',f));
  fs.chmodSync(path.join(base,'vendor','mihomo-convert','cccare-convert'),0o755);
  assert.equal(convert.convert(['trojan://p@8.8.8.8:443?sni=t.example.com#t'],{base})[0].type,'trojan');
  fs.appendFileSync(path.join(base,'vendor','mihomo','mihomo-v1.19.32-source.tar.gz'),'x');
  assert.throws(()=>convert.convert(['trojan://p@8.8.8.8:443#t'],{base}),/不匹配/);
 }finally{fs.rmSync(base,{recursive:true,force:true});}
});
