'use strict';
// Copy a directory tree so that identical program bytes share APFS blocks.
// Node 22 does not implement clonefile on macOS (COPYFILE_FICLONE silently
// copies and COPYFILE_FICLONE_FORCE fails with ENOSYS), so the system cp -c
// does the cloning. A clone is an ordinary independent file: its own inode, a
// single link, the same bytes and modes; writing either copy never changes the
// other. Callers keep their own hash/seal checks on the result, so the clone
// is never trusted for content. cp -c cannot drop extended attributes, so the
// quarantine flag (from a downloaded App) is removed afterwards, matching the
// plain copy, which never carried it.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const env={PATH:'/usr/bin:/bin',LC_ALL:'C'};
function plain(source,destination){fs.cpSync(source,destination,{recursive:true});return 'copy';}
function tree(source,destination,deps={}){
 if(!path.isAbsolute(source)||!path.isAbsolute(destination))throw Error('Clone paths must be absolute');
 if(fs.existsSync(destination))throw Error('Clone destination already exists');
 if((deps.platform||process.platform)!=='darwin')return plain(source,destination);
 const run=deps.execFileSync||cp.execFileSync;
 try{
  // -R keeps symlinks as links (like fs.cpSync); no -p: ownership and times are not copied.
  run('/bin/cp',['-cR','--',source,destination],{env,stdio:'ignore',timeout:600000});
  run('/usr/bin/xattr',['-rsd','com.apple.quarantine',destination],{env,stdio:'ignore',timeout:600000});
  return 'clone';
 }catch{
  // A cross-volume or non-APFS destination, or a refused cp: start over with an ordinary copy.
  fs.rmSync(destination,{recursive:true,force:true});
  return plain(source,destination);
 }
}
module.exports={tree};
