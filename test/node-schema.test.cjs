'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const schema=require('../runtime/node-schema.json'),manifest=require('../vendor/mihomo/manifest.json');
test('node schema is generated from the exact vendored Mihomo source',()=>{
 assert.equal(schema.mihomo,manifest.version);assert.equal(schema.sourceSha256,manifest.sourceSha256);
 const fresh=require('../scripts/generate-node-schema.cjs').build();
 assert.equal(JSON.stringify(fresh,null,1)+'\n',fs.readFileSync(path.join(__dirname,'..','runtime','node-schema.json'),'utf8'),'run node scripts/generate-node-schema.cjs and review the diff');
});
test('every schema type is understood by the policy walker',()=>{
 for(const [id,fields]of Object.entries(schema.structs)){
  const tag=id.split('#')[1],known=t=>t.startsWith('[]')?known(t.slice(2)):t.startsWith('map[string]')?known(t.slice(11)):t.startsWith('struct:')?!!schema.structs[t.slice(7)+'#'+tag]:/^(?:string|bool|u?int\d*|float64|any|scalar)$/.test(t);
  for(const [k,t]of Object.entries(fields))assert.ok(known(t),id+'.'+k+' '+t);
 }
});
test('route, local-file and extra-host fields the policy refuses still exist in the core schema',()=>{
 // If a core upgrade renames one of these, the refusal would silently stop applying.
 const fields=type=>schema.structs[schema.types[type]+'#proxy'];
 for(const type of Object.keys(schema.types))for(const k of ['dialer-proxy','interface-name','routing-mark','name','server'])assert.ok(fields(type)[k],type+' '+k);
 for(const type of ['vmess','vless','trojan','anytls','hysteria2','tuic','http','socks5'])for(const k of ['certificate','private-key','skip-cert-verify'])assert.ok(fields(type)[k],type+' '+k);
 for(const type of ['vmess','vless','trojan','anytls','hysteria2','tuic'])assert.equal(fields(type)['ech-opts'],'struct:ECHOptions');
 assert.equal(fields('tuic').ip,'string');assert.equal(fields('hysteria2')['realm-opts'],'struct:Hysteria2RealmOption');
 assert.ok(schema.structs['XHTTPDownloadSettings#proxy'].server);
 for(const plugin of Object.values(schema.plugins))assert.ok(schema.structs[plugin+'#obfs'],plugin);
});
