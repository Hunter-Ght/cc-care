'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),vm=require('node:vm');
const root=path.resolve(__dirname,'..'),regionFile=path.join(root,'runtime/region.cjs'),clean={PATH:'/usr/bin:/bin:/usr/sbin:/sbin',TZ:'UTC',LANG:'C',LC_ALL:'C'};
const format=/^proc-start:[1-9][0-9]*:(?:0|[1-9][0-9]{0,5})$/;
test('native process birth remains readable under controller and network denial sandboxes',{skip:process.platform!=='darwin'},()=>{
 const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'cccare-process-identity-'))),runtime=path.join(dir,'runtime'),helper=path.join(runtime,'native/process-identity');
 try {
  fs.cpSync(path.join(root,'runtime'),runtime,{recursive:true});
  cp.execFileSync('/usr/bin/xcrun',['clang','-O2','-Wall','-Wextra','-Werror',path.join(runtime,'native/process-identity.c'),'-o',helper],{stdio:'pipe'});
  cp.execFileSync('/usr/bin/codesign',['--force','--sign','-','--timestamp=none',helper],{stdio:'pipe'});
  const stat=fs.statSync(helper);assert.equal(stat.mode&0o6000,0);
  const expected=cp.execFileSync(helper,[String(process.pid)],{env:clean,encoding:'utf8'}).trim();assert.match(expected,format);
  const executable=cp.execFileSync(helper,['--executable',String(process.pid)],{env:clean,encoding:'utf8'}).trim();
  assert.equal(executable,fs.realpathSync(process.execPath));
  const policy=require('../runtime/controller-sandbox.cjs').policy({controller:{url:'http://127.0.0.1:59999'}});
  for(const sandbox of [policy,'(version 1) (allow default) (deny network*)',policy+'\n(deny network*)']) {
   const result=cp.spawnSync('/usr/bin/sandbox-exec',['-p',sandbox,helper,String(process.pid)],{env:clean,encoding:'utf8',timeout:5000});
   assert.equal(result.status,0,result.stderr);assert.equal(result.stdout.trim(),expected);assert.equal(result.stderr,'');
   const script=`process.stdout.write(require(${JSON.stringify(path.join(runtime,'region.cjs'))}).birth(${process.pid})||'')`;
   const regionResult=cp.spawnSync('/usr/bin/sandbox-exec',['-p',sandbox,process.execPath,'-e',script],{env:clean,encoding:'utf8',timeout:5000});
   assert.equal(regionResult.status,0,regionResult.stderr);assert.equal(regionResult.stdout,expected);
  }
  for(const args of [[],['0'],['-1'],['01'],['1x'],['1','2'],['2147483648'],['999999999999999999999999999999'],['2147483647']]) {
   const result=cp.spawnSync(helper,args,{env:clean,encoding:'utf8',timeout:5000});assert.notEqual(result.status,0);assert.equal(result.stdout,'');assert.equal(result.stderr,'');
  }
  const privacy=require(path.join(runtime,'privacy.cjs')),before=privacy.hookHash();fs.appendFileSync(helper,'fixture-binary-hash-drift');assert.notEqual(privacy.hookHash(),before);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('native sysctl start instant matches libproc under sandboxes when proc_pidinfo is denied',{skip:process.platform!=='darwin'},()=>{
 const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'cccare-process-sysctl-')));
 try{
  const source=path.join(root,'runtime/native/process-identity.c'),normal=path.join(dir,'normal'),fallback=path.join(dir,'fallback'),fixture=path.join(dir,'fallback.c');
  fs.writeFileSync(fixture,`#define proc_pidinfo denied_pidinfo\n#include ${JSON.stringify(source)}\nint denied_pidinfo(int pid, int flavor, uint64_t arg, void *buffer, int size) {(void)pid;(void)flavor;(void)arg;(void)buffer;(void)size;errno=EPERM;return 0;}\n`);
  for(const [input,output]of [[source,normal],[fixture,fallback]]){
   cp.execFileSync('/usr/bin/xcrun',['clang','-O2','-Wall','-Wextra','-Werror',input,'-o',output],{stdio:'pipe'});
   cp.execFileSync('/usr/bin/codesign',['--force','--sign','-','--timestamp=none',output],{stdio:'pipe'});
  }
  const pid=String(process.pid),expected=cp.execFileSync(normal,[pid],{encoding:'utf8',env:clean});assert.match(expected.trim(),format);
  assert.equal(cp.execFileSync(fallback,[pid],{encoding:'utf8',env:clean}),expected);
  const policy=require('../runtime/controller-sandbox.cjs').policy({controller:{url:'http://127.0.0.1:59999'}});
  for(const sandbox of [policy,'(version 1) (allow default) (deny network*)',policy+'\n(deny network*)']){
   const result=cp.spawnSync('/usr/bin/sandbox-exec',['-p',sandbox,fallback,pid],{env:clean,encoding:'utf8',timeout:5000});
   assert.equal(result.status,0,result.stderr);assert.equal(result.stdout,expected);assert.equal(result.stderr,'');
  }
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('native fallback rejects denial, partial records, wrong PID and invalid start instants',{skip:process.platform!=='darwin'},()=>{
 const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'cccare-process-native-validation-')));
 try{
  const source=path.join(root,'runtime/native/process-identity.c'),fixture=path.join(dir,'fixture.c'),helper=path.join(dir,'helper');
  fs.writeFileSync(fixture,`#define proc_pidinfo fixture_pidinfo\n#define sysctl fixture_sysctl\n#include ${JSON.stringify(source)}
int fixture_pidinfo(int pid,int flavor,uint64_t arg,void *buffer,int size){
 (void)flavor;(void)arg;(void)size;
 if(pid==111){struct proc_bsdinfo *p=buffer;memset(p,0,sizeof(*p));p->pbi_pid=pid;p->pbi_start_tvsec=123;p->pbi_start_tvusec=456;return sizeof(*p);}
 errno=EPERM;return 0;
}
int fixture_sysctl(int *mib,u_int count,void *buffer,size_t *size,void *newValue,size_t newSize){
 if(count!=4||mib[0]!=CTL_KERN||mib[1]!=KERN_PROC||mib[2]!=KERN_PROC_PID||newValue!=NULL||newSize!=0)abort();
 int pid=mib[3];if(pid==111)abort();if(pid==113){errno=EPERM;return -1;}
 struct kinfo_proc *p=buffer;memset(p,0,sizeof(*p));p->kp_proc.p_pid=pid;p->kp_proc.p_starttime.tv_sec=123;p->kp_proc.p_starttime.tv_usec=456;
 if(pid==114)*size=0;if(pid==115)p->kp_proc.p_pid=1;if(pid==116)p->kp_proc.p_starttime.tv_sec=0;
 if(pid==117)p->kp_proc.p_starttime.tv_usec=-1;if(pid==118)p->kp_proc.p_starttime.tv_usec=1000000;
 return 0;
}\n`);
  cp.execFileSync('/usr/bin/xcrun',['clang','-O2','-Wall','-Wextra','-Werror',fixture,'-o',helper],{stdio:'pipe'});
  for(const pid of [111,112])assert.equal(cp.execFileSync(helper,[String(pid)],{encoding:'utf8'}),'proc-start:123:456\n');
  for(const pid of [113,114,115,116,117,118]){
   const result=cp.spawnSync(helper,[String(pid)],{encoding:'utf8',timeout:5000});assert.equal(result.status,1);assert.equal(result.stdout,'');assert.equal(result.stderr,'');
  }
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
function mockedBirth({output='proc-start:1700000000:123456',fail=false,bun=false,exists=true}={}) {
 const calls=[],module={exports:{}},directory='/synthetic-runtime';
 const fakeFs={...fs,existsSync:file=>file===path.join(directory,'native/process-identity')?exists:fs.existsSync(file),lstatSync:file=>file===path.join(directory,'native/process-identity')?{isFile:()=>true,isSymbolicLink:()=>false,mode:0o100700}:fs.lstatSync(file)};
 const native=(file,args,options)=>{calls.push({file,args,options});if(fail)throw Error('fixture failure');return output;};
 const fakeRequire=name=>name==='node:fs'?fakeFs:name==='node:child_process'?{...cp,execFileSync:native}:name.startsWith('./')?require(path.join(root,'runtime',name)):require(name);
 const context={module,exports:module.exports,require:fakeRequire,__dirname:directory,process,Buffer,URL,Intl};
 if(bun)context.Bun={spawnSync(argv,options){calls.push({file:argv[0],args:argv.slice(1),options});return {exitCode:fail?1:0,stdout:Buffer.from(output)};}};
 vm.runInNewContext(fs.readFileSync(regionFile,'utf8'),context,{filename:regionFile});
 return {birth:module.exports.birth,calls};
}
test('native helper failures and malformed results never fall back to ps',()=>{
 for(const input of [{fail:true},{fail:true,bun:true},{output:'not-a-process'},{output:'proc-start:1:1000000'},{output:'proc-start:1:0001'},{output:'proc-start:0:1'},{output:'proc-start:1:1\nextra'}]) {
  const fixture=mockedBirth(input);assert.equal(fixture.birth(123),null);assert.equal(fixture.calls.length,1);assert.equal(fixture.calls[0].file,'/synthetic-runtime/native/process-identity');
 }
});
test('native helper receives only validated PID and a clean UTC environment in Node and Bun',()=>{
 for(const bun of [false,true]) {
  const fixture=mockedBirth({bun});assert.equal(fixture.birth(123),'proc-start:1700000000:123456');
  assert.deepEqual(Array.from(fixture.calls[0].args),['123']);assert.deepEqual(JSON.parse(JSON.stringify(fixture.calls[0].options.env)),clean);
  for(const invalid of [0,-1,1.5,'123',null,Infinity,2147483648])assert.equal(fixture.birth(invalid),null);
  assert.equal(fixture.calls.length,1);
 }
 const development=mockedBirth({exists:false,output:'fixed legacy UTC timestamp'});assert.equal(development.birth(123),'fixed legacy UTC timestamp');assert.equal(development.calls[0].file,'/bin/ps');
});
