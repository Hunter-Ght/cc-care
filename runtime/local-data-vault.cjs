'use strict';
// Independent implementation. Only locally owned, explicitly selected CAC trees enter this vault.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const cfg=require('./config.cjs'),io=require('./local-data-fs.cjs');
const base=c=>path.join(cfg.envDir(c.name),'local-data');
const validID=id=>{if(!/^\d{13}-[a-f0-9]{16}$/.test(id||''))throw Error('Invalid local data record');return id;};
const newID=()=>Date.now()+'-'+crypto.randomBytes(8).toString('hex');
function key(c,create=false){const f=path.join(base(c),'vault.key');io.safe(f);if(!fs.existsSync(f)&&create){io.mkdir(base(c));fs.writeFileSync(f,crypto.randomBytes(32),{flag:'wx',mode:0o600});}const s=fs.statSync(f);if((require('./platform/posix.cjs').mode(s)&0o077)||s.size!==32)throw Error('Local vault key is missing or permissions are unsafe');return fs.readFileSync(f);}
function writeAll(fd,bytes){for(let offset=0;offset<bytes.length;){const n=fs.writeSync(fd,bytes,offset,bytes.length-offset);if(!n)throw Error('Cannot write local data backup');offset+=n;}}
const aad=(id,part)=>Buffer.from('CAC-local-data-v1:'+id+':'+part);
function encrypt(source,file,k,id,part,bytes) {
 io.safe(file);const nonce=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',k,nonce);cipher.setAAD(aad(id,part));
 const out=fs.openSync(file,'wx',0o600);let input;
 try{writeAll(out,nonce);if(source){input=fs.openSync(source,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);const b=Buffer.alloc(256*1024);let n;while((n=fs.readSync(input,b,0,b.length,null)))writeAll(out,cipher.update(b.subarray(0,n)));}else writeAll(out,cipher.update(bytes));writeAll(out,cipher.final());writeAll(out,cipher.getAuthTag());fs.fsyncSync(out);}finally{if(input!==undefined)fs.closeSync(input);fs.closeSync(out);}
}
function decrypt(file,k,id,part,dest,capture=false) {
 io.safe(file);const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),s=fs.fstatSync(fd);if(s.size<28||s.size>io.MAX_BYTES+28){fs.closeSync(fd);throw Error('Invalid encrypted local data');}
 let out;const chunks=[];const h=crypto.createHash('sha256');let size=0;
 try{const nonce=Buffer.alloc(12),tag=Buffer.alloc(16);fs.readSync(fd,nonce,0,12,0);fs.readSync(fd,tag,0,16,s.size-16);const d=crypto.createDecipheriv('aes-256-gcm',k,nonce);d.setAAD(aad(id,part));d.setAuthTag(tag);
  if(dest){io.safe(dest);out=fs.openSync(dest,'wx',0o600);}else if(capture&&s.size>32*1024**2)throw Error('Local data manifest too large');
  function take(b){h.update(b);size+=b.length;if(out!==undefined)writeAll(out,b);else if(capture)chunks.push(b);}
  const b=Buffer.alloc(256*1024);for(let pos=12;pos<s.size-16;){const n=fs.readSync(fd,b,0,Math.min(b.length,s.size-16-pos),pos);if(!n)throw Error('Truncated encrypted local data');take(d.update(b.subarray(0,n)));pos+=n;}take(d.final());if(out!==undefined)fs.fsyncSync(out);
  return {size,hash:h.digest('hex'),bytes:capture?Buffer.concat(chunks):undefined};
 }finally{fs.closeSync(fd);if(out!==undefined)fs.closeSync(out);}
}
function create(c,targets,kind,options={}) {
 const id=newID(),dir=path.join(base(c),'backups',id),k=key(c,true);io.mkdir(dir);
 const manifest={schema:1,id,environment:c.name,kind,createdAt:new Date().toISOString(),targets:[]};
 try {let index=0;
  for(const t of targets){const before=io.tree(t.absolute);const entries=[];for(const e of before.entries){const row={...e};if(e.type==='file'){row.blob=String(index++);encrypt(path.join(t.absolute,e.path),path.join(dir,row.blob),k,id,row.blob);}entries.push(row);}io.same(t.absolute,before.digest);manifest.targets.push({rel:t.rel,label:t.label,digest:before.digest,bytes:before.bytes,files:before.files,entries});}
  encrypt(null,path.join(dir,'manifest'),k,id,'manifest',Buffer.from(JSON.stringify(manifest)));
  // Verify authentication and every file hash before publishing a usable backup.
  verify(c,id);
  io.write(path.join(dir,'record.json'),{id,kind,automatic:options.automatic===true,createdAt:manifest.createdAt,files:manifest.targets.reduce((a,t)=>a+t.files,0),bytes:manifest.targets.reduce((a,t)=>a+t.bytes,0),state:'verified'});
  return manifest;
 }catch(e){io.remove(dir,io.ARCHIVE_LIMITS);throw e;}
}
function read(c,id){validID(id);const dir=path.join(base(c),'backups',id);io.safe(dir);const value=JSON.parse(decrypt(path.join(dir,'manifest'),key(c),id,'manifest',undefined,true).bytes);if(value.schema!==1||value.environment!==c.name||value.id!==id||!Array.isArray(value.targets)||value.targets.length>20)throw Error('Invalid local data manifest');return value;}
function verify(c,id,given){const m=given||read(c,id),k=key(c),dir=path.join(base(c),'backups',validID(id));
 const rels=new Set();for(const t of m.targets){if(typeof t.rel!=='string'||rels.has(t.rel)||!Array.isArray(t.entries)||t.entries.length>io.MAX_ENTRIES)throw Error('Invalid local data targets');rels.add(t.rel);
  const names=new Set();let bytes=0;const clean=[];
  for(const e of t.entries){if(typeof e.path!=='string'||e.path.includes('\\')||e.path.includes('\0')||e.path.split('/').some(n=>n==='..'||n==='.')||path.isAbsolute(e.path)||names.has(e.path)||!['file','dir'].includes(e.type)||!Number.isInteger(e.mode)||e.mode<0||e.mode>0o777)throw Error('Unsafe local data archive entry');names.add(e.path);
   if(e.path&&!names.has(path.posix.dirname(e.path)==='.'?'':path.posix.dirname(e.path)))throw Error('Invalid archive hierarchy');
   const row={path:e.path,type:e.type,mode:e.mode};if(e.type==='file'){if(!/^\d{1,8}$/.test(e.blob))throw Error('Invalid archive blob');const actual=decrypt(path.join(dir,e.blob),k,id,e.blob);if(actual.size!==e.size||actual.hash!==e.hash)throw Error('Local data backup verification failed');bytes+=e.size;if(bytes>io.MAX_BYTES)throw Error('Local data backup too large');Object.assign(row,{size:e.size,hash:e.hash});}clean.push(row);
  }
  if((clean.length?cfg.hash(JSON.stringify(clean)):null)!==t.digest)throw Error('Local data manifest hash mismatch');
 }return m;
}
function extract(c,id,t,dest){const k=key(c),dir=path.join(base(c),'backups',validID(id));if(t.digest===null)return;
 for(const e of t.entries){const p=path.join(dest,e.path);if(e.type==='dir')io.mkdir(p);else{const actual=decrypt(path.join(dir,e.blob),k,id,e.blob,p);if(actual.hash!==e.hash||actual.size!==e.size)throw Error('Backup changed while restoring');fs.chmodSync(p,e.mode);}}
 for(const e of [...t.entries].reverse())if(e.type==='dir')fs.chmodSync(path.join(dest,e.path),e.mode);
 io.same(dest,t.digest);
}
module.exports={base,validID,newID,create,read,verify,extract};
