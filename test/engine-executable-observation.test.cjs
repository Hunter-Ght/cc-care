'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const cfg=require('../runtime/config.cjs'),engine=require('../runtime/private-engine.cjs');
test('coalesced executable checks reject in-place changes with restored timestamps, replacements, permissions and symlinks',t=>{
 const dir=fs.mkdtempSync('/private/tmp/cc-exe-observation-');t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'engine'),original=Buffer.from('reviewed executable fixture');fs.writeFileSync(file,original,{mode:0o700});const c={engine:{executable:file,executableHash:cfg.hash(original)}};
 engine.assertExecutable(c);engine.assertExecutable(c);
 const before=fs.statSync(file);fs.writeFileSync(file,Buffer.from('unreviewed executable data'));fs.utimesSync(file,before.atime,before.mtime);assert.throws(()=>engine.assertExecutable(c),e=>e.code==='CC_ENGINE_PROGRAM_CHANGED');
 fs.writeFileSync(file,original);engine.assertExecutable(c);
 fs.chmodSync(file,0o777);assert.throws(()=>engine.assertExecutable(c),/权限/);fs.chmodSync(file,0o700);engine.assertExecutable(c);
 fs.renameSync(file,file+'.old');fs.writeFileSync(file,'changed inode',{mode:0o700});assert.throws(()=>engine.assertExecutable(c));
 fs.unlinkSync(file);fs.symlinkSync(file+'.old',file);assert.throws(()=>engine.assertExecutable(c));
});
test('unchanged executable bytes are rehashed after the short coalescing window',async t=>{
 const dir=fs.mkdtempSync('/private/tmp/cc-exe-recheck-');t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'engine'),bytes=Buffer.from('fixed reviewed bytes');fs.writeFileSync(file,bytes,{mode:0o700});const c={engine:{executable:file,executableHash:cfg.hash(bytes)}};
 const original=cfg.hash;let hashes=0;cfg.hash=value=>{hashes++;return original(value);};
 try{engine.assertExecutable(c);engine.assertExecutable(c);assert.equal(hashes,1);await new Promise(r=>setTimeout(r,1100));engine.assertExecutable(c);assert.equal(hashes,2);}finally{cfg.hash=original;}
});
