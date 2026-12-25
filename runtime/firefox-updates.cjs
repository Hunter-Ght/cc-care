'use strict';
// Automatic updates of the dedicated Firefox.
//
// An update replaces the browser program, which CC Care must treat as a changed
// program (the protection pauses until the user recovers it), and the swap of
// Firefox.app can be refused by macOS App Management because the dedicated browser
// is started by CC Care.
//
// Where Firefox keeps the switch (read from Firefox 161's own UpdateUtils.sys.mjs,
// PER_INSTALLATION_PREFS_PLATFORMS = ["win"]): only on Windows is it one file for
// the whole installation (`update-config.json`). On macOS `app.update.auto` and
// `app.update.background.enabled` are ordinary PROFILE preferences whose default is
// true. The first version of this module wrote update-config.json on macOS, which
// Firefox never reads there, so updates kept downloading and staging themselves
// (incident 2026-12-20: 162.0.1 staged 40 seconds after the dedicated browser
// started). The switch therefore lives in the dedicated profile's prefs.js, next to
// the cache preferences, and never in the protected user.js (the deployed Guard
// compares that file byte for byte). A user's everyday Firefox is a different
// profile and is not touched.
//
// Rules:
// - Only the two switches are written, only while the dedicated browser is stopped
//   (Firefox rewrites prefs.js when it exits). Firefox.app, its signature, policies
//   and the update cache are never edited, and no administrator rights are used.
// - Default: off, applied on every browser preparation, unless the user chose to
//   keep updates in CC Care (`choice: allow`, ~/.cac/firefox-updates.json).
// - Turning updates "on" removes our two lines, so Firefox falls back to its own
//   default and to whatever the user sets in Firefox's settings page.
// - An enterprise policy that fixes the setting is reported, never overridden.
// - A staged update that was downloaded earlier is only reported (`pendingUpdate`).
//   Firefox still applies it at its next start; auto-update off only stops new ones.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process');
const cfg=require('./config.cjs');
const AUTO='app.update.auto',BACKGROUND='app.update.background.enabled';
const OUR_LINE=/^\s*user_pref\(\s*"app\.update\.(?:auto|background\.enabled)"\s*,/;
const READ_LINE=/^\s*user_pref\(\s*("app\.update\.(?:auto|background\.enabled)")\s*,\s*(true|false)\s*\);\s*$/;
const SAFE_PATH='/usr/bin:/bin:/usr/sbin:/sbin';
const MAX_PREFS=4*1024*1024;

function bundle(binary){
 const m=typeof binary==='string'&&!/[\0\r\n]/.test(binary)?/^(\/[^/][^\0]*?\.app)\/Contents\/MacOS\/[^/]+$/.exec(binary):null;
 if(!m)throw Object.assign(Error('无法从 Firefox 程序路径确认它的安装位置'),{code:'CC_FIREFOX_PATH'});
 return m[1];
}
// UpdRootD on macOS is ~/Library/Caches/Mozilla/updates/<install path without .app>.
// Only /Applications is verified; it is used to look at a staged update, nothing else.
function updateRoot(binary,deps={}){
 const app=bundle(binary),home=deps.home||os.homedir();
 if(path.dirname(app)!=='/Applications')throw Object.assign(Error('Firefox 不在“应用程序”文件夹中，无法确认它的更新缓存位置'),{code:'CC_FIREFOX_LOCATION'});
 return path.join(home,'Library','Caches','Mozilla','updates','Applications',path.basename(app,'.app'));
}
const preferenceFile=deps=>path.join((deps&&deps.cacHome)||cfg.home(),'firefox-updates.json');
const profileDir=(c,deps)=>(deps&&deps.profile)||path.join(require('./browser.cjs').base(c),'profile');

function readPreference(deps){
 try{const v=JSON.parse(fs.readFileSync(preferenceFile(deps),'utf8'));return v&&v.schema===1&&['block','allow'].includes(v.choice)?v.choice:null;}catch{return null;}
}
function writePreference(choice,deps){
 const file=preferenceFile(deps);fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
 cfg.atomic(file,JSON.stringify({schema:1,choice,at:new Date().toISOString()})+'\n');
 try{fs.chmodSync(file,0o600);}catch{}
}

// Reads the two switches from prefs.js. A missing file or key means Firefox's default (true).
function readPrefs(profile){
 const file=path.join(profile,'prefs.js');
 let stat;try{stat=fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')return {exists:false,text:'',values:{}};throw e;}
 if(!stat.isFile()||stat.size>MAX_PREFS)return {exists:true,invalid:true,text:'',values:{}};
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let text;
 try{text=fs.readFileSync(fd,'utf8');}finally{fs.closeSync(fd);}
 const values={};
 for(const line of text.split('\n')){const m=READ_LINE.exec(line);if(m)values[JSON.parse(m[1])]=m[2]==='true';}
 return {exists:true,text,values};
}
const effective=(values,key)=>typeof values[key]==='boolean'?values[key]:true;

// Enterprise policy can force these switches; then Firefox ignores the preference.
function policy(app,deps={}){
 if(deps.policy!==undefined)return deps.policy;
 const found={};
 const merge=v=>{if(v&&typeof v==='object'){for(const k of ['DisableAppUpdate','AppAutoUpdate','BackgroundAppUpdate'])if(typeof v[k]==='boolean')found[k]=v[k];}};
 try{merge(JSON.parse(fs.readFileSync(path.join(app,'Contents','Resources','distribution','policies.json'),'utf8')).policies);}catch{}
 for(const file of ['/Library/Managed Preferences/org.mozilla.firefox.plist','/Library/Preferences/org.mozilla.firefox.plist']){
  try{if(!fs.existsSync(file))continue;merge(JSON.parse(cp.execFileSync('/usr/bin/plutil',['-convert','json','-o','-',file],{encoding:'utf8',timeout:3000,env:{PATH:SAFE_PATH},stdio:['ignore','pipe','ignore']})));}catch{}
 }
 return found;
}
function pending(root){
 try{const s=fs.readFileSync(path.join(root,'updates','0','update.status'),'utf8').trim();if(!s)return null;
  let version=null;try{version=fs.readFileSync(path.join(root,'updates','0','update.version'),'utf8').trim()||null;}catch{}
  return {state:s,version};}catch{return null;}
}

// Read-only. `state`: on | off | partial (only one switch off) | locked | unreadable | unsupported.
function status(c,deps={}){
 const choice=readPreference(deps),base={choice,autoUpdate:null,backgroundUpdate:null,pendingUpdate:null,locked:false};
 const binary=c&&c.browser&&c.browser.binary;
 let app=null,root=null;
 try{app=bundle(binary);}catch(e){return {...base,state:'unsupported',code:e.code||'CC_FIREFOX_PATH',reason:e.message};}
 try{root=updateRoot(binary,deps);}catch{}
 const forced=policy(app,deps);
 let profile;try{profile=profileDir(c,deps);}catch(e){return {...base,state:'unsupported',code:'CC_FIREFOX_PROFILE',reason:'无法确认专用浏览器的资料位置'};}
 let read;try{read=readPrefs(profile);}catch(e){return {...base,state:'unreadable',reason:'无法读取专用 Firefox 的偏好文件：'+(e.code||'错误')};}
 if(read.invalid)return {...base,state:'unreadable',reason:'专用 Firefox 的偏好文件异常，CC Care 不会改写它'};
 let auto=effective(read.values,AUTO),background=effective(read.values,BACKGROUND);
 // Not started yet: the default is applied when the browser is first prepared.
 if(!read.exists&&!fs.existsSync(profile)&&choice!=='allow'){auto=false;background=false;}
 const locked=Object.keys(forced).length>0;
 if(locked){
  if(forced.DisableAppUpdate===true){auto=false;background=false;}
  if(typeof forced.AppAutoUpdate==='boolean')auto=forced.AppAutoUpdate;
  if(typeof forced.BackgroundAppUpdate==='boolean')background=forced.BackgroundAppUpdate;
 }
 const state=locked?'locked':(!auto&&!background?'off':auto&&background?'on':'partial');
 return {...base,state,autoUpdate:auto,backgroundUpdate:background,locked,pendingUpdate:root?pending(root):null};
}

// `value === false` writes both switches off; `true` removes our two lines (Firefox default).
function writeSwitches(profile,value){
 const read=readPrefs(profile);
 if(read.invalid)throw Object.assign(Error('专用 Firefox 的偏好文件异常，CC Care 不会改写它'),{code:'CC_FIREFOX_UPDATE_CONFIG'});
 const io=require('./local-data-fs.cjs'),file=path.join(profile,'prefs.js');
 io.safe(file);
 const kept=read.text.split('\n').filter(line=>!OUR_LINE.test(line)).join('\n');
 const wanted=value===false?[AUTO,BACKGROUND].map(k=>`user_pref(${JSON.stringify(k)}, false);`):[];
 const next=kept+(!kept||kept.endsWith('\n')||!wanted.length?'':'\n')+wanted.map(l=>l+'\n').join('');
 if(read.exists&&next===read.text)return {changed:false,file};
 if(!read.exists&&!wanted.length)return {changed:false,file};
 cfg.atomic(file,next);
 return {changed:true,file};
}

// While preparing the dedicated browser (stopped, under its data lease). Never throws
// for an expected condition and never blocks the launch: the result only says what happened.
function applyToProfile(profile,deps={}){
 try{
  if(readPreference(deps)==='allow')return {applied:false,skipped:'user-kept-updates'};
  const r=writeSwitches(profile,false);
  return {applied:r.changed,skipped:r.changed?undefined:'already-off'};
 }catch(e){return {applied:false,code:e.code||'CC_FIREFOX_UPDATE',reason:'没有改动 Firefox 的更新设置：'+e.message};}
}

// User actions and the workflow step: the dedicated browser must be stopped.
function withStoppedBrowser(c,deps,fn){
 if(deps&&deps.profile)return fn();
 const release=require('./data-access.cjs').acquire(c,{shared:true});
 try{require('./browser.cjs').ensureStopped(c);return fn();}finally{release();}
}
function change(c,deps,value,choice){
 const before=status(c,deps);
 if(before.state==='unsupported'||before.state==='unreadable')return {...before,applied:false};
 if(before.locked){
  if(choice==='allow')writePreference('allow',deps);
  return {...before,applied:false,reason:'这台 Mac 的管理策略已经固定了 Firefox 的更新设置，CC Care 不会改动'};
 }
 const profile=profileDir(c,deps);
 withStoppedBrowser(c,deps,()=>{if(fs.existsSync(profile))writeSwitches(profile,value);});
 writePreference(choice,deps);
 return {...status(c,deps),applied:true,previous:before.state};
}
const disable=(c,deps={})=>change(c,deps,false,'block');
const enable=(c,deps={})=>change(c,deps,true,'allow');
// The workflow step after `browser configure`: the profile may not exist yet; then the
// default is applied by the first preparation.
function applyDefault(c,deps={}){
 try{
  const before=status(c,deps);
  if(before.choice==='allow')return {...before,applied:false,skipped:'user-kept-updates'};
  if(before.state==='unsupported'||before.state==='unreadable'||before.locked)return {...before,applied:false};
  const profile=profileDir(c,deps);
  if(!fs.existsSync(profile)){if(before.choice!=='block')writePreference('block',deps);return {...before,applied:false,skipped:'applied-at-first-launch'};}
  if(before.state==='off'){if(before.choice!=='block')writePreference('block',deps);return {...before,applied:false,skipped:'already-off'};}
  withStoppedBrowser(c,deps,()=>writeSwitches(profile,false));writePreference('block',deps);
  return {...status(c,deps),applied:true,previous:before.state};
 }catch(e){return {state:'unreadable',applied:false,code:e.code||'CC_FIREFOX_UPDATE',reason:'没有改动 Firefox 的更新设置：'+e.message};}
}
module.exports={status,disable,enable,applyDefault,applyToProfile,updateRoot,bundle};
