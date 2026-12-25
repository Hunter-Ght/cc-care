'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const gi=require('../runtime/guest-identity.cjs');
test('embedded catalog loads with computer and motherboard prefixes',()=>{
 const c=gi.loadCatalog();assert.ok(c.computers.length>500);assert.ok(c.motherboards.length>20);
});
test('catalog parser refuses malformed rows, vendors and duplicates',()=>{
 const head='kind,vendor,model,prefix\n';
 assert.throws(()=>gi.loadCatalog('bad\n'),/header/);
 assert.throws(()=>gi.loadCatalog(head+'desktop,Acme,X,X1\nmotherboard,ASRock,B,B1\n'),/vendor/);
 assert.throws(()=>gi.loadCatalog(head+'desktop,Dell,X,x1\nmotherboard,ASRock,B,B1\n'),/prefix/);
 assert.throws(()=>gi.loadCatalog(head+'desktop,Dell,X,X1\ndesktop,Dell,X,X2\nmotherboard,ASRock,B,B1\n'),/Duplicate/);
 assert.deepEqual(gi._testing.parseCSV('desktop,Dell,"OptiPlex ""7010""",OPT7010'),['desktop','Dell','OptiPlex "7010"','OPT7010']);
});
test('generated identities are natural, portable and carry no product prefix',()=>{
 const seen=new Set(),users=new Set();
 for(let i=0;i<500;i++){const v=gi.validate(gi.create());seen.add(v.hostname);users.add(v.username);
  assert.match(v.hostname,gi.HOSTNAME);assert.ok(v.hostname.length<=15);assert.doesNotMatch(v.hostname,/^(?:cac|cc|cage|lima|claude)-/i);
  assert.match(v.username,gi.USERNAME);assert.equal(gi.validateUsername(v.username),true);assert.notEqual(v.username,'claude');
  const first=parseInt(v.mac.slice(0,2),16);assert.equal(first&1,0);assert.equal(first&2,2);
  assert.equal(v.machineId[12],'4');}
 assert.ok(seen.size>490);assert.ok(users.size>200);
});
test('injected randomness is deterministic',()=>{
 const seeded=()=>{let n=0;return k=>crypto.createHash('sha256').update('seed'+(n++)).digest().subarray(0,k);};
 assert.deepEqual(gi.create(seeded()),gi.create(seeded()));
});
test('validation refuses records that are not locally administered or are malformed',()=>{
 const ok={hostname:'DESKTOP-AB12CD3',mac:'02:00:00:00:00:01',machineId:'0123456789abcdef0123456789abcdef',username:'alex73'};
 assert.equal(gi.validate(ok),ok);
 for(const bad of [{...ok,mac:'00:11:22:33:44:55'},{...ok,hostname:'-bad'},{...ok,hostname:'a'.repeat(16)},{...ok,machineId:'0'.repeat(32)},{...ok,machineId:'XYZ'},{...ok,username:'claude'},{...ok,username:'root'},{...ok,username:'Admin'},{...ok,username:'1abc'},{...ok,username:''},null])assert.throws(()=>gi.validate(bad),/容器设备身份记录无效/);
});
