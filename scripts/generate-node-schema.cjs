#!/usr/bin/env node
'use strict';
// Derives the node field schema from the vendored Mihomo source, so import
// policy follows exactly what the pinned core decodes. Usage:
//   node scripts/generate-node-schema.cjs          write runtime/node-schema.json
//   node scripts/generate-node-schema.cjs --check  fail when the file is stale
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'..'),vendor=path.join(root,'vendor','mihomo'),output=path.join(root,'runtime','node-schema.json');
// Protocols CC Care offers. Every other Mihomo type stays refused by name.
const TYPES=['ss','ssr','vmess','vless','trojan','anytls','http','socks5','hysteria2','tuic','ssh'];
// SS plugin-opts are decoded with the `obfs` tag by these structs.
const PLUGINS={obfs:'simpleObfsOption','v2ray-plugin':'v2rayObfsOption','gost-plugin':'gostObfsOption','shadow-tls':'shadowTLSOption',restls:'restlsOption',jls:'jlsOption',kcptun:'kcpTunOption'};
const BUILTIN=new Set(['string','bool','int','int64','uint','uint8','uint16','uint32','uint64','float64','any']);

function extract(){
 const manifest=JSON.parse(fs.readFileSync(path.join(vendor,'manifest.json'),'utf8')),archive=path.join(vendor,manifest.sourceArchive);
 const sha=crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
 if(sha!==manifest.sourceSha256)throw Error('Mihomo source archive does not match manifest');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cc-mihomo-schema-'));
 try{
  cp.execFileSync('/usr/bin/tar',['-xzf',archive,'-C',dir],{stdio:'ignore'});
  const [top]=fs.readdirSync(dir),outbound=path.join(dir,top,'adapter','outbound');
  const sources=fs.readdirSync(outbound).filter(f=>f.endsWith('.go')&&!f.endsWith('_test.go')).sort().map(f=>fs.readFileSync(path.join(outbound,f),'utf8'));
  return {manifest,parser:fs.readFileSync(path.join(dir,top,'adapter','parser.go'),'utf8'),sources};
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
}
function structs(sources){
 const all={};
 for(const text of sources)for(const m of text.matchAll(/^type (\w+) struct \{\n([\s\S]*?)^\}/gm)){
  const fields={},embeds=[];
  for(const line of m[2].split('\n')){
   const s=line.replace(/\/\/.*$/,'').trim();if(!s)continue;
   if(/^\w+$/.test(s)){embeds.push(s);continue;}
   const f=s.match(/^(\w+)\s+([^\s`]+)\s+`([^`]*)`/);if(!f)continue;
   for(const t of f[3].matchAll(/(proxy|obfs):"([^"]*)"/g)){const key=t[2].split(',')[0];if(!key||key==='-')continue;(fields[t[1]]||(fields[t[1]]={}))[key]=f[2];}
  }
  all[m[1]]={fields,embeds};
 }
 return all;
}
// Go type → schema type: builtin name, "[]T", "map[K]V", or "struct:Name".
function normalize(goType,all){
 const t=goType.replace(/^\*/,'');
 if(t.startsWith('[]'))return '[]'+normalize(t.slice(2),all);
 const map=t.match(/^map\[(\w+)\](.+)$/);if(map)return 'map['+map[1]+']'+normalize(map[2],all);
 if(BUILTIN.has(t))return t;
 if(all[t])return 'struct:'+t;
 return 'scalar'; // named scalar such as C.DNSPrefer, decoded from text
}
function build(){
 const {manifest,parser,sources}=extract(),all=structs(sources),types={},out={};
 for(const m of parser.matchAll(/case "([\w-]+)":\s*\n\s*\w+ := &outbound\.(\w+)\{/g))types[m[1]]=m[2];
 for(const t of TYPES)if(!types[t])throw Error('Mihomo parser no longer offers '+t);
 if(!/mapping\["smux"\]/.test(parser)||!all.SingMuxOption)throw Error('Mihomo smux mapping changed');
 const queue=[...TYPES.map(t=>[types[t],'proxy']),...Object.values(PLUGINS).map(s=>[s,'obfs']),['SingMuxOption','proxy']];
 while(queue.length){
  const [name,tag]=queue.shift(),id=name+'#'+tag;if(out[id])continue;const s=all[name];if(!s)throw Error('Missing Mihomo struct '+name);
  const fields={};
  for(const e of s.embeds){const base=all[e];if(!base)throw Error('Missing embedded struct '+e);for(const [k,v]of Object.entries(base.fields[tag]||{}))fields[k]=normalize(v,all);}
  for(const [k,v]of Object.entries(s.fields[tag]||{}))fields[k]=normalize(v,all);
  out[id]=Object.fromEntries(Object.entries(fields).sort(([a],[b])=>a.localeCompare(b)));
  for(const v of Object.values(fields)){const r=v.match(/struct:(\w+)/);if(r)queue.push([r[1],tag]);}
 }
 return {schema:1,generatedBy:'scripts/generate-node-schema.cjs',mihomo:manifest.version,sourceSha256:manifest.sourceSha256,types:Object.fromEntries(TYPES.map(t=>[t,types[t]])),plugins:PLUGINS,smux:'SingMuxOption',structs:Object.fromEntries(Object.entries(out).sort(([a],[b])=>a.localeCompare(b)))};
}
if(require.main===module){
 const text=JSON.stringify(build(),null,1)+'\n';
 if(process.argv.includes('--check')){if(!fs.existsSync(output)||fs.readFileSync(output,'utf8')!==text){console.error('runtime/node-schema.json is stale; run node scripts/generate-node-schema.cjs');process.exit(1);}console.log('node-schema.json matches vendored Mihomo');}
 else{fs.writeFileSync(output,text);console.log('wrote '+path.relative(root,output));}
}
module.exports={build};
