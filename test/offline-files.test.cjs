'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {baseline,prepared,events,sandbox} = require('../scripts/verify-offline-files.cjs');
test('control needs matching bytes, operation, session and config', () => {
  const data = {operation:'read',contentHash:createHash('sha256').update('fixture\n').digest('hex')};
  const row = {event_name:'tengu_file_operation',device_id:'user',session_id:'sid',
    additional_metadata:Buffer.from(JSON.stringify(data)).toString('base64')};
  const run = rows => baseline(rows,'fixture\n','user','sid');
  run([row]);
  assert.throws(() => run([]));
  for (const patch of [{event_name:'unrelated'},{session_id:'other'},{device_id:'other'},
    {additional_metadata:{...data,operation:'write'}},{additional_metadata:'bad'}]) {
    assert.throws(() => run([{...row,...patch}]));
  }
  assert.throws(() => baseline([row],'fixture','user','sid'));
});
test('both references require actual request preparation and exclude incidental matches', () => {
  const run = (rows,ref) => prepared(rows,'instruction','note',ref);
  const blob = {type:'api-request-blob',message:'instruction note'};
  run([blob],true);
  run([{...blob,message:'instruction'}],false);
  assert.throws(() => run([blob],false));
  assert.throws(() => run([{...blob,type:'attachment'}],true));
  assert.throws(() => run([{...blob,message:'instruction'}],true));
  assert.throws(() => run([],false));
});
test('unexpected or malformed events never count as an empty queue', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'offline-files-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  assert.match(sandbox(root),/\(deny network\*\)/);
  assert.deepEqual(events(root),[]);
  const dir = path.join(root,'telemetry');
  fs.mkdirSync(dir);
  const file = path.join(dir,'1p_failed_events.test.json');
  fs.writeFileSync(file,'broken');
  assert.throws(() => events(root));
  fs.writeFileSync(file,'{"event_data":{"event_name":"sample"}}\n');
  assert.equal(events(root).length,1);
  fs.writeFileSync(path.join(dir,'unknown'),'new schema');
  assert.throws(() => events(root));
});
