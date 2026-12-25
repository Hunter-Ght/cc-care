'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const cfg = require('../runtime/config.cjs');
const keepawake = require('../runtime/keepawake.cjs');
const support = require('../runtime/platform/support.cjs');

async function fixture(fn) {
  const prev = process.env.CAC_HOME;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-keepawake-'));
  process.env.CAC_HOME = home;
  try {
    await fn({ home });
  } finally {
    if (prev === undefined) delete process.env.CAC_HOME;
    else process.env.CAC_HOME = prev;
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test('config.atomic fsyncs temp file and parent directory before completing write', t => fixture(async ({ home }) => {
  const target = path.join(home, 'durable.json');
  const fsyncCalls = [];
  const origFsync = fs.fsyncSync;
  t.mock.method(fs, 'fsyncSync', fd => {
    fsyncCalls.push(fd);
    return origFsync(fd);
  });
  cfg.atomic(target, '{"ok":true}\n', 0o600);
  assert.equal(fs.readFileSync(target, 'utf8'), '{"ok":true}\n');
  assert.equal(fs.statSync(target).mode & 0o777, 0o600);
  assert.ok(fsyncCalls.length >= 2, 'expected fsync on both temp file and parent directory');
}));

test('parseBattery identifies low battery (<20% on battery) vs AC power', () => {
  const low = keepawake.parseBattery("Now drawing from 'Battery Power'\n -InternalBattery-0 (id=123)\t18%; discharging; 0:45 remaining present: true\n");
  assert.equal(low.onBattery, true);
  assert.equal(low.percent, 18);
  assert.equal(low.lowBattery, true);

  const okBattery = keepawake.parseBattery("Now drawing from 'Battery Power'\n -InternalBattery-0\t55%; discharging; 3:00 remaining\n");
  assert.equal(okBattery.lowBattery, false);

  const acLow = keepawake.parseBattery("Now drawing from 'AC Power'\n -InternalBattery-0\t12%; charging; 1:20 remaining\n");
  assert.equal(acLow.onAC, true);
  assert.equal(acLow.lowBattery, false);
});

test('keepawake defaults to OFF, spawns caffeinate only when enabled+active+!lowBattery, and releases on idle/lowBattery', () => fixture(async () => {
  assert.equal(keepawake.readPolicy().enabled, false);
  assert.equal(support.status('keepawake', 'darwin'), 'available');
  assert.equal(support.status('keepawake', 'win32'), 'unsupported');

  const spawned = [];
  let killed = 0;
  let lowBattery = false;
  const mockSpawn = (bin, args) => {
    const child = new EventEmitter();
    child.kill = () => { killed++; child.emit('exit', 0); };
    spawned.push({ bin, args });
    return child;
  };

  const ctrl = keepawake.createController({
    platform: 'darwin',
    pid: 4242,
    spawn: mockSpawn,
    batteryStatus: () => ({ onBattery: lowBattery, onAC: !lowBattery, percent: lowBattery ? 15 : 80, lowBattery })
  });

  // Disabled by default: acquire does NOT spawn caffeinate
  const r0 = ctrl.acquire();
  assert.equal(ctrl.holding(), false);
  assert.equal(spawned.length, 0);
  r0();

  // Enable opt-in policy: acquire spawns caffeinate -i -w 4242
  keepawake.setPolicy(true);
  assert.equal(keepawake.readPolicy().enabled, true);
  const r1 = ctrl.acquire();
  assert.equal(ctrl.holding(), true);
  assert.deepEqual(spawned, [{ bin: '/usr/bin/caffeinate', args: ['-i', '-w', '4242'] }]);

  // Low battery stops caffeinate automatically on sync
  lowBattery = true;
  const resLow = ctrl.sync();
  assert.equal(resLow.holding, false);
  assert.equal(resLow.reason, 'low-battery');
  assert.equal(killed, 1);

  // Battery recovers: sync re-acquires caffeinate
  lowBattery = false;
  assert.equal(ctrl.sync().holding, true);
  assert.equal(spawned.length, 2);

  // Release drops activeCount to 0 and stops caffeinate
  r1();
  assert.equal(ctrl.holding(), false);
  assert.equal(killed, 2);
  ctrl.close();
}));

test('keepawake acquireForTask respects default-off, polls battery drops, and cleans up on release', () => fixture(async () => {
  const spawned = [];
  let killed = 0;
  let lowBattery = false;
  const mockSpawn = (bin, args) => {
    const child = new EventEmitter();
    child.kill = () => { killed++; child.emit('exit', 0); };
    spawned.push({ bin, args });
    return child;
  };
  const deps = {
    platform: 'darwin',
    pid: 4321,
    pollMs: 20,
    spawn: mockSpawn,
    batteryStatus: () => ({ onBattery: lowBattery, onAC: !lowBattery, percent: lowBattery ? 15 : 85, lowBattery })
  };

  // Disabled by default -> no-op
  const noop = keepawake.acquireForTask(deps);
  assert.equal(spawned.length, 0);
  noop();

  // Enabled -> acquires and releases automatically when battery drops mid-task
  keepawake.setPolicy(true);
  const release = keepawake.acquireForTask(deps);
  assert.equal(spawned.length, 1);
  assert.deepEqual(spawned[0], { bin: '/usr/bin/caffeinate', args: ['-i', '-w', '4321'] });
  lowBattery = true;
  await new Promise(r => setTimeout(r, 80));
  assert.ok(killed >= 1, 'expected periodic battery poll to stop caffeinate below 20%');
  release();
  release(); // idempotent
}));
