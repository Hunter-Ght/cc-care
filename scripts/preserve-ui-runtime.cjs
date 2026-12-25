'use strict';
// UI-only distribution may retain an already reviewed, signed engine. Re-signing
// Go's Mach-O changes its generated signing identifier and release identity even
// when all code sections are unchanged. Never edit a live runtime or trust by version.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process'),assert=require('node:assert/strict');
if(process.argv.length!==4)throw Error('Pass candidate and reference Apps');
const [candidate,reference]=process.argv.slice(2).map(x=>path.resolve(x));
if(candidate===reference)throw Error('Pass different candidate and reference Apps');
const a=path.join(candidate,'Contents/Resources'),b=path.join(reference,'Contents/Resources'),hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const walk=dir=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>{const f=path.join(dir,e.name);if(e.isSymbolicLink())throw Error('Unexpected resource symlink');return e.isDirectory()?walk(f):[f];}).sort();
for(const app of [candidate,reference])cp.execFileSync('/usr/bin/codesign',['--verify','--deep','--strict',app],{stdio:'pipe'});
const manifestBytes=fs.readFileSync(path.join(b,'runtime-manifest.json')),manifest=JSON.parse(manifestBytes);
assert.equal(hash(manifestBytes),fs.readFileSync(path.join(b,'runtime-id'),'utf8'));
for(const [file,digest]of Object.entries(manifest)){assert.ok(!path.isAbsolute(file)&&!file.split('/').includes('..'));assert.equal(hash(fs.readFileSync(path.join(b,file))),digest);}
for(const part of ['runtime','bin','src']){
 const left=walk(path.join(a,'core',part)).map(f=>path.relative(path.join(a,'core',part),f));
 const right=walk(path.join(b,'core',part)).map(f=>path.relative(path.join(b,'core',part),f));assert.deepEqual(left,right);
 for(const f of left)assert.ok(fs.readFileSync(path.join(a,'core',part,f)).equals(fs.readFileSync(path.join(b,'core',part,f))),'UI-only source mismatch: '+f);
}
for(const file of ['package.json','npm-shrinkwrap.json'])assert.ok(fs.readFileSync(path.join(a,'core',file)).equals(fs.readFileSync(path.join(b,'core',file))));
const old=JSON.parse(fs.readFileSync(path.join(b,'core/engine/manifest.json'))),next=JSON.parse(fs.readFileSync(path.join(a,'core/engine/manifest.json')));
const artifact=require('../runtime/engine-artifact.cjs'),engineName=artifact.executableName(next);assert.equal(artifact.executableName(old),engineName,'Cannot preserve a different engine edition');
for(const key of ['version','platform','sourceSha256','sourceArchive','archiveSha256','upstreamBinarySha256','distribution','component','componentVersion','runtimeVersion','accessPolicy','buildSha256','build'])assert.deepEqual(old[key],next[key]);
assert.equal(hash(fs.readFileSync(path.join(b,'core/engine',engineName))),old.sha256);
function sections(file){
 const bytes=fs.readFileSync(file);assert.equal(bytes.readUInt32LE(0),0xfeedfacf);const rows=[];let offset=32;
 for(let i=0;i<bytes.readUInt32LE(16);i++){
  const cmd=bytes.readUInt32LE(offset),size=bytes.readUInt32LE(offset+4);assert.ok(size>=8&&offset+size<=bytes.length);
  if(cmd===0x19)for(let k=0;k<bytes.readUInt32LE(offset+64);k++){
   const section=offset+72+80*k;assert.ok(section+80<=offset+size);
   const length=Number(bytes.readBigUInt64LE(section+40)),start=bytes.readUInt32LE(section+48),type=bytes.readUInt32LE(section+64)&255;
   assert.ok(Number.isSafeInteger(length));
   const contents=[1,12,18].includes(type)?null:hash(bytes.subarray(start,start+length));
   if(contents)assert.ok(start+length<=bytes.length);
   rows.push({definition:bytes.subarray(section,section+80).toString('hex'),contents});
  }
  offset+=size;
 }
 return rows;
}
assert.deepEqual(sections(path.join(a,'core/engine',engineName)),sections(path.join(b,'core/engine',engineName)));
for(const file of [engineName,'manifest.json'])fs.copyFileSync(path.join(b,'core/engine',file),path.join(a,'core/engine',file));
assert.equal(require(path.join(a,'core/runtime/release.cjs')).identity(),require(path.join(b,'core/runtime/release.cjs')).identity());
const entries=walk(a).filter(f=>!['runtime-id','runtime-manifest.json'].includes(path.basename(f))).map(f=>[path.relative(a,f),hash(fs.readFileSync(f))]);
const bytes=Buffer.from(JSON.stringify(Object.fromEntries(entries)));fs.writeFileSync(path.join(a,'runtime-manifest.json'),bytes);fs.writeFileSync(path.join(a,'runtime-id'),hash(bytes));
cp.execFileSync('/usr/bin/codesign',['--force','--sign','-','--timestamp=none',candidate],{stdio:'pipe'});
cp.execFileSync('/usr/bin/codesign',['--verify','--deep','--strict',candidate],{stdio:'pipe'});
console.log(JSON.stringify({uiOnly:true,coreBytesAndIdentityPreserved:true,codeSectionsMatch:true,referenceUntouched:true}));
