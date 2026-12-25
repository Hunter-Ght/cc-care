'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const launch=require('../runtime/desktop-launch.cjs');
const input={env:'fixture',code:'/fixture/code',project:'/fixture/project'};
test('desktop distinguishes service startup without status from a completed but failed route check',async()=>{
 let opened=false,started=0;
 await assert.rejects(launch.open(input,{prepare:()=>({c:{name:'fixture'}}),status:async()=>{throw Error('not listening');},start:()=>{started++;return {loaded:true};},sleep:async()=>{},open:()=>{opened=true;return 0;}}),/startup has no status response/);
 assert.equal(started,1);assert.equal(opened,false);
 await assert.rejects(launch.ready('fixture',{prepare:()=>({c:{name:'fixture'}}),status:async()=>({state:'blocked',expiresAt:0,reason:'Validation failed: Exit probe timeout'}),sleep:async()=>{}}),/Latest validation: Validation failed: Exit probe timeout/);
});
test('desktop preserves a service load failure and never opens the editor on bootstrap acknowledgment alone',async()=>{
 let opened=false;
 await assert.rejects(launch.open(input,{prepare:()=>({c:{name:'fixture'}}),status:async()=>{throw Error('not listening');},start:()=>{throw Error('Guard service could not be loaded by launchd');},sleep:async()=>{},open:()=>{opened=true;return 0;}}),/could not be loaded by launchd/);
 assert.equal(opened,false);
});
test('expired private source is explained before status polling or KeepAlive startup, without renewal',async()=>{
 let started=0,polled=0;const c={name:'fixture',engine:{expiresAt:1}};
 await assert.rejects(launch.ready('fixture',{prepare:()=>({c}),assertSource:value=>{assert.equal(value,c);throw Error('节点来源已超过核对期限，请查看来源更新');},status:async()=>{polled++;throw Error('offline');},start:()=>started++,sleep:async()=>{}}),/节点来源已超过核对期限/);
 assert.equal(started,0);assert.equal(polled,0);assert.equal(c.engine.expiresAt,1);
});
test('source preflight failure never opens a VSCode window or falls back to another environment',async()=>{
 let opened=false;await assert.rejects(launch.open(input,{prepare:()=>({c:{name:'fixture',engine:{}}}),assertSource:()=>{throw Error('source changed');},open:()=>{opened=true;return 0;}}),/source changed/);assert.equal(opened,false);
});
