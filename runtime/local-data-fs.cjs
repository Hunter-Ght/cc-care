'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const cfg=require('./config.cjs');
const MAX_BYTES=2*1024**3,MAX_ENTRIES=60000;
const ARCHIVE_LIMITS=Object.freeze({maxBytes:20*MAX_BYTES+20*MAX_ENTRIES*28+32*1024**2+1024**2,maxEntries:20*MAX_ENTRIES+3});
// Recovery may retain both old and replacement trees for up to 20 targets.
const WORK_LIMITS=Object.freeze({maxBytes:40*MAX_BYTES,maxEntries:40*MAX_ENTRIES+1});
function safe(file,{linkedLeaf=false}={}) {
 const home=cfg.home(),rel=path.relative(home,file);
 if(rel.startsWith('..')||path.isAbsolute(rel))throw Error('Local data path is outside CAC');
 let p=home;
 const parts=['',...rel.split(path.sep).filter(Boolean)];
 for(let i=0;i<parts.length;i++){const part=parts[i];
  if(part)p=path.join(p,part);
  let s;try{s=fs.lstatSync(p);}catch(e){if(e.code==='ENOENT')continue;throw e;}
  if(s.isSymbolicLink()||(!s.isFile()&&!s.isDirectory())||s.uid!==require('./platform/posix.cjs').uid()||s.isFile()&&s.nlink!==1&&!(linkedLeaf&&i===parts.length-1))throw Error('Unsafe local data file: links, special files or foreign ownership are not supported');
 }
}
function mkdir(p){safe(p);fs.mkdirSync(p,{recursive:true,mode:0o700});fs.chmodSync(p,0o700);}
function hashFile(file,{linkedLeaf=false}={}) {
 safe(file,{linkedLeaf});const h=crypto.createHash('sha256'),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),b=Buffer.alloc(256*1024);
 try{let n;while((n=fs.readSync(fd,b,0,b.length,null)))h.update(b.subarray(0,n));}finally{fs.closeSync(fd);}return h.digest('hex');
}
function tree(root,limits={}) {
 return walkTree(root,limits,true);
}
// Display-only sizes are never usable as a mutation fingerprint.
function measure(root,limits={}) {
 const {digest,...result}=walkTree(root,limits,false);return {...result,present:digest!==null};
}
function walkTree(root,limits,hashContents) {
 const maxBytes=limits.maxBytes??MAX_BYTES,maxEntries=limits.maxEntries??MAX_ENTRIES;
 if(!Number.isSafeInteger(maxBytes)||maxBytes<0||!Number.isSafeInteger(maxEntries)||maxEntries<1)throw Error('Invalid local data traversal limits');
 safe(root);if(!fs.existsSync(root))return {digest:null,entries:[],bytes:0,files:0};
 const entries=[];let bytes=0,files=0;const dev=fs.lstatSync(root).dev,links=new Map();
 // Claude Code FileHistory hard-links backups between sessions. A file with several
 // names is accepted only when all of them are inside this traversed tree.
 function walk(p,rel){safe(p,{linkedLeaf:true});const s=fs.lstatSync(p);if(s.dev!==dev)throw Error('Mounted directories are not supported in local data');
  const mode=require('./platform/posix.cjs').mode(s)&0o777;if(require('./platform/posix.cjs').mode(s)&0o7000)throw Error('Unsafe local data mode');
  if(s.isDirectory()){entries.push({path:rel,type:'dir',mode});for(const n of fs.readdirSync(p).sort())walk(path.join(p,n),rel?rel+'/'+n:n);}
  else {if(s.nlink>1){const k=s.dev+':'+s.ino,seen=links.get(k)||{nlink:s.nlink,names:new Set(),file:p};seen.names.add(rel);links.set(k,seen);}
   bytes+=s.size;files++;if(bytes>maxBytes)throw Error('Local data exceeds the bounded byte limit');entries.push({path:rel,type:'file',mode,size:s.size,...(hashContents?{hash:hashFile(p,{linkedLeaf:true})}:{})});}
  if(!hashContents && entries.length%250===0 && process.env.CAC_DATA_PROGRESS==='1')process.stderr.write(JSON.stringify({type:'data-progress',entries:entries.length})+'\n');
  if(entries.length>maxEntries)throw Error('Local data has too many entries');
 }walk(root,'');
 for(const seen of links.values()){let now;try{now=fs.lstatSync(seen.file).nlink;}catch{now=-1;}if(seen.names.size!==seen.nlink||now!==seen.nlink)throw Error('Unsafe local data file: hard links outside the selected data are not supported');}
 return {digest:cfg.hash(JSON.stringify(entries)),entries,bytes,files};
}
function remove(p,limits){safe(p);if(fs.existsSync(p)){tree(p,limits);fs.rmSync(p,{recursive:true});}}
function same(p,digest,limits){if(tree(p,limits).digest!==digest)throw Error('Local data changed since preview; preview again');}
function syncDir(dir){if(process.platform==='win32')return;let fd;try{fd=fs.openSync(dir,fs.constants.O_RDONLY);fs.fsyncSync(fd);}catch(e){if(!['EINVAL','EPERM','EBADF','EISDIR','ENOSYS'].includes(e?.code))throw e;}finally{if(fd!==undefined){try{fs.closeSync(fd);}catch{}}}}
function rename(from,to){safe(from);safe(to);fs.renameSync(from,to);syncDir(path.dirname(from));if(path.dirname(from)!==path.dirname(to))syncDir(path.dirname(to));}
function unlink(file){safe(file);fs.unlinkSync(file);syncDir(path.dirname(file));}
function write(file,value){
 safe(file);mkdir(path.dirname(file));const temp=file+'.'+process.pid+'.'+crypto.randomBytes(8).toString('hex')+'.tmp';
 const fd=fs.openSync(temp,'wx',0o600);
 try{fs.writeFileSync(fd,JSON.stringify(value,null,2)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 try{rename(temp,file);}finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
}
module.exports={safe,mkdir,hashFile,tree,measure,remove,same,write,rename,unlink,syncDir,MAX_BYTES,MAX_ENTRIES,ARCHIVE_LIMITS,WORK_LIMITS};
