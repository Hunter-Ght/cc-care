'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const cfg=require('../runtime/config.cjs'),envs=require('../runtime/environments.cjs');
const fp=require('../runtime/browser-fingerprint.cjs'),browser=require('../runtime/browser.cjs');
const checks=require('../runtime/browser-check.cjs');
function isolate(t){
  const old=process.env.CAC_HOME;
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'cc-browser-policy-'));
  process.env.CAC_HOME=temp;
  t.after(()=>{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(temp,{recursive:true,force:true});});
}
const options={expectedNode:'fixture',expectedCountry:'US',browser:{engine:'firefox',binary:process.execPath}};
test('desktop drafts and first-run profiles save standard, while legacy imports keep enhanced without writes',t=>{
  isolate(t);
  const draft=envs.create({label:'独立'}),c={name:draft.environment};
  assert.equal(fp.read(c).mode,'natural');
  assert.equal(fs.existsSync(path.join(browser.base(c),'profile')),false);
  const work=cfg.create('work',options);
  assert.equal(fp.read(work).mode,'natural');
  assert.equal(fs.statSync(fp.file(work)).mode&0o777,0o600);
  fs.mkdirSync(cfg.envDir('old'),{mode:0o700});
  fs.writeFileSync(path.join(cfg.envDir('old'),'uuid'),'existing');
  const old=cfg.create('old',{...options,guardPort:18100,upstream:'http://127.0.0.1:18101'});
  assert.equal(fp.read(old).mode,'strict');
  assert.equal(fs.existsSync(fp.file(old)),false);
  fp.apply(work,fp.plan(work,'strict').id);
  assert.equal(fp.read(work).mode,'strict');
  assert.equal(fp.read(c).mode,'natural');
});
test('profile storage check rejects shared paths without reading site data',t=>{
  isolate(t);
  const c=cfg.create('work',options),dir=browser.prepare(c);
  assert.equal(browser.profileStorage(c),true);
  fs.symlinkSync(os.tmpdir(),path.join(dir,'storage'));
  assert.equal(browser.profileStorage(c),false);
  fs.unlinkSync(path.join(dir,'storage'));
  cfg.writeJSON(path.join(browser.base(c),'owner.json'),{schema:1,name:'other',profile:dir});
  assert.equal(browser.profileStorage(c),false);
});
test('render comparisons are opt-in and accept only booleans or unknown, never samples or digests',()=>{
  assert.doesNotMatch(checks.pageHTML('n'),/getImageData|OfflineAudioContext/);
  const sample={schema:4,timezone:'UTC',utcOffsetMinutes:0,languages:['en-US'],browser:'Firefox',browserMajor:160,platform:'Mac',screen:{widthBucket:1200,heightBucket:800},hardwareConcurrency:8,canvasAvailable:true,webRTCAvailable:false,geolocationAPI:false,geolocationPermission:'denied',intlLocale:'en-US',workerTimezone:'UTC',workerLanguages:['en-US'],workerLocale:'en-US',workerUTCOffsetMinutes:0,fontsVisible:[],canvasConsistent:null,audioConsistent:false};
  assert.deepEqual(checks.report(sample).observations,sample);
  for(const bad of [{digest:'123'},{canvasConsistent:0},{audioConsistent:[1,2]},{fontsVisible:['private']}])assert.throws(()=>checks.normalize({...sample,...bad}));
});
