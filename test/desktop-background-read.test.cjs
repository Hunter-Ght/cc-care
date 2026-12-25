'use strict';
// The App's background reads (Controller.readInBackground) are called with
// ["desktop", action, ...] like run(), but desktop.cjs takes the action first.
// From 0.34.2 to 0.36.20 the "desktop" word was passed through, so every
// background read failed with "Unsupported desktop operation" and the UI only
// said "check your network" (for example: 检查官方新版本 never found a release).
// There is no Swift test target; this checks the contract between the two sides.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {main}=require('../runtime/desktop.cjs');
const root=path.join(__dirname,'..'),macos=path.join(root,'macos');
const swift=fs.readdirSync(macos).filter(f=>f.endsWith('.swift')).map(f=>fs.readFileSync(path.join(macos,f),'utf8')).join('\n');
const desktop=fs.readFileSync(path.join(root,'runtime','desktop.cjs'),'utf8');

test('readInBackground drops the leading "desktop" before calling desktop.cjs',()=>{
 const body=swift.slice(swift.indexOf('func readInBackground('),swift.indexOf('func acceptLiveStatus('));
 assert.ok(body.length>0,'readInBackground not found');
 assert.match(body,/let coreArgs=args\.first=="desktop" \? Array\(args\.dropFirst\(\)\):args/);
 assert.match(body,/desktop\.cjs"\)\.path\]\+coreArgs/);
 assert.doesNotMatch(body,/desktop\.cjs"\)\.path\]\+args\b/);
});

test('every background read names an action desktop.cjs handles',()=>{
 const actions=[...swift.matchAll(/readInBackground\(\["desktop","([a-z0-9-]+)"/g)].map(m=>m[1]);
 assert.ok(actions.includes('program-review-check'),'the version check must stay a background read');
 for(const action of actions)assert.ok(desktop.includes(`action==='${action}'`),`desktop.cjs does not handle ${action}`);
});

test('desktop.cjs refuses the old argument shape',async()=>{
 await assert.rejects(main('desktop','program-review-check'),/Unsupported desktop operation/);
});
